"""Generador de artefactos de monitoreo, explicabilidad SHAP, drift Evidently y dashboard HTML.

Replica la metodología validada en entrenamiento (HistGB_logBOB vs. MedianaPorMarcaBaseline,
StratifiedGroupKFold 5-fold sin fuga por grupo_modelo, SHAP TreeExplainer en escala log(BOB)
y reporte Evidently 0.7.23) y construye la aplicación web estática en `public/`.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import shutil
from typing import Any
import warnings

from evidently import DataDefinition, Dataset, Regression, Report
from evidently.presets import DataDriftPreset, RegressionPreset
import joblib
import numpy as np
import pandas as pd
import shap
from sklearn.base import BaseEstimator, RegressorMixin, clone
from sklearn.exceptions import UndefinedMetricWarning
from sklearn.metrics import mean_absolute_error, r2_score, root_mean_squared_error
from sklearn.model_selection import StratifiedGroupKFold

FEATURES: list[str] = [
    "tienda",
    "marca_modelo",
    "subcategoria_uso",
    "gama_titulo",
]
TARGET = "precio_vigente_bob"
GROUP_COL = "grupo_modelo"

NUM_COLS: list[str] = [
    "precio_vigente_bob",
    "precio_regular_bob",
    "pct_descuento",
    "prediccion_bob",
]
CAT_COLS: list[str] = [
    "tienda",
    "marca_modelo",
    "subcategoria_uso",
    "gama_titulo",
    "en_oferta",
]

ETIQUETAS_VARIABLES: dict[str, str] = {
    "marca_modelo": "Marca normalizada",
    "tienda": "Tienda / Canal",
    "gama_titulo": "Gama declarada en título",
    "subcategoria_uso": "Subcategoría de uso",
}

TIENDA_FOCO = "Impulse"
TIENDAS_ORDEN = ["Impulse", "Fair Play", "Zapatillas Status"]


class MedianaPorMarcaBaseline(BaseEstimator, RegressorMixin):
    """Referencia sencilla que predice la mediana de precio por `marca_modelo`.

    Aprende la mediana del precio vigente agrupada por marca en entrenamiento y utiliza
    la mediana global como respaldo ante marcas no observadas.
    """

    def __init__(self, col_marca: str = "marca_modelo") -> None:
        self.col_marca = col_marca

    def fit(self, X: pd.DataFrame, y: pd.Series | np.ndarray) -> MedianaPorMarcaBaseline:
        y_arr = pd.Series(np.asarray(y, dtype=float))
        marcas = pd.Series(X[self.col_marca].astype(str).to_numpy())
        self.mediana_global_ = float(np.median(y_arr))
        self.medianas_por_marca_ = (
            pd.DataFrame({"marca": marcas, "y": y_arr})
            .groupby("marca")["y"]
            .median()
            .to_dict()
        )
        return self

    def predict(self, X: pd.DataFrame) -> np.ndarray:
        marcas = X[self.col_marca].astype(str)
        preds = marcas.map(self.medianas_por_marca_).fillna(self.mediana_global_)
        return preds.to_numpy(dtype=float)


def leer_csv_seguro(ruta: str | Path) -> pd.DataFrame:
    """Lee un archivo CSV con `utf-8-sig` para evitar problemas de BOM."""
    return pd.read_csv(Path(ruta), encoding="utf-8-sig")


def normalizar_booleano(valor: Any) -> bool:
    """Convierte representaciones heterogéneas de booleanos a `bool` nativo."""
    if isinstance(valor, (bool, np.bool_)):
        return bool(valor)
    if pd.isna(valor):
        return False
    texto = str(valor).strip().lower()
    return texto in {"true", "1", "si", "sí", "yes", "t"}


def calcular_metricas_regresion(
    y_true: np.ndarray | pd.Series,
    y_pred: np.ndarray | pd.Series,
) -> dict[str, float | int | None]:
    """Calcula MAE, RMSE, R2 y sesgos medio/mediano (`pred - real`)."""
    yt = np.asarray(y_true, dtype=float)
    yp = np.asarray(y_pred, dtype=float)
    n = int(len(yt))
    if n == 0:
        return {
            "n": 0,
            "mae": None,
            "rmse": None,
            "r2": None,
            "sesgo_medio_bob": None,
            "sesgo_mediano_bob": None,
        }

    errores = yp - yt
    r2_val: float | None = None
    if n >= 2 and float(np.var(yt)) > 0:
        r2_val = round(float(r2_score(yt, yp)), 4)

    return {
        "n": n,
        "mae": round(float(mean_absolute_error(yt, yp)), 2),
        "rmse": round(float(root_mean_squared_error(yt, yp)), 2),
        "r2": r2_val,
        "sesgo_medio_bob": round(float(np.mean(errores)), 2),
        "sesgo_mediano_bob": round(float(np.median(errores)), 2),
    }


def detectar_evaluacion_in_sample(
    df_ref: pd.DataFrame,
    df_actual: pd.DataFrame,
) -> bool:
    """Determina si `actual.csv` coincide en periodo y registros con `referencia.csv`."""
    periodos_ref = set(df_ref["periodo"].dropna().astype(str).unique())
    periodos_act = set(df_actual["periodo"].dropna().astype(str).unique())
    if periodos_ref != periodos_act or len(df_ref) != len(df_actual):
        return False

    claves_ref = set(
        zip(
            df_ref["tienda"].astype(str),
            df_ref["url"].astype(str),
            np.round(df_ref[TARGET].astype(float), 2),
        )
    )
    claves_act = set(
        zip(
            df_actual["tienda"].astype(str),
            df_actual["url"].astype(str),
            np.round(df_actual[TARGET].astype(float), 2),
        )
    )
    if not claves_ref:
        return False
    solapamiento = len(claves_ref & claves_act) / len(claves_ref)
    return solapamiento >= 0.95


def evaluar_comparativa_actual(
    df_actual: pd.DataFrame,
) -> dict[str, Any]:
    """Calcula métricas globales y por tienda de HistGB_logBOB vs. MedianaPorMarcaBaseline."""
    y_true = df_actual[TARGET].to_numpy(dtype=float)
    y_mod = df_actual["prediccion_bob"].to_numpy(dtype=float)
    y_base = df_actual["precio_baseline_bob"].to_numpy(dtype=float)

    m_mod = calcular_metricas_regresion(y_true, y_mod)
    m_base = calcular_metricas_regresion(y_true, y_base)
    mejora_mae_bob = round(float(m_base["mae"] - m_mod["mae"]), 2)
    mejora_mae_pct = (
        round((mejora_mae_bob / float(m_base["mae"])) * 100.0, 2)
        if m_base["mae"] and m_base["mae"] > 0
        else 0.0
    )

    por_tienda: dict[str, Any] = {}
    tiendas = [t for t in TIENDAS_ORDEN if t in set(df_actual["tienda"].astype(str))]
    for t in sorted(set(df_actual["tienda"].astype(str))):
        if t not in tiendas:
            tiendas.append(t)

    for tienda in tiendas:
        sub = df_actual[df_actual["tienda"] == tienda]
        yt_s = sub[TARGET].to_numpy(dtype=float)
        ym_s = sub["prediccion_bob"].to_numpy(dtype=float)
        yb_s = sub["precio_baseline_bob"].to_numpy(dtype=float)
        mm_s = calcular_metricas_regresion(yt_s, ym_s)
        mb_s = calcular_metricas_regresion(yt_s, yb_s)
        dif_mae = round(float(mb_s["mae"] - mm_s["mae"]), 2)
        dif_pct = (
            round((dif_mae / float(mb_s["mae"])) * 100.0, 2)
            if mb_s["mae"] and mb_s["mae"] > 0
            else 0.0
        )
        por_tienda[tienda] = {
            "es_foco": tienda == TIENDA_FOCO,
            "HistGB_logBOB": mm_s,
            "MedianaPorMarcaBaseline": mb_s,
            "mejora_mae_bob": dif_mae,
            "mejora_mae_pct": dif_pct,
        }

    return {
        "global": {
            "HistGB_logBOB": m_mod,
            "MedianaPorMarcaBaseline": m_base,
            "mejora_mae_bob": mejora_mae_bob,
            "mejora_mae_pct": mejora_mae_pct,
        },
        "por_tienda": por_tienda,
    }


def ejecutar_cv_sin_fuga(
    df_ref: pd.DataFrame,
    pipeline: Any,
    n_splits: int = 5,
) -> dict[str, Any]:
    """Ejecuta StratifiedGroupKFold (grupos=grupo_modelo, estratos=tienda) sobre referencia."""
    X = df_ref[FEATURES].copy()
    y = df_ref[TARGET].to_numpy(dtype=float)
    groups = df_ref[GROUP_COL].astype(str).to_numpy()
    strat = df_ref["tienda"].astype(str).to_numpy()

    sgkf = StratifiedGroupKFold(n_splits=n_splits)

    oof_modelo = np.zeros(len(df_ref), dtype=float)
    oof_baseline = np.zeros(len(df_ref), dtype=float)
    folds_modelo: list[dict[str, float | int | None]] = []
    folds_baseline: list[dict[str, float | int | None]] = []

    for train_idx, val_idx in sgkf.split(X, strat, groups):
        X_tr, X_va = X.iloc[train_idx], X.iloc[val_idx]
        y_tr, y_va = y[train_idx], y[val_idx]

        mod_fold = clone(pipeline)
        mod_fold.fit(X_tr, y_tr)
        pred_mod = np.asarray(mod_fold.predict(X_va), dtype=float)

        base_fold = MedianaPorMarcaBaseline()
        base_fold.fit(X_tr, y_tr)
        pred_base = base_fold.predict(X_va)

        oof_modelo[val_idx] = pred_mod
        oof_baseline[val_idx] = pred_base

        folds_modelo.append(calcular_metricas_regresion(y_va, pred_mod))
        folds_baseline.append(calcular_metricas_regresion(y_va, pred_base))

    def resumir_folds(folds: list[dict[str, Any]], oof_preds: np.ndarray) -> dict[str, Any]:
        oof_m = calcular_metricas_regresion(y, oof_preds)
        maes = [float(f["mae"]) for f in folds]
        rmses = [float(f["rmse"]) for f in folds]
        r2s = [float(f["r2"]) for f in folds if f["r2"] is not None]
        return {
            **oof_m,
            "mae_fold_mean": round(float(np.mean(maes)), 2),
            "mae_fold_std": round(float(np.std(maes)), 2),
            "rmse_fold_mean": round(float(np.mean(rmses)), 2),
            "rmse_fold_std": round(float(np.std(rmses)), 2),
            "r2_fold_mean": round(float(np.mean(r2s)), 4) if r2s else None,
            "r2_fold_std": round(float(np.std(r2s)), 4) if r2s else None,
        }

    res_mod = resumir_folds(folds_modelo, oof_modelo)
    res_base = resumir_folds(folds_baseline, oof_baseline)
    mejora_mae_bob = round(float(res_base["mae"] - res_mod["mae"]), 2)
    mejora_mae_pct = (
        round((mejora_mae_bob / float(res_base["mae"])) * 100.0, 2)
        if res_base["mae"] and res_base["mae"] > 0
        else 0.0
    )

    return {
        "esquema": f"StratifiedGroupKFold(n_splits={n_splits}, groups={GROUP_COL}, stratify=tienda)",
        "n_splits": n_splits,
        "n_grupos_unicos": int(df_ref[GROUP_COL].nunique()),
        "HistGB_logBOB": res_mod,
        "MedianaPorMarcaBaseline": res_base,
        "mejora_mae_bob": mejora_mae_bob,
        "mejora_mae_pct": mejora_mae_pct,
    }


def calcular_shap_log_bob(
    pipeline: Any,
    df_actual: pd.DataFrame,
) -> dict[str, Any]:
    """Calcula SHAP global agrupado por variable original y efecto por tienda en escala log(BOB)."""
    prep = pipeline.named_steps["prep"]
    reg_log = pipeline.named_steps["reg"].regressor_

    X_enc = prep.transform(df_actual[FEATURES])
    feat_names = list(prep.get_feature_names_out())
    X_enc_df = pd.DataFrame(X_enc, columns=feat_names)

    explainer = shap.TreeExplainer(reg_log)
    shap_values_raw = np.asarray(explainer.shap_values(X_enc_df), dtype=float)
    base_value_log = float(np.squeeze(explainer.expected_value))
    base_value_bob = float(np.exp(base_value_log))

    pred_log = np.asarray(reg_log.predict(X_enc), dtype=float)
    suma_shap = base_value_log + shap_values_raw.sum(axis=1)
    aditividad_ok = bool(np.allclose(suma_shap, pred_log, atol=1e-4))
    max_error_aditividad = float(np.max(np.abs(suma_shap - pred_log)))
    if not aditividad_ok:
        raise ValueError(
            "Falló la verificación de aditividad SHAP en escala log(BOB): "
            f"error máximo = {max_error_aditividad:.6f}."
        )

    shap_por_variable: dict[str, np.ndarray] = {}
    mean_abs_por_var: dict[str, float] = {}
    for col in FEATURES:
        indices = [i for i, nombre in enumerate(feat_names) if nombre.startswith(f"{col}_")]
        if not indices:
            raise ValueError(
                f"No se encontraron columnas codificadas con prefijo '{col}_' en {feat_names}."
            )
        valores_col = shap_values_raw[:, indices].sum(axis=1)
        shap_por_variable[col] = valores_col
        mean_abs_por_var[col] = float(np.mean(np.abs(valores_col)))

    total_mean_abs = float(sum(mean_abs_por_var.values()))
    importancia_global: list[dict[str, Any]] = []
    for col, mean_abs in sorted(mean_abs_por_var.items(), key=lambda kv: kv[1], reverse=True):
        impacto_medio_pct = float((np.exp(mean_abs) - 1.0) * 100.0)
        peso_relativo_pct = float((mean_abs / total_mean_abs) * 100.0) if total_mean_abs > 0 else 0.0
        importancia_global.append(
            {
                "variable": col,
                "etiqueta": ETIQUETAS_VARIABLES.get(col, col),
                "mean_abs_shap_log": round(mean_abs, 6),
                "impacto_medio_pct": round(impacto_medio_pct, 2),
                "peso_relativo_pct": round(peso_relativo_pct, 2),
            }
        )

    efecto_por_tienda: list[dict[str, Any]] = []
    shap_tienda = shap_por_variable["tienda"]
    tiendas_unicas = sorted(df_actual["tienda"].astype(str).unique())
    for tienda in tiendas_unicas:
        mask = (df_actual["tienda"].astype(str) == tienda).to_numpy()
        mean_shap = float(np.mean(shap_tienda[mask]))
        efecto_pct = float((np.exp(mean_shap) - 1.0) * 100.0)
        efecto_por_tienda.append(
            {
                "tienda": tienda,
                "n_productos": int(np.sum(mask)),
                "mean_shap_log": round(mean_shap, 6),
                "efecto_medio_pct": round(efecto_pct, 2),
            }
        )
    efecto_por_tienda.sort(key=lambda item: item["efecto_medio_pct"], reverse=True)

    return {
        "escala": "log(BOB)",
        "n_registros_evaluados": int(len(df_actual)),
        "precio_base_log": round(base_value_log, 6),
        "precio_base_bob": round(base_value_bob, 2),
        "aditividad_verificada": aditividad_ok,
        "error_max_aditividad_log": round(max_error_aditividad, 8),
        "importancia_global": importancia_global,
        "efecto_por_tienda": efecto_por_tienda,
    }


def _extraer_resumen_drift_evidently(snapshot_dict: dict[str, Any]) -> dict[str, Any]:
    """Extrae de forma defensiva el resumen de drift desde `snapshot.dict()` de Evidently 0.7.23."""
    metricas = snapshot_dict.get("metrics", [])
    if not isinstance(metricas, list):
        metricas = []

    umbral_dataset = 0.5
    count_drifted: int | None = None
    share_drifted: float | None = None
    detalle_columnas: list[dict[str, Any]] = []

    for metrica in metricas:
        if not isinstance(metrica, dict):
            continue
        nombre = str(metrica.get("metric_name", ""))
        cfg = metrica.get("config", {}) or {}
        cfg_type = str(cfg.get("type", ""))
        valor = metrica.get("value")

        if "DriftedColumnsCount" in nombre or "DriftedColumnsCount" in cfg_type:
            if isinstance(cfg.get("drift_share"), (int, float)):
                umbral_dataset = float(cfg["drift_share"])
            if isinstance(valor, dict):
                if isinstance(valor.get("count"), (int, float)):
                    count_drifted = int(round(float(valor["count"])))
                if isinstance(valor.get("share"), (int, float)):
                    share_drifted = float(valor["share"])

        elif "ValueDrift" in nombre or "ValueDrift" in cfg_type:
            columna = cfg.get("column")
            metodo = str(cfg.get("method", ""))
            umbral = cfg.get("threshold")
            if columna is None or not isinstance(valor, (int, float)):
                continue

            val_float = float(valor)
            umb_float = float(umbral) if isinstance(umbral, (int, float)) else 0.05
            es_pvalue = "p_value" in metodo.lower() or "pvalue" in metodo.lower()
            drift_detectado = val_float < umb_float if es_pvalue else val_float >= umb_float

            detalle_columnas.append(
                {
                    "columna": str(columna),
                    "metodo": metodo,
                    "valor": round(val_float, 6),
                    "umbral": round(umb_float, 4),
                    "es_pvalue": es_pvalue,
                    "drift_detectado": bool(drift_detectado),
                }
            )

    columnas_afectadas = [c["columna"] for c in detalle_columnas if c["drift_detectado"]]
    n_evaluadas = len(detalle_columnas)

    if count_drifted is None:
        count_drifted = len(columnas_afectadas)
    if share_drifted is None:
        share_drifted = (count_drifted / n_evaluadas) if n_evaluadas > 0 else 0.0
    if n_evaluadas == 0 and count_drifted > 0 and share_drifted > 0:
        n_evaluadas = int(round(count_drifted / share_drifted))

    pct_drifted = round(share_drifted * 100.0, 1)
    dataset_drift = bool(share_drifted >= umbral_dataset and count_drifted > 0)

    if dataset_drift:
        estado_badge = f"Drift detectado ({count_drifted}/{n_evaluadas} vars · {pct_drifted:.1f}%)"
        nivel_alerta = "alerta"
    elif count_drifted > 0:
        estado_badge = f"Drift parcial ({count_drifted}/{n_evaluadas} vars · {pct_drifted:.1f}%)"
        nivel_alerta = "atencion"
    else:
        estado_badge = f"Estable (0/{n_evaluadas} vars con drift)"
        nivel_alerta = "ok"

    return {
        "dataset_drift": dataset_drift,
        "nivel_alerta": nivel_alerta,
        "estado_badge": estado_badge,
        "umbral_dataset_drift": umbral_dataset,
        "n_columnas_evaluadas": n_evaluadas,
        "n_columnas_con_drift": count_drifted,
        "pct_columnas_con_drift": pct_drifted,
        "columnas_afectadas": columnas_afectadas,
        "detalle_columnas": detalle_columnas,
    }


def generar_reporte_evidently(
    df_ref: pd.DataFrame,
    df_actual: pd.DataFrame,
    ruta_html: Path,
) -> dict[str, Any]:
    """Ejecuta DataDriftPreset + RegressionPreset en Evidently 0.7.23 y guarda HTML."""
    cols_necesarias = NUM_COLS + CAT_COLS
    ev_ref = df_ref[cols_necesarias].copy()
    ev_act = df_actual[cols_necesarias].copy()

    for df_ev in (ev_ref, ev_act):
        df_ev["en_oferta"] = df_ev["en_oferta"].map(
            lambda v: "Si" if normalizar_booleano(v) else "No"
        )

    data_def = DataDefinition(
        regression=[Regression(target=TARGET, prediction="prediccion_bob")],
        numerical_columns=["precio_regular_bob", "pct_descuento"],
        categorical_columns=CAT_COLS,
    )

    ds_ref = Dataset.from_pandas(ev_ref, data_definition=data_def)
    ds_act = Dataset.from_pandas(ev_act, data_definition=data_def)

    report = Report([DataDriftPreset(), RegressionPreset()])
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UndefinedMetricWarning)
        snapshot = report.run(reference_data=ds_ref, current_data=ds_act)

    ruta_html.parent.mkdir(parents=True, exist_ok=True)
    snapshot.save_html(str(ruta_html))

    return _extraer_resumen_drift_evidently(snapshot.dict())


def generar_hallazgos_impulse(
    df_actual: pd.DataFrame,
    metricas_actual: dict[str, Any],
    shap_data: dict[str, Any],
    drift_resumen: dict[str, Any],
) -> list[dict[str, str]]:
    """Genera hallazgos comerciales accionables para Impulse a partir del lote activo."""
    hallazgos: list[dict[str, str]] = []

    imp = df_actual[df_actual["tienda"] == TIENDA_FOCO]
    comp = df_actual[df_actual["tienda"] != TIENDA_FOCO]

    # 1. Posicionamiento mediano vs competencia
    if len(imp) > 0 and len(comp) > 0:
        med_imp = float(imp[TARGET].median())
        med_comp = float(comp[TARGET].median())
        brecha_pct = ((med_imp - med_comp) / med_comp) * 100.0 if med_comp > 0 else 0.0
        sentido = "por encima" if brecha_pct >= 0 else "por debajo"
        hallazgos.append(
            {
                "titulo": "Posicionamiento de precio frente a la competencia",
                "categoria": "Precio",
                "detalle": (
                    f"La mediana vigente de Impulse es {med_imp:.0f} Bs. frente a {med_comp:.0f} Bs. "
                    f"en competidores ({brecha_pct:+.1f}%, {sentido} del mercado). "
                    "Conviene focalizar revisiones tácticas en las marcas compartidas con mayor brecha."
                ),
            }
        )

    # 2. Intensidad promocional y descuento efectivo
    if len(imp) > 0:
        ofertas_imp = imp[imp["en_oferta_bool"]]
        ofertas_comp = comp[comp["en_oferta_bool"]]
        tasa_imp = (len(ofertas_imp) / len(imp)) * 100.0
        tasa_comp = (len(ofertas_comp) / len(comp)) * 100.0 if len(comp) > 0 else 0.0

        ofertas_imp_validas = ofertas_imp[ofertas_imp["precio_regular_bob"].fillna(0) > 0]
        if len(ofertas_imp_validas) > 0:
            desc_imp = float(
                (
                    (
                        ofertas_imp_validas["precio_regular_bob"]
                        - ofertas_imp_validas[TARGET]
                    )
                    / ofertas_imp_validas["precio_regular_bob"]
                ).mean()
                * 100.0
            )
            texto_desc = f"con un descuento promedio efectivo de {desc_imp:.1f}% sobre productos rebajados."
        else:
            texto_desc = "sin ofertas activas registradas en este corte."

        hallazgos.append(
            {
                "titulo": "Actividad promocional de Impulse vs. mercado",
                "categoria": "Promociones",
                "detalle": (
                    f"Impulse mantiene {tasa_imp:.1f}% de su catálogo en oferta ({len(ofertas_imp)} de {len(imp)} modelos), "
                    f"frente a {tasa_comp:.1f}% en competidores, {texto_desc}"
                ),
            }
        )

    # 3. Oportunidades concretas detectadas por el modelo (sobreprecio / subvaloración)
    if len(imp) > 0:
        imp_ord = imp.sort_values("brecha_modelo_bob", ascending=False)
        top_caro = imp_ord.iloc[0]
        top_barato = imp_ord.iloc[-1]
        n_sobre_150 = int((imp["brecha_modelo_bob"] >= 150.0).sum())
        hallazgos.append(
            {
                "titulo": "Desviaciones respecto al precio estimado por el modelo",
                "categoria": "Pricing ML",
                "detalle": (
                    f"Se identifican {n_sobre_150} modelos de Impulse publicados al menos +150 Bs. sobre el valor estimado "
                    f"(mayor brecha positiva: {top_caro['name']} a {top_caro[TARGET]:.0f} Bs. vs. {top_caro['precio_estimado_bob']:.0f} Bs. estimado). "
                    f"En el extremo opuesto, {top_barato['name']} cotiza {abs(top_barato['brecha_modelo_bob']):.0f} Bs. por debajo de su estimado."
                ),
            }
        )

    # 4. Explicabilidad SHAP y vigilancia de drift
    efecto_imp = next(
        (e for e in shap_data.get("efecto_por_tienda", []) if e["tienda"] == TIENDA_FOCO),
        None,
    )
    top_var = shap_data["importancia_global"][0] if shap_data.get("importancia_global") else None
    imp_met = metricas_actual.get("por_tienda", {}).get(TIENDA_FOCO, {})
    mae_imp = imp_met.get("HistGB_logBOB", {}).get("mae")

    partes = []
    if top_var:
        partes.append(
            f"La variable con mayor peso explicativo es {top_var['etiqueta']} ({top_var['peso_relativo_pct']:.1f}% del peso SHAP global)."
        )
    if efecto_imp is not None:
        partes.append(
            f"El efecto canal de Impulse en el modelo equivale a {efecto_imp['efecto_medio_pct']:+.2f}% sobre el precio base ({shap_data['precio_base_bob']:.0f} Bs.)."
        )
    if mae_imp is not None:
        partes.append(f"El error absoluto medio (MAE) en Impulse es de {mae_imp:.1f} Bs.")
    if drift_resumen.get("dataset_drift"):
        cols_txt = ", ".join(drift_resumen.get("columnas_afectadas", []))
        partes.append(
            f"Evidently detecta drift significativo ({drift_resumen['n_columnas_con_drift']}/{drift_resumen['n_columnas_evaluadas']} variables: {cols_txt}); se recomienda monitorear recalibración."
        )
    else:
        partes.append(
            "Evidently no reporta drift global que comprometa la vigencia inmediata del modelo."
        )

    hallazgos.append(
        {
            "titulo": "Explicabilidad SHAP y salud del modelo en producción",
            "categoria": "MLOps",
            "detalle": " ".join(partes),
        }
    )

    return hallazgos



ARCHIVOS_FRONTEND: tuple[str, ...] = ("index.html", "styles.css", "app.js")
DIR_WEB_DEFECTO = Path(__file__).resolve().parent.parent / "web"


def copiar_frontend_web(
    dir_salida: Path,
    dir_web: Path = DIR_WEB_DEFECTO,
) -> list[Path]:
    """Copia los archivos estáticos desacoplados desde `web/` hacia `dir_salida`."""
    destinos: list[Path] = []
    for nombre in ARCHIVOS_FRONTEND:
        origen = dir_web / nombre
        if not origen.is_file():
            raise FileNotFoundError(
                f"No se encontró el archivo de frontend requerido: '{origen}'."
            )
        destino = dir_salida / nombre
        shutil.copy2(origen, destino)
        destinos.append(destino)
    return destinos


def generar_artefactos(
    ruta_actual: str | Path,
    ruta_referencia: str | Path,
    ruta_modelo: str | Path,
    dir_salida: str | Path,
) -> dict[str, Any]:
    """Ejecuta el pipeline completo de monitoreo y genera todos los artefactos en `dir_salida`."""
    salida = Path(dir_salida)
    dir_data = salida / "data"
    dir_data.mkdir(parents=True, exist_ok=True)

    df_ref = leer_csv_seguro(ruta_referencia)
    df_actual = leer_csv_seguro(ruta_actual)
    pipeline = joblib.load(Path(ruta_modelo))

    # Inferencia del modelo principal (HistGB_logBOB)
    df_ref["prediccion_bob"] = np.asarray(pipeline.predict(df_ref[FEATURES]), dtype=float)
    df_actual["prediccion_bob"] = np.asarray(pipeline.predict(df_actual[FEATURES]), dtype=float)

    # Referencia sencilla MedianaPorMarcaBaseline entrenada en referencia.csv
    baseline = MedianaPorMarcaBaseline()
    baseline.fit(df_ref[FEATURES], df_ref[TARGET])
    df_actual["precio_baseline_bob"] = baseline.predict(df_actual[FEATURES])

    # Columnas derivadas para exportación y tablero
    df_actual["precio_estimado_bob"] = np.round(df_actual["prediccion_bob"], 2)
    df_actual["precio_baseline_bob"] = np.round(df_actual["precio_baseline_bob"], 2)
    df_actual["brecha_modelo_bob"] = np.round(
        df_actual[TARGET].astype(float) - df_actual["precio_estimado_bob"], 2
    )
    df_actual["en_oferta_bool"] = df_actual["en_oferta"].map(normalizar_booleano)

    # Métricas actuales + CV 5-fold sin fuga
    es_in_sample = detectar_evaluacion_in_sample(df_ref, df_actual)
    metricas_actual = evaluar_comparativa_actual(df_actual)
    metricas_cv = ejecutar_cv_sin_fuga(df_ref, pipeline, n_splits=5)

    # Explicabilidad SHAP en escala log(BOB)
    shap_resumen = calcular_shap_log_bob(pipeline, df_actual)

    # Reporte Evidently 0.7.23
    ruta_drift_html = salida / "informe_drift.html"
    drift_resumen = generar_reporte_evidently(df_ref, df_actual, ruta_drift_html)

    # Hallazgos comerciales dinámicos para Impulse
    hallazgos_impulse = generar_hallazgos_impulse(
        df_actual=df_actual,
        metricas_actual=metricas_actual,
        shap_data=shap_resumen,
        drift_resumen=drift_resumen,
    )

    # Exportación de predicciones_actual.csv (sin columnas temporales internas)
    df_export = df_actual.drop(columns=["prediccion_bob", "en_oferta_bool"])
    ruta_pred_csv = dir_data / "predicciones_actual.csv"
    df_export.to_csv(ruta_pred_csv, index=False, encoding="utf-8")

    # Exportación de shap_importancia.json
    ruta_shap_json = dir_data / "shap_importancia.json"
    ruta_shap_json.write_text(
        json.dumps(shap_resumen, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    # Timestamps UTC y Bolivia (-04:00)
    ahora_utc = datetime.now(timezone.utc)
    tz_bolivia = timezone(timedelta(hours=-4))
    ahora_bo = ahora_utc.astimezone(tz_bolivia)

    periodo_actual = ", ".join(sorted(df_actual["periodo"].dropna().astype(str).unique()))
    periodo_ref = ", ".join(sorted(df_ref["periodo"].dropna().astype(str).unique()))

    conteo_actual = {
        str(k): int(v) for k, v in df_actual["tienda"].value_counts().sort_index().items()
    }
    conteo_ref = {
        str(k): int(v) for k, v in df_ref["tienda"].value_counts().sort_index().items()
    }

    resumen_dashboard = {
        "periodo_actual": periodo_actual,
        "periodo_referencia": periodo_ref,
        "actualizado_utc": ahora_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "actualizado_bolivia": ahora_bo.strftime("%Y-%m-%d %H:%M:%S -04:00"),
        "n_filas_actual": int(len(df_actual)),
        "n_filas_referencia": int(len(df_ref)),
        "conteo_por_tienda": {
            "actual": conteo_actual,
            "referencia": conteo_ref,
        },
        "es_evaluacion_in_sample": es_in_sample,
        "metricas_lote_actual": metricas_actual,
        "metricas_cv_5fold": metricas_cv,
        "drift_resumen": drift_resumen,
        "hallazgos_impulse": hallazgos_impulse,
    }

    ruta_resumen_json = dir_data / "resumen_dashboard.json"
    ruta_resumen_json.write_text(
        json.dumps(resumen_dashboard, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    # Copia del frontend estático desacoplado (web/ -> salida)
    rutas_web = copiar_frontend_web(salida)

    return {
        "resumen": resumen_dashboard,
        "shap": shap_resumen,
        "archivos": [
            *(str(r) for r in rutas_web),
            str(ruta_drift_html),
            str(ruta_pred_csv),
            str(ruta_resumen_json),
            str(ruta_shap_json),
        ],
    }


def construir_parser() -> argparse.ArgumentParser:
    """Construye el parser de argumentos CLI."""
    parser = argparse.ArgumentParser(
        description=(
            "Genera los artefactos analíticos (SHAP, Evidently, CSV/JSON) y el dashboard HTML "
            "para el monitoreo de precios de calzado masculino en Bolivia."
        )
    )
    parser.add_argument(
        "--actual",
        default="datos/actual.csv",
        help="Ruta al CSV del lote activo (por defecto: datos/actual.csv).",
    )
    parser.add_argument(
        "--referencia",
        default="datos/referencia.csv",
        help="Ruta al CSV de referencia (por defecto: datos/referencia.csv).",
    )
    parser.add_argument(
        "--modelo",
        default="modelos/pipeline_precios_2026-11.joblib",
        help="Ruta al modelo serializado .joblib (por defecto: modelos/pipeline_precios_2026-11.joblib).",
    )
    parser.add_argument(
        "--salida",
        default="public",
        help="Directorio de salida del sitio estático (por defecto: public).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    """Punto de entrada CLI."""
    args = construir_parser().parse_args(argv)
    resultado = generar_artefactos(
        ruta_actual=args.actual,
        ruta_referencia=args.referencia,
        ruta_modelo=args.modelo,
        dir_salida=args.salida,
    )

    res = resultado["resumen"]
    sh = resultado["shap"]
    m_glob = res["metricas_lote_actual"]["global"]
    m_imp = res["metricas_lote_actual"]["por_tienda"].get(TIENDA_FOCO, {})
    m_cv = res["metricas_cv_5fold"]
    drift = res["drift_resumen"]

    print("=== Generación de Dashboard MLOps Completada ===")
    print(
        f"Periodo activo: {res['periodo_actual']} (n={res['n_filas_actual']}) | "
        f"Referencia: {res['periodo_referencia']} (n={res['n_filas_referencia']}) | "
        f"In-sample: {res['es_evaluacion_in_sample']}"
    )
    print(
        f"Desempeño lote activo (Global) -> HistGB_logBOB: MAE={m_glob['HistGB_logBOB']['mae']} Bs., "
        f"RMSE={m_glob['HistGB_logBOB']['rmse']} Bs., R2={m_glob['HistGB_logBOB']['r2']} | "
        f"Baseline: MAE={m_glob['MedianaPorMarcaBaseline']['mae']} Bs., "
        f"RMSE={m_glob['MedianaPorMarcaBaseline']['rmse']} Bs., R2={m_glob['MedianaPorMarcaBaseline']['r2']}"
    )
    if m_imp:
        print(
            f"Desempeño lote activo (Impulse) -> HistGB_logBOB: MAE={m_imp['HistGB_logBOB']['mae']} Bs., "
            f"RMSE={m_imp['HistGB_logBOB']['rmse']} Bs., R2={m_imp['HistGB_logBOB']['r2']} | "
            f"Baseline: MAE={m_imp['MedianaPorMarcaBaseline']['mae']} Bs."
        )
    print(
        f"CV 5-fold sin fuga (Ref.) -> HistGB_logBOB: MAE={m_cv['HistGB_logBOB']['mae']} Bs. "
        f"(fold mean={m_cv['HistGB_logBOB']['mae_fold_mean']}±{m_cv['HistGB_logBOB']['mae_fold_std']}), "
        f"R2={m_cv['HistGB_logBOB']['r2']} | "
        f"Baseline: MAE={m_cv['MedianaPorMarcaBaseline']['mae']} Bs., R2={m_cv['MedianaPorMarcaBaseline']['r2']}"
    )
    print(
        f"SHAP log(BOB) -> E[f(x)]={sh['precio_base_bob']} Bs. (log={sh['precio_base_log']}), "
        f"aditividad={sh['aditividad_verificada']}"
    )
    for item in sh["importancia_global"]:
        print(
            f"  - {item['variable']:18s}: peso={item['peso_relativo_pct']:5.2f}% | "
            f"impacto_medio=+{item['impacto_medio_pct']:5.2f}% | mean_abs_log={item['mean_abs_shap_log']:.4f}"
        )
    print(f"Evidently Drift -> {drift['estado_badge']}")
    print("Artefactos generados:")
    for ruta in resultado["archivos"]:
        print(f"  * {ruta}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
