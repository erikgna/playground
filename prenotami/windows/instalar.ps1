# Instalador do Assistente do Passaporte (Windows 10/11).
# Rodado por instalar.bat. Pode rodar de novo sem problema.

$ErrorActionPreference = 'Stop'
$pasta = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = Join-Path $pasta 'agendar_passaporte.py'

function Titulo($t) { Write-Host ""; Write-Host "== $t ==" -ForegroundColor Cyan }
function Ok($t)     { Write-Host "   OK: $t" -ForegroundColor Green }
function Aviso($t)  { Write-Host "   ATENÇÃO: $t" -ForegroundColor Yellow }

function Achar-Uv {
    $c = Get-Command uv -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    foreach ($p in @("$env:USERPROFILE\.local\bin\uv.exe", "$env:LOCALAPPDATA\Microsoft\WinGet\Links\uv.exe")) {
        if (Test-Path $p) { return $p }
    }
    return $null
}

try {
    Titulo "1/5 Liberando os arquivos baixados"
    Get-ChildItem $pasta -Recurse -File | Unblock-File
    Ok "arquivos liberados"

    Titulo "2/5 Instalando o uv (gerenciador do Python)"
    $uv = Achar-Uv
    if (-not $uv) {
        try {
            winget install --id astral-sh.uv -e --silent --accept-package-agreements --accept-source-agreements | Out-Host
        } catch { Aviso "winget falhou, tentando o instalador oficial do uv" }
        $uv = Achar-Uv
    }
    if (-not $uv) {
        Invoke-RestMethod https://astral.sh/uv/install.ps1 | Invoke-Expression
        $uv = Achar-Uv
    }
    if (-not $uv) { throw "Não foi possível instalar o uv." }
    Ok "uv em $uv"

    Titulo "3/5 Baixando o Python e as bibliotecas (só na primeira vez, pode levar alguns minutos)"
    & $uv run --script $script --help | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Falha ao preparar o Python." }
    Ok "Python pronto"

    Titulo "4/5 Conferindo navegador e voz"
    $chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
                "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
                "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($chrome) { Ok "Google Chrome encontrado" } else { Aviso "Google Chrome não encontrado. O assistente vai usar o Microsoft Edge." }

    Add-Type -AssemblyName System.Speech
    $voz = (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() |
           Where-Object { $_.VoiceInfo.Culture.Name -eq 'pt-BR' } | Select-Object -First 1
    if ($voz) { Ok "voz em português: $($voz.VoiceInfo.Name)" }
    else { Aviso "Não há voz em português. Os avisos vão falar com sotaque. Para corrigir: Configurações > Hora e idioma > Fala > Adicionar vozes > Português (Brasil)." }

    Titulo "5/5 Criando atalhos"
    $ws = New-Object -ComObject WScript.Shell
    $mesa = [Environment]::GetFolderPath('Desktop')
    function Criar-Atalho($destino, $alvo, $icone, $estilo = 1) {
        $l = $ws.CreateShortcut($destino)
        $l.TargetPath = $alvo
        $l.WorkingDirectory = $pasta
        $l.IconLocation = $icone
        $l.WindowStyle = $estilo
        $l.Save()
    }
    Criar-Atalho "$mesa\Agendar Passaporte.lnk" (Join-Path $pasta 'Agendar Passaporte.bat') "$env:SystemRoot\System32\imageres.dll,76"
    Criar-Atalho "$mesa\Testar Sons do Passaporte.lnk" (Join-Path $pasta 'Testar Sons.bat') "$env:SystemRoot\System32\imageres.dll,1031"
    Ok "atalhos 'Agendar Passaporte' e 'Testar Sons do Passaporte' na Área de Trabalho"

    Write-Host ""
    $r = Read-Host "Iniciar o assistente automaticamente quando o computador ligar? (S/N)"
    $inicializar = Join-Path ([Environment]::GetFolderPath('Startup')) 'Agendar Passaporte.lnk'
    if ($r -match '^[sS]') {
        Criar-Atalho $inicializar (Join-Path $pasta 'Agendar Passaporte.bat') "$env:SystemRoot\System32\imageres.dll,76" 7
        Ok "vai abrir sozinho (minimizado) ao ligar o computador"
    } elseif (Test-Path $inicializar) {
        Remove-Item $inicializar
        Ok "início automático desligado"
    }

    Write-Host ""
    Write-Host "INSTALAÇÃO CONCLUÍDA." -ForegroundColor Green
    Write-Host "Próximo passo: dê dois cliques em 'Testar Sons do Passaporte' e depois em 'Agendar Passaporte'."
} catch {
    Write-Host ""
    Write-Host "ERRO: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "Tire uma foto desta tela e mande para quem instalou."
}
