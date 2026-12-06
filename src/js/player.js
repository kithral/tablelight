// Player display: renders exactly what the GM sends, nothing else.
import { Camera, Fog, render, fitCanvas, decodeMedia, disposeMedia, sceneAnimates } from './board.js';
import { createTransport } from './transport.js';
import { CoverLayer } from './cover.js';

const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const blackoutEl = document.getElementById('blackout');
const waitingEl = document.getElementById('waiting');
const measureBarEl = document.getElementById('measureBar');
const simLabelEl = document.getElementById('simLabel');

// Simulated TV (GM's "Simulate the TV"): draw exactly what a w×h CSS px TV would show,
// scaled down to fit this window. null = normal (this window is the player screen).
let sim = null;
function layoutSim() {
  document.body.classList.toggle('sim', !!sim);
  simLabelEl.hidden = !sim;
  if (!sim) {
    canvas.style.cssText = '';
    return;
  }
  const W = innerWidth, H = innerHeight - 30; // room for the label
  const k = Math.min(W / sim.w, H / sim.h, 1);
  const w = Math.floor(sim.w * k), h = Math.floor(sim.h * k);
  Object.assign(canvas.style, { width: `${w}px`, height: `${h}px`, left: `${Math.floor((W - w) / 2)}px`, top: `${Math.floor((H - h) / 2)}px` });
  simLabelEl.textContent = `${sim.label} — shown at ${Math.round(k * 100)}% size`;
}
addEventListener('resize', () => { layoutSim(); dirty = true; });
const net = createTransport('player');
const cover = new CoverLayer(document.getElementById('cover'));
const coverImage = (c) => (c?.assetId ? images.get(c.assetId) : null);

const FADE_MS = 600;

let scene = null;
const images = new Map();
const fog = new Fog();
const camera = new Camera();
let pings = [];
let measureLine = null;
let dirty = true;
const fadeIn = new Map(); // token id -> start time
let ghosts = []; // tokens fading out: { ...token, _t0 }

async function addAsset(id, asset) {
  if (images.has(id)) return;
  images.set(id, null);
  try {
    images.set(id, await decodeMedia(asset));
  } catch (err) {
    console.warn('Could not decode asset', id, err);
  }
  dirty = true;
}

// The camera glides to each new view so moving the player view slides the map instead of jumping.
let viewTarget = null;
function setView(v, snap = false) {
  const far = Math.hypot(v.cx - camera.cx, v.cy - camera.cy) * v.scale > 3 * Math.hypot(innerWidth, innerHeight);
  viewTarget = { cx: v.cx, cy: v.cy, scale: v.scale };
  camera.rot = v.rot;
  if (snap || far || !viewTarget.scale) Object.assign(camera, viewTarget);
  dirty = true;
}

function easeView(dt) {
  if (!viewTarget) return false;
  const k = 1 - Math.exp(-dt / 90); // ~90 ms time constant
  let moving = false;
  for (const key of ['cx', 'cy', 'scale']) {
    const d = viewTarget[key] - camera[key];
    const eps = key === 'scale' ? 1e-4 * viewTarget.scale : 0.05 / viewTarget.scale;
    if (Math.abs(d) <= eps) camera[key] = viewTarget[key];
    else { camera[key] += d * k; moving = true; }
  }
  return moving;
}

function setTokens(tokens) {
  const now = performance.now();
  const before = new Map(scene.tokens.map((t) => [t.id, t]));
  const after = new Set(tokens.map((t) => t.id));
  for (const t of tokens) if (!before.has(t.id)) fadeIn.set(t.id, now);
  for (const [id, t] of before) if (!after.has(id)) ghosts.push({ ...t, _t0: now });
  scene.tokens = tokens;
}

// Messages are applied strictly in order, even though some need async decoding.
let queue = Promise.resolve();
net.on((msg) => {
  queue = queue.then(() => handle(msg)).catch((err) => console.error(err));
});

