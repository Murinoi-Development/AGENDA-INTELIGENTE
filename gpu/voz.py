"""Assistente por voz na GPU, só com programas abertos: Ollama pensa, faster-whisper ouve e Kokoro fala.

Nada é gravado: o áudio e os textos passam só pela memória. As ações acontecem na agenda, nunca aqui.
"""
import base64
import io
import os
import re
import subprocess
import threading
import time
import unicodedata
import wave

import httpx
import numpy as np

CEREBRO = os.environ.get("CEREBRO", "qwen2.5:7b")
OUVIDO = os.environ.get("OUVIDO", "large-v3-turbo")
BOCA = os.environ.get("BOCA", "/voz")  # pasta com o Kokoro e as vozes
TIMBRE = os.environ.get("TIMBRE", "pf_dora")  # voz feminina brasileira
LINHAS = int(os.environ.get("LINHAS", "4"))
OLLAMA = "http://127.0.0.1:11434"
TAXA = 16000


REGISTRO = "/tmp/ollama.log"


def aviso(texto):
    print(texto, flush=True)


def trazer(origem, destino, linhas=16, bloco=32 * 1024 * 1024):
    """Copia o modelo para o disco local, em paralelo. Na nuvem, ler a imagem aos poucos deixava a partida lenta demais."""
    from concurrent.futures import ThreadPoolExecutor
    from pathlib import Path

    origem, destino, partes = Path(origem), Path(destino), []
    for arquivo in (a for a in origem.rglob("*") if a.is_file()):
        novo, tamanho = destino / arquivo.relative_to(origem), arquivo.stat().st_size
        novo.parent.mkdir(parents=True, exist_ok=True)
        with open(novo, "wb") as f:
            f.truncate(tamanho)
        partes += [(arquivo, novo, i) for i in range(0, tamanho, bloco)]

    def copiar(parte):
        de, para, inicio = parte
        with open(de, "rb") as d, open(para, "r+b") as p:
            d.seek(inicio)
            p.seek(inicio)
            p.write(d.read(bloco))

    with ThreadPoolExecutor(linhas) as grupo:
        list(grupo.map(copiar, partes))
    return sum(a.stat().st_size for a in destino.rglob("*") if a.is_file())


def ligar_ollama():
    ambiente = {k: v for k, v in os.environ.items() if k != "LD_LIBRARY_PATH"}
    ambiente = {"OLLAMA_CONTEXT_LENGTH": "12288", "OLLAMA_KEEP_ALIVE": "-1", "OLLAMA_NUM_PARALLEL": "1", "OLLAMA_FLASH_ATTENTION": "1", **ambiente}
    if os.environ.get("CEREBRO_LOCAL"):
        inicio = time.monotonic()
        total = trazer(os.environ["OLLAMA_MODELS"], os.environ["CEREBRO_LOCAL"])
        ambiente["OLLAMA_MODELS"] = os.environ["CEREBRO_LOCAL"]
        aviso(f"Cérebro copiado: {total / 1e9:.1f} GB em {time.monotonic() - inicio:.0f} s")
    processo = subprocess.Popen(["ollama", "serve"], env=ambiente, stdout=open(REGISTRO, "wb"), stderr=subprocess.STDOUT)
    for _ in range(240):
        try:
            httpx.get(OLLAMA, timeout=2)
            return
        except httpx.HTTPError:
            if processo.poll() is not None:
                break
            time.sleep(0.25)
    raise RuntimeError("O Ollama não abriu.")


def trazer_ouvido():
    if not os.environ.get("OUVIDO_LOCAL"):
        return OUVIDO
    trazer(OUVIDO, os.environ["OUVIDO_LOCAL"], linhas=8)
    return os.environ["OUVIDO_LOCAL"]


def nome_da_placa():
    try:
        return subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], capture_output=True, text=True, timeout=20).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return ""


def fim_do_registro(linhas=25):
    try:
        with open(REGISTRO, errors="replace") as f:
            return "".join(f.readlines()[-linhas:])
    except OSError:
        return "(sem registro)"


