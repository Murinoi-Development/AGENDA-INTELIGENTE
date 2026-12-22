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


@app.function(image=imagem, gpu=GPU, volumes={"/modelos": modelos}, timeout=2400, scaledown_window=2, max_containers=1)
def simular(atual, exemplo, modos):
    import io

    import PIL.Image

    import worker

    PIL.Image.MAX_IMAGE_PIXELS = 100_000_000  # fotos grandes de celular, só neste teste
    atual, exemplo = preparar(atual), preparar(exemplo)
    inicio = time.monotonic()
    tempos = {}

    def marcar(nome):
        nonlocal inicio
        tempos[nome], inicio = round(time.monotonic() - inicio), time.monotonic()

    motor = worker.abrir_segmentador(), worker.Motor(), worker.abrir_comparador()
    marcar("ligar")
    try:
        caso = worker.Caso(atual, exemplo, *motor)
    except worker.FotoInadequada as e:
        return {}, [str(e)], tempos
    marcar("analisar")
    partida = io.BytesIO()
    caso.partida.save(partida, "JPEG", quality=92)
    avisos = [f"Leitura do exemplo: {caso.descricao or 'sem descrição'}", f"Comprimento medido no exemplo: {caso.fim_ref}",
              f"Cabelo atual retirado: {'sim' if caso.sem_cabelo else 'não'}"]
    fotos, painel = {}, [exemplo, atual, partida.getvalue()]
    for modo in modos:
        try:
            fotos[modo], notas = caso.criar(modo)
            painel.append(fotos[modo])
            avisos.append(f"{modo}: {notas}")
        except worker.FotoInadequada as e:
            avisos.append(f"{modo}: {e}")
        marcar(modo)
    return fotos | {"comparacao": lado_a_lado(*painel)}, avisos, tempos


@app.local_entrypoint()
def main(exemplo: str, atual: str, modo: str = "ambos"):
    if modo not in ("rapido", "qualidade", "ambos"):
        raise SystemExit("Use --modo rapido, qualidade ou ambos.")
    fotos = []
    for caminho in (exemplo, atual):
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
    modos = ["rapido", "qualidade"] if modo == "ambos" else [modo]
    imagens, avisos, tempos = simular.remote(fotos[1], fotos[0], modos)
    pasta = Path(__file__).resolve().parent / "resultados"
    pasta.mkdir(exist_ok=True)
    marca = time.strftime("%H%M%S")
    for nome, dados in imagens.items():
        (pasta / f"{marca}-{nome}.jpg").write_bytes(dados)
    print("\n".join(avisos))
    print(f"Segundos por etapa: {tempos}")
    if imagens:
        print(f"Imagens em {pasta}. Na comparação: exemplo, hoje, sem cabelo, {', '.join(modos)}.")
