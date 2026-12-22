"""Testa o espelho com duas fotos, sem precisar da agenda no ar.

No Mac, o jeito mais simples é: bash testar.sh

Neste teste as fotos vão como entrada da função, e a Modal pode guardá-las por até 7 dias.
Use só foto sua ou de adulto que autorizou. No uso real, pela agenda, isso não acontece.
"""
import time
from pathlib import Path

import modal

from modal_app import GPU, imagem, modelos

app = modal.App("espelho-teste")
imagem = imagem.add_local_python_source("modal_app")


@app.function(image=imagem, volumes={"/modelos": modelos}, timeout=7200)
def baixar():
    import worker

    worker.baixar()
    modelos.commit()


def preparar(dados, lado=1536):
    """Mesma redução feita no aparelho da cliente."""
    import io

    from PIL import Image, ImageOps

    foto = ImageOps.exif_transpose(Image.open(io.BytesIO(dados))).convert("RGB")
    foto.thumbnail((lado, lado))
    saida = io.BytesIO()
    foto.save(saida, "JPEG", quality=94)
    return saida.getvalue()


def lado_a_lado(*fotos):
    import io

    from PIL import Image

    abertas = [Image.open(io.BytesIO(f)) for f in fotos]
    abertas = [a.resize((round(a.width * 1200 / a.height), 1200)) for a in abertas]
    tela = Image.new("RGB", (sum(a.width for a in abertas) + 20 * (len(abertas) - 1), 1200), "white")
    x = 0
    for a in abertas:
        tela.paste(a, (x, 0))
        x += a.width + 20
    saida = io.BytesIO()
    tela.save(saida, "JPEG", quality=92)
    return saida.getvalue()


@app.function(image=imagem, gpu=GPU, volumes={"/modelos": modelos}, timeout=2400, scaledown_window=2, max_containers=2)
def simular(atual, exemplo, modo):
    import PIL.Image

    import worker

    PIL.Image.MAX_IMAGE_PIXELS = 100_000_000  # fotos grandes de celular, só neste teste
    atual, exemplo = preparar(atual), preparar(exemplo)
    inicio = time.monotonic()
    motor = worker.abrir_segmentador(), worker.abrir_modelo(modo), worker.abrir_comparador()
    ligou = time.monotonic()
    try:
        foto, notas = worker.simular(atual, exemplo, *motor, versoes=4 if modo == "rapido" else 2)
    except worker.FotoInadequada as e:
        return modo, str(e), None
    return modo, {"resultado": foto, "comparacao": lado_a_lado(atual, exemplo, foto)}, (ligou - inicio, time.monotonic() - ligou, notas)


@app.local_entrypoint()
def main(atual: str, exemplo: str, modo: str = "rapido"):
    if modo not in ("rapido", "qualidade", "ambos"):
        raise SystemExit("Use --modo rapido, qualidade ou ambos.")
    fotos = []
    for caminho in (atual, exemplo):
        arquivo = Path(caminho).expanduser()
        if not arquivo.is_file():
            raise SystemExit(f"Foto não encontrada: {arquivo}")
        dados = arquivo.read_bytes()
        if not dados.startswith((b"\xff\xd8\xff", b"\x89PNG")):
            raise SystemExit(f"Use JPG ou PNG: {arquivo.name}")
        fotos.append(dados)
    print("Conferindo os modelos. Na primeira vez são dezenas de GB e demora.")
    baixar.remote()
    print("Ligando a GPU e criando as versões.")
    pasta = Path(__file__).resolve().parent / "resultados"
    pasta.mkdir(exist_ok=True)
    marca = time.strftime("%H%M%S")
    for nome, saida, medidas in simular.starmap([(*fotos, m) for m in (["rapido", "qualidade"] if modo == "ambos" else [modo])]):
        if isinstance(saida, str):
            print(f"{nome}: {saida}")
            continue
        for tipo, dados in saida.items():
            (pasta / f"{marca}-{nome}-{tipo}.jpg").write_bytes(dados)
        ligar, criar, notas = medidas
        print(f"{nome}: ligou em {ligar:.0f}s, simulou em {criar:.0f}s. Versões (forma, diferença de cor): {notas}")
    print(f"Imagens em {pasta}")
