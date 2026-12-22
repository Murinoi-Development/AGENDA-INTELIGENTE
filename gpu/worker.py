"""Espelho de IA: busca pedidos na agenda, simula o cabelo na GPU e devolve o resultado.

As fotos ficam apenas na memória. Nada é gravado em disco nem registrado em log.
"""
import base64
import functools
import io
import json
import os
import random
import sys
import time
import urllib.error
import urllib.request

import numpy as np
from PIL import Image

from composicao import (CABELO, FUNDO, ROSTO, MapaCor, RostoAlterado, area_do_corte, area_dos_tracos, compor, comprimento, crescer,
                        dilatar, isolar_exemplo, limites, limpar_cabelo, maior_parte, recorte_cabeca)
from fill import Motor

URL = os.environ.get("AGENDA_URL", "").rstrip("/")
CHAVE = os.environ.get("CHAVE_GPU", "")
COMPARADOR = "facebook/dinov2-base"
VERSOES = int(os.environ.get("VERSOES", "3"))
SEGMENTADOR = os.environ.get("SEGMENTADOR", "segmentador.tflite")
PONTOS = os.environ.get("PONTOS", "rosto.task")
# O Fill não obedece a ordens de edição: o texto descreve como a foto pronta deve ser.
FOTO = "Real unretouched photograph, same camera, light and grain as the rest of the picture."
FIOS = ("Real human hair growing from the natural hairline: thousands of fine irregular strands, soft matte natural sheen, a few flyaway hairs, "
        "soft roots, natural shadow on the skin. ")
RETIRAR = (
    "Portrait of a completely bald person with a clean shaven smooth scalp, natural skin tone and natural head shape. "
    "Bare forehead, ears, neck and shoulders, with the same clothes and the same background continuing naturally behind the head. " + FOTO
)
APLICAR = (
    "A pair of photographs side by side showing exactly the same hairstyle on two people. On the left, the hairstyle reference, with the face blurred on purpose. "
    "On the right, a salon client wearing the identical hairstyle: same haircut, same length at every point, same fringe, parting, layers, volume and texture, "
    "same colors in the same places. {comprimento}Colors: {cor}. {descricao}" + FIOS + FOTO
)
COLORIR = (
    "Portrait of a salon client with freshly colored hair: {cor}. Clear contrast between lighter and darker sections, with soft natural transitions, "
    "like the work of a master colorist. " + FIOS + FOTO
)
EDITAR = "Portrait of a salon client. {pedido} " + FIOS + FOTO
EDITAR_AO_LADO = (
    "A pair of photographs side by side of the same person in the same pose. On the left, before a small change to the hair. On the right, after it: {pedido} "
    + FIOS + FOTO
)
Image.MAX_IMAGE_PIXELS = 6_000_000


class FotoInadequada(Exception):
    pass


def chamar(caminho, corpo, prazo=90):
    pedido = urllib.request.Request(
        f"{URL}/api/worker/{caminho}", json.dumps(corpo).encode(),
        {"Content-Type": "application/json", "Authorization": f"Bearer {CHAVE}", "User-Agent": "espelho-gpu"})
    with urllib.request.urlopen(pedido, timeout=prazo) as r:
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


@functools.cache
def _abrir_pontos():
    from mediapipe.tasks.python import BaseOptions, vision

    return vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(base_options=BaseOptions(model_asset_path=PONTOS)))


def achar_tracos(rgb):
    """Área dos olhos, sobrancelhas, nariz e boca, ou None se os pontos do rosto não forem encontrados."""
    if not os.path.exists(PONTOS):
        return None
    import mediapipe as mp

    rostos = _abrir_pontos().detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb))).face_landmarks
    if not rostos:
        return None
    h, w = rgb.shape[:2]
    return area_dos_tracos([(p.x * w, p.y * h) for p in rostos[0]], (h, w))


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


