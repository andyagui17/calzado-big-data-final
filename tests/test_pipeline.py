"""Suite de pruebas CI para el contrato de datos y prueba de humo del modelo."""

from __future__ import annotations

from pathlib import Path
import subprocess
import sys
import warnings

import joblib
import numpy as np
import pytest
from sklearn.exceptions import InconsistentVersionWarning
from sklearn.metrics import mean_absolute_error

from src.validador import leer_csv_seguro, main as validador_main, validar_contrato_datos

REPO_ROOT = Path(__file__).resolve().parent.parent
RUTA_REFERENCIA = REPO_ROOT / "datos" / "referencia.csv"
RUTA_ACTUAL = REPO_ROOT / "datos" / "actual.csv"
RUTA_LOTE_DICIEMBRE = REPO_ROOT / "datos" / "lotes" / "lote_diciembre.csv"
RUTA_LOTE_CORRUPTO = REPO_ROOT / "datos" / "lotes" / "lote_corrupto.csv"
RUTA_MODELO = REPO_ROOT / "modelos" / "pipeline_precios_2026-11.joblib"

FEATURES_MODELO = [
    "tienda",
    "marca_modelo",
    "subcategoria_uso",
    "gama_titulo",
]


def test_referencia_pasa_validador() -> None:
    """datos/referencia.csv (453 filas) debe superar todas las reglas del validador."""
    resultado = validar_contrato_datos(RUTA_REFERENCIA, RUTA_REFERENCIA)
    assert resultado.es_valido, f"Errores inesperados en referencia.csv: {resultado.errores}"
    assert resultado.n_filas == 453
    assert resultado.n_columnas == 19
    assert resultado.errores == []


def test_actual_pasa_validador_y_cli() -> None:
    """datos/actual.csv (453 filas) debe pasar el validador y retornar código de salida 0 en CLI."""
    resultado = validar_contrato_datos(RUTA_ACTUAL, RUTA_REFERENCIA)
    assert resultado.es_valido, f"Errores inesperados en actual.csv: {resultado.errores}"
    assert resultado.n_filas == 453
    assert resultado.n_columnas == 19

    exit_code = validador_main(
        ["--actual", str(RUTA_ACTUAL), "--referencia", str(RUTA_REFERENCIA)]
    )
    assert exit_code == 0


def test_lote_diciembre_pasa_validador() -> None:
    """datos/lotes/lote_diciembre.csv (463 filas) debe pasar el contrato pese al drift comercial."""
    resultado = validar_contrato_datos(RUTA_LOTE_DICIEMBRE, RUTA_REFERENCIA)
    assert resultado.es_valido, f"Errores inesperados en lote_diciembre.csv: {resultado.errores}"
    assert resultado.n_filas == 463
    assert resultado.n_columnas == 19
    assert resultado.errores == []

    proc = subprocess.run(
        [
            sys.executable,
            str(REPO_ROOT / "src" / "validador.py"),
            "--actual",
            str(RUTA_LOTE_DICIEMBRE),
            "--referencia",
            str(RUTA_REFERENCIA),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"CLI falló inesperadamente: {proc.stderr}"


def test_lote_corrupto_es_rechazado_con_errores_esperados() -> None:
    """datos/lotes/lote_corrupto.csv debe fallar reportando precios inválidos, nulos y duplicados."""
    resultado = validar_contrato_datos(RUTA_LOTE_CORRUPTO, RUTA_REFERENCIA)
    assert not resultado.es_valido, "lote_corrupto.csv no debería superar el validador."
    assert len(resultado.errores) >= 3

    mensajes = "\n".join(resultado.errores).lower()
    assert "marca_modelo" in mensajes, f"Faltó error de nulo en marca_modelo: {resultado.errores}"
    assert "no numéricos" in mensajes, f"Faltó error de precio no numérico ('error_bs'): {resultado.errores}"
    assert (
        "no positivos" in mensajes or "fuera del rango" in mensajes
    ), f"Faltó error de precio negativo/fuera de rango (-150): {resultado.errores}"
    assert "duplicados" in mensajes, f"Faltó error de fila duplicada por (tienda, url): {resultado.errores}"

    exit_code = validador_main(
        ["--actual", str(RUTA_LOTE_CORRUPTO), "--referencia", str(RUTA_REFERENCIA)]
    )
    assert exit_code == 1


def test_prueba_humo_modelo_serializado() -> None:
    """Carga el modelo sin InconsistentVersionWarning y valida predicciones y MAE sobre diciembre."""
    assert RUTA_MODELO.is_file(), f"No se encontró el modelo en {RUTA_MODELO}"

    with warnings.catch_warnings(record=True) as captured_warnings:
        warnings.simplefilter("always", InconsistentVersionWarning)
        modelo = joblib.load(RUTA_MODELO)

    version_warnings = [
        w for w in captured_warnings if issubclass(w.category, InconsistentVersionWarning)
    ]
    assert not version_warnings, (
        "Se emitió InconsistentVersionWarning al cargar el modelo: "
        f"{[str(w.message) for w in version_warnings]}"
    )

    df_diciembre = leer_csv_seguro(RUTA_LOTE_DICIEMBRE)
    assert len(df_diciembre) == 463

    X_dic = df_diciembre[FEATURES_MODELO]
    y_true = df_diciembre["precio_vigente_bob"].to_numpy(dtype=float)

    y_pred = np.asarray(modelo.predict(X_dic), dtype=float)

    assert y_pred.shape == (463,), f"Se esperaban 463 predicciones, se obtuvieron {y_pred.shape}"
    assert np.all(np.isfinite(y_pred)), "Existen predicciones no finitas (NaN o Inf)."
    assert np.all(y_pred > 0), "Existen predicciones no positivas (<= 0)."

    mae = float(mean_absolute_error(y_true, y_pred))
    assert mae == pytest.approx(207.5, abs=1.0), (
        f"MAE fuera de tolerancia: obtenido {mae:.4f} Bs., esperado 207.5 ± 1.0 Bs."
    )
