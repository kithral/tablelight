// Shared scene model + rendering used by both the GM and the player view.
import { canSee, fillRegions, visionSources, hasVision, visibilityPolygon, cachedPolygon, tracePolygon, wallSide } from './vision.js';

export const FOG_MAX = 2048; // longest side of the fog mask, in mask pixels

export function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function defaultGrid() {
  return {
    type: 'square', // 'square' | 'hexRows' (pointy-top) | 'hexCols' (flat-top)
    size: 70, ox: 0, oy: 0, // hex: size = flat-to-flat width; (ox, oy) = centre of hex 0,0
    color: '#000000', opacity: 0.35, width: 1,
    showGM: true, showPlayer: true,
    feetPerCell: 5, diagonal: '5e', // '5e' | 'pf' | 'euclid'
  };
}

export function emptyScene(name = 'Untitled scene') {
  return {
    id: uid(),
    name,
    map: null, // { assetId, w, h }
    grid: defaultGrid(),
    tokens: [],
    effects: [], // templates, image/video overlays, light sources
    walls: [], // { id, x1, y1, x2, y2, door, open, sight, light, dir, group } (see vision.js)
    wallsRev: 0,
    vision: { enabled: false, explore: true },
    atmosphere: defaultAtmosphere(),
    cover: defaultCover(), // title card shown on the player display before the reveal
    fogEnabled: true,
    view: { cx: 0, cy: 0, scale: 1, rot: 0, lockCellPx: null }, // player viewport
  };
}

export function defaultCover() {
  return { assetId: null, title: '', subtitle: '', anim: 'burn', duration: 4 };
}

export function defaultAtmosphere() {
  return { weather: 'none', intensity: 0.5, darkness: 0, darkColor: '#03050c' };
}

export const toBlob = (asset) => new Blob([asset.bytes], { type: asset.mime });

export const ftToPx = (grid, ft) => (ft / grid.feetPerCell) * grid.size;

// Automatic fog: at this Darkness or above, PCs see only up to their vision range plus lit areas.
export const DARK_AT = 0.5;
export const DEFAULT_VISION_FT = 60;
export const isDark = (scene) => (scene.atmosphere?.darkness || 0) >= DARK_AT;
export const tokenVisionFt = (t) => t.visionRange ?? DEFAULT_VISION_FT;

export const LIGHT_PRESETS = {
  candle: { label: 'Candle (5/10 ft)', bright: 5, dim: 10, color: '#ffb347', flicker: true },
  torch: { label: 'Torch (20/40 ft)', bright: 20, dim: 40, color: '#ff9a3c', flicker: true },
  lantern: { label: 'Lantern (30/60 ft)', bright: 30, dim: 60, color: '#ffd27a', flicker: false },
  light: { label: 'Light cantrip (20/40 ft)', bright: 20, dim: 40, color: '#ffffff', flicker: false },
  darkvision: { label: 'Darkvision (60 ft, dim)', bright: 0, dim: 60, color: '#9fb4ff', flicker: false },
};

/* ---------- Media: images, animated GIFs and videos ---------- */

// Decode an asset for drawing. Still images can be decoded smaller to save memory (a 6750×8100 map is
// 209 MB decoded): `maxSide` caps the longer side, `scale` (≤ 1) shrinks by a factor; whichever is smaller.
// The result remembers its full size in `natural` and the factor used in `k`. Videos and GIFs stay as they are.
export async function decodeMedia(asset, { maxSide = 0, scale = 1 } = {}) {
  const blob = toBlob(asset);
  if (asset.mime.startsWith('video/')) {
    const v = document.createElement('video');
    Object.assign(v, { muted: true, loop: true, playsInline: true, autoplay: true });
    v.src = URL.createObjectURL(blob);
    await new Promise((res, rej) => {
      v.onloadeddata = res;
      v.onerror = () => rej(new Error('This video format is not supported (try .webm or .mp4/H.264)'));
    });
    v.play().catch(() => {});
    return v;
  }
  if (asset.mime === 'image/gif') {
    const img = new Image();
    img.src = URL.createObjectURL(blob);
    await img.decode();
    return img;
  }
  const bmp = await createImageBitmap(blob);
  const natural = { w: bmp.width, h: bmp.height };
  const k = Math.min(1, scale, maxSide ? maxSide / Math.max(natural.w, natural.h) : 1);
  if (k > 0.97) return Object.assign(bmp, { natural, k: 1 });
  const small = await createImageBitmap(bmp, {
    resizeWidth: Math.max(1, Math.round(natural.w * k)), resizeHeight: Math.max(1, Math.round(natural.h * k)), resizeQuality: 'high',
  });
  bmp.close();
  return Object.assign(small, { natural, k });
}

export const mediaSize = (m) => ({
  w: m.videoWidth || m.naturalWidth || m.width,
  h: m.videoHeight || m.naturalHeight || m.height,
});

export const isAnimatedMedia = (m) => m instanceof HTMLVideoElement || m instanceof HTMLImageElement;

export function disposeMedia(m) {
  if (!m) return;
  if (m instanceof HTMLVideoElement) { m.pause(); URL.revokeObjectURL(m.src); }
  else if (m instanceof HTMLImageElement) URL.revokeObjectURL(m.src);
  else m.close?.();
}

// Does the scene need continuous redraws (video, weather, flickering light)?
export function sceneAnimates(scene, images) {
  if (scene.atmosphere?.weather && scene.atmosphere.weather !== 'none') return true;
  const anim = (id) => id && isAnimatedMedia(images.get(id));
  if (scene.map && anim(scene.map.assetId)) return true;
  if (scene.effects.some((e) => anim(e.assetId))) return true;
  if (scene.atmosphere?.darkness > 0) {
    if (scene.effects.some((e) => e.type === 'light' && e.flicker)) return true;
    if (scene.tokens.some((t) => LIGHT_PRESETS[t.light]?.flicker)) return true;
  }
  return false;
}

/* ---------- 2D view transform (map coords <-> screen coords) ---------- */

