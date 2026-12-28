/* KAT ART - shared studio logic */
(() => {
  'use strict';

  // ---------- Utilities ----------
  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const uid = () => Math.random().toString(36).slice(2, 9);
  const isTypingTarget = (el) => {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
  };

  function hexToRgba(hex, alpha = 1) {
    const h = hex.replace('#', '');
    const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
    const n = parseInt(full, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: alpha };
  }
  function rgbaToHex(r,g,b) {
    return '#' + [r,g,b].map(v => v.toString(16).padStart(2,'0')).join('');
  }
  function colorsMatch(data, i, r,g,b,a, tol=0) {
    return Math.abs(data[i]-r) <= tol && Math.abs(data[i+1]-g) <= tol && Math.abs(data[i+2]-b) <= tol && Math.abs(data[i+3]-a) <= tol;
  }

  function downloadBlob(blob, filename) {
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function downloadDataURL(dataUrl, filename) {
    const a = document.createElement('a');
    a.href = dataUrl; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
  }

  // ---------- App state ----------
  const MODE = document.body.dataset.mode || 'home'; // home | art | animation
  const state = {
    mode: MODE,
    tool: 'brush',
    brushSize: 10,
    brushOpacity: 1,
    color: '#ff6b6b',
    textFont: 'handwriting',
    textSize: 36,
    textEditor: null,
    textEditingPos: null,
    selection: null, // {x,y,w,h}
    clipboard: null, // {canvas, w, h}
    selectionDrag: null, // {mode,dir,startPos,origSel,pushed}
    selectionHandles: [],
    zoom: 1,
    pan: { x: 0, y: 0 },
    isPanning: false,
    panPointerStart: null,
    spaceDown: false,
    drawing: false,
    shapeStart: null,
    shapeSnapshot: null,
    activeLayerId: null,
    frames: [],
    currentFrame: 0,
    undoStack: [],
    redoStack: [],
    undoBytes: 0,
    redoBytes: 0,
    onion: true,
    playing: false,
    playTimer: null,
    fps: 8,
    width: 512,
    height: 512,
  };

  // ---------- Sizing (shared with home) ----------
  const KAT_SIZE_KEY = 'katart_canvas_size';
  function readSavedSize() {
    try {
      const raw = localStorage.getItem(KAT_SIZE_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (s && s.w && s.h) return { w: clamp(+s.w||512, 32, 4096), h: clamp(+s.h||512, 32, 4096) };
    } catch {}
    return null;
  }
  function saveSize(w,h) {
    localStorage.setItem(KAT_SIZE_KEY, JSON.stringify({ w, h }));
  }
  function getRequestedSize() {
    const params = new URLSearchParams(location.search);
    const wp = parseInt(params.get('w'), 10);
    const hp = parseInt(params.get('h'), 10);
    if (wp && hp) return { w: clamp(wp,32,4096), h: clamp(hp,32,4096) };
    const saved = readSavedSize();
    if (saved) return saved;
    return { w: 512, h: 512 };
  }

  // ---------- Home page ----------
  function initHome() {
    const size = readSavedSize() || { w: 512, h: 512 };
    function go(mode) {
      const w = size.w, h = size.h;
      saveSize(w,h);
      const base = location.pathname.replace(/\/(home|about)\/?$/i, '/').replace(/\/index\.html$/i, '/');
      location.href = `${base}${mode}/?w=${w}&h=${h}`;
    }
    $('goArt')?.addEventListener('click', (e) => { e.preventDefault(); go('art'); });
    $('goAnim')?.addEventListener('click', (e) => { e.preventDefault(); go('animation'); });
    document.querySelectorAll('[data-go]').forEach(el => {
      el.addEventListener('click', (e) => { e.preventDefault(); go(el.dataset.go); });
    });
  }

  // ---------- Theme (all pages) ----------
  const THEME_KEY = 'katart_theme';
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const btn = document.getElementById('themeToggle');
    if (btn) btn.textContent = theme === 'light' ? 'Dark' : 'Light';
    document.querySelectorAll('[data-light][data-dark]').forEach(img => {
      img.src = theme === 'dark' ? img.dataset.dark : img.dataset.light;
    });
  }
  function initTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    const theme = saved === 'light' ? 'light' : 'dark';
    applyTheme(theme);
    const btn = document.getElementById('themeToggle');
    if (btn) btn.addEventListener('click', () => {
      const next = (document.documentElement.getAttribute('data-theme') === 'light') ? 'dark' : 'light';
      localStorage.setItem(THEME_KEY, next);
      applyTheme(next);
    });
  }
  initTheme();

  if (MODE !== 'art' && MODE !== 'animation') { initHome(); return; }

  // ---------- Studio (art / animation) ----------
  const canvasArea = $('canvasViewport');
  const stage = $('canvasStage');
  const overlay = $('overlayCanvas');
  const octx = overlay.getContext('2d');
  const onionCanvas = $('onionCanvas');
  const onionCtx = onionCanvas.getContext('2d');
  const layerListEl = $('layersList');

  function makeLayerCanvas() {
    const c = document.createElement('canvas');
    c.width = state.width; c.height = state.height;
    c.className = 'layer-canvas';
    return c;
  }
  function createLayer(name, fromCanvas) {
    const c = fromCanvas || makeLayerCanvas();
    if (!fromCanvas) { c.width = state.width; c.height = state.height; }
    return { id: uid(), name, visible: true, opacity: 1, canvas: c, ctx: c.getContext('2d', { willReadFrequently: true }) };
  }

  function currentFrameObj() { return state.frames[state.currentFrame]; }
  function layers() { return currentFrameObj().layers; }
  function activeLayer() { return layers().find(l => l.id === state.activeLayerId) || layers()[layers().length-1]; }
  function setActiveLayer(id) { state.activeLayerId = id; renderLayersPanel(); syncLayerOpacityControl(); }

  function newFrameFromBlank() {
    const bg = createLayer('Background');
    // keep transparent; background is the checkerboard. (white fill optional via tool)
    const l1 = createLayer('Layer 1');
    return { id: uid(), layers: [bg, l1] };
  }

  function cloneFrame(frame) {
    return {
      id: uid(),
      layers: frame.layers.map(l => {
        const c = makeLayerCanvas();
        c.width = state.width; c.height = state.height;
        c.getContext('2d').drawImage(l.canvas, 0, 0);
        return { id: uid(), name: l.name, visible: l.visible, opacity: l.opacity, canvas: c, ctx: c.getContext('2d', { willReadFrequently: true }) };
      })
    };
  }

  // Fast in-memory snapshots (no PNG encode/decode) keep drawing responsive.
  function snapshotFrame(frame) {
    return {
      layers: frame.layers.map(l => ({
        id: l.id, name: l.name, visible: l.visible, opacity: l.opacity,
        data: l.ctx.getImageData(0, 0, l.canvas.width, l.canvas.height)
      }))
    };
  }
  function snapshotState() {
    const frames = state.frames.map(snapshotFrame);
    let bytes = 0;
    for (const f of frames) for (const l of f.layers) bytes += l.data.data.byteLength;
    return {
      width: state.width, height: state.height,
      currentFrame: state.currentFrame,
      activeLayerId: state.activeLayerId,
      bytes, frames
    };
  }

  function restoreSnapshot(snap) {
    state.width = snap.width; state.height = snap.height;
    setCanvasSizeDOM();
    const frames = snap.frames.map(f => ({
      id: uid(),
      layers: f.layers.map(l => {
        const layer = createLayer(l.name);
        layer.id = l.id; layer.visible = l.visible; layer.opacity = l.opacity;
        layer.canvas.width = l.data.width; layer.canvas.height = l.data.height;
        layer.ctx.putImageData(l.data, 0, 0);
        return layer;
      })
    }));
    state.frames = frames;
    state.currentFrame = clamp(snap.currentFrame, 0, state.frames.length - 1);
    const ids = new Set(layers().map(l => l.id));
    state.activeLayerId = ids.has(snap.activeLayerId) ? snap.activeLayerId : layers()[layers().length - 1].id;
    state.selection = null;
    rebuildStage();
    renderAll();
    updateSelectionUI();
  }

  function pushUndo() {
    const snap = snapshotState();
    state.undoStack.push(snap);
    state.undoBytes += snap.bytes;
    while (state.undoStack.length > 40 || (state.undoStack.length > 1 && state.undoBytes > 120 * 1024 * 1024)) {
      const old = state.undoStack.shift();
      state.undoBytes -= old.bytes;
    }
    state.redoStack.forEach(r => { state.redoBytes -= r.bytes; });
    state.redoStack = [];
    state.redoBytes = 0;
    syncHistoryButtons();
  }
  function undo() {
    if (state.playing || state.undoStack.length === 0) return;
    const snap = state.undoStack.pop();
    state.undoBytes -= snap.bytes;
    const cur = snapshotState();
    state.redoStack.push(cur);
    state.redoBytes += cur.bytes;
    restoreSnapshot(snap);
    syncHistoryButtons();
  }
  function redo() {
    if (state.playing || state.redoStack.length === 0) return;
    const snap = state.redoStack.pop();
    state.redoBytes -= snap.bytes;
    const cur = snapshotState();
    state.undoStack.push(cur);
    state.undoBytes += cur.bytes;
    restoreSnapshot(snap);
    syncHistoryButtons();
  }
  function syncHistoryButtons() {
    const u = state.undoStack.length === 0, r = state.redoStack.length === 0;
    ['undoBtn', 'quickUndoBtn'].forEach(id => { const el = $(id); if (el) el.disabled = u; });
    ['redoBtn', 'quickRedoBtn'].forEach(id => { const el = $(id); if (el) el.disabled = r; });
  }
  // ---------- DOM / stage ----------
  function setCanvasSizeDOM() {
    stage.style.width = state.width + 'px';
    stage.style.height = state.height + 'px';
    overlay.width = state.width; overlay.height = state.height;
    onionCanvas.width = state.width; onionCanvas.height = state.height;
    stage.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px) scale(${state.zoom})`;
    const meta = $('canvasMeta');
    if (meta) meta.textContent = `${state.width} × ${state.height} px  •  ${Math.round(state.zoom*100)}%`;
    const sw = $('sizeW'), sh = $('sizeH');
    if (sw && document.activeElement !== sw) sw.value = state.width;
    if (sh && document.activeElement !== sh) sh.value = state.height;
  }

  function rebuildStage() {
    // remove existing layer canvases
    stage.querySelectorAll('.layer-canvas').forEach(n => n.remove());
    // add in order
    for (const layer of layers()) {
      layer.canvas.classList.add('layer-canvas');
      layer.canvas.style.width = state.width + 'px';
      layer.canvas.style.height = state.height + 'px';
      stage.insertBefore(layer.canvas, overlay);
    }
    syncLayerVisibility();
  }

  function syncLayerVisibility() {
    for (const layer of layers()) {
      layer.canvas.style.display = layer.visible ? 'block' : 'none';
      layer.canvas.style.opacity = layer.opacity;
    }
  }

  function renderLayersPanel() {
    layerListEl.innerHTML = '';
    // show top-most first
    const arr = layers();
    for (let i = arr.length - 1; i >= 0; i--) {
      const layer = arr[i];
      const item = document.createElement('div');
      item.className = 'layer-item' + (layer.id === state.activeLayerId ? ' active' : '');
      item.dataset.id = layer.id;

      const vis = document.createElement('button');
      vis.className = 'layer-vis' + (layer.visible ? '' : ' off');
      vis.title = layer.visible ? 'Hide layer' : 'Show layer';
      vis.textContent = layer.visible ? '👁' : '✕';
      vis.addEventListener('click', (e) => { e.stopPropagation(); layer.visible = !layer.visible; syncLayerVisibility(); renderLayersPanel(); });

      const name = document.createElement('div');
      name.className = 'layer-name';
      name.textContent = layer.name;
      name.title = 'Double-click to rename';
      name.addEventListener('dblclick', (e) => { e.stopPropagation(); startRenameLayer(layer.id, name); });

      const mini = document.createElement('div');
      mini.className = 'layer-mini';
      mini.textContent = Math.round(layer.opacity * 100) + '%';

      item.appendChild(vis);
      item.appendChild(name);
      item.appendChild(mini);
      item.addEventListener('click', () => setActiveLayer(layer.id));
      layerListEl.appendChild(item);
    }
  }

  function startRenameLayer(id, nameEl) {
    const layer = layers().find(l => l.id === id);
    if (!layer) return;
    const input = document.createElement('input');
    input.className = 'layer-name-input';
    input.value = layer.name;
    nameEl.replaceWith(input);
    input.focus(); input.select();
    const commit = () => { layer.name = input.value.trim() || layer.name; renderLayersPanel(); };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { input.blur(); }
      if (e.key === 'Escape') { renderLayersPanel(); }
      e.stopPropagation();
    });
  }

  function syncLayerOpacityControl() {
    const r = $('layerOpacity');
    const v = $('layerOpacityVal');
    const l = activeLayer();
    if (r) r.value = Math.round(l.opacity * 100);
    if (v) v.textContent = Math.round(l.opacity * 100) + '%';
  }

  // ---------- Drawing ----------
  function getPos(e) {
    const rect = overlay.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: (clientX - rect.left) * (overlay.width / rect.width),
      y: (clientY - rect.top) * (overlay.height / rect.height)
    };
  }

  const FONT_STACKS = {
    handwriting: '"Caveat", "Segoe Script", "Segoe Print", "Bradley Hand", "Comic Sans MS", cursive',
    sans: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    serif: 'Georgia, "Times New Roman", serif',
    mono: 'Consolas, "Courier New", monospace'
  };
  function currentFontStack() { return FONT_STACKS[state.textFont] || FONT_STACKS.handwriting; }

  function setTool(t) {
    if (state.textEditor && t !== 'text') commitTextEditor();
    state.tool = t;
    document.querySelectorAll('[data-tool]').forEach(btn => btn.classList.toggle('active', btn.dataset.tool === t));
    const vp = $('canvasViewport');
    if (vp) vp.classList.toggle('pannable', t === 'pan' || state.spaceDown);
    const ts = $('textSettings');
    if (ts) ts.hidden = (t !== 'text');
    overlay.style.cursor = (t === 'pan' || state.spaceDown) ? 'grab'
      : (t === 'eyedropper' ? 'copy' : (t === 'text' ? 'text' : 'crosshair'));
    if (t === 'text') {
      openTextEditor(state.textEditingPos || { x: Math.round(state.width / 2), y: Math.round(state.height / 2) });
    } else {
      closeTextBar();
    }
  }

  function setBrushSize(v) {
    state.brushSize = clamp(parseInt(v,10)||1, 1, 200);
    $('brushSize').value = state.brushSize;
    $('brushSizeVal').textContent = state.brushSize + ' px';
  }
  function setBrushOpacity(v) {
    state.brushOpacity = clamp(parseInt(v,10)||100, 1, 100) / 100;
    $('brushOpacity').value = Math.round(state.brushOpacity * 100);
    $('brushOpacityVal').textContent = Math.round(state.brushOpacity * 100) + '%';
  }
  function setColor(hex) {
    state.color = hex;
    const p = $('colorPicker'); if (p) p.value = hex;
    if (state.textEditor) drawTextPreview();
  }

  function drawDot(ctx, x, y) {
    ctx.save();
    ctx.globalAlpha = state.brushOpacity;
    ctx.fillStyle = state.tool === 'eraser' ? '#000000' : state.color;
    ctx.globalCompositeOperation = state.tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.beginPath();
    ctx.arc(x, y, state.brushSize / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  function drawLine(ctx, x0,y0,x1,y1) {
    ctx.save();
    ctx.globalAlpha = state.brushOpacity;
    ctx.strokeStyle = state.tool === 'eraser' ? '#000000' : state.color;
    ctx.lineWidth = state.brushSize;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = state.tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.beginPath(); ctx.moveTo(x0,y0); ctx.lineTo(x1,y1); ctx.stroke();
    ctx.restore();
  }

  function floodFill(layer, startX, startY, fillHex) {
    const w = state.width, h = state.height;
    const ctx = layer.ctx;
    const img = ctx.getImageData(0,0,w,h);
    const data = img.data;
    const x0 = Math.floor(startX), y0 = Math.floor(startY);
    if (x0 < 0 || y0 < 0 || x0 >= w || y0 >= h) return;
    const i0 = (y0 * w + x0) * 4;
    const sr = data[i0], sg = data[i0+1], sb = data[i0+2], sa = data[i0+3];
    const fill = hexToRgba(fillHex, Math.round(state.brushOpacity * 255));
    const fr = fill.r, fg = fill.g, fb = fill.b, fa = fill.a;
    // if target is same as fill (including alpha), bail
    if (sr===fr && sg===fg && sb===fb && sa===fa) return;
    const stack = [[x0,y0]];
    const seen = new Uint8Array(w*h);
    const tol = 18;
    while (stack.length) {
      const [x,y] = stack.pop();
      if (x<0||y<0||x>=w||y>=h) continue;
      const p = y*w + x;
      if (seen[p]) continue;
      const i = p*4;
      if (Math.abs(data[i]-sr)<=tol && Math.abs(data[i+1]-sg)<=tol && Math.abs(data[i+2]-sb)<=tol && Math.abs(data[i+3]-sa)<=tol) {
        seen[p] = 1;
        data[i]=fr; data[i+1]=fg; data[i+2]=fb; data[i+3]=fa;
        stack.push([x+1,y],[x-1,y],[x,y+1],[x,y-1]);
      }
    }
    ctx.putImageData(img,0,0);
  }

  function pickColorAt(x,y) {
    // composite visible layers to sample
    const tmp = document.createElement('canvas');
    tmp.width = state.width; tmp.height = state.height;
    const t = tmp.getContext('2d');
    // white base for eyedropper? better sample transparency as white-ish; but include checker perception not possible.
    // We'll composite over white so user gets a usable color.
    t.fillStyle = '#ffffff'; t.fillRect(0,0,state.width,state.height);
    for (const l of layers()) {
      if (!l.visible) continue;
      t.globalAlpha = l.opacity;
      t.drawImage(l.canvas, 0, 0);
    }
    t.globalAlpha = 1;
    const d = t.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
    return rgbaToHex(d[0],d[1],d[2]);
  }

  function clearOverlay() { octx.clearRect(0,0,overlay.width, overlay.height); drawSelectionOverlay(); }
  function shapeGeom(start, end, shiftKey) {
    let x0 = start.x, y0 = start.y, x1 = end.x, y1 = end.y;
    let w = x1-x0, h = y1-y0;
    if (shiftKey) {
      const s = Math.max(Math.abs(w), Math.abs(h));
      w = Math.sign(w||1) * s; h = Math.sign(h||1) * s;
      x1 = x0 + w; y1 = y0 + h;
    }
    return {x0,y0,x1,y1,w,h};
  }
  function drawSelectionOverlay() {
    if (!state.selection) return;
    const s = state.selection;
    octx.save();
    octx.setLineDash([6,4]);
    octx.strokeStyle = '#54a0ff';
    octx.lineWidth = 1.5;
    octx.strokeRect(s.x + 0.5, s.y + 0.5, s.w, s.h);
    octx.restore();
  }
  function compositeRect(x, y, w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const cx = c.getContext('2d');
    for (const l of layers()) {
      if (!l.visible) continue;
      cx.save();
      cx.globalAlpha = l.opacity;
      cx.drawImage(l.canvas, x, y, w, h, 0, 0, w, h);
      cx.restore();
    }
    return c;
  }

  function copySelection() {
    const s = state.selection;
    if (!s) { showToast('Select an area first'); return; }
    const c = compositeRect(s.x, s.y, s.w, s.h);
    state.clipboard = { canvas: c, w: s.w, h: s.h };
    updateSelectionUI();
    showToast('Copied');
  }

  function pasteSelection() {
    const clip = state.clipboard;
    const layer = activeLayer();
    if (!clip || !layer) { showToast('Nothing to paste'); return; }
    const s = state.selection;
    let x = s ? Math.min(s.x + 20, state.width - clip.w) : Math.round((state.width - clip.w) / 2);
    let y = s ? Math.min(s.y + 20, state.height - clip.h) : Math.round((state.height - clip.h) / 2);
    x = clamp(Math.round(x), 0, Math.max(0, state.width - clip.w));
    y = clamp(Math.round(y), 0, Math.max(0, state.height - clip.h));
    pushUndo();
    layer.ctx.drawImage(clip.canvas, x, y);
    state.selection = { x, y, w: clip.w, h: clip.h };
    updateSelectionUI();
    scheduleFrameThumbs();
    showToast('Pasted');
  }

  function deleteSelection() {
    const s = state.selection;
    const layer = activeLayer();
    if (!s || !layer) return;
    pushUndo();
    layer.ctx.clearRect(s.x, s.y, s.w, s.h);
    scheduleFrameThumbs(); syncHistoryButtons();
    showToast('Deleted selection');
  }

  function exitSelection() {
    state.selection = null;
    state.selectionDrag = null;
    updateSelectionUI();
  }

  function initSelectionUI() {
    // floating bar (Copy / Paste / Exit)
    const bar = $('selectionBar');
    if (bar) {
      on('selCopyBtn', 'click', copySelection);
      on('selPasteBtn', 'click', pasteSelection);
      on('selExitBtn', 'click', exitSelection);
      bar.addEventListener('pointerdown', e => e.stopPropagation());
    }
    // resize handles
    state.selectionHandles = ['nw','ne','sw','se'].map(dir => {
      const h = document.createElement('div');
      h.className = 'sel-handle ' + dir;
      h.dataset.dir = dir;
      h.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        if (!state.selection) return;
        state.selectionDrag = {
          mode: 'resize', dir,
          startPos: getPos(e),
          origSel: { ...state.selection },
          srcCanvas: compositeRect(state.selection.x, state.selection.y, state.selection.w, state.selection.h),
          pushed: false
        };
        try { h.setPointerCapture?.(e.pointerId); } catch (_) {}
      });
      stage.appendChild(h);
      return h;
    });
    updateSelectionUI();
  }

  function updateSelectionUI() {
    clearOverlay();
    const s = state.selection;
    const z = state.zoom || 1;
    const bar = $('selectionBar');
    if (bar) {
      bar.hidden = !s;
      if (s) {
        const bw = bar.offsetWidth / z;
        const bh = bar.offsetHeight / z;
        const above = s.y >= bh + 10 / z;
        bar.style.left = clamp(s.x, 0, Math.max(0, state.width - bw)) + 'px';
        bar.style.top = (above ? s.y - bh - 8 / z : Math.min(s.y + s.h + 8 / z, state.height - bh)) + 'px';
        bar.style.transform = `scale(${1 / z})`;
      }
    }
    const hs = 14 / z;
    state.selectionHandles.forEach(h => {
      h.hidden = !s;
      if (!s) return;
      const left = h.classList.contains('nw') || h.classList.contains('sw') ? s.x : s.x + s.w;
      const top = h.classList.contains('nw') || h.classList.contains('ne') ? s.y : s.y + s.h;
      h.style.width = hs + 'px';
      h.style.height = hs + 'px';
      h.style.borderWidth = (2 / z) + 'px';
      h.style.left = (left - hs / 2) + 'px';
      h.style.top = (top - hs / 2) + 'px';
    });
    const pasteBtn = $('selPasteBtn');
    if (pasteBtn) pasteBtn.disabled = !state.clipboard;
    const info = $('selectionInfo');
    if (info) info.textContent = s ? `Selection: ${s.w}×${s.h}` : 'No selection';
    const btn = $('dupSelectionBtn');
    if (btn) btn.disabled = !s;
  }
  function drawShapePreview(start, end, shiftKey) {
    clearOverlay();
    const {x0,y0,x1,y1,w,h} = shapeGeom(start,end,shiftKey);
    octx.save();
    octx.globalAlpha = state.brushOpacity;
    octx.strokeStyle = state.color;
    octx.lineWidth = state.brushSize;
    octx.lineCap = 'round';
    octx.lineJoin = 'round';
    if (state.tool === 'line') {
      octx.beginPath(); octx.moveTo(x0,y0); octx.lineTo(x1,y1); octx.stroke();
    } else if (state.tool === 'rect') {
      octx.strokeRect(x0, y0, w, h);
    } else if (state.tool === 'circle') {
      const cx = x0 + w/2, cy = y0 + h/2;
      octx.beginPath(); octx.ellipse(cx, cy, Math.abs(w/2), Math.abs(h/2), 0, 0, Math.PI*2); octx.stroke();
    } else if (state.tool === 'select') {
      octx.setLineDash([6,4]); octx.strokeStyle = '#54a0ff'; octx.lineWidth = 1.5; octx.globalAlpha = 1;
      octx.strokeRect(x0,y0,w,h);
    }
    octx.restore();
  }
  function commitShape(start, end, shiftKey) {
    const {x0,y0,x1,y1,w,h} = shapeGeom(start,end,shiftKey);
    if (state.tool === 'select') {
      const rx = Math.round(Math.min(x0,x1)), ry = Math.round(Math.min(y0,y1));
      const rw = Math.round(Math.abs(w)), rh = Math.round(Math.abs(h));
      if (rw < 2 || rh < 2) { state.selection = null; updateSelectionUI(); return; }
      state.selection = { x: clamp(rx,0,state.width-1), y: clamp(ry,0,state.height-1), w: Math.min(rw,state.width-rx), h: Math.min(rh,state.height-ry) };
      updateSelectionUI();
      return;
    }
    const layer = activeLayer();
    if (!layer) return;
    const ctx = layer.ctx;
    ctx.save();
    ctx.globalAlpha = state.brushOpacity;
    ctx.strokeStyle = state.color;
    ctx.lineWidth = state.brushSize;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (state.tool === 'line') {
      ctx.beginPath(); ctx.moveTo(x0,y0); ctx.lineTo(x1,y1); ctx.stroke();
    } else if (state.tool === 'rect') {
      ctx.strokeRect(x0,y0,w,h);
    } else if (state.tool === 'circle') {
      const cx = x0 + w/2, cy = y0 + h/2;
      ctx.beginPath(); ctx.ellipse(cx, cy, Math.abs(w/2), Math.abs(h/2), 0, 0, Math.PI*2); ctx.stroke();
    }
    ctx.restore();
  }
  function duplicateSelection() {
    const sel = state.selection;
    const layer = activeLayer();
    if (!sel || !layer) return;
    pushUndo();
    const img = layer.ctx.getImageData(sel.x, sel.y, sel.w, sel.h);
    const dx = Math.round(Math.min(sel.x + 20, state.width - sel.w));
    const dy = Math.round(Math.min(sel.y + 20, state.height - sel.h));
    layer.ctx.putImageData(img, dx, dy);
    state.selection = { x: dx, y: dy, w: sel.w, h: sel.h };
    updateSelectionUI();
    scheduleFrameThumbs();
    syncHistoryButtons();
  }
  // ---------- Text tool ----------
  // A floating input bar avoids mobile keyboard/focus issues; canvas shows a live preview.
  function currentTextValue() {
    const input = $('textInput');
    return input ? input.value.replace(/\s+$/g, '') : '';
  }
  function drawTextPreview() {
    clearOverlay();
    const pos = state.textEditingPos;
    const text = currentTextValue();
    if (!pos) return;
    octx.save();
    octx.strokeStyle = '#54a0ff';
    octx.lineWidth = 1.5;
    octx.beginPath();
    octx.moveTo(pos.x, pos.y); octx.lineTo(pos.x, pos.y + state.textSize);
    octx.stroke();
    if (text) {
      octx.globalAlpha = state.brushOpacity;
      octx.fillStyle = state.color;
      octx.font = `${state.textSize}px ${currentFontStack()}`;
      octx.textBaseline = 'top';
      octx.textAlign = 'left';
      const lineHeight = state.textSize * 1.2;
      text.split('\n').forEach((line, i) => octx.fillText(line, pos.x, pos.y + i * lineHeight));
    }
    octx.restore();
  }
  function openTextEditor(pos) {
    const bar = $('textBar');
    const input = $('textInput');
    if (!bar || !input) return;
    state.textEditingPos = pos;
    state.textEditor = bar;
    bar.hidden = false;
    drawTextPreview();
    try { input.focus({ preventScroll: true }); } catch (_) { input.focus(); }
  }
  function closeTextBar() {
    state.textEditor = null;
    state.textEditingPos = null;
    const bar = $('textBar');
    if (bar) bar.hidden = true;
    const input = $('textInput');
    if (input) input.value = '';
    clearOverlay();
  }
  function commitTextEditor() {
    const text = currentTextValue();
    const pos = state.textEditingPos;
    closeTextBar();
    if (!text || !pos) return;
    pushUndo();
    const layer = activeLayer();
    if (!layer) return;
    const ctx = layer.ctx;
    ctx.save();
    ctx.globalAlpha = state.brushOpacity;
    ctx.fillStyle = state.color;
    ctx.font = `${state.textSize}px ${currentFontStack()}`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    const lineHeight = state.textSize * 1.2;
    text.split('\n').forEach((line, i) => ctx.fillText(line, pos.x, pos.y + i * lineHeight));
    ctx.restore();
    scheduleFrameThumbs();
  }
  function cancelTextEditor() { closeTextBar(); }

  // ---------- Pointer handling / pinch ----------
  const pointers = new Map();
  let pinch = null; // {startDist,startZoom,startPan,startMidClient,undoCandidate,startTime,moved}

  function pointerPos(e) { return { x: e.clientX, y: e.clientY }; }
  function dist(a,b) { const dx=a.x-b.x, dy=a.y-b.y; return Math.hypot(dx,dy); }
  function mid(a,b) { return { x:(a.x+b.x)/2, y:(a.y+b.y)/2 }; }

  function beginPinch() {
    const pts = [...pointers.values()];
    if (pts.length < 2) return;
    const a = pointerPos(pts[0]), b = pointerPos(pts[1]);
    pinch = {
      startDist: Math.max(1, dist(a,b)),
      startZoom: state.zoom,
      startPan: { x: state.pan.x, y: state.pan.y },
      startMidClient: mid(a,b),
      startTime: Date.now(),
      moved: false,
      undoCandidate: true
    };
    // cancel any in-progress drawing
    if (state.drawing) {
      state.drawing = false;
      state.shapeStart = null;
      clearOverlay();
      if (state.undoStack.length) { state.undoStack.pop(); syncHistoryButtons(); }
      renderLayersPanel();
    }
    state.isPanning = false;
    state.panPointerStart = null;
    canvasArea.classList.remove('panning');
  }

  function updatePinch() {
    if (!pinch) return;
    const pts = [...pointers.values()];
    if (pts.length < 2) return;
    const a = pointerPos(pts[0]), b = pointerPos(pts[1]);
    const d = Math.max(1, dist(a,b));
    const m = mid(a,b);
    const ratio = d / pinch.startDist;
    const newZoom = clamp(pinch.startZoom * ratio, 0.1, 8);
    const dx = m.x - pinch.startMidClient.x;
    const dy = m.y - pinch.startMidClient.y;
    state.zoom = newZoom;
    state.pan = { x: pinch.startPan.x + dx, y: pinch.startPan.y + dy };
    setCanvasSizeDOM();
    if (Math.abs(d - pinch.startDist) > 10 || Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      pinch.moved = true;
      pinch.undoCandidate = false;
    }
  }

  function endPinchIfNeeded() {
    if (!pinch) return;
    const wasUndo = pinch.undoCandidate && !pinch.moved && (Date.now() - pinch.startTime) < 450;
    pinch = null;
    if (wasUndo) {
      undo();
      showToast('Undo');
    }
  }

  function onPointerDown(e) {
    if (state.playing) return;
    pointers.set(e.pointerId, e);
    if (pointers.size === 2) {
      beginPinch();
      try { overlay.setPointerCapture?.(e.pointerId); } catch (_) {}
      return;
    }
    if (pointers.size > 2 || pinch) return;
    const isPanTool = state.tool === 'pan' || state.spaceDown || e.button === 1;
    if (isPanTool) {
      state.isPanning = true;
      state.panPointerStart = { x: e.clientX, y: e.clientY, panX: state.pan.x, panY: state.pan.y };
      canvasArea.classList.add('panning');
      try { overlay.setPointerCapture?.(e.pointerId); } catch (_) {}
      return;
    }
    if (e.button !== 0) return;
    const pos = getPos(e);
    // select tool: drag inside existing selection to move it
    if (state.tool === 'select' && state.selection) {
      const s = state.selection;
      if (pos.x >= s.x && pos.x <= s.x + s.w && pos.y >= s.y && pos.y <= s.y + s.h) {
        state.selectionDrag = {
          mode: 'move', startPos: pos, origSel: { ...s },
          srcCanvas: compositeRect(s.x, s.y, s.w, s.h),
          pushed: false
        };
        try { overlay.setPointerCapture?.(e.pointerId); } catch (_) {}
        return;
      }
    }
    if (state.tool === 'fill') {
      pushUndo();
      floodFill(activeLayer(), pos.x, pos.y, state.color);
      scheduleFrameThumbs();
      return;
    }
    if (state.tool === 'eyedropper') {
      const hex = pickColorAt(pos.x, pos.y);
      setColor(hex);
      setTool('brush');
      return;
    }
    if (state.tool === 'text') {
      openTextEditor(pos);
      return;
    }
    if (state.tool === 'line' || state.tool === 'rect' || state.tool === 'circle' || state.tool === 'select') {
      pushUndo();
      state.drawing = true;
      state.shapeStart = pos;
      state.shapeShift = e.shiftKey;
      try { overlay.setPointerCapture?.(e.pointerId); } catch (_) {}
      return;
    }
    // brush / eraser
    pushUndo();
    state.drawing = true;
    state.lastPos = pos;
    drawDot(activeLayer().ctx, pos.x, pos.y);
    try { overlay.setPointerCapture?.(e.pointerId); } catch (_) {}
  }

  function onPointerMove(e) {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    if (pinch) { updatePinch(); return; }
    // dragging / resizing selection
    if (state.selectionDrag) {
      const d = state.selectionDrag;
      const pos = getPos(e);
      const dx = pos.x - d.startPos.x, dy = pos.y - d.startPos.y;
      if (!d.pushed && Math.abs(dx) + Math.abs(dy) > 2) { pushUndo(); d.pushed = true; }
      if (!d.pushed) return;
      const o = d.origSel;
      if (d.mode === 'move') {
        state.selection = {
          x: Math.round(clamp(o.x + dx, 0, state.width - o.w)),
          y: Math.round(clamp(o.y + dy, 0, state.height - o.h)),
          w: o.w, h: o.h
        };
      } else {
        let x1 = o.x, y1 = o.y, x2 = o.x + o.w, y2 = o.y + o.h;
        if (d.dir.includes('w')) x1 = clamp(o.x + dx, 0, x2 - 8);
        if (d.dir.includes('e')) x2 = clamp(o.x + o.w + dx, x1 + 8, state.width);
        if (d.dir.includes('n')) y1 = clamp(o.y + dy, 0, y2 - 8);
        if (d.dir.includes('s')) y2 = clamp(o.y + o.h + dy, y1 + 8, state.height);
        state.selection = { x: Math.round(x1), y: Math.round(y1), w: Math.round(x2 - x1), h: Math.round(y2 - y1) };
      }
      updateSelectionUI();
      if (d.srcCanvas && state.selection) {
        octx.save();
        octx.globalAlpha = 0.85;
        octx.drawImage(d.srcCanvas, state.selection.x, state.selection.y, state.selection.w, state.selection.h);
        octx.restore();
      }
      return;
    }
    if (state.isPanning && state.panPointerStart) {
      const dx = e.clientX - state.panPointerStart.x;
      const dy = e.clientY - state.panPointerStart.y;
      state.pan.x = state.panPointerStart.panX + dx;
      state.pan.y = state.panPointerStart.panY + dy;
      setCanvasSizeDOM();
      return;
    }
    if (!state.drawing) return;
    const pos = getPos(e);
    if (state.tool === 'line' || state.tool === 'rect' || state.tool === 'circle' || state.tool === 'select') {
      drawShapePreview(state.shapeStart, pos, e.shiftKey);
      return;
    }
    const ctx = activeLayer().ctx;
    drawLine(ctx, state.lastPos.x, state.lastPos.y, pos.x, pos.y);
    state.lastPos = pos;
  }

  function onPointerUp(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) endPinchIfNeeded();
    if (pinch) return;
    if (state.selectionDrag) {
      const d = state.selectionDrag;
      state.selectionDrag = null;
      if (d.pushed && d.srcCanvas && state.selection) {
        for (const l of layers()) {
          if (l.visible) l.ctx.clearRect(d.origSel.x, d.origSel.y, d.origSel.w, d.origSel.h);
        }
        activeLayer().ctx.drawImage(d.srcCanvas, state.selection.x, state.selection.y, state.selection.w, state.selection.h);
        scheduleFrameThumbs(); syncHistoryButtons();
      }
      clearOverlay();
      return;
    }
    if (state.isPanning) {
      state.isPanning = false;
      state.panPointerStart = null;
      canvasArea.classList.remove('panning');
      return;
    }
    if (!state.drawing) return;
    const pos = getPos(e);
    if (state.tool === 'line' || state.tool === 'rect' || state.tool === 'circle' || state.tool === 'select') {
      commitShape(state.shapeStart, pos, e.shiftKey);
      if (!state.selection) clearOverlay();
      else updateSelectionUI();
    }
    state.drawing = false;
    state.shapeStart = null;
    scheduleFrameThumbs();
  }

  function onPointerCancel(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) endPinchIfNeeded();
    state.selectionDrag = null;
    if (state.drawing) {
      state.drawing = false;
      state.shapeStart = null;
      clearOverlay();
    }
    state.isPanning = false;
    state.panPointerStart = null;
    canvasArea.classList.remove('panning');
  }

  function showToast(msg) {
    let el = document.getElementById('katToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'katToast';
      el.className = 'kat-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove('show'), 700);
  }

  function attachPointerEvents() {
    overlay.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
  }

  // ---------- Zoom / pan ----------
  function setZoom(z) {
    state.zoom = clamp(z, 0.1, 8);
    setCanvasSizeDOM();
    updateSelectionUI();
  }
  function zoomIn() { setZoom(state.zoom * 1.15); }
  function zoomOut() { setZoom(state.zoom / 1.15); }
  function zoomReset() { state.zoom = 1; state.pan = {x:0,y:0}; setCanvasSizeDOM(); }

  function onWheel(e) {
    if (!e.ctrlKey && !e.metaKey) return; // let normal scroll work for panels; ctrl+wheel zooms
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    setZoom(state.zoom * factor);
  }

  // ---------- Frames / animation ----------
  function renderOnion() {
    onionCtx.clearRect(0,0,onionCanvas.width,onionCanvas.height);
    if (!state.onion || state.mode !== 'animation' || state.currentFrame === 0 || state.playing) return;
    const prev = state.frames[state.currentFrame - 1];
    onionCtx.save();
    onionCtx.globalAlpha = 0.28;
    // composite previous frame
    const tmp = document.createElement('canvas');
    tmp.width = state.width; tmp.height = state.height;
    const t = tmp.getContext('2d');
    for (const l of prev.layers) {
      if (!l.visible) continue;
      t.globalAlpha = l.opacity;
      t.drawImage(l.canvas, 0, 0);
    }
    onionCtx.drawImage(tmp, 0, 0);
    onionCtx.restore();
  }

  function compositeFrame(frame) {
    const c = document.createElement('canvas');
    c.width = state.width; c.height = state.height;
    const cx = c.getContext('2d');
    for (const l of frame.layers) {
      if (!l.visible) continue;
      cx.globalAlpha = l.opacity;
      cx.drawImage(l.canvas, 0, 0);
    }
    cx.globalAlpha = 1;
    return c;
  }

  let thumbsTimer = null;
  function scheduleFrameThumbs() {
    if (state.mode !== 'animation') return;
    clearTimeout(thumbsTimer);
    thumbsTimer = setTimeout(renderFrameThumbs, 140);
  }
  function renderFrameThumbs() {
    const strip = $('framesStrip');
    if (!strip) return;
    strip.innerHTML = '';
    const scale = Math.min(1, 96 / Math.max(state.width, state.height));
    const tw = Math.max(1, Math.round(state.width * scale));
    const th = Math.max(1, Math.round(state.height * scale));
    const thumb = document.createElement('canvas');
    thumb.width = tw; thumb.height = th;
    const tctx = thumb.getContext('2d');
    state.frames.forEach((frame, idx) => {
      const div = document.createElement('div');
      div.className = 'frame-thumb' + (idx === state.currentFrame ? ' selected' : '');
      div.title = `Frame ${idx+1}`;
      div.addEventListener('click', () => { if (!state.playing) goToFrame(idx); });
      tctx.clearRect(0, 0, tw, th);
      for (const l of frame.layers) {
        if (!l.visible) continue;
        tctx.globalAlpha = l.opacity;
        tctx.drawImage(l.canvas, 0, 0, tw, th);
      }
      tctx.globalAlpha = 1;
      const img = document.createElement('img');
      img.src = thumb.toDataURL('image/png');
      const num = document.createElement('span');
      num.className = 'frame-num';
      num.textContent = idx + 1;
      div.appendChild(img); div.appendChild(num);
      strip.appendChild(div);
    });
  }

  function goToFrame(index) {
    state.currentFrame = clamp(index, 0, state.frames.length - 1);
    // keep active layer if exists, else pick top
    const ids = new Set(layers().map(l => l.id));
    if (!ids.has(state.activeLayerId)) state.activeLayerId = layers()[layers().length - 1].id;
    rebuildStage();
    renderAll();
  }

  function addFrame(duplicate=false) {
    if (state.playing) return;
    pushUndo();
    const base = currentFrameObj();
    const nf = duplicate ? cloneFrame(base) : newFrameFromBlank();
    // match size
    for (const l of nf.layers) { l.canvas.width = state.width; l.canvas.height = state.height; }
    state.frames.splice(state.currentFrame + 1, 0, nf);
    state.currentFrame++;
    state.activeLayerId = nf.layers[nf.layers.length - 1].id;
    rebuildStage();
    renderAll();
  }

  function deleteFrame() {
    if (state.playing) return;
    if (state.frames.length <= 1) { clearActiveLayer(); return; }
    pushUndo();
    state.frames.splice(state.currentFrame, 1);
    state.currentFrame = clamp(state.currentFrame, 0, state.frames.length - 1);
    state.activeLayerId = layers()[layers().length - 1].id;
    rebuildStage();
    renderAll();
  }

  function togglePlay() {
    if (state.mode !== 'animation') return;
    state.playing = !state.playing;
    const btn = $('playBtn');
    if (btn) btn.textContent = state.playing ? '■ Stop' : '▶ Play';
    if (state.playing) {
      const tick = () => {
        renderOnion(); // will clear during play
        // show frame without rebuilding everything heavy: just switch visibility by swapping stage canvases
        // easiest: go to frame
        const next = (state.currentFrame + 1) % state.frames.length;
        showFrameDuringPlay(next);
        state.playTimer = setTimeout(tick, 1000 / clamp(state.fps,1,120));
      };
      state.playTimer = setTimeout(tick, 1000 / clamp(state.fps,1,120));
    } else {
      clearTimeout(state.playTimer); state.playTimer = null;
      goToFrame(state.currentFrame);
    }
  }

  function showFrameDuringPlay(index) {
    state.currentFrame = index;
    // rebuild stage for frame (simple and safe)
    rebuildStage();
    renderOnion();
    renderFrameThumbs();
    // keep layers panel in sync lightly
    renderLayersPanel();
    syncLayerOpacityControl();
  }
  // ---------- Layer operations ----------
  function addLayer() {
    pushUndo();
    const frame = currentFrameObj();
    const n = frame.layers.filter(l => l.name.toLowerCase().startsWith('layer')).length + 1;
    const l = createLayer('Layer ' + (n));
    frame.layers.push(l);
    state.activeLayerId = l.id;
    rebuildStage(); renderAll();
  }
  function deleteLayer() {
    const frame = currentFrameObj();
    if (frame.layers.length <= 1) return;
    pushUndo();
    const idx = frame.layers.findIndex(l => l.id === state.activeLayerId);
    frame.layers.splice(idx, 1);
    state.activeLayerId = frame.layers[Math.max(0, idx-1)].id;
    rebuildStage(); renderAll();
  }
  function duplicateLayer() {
    const frame = currentFrameObj();
    const idx = frame.layers.findIndex(l => l.id === state.activeLayerId);
    if (idx < 0) return;
    pushUndo();
    const src = frame.layers[idx];
    const copy = createLayer(src.name + ' copy');
    copy.visible = src.visible; copy.opacity = src.opacity;
    copy.ctx.drawImage(src.canvas, 0, 0);
    frame.layers.splice(idx + 1, 0, copy);
    state.activeLayerId = copy.id;
    rebuildStage(); renderAll();
  }
  function moveLayer(dir) {
    const frame = currentFrameObj();
    const idx = frame.layers.findIndex(l => l.id === state.activeLayerId);
    const ni = idx + dir;
    if (idx < 0 || ni < 0 || ni >= frame.layers.length) return;
    pushUndo();
    const [l] = frame.layers.splice(idx, 1);
    frame.layers.splice(ni, 0, l);
    rebuildStage(); renderAll();
  }
  function clearActiveLayer() {
    const l = activeLayer(); if (!l) return;
    pushUndo();
    l.ctx.clearRect(0,0,state.width,state.height);
    scheduleFrameThumbs();
  }

  // ---------- Size ----------
  function applySizeFromInputs() {
    if (state.playing) return;
    const w = clamp(parseInt($('sizeW').value,10)||state.width, 32, 4096);
    const h = clamp(parseInt($('sizeH').value,10)||state.height, 32, 4096);
    resizeAll(w,h);
  }
  function resizeAll(newW, newH) {
    pushUndo();
    for (const frame of state.frames) {
      for (const layer of frame.layers) {
        const old = document.createElement('canvas');
        old.width = state.width; old.height = state.height;
        old.getContext('2d').drawImage(layer.canvas, 0, 0);
        layer.canvas.width = newW; layer.canvas.height = newH;
        layer.ctx = layer.canvas.getContext('2d', { willReadFrequently: true });
        layer.ctx.clearRect(0,0,newW,newH);
        // keep content anchored top-left; preserve
        layer.ctx.drawImage(old, 0, 0);
      }
    }
    state.width = newW; state.height = newH;
    saveSize(newW,newH);
    rebuildStage();
    renderAll();
  }
  function presetSize(w,h) { $('sizeW').value = w; $('sizeH').value = h; resizeAll(w,h); }

  // ---------- Export ----------
  function compositeCurrentFrameCanvas() { return compositeFrame(currentFrameObj()); }
  function exportPNG() {
    downloadDataURL(compositeCurrentFrameCanvas().toDataURL('image/png'), `kat-art-${state.width}x${state.height}.png`);
  }
  function exportJPEG() {
    const c = compositeCurrentFrameCanvas();
    // JPEG needs a background
    const out = document.createElement('canvas');
    out.width = state.width; out.height = state.height;
    const ox = out.getContext('2d');
    ox.fillStyle = '#ffffff'; ox.fillRect(0,0,state.width,state.height);
    ox.drawImage(c,0,0);
    downloadDataURL(out.toDataURL('image/jpeg', 0.92), `kat-art-${state.width}x${state.height}.jpg`);
  }
  function exportWEBP() {
    const c = compositeCurrentFrameCanvas();
    downloadDataURL(c.toDataURL('image/webp', 0.92), `kat-art-${state.width}x${state.height}.webp`);
  }
  async function exportSequence() {
    // export each frame as PNG download (sequential). Browsers may prompt; this is dependency-free.
    for (let i=0; i<state.frames.length; i++) {
      const url = compositeFrame(state.frames[i]).toDataURL('image/png');
      downloadDataURL(url, `kat-art-frame-${String(i+1).padStart(3,'0')}.png`);
      await new Promise(r => setTimeout(r, 150));
    }
  }
  // ---------- .kat project save / import ----------
  function katSnapshot() {
    return {
      format: 'kat-art',
      version: 1,
      width: state.width,
      height: state.height,
      fps: state.fps || 8,
      mode: state.mode,
      frames: state.frames.map(f => ({
        layers: f.layers.map(l => ({
          name: l.name,
          visible: l.visible,
          opacity: l.opacity,
          data: l.canvas.toDataURL('image/png')
        }))
      }))
    };
  }
  function saveKat() {
    const data = JSON.stringify(katSnapshot());
    downloadBlob(new Blob([data], {type: 'application/json'}), 'kat-art.kat');
    showToast('Saved .kat');
  }
  async function importKat(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const obj = JSON.parse(text);
      if (obj.format !== 'kat-art' || !Array.isArray(obj.frames) || !obj.frames.length) throw new Error('Invalid .kat file');
      pushUndo();
      state.width = clamp(parseInt(obj.width,10)||512, 32, 4096);
      state.height = clamp(parseInt(obj.height,10)||512, 32, 4096);
      state.fps = clamp(parseInt(obj.fps,10)||8, 1, 120);
      const fpsIn = $('fpsInput'); if (fpsIn) fpsIn.value = state.fps;
      saveSize(state.width, state.height);
      const frames = [];
      for (const f of obj.frames) {
        const layersArr = [];
        for (const l of (f.layers || [])) {
          const layer = createLayer(l.name || 'Layer');
          layer.visible = l.visible !== false;
          layer.opacity = typeof l.opacity === 'number' ? clamp(l.opacity, 0, 1) : 1;
          layer.canvas.width = state.width; layer.canvas.height = state.height;
          layer.ctx = layer.canvas.getContext('2d', { willReadFrequently: true });
          if (l.data) {
            const img = await loadImage(l.data);
            layer.ctx.drawImage(img, 0, 0, state.width, state.height);
          }
          layersArr.push(layer);
        }
        if (!layersArr.length) {
          layersArr.push(createLayer('Background'));
          layersArr.push(createLayer('Layer 1'));
        }
        frames.push({ id: uid(), layers: layersArr });
      }
      state.frames = frames;
      state.currentFrame = 0;
      state.activeLayerId = frames[0].layers[frames[0].layers.length - 1].id;
      state.selection = null;
      state.clipboard = null;
      rebuildStage(); renderAll(); zoomReset(); initSelectionUI(); syncHistoryButtons();
      showToast('Imported .kat');
    } catch (err) {
      showToast('Could not import .kat');
    }
  }
  function setExportNote(msg) {
    const note = $('exportNote');
    if (note) {
      note.textContent = msg;
      clearTimeout(setExportNote._t);
      if (msg) setExportNote._t = setTimeout(() => { note.textContent = ''; }, 6000);
    }
  }

  async function exportVideo(preferMp4 = true) {
    // Renders the whole animation at state.fps using MediaRecorder.
    const fps = clamp(state.fps, 1, 120);
    const frames = state.frames.map(f => compositeFrame(f));
    if (frames.length === 0) return;

    const canvas = document.createElement('canvas');
    canvas.width = state.width; canvas.height = state.height;
    const ctx = canvas.getContext('2d');
    const drawFrame = (f) => {
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(f, 0, 0);
    };

    const candidates = preferMp4 ? [
      'video/mp4;codecs=avc1.42E01E',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm'
    ] : [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
      'video/mp4'
    ];
    let mime = '';
    for (const m of candidates) {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) { mime = m; break; }
    }
    if (!mime || typeof canvas.captureStream !== 'function') {
      setExportNote('Video export not supported here — use PNG Sequence.');
      showToast('Video export not supported');
      return;
    }

    drawFrame(frames[0]);
    // fps=0 captures only when requestFrame() is called, so every frame is emitted reliably.
    const stream = canvas.captureStream(0);
    const videoTrack = stream.getVideoTracks()[0];
    const chunks = [];
    let recorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5_000_000 });
    } catch (e) {
      setExportNote('Could not start video recorder.');
      showToast('Video export failed');
      return;
    }
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const done = new Promise(resolve => recorder.onstop = resolve);
    recorder.start();
    setExportNote(`Rendering ${frames.length} frame${frames.length === 1 ? '' : 's'} at ${fps} FPS…`);

    // play every frame in order for 1/fps seconds
    const frameMs = 1000 / fps;
    for (let i = 0; i < frames.length; i++) {
      drawFrame(frames[i]);
      videoTrack?.requestFrame?.();
      await new Promise(r => setTimeout(r, frameMs));
    }
    // hold final frame so it is included in the recording
    await new Promise(r => setTimeout(r, Math.max(frameMs, 250)));
    videoTrack?.requestFrame?.();
    recorder.stop();
    await done;
    stream.getTracks().forEach(t => t.stop());

    const ext = mime.includes('mp4') ? 'mp4' : 'webm';
    const blob = new Blob(chunks, { type: mime.split(';')[0] });
    downloadBlob(blob, `kat-art-animation.${ext}`);
    const msg = ext === 'mp4'
      ? `Exported MP4 (${frames.length} frame${frames.length === 1 ? '' : 's'}, ${fps} FPS)`
      : preferMp4
        ? 'Exported WebM (MP4 not supported by this browser)'
        : `Exported WebM (${frames.length} frame${frames.length === 1 ? '' : 's'}, ${fps} FPS)`;
    setExportNote(msg);
    showToast(msg);
  }
  function exportMP4() { return exportVideo(true); }
  function exportWebM() { return exportVideo(false); }
  // ---------- UI wiring ----------
  function on(id, evt, fn) { const el = $(id); if (el) el.addEventListener(evt, fn); }

  function bindUI() {
    // tools
    document.querySelectorAll('[data-tool]').forEach(btn => {
      btn.addEventListener('click', () => setTool(btn.dataset.tool));
    });
    on('brushSize', 'input', (e) => setBrushSize(e.target.value));
    on('brushOpacity', 'input', (e) => setBrushOpacity(e.target.value));
    on('colorPicker', 'input', (e) => setColor(e.target.value));
    document.querySelectorAll('[data-color]').forEach(s => {
      s.addEventListener('click', () => { setColor(s.dataset.color); if (state.tool==='eraser') setTool('brush'); });
    });

    // text controls
    on('textFont', 'change', (e) => { state.textFont = e.target.value; if (state.textEditor) drawTextPreview(); });
    on('textSize', 'input', (e) => {
      state.textSize = clamp(parseInt(e.target.value,10)||36, 12, 160);
      $('textSizeVal').textContent = state.textSize + ' px';
      if (state.textEditor) drawTextPreview();
    });
    on('textFont', 'input', () => { if (state.textEditor) drawTextPreview(); });
    on('colorPicker', 'input', () => { if (state.textEditor) drawTextPreview(); });
    on('textInput', 'input', drawTextPreview);
    on('textInput', 'keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        const pos = state.textEditingPos;
        commitTextEditor();
        if (state.tool === 'text') openTextEditor(pos || { x: Math.round(state.width/2), y: Math.round(state.height/2) });
      } else if (e.key === 'Escape') {
        e.preventDefault(); cancelTextEditor();
      }
    });
    on('textDoneBtn', 'click', () => {
      const pos = state.textEditingPos;
      commitTextEditor();
      if (state.tool === 'text') openTextEditor(pos || { x: Math.round(state.width/2), y: Math.round(state.height/2) });
    });
    on('textCancelBtn', 'click', cancelTextEditor);

    // layer controls
    on('addLayerBtn', 'click', addLayer);
    on('deleteLayerBtn', 'click', deleteLayer);
    on('dupLayerBtn', 'click', duplicateLayer);
    on('moveLayerUpBtn', 'click', () => moveLayer(1));
    on('moveLayerDownBtn', 'click', () => moveLayer(-1));
    on('layerOpacity', 'input', (e) => {
      const l = activeLayer(); if (!l) return;
      l.opacity = clamp(parseInt(e.target.value,10)||100, 0, 100) / 100;
      $('layerOpacityVal').textContent = Math.round(l.opacity*100) + '%';
      syncLayerVisibility();
      renderLayersPanel();
      scheduleFrameThumbs();
    });

    // history / frame
    on('undoBtn', 'click', undo);
    on('redoBtn', 'click', redo);
    on('quickUndoBtn', 'click', undo);
    on('quickRedoBtn', 'click', redo);
    on('clearBtn', 'click', clearActiveLayer);

    // size
    on('applySizeBtn', 'click', applySizeFromInputs);
    on('sizeW', 'keydown', (e)=>{ if(e.key==='Enter') applySizeFromInputs(); });
    on('sizeH', 'keydown', (e)=>{ if(e.key==='Enter') applySizeFromInputs(); });
    const popout = $('presetsPopout');
    const presetsBtn = $('presetsBtn');
    if (presetsBtn && popout) {
      presetsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        popout.hidden = !popout.hidden;
        presetsBtn.setAttribute('aria-expanded', String(!popout.hidden));
      });
      on('presetsCancel', 'click', () => {
        popout.hidden = true;
        presetsBtn.setAttribute('aria-expanded', 'false');
      });
      document.addEventListener('click', (e) => {
        if (!popout.hidden && !popout.contains(e.target) && e.target !== presetsBtn) {
          popout.hidden = true;
          presetsBtn.setAttribute('aria-expanded', 'false');
        }
      });
    }
    document.querySelectorAll('[data-preset-size]').forEach(btn => {
      btn.addEventListener('click', () => {
        const [w,h] = btn.dataset.presetSize.split('x').map(Number);
        presetSize(w,h);
        if (popout) { popout.hidden = true; presetsBtn?.setAttribute('aria-expanded', 'false'); }
      });
    });

    // zoom
    on('zoomInBtn', 'click', zoomIn);
    on('zoomOutBtn', 'click', zoomOut);
    on('zoomResetBtn', 'click', zoomReset);
    canvasArea.addEventListener('wheel', onWheel, { passive: false });

    // export picker
    const exportPopout = $('exportPopout');
    const exportBtn = $('exportBtn');
    const closeExport = () => {
      if (exportPopout) exportPopout.hidden = true;
      exportBtn?.setAttribute('aria-expanded', 'false');
    };
    if (exportBtn && exportPopout) {
      exportBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        exportPopout.hidden = !exportPopout.hidden;
        exportBtn.setAttribute('aria-expanded', String(!exportPopout.hidden));
      });
      on('exportCancel', 'click', closeExport);
      document.addEventListener('click', (e) => {
        if (!exportPopout.hidden && !exportPopout.contains(e.target) && e.target !== exportBtn) closeExport();
      });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeExport(); });
    }
    on('exportOptPNG', 'click', () => { closeExport(); exportPNG(); });
    on('exportOptJPG', 'click', () => { closeExport(); exportJPEG(); });
    on('exportOptWEBP', 'click', () => { closeExport(); exportWEBP(); });
    on('exportOptSeq', 'click', () => { closeExport(); exportSequence(); });
    on('exportOptMp4', 'click', () => { closeExport(); exportMP4(); });
    on('exportOptWebm', 'click', () => { closeExport(); exportWebM(); });
    on('saveKatBtn', 'click', () => { closeExport(); saveKat(); });
    on('importKatBtn', 'click', () => { closeExport(); $('importKatFile')?.click(); });
    on('importKatFile', 'change', (e) => {
      importKat(e.target.files?.[0]);
      e.target.value = '';
    });
    on('dupSelectionBtn', 'click', duplicateSelection);
    initSelectionUI();

    // animation controls
    const onionBtn = $('onionBtn');
    if (onionBtn) onionBtn.addEventListener('click', () => {
      state.onion = !state.onion;
      onionBtn.textContent = state.onion ? 'Onion: On' : 'Onion: Off';
      onionBtn.classList.toggle('active', state.onion);
      renderOnion();
    });
    const playBtn = $('playBtn'); if (playBtn) playBtn.addEventListener('click', togglePlay);
    const addFrameBtn = $('addFrameBtn'); if (addFrameBtn) addFrameBtn.addEventListener('click', () => addFrame(false));
    const dupFrameBtn = $('dupFrameBtn'); if (dupFrameBtn) dupFrameBtn.addEventListener('click', () => addFrame(true));
    const delFrameBtn = $('delFrameBtn'); if (delFrameBtn) delFrameBtn.addEventListener('click', deleteFrame);
    const fpsInput = $('fpsInput');
    if (fpsInput) fpsInput.addEventListener('change', () => { state.fps = clamp(parseInt(fpsInput.value,10)||8,1,120); fpsInput.value = state.fps; });

    // shortcuts modal
    const modal = $('shortcutsModal');
    const openShortcuts = () => modal && modal.classList.add('show');
    const closeShortcuts = () => modal && modal.classList.remove('show');
    on('shortcutsBtn', 'click', openShortcuts);
    on('closeShortcuts', 'click', closeShortcuts);
    if (modal) modal.addEventListener('click', (e) => { if (e.target === modal) closeShortcuts(); });
  }

  function bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (isTypingTarget(e.target)) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      // space for pan (hold) / play in animation
      if (e.code === 'Space') {
        e.preventDefault();
        if (state.mode === 'animation' && !state.spaceDown && !ctrl) {
          // In animation mode, Space toggles play. But also common to use space for pan.
          // We'll use Space for play/pause in animation mode (as requested), and hold Shift+Space or Pan tool for panning.
          togglePlay();
          return;
        }
        if (state.mode === 'art') {
          // in art mode use space as temporary pan
          if (!state.spaceDown) {
            state.spaceDown = true;
            $('canvasViewport').classList.add('pannable');
            overlay.style.cursor = 'grab';
          }
        }
        return;
      }

      if (ctrl && key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
      if (ctrl && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
      if (ctrl && key === 'c' && state.selection) { e.preventDefault(); copySelection(); return; }
      if (ctrl && key === 'v' && state.clipboard) { e.preventDefault(); pasteSelection(); return; }

      if (ctrl || e.altKey || e.metaKey) return;

      if (key === 'b') { setTool('brush'); return; }
      if (key === 'e') { setTool('eraser'); return; }
      if (key === 'g') { setTool('fill'); return; }
      if (key === 'i') { setTool('eyedropper'); return; }
      if (key === 'l') { setTool('line'); return; }
      if (key === 'r') { setTool('rect'); return; }
      if (key === 'c') { setTool('circle'); return; }
      if (key === 't') { setTool('text'); return; }
      if (key === 's') { setTool('select'); return; }
      if (key === 'v' || key === 'h') { setTool('pan'); return; }
      if (e.key === '[') { setBrushSize(state.brushSize - 1); return; }
      if (e.key === ']') { setBrushSize(state.brushSize + 1); return; }
      if (key === 'n' && state.mode === 'animation') { addFrame(false); return; }

      if (state.mode === 'animation' && !state.playing) {
        if (e.key === 'ArrowLeft') { e.preventDefault(); goToFrame(state.currentFrame - 1); return; }
        if (e.key === 'ArrowRight') { e.preventDefault(); goToFrame(state.currentFrame + 1); return; }
      }
      if (e.key === 'Escape') {
        $('shortcutsModal')?.classList.remove('show');
        if (state.selection) { state.selection = null; updateSelectionUI(); }
      }
      if (ctrl && key === 'd' && state.selection) { e.preventDefault(); duplicateSelection(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && state.selection) {
        e.preventDefault(); deleteSelection(); return;
      }
      if (e.key === '?' || (e.shiftKey && e.key === '/')) { e.preventDefault(); $('shortcutsModal')?.classList.toggle('show'); }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space' && state.mode === 'art') {
        state.spaceDown = false;
        $('canvasViewport').classList.remove('pannable');
        setTool(state.tool); // restore cursor
      }
    });
  }
  // ---------- Init ----------
  function renderAll() {
    setCanvasSizeDOM();
    syncLayerVisibility();
    renderLayersPanel();
    syncLayerOpacityControl();
    renderOnion();
    renderFrameThumbs();
    syncHistoryButtons();
  }

  function initStudio() {
    const size = getRequestedSize();
    state.width = size.w; state.height = size.h;
    saveSize(size.w, size.h);

    // build initial frame
    state.frames = [newFrameFromBlank()];
    state.currentFrame = 0;
    state.activeLayerId = state.frames[0].layers[1].id; // Layer 1

    // tool defaults
    setBrushSize(10);
    setBrushOpacity(100);
    setColor('#ff6b6b');
    if ($('textSizeVal')) $('textSizeVal').textContent = state.textSize + ' px';
    if ($('textFont')) $('textFont').value = state.textFont;
    setTool('brush');

    bindUI();
    bindKeyboard();
    attachPointerEvents();

    // reflect mode-specific UI
    if (state.mode === 'art') {
      // hide anim controls if present
      const tl = $('timeline'); if (tl) tl.style.display = 'none';
    } else {
      // animation mode
      $('onionBtn')?.classList.toggle('active', state.onion);
    }

    rebuildStage();
    renderAll();
    zoomReset();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initStudio);
  else initStudio();

})();

