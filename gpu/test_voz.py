import base64
import io
import unittest
import wave

import numpy as np

import voz


def wav(segundos=1, taxa=22050):
    s = io.BytesIO()
    with wave.open(s, "wb") as w:
        w.setparams((1, 2, taxa, 0, "NONE", ""))
        w.writeframes(np.zeros(int(taxa * segundos), np.int16).tobytes())
    return s.getvalue()


class Testes(unittest.TestCase):
    def test_fala_natural(self):
        self.assertEqual(voz.para_falar("Às 14:00, R$ 1.250,50 em 24/12 😊"), "Às 14 horas, 1250 reais e 50 centavos em 24 de dezembro")
        self.assertEqual(voz.para_falar("**1:00** ou 12:30"), "uma hora ou meio-dia e meia")

    def test_wav(self):
        self.assertAlmostEqual(len(voz.ler_wav(wav())), 16000, delta=2)
        with self.assertRaises(ValueError):
            voz.ler_wav(wav(41, 8000))

    def test_api(self):
        from fastapi.testclient import TestClient

        class Motor:
            def pensar(self, corpo): return {"recebi": sorted(corpo)}
            def ouvir(self, dados, palavras): return f"{len(voz.ler_wav(dados)) > 0} {palavras}"
            def falar(self, texto): return texto.encode()
            def resumo(self): return {"placa": "B200", "partida": 9}

        c = TestClient(voz.criar_api(Motor()))
        self.assertEqual(c.post("/pronto", json={}).json(), {"ok": True, "placa": "B200", "partida": 9})
        self.assertEqual(c.post("/pensar", json={"messages": [], "model": "outro"}).json(), {"recebi": ["messages"]})
        self.assertEqual(c.post("/ouvir", json={"audio": base64.b64encode(wav()).decode(), "palavras": "Ana"}).json(), {"texto": "True Ana"})
        self.assertEqual(c.post("/ouvir", json={"audio": "UklGRg=="}).status_code, 400)
        self.assertEqual(base64.b64decode(c.post("/falar", json={"texto": "oi"}).json()["audio"]), b"oi")


if __name__ == "__main__":
    unittest.main()
