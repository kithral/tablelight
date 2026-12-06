// GM screen: full control of the scene; pushes a filtered view to the player display.
import {
  Camera, Fog, render, fitCanvas, emptyScene, defaultGrid, defaultAtmosphere, uid,
  defaultCover, snapToken, cellCenter, tokenRadius, decodeMedia, mediaSize, disposeMedia, sceneAnimates,
  hitEffect, effectArea, drawArea, doorAt, wallColor, sightRegions, tokenVisionFt, DEFAULT_VISION_FT, LIGHT_PRESETS, TEMPLATE_SHAPES, isHex, hexesInRect, hexCorners, hexCenter,
} from './board.js';
import { distToSegment, hasVision } from './vision.js';
import { createTransport } from './transport.js';
import { REVEAL_ANIMS } from './cover.js';
import { parseUvtt, parseFoundryScene, isUvttName } from './importers.js';
import * as store from './storage.js';

const $ = (id) => document.getElementById(id);
const canvas = $('board');
const ctx = canvas.getContext('2d');
const stage = $('stage');
const net = createTransport('gm');

/* ---------- State ---------- */

let scene = emptyScene();
let assets = new Map(); // id -> { mime, bytes }
const images = new Map(); // id -> ImageBitmap | HTMLImageElement | HTMLVideoElement
const fog = new Fog();
const camera = new Camera();
let viewSize = { w: 1, h: 1 };
let playerSize = { w: 1920, h: 1080 }; // last known (saved in prefs), so the view box shows before connecting
let playerScreen = null; // the player screen (the TV): { w, h } in physical pixels, dpr. Saved in prefs.
let liveDpr = 1; // display scaling of the player window right now
let playerConnected = false;
let blackout = false;
let coverShown = false;
let sentAssets = new Set();
let fogHistory = [];
let tool = 'select';
let sel = new Set(); // selected token / effect ids
let selWalls = new Set(); // selected wall ids
let chain = null; // wall being drawn: last point
let arcDraft = null; // curved wall waiting for its bulge: { a, b }
let pings = [];
let measureLine = null;
let preview = null; // overlay rect while dragging a box tool
let mouseMap = null; // last pointer position in map coords
let dirty = true;

const prefs = JSON.parse(localStorage.getItem('tabletop-prefs') || '{}');
const pref = (k, d) => (k in prefs ? prefs[k] : d);
const setPref = (k, v) => { prefs[k] = v; localStorage.setItem('tabletop-prefs', JSON.stringify(prefs)); };
playerScreen = pref('playerRes', null);
const inchOn = () => !!pref('inchSquares', false); // 1-inch squares: one setting for every scene
const simOn = () => !!pref('simulateTv', false) && !!playerScreen;

const redraw = () => { dirty = true; };
const findToken = (id) => scene.tokens.find((t) => t.id === id);
const findEffect = (id) => scene.effects.find((e) => e.id === id);
const selTokens = () => scene.tokens.filter((t) => sel.has(t.id));
const selEffects = () => scene.effects.filter((e) => sel.has(e.id));

/* ---------- Sync to player ---------- */

// "Show tokens on the player screen" off = the players use minis: no tokens on the TV, but vision still works.
const playersSeeTokens = () => pref('playerTokens', true);
const visibleTokens = () => (playersSeeTokens() ? scene.tokens.filter((t) => !t.hidden) : []);
// The party's eyes the player display doesn't get as tokens (hidden, or minis mode): position and vision only.
const playerSeers = () => {
  const shown = new Set(visibleTokens().map((t) => t.id));
  return scene.tokens.filter((t) => hasVision(t) && !shown.has(t.id))
    .map((t) => ({ id: t.id, x: t.x, y: t.y, size: t.size, kind: 'pc', vision: true, visionRange: t.visionRange, light: t.light }));
};
const objectsMsg = () => ({ t: 'objects', tokens: visibleTokens(), effects: visibleEffects(), seers: playerSeers() });
const visibleEffects = () => scene.effects.filter((e) => !e.hidden);

function playerAssetIds() {
  const ids = new Set();
  if (scene.map) ids.add(scene.map.assetId);
  if (scene.cover.assetId) ids.add(scene.cover.assetId);
  for (const o of [...visibleTokens(), ...visibleEffects()]) if (o.assetId) ids.add(o.assetId);
  return ids;
}

function assetPayload(ids) {
  const out = {};
  for (const id of ids) {
    if (!assets.has(id)) continue;
    out[id] = assets.get(id);
    sentAssets.add(id);
  }
  return out;
}

function playerScene() {
  return { ...structuredClone(scene), tokens: visibleTokens(), seers: playerSeers(), effects: visibleEffects(), cover: coverPayload() };
}

async function sendFull() {
  if (!playerConnected) return;
  sentAssets = new Set();
  net.send({
    t: 'full',
    scene: playerScene(),
    assets: assetPayload(playerAssetIds()),
    fog: scene.map ? await fog.toBytes() : null,
    blackout,
    coverShown,
    simulate: simulatedTv(),
  });
}

function sendObjects() {
  if (!playerConnected) return;
  const missing = [...playerAssetIds()].filter((id) => !sentAssets.has(id));
  if (missing.length) net.send({ t: 'assets', assets: assetPayload(missing) });
  net.send(objectsMsg());
}

const send = (msg) => playerConnected && net.send(msg);
const sendPatch = (patch) => send({ t: 'patch', patch: structuredClone(patch) });
const sendView = () => send({ t: 'view', view: scene.view });

net.on((msg) => {
  switch (msg.t) {
    case 'hello':
      setConnected(true);
      sendFull();
      break;
    case 'size':
      playerSize = { w: msg.w, h: msg.h };
      liveDpr = msg.dpr || 1;
      // Only a fullscreen player window tells us the TV's resolution; a stray window elsewhere must not.
      if (msg.sw && msg.w >= msg.sw - 2 && msg.h >= msg.sh - 2) {
        playerScreen = { w: Math.round(msg.sw * msg.dpr), h: Math.round(msg.sh * msg.dpr), dpr: msg.dpr };
        setPref('playerRes', playerScreen);
        updateInchLock();
        syncScreenUi();
      }
      if (!playerConnected) sendFull();
      setConnected(true);
      redraw();
      break;
    case 'bye':
    case 'player-closed':
      setConnected(false);
      break;
  }
});

function setConnected(on) {
  playerConnected = on;
  const el = $('playerStatus');
  el.textContent = !on ? 'Player display: not connected'
    : simOn() ? `Player display: simulating the TV (${playerScreen.w}×${playerScreen.h})`
      : `Player display: connected (${Math.round(playerSize.w)}×${Math.round(playerSize.h)})`;
  el.className = 'status ' + (on ? 'on' : 'off');
  redraw(); // the view box switches between the live window and the saved TV size
}

/* ---------- Persistence ---------- */

let saveTimer = null;
function changed() {
  redraw();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 800);
}
async function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  await store.saveScene(scene, assets, scene.map ? await fog.toBytes() : null);
  refreshSceneList();
}

function normalizeScene(s) {
  const base = emptyScene();
  return {
    ...base, ...s,
    grid: { ...defaultGrid(), ...s.grid },
    atmosphere: { ...defaultAtmosphere(), ...s.atmosphere },
    vision: { ...base.vision, ...s.vision },
    cover: { ...defaultCover(), ...s.cover },
    effects: s.effects || [],
    walls: s.walls || [],
    view: { ...base.view, ...s.view },
  };
}

async function loadInto({ scene: s, assets: a, fogBytes }) {
  scene = normalizeScene(s);
  assets = a;
  for (const m of images.values()) disposeMedia(m);
  images.clear();
  const tokenOnly = tokenOnlyAssets();
  await Promise.all([...a].map(async ([id, asset]) => {
    try { images.set(id, await decodeMedia(asset, tokenOnly.has(id) ? tokenDecode(tokenOnly.get(id)) : undefined)); } catch (err) { console.warn('asset', id, err); }
  }));
  fogHistory = [];
  sel = new Set();
  selWalls = new Set();
  chain = null;
  arcDraft = null;
  if (scene.map) {
    if (fogBytes) await fog.loadBytes(fogBytes, scene.map.w, scene.map.h);
    else fog.reset(scene.map.w, scene.map.h, true);
  }
  fitGmCamera();
  syncUi();
  setPref('lastScene', scene.id);
  await sendFull();
  redraw();
}

async function switchScene(id) {
  if (saveTimer) await saveNow();
  const data = await store.loadScene(id);
  if (data) await loadInto(data);
  refreshSceneList();
}

async function newScene() {
  if (saveTimer) await saveNow();
  await loadInto({ scene: emptyScene(), assets: new Map(), fogBytes: null });
  await saveNow();
}

async function refreshSceneList() {
  const list = await store.listScenes();
  const ul = $('sceneList');
  ul.replaceChildren(...list.map((s) => {
    const li = document.createElement('li');
    li.className = s.id === scene.id ? 'active' : '';
    li.innerHTML = `<span class="name"></span><span class="meta"></span><button class="x" title="Delete scene">✕</button>`;
    li.querySelector('.name').textContent = s.name;
    li.querySelector('.meta').textContent = new Date(s.updated).toLocaleDateString();
    li.onclick = () => s.id !== scene.id && switchScene(s.id);
    li.querySelector('.x').onclick = async (e) => {
      e.stopPropagation();
      if (!confirm(`Delete scene “${s.name}”?`)) return;
      await store.deleteScene(s.id);
      if (s.id === scene.id) {
        const rest = await store.listScenes();
        if (rest.length) await switchScene(rest[0].id);
        else await newScene();
      }
      refreshSceneList();
    };
    return li;
  }));
}

/* ---------- Assets & maps ---------- */

// Token pictures (Foundry's are up to ~1500 px) are decoded at most 512 px per square of the token's size:
// a token is drawn ~150 px wide even zoomed in. The stored file stays full size.
const TOKEN_PX = 512;
const tokenDecode = (size = 1) => ({ maxSide: TOKEN_PX * Math.min(4, Math.max(1, Math.ceil(size))) });
function tokenOnlyAssets() {
  const other = new Set([scene.map?.assetId, scene.cover?.assetId, ...scene.effects.map((e) => e.assetId)]);
  const out = new Map(); // assetId -> largest token size using it
  for (const t of scene.tokens) if (t.assetId && !other.has(t.assetId)) out.set(t.assetId, Math.max(out.get(t.assetId) || 0, t.size || 1));
  return out;
}
// After a token grows, decode its picture larger if it was capped smaller.
async function redecodeToken(t) {
  const m = images.get(t.assetId);
  if (!m?.natural || m.k >= 1 || !assets.has(t.assetId)) return;
  const want = tokenDecode(tokenOnlyAssets().get(t.assetId) || t.size).maxSide;
  if (Math.max(m.width, m.height) >= Math.min(want, Math.max(m.natural.w, m.natural.h)) - 1) return;
  const fresh = await decodeMedia(assets.get(t.assetId), { maxSide: want });
  disposeMedia(images.get(t.assetId));
  images.set(t.assetId, fresh);
  redraw();
}

async function addAssetData(asset, opts) {
  const media = await decodeMedia(asset, opts);
  const id = uid();
  assets.set(id, asset);
  images.set(id, media);
  return { id, media, size: media.natural || mediaSize(media) };
}

const fileAsset = async (file) => ({ mime: file.type || guessMime(file.name), bytes: await file.arrayBuffer() });
const addAsset = async (file, opts) => addAssetData(await fileAsset(file), opts);