def frase_comprimento(r):
    if r is None:
        return ""
    for teto, onde in ((-0.3, "The hair is very short: it ends around the ears, the nape is cropped close, and no hair falls below the earlobes or touches the neck, which is completely bare. "),
                       (0.1, "The hair is short: it ends at the jaw and leaves the neck bare. "),
                       (0.55, "The hair ends at mid neck, above the shoulders. "), (1.1, "The hair ends at the shoulders. "),
                       (1.9, "The hair ends at the upper chest. ")):
        if r < teto:
            return onde
    return "The hair is long, falling well below the chest. "


class Cliente:
    """A foto real da cliente: recorta a cabeça, gera sobre ela e devolve tudo o que não é cabelo intacto."""

    def __init__(self, foto, segmentar, motor):
        self.segmentar, self.motor, self.recusas = segmentar, motor, []
        self.original, classes = foto, segmentar(foto)
        if (classes == ROSTO).mean() < 0.01:
            raise FotoInadequada("Não encontramos seu rosto na foto de hoje. Tire de frente, com boa luz.")
        self.area = x0, y0, x1, y1 = recorte_cabeca(classes)
        self.trabalho = ajustar(Image.fromarray(foto[y0:y1, x0:x1]))
        self.base = np.asarray(self.trabalho)
        self.classes = segmentar(self.base)
        self.tracos = achar_tracos(self.base)

    def _gerar(self, foto, area, texto, semente, **opcoes):
        """Devolve a foto montada e a máscara do cabelo, ou None se o rosto tiver mudado."""
        gerada = np.asarray(self.motor.gerar(foto, area, texto, semente, **opcoes).resize(self.trabalho.size, Image.LANCZOS))
        try:
            return compor(self.base, gerada, self.classes, self.segmentar(gerada), tracos=self.tracos)
        except RostoAlterado as e:
            self.recusas.append(f"descartada ({', '.join(opcoes) or 'texto'}): {e}")
            print(self.recusas[-1], flush=True)
            return None

    def _devolver(self, final):
        """Volta ao tamanho original; fora da área alterada, os pixels são os da foto real."""
        x0, y0, x1, y1 = self.area
        tamanho = x1 - x0, y1 - y0
        novo, antigo = (np.asarray(Image.fromarray(i).resize(tamanho, Image.LANCZOS)).astype(np.float32) for i in (final, self.base))
        mudou = dilatar(np.abs(final.astype(np.int16) - self.base).max(axis=2) > 2, 3)
        peso = np.asarray(Image.fromarray(mudou.astype(np.uint8) * 255).resize(tamanho, Image.BILINEAR), np.float32)[..., None] / 255
        real = self.original[y0:y1, x0:x1].astype(np.float32)
        # Onde a mudança é parcial, preserva o detalhe fino da câmera.
        alfa = np.clip(np.abs(novo - antigo).max(axis=2, keepdims=True) / 12, 0, 1) * peso
        saida = self.original.copy()
        saida[y0:y1, x0:x1] = np.clip((real + (novo - antigo) * peso) * (1 - alfa) + novo * alfa + 0.5, 0, 255)
        arquivo = io.BytesIO()
        Image.fromarray(saida).save(arquivo, "JPEG", quality=94, subsampling=0)
        return arquivo.getvalue()