export class Camera {
  constructor(cx = 0, cy = 0, scale = 1, rot = 0) {
    Object.assign(this, { cx, cy, scale, rot });
  }
  apply(ctx, w, h) {
    ctx.translate(w / 2, h / 2);
    ctx.rotate((this.rot * Math.PI) / 180);
    ctx.scale(this.scale, this.scale);
    ctx.translate(-this.cx, -this.cy);
  }
  toMap(sx, sy, w, h) {
    const a = (-this.rot * Math.PI) / 180;
    const dx = (sx - w / 2) / this.scale, dy = (sy - h / 2) / this.scale;
    return { x: this.cx + dx * Math.cos(a) - dy * Math.sin(a), y: this.cy + dx * Math.sin(a) + dy * Math.cos(a) };
  }
  // Corners of a w×h screen viewed through this camera, in map coordinates.
  corners(w, h) {
    return [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => this.toMap(x, y, w, h));
  }
}

/* ---------- Fog of war mask (opaque = hidden) ---------- */

export class Fog {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: false });
    this.scale = 1;
    this.w = 0;
    this.h = 0;
  }
  reset(w, h, filled = true) {
    this.w = w; this.h = h;
    this.scale = Math.min(1, FOG_MAX / Math.max(w, h));
    this.canvas.width = Math.max(1, Math.ceil(w * this.scale));
    this.canvas.height = Math.max(1, Math.ceil(h * this.scale));
    if (filled) this.apply({ mode: 'hide', shape: 'all' });
  }
  apply(op) {
    const c = this.ctx;
    c.save();
    c.globalCompositeOperation = op.mode === 'reveal' ? 'destination-out' : 'source-over';
    c.fillStyle = c.strokeStyle = '#000';
    c.scale(this.scale, this.scale);
    switch (op.shape) {
      case 'all':
        c.fillRect(0, 0, this.w, this.h);
        break;
      case 'rect':
        c.fillRect(op.x, op.y, op.w, op.h);
        break;
      case 'stroke': {
        const p = op.points;
        if (p.length === 2) {
          c.beginPath();
          c.arc(p[0], p[1], op.r, 0, Math.PI * 2);
          c.fill();
        } else {
          c.lineWidth = op.r * 2;
          c.lineCap = c.lineJoin = 'round';
          c.beginPath();
          c.moveTo(p[0], p[1]);
          for (let i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]);
          c.stroke();
        }
        break;
      }
      case 'polys':
        c.beginPath();
        for (const p of op.polys) if (p.length >= 6) tracePolygon(c, p);
        c.fill();
        break;
      case 'cells': // list of [x, y, size] squares
        for (const [x, y, s] of op.rects) c.fillRect(x, y, s, s);
        break;
      case 'regions': // overlapping polygons, see fillRegions in vision.js
        fillRegions(c, op.regions);
        break;
    }
    c.restore();
  }
  snapshot() {
    const copy = document.createElement('canvas');
    copy.width = this.canvas.width;
    copy.height = this.canvas.height;
    copy.getContext('2d').drawImage(this.canvas, 0, 0);
    return copy;
  }
  restore(snap) {
    this.ctx.save();
    this.ctx.globalCompositeOperation = 'copy';
    this.ctx.drawImage(snap, 0, 0);
    this.ctx.restore();
  }
  async toBytes() {
    const blob = await new Promise((r) => this.canvas.toBlob(r, 'image/png'));
    return blob.arrayBuffer();
  }
  async loadBytes(bytes, w, h) {
    this.reset(w, h, false);
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.drawImage(bmp, 0, 0, this.canvas.width, this.canvas.height);
    bmp.close?.();
  }
}

/* ---------- Grid helpers ---------- */

const SQ3 = Math.sqrt(3);
export const isHex = (grid) => grid.type === 'hexRows' || grid.type === 'hexCols';

// Axial hex coordinates (q, r) <-> map pixels.
export function hexToPixel(grid, q, r) {
  const s = grid.size;
  if (grid.type === 'hexRows') return { x: grid.ox + s * (q + r / 2), y: grid.oy + ((s * SQ3) / 2) * r };
  return { x: grid.ox + ((s * SQ3) / 2) * q, y: grid.oy + s * (r + q / 2) };
}

function pixelToHexFrac(grid, x, y) {
  const s = grid.size, px = x - grid.ox, py = y - grid.oy;
  if (grid.type === 'hexRows') {
    const r = py / ((s * SQ3) / 2);
    return { q: px / s - r / 2, r };
  }
  const q = px / ((s * SQ3) / 2);
  return { q, r: py / s - q / 2 };
}

export function pixelToHex(grid, x, y) {
  const { q, r } = pixelToHexFrac(grid, x, y);
  const sc = -q - r;
  let rq = Math.round(q), rr = Math.round(r);
  const rs = Math.round(sc);
  const dq = Math.abs(rq - q), dr = Math.abs(rr - r), ds = Math.abs(rs - sc);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return { q: rq, r: rr };
}

