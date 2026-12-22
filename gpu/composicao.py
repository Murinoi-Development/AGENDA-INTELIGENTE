"""Prepara as duas fotos e garante que só o cabelo muda na foto da cliente."""
import cv2
import numpy as np

FUNDO, CABELO, CORPO, ROSTO, ROUPA, OUTROS = range(6)


class RostoAlterado(Exception):
    """A versão gerada mudou o rosto ou o enquadramento; é descartada."""


def _nucleo(raio):
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * raio + 1,) * 2)


def dilatar(mascara, raio):
    return cv2.dilate(mascara.astype(np.uint8), _nucleo(raio)) > 0


def erodir(mascara, raio):
    return cv2.erode(mascara.astype(np.uint8), _nucleo(raio)) > 0


def maior_parte(mascara):
    """Fica só com a maior região, para ignorar outra pessoa ou ruído ao fundo."""
    n, rotulos, dados, _ = cv2.connectedComponentsWithStats(mascara.astype(np.uint8))
    return mascara if n < 2 else rotulos == 1 + int(np.argmax(dados[1:, cv2.CC_STAT_AREA]))


def limites(mascara):
    ys, xs = np.where(mascara)
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


def recorte_cabeca(classes):
    """Área da cabeça e dos ombros: o modelo gasta toda a resolução onde o cabelo está."""
    h, w = classes.shape
    x0, y0, x1, y1 = limites(maior_parte(classes == ROSTO))
    lr, ar, cx = x1 - x0, y1 - y0, (x0 + x1) / 2
    esq, dir_ = cx - 2.1 * lr, cx + 2.1 * lr
    topo, base = y0 - 1.1 * ar, y1 + 2.2 * ar
    cabelo = classes == CABELO
    if cabelo.any():  # nunca corta o cabelo atual
        a, b, c, d = limites(maior_parte(cabelo))
        esq, topo, dir_, base = min(esq, a - 10), min(topo, b - 10), max(dir_, c + 10), max(base, d + 10)
    return max(0, int(esq)), max(0, int(topo)), min(w, int(dir_)), min(h, int(base))


