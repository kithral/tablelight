// Walls, doors and line-of-sight (visibility polygons), Foundry-style.
//
// wall: { id, x1, y1, x2, y2,
//   door: 0 | 1 | 2 (none | door | secret door), open: bool,
//   sight: bool (blocks vision), light: bool (blocks light; missing = same as sight),
//   dir: 0 | 1 | 2 (blocks from both sides | only from side 1 | only from side 2, Foundry's WALL_DIRECTIONS),
//   group?: id shared by the segments of one shape (column, block, curve) }

// Which side of the wall (x1,y1)->(x2,y2) the point is on: 1 (left), 2 (right) or 0 (on the line).
// Same orientation test as Foundry's Wall#orientPoint, so imported one-way walls keep their direction.
export function wallSide(w, x, y) {
  const o = (w.y1 - y) * (w.x2 - x) - (w.x1 - x) * (w.y2 - y);
  return o === 0 ? 0 : o < 0 ? 1 : 2;
}

// Does this wall block vision (mode 'sight') or light (mode 'light') coming from (ox, oy)?
export function wallBlocks(w, mode, ox, oy) {
  if (w.door && w.open) return false;
  if ((mode === 'light' ? w.light ?? w.sight : w.sight) === false) return false;
  return !w.dir || wallSide(w, ox, oy) === w.dir;
}