export const hexDistance = (a, b) => (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;

export function hexCenter(grid, x, y) {
  const h = pixelToHex(grid, x, y);
  return hexToPixel(grid, h.q, h.r);
}

// Six corners of the hex centred at (cx, cy), as a flat [x0, y0, ...] array.
export function hexCorners(grid, cx, cy) {
  const R = grid.size / SQ3;
  const start = grid.type === 'hexRows' ? 30 : 0;
  const out = [];
  for (let i = 0; i < 6; i++) {
    const a = ((start + 60 * i) * Math.PI) / 180;
    out.push(cx + R * Math.cos(a), cy + R * Math.sin(a));
  }
  return out;
}

// Centres of all hexes whose centre lies within the rectangle (expanded by `pad`).
export function hexesInRect(grid, x1, y1, x2, y2, pad = 0) {
  const cs = [[x1, y1], [x2, y1], [x1, y2], [x2, y2]].map(([x, y]) => pixelToHexFrac(grid, x, y));
  const qs = cs.map((c) => c.q), rs = cs.map((c) => c.r);
  const out = [];
  for (let q = Math.floor(Math.min(...qs)) - 1; q <= Math.ceil(Math.max(...qs)) + 1; q++) {
    for (let r = Math.floor(Math.min(...rs)) - 1; r <= Math.ceil(Math.max(...rs)) + 1; r++) {
      const c = hexToPixel(grid, q, r);
      if (c.x >= x1 - pad && c.x <= x2 + pad && c.y >= y1 - pad && c.y <= y2 + pad) out.push(c);
    }
  }
  return out;
}

export function snapToken(grid, x, y, size) {
  if (isHex(grid)) return hexCenter(grid, x, y);
  const g = grid.size;
  const odd = Math.round(size) % 2 === 1 || size < 1;
  if (odd) {
    return {
      x: grid.ox + (Math.floor((x - grid.ox) / g) + 0.5) * g,
      y: grid.oy + (Math.floor((y - grid.oy) / g) + 0.5) * g,
    };
  }
  return {
    x: grid.ox + Math.round((x - grid.ox) / g) * g,
    y: grid.oy + Math.round((y - grid.oy) / g) * g,
  };
}

export function cellCenter(grid, x, y) {
  return snapToken(grid, x, y, 1);
}

export function measure(grid, x1, y1, x2, y2) {
  if (isHex(grid)) {
    const feet = hexDistance(pixelToHex(grid, x1, y1), pixelToHex(grid, x2, y2)) * grid.feetPerCell;
    return `${feet} ft`;
  }
  const dx = Math.abs(x2 - x1) / grid.size, dy = Math.abs(y2 - y1) / grid.size;
  let cells;
  if (grid.diagonal === 'euclid') cells = Math.hypot(dx, dy);
  else {
    const a = Math.round(dx), b = Math.round(dy);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    cells = grid.diagonal === 'pf' ? hi + Math.floor(lo / 2) : hi;
  }
  const feet = cells * grid.feetPerCell;
  return `${Number.isInteger(feet) ? feet : feet.toFixed(1)} ft`;
}

/* ---------- Rendering ---------- */

// opts: { role, camera, images, fog, fogAlpha, selected:Set, pings, measureLine, playerRect,
//         overlay, time, tokenAlpha(t), ghosts:[token with _alpha] }
export function render(ctx, w, h, scene, opts) {
  const { camera, images, fog } = opts;
  const gm = opts.role === 'gm';
  const dpr = window.devicePixelRatio || 1;
  const time = opts.time ?? performance.now();
  const selected = opts.selected || new Set();

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = gm ? '#1b1e24' : '#000';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  camera.apply(ctx, w, h);
  const px = 1 / camera.scale; // one screen pixel in map units

  const map = scene.map;
  const mapImg = map && images.get(map.assetId);
  if (mapImg) {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(mapImg, 0, 0, map.w, map.h);
  }

  const vision = map && scene.vision?.enabled;
  const sight = vision ? sightRegions(scene) : null;
  const seers = vision ? new Set(visionSources(scene).map((t) => t.id)) : null;

  const effectOpts = { gm, px, time };
  const drawEffects = (layer) => {
    for (const e of scene.effects) {
      if (e.layer !== layer || (e.hidden && !gm)) continue;
      let alpha = 1;
      if (layer === 'roof') alpha = gm ? 0.35 : roofAlpha(scene, e, images.get(e.assetId));
      if (alpha <= 0) continue;
      ctx.save();
      ctx.globalAlpha = alpha;
      drawEffect(ctx, scene.grid, e, images.get(e.assetId), { ...effectOpts, selected: selected.has(e.id) });
      ctx.restore();
    }
  };

  drawEffects('below');

  if (map && (gm ? scene.grid.showGM : scene.grid.showPlayer)) drawGrid(ctx, scene, px, camera.corners(w, h));

  for (const t of scene.tokens) {
    if (t.hidden && !gm) continue;
    if (!gm && vision && !seers.has(t.id) && !canSee(sight, t.x, t.y)) continue;
    const alpha = opts.tokenAlpha ? opts.tokenAlpha(t) : 1;
    drawToken(ctx, scene.grid, t, images.get(t.assetId), { gm, selected: selected.has(t.id), px, alpha });
  }
  for (const t of opts.ghosts || []) {
    drawToken(ctx, scene.grid, t, images.get(t.assetId), { gm, selected: false, px, alpha: t._alpha });
  }

  drawEffects('above');
  drawEffects('roof');

  if (map && scene.atmosphere?.darkness > 0) drawLighting(ctx, scene, camera, w, h, dpr, gm, time);
  if (map && scene.atmosphere?.weather !== 'none') drawWeather(ctx, scene, w, h, dpr, time);
  if (vision && !gm) drawUnseen(ctx, scene, sight, camera, w, h, dpr);

  // Auto fog without "remember explored areas": current sight alone decides (drawUnseen), so skip the mask.
  if (map && scene.fogEnabled && !(vision && !scene.vision.explore)) {
    ctx.save();
    ctx.globalAlpha = gm ? opts.fogAlpha : 1;
    ctx.imageSmoothingEnabled = true;
    if (gm) {
      ctx.drawImage(fog.canvas, 0, 0, map.w, map.h);
    } else {
      ctx.drawImage(fog.canvas, 0, 0, map.w, map.h);
      ctx.drawImage(fog.canvas, 0, 0, map.w, map.h); // second pass hardens soft edges
    }
    ctx.restore();
  }

  if (gm && map && (opts.showWalls || scene.walls.some((x) => x.door))) drawWalls(ctx, scene.walls, px, opts.showWalls, opts.selectedWalls);
  if (opts.measureLine) drawMeasure(ctx, scene.grid, opts.measureLine, px);
  if (opts.pings) drawPings(ctx, opts.pings, px, scene.grid.size);
  if (opts.playerRect) drawPlayerRect(ctx, opts.playerRect, px, opts.playerLabel);
  if (opts.overlay) opts.overlay(ctx, px);

  ctx.restore();
}

function drawGrid(ctx, scene, px, view) {
  const { grid, map } = scene;
  const g = grid.size;
  if (g * (1 / px) < 4) return; // too dense to be useful
  ctx.save();
  ctx.strokeStyle = grid.color;
  ctx.globalAlpha = grid.opacity;
  ctx.lineWidth = grid.width * px;
  ctx.beginPath();
  if (isHex(grid)) {
    // only the hexes on screen, clipped to the map
    const vx = view.map((p) => p.x), vy = view.map((p) => p.y);
    const x1 = Math.max(0, Math.min(...vx)), x2 = Math.min(map.w, Math.max(...vx));
    const y1 = Math.max(0, Math.min(...vy)), y2 = Math.min(map.h, Math.max(...vy));
    ctx.rect(0, 0, map.w, map.h);
    ctx.clip();
    ctx.beginPath();
    for (const c of hexesInRect(grid, x1, y1, x2, y2, g)) {
      const p = hexCorners(grid, c.x, c.y);
      ctx.moveTo(p[0], p[1]);
      for (let i = 2; i < 12; i += 2) ctx.lineTo(p[i], p[i + 1]);
      ctx.closePath();
    }
    ctx.stroke();
    ctx.restore();
    return;
  }
  const startX = grid.ox - Math.ceil(grid.ox / g) * g;
  const startY = grid.oy - Math.ceil(grid.oy / g) * g;
  for (let x = startX; x <= map.w; x += g) {
    if (x < 0) continue;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, map.h);
  }
  for (let y = startY; y <= map.h; y += g) {
    if (y < 0) continue;
    ctx.moveTo(0, y);
    ctx.lineTo(map.w, y);
  }
  ctx.stroke();
  ctx.restore();
}

