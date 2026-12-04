# Guia: o que procurar de criptografia num backend de autenticação Java

Objetivo: fazer um **levantamento inicial** da criptografia usada no backend de autenticação, para levar ao time de segurança/arquitetura. Não é uma auditoria completa, é um ponto de partida com achados concretos.

Cada item é classificado em duas dimensões:

- **Risco hoje**: problema explorável agora, independente de computação quântica. Costumam ser os achados mais valiosos e rápidos de corrigir.
- **Afetado por PQC**: usa RSA/ECC (chave pública) e vai precisar migrar para criptografia pós-quântica (NIST: RSA/ECC descontinuados após 2030, proibidos após 2035).

> ⚠️ Rode todas as buscas **localmente**. Não cole código, configs ou resultados com segredos do banco em ferramentas externas (incluindo IAs) sem autorização da área de segurança.

---

## 0. Preparação: versões e dependências

Antes de tudo, saiba com o que você está lidando.

```bash
# Versão do Java (local e na imagem de produção)
java -version
grep -rniE "^FROM|java-version|jdk|jre" Dockerfile* .github/ .gitlab-ci.yml Jenkinsfile 2>/dev/null

# Bibliotecas de criptografia/segurança (Maven)
mvn dependency:tree | grep -iE "bcprov|bcpkix|bouncycastle|jjwt|nimbus|java-jwt|jose4j|spring-security|keycloak|vault|kms|tink"

# Gradle
./gradlew dependencies --configuration runtimeClasspath | grep -iE "bcprov|bcpkix|bouncycastle|jjwt|nimbus|java-jwt|jose4j|spring-security|keycloak|vault|kms|tink"
```

| Anote | Por quê |
|---|---|
| Versão do JDK | JDK 24+ tem ML-KEM e ML-DSA nativos (JEPs 496/497). JDK 8/11 antigos dificultam a migração. |
| Versão do Spring Security | Versões antigas têm defaults mais fracos e encoders deprecados. |
| BouncyCastle (`bcprov`) | Versões recentes já trazem algoritmos pós-quânticos padronizados. Versões antigas podem ter CVEs. |
| Lib de JWT (jjwt, nimbus, auth0 java-jwt, jose4j) | Define como tokens são assinados/validados (seção 2). |

---

## 1. Hash de senhas

**Risco hoje:** alto se estiver errado. **Afetado por PQC:** não.

### Onde procurar

```bash
grep -rnE "PasswordEncoder|BCrypt|Argon2|SCrypt|Pbkdf2|PBKDF2WithHmac|SecretKeyFactory" --include="*.java" --include="*.kt" .
grep -rnE "MessageDigest\.getInstance|DigestUtils|Hashing\.(md5|sha1|sha256)" --include="*.java" --include="*.kt" .
grep -rnE "NoOpPasswordEncoder|StandardPasswordEncoder|LdapShaPasswordEncoder|Md4PasswordEncoder|MessageDigestPasswordEncoder" --include="*.java" --include="*.kt" .
```

### Como avaliar

| Encontrou | Avaliação |
|---|---|
| `Argon2PasswordEncoder` (Argon2id) | ✅ Melhor opção atual |
| `BCryptPasswordEncoder` com strength ≥ 10 | ✅ Bom (default é 10) |
| `Pbkdf2PasswordEncoder` / `PBKDF2WithHmacSHA256` com ≥ 600.000 iterações | ✅ Bom (OWASP) |
| `SCryptPasswordEncoder` | ✅ Bom |
| PBKDF2 com poucas iterações (ex.: 1.000, 10.000) | ⚠️ Fraco |
| `MessageDigest` MD5/SHA-1/SHA-256 aplicado em senha, mesmo com salt | 🔴 Achado sério |
| `NoOpPasswordEncoder`, `StandardPasswordEncoder`, `MessageDigestPasswordEncoder`, `LdapSha...`, `Md4...` | 🔴 Achado sério (deprecados/inseguros) |

