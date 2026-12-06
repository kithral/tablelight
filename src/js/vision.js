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

  const angles = [];
  // With a radius, also cast evenly spaced rays so the result follows the circle's edge.
  if (radius !== Infinity) for (let i = 0; i < CIRCLE_RAYS; i++) angles.push(-Math.PI + (i / CIRCLE_RAYS) * 2 * Math.PI);
  for (const s of segs) {
    for (const [px, py] of [[s[0], s[1]], [s[2], s[3]]]) {
      const a = Math.atan2(py - oy, px - ox);
      angles.push(a - 1e-5, a, a + 1e-5);
    }
  }
  angles.sort((a, b) => a - b);

  const pts = [];
  let lastA = null;
  for (const a of angles) {
    if (lastA !== null && a - lastA < 1e-9) continue;
    lastA = a;
    const dx = Math.cos(a), dy = Math.sin(a);
    let best = Infinity;
    for (const s of segs) {
      const t = raySegment(ox, oy, dx, dy, s);
      if (t < best) best = t;
    }
    best = Math.min(best, radius);
    if (best < Infinity) pts.push(ox + dx * best, oy + dy * best);
  }
  return pts;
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

// Tokens that "see" for the players: visible PCs, or anything flagged as a vision source.
export const visionSources = (scene) =>
  scene.tokens.filter((t) => !t.hidden && (t.vision ?? t.kind === 'pc'));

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
export function fillRegions(ctx, regions) {
  for (const r of regions) {
    if (r.some((p) => p.length < 6)) continue;
    ctx.save();
    for (const p of r.slice(0, -1)) {
      ctx.beginPath();
      tracePolygon(ctx, p);
      ctx.clip();
    }
    ctx.beginPath();
    tracePolygon(ctx, r.at(-1));
    ctx.fill();
    ctx.restore();
  }
}