// Visibility polygon from (ox, oy) against wall segments, bounded by a rectangle
// and optionally by a radius. Returns a flat [x0, y0, x1, y1, ...] array.
export function visibilityPolygon(ox, oy, walls, bounds, radius = Infinity, mode = 'sight') {
  const segs = [];
  for (const w of walls) {
    if (!wallBlocks(w, mode, ox, oy)) continue;
    if (radius !== Infinity && distToSegment(ox, oy, w.x1, w.y1, w.x2, w.y2) > radius) continue;
    segs.push([w.x1, w.y1, w.x2, w.y2]);
  }
  let { x, y, w, h } = bounds;
  if (radius !== Infinity) {
    const x2 = Math.min(x + w, ox + radius), y2 = Math.min(y + h, oy + radius);
    x = Math.max(x, ox - radius);
    y = Math.max(y, oy - radius);
    w = x2 - x;
    h = y2 - y;
  }
  segs.push([x, y, x + w, y], [x + w, y, x + w, y + h], [x + w, y + h, x, y + h], [x, y + h, x, y]);

  // Rays at every wall end (once per shared corner) and just either side of it.
  const angles = [];
  // With a radius, also cast evenly spaced rays so the result follows the circle's edge.
  if (radius !== Infinity) for (let i = 0; i < CIRCLE_RAYS; i++) angles.push(-Math.PI + (i / CIRCLE_RAYS) * 2 * Math.PI);
  const seen = new Set();
  for (const s of segs) {
    for (let k = 0; k < 4; k += 2) {
      const px = s[k], py = s[k + 1];
      const key = `${Math.round(px * 4)},${Math.round(py * 4)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const a = Math.atan2(py - oy, px - ox);
      angles.push(a - 1e-5, a, a + 1e-5);
    }
  }
  angles.sort((a, b) => a - b);

  const cast = segs.length > 64 ? gridCaster(segs, ox, oy, x, y, w, h) : null;
  const pts = [];
  let lastA = null;
  for (const a of angles) {
    if (lastA !== null && a - lastA < 1e-9) continue;
    lastA = a;
    const dx = Math.cos(a), dy = Math.sin(a);
    let best;
    if (cast) best = cast(dx, dy, radius);
    else {
      best = Infinity;
      for (const s of segs) {
        const t = raySegment(ox, oy, dx, dy, s);
        if (t < best) best = t;
      }
    }
    best = Math.min(best, radius);
    if (best < Infinity) pts.push(ox + dx * best, oy + dy * best);
  }
  return pts;
}

// Uniform grid over the segments, so each ray only tests the walls in the cells it passes through
// (Amanatides & Woo traversal) and stops at the first cell that holds a hit.
// Hundreds of times fewer tests than every ray against every wall on big Foundry maps.
function gridCaster(segs, ox, oy, bx, by, bw, bh) {
  if (ox < bx || oy < by || ox > bx + bw || oy > by + bh || !(bw > 0 && bh > 0)) return null;
  const n = Math.max(8, Math.min(128, Math.ceil(Math.sqrt(segs.length) * 2)));
  const cs = Math.max(bw, bh) / n;
  const nx = Math.ceil(bw / cs) + 1, ny = Math.ceil(bh / cs) + 1;
  const cells = new Array(nx * ny);
  const cellOf = (v, o, m) => Math.max(0, Math.min(m - 1, Math.floor((v - o) / cs)));
  segs.forEach((s, i) => {
    // cells along the segment (sampled at a third of a cell, plus both ends' neighbours by bbox for short ones)
    const len = Math.hypot(s[2] - s[0], s[3] - s[1]);
    const steps = Math.max(1, Math.ceil((len / cs) * 3));
    let last = -1;
    for (let k = 0; k <= steps; k++) {
      const px = s[0] + ((s[2] - s[0]) * k) / steps, py = s[1] + ((s[3] - s[1]) * k) / steps;
      const cx = cellOf(px, bx, nx), cy = cellOf(py, by, ny);
      // the segment may clip a neighbouring corner between samples: add the 3×3 block's edge cells it can touch
      for (let ix = cx - 1; ix <= cx + 1; ix++) {
        for (let iy = cy - 1; iy <= cy + 1; iy++) {
          if (ix < 0 || iy < 0 || ix >= nx || iy >= ny) continue;
          const c = iy * nx + ix;
          if (c === last) continue;
          if (!segTouchesCell(s, bx + ix * cs, by + iy * cs, cs)) continue;
          (cells[c] ||= []).includes(i) || cells[c].push(i);
        }
      }
      last = cy * nx + cx;
    }
  });
  const stamp = new Int32Array(segs.length);
  let ray = 0;
  const sx0 = cellOf(ox, bx, nx), sy0 = cellOf(oy, by, ny);
  return (dx, dy, radius) => {
    ray++;
    let cx = sx0, cy = sy0;
    const stepX = dx > 0 ? 1 : -1, stepY = dy > 0 ? 1 : -1;
    const tdx = dx ? cs / Math.abs(dx) : Infinity, tdy = dy ? cs / Math.abs(dy) : Infinity;
    let tmx = dx ? ((bx + (cx + (dx > 0 ? 1 : 0)) * cs) - ox) / dx : Infinity;
    let tmy = dy ? ((by + (cy + (dy > 0 ? 1 : 0)) * cs) - oy) / dy : Infinity;
    let best = Infinity;
    for (;;) {
      const list = cells[cy * nx + cx];
      if (list) {
        for (const i of list) {
          if (stamp[i] === ray) continue;
          stamp[i] = ray;
          const t = raySegment(ox, oy, dx, dy, segs[i]);
          if (t < best) best = t;
        }
      }
      const exit = Math.min(tmx, tmy);
      if (best <= exit || exit > radius) return best;
      if (tmx < tmy) { cx += stepX; tmx += tdx; } else { cy += stepY; tmy += tdy; }
      if (cx < 0 || cy < 0 || cx >= nx || cy >= ny) return best;
    }
  };
}

// Does the segment pass through the square cell (x, y, size)? (Liang-Barsky clip)
function segTouchesCell(s, x, y, size) {
  const e = size * 1e-3;
  let t0 = 0, t1 = 1;
  const dx = s[2] - s[0], dy = s[3] - s[1];
  for (const [p, q] of [[-dx, s[0] - (x - e)], [dx, x + size + e - s[0]], [-dy, s[1] - (y - e)], [dy, y + size + e - s[1]]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return true;
}

const CIRCLE_RAYS = 72;

function raySegment(ox, oy, dx, dy, [x1, y1, x2, y2]) {
  const sx = x2 - x1, sy = y2 - y1;
  const den = dx * sy - dy * sx;
  if (Math.abs(den) < 1e-12) return Infinity;
  const t = ((x1 - ox) * sy - (y1 - oy) * sx) / den;
  const u = ((x1 - ox) * dy - (y1 - oy) * dx) / den;
  return t >= 0 && u >= -1e-9 && u <= 1 + 1e-9 ? t : Infinity;
}

export function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function pointInPolygon(x, y, p) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], yi = p[i + 1], xj = p[j], yj = p[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function tracePolygon(ctx, p) {
  ctx.moveTo(p[0], p[1]);
  for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
  ctx.closePath();
}

// Party vision: every token with vision, hidden ones too (e.g. a hidden marker the GM moves with the party
// when the players use minis). The player display gets those it can't show as `scene.seers` (position and
// vision only), never the tokens themselves.
export const hasVision = (t) => t.vision ?? t.kind === 'pc';
export const visionSources = (scene) => [...scene.tokens.filter(hasVision), ...(scene.seers || [])];

// Cache keyed by position + wall revision (+ radius) so repeated frames don't recompute.
const cache = new Map();
export function cachedPolygon(key, fn) {
  if (cache.has(key)) return cache.get(key);
  const v = fn();
  cache.set(key, v);
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  return v;
}

// What the players can see is a list of regions; each region is a list of polygons and the
// visible part is where they all overlap (e.g. a PC's line of sight AND a light's lit area).
export function canSee(regions, x, y) {
  return regions.some((r) => r.every((p) => pointInPolygon(x, y, p)));
}

// Draw the visible part of each region: clip to all its polygons but the last, then fill that one.
// Regions that share their clip polygons (e.g. one PC's line of sight with each of 30 lit areas) are drawn
// with one clip and one fill of all their last polygons together: visibility polygons all wind the same
// way, so the nonzero fill is their union.
export function fillRegions(ctx, regions) {
  const groups = new Map(); // first polygon (by identity) -> regions; regions of one polygon go to null
  for (const r of regions) {
    if (r.some((p) => p.length < 6)) continue;
    const k = r.length > 1 ? r[0] : null;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  for (const [first, rs] of groups) {
    // the clip must be the same for the whole group: anything beyond [first, last] is drawn on its own
    const simple = rs.filter((r) => r.length <= 2), rest = rs.filter((r) => r.length > 2);
    if (simple.length) {
      ctx.save();
      if (first) { ctx.beginPath(); tracePolygon(ctx, first); ctx.clip(); }
      ctx.beginPath();
      for (const r of simple) tracePolygon(ctx, r.at(-1));
      ctx.fill();
      ctx.restore();
    }
    for (const r of rest) {
      ctx.save();
      for (const p of r.slice(0, -1)) { ctx.beginPath(); tracePolygon(ctx, p); ctx.clip(); }
      ctx.beginPath();
      tracePolygon(ctx, r.at(-1));
      ctx.fill();
      ctx.restore();
    }
  }
}