function guessMime(name) {
  const ext = name.split('.').pop().toLowerCase();
  return { webm: 'video/webm', mp4: 'video/mp4', m4v: 'video/mp4', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif' }[ext] || 'image/png';
}

async function setMapAsset(asset, name) {
  const { id, size } = await addAssetData(asset);
  if (scene.map) {
    const old = scene.map.assetId;
    assets.delete(old);
    disposeMedia(images.get(old));
    images.delete(old);
  }
  scene.map = { assetId: id, w: size.w, h: size.h };
  if (scene.name === 'Untitled scene' && name) scene.name = name;
  fog.reset(size.w, size.h, true);
  fogHistory = [];
  fitGmCamera();
  fitPlayerView(false);
}

async function loadMap(file) {
  try {
    if (isUvttName(file.name)) return await importUvtt(file);
    await setMapAsset(await fileAsset(file), file.name.replace(/\.[^.]+$/, ''));
    syncUi();
    await sendFull();
    changed();
  } catch (err) {
    alert('Could not load map: ' + err.message);
  }
}

async function importUvtt(file) {
  const data = parseUvtt(JSON.parse(await file.text()), file.name.replace(/\.[^.]+$/, ''));
  if (saveTimer) await saveNow();
  await loadInto({ scene: emptyScene(data.name), assets: new Map(), fogBytes: null });
  Object.assign(scene.grid, data.grid);
  await setMapAsset(data.mapAsset, data.name);
  scene.walls = data.walls;
  scene.wallsRev++;
  for (const l of data.lights) scene.effects.push(newLight(l));
  syncUi();
  await sendFull();
  await saveNow();
  flashHint(`Imported ${data.walls.length} walls and ${data.lights.length} lights. Set Fog of war to Auto to use them for line of sight.`, 7000);
}

/* ---------- Foundry VTT import ---------- */

async function importFoundry(files) {
  const jsonFile = files.find((f) => f.name.toLowerCase().endsWith('.json'));
  const others = files.filter((f) => f !== jsonFile);
  const json = JSON.parse(await jsonFile.text());
  const byName = new Map(others.map((f) => [f.name.toLowerCase(), f]));
  const resolve = async (src) => {
    if (window.tabletop) {
      const hit = await window.tabletop.foundryRead(src, pref('foundryDir', null));
      if (hit) return hit;
    }
    const base = decodeURIComponent(String(src).split(/[?#]/)[0].split('/').pop()).toLowerCase();
    const f = byName.get(base);
    return f ? fileAsset(f) : null;
  };
  const data = await parseFoundryScene(json, resolve);
  if (!data.mapAsset) {
    alert(`Couldn't find the map image “${data.mapSrc}”.\n\nImport again and select the scene .json together with the map image file` +
      (window.tabletop ? ', or set your Foundry Data folder in the Map panel.' : '.'));
    return;
  }
  if (saveTimer) await saveNow();
  await loadInto({ scene: emptyScene(data.name), assets: new Map(), fogBytes: null });
  Object.assign(scene.grid, data.grid);
  await setMapAsset(data.mapAsset, data.name);
  scene.walls = data.walls;
  scene.wallsRev++;
  scene.vision = data.vision;
  scene.atmosphere.darkness = Math.min(1, data.darkness * 0.9);
  for (const l of data.lights) scene.effects.push(newLight(l));
  for (const t of data.tiles) {
    const { id } = await addAssetData(t.asset);
    scene.effects.push({
      id: uid(), type: 'image', name: t.name || 'Tile', assetId: id, x: t.x, y: t.y, w: t.w, h: t.h, rot: t.rot,
      opacity: t.opacity, blend: 'source-over', layer: t.layer, hidden: t.hidden, locked: true,
    });
  }
  for (const t of $('foundryTokens').checked ? data.tokens : []) {
    const assetId = t.asset ? (await addAssetData(t.asset, tokenDecode(t.size)).catch(() => null))?.id : null;
    scene.tokens.push(newToken({ ...t, assetId, x: t.x, y: t.y }));
  }
  if (scene.vision.enabled) updateExploration();
  syncUi();
  await sendFull();
  await saveNow();
  const tokenNote = $('foundryTokens').checked ? `${data.tokens.length} tokens` : `tokens skipped (${data.tokens.length})`;
  const notes = [`Imported “${data.name}”: ${data.walls.length} walls, ${data.lights.length} lights, ${data.tiles.length} tiles, ${tokenNote}.`, ...data.warnings];
  flashHint(notes.join(' '), 9000);
}

async function chooseFoundryDir() {
  const dir = await window.tabletop.chooseDir();
  if (dir) { setPref('foundryDir', dir); showFoundryDir(); }
}

async function showFoundryDir() {
  const el = $('foundryDirInfo');
  if (!window.tabletop) { el.textContent = 'Select the scene .json together with its image files.'; return; }
  const dir = pref('foundryDir', null) || (await window.tabletop.foundryDir());
  el.innerHTML = '';
  el.append(dir ? `Foundry data: ${dir} ` : 'Foundry data folder not found; images can be selected with the .json. ');
  const b = document.createElement('a');
  b.href = '#';
  b.textContent = 'Change…';
  b.onclick = (e) => { e.preventDefault(); chooseFoundryDir(); };
  el.append(b);
}

/* ---------- Tokens ---------- */

const PC_COLORS = ['#3d7bd9', '#2f9e5b', '#8e44ad', '#d98e04', '#16a3a3', '#c2569c'];

function newToken(opts) {
  const kind = opts.kind || 'pc';
  const count = scene.tokens.filter((t) => t.kind === kind).length;
  return {
    id: uid(),
    kind,
    name: opts.name || (kind === 'pc' ? `PC ${count + 1}` : `Monster ${count + 1}`),
    color: opts.color || (kind === 'pc' ? PC_COLORS[count % PC_COLORS.length] : '#b83232'),
    size: opts.size || 1,
    hidden: opts.hidden ?? kind === 'npc',
    showName: kind === 'pc',
    condition: false,
    light: null,
    visionRange: opts.visionRange ?? DEFAULT_VISION_FT, // ft seen without light in darkness (auto fog)
    assetId: opts.assetId || null,
    x: opts.x,
    y: opts.y,
  };
}

function addToken(opts = {}) {
  const c = cellCenter(scene.grid, opts.x ?? camera.cx, opts.y ?? camera.cy);
  const t = newToken({ ...opts, ...c });
  while (scene.tokens.some((o) => Math.hypot(o.x - t.x, o.y - t.y) < 1)) t.x += scene.grid.size;
  scene.tokens.push(t);
  select([t.id]);
  objectsChanged();
  return t;
}

async function addTokensFromFiles(files, at) {
  let i = 0;
  for (const f of files) {
    if (!f.type.startsWith('image/')) continue;
    const { id } = await addAsset(f, tokenDecode());
    addToken({
      kind: 'npc', assetId: id, name: f.name.replace(/\.[^.]+$/, ''),
      x: (at?.x ?? camera.cx) + i++ * scene.grid.size, y: at?.y ?? camera.cy,
    });
  }
}

/* ---------- Effects ---------- */

const TEMPLATE_DEFAULT = { circle: 20, cone: 15, line: 30, square: 10 };

function newLight(l) {
  return {
    id: uid(), type: 'light', name: 'Light', x: l.x, y: l.y, rot: 0,
    bright: l.bright ?? 20, dim: l.dim ?? 40, color: l.color || '#ffcc88', flicker: !!l.flicker,
    layer: 'above', hidden: !!l.hidden, locked: false,
  };
}

async function addEffectsFromFiles(files, at) {
  let i = 0;
  for (const f of files) {
    try {
      const { id } = await addAsset(f);
      const w = scene.grid.size * 3;
      scene.effects.push({
        id: uid(), type: 'image', name: f.name.replace(/\.[^.]+$/, ''), assetId: id,
        x: (at?.x ?? camera.cx) + i++ * w * 0.5, y: at?.y ?? camera.cy, w, rot: 0, opacity: 1,
        blend: /fire|glow|light|magic|spark|flame|portal/i.test(f.name) ? 'screen' : 'source-over',
        layer: 'below', hidden: false, locked: false,
      });
      select([scene.effects.at(-1).id]);
    } catch (err) {
      alert(`Could not load ${f.name}: ${err.message}`);
    }
  }
  objectsChanged();
}

/* ---------- Effect snapping ---------- */

// Like tokens: an image effect's centre goes to a square's centre or a grid corner, per axis, depending
// on whether it is an odd or even number of squares across (hex grids: the hex centre). Alt = free.
const snapEffectsOn = () => pref('snapEffects', true);
function snapPoint(x, y, w, h) {
  const g = scene.grid;
  if (isHex(g)) return hexCenter(g, x, y);
  const gs = g.size;
  const axis = (v, o, px) => {
    const n = Math.round(px / gs);
    return n % 2 === 1 || n < 1 ? o + (Math.floor((v - o) / gs) + 0.5) * gs : o + Math.round((v - o) / gs) * gs;
  };
  return { x: axis(x, g.ox, w), y: axis(y, g.oy, h) };
}
function effectBox(e) {
  const m = images.get(e.assetId);
  const s = m ? mediaSize(m) : null;
  let w = e.w, h = e.h || (s?.w ? (e.w * s.h) / s.w : e.w);
  if (Math.abs(((e.rot || 0) % 180) - 90) < 1) [w, h] = [h, w];
  return { w, h };
}
function snapEffect(e) {
  if (e.type !== 'image' || !snapEffectsOn()) return;
  const { w, h } = effectBox(e);
  Object.assign(e, snapPoint(e.x, e.y, w, h));
}
// Where a library effect lands when placed at p: snapped unless Alt is held or snapping is off.
function libPlacePoint(item, media, p, free) {
  if (free || !snapEffectsOn()) return { x: p.x, y: p.y };
  const w = item.defaults.size * scene.grid.size;
  const s = media ? mediaSize(media) : null;
  return snapPoint(p.x, p.y, w, s?.w ? (w * s.h) / s.w : w);
}
let altDown = false;
addEventListener('keydown', (e) => { if (e.key === 'Alt') { altDown = true; if (tool === 'libPlace') redraw(); } });
addEventListener('keyup', (e) => { if (e.key === 'Alt') { altDown = false; if (tool === 'libPlace') redraw(); } });
addEventListener('blur', () => { altDown = false; });

/* ---------- Effects library ---------- */

let library = []; // records from storage.listLibrary()
let libSel = null; // id of the library item shown in the editor
let libArmed = null; // { item, media } while placing with a click
const libMedia = new Map(); // library id -> decoded media, for the placement preview
let linkedFolders = []; // desktop app: [{ id, path, exists }]
const LIB_SHOW = 240; // tiles rendered at once; search narrows the rest

const guessBlend = (name) => (/fire|glow|light|magic|spark|flame|portal|aura|lightning/i.test(name) ? 'screen' : 'source-over');
// "Fireball_01_Regular_Orange_800x800.webm" -> "Fireball 01 Regular Orange"
const tidyName = (file) => file.replace(/\.[^.]+$/, '').replace(/_\d+x\d+$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
// Linked files keep their words split for searching: "WitchBolt_01_Regular_Blue_30ft_1600x400" -> "Witch Bolt 01 Regular Blue 30ft"
const splitCamel = (t) => t.replace(/([a-z])([A-Z])/g, '$1 $2');
const fileTokens = (file) => file.replace(/\.[^.]+$/, '').replace(/_\d+x\d+$/i, '').split(/[_\s]+/).filter(Boolean);
const linkedName = (file) => fileTokens(file).map(splitCamel).join(' ');

/* Colour (and length) variants, named the JB2A way: Name_01_Regular_Blue_30ft. The colour is a word made of
   colour names (BluePurple, GreenToBlue), maybe after Regular/Dark/Light/Bright; the length is NNft.
   Effects that differ only in those are one tile with a colour picker. */
const COLOUR_CSS = {
  blue: '#3b82f6', green: '#22c55e', white: '#f4f4f5', red: '#ef4444', orange: '#f97316', yellow: '#facc15',
  purple: '#a855f7', pink: '#ec4899', grey: '#9ca3af', gray: '#9ca3af', black: '#18181b', teal: '#14b8a6',
  brown: '#92400e', cyan: '#22d3ee', gold: '#eab308', silver: '#cbd5e1', magenta: '#d946ef', violet: '#8b5cf6',
};
const COLOUR_MOD = new Set(['dark', 'light', 'to', 'rainbow']);
const COLOUR_QUAL = new Set(['regular', 'dark', 'light', 'bright', 'pale']);
const camelParts = (t) => t.match(/[A-Z][a-z]*|[a-z]+/g) || [];
function isColourToken(t) {
  const parts = camelParts(t);
  return parts.length > 0 && parts.join('') === t && parts.every((p) => COLOUR_CSS[p.toLowerCase()] || COLOUR_MOD.has(p.toLowerCase()))
    && parts.some((p) => COLOUR_CSS[p.toLowerCase()] || p.toLowerCase() === 'rainbow');
}
const variantCache = new Map();
function variantOf(item) {
  const src = item.link ? item.link.rel : `${item.category || ''}/${item.name}`;
  const hit = variantCache.get(item.id);
  if (hit && hit.src === src) return hit;
  const slash = src.lastIndexOf('/');
  const toks = fileTokens(src.slice(slash + 1));
  let colour = null, range = null;
  const ci = toks.findIndex((t, i) => i > 0 && isColourToken(t));
  const drop = new Set();
  if (ci > 0) {
    const q = ci > 1 && COLOUR_QUAL.has(toks[ci - 1].toLowerCase()) ? ci - 1 : ci;
    colour = toks.slice(q, ci + 1).filter((t) => t.toLowerCase() !== 'regular').map(splitCamel).join(' ');
    for (let i = q; i <= ci; i++) drop.add(i);
  }
  const ri = toks.findIndex((t) => /^\d+ft$/i.test(t));
  if (ri >= 0) { range = parseInt(toks[ri], 10); drop.add(ri); }
  const base = toks.filter((_, i) => !drop.has(i));
  const owner = item.link ? `${item.link.folder}:${src.slice(0, slash)}` : `own:${item.category || ''}`;
  const v = { src, key: drop.size ? `${owner}|${base.join('_').toLowerCase()}` : `item|${item.id}`, colour, range, base: base.map(splitCamel).join(' ') };
  variantCache.set(item.id, v);
  return v;
}
const variantLabel = (it) => { const v = variantOf(it); return [v.colour, v.range != null ? `${v.range} ft` : null].filter(Boolean).join(' · ') || it.name; };
function swatchCss(colour) {
  const cols = colour.split(' ').map((w) => COLOUR_CSS[w.toLowerCase()]).filter(Boolean);
  if (/rainbow/i.test(colour)) return 'conic-gradient(red, yellow, lime, cyan, blue, magenta, red)';
  const dark = /\bdark\b/i.test(colour), light = /\blight\b/i.test(colour);
  const tone = (c) => (dark ? `color-mix(in srgb, ${c} 60%, black)` : light ? `color-mix(in srgb, ${c} 60%, white)` : c);
  return cols.length > 1 ? `linear-gradient(135deg, ${cols.map(tone).join(', ')})` : tone(cols[0] || '#888');
}
// Members of the variant group an item belongs to (itself alone if none), sorted by colour then length.
function groupOf(item, pool = library) {
  const k = variantOf(item).key;
  return pool.filter((x) => variantOf(x).key === k).sort((a, b) => (variantOf(a).colour || '').localeCompare(variantOf(b).colour || '') || (variantOf(a).range ?? 0) - (variantOf(b).range ?? 0));
}
const groupName = (members) => (members.length > 1 ? members[0].groupName || variantOf(members[0]).base : members[0].name);
const libPicks = pref('libPicks', {}); // variant group key -> last used item id
const tidyCategory = (parts) => parts.map((p) => p.replace(/[_]+/g, ' ').trim()).filter(Boolean).join(' / ');
const folderName = (p) => p.split(/[\\/]/).filter(Boolean).slice(-2).join(' / ') || p; // "JB2A_DnD5e / Library"

// Small square thumbnail (data URL) of an image or a frame from a third of the way into a video.
async function makeThumb(media) {
  if (media instanceof HTMLVideoElement) {
    media.pause();
    if (media.duration > 0) {
      media.currentTime = media.duration / 3;
      await new Promise((r) => { media.onseeked = r; setTimeout(r, 1500); });
    }
  }
  const { w, h } = mediaSize(media);
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const k = Math.min(128 / w, 128 / h);
  c.getContext('2d').drawImage(media, (128 - w * k) / 2, (128 - h * k) / 2, w * k, h * k);
  return c.toDataURL('image/webp', 0.8);
}

async function addToLibrary({ name, mime, bytes, defaults, category = '' }) {
  const media = await decodeMedia({ mime, bytes });
  const rec = {
    id: uid(), name, category, mime, blob: new Blob([bytes], { type: mime }),
    thumb: await makeThumb(media), added: Date.now(),
    defaults: { size: 3, blend: guessBlend(name), layer: 'below', opacity: 1, ...defaults },
  };
  disposeMedia(media);
  await store.putLibraryItem(rec);
  return rec;
}

// The file of a library item: stored in the library, or read from its linked folder.
async function libraryAsset(item) {
  if (!item.link) return { mime: item.mime, bytes: await item.blob.arrayBuffer() };
  const a = window.tabletop?.libRead ? await window.tabletop.libRead(item.link.folder, item.link.rel) : null;
  if (!a) throw new Error(`“${item.link.rel}” was not found in its linked folder. Was it moved? Try Rescan.`);
  return a;
}

// Add image/video files; with a folder, the subfolder path becomes the category.
async function addLibraryFiles(files) {
  const media = files.filter((f) => /^(image|video)\//.test(f.type || guessMime(f.name)) || /\.(webm|mp4|m4v|png|jpe?g|webp|gif)$/i.test(f.name));
  if (!media.length) return flashHint('No images or videos found there.');
  let last = null, n = 0, failed = 0;
  for (const f of media) {
    flashHint(`Adding to the library: ${++n} of ${media.length}…`, 60000);
    const parts = (f.webkitRelativePath || '').split('/').slice(1, -1); // drop the chosen folder and the file name
    try {
      const a = await fileAsset(f);
      last = await addToLibrary({ name: tidyName(f.name), category: tidyCategory(parts), ...a });
    } catch (err) {
      failed++;
      console.warn('library', f.name, err);
    }
  }
  await refreshLibrary(last?.id ?? libSel);
  flashHint(`Added ${n - failed} effect${n - failed === 1 ? '' : 's'} to the library` + (failed ? ` (${failed} could not be read).` : '.'), 6000);
}

/* Linked folders (desktop app): the library keeps only a reference, the name/category and defaults.
   Record ids are stable per folder + path, so a rescan keeps the GM's edits. */
const linkedId = (folder, rel) => `lnk:${folder}:${rel}`;

async function syncLinkedFolder(folder) {
  const all = await window.tabletop.libScan(folder.id);
  if (!all) return { added: 0, removed: 0 };
  // Packs like JB2A ship "<name>_Thumb.webp" pictures: use them as tile pictures, not as effects.
  const isThumb = (r) => /_thumb\.[a-z0-9]+$/i.test(r);
  const thumbs = new Map(all.filter(isThumb).map((r) => [r.replace(/\.[^.]+$/, '').toLowerCase(), r]));
  // Longest name prefix with a _Thumb picture (one picture covers all lengths), in the file's folder or
  // up to two folders above it (JB2A keeps none in High_Res/ or Opacities/).
  const thumbFor = (rel) => {
    if (!/\.(webm|mp4|m4v)$/i.test(rel)) return null;
    const dirs = rel.split('/');
    const file = dirs.pop().replace(/\.[^.]+$/, '');
    for (let up = 0; up <= 2 && up <= dirs.length; up++) {
      const dir = dirs.slice(0, dirs.length - up).join('/');
      let stem = file;
      for (;;) {
        const t = thumbs.get(`${dir ? dir + '/' : ''}${stem}_thumb`.toLowerCase());
        if (t) return t;
        const i = stem.lastIndexOf('_');
        if (i <= 0) break;
        stem = stem.slice(0, i);
      }
    }
    return null;
  };
  const rels = all.filter((r) => !isThumb(r));
  const have = new Map(library.filter((x) => x.link?.folder === folder.id).map((x) => [x.id, x]));
  const seen = new Set();
  const fresh = [], changed = [];
  for (const rel of rels) {
    const id = linkedId(folder.id, rel);
    seen.add(id);
    const parts = rel.split('/');
    const file = parts.pop();
    const thumbRel = thumbFor(rel);
    const old = have.get(id);
    if (old) { // keep the GM's edits; fill in what older versions didn't know
      let dirty = false;
      if (thumbRel && old.thumbRel !== thumbRel) { old.thumbRel = thumbRel; dirty = true; }
      if (old.name === tidyName(file) && old.name !== linkedName(file)) { old.name = linkedName(file); dirty = true; }
      if (dirty) changed.push(old);
      continue;
    }
    fresh.push({
      id, name: linkedName(file), category: tidyCategory(parts), mime: guessMime(file), link: { folder: folder.id, rel }, thumbRel,
      thumb: null, added: Date.now(), defaults: { size: 3, blend: guessBlend(rel), layer: 'below', opacity: 1 },
    });
  }
  const gone = [...have.keys()].filter((id) => !seen.has(id));
  if (fresh.length || changed.length) await store.putLibraryItems([...fresh, ...changed]);
  if (gone.length) await store.deleteLibraryItems(gone);
  return { added: fresh.length, removed: gone.length };
}

async function refreshLinkedFolders({ rescan = false } = {}) {
  if (!window.tabletop?.libFolders) return;
  $('libLinkWrap').hidden = false;
  linkedFolders = await window.tabletop.libFolders();
  if (rescan) {
    library = await store.listLibrary();
    for (const f of linkedFolders) if (f.exists) await syncLinkedFolder(f);
  }
  renderLinkedFolders();
}

function renderLinkedFolders() {
  const count = (id) => library.filter((x) => x.link?.folder === id).length;
  $('libFolders').replaceChildren(...linkedFolders.map((f) => {
    const li = document.createElement('li');
    li.title = f.path;
    const label = document.createElement('span');
    label.style.flex = '1';
    label.textContent = `📁 ${folderName(f.path)} · ${f.exists ? `${count(f.id)} effects` : 'folder missing'}`;
    if (!f.exists) label.style.color = '#ff8a8a';
    const rescan = Object.assign(document.createElement('button'), { textContent: '⟳', title: 'Rescan for new or removed files' });
    rescan.onclick = async (e) => {
      e.stopPropagation();
      flashHint(`Scanning ${folderName(f.path)}…`, 60000);
      await refreshLinkedFolders();
      const cur = linkedFolders.find((x) => x.id === f.id);
      if (!cur?.exists) return flashHint(`${f.path} can't be found.`, 6000);
      library = await store.listLibrary();
      const r = await syncLinkedFolder(cur);
      await refreshLibrary();
      flashHint(`${folderName(f.path)}: ${r.added} new, ${r.removed} removed.`, 5000);
    };
    const unlink = Object.assign(document.createElement('button'), { textContent: '✕', title: 'Unlink this folder (the files are not touched; effects already placed on maps stay)' });
    unlink.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm(`Unlink ${f.path}?\nIts ${count(f.id)} effects leave the library. The files themselves are not touched, and effects already placed on maps stay.`)) return;
      await store.deleteLibraryItems(library.filter((x) => x.link?.folder === f.id).map((x) => x.id));
      await window.tabletop.libUnlink(f.id);
      await refreshLinkedFolders();
      await refreshLibrary();
    };
    li.append(label, rescan, unlink);
    return li;
  }));
  const src = $('libSource');
  const keep = src.value;
  src.replaceChildren(
    Object.assign(document.createElement('option'), { value: '', textContent: 'All' }),
    Object.assign(document.createElement('option'), { value: 'own', textContent: 'Added' }),
    ...linkedFolders.map((f) => Object.assign(document.createElement('option'), { value: f.id, textContent: folderName(f.path) })),
  );
  src.value = [...src.options].some((o) => o.value === keep) ? keep : '';
}

$('libLink').onclick = async () => {
  const f = await window.tabletop.libLink();
  if (!f) return;
  flashHint(`Scanning ${folderName(f.path)}…`, 60000);
  library = await store.listLibrary();
  const r = await syncLinkedFolder(f);
  await refreshLinkedFolders();
  $('libSource').value = f.id;
  await refreshLibrary();
  flashHint(r.added ? `Linked ${folderName(f.path)}: ${r.added} effects. Thumbnails appear as you scroll.` : `No images or videos found in ${f.path}.`, 6000);
};

// Thumbnails for linked effects are made when their tile scrolls into view, then kept.
const thumbQueue = [];
const thumbBusy = new Set();
const thumbFailed = new Set();
let thumbWorkers = 0;
function queueThumb(item, img) {
  if (item.thumb || thumbBusy.has(item.id) || thumbFailed.has(item.id)) return;
  thumbBusy.add(item.id);
  thumbQueue.push({ item, img });
  while (thumbWorkers < 2 && thumbQueue.length) runThumbs();
}
async function runThumbs() {
  thumbWorkers++;
  while (thumbQueue.length) {
    const { item, img } = thumbQueue.shift();
    try {
      let asset = null;
      if (item.thumbRel) asset = await window.tabletop.libRead(item.link.folder, item.thumbRel).catch(() => null);
      const media = await decodeMedia(asset || (await libraryAsset(item)));
      item.thumb = await makeThumb(media);
      disposeMedia(media);
      await store.putLibraryItem(item);
      if (img.isConnected) img.src = item.thumb;
    } catch (err) {
      thumbFailed.add(item.id);
      img.closest('.lib-tile')?.classList.add('broken');
      console.warn('thumbnail', item.link?.rel, err);
    }
    thumbBusy.delete(item.id);
  }
  thumbWorkers--;
}
const thumbObserver = new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    thumbObserver.unobserve(en.target);
    const it = library.find((x) => x.id === en.target.dataset.id);
    if (it) queueThumb(it, en.target.querySelector('img'));
  }
}, { root: $('libGrid'), rootMargin: '200px' });

async function refreshLibrary(selectId) {
  library = await store.listLibrary();
  if (selectId !== undefined) libSel = selectId;
  if (libSel && !library.some((x) => x.id === libSel)) libSel = null;
  renderLibrary();
  renderLinkedFolders();
}

function renderLibrary() {
  const q = $('libSearch').value.trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const src = $('libSource').value;
  const matches = library.filter((x) => {
    if (src === 'own' ? x.link : src && x.link?.folder !== src) return false;
    const hay = `${x.name} ${x.groupName || ''} ${x.category || ''} ${x.link?.rel || ''}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
  const groups = new Map(); // key -> matching members, in library order
  for (const x of matches) {
    const k = variantOf(x).key;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  const tilesData = [...groups.values()];
  thumbObserver.disconnect();
  $('libGrid').replaceChildren(...tilesData.slice(0, LIB_SHOW).map((found) => {
    const members = groupOf(found[0]);
    const key = variantOf(found[0]).key;
    const sel = members.find((m) => m.id === libSel);
    const rep = sel || found.find((m) => m.id === libPicks[key]) || found[0]; // search hits only, so "fireball blue" shows blue
    const el = document.createElement('div');
    el.className = 'lib-tile' + (sel ? ' active' : '') + (thumbFailed.has(rep.id) ? ' broken' : '');
    el.dataset.id = rep.id;
    el.draggable = true;
    const label = groupName(members);
    el.title = `${label}${members.length > 1 ? ` (${variantLabel(rep)}; ${members.length} variants)` : ''}${rep.category ? ` · ${rep.category}` : ''}${rep.link ? ' · linked' : ''}\nClick, then click the map to place. Or drag it onto the map.`;
    const img = document.createElement('img');
    img.alt = '';
    if (rep.thumb) img.src = rep.thumb;
    else thumbObserver.observe(el);
    const name = document.createElement('span');
    name.textContent = label;
    el.append(img, name);
    if (members.length > 1) {
      const colours = [...new Set(members.map((m) => variantOf(m).colour).filter(Boolean))];
      const ranges = [...new Set(members.map((m) => variantOf(m).range).filter((r) => r != null))];
      const sw = document.createElement('div');
      sw.className = 'lib-swatches';
      for (const c of colours.slice(0, 8)) {
        const dot = document.createElement('i');
        dot.style.background = swatchCss(c);
        dot.title = c;
        if (variantOf(rep).colour === c) dot.className = 'on';
        dot.onclick = (e) => {
          e.stopPropagation();
          const r = variantOf(rep).range;
          const pick = members.find((m) => variantOf(m).colour === c && variantOf(m).range === r) || members.find((m) => variantOf(m).colour === c);
          chooseLibItem(pick);
        };
        sw.append(dot);
      }
      if (colours.length > 8) sw.append(Object.assign(document.createElement('b'), { textContent: `+${colours.length - 8}` }));
      if (ranges.length > 1) sw.append(Object.assign(document.createElement('b'), { textContent: `${ranges.length} lengths`, title: ranges.map((r) => `${r} ft`).join(', ') }));
      el.append(sw);
    }
    if (rep.category) {
      const cat = document.createElement('small');
      cat.textContent = rep.category;
      el.append(cat);
    }
    el.onclick = () => chooseLibItem(rep);
    el.ondragstart = (e) => { e.dataTransfer.setData('text/x-tablelight-lib', rep.id); e.dataTransfer.effectAllowed = 'copy'; };
    return el;
  }));
  $('libMore').hidden = tilesData.length <= LIB_SHOW;
  $('libMore').textContent = `Showing ${LIB_SHOW} of ${tilesData.length}. Type in the search box to narrow it down (e.g. “fireball orange”).`;
  $('libEmpty').hidden = library.length > 0;
  $('libCategories').replaceChildren(...[...new Set(library.map((x) => x.category).filter(Boolean))].slice(0, 500).map((c) => Object.assign(document.createElement('option'), { value: c })));
  const it = library.find((x) => x.id === libSel);
  $('libEditor').hidden = !it;
  if (it) {
    const members = groupOf(it);
    $('libName').value = groupName(members);
    $('libCategory').value = it.category || '';
    $('libSize').value = it.defaults.size;
    $('libOpacity').value = it.defaults.opacity;
    $('libLayer').value = it.defaults.layer;
    $('libBlend').value = it.defaults.blend;
    $('libArea').value = it.defaults.area || '';
    $('libDelete').textContent = it.link ? 'Hide from library' : 'Remove from library';
    $('libVariantWrap').hidden = members.length < 2;
    if (members.length > 1) {
      $('libVariant').replaceChildren(...members.map((m) => Object.assign(document.createElement('option'), { value: m.id, textContent: variantLabel(m) })));
      $('libVariant').value = it.id;
    }
  }
}

// Select a library item (remembering it as its group's colour) and get ready to place it.
function chooseLibItem(item) {
  libSel = item.id;
  libPicks[variantOf(item).key] = item.id;
  setPref('libPicks', libPicks);
  renderLibrary();
  armLibrary(item);
}

async function libraryMedia(item) {
  if (!libMedia.has(item.id)) libMedia.set(item.id, await decodeMedia(await libraryAsset(item)));
  return libMedia.get(item.id);
}

// Click-to-place: the next click on the map places this effect.
async function armLibrary(item) {
  if (!scene.map) return flashHint('Load a map first.');
  try {
    libArmed = { item, media: await libraryMedia(item) };
  } catch (err) {
    return flashHint(err.message, 6000);
  }
  setTool('libPlace');
}

// Put a library effect into the scene at map point `at`. The scene gets its own copy of the file
// (shared by every placement of the same library item), so scenes stay self-contained.
async function placeFromLibrary(item, at) {
  const assetId = 'lib-' + item.id;
  if (!assets.has(assetId)) {
    const asset = await libraryAsset(item);
    assets.set(assetId, asset);
    images.set(assetId, await decodeMedia(asset));
  }
  const d = item.defaults;
  const e = {
    id: uid(), type: 'image', name: item.name, assetId, libId: item.id,
    x: at.x, y: at.y, w: d.size * scene.grid.size, rot: 0, opacity: d.opacity,
    blend: d.blend, layer: d.layer, hidden: false, locked: false,
  };
  if (d.area) e.area = d.area;
  scene.effects.push(e);
  objectsChanged();
  return e;
}

// Edits apply to every colour of a variant group; the size only to those of the same length.
const libField = (id, apply, evt = 'change') => $(id).addEventListener(evt, async () => {
  const it = library.find((x) => x.id === libSel);
  if (!it) return;
  const members = groupOf(it);
  const targets = id === 'libSize' ? members.filter((m) => variantOf(m).range === variantOf(it).range) : members;
  for (const m of targets) apply(m, $(id), members.length > 1);
  await store.putLibraryItems(targets);
  if (libArmed && targets.includes(libArmed.item)) redraw();
  if (id === 'libName' || id === 'libCategory') await refreshLibrary();
});
libField('libName', (it, el, grouped) => {
  const v = el.value.trim();
  if (!v) return;
  if (grouped) it.groupName = v;
  else it.name = v;
});
libField('libCategory', (it, el) => { it.category = el.value.trim(); });
libField('libSize', (it, el) => { const v = Math.round(Number(el.value)); if (v >= 1) it.defaults.size = v; el.value = it.defaults.size; });
libField('libArea', (it, el) => { if (el.value) it.defaults.area = el.value; else delete it.defaults.area; });
libField('libOpacity', (it, el) => { it.defaults.opacity = Number(el.value); });
libField('libLayer', (it, el) => { it.defaults.layer = el.value; });
libField('libBlend', (it, el) => { it.defaults.blend = el.value; });
$('libSearch').oninput = renderLibrary;
$('libSource').onchange = renderLibrary;
$('libVariant').onchange = (e) => { const m = library.find((x) => x.id === e.target.value); if (m) chooseLibItem(m); };
$('snapEffects').checked = snapEffectsOn();
$('foundryTokens').checked = pref('foundryTokens', true);
$('foundryTokens').onchange = (e) => setPref('foundryTokens', e.target.checked);
$('playerTokens').checked = playersSeeTokens();
$('playerTokens').onchange = (e) => {
  setPref('playerTokens', e.target.checked);
  sendObjects();
  flashHint(e.target.checked ? 'Players see the visible tokens again.' : 'Minis mode: no tokens on the player screen. Tokens with “Has vision” (hidden ones too) still reveal the map.', 6000);
};
$('snapEffects').onchange = (e) => setPref('snapEffects', e.target.checked);
$('libPlace').onclick = () => { const it = library.find((x) => x.id === libSel); if (it) armLibrary(it); };
$('libDelete').onclick = async () => {
  const it = library.find((x) => x.id === libSel);
  const msg = it?.link
    ? `Remove “${it.name}” from the library? The file stays in its folder, and comes back if you rescan.`
    : `Remove “${it?.name}” from the library? Effects already placed on maps stay.`;
  if (!it || !confirm(msg)) return;
  await store.deleteLibraryItem(it.id);
  disposeMedia(libMedia.get(it.id));
  libMedia.delete(it.id);
  if (libArmed?.item.id === it.id) setTool('select');
  await refreshLibrary(null);
};
for (const id of ['libFiles', 'libFolder']) {
  $(id).onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    await addLibraryFiles(files);
  };
}
$('eToLibrary').onclick = async () => {
  const e = selEffects().find((x) => x.type === 'image');
  if (!e || !assets.has(e.assetId)) return flashHint('Select an image or video effect on the map first.');
  const a = assets.get(e.assetId);
  const rec = await addToLibrary({
    name: e.name || 'Effect', mime: a.mime, bytes: a.bytes,
    defaults: { size: Math.max(1, Math.round(e.w / scene.grid.size)), ...(e.area ? { area: e.area } : {}), blend: e.blend || 'source-over', layer: e.layer, opacity: e.opacity },
  });
  await refreshLibrary(rec.id);
  flashHint(`“${rec.name}” saved to the effects library.`);
};
$('libExport').onclick = async () => {
  const own = library.filter((x) => !x.link);
  if (!own.length) return flashHint(library.length ? 'Only linked effects in the library: link the same folders on the other computer instead.' : 'The library is empty.', 6000);
  try {
    await store.exportLibrary(own);
    if (own.length < library.length) flashHint(`Exported ${own.length} added effects. Linked folders aren't included: link them on the other computer too.`, 7000);
  } catch (err) {
    alert('Library export failed (it may be too large for one file): ' + err.message);
  }
};
$('libImport').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const items = await store.importLibraryFile(f);
    const have = new Set(library.map((x) => x.id));
    await store.putLibraryItems(items); // same id = same effect: replaced, not duplicated
    await refreshLibrary();
    flashHint(`Imported ${items.length} effects (${items.filter((x) => !have.has(x.id)).length} new).`, 5000);
  } catch (err) {
    alert('Library import failed: ' + err.message);
  }
};

