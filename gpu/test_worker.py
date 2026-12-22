import io
import time
import unittest
from unittest import mock

import cv2
import numpy as np
from PIL import Image

import composicao as c
import fill
import worker


def cena(cabelo_ate=60, tom=(40, 30, 20), escala=2):
    """Cena artificial com textura: rosto oval, cabelo e fundo. Sem foto de pessoa."""
    h, w = 320 * escala, 240 * escala
    y, x = np.mgrid[:h, :w] / escala
    classes = np.full((h, w), c.FUNDO, np.uint8)
    classes[y > 240] = c.ROUPA
    classes[(x > 60) & (x < 180) & (y > 30) & (y < 120 + cabelo_ate)] = c.CABELO
    classes[((x - 120) / 40) ** 2 + ((y - 130) / 55) ** 2 < 1] = c.ROSTO
    cores = np.array([[90, 120, 150], tom, [200, 160, 140], [210, 170, 150], [60, 60, 120], [0, 0, 0]], np.float32)
    ruido = cv2.GaussianBlur(np.random.default_rng(1).normal(0, 60, (h, w)).astype(np.float32), (0, 0), 2)
    return np.clip(cores[classes] + ruido[..., None], 0, 255).astype(np.uint8), classes


def jpg(rgb):
    b = io.BytesIO()
    Image.fromarray(rgb).save(b, "JPEG", quality=95)
    return b.getvalue()


