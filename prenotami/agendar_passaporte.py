# /// script
# requires-python = ">=3.11"
# dependencies = ["playwright>=1.47"]
# ///
"""
Assistente de agendamento Prenot@mi - Passaporte (Guichê de Florianópolis / Consulado de Curitiba).

O que ele faz:
  1. Abre um Chrome separado (perfil próprio em ./perfil-chrome) no Prenot@mi.
  2. Espera alguém fazer o login manualmente (e resolver captcha, se houver).
  3. Mantém a sessão viva recarregando /Services a cada poucos minutos.
  4. Em cada janela de horário (padrão: 18:00, 19:00 e 20:00) clica em "Reservar" no serviço
     escolhido, repetindo a cada poucos segundos enquanto aparecer "lotado".
  5. Quando o formulário de reserva abre: alarme contínuo até alguém apertar Enter, janela
     na frente, cópia da página em ./snapshots. Uma pessoa termina a reserva.

Ele NÃO faz login sozinho, NÃO resolve captcha e NÃO confirma a reserva.
Cada tentativa e o horário em que a vaga apareceu ficam registrados em ./historico.log.

Uso:
  uv run agendar_passaporte.py                       # Florianópolis, janelas 18h/19h/20h
  uv run agendar_passaporte.py --horas 18:00         # só às 18h
  uv run agendar_passaporte.py --servico Florianopolis --servico "Consulado Curitiba"
  uv run agendar_passaporte.py --agora               # tenta já (teste)
  uv run agendar_passaporte.py --testar-sons         # toca todos os avisos e sai
"""

from __future__ import annotations

import argparse
import datetime as dt
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

from playwright.sync_api import Error as PWError
from playwright.sync_api import TimeoutError as PWTimeout

BASE = "https://prenotami.esteri.it"
# Empacotado como .exe (PyInstaller): arquivos ficam ao lado do .exe, não na pasta temporária
CONGELADO = getattr(sys, "frozen", False)
AQUI = Path(sys.executable).resolve().parent if CONGELADO else Path(__file__).resolve().parent
# No Windows o perfil fica fora de Documentos/Área de Trabalho (que o OneDrive costuma sincronizar)
PERFIL = (Path(os.environ["LOCALAPPDATA"]) / "AgendarPassaporte" / "perfil-chrome"
          if sys.platform == "win32" and os.environ.get("LOCALAPPDATA") else AQUI / "perfil-chrome")
SNAPSHOTS = AQUI / "snapshots"
HISTORICO = AQUI / "historico.log"

SERVICOS_CONHECIDOS = {
    "florianopolis": "Agendamento serviço Passaporte Florianopolis",
    "curitiba": "Passaporte Consulado Curitiba",
}


# --------------------------------------------------------------------------- log

def log(msg: str) -> None:
    linha = f"[{dt.datetime.now():%Y-%m-%d %H:%M:%S}] {msg}"
    print(linha, flush=True)
    with HISTORICO.open("a", encoding="utf-8") as f:
        f.write(linha + "\n")


# -------------------------------------------------------------- sistema (Mac/Windows)

WINDOWS = sys.platform == "win32"
MAC = sys.platform == "darwin"

# Sons equivalentes: nome no macOS -> arquivo em C:\Windows\Media
SONS_WIN = {
    "Hero": "tada.wav",
    "Glass": "Alarm01.wav",
    "Submarine": "Ring02.wav",
    "Pop": "Windows Notify Calendar.wav",
    "Ping": "Windows Notify Email.wav",
    "Tink": "Windows Navigation Start.wav",
    "Basso": "Windows Critical Stop.wav",
    "Purr": "Windows Notify System Generic.wav",
    "Funk": "Windows Exclamation.wav",
    "Sosumi": "Windows Error.wav",
}

# PowerShell que fala em português (usa a voz pt-BR do Windows, se houver)
_PS_FALAR = (
    "Add-Type -AssemblyName System.Speech;"
    "$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;"
    "$v=$s.GetInstalledVoices()|?{$_.VoiceInfo.Culture.Name -eq 'pt-BR'}|select -First 1;"
    "if($v){$s.SelectVoice($v.VoiceInfo.Name)};$s.Volume=100;$s.Rate=0;$s.Speak($env:FALA)"
)


def tocar_som(nome: str) -> None:
    """Toca um som do sistema e espera terminar."""
    if MAC:
        subprocess.run(["afplay", f"/System/Library/Sounds/{nome}.aiff"], check=False)
    elif WINDOWS:
        import winsound
        arq = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Media" / SONS_WIN.get(nome, "")
        if arq.is_file():
            winsound.PlaySound(str(arq), winsound.SND_FILENAME)
        else:
            winsound.Beep(880, 200)
    else:
        print("\a", end="", flush=True)