function effectLabel(e) {
  if (e.type === 'template') return `${TEMPLATE_SHAPES[e.shape]} ${e.size} ft`;
  if (e.type === 'light') return `${e.name || 'Light'} (${e.bright}/${e.dim} ft)`;
  return e.name || 'Effect';
}

/* ---------- Selection & visibility ---------- */

function select(ids, add = false) {
  if (!add) sel = new Set();
  for (const id of ids) sel.add(id);
  selWalls = new Set();
  syncWallUi();
  syncSelectionUi();
  redraw();
}

function toggleInSelection(id) {
  if (sel.has(id)) sel.delete(id);
  else sel.add(id);
  syncSelectionUi();
  redraw();
}

function hitObject(p) {
  for (let i = scene.tokens.length - 1; i >= 0; i--) {
    const t = scene.tokens[i];
    if (Math.hypot(p.x - t.x, p.y - t.y) <= tokenRadius(scene.grid, t)) return t;
  }
  const px = 1 / camera.scale;
  const order = { roof: 3, above: 2, below: 1 };
  const effects = scene.effects.filter((e) => !e.locked).sort((a, b) => order[b.layer] - order[a.layer]);
  // lights first (small handles), then the rest top-most first
  for (const e of [...effects.filter((x) => x.type === 'light'), ...effects.filter((x) => x.type !== 'light').reverse()]) {
    if (hitEffect(scene.grid, e, images.get(e.assetId), p, px)) return e;
  }
  return null;
}

