(function () {
  "use strict";

  const { ui, fullRoutePoints, touristPoints } = window.CONTENT;

  // ── 1. Тексты ──────────────────────────────────────
  document.getElementById("page-title").textContent = ui.pageTitle;
  document.getElementById("page-subtitle").textContent = ui.pageSubtitle;
  document.getElementById("btn-chronological").textContent = ui.btnChronological;
  document.getElementById("btn-optimal").textContent = ui.btnOptimal;
  document.getElementById("btn-tourist").textContent = ui.btnTourist;
  document.getElementById("btn-clear").textContent = ui.btnClear;
  document.getElementById("note").textContent = ui.note;
  document.getElementById("comparison-title").textContent = ui.comparisonTitle;

  // ── 2. Карта: фиксируем на Якутии ──────────────────
  // Границы примерно охватывают территорию РС(Я)
  const YAKUTIA_BOUNDS = L.latLngBounds(
    [56.0, 105.0],   // юго-запад (Иркутская обл. / Забайкалье)
    [73.0, 150.0]    // северо-восток (Охотское море / Чукотка)
  );

  const map = L.map("map", {
    maxBounds: YAKUTIA_BOUNDS,
    maxBoundsViscosity: 1.0,   // жёсткая фиксация границ
    minZoom: 4,
    maxZoom: 18
  }).setView([64.0, 128.0], 5); // центр Якутии

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors"
  }).addTo(map);

  // ── 3. Слои маркеров ───────────────────────────────
  const fullMarkersLayer = L.layerGroup().addTo(map);
  const touristMarkersLayer = L.layerGroup(); // добавим при клике на туристический

  function addMarkers(points, layer) {
    layer.clearLayers();
    points.forEach(p => {
      const m = L.marker([p.lat, p.lng]).addTo(layer);
      m.bindPopup(`
        <div class="popup-field"><b>${p.name}</b></div>
        <div class="popup-field"><span class="popup-label">${ui.popupModernLabel}</span> ${p.modern}</div>
        <div class="popup-field"><span class="popup-label">${ui.popupRoleLabel}</span> ${p.role}</div>
        <div class="popup-field"><span class="popup-label">${ui.popupSourcesLabel}</span> ${p.sources}</div>
        ${p.order ? `<div class="popup-field"><span class="popup-label">${ui.popupOrderLabel}</span> ${p.order}</div>` : ""}
      `);
    });
  }

  addMarkers(fullRoutePoints, fullMarkersLayer);

  // Подгоняем вид под все точки полного маршрута
  map.fitBounds(L.latLngBounds(fullRoutePoints.map(p => [p.lat, p.lng])).pad(0.2), {
    maxZoom: 7
  });

  // ── 4. Состояние ───────────────────────────────────
  const state = {
    fullMatrix: null,
    touristMatrix: null,
    fullFallback: false,
    touristFallback: false,
    chrono: null,
    nnFull: null,
    twoOptFull: null,
    nnTourist: null,
    twoOptTourist: null
  };
  const layers = {
    chronological: null,
    nnFull: null,
    twoOptFull: null,
    nnTourist: null,
    twoOptTourist: null
  };

  // ── 5. Гаверсинус ──────────────────────────────────
  function haversine(a, b) {
    const R = 6371;
    const dLat = (b.lat - a.lat) * Math.PI / 180;
    const dLng = (b.lng - a.lng) * Math.PI / 180;
    const sLat = Math.sin(dLat / 2), sLng = Math.sin(dLng / 2);
    const h = sLat * sLat +
      Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * sLng * sLng;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // ── 6. Матрица расстояний через OSRM /table ────────
  async function buildMatrix(points) {
    const n = points.length;
    const coords = points.map(p => `${p.lng},${p.lat}`).join(";");
    const url = `https://router.project-osrm.org/table/v1/driving/${coords}?annotations=distance`;

    let matrix = null;
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error("OSRM /table error " + resp.status);
      const data = await resp.json();
      if (!data.distances) throw new Error("No distances field");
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
            matrix[i][j] = haversine(points[i], points[j]);
            hadNull = true;
          }
        }
      }
      return { matrix, usedFallback: hadNull };
    }

    // Полный fallback
    const fb = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) =>
        i === j ? 0 : haversine(points[i], points[j])
      )
    );
    return { matrix: fb, usedFallback: true };
  }

  // ── 7. Длина замкнутого тура ───────────────────────
  function tourLength(order, matrix) {
    let total = 0;
    const n = order.length;
    for (let i = 0; i < n; i++) {
      total += matrix[order[i]][order[(i + 1) % n]];
    }
    return total;
  }

  // ── 8. Ближайший сосед ─────────────────────────────
  function nearestNeighbor(matrix, start) {
    const n = matrix.length;
    const visited = new Array(n).fill(false);
    const order = [start];
    visited[start] = true;
    for (let s = 1; s < n; s++) {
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

  // ── 9. 2-opt ───────────────────────────────────────
  function twoOpt(matrix, tour) {
    let best = [...tour];
    let bestLen = tourLength(best, matrix);
    let improved = true, guard = 0;
    const n = best.length;

    while (improved && guard < 300) {
      improved = false;
      guard++;
      for (let i = 0; i < n - 1; i++) {
        for (let k = i + 1; k < n; k++) {
          const cand = best.slice(0, i + 1)
            .concat(best.slice(i + 1, k + 1).reverse(), best.slice(k + 1));
          const len = tourLength(cand, matrix);
          if (len < bestLen - 1e-9) {
            best = cand;
            bestLen = len;
            improved = true;
          }
        }
      }
    }
    return best;
  }

  // ── 10. Отрисовка ──────────────────────────────────
  function drawRoute(points, order, { color, weight, dashArray, key }) {
    if (layers[key]) map.removeLayer(layers[key]);
    const latlngs = order.map(i => [points[i].lat, points[i].lng]);
    if (latlngs.length > 1) latlngs.push(latlngs[0]);
    layers[key] = L.polyline(latlngs, {
      color, weight, opacity: 0.9, dashArray: dashArray || null
    }).addTo(map);
    map.fitBounds(layers[key].getBounds().pad(0.2), { maxZoom: 7 });
  }

  // ── 11. Сравнение ──────────────────────────────────
  function renderComparison() {
    const el = document.getElementById("comparison");
    const rows = [];

    if (state.chrono) {
      rows.push(`<div class="comp-row"><span>${ui.labelChronological}</span><b>${state.chrono.length.toFixed(1)} ${ui.kmUnit}</b></div>`);
    }
    if (state.nnFull) {
      rows.push(`<div class="comp-row"><span>${ui.labelNearestNeighbor} (полный)</span><b>${state.nnFull.length.toFixed(1)} ${ui.kmUnit}</b></div>`);
    }
    if (state.twoOptFull) {
      rows.push(`<div class="comp-row comp-best"><span>${ui.labelTwoOpt} (полный)</span><b>${state.twoOptFull.length.toFixed(1)} ${ui.kmUnit}</b></div>`);
    }
    if (state.chrono && state.twoOptFull && state.chrono.length > 0) {
      const save = (state.chrono.length - state.twoOptFull.length) / state.chrono.length * 100;
      rows.push(`<div class="comp-row comp-savings"><span>${ui.labelSavings}</span><b>${save.toFixed(1)} %</b></div>`);
    }

    if (state.nnTourist) {
      rows.push(`<div class="comp-row"><span>${ui.labelNearestNeighbor} (туристический)</span><b>${state.nnTourist.length.toFixed(1)} ${ui.kmUnit}</b></div>`);
    }
    if (state.twoOptTourist) {
      rows.push(`<div class="comp-row comp-best"><span>${ui.labelTwoOpt} (туристический)</span><b>${state.twoOptTourist.length.toFixed(1)} ${ui.kmUnit}</b></div>`);
    }

    if (ui.labelClosedNote) {
      rows.push(`<div class="comp-row comp-closed"><span>${ui.labelClosedNote}</span></div>`);
    }
    if (state.fullFallback || state.touristFallback) {
      rows.push(`<div class="comp-note">${ui.fallbackNote}</div>`);
    }

    document.getElementById("comparison-rows").innerHTML = rows.join("");
    el.style.display = rows.length ? "block" : "none";
  }

  // ── 12. Обработчики ────────────────────────────────

  // Хронологический (полный, V1–V8 по order 1–8)
  async function onChronological() {
    const distEl = document.getElementById("total-distance");
    distEl.textContent = ui.loadingMatrix;
    try {
      if (!state.fullMatrix) {
        const { matrix, usedFallback } = await buildMatrix(fullRoutePoints);
        state.fullMatrix = matrix;
        state.fullFallback = usedFallback;
      }
      const chronoPoints = fullRoutePoints
        .filter(p => p.order !== null && p.order >= 1 && p.order <= 8)
        .sort((a, b) => a.order - b.order);
      const idx = chronoPoints.map(p => fullRoutePoints.indexOf(p));
      state.chrono = { order: idx, length: tourLength(idx, state.fullMatrix) };
      drawRoute(fullRoutePoints, idx, { color: "#0b2545", weight: 4, key: "chronological" });
      distEl.textContent = "";
    } catch (e) {
      console.error(e);
      distEl.textContent = ui.routeError;
    }
    renderComparison();
  }

  // Оптимальный (полный, V1–V14, NN + 2-opt)
  async function onOptimal() {
    const distEl = document.getElementById("total-distance");
    distEl.textContent = ui.loadingMatrix;
    try {
      if (!state.fullMatrix) {
        const { matrix, usedFallback } = await buildMatrix(fullRoutePoints);
        state.fullMatrix = matrix;
        state.fullFallback = usedFallback;
      }
      if (!state.chrono) {
        const chronoIdx = fullRoutePoints
          .filter(p => p.order !== null && p.order >= 1 && p.order <= 8)
          .sort((a, b) => a.order - b.order)
          .map(p => fullRoutePoints.indexOf(p));
        state.chrono = { order: chronoIdx, length: tourLength(chronoIdx, state.fullMatrix) };
      }

      const nn = nearestNeighbor(state.fullMatrix, 0);
      const opt = twoOpt(state.fullMatrix, nn);

      state.nnFull = { order: nn, length: tourLength(nn, state.fullMatrix) };
      state.twoOptFull = { order: opt, length: tourLength(opt, state.fullMatrix) };

      drawRoute(fullRoutePoints, nn, { color: "#c9a227", weight: 2, dashArray: "6,6", key: "nnFull" });
      drawRoute(fullRoutePoints, opt, { color: "#c9a227", weight: 4, key: "twoOptFull" });
      distEl.textContent = "";
    } catch (e) {
      console.error(e);
      distEl.textContent = ui.routeError;
    }
    renderComparison();
  }

  // Туристический (9 точек, только NN + 2-opt)
  async function onTourist() {
    const distEl = document.getElementById("total-distance");
    distEl.textContent = ui.loadingMatrix;
    try {
      // Показываем туристические маркеры
      addMarkers(touristPoints, touristMarkersLayer);
      if (!map.hasLayer(touristMarkersLayer)) touristMarkersLayer.addTo(map);

      if (!state.touristMatrix) {
        const { matrix, usedFallback } = await buildMatrix(touristPoints);
        state.touristMatrix = matrix;
        state.touristFallback = usedFallback;
      }

      const nn = nearestNeighbor(state.touristMatrix, 0);
      const opt = twoOpt(state.touristMatrix, nn);

      state.nnTourist = { order: nn, length: tourLength(nn, state.touristMatrix) };
      state.twoOptTourist = { order: opt, length: tourLength(opt, state.touristMatrix) };

      drawRoute(touristPoints, nn, { color: "#0b2545", weight: 2, dashArray: "6,6", key: "nnTourist" });
      drawRoute(touristPoints, opt, { color: "#c9a227", weight: 4, key: "twoOptTourist" });
      distEl.textContent = "";
    } catch (e) {
      console.error(e);
      distEl.textContent = ui.routeError;
    }
    renderComparison();
  }

  // Сброс
  function onClear() {
    Object.keys(layers).forEach(k => {
      if (layers[k]) { map.removeLayer(layers[k]); layers[k] = null; }
    });
    if (map.hasLayer(touristMarkersLayer)) map.removeLayer(touristMarkersLayer);
    state.chrono = state.nnFull = state.twoOptFull = null;
    state.nnTourist = state.twoOptTourist = null;
    document.getElementById("total-distance").textContent = "";
    renderComparison();
    map.fitBounds(YAKUTIA_BOUNDS, { maxZoom: 5 });
  }

  document.getElementById("btn-chronological").addEventListener("click", onChronological);
  document.getElementById("btn-optimal").addEventListener("click", onOptimal);
  document.getElementById("btn-tourist").addEventListener("click", onTourist);
  document.getElementById("btn-clear").addEventListener("click", onClear);

  // ── 13. Легенда ────────────────────────────────────
  const legend = L.control({ position: "bottomright" });
  legend.onAdd = function () {
    const div = L.DomUtil.create("div");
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
