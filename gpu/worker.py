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

from composicao import (CABELO, FUNDO, ROSTO, RostoAlterado, compor, diferenca_cor, dilatar, isolar_exemplo, maior_parte,
                        recorte_cabeca)

URL = os.environ.get("AGENDA_URL", "").rstrip("/")
CHAVE = os.environ.get("CHAVE_GPU", "")
MODELO = "Qwen/Qwen-Image-Edit-2511"  # Apache 2.0
ACELERADOR = "lightx2v/Qwen-Image-Edit-2511-Lightning"
ACELERADOR_ARQUIVO = "Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors"
COMPARADOR = "facebook/dinov2-base"
MODO = os.environ.get("MODO", "rapido")
VERSOES = int(os.environ.get("VERSOES", "4"))
SEGMENTADOR = os.environ.get("SEGMENTADOR", "segmentador.tflite")
INSTRUCAO = (
    "Image 1 is a photo of a client. Image 2 shows only a hairstyle; the face was removed on purpose. "
    "Give the client in image 1 exactly the hairstyle from image 2: same cut and length, same parting and fringe, same color with its roots, "
    "highlights and tonal variation, same texture, curl pattern and volume. Fully replace her current hair, adapting the new hair naturally "
    "to her head shape, pose and hairline. Finish it like the work of a master colorist and stylist: healthy shine, individual strands, soft "
    "baby hairs, natural shadows on the skin, lit by the same light as image 1. "
    "Keep her face, expression, skin texture, makeup, ears, clothing, body, framing and background of image 1 exactly unchanged. Real unretouched photograph."
)
Image.MAX_IMAGE_PIXELS = 6_000_000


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


def abrir_modelo(modo=MODO):
    """rapido: poucos segundos por versão. qualidade: 40 passos, bem mais lento."""
    import math

    import torch
    from diffusers import FlowMatchEulerDiscreteScheduler, QwenImageEditPlusPipeline

    if not torch.cuda.is_available():
        sys.exit("Nenhuma GPU NVIDIA disponível.")
    cabe = torch.cuda.get_device_properties(0).total_memory > 70e9
    opcoes = {"torch_dtype": torch.bfloat16}
    if cabe:
        opcoes["device_map"] = "cuda"
    if modo == "rapido":
        # Agenda de ruído com que o acelerador de 4 passos foi treinado.
        opcoes["scheduler"] = FlowMatchEulerDiscreteScheduler.from_config({
            "base_image_seq_len": 256, "base_shift": math.log(3), "max_image_seq_len": 8192, "max_shift": math.log(3),
            "num_train_timesteps": 1000, "shift": 1.0, "shift_terminal": None, "time_shift_type": "exponential",
            "use_dynamic_shifting": True})
    pipe = QwenImageEditPlusPipeline.from_pretrained(MODELO, **opcoes)
    if modo == "rapido":
        pipe.load_lora_weights(ACELERADOR, weight_name=ACELERADOR_ARQUIVO)
        pipe.fuse_lora()
        pipe.unload_lora_weights()
    if not cabe:
        pipe.enable_model_cpu_offload()
    pipe.set_progress_bar_config(disable=True)
    ajuste = {"num_inference_steps": 4, "true_cfg_scale": 1.0} if modo == "rapido" else {
        "num_inference_steps": 40, "true_cfg_scale": 4.0,
        "negative_prompt": "wig, helmet hair, plastic hair, painted, blurry, cartoon, different person, changed face"}

    def gerar(cliente, exemplo, semente):
        with torch.inference_mode():
            return pipe(image=[cliente, exemplo], prompt=INSTRUCAO, width=cliente.width, height=cliente.height,
                        generator=torch.Generator("cpu").manual_seed(semente), **ajuste).images[0]

    return gerar


