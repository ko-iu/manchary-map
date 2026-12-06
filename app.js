// app.js — логика карты и маршрутов.
(function () {
  "use strict";

  const { ui, points } = window.CONTENT;

  // ── 1. Тексты интерфейса ───────────────────────────
  document.getElementById("page-title").textContent = ui.pageTitle;
  document.getElementById("page-subtitle").textContent = ui.pageSubtitle;
  document.getElementById("btn-chronological").textContent = ui.btnChronological;
  document.getElementById("btn-optimal").textContent = ui.btnOptimal;
  document.getElementById("btn-clear").textContent = ui.btnClear;
  document.getElementById("note").textContent = ui.note;
  document.getElementById("comparison-title").textContent = ui.comparisonTitle;

  // ── 2. Карта и маркеры ─────────────────────────────
  const map = L.map("map").setView([62.0, 129.7], 5);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 18
  }).addTo(map);

  const markersLayer = L.layerGroup().addTo(map);

  points.forEach((p) => {
    const m = L.marker([p.lat, p.lng]).addTo(markersLayer);
    m.bindPopup(`
      <div class="popup-field"><b>${p.name}</b></div>
      <div class="popup-field"><span class="popup-label">${ui.popupModernLabel}</span> ${p.modern}</div>
      <div class="popup-field"><span class="popup-label">${ui.popupRoleLabel}</span> ${p.role}</div>
      <div class="popup-field"><span class="popup-label">${ui.popupSourcesLabel}</span> ${p.sources}</div>
      ${p.order ? `<div class="popup-field"><span class="popup-label">${ui.popupOrderLabel}</span> ${p.order}</div>` : ""}
    `);
  });

  map.fitBounds(L.latLngBounds(points.map(p => [p.lat, p.lng])).pad(0.15));

  // ── 3. Точки маршрута V1–V12 (V1 = индекс 0) ──────
  const routePoints = points
    .filter(p => p.order !== null && p.order >= 1 && p.order <= 12)
    .sort((a, b) => a.order - b.order);

  // ── 4. Состояние ───────────────────────────────────
  const state = {
    matrix: null,
    usedFallback: false,
    chrono: null,
    nn: null,
    twoOpt: null
  };
  const layers = { chronological: null, nn: null, twoOpt: null };

  // ── 5. Гаверсинус (км) ─────────────────────────────
  function haversine(a, b) {
    const R = 6371;
    const dLat = (b.lat - a.lat) * Math.PI / 180;
    const dLng = (b.lng - a.lng) * Math.PI / 180;
    const sLat = Math.sin(dLat / 2), sLng = Math.sin(dLng / 2);
    const h = sLat * sLat +
      Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * sLng * sLng;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // ── 6. Матрица расстояний (один запрос OSRM /table) ─
  async function buildMatrix() {
    if (state.matrix) return state.matrix;

    const n = routePoints.length;
    const coords = routePoints.map(p => `${p.lng},${p.lat}`).join(";");
    const url = `https://router.project-osrm.org/table/v1/driving/${coords}?annotations=distance`;

    let matrix = null;
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error("OSRM table error " + resp.status);
      const data = await resp.json();
      if (!data.distances) throw new Error("No distances in response");
      matrix = data.distances.map(row =>
        row.map(v => (v == null ? null : v / 1000))
      );
    } catch (e) {
      console.warn("OSRM /table недоступен, fallback на гаверсинус:", e);
    }

    if (matrix) {
      let hadNull = false;
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          if (matrix[i][j] == null || isNaN(matrix[i][j])) {
            matrix[i][j] = haversine(routePoints[i], routePoints[j]);
            hadNull = true;
          }
        }
      }
      state.usedFallback = hadNull;
    } else {
      matrix = Array.from({ length: n }, (_, i) =>
        Array.from({ length: n }, (_, j) =>
          i === j ? 0 : haversine(routePoints[i], routePoints[j])
        )
      );
      state.usedFallback = true;
    }

    state.matrix = matrix;
    return matrix;
  }

  // ── 7. Длина ЗАМКНУТОГО тура (возврат в старт включён) ──
  function tourLength(order, matrix) {
    let total = 0;
    const n = order.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      total += matrix[order[i]][order[j]];
    }
    return total;
  }

  // ── 8. Ближайший сосед (замкнутый тур) ─────────────
  function nearestNeighbor(matrix, start) {
    const n = matrix.length;
    const visited = new Array(n).fill(false);
    const order = [start];
    visited[start] = true;
    for (let step = 1; step < n; step++) {
      const last = order[order.length - 1];
      let best = -1, bestD = Infinity;
      for (let j = 0; j < n; j++) {
        if (!visited[j] && matrix[last][j] < bestD) {
          bestD = matrix[last][j];
          best = j;
        }
      }
      visited[best] = true;
      order.push(best);
    }
    return order;
  }

  // ── 9. 2-opt для замкнутого тура ───────────────────
  // V1 (индекс 0) остаётся первым; возврат — неявное ребро.
  // Полный пересчёт длины на каждой итерации корректен
  // и для несимметричной матрицы OSRM.
  function twoOpt(matrix, tour) {
    let best = [...tour];
    let bestLen = tourLength(best, matrix);
    let improved = true;
    let guard = 0;
    const n = best.length;

    while (improved && guard < 300) {
      improved = false;
      guard++;
      for (let i = 0; i < n - 1; i++) {
        for (let k = i + 1; k < n; k++) {
          const candidate = best.slice(0, i + 1)
            .concat(best.slice(i + 1, k + 1).reverse(), best.slice(k + 1));
          const cLen = tourLength(candidate, matrix);
          if (cLen < bestLen - 1e-9) {
            best = candidate;
            bestLen = cLen;
            improved = true;
          }
        }
      }
    }
    return best;
  }

  // ── 10. Отрисовка ЗАМКНУТОЙ линии ──────────────────
  function drawRoute(order, { color, weight, dashArray, key }) {
    if (layers[key]) map.removeLayer(layers[key]);
    const latlngs = order.map(idx => [routePoints[idx].lat, routePoints[idx].lng]);
    if (latlngs.length > 1) latlngs.push(latlngs[0]);
    layers[key] = L.polyline(latlngs, {
      color, weight, opacity: 0.9, dashArray: dashArray || null
    }).addTo(map);
    map.fitBounds(layers[key].getBounds().pad(0.15));
  }

  // ── 11. Блок сравнения ─────────────────────────────
  function renderComparison() {
    const el = document.getElementById("comparison");
    const rows = [];

    if (state.chrono) {
      rows.push(`<div class="comp-row"><span>${ui.labelChronological}</span>
        <b>${state.chrono.length.toFixed(1)} ${ui.kmUnit}</b></div>`);
    }
    if (state.nn) {
      rows.push(`<div class="comp-row"><span>${ui.labelNearestNeighbor}</span>
        <b>${state.nn.length.toFixed(1)} ${ui.kmUnit}</b></div>`);
    }
    if (state.twoOpt) {
      rows.push(`<div class="comp-row comp-best"><span>${ui.labelTwoOpt}</span>
        <b>${state.twoOpt.length.toFixed(1)} ${ui.kmUnit}</b></div>`);
    }
    if (state.chrono && state.twoOpt && state.chrono.length > 0) {
      const savings = (state.chrono.length - state.twoOpt.length)
                    / state.chrono.length * 100;
      rows.push(`<div class="comp-row comp-savings"><span>${ui.labelSavings}</span>
        <b>${savings.toFixed(1)} %</b></div>`);
    }
    if (ui.labelClosedNote) {
      rows.push(`<div class="comp-row comp-closed"><span>${ui.labelClosedNote}</span></div>`);
    }
    if (state.usedFallback) {
      rows.push(`<div class="comp-note">${ui.fallbackNote}</div>`);
    }

    document.getElementById("comparison-rows").innerHTML = rows.join("");
    el.style.display = rows.length ? "block" : "none";
  }

  // ── 12. Обработчики ────────────────────────────────
  async function onChronological() {
    const distEl = document.getElementById("total-distance");
    distEl.textContent = ui.loadingMatrix;
    try {
      const matrix = await buildMatrix();
      const order = routePoints.map((_, i) => i);
      state.chrono = { order, length: tourLength(order, matrix) };
      drawRoute(order, { color: "#0b2545", weight: 4, key: "chronological" });
      distEl.textContent = "";
    } catch (e) {
      console.error(e);
      distEl.textContent = ui.routeError;
    }
    renderComparison();
  }

  async function onOptimal() {
    const distEl = document.getElementById("total-distance");
    distEl.textContent = ui.loadingMatrix;
    try {
      const matrix = await buildMatrix();

      if (!state.chrono) {
        const chronoOrder = routePoints.map((_, i) => i);
        state.chrono = { order: chronoOrder, length: tourLength(chronoOrder, matrix) };
      }

      const nnOrder = nearestNeighbor(matrix, 0);
      const twoOptOrder = twoOpt(matrix, nnOrder);

      state.nn = { order: nnOrder, length: tourLength(nnOrder, matrix) };
      state.twoOpt = { order: twoOptOrder, length: tourLength(twoOptOrder, matrix) };

      drawRoute(nnOrder,     { color: "#c9a227", weight: 2, dashArray: "6,6", key: "nn" });
      drawRoute(twoOptOrder, { color: "#c9a227", weight: 4, key: "twoOpt" });
      distEl.textContent = "";
    } catch (e) {
      console.error(e);
      distEl.textContent = ui.routeError;
    }
    renderComparison();
  }

  function onClear() {
    Object.keys(layers).forEach(k => {
      if (layers[k]) { map.removeLayer(layers[k]); layers[k] = null; }
    });
    state.chrono = state.nn = state.twoOpt = null;
    document.getElementById("total-distance").textContent = "";
    renderComparison();
  }

  document.getElementById("btn-chronological").addEventListener("click", onChronological);
  document.getElementById("btn-optimal").addEventListener("click", onOptimal);
  document.getElementById("btn-clear").addEventListener("click", onClear);

  // ── 13. Легенда ────────────────────────────────────
  const legend = L.control({ position: "bottomright" });
  legend.onAdd = function () {
    const div = L.DomUtil.create("div", "legend");
    div.style.background = "rgba(255,255,255,0.92)";
    div.style.padding = "8px 12px";
    div.style.borderRadius = "6px";
    div.style.fontSize = "0.8rem";
    div.style.lineHeight = "1.7";
    div.innerHTML = `
      <div><span style="display:inline-block;width:24px;height:4px;background:#0b2545;vertical-align:middle;margin-right:6px;"></span>${ui.legendChronological}</div>
      <div><span style="display:inline-block;width:24px;height:4px;background:#c9a227;vertical-align:middle;margin-right:6px;"></span>${ui.legendOptimal}</div>
      <div><span style="display:inline-block;width:24px;height:0;border-top:2px dashed #c9a227;vertical-align:middle;margin-right:6px;"></span>${ui.legendNearestNeighbor}</div>
    `;
    return div;
  };
  legend.addTo(map);
})();