function setHidden(objs, hidden) {
  if (!objs.length) return;
  for (const o of objs) o.hidden = hidden;
  objectsChanged();
  if (scene.vision.enabled) updateExploration();
}

function toggleHiddenSelection() {
  const objs = [...selTokens(), ...selEffects()];
  if (!objs.length) return flashHint('Select tokens or effects first (click, Shift-click or drag a box).');
  setHidden(objs, !objs.every((o) => o.hidden));
}

function objectsChanged() {
  sendObjects();
  if (scene.vision.enabled) updateExploration(true); // lights and vision may have changed
  syncSelectionUi();
  changed();
}

function deleteSelection() {
  if (selWalls.size) {
    scene.walls = scene.walls.filter((w) => !selWalls.has(w.id));
    selWalls = new Set();
    return wallsChanged();
  }
  if (!sel.size) return;
  scene.tokens = scene.tokens.filter((t) => !sel.has(t.id));
  scene.effects = scene.effects.filter((e) => !sel.has(e.id));
  sel = new Set();
  objectsChanged();
}

/* ---------- Walls, doors & vision ---------- */

function wallsChanged() {
  scene.wallsRev = (scene.wallsRev || 0) + 1;
  sendPatch({ walls: scene.walls, wallsRev: scene.wallsRev });
  if (scene.vision.enabled) updateExploration();
  syncWallUi();
  changed();
}

// Presets for the "Draw as" and "Type" menus.
const WALL_KINDS = {
  wall: { door: 0, sight: true, light: true, dir: 0 },
  window: { door: 0, sight: false, light: false, dir: 0 },
  oneway: { door: 0, sight: true, light: true, dir: 1 },
  door: { door: 1, sight: true, light: true, dir: 0 },
  secret: { door: 2, sight: true, light: true, dir: 0 },
};
const isDoorKind = (k) => k === 'door' || k === 'secret';

function wallKindOf(w) {
  const light = w.light ?? w.sight;
  return Object.keys(WALL_KINDS).find((k) => {
    const K = WALL_KINDS[k];
    return K.door === (w.door || 0) && K.sight === (w.sight !== false) && K.light === (light !== false) && !K.dir === !w.dir;
  }) || '';
}

function newWall(x1, y1, x2, y2, kind, group) {
  const w = { id: uid(), x1, y1, x2, y2, open: false, ...WALL_KINDS[kind] };
  if (group) w.group = group;
  scene.walls.push(w);
  return w;
}

// Turn points into wall segments sharing one group id; closed = also join the last point to the first.
function addShape(pts, closed) {
  const kind = isDoorKind($('wallKind').value) ? 'wall' : $('wallKind').value;
  const group = uid();
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    newWall(a.x, a.y, b.x, b.y, kind, group);
  }
  selWalls = new Set(scene.walls.filter((w) => w.group === group).map((w) => w.id));
  wallsChanged();
}

// Segments per shape: about one per third of a grid square, within sensible limits.
const segmentsFor = (length) => Math.max(4, Math.min(64, Math.ceil(length / (scene.grid.size / 3))));

function circlePoints(c, r) {
  const n = Math.max(12, segmentsFor(2 * Math.PI * r));
  return Array.from({ length: n }, (_, i) => ({ x: c.x + r * Math.cos((i / n) * 2 * Math.PI), y: c.y + r * Math.sin((i / n) * 2 * Math.PI) }));
}

const rectPoints = (a, b) => [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y }];

// Arc from a to b passing through m (null if the three points are in a straight line).
function arcPoints(a, b, m) {
  const d = 2 * (a.x * (m.y - b.y) + m.x * (b.y - a.y) + b.x * (a.y - m.y));
  if (Math.abs(d) < 1e-6) return null;
  const sq = (p) => p.x * p.x + p.y * p.y;
  const cx = (sq(a) * (m.y - b.y) + sq(m) * (b.y - a.y) + sq(b) * (a.y - m.y)) / d;
  const cy = (sq(a) * (b.x - m.x) + sq(m) * (a.x - b.x) + sq(b) * (m.x - a.x)) / d;
  const r = Math.hypot(a.x - cx, a.y - cy);
  const ang = (p) => Math.atan2(p.y - cy, p.x - cx);
  const norm = (x) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const a0 = ang(a);
  let sweep = norm(ang(b) - a0);
  if (norm(ang(m) - a0) > sweep) sweep -= 2 * Math.PI; // go the other way round, through m
  const n = segmentsFor(Math.abs(sweep) * r);
  return Array.from({ length: n + 1 }, (_, i) => {
    if (i === 0) return { x: a.x, y: a.y };
    if (i === n) return { x: b.x, y: b.y };
    const t = a0 + (sweep * i) / n;
    return { x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) };
  });
}

// Click on a wall: select it (and the rest of its shape unless Alt is held). Shift adds/removes.
function clickWall(w, e) {
  const ids = w.group && !e.altKey ? scene.walls.filter((x) => x.group === w.group).map((x) => x.id) : [w.id];
  if (e.shiftKey) {
    const on = selWalls.has(w.id);
    for (const id of ids) on ? selWalls.delete(id) : selWalls.add(id);
  } else if (!selWalls.has(w.id)) {
    selWalls = new Set(ids);
  }
  if (sel.size) { sel = new Set(); syncSelectionUi(); }
  syncWallUi();
}

// Endpoint of a selected wall under the pointer, plus every wall end joined to it.
function hitWallEnd(p) {
  const r = 8 / camera.scale;
  for (const w of scene.walls) {
    if (!selWalls.has(w.id)) continue;
    for (const [x, y] of [[w.x1, w.y1], [w.x2, w.y2]]) {
      if (Math.hypot(x - p.x, y - p.y) > r) continue;
      const ends = [];
      for (const v of scene.walls) {
        if (Math.hypot(v.x1 - x, v.y1 - y) < 0.5) ends.push({ w: v, k: 1 });
        if (Math.hypot(v.x2 - x, v.y2 - y) < 0.5) ends.push({ w: v, k: 2 });
      }
      return ends;
    }
  }
  return null;
}

function snapWallPoint(p, free, exclude) {
  const tol = 10 / camera.scale;
  let best = null, bd = tol;
  for (const w of scene.walls) {
    if (exclude?.has(w)) continue;
    for (const [x, y] of [[w.x1, w.y1], [w.x2, w.y2]]) {
      const d = Math.hypot(x - p.x, y - p.y);
      if (d < bd) { bd = d; best = { x, y }; }
    }
  }
  if (best) return best;
  if (free) return { x: p.x, y: p.y };
  if (isHex(scene.grid)) {
    const c = hexCenter(scene.grid, p.x, p.y);
    const k = hexCorners(scene.grid, c.x, c.y);
    let pick = c, d = Math.hypot(c.x - p.x, c.y - p.y);
    for (let i = 0; i < 12; i += 2) {
      const dd = Math.hypot(k[i] - p.x, k[i + 1] - p.y);
      if (dd < d) { d = dd; pick = { x: k[i], y: k[i + 1] }; }
    }
    return pick;
  }
  const h = scene.grid.size / 2;
  return {
    x: scene.grid.ox + Math.round((p.x - scene.grid.ox) / h) * h,
    y: scene.grid.oy + Math.round((p.y - scene.grid.oy) / h) * h,
  };
}

function hitDoor(p) {
  const r = 12 / camera.scale;
  return scene.walls.find((w) => w.door && Math.hypot(doorAt(w).x - p.x, doorAt(w).y - p.y) <= r);
}

function hitWall(p) {
  const r = 6 / camera.scale;
  return scene.walls.find((w) => distToSegment(p.x, p.y, w.x1, w.y1, w.x2, w.y2) <= r);
}

let exploreTimer = null;
function updateExploration(throttle = false) {
  if (!scene.map || !scene.vision.enabled || !scene.vision.explore) return;
  if (throttle) {
    if (exploreTimer) return;
    exploreTimer = setTimeout(() => { exploreTimer = null; updateExploration(); }, 120);
    return;
  }
  const regions = sightRegions(scene)
    .filter((r) => r.every((p) => p.length >= 6))
    .map((r) => r.map((p) => p.map((v) => Math.round(v * 10) / 10)));
  if (regions.length) fogOp({ mode: 'reveal', shape: 'regions', regions });
}

/* ---------- Fog ---------- */

function pushFogHistory() {
  // Kept as PNGs: a fog mask is mostly flat, so a few KB instead of up to 14 MB of raw pixels per step.
  const entry = { canvas: fog.snapshot(), blob: null };
  fogHistory.push(entry);
  entry.canvas.toBlob((b) => {
    if (!b) return;
    entry.blob = b;
    entry.canvas.width = entry.canvas.height = 0; // free the pixels
    entry.canvas = null;
  }, 'image/png');
  if (fogHistory.length > 20) fogHistory.shift();
}

function fogOp(op) {
  fog.apply(op);
  send({ t: 'fogop', op });
  changed();
}

function brushOp(mode, a, b) {
  const r = Number($('brushSize').value) / 2;
  if ($('brushSnap').checked && isHex(scene.grid)) {
    const seen = new Set(), polys = [];
    const reach = Math.max(r, scene.grid.size / 2);
    for (const p of b ? [a, b] : [a]) {
      for (const c of hexesInRect(scene.grid, p.x - reach, p.y - reach, p.x + reach, p.y + reach)) {
        const key = `${Math.round(c.x)},${Math.round(c.y)}`;
        if (seen.has(key) || Math.hypot(c.x - p.x, c.y - p.y) > reach) continue;
        seen.add(key);
        polys.push(hexCorners(scene.grid, c.x, c.y));
      }
    }
    return { mode, shape: 'polys', polys };
  }
  if ($('brushSnap').checked) {
    const g = scene.grid.size, rects = [];
    const seen = new Set();
    for (const p of b ? [a, b] : [a]) {
      for (let cx = Math.floor((p.x - r - scene.grid.ox) / g); cx <= Math.floor((p.x + r - scene.grid.ox) / g); cx++) {
        for (let cy = Math.floor((p.y - r - scene.grid.oy) / g); cy <= Math.floor((p.y + r - scene.grid.oy) / g); cy++) {
          const x = scene.grid.ox + cx * g, y = scene.grid.oy + cy * g;
          if (Math.hypot(x + g / 2 - p.x, y + g / 2 - p.y) > Math.max(r, g / 2) || seen.has(cx + ',' + cy)) continue;
          seen.add(cx + ',' + cy);
          rects.push([x, y, g]);
        }
      }
    }
    return { mode, shape: 'cells', rects };
  }
  return { mode, shape: 'stroke', r, points: b ? [a.x, a.y, b.x, b.y] : [a.x, a.y] };
}

