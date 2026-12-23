"""Assistente por voz na Modal: a GPU liga quando a profissional chama e desliga dois minutos depois da última fala.

Fica separada do espelho: uma nunca derruba a outra.
"""
import modal

GPU = "B200"  # só ela. Custa cerca de 10 vezes a L4, que também dá conta destes modelos
CEREBRO = "qwen2.5:7b"  # para comparar: llama3.1:8b
OLLAMA = "https://github.com/ollama/ollama/releases/download/v0.40.25/ollama-linux-amd64.tar.zst"
SOMA = "48dae470e2cf4a5d42d36dcf8a9364facef4bd277bf2a7a5e7518a9991d4ef99"
KOKORO = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
PESOS = "https://huggingface.co/hexgrad/Kokoro-82M/resolve/f3ff3571791e39611d31c381e3a41a3af07b4987"
SOMA_CONFIG = "5abb01e2403b072bf03d04fde160443e209d7a0dad49a423be15196b9b43c17f"
SOMA_PESOS = "496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4"
SOMA_VOZES = "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d"
NUCLEOS = 6
BIBLIOTECAS = "/usr/local/lib/python3.12/site-packages/nvidia"

app = modal.App("voz-agenda")
imagem = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ca-certificates", "curl", "zstd")
    .run_commands(f"curl -fsSLo /tmp/o.tar.zst {OLLAMA} && echo '{SOMA}  /tmp/o.tar.zst' | sha256sum -c && tar --zstd -xf /tmp/o.tar.zst -C /usr && rm /tmp/o.tar.zst",
                  # A versão cuda_v13 só traz código a compilar: na B200 isso custava uns 45 s a cada partida. A cuda_v12 já vem pronta para ela.
                  "test -d /usr/lib/ollama/cuda_v12 && rm -rf /usr/lib/ollama/cuda_v13 /usr/lib/ollama/vulkan")
    .pip_install_from_requirements("requirements-voz.txt")
    .run_commands("pip install --no-cache-dir --no-deps kokoro==0.9.4")  # só o modelo; veja Boca em voz.py
    # Os modelos vão dentro da imagem: nada para baixar na hora de conversar.
    .env({"OLLAMA_MODELS": "/cerebro", "OLLAMA_LLM_LIBRARY": "cuda_v12", "CEREBRO": CEREBRO, "OUVIDO": "/ouvido", "BOCA": "/voz", "LINHAS": str(NUCLEOS), "PLACA": GPU, "PYTHONUNBUFFERED": "1", "CEREBRO_LOCAL": "/tmp/cerebro", "OUVIDO_LOCAL": "/tmp/ouvido",
          # O ouvido usa CUDA 12; o PyTorch, da boca, acha sozinho o CUDA 13 que instalou.
          "LD_LIBRARY_PATH": f"{BIBLIOTECAS}/cublas/lib"})
    .run_commands(
        f"mkdir -p /voz && cd /voz && curl -fsSLO {PESOS}/config.json && curl -fsSLO {PESOS}/kokoro-v1_0.pth && curl -fsSLo vozes.bin {KOKORO}/voices-v1.0.bin",
        f"cd /voz && echo '{SOMA_CONFIG}  config.json' | sha256sum -c && echo '{SOMA_PESOS}  kokoro-v1_0.pth' | sha256sum -c && echo '{SOMA_VOZES}  vozes.bin' | sha256sum -c")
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
