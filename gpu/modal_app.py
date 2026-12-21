"""Espelho de IA na Modal: a GPU liga quando a agenda chama e desliga quando a fila esvazia.

A chamada que acorda a GPU não leva foto. A Modal guarda entradas e saídas de funções por
alguns dias; por isso a foto é buscada na agenda por HTTPS e fica só na memória do contêiner.
"""
import modal

SEGMENTADOR = "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite"
SOMA = "c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0"

app = modal.App("espelho-agenda")
modelos = modal.Volume.from_name("espelho-modelos", create_if_missing=True)
segredo = modal.Secret.from_name("espelho-agenda", required_keys=["AGENDA_URL", "CHAVE_GPU"])
imagem = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("curl", "libegl1", "libgles2", "libgl1", "libglib2.0-0")
    .pip_install_from_requirements("requirements.txt")
    .run_commands(f"curl -fsSLo /segmentador.tflite {SEGMENTADOR}", f"echo '{SOMA}  /segmentador.tflite' | sha256sum -c")
    .env({"HF_HOME": "/modelos", "SEGMENTADOR": "/segmentador.tflite", "PYTHONUNBUFFERED": "1"})
    .add_local_python_source("worker", "composicao")
)


@app.function(image=imagem, volumes={"/modelos": modelos}, timeout=3600)
def baixar():
    """Rode uma vez, sem GPU, para não pagar placa parada durante o download."""
    from huggingface_hub import snapshot_download

    import worker

    snapshot_download(worker.MODELO)
    modelos.commit()


@app.cls(image=imagem, gpu="A10", volumes={"/modelos": modelos}, secrets=[segredo],
         max_containers=1, scaledown_window=2, startup_timeout=900, timeout=3600)
class Espelho:
    @modal.enter()
    def ligar(self):
        import worker

        self.segmentar, self.gerar = worker.abrir_segmentador(), worker.abrir_modelo()

    @modal.method()
    def trabalhar(self):
        import worker

        # Espera um pouco a mais: a cliente costuma testar outro visual em seguida.
        worker.trabalhar(self.segmentar, self.gerar, ocioso=60)


@app.function(image=modal.Image.debian_slim(python_version="3.12").pip_install("fastapi[standard]"), max_containers=1)
@modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
def acordar():
    Espelho().trabalhar.spawn()
    return {"ok": True}
