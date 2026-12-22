"""Espelho de IA na Modal: a GPU liga quando a agenda chama e desliga quando a fila esvazia.

A chamada que acorda a GPU não leva fotos. A Modal guarda entradas e saídas de funções por
alguns dias; por isso as fotos são buscadas na agenda por HTTPS e ficam só na memória do contêiner.
"""
import modal

SEGMENTADOR = "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite"
SOMA = "c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0"
PONTOS = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
SOMA_PONTOS = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"

GPU = "H100"  # 80 GB: Fill, textos e leitor cabem juntos, sem trocar de lugar na placa
COMFYUI = "a75193d3fb7218b5bc53d8be6f2542a6cbcc5def"  # v0.49.3

app = modal.App("espelho-agenda")
modelos = modal.Volume.from_name("espelho-modelos", create_if_missing=True)
segredo = modal.Secret.from_name("espelho-agenda", required_keys=["AGENDA_URL", "CHAVE_GPU"])
licenca = modal.Secret.from_name("espelho-hf", required_keys=["HF_TOKEN"])  # conta que aceitou a licença do Fill
imagem = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("curl", "git", "libegl1", "libgles2", "libgl1", "libglib2.0-0")
    .pip_install_from_requirements("requirements.txt")
    .run_commands(
        "git init -q /comfyui && cd /comfyui && git fetch -q --depth 1 https://github.com/Comfy-Org/ComfyUI " + COMFYUI + " && git checkout -q FETCH_HEAD",
        "grep -v '^comfyui-' /comfyui/requirements.txt > /tmp/comfy.txt && pip install --no-cache-dir -r /tmp/comfy.txt")
    .run_commands(f"curl -fsSLo /segmentador.tflite {SEGMENTADOR}", f"echo '{SOMA}  /segmentador.tflite' | sha256sum -c")
    .run_commands(f"curl -fsSLo /rosto.task {PONTOS}", f"echo '{SOMA_PONTOS}  /rosto.task' | sha256sum -c")
    .env({"HF_HOME": "/modelos", "COMFYUI": "/comfyui", "SEGMENTADOR": "/segmentador.tflite", "PONTOS": "/rosto.task", "PYTHONUNBUFFERED": "1"})
    .add_local_python_source("worker", "composicao", "fill")
)


@app.function(image=imagem, volumes={"/modelos": modelos}, secrets=[licenca], timeout=7200)
def baixar():
    """Rode uma vez, sem GPU, para não pagar placa parada durante o download."""
    import worker

    worker.baixar()
    modelos.commit()


@app.function(image=imagem, gpu=GPU, volumes={"/modelos": modelos}, timeout=1800, scaledown_window=2, max_containers=1)
def provar():
    """Simulação completa na GPU, com pessoas inventadas pela IA. Se falhar, a versão nova não é publicada."""
    import worker

    return worker.provar(worker.Motor(), worker.abrir_segmentador(), worker.abrir_comparador())


@app.local_entrypoint()
def testar(pasta: str = "resultados"):
    from pathlib import Path

    imagens, relatorio = provar.remote()
    destino = Path(pasta)
    destino.mkdir(parents=True, exist_ok=True)
    for nome, dados in imagens.items():
        (destino / f"prova-{nome}.jpg").write_bytes(dados)
    print("\n".join(relatorio))


@app.cls(image=imagem, gpu=GPU, volumes={"/modelos": modelos}, secrets=[segredo],
         max_containers=1, scaledown_window=2, startup_timeout=900, timeout=3600)
class Espelho:
    @modal.enter()
    def ligar(self):
        import worker

        self.motor = worker.abrir_segmentador(), worker.Motor(), worker.abrir_comparador()

    @modal.method()
    def trabalhar(self):
        import worker

        # Espera um pouco a mais: a cliente costuma testar outro visual em seguida.
        worker.trabalhar(*self.motor, ocioso=60)


@app.function(image=modal.Image.debian_slim(python_version="3.12").pip_install("fastapi[standard]"), max_containers=1)
@modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
def acordar():
    Espelho().trabalhar.spawn()
    return {"ok": True}