### Perguntas a responder

- Usa `DelegatingPasswordEncoder` (hashes com prefixo `{bcrypt}`, `{argon2}`...)? Isso permite **trocar de algoritmo sem resetar senhas**.
- Existe **rehash no login** quando o algoritmo/parâmetro muda? (`UserDetailsPasswordService` / `upgradeEncoding()` no Spring Security.)
- Existe **pepper** (segredo extra fora do banco de dados, idealmente no HSM/KMS)?
- Quantos hashes no banco ainda estão num formato antigo? (Consulta por prefixo, sem expor os hashes.)

---

## 2. Tokens (JWT, OAuth2, sessões)

**Risco hoje:** alto se a validação estiver errada. **Afetado por PQC:** sim, se assinado com RSA/ECDSA.

### Onde procurar

```bash
# Algoritmos de assinatura
grep -rnE "RS256|RS384|RS512|PS256|ES256|ES384|HS256|HS512|SignatureAlgorithm|JWSAlgorithm|MacAlgorithm" --include="*.java" --include="*.kt" --include="*.yml" --include="*.yaml" --include="*.properties" .

# Construção e validação
grep -rnE "Jwts\.(builder|parser)|NimbusJwtDecoder|NimbusJwtEncoder|JwtDecoder|JWT\.require|JWSVerifier|JwtConsumerBuilder|parseClaimsJwt|parseUnsecured" --include="*.java" --include="*.kt" .

# Chaves e rotação
grep -rnE "jwk-set-uri|jwks|JWKSet|RSAKey|ECKey|\"kid\"|keyId" --include="*.java" --include="*.kt" --include="*.yml" --include="*.yaml" --include="*.properties" .

# Spring Authorization Server / Resource Server
grep -rnE "oauth2ResourceServer|AuthorizationServerSettings|JWKSource|issuer-uri" --include="*.java" --include="*.kt" --include="*.yml" --include="*.yaml" .
```

### Como avaliar

| Encontrou | Avaliação |
|---|---|
| Validação com **algoritmo fixo** (ex.: `NimbusJwtDecoder...jwsAlgorithm(RS256)`) | ✅ Bom |
| `parseClaimsJwt` / `parseUnsecured` / aceita `alg: none` | 🔴 Achado sério: aceita token sem assinatura |
| Algoritmo escolhido a partir do header do token | 🔴 Achado sério (ataque de confusão de algoritmo) |
| `HS256` com segredo curto, hardcoded ou compartilhado entre muitos serviços | 🔴 Achado sério |
| `RS256`/`PS256`/`ES256` com chave em HSM/KMS | ✅ Hoje. Entra no inventário PQC |
| Validação não checa `exp`, `iss`, `aud` | ⚠️ Revisar |

### Perguntas a responder

- **Onde está a chave privada de assinatura?** HSM/KMS (✅) ou arquivo `.jks`/`.p12`/`.pem`, env var, repositório (🔴).
- Existe **rotação** de chaves com `kid` e JWKS publicando mais de uma chave? Quando foi a última rotação?
- Qual a duração do access token? E do refresh token?
- **Refresh tokens** são guardados como hash ou em texto puro?
- Existe revogação (logout, troca de senha invalida tokens)?

---

## 3. MFA, OTP e códigos de recuperação

**Risco hoje:** alto. **Afetado por PQC:** em geral não (é simétrico).

### Onde procurar

```bash
grep -rniE "totp|hotp|otp|GoogleAuthenticator|secretKey|recovery.?code|backup.?code|seed" --include="*.java" --include="*.kt" .
grep -rnE "new Random\(|Math\.random|ThreadLocalRandom|RandomStringUtils|SecureRandom" --include="*.java" --include="*.kt" .
grep -rnE "Arrays\.equals|\.equals\(.*(otp|code|token|hash|signature)" --include="*.java" --include="*.kt" .
```

