"""Espelho de IA: busca pedidos na agenda, simula o cabelo na GPU e devolve o resultado.

As fotos ficam apenas na memória. Nada é gravado em disco nem registrado em log.
"""
import base64
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request

import numpy as np
from PIL import Image

from composicao import CABELO, ROSTO, RostoAlterado, compor

URL = os.environ.get("AGENDA_URL", "").rstrip("/")
CHAVE = os.environ.get("CHAVE_GPU", "")
MODELO = os.environ.get("MODELO", "black-forest-labs/FLUX.2-klein-4B")
SEGMENTADOR = os.environ.get("SEGMENTADOR", "segmentador.tflite")
TENTATIVAS = 3
Image.MAX_IMAGE_PIXELS = 4_000_000


class FotoInadequada(Exception):
    pass


def chamar(caminho, corpo):
    pedido = urllib.request.Request(
        f"{URL}/api/worker/{caminho}", json.dumps(corpo).encode(),
        {"Content-Type": "application/json", "Authorization": f"Bearer {CHAVE}", "User-Agent": "espelho-gpu"})
    with urllib.request.urlopen(pedido, timeout=30) as r:
        return json.load(r)


def abrir_segmentador(caminho=SEGMENTADOR):
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions, vision

    seg = vision.ImageSegmenter.create_from_options(vision.ImageSegmenterOptions(
        base_options=BaseOptions(model_asset_path=caminho), output_category_mask=True, output_confidence_masks=False))

    def segmentar(rgb):
        imagem = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb))
        return np.squeeze(seg.segment(imagem).category_mask.numpy_view()).copy()

    return segmentar


def abrir_modelo():
    import torch
    from diffusers import Flux2KleinPipeline

    if not torch.cuda.is_available():
        sys.exit("Nenhuma GPU NVIDIA disponível. Confira o driver e a opção --gpus all.")
    pipe = Flux2KleinPipeline.from_pretrained(MODELO, torch_dtype=torch.bfloat16)
    livre = torch.cuda.get_device_properties(0).total_memory / 1e9
    if livre >= 20:
        pipe.to("cuda")
    else:
        pipe.enable_model_cpu_offload()  # placas menores: um pouco mais lento
    pipe.set_progress_bar_config(disable=True)

    def gerar(foto, texto, semente):
        return pipe(image=foto, prompt=texto, width=foto.width, height=foto.height, num_inference_steps=4,
                    guidance_scale=1.0, generator=torch.Generator("cuda").manual_seed(semente)).images[0]

    return gerar


def simular(dados, texto, segmentar, gerar):
    foto = Image.open(io.BytesIO(dados), formats=["JPEG"]).convert("RGB")
    foto = foto.crop((0, 0, foto.width // 16 * 16, foto.height // 16 * 16))
    original = np.asarray(foto)
    classes = segmentar(original)
    if (classes == ROSTO).mean() < 0.01:
        raise FotoInadequada("Não encontramos um rosto. Use uma foto de frente, com boa luz.")
    for semente in range(TENTATIVAS):
        gerada = np.asarray(gerar(foto, texto, semente).convert("RGB").resize(foto.size, Image.LANCZOS))
        try:
            final = compor(original, gerada, classes, segmentar(gerada))
        except RostoAlterado as e:
            print(f"tentativa {semente + 1} descartada: {e}", flush=True)
            continue
        saida = io.BytesIO()
        Image.fromarray(final).save(saida, "JPEG", quality=93, subsampling=0)
        return saida.getvalue()
    raise FotoInadequada("Não conseguimos um resultado fiel com essa foto. Tente outra, de frente e com boa luz.")


def conferir_ambiente():
    if not URL.startswith("https://") or not CHAVE:
        sys.exit("Defina AGENDA_URL (com https://) e CHAVE_GPU.")


def atender(pedido, segmentar, gerar):
    inicio = time.monotonic()
    try:
        imagem = simular(base64.b64decode(pedido["image"]), pedido["prompt"], segmentar, gerar)
        resposta = {"image": base64.b64encode(imagem).decode()}
    except FotoInadequada as e:
        resposta = {"error": str(e)}
    except Exception as e:  # um pedido com defeito não derruba o serviço
        print(f"Falha: {type(e).__name__}", flush=True)
        resposta = {"error": "Algo falhou na simulação. Tente de novo."}
    try:
        chamar(pedido["id"], resposta)
    except (OSError, ValueError) as e:
        print(f"Resultado não entregue ({type(e).__name__}).", flush=True)
    print(f"Pedido concluído em {time.monotonic() - inicio:.1f}s", flush=True)


def trabalhar(segmentar, gerar, ocioso=None):
    """Atende a fila. Com `ocioso` (segundos), encerra ao ficar sem pedidos, para a GPU desligar."""
    conferir_ambiente()
    espera, ultimo = 1, time.monotonic()
    limite = min(ocioso, 5) if ocioso else None  # acordada à toa: sai logo
    while limite is None or time.monotonic() - ultimo < limite:
        try:
            pedido = chamar("next", {})
            espera = 1
        except (OSError, ValueError) as e:
            if isinstance(e, urllib.error.HTTPError) and e.code == 401:
                print("Chave recusada. Gere outra no painel e atualize CHAVE_GPU.", flush=True)
            else:
                print(f"Sem contato com a agenda ({type(e).__name__}).", flush=True)
            time.sleep(espera)
            espera = min(espera * 2, 30)
            continue
        if "id" in pedido:
            atender(pedido, segmentar, gerar)
            ultimo, limite = time.monotonic(), ocioso
        else:
            time.sleep(1)
    print("Fila vazia; encerrando.", flush=True)


def main():
    conferir_ambiente()
    print("Carregando o modelo; na primeira vez ele é baixado e pode demorar.", flush=True)
    segmentar, gerar = abrir_segmentador(), abrir_modelo()
    gerar(Image.new("RGB", (768, 1024), "gray"), "a portrait photo", 0)  # aquece a placa
    print("GPU pronta.", flush=True)
    trabalhar(segmentar, gerar)


if __name__ == "__main__":
    main()
