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
        pele = maior_parte(classes == ROSTO) | ((classes == CORPO) & dilatar(cabelo, max(3, (c - a) // 4)))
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


def acima_dos_olhos(classes, altura):
    """Faixa da foto acima do queixo por `altura` larguras de rosto."""
    rosto = maior_parte(classes == ROSTO)
    faixa = np.zeros(classes.shape, bool)
    if rosto.any():
        x0, _, x1, queixo = limites(rosto)
        faixa[:max(0, int(queixo - altura * (x1 - x0)))] = True
    return faixa


SOBRANCELHAS = (70, 63, 105, 66, 107, 55, 65, 52, 53, 46), (336, 296, 334, 293, 300, 285, 295, 282, 283, 276)
OLHOS = (33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246), (263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466)


def area_dos_tracos(pontos, formato):
    """Do queixo ao alto das sobrancelhas, pelos 468 pontos do rosto: o que faz a cliente ser ela.

    Devolve a área e, à parte, cada olho e cada sobrancelha.
    """
    pontos = np.asarray(pontos, np.float32)
    cima = pontos[10] - pontos[152]  # do queixo para a testa, mesmo com a cabeça inclinada
    altura = float(np.linalg.norm(cima))
    subida = pontos @ (cima / altura)
    ate = subida[list(sum(SOBRANCELHAS, ()))].max() + 0.02 * altura
    # Leva os pontos da testa até a altura das sobrancelhas, para as têmporas entrarem na área.
    baixados = pontos - np.maximum(subida - ate, 0)[:, None] * (cima / altura)

    def preencher(p):
        area = np.zeros(formato, np.uint8)
        cv2.fillConvexPoly(area, cv2.convexHull(np.round(p).astype(np.int32)), 1)
        return area > 0

    folga = max(1, round(0.02 * altura))
    return preencher(baixados), [dilatar(preencher(pontos[list(p)]), folga) for p in SOBRANCELHAS + OLHOS]


def _lab(rgb):
    return cv2.cvtColor(rgb.astype(np.float32) / 255, cv2.COLOR_RGB2LAB)


TONS = {
    "black": (22, 18, 18), "very dark brown": (48, 32, 25), "dark brown": (75, 50, 36), "chestnut brown": (105, 68, 45),
    "light brown": (140, 100, 70), "ash brown": (120, 105, 92), "dark auburn": (92, 38, 24), "auburn red": (135, 55, 30),
    "copper": (175, 85, 35), "golden copper": (200, 120, 45), "caramel": (180, 125, 75), "honey blonde": (208, 160, 95),
    "golden blonde": (225, 185, 110), "beige blonde": (215, 190, 155), "platinum blonde": (238, 228, 208), "gray": (150, 150, 150),
    "silver": (205, 208, 212), "burgundy": (95, 25, 40), "vivid red": (190, 30, 35), "pink": (230, 130, 170), "purple": (110, 60, 140),
    "blue": (50, 85, 165), "green": (60, 130, 85),
}


def nome_cor(lab):
    nomes = list(TONS)
    tabela = _lab(np.array([[TONS[n] for n in nomes]], np.uint8))[0]
    return nomes[int(np.argmin(np.linalg.norm((tabela - lab) * (0.7, 1, 1), axis=1)))]


class MapaCor:
    """Cores do exemplo e onde cada uma fica na cabeça (mecha de um lado, raiz, pontas)."""

    PASSO = 40  # pontos do mapa por largura de rosto
    X, Y = 2.5, (3.0, 2.5)  # alcance: para os lados, e acima e abaixo do queixo

    def __init__(self, rgb, cabelo, classes):
        lab = _lab(rgb)
        fino = erodir(cabelo, 3)
        fino = fino if fino.sum() > 200 else cabelo
        self.media = np.median(lab[fino], axis=0)
        ordem = lab[fino][np.argsort(lab[fino][:, 0], kind="stable")]
        self.tons = np.array([np.median(p, axis=0) for p in np.array_split(ordem, 8)])  # do fio escuro ao claro
        # Como os fios variam em torno da cor local: do mais escuro ao mais claro, com o tom que cada um tem.
        sobra = (lab - _suave(lab, cabelo, 10))[fino]
        sobra = sobra[np.argsort(sobra[:, 0], kind="stable")]
        self.fios = np.array([p.mean(axis=0) for p in np.array_split(sobra, 24)])
        self.mapa = None
        cabeca = _cabeca(classes)
        if cabeca is None:
            return
        cx, queixo, largura = cabeca
        lados, altos = int(2 * self.X * self.PASSO), int(sum(self.Y) * self.PASSO)
        u, v = np.meshgrid(np.arange(lados) / self.PASSO - self.X, np.arange(altos) / self.PASSO - self.Y[0])
        mx, my = (u * largura + cx).astype(np.float32), (v * largura + queixo).astype(np.float32)
        peso = cv2.GaussianBlur(fino.astype(np.float32), (0, 0), largura / self.PASSO / 2)
        cor = cv2.GaussianBlur(lab * fino[..., None].astype(np.float32), (0, 0), largura / self.PASSO / 2)
        peso, cor = cv2.remap(peso, mx, my, cv2.INTER_LINEAR), cv2.remap(cor, mx, my, cv2.INTER_LINEAR)
        self.coberto = peso > 0.5
        if self.coberto.sum() < 100:
            return
        # Espalha as cores para onde o exemplo não tem cabelo, do detalhe local até a média geral.
        mapa = np.broadcast_to(self.media, cor.shape).astype(np.float32).copy()
        for sigma in (60, 25, 10, 4):
            p, c = cv2.GaussianBlur(peso, (0, 0), sigma), cv2.GaussianBlur(cor, (0, 0), sigma)
            k = np.clip(p / 0.15, 0, 1)[..., None]
            mapa = mapa * (1 - k) + c / np.maximum(p, 1e-4)[..., None] * k
        self.mapa = mapa

    def na_foto(self, classes):
        """O mapa levado à cabeça da cliente, ou None se não houver posição para comparar."""
        cabeca = _cabeca(classes)
        if self.mapa is None or cabeca is None:
            return None
        cx, queixo, largura = cabeca
        y, x = np.mgrid[:classes.shape[0], :classes.shape[1]]
        mx = (((x - cx) / largura + self.X) * self.PASSO).astype(np.float32)
        my = (((y - queixo) / largura + self.Y[0]) * self.PASSO).astype(np.float32)
        return cv2.remap(self.mapa, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

    def frase(self):
        """Descreve em inglês a cor medida em cada região, da esquerda para a direita da imagem."""
        if self.mapa is None:
            return f"from {nome_cor(self.tons[1])} in the depths to {nome_cor(self.tons[-2])} on the lightest strands"
        regioes = {"crown": (-0.4, 0.4, -2.2, -1.6), "left side of the fringe": (-0.5, -0.1, -1.6, -0.7), "right side of the fringe": (0.1, 0.5, -1.6, -0.7),
                   "hair at the left edge": (-0.9, -0.5, -1.4, -0.3), "hair at the right edge": (0.5, 0.9, -1.4, -0.3), "lengths below the jaw": (-1.3, 1.3, 0.1, 2.4)}
        partes = []
        for nome, (x0, x1, y0, y1) in regioes.items():
            corte = np.s_[int((y0 + self.Y[0]) * self.PASSO):int((y1 + self.Y[0]) * self.PASSO), int((x0 + self.X) * self.PASSO):int((x1 + self.X) * self.PASSO)]
            if self.coberto[corte].mean() > 0.08:
                partes.append(f"{nome} {nome_cor(np.median(self.mapa[corte][self.coberto[corte]], axis=0))}")
        return ", ".join(partes) + f"; lightest strands {nome_cor(self.tons[-1])}, deepest shadows {nome_cor(self.tons[0])}"

    def colorir(self, rgb, cabelo, classes):
        """Pinta o cabelo com as cores do exemplo no lugar certo, mantendo o desenho dos fios."""
        lab, alvo = _lab(rgb), self.na_foto(classes)
        if alvo is None:
            ordenado = np.sort(lab[..., 0][cabelo])
            posicao = np.searchsorted(ordenado, lab[..., 0]) / len(ordenado)
            novo = np.stack([np.interp(posicao, (np.arange(8) + 0.5) / 8, self.tons[:, i]) for i in range(3)], axis=-1)
        else:
            detalhe = lab[..., 0] - _suave(lab, cabelo, 10)[..., 0]
            forca = np.sqrt(_suave((detalhe ** 2)[..., None], cabelo, 10)[..., 0])
            detalhe /= np.maximum(forca, 0.8)
            ordenado = np.sort(detalhe[cabelo])
            posicao = np.searchsorted(ordenado, detalhe) / len(ordenado)
            eixo = (np.arange(len(self.fios)) + 0.5) / len(self.fios)
            novo = alvo + np.stack([np.interp(posicao, eixo, self.fios[:, i]) for i in range(3)], axis=-1)
        pintada = np.clip(cv2.cvtColor(novo.astype(np.float32), cv2.COLOR_LAB2RGB) * 255, 0, 255)
        peso = cv2.GaussianBlur(cabelo.astype(np.float32), (0, 0), 2)[..., None]
        return np.clip(pintada * peso + rgb * (1 - peso) + 0.5, 0, 255).astype(np.uint8)

    def distancia(self, rgb, cabelo, classes):
        """Diferença de cor, posição por posição, em unidades Lab. Claridade pesa menos: depende da luz da foto."""
        lab, alvo = _lab(rgb), self.na_foto(classes)
        if alvo is None:
            fio = lab[cabelo][np.argsort(lab[cabelo][:, 0], kind="stable")]
            dif = np.array([np.median(p, axis=0) for p in np.array_split(fio, 8)]) - self.tons
        else:
            dif = (_suave(lab, cabelo) - alvo)[cabelo]
        return float(np.linalg.norm(dif * (0.5, 1, 1), axis=1).mean())


def _cabeca(classes):
    rosto = maior_parte(classes == ROSTO)
    if rosto.mean() < 0.005:
        return None
    x0, _, x1, queixo = limites(rosto)
    return (x0 + x1) / 2, queixo, x1 - x0


def medida_do_rosto(classes, tracos=None):
    """Centro, queixo e largura do rosto. Pelos traços, quando há: cabelo sobre as laterais estreita a pele visível."""
    if tracos is not None and tracos[0].any():
        x0, _, x1, queixo = limites(tracos[0])
        return (x0 + x1) / 2, queixo, x1 - x0
    return _cabeca(classes)


def area_do_corte(cabelo_ref, classes_ref, classes, tracos_ref=None, tracos=None, folga=0.15):
    """Onde o corte do exemplo cai na cabeça da cliente: só ali a IA desenha, e assim o comprimento vem do exemplo."""
    dois = tracos_ref is not None and tracos is not None  # a mesma régua nas duas fotos
    ref, dela = medida_do_rosto(classes_ref, tracos_ref if dois else None), medida_do_rosto(classes, tracos if dois else None)
    pele = tracos[0] if tracos is not None else erodir(classes == ROSTO, 4) & ~acima_dos_olhos(classes, 0.9)
    if ref is None or dela is None:  # exemplo sem rosto: não há como medir, vale tudo menos o rosto
        return ~pele
    y, x = np.mgrid[:classes.shape[0], :classes.shape[1]].astype(np.float32)
    k = ref[2] / dela[2]
    # A borda se repete: cabelo cortado pelo enquadramento do exemplo continua até o fim da foto.
    levado = cv2.remap(cabelo_ref.astype(np.float32), ((x - dela[0]) * k + ref[0]).astype(np.float32), ((y - dela[1]) * k + ref[1]).astype(np.float32),
                       cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE) > 0.5
    return (dilatar(levado, max(4, round(folga * dela[2]))) & ~pele) | levado


def crescer(cabelo, classes, folga, abaixo=0):
    """Aumenta a máscara do cabelo em frações da largura do rosto; `abaixo` estende só para baixo."""
    cabeca = _cabeca(classes)
    largura = cabeca[2] if cabeca else classes.shape[1] / 3
    area = dilatar(cabelo, max(3, round(folga * largura)))
    if abaixo:
        n = max(1, round(abaixo * largura))
        area |= cv2.dilate(area.astype(np.uint8), np.ones((n, 1), np.uint8), anchor=(0, n - 1)) > 0
    return area


def _suave(valores, cabelo, fator=25):
    """Média local dentro do cabelo, sem os fios e sem misturar pele ou fundo."""
    m = cabelo.astype(np.float32)
    sigma = max(3.0, np.sqrt(m.sum()) / fator)
    soma = cv2.GaussianBlur((valores * m[..., None]).astype(np.float32), (0, 0), sigma).reshape(valores.shape)
    return soma / np.maximum(cv2.GaussianBlur(m, (0, 0), sigma), 1e-3)[..., None]


def limpar_cabelo(cabelo):
    """Tira da máscara apêndices finos e distantes, como brincos, e mantém as pontas do corte."""
    cabelo = maior_parte(cabelo)
    x0, _, x1, _ = limites(cabelo)
    raio = max(2, int(0.045 * (x1 - x0)))
    nucleo = erodir(cabelo, raio)
    return cabelo & dilatar(maior_parte(nucleo), 2 * raio) if nucleo.any() else cabelo


def comprimento(classes):
    """Onde o cabelo termina: distância até o queixo, em larguras de rosto. None se não der para medir."""
    rosto = classes == ROSTO
    cabelo = limpar_cabelo(classes == CABELO) if (classes == CABELO).any() else classes == CABELO
    if not cabelo.any() or rosto.mean() < 0.005 or (classes[-3:] == CABELO).any():  # sem rosto, ou cortado pela foto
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
    centro = m @ (w / 2, h / 2, 1) - (w / 2, h / 2)
    if not 0.65 < escala < 1.5 or giro > 8 or np.abs(centro).max() > 0.3 * max(h, w):
        return gerada, classes_g, valida
    return (cv2.warpAffine(gerada, m, (w, h), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REPLICATE),
            cv2.warpAffine(classes_g, m, (w, h), flags=cv2.INTER_NEAREST, borderMode=cv2.BORDER_REPLICATE),
            cv2.warpAffine(valida.astype(np.uint8), m, (w, h), flags=cv2.INTER_NEAREST) > 0)


def igualar_luz(original, gerada, classes_o, classes_g):
    """Ajusta a luz da versão gerada pela da foto real, medindo só o que não é cabelo."""
    fixo = ~dilatar((classes_o == CABELO) | (classes_g == CABELO), 6) & (classes_o == classes_g)
    if fixo.sum() < 500:
        return gerada
    # O modelo costuma devolver a foto com mais contraste e saturação: desfaz isso também no cabelo.
    o, g = original[fixo].astype(np.float32), gerada[fixo].astype(np.float32)
    ganho = np.clip(((o - o.mean(0)) * (g - g.mean(0))).sum(0) / np.maximum(((g - g.mean(0)) ** 2).sum(0), 1), 0.65, 1.2)
    gerada = np.clip((gerada - g.mean(0)) * ganho + o.mean(0), 0, 255)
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
    # Compara o desenho dos traços, e não o brilho: contraste diferente não é rosto diferente.
    a, b = (cv2.GaussianBlur(cv2.cvtColor(i, cv2.COLOR_RGB2GRAY).astype(np.float32), (0, 0), max(1, raio / 1.6))[nucleo] for i in (original, gerada))
    a, b = a - a.mean(), b - b.mean()
    semelhanca = float((a * b).sum() / max(np.sqrt((a * a).sum() * (b * b).sum()), 1e-6))
    if semelhanca < 0.8:
        raise RostoAlterado(f"traços alterados ({semelhanca:.2f})")


def _juntar(tracos, formato):
    return np.any(tracos[1], axis=0) if tracos is not None else np.zeros(formato, bool)


def compor(original, gerada, classes_o, classes_g, sem_cabelo=False, tracos=None):
    """Junta o cabelo novo à foto real. Devolve a imagem e a máscara do cabelo novo.

    Com `sem_cabelo`, confere a etapa que retira o cabelo atual. `tracos` (de `area_dos_tracos`) é o que vem sempre da foto real.
    """
    gerada, classes_g, valida = alinhar(original, gerada, classes_o, classes_g)
    gerada = igualar_luz(original, gerada, classes_o, classes_g)
    raio = max(2, round(min(original.shape[:2]) / 200))
    conferir_rosto(original, gerada, classes_o, classes_g, raio)
    antes, depois = classes_o == CABELO, classes_g == CABELO
    if (depois & ~valida).sum() > 0.01 * depois.sum():
        raise RostoAlterado("cabelo cortado pela borda")
    depois &= valida
    if sem_cabelo:
        if depois.sum() > 0.12 * antes.sum():
            raise RostoAlterado("cabelo atual não saiu por completo")
    elif depois.mean() < 0.005:
        raise RostoAlterado("cabelo não encontrado na versão gerada")
    pele = classes_o == ROSTO
    if tracos is not None:
        area, partes = tracos
        pele = pele | (area & ~antes)  # inclui óculos e olhos que o segmentador não chama de pele
    pele = erodir(pele & ~depois, 2 * raio)
    if tracos is not None:
        # Olho ou sobrancelha vem inteiro da foto real, para não emendar duas metades, salvo se a franja antiga o escondia.
        for parte in partes:
            if (parte & antes).sum() < 0.6 * parte.sum():
                pele |= parte & ~dilatar(depois, raio)
    # Fios finos da franja antiga passam despercebidos na máscara: a testa vem da versão nova.
    # O cabelo cobre as laterais e estreita o rosto visível; por isso a altura vem dos traços, e não da largura.
    testa = acima_dos_olhos(classes_o, 1.1 if tracos is None else 0.5) & dilatar(classes_o == ROSTO, raio)
    if tracos is not None:
        testa &= ~area
    pele &= ~testa | _juntar(tracos, classes_o.shape)
    muda = (dilatar(antes | depois, 3 * raio) | testa) & ~pele & erodir(valida, raio)
    peso = cv2.GaussianBlur(muda.astype(np.float32), (0, 0), raio)[..., None]
    # Folga maior no cabelo antigo, com borda bem suave: não sobram fios soltos nem contorno no fundo.
    amplo = cv2.GaussianBlur(dilatar(antes, 16 * raio).astype(np.float32), (0, 0), 6 * raio)
    amplo *= 1 - cv2.GaussianBlur(pele.astype(np.float32), (0, 0), raio)
    peso = np.maximum(peso, amplo[..., None])
    peso[~valida] = 0
    saida = gerada * peso + original * (1 - peso)
    return np.clip(saida + 0.5, 0, 255).astype(np.uint8), depois