async function handle(msg) {
  switch (msg.t) {
    case 'full': {
      for (const m of images.values()) disposeMedia(m);
      images.clear();
      fadeIn.clear();
      ghosts = [];
      for (const [id, a] of Object.entries(msg.assets)) await addAsset(id, a);
      scene = msg.scene;
      if (scene.map) {
        if (msg.fog) await fog.loadBytes(msg.fog, scene.map.w, scene.map.h);
        else fog.reset(scene.map.w, scene.map.h, true);
      }
      setView(scene.view, true);
      sim = msg.simulate || null;
      layoutSim();
      blackoutEl.hidden = !msg.blackout;
      waitingEl.hidden = true;
      if (msg.coverShown) cover.show(scene.cover, coverImage(scene.cover), false);
      else if (!cover.busy) cover.hide();
      break;
    }
    case 'cover':
      if (scene) scene.cover = msg.cover;
      if (msg.show) cover.show(msg.cover, coverImage(msg.cover), true);
      else cover.hide();
      waitingEl.hidden = true;
      break;
    case 'reveal':
      cover.reveal(msg.anim, msg.duration);
      break;
    case 'assets':
      for (const [id, a] of Object.entries(msg.assets)) await addAsset(id, a);
      break;
    case 'objects':
      if (!scene) break;
      setTokens(msg.tokens);
      scene.seers = msg.seers || [];
      scene.effects = msg.effects;
      break;
    case 'patch':
      if (scene) Object.assign(scene, msg.patch);
      break;
    case 'fogop':
      if (scene?.map) fog.apply(msg.op);
      break;
    case 'fogfull':
      if (scene?.map) await fog.loadBytes(msg.fog, scene.map.w, scene.map.h);
      break;
    case 'view':
      if (scene) scene.view = msg.view;
      setView(msg.view);
      break;
    case 'ping':
      pings.push({ ...msg, t0: performance.now() });
      break;
    case 'measure':
      measureLine = msg.line;
      break;
    case 'blackout':
      blackoutEl.hidden = !msg.on;
      break;
    case 'simulate': // { tv: { w, h, label } | null }
      sim = msg.tv;
      layoutSim();
      reportSize();
      break;
    case 'measureBar': // { show, len }: len in CSS px
      measureBarEl.hidden = !msg.show;
      if (msg.len) measureBarEl.style.setProperty('--len', `${msg.len}px`);
      break;
  }
  dirty = true;
}

function reportSize() {
  if (sim) { // pretend to be the TV; no sw/sh, so the GM doesn't take this window's screen for the TV
    net.send({ t: 'size', w: sim.w, h: sim.h, sim: true });
    dirty = true;
    return;
  }
  const r = canvas.getBoundingClientRect();
  // w, h: CSS px of the view; sw, sh: the screen it's on (CSS px); dpr: physical px per CSS px
  net.send({ t: 'size', w: r.width, h: r.height, sw: screen.width, sh: screen.height, dpr: devicePixelRatio || 1 });
  dirty = true;
}
new ResizeObserver(reportSize).observe(canvas);

let lastFrame = performance.now();
function frame() {
  const now = performance.now();
  const gliding = easeView(Math.min(100, now - lastFrame));
  lastFrame = now;
  pings = pings.filter((p) => now - p.t0 < 1600);
  ghosts = ghosts.filter((g) => now - g._t0 < FADE_MS);
  for (const [id, t0] of fadeIn) if (now - t0 > FADE_MS) fadeIn.delete(id);
  const fading = fadeIn.size || ghosts.length;
  if (scene && (dirty || gliding || pings.length || fading || sceneAnimates(scene, images))) {
    const { w, h } = fitCanvas(canvas);
    for (const g of ghosts) g._alpha = 1 - (now - g._t0) / FADE_MS;
    // simulating: same view as the TV, scaled down to the letterboxed canvas
    const cam = sim ? new Camera(camera.cx, camera.cy, camera.scale * (w / sim.w), camera.rot) : camera;
    render(ctx, w, h, scene, {
      role: 'player', camera: cam, images, fog, pings, measureLine, time: now, ghosts,
      tokenAlpha: (t) => (fadeIn.has(t.id) ? Math.min(1, (now - fadeIn.get(t.id)) / FADE_MS) : 1),
    });
    dirty = false;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

function toggleFullscreen() {
  if (window.tabletop) window.tabletop.toggleFullscreen();
  else if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen();
}
addEventListener('keydown', (e) => {
  if (e.key === 'F11' || e.key === 'f') {
    e.preventDefault();
    toggleFullscreen();
  }
});
addEventListener('dblclick', toggleFullscreen);

// Hide the cursor when idle so it doesn't sit on the table display.
let cursorTimer;
addEventListener('mousemove', () => {
  document.body.classList.remove('idle');
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => document.body.classList.add('idle'), 2000);
});

addEventListener('pagehide', () => net.send({ t: 'bye' }));
net.send({ t: 'hello' });
reportSize();