function boxRect(a, b, snap) {
  if (isHex(scene.grid)) snap = false; // hex boxes snap by whole hexes when applied
  let x1 = Math.min(a.x, b.x), y1 = Math.min(a.y, b.y), x2 = Math.max(a.x, b.x), y2 = Math.max(a.y, b.y);
  if (snap) {
    const { size: g, ox, oy } = scene.grid;
    x1 = ox + Math.floor((x1 - ox) / g) * g; y1 = oy + Math.floor((y1 - oy) / g) * g;
    x2 = ox + Math.ceil((x2 - ox) / g) * g; y2 = oy + Math.ceil((y2 - oy) / g) * g;
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

async function fogUndo() {
  const entry = fogHistory.pop();
  if (!entry) return;
  const snap = entry.canvas || (await createImageBitmap(entry.blob));
  fog.restore(snap);
  if (!entry.canvas) snap.close();
  fog.toBytes().then((bytes) => send({ t: 'fogfull', fog: bytes }));
  changed();
}

/* ---------- Cameras ---------- */

function fitGmCamera() {
  const r = stage.getBoundingClientRect();
  viewSize = { w: r.width, h: r.height };
  if (!scene.map) { Object.assign(camera, { cx: 0, cy: 0, scale: 1 }); return; }
  camera.cx = scene.map.w / 2;
  camera.cy = scene.map.h / 2;
  camera.scale = Math.min(r.width / scene.map.w, r.height / scene.map.h) * 0.95;
  redraw();
}

function rotatedPlayerSize() {
  const s = viewSizeForBox();
  return scene.view.rot % 180 !== 0 ? { w: s.h, h: s.w } : s;
}

function applyLock() {
  if (scene.view.lockCellPx) scene.view.scale = scene.view.lockCellPx / scene.grid.size;
}

function fitPlayerView(sendIt = true) {
  if (!scene.map) return;
  const { w, h } = rotatedPlayerSize();
  scene.view.cx = scene.map.w / 2;
  scene.view.cy = scene.map.h / 2;
  scene.view.scale = Math.min(w / scene.map.w, h / scene.map.h);
  applyLock();
  if (sendIt) { sendView(); changed(); }
}

function matchPlayerToGm() {
  const { w, h } = rotatedPlayerSize();
  scene.view.cx = camera.cx;
  scene.view.cy = camera.cy;
  scene.view.scale = camera.scale * Math.min(w / viewSize.w, h / viewSize.h);
  applyLock();
  sendView();
  changed();
}

// Size of the player view in CSS px: the live window when connected, otherwise the saved TV
// resolution, so planning without the TV still shows the true table area.
function viewSizeForBox() {
  if (simOn()) return { w: playerScreen.w / playerScreen.dpr, h: playerScreen.h / playerScreen.dpr };
  if (playerConnected || !playerScreen) return playerSize;
  return { w: playerScreen.w / playerScreen.dpr, h: playerScreen.h / playerScreen.dpr };
}

// Player screen pixels (CSS px, which is what the view scale uses) per physical inch.
// From the measuring bar (physical px per inch, stored) or from the stated diagonal.
function playerPxPerInch() {
  if (!playerScreen) return null;
  if (pref('screenMethod', 'diag') === 'bar') {
    const ppi = Number(pref('screenPpi', 0));
    return ppi ? ppi / playerScreen.dpr : null;
  }
  const diag = Number(pref('screenDiag', 0));
  return diag ? Math.hypot(playerScreen.w, playerScreen.h) / diag / playerScreen.dpr : null;
}

// With "1-inch grid squares" on, keep the square size matched to the player screen.
function updateInchLock() {
  if (!inchOn()) return;
  const ppi = playerPxPerInch();
  if (!ppi) return;
  const v = Math.round(ppi * 100) / 100;
  if (v === scene.view.lockCellPx) return;
  scene.view.lockCellPx = v;
  applyLock();
  sendView();
  syncScreenUi();
  changed();
}

function syncScreenUi() {
  $('lockInch').checked = inchOn();
  $('resW').value = playerScreen?.w || '';
  $('resH').value = playerScreen?.h || '';
  $('lockCellPx').value = scene.view.lockCellPx || '';
  const ppi = playerPxPerInch();
  const bar = pref('screenMethod', 'diag') === 'bar';
  $('screenMethod').value = bar ? 'bar' : 'diag';
  $('screenDiagWrap').hidden = bar;
  $('screenBarWrap').hidden = !bar;
  $('measureBarBtn').textContent = measureBarShown ? 'Hide measuring bar' : 'Show measuring bar';
  let text;
  if (!playerScreen) text = 'Open the player display fullscreen on the TV to detect its resolution, or type it above.';
  else {
    text = `Player screen: ${playerScreen.w}×${playerScreen.h} px` + (playerScreen.dpr !== 1 ? ` (scaling ${Math.round(playerScreen.dpr * 100)}%)` : '');
    const from = bar ? 'measured' : `${pref('screenDiag', 0)}″`;
    text += ppi ? `, ${from} → ${(ppi * playerScreen.dpr).toFixed(1)} pixels per inch.`
      : bar ? '. Show the measuring bar and enter its length.' : '. Enter its size to get 1-inch squares.';
  }
  if (inchOn() && !ppi) text += ' 1-inch squares will apply once both are known.';
  $('screenInfo').textContent = text;
}

$('screenDiag').value = pref('screenDiag', '') || '';
let measureBarShown = false;
let measureBarLen = 0; // CSS px on the player screen
$('screenMethod').onchange = (e) => {
  setPref('screenMethod', e.target.value);
  if (e.target.value !== 'bar' && measureBarShown) toggleMeasureBar();
  updateInchLock();
  syncScreenUi();
};
function toggleMeasureBar() {
  if (!playerConnected) return flashHint('Open the player display first.');
  if (simOn() && !measureBarShown) return flashHint('The measuring bar needs the real TV: untick “Simulate the TV” once it is connected.', 5000);
  measureBarShown = !measureBarShown;
  // 90% of the screen width, in whole CSS px, so the bar is long (more accurate) but fits
  measureBarLen = Math.floor(playerSize.w * 0.9);
  send({ t: 'measureBar', show: measureBarShown, len: measureBarLen });
  syncScreenUi();
}
$('measureBarBtn').onclick = toggleMeasureBar;
$('barInches').onchange = (e) => {
  const inches = Number(e.target.value);
  e.target.value = '';
  if (!(inches > 0)) return;
  if (!measureBarShown) return flashHint('Show the measuring bar on the player screen first, then measure it.');
  setPref('screenPpi', (measureBarLen * liveDpr) / inches); // physical px per inch
  toggleMeasureBar();
  updateInchLock();
  syncScreenUi();
  flashHint(`Player screen measured: ${(measureBarLen * liveDpr / inches).toFixed(1)} pixels per inch.`, 5000);
};
$('screenDiag').onchange = (e) => {
  const v = Number(e.target.value);
  setPref('screenDiag', v > 0 ? v : 0);
  updateInchLock();
  sendSimulation();
  syncScreenUi();
};
// The simulated TV, as sent to the player window: its size in CSS px and a label.
function simulatedTv() {
  if (!simOn()) return null;
  const diag = pref('screenMethod', 'diag') === 'diag' && Number(pref('screenDiag', 0));
  return {
    w: playerScreen.w / playerScreen.dpr, h: playerScreen.h / playerScreen.dpr,
    label: `Simulated ${diag ? diag + '″ ' : ''}${playerScreen.w}×${playerScreen.h} TV`,
  };
}
function sendSimulation() {
  send({ t: 'simulate', tv: simulatedTv() });
  setConnected(playerConnected);
}
$('simulateTv').checked = !!pref('simulateTv', false);
$('simulateTv').onchange = (e) => {
  setPref('simulateTv', e.target.checked);
  if (e.target.checked) {
    // fill in a 42″ 1080p TV where nothing is set yet
    if (!playerScreen) { playerScreen = { w: 1920, h: 1080, dpr: 1 }; setPref('playerRes', playerScreen); }
    if (pref('screenMethod', 'diag') === 'diag' && !Number(pref('screenDiag', 0))) { setPref('screenDiag', 42); $('screenDiag').value = 42; }
    if (!inchOn()) setPref('inchSquares', true);
    flashHint('Simulating the TV. Open the player display to see a scaled-down copy of its picture; untick this once the real TV is connected.', 7000);
  }
  applyInchSetting();
  sendSimulation();
  syncScreenUi();
  redraw();
};

for (const id of ['resW', 'resH']) {
  $(id).onchange = () => {
    const w = Math.round(Number($('resW').value)), h = Math.round(Number($('resH').value));
    if (!(w >= 320 && h >= 200)) return;
    playerScreen = { w, h, dpr: playerScreen?.dpr || 1 };
    setPref('playerRes', playerScreen);
    updateInchLock();
    sendSimulation();
    syncScreenUi();
    redraw();
  };
}
$('lockInch').onchange = (e) => {
  setPref('inchSquares', e.target.checked);
  if (inchOn()) {
    updateInchLock();
    if (!playerPxPerInch()) flashHint('Enter the screen size and resolution (or open the player display on the TV) to lock 1-inch squares.', 6000);
  } else {
    scene.view.lockCellPx = null;
    sendView();
  }
  syncScreenUi();
  changed();
};

// On loading a scene: apply the all-scenes 1-inch setting (scenes saved with the old per-scene lock follow it too).
function applyInchSetting() {
  if (inchOn()) return updateInchLock();
  if (scene.view.lockInch) {
    scene.view.lockCellPx = null;
    scene.view.lockInch = false;
    sendView();
  }
}
// Ruler check: a square measured M inches, so the real diagonal is M times what we assumed.
$('squareMeasured').onchange = (e) => {
  const m = Number(e.target.value);
  e.target.value = '';
  if (!(m > 0)) return;
  if (!playerPxPerInch() || !inchOn()) return flashHint('Turn on 1-inch grid squares (with the screen size set) before the ruler check.');
  if (pref('screenMethod', 'diag') === 'bar') {
    setPref('screenPpi', Number(pref('screenPpi', 0)) / m);
    flashHint(`Screen corrected by ${m}″. Measure again to check.`, 5000);
  } else {
    const next = Math.round(Number(pref('screenDiag', 0)) * m * 100) / 100;
    setPref('screenDiag', next);
    $('screenDiag').value = next;
    flashHint(`Screen size corrected to ${next}″. Measure again to check.`, 5000);
  }
  updateInchLock();
  syncScreenUi();
};

function zoomPlayer(f) {
  if (scene.view.lockCellPx) return flashHint('Player zoom is locked to a fixed square size');
  scene.view.scale *= f;
  sendView();
  changed();
}

function onGmCameraMoved() {
  if ($('followGm').checked) matchPlayerToGm();
  redraw();
}

/* ---------- Pointer input ---------- */

let drag = null;
let spaceDown = false;

const toMap = (e) => {
  const r = canvas.getBoundingClientRect();
  return camera.toMap(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
};

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  const p = toMap(e);

  if (e.button === 2 && (chain || arcDraft)) { chain = null; arcDraft = null; return redraw(); }
  if (e.button === 1 || e.button === 2 || spaceDown) {
    drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, cx: camera.cx, cy: camera.cy };
    canvas.style.cursor = 'grabbing';
    return;
  }
  if (e.button !== 0 || !scene.map) return;

  // Door controls work with every tool except wall drawing.
  if (!WALL_TOOLS.includes(tool)) {
    const d = hitDoor(p);
    if (d) {
      d.open = !d.open;
      wallsChanged();
      return;
    }
  }

  switch (tool) {
    case 'select': {
      if (onPlayerBoxEdge(p)) {
        drag = { kind: 'view', start: p, cx: scene.view.cx, cy: scene.view.cy, fromBox: true };
        canvas.style.cursor = 'grabbing';
        break;
      }
      const hit = hitObject(p);
      if (hit && e.altKey) { setHidden([hit], !hit.hidden); break; }
      if (hit && e.shiftKey) { toggleInSelection(hit.id); break; }
      if (hit) {
        if (!sel.has(hit.id)) select([hit.id]);
        const moving = [...selTokens(), ...selEffects()];
        drag = { kind: 'move', start: p, items: moving.map((o) => ({ o, x: o.x, y: o.y })) };
      } else if ($('showWalls').checked && startWallEdit(p, e)) {
        break;
      } else {
        if (!e.shiftKey) select([]);
        drag = { kind: 'marquee', start: p, add: e.shiftKey };
      }
      break;
    }
    case 'reveal':
    case 'hide':
      pushFogHistory();
      fogOp(brushOp(tool, p));
      drag = { kind: 'brush', mode: tool, last: p };
      break;
    case 'revealRect':
    case 'hideRect':
    case 'calibrate':
      drag = { kind: 'box', start: p };
      break;
    case 'wall':
    case 'door': {
      const q = snapWallPoint(p, e.shiftKey);
      if (!chain) {
        if (startWallEndDrag(p)) break;
        clearWallSelection();
        chain = { ...q, kind: $('wallKind').value };
      } else if (Math.hypot(q.x - chain.x, q.y - chain.y) > 1) {
        newWall(chain.x, chain.y, q.x, q.y, chain.kind);
        chain = isDoorKind(chain.kind) ? null : { ...q, kind: chain.kind }; // doors are single segments
        wallsChanged();
      }
      break;
    }
    case 'shape': {
      const q = snapWallPoint(p, e.shiftKey);
      if (arcDraft) {
        const pts = arcPoints(arcDraft.a, arcDraft.b, p);
        addShape(pts || [arcDraft.a, arcDraft.b], false);
        arcDraft = null;
        break;
      }
      if (startWallEndDrag(p)) break;
      clearWallSelection();
      drag = { kind: 'shape', shape: $('shapeKind').value, start: q, end: q };
      break;
    }
    case 'template': {
      const shape = $('templateShape').value;
      const o = snapToken(scene.grid, p.x, p.y, 2);
      const eff = {
        id: uid(), type: 'template', name: TEMPLATE_SHAPES[shape], shape, size: TEMPLATE_DEFAULT[shape],
        x: o.x, y: o.y, rot: 0, color: $('templateColor').value, opacity: 0.35,
        layer: 'above', hidden: false, locked: false, width: 5,
      };
      scene.effects.push(eff);
      select([eff.id]);
      drag = { kind: 'template', eff, moved: false };
      break;
    }
    case 'light': {
      const eff = newLight({ x: p.x, y: p.y, flicker: true });
      scene.effects.push(eff);
      select([eff.id]);
      objectsChanged();
      if (!scene.atmosphere.darkness) flashHint('Lights only show when Darkness is above 0 (Effects & lighting panel).');
      break;
    }
    case 'view':
      drag = { kind: 'view', start: p, cx: scene.view.cx, cy: scene.view.cy };
      break;
    case 'measure': {
      const c = cellCenter(scene.grid, p.x, p.y);
      measureLine = { x1: c.x, y1: c.y, x2: c.x, y2: c.y };
      drag = { kind: 'measure' };
      break;
    }
    case 'ping':
      ping(p);
      break;
    case 'libPlace':
      if (!libArmed) break;
      placeFromLibrary(libArmed.item, libPlacePoint(libArmed.item, libArmed.media, p, e.altKey)).then((eff) => {
        if (e.shiftKey) return; // keep placing
        setTool('select');
        select([eff.id]);
      }).catch((err) => flashHint(err.message, 6000));
      break;
  }
  redraw();
});