def falar(texto: str) -> None:
    """Fala o texto em português e espera terminar."""
    if MAC:
        subprocess.run(["say", "-v", "Luciana", texto], check=False)
    elif WINDOWS:
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", _PS_FALAR],
                       env={**os.environ, "FALA": texto}, check=False,
                       creationflags=subprocess.CREATE_NO_WINDOW)


def bipe(freq: int, ms: int) -> None:
    if WINDOWS:
        import winsound
        winsound.Beep(freq, ms)
    else:
        tocar_som("Tink")


def manter_pc_acordado() -> None:
    """Impede o computador de dormir enquanto o script roda (a tela pode apagar)."""
    if MAC:
        subprocess.Popen(["caffeinate", "-i", "-s", "-w", str(os.getpid())])
    elif WINDOWS:
        import ctypes
        from ctypes import wintypes as wt
        k = ctypes.windll.kernel32
        ES_CONTINUOUS, ES_SYSTEM_REQUIRED = 0x80000000, 0x00000001
        k.SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)
        # Desliga a "Edição Rápida" do console: clicar na janela pausaria o script até apertar Esc.
        h, modo = k.GetStdHandle(-10), wt.DWORD()
        if k.GetConsoleMode(h, ctypes.byref(modo)):
            k.SetConsoleMode(h, (modo.value & ~0x0040) | 0x0080)


def acordar_tela() -> None:
    if MAC:
        subprocess.Popen(["caffeinate", "-u", "-t", "15"])
    elif WINDOWS:
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(0x00000002)  # ES_DISPLAY_REQUIRED (uma vez)
        u = ctypes.windll.user32
        u.mouse_event(0x0001, 1, 0, 0, 0)   # mexe o mouse 1px e volta: liga o monitor
        u.mouse_event(0x0001, -1, 0, 0, 0)


def _pids_do_navegador() -> set[int]:
    """PIDs dos processos do Chrome/Edge abertos com o nosso perfil."""
    if MAC:
        out = subprocess.run(["pgrep", "-f", f"user-data-dir={PERFIL}"], capture_output=True, text=True).stdout
        return {int(x) for x in out.split()}
    if WINDOWS:
        ps = ("Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' or Name='msedge.exe'\" | "
              "?{$_.CommandLine -like '*" + PERFIL.name + "*'} | %{$_.ProcessId}")
        out = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps],
                             capture_output=True, text=True, creationflags=subprocess.CREATE_NO_WINDOW).stdout
        return {int(x) for x in out.split() if x.isdigit()}
    return set()


def janela_para_frente_so() -> None:
    """Coloca a janela do navegador do script na frente de todas as outras (nível do sistema)."""
    pids = _pids_do_navegador()
    if not pids:
        return
    if MAC:
        # ativa pelo PID exato (o Chrome pessoal do usuário é o mesmo app e não pode ser confundido)
        subprocess.run(["osascript", "-l", "JavaScript", "-e",
                        'ObjC.import("AppKit"); $.NSRunningApplication'
                        f'.runningApplicationWithProcessIdentifier({min(pids)}).activateWithOptions(3)'],
                       capture_output=True, check=False)
    elif WINDOWS:
        import ctypes
        from ctypes import wintypes as wt
        u = ctypes.windll.user32
        achadas: list[int] = []

        @ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
        def cada(hwnd, _):
            pid = wt.DWORD()
            u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value in pids and u.GetWindowTextLengthW(hwnd) > 0:
                cls = ctypes.create_unicode_buffer(64)
                u.GetClassNameW(hwnd, cls, 64)
                if cls.value == "Chrome_WidgetWin_1" and (u.IsWindowVisible(hwnd) or u.IsIconic(hwnd)):
                    achadas.append(hwnd)
            return True

        u.EnumWindows(cada, 0)
        for hwnd in achadas[:1]:
            u.ShowWindow(hwnd, 9)                 # SW_RESTORE
            u.keybd_event(0x12, 0, 0, 0)          # aperta e solta Alt: o Windows libera
            u.keybd_event(0x12, 0, 2, 0)          # trocar a janela da frente
            u.SetForegroundWindow(hwnd)
            u.SetWindowPos(hwnd, -1, 0, 0, 0, 0, 0x0003)  # "sempre no topo" por um instante...
            u.SetWindowPos(hwnd, -2, 0, 0, 0, 0, 0x0003)  # ...e volta ao normal