class Caso(Cliente):
    """Simulação nova: tudo o que se aprende das duas fotos antes de criar as versões."""

    def __init__(self, atual, exemplo, segmentar, motor, comparar):
        super().__init__(np.asarray(abrir(atual)), segmentar, motor)
        self.comparar = comparar
        self._ler_exemplo(np.asarray(abrir(exemplo)))
        self._retirar_cabelo()

    def _ler_exemplo(self, foto):
        classes = self.segmentar(foto)
        cabelo = classes == CABELO
        if cabelo.mean() < 0.01:
            raise FotoInadequada("Não encontramos o cabelo na foto de exemplo. Use uma em que ele apareça inteiro e de perto.")
        # Aproxima da cabeça: o exemplo pode ser qualquer foto, até de corpo inteiro.
        a, b, c, d = limites(maior_parte(cabelo))
        folga = int(0.6 * max(c - a, d - b))
        foto = foto[max(0, b - folga):d + folga, max(0, a - folga):c + folga]
        if min(foto.shape[:2]) < 200:
            raise FotoInadequada("O cabelo está muito pequeno na foto de exemplo. Use uma foto mais de perto.")
        foto = np.asarray(ajustar(Image.fromarray(foto)))
        classes = self.segmentar(foto)
        if not (classes == CABELO).any():
            raise FotoInadequada("Não encontramos o cabelo na foto de exemplo. Use uma em que ele apareça inteiro e de perto.")
        # Brincos e outros cabelos ao fundo viram fundo.
        cabelo = limpar_cabelo(classes == CABELO)
        classes = np.where(cabelo, CABELO, np.where(classes == CABELO, FUNDO, classes))
        self.guia = ajustar(Image.fromarray(isolar_exemplo(foto, classes)))
        self.area_corte = area_do_corte(cabelo, classes, self.classes, achar_tracos(foto), self.tracos)
        self.so_cabelo_ref = isolar_exemplo(foto, classes, manter_cabeca=False)
        self.fim_ref = comprimento(classes)
        self.cores = MapaCor(foto, cabelo, classes)
        self.descricao = self.motor.descrever(Image.fromarray(foto))

    def _retirar_cabelo(self):
        # Com o cabelo atual na imagem, o contorno dele puxaria o comprimento do corte novo. Por isso ele sai antes.
        self.partida, self.sem_cabelo = self.trabalho, False
        if (self.classes == CABELO).mean() < 0.01:
            return
        area = crescer(self.classes == CABELO, self.classes, 0.08)
        for semente in range(3):
            limpa = np.asarray(self.motor.gerar(self.trabalho, area, RETIRAR, semente).resize(self.trabalho.size, Image.LANCZOS))
            try:
                pronta, _ = compor(self.base, limpa, self.classes, self.segmentar(limpa), sem_cabelo=True, tracos=self.tracos)
            except RostoAlterado as e:
                print(f"retirada {semente + 1} descartada: {e}", flush=True)
                continue
            self.partida, self.sem_cabelo = Image.fromarray(pronta), True
            return

    def _avaliar(self, foto, cabelo):
        """Quanto a versão se parece com o exemplo em forma, cor e comprimento."""
        mapa = np.where(cabelo, CABELO, np.where(self.classes == CABELO, FUNDO, self.classes))
        fim = comprimento(mapa)
        so_cabelo = isolar_exemplo(foto, np.where(cabelo, CABELO, FUNDO), manter_cabeca=False)
        return {
            "forma": round(self.comparar(so_cabelo, self.so_cabelo_ref), 3),
            "cor": round(self.cores.distancia(foto, cabelo, self.classes), 1),
            "comprimento": 0.0 if fim is None or self.fim_ref is None else round(abs(fim - self.fim_ref), 2),
        }

    def criar(self, versoes=VERSOES):
        """Escolhe o melhor corte entre várias versões, acerta a cor e devolve até 3 opções em JPEG e o relatório."""
        cor = self.cores.frase()
        notas_exemplo = f"Hairdresser's notes: {self.descricao} " if self.descricao else ""
        texto = APLICAR.format(comprimento=frase_comprimento(self.fim_ref), cor=cor, descricao=notas_exemplo)
        area = self.area_corte
        if not self.sem_cabelo:  # o cabelo atual ficou: ele precisa ser todo redesenhado
            area = area | crescer(self.classes == CABELO, self.classes, 0.08)

        # 1. Corte. O exemplo entra ao lado da foto; em metade das versões, também como estilo. Os dois jeitos concorrem.
        self.cortes, relatorio = [], [f"cores medidas: {cor}"]
        certas = versoes + 2
        for i in range(certas + 3):
            if i >= certas and self.cortes:
                break
            estilo = {} if i % 2 else {"estilo": Image.fromarray(self.so_cabelo_ref)}
            feita = self._gerar(self.partida, area, texto, i, referencia=self.guia, **estilo)
            if feita:
                m = self._avaliar(*feita)
                # A cor pesa pouco aqui: ela é acertada na próxima etapa.
                self.cortes.append((m["forma"] - m["cor"] / 200 - 0.4 * min(m["comprimento"], 1.5), *feita, m))
                relatorio.append(f"corte {len(self.cortes)} ({'com' if estilo else 'sem'} estilo): {m}")
        if not self.cortes:
            raise FotoInadequada("Não conseguimos um resultado fiel com essa foto. Tire outra, de frente e com boa luz.")
        ordem = sorted(range(len(self.cortes)), key=lambda i: -self.cortes[i][0])
        relatorio.append(f"cortes escolhidos: {[i + 1 for i in ordem[:2]]}")

        # 2. Cor. Parte do corte já pintado com as cores medidas; o modelo transforma isso em fio natural.
        # A última versão usa o segundo melhor corte, para a cliente ter opções diferentes de verdade.
        self.cores_criadas, opcoes = [], []
        for semente in range(versoes):
            qual = ordem[1] if semente and semente == versoes - 1 and len(ordem) > 1 else ordem[0]
            _, foto, cabelo, antes = self.cortes[qual]
            pintada = Image.fromarray(self.cores.colorir(foto, cabelo, self.classes))
            feita = self._gerar(pintada, crescer(cabelo, self.classes, 0.03), COLORIR.format(cor=cor), semente, forca=0.5)
            if not feita:
                continue
            m = self._avaliar(*feita)
            mesmo_corte = (feita[1] & cabelo).sum() / (feita[1] | cabelo).sum()
            self.cores_criadas.append(feita[0])
            relatorio.append(f"cor {len(self.cores_criadas)} (corte {qual + 1}): {m}, corte mantido {mesmo_corte:.2f}")
            if mesmo_corte > 0.75 and m["cor"] < max(antes["cor"], 6):
                opcoes.append((m["forma"] - m["cor"] / 60 - 0.4 * min(m["comprimento"], 1.5), feita[0]))
        opcoes.sort(key=lambda o: -o[0])
        if not opcoes:  # sem acabamento aprovado, vale o corte com as cores medidas
            _, foto, cabelo, _ = self.cortes[ordem[0]]
            opcoes = [(0, self.cores.colorir(foto, cabelo, self.classes))]
        finais = [foto for _, foto in opcoes[:3]]
        relatorio += self.recusas
        return [self._devolver(foto) for foto in finais], relatorio