def ler_wav(dados):
    """WAV de 16 bits para o formato do Whisper, sem depender de FFmpeg."""
    with wave.open(io.BytesIO(dados)) as w:
        if w.getsampwidth() != 2 or not 8000 <= w.getframerate() <= 48000 or w.getnframes() > 40 * w.getframerate():
            raise ValueError("Áudio inválido.")
        som = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768
        som, taxa = som.reshape(-1, w.getnchannels()).mean(axis=1), w.getframerate()
    if taxa == TAXA or not len(som):
        return som
    return np.interp(np.arange(0, len(som), taxa / TAXA), np.arange(len(som)), som).astype(np.float32)


def para_falar(texto):
    """A voz lê símbolos ao pé da letra: valores, horas e datas viram fala natural."""
    t = re.sub(r"https?://\S+", "", texto)
    t = "".join(c for c in t if unicodedata.category(c) not in ("So", "Cs", "Co") and c not in "*_#`•\u200d\ufe0f")

    def reais(m):
        inteiro, centavos = m[1].replace(".", ""), int(m[2] or 0)
        return f"{inteiro} {'real' if inteiro == '1' else 'reais'}" + (f" e {centavos} centavos" if centavos else "")

    def hora(m):
        h, minuto = int(m[1]), int(m[2] or 0)
        nome = {0: "meia-noite", 1: "uma hora", 2: "duas horas", 12: "meio-dia", 21: "vinte e uma horas", 22: "vinte e duas horas"}.get(h, f"{h} horas")
        if not minuto:
            return nome
        return f"{re.sub(' horas?$', '', nome)} e {'meia' if minuto == 30 else minuto}"

    t = re.sub(r"R\$\s?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?", reais, t)
    t = re.sub(r"\b([01]?\d|2[0-3])(?::([0-5]\d)|h([0-5]\d)?)\b(?!\w)", lambda m: hora((m[0], m[1], m[2] or m[3])), t)
    meses = "janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro".split()
    t = re.sub(r"\b(0?[1-9]|[12]\d|3[01])/(0?[1-9]|1[0-2])(?:/\d{2,4})?\b", lambda m: f"{int(m[1])} de {meses[int(m[2]) - 1]}", t)
    return re.sub(r"\s+", " ", t).strip()


class Boca:
    """Kokoro no PyTorch, que traz suporte compilado à B200; o ONNX Runtime ainda não traz."""

    def __init__(self, placa):
        import importlib.util
        import sys
        import types

        import torch
        from kokoro_onnx.tokenizer import Tokenizer
        from loguru import logger

        logger.remove()  # o Kokoro registraria cada frase falada
        # Só o modelo interessa. Abrir o pacote inteiro puxaria um dicionário de inglês que não usamos.
        pacote = types.ModuleType("kokoro")
        pacote.__path__ = list(importlib.util.find_spec("kokoro").submodule_search_locations)
        sys.modules["kokoro"] = pacote
        from kokoro.model import KModel

        torch.set_num_threads(LINHAS)  # na nuvem o contêiner enxerga todos os núcleos da máquina, e eles se atropelariam
        self.torch, self.pronuncia = torch, Tokenizer()
        self.modelo = KModel(repo_id="hexgrad/Kokoro-82M", config=f"{BOCA}/config.json", model=f"{BOCA}/kokoro-v1_0.pth").to("cuda" if placa else "cpu").eval()
        self.timbre = torch.from_numpy(np.load(f"{BOCA}/vozes.bin")[TIMBRE]).to(self.modelo.device)
        for frase in ("Tudo certo.", "Tudo certo. Pode falar comigo quando quiser, estou ouvindo."):
            self.criar(frase)  # as primeiras são lentas

    def criar(self, texto):
        from kokoro_onnx.chunker import split_phonemes

        partes = [self.modelo(p, self.timbre[len(p) - 1]).numpy() for p in split_phonemes(self.pronuncia.phonemize(texto, "pt-br"), 500)]
        return np.concatenate(partes) if partes else np.zeros(2400, np.float32)


