# Assistente Prenot@mi – Passaporte (Guichê de Florianópolis)

O script entra no formulário de reserva assim que as vagas abrem e avisa com alarme sonoro.
**Uma pessoa termina a reserva**: preenche o que faltar, resolve o captcha, digita o código do e-mail e confirma.

Araranguá (SC) pertence à jurisdição do Consulado de Curitiba. Por isso o padrão é o **Guichê Consular de Florianópolis**
(Corporate Park, Rod. SC-401, 8.600, Santo Antônio de Lisboa). O passaporte é entregue lá mesmo, cerca de 1 mês depois.

## Instalar no Windows (computador do seu sogro)

1. Neste Mac, rode `./empacotar-windows.sh`. Ele gera `dist/AgendarPassaporte.zip`.
2. Leve o zip para o PC dele (pen drive, e-mail, Google Drive...).
3. No PC: botão direito no zip > **Extrair tudo** > Documentos.
4. Dois cliques em **`instalar.bat`**. Se o SmartScreen avisar, clique em "Mais informações" > "Executar assim mesmo".
   O instalador:
   - instala o `uv` (via winget, ou pelo instalador oficial);
   - baixa o Python e o Playwright;
   - confere se há Chrome (se não houver, usa o Edge) e voz em português;
   - cria na Área de Trabalho os atalhos **Agendar Passaporte** e **Testar Sons do Passaporte**;
   - pergunta se o assistente deve abrir sozinho quando o Windows ligar.
5. Teste os sons, abra o **Agendar Passaporte** e faça o login no navegador que aparecer.
6. Guia para ele, em linguagem simples: `LEIA-ME.txt`, que vai dentro do zip.

As diferenças no Windows:
- O perfil do navegador fica em `%LOCALAPPDATA%\AgendarPassaporte\perfil-chrome`, fora da pasta do OneDrive.
- A voz é a do Windows (Maria, pt-BR). Na contagem regressiva, só toca bipes.
- A "Edição Rápida" do console é desligada, porque um clique na janela preta pausaria o script.
- Alarme com a janela em primeiro plano: restaura a janela, acende a tela e traz o navegador para frente.

Os arquivos ficam em `windows/`. O `agendar_passaporte.py` é o mesmo do Mac.

## Alternativa: um único .exe (sem instalar nada)

O GitHub Actions gera `AgendarPassaporte.exe` num runner Windows. O PyInstaller não faz build cruzado a partir do Mac.
O workflow fica em `.github/workflows/prenotami-windows.yml` e roda a cada push que muda o script, ou pela aba Actions ("Run workflow").

```sh
gh workflow run prenotami-windows-exe
gh run watch                                   # espera terminar
gh run download -n AgendarPassaporte-windows -D dist/exe
```

Saem `AgendarPassaporte.exe` (dezenas de MB: leva o Node do Playwright) e `LEIA-ME.txt`. Mande os dois para ele.
- Usa o Chrome ou o Edge do próprio PC. O Chromium do Playwright não vai junto.
- Na primeira execução, cria os atalhos na Área de Trabalho e pergunta sobre o início automático.
- `historico.log` e `snapshots/` ficam ao lado do .exe. O perfil do navegador fica em `%LOCALAPPDATA%\AgendarPassaporte`.
- O .exe não é assinado. O SmartScreen avisa: "Mais informações" > "Executar assim mesmo".

## Primeira vez (Mac)

1. Tenha o Google Chrome instalado. O `uv` já está instalado neste Mac.
2. Rode `uv run agendar_passaporte.py --testar-sons` para ouvir todos os avisos e ajustar o volume.
3. Rode `uv run agendar_passaporte.py --agora --janela 1`. Abre um Chrome separado: faça o login nele.
   A sessão fica salva em `perfil-chrome/`. O terminal deve mostrar `lotado`, o que confirma que funciona.
4. Na primeira vez que o script trouxer o Chrome para a frente, o macOS pode pedir permissão para o Terminal
   controlar o "System Events". Clique em **Permitir**.

## Deixar rodando 24h

Dê dois cliques em **`Agendar Passaporte.command`** (pode arrastar um atalho dele para a Mesa).
Abre o Terminal, que deve ficar aberto (pode minimizar). Faça o login quando pedir e pronto.

O que acontece sozinho, todo dia:

1. Fora dos horários, ele recarrega a página a cada 4 min para o login não expirar (`--refresh-min`). O cookie de login do site vence uns 7 min depois do último acesso.
   Se a sessão cair entre 8h e 22h, uma voz pede o login. Entre 22h e 8h fica quieto e só pede na preparação seguinte (`--silencio 22-8`).