class Ajuste(Cliente):
    """Mudança pedida por escrito sobre a opção que a cliente escolheu."""

    def __init__(self, atual, escolhida, pedido, segmentar, motor):
        super().__init__(np.asarray(abrir(atual)), segmentar, motor)
        escolhida = np.asarray(abrir(escolhida))
        if escolhida.shape != self.original.shape:
            raise FotoInadequada("Essa simulação não corresponde à sua foto. Comece de novo.")
        x0, y0, x1, y1 = self.area
        self.partida = Image.fromarray(escolhida[y0:y1, x0:x1]).resize(self.trabalho.size, Image.LANCZOS)
        self.instrucao = motor.interpretar(self.partida, pedido)
        self.cabelo = self.segmentar(np.asarray(self.partida)) == CABELO
        if not self.instrucao or not self.cabelo.any():
            raise FotoInadequada("Não entendi a mudança no cabelo. Escreva, por exemplo: franja mais curta e cor menos laranja.")

    def criar(self, versoes=2):
        """Devolve até `versoes` opções em JPEG."""
        antes = np.asarray(self.partida).astype(np.int16)
        tipo, descricao = self.instrucao
        if tipo == "COLOR":  # o corte fica: só os fios mudam, partindo dos atuais
            area, texto, opcoes = crescer(self.cabelo, self.classes, 0.03), EDITAR, {"forca": 0.85}
        else:  # o cabelo de agora vai ao lado, para o que não foi pedido continuar igual
            area = crescer(self.cabelo, self.classes, 0.15, abaixo=0.8 if tipo == "LONGER" else 0)
            texto, opcoes = EDITAR_AO_LADO, {"referencia": self.partida}
        feitas, inicio = [], random.randrange(1 << 30)  # repetir o pedido traz versões diferentes
        for i in range(versoes + 2):
            if len(feitas) == versoes:
                break
            feita = self._gerar(self.partida, area, texto.format(pedido=descricao), inicio + i, **opcoes)
            # A montagem parte sempre da foto real: rosto, roupa e fundo não se desgastam a cada ajuste.
            if feita and np.abs(feita[0] - antes)[feita[1]].mean() > 3:
                feitas.append(feita[0])
        if not feitas:
            raise FotoInadequada("O cabelo quase não mudou. Escreva o pedido com mais detalhes.")
        return [self._devolver(f) for f in feitas]