def ler_com_timeout(pergunta: str, segundos: int) -> str | None:
    """Lê uma linha do teclado; desiste depois de `segundos` (retorna None)."""
    print(pergunta, end="", flush=True)
    fim = time.monotonic() + segundos
    if WINDOWS:
        import msvcrt
        buf = ""
        while time.monotonic() < fim:
            while msvcrt.kbhit():
                ch = msvcrt.getwche()
                if ch in "\r\n":
                    print()
                    return buf.strip()
                if ch == "\b":
                    buf = buf[:-1]
                else:
                    buf += ch
            time.sleep(0.05)
        print()
        return None
    import select
    pronto, _, _ = select.select([sys.stdin], [], [], segundos)
    if not pronto:
        print()
        return None
    return sys.stdin.readline().strip()


# ------------------------------------------------------------------------- sons

class Som:
    """Avisos sonoros: som do sistema + voz em português (macOS e Windows)."""

    def __init__(self, ligado: bool = True, volume: int | None = None) -> None:
        self.ligado = ligado
        self.volume = volume
        self._alarme_parar = threading.Event()

    def _tocar(self, sons: list[str], fala: str | None = None, esperar: bool = False) -> None:
        if not self.ligado:
            return

        def tocar():
            try:
                for s in sons:
                    tocar_som(s)
                if fala:
                    falar(fala)
            except Exception as e:  # som nunca pode derrubar o script
                print(f"(erro de som: {e})", flush=True)

        tocar() if esperar else threading.Thread(target=tocar, daemon=True).start()

    def _garantir_volume(self) -> None:
        if self.volume is not None and MAC:
            subprocess.run(["osascript", "-e", f"set volume output volume {self.volume} without output muted"],
                           check=False)

    # -- eventos
    def iniciado(self):        self._tocar(["Hero"], "Assistente do passaporte ligado.")
    def fazer_login(self):     self._tocar(["Submarine"], "Por favor, faça o login no Prenotami.")
    def logado(self):          self._tocar(["Pop"], "Login feito.")
    def faltam(self, txt):     self._tocar(["Ping"], txt)
    def comecando(self):       self._tocar(["Hero"], "Começando as tentativas!")
    def tique(self):           self._tocar(["Tink"])
    def sessao_caiu(self):     self._tocar(["Basso", "Basso"], "Atenção! A sessão caiu. Faça o login de novo.")
    def janela_fim(self, h):   self._tocar(["Purr"], f"Sem vaga na janela das {h}.")
    def fim_sem_vaga(self):    self._tocar(["Funk"], "Hoje não apareceu vaga. Tente amanhã.")
    def erro(self):            self._tocar(["Sosumi"], "Algo deu errado. Olhe a tela.")
    def desafio(self):         self._tocar(["Glass"], "O site pediu uma verificação. Resolva na tela do navegador.")
    def reservado(self):       self._tocar(["Hero"], "Parabéns! Reserva feita.", esperar=True)

    def contagem(self, n: int) -> None:
        if not self.ligado:
            return
        if WINDOWS:  # a voz do Windows demora ~1 s para começar: na contagem, só bipe
            threading.Thread(target=bipe, args=(1000 if n > 1 else 1400, 150), daemon=True).start()
        else:
            self._tocar([], str(n))

    def vaga_aberta(self, max_min: int = 30) -> None:
        """Toca sem parar até parar_alarme() ser chamado (ou `max_min` minutos)."""
        if not self.ligado:
            return
        self._garantir_volume()
        self._alarme_parar.clear()
        limite = time.monotonic() + max_min * 60

        def loop():
            while not self._alarme_parar.is_set() and time.monotonic() < limite:
                self._tocar(["Glass", "Glass"], "Vaga aberta! Termine a reserva agora!", esperar=True)
                self._alarme_parar.wait(1.0)

        threading.Thread(target=loop, daemon=True).start()

    def parar_alarme(self) -> None:
        self._alarme_parar.set()

    def testar(self) -> None:
        print("Tocando cada aviso...")
        for nome, f in [("iniciado", self.iniciado), ("fazer login", self.fazer_login), ("logado", self.logado),
                        ("faltam 5 min", lambda: self.faltam("Faltam cinco minutos.")),
                        ("contagem", lambda: [self.contagem(n) or time.sleep(1) for n in (3, 2, 1)]),
                        ("começando", self.comecando), ("tique de tentativa", self.tique),
                        ("sessão caiu", self.sessao_caiu), ("fim da janela", lambda: self.janela_fim("18 horas")),
                        ("fim sem vaga", self.fim_sem_vaga), ("erro", self.erro),
                        ("verificação do site", self.desafio)]:
            print(f"  - {nome}", flush=True)
            f()
            time.sleep(5)
        print("  - VAGA ABERTA (aperte Enter para parar)", flush=True)
        self.vaga_aberta()
        ler_com_timeout("", 600)
        self.parar_alarme()