def isolar_exemplo(rgb, classes, manter_cabeca=True):
    """Deixa só o cabelo do exemplo, com a cabeça desfocada para mostrar onde ele assenta.

    O desfoque apaga os traços da outra pessoa antes de a imagem chegar ao gerador.
    """
    cabelo = maior_parte(classes == CABELO)
    peso = cv2.GaussianBlur(dilatar(cabelo, 2).astype(np.float32), (0, 0), 1.5)[..., None]
    base = np.full(rgb.shape, 205, np.float32)
    area = cabelo.copy()
    if manter_cabeca:
        a, b, c, d = limites(cabelo)
        pele = np.isin(classes, (ROSTO, CORPO)) & dilatar(cabelo, max(3, (c - a) // 3))
        if (classes == ROSTO).any():
            sigma = max(3.0, (c - a) / 8)
            m = pele.astype(np.float32)
            soma = cv2.GaussianBlur(rgb.astype(np.float32) * m[..., None], (0, 0), sigma)
            borrada = soma / np.maximum(cv2.GaussianBlur(m, (0, 0), sigma), 1e-3)[..., None]
            base[pele] = borrada[pele]
            area |= pele
    saida = rgb * peso + base * (1 - peso)
    x0, y0, x1, y1 = limites(area)
    m = int(0.06 * max(x1 - x0, y1 - y0)) + 1
    return np.clip(saida, 0, 255).astype(np.uint8)[max(0, y0 - m):y1 + m, max(0, x0 - m):x1 + m]


def comprimento(classes):
    """Onde o cabelo termina: distância até o queixo, em larguras de rosto. None se não der para medir."""
    cabelo, rosto = maior_parte(classes == CABELO), classes == ROSTO
    if not cabelo.any() or rosto.mean() < 0.005 or cabelo[-3:].any():  # sem rosto, ou cortado pela foto
        return None
    x0, _, x1, queixo = limites(maior_parte(rosto))
    linhas = np.where(cabelo)[0]
    return float((np.percentile(linhas, 98) - queixo) / (x1 - x0))


def alinhar(original, gerada, classes_o, classes_g):
    """Corrige pequenos deslocamentos e zoom que modelos de edição costumam introduzir."""
    h, w = classes_o.shape
    fixo_o = (~dilatar(classes_o == CABELO, 5)).astype(np.uint8) * 255
    fixo_g = (~dilatar(classes_g == CABELO, 5)).astype(np.uint8) * 255
    valida = np.ones((h, w), bool)
    sift = cv2.SIFT_create(3000)
    ko, do = sift.detectAndCompute(cv2.cvtColor(original, cv2.COLOR_RGB2GRAY), fixo_o)
    kg, dg = sift.detectAndCompute(cv2.cvtColor(gerada, cv2.COLOR_RGB2GRAY), fixo_g)
    if do is None or dg is None or len(ko) < 12 or len(kg) < 12:
        return gerada, classes_g, valida
    pares = [p[0] for p in cv2.BFMatcher().knnMatch(dg, do, k=2) if len(p) == 2 and p[0].distance < 0.75 * p[1].distance]
    if len(pares) < 12:
        return gerada, classes_g, valida
    m, dentro = cv2.estimateAffinePartial2D(np.float32([kg[p.queryIdx].pt for p in pares]),
                                            np.float32([ko[p.trainIdx].pt for p in pares]), ransacReprojThreshold=2.5)
    if m is None or dentro.sum() < 12:
        return gerada, classes_g, valida
    escala, giro = np.hypot(m[0, 0], m[1, 0]), abs(np.degrees(np.arctan2(m[1, 0], m[0, 0])))
    if not 0.85 < escala < 1.15 or giro > 6 or np.abs(m[:, 2]).max() > 0.2 * max(h, w):
        return gerada, classes_g, valida
    return (cv2.warpAffine(gerada, m, (w, h), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REPLICATE),
            cv2.warpAffine(classes_g, m, (w, h), flags=cv2.INTER_NEAREST, borderMode=cv2.BORDER_REPLICATE),
            cv2.warpAffine(valida.astype(np.uint8), m, (w, h), flags=cv2.INTER_NEAREST) > 0)


def igualar_luz(original, gerada, classes_o, classes_g):
    """Ajusta a luz da versão gerada pela da foto real, medindo só o que não é cabelo."""
    fixo = ~dilatar((classes_o == CABELO) | (classes_g == CABELO), 6) & (classes_o == classes_g)
    if fixo.sum() < 500:
        return gerada
    peso = fixo.astype(np.float32)
    sigma = max(original.shape[:2]) / 12
    dif = (original.astype(np.float32) - gerada) * peso[..., None]
    dif = cv2.GaussianBlur(np.clip(dif, -40, 40), (0, 0), sigma)
    norma = cv2.GaussianBlur(peso, (0, 0), sigma)[..., None]
    media = np.median((original.astype(np.float32) - gerada)[fixo], axis=0)
    correcao = (dif + 0.05 * media) / (norma + 0.05)
    return np.clip(gerada + correcao, 0, 255).astype(np.uint8)


def conferir_rosto(original, gerada, classes_o, classes_g, raio):
    rosto = classes_o == ROSTO
    visivel = rosto & (classes_g != CABELO)  # franja nova pode cobrir a testa
    if visivel.sum() < 0.35 * rosto.sum():
        raise RostoAlterado("rosto coberto")
    if (visivel & (classes_g == ROSTO)).sum() < 0.8 * visivel.sum():
        raise RostoAlterado("rosto deslocado")
    nucleo = erodir(visivel, raio)
    if not nucleo.any():
        raise RostoAlterado("rosto pequeno")
    dif = gerada[nucleo].astype(np.float32) - original[nucleo].astype(np.float32)
    dif -= dif.mean(axis=0)
    if np.abs(dif).mean() > 16:
        raise RostoAlterado("traços alterados")


def compor(original, gerada, classes_o, classes_g, sem_cabelo=False):
    """Junta o cabelo novo à foto real. Devolve a imagem e a máscara do cabelo novo.

    Com `sem_cabelo`, confere a etapa que retira o cabelo atual.
    """
    gerada, classes_g, valida = alinhar(original, gerada, classes_o, classes_g)
    gerada = igualar_luz(original, gerada, classes_o, classes_g)
    raio = max(2, round(min(original.shape[:2]) / 200))
    conferir_rosto(original, gerada, classes_o, classes_g, raio)
    antes, depois = classes_o == CABELO, classes_g == CABELO
    if sem_cabelo:
        if depois.sum() > 0.12 * antes.sum():
            raise RostoAlterado("cabelo atual não saiu por completo")
    elif depois.mean() < 0.005:
        raise RostoAlterado("cabelo não encontrado na versão gerada")
    pele = erodir((classes_o == ROSTO) & ~depois, 2 * raio)
    # Folga maior no cabelo antigo: fios soltos fora da máscara não podem sobrar.
    muda = (dilatar(antes, 10 * raio) | dilatar(depois, 3 * raio)) & ~pele & erodir(valida, raio)
    peso = cv2.GaussianBlur(muda.astype(np.float32), (0, 0), raio)[..., None]
    peso[~valida] = 0
    saida = gerada * peso + original * (1 - peso)
    return np.clip(saida + 0.5, 0, 255).astype(np.uint8), depois


def diferenca_cor(rgb_a, cabelo_a, rgb_b, cabelo_b):
    """Distância de cor entre dois cabelos (tons escuros, médios e claros), em unidades Lab."""
    def tons(rgb, m):
        fino = erodir(m, 2)
        lab = cv2.cvtColor(rgb.astype(np.float32) / 255, cv2.COLOR_RGB2LAB)[fino if fino.sum() > 50 else m]
        lab = lab[np.argsort(lab[:, 0])]
        return np.array([p.mean(axis=0) for p in np.array_split(lab, 3)])
    return float(np.linalg.norm(tons(rgb_a, cabelo_a) - tons(rgb_b, cabelo_b), axis=1).mean())