### Como avaliar

| Encontrou | Avaliação |
|---|---|
| Geração de OTP/token/código com `SecureRandom` | ✅ |
| `java.util.Random`, `Math.random`, `ThreadLocalRandom`, `RandomStringUtils.random*` (sem `secure()`) para OTP/token/código | 🔴 Achado sério (previsível) |
| Seeds de TOTP cifradas com chave no KMS/HSM | ✅ |
| Seeds de TOTP em texto puro no banco | 🔴 |
| Códigos de recuperação guardados como hash | ✅ |
| Comparação de OTP/token/HMAC com `equals` | ⚠️ Usar `MessageDigest.isEqual` (tempo constante) |

Também verifique se existe **limite de tentativas** (rate limit / bloqueio) em OTP e login.

---

## 4. Uso direto de criptografia (`Cipher`, `Signature`, `KeyPairGenerator`)

**Risco hoje:** depende. **Afetado por PQC:** sim, para RSA/EC.

### Onde procurar

```bash
grep -rnE "Cipher\.getInstance|Signature\.getInstance|KeyPairGenerator\.getInstance|KeyAgreement\.getInstance|KeyFactory\.getInstance|KeyGenerator\.getInstance" --include="*.java" --include="*.kt" .
grep -rnE "\"(DES|DESede|3DES|RC4|Blowfish|AES|AES/ECB[^\"]*|RSA|RSA/ECB/PKCS1Padding|SHA1withRSA|MD5withRSA)\"" --include="*.java" --include="*.kt" .
grep -rnE "initialize\((512|768|1024|2048|3072|4096)" --include="*.java" --include="*.kt" .
```

### Como avaliar

| Encontrou | Avaliação |
|---|---|
| `AES/GCM/NoPadding` com IV aleatório e único | ✅ |
| `Cipher.getInstance("AES")` | 🔴 Usa ECB por default (vaza padrões) |
| `AES/ECB/...`, `DES`, `DESede`, `RC4`, `Blowfish` | 🔴 |
| `AES/CBC/...` sem MAC | ⚠️ Sem integridade |
| IV fixo / hardcoded / reutilizado | 🔴 |
| `RSA/ECB/PKCS1Padding` para cifrar | ⚠️ Preferir OAEP. Entra no inventário PQC |
| RSA com chave < 2048 bits | 🔴 Hoje |
| `SHA1withRSA`, `MD5withRSA` | 🔴 |
| RSA ≥ 2048 / ECDSA / ECDH | ✅ Hoje. Entra no inventário PQC |

### Perguntas a responder

- A criptografia está **centralizada** num serviço/classe utilitária ou espalhada pelo código? Espalhada = baixa agilidade criptográfica (a migração PQC vai doer).
- Os nomes de algoritmo vêm de **configuração** ou estão hardcoded?

---

## 5. Chaves, keystores e HSM/KMS

**Risco hoje:** alto. **Afetado por PQC:** sim (o HSM/KMS precisa suportar os novos algoritmos).

### Onde procurar

```bash
grep -rnE "KeyStore\.getInstance|\"(JKS|JCEKS|PKCS12|PKCS11)\"|SunPKCS11|keystore|truststore|key-store|trust-store" --include="*.java" --include="*.kt" --include="*.yml" --include="*.yaml" --include="*.properties" .
grep -rniE "KmsClient|AWSKMS|CloudKMS|KeyVault|VaultTemplate|spring-cloud-vault|Tink" --include="*.java" --include="*.kt" --include="*.xml" --include="*.gradle*" .

# Arquivos de chave/certificado no repositório
find . -type f \( -name "*.pem" -o -name "*.key" -o -name "*.p12" -o -name "*.pfx" -o -name "*.jks" -o -name "*.jceks" -o -name "*.crt" -o -name "*.der" \) -not -path "*/node_modules/*" -not -path "*/target/*" -not -path "*/build/*"
```