# ------------------------------------------------------------------- navegador

def logado(page) -> bool:
    return page.locator("text=Desconectar").count() > 0 or page.locator("text=Logout").count() > 0


def trazer_para_frente(page) -> None:
    """Desminimiza a janela do navegador, acorda a tela e coloca o navegador na frente de tudo."""
    try:
        cdp = page.context.new_cdp_session(page)
        wid = cdp.send("Browser.getWindowForTarget")["windowId"]
        cdp.send("Browser.setWindowBounds", {"windowId": wid, "bounds": {"windowState": "normal"}})
        cdp.detach()
    except Exception:
        pass
    try:
        page.bring_to_front()
    except Exception:
        pass
    try:
        acordar_tela()
        janela_para_frente_so()
    except Exception as e:
        log(f"(não consegui trazer a janela para frente: {e})")


def esperar_login(page, som: Som, ate: dt.datetime | None = None) -> bool:
    """Espera alguém logar. Retorna False se `ate` passar sem login."""
    try:
        page.goto(f"{BASE}/Services", wait_until="domcontentloaded")
    except PWError as e:
        if page.is_closed():
            raise
        log(f"site lento ao abrir /Services: {str(e).splitlines()[0][:120]}")
    if logado(page):
        log("Sessão já está logada.")
        return True
    log(">>> Faça o login na janela do Chrome. Aguardando...")
    ultimo_aviso = 0.0
    while not logado(page):
        if ate and dt.datetime.now() >= ate:
            log("Ninguém fez login a tempo.")
            return False
        if time.monotonic() - ultimo_aviso > 60:  # relembra a cada minuto
            trazer_para_frente(page)
            som.fazer_login()
            ultimo_aviso = time.monotonic()
        time.sleep(2)
    log("Login detectado.")
    Sessao.login_em = dt.datetime.now()
    Sessao.caiu = False
    som.logado()
    return True


def fechar_aviso(page) -> None:
    btn = page.locator(".jconfirm-box .jconfirm-buttons button").first
    if btn.count():
        try:
            btn.click(timeout=1000)
        except Exception:
            pass


# serviço -> "/Services/Booking/NNNN", descoberto na tabela na 1ª tentativa
_LINKS: dict[str, str] = {}
PALAVRAS_LOTADO = ("booked", "esgot", "occupat", "disponív", "disponibil", "prenotat", "não há", "non ci sono",
                   "not available")


def _descobrir_link(page, servico: str) -> str:
    """Acha o link de reserva do serviço na tabela de /Services. Retorna 'ok', 'lotado' ou 'erro'."""
    linha = page.locator("table tbody tr", has_text=servico).first
    try:
        linha.wait_for(timeout=20000)  # a tabela chega por AJAX, ~0,5 s depois da página
    except PWTimeout:
        log(f"Serviço '{servico}' não apareceu na tabela.")
        return "erro"
    link = linha.locator("a[href*='/Services/Booking/']").first
    if not link.count():  # "Calendário de reservas ainda não disponível", "Reserva já efetuada"...
        log(f"Serviço '{servico}' sem botão Reservar: {' '.join(linha.inner_text().split())[:150]}")
        return "lotado"
    _LINKS[servico] = link.get_attribute("href")
    log(f"Link de reserva de '{servico}': {_LINKS[servico]}")
    return "ok"


