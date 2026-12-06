// Importers for premade maps: Universal VTT (Dungeondraft, DungeonFog, ...) and Foundry VTT scene exports.
import { uid } from './board.js';

const IMAGE_SIG = [
  ['iVBOR', 'image/png'], ['/9j/', 'image/jpeg'], ['UklGR', 'image/webp'], ['R0lGOD', 'image/gif'],
];

function b64ToBytes(b64) {
  const clean = b64.replace(/^data:[^,]+,/, '');
  const mime = IMAGE_SIG.find(([sig]) => clean.startsWith(sig))?.[1] || 'image/png';
  return { mime, bytes: Uint8Array.from(atob(clean), (c) => c.charCodeAt(0)).buffer };
}

export const isUvttName = (name) => /\.(dd2vtt|uvtt|df2vtt)$/i.test(name);

/* ---------- Universal VTT ---------- */

// Returns { name, mapAsset, grid, walls, lights }
export function parseUvtt(json, name) {
  const res = json.resolution || {};
  const ppg = res.pixels_per_grid || 70;
  const ox = (res.map_origin?.x || 0) * ppg, oy = (res.map_origin?.y || 0) * ppg;
  const P = (p) => ({ x: p.x * ppg - ox, y: p.y * ppg - oy });

  const walls = [];
  const addPolyline = (line, extra = {}) => {
    for (let i = 0; i + 1 < line.length; i++) {
      const a = P(line[i]), b = P(line[i + 1]);
      walls.push({ id: uid(), x1: a.x, y1: a.y, x2: b.x, y2: b.y, door: 0, open: false, sight: true, ...extra });
    }
  };
  for (const line of json.line_of_sight || []) addPolyline(line);
  for (const line of json.objects_line_of_sight || []) addPolyline(line);
  for (const portal of json.portals || []) {
    if (portal.bounds?.length >= 2) addPolyline(portal.bounds, { door: 1, open: portal.closed === false });
  }

  const lights = (json.lights || []).map((l) => {
    const p = P(l.position);
    const col = (l.color || 'ffffffff').replace('#', '');
    const color = '#' + (col.length === 8 ? col.slice(2) : col.slice(0, 6));
    const rangeFt = (l.range || 4) * 5; // UVTT ranges are in grid squares
    return { x: p.x, y: p.y, bright: rangeFt / 2, dim: rangeFt, color, flicker: false };
  });

  return {
    name,
    mapAsset: b64ToBytes(json.image),
    grid: { size: ppg, ox: 0, oy: 0 },
    walls,
    lights,
  };
}

/* ---------- Foundry VTT scene export ("Export Data" on a scene) ---------- */

