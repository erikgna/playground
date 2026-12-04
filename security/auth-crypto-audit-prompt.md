# Prompt: Cryptography & Secrets Review of a Java Authentication Backend

How to use: open Claude Code (or your company's Claude) **at the root of the authentication backend repository** and paste everything below the line. It is self-contained; the agent does not need the Portuguese checklist.

---

You are helping me do an **initial cryptography and secrets review** of this repository, which is the main **authentication backend** of a bank, written in **Java** (possibly with some Kotlin). The goal is to produce a factual inventory and a findings report that I will bring to our security/architecture team. This is not a full audit and not a pentest.

There are two goals:

1. **Current-risk findings**: weaknesses exploitable today, independent of quantum computing (weak password hashing, insecure JWT validation, hardcoded secrets, disabled TLS validation, etc.).
2. **Post-quantum (PQC) inventory**: every use of public-key cryptography (RSA, ECDSA, ECDH, EdDSA) that will need to migrate to NIST PQC standards (FIPS 203 ML-KEM, FIPS 204 ML-DSA, FIPS 205 SLH-DSA). NIST plans to deprecate RSA/ECC after 2030 and disallow them after 2035.

## Ground rules (follow strictly)

- **Read-only.** Do not modify, create, delete, or commit any file in this repository, except the final report file described at the end. Do not run builds that change state, migrations, or tests that touch external systems.
- **No network.** Do not send code, config, or results to any external service, URL, or tool. Do not install anything. Use only local tools already available (`grep`, `find`, `git`, `mvn`/`gradle` in offline mode if possible, reading files).
- **Never reproduce secret values.** If you find a password, key, token, or connection string, report only its **location** (file and line) and **type**, and redact the value as `[REDACTED]`. Do not print private keys or certificate contents. Do not echo them in your reasoning output either.
- **Verify before reporting.** `grep` results are leads, not findings. Open each relevant file and confirm the context (is it production code, test code, dead code, a comment, a library default?). Mark each finding as **Confirmed** or **Needs review** and say why.
- **Distinguish environments.** Note when something is only in test code, `src/test`, local/dev profiles, or sample configs, and whether it looks like it could also apply to production.
- **Do not guess.** If something depends on infrastructure outside this repo (HSM, KMS, load balancer, service mesh, PKI), say so and list it as an open question instead of assuming.
- Be concise in your progress updates. Put the detail in the report.

## Step 0: Context and dependencies

1. Identify the build tool (Maven/Gradle), the Java version (in build files, Dockerfiles, CI configs), and the framework (Spring Boot/Security version, Quarkus, Micronaut, etc.).
2. List security- and crypto-relevant dependencies with versions. Try `mvn -o dependency:tree` or `./gradlew --offline dependencies`; if that fails, read `pom.xml` / `build.gradle*` directly. Look for: BouncyCastle (`bcprov`, `bcpkix`), JWT libraries (jjwt, nimbus-jose-jwt, auth0 java-jwt, jose4j), Spring Security / Spring Authorization Server, Keycloak, Vault, AWS/GCP/Azure KMS SDKs, Google Tink, WebAuthn libraries (Yubico java-webauthn-server, webauthn4j), OTP libraries.
3. Note: JDK 24+ includes ML-KEM and ML-DSA (JEP 496/497). Recent BouncyCastle versions include PQC algorithms. Old versions are relevant both for CVEs and for migration effort.
4. Briefly map the architecture: main modules, where authentication, token issuing, token validation, MFA, and session handling live.

## Step 1: Password hashing

Search for: `PasswordEncoder`, `BCrypt`, `Argon2`, `SCrypt`, `Pbkdf2`, `PBKDF2WithHmac`, `SecretKeyFactory`, `MessageDigest.getInstance`, `DigestUtils`, `Hashing.md5|sha1|sha256`, `NoOpPasswordEncoder`, `StandardPasswordEncoder`, `MessageDigestPasswordEncoder`, `LdapShaPasswordEncoder`, `Md4PasswordEncoder`.

Evaluate:
- Good: Argon2id; bcrypt with strength >= 10; scrypt; PBKDF2-HMAC-SHA256 with >= 600,000 iterations (OWASP).
- Weak: PBKDF2 with low iterations; low bcrypt cost.
- Critical: MD5/SHA-1/SHA-256 (even salted) applied to passwords; NoOp or deprecated Spring encoders.

Also determine: is `DelegatingPasswordEncoder` used (algorithm prefixes like `{bcrypt}`)? Is there rehash-on-login (`upgradeEncoding`, `UserDetailsPasswordService`)? Is there a pepper, and where is it stored? Are there signs of legacy hash formats still in the database (migrations, legacy code paths)?

## Step 2: Tokens (JWT, OAuth2, sessions)

Search for: `RS256|RS384|RS512|PS256|ES256|ES384|HS256|HS512`, `SignatureAlgorithm`, `JWSAlgorithm`, `MacAlgorithm`, `Jwts.builder`, `Jwts.parser`, `parseClaimsJwt`, `parseUnsecured`, `NimbusJwtDecoder`, `NimbusJwtEncoder`, `JwtDecoder`, `JWT.require`, `JWSVerifier`, `JwtConsumerBuilder`, `jwk-set-uri`, `JWKSet`, `JWKSource`, `RSAKey`, `ECKey`, `kid`, `oauth2ResourceServer`, `AuthorizationServerSettings`, `issuer-uri`, refresh token storage code, session configuration.

Evaluate:
- Critical: accepting unsigned tokens (`alg: none`, `parseClaimsJwt`, `parseUnsecured`); algorithm taken from the token header (algorithm confusion); HMAC secret that is short, hardcoded, or shared across many services; signing private key stored in the repo, a file, or plain config.
- Check: fixed expected algorithm on validation; `exp`, `iss`, `aud` validated; access and refresh token lifetimes; refresh tokens stored hashed vs plaintext; revocation on logout/password change; key rotation (`kid`, JWKS with multiple keys) and how hard rotation is.
- PQC inventory: every RS*/PS*/ES*/EdDSA signing key.

## Step 3: MFA, OTP, recovery codes, random values

Search for: `totp|hotp|otp`, `GoogleAuthenticator`, `recovery code`, `backup code`, `seed`, `new Random(`, `Math.random`, `ThreadLocalRandom`, `RandomStringUtils`, `SecureRandom`, `UUID.randomUUID` used as a secret, `Arrays.equals` / `.equals(` on codes, tokens, hashes or signatures, rate limiting / lockout logic.

Evaluate:
- Critical: OTPs, reset tokens, session IDs, or recovery codes generated with non-cryptographic RNGs; TOTP seeds stored in plaintext; recovery codes stored in plaintext.
- Check: constant-time comparison (`MessageDigest.isEqual`) for secrets; brute-force protection on login, OTP, and password reset.

## Step 4: Direct use of JCA/JCE crypto

Search for: `Cipher.getInstance`, `Signature.getInstance`, `KeyPairGenerator.getInstance`, `KeyAgreement.getInstance`, `KeyFactory.getInstance`, `KeyGenerator.getInstance`, `Mac.getInstance`, algorithm strings (`"AES"`, `AES/ECB`, `AES/CBC`, `DES`, `DESede`, `RC4`, `Blowfish`, `RSA/ECB/PKCS1Padding`, `SHA1withRSA`, `MD5withRSA`), key sizes in `initialize(...)`, `IvParameterSpec`, `GCMParameterSpec`.

Evaluate:
- Critical: `Cipher.getInstance("AES")` (defaults to ECB), ECB mode, DES/3DES/RC4/Blowfish, fixed/hardcoded/reused IVs or nonces, RSA keys < 2048 bits, SHA-1/MD5 signatures.
- Warning: CBC without MAC; RSA PKCS#1 v1.5 encryption (prefer OAEP).
- Good: AES-GCM with unique random IVs.
- PQC inventory: every RSA, EC, EdDSA, DH/ECDH use.
- **Crypto agility**: is crypto centralized in one service/utility and configurable, or scattered and hardcoded across the codebase? Count the call sites.

## Step 5: Keys, keystores, HSM/KMS

Search for: `KeyStore.getInstance`, `JKS`, `JCEKS`, `PKCS12`, `PKCS11`, `SunPKCS11`, `keystore`, `truststore`, `key-store`, `trust-store`, `KmsClient`, `AWSKMS`, `CloudKMS`, `KeyVault`, `VaultTemplate`, `spring-cloud-vault`, `Tink`. Find key/cert files: `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.jceks`, `*.crt`, `*.der` (exclude `target/`, `build/`, `node_modules/`).

Evaluate:
- Critical: private keys committed to the repo (even if labelled dev/test, note whether they might be reused elsewhere); keystore passwords hardcoded or in plain config.
- Warning: legacy JKS/JCEKS formats.
- Good: signing/encryption keys in HSM (PKCS#11) or cloud KMS; envelope encryption.
- For certificates found in the repo, report only: subject/purpose, key algorithm and size, expiry date. Never print the key material.

## Step 6: Infrastructure secrets

Search config files (`*.yml`, `*.yaml`, `*.properties`, `*.env`, `*.json`, `*.xml`) and code for literal values assigned to `password`, `passwd`, `secret`, `api-key`, `client-secret`, `private-key`, `token`, connection strings with embedded credentials. Distinguish literals from placeholders (`${...}`, Vault references, env vars).

Also check git history for secrets that were removed but still exist in history, for example `git log -p -S "password" --all -- "*.yml" "*.yaml" "*.properties"` (limit output, and **redact values**). Note: a secret that ever reached git history must be rotated; deleting the file is not enough.

## Step 7: Logging of sensitive data

Search for log statements involving `password`, `senha`, `token`, `secret`, `authorization`, `otp`, `cpf`, `cookie`, and request/response logging setups: `CommonsRequestLoggingFilter`, `setIncludePayload`, `setIncludeHeaders`, Logbook, HTTP client logging interceptors, `logging.level.org.springframework.web` / `org.springframework.security` at DEBUG/TRACE, `toString()` of DTOs/entities containing credentials (Lombok `@ToString`/`@Data` on such classes). Check for masking configuration.

## Step 8: TLS and service-to-service communication

Search for: `server.ssl.*`, `ssl.enabled-protocols`, `ssl.ciphers`, `client-auth`, `ssl-bundle`, `SSLContext.getInstance`, `"SSL"`, `"SSLv3"`, `"TLSv1"`, `"TLSv1.1"`, custom `X509TrustManager`, `TrustAllStrategy`, `NoopHostnameVerifier`, `ALLOW_ALL_HOSTNAME_VERIFIER`, `HostnameVerifier`, `setHostnameVerifier`, `InsecureTrustManagerFactory`, `jdk.tls.*`, `disabledAlgorithms`, `https.protocols`. Also look at HTTP clients (RestTemplate, WebClient, OkHttp, Apache HttpClient, Feign) and how they are configured.

Evaluate:
- Critical: trust-all trust managers, disabled hostname verification, SSLv3/TLS 1.0/1.1 enabled.
- Check: mTLS between services and where its certificates come from.
- Open question for the team: where TLS terminates (load balancer, gateway, service mesh, application). That component is what will need hybrid PQC key exchange (e.g., `X25519MLKEM768`) later.

## Step 9: Passkeys / WebAuthn (if present)

Search for `webauthn`, `fido`, `passkey`, `yubico`, `PublicKeyCredential`, `RelyingParty`, `COSEAlgorithmIdentifier`. Record the library and accepted algorithms. Passkeys are the best current defense against phishing; this is only a long-term PQC inventory item, not a reason to avoid them.

## Final step: write the report

Write the report to **`crypto-review-report.md` at the repository root** (do not commit it), in English, using exactly this structure:

```markdown
# Cryptography & Secrets Review: <repository name>

- Date: <today>
- Scope: <modules/paths reviewed, what was excluded>
- Method: static, read-only review of the repository (no runtime, no infrastructure access)
- Stack: <Java version, framework + version, key crypto/JWT libraries + versions>

## 1. Executive summary
3 to 6 bullets a manager can read in 30 seconds: overall posture, number of findings by severity, most important issue, PQC exposure in one sentence, crypto-agility verdict.

## 2. Current-risk findings
One subsection per finding, ordered by severity (Critical, High, Medium, Low, Info):

### [SEVERITY] <short title>
- Status: Confirmed | Needs review
- Location: `path/to/File.java:123` (all relevant locations)
- Environment: production code | test only | dev profile | unclear
- What: what the code does (secret values redacted)
- Why it matters: concrete impact in one or two sentences
- Recommendation: specific fix (e.g., class/config to use), and effort estimate (S/M/L)

## 3. Post-quantum cryptography inventory
| # | Location | Purpose | Algorithm / key size | Key storage | Controlled by (this repo / infra / vendor) | Data lifetime / sensitivity | Migration notes |

Follow with a short paragraph: which items are most urgent ("harvest now, decrypt later" exposure for long-lived confidential data comes first; signatures with long-lived keys next).

## 4. Crypto agility assessment
- Is crypto centralized or scattered (number of call sites)?
- Are algorithms and keys configurable, or hardcoded?
- Can signing keys be rotated without downtime or coordinated deploys?
- Can the password hashing algorithm be changed without forcing resets?
- Do the current JDK and library versions support PQC algorithms, and what upgrades would be needed?

## 5. Positive observations
Things that are done well (important for credibility and balance).

## 6. Open questions for other teams
Items that cannot be answered from this repo (HSM/KMS vendor and PQC roadmap, TLS termination point, internal PKI algorithms and validity, secret rotation policy, regulator requirements), each with who should probably answer it.

## 7. Recommended next steps
- Immediate (days): fixes for Critical/High findings, rotation of any exposed secrets.
- Short term (weeks to a quarter): Medium findings, crypto centralization, key rotation automation, dependency upgrades.
- Medium/long term (PQC roadmap): complete crypto inventory (CBOM) across services, hybrid TLS at termination points, vendor/HSM readiness, PQC pilots for signatures, alignment with the bank's security program and regulator expectations.

## Appendix A: Commands and searches run
## Appendix B: Items checked with no findings
```

Severity guide:
- **Critical**: directly exploitable to compromise accounts, tokens, or keys (e.g., unsigned JWT accepted, private key in repo, trust-all TLS, plaintext or MD5 passwords).
- **High**: serious weakness needing some precondition (e.g., weak PBKDF2 parameters, insecure RNG for OTP, secrets in plain config, credentials in logs).
- **Medium**: defense-in-depth gaps (e.g., no key rotation, non-constant-time comparison, legacy keystore format, CBC without MAC).
- **Low / Info**: hygiene and PQC-inventory-only items.

When you finish, reply with: the report path, the count of findings per severity, the top 3 items to raise first, and anything you could not check and why.