### Como avaliar

| Encontrou | Avaliação |
|---|---|
| Chaves de assinatura/cifra em HSM (PKCS#11) ou KMS | ✅ |
| `.jks`/`.p12`/`.pem` com chave privada **commitada** no repositório | 🔴 Achado sério, mesmo que "só de dev" (verifique se é igual à de prod) |
| Senha do keystore hardcoded ou em `application.yml` | 🔴 |
| `JKS`/`JCEKS` | ⚠️ Formato legado, preferir PKCS12 |

### Perguntas a responder

- Qual o **modelo e fornecedor** do HSM/KMS? Ele tem roadmap para ML-KEM/ML-DSA? (Pergunta para o time de infra/segurança.)
- Existe envelope encryption (chave de dados cifrada por chave mestra no HSM/KMS)?

---

## 6. Segredos de infraestrutura

**Risco hoje:** alto. **Afetado por PQC:** não.

### Onde procurar

```bash
grep -rniE "(password|passwd|secret|api[-_.]?key|client[-_.]?secret|private[-_.]?key|token)\s*[:=]\s*[^$\{ ]" --include="*.yml" --include="*.yaml" --include="*.properties" --include="*.env" --include="*.json" --include="*.xml" .
grep -rnE "(password|secret|apiKey|clientSecret)\s*=\s*\"[^\"]+\"" --include="*.java" --include="*.kt" .

# Histórico do git (segredos removidos continuam no histórico)
git log -p -S "password" --all -- "*.yml" "*.yaml" "*.properties" | head -100
```

Se o time tiver aprovação, ferramentas como **gitleaks** ou **trufflehog** fazem isso de forma muito mais completa (rodando localmente).

### Como avaliar

| Encontrou | Avaliação |
|---|---|
| `${VAULT...}`, `${ENV_VAR}`, Spring Cloud Vault, Secrets Manager | ✅ |
| Segredo literal em config ou código | 🔴 |
| Segredo literal só no histórico do git | 🔴 Precisa ser **rotacionado**, apagar o arquivo não basta |

### Perguntas a responder

- Existe rotação automática de credenciais de banco/serviços? Credenciais de vida curta (ex.: dynamic secrets do Vault)?

---

## 7. Logs

**Risco hoje:** alto e muito comum.

```bash
grep -rnE "log\.(info|debug|trace|warn|error)\(.*(password|senha|token|secret|authorization|otp|cpf)" -i --include="*.java" --include="*.kt" .
grep -rnE "CommonsRequestLoggingFilter|setIncludePayload|setIncludeHeaders|logging\.level\.org\.springframework\.web|HttpLoggingInterceptor|logbook" --include="*.java" --include="*.kt" --include="*.yml" --include="*.yaml" --include="*.properties" .
```

| Encontrou | Avaliação |
|---|---|
| Log de request/response com payload ou headers em endpoints de login/token | 🔴 Senha e token em log |
| Mascaramento de campos sensíveis configurado | ✅ |

---

## 8. TLS e comunicação entre serviços

**Risco hoje:** alto se a validação estiver desligada. **Afetado por PQC:** sim (troca de chaves e certificados).

### Onde procurar

```bash
grep -rnE "server\.ssl|ssl\.enabled-protocols|ssl\.ciphers|client-auth|ssl-bundle" --include="*.yml" --include="*.yaml" --include="*.properties" .
grep -rnE "SSLContext\.getInstance|\"(SSL|SSLv3|TLSv1|TLSv1\.1)\"|X509TrustManager|TrustAllStrategy|NoopHostnameVerifier|ALLOW_ALL_HOSTNAME_VERIFIER|HostnameVerifier|setHostnameVerifier|InsecureTrustManagerFactory" --include="*.java" --include="*.kt" .
grep -rnE "jdk\.tls|disabledAlgorithms|https\.protocols" -r . --include="*.java" --include="*.properties" --include="*.sh" --include="Dockerfile*"
```

### Como avaliar

| Encontrou | Avaliação |
|---|---|
| TLS 1.2+ (ideal 1.3) | ✅ |
| `SSLv3`, `TLSv1`, `TLSv1.1` | 🔴 |
| `X509TrustManager` com `checkServerTrusted` vazio, `TrustAllStrategy`, `NoopHostnameVerifier`, `HostnameVerifier` retornando `true` | 🔴 Achado sério: aceita qualquer certificado (MITM) |
| mTLS entre serviços | ✅ Entra no inventário PQC (PKI interna) |

### Perguntas a responder

- **Onde o TLS termina**: load balancer, API gateway, service mesh ou na aplicação? Quem termina é quem vai precisar de TLS híbrido (ex.: `X25519MLKEM768`) no futuro.
- Quem emite os certificados internos? Com qual algoritmo e validade?

---

## 9. Passkeys / WebAuthn (se existir)

**Risco hoje:** baixo (é a melhor defesa contra phishing). **Afetado por PQC:** sim, no longo prazo (usa ES256/RS256).

```bash
grep -rniE "webauthn|fido|passkey|yubico|PublicKeyCredential|RelyingParty" --include="*.java" --include="*.kt" .
```

Anote qual biblioteca é usada (ex.: `java-webauthn-server` da Yubico, `webauthn4j`) e quais algoritmos (`COSEAlgorithmIdentifier`) são aceitos. Não é motivo para evitar passkeys; é só um item do inventário.

---

## 10. Template do inventário

Preencha conforme for encontrando. Uma linha por uso.

| # | Onde (classe / config) | Finalidade | Algoritmo / parâmetros | Onde fica a chave | Risco hoje? | Afetado por PQC? | Observação |
|---|---|---|---|---|---|---|---|
| 1 | `SecurityConfig.passwordEncoder()` | Hash de senha | bcrypt, strength 10 | n/a | Baixo | Não | Sem `DelegatingPasswordEncoder` |
| 2 | `JwtConfig` | Assinatura access token | RS256, 2048 bits | KMS | Não | Sim | Sem rotação automática |
| 3 | `application.yml` | mTLS p/ serviço X | ECDSA P-256, validade 2 anos | Keystore PKCS12 | ⚠️ Senha no yml | Sim | |
| ... | | | | | | | |

### Resumo para levar ao time

1. **Achados de risco hoje** (🔴 primeiro): lista curta, com local e sugestão de correção.
2. **Inventário PQC**: quantos usos de RSA/ECC, onde, e quais dependem de HSM/KMS, PKI ou fornecedores.
3. **Agilidade criptográfica**: a criptografia está centralizada e configurável, ou espalhada e hardcoded?
4. **Perguntas em aberto**: o que depende de outros times (HSM, PKI, load balancer, roadmap de fornecedores).

---

## Referências

- [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [OWASP JWT Cheat Sheet for Java](https://cheatsheetseries.owasp.org/cheatsheets/JSON_Web_Token_for_Java_Cheat_Sheet.html)
- [Spring Security: Password Storage](https://docs.spring.io/spring-security/reference/features/authentication/password-storage.html)
- [NIST FIPS 203 (ML-KEM)](https://csrc.nist.gov/pubs/fips/203/final), [FIPS 204 (ML-DSA)](https://csrc.nist.gov/pubs/fips/204/final), [FIPS 205 (SLH-DSA)](https://csrc.nist.gov/pubs/fips/205/final)
- [NIST IR 8547: Transition to Post-Quantum Cryptography Standards](https://csrc.nist.gov/pubs/ir/8547/ipd)
- [JEP 496: ML-KEM](https://openjdk.org/jeps/496) e [JEP 497: ML-DSA](https://openjdk.org/jeps/497)