def tentar_reservar(page, servico: str) -> str:
    """Retorna 'ok' (formulário aberto), 'lotado', 'sessao', 'desafio' (captcha/página fora do site) ou 'erro'.

    No site real o botão Reservar é só um link para /Services/Booking/NNNN. Sem vaga, o servidor
    responde 302 -> /Services com a mensagem no campo oculto #WlNotAvailable (e um aviso jconfirm).
    Por isso, depois da 1ª vez, vamos direto ao link: não precisa esperar a tabela carregar.
    """
    try:
        if servico not in _LINKS:
            page.goto(f"{BASE}/Services", wait_until="domcontentloaded")
            if not page.url.startswith(BASE):
                return "desafio"
            if not logado(page):
                return "sessao"
            r = _descobrir_link(page, servico)
            if r != "ok":
                return r
        resp = page.goto(BASE + _LINKS[servico], wait_until="domcontentloaded", referer=f"{BASE}/Services")
    except PWError as e:
        if page.is_closed():
            raise
        log(f"site não respondeu: {str(e).splitlines()[0][:150]}")
        return "erro"

    if not page.url.startswith(BASE):
        return "desafio"
    if resp is not None and resp.status >= 400:  # site sobrecarregado (503 etc.): não é vaga
        log(f"site respondeu {resp.status} em {page.url}")
        return "erro"
    if "/Services/Booking" in page.url:
        page.wait_for_timeout(500)  # dá tempo de um eventual aviso aparecer na própria página
        aviso = page.locator(".jconfirm-box")
        if aviso.count() and aviso.first.is_visible():
            texto = " ".join(aviso.first.inner_text().split())
            fechar_aviso(page)
            if any(p in texto.lower() for p in PALAVRAS_LOTADO):
                return "lotado"
            log(f"Aviso na página de reserva: {texto[:200]}")
        return "ok"
    if not logado(page):
        return "sessao"
    wl = page.locator("#WlNotAvailable")
    msg = (wl.first.input_value() if wl.count() else "").strip()
    if msg:
        if not any(p in msg.lower() for p in PALAVRAS_LOTADO):
            log(f"Mensagem nova do site (tratada como lotado): {msg[:200]}")
        return "lotado"
    log(f"Voltou para {page.url} sem mensagem de lotado.")
    return "erro"


def salvar_snapshot(page) -> Path:
    SNAPSHOTS.mkdir(exist_ok=True)
    nome = SNAPSHOTS / f"booking-{dt.datetime.now():%Y%m%d-%H%M%S}"
    nome.with_suffix(".html").write_text(page.content(), encoding="utf-8")
    page.screenshot(path=str(nome.with_suffix(".png")), full_page=True)
    return nome


# ---------------------------------------------------------------------- horário

def proxima_janela(horas: list[str], agora: dt.datetime, janela_min: int) -> dt.datetime:
    """Início da próxima janela (hoje ou amanhã) que ainda não terminou."""
    candidatos = []
    for dia in (0, 1):
        base = agora + dt.timedelta(days=dia)
        for h in horas:
            p = list(map(int, h.split(":"))) + [0]
            inicio = base.replace(hour=p[0], minute=p[1], second=p[2], microsecond=0)
            if inicio + dt.timedelta(minutes=janela_min) > agora:
                candidatos.append(inicio)
    return min(candidatos)


def descrever_cookies(page) -> str:
    """Nome + validade dos cookies do Prenot@mi (nunca o valor), para estudar quando a sessão expira."""
    partes = []
    for c in page.context.cookies(BASE):
        exp = c.get("expires", -1)
        quando = "sessão" if exp in (-1, None) or exp <= 0 else f"{dt.datetime.fromtimestamp(exp):%d/%m %H:%M}"
        partes.append(f"{c['name']}→{quando}")
    return ", ".join(sorted(partes)) or "(nenhum)"


class Sessao:
    """Guarda quando foi o login, para medir quanto tempo a sessão sobrevive."""
    login_em: dt.datetime | None = None
    caiu: bool = False


def manter_logado_ate(nav, som: Som, alvo: dt.datetime, a_cada_min: int, silencio: tuple[int, int]) -> None:
    """Fora das janelas: recarrega /Services a cada `a_cada_min` min para a sessão não expirar.
    Se cair, registra quanto tempo durou e (fora do horário de silêncio) pede login por voz."""
    if a_cada_min <= 0:
        while (falta := (alvo - dt.datetime.now()).total_seconds()) > 0:
            time.sleep(min(falta, 30))
        return
    log(f"Mantendo a sessão viva (refresh a cada {a_cada_min} min) até {alvo:%d/%m %H:%M}.")
    proximo = dt.datetime.now()
    while dt.datetime.now() < alvo:
        if dt.datetime.now() >= proximo:
            proximo = dt.datetime.now() + dt.timedelta(minutes=a_cada_min)
            try:
                page = nav.page()
                page.goto(f"{BASE}/Services", wait_until="domcontentloaded")
                ok = logado(page)
            except Exception as e:
                log(f"refresh falhou: {type(e).__name__}: {str(e).splitlines()[0][:150]}")
                if not nav.saudavel():
                    nav.resetar()
                continue
            duracao = (f"{(dt.datetime.now() - Sessao.login_em).total_seconds() / 3600:.1f}h desde o login"
                       if Sessao.login_em else "login anterior ao início do script")
            if ok:
                Sessao.caiu = False
                log(f"refresh ok ({duracao}). Cookies: {descrever_cookies(page)}")
            elif Sessao.caiu:
                log("ainda sem login.")
            else:
                Sessao.caiu = True
                log(f"SESSÃO CAIU ({duracao}). Cookies: {descrever_cookies(page)}")
                Sessao.login_em = None
                h = dt.datetime.now().hour
                ini, fim = silencio
                em_silencio = (ini <= h or h < fim) if ini > fim else (ini <= h < fim)
                if em_silencio:
                    log("Horário de silêncio: o login será pedido na preparação da próxima janela.")
                else:
                    trazer_para_frente(page)
                    som.sessao_caiu()
                    esperar_login(page, som, ate=alvo)
        time.sleep(min(30, max(0.0, (alvo - dt.datetime.now()).total_seconds())))


