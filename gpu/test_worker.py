import io
import time
import unittest
from unittest import mock

import numpy as np
from PIL import Image

import composicao as c
import worker


def cena(cabelo_ate=60):
    """Cena artificial: rosto oval e cabelo em volta, sem foto de pessoa."""
    y, x = np.mgrid[:320, :240]
    classes = np.full((320, 240), c.FUNDO, np.uint8)
    classes[(x > 60) & (x < 180) & (y > 30) & (y < 120 + cabelo_ate)] = c.CABELO
    classes[((x - 120) / 40) ** 2 + ((y - 130) / 55) ** 2 < 1] = c.ROSTO
    cores = np.array([[90, 120, 150], [40, 30, 20], [200, 160, 140], [210, 170, 150], [20, 20, 90], [0, 0, 0]], np.uint8)
    img = cores[classes].astype(np.int16) + ((x * 7 + y * 13) % 11)[..., None]
    return img.astype(np.uint8), classes


class Testes(unittest.TestCase):
    def test_so_o_cabelo_muda(self):
        original, co = cena(120)
        gerada, cg = cena(40)  # corte mais curto
        gerada = gerada.copy()
        gerada[cg == c.CABELO] = [200, 150, 60]
        gerada[cg == c.FUNDO] = np.clip(gerada[cg == c.FUNDO].astype(int) + 25, 0, 255)  # modelo mexeu no fundo
        r = c.compor(original, gerada, co, cg)
        rosto = c.erodir(co == c.ROSTO, 6)
        self.assertTrue(np.array_equal(r[rosto], original[rosto]))
        self.assertTrue(np.array_equal(r[260:, :40], original[260:, :40]))
        self.assertTrue(np.array_equal(r[60, 80], gerada[60, 80]))

    def test_recusa_rosto_alterado_ou_deslocado(self):
        original, co = cena()
        ruim = original.copy()
        ruim[co == c.ROSTO] = np.random.default_rng(0).integers(0, 255, ((co == c.ROSTO).sum(), 3))
        with self.assertRaises(c.RostoAlterado):
            c.compor(original, ruim, co, co)
        with self.assertRaises(c.RostoAlterado):
            c.compor(original, np.roll(original, 40, 1), co, np.roll(co, 40, 1))

    def test_tenta_outra_semente_e_exige_rosto(self):
        original, co = cena()
        jpg = io.BytesIO()
        Image.fromarray(original).save(jpg, "JPEG", quality=95)
        sementes = []

        def gerar(foto, _texto, semente):
            sementes.append(semente)
            return Image.new("RGB", foto.size) if semente == 0 else foto

        def segmentar(rgb):
            return co if rgb.any() else np.zeros_like(co)

        saida = worker.simular(jpg.getvalue(), "x", segmentar, gerar)
        self.assertEqual(sementes, [0, 1])
        self.assertEqual(Image.open(io.BytesIO(saida)).size, (240, 320))
        with self.assertRaises(worker.FotoInadequada):
            worker.simular(jpg.getvalue(), "x", lambda rgb: np.zeros_like(co), gerar)

    def test_desliga_quando_a_fila_esvazia(self):
        fila, enviados = [{"id": "a", "image": "", "prompt": "x"}], []

        def chamar(caminho, corpo):
            if caminho != "next":
                enviados.append((caminho, corpo))
                return {}
            return fila.pop() if fila else {}

        with mock.patch.multiple(worker, chamar=chamar, URL="https://x", CHAVE="k"):
            inicio = time.monotonic()
            worker.trabalhar(None, None, ocioso=1)
        self.assertLess(time.monotonic() - inicio, 5)
        self.assertEqual(enviados[0][0], "a")
        self.assertIn("error", enviados[0][1])


if __name__ == "__main__":
    unittest.main()