// resolve(src) -> Promise<{mime, bytes} | null>, used to fetch images referenced by path.
// Returns { name, mapSrc, mapAsset, grid, walls, lights, tiles, tokens, darkness, vision, warnings }
export async function parseFoundryScene(json, resolve) {
  const warnings = [];
  const size = json.grid?.size ?? json.grid ?? 100;
  const gridType = json.grid?.type ?? json.gridType ?? 1;
  if (gridType === 0) warnings.push('Scene is gridless; a square grid was added.');
  // Foundry GRID_TYPES: 1 square, 2 odd-r, 3 even-r (pointy-top rows), 4 odd-q, 5 even-q (flat-top columns)
  const hexType = gridType === 2 || gridType === 3 ? 'hexRows' : gridType === 4 || gridType === 5 ? 'hexCols' : null;
  const long = (2 * size) / Math.sqrt(3); // hex vertex-to-vertex size
  const sizeX = hexType === 'hexCols' ? long : size;
  const sizeY = hexType === 'hexRows' ? long : size;
  const distance = json.grid?.distance ?? json.gridDistance ?? 5;
  const width = json.width, height = json.height;
  const padding = json.padding ?? 0.25;
  // Padding exactly as Foundry computes it (client Scene#getDimensions → grid.calculateDimensions).
  let padX, padY;
  if (!hexType) {
    padX = Math.ceil(padding * width * (1 / size)) * size;
    padY = Math.ceil(padding * height * (1 / size)) * size;
  } else {
    const cols = hexType === 'hexCols';
    const strideX = cols ? 0.75 * sizeX : sizeX, strideY = cols ? sizeY : 0.75 * sizeY;
    padX = padding ? Math.ceil(padding * width * (1 / strideX)) * strideX : 0;
    padY = padding ? Math.ceil(padding * height * (1 / strideY)) * strideY : 0;
    if (padding && Math.round(cols ? padX / strideX : padY / strideY) % 2 !== 0) {
      if (cols) padY += sizeY / 2;
      else padX += sizeX / 2;
    }
  }
  // The map image sits at (pad - shift) on Foundry's canvas; v14 calls the shift shiftX/Y, older versions background.offsetX/Y.
  const shiftX = json.shiftX ?? json.background?.offsetX ?? json.backgroundX ?? 0;
  const shiftY = json.shiftY ?? json.background?.offsetY ?? json.backgroundY ?? 0;
  const dx = shiftX - padX, dy = shiftY - padY;

  // v14 keeps background/foreground images on "levels"; older versions on the scene itself.
  const level = json.levels?.find((l) => l._id === json.initialLevel) || json.levels?.[0];

  const mapSrc = level?.background?.src ?? json.background?.src ?? json.img;
  const foregroundSrc = level?.foreground?.src ?? (typeof json.foreground === 'string' ? json.foreground : json.foreground?.src);
  if (!mapSrc) throw new Error('This scene has no background image.');
  const mapAsset = await resolve(mapSrc);

  const walls = (json.walls || []).map((w) => {
    const [x1, y1, x2, y2] = w.c;
    const sight = (w.sight ?? w.sense ?? 20) !== 0;
    const light = (w.light ?? w.sense ?? 20) !== 0;
    return {
      id: uid(), x1: x1 + dx, y1: y1 + dy, x2: x2 + dx, y2: y2 + dy,
      door: w.door || 0, open: w.ds === 1, sight, light, dir: w.dir || 0,
    };
  });

  const lights = (json.lights || []).map((l) => {
    const c = l.config || l;
    const anim = c.animation?.type || l.lightAnimation?.type;
    return {
      x: l.x + dx, y: l.y + dy, hidden: !!l.hidden,
      // radii are in scene distance units, which become our feet-per-square
      bright: c.bright || 0, dim: c.dim || 0,
      color: c.color || l.tintColor || '#ffffff',
      flicker: ['torch', 'flame', 'fairy', 'pulse', 'candle'].includes(anim),
    };
  }).filter((l) => l.dim > 0 || l.bright > 0);

  const tiles = [];
  if (foregroundSrc) {
    const asset = await resolve(foregroundSrc);
    if (asset) {
      tiles.push({ asset, x: width / 2, y: height / 2, w: width, h: height, rot: 0, opacity: 1, hidden: true, layer: 'above', name: 'Foreground' });
      warnings.push('The scene foreground image was added as a hidden effect (show it from the Effects list).');
    } else warnings.push(`Foreground image not found: ${foregroundSrc}`);
  }
  for (const t of json.tiles || []) {
    const src = t.texture?.src ?? t.img;
    if (!src) continue;
    const asset = await resolve(src);
    if (!asset) { warnings.push(`Tile image not found: ${src}`); continue; }
    // v14: occlusion.modes (any mode but NONE makes it fade under tokens); older: overhead / occlusion.mode
    const overhead = t.overhead || t.occlusion?.mode > 0 || (t.occlusion?.modes || []).some((m) => m !== 0);
    tiles.push({
      asset, x: t.x + dx + t.width / 2, y: t.y + dy + t.height / 2, w: t.width, h: t.height,
      rot: t.rotation || 0, opacity: t.alpha ?? 1, hidden: !!t.hidden, layer: overhead ? 'roof' : 'below', name: t.name,
    });
  }

  const tokens = [];
  for (const t of json.tokens || []) {
    const src = t.texture?.src ?? t.img;
    const asset = src ? await resolve(src) : null;
    const w = t.width || 1;
    tokens.push({
      asset, name: t.name || 'Token', size: w,
      x: t.x + dx + (w * sizeX) / 2, y: t.y + dy + ((t.height || w) * sizeY) / 2,
      hidden: !!t.hidden, kind: t.disposition === 1 && t.actorLink ? 'pc' : 'npc',
      // vision range in the scene's distance units (feet); v10+: sight.range, older: dimSight / brightSight
      visionRange: t.sight?.range ?? (Math.max(t.dimSight || 0, t.brightSight || 0) || undefined),
    });
  }

  const darkness = json.environment?.darknessLevel ?? json.darkness ?? 0;
  if (!mapAsset) warnings.push(`Map image not found: ${mapSrc}`);
  return {
    name: json.name || 'Foundry scene', mapSrc, mapAsset,
    grid: hexType
      ? {
        type: hexType, size, feetPerCell: distance,
        // centre of Foundry's first hex: shifted half a hex on even-offset grids
        // centre of Foundry's hex (0,0) (HexagonalGrid#getCenterPoint), moved into map-image space
        ox: (hexType === 'hexRows' ? (gridType === 3 ? size / 2 : 0) : sizeX / 2) + dx,
        oy: (hexType === 'hexCols' ? (gridType === 5 ? size / 2 : 0) : sizeY / 2) + dy,
      }
      : { type: 'square', size, ox: ((dx % size) + size) % size, oy: ((dy % size) + size) % size, feetPerCell: distance },
    walls, lights, tiles, tokens, darkness,
    vision: { enabled: !!json.tokenVision && walls.length > 0, explore: json.fog?.mode !== undefined ? json.fog.mode !== 0 : json.fogExploration ?? true },
    warnings,
  };
}