canvas.addEventListener('dblclick', () => {
  if (chain) { chain = null; redraw(); }
});

const WALL_TOOLS = ['wall', 'door', 'shape'];

function clearWallSelection() {
  if (!selWalls.size) return;
  selWalls = new Set();
  syncWallUi();
}

// Pointer down on a yellow end point of a selected wall: drag it (with every wall end joined to it).
function startWallEndDrag(p) {
  const ends = hitWallEnd(p);
  if (!ends) return false;
  drag = { kind: 'wallEnd', ends, walls: new Set(ends.map((x) => x.w)) };
  return true;
}

// Select tool on empty space: drag a selected wall's end, move the selected walls, or select
// the wall under the pointer. Returns false when there's no wall there.
function startWallEdit(p, e) {
  if (startWallEndDrag(p)) return true;
  const w = hitWall(p);
  if (!w) return false;
  clickWall(w, e);
  if (selWalls.has(w.id) && !e.shiftKey) {
    const walls = scene.walls.filter((x) => selWalls.has(x.id));
    drag = { kind: 'wallMove', start: p, items: walls.map((x) => ({ w: x, c: [x.x1, x.y1, x.x2, x.y2] })) };
  }
  return true;
}

// Move delta for walls: whole half-squares on square grids, free with Shift or on hex grids.
function wallDelta(dx, dy, free) {
  if (free || isHex(scene.grid)) return [dx, dy];
  const h = scene.grid.size / 2;
  return [Math.round(dx / h) * h, Math.round(dy / h) * h];
}

canvas.addEventListener('pointermove', (e) => {
  const p = toMap(e);
  mouseMap = p;
  if (!drag) {
    if (['reveal', 'hide', 'libPlace', ...WALL_TOOLS].includes(tool)) redraw();
    if (tool === 'select' && !spaceDown) canvas.style.cursor = onPlayerBoxEdge(p) ? 'grab' : 'default';
    return;
  }
  switch (drag.kind) {
    case 'pan':
      camera.cx = drag.cx - (e.clientX - drag.sx) / camera.scale;
      camera.cy = drag.cy - (e.clientY - drag.sy) / camera.scale;
      onGmCameraMoved();
      break;
    case 'move': {
      drag.moved = true;
      const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      for (const it of drag.items) { it.o.x = it.x + dx; it.o.y = it.y + dy; }
      send(objectsMsg());
      if (scene.vision.enabled) updateExploration(true);
      break;
    }
    case 'marquee':
      preview = { ...boxRect(drag.start, p, false), tool: 'select' };
      break;
    case 'wallEnd': {
      const q = snapWallPoint(p, e.shiftKey, drag.walls);
      for (const { w, k } of drag.ends) { w['x' + k] = q.x; w['y' + k] = q.y; }
      drag.moved = true;
      scene.wallsRev++;
      break;
    }
    case 'wallMove': {
      const [dx, dy] = wallDelta(p.x - drag.start.x, p.y - drag.start.y, e.shiftKey);
      if (!dx && !dy && !drag.moved) break;
      for (const { w, c } of drag.items) Object.assign(w, { x1: c[0] + dx, y1: c[1] + dy, x2: c[2] + dx, y2: c[3] + dy });
      drag.moved = true;
      scene.wallsRev++;
      break;
    }
    case 'shape':
      drag.end = drag.shape === 'column' ? { x: p.x, y: p.y } : snapWallPoint(p, e.shiftKey);
      break;
    case 'brush':
      if (Math.hypot(p.x - drag.last.x, p.y - drag.last.y) * camera.scale < 3) break;
      fogOp(brushOp(drag.mode, drag.last, p));
      drag.last = p;
      break;
    case 'box':
      preview = { ...boxRect(drag.start, p, tool !== 'calibrate' && $('brushSnap').checked), tool };
      break;
    case 'template': {
      const eff = drag.eff;
      const dist = Math.hypot(p.x - eff.x, p.y - eff.y);
      if (dist < scene.grid.size / 2 && !drag.moved) break;
      drag.moved = true;
      const cells = Math.max(1, Math.round(dist / scene.grid.size));
      eff.size = (eff.shape === 'square' ? cells * 2 : cells) * scene.grid.feetPerCell;
      eff.rot = Math.round((Math.atan2(p.y - eff.y, p.x - eff.x) * 180) / Math.PI);
      send(objectsMsg());
      break;
    }
    case 'view':
      if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) * camera.scale < 4) break;
      drag.moved = true;
      scene.view.cx = drag.cx + (p.x - drag.start.x);
      scene.view.cy = drag.cy + (p.y - drag.start.y);
      sendView();
      break;
    case 'measure': {
      const c = cellCenter(scene.grid, p.x, p.y);
      measureLine.x2 = c.x;
      measureLine.y2 = c.y;
      if ($('showMeasureToPlayers').checked) send({ t: 'measure', line: measureLine });
      break;
    }
  }
  redraw();
});

canvas.addEventListener('pointerup', (ev) => {
  const d = drag;
  drag = null;
  canvas.style.cursor = '';
  if (!d) return;
  switch (d.kind) {
    case 'wallEnd':
    case 'wallMove':
      if (d.moved) wallsChanged();
      break;
    case 'shape': {
      const { start: a, end: b } = d;
      const tiny = Math.hypot(b.x - a.x, b.y - a.y) * camera.scale < 6;
      if (d.shape === 'arc') {
        if (!tiny) arcDraft = { a, b };
      } else if (d.shape === 'column') {
        if (!tiny) addShape(circlePoints(a, Math.hypot(b.x - a.x, b.y - a.y)), true);
      } else if (Math.abs(b.x - a.x) > 1 && Math.abs(b.y - a.y) > 1) {
        addShape(rectPoints(a, b), true);
      }
      break;
    }
    case 'move':
      if (d.moved) {
        for (const { o } of d.items) {
          if (o.kind) Object.assign(o, snapToken(scene.grid, o.x, o.y, o.size));
          else if (!ev.altKey) snapEffect(o); // image effects snap too (Alt: free)
        }
        objectsChanged();
        if (scene.vision.enabled) updateExploration();
      }
      break;
    case 'marquee': {
      const r = preview;
      preview = null;
      if (!r) break;
      const inside = (o) => o.x >= r.x && o.x <= r.x + r.w && o.y >= r.y && o.y <= r.y + r.h;
      const ids = [...scene.tokens.filter(inside), ...scene.effects.filter((e) => !e.locked && inside(e))].map((o) => o.id);
      select(ids, d.add);
      break;
    }
    case 'template':
      objectsChanged();
      break;
    case 'box': {
      const r = preview;
      preview = null;
      if (!r || r.w < 2 || r.h < 2) break;
      if (tool === 'calibrate') {
        let size;
        if (isHex(scene.grid)) {
          // box drawn around one hex: its flat-to-flat side gives the size; its centre is the origin
          size = Math.round((scene.grid.type === 'hexRows' ? r.w : r.h) * 2) / 2;
          Object.assign(scene.grid, { size, ox: +(r.x + r.w / 2).toFixed(1), oy: +(r.y + r.h / 2).toFixed(1) });
        } else {
          size = Math.round(((r.w + r.h) / 2) * 2) / 2;
          Object.assign(scene.grid, { size, ox: +(r.x % size).toFixed(1), oy: +(r.y % size).toFixed(1) });
        }
        applyLock();
        syncGridUi();
        sendPatch({ grid: scene.grid });
        sendView();
        changed();
        flashHint(`Grid square set to ${size}px. Fine-tune in the Grid panel.`);
        setTool('select');
      } else {
        pushFogHistory();
        const mode = tool === 'revealRect' ? 'reveal' : 'hide';
        if (isHex(scene.grid) && $('brushSnap').checked) {
          const polys = hexesInRect(scene.grid, r.x, r.y, r.x + r.w, r.y + r.h).map((c) => hexCorners(scene.grid, c.x, c.y));
          fogOp({ mode, shape: 'polys', polys });
        } else {
          fogOp({ mode, shape: 'rect', ...r });
        }
      }
      break;
    }
    case 'view':
      if (!d.moved && !d.fromBox) { // a click: centre the player view there
        scene.view.cx = d.start.x;
        scene.view.cy = d.start.y;
        sendView();
      }
      changed();
      break;
    case 'pan':
      changed();
      break;
    case 'measure':
      setTimeout(() => {
        if (drag?.kind === 'measure') return;
        measureLine = null;
        send({ t: 'measure', line: null });
        redraw();
      }, 2500);
      break;
  }
  redraw();
});

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const delta = e.deltaY || e.deltaX;
  const effs = selEffects();
  if (effs.length && (e.altKey || e.shiftKey)) {
    for (const eff of effs) {
      if (e.shiftKey) eff.rot = ((eff.rot || 0) + (delta > 0 ? 15 : -15) + 360) % 360;
      else if (eff.type === 'template') eff.size = Math.max(5, eff.size + (delta > 0 ? -5 : 5));
      else if (eff.type === 'light') { const f = delta > 0 ? 0.9 : 1.1; eff.bright = Math.round(eff.bright * f); eff.dim = Math.max(5, Math.round(eff.dim * f)); }
      else if (snapEffectsOn()) { // one square per notch, re-snapped
        const sq = Math.max(1, Math.round(eff.w / scene.grid.size) + (delta > 0 ? -1 : 1));
        eff.w = sq * scene.grid.size;
        eff.h = undefined;
        snapEffect(eff);
      } else eff.w = Math.max(10, eff.w * (delta > 0 ? 0.92 : 1.08));
    }
    objectsChanged();
    return;
  }
  const f = Math.exp(-delta * 0.0015);
  if (tool === 'view') return zoomPlayer(f);
  const r = canvas.getBoundingClientRect();
  const before = toMap(e);
  camera.scale = Math.min(20, Math.max(0.02, camera.scale * f));
  const after = camera.toMap(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
  camera.cx += before.x - after.x;
  camera.cy += before.y - after.y;
  onGmCameraMoved();
}, { passive: false });

function ping(p) {
  pings.push({ x: p.x, y: p.y, t0: performance.now() });
  send({ t: 'ping', x: p.x, y: p.y });
}

/* ---------- Drag & drop files ---------- */

let dropShift = false;
stage.addEventListener('dragover', (e) => { e.preventDefault(); dropShift = e.shiftKey; stage.classList.add('dragover'); });
stage.addEventListener('dragleave', () => stage.classList.remove('dragover'));
stage.addEventListener('drop', async (e) => {
  e.preventDefault();
  stage.classList.remove('dragover');
  const libId = e.dataTransfer.getData('text/x-tablelight-lib');
  if (libId) {
    const it = library.find((x) => x.id === libId);
    if (!scene.map) return flashHint('Load a map first.');
    if (it) {
      try {
        const media = await libraryMedia(it).catch(() => null);
        select([(await placeFromLibrary(it, libPlacePoint(it, media, toMap(e), e.altKey))).id]);
      } catch (err) { flashHint(err.message, 6000); }
    }
    return;
  }
  const files = [...e.dataTransfer.files];
  const at = scene.map ? toMap(e) : null;
  await routeFiles(files, { at, effect: e.shiftKey || dropShift });
});

async function routeFiles(files, { at, effect } = {}) {
  const json = files.find((f) => f.name.toLowerCase().endsWith('.json'));
  if (json) {
    let data;
    try { data = JSON.parse(await json.text()); } catch { return alert('That .json file could not be read.'); }
    if (data.format === 'tablelight-scene' || data.format === 'tabletop-map-scene') return importFile(json);
    if (data.walls || data.background || data.img) return importFoundry(files).catch((err) => alert('Foundry import failed: ' + err.message));
    if (data.resolution && data.image) return loadMap(json);
    return alert('Unrecognised .json file.');
  }
  const uvtt = files.find((f) => isUvttName(f.name));
  if (uvtt) return loadMap(uvtt);
  const media = files.filter((f) => /^(image|video)\//.test(f.type));
  if (!media.length) return;
  if (!scene.map) await loadMap(media.shift());
  const videos = media.filter((f) => f.type.startsWith('video/'));
  const imgs = media.filter((f) => !f.type.startsWith('video/'));
  if (videos.length) await addEffectsFromFiles(videos, at);
  if (imgs.length) await (effect ? addEffectsFromFiles(imgs, at) : addTokensFromFiles(imgs, at));
}

async function importFile(file) {
  try {
    const data = await store.importSceneFile(file);
    data.scene.id = uid();
    if (saveTimer) await saveNow();
    await loadInto(data);
    await saveNow();
  } catch (err) {
    alert('Could not import scene: ' + err.message);
  }
}

/* ---------- Tools & keyboard ---------- */

const HINTS = {
  select: 'Click to select, Shift-click or drag a box for several, Alt-click hides/reveals. T toggles visibility, Del deletes. Drag the blue player view box by its edge to move what players see.',
  reveal: 'Paint to reveal. [ and ] change brush size. Ctrl+Z undoes.',
  hide: 'Paint to hide. [ and ] change brush size. Ctrl+Z undoes.',
  revealRect: 'Drag a box to reveal it.',
  hideRect: 'Drag a box to cover it with fog.',
  wall: 'Click to add wall points (snaps to half-squares and wall ends; Shift = free). Double-click, Esc or right-click ends. To edit a wall, click it with the Select tool (S).',
  door: 'Click two points to place a door (or secret door, see “Draw as”). Click a door’s icon with any other tool to open/close it.',
  shape: 'Column: drag from the centre. Block: drag corner to corner. Curved wall: drag from one end to the other, then move to bend it and click. Select tool: click a shape to select all of it (Alt-click: one segment).',
  template: 'Drag from the origin square corner to size and aim the template. Alt+wheel resizes, Shift+wheel rotates.',
  light: 'Click to place a light. Needs Darkness above 0 to be visible.',
  view: 'Click to centre the player screen there, or drag to move it. Arrow keys move it one square (Shift: five). Wheel zooms (unless squares are locked).',
  measure: 'Drag to measure. Players see it too unless turned off.',
  ping: 'Click to ping a spot on both screens.',
  calibrate: 'Zoom in and drag a box exactly over ONE grid square printed on the map (for hex grids: a box tightly around one hex).',
  libPlace: 'Click the map to place the effect (Shift-click to place more; hold Alt to place off the grid). Esc cancels.',
};

function setTool(t) {
  if (t !== 'libPlace') libArmed = null;
  if (t !== 'wall' && t !== 'door') chain = null;
  if (t !== 'shape') arcDraft = null;
  // keep "Draw as" consistent with the tool: doors for the Doors tool, walls otherwise
  const k = $('wallKind');
  if (t === 'door' && !isDoorKind(k.value)) k.value = 'door';
  if ((t === 'wall' || t === 'shape') && isDoorKind(k.value)) k.value = 'wall';
  tool = t;
  document.querySelectorAll('#tools button').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  canvas.style.cursor = { select: 'default', view: 'move' }[t] || 'crosshair';
  $('hint').textContent = HINTS[t] || '';
  if (WALL_TOOLS.includes(t) && !$('showWalls').checked) { $('showWalls').checked = true; }
  redraw();
}
document.querySelectorAll('#tools button').forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));

