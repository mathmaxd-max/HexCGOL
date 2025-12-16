/* Hex Life (vanilla, Canvas2D)
   - Finite hex board (side length 42), wrapped (toroidal)
   - Sparse simulation (live cells + neighbor frontier)
   - Pan/zoom (pinch + wheel) and Draw mode with 3-state brush
   - Download/Load compact binary: [ver, R, surviveMask, birthMask, bitset...]
*/
"use strict";

(function main() {
  // ===== Config =====
  const R = 41;                 // radius (side length = 42)
  const W = 2 * R + 1;
  const N = 3 * R * (R + 1) + 1;

  const BASE_HEX_PX = 18;
  const DEAD_COLOR = "#2b2f33";
  const ALIVE_COLOR = "#26c36a";
  const BORDER_COLOR = "#0b0c0d";

  const STORAGE_KEY = "hexlife.rules.v1";

  const DIRS = [
    [1, 0],
    [1, -1],
    [0, -1],
    [-1, 0],
    [-1, 1],
    [0, 1],
  ];

  // Toroidal lattice basis (axial q,r)
  const V1Q = 2 * R + 1, V1R = -R;
  const V2Q = R,        V2R =  R + 1;
  const DET = V1Q * V2R - V1R * V2Q; // == N

  // ===== DOM =====
  const canvas = document.getElementById("life");
  const surviveRow = document.getElementById("surviveRow");
  const birthRow = document.getElementById("birthRow");
  const drawModeEl = document.getElementById("drawMode");
  const brushBtn = document.getElementById("brushMode");
  const downloadBtn = document.getElementById("downloadBtn");
  const loadInput = document.getElementById("loadInput");
  const clearBtn = document.getElementById("clearBtn");
  const statsEl = document.getElementById("stats");
  const speedButtons = Array.from(document.querySelectorAll(".speed"));
  const controlPanel = document.getElementById("controlPanel");
  const panelToggle = document.getElementById("panelToggle");

  if (!canvas || !surviveRow || !birthRow || !drawModeEl || !brushBtn || !downloadBtn || !loadInput || !clearBtn || !statsEl || !controlPanel || !panelToggle) {
    // If IDs mismatch, fail loudly in console rather than silently.
    // This also prevents half-initialized event handlers.
    console.error("HexLife: missing required DOM elements.");
    return;
  }

  // ===== State =====
  let surviveMask = (1 << 2) | (1 << 3); // survive 2,3
  let birthMask = (1 << 3);             // birth 3
  birthMask &= ~1;                      // Birth(0) locked OFF

  let speed = 1;                        // steps/sec; 0 stop
  let generation = 0;

  let drawMode = false;
  const BRUSH = { TOGGLE: 0, ALIVE: 1, DEAD: 2 };
  let brushMode = BRUSH.TOGGLE;

  // Simulation: live set
  let live = new Set(); // Set<number> of ids

  // Precomputed board arrays
  const qById = new Int16Array(N);
  const rById = new Int16Array(N);
  const idByPacked = new Int16Array(W * W);
  idByPacked.fill(-1);
  const neighborIds = new Int16Array(N * 6);

  // Render/camera
  let dpr = 1;
  let cssW = 1, cssH = 1;

  let zoom = 1;
  let zoomMin = 0.6, zoomMax = 3.0;

  // Camera in world pixels (world scale uses BASE_HEX_PX at zoom=1)
  let camX = 0;
  let camY = 0;

  // View cache
  let viewDirty = true;
  let gridLayerDirty = true;

  let visibleCount = 0;
  const visIds = [];
  const visCxDev = [];
  const visCyDev = [];
  const hexCornersXDev = new Float32Array(6);
  const hexCornersYDev = new Float32Array(6);

  // Offscreen grid layer (dead background + borders)
  const gridLayer = document.createElement("canvas");
  const gctx = gridLayer.getContext("2d", { alpha: false });

  // Pointer/gesture
  const pointers = new Map(); // id -> {x,y}
  let isPanning = false;
  let panStart = { x: 0, y: 0, camX: 0, camY: 0 };
  let pinch = null; // { startDist, startZoom, worldAtMid }
  let lastPaintId = -1;

  // ===== Utilities =====
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function insideHex(q, r) {
    if (q < -R || q > R) return false;
    if (r < -R || r > R) return false;
    const s = q + r;
    return (s >= -R && s <= R);
  }

  function pack(q, r) {
    return (q + R) * W + (r + R);
  }

  // Toroidal wrap: map any axial integer (q,r) to canonical id in the hex domain.
  function wrapToId(q, r) {
    // estimated lattice coordinates
    const u0 = Math.round((V2R * q - V2Q * r) / DET);
    const v0 = Math.round((-V1R * q + V1Q * r) / DET);

    // neighborhood search (constant time; robust)
    for (let du = -2; du <= 2; du++) {
      const u = u0 + du;
      const uV1Q = u * V1Q;
      const uV1R = u * V1R;
      for (let dv = -2; dv <= 2; dv++) {
        const v = v0 + dv;
        const qq = q - uV1Q - v * V2Q;
        const rr = r - uV1R - v * V2R;
        if (!insideHex(qq, rr)) continue;
        return idByPacked[pack(qq, rr)];
      }
    }
    return 0;
  }

  function axialToWorld(q, r) {
    // pointy-top axial -> world
    const x = BASE_HEX_PX * Math.sqrt(3) * (q + r * 0.5);
    const y = BASE_HEX_PX * 1.5 * r;
    return [x, y];
  }

  function worldToAxial(x, y) {
    // inverse for pointy-top axial
    const q = ((Math.sqrt(3) / 3) * x - (1 / 3) * y) / BASE_HEX_PX;
    const r = ((2 / 3) * y) / BASE_HEX_PX;
    return [q, r];
  }

  function axialRound(qf, rf) {
    // cube rounding
    let x = qf;
    let z = rf;
    let y = -x - z;

    let rx = Math.round(x);
    let ry = Math.round(y);
    let rz = Math.round(z);

    const dx = Math.abs(rx - x);
    const dy = Math.abs(ry - y);
    const dz = Math.abs(rz - z);

    if (dx > dy && dx > dz) rx = -ry - rz;
    else if (dy > dz) ry = -rx - rz;
    else rz = -rx - ry;

    return [rx, rz]; // axial q,r
  }

  function screenToWorld(sx, sy) {
    const x = (sx - cssW * 0.5) / zoom + camX;
    const y = (sy - cssH * 0.5) / zoom + camY;
    return [x, y];
  }

  function screenToCellId(sx, sy) {
    const [wx, wy] = screenToWorld(sx, sy);
    const [qf, rf] = worldToAxial(wx, wy);
    const [q, r] = axialRound(qf, rf);
    return wrapToId(q, r);
  }

  // ===== Board init =====
  (function initBoard() {
    let id = 0;
    for (let r = -R; r <= R; r++) {
      for (let q = -R; q <= R; q++) {
        if (!insideHex(q, r)) continue;
        qById[id] = q;
        rById[id] = r;
        idByPacked[pack(q, r)] = id;
        id++;
      }
    }
    for (let i = 0; i < N; i++) {
      const q = qById[i];
      const r = rById[i];
      const base = i * 6;
      for (let d = 0; d < 6; d++) {
        neighborIds[base + d] = wrapToId(q + DIRS[d][0], r + DIRS[d][1]);
      }
    }
  })();

  // ===== Panel minimize =====
  panelToggle.addEventListener("click", () => {
    const collapsed = controlPanel.classList.toggle("collapsed");
    panelToggle.setAttribute("aria-expanded", String(!collapsed));
    panelToggle.setAttribute("aria-label", collapsed ? "Expand panel" : "Minimize panel");
  });

  // ===== Rules UI =====
  function persistRules() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ surviveMask, birthMask })); } catch {}
  }

  function loadRules() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (typeof parsed?.surviveMask === "number") surviveMask = parsed.surviveMask & 0x7f;
      if (typeof parsed?.birthMask === "number") birthMask = parsed.birthMask & 0x7f;
      birthMask &= ~1;
    } catch {}
  }

  function syncRuleUI() {
    surviveRow.querySelectorAll(".rule-btn").forEach((b) => {
      const n = Number(b.dataset.n);
      const on = (surviveMask & (1 << n)) !== 0;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });

    birthRow.querySelectorAll(".rule-btn").forEach((b) => {
      const n = Number(b.dataset.n);
      const on = (birthMask & (1 << n)) !== 0;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });

    updateStats();
  }

  function createRuleButtons(container, row, lockedZero) {
    for (let n = 0; n <= 6; n++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "rule-btn";
      btn.textContent = String(n);
      btn.dataset.row = row;
      btn.dataset.n = String(n);

      if (lockedZero && n === 0) {
        btn.disabled = true;
        btn.title = "Birth(0) is locked off (sparse simulation correctness).";
      }

      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.n);
        const bit = (1 << idx);

        if (row === "birth" && idx === 0) return;

        if (row === "survive") surviveMask ^= bit;
        else {
          birthMask ^= bit;
          birthMask &= ~1;
        }

        persistRules();
        syncRuleUI();
      });

      container.appendChild(btn);
    }
  }

  createRuleButtons(surviveRow, "survive", false);
  createRuleButtons(birthRow, "birth", true);
  loadRules();
  syncRuleUI();

  // ===== Draw controls =====
  drawModeEl.addEventListener("change", () => {
    drawMode = !!drawModeEl.checked;
    lastPaintId = -1;
  });

  brushBtn.addEventListener("click", () => {
    brushMode = (brushMode + 1) % 3;
    brushBtn.textContent =
      brushMode === BRUSH.TOGGLE ? "Brush: Toggle" :
      brushMode === BRUSH.ALIVE ? "Brush: Alive" :
      "Brush: Dead";
  });

  // ===== Speed controls =====
  function setSpeed(next) {
    speed = next;
    speedButtons.forEach((b) => b.classList.toggle("active", Number(b.dataset.speed) === speed));
  }
  speedButtons.forEach((b) => b.addEventListener("click", () => setSpeed(Number(b.dataset.speed))));
  setSpeed(1);

  // ===== Simulation =====
  function stepSimulation() {
    if (live.size === 0) {
      generation++;
      updateStats();
      return;
    }

    const neighborCounts = new Map(); // id -> count

    for (const id of live) {
      const base = id * 6;
      for (let d = 0; d < 6; d++) {
        const nid = neighborIds[base + d];
        neighborCounts.set(nid, (neighborCounts.get(nid) || 0) + 1);
      }
    }

    const next = new Set();

    for (const [id, cnt] of neighborCounts) {
      if (live.has(id)) {
        if ((surviveMask & (1 << cnt)) !== 0) next.add(id);
      } else {
        if ((birthMask & (1 << cnt)) !== 0) next.add(id);
      }
    }

    // live cells with 0 neighbors (not in neighborCounts)
    if ((surviveMask & 1) !== 0) {
      for (const id of live) {
        if (!neighborCounts.has(id)) next.add(id);
      }
    }

    live = next;
    generation++;
    updateStats();
  }

  // ===== Import/Export =====
  function exportBinary() {
    const version = 1;
    const bitBytes = Math.ceil(N / 8);
    const bytes = new Uint8Array(4 + bitBytes);

    bytes[0] = version;
    bytes[1] = R & 0xff;
    bytes[2] = surviveMask & 0x7f;
    bytes[3] = (birthMask & 0x7f) & ~1;

    for (const id of live) {
      const byteIndex = 4 + (id >> 3);
      bytes[byteIndex] |= (1 << (id & 7));
    }

    return bytes;
  }

  function downloadBinary() {
    const bytes = exportBinary();
    const blob = new Blob([bytes], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = `hexlife_r${R}_gen${generation}.lifehex`;
    document.body.appendChild(a);
    a.click();
    a.remove();

    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function loadBinaryFromFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const bytes = new Uint8Array(reader.result);

        if (bytes.length < 4) throw new Error("File too small.");
        if (bytes[0] !== 1) throw new Error("Unsupported version.");
        if (bytes[1] !== (R & 0xff)) throw new Error(`Radius mismatch (file: ${bytes[1]}, app: ${R}).`);

        surviveMask = bytes[2] & 0x7f;
        birthMask = (bytes[3] & 0x7f) & ~1;

        const bitBytes = Math.ceil(N / 8);
        if (bytes.length < 4 + bitBytes) throw new Error("Corrupt file.");

        const next = new Set();
        for (let id = 0; id < N; id++) {
          const b = bytes[4 + (id >> 3)];
          if ((b >> (id & 7)) & 1) next.add(id);
        }

        live = next;
        generation = 0;
        persistRules();
        syncRuleUI();
      } catch (e) {
        console.error(e);
        alert(`Load failed: ${e?.message || e}`);
      }
    };
    reader.readAsArrayBuffer(file);
  }

  downloadBtn.addEventListener("click", downloadBinary);
  loadInput.addEventListener("change", () => {
    const file = loadInput.files?.[0];
    if (!file) return;
    loadBinaryFromFile(file);
    loadInput.value = "";
  });
  clearBtn.addEventListener("click", () => {
    live.clear();
    generation = 0;
    updateStats();
  });

  // ===== Stats =====
  function updateStats() {
    statsEl.textContent =
      `Cells: ${N.toLocaleString()} (side length 42)\n` +
      `Population: ${live.size.toLocaleString()}\n` +
      `Generation: ${generation.toLocaleString()}\n` +
      `Speed: ${speed === 0 ? "stopped" : `${speed} step/s`}`;
  }

  // ===== Rendering (device-pixel consistent) =====
  function computeZoomLimits() {
    const minDim = Math.min(cssW, cssH);
    const minHexPx = clamp(minDim / 40, 9, 14);
    const maxHexPx = clamp(minDim / 9, 36, 72);

    zoomMin = minHexPx / BASE_HEX_PX;
    zoomMax = maxHexPx / BASE_HEX_PX;
    zoom = clamp(zoom, zoomMin, zoomMax);
  }

  function updateHexCornersDev() {
    const s = BASE_HEX_PX * zoom * dpr;
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 180) * (60 * i - 30); // pointy-top
      hexCornersXDev[i] = s * Math.cos(a);
      hexCornersYDev[i] = s * Math.sin(a);
    }
  }

  function resize() {
    dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    cssW = Math.max(1, Math.floor(window.innerWidth));
    cssH = Math.max(1, Math.floor(window.innerHeight));

    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);

    gridLayer.width = canvas.width;
    gridLayer.height = canvas.height;

    computeZoomLimits();
    updateHexCornersDev();

    viewDirty = true;
    gridLayerDirty = true;
  }

  window.addEventListener("resize", resize, { passive: true });
  resize();

  function rebuildViewCache() {
    visIds.length = 0;
    visCxDev.length = 0;
    visCyDev.length = 0;

    // World corners -> axial ranges
    const corners = [
      screenToWorld(0, 0),
      screenToWorld(cssW, 0),
      screenToWorld(0, cssH),
      screenToWorld(cssW, cssH),
    ];

    let minQ = Infinity, maxQ = -Infinity;
    let minRr = Infinity, maxRr = -Infinity;

    for (const [wx, wy] of corners) {
      const [qf, rf] = worldToAxial(wx, wy);
      minQ = Math.min(minQ, qf);
      maxQ = Math.max(maxQ, qf);
      minRr = Math.min(minRr, rf);
      maxRr = Math.max(maxRr, rf);
    }

    const margin = 3;
    const q0 = Math.floor(minQ) - margin;
    const q1 = Math.ceil(maxQ) + margin;
    const r0 = Math.floor(minRr) - margin;
    const r1 = Math.ceil(maxRr) + margin;

    const padCss = BASE_HEX_PX * zoom * 2.2;

    for (let r = r0; r <= r1; r++) {
      for (let q = q0; q <= q1; q++) {
        const [wx, wy] = axialToWorld(q, r);

        // css pixel screen position
        const sx = (wx - camX) * zoom + cssW * 0.5;
        const sy = (wy - camY) * zoom + cssH * 0.5;

        if (sx < -padCss || sx > cssW + padCss || sy < -padCss || sy > cssH + padCss) continue;

        const id = wrapToId(q, r);
        visIds.push(id);
        visCxDev.push(sx * dpr);
        visCyDev.push(sy * dpr);
      }
    }

    visibleCount = visIds.length;
  }

  function borderWidthDev() {
    // readable while zooming out; stable in device pixels
    return clamp((1 / zoom) * dpr, 1.1, 2.4);
  }

  function redrawGridLayer() {
    gridLayerDirty = false;

    gctx.setTransform(1, 0, 0, 1, 0, 0);
    gctx.fillStyle = DEAD_COLOR;
    gctx.fillRect(0, 0, gridLayer.width, gridLayer.height);

    gctx.lineWidth = borderWidthDev();
    gctx.strokeStyle = BORDER_COLOR;
    gctx.lineJoin = "round";

    gctx.beginPath();
    for (let i = 0; i < visibleCount; i++) {
      const cx = visCxDev[i];
      const cy = visCyDev[i];

      gctx.moveTo(cx + hexCornersXDev[0], cy + hexCornersYDev[0]);
      for (let k = 1; k < 6; k++) gctx.lineTo(cx + hexCornersXDev[k], cy + hexCornersYDev[k]);
      gctx.closePath();
    }
    gctx.stroke();
  }

  function addHexPath(ctx, cx, cy) {
    ctx.moveTo(cx + hexCornersXDev[0], cy + hexCornersYDev[0]);
    for (let k = 1; k < 6; k++) ctx.lineTo(cx + hexCornersXDev[k], cy + hexCornersYDev[k]);
    ctx.closePath();
  }

  const ctx = canvas.getContext("2d", { alpha: false });

  function render() {
    if (viewDirty) {
      viewDirty = false;
      rebuildViewCache();
      updateHexCornersDev();
      gridLayerDirty = true;
    }
    if (gridLayerDirty) {
      redrawGridLayer();
    }

    // Ensure zoom is always valid
    if (isNaN(zoom) || zoom <= 0) {
      zoom = 1;
      viewDirty = true;
      gridLayerDirty = true;
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(gridLayer, 0, 0);

    if (live.size === 0) return;

    // Alive fill
    ctx.fillStyle = ALIVE_COLOR;
    ctx.beginPath();
    for (let i = 0; i < visibleCount; i++) {
      const id = visIds[i];
      if (!live.has(id)) continue;
      addHexPath(ctx, visCxDev[i], visCyDev[i]);
    }
    ctx.fill();

    // Alive boundaries (requested)
    ctx.lineWidth = borderWidthDev();
    ctx.strokeStyle = BORDER_COLOR;
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (let i = 0; i < visibleCount; i++) {
      const id = visIds[i];
      if (!live.has(id)) continue;
      addHexPath(ctx, visCxDev[i], visCyDev[i]);
    }
    ctx.stroke();
  }

  // ===== Interaction =====
  function applyBrush(id) {
    if (brushMode === BRUSH.TOGGLE) {
      if (live.has(id)) live.delete(id);
      else live.add(id);
      return;
    }
    if (brushMode === BRUSH.ALIVE) live.add(id);
    else live.delete(id);
  }

  function onPointerDown(e) {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (drawMode) {
      const id = screenToCellId(e.clientX, e.clientY);
      applyBrush(id);
      lastPaintId = id;
      updateStats();
      return;
    }

    if (pointers.size === 1) {
      isPanning = true;
      panStart = { x: e.clientX, y: e.clientY, camX, camY };
    } else if (pointers.size === 2) {
      const pts = Array.from(pointers.values());
      const dx = pts[0].x - pts[1].x;
      const dy = pts[0].y - pts[1].y;
      const dist = Math.hypot(dx, dy);
      const midX = (pts[0].x + pts[1].x) * 0.5;
      const midY = (pts[0].y + pts[1].y) * 0.5;

      pinch = {
        startDist: dist,
        startZoom: zoom,
        worldAtMid: screenToWorld(midX, midY),
      };
      isPanning = false;
    }
  }

  function onPointerMove(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (drawMode) {
      const id = screenToCellId(e.clientX, e.clientY);
      if (id !== lastPaintId) {
        applyBrush(id);
        lastPaintId = id;
        updateStats();
      }
      return;
    }

    if (pinch && pointers.size === 2) {
      const pts = Array.from(pointers.values());
      const dx = pts[0].x - pts[1].x;
      const dy = pts[0].y - pts[1].y;
      const dist = Math.hypot(dx, dy);

      const midX = (pts[0].x + pts[1].x) * 0.5;
      const midY = (pts[0].y + pts[1].y) * 0.5;

      const factor = dist / Math.max(1, pinch.startDist);
      const nextZoom = clamp(pinch.startZoom * factor, zoomMin, zoomMax);

      const [wx0, wy0] = pinch.worldAtMid;
      zoom = nextZoom;

      const [wx1, wy1] = screenToWorld(midX, midY);
      camX += (wx0 - wx1);
      camY += (wy0 - wy1);

      viewDirty = true;
      return;
    }

    if (isPanning && pointers.size === 1) {
      const dx = e.clientX - panStart.x;
      const dy = e.clientY - panStart.y;

      camX = panStart.camX - dx / zoom;
      camY = panStart.camY - dy / zoom;

      viewDirty = true;
    }
  }

  function onPointerUp(e) {
    pointers.delete(e.pointerId);
    lastPaintId = -1;

    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0) isPanning = false;
  }

  canvas.addEventListener("pointerdown", onPointerDown, { passive: true });
  canvas.addEventListener("pointermove", onPointerMove, { passive: true });
  canvas.addEventListener("pointerup", onPointerUp, { passive: true });
  canvas.addEventListener("pointercancel", onPointerUp, { passive: true });

  // Wheel zoom
  canvas.addEventListener("wheel", (e) => {
    if (drawMode) return;
    e.preventDefault();

    // const factor = (e.deltaY > 0) ? 0.92 : 1.08;
    const factor = (e.deltaY > 0) ? 0.92 : 1.04;
    zoom = clamp(zoom * factor, zoomMin, zoomMax);

    viewDirty = true;
    gridLayerDirty = true;
  }, { passive: false });

  // ===== Main loop =====
  let lastTs = performance.now();
  let acc = 0;

  function frame(ts) {
    const dt = ts - lastTs;
    lastTs = ts;

    if (speed > 0) {
      acc += dt;
      const stepMs = 1000 / speed;
      const maxSteps = 48;
      let steps = 0;

      while (acc >= stepMs && steps < maxSteps) {
        stepSimulation();
        acc -= stepMs;
        steps++;
      }
      if (steps === maxSteps) acc = 0;
    }

    render();
    requestAnimationFrame(frame);
  }

  updateStats();
  requestAnimationFrame(frame);
})();