def aguardar_ate(page, som: Som, alvo: dt.datetime, keepalive_s: int) -> None:
    """Espera até `alvo` mantendo a sessão viva e avisando por som (5 min, 1 min, contagem de 5 s)."""
    log(f"Aguardando até {alvo:%H:%M:%S}.")
    ultimo_keep = time.monotonic()
    avisados: set[str] = set()
    while True:
        falta = (alvo - dt.datetime.now()).total_seconds()
        if falta <= 0:
            return
        if 240 < falta <= 300 and "5m" not in avisados:
            som.faltam("Faltam cinco minutos. Fique perto do computador.")
            avisados.add("5m")
        if falta <= 60 and "1m" not in avisados:
            avisados.add("1m")
            som.faltam("Falta um minuto.")
            page.goto(f"{BASE}/Services", wait_until="domcontentloaded")  # página fresca
            if not logado(page):
                som.sessao_caiu()
                esperar_login(page, som, ate=alvo + dt.timedelta(minutes=5))
            log("Página de serviços recarregada, pronta.")
            continue
        if falta <= 5:
            n = int(falta + 0.999)
            if f"c{n}" not in avisados:
                avisados.add(f"c{n}")
                som.contagem(n)
            time.sleep(0.05)
            continue
        if time.monotonic() - ultimo_keep >= keepalive_s and falta > 90:
            page.goto(f"{BASE}/Services", wait_until="domcontentloaded")
            if not logado(page):
                som.sessao_caiu()
                esperar_login(page, som, ate=alvo)
            log(f"keepalive ok - faltam {int(falta // 60)} min")
            ultimo_keep = time.monotonic()
        time.sleep(0.5)


def rodar_janela(page, som: Som, servicos: list[str], ate: dt.datetime, intervalo: float, tique: bool,
                 alarme_min: int) -> str:
    """Tenta até `ate`. Retorna 'reservado', 'nao_reservado' (abriu mas não concluíram) ou 'sem_vaga'."""
    som.comecando()
    tentativa = 0
    ultimo_erro = 0.0
    while dt.datetime.now() < ate:
        for servico in servicos:
            tentativa += 1
            r = tentar_reservar(page, servico)
            log(f"tentativa {tentativa} [{servico}]: {r}")
            if r == "ok":
                log(f">>> VAGA ABERTA em '{servico}'. Termine a reserva no Chrome AGORA. <<<")
                trazer_para_frente(page)
                som.vaga_aberta(max_min=alarme_min)
                try:
                    destino = salvar_snapshot(page)
                    log(f"Cópia da página salva em {destino}.html/.png")
                except Exception as e:  # snapshot é bônus
                    log(f"(não consegui salvar snapshot: {e})")
                ler_com_timeout("\n>>> Aperte Enter aqui para PARAR O ALARME... ", alarme_min * 60)
                som.parar_alarme()
                resp = ler_com_timeout("Conseguiu reservar? (s/n) ", 30 * 60)
                if resp and resp.lower().startswith("s"):
                    return "reservado"
                log("Reserva não concluída. Continuando.")
                return "nao_reservado"
            if r == "sessao":
                som.sessao_caiu()
                if not esperar_login(page, som, ate=ate):
                    return "sem_vaga"
            elif r == "desafio":
                log(f"Página fora do Prenot@mi (captcha?): {page.url[:150]}. Esperando alguém resolver.")
                ultimo = 0.0
                while not page.url.startswith(BASE) and dt.datetime.now() < ate:
                    if time.monotonic() - ultimo > 60:
                        trazer_para_frente(page)
                        som.desafio()
                        ultimo = time.monotonic()
                    page.wait_for_timeout(1000)  # (time.sleep não atualizaria page.url)
            elif r == "erro":
                if time.monotonic() - ultimo_erro > 60:  # no máximo uma voz por minuto
                    som.erro()
                    ultimo_erro = time.monotonic()
            elif tique:
                som.tique()
            time.sleep(intervalo)
    return "sem_vaga"


