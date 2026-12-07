// app.js — логика карты, маршрутов и алгоритмов.
(function () {
  "use strict";

  const { ui, fullRoutePoints, touristPoints } = window.CONTENT;

  // ── 1. Тексты интерфейса ───────────────────────────
  document.getElementById("page-title").textContent = ui.pageTitle;
  document.getElementById("page-subtitle").textContent = ui.pageSubtitle;
  document.getElementById("btn-chronological").textContent = ui.btnChronological;
  document.getElementById("btn-optimal").textContent = ui.btnOptimal;
  document.getElementById("btn-tourist").textContent = ui.btnTourist;
  document.getElementById("btn-clear").textContent = ui.btnClear;
  document.getElementById("note").textContent = ui.note;
  document.getElementById("comparison-title").textContent = ui.comparisonTitle;

  // ── 2. Карта (без фиксации границ) ─────────────────
  const map = L.map("map").setView([62.0, 128.0], 4);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 18
  }).addTo(map);

  // ── 3. Слои маркеров ───────────────────────────────
  const fullMarkersLayer = L.layerGroup().addTo(map);
  const touristMarkersLayer = L.layerGroup();

  // SVG-иконка пина нужного цвета
  function makeIcon(color) {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="25" height="41" viewBox="0 0 25 41">
        <path d="M12.5 0C5.6 0 0 5.6 0 12.5c0 8.5 12.5 28.5 12.5 28.5S25 21 25 12.5C25 5.6 19.4 0 12.5 0z"
              fill="${color}" stroke="#ffffff" stroke-width="1.5"/>
        <circle cx="12.5" cy="12.5" r="5" fill="#ffffff"/>
      </svg>
    `;
    return L.divIcon({
      html: svg,
      className: "custom-marker-icon",
      iconSize: [25, 41],
      iconAnchor: [12, 41],
      popupAnchor: [1, -34]
    });
  }

  function addMarkers(points, layer, color) {
    layer.clearLayers();
    const icon = makeIcon(color);

    points.forEach(p => {
      const marker = L.marker([p.lat, p.lng], { icon }).addTo(layer);

      marker.bindPopup(`
        <div class="popup-field"><b>${p.name}</b></div>
        ${p.date ? `<div class="popup-field"><span class="popup-label">${ui.popupDateLabel}</span> ${p.date}</div>` : ""}
        <div class="popup-field"><span class="popup-label">${ui.popupModernLabel}</span> ${p.modern}</div>
        ${p.role ? `<div class="popup-field"><span class="popup-label">${ui.popupRoleLabel}</span> ${p.role}</div>` : ""}
        ${p.events ? `<div class="popup-field"><span class="popup-label">${ui.popupEventsLabel}</span> ${p.events}</div>` : ""}
        ${p.sources ? `<div class="popup-field"><span class="popup-label">${ui.popupSourcesLabel}</span> ${p.sources}</div>` : ""}
        ${p.order ? `<div class="popup-field"><span class="popup-label">${ui.popupOrderLabel}</span> ${p.order}</div>` : ""}
      `);
    });
  }

  addMarkers(fullRoutePoints, fullMarkersLayer, "#0b2545");
  map.fitBounds(L.latLngBounds(fullRoutePoints.map(p => [p.lat, p.lng])).pad(0.15));

  // ── 4. Состояние ───────────────────────────────────
  const state = {
    fullMatrix: null,
    fullFallback: false,
    touristMatrix: null,
    touristFallback: false,
    chrono: null,
    optimalFull: null,
    optimalTourist: null
  };

  const layers = {
    chronological: null,
    optimalFull: null,
    optimalTourist: null
  };

  // ── 5. Гаверсинус (км) ─────────────────────────────
  function haversine(a, b) {
    const R = 6371;
    const dLat = (b.lat - a.lat) * Math.PI / 180;
    const dLng = (b.lng - a.lng) * Math.PI / 180;
    const sLat = Math.sin(dLat / 2);
    const sLng = Math.sin(dLng / 2);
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
      if (!resp.ok) throw new Error("OSRM /table HTTP " + resp.status);
      const data = await resp.json();
      if (!data.distances) throw new Error("no distances field in response");
      matrix = data.distances.map(row =>
        row.map(v => (v == null ? null : v / 1000))
      );
    } catch (e) {
      console.warn("OSRM /table недоступен → fallback на гаверсинус:", e);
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
      let best = -1;
      let bestD = Infinity;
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

  // ── 9. 2-opt улучшение ─────────────────────────────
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

  // ── 10. Отрисовка маршрута ─────────────────────────
  function drawRoute(points, order, { color, weight, dashArray, key }) {
    if (layers[key]) map.removeLayer(layers[key]);
    const latlngs = order.map(i => [points[i].lat, points[i].lng]);
    if (latlngs.length > 1) latlngs.push(latlngs[0]);
    layers[key] = L.polyline(latlngs, {
      color,
      weight,
      opacity: 0.85,
      dashArray: dashArray || null
    }).addTo(map);
    map.fitBounds(layers[key].getBounds().pad(0.15));
  }

  // ── 11. Блок сравнения (только хроно + оптимальный) ─
  function renderComparison() {
    const el = document.getElementById("comparison");
    const rows = [];

    if (state.chrono) {
      rows.push(
        `<div class="comp-row"><span>${ui.labelChronological}</span>` +
        `<b>${state.chrono.length.toFixed(1)} ${ui.kmUnit}</b></div>`
      );
    }
    if (state.optimalFull) {
      rows.push(
        `<div class="comp-row comp-best"><span>${ui.labelOptimal}</span>` +
        `<b>${state.optimalFull.length.toFixed(1)} ${ui.kmUnit}</b></div>`
      );
    }
    if (state.chrono && state.optimalFull && state.chrono.length > 0) {
      const save = (state.chrono.length - state.optimalFull.length) /
                   state.chrono.length * 100;
      rows.push(
        `<div class="comp-row comp-savings"><span>${ui.labelSavings}</span>` +
        `<b>${save.toFixed(1)} %</b></div>`
      );
    }
    if (ui.labelClosedNote) {
      rows.push(`<div class="comp-row comp-closed"><span>${ui.labelClosedNote}</span></div>`);
    }
    if (state.fullFallback) {
      rows.push(`<div class="comp-note">${ui.fallbackNote}</div>`);
    }

    document.getElementById("comparison-rows").innerHTML = rows.join("");
    el.style.display = rows.length ? "block" : "none";
  }

  // ── 12. Обработчики кнопок ─────────────────────────

  // Хронологический: 14 точек в порядке таблицы (V1 → V14), замкнутый
  async function onChronological() {
    const distEl = document.getElementById("total-distance");
    distEl.textContent = ui.loadingMatrix;

    // Показываем полный набор маркеров
    if (!map.hasLayer(fullMarkersLayer)) fullMarkersLayer.addTo(map);
    if (map.hasLayer(touristMarkersLayer)) map.removeLayer(touristMarkersLayer);

    try {
      if (!state.fullMatrix) {
        const { matrix, usedFallback } = await buildMatrix(fullRoutePoints);
        state.fullMatrix = matrix;
        state.fullFallback = usedFallback;
      }
      const order = fullRoutePoints.map((_, i) => i);
      state.chrono = { order, length: tourLength(order, state.fullMatrix) };

      drawRoute(fullRoutePoints, order, {
        color: "#0b2545",
        weight: 4,
        key: "chronological"
      });
      distEl.textContent = "";
    } catch (e) {
      console.error(e);
      distEl.textContent = ui.routeError;
    }
    renderComparison();
  }

  // Оптимальный: NN + 2-opt по 14 точкам, рисуем только 2-opt
  async function onOptimal() {
    const distEl = document.getElementById("total-distance");
    distEl.textContent = ui.loadingMatrix;

    if (!map.hasLayer(fullMarkersLayer)) fullMarkersLayer.addTo(map);
    if (map.hasLayer(touristMarkersLayer)) map.removeLayer(touristMarkersLayer);

    try {
      if (!state.fullMatrix) {
        const { matrix, usedFallback } = await buildMatrix(fullRoutePoints);
        state.fullMatrix = matrix;
        state.fullFallback = usedFallback;
      }
      if (!state.chrono) {
        const chronoOrder = fullRoutePoints.map((_, i) => i);
        state.chrono = {
          order: chronoOrder,
          length: tourLength(chronoOrder, state.fullMatrix)
        };
      }

      const nn = nearestNeighbor(state.fullMatrix, 0);
      const opt = twoOpt(state.fullMatrix, nn);
      state.optimalFull = {
        order: opt,
        length: tourLength(opt, state.fullMatrix)
      };

      drawRoute(fullRoutePoints, opt, {
        color: "#c9a227",
        weight: 4,
        key: "optimalFull"
      });
      distEl.textContent = "";
    } catch (e) {
      console.error(e);
      distEl.textContent = ui.routeError;
    }
    renderComparison();
  }

  // Туристический: NN + 2-opt по 9 точкам, рисуем только 2-opt
  async function onTourist() {
    const distEl = document.getElementById("total-distance");
    distEl.textContent = ui.loadingMatrix;

    // Показываем только туристические маркеры (полные прячем)
    if (map.hasLayer(fullMarkersLayer)) map.removeLayer(fullMarkersLayer);
    if (!map.hasLayer(touristMarkersLayer)) touristMarkersLayer.addTo(map);

    try {
      addMarkers(touristPoints, touristMarkersLayer, "#8b1a1a");

      if (!state.touristMatrix) {
        const { matrix, usedFallback } = await buildMatrix(touristPoints);
        state.touristMatrix = matrix;
        state.touristFallback = usedFallback;
      }

      const nn = nearestNeighbor(state.touristMatrix, 0);
      const opt = twoOpt(state.touristMatrix, nn);
      state.optimalTourist = {
        order: opt,
        length: tourLength(opt, state.touristMatrix)
      };

      drawRoute(touristPoints, opt, {
        color: "#8b1a1a",
        weight: 4,
        key: "optimalTourist"
      });
      distEl.textContent =
        `${ui.labelTouristPrefix} ${state.optimalTourist.length.toFixed(1)} ${ui.kmUnit}`;
    } catch (e) {
      console.error(e);
      distEl.textContent = ui.routeError;
    }
    renderComparison();
  }

  // Сброс
  function onClear() {
    Object.keys(layers).forEach(k => {
      if (layers[k]) {
        map.removeLayer(layers[k]);
        layers[k] = null;
      }
    });
    if (map.hasLayer(touristMarkersLayer)) {
      map.removeLayer(touristMarkersLayer);
    }
    if (!map.hasLayer(fullMarkersLayer)) {
      fullMarkersLayer.addTo(map);
    }
    state.chrono = null;
    state.optimalFull = null;
    state.optimalTourist = null;
    document.getElementById("total-distance").textContent = "";
    renderComparison();
    map.fitBounds(
      L.latLngBounds(fullRoutePoints.map(p => [p.lat, p.lng])).pad(0.15)
    );
  }

  document.getElementById("btn-chronological").addEventListener("click", onChronological);
  document.getElementById("btn-optimal").addEventListener("click", onOptimal);
  document.getElementById("btn-tourist").addEventListener("click", onTourist);
  document.getElementById("btn-clear").addEventListener("click", onClear);

  // ── 13. Легенда ────────────────────────────────────
  const legend = L.control({ position: "bottomright" });
  legend.onAdd = function () {
    const div = L.DomUtil.create("div");
    div.style.background = "rgba(255,255,255,0.95)";
    div.style.padding = "10px 14px";
    div.style.borderRadius = "8px";
    div.style.fontSize = "0.82rem";
    div.style.lineHeight = "1.8";
    div.style.boxShadow = "0 2px 8px rgba(0,0,0,0.1)";
    div.innerHTML = `
      <div><span style="display:inline-block;width:24px;height:4px;background:#0b2545;vertical-align:middle;margin-right:8px;border-radius:2px;"></span>${ui.legendChronological}</div>
      <div><span style="display:inline-block;width:24px;height:4px;background:#c9a227;vertical-align:middle;margin-right:8px;border-radius:2px;"></span>${ui.legendOptimal}</div>
      <div><span style="display:inline-block;width:24px;height:4px;background:#8b1a1a;vertical-align:middle;margin-right:8px;border-radius:2px;"></span>${ui.legendTourist}</div>
    `;
    return div;
  };
  legend.addTo(map);
})();
