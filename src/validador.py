"""Validador de contrato de datos y calidad para el monitoreo de precios de calzado.

Valida únicamente reglas duras de esquema e integridad de datos (frontera CI).
No falla por data drift ni por variaciones comerciales legítimas (por ejemplo,
cambios en porcentajes de oferta o distribución de precios dentro de rangos válidos).
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass, field
from pathlib import Path
import sys
from typing import Iterable

import numpy as np
import pandas as pd

MIN_FILAS_DEFECTO = 50
PRECIO_MIN_BOB = 50.0
PRECIO_MAX_BOB = 10000.0

COLUMNAS_CRITICAS_SIN_NULOS: tuple[str, ...] = (
    "tienda",
    "marca_modelo",
    "subcategoria_uso",
    "gama_titulo",
    "precio_vigente_bob",
    "grupo_modelo",
    "url",
    "en_oferta",
)

TIENDAS_ESPERADAS: frozenset[str] = frozenset(
    {
        "Fair Play",
        "Impulse",
        "Zapatillas Status",
    }
)

CLAVE_DUPLICADOS: tuple[str, ...] = ("tienda", "url")


@dataclass
class ResultadoValidacion:
    """Resultado estructurado de la validación de un lote de datos."""

    es_valido: bool
    archivo_actual: str
    archivo_referencia: str
    n_filas: int = 0
    n_columnas: int = 0
    errores: list[str] = field(default_factory=list)


def leer_csv_seguro(ruta: str | Path) -> pd.DataFrame:
    """Lee un archivo CSV usando utf-8-sig para eliminar cualquier BOM inicial."""
    return pd.read_csv(Path(ruta), encoding="utf-8-sig")


def validar_volumen(df: pd.DataFrame, min_filas: int = MIN_FILAS_DEFECTO) -> list[str]:
    """Verifica que el DataFrame tenga al menos `min_filas` registros."""
    if len(df) < min_filas:
        return [
            f"Volumen insuficiente: se encontraron {len(df)} filas, "
            f"pero el mínimo requerido es {min_filas}."
        ]
    return []


def validar_esquema(df_actual: pd.DataFrame, df_referencia: pd.DataFrame) -> list[str]:
    """Verifica que las columnas y su orden coincidan exactamente con la referencia."""
    cols_actual = list(df_actual.columns)
    cols_ref = list(df_referencia.columns)

    if cols_actual == cols_ref:
        return []

    errores: list[str] = []
    faltantes = [c for c in cols_ref if c not in cols_actual]
    sobrantes = [c for c in cols_actual if c not in cols_ref]

    if faltantes:
        errores.append(f"Esquema inválido: faltan columnas requeridas: {faltantes}.")
    if sobrantes:
        errores.append(f"Esquema inválido: existen columnas no permitidas: {sobrantes}.")
    if not faltantes and not sobrantes:
        errores.append(
            "Esquema inválido: el orden de las columnas no coincide con el archivo de referencia. "
            f"Esperado ({len(cols_ref)}): {cols_ref}; encontrado ({len(cols_actual)}): {cols_actual}."
        )
    return errores


def validar_nulos_criticos(
    df: pd.DataFrame,
    columnas_criticas: Iterable[str] = COLUMNAS_CRITICAS_SIN_NULOS,
) -> list[str]:
    """Verifica que las variables críticas no contengan valores nulos ni vacíos."""
    errores: list[str] = []
    for col in columnas_criticas:
        if col not in df.columns:
            continue
        serie = df[col]
        nulos_mask = serie.isna()
        if pd.api.types.is_string_dtype(serie) or serie.dtype == object:
            vacios_mask = serie.apply(lambda v: isinstance(v, str) and v.strip() == "")
            nulos_mask = nulos_mask | vacios_mask

        n_nulos = int(nulos_mask.sum())
        if n_nulos > 0:
            errores.append(
                f"Valores nulos en variable crítica '{col}': se encontraron {n_nulos} filas con valor nulo o vacío."
            )
    return errores


def validar_dominio_tiendas(
    df: pd.DataFrame,
    tiendas_esperadas: frozenset[str] = TIENDAS_ESPERADAS,
) -> list[str]:
    """Verifica que solo existan las tiendas válidas y que todas estén presentes."""
    if "tienda" not in df.columns:
        return []

    errores: list[str] = []
    valores_no_nulos = df["tienda"].dropna().astype(str)
    tiendas_presentes = set(valores_no_nulos.unique())

    no_permitidas = sorted(tiendas_presentes - set(tiendas_esperadas))
    faltantes = sorted(set(tiendas_esperadas) - tiendas_presentes)

    if no_permitidas:
        errores.append(
            f"Dominio de tiendas inválido: valores fuera de catálogo {no_permitidas}. "
            f"Permitidos: {sorted(tiendas_esperadas)}."
        )
    if faltantes:
        errores.append(
            f"Cobertura de tiendas incompleta: faltan las tiendas requeridas {faltantes}."
        )
    return errores


def _convertir_serie_numerica(serie: pd.Series) -> tuple[pd.Series, pd.Series]:
    """Convierte una serie a float y devuelve (valores_numericos, mascara_no_numericos)."""
    no_nulos = serie.notna()
    es_bool = serie.apply(lambda v: isinstance(v, (bool, np.bool_)))
    convertida = pd.to_numeric(serie, errors="coerce")
    es_finito = np.isfinite(convertida.to_numpy(dtype="float64", na_value=np.nan))
    no_numericos_mask = no_nulos & (es_bool | convertida.isna() | ~es_finito)
    convertida = convertida.mask(no_numericos_mask, np.nan)
    return convertida, no_numericos_mask


def validar_integridad_precios(
    df: pd.DataFrame,
    precio_min: float = PRECIO_MIN_BOB,
    precio_max: float = PRECIO_MAX_BOB,
) -> list[str]:
    """Verifica tipo numérico, positividad, rango lógico y consistencia con precio regular."""
    errores: list[str] = []

    if "precio_vigente_bob" not in df.columns:
        return errores

    vigente_num, vigente_no_num_mask = _convertir_serie_numerica(df["precio_vigente_bob"])
    n_no_num = int(vigente_no_num_mask.sum())
    if n_no_num > 0:
        ejemplos = df.loc[vigente_no_num_mask, "precio_vigente_bob"].astype(str).head(5).tolist()
        errores.append(
            f"Integridad de precios ('precio_vigente_bob'): se encontraron {n_no_num} valores no numéricos "
            f"(ejemplos: {ejemplos})."
        )

    validos_mask = vigente_num.notna()
    no_positivos_mask = validos_mask & (vigente_num <= 0)
    n_no_positivos = int(no_positivos_mask.sum())
    if n_no_positivos > 0:
        ejemplos = vigente_num.loc[no_positivos_mask].head(5).tolist()
        errores.append(
            f"Integridad de precios ('precio_vigente_bob'): se encontraron {n_no_positivos} valores "
            f"no positivos (<= 0) (ejemplos: {ejemplos})."
        )

    fuera_rango_mask = validos_mask & ((vigente_num < precio_min) | (vigente_num > precio_max))
    n_fuera_rango = int(fuera_rango_mask.sum())
    if n_fuera_rango > 0:
        ejemplos = vigente_num.loc[fuera_rango_mask].head(5).tolist()
        errores.append(
            f"Integridad de precios ('precio_vigente_bob'): se encontraron {n_fuera_rango} valores "
            f"fuera del rango permitido [{precio_min}, {precio_max}] BOB (ejemplos: {ejemplos})."
        )

    if "precio_regular_bob" in df.columns:
        regular_num, regular_no_num_mask = _convertir_serie_numerica(df["precio_regular_bob"])
        n_reg_no_num = int(regular_no_num_mask.sum())
        if n_reg_no_num > 0:
            ejemplos = df.loc[regular_no_num_mask, "precio_regular_bob"].astype(str).head(5).tolist()
            errores.append(
                f"Integridad de precios ('precio_regular_bob'): se encontraron {n_reg_no_num} valores no numéricos "
                f"(ejemplos: {ejemplos})."
            )

        comparables_mask = regular_num.notna() & vigente_num.notna()
        inconsistentes_mask = comparables_mask & (regular_num < vigente_num)
        n_inconsistentes = int(inconsistentes_mask.sum())
        if n_inconsistentes > 0:
            errores.append(
                f"Inconsistencia de precios: se encontraron {n_inconsistentes} filas donde "
                "'precio_regular_bob' es menor que 'precio_vigente_bob'."
            )

    return errores


def validar_duplicados(
    df: pd.DataFrame,
    clave: tuple[str, ...] = CLAVE_DUPLICADOS,
) -> list[str]:
    """Verifica que no existan filas duplicadas según la clave `(tienda, url)`."""
    if not all(col in df.columns for col in clave):
        return []

    duplicados_mask = df.duplicated(subset=list(clave), keep=False)
    if duplicados_mask.any():
        n_filas_extra = int(df.duplicated(subset=list(clave), keep="first").sum())
        return [
            f"Duplicados detectados por {list(clave)}: se encontraron {n_filas_extra} "
            f"fila(s) duplicada(s)."
        ]
    return []


def validar_contrato_datos(
    ruta_actual: str | Path,
    ruta_referencia: str | Path,
    min_filas: int = MIN_FILAS_DEFECTO,
) -> ResultadoValidacion:
    """Ejecuta todas las reglas de contrato y calidad sobre `ruta_actual`."""
    path_actual = Path(ruta_actual)
    path_ref = Path(ruta_referencia)

    errores: list[str] = []

    if not path_ref.is_file():
        return ResultadoValidacion(
            es_valido=False,
            archivo_actual=str(path_actual),
            archivo_referencia=str(path_ref),
            errores=[f"Archivo de referencia no encontrado: '{path_ref}'."],
        )

    if not path_actual.is_file():
        return ResultadoValidacion(
            es_valido=False,
            archivo_actual=str(path_actual),
            archivo_referencia=str(path_ref),
            errores=[f"Archivo a validar no encontrado: '{path_actual}'."],
        )

    try:
        df_ref = leer_csv_seguro(path_ref)
    except Exception as exc:
        return ResultadoValidacion(
            es_valido=False,
            archivo_actual=str(path_actual),
            archivo_referencia=str(path_ref),
            errores=[f"Error al leer el archivo de referencia '{path_ref}': {exc}"],
        )

    try:
        df_actual = leer_csv_seguro(path_actual)
    except Exception as exc:
        return ResultadoValidacion(
            es_valido=False,
            archivo_actual=str(path_actual),
            archivo_referencia=str(path_ref),
            errores=[f"Error al leer el archivo a validar '{path_actual}': {exc}"],
        )

    errores.extend(validar_volumen(df_actual, min_filas=min_filas))
    errores.extend(validar_esquema(df_actual, df_ref))
    errores.extend(validar_nulos_criticos(df_actual))
    errores.extend(validar_dominio_tiendas(df_actual))
    errores.extend(validar_integridad_precios(df_actual))
    errores.extend(validar_duplicados(df_actual))

    return ResultadoValidacion(
        es_valido=len(errores) == 0,
        archivo_actual=str(path_actual),
        archivo_referencia=str(path_ref),
        n_filas=len(df_actual),
        n_columnas=len(df_actual.columns),
        errores=errores,
    )


def construir_parser() -> argparse.ArgumentParser:
    """Construye el parser CLI del validador."""
    parser = argparse.ArgumentParser(
        description=(
            "Valida el contrato de esquema y las reglas duras de calidad de un lote CSV "
            "de precios de calzado masculino."
        )
    )
    parser.add_argument(
        "--actual",
        required=True,
        help="Ruta al archivo CSV a validar (por ejemplo, datos/actual.csv).",
    )
    parser.add_argument(
        "--referencia",
        default="datos/referencia.csv",
        help="Ruta al archivo CSV de referencia para validar el esquema (por defecto: datos/referencia.csv).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    """Punto de entrada CLI. Retorna 0 si la validación pasa y 1 si falla."""
    parser = construir_parser()
    args = parser.parse_args(argv)

    resultado = validar_contrato_datos(
        ruta_actual=args.actual,
        ruta_referencia=args.referencia,
    )

    if resultado.es_valido:
        print(
            f"[OK] Validación superada para '{resultado.archivo_actual}' "
            f"({resultado.n_filas} filas, {resultado.n_columnas} columnas)."
        )
        return 0

    print(
        f"[ERROR] Validación fallida para '{resultado.archivo_actual}' "
        f"({len(resultado.errores)} incumplimiento(s)):",
        file=sys.stderr,
    )
    for idx, err in enumerate(resultado.errores, start=1):
        print(f"  {idx}. {err}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