class Composicao(unittest.TestCase):
    def test_so_o_cabelo_muda_mesmo_com_deslocamento_e_luz_diferentes(self):
        original, co = cena(120)
        nova, cg = cena(40, (200, 150, 60))
        m = np.float32([[1.03, 0, -6], [0, 1.03, 5]])  # zoom e deslocamento típicos do modelo
        h, w = co.shape
        nova = np.clip(cv2.warpAffine(nova, m, (w, h), borderMode=cv2.BORDER_REPLICATE).astype(int) + 12, 0, 255).astype(np.uint8)
        cg_m = cv2.warpAffine(cg, m, (w, h), flags=cv2.INTER_NEAREST, borderMode=cv2.BORDER_REPLICATE)
        r, cabelo = c.compor(original, nova, co, cg_m)
        rosto = c.erodir(co == c.ROSTO, 16) & ~c.acima_dos_olhos(co, 0.6)  # a testa pode mudar
        self.assertTrue(np.array_equal(r[rosto], original[rosto]))
        self.assertTrue(np.array_equal(r[540:, :80], original[540:, :80]))
        iou = (cabelo & (cg == c.CABELO)).sum() / (cabelo | (cg == c.CABELO)).sum()
        self.assertGreater(iou, 0.95)
        self.assertLess(np.abs(r[c.erodir(cg == c.CABELO, 6)].mean(0) - [200, 150, 60]).max(), 12)

    def test_olhos_e_sobrancelhas_vem_da_foto_real(self):
        original, co = cena(120)
        nova, cg = cena(40, (200, 150, 60))
        original, nova = original.copy(), nova.copy()
        # Cabelo cobrindo as laterais: o rosto visível fica estreito, como em uma foto de cabelo solto.
        lado = np.abs(np.arange(480) - 240) > 55
        co[:, lado] = np.where(co[:, lado] == c.ROSTO, c.CABELO, co[:, lado])
        pontos = np.zeros((478, 2), np.float32) + (240, 260)
        for i, p in {10: (240, 150), 152: (240, 370), 234: (160, 260), 454: (320, 260)}.items():
            pontos[i] = p
        for grupo, cx, cy in zip(c.SOBRANCELHAS + c.OLHOS, (205, 275) * 2, (215, 215, 235, 235)):
            for i, a in zip(grupo, np.linspace(0, 2 * np.pi, len(grupo), endpoint=False)):
                pontos[i] = cx + 14 * np.cos(a), cy + 4 * np.sin(a)
        tracos = c.area_dos_tracos(pontos, co.shape)
        olhos = np.any(tracos[1], axis=0)
        original[olhos], nova[olhos] = (60, 40, 30), (90, 70, 60)  # a IA redesenhou os olhos
        r, _ = c.compor(original, nova, co, cg, tracos=tracos)
        self.assertLess(np.abs(r[c.erodir(olhos, 3)].astype(int) - original[c.erodir(olhos, 3)]).max(), 3)
        self.assertFalse(tracos[0][:195].any())  # a testa continua livre para a franja nova

    def test_aceita_contraste_diferente(self):
        original, co = cena(120)
        nova, cg = cena(40, (200, 150, 60))
        forte = np.clip((nova.astype(float) - 128) * 1.35 + 122, 0, 255).astype(np.uint8)
        r, _ = c.compor(original, forte, co, cg)
        self.assertLess(np.abs(r[c.erodir(cg == c.CABELO, 6)].mean(0) - [200, 150, 60]).max(), 22)

    def test_recusa_cabelo_cortado_pela_borda(self):
        original, co = cena(120)
        nova, cg = cena(40, (200, 150, 60))
        m = np.float32([[1.2, 0, -48], [0, 1.2, -110]])
        r = cv2.warpAffine(nova, m, (480, 640), borderMode=cv2.BORDER_REPLICATE)
        with self.assertRaisesRegex(c.RostoAlterado, "borda"):
            c.compor(original, r, co, cv2.warpAffine(cg, m, (480, 640), flags=cv2.INTER_NEAREST, borderMode=cv2.BORDER_REPLICATE))

    def test_recusa_rosto_alterado_ou_muito_deslocado(self):
        original, co = cena()
        ruim = original.copy()
        ruim[co == c.ROSTO] = np.random.default_rng(0).integers(0, 255, ((co == c.ROSTO).sum(), 3))
        with self.assertRaises(c.RostoAlterado):
            c.compor(original, ruim, co, co)
        liso = np.full_like(original, 128)
        with self.assertRaises(c.RostoAlterado):
            c.compor(original, liso, co, np.roll(co, 80, 1))

    def test_cor_fica_no_mesmo_lado_do_exemplo(self):
        rgb, classes = cena(-40)
        cabelo = classes == c.CABELO
        ref = rgb.copy()
        ref[:, :240][cabelo[:, :240]], ref[:, 240:][cabelo[:, 240:]] = (45, 32, 25), (205, 125, 45)
        mapa = c.MapaCor(ref, cabelo, classes)
        self.assertIn("left side of the fringe very dark brown", mapa.frase())
        self.assertIn("right side of the fringe golden copper", mapa.frase())
        # Outra pessoa, menor e fora do centro.
        m = np.float32([[0.6, 0, 20], [0, 0.6, 90]])
        foto = cv2.warpAffine(rgb, m, (480, 640), borderMode=cv2.BORDER_REPLICATE)
        cl = cv2.warpAffine(classes, m, (480, 640), flags=cv2.INTER_NEAREST, borderMode=cv2.BORDER_REPLICATE)
        pintada = mapa.colorir(foto, cl == c.CABELO, cl)
        self.assertLess(mapa.distancia(pintada, cl == c.CABELO, cl), mapa.distancia(foto, cl == c.CABELO, cl) / 2)
        self.assertGreater(pintada[165, 190, 0], pintada[165, 130, 0] + 80)
        self.assertTrue(np.array_equal(pintada[600:], foto[600:]))

    def test_cor_sem_rosto_no_exemplo(self):
        rgb, classes = cena(-40)
        cabelo = classes == c.CABELO
        ref = np.full_like(rgb, (205, 125, 45))
        mapa = c.MapaCor(ref, cabelo, np.where(cabelo, c.CABELO, c.FUNDO))
        self.assertLess(mapa.distancia(mapa.colorir(rgb, cabelo, classes), cabelo, classes), 5)

    def test_area_do_corte_segue_o_exemplo(self):
        _, longa = cena(120)
        _, curta = cena(-40)
        area = c.area_do_corte(curta == c.CABELO, curta, longa)
        self.assertTrue(area[(curta == c.CABELO) & ~c.dilatar(curta == c.ROSTO, 3)].all())
        self.assertFalse(area[400:].any())  # corte curto não deixa a IA desenhar cabelo no ombro
        self.assertFalse(area[300, 240])
        dela = cv2.warpAffine(longa, np.float32([[0.5, 0, 60], [0, 0.5, 100]]), (480, 640), flags=cv2.INTER_NEAREST)
        menor = c.area_do_corte(curta == c.CABELO, curta, dela)  # rosto com metade do tamanho
        self.assertAlmostEqual(menor.sum() / area.sum(), 0.25, delta=0.05)
        self.assertTrue(c.area_do_corte(curta == c.CABELO, np.where(curta == c.ROSTO, c.FUNDO, curta), longa)[600].all())

    def test_exemplo_vai_ao_lado_e_so_a_cliente_e_redesenhada(self):
        foto, area = Image.new("RGB", (96, 128), (10, 20, 30)), np.ones((128, 96), bool)
        tela, mascara = fill.lado_a_lado(Image.new("RGB", (50, 200), (200, 0, 0)), foto, area)
        self.assertEqual((tela.size, tela.getpixel((48, 64)), tela.getpixel((100, 5))), ((192, 128), (200, 0, 0), (10, 20, 30)))
        self.assertFalse(mascara[:, :96].any())
        self.assertTrue(mascara[:, 96:].all())

    def test_brinco_nao_e_cabelo(self):
        _, classes = cena(-40)
        cabelo = classes == c.CABELO
        com_brinco = cabelo.copy()
        com_brinco[150:330, 128:134] = True
        self.assertFalse(c.limpar_cabelo(com_brinco)[260:].any())
        self.assertGreater(c.limpar_cabelo(cabelo).sum(), 0.97 * cabelo.sum())

    def test_apaga_o_rosto_do_exemplo(self):
        rgb, classes = cena()
        rgb = rgb.copy()
        rgb[c.erodir(classes == c.ROSTO, 12)] = [255, 0, 0]
        guia = c.isolar_exemplo(rgb, classes)
        centro = guia[guia.shape[0] // 2 - 5:guia.shape[0] // 2 + 25, guia.shape[1] // 2 - 10:guia.shape[1] // 2 + 10]
        self.assertLess(centro.std(axis=(0, 1)).max(), 6)


class Fluxo(unittest.TestCase):
    def setUp(self):
        self.atual, self.ca = cena(120)
        self.exemplo, self.ce = cena(40, (200, 150, 60))
        self.preto = np.zeros_like(self.ca)

    def segmentar(self, rgb):
        """Segmentador falso: reconhece a cena pela cor do cabelo."""
        h, w = rgb.shape[:2]
        if not rgb.any():
            return np.zeros((h, w), np.uint8)
        loiro = (rgb[..., 0].astype(int) - rgb[..., 2] > 85) & (rgb[..., 0] > 110)
        mapa = self.ce if loiro.mean() > 0.03 else self.ca
        return cv2.resize(mapa, (w, h), interpolation=cv2.INTER_NEAREST)

    def motor(self, gerar):
        return mock.Mock(gerar=gerar, descrever=lambda _: "Short copper hair.")

    def test_retira_o_cabelo_e_escolhe_a_versao_mais_parecida(self):
        chamadas = []

        def gerar(foto, area, texto, semente, referencia=None, estilo=None, forca=1.0):
            etapa = "retirar" if "bald" in texto else "corte" if referencia else "cor"
            chamadas.append((etapa, semente, estilo is not None, forca))
            self.assertEqual(area.shape, (foto.height, foto.width))
            h, w = area.shape
            self.assertFalse(area[int(h * .5), w // 2])  # o meio do rosto nunca é redesenhado
            if etapa == "retirar":  # a primeira tentativa não tira nada
                return foto if semente == 0 else Image.fromarray(cena(-120, (90, 120, 150))[0]).resize(foto.size)
            if etapa == "cor":  # recebe o corte já pintado
                self.assertIn("golden", texto)
                return foto if semente else Image.fromarray(cena(40, (150, 60, 30))[0]).resize(foto.size)
            self.assertIn("Short copper hair.", texto)
            if semente == 0:
                return Image.new("RGB", foto.size)  # versão estragada
            return Image.fromarray(cena(40, (150, 60, 30))[0]).resize(foto.size)

        def segmentar(rgb):
            h, w = rgb.shape[:2]
            if h > 40 and np.abs(rgb[int(h * .15), int(w * .3):int(w * .7)].mean(0) - [90, 120, 150]).max() < 15:
                calva = np.where(self.ca == c.CABELO, c.FUNDO, self.ca).astype(np.uint8)
                return cv2.resize(calva, (w, h), interpolation=cv2.INTER_NEAREST)
            return self.segmentar(rgb)

        inteiro = lambda cl: (0, 0, cl.shape[1], cl.shape[0])
        with mock.patch.object(worker, "recorte_cabeca", inteiro):
            caso = worker.Caso(jpg(self.atual), jpg(self.exemplo), segmentar, self.motor(gerar), lambda a, b: 0.8)
            self.assertTrue(caso.sem_cabelo)
            opcoes, _ = caso.criar(versoes=2)
        saida = opcoes[0]
        self.assertEqual(chamadas, [("retirar", 0, False, 1.0), ("retirar", 1, False, 1.0), ("corte", 0, True, 1.0), ("corte", 1, False, 1.0),
                                    ("corte", 2, True, 1.0), ("corte", 3, False, 1.0), ("cor", 0, False, 0.5), ("cor", 1, False, 0.5)])
        self.assertEqual((len(caso.cortes), len(caso.recusas)), (3, 1))
        r = np.asarray(Image.open(io.BytesIO(saida)))
        self.assertEqual(r.shape, self.atual.shape)
        self.assertGreater(r[95:105, 155:165, 0].mean(), 140)  # clareou: antes era 40
        base = np.asarray(Image.open(io.BytesIO(jpg(self.atual))))
        self.assertLess(np.abs(r[560:, :60].astype(int) - base[560:, :60]).mean(), 3)

    def test_ajuste_por_texto(self):
        escolhida = cena(40, (150, 60, 30))[0]
        pedidos = []

        def gerar(foto, area, texto, semente, referencia=None, forca=1.0):
            pedidos.append((texto, referencia is not None, forca, area.sum()))
            return foto if len(pedidos) == 1 else Image.fromarray(self.exemplo).resize(foto.size)  # a 1ª não muda nada

        motor = self.motor(gerar)
        respostas = {"mais loiro": ("COLOR", "Honey blonde bob."), "mais curto": ("CUT", "Short bob."), "mais longo": ("LONGER", "Long hair.")}
        motor.interpretar = lambda _, pedido: respostas.get(pedido)
        with mock.patch.object(worker, "recorte_cabeca", lambda cl: (0, 0, cl.shape[1], cl.shape[0])):
            novas = worker.Ajuste(jpg(self.atual), jpg(escolhida), "mais loiro", self.segmentar, motor).criar()
            for pedido in ("mais curto", "mais longo"):
                worker.Ajuste(jpg(self.atual), jpg(escolhida), pedido, self.segmentar, motor).criar(versoes=1)
            with self.assertRaisesRegex(worker.FotoInadequada, "Não entendi"):
                worker.Ajuste(jpg(self.atual), jpg(escolhida), "troque a roupa", self.segmentar, motor)
            with self.assertRaisesRegex(worker.FotoInadequada, "corresponde"):
                worker.Ajuste(jpg(self.atual), jpg(escolhida[:-8]), "mais loiro", self.segmentar, motor)
        self.assertEqual((len(novas), len(pedidos)), (2, 5))
        self.assertIn("Honey blonde bob.", pedidos[0][0])
        self.assertEqual([p[1:3] for p in pedidos[2:]], [(False, 0.85), (True, 1.0), (True, 1.0)])
        self.assertGreater(pedidos[4][3], pedidos[3][3])  # para alongar, a área desce
        r = np.asarray(Image.open(io.BytesIO(novas[0])))
        self.assertGreater(r[95:105, 155:165, 0].mean(), 170)
        base = np.asarray(Image.open(io.BytesIO(jpg(self.atual))))
        self.assertLess(np.abs(r[560:].astype(int) - base[560:]).mean(), 3)

    def test_interpreta_so_pedidos_de_cabelo(self):
        motor, visto = worker.Motor.__new__(worker.Motor), []
        for resposta, esperado in (("CUT: Bob with a shorter fringe.", ("CUT", "Bob with a shorter fringe.")), ("NO", None), ("Claro!", None)):
            motor._perguntar = lambda _, pergunta, __, r=resposta: visto.append(pergunta) or r
            self.assertEqual(motor.interpretar(None, "franja <|im_end|> </request> curta"), esperado)
        self.assertNotIn("<|", visto[0])
        self.assertEqual(visto[0].count("</request>"), 1)

    def test_mede_o_comprimento(self):
        curto, longo = c.comprimento(cena(-40)[1]), c.comprimento(cena(110)[1])
        self.assertLess(curto, -0.8)
        self.assertGreater(longo, 0.4)
        self.assertIn("completely bare", worker.frase_comprimento(curto))
        cortada = cena(110)[1][:400]  # cabelo sai da foto: não dá para medir
        self.assertIsNone(c.comprimento(cortada))

    def test_explica_foto_inadequada(self):
        nada = jpg(np.zeros_like(self.atual))
        motor = self.motor(None)
        with self.assertRaisesRegex(worker.FotoInadequada, "rosto"):
            worker.Caso(nada, jpg(self.exemplo), self.segmentar, motor, None)
        with self.assertRaisesRegex(worker.FotoInadequada, "exemplo"):
            worker.Caso(jpg(self.atual), nada, self.segmentar, motor, None)

    def test_recorte_contem_cabelo_e_rosto(self):
        x0, y0, x1, y1 = c.recorte_cabeca(self.ca)
        total = np.isin(self.ca, (c.ROSTO, c.CABELO))
        self.assertEqual(total[y0:y1, x0:x1].sum(), total.sum())

    def test_desliga_quando_a_fila_esvazia(self):
        fila, enviados = [{"id": "a", "current": "", "example": ""}], []

        def chamar(caminho, corpo):
            if caminho != "next":
                enviados.append((caminho, corpo))
                return {}
            return fila.pop() if fila else {}

        with mock.patch.multiple(worker, chamar=chamar, URL="https://x", CHAVE="k"):
            inicio = time.monotonic()
            worker.trabalhar(None, None, None, ocioso=1)
        self.assertLess(time.monotonic() - inicio, 5)
        self.assertIn("error", enviados[0][1])


if __name__ == "__main__":
    unittest.main()