def baixar():
    """Deixa os modelos prontos no disco, sem usar a GPU."""
    import fill
    from huggingface_hub import snapshot_download

    fill.baixar()
    snapshot_download(COMPARADOR, allow_patterns=["*.json", "model.safetensors"])


def provar(motor, segmentar, comparar):
    """Simulação completa com duas pessoas inventadas pela própria IA: prova o caminho inteiro sem foto de ninguém."""
    folha = Image.new("RGB", (896, 1152), (128, 128, 128))
    tudo = np.ones((folha.height, folha.width), bool)

    def pessoa(cabelo, semente):
        saida = io.BytesIO()
        motor.gerar(folha, tudo, f"Studio portrait photograph of an adult woman facing the camera, head and shoulders, plain light background, {cabelo}", semente).save(
            saida, "JPEG", quality=94)
        return saida.getvalue()

    atual, exemplo = pessoa("long straight dark brown hair falling over the chest", 1), pessoa("short layered copper pixie haircut with a side fringe", 2)
    inicio = time.monotonic()
    caso = Caso(atual, exemplo, segmentar, motor, comparar)
    opcoes, relatorio = caso.criar()
    tempo = time.monotonic() - inicio
    mudada = Ajuste(atual, opcoes[0], "deixe o cabelo loiro mel", segmentar, motor).criar(versoes=1)
    return {"hoje": atual, "exemplo": exemplo, **{f"opcao-{i}": o for i, o in enumerate(opcoes, 1)}, "ajuste": mudada[0]}, [
        f"simulação em {tempo:.0f}s", f"cabelo retirado: {'sim' if caso.sem_cabelo else 'não'}", *relatorio]


def conferir_ambiente():
    if not URL.startswith("https://") or not CHAVE:
        sys.exit("Defina AGENDA_URL (com https://) e CHAVE_GPU.")


def atender(pedido, segmentar, motor, comparar):
    inicio = time.monotonic()
    try:
        atual = base64.b64decode(pedido["current"])
        if "request" in pedido:
            imagens = Ajuste(atual, base64.b64decode(pedido["result"]), pedido["request"], segmentar, motor).criar()
        else:
            imagens, _ = Caso(atual, base64.b64decode(pedido["example"]), segmentar, motor, comparar).criar()
        resposta = {"images": [base64.b64encode(i).decode() for i in imagens]}
    except FotoInadequada as e:
        resposta = {"error": str(e)}
    except Exception as e:  # um pedido com defeito não derruba o serviço
        print(f"Falha: {type(e).__name__}", flush=True)
        resposta = {"error": "Algo falhou na simulação. Tente de novo."}
    for espera in (2, 5, 10, 20, 0):  # queda de rede na entrega não joga fora a simulação pronta
        try:
            chamar(pedido["id"], resposta)
            break
        except (OSError, ValueError) as e:
            print(f"Resultado não entregue ({type(e).__name__}).", flush=True)
            if isinstance(e, urllib.error.HTTPError) and e.code < 500:
                break
            time.sleep(espera)
    print(f"Pedido concluído em {time.monotonic() - inicio:.1f}s", flush=True)


def trabalhar(segmentar, motor, comparar, ocioso=None):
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
            atender(pedido, segmentar, motor, comparar)
            ultimo, limite = time.monotonic(), ocioso
        else:
            time.sleep(1)
    print("Fila vazia; encerrando.", flush=True)


def main():
    conferir_ambiente()
    print("Carregando o modelo; na primeira vez ele é baixado e pode demorar.", flush=True)
    segmentar, motor, comparar = abrir_segmentador(), Motor(), abrir_comparador()
    print("GPU pronta.", flush=True)
    trabalhar(segmentar, motor, comparar)


if __name__ == "__main__":
    main()
