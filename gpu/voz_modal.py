"""Assistente por voz na Modal: a GPU liga quando a profissional chama e desliga dois minutos depois da última fala.

Fica separada do espelho: uma nunca derruba a outra.
"""
import modal

GPU = "B200"  # só ela. Custa cerca de 10 vezes a L4, que também dá conta destes modelos
CEREBRO = "qwen2.5:7b"  # para comparar: llama3.1:8b
OLLAMA = "https://github.com/ollama/ollama/releases/download/v0.40.25/ollama-linux-amd64.tar.zst"
SOMA = "48dae470e2cf4a5d42d36dcf8a9364facef4bd277bf2a7a5e7518a9991d4ef99"
KOKORO = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
SOMA_KOKORO = "7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5"
SOMA_VOZES = "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d"
NUCLEOS = 6
BIBLIOTECAS = "/usr/local/lib/python3.12/site-packages/nvidia"

app = modal.App("voz-agenda")
imagem = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ca-certificates", "curl", "zstd")
    .run_commands(f"curl -fsSLo /tmp/o.tar.zst {OLLAMA} && echo '{SOMA}  /tmp/o.tar.zst' | sha256sum -c && tar --zstd -xf /tmp/o.tar.zst -C /usr && rm /tmp/o.tar.zst")
    .pip_install_from_requirements("requirements-voz.txt")
    # A boca usa CUDA 13 e o ouvido, CUDA 12: as duas versões convivem em pastas separadas.
    .run_commands("pip uninstall -y onnxruntime && pip install --no-cache-dir onnxruntime-gpu==1.32.0")
    # Os modelos vão dentro da imagem: nada para baixar na hora de conversar.
    .env({"OLLAMA_MODELS": "/cerebro", "CEREBRO": CEREBRO, "OUVIDO": "/ouvido", "BOCA": "/voz", "LINHAS": str(NUCLEOS), "PLACA": GPU, "PYTHONUNBUFFERED": "1", "CEREBRO_LOCAL": "/tmp/cerebro",
          "LD_LIBRARY_PATH": f"{BIBLIOTECAS}/cublas/lib:{BIBLIOTECAS}/cudnn/lib:{BIBLIOTECAS}/cu13/lib"})
    .run_commands(f"mkdir -p /voz && cd /voz && curl -fsSLo kokoro.onnx {KOKORO}/kokoro-v1.0.onnx && curl -fsSLo vozes.bin {KOKORO}/voices-v1.0.bin && echo '{SOMA_KOKORO}  kokoro.onnx' | sha256sum -c && echo '{SOMA_VOZES}  vozes.bin' | sha256sum -c")
    .run_commands("python -c \"from faster_whisper import download_model; download_model('large-v3-turbo', output_dir='/ouvido')\"")
    .run_commands(f"(ollama serve >/dev/null 2>&1 &) ; for i in $(seq 60); do ollama list >/dev/null 2>&1 && break; sleep 1; done; ollama pull {CEREBRO} >/dev/null && ollama list | grep -q '{CEREBRO}'")
    .add_local_python_source("voz")
)


@app.function(image=imagem, gpu=GPU, cpu=NUCLEOS, memory=12288, timeout=600, scaledown_window=2, max_containers=1)
def provar():
    """Se falhar, a versão nova não é publicada."""
    import voz

    return voz.provar(voz.Motor())


@app.local_entrypoint()
def testar():
    provar.remote()
    print("PROVA APROVADA")  # ligar-voz.sh só publica se encontrar esta linha


@app.cls(image=imagem, gpu=GPU, cpu=NUCLEOS, memory=12288, max_containers=1, scaledown_window=120, startup_timeout=600, timeout=300)
@modal.concurrent(max_inputs=8)
class Voz:
    @modal.enter()
    def ligar(self):
        import voz

        self.motor = voz.Motor()

    @modal.asgi_app(requires_proxy_auth=True)
    def web(self):
        import voz

        return voz.criar_api(self.motor)