export function tokenRadius(grid, t) {
  return (t.size * grid.size) / 2;
}

function drawToken(ctx, grid, t, img, { gm, selected, px, alpha = 1 }) {
  const r = tokenRadius(grid, t) * 0.92;
  ctx.save();
  ctx.globalAlpha = alpha * (t.hidden && gm ? 0.45 : 1);
  if (ctx.globalAlpha <= 0) return ctx.restore();

  ctx.beginPath();
  ctx.arc(t.x, t.y, r, 0, Math.PI * 2);
  ctx.fillStyle = t.color;
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 6;
  ctx.fill();
  ctx.shadowBlur = 0;

  if (img) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(t.x, t.y, r * 0.9, 0, Math.PI * 2);
    ctx.clip();
    const s = Math.max((r * 1.8) / img.width, (r * 1.8) / img.height);
    ctx.drawImage(img, t.x - (img.width * s) / 2, t.y - (img.height * s) / 2, img.width * s, img.height * s);
    ctx.restore();
  } else if (t.name) {
    ctx.fillStyle = contrastText(t.color);
    ctx.font = `bold ${r * 0.8}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(initials(t.name), t.x, t.y + r * 0.04);
  }

  ctx.lineWidth = Math.max(2 * px, r * 0.08);
  ctx.strokeStyle = selected ? '#ffd34d' : 'rgba(0,0,0,0.75)';
  if (t.hidden && gm) ctx.setLineDash([r * 0.25, r * 0.15]);
  ctx.beginPath();
  ctx.arc(t.x, t.y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  if (t.name && (gm || t.showName)) {
    const fs = Math.max(11 * px, Math.min(r * 0.45, 18 * px));
    ctx.font = `600 ${fs}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const tw = ctx.measureText(t.name).width;
    const y = t.y + r + 3 * px;
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillRect(t.x - tw / 2 - 4 * px, y - 1 * px, tw + 8 * px, fs + 4 * px);
    ctx.fillStyle = '#fff';
    ctx.fillText(t.name, t.x, y + 1 * px);
  }

  if (t.condition) {
    ctx.fillStyle = '#c0392b';
    ctx.beginPath();
    ctx.arc(t.x + r * 0.72, t.y - r * 0.72, r * 0.26, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function initials(name) {
  const parts = name.trim().split(/\s+/);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase();
}

function contrastText(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  const lum = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum > 150 ? '#111' : '#fff';
}

function drawMeasure(ctx, grid, m, px) {
  ctx.save();
  ctx.strokeStyle = '#ffd34d';
  ctx.fillStyle = '#ffd34d';
  ctx.lineWidth = 3 * px;
  ctx.setLineDash([10 * px, 6 * px]);
  ctx.beginPath();
  ctx.moveTo(m.x1, m.y1);
  ctx.lineTo(m.x2, m.y2);
  ctx.stroke();
  ctx.setLineDash([]);
  for (const [x, y] of [[m.x1, m.y1], [m.x2, m.y2]]) {
    ctx.beginPath();
    ctx.arc(x, y, 5 * px, 0, Math.PI * 2);
    ctx.fill();
  }
  const label = measure(grid, m.x1, m.y1, m.x2, m.y2);
  const fs = 18 * px;
  ctx.font = `bold ${fs}px system-ui, sans-serif`;
  const tw = ctx.measureText(label).width;
  const lx = m.x2 + 12 * px, ly = m.y2 - 12 * px - fs;
  ctx.fillStyle = 'rgba(0,0,0,0.8)';
  ctx.fillRect(lx - 6 * px, ly - 4 * px, tw + 12 * px, fs + 8 * px);
  ctx.fillStyle = '#ffd34d';
  ctx.textBaseline = 'top';
  ctx.fillText(label, lx, ly);
  ctx.restore();
}

function drawPings(ctx, pings, px, cell) {
  const now = performance.now();
  for (const p of pings) {
    const k = (now - p.t0) / 1600;
    if (k > 1) continue;
    ctx.save();
    ctx.strokeStyle = p.color || '#ff4d4d';
    for (const off of [0, 0.25, 0.5]) {
      const kk = k - off;
      if (kk < 0 || kk > 0.5 + off) continue;
      ctx.globalAlpha = Math.max(0, 1 - kk * 1.6);
      ctx.lineWidth = 4 * px;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(cell * 0.3, 20 * px) + kk * Math.max(cell * 2, 120 * px), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawPlayerRect(ctx, pts, px, label = '') {
  ctx.save();
  // dim everything outside what the players see
  ctx.beginPath();
  ctx.rect(-1e6, -1e6, 2e6, 2e6);
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.fill('evenodd');
  ctx.strokeStyle = '#4da3ff';
  ctx.lineWidth = 2 * px;
  ctx.setLineDash([12 * px, 6 * px]);
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);
  // mark the "top" edge of the player screen so rotation is obvious
  const mx = (pts[0].x + pts[1].x) / 2, my = (pts[0].y + pts[1].y) / 2;
  ctx.font = `600 ${13 * px}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const text = '▲ player view' + label;
  const tw = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(10, 14, 22, 0.8)'; // dark backing so the label reads on light maps
  ctx.beginPath();
  ctx.roundRect(mx - tw / 2 - 6 * px, my + 1 * px, tw + 12 * px, 19 * px, 4 * px);
  ctx.fill();
  ctx.fillStyle = '#4da3ff';
  ctx.fillText(text, mx, my + 4 * px);
  ctx.restore();
}

/* ---------- Effects: templates, image/video overlays, lights ---------- */

export const TEMPLATE_SHAPES = { circle: 'Circle / sphere', cone: 'Cone', line: 'Line', square: 'Cube / square' };

// Point in an effect's local (unrotated) frame.
function toLocal(e, p) {
  const a = (-(e.rot || 0) * Math.PI) / 180;
  const dx = p.x - e.x, dy = p.y - e.y;
  return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
}

function effectImageSize(e, img) {
  if (e.h) return { w: e.w, h: e.h };
  const s = img ? mediaSize(img) : { w: 1, h: 1 };
  return { w: e.w, h: (e.w * s.h) / s.w };
}

function templatePath(ctx, grid, e) {
  const L = ftToPx(grid, e.size);
  ctx.beginPath();
  switch (e.shape) {
    case 'circle': ctx.arc(0, 0, L, 0, Math.PI * 2); break;
    case 'square': ctx.rect(-L / 2, -L / 2, L, L); break;
    case 'cone': ctx.moveTo(0, 0); ctx.lineTo(L, -L / 2); ctx.lineTo(L, L / 2); ctx.closePath(); break;
    case 'line': { const W = ftToPx(grid, e.width || 5); ctx.rect(0, -W / 2, L, W); break; }
  }
}

export function hitEffect(grid, e, img, p, px) {
  const l = toLocal(e, p);
  if (e.type === 'light') return Math.hypot(l.x, l.y) <= 14 * px;
  if (e.type === 'image') {
    const { w, h } = effectImageSize(e, img);
    return Math.abs(l.x) <= w / 2 && Math.abs(l.y) <= h / 2;
  }
  const L = ftToPx(grid, e.size);
  switch (e.shape) {
    case 'circle': return Math.hypot(l.x, l.y) <= L;
    case 'square': return Math.abs(l.x) <= L / 2 && Math.abs(l.y) <= L / 2;
    case 'cone': return l.x >= 0 && l.x <= L && Math.abs(l.y) <= l.x / 2;
    case 'line': return l.x >= 0 && l.x <= L && Math.abs(l.y) <= ftToPx(grid, e.width || 5) / 2;
  }
  return false;
}

/* ---------- Area outline of image effects ---------- */
// An area effect (e.g. an aura 6 squares across) covers the squares/hexes whose centres are inside its circle,
// like Foundry's template highlight; 'square' covers its whole box. 'none' = just the picture's box.
// Auto: round-ish pictures are circles, long ones (beams, lines) are just a box.
export function effectArea(e, img) {
  if (e.area) return e.area;
  const s = img ? mediaSize(img) : null;
  const k = s?.w ? s.h / s.w : 1;
  return k > 0.85 && k < 1.18 ? 'circle' : 'none';
}

export function areaCells(grid, cx, cy, w, h, area) {
  const eps = grid.size * 0.01;
  const inside = area === 'circle'
    ? (x, y) => Math.hypot(x - cx, y - cy) <= w / 2 + eps
    : (x, y) => Math.abs(x - cx) <= w / 2 + eps && Math.abs(y - cy) <= h / 2 + eps;
  const g = grid.size;
  const x1 = cx - w / 2 - g, x2 = cx + w / 2 + g, y1 = cy - h / 2 - g, y2 = cy + h / 2 + g;
  if (isHex(grid)) return hexesInRect(grid, x1, y1, x2, y2).filter((c) => inside(c.x, c.y));
  const out = [];
  for (let i = Math.floor((x1 - grid.ox) / g); i <= Math.ceil((x2 - grid.ox) / g); i++) {
    for (let j = Math.floor((y1 - grid.oy) / g); j <= Math.ceil((y2 - grid.oy) / g); j++) {
      const x = grid.ox + (i + 0.5) * g, y = grid.oy + (j + 0.5) * g;
      if (inside(x, y)) out.push({ x, y });
    }
  }
  return out;
}

// Outer edges of a set of cells: edges shared by two cells cancel out.
export function areaOutline(grid, cells) {
  const edges = new Map();
  const g = grid.size / 2;
  for (const c of cells) {
    const p = isHex(grid) ? hexCorners(grid, c.x, c.y) : [c.x - g, c.y - g, c.x + g, c.y - g, c.x + g, c.y + g, c.x - g, c.y + g];
    const n = p.length / 2;
    for (let k = 0; k < n; k++) {
      const ax = p[2 * k], ay = p[2 * k + 1], bx = p[(2 * k + 2) % p.length], by = p[(2 * k + 3) % p.length];
      const key = `${Math.round((ax + bx) * 2)},${Math.round((ay + by) * 2)}`;
      edges.set(key, edges.has(key) ? null : [ax, ay, bx, by]);
    }
  }
  return [...edges.values()].filter(Boolean);
}

// Dashed outline of the area an effect of w×h map px centred at (cx, cy) covers. Returns false if none.
export function drawArea(ctx, grid, cx, cy, w, h, area, px, color) {
  if (area === 'none') return false;
  const segs = areaOutline(grid, areaCells(grid, cx, cy, w, h, area));
  if (!segs.length) return false;
  ctx.save();
  ctx.lineWidth = 2 * px;
  ctx.strokeStyle = color;
  ctx.setLineDash([8 * px, 5 * px]);
  ctx.beginPath();
  for (const [ax, ay, bx, by] of segs) { ctx.moveTo(ax, ay); ctx.lineTo(bx, by); }
  ctx.stroke();
  ctx.restore();
  return true;
}

function drawEffect(ctx, grid, e, img, { gm, selected, px }) {
  const ghost = e.hidden && gm;
  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.rotate(((e.rot || 0) * Math.PI) / 180);

  if (e.type === 'template') {
    templatePath(ctx, grid, e);
    ctx.globalAlpha = e.opacity * (ghost ? 0.5 : 1);
    ctx.fillStyle = e.color;
    ctx.fill();
    ctx.globalAlpha = ghost ? 0.5 : 0.9;
    ctx.lineWidth = 2 * px;
    ctx.strokeStyle = selected ? '#ffd34d' : e.color;
    if (ghost) ctx.setLineDash([8 * px, 5 * px]);
    ctx.stroke();
  } else if (e.type === 'image') {
    const { w, h } = effectImageSize(e, img);
    if (img) {
      ctx.globalAlpha = e.opacity * (ghost ? 0.5 : 1);
      ctx.globalCompositeOperation = e.blend || 'source-over';
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (gm && (selected || ghost)) {
      ctx.globalAlpha = 1;
      const color = selected ? '#ffd34d' : 'rgba(255,255,255,0.5)';
      const rot = ((e.rot || 0) * Math.PI) / 180;
      const turned = Math.abs(((e.rot || 0) % 180) - 90) < 1;
      ctx.rotate(-rot); // the area follows the grid, not the picture's rotation
      ctx.translate(-e.x, -e.y);
      const drawn = drawArea(ctx, grid, e.x, e.y, turned ? h : w, turned ? w : h, effectArea(e, img), px, color);
      ctx.translate(e.x, e.y);
      ctx.rotate(rot);
      if (!drawn) {
        ctx.lineWidth = 2 * px;
        ctx.strokeStyle = color;
        ctx.setLineDash([8 * px, 5 * px]);
        ctx.strokeRect(-w / 2, -h / 2, w, h);
      }
    }
  } else if (e.type === 'light' && gm) {
    if (selected) {
      ctx.lineWidth = 1.5 * px;
      ctx.setLineDash([6 * px, 6 * px]);
      ctx.strokeStyle = e.color;
      for (const r of [e.bright, e.dim]) {
        if (!r) continue;
        ctx.beginPath();
        ctx.arc(0, 0, ftToPx(grid, r), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = ghost ? 0.5 : 1;
    ctx.fillStyle = e.color;
    ctx.strokeStyle = selected ? '#ffd34d' : '#000';
    ctx.lineWidth = 2 * px;
    ctx.beginPath();
    ctx.arc(0, 0, 9 * px, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      ctx.moveTo(Math.cos(a) * 11 * px, Math.sin(a) * 11 * px);
      ctx.lineTo(Math.cos(a) * 15 * px, Math.sin(a) * 15 * px);
    }
    ctx.strokeStyle = e.color;
    ctx.stroke();
  }
  ctx.restore();

  if (e.type === 'template' && e.showLabel !== false) {
    const L = ftToPx(grid, e.size);
    const a = ((e.rot || 0) * Math.PI) / 180;
    const along = e.shape === 'cone' || e.shape === 'line' ? L / 2 : 0;
    const lx = e.x + Math.cos(a) * along, ly = e.y + Math.sin(a) * along;
    const text = `${e.size} ft`;
    const fs = 14 * px;
    ctx.save();
    ctx.font = `bold ${fs}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(text).width;
    ctx.globalAlpha = ghost ? 0.5 : 1;
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillRect(lx - tw / 2 - 5 * px, ly - fs / 2 - 3 * px, tw + 10 * px, fs + 6 * px);
    ctx.fillStyle = '#fff';
    ctx.fillText(text, lx, ly);
    ctx.restore();
  }
}

/* ---------- Darkness & light ---------- */

let lightCanvas = null;

// steady: no flicker and nothing hidden from the players (for working out what they can see)
function collectLights(scene, time, steady = false) {
  const out = [];
  const add = (x, y, l, seed) => {
    if (!l || !l.dim) return;
    let f = 1;
    if (l.flicker && !steady) f = 1 + 0.045 * Math.sin(time * 0.009 + seed) + 0.03 * Math.sin(time * 0.023 + seed * 2.3);
    const base = ftToPx(scene.grid, Math.max(l.dim, l.bright)); // steady radius: shadow shapes are cached on it
    out.push({ x, y, base, dim: base * f, bright: ftToPx(scene.grid, l.bright) * f, color: l.color || '#ffffff' });
  };
  scene.effects.forEach((e, i) => e.type === 'light' && !(steady && e.hidden) && add(e.x, e.y, e, i * 7.1));
  // a hidden token's light counts for party vision only if it is one of the party's eyes (a seer)
  scene.tokens.forEach((t, i) => t.light && !(steady && t.hidden && !hasVision(t)) && add(t.x, t.y, LIGHT_PRESETS[t.light], i * 3.7 + 1));
  (scene.seers || []).forEach((t, i) => t.light && add(t.x, t.y, LIGHT_PRESETS[t.light], i * 5.3 + 2));
  return out;
}

const k1 = (v) => v.toFixed(1);

// What the PCs can see together (party vision), as regions for canSee / fillRegions.
// In daylight: each PC's line of sight. In darkness: line of sight within the PC's vision
// range, plus every lit area the PC has line of sight to.
export function sightRegions(scene) {
  if (!scene.map) return [];
  const bounds = { x: 0, y: 0, w: scene.map.w, h: scene.map.h };
  const rev = scene.wallsRev || 0;
  const los = (t) => cachedPolygon(`s:${k1(t.x)},${k1(t.y)}:${rev}`, () => visibilityPolygon(t.x, t.y, scene.walls, bounds));
  const pcs = visionSources(scene);
  if (!isDark(scene)) return pcs.map((t) => [los(t)]);

  const lit = collectLights(scene, 0, true).map((L) =>
    cachedPolygon(`lr:${k1(L.x)},${k1(L.y)},${k1(L.dim)}:${rev}`, () => visibilityPolygon(L.x, L.y, scene.walls, bounds, L.dim, 'light')));
  const regions = [];
  for (const t of pcs) {
    const r = ftToPx(scene.grid, tokenVisionFt(t));
    if (r > 0) regions.push([visionRangePolygon(scene, t, r, bounds)]);
    if (lit.length) {
      const sight = los(t);
      for (const p of lit) regions.push([sight, p]);
    }
  }
  return regions;
}

function visionRangePolygon(scene, t, r, bounds) {
  return cachedPolygon(`v:${k1(t.x)},${k1(t.y)},${k1(r)}:${scene.wallsRev || 0}`, () => visibilityPolygon(t.x, t.y, scene.walls, bounds, r));
}

function drawLighting(ctx, scene, camera, w, h, dpr, gm, time) {
  const W = ctx.canvas.width, H = ctx.canvas.height;
  lightCanvas ||= document.createElement('canvas');
  if (lightCanvas.width !== W || lightCanvas.height !== H) {
    lightCanvas.width = W;
    lightCanvas.height = H;
  }
  const l = lightCanvas.getContext('2d');
  l.setTransform(1, 0, 0, 1, 0, 0);
  l.globalCompositeOperation = 'copy';
  l.globalAlpha = scene.atmosphere.darkness;
  l.fillStyle = scene.atmosphere.darkColor || '#03050c';
  l.fillRect(0, 0, W, H);
  l.globalAlpha = 1;
  l.globalCompositeOperation = 'destination-out';
  l.setTransform(dpr, 0, 0, dpr, 0, 0);
  camera.apply(l, w, h);

  const lights = collectLights(scene, time);
  const bounds = { x: 0, y: 0, w: scene.map.w, h: scene.map.h };
  for (const L of lights) {
    l.save();
    if (scene.walls.length) {
      // keyed on the steady radius so flickering doesn't recompute the shadows every frame (flicker < 10%)
      const poly = cachedPolygon(`l:${L.x.toFixed(1)},${L.y.toFixed(1)},${Math.round(L.base)}:${scene.wallsRev || 0}`,
        () => visibilityPolygon(L.x, L.y, scene.walls, bounds, L.base * 1.1, 'light'));
      l.beginPath();
      tracePolygon(l, poly);
      l.clip();
      L.poly = poly;
    }
    const g = l.createRadialGradient(L.x, L.y, 0, L.x, L.y, L.dim);
    const b = Math.min(0.98, L.bright / L.dim);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    if (b > 0) g.addColorStop(b, 'rgba(0,0,0,0.95)');
    g.addColorStop(Math.min(0.99, b + (1 - b) * 0.15), 'rgba(0,0,0,0.6)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    l.fillStyle = g;
    l.beginPath();
    l.arc(L.x, L.y, L.dim, 0, Math.PI * 2);
    l.fill();
    l.restore();
  }

  // Automatic fog: within a PC's vision range the darkness is lifted to dim light.
  if (scene.vision?.enabled && isDark(scene)) {
    l.globalAlpha = 0.7;
    l.fillStyle = '#000';
    for (const t of visionSources(scene)) {
      const r = ftToPx(scene.grid, tokenVisionFt(t));
      if (r <= 0) continue;
      const poly = visionRangePolygon(scene, t, r, bounds);
      if (poly.length < 6) continue;
      l.beginPath();
      tracePolygon(l, poly);
      l.fill();
    }
    l.globalAlpha = 1;
  }

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = gm ? 0.6 : 1;
  ctx.drawImage(lightCanvas, 0, 0);
  ctx.restore();

  // coloured glow from each light
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const L of lights) {
    if (/^#?f{6}$/i.test(L.color)) continue;
    const g = ctx.createRadialGradient(L.x, L.y, 0, L.x, L.y, L.dim);
    g.addColorStop(0, hexA(L.color, 0.22 * scene.atmosphere.darkness));
    g.addColorStop(1, hexA(L.color, 0));
    ctx.fillStyle = g;
    ctx.save();
    if (L.poly) { ctx.beginPath(); tracePolygon(ctx, L.poly); ctx.clip(); }
    ctx.beginPath();
    ctx.arc(L.x, L.y, L.dim, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function hexA(hex, a) {
  const n = parseInt(hex.replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/* ---------- Vision, walls, roofs ---------- */

let unseenCanvas = null;

// Player view: darken everything the PCs can't currently see. Areas never
// explored are already black from the fog mask.
function drawUnseen(ctx, scene, sight, camera, w, h, dpr) {
  const W = ctx.canvas.width, H = ctx.canvas.height;
  unseenCanvas ||= document.createElement('canvas');
  if (unseenCanvas.width !== W || unseenCanvas.height !== H) { unseenCanvas.width = W; unseenCanvas.height = H; }
  const u = unseenCanvas.getContext('2d');
  u.setTransform(1, 0, 0, 1, 0, 0);
  u.globalCompositeOperation = 'copy';
  u.fillStyle = scene.vision.explore ? 'rgba(0,0,0,0.6)' : '#000';
  u.fillRect(0, 0, W, H);
  u.globalCompositeOperation = 'destination-out';
  u.setTransform(dpr, 0, 0, dpr, 0, 0);
  camera.apply(u, w, h);
  u.fillStyle = '#000';
  fillRegions(u, sight);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(unseenCanvas, 0, 0);
  ctx.restore();
}

function roofAlpha(scene, e, img) {
  // Overhead tiles disappear while a visible PC stands under them (like Foundry).
  const under = visionSources(scene).some((t) => hitEffect(scene.grid, e, img, t, 0));
  return under ? 0 : 1;
}

export const doorAt = (w) => ({ x: (w.x1 + w.x2) / 2, y: (w.y1 + w.y2) / 2 });

export const wallColor = (w) =>
  w.door === 2 ? '#b57cff' : w.door ? '#ff9f43' : w.sight === false ? '#7ee2e2' : w.dir ? '#ff7eb6' : '#f2f2f2';

function drawWalls(ctx, walls, px, showAll, selected) {
  ctx.save();
  ctx.lineCap = 'round';
  if (showAll) {
    for (const w of walls) {
      const on = selected?.has(w.id);
      ctx.beginPath();
      ctx.moveTo(w.x1, w.y1);
      ctx.lineTo(w.x2, w.y2);
      ctx.lineWidth = (on ? 6 : 4) * px;
      ctx.strokeStyle = on ? '#ffd34d' : wallColor(w);
      ctx.globalAlpha = w.door && w.open ? 0.4 : 0.85;
      // dashed: lets vision through (window); dotted: blocks vision but lets light through
      ctx.setLineDash(w.sight === false ? [6 * px, 5 * px] : w.light === false ? [2 * px, 5 * px] : []);
      ctx.stroke();
      ctx.setLineDash([]);
      if (w.dir) drawWallArrow(ctx, w, px);
      if (!w.group || on) {
        ctx.beginPath();
        ctx.arc(w.x1, w.y1, 3 * px, 0, Math.PI * 2);
        ctx.arc(w.x2, w.y2, 3 * px, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
      }
    }
  }
  // Door controls: click to open/close.
  ctx.globalAlpha = 1;
  for (const w of walls) {
    if (!w.door) continue;
    const { x, y } = doorAt(w);
    const r = 10 * px;
    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    ctx.strokeStyle = w.door === 2 ? '#b57cff' : '#ff9f43';
    ctx.lineWidth = 2 * px;
    ctx.beginPath();
    ctx.roundRect(x - r, y - r, 2 * r, 2 * r, 3 * px);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle;
    if (w.open) {
      ctx.fillRect(x - r * 0.55, y - r * 0.6, r * 0.35, r * 1.2);
    } else {
      ctx.fillRect(x - r * 0.55, y - r * 0.6, r * 1.1, r * 1.2);
      ctx.fillStyle = '#000';
      ctx.beginPath();
      ctx.arc(x + r * 0.3, y, r * 0.12, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

// One-way wall: an arrow across the middle shows the direction vision and light pass through.
function drawWallArrow(ctx, w, px) {
  const len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1) || 1;
  let nx = -(w.y2 - w.y1) / len, ny = (w.x2 - w.x1) / len;
  const mx = (w.x1 + w.x2) / 2, my = (w.y1 + w.y2) / 2;
  // sources on side `dir` are blocked, so vision passes from the other side towards `dir`
  if (wallSide(w, mx + nx, my + ny) !== w.dir) { nx = -nx; ny = -ny; }
  const a = 9 * px, ux = ny, uy = -nx; // ux, uy: along the wall
  const tx = mx + nx * a, ty = my + ny * a; // arrow tip
  ctx.beginPath();
  ctx.moveTo(mx - nx * a, my - ny * a);
  ctx.lineTo(tx, ty);
  ctx.moveTo(tx - (nx - ux) * a * 0.6, ty - (ny - uy) * a * 0.6);
  ctx.lineTo(tx, ty);
  ctx.lineTo(tx - (nx + ux) * a * 0.6, ty - (ny + uy) * a * 0.6);
  ctx.lineWidth = 2.5 * px;
  ctx.globalAlpha = 1;
  ctx.stroke();
}

/* ---------- Weather (screen-space particles, clipped to the map) ---------- */

const rnd = (i, k) => {
  const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

function drawWeather(ctx, scene, w, h, dpr, time) {
  const { weather, intensity } = scene.atmosphere;
  const t = time / 1000;
  const area = Math.max(0.3, (w * h) / (1920 * 1080));
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, scene.map.w, scene.map.h);
  ctx.clip();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (weather === 'rain') {
    ctx.fillStyle = `rgba(20,30,50,${0.18 * intensity})`;
    ctx.fillRect(0, 0, w, h);
    const n = Math.round(400 * intensity * area);
    ctx.strokeStyle = 'rgba(190,210,255,0.4)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const speed = 900 + rnd(i, 3) * 500;
      const y = ((rnd(i, 2) * (h + 80) + t * speed) % (h + 80)) - 40;
      const x = ((rnd(i, 1) * (w + 200) + y * 0.18) % (w + 200)) - 100;
      ctx.moveTo(x, y);
      ctx.lineTo(x + 3, y + 16);
    }
    ctx.stroke();
  } else if (weather === 'snow') {
    const n = Math.round(260 * intensity * area);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    for (let i = 0; i < n; i++) {
      const speed = 35 + rnd(i, 3) * 60;
      const y = ((rnd(i, 2) * (h + 20) + t * speed) % (h + 20)) - 10;
      const x = rnd(i, 1) * w + Math.sin(t * (0.5 + rnd(i, 4)) + i) * 25;
      ctx.beginPath();
      ctx.arc(x, y, 1.2 + rnd(i, 5) * 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (weather === 'fog') {
    const R = Math.max(w, h) * 0.4;
    for (let i = 0; i < 9; i++) {
      const sp = 8 + rnd(i, 3) * 18;
      const x = ((rnd(i, 1) * (w + 2 * R) + t * sp) % (w + 2 * R)) - R;
      const y = rnd(i, 2) * h + Math.sin(t * 0.1 + i) * 30;
      const g = ctx.createRadialGradient(x, y, 0, x, y, R);
      g.addColorStop(0, `rgba(215,222,232,${0.28 * intensity})`);
      g.addColorStop(1, 'rgba(215,222,232,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - R, y - R, 2 * R, 2 * R);
    }
  } else if (weather === 'embers') {
    const n = Math.round(120 * intensity * area);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < n; i++) {
      const speed = 25 + rnd(i, 3) * 50;
      const y = h - (((rnd(i, 2) * (h + 20) + t * speed) % (h + 20)) - 10);
      const x = rnd(i, 1) * w + Math.sin(t * (0.8 + rnd(i, 4)) + i) * 18;
      const a = 0.4 + 0.6 * Math.abs(Math.sin(t * 3 + i));
      ctx.fillStyle = `rgba(255,${120 + Math.round(rnd(i, 6) * 60)},40,${a})`;
      ctx.beginPath();
      ctx.arc(x, y, 1 + rnd(i, 5) * 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/* ---------- Canvas sizing ---------- */

export function fitCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return { w: r.width, h: r.height };
}