let hintTimer;
function flashHint(text, ms = 3500) {
  $('hint').textContent = text;
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => ($('hint').textContent = HINTS[tool] || ''), ms);
}

addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea')) return;
  if (e.code === 'Space') { spaceDown = true; canvas.style.cursor = 'grab'; e.preventDefault(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); return fogUndo(); }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  const keys = {
    s: 'select', r: 'reveal', h: 'hide', R: 'revealRect', H: 'hideRect', w: 'wall', d: 'door', o: 'shape',
    a: 'template', l: 'light', v: 'view', m: 'measure', p: 'ping',
  };
  if (keys[k]) return setTool(keys[k]);
  if (k === 'b') return toggleBlackout();
  if (k === 'c') return coverShown ? (setCoverShown(false), send({ t: 'cover', show: false })) : showCover();
  if (k === 'C') return revealCover();
  if (k === 't') return toggleHiddenSelection();
  if (k === '[' || k === ']') {
    const el = $('brushSize');
    el.value = Number(el.value) * (k === ']' ? 1.2 : 1 / 1.2);
    setPref('brush', el.value);
    return redraw();
  }
  if (k === 'Delete' || k === 'Backspace') return deleteSelection();
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (tool === 'view' && arrows[k] && scene.map) {
    e.preventDefault();
    const step = scene.grid.size * (e.shiftKey ? 5 : 1);
    scene.view.cx += arrows[k][0] * step;
    scene.view.cy += arrows[k][1] * step;
    sendView();
    changed();
    return redraw();
  }
  if (k === 'Escape') {
    if (tool === 'libPlace') setTool('select');
    else if (chain || arcDraft) { chain = null; arcDraft = null; }
    else select([]);
    redraw();
  }
});
addEventListener('keyup', (e) => {
  if (e.code === 'Space') { spaceDown = false; canvas.style.cursor = ''; setTool(tool); }
});

/* ---------- Title cover & animated reveal ---------- */

function coverPayload() {
  return { ...scene.cover, title: scene.cover.title || scene.name };
}

function sendCover() {
  sendObjects(); // makes sure the cover image has reached the player
  send({ t: 'cover', show: coverShown, cover: coverPayload() });
}

function setCoverShown(on) {
  coverShown = on;
  $('coverBtn').classList.toggle('toggled', on);
  $('coverBtn').textContent = on ? 'Cover ON' : 'Cover';
  $('coverShow').textContent = on ? 'Hide cover (no animation)' : 'Show cover';
  if (!playerConnected && on) flashHint('The player display is not open yet; the cover will show when it connects.');
}

function showCover() {
  setCoverShown(true);
  sendCover();
}

function revealCover() {
  if (!coverShown) return flashHint('The cover is not showing. Press Cover first, set up the map, then Reveal.');
  setCoverShown(false);
  send({ t: 'reveal', anim: scene.cover.anim, duration: scene.cover.duration });
}

function coverChanged() {
  if (coverShown) sendCover();
  syncCoverUi();
  changed();
}

$('coverAnim').replaceChildren(...Object.entries(REVEAL_ANIMS).map(([k, v]) => new Option(v, k)));
$('coverTitle').oninput = (e) => { scene.cover.title = e.target.value; coverChanged(); };
$('coverSubtitle').oninput = (e) => { scene.cover.subtitle = e.target.value; coverChanged(); };
$('coverAnim').onchange = (e) => { scene.cover.anim = e.target.value; changed(); };
$('coverDuration').onchange = (e) => { scene.cover.duration = Math.min(20, Math.max(0.5, Number(e.target.value) || 4)); changed(); };
$('coverImage').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  scene.cover.assetId = (await addAsset(f)).id;
  coverChanged();
};
$('coverImageClear').onclick = () => { scene.cover.assetId = null; coverChanged(); };
$('coverShow').onclick = () => (coverShown ? (setCoverShown(false), send({ t: 'cover', show: false })) : showCover());
$('coverReveal').onclick = revealCover;
$('coverBtn').onclick = () => (coverShown ? (setCoverShown(false), send({ t: 'cover', show: false })) : showCover());
$('revealBtn').onclick = revealCover;

function syncCoverUi() {
  $('coverTitle').value = scene.cover.title;
  $('coverTitle').placeholder = scene.name;
  $('coverSubtitle').value = scene.cover.subtitle;
  $('coverAnim').value = scene.cover.anim;
  $('coverDuration').value = scene.cover.duration;
  $('coverImageClear').disabled = !scene.cover.assetId;
}

function toggleBlackout() {
  blackout = !blackout;
  $('blackoutBtn').classList.toggle('toggled', blackout);
  $('blackoutBtn').textContent = blackout ? 'Blackout ON' : 'Blackout';
  send({ t: 'blackout', on: blackout });
}

/* ---------- Side panel: scenes, map, player view ---------- */

$('sceneName').addEventListener('input', (e) => { scene.name = e.target.value || 'Untitled scene'; if (!scene.cover.title) coverChanged(); else changed(); });
$('newScene').onclick = newScene;
$('exportScene').onclick = async () => store.exportScene(scene, assets, scene.map ? await fog.toBytes() : null);
$('importScene').onchange = (e) => { e.target.files[0] && importFile(e.target.files[0]); e.target.value = ''; };
$('mapFile').onchange = (e) => { e.target.files[0] && loadMap(e.target.files[0]); e.target.value = ''; };
$('foundryFile').onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.some((f) => f.name.toLowerCase().endsWith('.json'))) return alert('Select the scene .json exported from Foundry (plus its images if needed).');
  importFoundry(files).catch((err) => alert('Foundry import failed: ' + err.message));
};

$('viewFit').onclick = () => fitPlayerView();
$('viewMatch').onclick = matchPlayerToGm;
$('viewZoomIn').onclick = () => zoomPlayer(1.25);
$('viewZoomOut').onclick = () => zoomPlayer(0.8);
$('viewRotate').onclick = () => { scene.view.rot = (scene.view.rot + 90) % 360; sendView(); changed(); };
$('followGm').onchange = (e) => e.target.checked && matchPlayerToGm();
$('lockCellPx').onchange = (e) => {
  const v = Number(e.target.value);
  scene.view.lockCellPx = v >= 10 ? v : null;
  setPref('inchSquares', false); // a typed size overrides the automatic 1-inch lock
  applyLock();
  sendView();
  syncScreenUi();
  changed();
};

/* ---------- Side panel: fog, walls, atmosphere ---------- */

// Fog of war mode is stored as scene.fogEnabled (the painted fog mask) + scene.vision.enabled (auto).
const fogModeOf = (s) => (s.vision.enabled ? 'auto' : s.fogEnabled ? 'manual' : 'off');
$('fogMode').onchange = (e) => {
  const mode = e.target.value;
  scene.fogEnabled = mode !== 'off';
  scene.vision.enabled = mode === 'auto';
  sendPatch({ fogEnabled: scene.fogEnabled, vision: scene.vision });
  syncFogUi();
  if (mode === 'auto') {
    updateExploration();
    if (!scene.tokens.some(hasVision)) flashHint('Players now see only what tokens with “Has vision” can see (hidden ones too). Add one to reveal anything.', 6000);
  }
  changed();
};
function syncFogUi() {
  $('fogMode').value = fogModeOf(scene);
  $('autoFogOptions').hidden = !scene.vision.enabled;
  $('visionExplore').checked = scene.vision.explore;
}
$('brushSize').value = pref('brush', 80);
$('brushSize').oninput = (e) => { setPref('brush', e.target.value); redraw(); };
$('brushSnap').checked = pref('brushSnap', false);
$('brushSnap').onchange = (e) => setPref('brushSnap', e.target.checked);
$('fogAlpha').value = pref('fogAlpha', 0.5);
$('fogAlpha').oninput = (e) => { setPref('fogAlpha', Number(e.target.value)); redraw(); };
$('revealAll').onclick = () => { if (!scene.map) return; pushFogHistory(); fogOp({ mode: 'reveal', shape: 'all' }); };
$('hideAll').onclick = () => { if (!scene.map) return; pushFogHistory(); fogOp({ mode: 'hide', shape: 'all' }); };
$('fogUndo').onclick = fogUndo;

$('visionExplore').onchange = (e) => { scene.vision.explore = e.target.checked; sendPatch({ vision: scene.vision }); updateExploration(); changed(); };
$('showWalls').checked = pref('showWalls', true);
$('showWalls').onchange = (e) => { setPref('showWalls', e.target.checked); redraw(); };
$('wallKind').onchange = (e) => {
  const door = isDoorKind(e.target.value);
  if (door && tool !== 'door') setTool('door');
  else if (!door && tool === 'door') setTool('wall');
};
const selectedWallList = () => scene.walls.filter((w) => selWalls.has(w.id));
function editSelectedWalls(fn) {
  const walls = selectedWallList();
  if (!walls.length) return;
  walls.forEach(fn);
  wallsChanged();
}
$('wSelKind').onchange = (e) => editSelectedWalls((w) => {
  const K = WALL_KINDS[e.target.value];
  // keep a one-way wall's chosen side when switching between wall types
  Object.assign(w, K, { dir: K.dir ? w.dir || K.dir : 0 });
  if (!w.door) w.open = false;
});
$('wSight').onchange = (e) => editSelectedWalls((w) => { w.sight = e.target.checked; });
$('wLight').onchange = (e) => editSelectedWalls((w) => { w.light = e.target.checked; });
$('wOneWay').onclick = () => editSelectedWalls((w) => { w.dir ||= 1; });
$('wFlip').onclick = () => editSelectedWalls((w) => { w.dir = w.dir === 1 ? 2 : 1; });
$('wBothWays').onclick = () => editSelectedWalls((w) => { w.dir = 0; });
$('wDelete').onclick = () => deleteSelection();
$('wallClear').onclick = () => {
  if (!scene.walls.length || !confirm(`Delete all ${scene.walls.length} walls and doors?`)) return;
  scene.walls = [];
  wallsChanged();
};

function syncWallUi() {
  const count = (k) => scene.walls.filter((w) => wallKindOf(w) === k).length;
  const doors = scene.walls.filter((w) => w.door).length;
  const parts = [`${scene.walls.length - doors} walls`, `${doors} doors`];
  for (const [k, label] of [['secret', 'secret'], ['window', 'windows'], ['oneway', 'one-way']]) if (count(k)) parts.push(`${count(k)} ${label}`);
  $('wallInfo').textContent = parts.join(', ') + '.' + (scene.walls.length ? ' Click a door icon on the map to open/close it.' : ' Draw them with the Walls tool, or import a .dd2vtt / Foundry scene.');
  // drop selected ids whose walls no longer exist (deleted, cleared, new scene)
  for (const id of selWalls) if (!scene.walls.some((w) => w.id === id)) selWalls.delete(id);
  const walls = selectedWallList();
  $('wallEditor').hidden = !walls.length;
  if (walls.length) {
    const shapes = new Set(walls.map((w) => w.group).filter(Boolean)).size;
    $('wallSelInfo').textContent = `${walls.length} segment${walls.length > 1 ? 's' : ''} selected` + (shapes ? ` (${shapes} shape${shapes > 1 ? 's' : ''})` : '') + '. Del deletes.';
    const kinds = new Set(walls.map(wallKindOf));
    $('wSelKind').value = kinds.size === 1 ? [...kinds][0] : '';
    const tri = (el, vals) => {
      el.indeterminate = vals.some(Boolean) && !vals.every(Boolean);
      el.checked = vals.every(Boolean);
    };
    tri($('wSight'), walls.map((w) => w.sight !== false));
    tri($('wLight'), walls.map((w) => (w.light ?? w.sight) !== false));
    $('wFlip').disabled = !walls.some((w) => w.dir);
  }
  redraw();
}

const atmo = (key, read, evt = 'input') => $(key === 'darkness' ? 'darkness' : key === 'intensity' ? 'weatherIntensity' : 'weather').addEventListener(evt, (e) => {
  scene.atmosphere[key] = read(e.target);
  sendPatch({ atmosphere: scene.atmosphere });
  changed();
});
atmo('weather', (el) => el.value, 'change');
atmo('intensity', (el) => Number(el.value));
atmo('darkness', (el) => Number(el.value));
$('darkness').addEventListener('change', () => scene.vision.enabled && updateExploration());

/* ---------- Side panel: grid ---------- */

const gridFields = {
  gridType: ['type', String],
  gridSize: ['size', Number], gridOx: ['ox', Number], gridOy: ['oy', Number],
  gridColor: ['color', String], gridOpacity: ['opacity', Number],
  gridShowGM: ['showGM', Boolean], gridShowPlayer: ['showPlayer', Boolean],
  gridFeet: ['feetPerCell', Number], gridDiagonal: ['diagonal', String],
};
for (const [id, [key, cast]] of Object.entries(gridFields)) {
  const el = $(id);
  el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', () => {
    const v = el.type === 'checkbox' ? el.checked : cast(el.value);
    if (cast === Number && !(v > 0 || (key !== 'size' && key !== 'feetPerCell' && Number.isFinite(v)))) return;
    scene.grid[key] = v;
    if (key === 'size') { applyLock(); sendView(); }
    if (key === 'type') {
      syncGridUi();
      if (v !== 'square') flashHint('Hex grid on. Use Align grid and drag a box around ONE hex to line it up with the map.', 6000);
    }
    sendPatch({ grid: scene.grid });
    changed();
  });
}

function syncGridUi() {
  for (const [id, [key]] of Object.entries(gridFields)) {
    const el = $(id);
    if (el.type === 'checkbox') el.checked = scene.grid[key];
    else el.value = scene.grid[key];
  }
  const hex = isHex(scene.grid);
  $('gridDiagonalWrap').hidden = hex;
  $('gridSizeLabel').firstChild.textContent = hex ? 'Hex size, flat side to flat side (map px) ' : 'Square size (map px) ';
  $('gridOffsetHint').hidden = !hex;
  $('brushSnapLabel').lastChild.textContent = hex ? ' Brush & boxes reveal whole hexes' : ' Brush & boxes reveal whole grid squares';
}

/* ---------- Side panel: tokens ---------- */

$('addPC').onclick = () => scene.map && addToken({ kind: 'pc' });
$('addNPC').onclick = () => scene.map && addToken({ kind: 'npc' });
$('tokenImage').onchange = (e) => { if (scene.map) addTokensFromFiles([...e.target.files]); e.target.value = ''; };
$('revealSel').onclick = () => setHidden([...selTokens(), ...selEffects()], false);
$('hideSel').onclick = () => setHidden([...selTokens(), ...selEffects()], true);

