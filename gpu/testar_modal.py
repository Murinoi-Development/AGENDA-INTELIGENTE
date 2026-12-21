"""Testa o realismo com uma foto sua, sem precisar da agenda no ar.

    modal run testar_modal.py --foto minha-foto.jpg
    modal run testar_modal.py --foto minha-foto.jpg --visuais pixie+platinado,cachos

Neste teste a foto vai como entrada da função, e a Modal pode guardá-la por até 7 dias.
Use só foto sua ou de adulto que autorizou. No uso real, pela agenda, isso não acontece.
"""
import json
import subprocess
import time
from pathlib import Path

import modal

from modal_app import imagem, modelos

app = modal.App("espelho-teste")
imagem = imagem.add_local_python_source("modal_app")


@app.function(image=imagem, volumes={"/modelos": modelos}, timeout=3600)
def baixar():
    from huggingface_hub import snapshot_download

    import worker

    snapshot_download(worker.MODELO)
    modelos.commit()


def preparar(dados):
    """Mesma redução feita no aparelho da cliente."""
    import io

    from PIL import Image, ImageOps

    foto = ImageOps.exif_transpose(Image.open(io.BytesIO(dados))).convert("RGB")
    foto.thumbnail((1024, 1024))
    saida = io.BytesIO()
    foto.save(saida, "JPEG", quality=93)
    return saida.getvalue()


@app.function(image=imagem, gpu="A10", volumes={"/modelos": modelos}, timeout=1200, scaledown_window=2, max_containers=1)
def simular(dados, visuais):
    import PIL.Image

    import worker

    PIL.Image.MAX_IMAGE_PIXELS = 100_000_000  # fotos grandes de celular, só neste teste
    foto = preparar(dados)
    segmentar, gerar = worker.abrir_segmentador(), worker.abrir_modelo()
    resultados = []
    for nome, texto in visuais:
        inicio = time.monotonic()
        try:
            resultados.append((nome, worker.simular(foto, texto, segmentar, gerar), time.monotonic() - inicio))
        except worker.FotoInadequada as e:
            resultados.append((nome, str(e), time.monotonic() - inicio))
    return resultados


def textos(pedidos):
    """Usa exatamente as instruções da agenda (server/mirror.js)."""
    codigo = """
      const { LOOKS, describe } = await import(process.argv[1]);
      const out = JSON.parse(process.argv[2]).map((p) => {
        const c = {};
        for (const id of p.split('+')) {
          const g = Object.keys(LOOKS).find((k) => LOOKS[k].items.some((i) => i.id === id));
          if (!g) { console.error('Visual desconhecido: ' + id + '. Opções: ' + Object.values(LOOKS).flatMap((x) => x.items.map((i) => i.id)).join(', ')); process.exit(1); }
          c[g] = id;
        }
        return [p, describe(c).prompt];
      });
      console.log(JSON.stringify(out));"""
    catalogo = (Path(__file__).resolve().parent.parent / "server" / "mirror.js").as_uri()
    r = subprocess.run(["node", "--input-type=module", "-e", codigo, catalogo, json.dumps(pedidos)], capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(r.stderr.strip())
    return json.loads(r.stdout)


@app.local_entrypoint()
def main(foto: str, visuais: str = "mel,chanel+chocolate,cachos,longbob+cobre"):
    dados = Path(foto).expanduser().read_bytes()
    if not (dados.startswith(b"\xff\xd8\xff") or dados.startswith(b"\x89PNG")):
        raise SystemExit("Use uma foto JPG ou PNG. No iPhone, exporte como JPEG.")
    pedidos = textos([v.strip() for v in visuais.split(",") if v.strip()])
    print("Conferindo o modelo (na primeira vez, o download demora).")
    baixar.remote()
    pasta = Path(__file__).resolve().parent / "resultados"
    pasta.mkdir(exist_ok=True)
    for nome, saida, segundos in simular.remote(dados, pedidos):
        if isinstance(saida, bytes):
            (pasta / f"{nome}.jpg").write_bytes(saida)
            print(f"{nome}: pronto em {segundos:.1f}s")
        else:
            print(f"{nome}: {saida}")
    print(f"Imagens em {pasta}")