2. **15 min antes** de 18h, 19h e 20h, ele abre o site e confere o login.
   Se a sessão caiu, o Chrome vem para a frente e uma voz pede o login, repetindo a cada minuto.
3. Avisos de 5 min e 1 min antes, e contagem dos últimos 5 segundos.
4. Tenta durante 10 min em cada horário.
5. **Se abrir vaga:** a tela acorda, o Chrome vem para a frente de tudo e o alarme toca até alguém apertar Enter no Terminal (no máximo 30 min).
   Termine a reserva no Chrome. O código de confirmação chega por e-mail.
6. Depois, o Terminal pergunta "Conseguiu reservar? (s/n)". Com **s**, o script encerra.
   Com **n** ou sem resposta, ele continua nos próximos horários.

O script impede o Mac de dormir enquanto roda. Deixe-o **na tomada**.
Se alguém fechar o Chrome sem querer, ele reabre na próxima tentativa.

## Avisos sonoros

| Quando | O que se ouve |
|---|---|
| Script ligado | "Assistente do passaporte ligado" |
| Precisa de login | "Por favor, faça o login no Prenotami" (repete a cada minuto) |
| 5 min e 1 min antes de cada horário | "Faltam cinco minutos..." / "Falta um minuto" |
| Últimos 5 segundos | Contagem "5, 4, 3, 2, 1" |
| Começou a tentar | "Começando as tentativas!" |
| **Vaga aberta** | **Alarme + voz em repetição até apertar Enter** |
| Sessão caiu | "Atenção! A sessão caiu. Faça o login de novo." |
| Algo inesperado | "Algo deu errado. Olhe a tela." |
| Fim de uma janela / do dia | "Sem vaga na janela das 18 horas" / "Hoje não apareceu vaga" |

Na linha de comando, adicione as opções depois do nome do script. No atalho, edite a última linha `uv run` do `.command`.

Opções de som: `--tique` (um "tic" a cada tentativa), `--volume 80` (sobe o volume do Mac quando abre vaga), `--sem-som`.

## Outras opções

| Opção | Para quê |
|---|---|
| `--servico curitiba` | Tenta no Consulado de Curitiba em vez de Florianópolis |
| `--servico florianopolis --servico curitiba` | Tenta os dois, alternando |
| `--horas 19:00 20:00` | Muda os horários diários (por exemplo, quando já souberem o horário certo) |
| `--preparo 15` | Minutos antes de cada horário para abrir o site e conferir o login |
| `--alarme-min 30` | Por quantos minutos o alarme de vaga toca no máximo |
| `--janela 10` | Minutos tentando depois de cada horário |
| `--intervalo 3` | Segundos entre tentativas. Não diminua muito, ou o site pode bloquear a conta |

## Quanto tempo o login dura?

Sem uso, cai rápido: em 11/12/2026 o cookie de login (`.cookie.`) vencia uns 7 min depois do último acesso, e a sessão caiu em menos de 10 min parada.
Por isso o refresh é a cada 4 min. Ainda não sabemos se existe um limite total, mesmo com refresh. Cada refresh fica no `historico.log` com o tempo desde o login e a validade dos cookies (só nome e data, nunca o valor):

```
refresh ok (6.3h desde o login). Cookies: ...
SESSÃO CAIU (11.9h desde o login). Cookies: ...
```

Se nunca aparecer `SESSÃO CAIU`, o refresh resolve e só é preciso fazer login uma vez.
Se cair sempre perto do mesmo número de horas, a sessão tem um limite fixo e vale fazer o login um pouco antes das 18h.

## Descobrindo o horário certo

Não há horário oficial publicado. Cada tentativa fica registrada em `historico.log` com data e hora.
Quando aparecer `VAGA ABERTA`, ou quando a resposta mudar de `lotado`, está ali o horário real de abertura.
Depois disso, use `--horas` só com esse horário.

## Observações

- O relógio do Mac precisa estar automático (Ajustes > Geral > Data e Hora).
- Se o Mac estiver bloqueado com senha, o alarme toca, mas é preciso desbloquear para ver o Chrome.
- Na primeira vez que o formulário abrir, uma cópia dele é salva em `snapshots/`. Com ela dá para fazer o script preencher os campos sozinho.
- `perfil-chrome/`, `snapshots/`, `historico.log` e `dist/` têm a sessão ou dados pessoais e não vão para o git.
- Não faça login no Prenot@mi em outro navegador enquanto o assistente roda. Um segundo login pode derrubar a sessão dele.