# ------------------------------------------------------------------------- main

def resolver_servicos(nomes: list[str]) -> list[str]:
    return [SERVICOS_CONHECIDOS.get(n.lower(), n) for n in nomes] or [SERVICOS_CONHECIDOS["florianopolis"]]


class Navegador:
    """Mantém um Chrome aberto e o reabre se alguém fechar a janela ou ele travar."""

    def __init__(self, pw) -> None:
        self.pw = pw
        self.ctx = None
        self._page = None

    def page(self):
        if self._page is not None and not self._page.is_closed():
            return self._page
        if self.ctx is not None:
            try:
                self._page = self.ctx.new_page()
                return self._page
            except Exception:
                self.ctx = None
        PERFIL.mkdir(parents=True, exist_ok=True)
        for canal in ("chrome", "msedge"):  # sem Chrome instalado, usa o Edge (vem no Windows)
            try:
                log(f"Abrindo o navegador ({canal}).")
                self.ctx = self.pw.chromium.launch_persistent_context(
                    str(PERFIL), channel=canal, headless=False, locale="pt-BR",
                    viewport={"width": 1280, "height": 900},
                )
                break
            except Exception as e:
                log(f"Não deu para abrir {canal}: {str(e).splitlines()[0]}")
        else:
            raise RuntimeError("Nenhum navegador (Chrome ou Edge) pôde ser aberto.")
        self._page = self.ctx.pages[0] if self.ctx.pages else self.ctx.new_page()
        return self._page

    def saudavel(self) -> bool:
        """O navegador ainda responde? (fechar um navegador vivo derruba o login: o cookie é de sessão)"""
        try:
            return self._page is not None and not self._page.is_closed() and self._page.evaluate("1") == 1
        except Exception:
            return False

    def resetar(self) -> None:
        try:
            if self.ctx:
                self.ctx.close()
        except Exception:
            pass
        self.ctx = self._page = None

    def fechar(self) -> None:
        self.resetar()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--servico", action="append", default=[],
                    help="'florianopolis', 'curitiba' ou texto da linha na tabela. Pode repetir. (padrão: florianopolis)")
    ap.add_argument("--horas", nargs="+", default=["18:00", "19:00", "20:00"],
                    help="Horários prováveis de abertura, todo dia (padrão: 18:00 19:00 20:00)")
    ap.add_argument("--preparo", type=int, default=15,
                    help="Minutos antes de cada horário para abrir o site e conferir o login (padrão: 15)")
    ap.add_argument("--antes", type=float, default=1.0, help="Segundos antes de cada horário para começar")
    ap.add_argument("--janela", type=int, default=10, help="Minutos tentando depois de cada horário")
    ap.add_argument("--intervalo", type=float, default=3.0,
                    help="Segundos entre tentativas (não diminua muito: o site pode bloquear a conta)")
    ap.add_argument("--keepalive", type=int, default=240,
                    help="Segundos entre recargas na reta final antes de cada horário")
    ap.add_argument("--refresh-min", type=float, default=4,
                    help="Minutos entre recargas no resto do dia, para o login não expirar (0 = desliga). "
                         "O cookie de login do site vence ~7 min depois do último acesso.")
    ap.add_argument("--silencio", default="22-8",
                    help="Horas em que, se a sessão cair, não toca aviso (padrão: 22-8)")
    ap.add_argument("--alarme-min", type=int, default=30, help="Minutos máximos de alarme de vaga aberta")
    ap.add_argument("--agora", action="store_true", help="Não espera horário: tenta por --janela minutos (teste)")
    ap.add_argument("--sem-som", action="store_true", help="Desliga os avisos sonoros")
    ap.add_argument("--tique", action="store_true", help="Faz um 'tic' a cada tentativa")
    ap.add_argument("--volume", type=int, help="(macOS) sobe o volume para este valor (0-100) quando abrir vaga")
    ap.add_argument("--testar-sons", action="store_true", help="Toca todos os avisos e sai")
    args = ap.parse_args()

    som = Som(ligado=not args.sem_som, volume=args.volume)
    if args.testar_sons:
        som.testar()
        return

    manter_pc_acordado()

    from playwright.sync_api import sync_playwright

    servicos = resolver_servicos(args.servico)
    silencio = tuple(int(x) for x in args.silencio.split("-"))
    log(f"Iniciado. Serviços: {servicos}. Horários diários: {args.horas}.")
    som.iniciado()

    with sync_playwright() as pw:
        nav = Navegador(pw)
        esperar_login(nav.page(), som)  # login inicial, enquanto alguém está no computador
        log(f"Cookies após login: {descrever_cookies(nav.page())}")

        if args.agora:
            fim = dt.datetime.now() + dt.timedelta(minutes=args.janela)
            r = rodar_janela(nav.page(), som, servicos, fim, args.intervalo, args.tique, args.alarme_min)
            log(f"Teste terminado: {r}")
            nav.fechar()
            return

        falhas_seguidas = 0
        while True:
            inicio = proxima_janela(args.horas, dt.datetime.now(), args.janela)
            fim = inicio + dt.timedelta(minutes=args.janela)
            log(f"Próxima janela: {inicio:%d/%m %H:%M} até {fim:%H:%M}.")
            manter_logado_ate(nav, som, inicio - dt.timedelta(minutes=args.preparo), args.refresh_min, silencio)
            try:
                page = nav.page()
                log(f"Preparando para a janela das {inicio:%H:%M}.")
                if not esperar_login(page, som, ate=fim):
                    som.janela_fim(f"{inicio:%H} horas")
                    continue
                aguardar_ate(page, som, inicio - dt.timedelta(seconds=args.antes), args.keepalive)
                log(f"Janela das {inicio:%H:%M} até {fim:%H:%M}.")
                r = rodar_janela(page, som, servicos, fim, args.intervalo, args.tique, args.alarme_min)
                falhas_seguidas = 0
            except Exception as e:  # navegador fechado, rede caiu etc.: reabre e segue
                falhas_seguidas += 1
                log(f"Erro na janela das {inicio:%H:%M}: {type(e).__name__}: {str(e).splitlines()[0][:150]}")
                som.erro()
                if not nav.saudavel():
                    nav.resetar()
                if dt.datetime.now() < fim and falhas_seguidas < 3:
                    time.sleep(5)
                    continue  # ainda dá tempo: tenta de novo a mesma janela
                time.sleep(60)
                continue

            if r == "reservado":
                log("RESERVA FEITA. Encerrando.")
                som.reservado()
                break
            if r == "sem_vaga":
                log(f"Sem vaga na janela das {inicio:%H:%M}.")
                som.janela_fim(f"{inicio:%H} horas")
        nav.fechar()