$('tLight').replaceChildren(new Option('None', ''), ...Object.entries(LIGHT_PRESETS).map(([k, v]) => new Option(v.label, k)));

const oneToken = () => (sel.size === 1 ? findToken([...sel][0]) : null);
const oneEffect = () => (sel.size === 1 ? findEffect([...sel][0]) : null);

function bindField(getObj, id, key, read, evt = 'input', after) {
  $(id).addEventListener(evt, () => {
    const o = getObj();
    if (!o) return;
    o[key] = read($(id));
    after?.(o);
    sendObjects();
    renderLists();
    changed();
  });
}
const tokenField = (id, key, read, evt, after) => bindField(oneToken, id, key, read, evt, after);
tokenField('tName', 'name', (el) => el.value);
tokenField('tColor', 'color', (el) => el.value);
tokenField('tSize', 'size', (el) => Number(el.value), 'change', (t) => { Object.assign(t, snapToken(scene.grid, t.x, t.y, t.size)); redecodeToken(t); });
tokenField('tLight', 'light', (el) => el.value || null, 'change', () => {
  if (!scene.atmosphere.darkness) flashHint('Token light shows when Darkness is above 0.');
});
tokenField('tHidden', 'hidden', (el) => el.checked, 'change', () => scene.vision.enabled && updateExploration());
tokenField('tShowName', 'showName', (el) => el.checked, 'change');
tokenField('tVision', 'vision', (el) => el.checked, 'change', () => scene.vision.enabled && updateExploration());
tokenField('tCondition', 'condition', (el) => el.checked, 'change');
tokenField('tVisionRange', 'visionRange', (el) => Math.max(0, Number(el.value) || 0), 'change', () => scene.vision.enabled && updateExploration());
$('tImage').onchange = async (e) => {
  const t = oneToken();
  const f = e.target.files[0];
  e.target.value = '';
  if (!t || !f) return;
  t.assetId = (await addAsset(f, tokenDecode(t.size))).id;
  objectsChanged();
};
$('tDelete').onclick = deleteSelection;
$('tDuplicate').onclick = () => {
  const t = oneToken();
  if (!t) return;
  const copy = { ...t, id: uid(), x: t.x + scene.grid.size * Math.max(1, t.size) };
  copy.name = t.name.replace(/\d+$/, (n) => String(Number(n) + 1));
  if (copy.name === t.name) copy.name += ' 2';
  scene.tokens.push(copy);
  select([copy.id]);
  objectsChanged();
};

/* ---------- Side panel: effects ---------- */

$('effectFile').onchange = (e) => { if (scene.map) addEffectsFromFiles([...e.target.files]); e.target.value = ''; };
$('eShape').replaceChildren(...Object.entries(TEMPLATE_SHAPES).map(([k, v]) => new Option(v, k)));
const effectField = (id, key, read, evt, after) => bindField(oneEffect, id, key, read, evt, after);
effectField('eName', 'name', (el) => el.value);
effectField('eLayer', 'layer', (el) => el.value, 'change');
effectField('eRot', 'rot', (el) => Number(el.value) || 0);
effectField('eOpacity', 'opacity', (el) => Number(el.value));
effectField('eShape', 'shape', (el) => el.value, 'change');
effectField('eSize', 'size', (el) => Math.max(5, Number(el.value) || 5));
effectField('eColor', 'color', (el) => el.value);
effectField('eArea', 'area', (el) => el.value || undefined, 'change');
effectField('eWidth', 'w', (el) => Math.max(1, Math.round(Number(el.value) || 1)) * scene.grid.size, 'change', (o) => { if (o.h) o.h = undefined; snapEffect(o); });
effectField('eBlend', 'blend', (el) => el.value, 'change');
effectField('eBright', 'bright', (el) => Math.max(0, Number(el.value) || 0));
effectField('eDim', 'dim', (el) => Math.max(0, Number(el.value) || 0));
effectField('eFlicker', 'flicker', (el) => el.checked, 'change');
effectField('eHidden', 'hidden', (el) => el.checked, 'change');
effectField('eLocked', 'locked', (el) => el.checked, 'change');
$('eDelete').onclick = deleteSelection;
$('eDuplicate').onclick = () => {
  const e = oneEffect();
  if (!e) return;
  const copy = { ...structuredClone(e), id: uid(), x: e.x + scene.grid.size, y: e.y + scene.grid.size };
  scene.effects.push(copy);
  select([copy.id]);
  objectsChanged();
};

/* ---------- Lists & editors ---------- */

function listItem(o, label, color, onSelect) {
  const li = document.createElement('li');
  li.className = sel.has(o.id) ? 'active' : '';
  li.innerHTML = `<button class="eye" title="Visible to players? (click to toggle)"></button><span class="dot"></span><span class="name"></span>`;
  const eye = li.querySelector('.eye');
  eye.textContent = o.hidden ? '⊘' : '👁';
  eye.classList.toggle('off', !!o.hidden);
  eye.onclick = (ev) => { ev.stopPropagation(); setHidden([o], !o.hidden); };
  li.querySelector('.dot').style.background = color;
  li.querySelector('.name').textContent = label;
  li.onclick = (ev) => (ev.shiftKey ? toggleInSelection(o.id) : select([o.id]));
  li.ondblclick = () => { camera.cx = o.x; camera.cy = o.y; onGmCameraMoved(); };
  return li;
}

function renderLists() {
  $('tokenList').replaceChildren(...scene.tokens.map((t) => listItem(t, t.name, t.color)));
  $('effectList').replaceChildren(...scene.effects.map((e) =>
    listItem(e, effectLabel(e) + (e.locked ? ' 🔒' : ''), e.type === 'image' ? '#888' : e.color)));
}

function syncSelectionUi() {
  renderLists();
  const t = oneToken();
  $('tokenEditor').hidden = !t;
  if (t) {
    $('tName').value = t.name;
    $('tColor').value = t.color;
    $('tSize').value = String(t.size);
    $('tLight').value = t.light || '';
    $('tHidden').checked = t.hidden;
    $('tShowName').checked = t.showName;
    $('tVision').checked = t.vision ?? t.kind === 'pc';
    $('tCondition').checked = t.condition;
    $('tVisionRange').value = tokenVisionFt(t);
  }
  const e = oneEffect();
  $('effectEditor').hidden = !e;
  if (e) {
    document.querySelectorAll('#effectEditor [data-for]').forEach((el) => {
      el.hidden = !el.dataset.for.split(' ').includes(e.type);
    });
    $('eName').value = e.name || '';
    $('eLayer').value = e.layer;
    $('eRot').value = e.rot || 0;
    $('eOpacity').value = e.opacity ?? 1;
    $('eHidden').checked = e.hidden;
    $('eLocked').checked = !!e.locked;
    if (e.type === 'template') { $('eShape').value = e.shape; $('eSize').value = e.size; }
    if (e.type !== 'image') $('eColor').value = e.color;
    if (e.type === 'image') { $('eWidth').value = +(e.w / scene.grid.size).toFixed(2); $('eBlend').value = e.blend || 'source-over'; $('eArea').value = e.area || ''; }
    if (e.type === 'light') { $('eBright').value = e.bright; $('eDim').value = e.dim; $('eFlicker').checked = !!e.flicker; }
  }
}

function syncUi() {
  $('sceneName').value = scene.name;
  $('mapInfo').textContent = scene.map ? `${scene.map.w} × ${scene.map.h} px${isVideoMap() ? ' (animated)' : ''}` : 'No map loaded.';
  $('dropHint').hidden = !!scene.map;
  syncFogUi();
  applyInchSetting();
  syncScreenUi();
  $('weather').value = scene.atmosphere.weather;
  $('weatherIntensity').value = scene.atmosphere.intensity;
  $('darkness').value = scene.atmosphere.darkness;
  syncGridUi();
  syncWallUi();
  syncSelectionUi();
  syncCoverUi();
}

const isVideoMap = () => scene.map && assets.get(scene.map.assetId)?.mime.startsWith('video/');

/* ---------- Player window / displays ---------- */

async function refreshDisplays(list) {
  const selEl = $('displaySelect');
  if (!window.tabletop) { selEl.hidden = true; return; }
  list = list || (await window.tabletop.listDisplays());
  const prev = selEl.value;
  selEl.replaceChildren(...list.map((d) => new Option(d.label, d.id)));
  const ext = list.find((d) => !d.primary);
  selEl.value = list.some((d) => String(d.id) === prev) ? prev : String((ext || list[0])?.id ?? '');
}
window.tabletop?.onDisplaysChanged(refreshDisplays);

$('openPlayer').onclick = () => {
  if (window.tabletop) window.tabletop.openPlayer(Number($('displaySelect').value));
  else window.open('player.html', 'tabletop-player', 'popup,width=1280,height=720');
};
$('blackoutBtn').onclick = toggleBlackout;

/* ---------- Render loop ---------- */

function overlay(c, px) {
  if (tool === 'libPlace' && libArmed && mouseMap) {
    const { w: mw, h: mh } = mediaSize(libArmed.media);
    const w = libArmed.item.defaults.size * scene.grid.size, h = mw ? (w * mh) / mw : w;
    const at = libPlacePoint(libArmed.item, libArmed.media, mouseMap, altDown);
    c.save();
    c.globalAlpha = 0.6 * libArmed.item.defaults.opacity;
    c.globalCompositeOperation = libArmed.item.defaults.blend;
    c.drawImage(libArmed.media, at.x - w / 2, at.y - h / 2, w, h);
    c.restore();
    if (!drawArea(c, scene.grid, at.x, at.y, w, h, effectArea({ area: libArmed.item.defaults.area }, libArmed.media), px, '#4da3ff')) {
      c.save();
      c.strokeStyle = '#4da3ff';
      c.lineWidth = 1.5 * px;
      c.setLineDash([6 * px, 4 * px]);
      c.strokeRect(at.x - w / 2, at.y - h / 2, w, h);
      c.restore();
    }
  }
  if (preview) {
    c.save();
    c.lineWidth = 2 * px;
    c.strokeStyle = { calibrate: '#ffd34d', revealRect: '#7ee29a', select: '#4da3ff' }[preview.tool] || '#ff6b6b';
    c.setLineDash([8 * px, 5 * px]);
    c.strokeRect(preview.x, preview.y, preview.w, preview.h);
    c.restore();
  }
  if (!mouseMap || spaceDown) return;
  if (tool === 'reveal' || tool === 'hide') {
    c.save();
    c.lineWidth = 1.5 * px;
    c.strokeStyle = tool === 'reveal' ? '#7ee29a' : '#ff6b6b';
    c.beginPath();
    c.arc(mouseMap.x, mouseMap.y, Number($('brushSize').value) / 2, 0, Math.PI * 2);
    c.stroke();
    c.restore();
  }
  if (WALL_TOOLS.includes(tool) && drag?.kind !== 'wallEnd' && drag?.kind !== 'wallMove') {
    const q = snapWallPoint(mouseMap, false);
    const kind = tool === 'shape' && isDoorKind($('wallKind').value) ? 'wall' : $('wallKind').value;
    c.save();
    c.fillStyle = '#ffd34d';
    c.beginPath();
    c.arc(q.x, q.y, 4 * px, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = wallColor({ ...WALL_KINDS[kind] });
    c.lineWidth = 3 * px;
    c.setLineDash([8 * px, 5 * px]);
    c.beginPath();
    let pts = null, closed = false;
    if (chain) pts = [chain, q];
    else if (arcDraft) pts = arcPoints(arcDraft.a, arcDraft.b, mouseMap) || [arcDraft.a, arcDraft.b];
    else if (drag?.kind === 'shape') {
      const { start: a, end: b } = drag;
      if (drag.shape === 'column') { pts = circlePoints(a, Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))); closed = true; }
      else if (drag.shape === 'block') { pts = rectPoints(a, b); closed = true; }
      else pts = [a, b];
    }
    if (pts) {
      c.moveTo(pts[0].x, pts[0].y);
      for (const pt of pts.slice(1)) c.lineTo(pt.x, pt.y);
      if (closed) c.closePath();
      c.stroke();
    }
    c.restore();
  }
}

// The player view box's corners on the GM map.
function playerBoxCorners() {
  const s = viewSizeForBox();
  return new Camera(scene.view.cx, scene.view.cy, scene.view.scale, scene.view.rot).corners(s.w, s.h);
}

// Is p on the player view box's edge (or its label), where the Select tool can grab it?
function onPlayerBoxEdge(p) {
  if (!scene.map) return false;
  const c = playerBoxCorners();
  const tol = 8 / camera.scale;
  for (let i = 0; i < 4; i++) {
    const a = c[i], b = c[(i + 1) % 4];
    if (distToSegment(p.x, p.y, a.x, a.y, b.x, b.y) <= tol) return true;
  }
  // the "▲ player view" label just inside the top edge
  const mx = (c[0].x + c[1].x) / 2, my = (c[0].y + c[1].y) / 2;
  const cx = (c[0].x + c[2].x) / 2, cy = (c[0].y + c[2].y) / 2;
  const len = Math.hypot(cx - mx, cy - my) || 1;
  const lx = mx + ((cx - mx) / len) * 12 / camera.scale, ly = my + ((cy - my) / len) * 12 / camera.scale;
  return Math.hypot(p.x - lx, p.y - ly) <= 90 / camera.scale;
}

// " · 36.6 × 20.6 squares (1″)": how much of the map fits on the player screen.
function playerViewLabel() {
  const cell = scene.view.scale * scene.grid.size;
  if (!scene.map || !cell) return '';
  const { w, h } = rotatedPlayerSize();
  const f = (v) => (Math.round(v * 10) / 10).toString();
  return ` · ${f(w / cell)} × ${f(h / cell)} squares` + (inchOn() && scene.view.lockCellPx ? ' (1″)' : '')
    + (playerConnected ? '' : ' · not connected');
}

function frame() {
  const now = performance.now();
  pings = pings.filter((p) => now - p.t0 < 1600);
  if (dirty || pings.length || sceneAnimates(scene, images)) {
    viewSize = fitCanvas(canvas);
    render(ctx, viewSize.w, viewSize.h, scene, {
      role: 'gm', camera, images, fog, time: now,
      fogAlpha: Number($('fogAlpha').value),
      selected: sel, selectedWalls: selWalls, showWalls: $('showWalls').checked || WALL_TOOLS.includes(tool),
      pings, measureLine, overlay,
      playerRect: scene.map ? playerBoxCorners() : null,
      playerLabel: playerViewLabel(),
    });
    dirty = false;
  }
  requestAnimationFrame(frame);
}

new ResizeObserver(redraw).observe(stage);
canvas.addEventListener('pointerleave', () => { mouseMap = null; redraw(); });

/* ---------- Boot ---------- */

(async () => {
  setTool('select');
  showFoundryDir();
  await refreshDisplays();
  await refreshLibrary().catch((err) => console.warn('library', err));
  refreshLinkedFolders({ rescan: true }).then(() => refreshLibrary()).catch((err) => console.warn('linked folders', err));
  const list = await store.listScenes();
  const last = list.find((s) => s.id === pref('lastScene')) || list[0];
  if (last) await switchScene(last.id);
  else await newScene();
  requestAnimationFrame(frame);
})();
