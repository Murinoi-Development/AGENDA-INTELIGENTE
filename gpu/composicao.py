"""Garante que só o cabelo muda: o restante da imagem volta da foto original."""
import numpy as np
from PIL import Image, ImageFilter

FUNDO, CABELO, CORPO, ROSTO, ROUPA, OUTROS = range(6)


class RostoAlterado(Exception):
    """O modelo mudou o rosto ou o enquadramento; vale tentar outra semente."""


def _filtro(mascara, filtro):
    return np.asarray(Image.fromarray((mascara * 255).astype(np.uint8)).filter(filtro), np.float32) / 255


def dilatar(mascara, raio):
    return _filtro(mascara, ImageFilter.MaxFilter(2 * raio + 1)) > 0.5


def erodir(mascara, raio):
    return _filtro(mascara, ImageFilter.MinFilter(2 * raio + 1)) > 0.5


def conferir_rosto(original, gerada, classes_o, classes_g, raio):
    rosto = classes_o == ROSTO
    # Franja nova pode cobrir a testa; compara só o que segue visível.
    visivel = rosto & (classes_g != CABELO)
    if visivel.sum() < 0.35 * rosto.sum():
        raise RostoAlterado("rosto coberto")
    if (visivel & (classes_g == ROSTO)).sum() < 0.8 * visivel.sum():
        raise RostoAlterado("rosto deslocado")
    nucleo = erodir(visivel, raio)
    if not nucleo.any():
        raise RostoAlterado("rosto pequeno")
    dif = gerada[nucleo].astype(np.float32) - original[nucleo].astype(np.float32)
    dif -= dif.mean(axis=0)  # ignora variação geral de luz
    if np.abs(dif).mean() > 16:
        raise RostoAlterado("traços alterados")


def compor(original, gerada, classes_o, classes_g):
    """original e gerada: uint8 (H, W, 3); classes: mapa de segmentação (H, W)."""
    raio = max(2, round(min(original.shape[:2]) / 200))
    conferir_rosto(original, gerada, classes_o, classes_g, raio)
    antes, depois = classes_o == CABELO, classes_g == CABELO
    if depois.mean() < 0.005:
        raise RostoAlterado("cabelo não encontrado na simulação")
    # Pele do rosto só muda onde o cabelo novo realmente passa por cima.
    pele = erodir((classes_o == ROSTO) & ~depois, raio)
    muda = dilatar(antes | depois, 2 * raio) & ~pele
    peso = _filtro(muda, ImageFilter.GaussianBlur(raio))[..., None]
    saida = gerada * peso + original * (1 - peso)
    return np.clip(saida + 0.5, 0, 255).astype(np.uint8)