def abrir_boca(na_placa=False):
    if na_placa:
        try:
            return Boca(True), "na placa"
        except Exception as e:
            aviso(f"A boca não rodou na placa: {str(e)[:300]}")
    return Boca(False), "no processador"


class Motor:
    def __init__(self, dispositivo="cuda"):
        from concurrent.futures import ThreadPoolExecutor

        inicio = time.monotonic()
        self.na_placa, self.vez = dispositivo == "cuda", threading.Lock()

        self.tempos = {}

        def parte(nome, montar):
            montar()
            self.tempos[nome.lower()] = round(time.monotonic() - inicio)
            aviso(f"{nome}: pronto em {self.tempos[nome.lower()]} s")

        def montar_boca():
            self.boca, self.onde = abrir_boca(self.na_placa)

        def montar_ouvido():
            from faster_whisper import WhisperModel

            self.ouvido = WhisperModel(trazer_ouvido(), device=dispositivo, compute_type="float16" if self.na_placa else "int8")
            # Barulho com o filtro desligado: obriga a placa a carregar tudo agora, e não na primeira fala.
            list(self.ouvido.transcribe(ler_wav(silencio()), language="pt", vad_filter=False, max_new_tokens=8)[0])

        def montar_cerebro():
            try:
                ligar_ollama()
                # A primeira chamada carrega o modelo na placa; melhor agora do que na primeira pergunta.
                self.pensar({"messages": [{"role": "user", "content": "Diga oi."}], "max_tokens": 5}, espera=240)
            except Exception:
                aviso("O cérebro não ligou. Registro do Ollama:\n" + fim_do_registro())
                raise

        # As três partes ligam ao mesmo tempo: a espera é a da mais demorada, não a soma.
        with ThreadPoolExecutor(3) as grupo:
            partes = [grupo.submit(parte, *p) for p in (("Cérebro", montar_cerebro), ("Fala", montar_boca), ("Ouvido", montar_ouvido))]
            for p in partes:
                p.result()
        self.ouvir(self.falar("Tudo pronto."))
        self.partida = round(time.monotonic() - inicio)
        self.placa = nome_da_placa() if self.na_placa else ""
        aviso(f"Partida: {self.partida} s, fala {self.onde}")

    def resumo(self):
        """O que o painel mostra em Ajustes."""
        try:
            uso = httpx.get(f"{OLLAMA}/api/ps", timeout=5).json()["models"][0]
            cerebro = uso["size_vram"] >= uso["size"] * 0.95
        except (httpx.HTTPError, LookupError):
            cerebro = False
        return {"placa": self.placa, "partida": self.partida, "tempos": self.tempos, "na_placa": {"cérebro": cerebro, "ouvido": self.na_placa, "fala": self.onde == "na placa"}}

    def pensar(self, corpo, espera=55):
        r = httpx.post(f"{OLLAMA}/v1/chat/completions", json={**corpo, "model": CEREBRO, "stream": False}, timeout=espera)
        r.raise_for_status()
        return r.json()

    def ouvir(self, wav, palavras=""):
        trechos, _ = self.ouvido.transcribe(ler_wav(wav), language="pt", beam_size=5, vad_filter=True, condition_on_previous_text=False,
                                            hotwords=palavras[:600] or None)
        # Em barulho sem fala, o Whisper inventa frases; ele mesmo avisa que não tem certeza.
        return " ".join(t.text.strip() for t in trechos if t.no_speech_prob < 0.6 or t.avg_logprob > -0.7).strip()

    def falar(self, texto):
        with self.vez:  # uma frase por vez, com todos os núcleos
            som = self.boca.criar(para_falar(texto) or "Tudo certo.")
        saida = io.BytesIO()
        with wave.open(saida, "wb") as w:
            w.setparams((1, 2, 24000, 0, "NONE", ""))
            w.writeframes((np.clip(som, -1, 1) * 32767).astype(np.int16).tobytes())
        return saida.getvalue()


