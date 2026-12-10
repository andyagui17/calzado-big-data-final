/* ==========================================================================
   Lógica del Dashboard Ejecutivo — Calzado Masculino Bolivia (Chart.js 4)
   Todas las rutas son relativas para compatibilidad total con GitHub Pages.
   ========================================================================== */

(function () {
  "use strict";

  const FONT_FAMILY = '"Plus Jakarta Sans", system-ui, -apple-system, sans-serif';
  const PAGE_SIZE = 10;

  const COLORS = {
    impulse: "#0F172A",
    fairPlay: "#2563EB",
    status: "#D97706",
    baseline: "#94A3B8",
    grid: "#CBD5E1",
    refLine: "#475569",
    ink: "#0F172A",
    muted: "#334155",
    secondaryLabel: "#475569",
    alert: "#DC2626",
    ok: "#15803D"
  };

  const STORE_COLORS = {
    "Impulse": COLORS.impulse,
    "Fair Play": COLORS.fairPlay,
    "Zapatillas Status": COLORS.status
  };

  const STORE_CAP_FILLS = {
    "Impulse": "rgba(15, 23, 42, 0.22)",
    "Fair Play": "rgba(37, 99, 235, 0.22)",
    "Zapatillas Status": "rgba(217, 119, 6, 0.22)"
  };

  const STORE_ORDER = ["Impulse", "Fair Play", "Zapatillas Status"];
  const collator = new Intl.Collator("es", { numeric: true, sensitivity: "base" });

  const state = {
    productos: [],
    resumen: null,
    shap: null,
    agrupacionG1: "impulse",
    modoLollipop: "extremos",
    sortKey: "brecha_modelo_bob",
    sortDir: "descending",
    page: 1,
    charts: {
      precios: null,
      shap: null,
      impulse: null,
      lollipop: null,
      metricMae: null,
      metricRmse: null,
      metricR2: null
    }
  };

  if (window.location.protocol === "file:") {
    document.getElementById("banner-protocolo").hidden = false;
  }

  /* ------------------------------------------------------------------------
     Utilidades de parseo y formato
     ------------------------------------------------------------------------ */
  function parseCSV(text) {
    const clean = text.replace(/^\uFEFF/, "");
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      const next = clean[i + 1];

      if (inQuotes) {
        if (ch === '"' && next === '"') {
          field += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          field += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ",") {
          row.push(field);
          field = "";
        } else if (ch === "\n") {
          row.push(field);
          rows.push(row);
          row = [];
          field = "";
        } else if (ch !== "\r") {
          field += ch;
        }
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field);
      rows.push(row);
    }

    const headers = rows[0] || [];
    const out = [];
    for (let r = 1; r < rows.length; r++) {
      const cols = rows[r];
      if (!cols || cols.length < headers.length) continue;
      const obj = {};
      for (let c = 0; c < headers.length; c++) {
        obj[headers[c]] = cols[c];
      }
      out.push(obj);
    }
    return out;
  }

  function toNum(v) {
    if (v === null || v === undefined || v === "") return NaN;
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  }

  function toBool(v) {
    const s = String(v || "").trim().toLowerCase();
    return s === "true" || s === "1" || s === "si" || s === "sí";
  }

  function median(arr) {
    const vals = arr.filter(Number.isFinite).sort((a, b) => a - b);
    if (!vals.length) return NaN;
    const mid = Math.floor(vals.length / 2);
    return vals.length % 2 === 0 ? (vals[mid - 1] + vals[mid]) / 2 : vals[mid];
  }

  function fmtNumInt(v) {
    if (!Number.isFinite(v)) return "—";
    return Math.round(v).toLocaleString("es-BO");
  }

  function fmtBob(v, dec = 0) {
    if (!Number.isFinite(v)) return "No disponible";
    return `${v.toLocaleString("es-BO", { minimumFractionDigits: dec, maximumFractionDigits: dec })} Bs.`;
  }

  function fmtSignedBob(v) {
    if (!Number.isFinite(v)) return "—";
    const sign = v > 0 ? "+" : "";
    return `${sign}${Math.round(v).toLocaleString("es-BO")} Bs.`;
  }

  function fmtPct(v, dec = 1, signed = false) {
    if (!Number.isFinite(v)) return "—";
    const sign = signed && v > 0 ? "+" : "";
    return `${sign}${v.toFixed(dec)}%`;
  }

  function truncateLabel(text, maxLen = 36) {
    const s = String(text || "").trim();
    return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
  }

  function getFilters() {
    return {
      tienda: document.getElementById("filtro-tienda").value,
      marca: document.getElementById("filtro-marca").value,
      promo: document.getElementById("filtro-promo").value,
      busqueda: document.getElementById("buscador-impulse").value.trim().toLowerCase()
    };
  }

  function filterProducts(filters) {
    return state.productos.filter((d) => {
      if (filters.tienda !== "Todas" && d.tienda !== filters.tienda) return false;
      if (filters.marca !== "Todas" && d.marca_modelo !== filters.marca) return false;
      if (filters.promo === "En oferta" && !d.en_oferta) return false;
      if (filters.promo === "Precio regular" && d.en_oferta) return false;
      return true;
    });
  }

  function buildStats(items) {
    const vig = items.map((d) => d.precio_vigente_bob).filter(Number.isFinite);
    const reg = items.map((d) => d.precio_regular_bob).filter(Number.isFinite);
    return {
      n: items.length,
      medVig: median(vig),
      medReg: median(reg),
      minVig: vig.length ? Math.min(...vig) : NaN,
      maxVig: vig.length ? Math.max(...vig) : NaN
    };
  }

  /* ------------------------------------------------------------------------
     Bloque 1: Encabezado ejecutivo
     ------------------------------------------------------------------------ */
  function renderHeader(resumen) {
    document.getElementById("meta-periodo-actual").textContent = resumen.periodo_actual || "—";
    document.getElementById("meta-periodo-ref").textContent = resumen.periodo_referencia || "—";
    document.getElementById("meta-fecha-bo").textContent = resumen.actualizado_bolivia || resumen.actualizado_utc || "—";
    document.getElementById("meta-n-actual").textContent = `${resumen.n_filas_actual} modelos`;

    const drift = resumen.drift_resumen || {};
    const pill = document.getElementById("badge-drift");
    const txt = document.getElementById("badge-drift-texto");
    const hayAlerta = Boolean(drift.dataset_drift) || Number(drift.n_columnas_con_drift || 0) > 0;

    pill.classList.toggle("drift-pill--alert", hayAlerta);
    pill.classList.toggle("drift-pill--ok", !hayAlerta);
    txt.textContent = drift.estado_badge || "Sin datos de drift";
  }

  function populateBrandFilter(productos) {
    const select = document.getElementById("filtro-marca");
    const brands = Array.from(new Set(productos.map((d) => d.marca_modelo).filter(Boolean)))
      .sort((a, b) => collator.compare(a, b));
    for (const brand of brands) {
      const opt = document.createElement("option");
      opt.value = brand;
      opt.textContent = brand;
      select.appendChild(opt);
    }
  }

  /* ------------------------------------------------------------------------
     Bloque 2: 3 KPIs dinámicos
     ------------------------------------------------------------------------ */
  function renderKPIs(filtrados) {
    const elBrecha = document.getElementById("kpi-brecha-valor");
    const elBrechaSub = document.getElementById("kpi-brecha-sub");
    const elPromo = document.getElementById("kpi-promo-valor");
    const elPromoSub = document.getElementById("kpi-promo-sub");
    const elDesc = document.getElementById("kpi-desc-valor");
    const elDescSub = document.getElementById("kpi-desc-sub");

    const imp = filtrados.filter((d) => d.tienda === "Impulse");
    const comp = filtrados.filter((d) => d.tienda !== "Impulse");
    const medImp = median(imp.map((d) => d.precio_vigente_bob));
    const medComp = median(comp.map((d) => d.precio_vigente_bob));

    if (!imp.length || !comp.length || !Number.isFinite(medImp) || !Number.isFinite(medComp) || medComp <= 0) {
      elBrecha.textContent = "Requiere vista comparativa";
      elBrecha.classList.add("kpi-value--estado");
      elBrechaSub.textContent = "Activa Todas en Tienda para comparar.";
    } else {
      const brecha = ((medImp - medComp) / medComp) * 100;
      elBrecha.textContent = fmtPct(brecha, 1, true);
      elBrecha.classList.remove("kpi-value--estado");
      elBrechaSub.textContent = `Impulse ${fmtBob(medImp)} vs. competencia ${fmtBob(medComp)}`;
    }

    const validos = filtrados.filter((d) => Number.isFinite(d.precio_vigente_bob));
    const enOferta = validos.filter((d) => d.en_oferta);
    if (!validos.length) {
      elPromo.textContent = "Sin datos";
      elPromo.classList.add("kpi-value--estado");
      elPromoSub.textContent = "Sin modelos válidos en la vista actual.";
    } else {
      const tasa = (enOferta.length / validos.length) * 100;
      elPromo.textContent = fmtPct(tasa, 1, false);
      elPromo.classList.remove("kpi-value--estado");
      elPromoSub.textContent = `${enOferta.length} de ${validos.length} modelos en oferta`;
    }

    const ofertasValidas = enOferta.filter(
      (d) => Number.isFinite(d.precio_regular_bob) && d.precio_regular_bob > 0
    );
    if (!ofertasValidas.length) {
      elDesc.textContent = "Sin ofertas activas";
      elDesc.classList.add("kpi-value--estado");
      elDescSub.textContent = "Ningún modelo rebajado en este filtro.";
    } else {
      const avg =
        ofertasValidas.reduce(
          (acc, d) => acc + ((d.precio_regular_bob - d.precio_vigente_bob) / d.precio_regular_bob) * 100,
          0
        ) / ofertasValidas.length;
      elDesc.textContent = fmtPct(avg, 1, false);
      elDesc.classList.remove("kpi-value--estado");
      elDescSub.textContent = `Sobre ${ofertasValidas.length} modelo(s) con descuento`;
    }
  }

  /* ------------------------------------------------------------------------
     CAMBIO 1 — Gráfico 1: Barras agrupadas con tapa de descuento apilada
     Ajuste 1: Precio vigente anclado al segmento sólido; Reg. sobre la tapa.
     ------------------------------------------------------------------------ */
  function drawBackedText(ctx, text, x, y, textColor, baseline = "bottom") {
    const metrics = ctx.measureText(text);
    const padX = 4;
    const w = metrics.width + padX * 2;
    const h = 16;
    const topY = baseline === "middle" ? y - h / 2 : y - h;

    ctx.save();
    ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
    ctx.fillRect(x - w / 2, topY, w, h);
    ctx.fillStyle = textColor;
    ctx.textBaseline = baseline;
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  const precioDirectLabelsPlugin = {
    id: "precioDirectLabels",
    afterDatasetsDraw(chart) {
      const cfg = chart.config.options.plugins.precioLabelsCfg;
      if (!cfg) return;

      const { ctx, data } = chart;
      const mode = cfg.mode;
      const nLabels = data.labels.length;

      ctx.save();
      ctx.textAlign = "center";

      if (mode === "tienda") {
        const baseMeta = chart.getDatasetMeta(0);
        const capMeta = chart.getDatasetMeta(1);
        const metaList = data.datasets[0].metaList || [];

        baseMeta.data.forEach((bar, i) => {
          const m = metaList[i];
          if (!m || !Number.isFinite(m.medVig)) return;
          const capBar = capMeta?.data?.[i];
          const hasCap = Number.isFinite(m.medReg) && m.medReg > m.medVig + 0.5 && capBar;
          const solidHeight = Math.abs(bar.base - bar.y);
          const capHeight = hasCap ? Math.abs(bar.y - capBar.y) : 0;

          if (hasCap) {
            const isStatus = m.tienda === "Zapatillas Status";
            ctx.font = `${isStatus ? 700 : 600} 13px ${FONT_FAMILY}`;
            const vigTxt = fmtBob(m.medVig);
            const txtW = ctx.measureText(vigTxt).width;
            if (solidHeight >= 26 && bar.width >= txtW + 6) {
              ctx.fillStyle = isStatus ? COLORS.ink : "#FFFFFF";
              ctx.textBaseline = "middle";
              ctx.fillText(vigTxt, bar.x, bar.y + 16);
            } else {
              drawBackedText(ctx, vigTxt, bar.x, bar.y - 2, COLORS.ink, "bottom");
            }

            if (capHeight >= 18) {
              ctx.font = `600 13px ${FONT_FAMILY}`;
              ctx.fillStyle = COLORS.muted;
              ctx.textBaseline = "bottom";
              ctx.fillText(`Reg. ${fmtBob(m.medReg)}`, capBar.x, capBar.y - 6);
            }
          } else {
            ctx.font = `600 14px ${FONT_FAMILY}`;
            ctx.fillStyle = COLORS.ink;
            ctx.textBaseline = "bottom";
            ctx.fillText(fmtBob(m.medVig), bar.x, bar.y - 8);
          }
        });
        ctx.restore();
        return;
      }

      // Modos por marca ("impulse" o "todas")
      const candidates = [];
      const maxPerBrand = new Map();

      data.datasets.forEach((ds, dsIdx) => {
        if (!ds.isBase) return;
        const baseMeta = chart.getDatasetMeta(dsIdx);
        const capMeta = chart.getDatasetMeta(dsIdx + 1);
        const metaList = ds.metaList || [];

        baseMeta.data.forEach((bar, i) => {
          const m = metaList[i];
          if (!m || !Number.isFinite(m.medVig)) return;
          const curMax = maxPerBrand.get(i) || 0;
          if (m.medVig > curMax) maxPerBrand.set(i, m.medVig);

          const capBar = capMeta?.data?.[i];
          const hasCap = Number.isFinite(m.medReg) && m.medReg > m.medVig + 0.5 && capBar;
          const solidHeight = Math.abs(bar.base - bar.y);
          const capHeight = hasCap ? Math.abs(bar.y - capBar.y) : 0;

          candidates.push({
            brandIdx: i,
            tienda: m.tienda,
            medVig: m.medVig,
            medReg: m.medReg,
            bar,
            capBar,
            hasCap,
            solidHeight,
            capHeight,
            vigLabel: fmtNumInt(m.medVig),
            regLabel: hasCap ? `Reg. ${fmtNumInt(m.medReg)}` : "",
            priority: m.tienda === "Impulse" ? 2 : 1
          });
        });
      });

      const showAll = mode === "impulse" || nLabels <= 10;
      const filtered = showAll
        ? candidates
        : candidates.filter((c) => c.tienda === "Impulse" || c.medVig === maxPerBrand.get(c.brandIdx));

      filtered.sort((a, b) => b.priority - a.priority || a.bar.x - b.bar.x);

      const placedTop = [];
      const canPlace = (x, y, width, height) => {
        const box = {
          left: x - width / 2 - 3,
          right: x + width / 2 + 3,
          top: y - height,
          bottom: y + 2
        };
        const collides = placedTop.some(
          (p) => !(box.right < p.left || box.left > p.right || box.bottom < p.top || box.top > p.bottom)
        );
        if (!collides) placedTop.push(box);
        return !collides;
      };

      for (const c of filtered) {
        ctx.font = `600 13px ${FONT_FAMILY}`;
        const vigW = ctx.measureText(c.vigLabel).width;

        if (!c.hasCap) {
          const topY = c.bar.y - 7;
          if (canPlace(c.bar.x, topY, vigW, 15)) {
            ctx.fillStyle = c.tienda === "Impulse" ? COLORS.ink : COLORS.muted;
            ctx.textBaseline = "bottom";
            ctx.fillText(c.vigLabel, c.bar.x, topY);
          }
        } else {
          // Precio vigente anclado al segmento sólido (texto oscuro en Status para contraste > 5.9:1)
          const isStatus = c.tienda === "Zapatillas Status";
          ctx.font = `${isStatus ? 700 : 600} 13px ${FONT_FAMILY}`;
          if (c.solidHeight >= 26 && c.bar.width >= vigW + 4) {
            ctx.fillStyle = isStatus ? COLORS.ink : "#FFFFFF";
            ctx.textBaseline = "middle";
            ctx.fillText(c.vigLabel, c.bar.x, c.bar.y + 16);
          } else if (canPlace(c.bar.x, c.bar.y - 2, vigW + 8, 16)) {
            drawBackedText(ctx, c.vigLabel, c.bar.x, c.bar.y - 2, COLORS.ink, "bottom");
          }

          // Precio regular sobre la tapa clara solo si capHeight >= 18px
          if (c.capHeight >= 18 && c.capBar) {
            ctx.font = `600 13px ${FONT_FAMILY}`;
            const regW = ctx.measureText(c.regLabel).width;
            const regY = c.capBar.y - 6;
            if (canPlace(c.capBar.x, regY, regW, 15)) {
              ctx.fillStyle = COLORS.muted;
              ctx.textBaseline = "bottom";
              ctx.fillText(c.regLabel, c.capBar.x, regY);
            }
          }
        }
      }

      ctx.restore();
    }
  };

  function resolveBrandsForG1(filtrados, mode) {
    const countMap = new Map();
    for (const d of filtrados) {
      countMap.set(d.marca_modelo, (countMap.get(d.marca_modelo) || 0) + 1);
    }
    const allFilteredBrands = Array.from(countMap.keys());

    if (mode === "todas") {
      return allFilteredBrands.sort(
        (a, b) => (countMap.get(b) || 0) - (countMap.get(a) || 0) || collator.compare(a, b)
      );
    }

    // Modo "impulse": marcas presentes en Impulse dentro del filtro (con respaldo inteligente si se aisló otra tienda)
    let impBrands = Array.from(
      new Set(filtrados.filter((d) => d.tienda === "Impulse").map((d) => d.marca_modelo))
    );
    if (!impBrands.length) {
      const globalImpSet = new Set(
        state.productos.filter((d) => d.tienda === "Impulse").map((d) => d.marca_modelo)
      );
      impBrands = allFilteredBrands.filter((b) => globalImpSet.has(b));
    }
    if (!impBrands.length) {
      impBrands = allFilteredBrands;
    }

    const impMedForBrand = (brand) => {
      const subFilt = filtrados.filter((d) => d.tienda === "Impulse" && d.marca_modelo === brand);
      if (subFilt.length) return median(subFilt.map((d) => d.precio_vigente_bob));
      const subAll = state.productos.filter((d) => d.tienda === "Impulse" && d.marca_modelo === brand);
      if (subAll.length) return median(subAll.map((d) => d.precio_vigente_bob));
      return median(filtrados.filter((d) => d.marca_modelo === brand).map((d) => d.precio_vigente_bob));
    };

    return impBrands.sort((a, b) => impMedForBrand(b) - impMedForBrand(a) || collator.compare(a, b));
  }

  function renderChartPrecios(filtrados) {
    const canvas = document.getElementById("chart-precios");
    const emptyEl = document.getElementById("empty-precios");

    if (state.charts.precios) {
      state.charts.precios.destroy();
      state.charts.precios = null;
    }

    if (!filtrados.length || typeof Chart === "undefined") {
      emptyEl.hidden = false;
      updateConclusionG1(filtrados);
      return;
    }
    emptyEl.hidden = true;

    const mode = state.agrupacionG1;
    const activeStores = STORE_ORDER.filter((t) => filtrados.some((d) => d.tienda === t));
    let labels = [];
    let datasets = [];
    let maxHeight = 0;

    if (mode === "tienda") {
      labels = activeStores;
      const statsList = activeStores.map((tienda) => ({
        tienda,
        marca: "Todas las marcas en vista",
        ...buildStats(filtrados.filter((d) => d.tienda === tienda))
      }));

      for (const s of statsList) {
        const topVal = Math.max(s.medVig || 0, Number.isFinite(s.medReg) ? s.medReg : 0);
        if (topVal > maxHeight) maxHeight = topVal;
      }

      datasets = [
        {
          label: "Mediana vigente (Bs.)",
          stack: "tienda",
          isBase: true,
          data: statsList.map((s) => s.medVig),
          backgroundColor: activeStores.map((t) => STORE_COLORS[t] || COLORS.ink),
          borderWidth: 0,
          borderRadius: (ctx) => {
            const s = statsList[ctx.dataIndex];
            const hasCap = s && Number.isFinite(s.medReg) && s.medReg > s.medVig + 0.5;
            return hasCap ? 0 : { topLeft: 5, topRight: 5, bottomLeft: 0, bottomRight: 0 };
          },
          maxBarThickness: 86,
          metaList: statsList
        },
        {
          label: "Rebaja desde regular (Bs.)",
          stack: "tienda",
          isCap: true,
          data: statsList.map((s) =>
            Number.isFinite(s.medReg) && s.medReg > s.medVig + 0.5 ? s.medReg - s.medVig : null
          ),
          backgroundColor: activeStores.map((t) => STORE_CAP_FILLS[t] || "rgba(15,23,42,0.22)"),
          borderColor: activeStores.map((t) => STORE_COLORS[t] || COLORS.ink),
          borderWidth: { top: 1.5, left: 1.5, right: 1.5, bottom: 0 },
          borderRadius: { topLeft: 5, topRight: 5, bottomLeft: 0, bottomRight: 0 },
          maxBarThickness: 86,
          metaList: statsList
        }
      ];
    } else {
      labels = resolveBrandsForG1(filtrados, mode);
      const maxBar = mode === "impulse" ? 46 : 30;

      for (const tienda of activeStores) {
        const metaList = labels.map((marca) => {
          const sub = filtrados.filter((d) => d.tienda === tienda && d.marca_modelo === marca);
          if (!sub.length) return null;
          const st = { tienda, marca, ...buildStats(sub) };
          const topVal = Math.max(st.medVig || 0, Number.isFinite(st.medReg) ? st.medReg : 0);
          if (topVal > maxHeight) maxHeight = topVal;
          return st;
        });

        const stackName = tienda === "Zapatillas Status" ? "Status" : tienda;

        datasets.push({
          label: `${tienda} · Vigente`,
          stack: stackName,
          isBase: true,
          data: metaList.map((m) => (m ? m.medVig : null)),
          backgroundColor: STORE_COLORS[tienda] || COLORS.ink,
          borderWidth: 0,
          borderRadius: (ctx) => {
            const m = metaList[ctx.dataIndex];
            const hasCap = m && Number.isFinite(m.medReg) && m.medReg > m.medVig + 0.5;
            return hasCap ? 0 : { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 };
          },
          maxBarThickness: maxBar,
          metaList
        });

        datasets.push({
          label: `${tienda} · Rebaja`,
          stack: stackName,
          isCap: true,
          data: metaList.map((m) =>
            m && Number.isFinite(m.medReg) && m.medReg > m.medVig + 0.5 ? m.medReg - m.medVig : null
          ),
          backgroundColor: STORE_CAP_FILLS[tienda] || "rgba(15,23,42,0.22)",
          borderColor: STORE_COLORS[tienda] || COLORS.ink,
          borderWidth: { top: 1.5, left: 1.5, right: 1.5, bottom: 0 },
          borderRadius: { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 },
          maxBarThickness: maxBar,
          metaList
        });
      }
    }

    const yMax = Math.ceil((maxHeight * 1.16) / 100) * 100;

    state.charts.precios = new Chart(canvas, {
      type: "bar",
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 16 } },
        interaction: { mode: "nearest", intersect: true },
        plugins: {
          legend: { display: false },
          precioLabelsCfg: { mode },
          tooltip: {
            backgroundColor: COLORS.ink,
            titleColor: "#FFFFFF",
            bodyColor: "#F6F6F4",
            padding: 12,
            cornerRadius: 8,
            displayColors: false,
            titleFont: { family: FONT_FAMILY, size: 14, weight: 600 },
            bodyFont: { family: FONT_FAMILY, size: 13, weight: 400 },
            callbacks: {
              title(items) {
                const first = items[0];
                const meta = first?.dataset?.metaList?.[first.dataIndex];
                if (!meta) return "";
                return `${meta.tienda} · ${meta.marca}`;
              },
              label(ctx) {
                const meta = ctx.dataset.metaList?.[ctx.dataIndex];
                if (!meta) return "";
                const lines = [
                  `Mediana vigente: ${fmtBob(meta.medVig)}`,
                  `Mediana regular: ${fmtBob(meta.medReg)}`
                ];
                if (Number.isFinite(meta.medReg) && meta.medReg > meta.medVig + 0.5) {
                  const rebaja = meta.medReg - meta.medVig;
                  const pct = (rebaja / meta.medReg) * 100;
                  lines.push(`Rebaja mediana: -${fmtBob(rebaja)} (-${pct.toFixed(1)}%)`);
                }
                lines.push(`Rango vigente: ${fmtBob(meta.minVig)} – ${fmtBob(meta.maxVig)}`);
                lines.push(`Cantidad (n): ${meta.n} modelo(s)`);
                return lines;
              }
            }
          }
        },
        scales: {
          x: {
            stacked: true,
            grid: { display: false },
            border: { color: COLORS.grid },
            ticks: {
              color: COLORS.ink,
              font: { family: FONT_FAMILY, size: 13, weight: 500 },
              maxRotation: 30,
              minRotation: 0
            }
          },
          y: {
            stacked: true,
            beginAtZero: true,
            suggestedMax: yMax > 0 ? yMax : undefined,
            border: { display: false },
            grid: { color: COLORS.grid },
            ticks: {
              color: COLORS.muted,
              font: { family: FONT_FAMILY, size: 13 },
              callback: (v) => `${v} Bs.`
            }
          }
        }
      },
      plugins: [precioDirectLabelsPlugin]
    });

    updateConclusionG1(filtrados);
  }

  function updateConclusionG1(filtrados) {
    const elTit = document.getElementById("conclusion-g1-titulo");
    const elDet = document.getElementById("conclusion-g1-detalle");

    if (!filtrados.length) {
      elTit.textContent = "Sin datos en la vista actual.";
      elDet.textContent = "Ajusta o limpia los filtros para comparar tiendas y marcas.";
      return;
    }

    const storeMedians = STORE_ORDER.map((t) => {
      const sub = filtrados.filter((d) => d.tienda === t);
      return sub.length ? { tienda: t, ...buildStats(sub) } : null;
    }).filter(Boolean);

    if (storeMedians.length === 1) {
      const s = storeMedians[0];
      const dif = Number.isFinite(s.medReg) ? s.medReg - s.medVig : 0;
      elTit.textContent = `${s.tienda} promedia una mediana vigente de ${fmtBob(s.medVig)}`;
      elDet.textContent =
        dif > 1
          ? `Opera ${fmtBob(dif)} por debajo de su mediana regular (${fmtBob(s.medReg)}) en ${s.n} modelos.`
          : `Mantiene sus precios vigentes alineados con su precio regular en ${s.n} modelos.`;
      return;
    }

    const sorted = [...storeMedians].sort((a, b) => a.medVig - b.medVig);
    const low = sorted[0];
    const high = sorted[sorted.length - 1];
    const imp = storeMedians.find((s) => s.tienda === "Impulse");

    elTit.textContent = `${low.tienda} marca la mediana más baja (${fmtBob(low.medVig)}) y ${high.tienda} la más alta (${fmtBob(high.medVig)}).`;
    if (imp) {
      const compVals = filtrados.filter((d) => d.tienda !== "Impulse").map((d) => d.precio_vigente_bob);
      const medComp = median(compVals);
      const brecha = medComp > 0 ? ((imp.medVig - medComp) / medComp) * 100 : 0;
      const rebajaImp = Number.isFinite(imp.medReg) ? imp.medReg - imp.medVig : 0;
      elDet.textContent =
        rebajaImp > 1
          ? `Impulse cotiza ${fmtPct(brecha, 1, true)} frente a competidores con una rebaja mediana de ${fmtBob(rebajaImp)}`
          : `Impulse se posiciona ${fmtPct(brecha, 1, true)} frente a competidores y sin recortes sobre su mediana regular.`;
    } else {
      elDet.textContent = `Brecha de ${fmtBob(high.medVig - low.medVig)} entre extremos en la selección actual.`;
    }
  }

  /* ------------------------------------------------------------------------
     Bloque 3.2A: Subpanel SHAP (Chart.js 4) + Micro-conclusión
     ------------------------------------------------------------------------ */
  const shapValueLabelsPlugin = {
    id: "shapValueLabels",
    afterDatasetsDraw(chart) {
      const { ctx } = chart;
      const meta = chart.getDatasetMeta(0);
      const items = chart.config.options.plugins.shapLabelsData || [];
      ctx.save();
      ctx.font = `600 13px ${FONT_FAMILY}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      meta.data.forEach((bar, i) => {
        const item = items[i];
        if (!item) return;
        ctx.fillStyle = i === 0 ? COLORS.ink : COLORS.secondaryLabel;
        const label = `${item.peso_relativo_pct.toFixed(1)}% · ±${item.impacto_medio_pct.toFixed(1)}%`;
        ctx.fillText(label, bar.x + 10, bar.y);
      });
      ctx.restore();
    }
  };

  function renderChartSHAP(shapInfo) {
    if (!shapInfo || typeof Chart === "undefined") return;
    const canvas = document.getElementById("chart-shap");
    if (state.charts.shap) {
      state.charts.shap.destroy();
      state.charts.shap = null;
    }

    document.getElementById("shap-base-meta").textContent =
      `Precio base E[f(x)] = ${fmtBob(shapInfo.precio_base_bob)} · Etiquetas: peso relativo (%) · impacto medio sobre el precio (±%)`;

    const items = shapInfo.importancia_global || [];
    const labels = items.map((d) => d.etiqueta);
    const pesos = items.map((d) => d.peso_relativo_pct);
    const colors = items.map((_, idx) => (idx === 0 ? COLORS.ink : COLORS.baseline));

    state.charts.shap = new Chart(canvas, {
      type: "bar",
      data: {
        labels,
        datasets: [
          {
            data: pesos,
            backgroundColor: colors,
            borderRadius: 4,
            barThickness: 28
          }
        ]
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { right: 128 } },
        plugins: {
          legend: { display: false },
          shapLabelsData: items,
          tooltip: {
            backgroundColor: COLORS.ink,
            titleColor: "#FFFFFF",
            bodyColor: "#F6F6F4",
            padding: 12,
            cornerRadius: 8,
            displayColors: false,
            titleFont: { family: FONT_FAMILY, size: 14, weight: 600 },
            bodyFont: { family: FONT_FAMILY, size: 13 },
            callbacks: {
              label(ctx) {
                const it = items[ctx.dataIndex];
                return [
                  `Peso relativo SHAP: ${it.peso_relativo_pct.toFixed(2)}%`,
                  `Impacto medio en precio: ±${it.impacto_medio_pct.toFixed(2)}%`,
                  `mean(|SHAP| log-BOB): ${it.mean_abs_shap_log.toFixed(4)}`
                ];
              }
            }
          }
        },
        scales: {
          x: {
            beginAtZero: true,
            suggestedMax: Math.max(45, ...pesos) + 5,
            border: { display: false },
            grid: { color: COLORS.grid },
            ticks: {
              color: COLORS.muted,
              font: { family: FONT_FAMILY, size: 13 },
              callback: (v) => `${v}%`
            }
          },
          y: {
            grid: { display: false },
            border: { color: COLORS.grid },
            ticks: {
              color: COLORS.ink,
              font: { family: FONT_FAMILY, size: 13, weight: 500 }
            }
          }
        }
      },
      plugins: [shapValueLabelsPlugin]
    });

    const top = items[0];
    const tiendaItem = items.find((d) => d.variable === "tienda");
    const efectoImp = (shapInfo.efecto_por_tienda || []).find((e) => e.tienda === "Impulse");
    const textoEl = document.getElementById("conclusion-shap-texto");

    if (top && tiendaItem) {
      const efectoTxt = efectoImp
        ? ` (efecto neto de Impulse: ${fmtPct(efectoImp.efecto_medio_pct, 2, true)})`
        : "";
      textoEl.innerHTML =
        `<strong>${top.etiqueta} lidera con ${top.peso_relativo_pct.toFixed(1)}% del peso explicativo.</strong> ` +
        `El factor tienda aporta ${tiendaItem.peso_relativo_pct.toFixed(1)}%${efectoTxt}.`;
    }
  }

  /* ------------------------------------------------------------------------
     Bloque 3.2B: Subpanel Dispersión Impulse + Micro-conclusión
     ------------------------------------------------------------------------ */
  function classifyGap(item) {
    const pct = item.precio_estimado_bob > 0
      ? ((item.precio_vigente_bob - item.precio_estimado_bob) / item.precio_estimado_bob) * 100
      : 0;
    if (pct > 10) return { code: "over", pct };
    if (pct < -10) return { code: "under", pct };
    return { code: "parity", pct };
  }

  function getImpulseByMainFilters(filters) {
    return state.productos.filter((d) => {
      if (d.tienda !== "Impulse") return false;
      if (filters.marca !== "Todas" && d.marca_modelo !== filters.marca) return false;
      if (filters.promo === "En oferta" && !d.en_oferta) return false;
      if (filters.promo === "Precio regular" && d.en_oferta) return false;
      return true;
    });
  }

  function renderChartImpulse(filters) {
    const canvas = document.getElementById("chart-impulse");
    const emptyEl = document.getElementById("empty-impulse");

    if (state.charts.impulse) {
      state.charts.impulse.destroy();
      state.charts.impulse = null;
    }

    const imp = getImpulseByMainFilters(filters);

    if (!imp.length || typeof Chart === "undefined") {
      emptyEl.hidden = false;
      document.getElementById("scatter-meta").textContent = "Sin modelos de Impulse bajo los filtros seleccionados.";
      updateConclusionImpulse(imp);
      return;
    }
    emptyEl.hidden = true;

    const overPts = [];
    const parityPts = [];
    const underPts = [];

    for (const item of imp) {
      const cls = classifyGap(item);
      const pt = { x: item.precio_estimado_bob, y: item.precio_vigente_bob, item, gapPct: cls.pct };
      if (cls.code === "over") overPts.push(pt);
      else if (cls.code === "under") underPts.push(pt);
      else parityPts.push(pt);
    }

    const allVals = imp.flatMap((d) => [d.precio_estimado_bob, d.precio_vigente_bob]).filter(Number.isFinite);
    const rawMin = Math.min(...allVals);
    const rawMax = Math.max(...allVals);
    const minVal = Math.max(0, Math.floor((rawMin - 30) / 200) * 200);
    const maxVal = Math.ceil((rawMax + 50) / 200) * 200;
    const stepSize = maxVal - minVal > 2200 ? 400 : 200;

    document.getElementById("scatter-meta").textContent =
      `${imp.length} modelos de Impulse · Línea punteada = paridad exacta (y = x).`;

    state.charts.impulse = new Chart(canvas, {
      type: "scatter",
      data: {
        datasets: [
          {
            type: "line",
            label: "Paridad (y = x)",
            data: [
              { x: minVal, y: minVal },
              { x: maxVal, y: maxVal }
            ],
            borderColor: COLORS.refLine,
            borderWidth: 1.5,
            borderDash: [6, 5],
            pointRadius: 0,
            pointHoverRadius: 0,
            fill: false
          },
          {
            label: "Sobreprecio (>+10%)",
            data: overPts,
            backgroundColor: COLORS.alert,
            borderColor: "#FFFFFF",
            borderWidth: 1,
            pointRadius: 5.5,
            pointHoverRadius: 7.5
          },
          {
            label: "En paridad (±10%)",
            data: parityPts,
            backgroundColor: COLORS.ink,
            borderColor: "#FFFFFF",
            borderWidth: 1,
            pointRadius: 5,
            pointHoverRadius: 7
          },
          {
            label: "Por debajo (<-10%)",
            data: underPts,
            backgroundColor: COLORS.ok,
            borderColor: "#FFFFFF",
            borderWidth: 1,
            pointRadius: 5.5,
            pointHoverRadius: 7.5
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: COLORS.ink,
            titleColor: "#FFFFFF",
            bodyColor: "#F6F6F4",
            padding: 12,
            cornerRadius: 8,
            displayColors: false,
            filter: (item) => item.datasetIndex !== 0,
            titleFont: { family: FONT_FAMILY, size: 14, weight: 600 },
            bodyFont: { family: FONT_FAMILY, size: 13 },
            callbacks: {
              title(items) {
                return items[0]?.raw?.item?.name || "";
              },
              label(ctx) {
                const raw = ctx.raw;
                if (!raw || !raw.item) return "";
                const d = raw.item;
                return [
                  `Marca: ${d.marca_modelo}`,
                  `Precio publicado: ${fmtBob(d.precio_vigente_bob)}`,
                  `Precio estimado: ${fmtBob(d.precio_estimado_bob)}`,
                  `Brecha: ${fmtSignedBob(d.brecha_modelo_bob)} (${fmtPct(raw.gapPct, 1, true)})`,
                  `Estado: ${d.estado_texto}`
                ];
              }
            }
          }
        },
        scales: {
          x: {
            type: "linear",
            min: minVal,
            max: maxVal,
            title: {
              display: true,
              text: "Precio estimado por modelo (Bs.)",
              color: COLORS.muted,
              font: { family: FONT_FAMILY, size: 13, weight: 500 }
            },
            border: { color: COLORS.grid },
            grid: { color: COLORS.grid },
            ticks: {
              stepSize,
              color: COLORS.muted,
              font: { family: FONT_FAMILY, size: 13 }
            }
          },
          y: {
            type: "linear",
            min: minVal,
            max: maxVal,
            title: {
              display: true,
              text: "Precio publicado Impulse (Bs.)",
              color: COLORS.muted,
              font: { family: FONT_FAMILY, size: 13, weight: 500 }
            },
            border: { display: false },
            grid: { color: COLORS.grid },
            ticks: {
              stepSize,
              color: COLORS.muted,
              font: { family: FONT_FAMILY, size: 13 }
            }
          }
        }
      }
    });

    updateConclusionImpulse(imp);
  }

  function updateConclusionImpulse(imp) {
    const strip = document.getElementById("conclusion-impulse");
    const txt = document.getElementById("conclusion-impulse-texto");
    const hayDrift = Boolean(state.resumen?.drift_resumen?.dataset_drift);
    strip.classList.toggle("conclusion-strip--alert", hayDrift);

    if (!imp.length) {
      txt.textContent = "No hay modelos de Impulse visibles con los filtros actuales.";
      return;
    }

    let nSobre = 0;
    let nDebajo = 0;
    for (const d of imp) {
      const c = classifyGap(d).code;
      if (c === "over") nSobre++;
      else if (c === "under") nDebajo++;
    }
    const medBrecha = median(imp.map((d) => d.brecha_modelo_bob));
    const alertaDrift = hayDrift ? " Alerta: lote con drift activo en Evidently." : "";

    txt.innerHTML =
      `<strong>${nSobre} modelos superan en >10% su estimado y ${nDebajo} cotizan >10% por debajo.</strong> ` +
      `Brecha mediana: ${fmtSignedBob(medBrecha)}${alertaDrift}`;
  }

  /* ------------------------------------------------------------------------
     Bloque 4.1: 3 Acciones comerciales
     ------------------------------------------------------------------------ */
  function renderAcciones(resumen) {
    const grid = document.getElementById("acciones-grid");
    grid.innerHTML = "";

    const impRows = state.productos.filter((d) => d.tienda === "Impulse");
    const compRows = state.productos.filter((d) => d.tienda !== "Impulse");
    const impMet = resumen.metricas_lote_actual?.por_tienda?.["Impulse"]?.HistGB_logBOB;
    const drift = resumen.drift_resumen || {};

    const ordenSobre = [...impRows].sort((a, b) => b.brecha_modelo_bob - a.brecha_modelo_bob);
    const nSobre150 = impRows.filter((d) => d.brecha_modelo_bob >= 150).length;
    const topSobre = ordenSobre[0];
    const accion1 = {
      kicker: "1 · Revisión de margen",
      titulo: "Auditar modelos con mayor sobreprecio",
      body: topSobre
        ? `${nSobre150} modelos superan en ≥150 Bs. el estimado (máx. ${topSobre.marca_modelo}: ${fmtSignedBob(topSobre.brecha_modelo_bob)}). Validar diferenciación antes de ajustar.`
        : "Sin modelos con desviaciones superiores a +150 Bs. en el corte actual."
    };

    const ofertasImp = impRows.filter((d) => d.en_oferta).length;
    const ofertasCompPct = compRows.length
      ? (compRows.filter((d) => d.en_oferta).length / compRows.length) * 100
      : 0;
    const ofertasImpPct = impRows.length ? (ofertasImp / impRows.length) * 100 : 0;
    const accion2 = {
      kicker: "2 · Palanca promocional",
      titulo:
        ofertasImp === 0
          ? "Evaluar descuentos tácticos en marcas compartidas"
          : "Proteger margen donde la oferta ya es agresiva",
      body:
        ofertasImp === 0
          ? `Impulse reporta 0% en oferta frente a ${ofertasCompPct.toFixed(1)}% en competidores. Priorizar rebajas selectivas en referencias de alta rotación.`
          : `Impulse promueve ${ofertasImpPct.toFixed(1)}% del catálogo frente a ${ofertasCompPct.toFixed(1)}% en competencia. Monitorear canibalización en modelos ya por debajo del estimado.`
    };

    const maeTxt = impMet && Number.isFinite(impMet.mae) ? `${impMet.mae.toFixed(1)} Bs.` : "—";
    const accion3 = {
      kicker: "3 · Gobierno MLOps",
      titulo: drift.dataset_drift ? "Programar recalibración del modelo" : "Mantener vigilancia continua del lote",
      body: drift.dataset_drift
        ? `Evidently detecta drift en ${drift.n_columnas_con_drift}/${drift.n_columnas_evaluadas} variables (MAE Impulse: ${maeTxt}). Reentrenar si la campaña promocional se vuelve estructural.`
        : `Sin drift significativo en el corte actual (MAE Impulse: ${maeTxt}). Mantener el pipeline actual para próximos lotes.`
    };

    for (const card of [accion1, accion2, accion3]) {
      const el = document.createElement("article");
      el.className = "action-card";
      el.innerHTML = `
        <span class="action-kicker">${card.kicker}</span>
        <h3 class="action-title">${card.titulo}</h3>
        <p class="action-body">${card.body}</p>
      `;
      grid.appendChild(el);
    }
  }

  /* ------------------------------------------------------------------------
     CAMBIO 2 — Gráfico Lollipop divergente agrupado por grupo_modelo
     Ajuste 2: Sin repeticiones de color, eje X simétrico y conclusión dinámica
     ------------------------------------------------------------------------ */
  const UPPER_TOKENS = new Set([
    "II", "III", "IV", "V2", "V3", "V4", "V6", "LT", "CT", "HI", "GTX",
    "PRO", "MAX", "CAT", "NB", "SE", "OG", "XL", "SL", "EVO", "TX", "ST", "WP"
  ]);

  function toModelTitleCase(raw) {
    return String(raw || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((tok) => {
        const up = tok.toUpperCase();
        if (UPPER_TOKENS.has(up) || /\d/.test(tok)) return up;
        return tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase();
      })
      .join(" ");
  }

  function buildGroupLabels(grupoModelo, marcaFallback, nVariantes) {
    const raw = String(grupoModelo || "").trim();
    let brand = String(marcaFallback || "").trim();
    let model = raw;

    if (raw.includes("|")) {
      const parts = raw.split("|").map((s) => s.trim());
      if (parts[0]) brand = parts[0];
      model = parts.slice(1).join(" ");
    }

    const modelTitle = toModelTitleCase(model || raw);
    const fullName = brand && modelTitle ? `${brand} · ${modelTitle}` : modelTitle || brand;
    const suffix = nVariantes > 1 ? ` (${nVariantes} var.)` : "";
    const maxLen = 38;

    let axisLabel = `${fullName}${suffix}`;
    if (axisLabel.length > maxLen) {
      const avail = Math.max(12, maxLen - suffix.length - 1);
      axisLabel = `${fullName.slice(0, avail).trimEnd()}…${suffix}`;
    }

    return { fullName, axisLabel };
  }

  function groupImpulseByModel(impRows) {
    const map = new Map();
    for (const d of impRows) {
      const key = String(d.grupo_modelo || d.name || "").trim();
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(d);
    }

    const groups = [];
    for (const [grupo, items] of map.entries()) {
      const marca = items[0].marca_modelo || "";
      const medVig = median(items.map((d) => d.precio_vigente_bob));
      const medEst = median(items.map((d) => d.precio_estimado_bob));
      const medBrecha = medVig - medEst;
      const nOferta = items.filter((d) => d.en_oferta).length;
      const estado =
        nOferta === 0
          ? "Precio regular"
          : nOferta === items.length
          ? "En oferta"
          : `En oferta (${nOferta}/${items.length})`;
      const { fullName, axisLabel } = buildGroupLabels(grupo, marca, items.length);

      groups.push({
        grupo_modelo: grupo,
        marca_modelo: marca,
        n_variantes: items.length,
        mediana_vigente: medVig,
        mediana_estimado: medEst,
        mediana_brecha: medBrecha,
        pct_brecha: medEst > 0 ? (medBrecha / medEst) * 100 : 0,
        n_en_oferta: nOferta,
        estado_texto: estado,
        titulo_completo: fullName,
        etiqueta_eje: axisLabel
      });
    }
    return groups;
  }

  const lollipopPlugin = {
    id: "lollipopVisual",
    beforeDatasetsDraw(chart) {
      const xScale = chart.scales.x;
      const { chartArea, ctx } = chart;
      if (!xScale || !chartArea) return;

      const zeroX = xScale.getPixelForValue(0);
      if (zeroX >= chartArea.left && zeroX <= chartArea.right) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(zeroX, chartArea.top);
        ctx.lineTo(zeroX, chartArea.bottom);
        ctx.strokeStyle = COLORS.refLine;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
    },
    afterDatasetsDraw(chart) {
      const { ctx } = chart;
      const meta = chart.getDatasetMeta(0);
      const items = chart.config.options.plugins.lollipopItems || [];

      ctx.save();
      ctx.font = `600 13px ${FONT_FAMILY}`;
      ctx.textBaseline = "middle";

      meta.data.forEach((bar, i) => {
        const item = items[i];
        if (!item) return;

        const val = item.mediana_brecha;
        const isPos = val >= 0;
        const color = isPos ? COLORS.alert : COLORS.ok;

        ctx.beginPath();
        ctx.arc(bar.x, bar.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#FFFFFF";
        ctx.stroke();

        const label = fmtSignedBob(val);
        ctx.fillStyle = color;
        ctx.textAlign = isPos ? "left" : "right";
        ctx.fillText(label, isPos ? bar.x + 12 : bar.x - 12, bar.y);
      });

      ctx.restore();
    }
  };

  function selectLollipopGroups(groups, mode) {
    if (!groups.length) return [];

    if (mode === "caros") {
      return [...groups]
        .sort((a, b) => b.mediana_brecha - a.mediana_brecha)
        .slice(0, 14);
    }

    if (mode === "baratos") {
      return [...groups]
        .sort((a, b) => a.mediana_brecha - b.mediana_brecha)
        .slice(0, 14);
    }

    const positives = groups
      .filter((d) => d.mediana_brecha > 0)
      .sort((a, b) => b.mediana_brecha - a.mediana_brecha);
    const negatives = groups
      .filter((d) => d.mediana_brecha <= 0)
      .sort((a, b) => a.mediana_brecha - b.mediana_brecha);

    const chosen = new Set();
    const picked = [];

    for (const g of positives.slice(0, 7)) {
      chosen.add(g);
      picked.push(g);
    }
    for (const g of negatives.slice(0, 7)) {
      chosen.add(g);
      picked.push(g);
    }

    if (picked.length < Math.min(14, groups.length)) {
      const remaining = groups
        .filter((g) => !chosen.has(g))
        .sort((a, b) => Math.abs(b.mediana_brecha) - Math.abs(a.mediana_brecha));
      for (const g of remaining) {
        if (picked.length >= 14) break;
        picked.push(g);
      }
    }

    return picked.sort((a, b) => b.mediana_brecha - a.mediana_brecha);
  }

  function updateConclusionLollipop(groups) {
    const elTit = document.getElementById("conclusion-lollipop-titulo");
    const elDet = document.getElementById("conclusion-lollipop-detalle");

    if (!groups.length) {
      elTit.textContent = "Sin modelos únicos de Impulse en la vista actual.";
      elDet.textContent = "Ajusta los filtros de marca o estado promocional para inspeccionar brechas.";
      return;
    }

    const sortedDesc = [...groups].sort((a, b) => b.mediana_brecha - a.mediana_brecha);
    const topPos = sortedDesc[0];
    const topNeg = sortedDesc[sortedDesc.length - 1];
    const nRelevantes = groups.filter((g) => Math.abs(g.pct_brecha) > 10).length;

    if (groups.length === 1) {
      elTit.textContent = `${topPos.titulo_completo} registra una brecha mediana de ${fmtSignedBob(topPos.mediana_brecha)}`;
      elDet.textContent = `Agrupa ${topPos.n_variantes} variante(s) en la selección actual.`;
      return;
    }

    if (topPos.mediana_brecha > 0 && topNeg.mediana_brecha < 0) {
      elTit.textContent = `${topPos.titulo_completo} lidera en sobreprecio (${fmtSignedBob(topPos.mediana_brecha)}) y ${topNeg.titulo_completo} en subvaluación (${fmtSignedBob(topNeg.mediana_brecha)}).`;
      elDet.textContent = `${nRelevantes} de ${groups.length} líneas únicas concentran brechas superiores a ±10%.`;
    } else if (topPos.mediana_brecha <= 0) {
      elTit.textContent = `${topNeg.titulo_completo} presenta la mayor rebaja frente al estimado (${fmtSignedBob(topNeg.mediana_brecha)}).`;
      elDet.textContent = `${nRelevantes} de ${groups.length} líneas únicas cotizan más de 10% por debajo del modelo.`;
    } else {
      elTit.textContent = `${topPos.titulo_completo} registra la mayor prima sobre el estimado (${fmtSignedBob(topPos.mediana_brecha)}).`;
      elDet.textContent = `${nRelevantes} de ${groups.length} líneas únicas superan en más de 10% el valor estimado.`;
    }
  }

  function renderChartLollipop(filters) {
    const canvas = document.getElementById("chart-lollipop");
    const stage = document.getElementById("stage-lollipop");
    const emptyEl = document.getElementById("empty-lollipop");
    const metaEl = document.getElementById("lollipop-meta");

    if (state.charts.lollipop) {
      state.charts.lollipop.destroy();
      state.charts.lollipop = null;
    }

    const impAll = getImpulseByMainFilters(filters);
    const groupedAll = groupImpulseByModel(impAll);
    const selected = selectLollipopGroups(groupedAll, state.modoLollipop);

    updateConclusionLollipop(groupedAll);

    if (!selected.length || typeof Chart === "undefined") {
      emptyEl.hidden = false;
      stage.style.height = "260px";
      metaEl.textContent = "Sin modelos únicos de Impulse bajo los filtros actuales.";
      return;
    }

    emptyEl.hidden = true;
    const dynamicHeight = Math.max(270, selected.length * 34 + 72);
    stage.style.height = `${dynamicHeight}px`;

    metaEl.textContent = `Mostrando ${selected.length} de ${groupedAll.length} modelos únicos (${impAll.length} SKUs) · Referencia 0 Bs. = paridad`;

    const vals = selected.map((d) => d.mediana_brecha);
    let xMin;
    let xMax;

    if (state.modoLollipop === "extremos") {
      const maxAbs = Math.max(50, ...vals.map((v) => Math.abs(v)));
      const step = maxAbs > 300 ? 100 : 50;
      const limite = Math.ceil((maxAbs * 1.32) / step) * step;
      xMin = -limite;
      xMax = limite;
    } else {
      const minData = Math.min(0, ...vals);
      const maxData = Math.max(0, ...vals);
      const span = Math.max(100, maxData - minData);
      xMin = minData < 0 ? Math.floor((minData - span * 0.28) / 50) * 50 : 0;
      xMax = maxData > 0 ? Math.ceil((maxData + span * 0.28) / 50) * 50 : 0;
    }

    state.charts.lollipop = new Chart(canvas, {
      type: "bar",
      data: {
        labels: selected.map((d) => d.etiqueta_eje),
        datasets: [
          {
            label: "Brecha mediana (Bs.)",
            data: vals,
            backgroundColor: vals.map((v) => (v >= 0 ? COLORS.alert : COLORS.ok)),
            barThickness: 3,
            borderRadius: 2
          }
        ]
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 6, right: 16, bottom: 4, left: 6 } },
        plugins: {
          legend: { display: false },
          lollipopItems: selected,
          tooltip: {
            backgroundColor: COLORS.ink,
            titleColor: "#FFFFFF",
            bodyColor: "#F6F6F4",
            padding: 12,
            cornerRadius: 8,
            displayColors: false,
            titleFont: { family: FONT_FAMILY, size: 14, weight: 600 },
            bodyFont: { family: FONT_FAMILY, size: 13 },
            callbacks: {
              title(items) {
                const idx = items[0]?.dataIndex;
                return selected[idx]?.titulo_completo || "";
              },
              label(ctx) {
                const d = selected[ctx.dataIndex];
                if (!d) return "";
                return [
                  `Marca: ${d.marca_modelo}`,
                  `Variantes agrupadas: ${d.n_variantes} color(es)/SKU`,
                  `Mediana publicada: ${fmtBob(d.mediana_vigente)}`,
                  `Mediana estimada: ${fmtBob(d.mediana_estimado)}`,
                  `Brecha mediana: ${fmtSignedBob(d.mediana_brecha)} (${fmtPct(d.pct_brecha, 1, true)})`,
                  `Estado promocional: ${d.estado_texto}`
                ];
              }
            }
          }
        },
        scales: {
          x: {
            min: xMin,
            max: xMax,
            border: { display: false },
            grid: { color: COLORS.grid },
            ticks: {
              color: COLORS.muted,
              font: { family: FONT_FAMILY, size: 13 },
              callback: (v) => `${v > 0 ? "+" : ""}${v} Bs.`
            }
          },
          y: {
            grid: { display: false },
            border: { display: false },
            ticks: {
              color: COLORS.ink,
              font: { family: FONT_FAMILY, size: 13, weight: 500 },
              padding: 8
            }
          }
        }
      },
      plugins: [lollipopPlugin]
    });
  }

  /* ------------------------------------------------------------------------
     Tabla completa colapsable de Impulse (ordenable y paginada)
     ------------------------------------------------------------------------ */
  function getFilteredImpulseRows() {
    const filters = getFilters();
    const rows = getImpulseByMainFilters(filters).filter((d) => {
      if (!filters.busqueda) return true;
      const hay = `${d.name} ${d.marca_modelo} ${d.subcategoria_uso}`.toLowerCase();
      return hay.includes(filters.busqueda);
    });

    const factor = state.sortDir === "ascending" ? 1 : -1;
    const key = state.sortKey;
    const isNum = ["precio_vigente_bob", "precio_estimado_bob", "brecha_modelo_bob"].includes(key);

    rows.sort((a, b) =>
      factor * (isNum ? a[key] - b[key] : collator.compare(String(a[key] || ""), String(b[key] || "")))
    );
    return rows;
  }

  function renderTablaImpulse() {
    const tbody = document.getElementById("tbody-impulse");
    const filters = getFilters();
    const totalBase = getImpulseByMainFilters(filters).length;
    document.getElementById("summary-tabla-impulse").textContent =
      `Ver tabla completa del catálogo Impulse (${totalBase} modelos)`;

    const rows = getFilteredImpulseRows();
    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (state.page > totalPages) state.page = totalPages;

    const start = (state.page - 1) * PAGE_SIZE;
    const slice = rows.slice(start, start + PAGE_SIZE);

    const frag = document.createDocumentFragment();
    if (!slice.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 6;
      td.style.color = COLORS.muted;
      td.textContent = "No hay modelos de Impulse que coincidan con la búsqueda o filtros activos.";
      tr.appendChild(td);
      frag.appendChild(tr);
    } else {
      for (const item of slice) {
        const tr = document.createElement("tr");
        const cls = classifyGap(item);

        const tdName = document.createElement("td");
        if (item.url && item.url.startsWith("http")) {
          const a = document.createElement("a");
          a.className = "model-link";
          a.href = item.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = item.name;
          tdName.appendChild(a);
        } else {
          tdName.textContent = item.name;
        }

        const tdMarca = document.createElement("td");
        tdMarca.textContent = item.marca_modelo;

        const tdPub = document.createElement("td");
        tdPub.className = "is-num";
        tdPub.textContent = fmtBob(item.precio_vigente_bob);

        const tdEst = document.createElement("td");
        tdEst.className = "is-num";
        tdEst.textContent = fmtBob(item.precio_estimado_bob);

        const tdBrecha = document.createElement("td");
        tdBrecha.className = "is-num";
        const pillBrecha = document.createElement("span");
        pillBrecha.className =
          cls.code === "over"
            ? "pill pill--alert"
            : cls.code === "under"
            ? "pill pill--ok"
            : "pill pill--neutral";
        pillBrecha.textContent = fmtSignedBob(item.brecha_modelo_bob);
        tdBrecha.appendChild(pillBrecha);

        const tdEstado = document.createElement("td");
        const pillEstado = document.createElement("span");
        pillEstado.className = item.en_oferta ? "pill pill--ok" : "pill pill--neutral";
        pillEstado.textContent = item.estado_texto;
        tdEstado.appendChild(pillEstado);

        tr.append(tdName, tdMarca, tdPub, tdEst, tdBrecha, tdEstado);
        frag.appendChild(tr);
      }
    }

    tbody.innerHTML = "";
    tbody.appendChild(frag);

    const showingFrom = total ? start + 1 : 0;
    const showingTo = Math.min(start + PAGE_SIZE, total);
    document.getElementById("paginacion-resumen").textContent =
      `Mostrando ${showingFrom}–${showingTo} de ${total} modelos`;
    document.getElementById("paginacion-pagina").textContent = `Página ${state.page} de ${totalPages}`;
    document.getElementById("btn-prev").disabled = state.page <= 1;
    document.getElementById("btn-next").disabled = state.page >= totalPages;

    document.querySelectorAll("#tabla-impulse thead th").forEach((th) => {
      if (th.dataset.key === state.sortKey) {
        th.setAttribute("aria-sort", state.sortDir);
      } else {
        th.removeAttribute("aria-sort");
      }
    });
  }

  function setupTableSorting() {
    const table = document.getElementById("tabla-impulse");
    const status = document.getElementById("estado-tabla-impulse");

    function handleSort(button) {
      const th = button.closest("th");
      if (!th || !th.dataset.key) return;
      const key = th.dataset.key;
      if (state.sortKey === key) {
        state.sortDir = state.sortDir === "ascending" ? "descending" : "ascending";
      } else {
        state.sortKey = key;
        state.sortDir = th.dataset.type === "number" ? "descending" : "ascending";
      }
      state.page = 1;
      renderTablaImpulse();
      status.textContent = `Tabla ordenada por ${button.textContent.trim()}, ${
        state.sortDir === "ascending" ? "ascendente" : "descendente"
      }.`;
    }

    table.addEventListener("command", (event) => {
      if (event.command === "--sort" && event.source) {
        handleSort(event.source);
      }
    });

    if (!("commandForElement" in HTMLButtonElement.prototype)) {
      table.querySelectorAll('thead button[command="--sort"]').forEach((btn) => {
        btn.addEventListener("click", () => handleSort(btn));
      });
    }
  }

  /* ------------------------------------------------------------------------
     CAMBIO 3 — Respaldo técnico: 3 gráficos comparativos (MAE, RMSE, R²)
     ------------------------------------------------------------------------ */
  const metricBarLabelsPlugin = {
    id: "metricBarLabels",
    beforeDatasetsDraw(chart) {
      const xScale = chart.scales.x;
      const { chartArea, ctx } = chart;
      if (!xScale || !chartArea || xScale.min >= 0) return;

      const zeroX = xScale.getPixelForValue(0);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(zeroX, chartArea.top);
      ctx.lineTo(zeroX, chartArea.bottom);
      ctx.strokeStyle = COLORS.refLine;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    },
    afterDatasetsDraw(chart) {
      const cfg = chart.config.options.plugins.metricLabelCfg;
      if (!cfg) return;
      const { ctx, data } = chart;

      ctx.save();
      ctx.textBaseline = "middle";

      data.datasets.forEach((ds, dsIdx) => {
        const meta = chart.getDatasetMeta(dsIdx);
        const isPrimary = dsIdx === 0;
        ctx.font = `${isPrimary ? 600 : 500} 13px ${FONT_FAMILY}`;
        ctx.fillStyle = isPrimary ? COLORS.ink : COLORS.secondaryLabel;

        meta.data.forEach((bar, i) => {
          const val = ds.data[i];
          if (!Number.isFinite(val)) return;
          const text = cfg.formatter(val);
          if (val >= 0) {
            ctx.textAlign = "left";
            ctx.fillText(text, bar.x + 8, bar.y);
          } else {
            ctx.textAlign = "right";
            ctx.fillText(text, bar.x - 8, bar.y);
          }
        });
      });

      ctx.restore();
    }
  };

  function buildMetricChart(chartKey, canvasId, modelVals, baseVals, options) {
    if (state.charts[chartKey]) {
      state.charts[chartKey].destroy();
      state.charts[chartKey] = null;
    }
    if (typeof Chart === "undefined") return;

    const canvas = document.getElementById(canvasId);
    const all = [...modelVals, ...baseVals].filter(Number.isFinite);
    const rawMin = all.length ? Math.min(0, ...all) : 0;
    const rawMax = all.length ? Math.max(0, ...all) : 1;

    const xMin = options.isR2
      ? rawMin < 0
        ? Math.floor((rawMin - 0.28) * 10) / 10
        : 0
      : 0;
    const xMax = options.isR2
      ? Math.max(1.0, Math.ceil((rawMax + 0.24) * 10) / 10)
      : Math.ceil((rawMax * 1.38) / 50) * 50;

    state.charts[chartKey] = new Chart(canvas, {
      type: "bar",
      data: {
        labels: ["Lote activo · Global", "Lote activo · Impulse", "CV 5-fold (Ref.)"],
        datasets: [
          {
            label: "HistGB_logBOB",
            data: modelVals,
            backgroundColor: COLORS.ink,
            borderRadius: 4,
            barThickness: 14
          },
          {
            label: "Baseline (Mediana/Marca)",
            data: baseVals,
            backgroundColor: COLORS.baseline,
            borderRadius: 4,
            barThickness: 14
          }
        ]
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 2, right: 12, bottom: 2, left: 2 } },
        plugins: {
          legend: { display: false },
          metricLabelCfg: { formatter: options.formatter },
          tooltip: {
            backgroundColor: COLORS.ink,
            titleColor: "#FFFFFF",
            bodyColor: "#F6F6F4",
            padding: 10,
            cornerRadius: 8,
            titleFont: { family: FONT_FAMILY, size: 13, weight: 600 },
            bodyFont: { family: FONT_FAMILY, size: 13 },
            callbacks: {
              label: (ctx) => `${ctx.dataset.label}: ${options.tooltipFmt(ctx.raw)}`
            }
          }
        },
        scales: {
          x: {
            min: xMin,
            max: xMax,
            border: { display: false },
            grid: { color: COLORS.grid },
            ticks: {
              color: COLORS.muted,
              font: { family: FONT_FAMILY, size: 13 },
              maxTicksLimit: 4,
              callback: (v) => (options.isR2 ? Number(v).toFixed(1) : `${v}`)
            }
          },
          y: {
            grid: { display: false },
            border: { color: COLORS.grid },
            ticks: {
              color: COLORS.ink,
              font: { family: FONT_FAMILY, size: 13, weight: 500 }
            }
          }
        }
      },
      plugins: [metricBarLabelsPlugin]
    });
  }

  function renderRespaldoTecnico(resumen) {
    const nota = document.getElementById("nota-metodologia-eval");
    if (resumen.es_evaluacion_in_sample) {
      nota.textContent =
        "Nota: el lote activo coincide con el periodo de entrenamiento (evaluación in-sample). Toma el benchmark CV 5-fold sin fuga como referencia imparcial.";
    } else {
      nota.textContent =
        `Evaluación temporal fuera de muestra: lote ${resumen.periodo_actual} predicho con el modelo entrenado en ${resumen.periodo_referencia}.`;
    }

    const glob = resumen.metricas_lote_actual?.global || {};
    const imp = resumen.metricas_lote_actual?.por_tienda?.["Impulse"] || {};
    const cv = resumen.metricas_cv_5fold || {};
    const hayDrift = Boolean(resumen.drift_resumen?.dataset_drift);

    // Extraer series para MAE, RMSE y R²
    const maeModel = [glob.HistGB_logBOB?.mae, imp.HistGB_logBOB?.mae, cv.HistGB_logBOB?.mae];
    const maeBase = [glob.MedianaPorMarcaBaseline?.mae, imp.MedianaPorMarcaBaseline?.mae, cv.MedianaPorMarcaBaseline?.mae];

    const rmseModel = [glob.HistGB_logBOB?.rmse, imp.HistGB_logBOB?.rmse, cv.HistGB_logBOB?.rmse];
    const rmseBase = [glob.MedianaPorMarcaBaseline?.rmse, imp.MedianaPorMarcaBaseline?.rmse, cv.MedianaPorMarcaBaseline?.rmse];

    const r2Model = [glob.HistGB_logBOB?.r2, imp.HistGB_logBOB?.r2, cv.HistGB_logBOB?.r2];
    const r2Base = [glob.MedianaPorMarcaBaseline?.r2, imp.MedianaPorMarcaBaseline?.r2, cv.MedianaPorMarcaBaseline?.r2];

    // Pills de ventaja/alerta en cada tarjeta
    const pillMae = document.getElementById("pill-mae");
    const cvMaePct = cv.MedianaPorMarcaBaseline?.mae
      ? ((cv.HistGB_logBOB.mae - cv.MedianaPorMarcaBaseline.mae) / cv.MedianaPorMarcaBaseline.mae) * 100
      : 0;
    const actMaePct = glob.MedianaPorMarcaBaseline?.mae
      ? ((glob.HistGB_logBOB.mae - glob.MedianaPorMarcaBaseline.mae) / glob.MedianaPorMarcaBaseline.mae) * 100
      : 0;
    pillMae.className = "pill pill--ok";
    pillMae.textContent = `${cvMaePct.toFixed(1)}% CV · ${actMaePct.toFixed(1)}% lote`;

    const pillRmse = document.getElementById("pill-rmse");
    const cvRmsePct = cv.MedianaPorMarcaBaseline?.rmse
      ? ((cv.HistGB_logBOB.rmse - cv.MedianaPorMarcaBaseline.rmse) / cv.MedianaPorMarcaBaseline.rmse) * 100
      : 0;
    const actRmsePct = glob.MedianaPorMarcaBaseline?.rmse
      ? ((glob.HistGB_logBOB.rmse - glob.MedianaPorMarcaBaseline.rmse) / glob.MedianaPorMarcaBaseline.rmse) * 100
      : 0;
    pillRmse.className = "pill pill--ok";
    pillRmse.textContent = `${cvRmsePct.toFixed(1)}% CV · ${actRmsePct.toFixed(1)}% lote`;

    const pillR2 = document.getElementById("pill-r2");
    const impR2 = imp.HistGB_logBOB?.r2;
    const cvR2Diff = (cv.HistGB_logBOB?.r2 ?? 0) - (cv.MedianaPorMarcaBaseline?.r2 ?? 0);
    if (hayDrift && Number.isFinite(impR2) && impR2 < 0.2) {
      pillR2.className = "pill pill--alert";
      pillR2.textContent = `Alerta drift · R² Impulse ${impR2.toFixed(2)}`;
    } else {
      pillR2.className = "pill pill--ok";
      pillR2.textContent = `+${cvR2Diff.toFixed(2)} vs. Baseline en CV`;
    }

    buildMetricChart("metricMae", "chart-metric-mae", maeModel, maeBase, {
      isR2: false,
      formatter: (v) => `${v.toFixed(1)} Bs.`,
      tooltipFmt: (v) => `${Number(v).toFixed(2)} Bs.`
    });

    buildMetricChart("metricRmse", "chart-metric-rmse", rmseModel, rmseBase, {
      isR2: false,
      formatter: (v) => `${v.toFixed(1)} Bs.`,
      tooltipFmt: (v) => `${Number(v).toFixed(2)} Bs.`
    });

    buildMetricChart("metricR2", "chart-metric-r2", r2Model, r2Base, {
      isR2: true,
      formatter: (v) => Number(v).toFixed(2),
      tooltipFmt: (v) => Number(v).toFixed(4)
    });

    // Tabla numérica completa dentro de <details>
    const tbody = document.getElementById("tbody-respaldo");
    const rows = [
      { label: `Lote activo (${resumen.periodo_actual}) — Global · HistGB_logBOB`, m: glob.HistGB_logBOB, primary: true },
      { label: `Lote activo (${resumen.periodo_actual}) — Global · MedianaPorMarcaBaseline`, m: glob.MedianaPorMarcaBaseline, primary: false },
      { label: `Lote activo (${resumen.periodo_actual}) — Impulse · HistGB_logBOB`, m: imp.HistGB_logBOB, primary: true },
      { label: `Lote activo (${resumen.periodo_actual}) — Impulse · MedianaPorMarcaBaseline`, m: imp.MedianaPorMarcaBaseline, primary: false },
      { label: `Benchmark CV 5-fold sin fuga (${resumen.periodo_referencia}) · HistGB_logBOB`, m: cv.HistGB_logBOB, primary: true },
      { label: `Benchmark CV 5-fold sin fuga (${resumen.periodo_referencia}) · MedianaPorMarcaBaseline`, m: cv.MedianaPorMarcaBaseline, primary: false }
    ];

    tbody.innerHTML = "";
    for (const r of rows) {
      if (!r.m) continue;
      const tr = document.createElement("tr");
      tr.className = r.primary ? "row-model-primary" : "row-model-baseline";
      tr.innerHTML = `
        <td>${r.label}</td>
        <td class="is-num">${r.m.n ?? "—"}</td>
        <td class="is-num">${Number.isFinite(r.m.mae) ? r.m.mae.toFixed(2) : "—"}</td>
        <td class="is-num">${Number.isFinite(r.m.rmse) ? r.m.rmse.toFixed(2) : "—"}</td>
        <td class="is-num">${Number.isFinite(r.m.r2) ? r.m.r2.toFixed(4) : "—"}</td>
      `;
      tbody.appendChild(tr);
    }
  }

  /* ------------------------------------------------------------------------
     Orquestación y eventos
     ------------------------------------------------------------------------ */
  function updateDashboard() {
    const filters = getFilters();
    const filtrados = filterProducts(filters);

    document.getElementById("contador-filtro").textContent =
      `Mostrando ${filtrados.length} de ${state.productos.length} modelos`;

    renderKPIs(filtrados);
    renderChartPrecios(filtrados);
    renderChartImpulse(filters);
    renderChartLollipop(filters);
    state.page = 1;
    renderTablaImpulse();
  }

  function wireControls() {
    ["filtro-tienda", "filtro-marca", "filtro-promo"].forEach((id) => {
      document.getElementById(id).addEventListener("change", updateDashboard);
    });

    document.getElementById("buscador-impulse").addEventListener("input", () => {
      state.page = 1;
      renderTablaImpulse();
    });

    document.getElementById("btn-limpiar").addEventListener("click", () => {
      document.getElementById("filtro-tienda").value = "Todas";
      document.getElementById("filtro-marca").value = "Todas";
      document.getElementById("filtro-promo").value = "Todos";
      document.getElementById("buscador-impulse").value = "";
      updateDashboard();
    });

    document.querySelectorAll("[data-agrupacion]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.agrupacion;
        if (!mode || mode === state.agrupacionG1) return;
        state.agrupacionG1 = mode;
        document.querySelectorAll("[data-agrupacion]").forEach((b) => {
          const active = b.dataset.agrupacion === mode;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-pressed", String(active));
        });
        renderChartPrecios(filterProducts(getFilters()));
      });
    });

    document.querySelectorAll("[data-lollipop]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.lollipop;
        if (!mode || mode === state.modoLollipop) return;
        state.modoLollipop = mode;
        document.querySelectorAll("[data-lollipop]").forEach((b) => {
          const active = b.dataset.lollipop === mode;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-pressed", String(active));
        });
        renderChartLollipop(getFilters());
      });
    });

    document.getElementById("btn-prev").addEventListener("click", () => {
      if (state.page > 1) {
        state.page--;
        renderTablaImpulse();
      }
    });

    document.getElementById("btn-next").addEventListener("click", () => {
      state.page++;
      renderTablaImpulse();
    });

    setupTableSorting();
  }

  async function init() {
    wireControls();

    const cacheBust = `?v=${Date.now()}`;
    document.querySelectorAll('a[href^="informe_drift.html"]').forEach((link) => {
      link.setAttribute("href", `informe_drift.html${cacheBust}`);
    });

    try {
      const fetchOpts = { cache: "no-store" };
      const [respCsv, respResumen, respShap] = await Promise.all([
        fetch(`data/predicciones_actual.csv${cacheBust}`, fetchOpts),
        fetch(`data/resumen_dashboard.json${cacheBust}`, fetchOpts),
        fetch(`data/shap_importancia.json${cacheBust}`, fetchOpts)
      ]);

      if (!respCsv.ok || !respResumen.ok || !respShap.ok) {
        throw new Error("No se pudieron cargar los archivos en data/.");
      }

      const [csvText, resumenJson, shapJson] = await Promise.all([
        respCsv.text(),
        respResumen.json(),
        respShap.json()
      ]);

      state.resumen = resumenJson;
      state.shap = shapJson;
      state.productos = parseCSV(csvText).map((r) => {
        const enOferta = toBool(r.en_oferta);
        return {
          ...r,
          precio_vigente_bob: toNum(r.precio_vigente_bob),
          precio_regular_bob: toNum(r.precio_regular_bob),
          precio_estimado_bob: toNum(r.precio_estimado_bob),
          precio_baseline_bob: toNum(r.precio_baseline_bob),
          brecha_modelo_bob: toNum(r.brecha_modelo_bob),
          pct_descuento: toNum(r.pct_descuento),
          en_oferta: enOferta,
          estado_texto: enOferta ? "En oferta" : "Precio regular"
        };
      });

      renderHeader(state.resumen);
      populateBrandFilter(state.productos);
      renderChartSHAP(state.shap);
      renderAcciones(state.resumen);
      renderRespaldoTecnico(state.resumen);
      updateDashboard();
    } catch (err) {
      console.error(err);
      document.getElementById("banner-protocolo").hidden = false;
    }
  }

  window.addEventListener("DOMContentLoaded", init);
})();