def abrir_comparador():
    """Mede o quanto dois cabelos se parecem em corte, volume e textura (0 a 1)."""
    import torch
    from transformers import AutoImageProcessor, AutoModel

    preparar = AutoImageProcessor.from_pretrained(COMPARADOR)
    modelo = AutoModel.from_pretrained(COMPARADOR).to("cuda" if torch.cuda.is_available() else "cpu").eval()

    def quadrado(rgb):
        lado = max(rgb.shape[:2])
        tela = Image.new("RGB", (lado, lado), (205, 205, 205))
        tela.paste(Image.fromarray(rgb), ((lado - rgb.shape[1]) // 2, (lado - rgb.shape[0]) // 2))
        return tela

    def comparar(a, b):
        with torch.inference_mode():
            entrada = preparar(images=[quadrado(a), quadrado(b)], return_tensors="pt").to(modelo.device)
            v = torch.nn.functional.normalize(modelo(**entrada).last_hidden_state[:, 0], dim=-1)
        return float(v[0] @ v[1])

    return comparar


def abrir(dados):
    return Image.open(io.BytesIO(dados), formats=["JPEG"]).convert("RGB")


def ajustar(imagem, pixels=1024 * 1024):
    k = (pixels / (imagem.width * imagem.height)) ** 0.5
    return imagem.resize(tuple(max(16, round(v * k / 16) * 16) for v in imagem.size), Image.LANCZOS)


def simular(atual, exemplo, segmentar, gerar, comparar, versoes=VERSOES):
    """Cria várias versões e devolve a mais parecida com o exemplo, como JPEG, e as notas."""
    original = np.asarray(abrir(atual))
    classes = segmentar(original)
    if (classes == ROSTO).mean() < 0.01:
        raise FotoInadequada("Não encontramos seu rosto na foto de hoje. Tire de frente, com boa luz.")
    ref = np.asarray(abrir(exemplo))
    classes_ref = segmentar(ref)
    if (classes_ref == CABELO).mean() < 0.03:
        raise FotoInadequada("Não encontramos o cabelo na foto de exemplo. Use uma em que ele apareça inteiro e de perto.")
    cabelo_ref = maior_parte(classes_ref == CABELO)
    guia = ajustar(Image.fromarray(isolar_exemplo(ref, classes_ref)))
    so_cabelo_ref = isolar_exemplo(ref, classes_ref, manter_cabeca=False)

    x0, y0, x1, y1 = recorte_cabeca(classes)
    recorte = Image.fromarray(original[y0:y1, x0:x1])
    trabalho = ajustar(recorte)
    base = np.asarray(trabalho)
    classes_base = segmentar(base)

    melhor, notas = None, []
    # Se todas forem recusadas, tenta mais algumas antes de desistir.
    for semente in range(versoes + 3):
        if semente >= versoes and melhor:
            break
        gerada = np.asarray(gerar(trabalho, guia, semente).convert("RGB").resize(trabalho.size, Image.LANCZOS))
        try:
            final, cabelo = compor(base, gerada, classes_base, segmentar(gerada))
        except RostoAlterado as e:
            print(f"versão {semente + 1} descartada: {e}", flush=True)
            continue
        mapa = np.where(cabelo, CABELO, FUNDO)
        forma = comparar(isolar_exemplo(final, mapa, manter_cabeca=False), so_cabelo_ref)
        cor = diferenca_cor(final, cabelo, ref, cabelo_ref)
        nota = forma - cor / 60
        notas.append((semente, round(forma, 3), round(cor, 1)))
        if melhor is None or nota > melhor[0]:
            melhor = nota, final
    if melhor is None:
        raise FotoInadequada("Não conseguimos um resultado fiel com essa foto. Tire outra, de frente e com boa luz.")

    # Volta ao tamanho original; fora da área alterada, os pixels são os da foto real.
    novo = np.asarray(Image.fromarray(melhor[1]).resize(recorte.size, Image.LANCZOS)).astype(np.float32)
    antigo = np.asarray(Image.fromarray(base).resize(recorte.size, Image.LANCZOS)).astype(np.float32)
    mudou = np.abs(melhor[1].astype(np.int16) - base).max(axis=2) > 2
    peso = np.asarray(Image.fromarray(dilatar(mudou, 3).astype(np.uint8) * 255).resize(recorte.size, Image.BILINEAR), np.float32)[..., None] / 255
    saida = original.copy()
    real = original[y0:y1, x0:x1].astype(np.float32)
    # Onde a mudança é parcial, preserva o detalhe fino da câmera.
    alfa = np.clip(np.abs(novo - antigo).max(axis=2, keepdims=True) / 12, 0, 1) * peso
    saida[y0:y1, x0:x1] = np.clip((real + novo - antigo) * (1 - alfa) * peso + novo * alfa + real * (1 - peso) * (1 - alfa) + 0.5, 0, 255)
    arquivo = io.BytesIO()
    Image.fromarray(saida).save(arquivo, "JPEG", quality=94, subsampling=0)
    return arquivo.getvalue(), notas


def baixar():
    """Deixa os modelos prontos no disco, sem usar a GPU."""
    from huggingface_hub import hf_hub_download, snapshot_download

    snapshot_download(MODELO)
    hf_hub_download(ACELERADOR, ACELERADOR_ARQUIVO)
    snapshot_download(COMPARADOR, allow_patterns=["*.json", "model.safetensors"])


def conferir_ambiente():
    if not URL.startswith("https://") or not CHAVE:
        sys.exit("Defina AGENDA_URL (com https://) e CHAVE_GPU.")


def atender(pedido, segmentar, gerar, comparar):
    inicio = time.monotonic()
    try:
        imagem, _ = simular(base64.b64decode(pedido["current"]), base64.b64decode(pedido["example"]), segmentar, gerar, comparar)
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


def trabalhar(segmentar, gerar, comparar, ocioso=None):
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
            atender(pedido, segmentar, gerar, comparar)
            ultimo, limite = time.monotonic(), ocioso
        else:
            time.sleep(1)
    print("Fila vazia; encerrando.", flush=True)


def main():
    conferir_ambiente()
    print("Carregando o modelo; na primeira vez ele é baixado e pode demorar.", flush=True)
    segmentar, gerar, comparar = abrir_segmentador(), abrir_modelo(), abrir_comparador()
    print("GPU pronta.", flush=True)
    trabalhar(segmentar, gerar, comparar)


if __name__ == "__main__":
    main()
