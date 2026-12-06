// app.js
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

  // ── 2. Карта ───────────────────────────────────────
  const map = L.map("map").setView([62.0, 129.7], 5);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 18
  }).addTo(map);

  // Слой для маркеров и линий маршрута
  const markersLayer = L.layerGroup().addTo(map);
  let routeLayer = null; // текущая линия маршрута

  // ── 3. Маркеры с попапами ──────────────────────────
  const markerMap = {}; // id -> marker

  points.forEach((p) => {
    const marker = L.marker([p.lat, p.lng]).addTo(markersLayer);

    const popupHtml = `
      <div class="popup-field"><b>${p.name}</b></div>
      <div class="popup-field"><span class="popup-label">${ui.popupModernLabel}</span> ${p.modern}</div>
      <div class="popup-field"><span class="popup-label">${ui.popupRoleLabel}</span> ${p.role}</div>
      <div class="popup-field"><span class="popup-label">${ui.popupSourcesLabel}</span> ${p.sources}</div>
      ${p.order ? `<div class="popup-field"><span class="popup-label">${ui.popupOrderLabel}</span> ${p.order}</div>` : ""}
    `;
    marker.bindPopup(popupHtml);
    markerMap[p.id] = marker;
  });

  // Подгоняем вид под все маркеры
  const allCoords = points.map((p) => [p.lat, p.lng]);
  if (allCoords.length) {
    map.fitBounds(L.latLngBounds(allCoords).pad(0.15));
  }

  // ── 4. Вспомогательные функции ─────────────────────

  /** Расстояние по автодорогам через OSRM (публичный сервер) */
  async function getRoadDistance(lat1, lng1, lat2, lng2) {
    const url = `https://router.project-osrm.org/route/v1/driving/${lng1},${lat1};${lng2},${lat2}?overview=false`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("OSRM error");
    const data = await resp.json();
    if (!data.routes || !data.routes.length) throw new Error("No route");
    return data.routes[0].distance / 1000; // км
  }

  /** Суммарная длина маршрута (массив точек в порядке обхода) */
  async function computeTotalDistance(orderedPoints) {
    let total = 0;
    for (let i = 0; i < orderedPoints.length - 1; i++) {
      const a = orderedPoints[i];
      const b = orderedPoints[i + 1];
      total += await getRoadDistance(a.lat, a.lng, b.lat, b.lng);
    }
    return total;
  }

  /** Отрисовка линии маршрута по массиву точек */
  function drawRoute(orderedPoints, color, weight = 4) {
    if (routeLayer) {
      map.removeLayer(routeLayer);
    }
    const latlngs = orderedPoints.map((p) => [p.lat, p.lng]);
    routeLayer = L.polyline(latlngs, { color, weight, opacity: 0.85 }).addTo(map);
    map.fitBounds(routeLayer.getBounds().pad(0.15));
  }

  /** Сброс маршрута */
  function clearRoute() {
    if (routeLayer) {
      map.removeLayer(routeLayer);
      routeLayer = null;
    }
    document.getElementById("total-distance").textContent = "";
  }

  /** Обновление надписи с длиной */
  function updateDistanceLabel(totalKm) {
    document.getElementById("total-distance").textContent =
      `${ui.totalDistanceLabel} ${totalKm.toFixed(1)} ${ui.kmUnit}`;
  }

  // ── 5. Хронологический маршрут (V1–V12) ─────────────
  async function buildChronologicalRoute() {
    const chrono = points
      .filter((p) => p.order !== null && p.order >= 1 && p.order <= 12)
      .sort((a, b) => a.order - b.order);

    if (chrono.length < 2) return;

    drawRoute(chrono, "#0b2545", 4); // тёмно-синий
    document.getElementById("total-distance").textContent = ui.loadingRoute;

    try {
      const total = await computeTotalDistance(chrono);
      updateDistanceLabel(total);
    } catch (err) {
      console.error(err);
      document.getElementById("total-distance").textContent = ui.routeError;
    }
  }

  // ── 6. «Оптимальный» маршрут: алгоритм ближайшего соседа ──
  // Тот же набор точек, что и в хронологическом (V1–V12)
  async function buildOptimalRoute() {
    const base = points
      .filter((p) => p.order !== null && p.order >= 1 && p.order <= 12)
      .sort((a, b) => a.order - b.order);

    if (base.length < 2) return;

    // Начинаем с первой хронологической точки (V1)
    const unvisited = [...base];
    const ordered = [unvisited.shift()];

    while (unvisited.length) {
      const last = ordered[ordered.length - 1];
      let bestIdx = 0;
      let bestDist = Infinity;

      for (let i = 0; i < unvisited.length; i++) {
        const d = haversine(last, unvisited[i]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      ordered.push(unvisited.splice(bestIdx, 1)[0]);
    }

    drawRoute(ordered, "#c9a227", 4); // золотой
    document.getElementById("total-distance").textContent = ui.loadingRoute;

    try {
      const total = await computeTotalDistance(ordered);
      updateDistanceLabel(total);
    } catch (err) {
      console.error(err);
      document.getElementById("total-distance").textContent = ui.routeError;
    }
  }

  /** Формула гаверсинуса (для выбора ближайшего соседа) */
  function haversine(a, b) {
    const R = 6371; // км
    const dLat = ((b.lat - a.lat) * Math.PI) / 180;
    const dLng = ((b.lng - a.lng) * Math.PI) / 180;
    const sinLat = Math.sin(dLat / 2);
    const sinLng = Math.sin(dLng / 2);
    const h =
      sinLat * sinLat +
      Math.cos((a.lat * Math.PI) / 180) *
        Math.cos((b.lat * Math.PI) / 180) *
        sinLng * sinLng;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // ── 7. Обработчики кнопок ──────────────────────────
  document
    .getElementById("btn-chronological")
    .addEventListener("click", buildChronologicalRoute);

  document
    .getElementById("btn-optimal")
    .addEventListener("click", buildOptimalRoute);

  document
    .getElementById("btn-clear")
    .addEventListener("click", clearRoute);

  // ── 8. Легенда (ненавязчивая) ──────────────────────
  const legend = L.control({ position: "bottomright" });
  legend.onAdd = function () {
    const div = L.DomUtil.create("div", "legend");
    div.style.background = "rgba(255,255,255,0.92)";
    div.style.padding = "8px 12px";
    div.style.borderRadius = "6px";
    div.style.fontSize = "0.8rem";
    div.style.lineHeight = "1.6";
    div.innerHTML = `
      <div><span style="display:inline-block;width:24px;height:4px;background:#0b2545;vertical-align:middle;margin-right:6px;"></span>${ui.legendChronological}</div>
      <div><span style="display:inline-block;width:24px;height:4px;background:#c9a227;vertical-align:middle;margin-right:6px;"></span>${ui.legendOptimal}</div>
    `;
    return div;
  };
  legend.addTo(map);
})();