def criar_api(motor):
    from fastapi import Body, FastAPI, HTTPException

    api, trava = FastAPI(docs_url=None, redoc_url=None, openapi_url=None), threading.Lock()
    resumo = motor.resumo()

    @api.post("/pronto")
    def pronto():
        return {"ok": True, **resumo}

    @api.post("/pensar")
    def pensar(corpo: dict = Body()):
        permitido = {k: corpo[k] for k in ("messages", "tools", "max_tokens", "temperature") if k in corpo}
        return motor.pensar(permitido)

    @api.post("/ouvir")
    def ouvir(audio: str = Body(max_length=4_000_000), palavras: str = Body("", max_length=2000)):
        try:
            wav = base64.b64decode(audio, validate=True)
            with trava:
                return {"texto": motor.ouvir(wav, palavras)}
        except (ValueError, EOFError, wave.Error):
            raise HTTPException(400, "Áudio inválido.") from None

    @api.post("/falar")
    def falar(texto: str = Body(embed=True, max_length=1500)):
        return {"audio": base64.b64encode(motor.falar(texto)).decode()}

    return api


def provar(motor):
    """Prova na própria GPU, antes de publicar: fala, ouve o que falou e chama uma função."""
    relatorio, inicio = [], time.monotonic()

    def conferir(nome, certo, detalhe):
        nonlocal inicio
        relatorio.append(f"{'ok   ' if certo else 'FALHA'} {nome} ({time.monotonic() - inicio:.1f} s): {detalhe}")
        aviso(relatorio[-1])
        inicio = time.monotonic()
        if not certo:
            raise RuntimeError("\n".join(relatorio))

    wav = motor.falar("Quero marcar a avaliação capilar na sexta às 14:00.")
    dura, levou = len(wav) / 48_000, time.monotonic() - inicio
    conferir("boca", dura > 2 and levou < dura and motor.onde == ("na placa" if motor.na_placa else "no processador"), f"{dura:.1f} s de fala, {motor.onde}")
    texto = motor.ouvir(wav)
    conferir("ouvido", "capilar" in texto.lower() and "sexta" in texto.lower(), texto)
    conferir("silêncio", not (nada := motor.ouvir(silencio())), nada or "não inventou fala")
    ferramenta = {"type": "function", "function": {"name": "ver_caixa", "description": "Valores recebidos em um período.", "parameters": {
        "type": "object", "properties": {"de": {"type": "string", "description": "AAAA-MM-DD"}, "ate": {"type": "string", "description": "AAAA-MM-DD"}}, "required": ["de", "ate"]}}}
    # O modelo às vezes pergunta em vez de consultar; na agenda, comando.js insiste. Aqui basta saber que ele chama a função.
    for tentativa in range(1, 4):
        fala = motor.pensar({"temperature": 0.1, "max_tokens": 200, "tools": [ferramenta], "messages": [
            {"role": "system", "content": "Você é a assistente de um salão. Hoje é 2027-01-04. Sempre consulte com a ferramenta antes de responder. Para hoje, use de e ate iguais a 2027-01-04."},
            {"role": "user", "content": "Quanto eu recebi hoje?"}]})["choices"][0]["message"]
        chamadas = fala.get("tool_calls") or []
        certo = bool(chamadas) and "2027-01-04" in chamadas[0]["function"]["arguments"]
        if certo:
            break
    conferir("cérebro", certo, f"tentativa {tentativa}, {chamadas[0]['function']['name'] if chamadas else fala.get('content')}"[:200])
    if motor.na_placa:
        conferir("placa", bool(motor.placa) and os.environ.get("PLACA", "") in motor.placa, motor.placa or "nvidia-smi não respondeu")
        uso = httpx.get(f"{OLLAMA}/api/ps").json()["models"][0]
        conferir("cérebro inteiro na placa", uso["size_vram"] >= uso["size"] * 0.95, f"{uso['size_vram'] / 1e9:.1f} de {uso['size'] / 1e9:.1f} GB")
    return relatorio


def silencio():
    saida = io.BytesIO()
    with wave.open(saida, "wb") as w:
        w.setparams((1, 2, TAXA, 0, "NONE", ""))
        w.writeframes((np.random.default_rng(1).normal(0, 60, TAXA * 2)).astype(np.int16).tobytes())
    return saida.getvalue()