def configurar_exe() -> None:
    """Só no .exe, na primeira vez: atalho na Área de Trabalho e, se quiser, início automático."""
    marca = PERFIL.parent / "atalhos-criados"
    if marca.exists():
        return
    exe = sys.executable
    ps = (
        "$ws=New-Object -ComObject WScript.Shell;"
        "function A($d,$e,$a){$l=$ws.CreateShortcut($d);$l.TargetPath=$env:EXE;$l.Arguments=$a;"
        "$l.WorkingDirectory=(Split-Path $env:EXE);$l.WindowStyle=$e;$l.Save()};"
        "$m=[Environment]::GetFolderPath('Desktop');"
        "A ($m+'\\Agendar Passaporte.lnk') 1 '';"
        "A ($m+'\\Testar Sons do Passaporte.lnk') 1 '--testar-sons';"
        "if($env:AUTO -eq '1'){A ([Environment]::GetFolderPath('Startup')+'\\Agendar Passaporte.lnk') 7 ''}"
    )
    r = input("Iniciar o assistente sozinho quando o computador ligar? (s/n) ").strip().lower()
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], check=False,
                   env={**os.environ, "EXE": exe, "AUTO": "1" if r.startswith("s") else "0"})
    print("Atalhos 'Agendar Passaporte' e 'Testar Sons do Passaporte' criados na Área de Trabalho.")
    marca.parent.mkdir(parents=True, exist_ok=True)
    marca.touch()


if __name__ == "__main__":
    if not (CONGELADO and WINDOWS):
        main()
    else:
        # .exe com dois cliques: a janela não pode sumir sem a pessoa ler o que aconteceu
        import ctypes
        ctypes.windll.kernel32.SetConsoleTitleW("Assistente do Passaporte - NAO FECHE ESTA JANELA (pode minimizar)")
        try:
            if len(sys.argv) == 1:
                configurar_exe()
            main()
        except KeyboardInterrupt:
            pass
        except Exception as e:
            log(f"ERRO: {type(e).__name__}: {e}")
            print("\nTire uma foto desta tela e mande para quem instalou.")
        input("\nO assistente parou. Aperte Enter para fechar.")
