# Monitoreo Competitivo de Precios — Calzado Masculino en Bolivia (CI/CD MLOps)

Sistema reproducible de integración y despliegue continuo (**CI/CD**) para monitorear precios, actividad promocional, explicabilidad de modelo y *data drift* en el mercado online de calzado masculino en Bolivia (**Fair Play**, **Impulse** y **Zapatillas Status**), con enfoque comercial en **Impulse**.

- **Dashboard ejecutivo en vivo (GitHub Pages):** https://andyagui17.github.io/calzado-big-data-final/
- **Informe de drift y desempeño (Evidently 0.7.23):** https://andyagui17.github.io/calzado-big-data-final/informe_drift.html

> **Alcance y fuentes:** Los indicadores y estimaciones se construyen exclusivamente sobre **oferta pública online** recopilada de [fairplay.com.bo](https://www.fairplay.com.bo), [impulse.bo](https://www.impulse.bo) y [zapatillasstatus.com](https://zapatillasstatus.com). No reflejan transacciones reales, unidades vendidas ni demanda efectiva.

---

## Arquitectura MLOps y flujo CI/CD

El pipeline automatizado está definido en [`.github/workflows/ci_cd_monitoreo.yml`](.github/workflows/ci_cd_monitoreo.yml) (ejecutado sobre `ubuntu-latest` con **Python 3.13** en cada `push` a `main` o vía `workflow_dispatch`) y separa estrictamente la compuerta de calidad (**CI**) de la publicación de artefactos (**CD**):

1. **Compuerta de calidad (`ci`):**
   - Ejecuta la suite determinista [`tests/test_pipeline.py`](tests/test_pipeline.py) (`pytest -v`) sobre fixtures inmutables y prueba de humo del modelo serializado [`modelos/pipeline_precios_2026-11.joblib`](modelos/pipeline_precios_2026-11.joblib) (sin `InconsistentVersionWarning`).
   - Valida el contrato de datos del lote activo mediante [`src/validador.py`](src/validador.py) (`--actual datos/actual.csv --referencia datos/referencia.csv`): lectura BOM-safe (`utf-8-sig`), volumen mínimo (`>= 50` filas), esquema exacto de 19 columnas, cero nulos en 8 variables críticas, cobertura de las 3 tiendas, integridad numérica y rango lógico de precios (`50 <= precio <= 10000` BOB, `precio_regular_bob >= precio_vigente_bob`) y ausencia de duplicados por `(tienda, url)`.
   - **Frontera CI vs. Drift:** el validador solo bloquea por violaciones de esquema o calidad de datos; los cambios comerciales legítimos (*drift* de precios o promociones) pasan CI para ser diagnosticados en CD.

2. **Generación de artefactos y despliegue (`cd`, con `needs: ci`):**
   - Solo corre si `ci` finaliza en verde.
   - Ejecuta [`src/generar_dashboard.py`](src/generar_dashboard.py) para producir:
     - Inferencia del modelo `HistGB_logBOB` (`TransformedTargetRegressor` con `np.log`/`np.exp` sobre `HistGradientBoostingRegressor`) frente a la referencia sencilla `MedianaPorMarcaBaseline`, junto con el benchmark `StratifiedGroupKFold(n_splits=5)` sin fuga por `grupo_modelo` sobre noviembre.
     - Explicabilidad global con **SHAP (`TreeExplainer`) en escala `log(BOB)`**, verificación de aditividad (`atol=1e-4`), agrupación de variables codificadas y efecto medio por tienda (`public/data/shap_importancia.json`).
     - Reporte de *data drift* y regresión con **Evidently 0.7.23** (`DataDriftPreset` + `RegressionPreset` → `public/informe_drift.html`).
     - Exportación de `public/data/predicciones_actual.csv`, `public/data/resumen_dashboard.json` y copia del frontend estático desacoplado (`web/` → `public/`).
   - Publica `public/` en **GitHub Pages** mediante `actions/upload-pages-artifact@v3` y `actions/deploy-pages@v4` (`public/` permanece ignorada en Git).

---

## Evidencia de validación operativa (4 escenarios)

| Escenario | Lote evaluado en `datos/actual.csv` | Resultado CI | Resultado CD / Monitoreo |
| :--- | :--- | :--- | :--- |
| **Prueba 1 — Línea base** | Noviembre 2026 (`453` filas, igual a `referencia.csv`) | **Aprobado** (`5 passed`, validador `exit 0`) | Desplegado en Pages · Evidently **Estable (`0/7` vars con drift)** · SHAP líder `marca_modelo` (`37.5%`). |
| **Prueba 2 — Cambio comercial real** | Diciembre 2026 (`463` filas, `lote_diciembre.csv`) | **Aprobado** (`5 passed`, validador `exit 0`) | Desplegado en Pages · Evidently **Drift detectado (`5/7` vars · `71.4%`)** · Evaluación *out-of-sample* (`MAE = 207.52 Bs.`). |
| **Prueba 3 — Inyección de datos corruptos** | `lote_corrupto.csv` (`-150`, `"error_bs"`, 2 nulos en `marca_modelo`, 1 duplicado) | **Bloqueado** (validador `exit 1` con 5 incumplimientos) | **CD omitido automáticamente** (`needs: ci`) · Producción en GitHub Pages preservada sin contaminación. |
| **Prueba 4 — Recuperación automática** | Restauración de lote válido (`463` filas) | **Aprobado** (`5 passed`, validador `exit 0`) | **CD reactivado automáticamente** · Dashboard e informe Evidently regenerados y publicados en GitHub Pages. |

---

## Estructura del repositorio

```text
calzado-big-data-final/
├── .github/workflows/ci_cd_monitoreo.yml
├── datos/
│   ├── actual.csv
│   ├── referencia.csv
│   └── lotes/
│       ├── lote_diciembre.csv
│       └── lote_corrupto.csv
├── modelos/
│   └── pipeline_precios_2026-11.joblib
├── src/
│   ├── validador.py
│   └── generar_dashboard.py
├── tests/
│   └── test_pipeline.py
├── web/
│   ├── index.html
│   ├── styles.css
│   └── app.js
└── requirements.txt
```

---

## Reproducción local (Python 3.13)

En Windows con Python 3.13 instalado (requerido por compatibilidad binaria con `scikit-learn==1.6.1`):

```powershell
# 1. Crear entorno virtual e instalar dependencias fijadas
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt

# 2. Ejecutar suite determinista de pruebas
.\.venv\Scripts\python.exe -m pytest -v

# 3. Validar el contrato de datos del lote activo
.\.venv\Scripts\python.exe src/validador.py --actual datos/actual.csv --referencia datos/referencia.csv

# 4. Generar los artefactos analíticos y el dashboard estático en public/
.\.venv\Scripts\python.exe src/generar_dashboard.py

# 5. Visualizar el dashboard localmente sobre HTTP (evita restricciones de file://)
.\.venv\Scripts\python.exe -m http.server -d public 8000
# Abrir http://localhost:8000 en el navegador
```
