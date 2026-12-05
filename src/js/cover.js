// Title cover on the player display, and the animated reveals that remove it.
//
// cover config: { assetId, title, subtitle, anim, duration }
// anims: burn | doors | iris | curtain | fade

export const REVEAL_ANIMS = {
  burn: 'Flames burn it away',
  doors: 'Double doors slide open',
  iris: 'Iris opens from the centre',
  curtain: 'Curtain rises',
  fade: 'Fade out',
};

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeIn = (t) => t * t * t;

export class CoverLayer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.art = document.createElement('canvas'); // the rendered cover at full resolution
    this.state = 'hidden'; // hidden | shown | revealing | showing
    this.cover = null;
    this.image = null;
    this.anim = null;
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  get busy() { return this.state === 'revealing' || this.state === 'showing'; }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    if (this.cover) this.paintArt();
    if (this.state === 'shown') this.drawStatic();
  }

  // Show (or update) the cover. `fadeIn` gives a short fade instead of popping in.
  show(cover, image, fadeIn = true) {
    this.cover = cover;
    this.image = image;
    if (this.canvas.width < 2) this.resize();
    this.paintArt();
    this.canvas.hidden = false;
    if (this.state === 'shown' || !fadeIn) {
      this.state = 'shown';
      this.drawStatic();
      return;
    }
    this.run('fadein', 0.7);
  }

  hide() {
    this.state = 'hidden';
    this.anim = null;
    this.canvas.hidden = true;
  }

  reveal(anim, duration) {
    if (this.state === 'hidden') return;
    this.run(anim in REVEAL_ANIMS ? anim : 'fade', Math.max(0.3, duration || 3));
  }

  /* ---------- painting the cover art ---------- */

  paintArt() {
    const W = this.canvas.width, H = this.canvas.height;
    this.art.width = W;
    this.art.height = H;
    const c = this.art.getContext('2d');
    c.fillStyle = '#0b0a09';
    c.fillRect(0, 0, W, H);
    const img = this.image;
    if (img) {
      const iw = img.videoWidth || img.naturalWidth || img.width, ih = img.videoHeight || img.naturalHeight || img.height;
      const s = Math.max(W / iw, H / ih);
      c.drawImage(img, (W - iw * s) / 2, (H - ih * s) / 2, iw * s, ih * s);
    } else {
      // parchment-dark gradient
      const g = c.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.hypot(W, H) / 2);
      g.addColorStop(0, '#3a2c1d');
      g.addColorStop(1, '#0d0907');
      c.fillStyle = g;
      c.fillRect(0, 0, W, H);
    }
    // vignette
    const v = c.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) / 2);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,0,0.65)');
    c.fillStyle = v;
    c.fillRect(0, 0, W, H);

    const { title, subtitle } = this.cover || {};
    if (title) {
      const fs = Math.min(W / Math.max(8, title.length * 0.62), H * 0.14);
      c.font = `700 ${fs}px "Cinzel", "Trajan Pro", Georgia, "Times New Roman", serif`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.shadowColor = 'rgba(0,0,0,0.9)';
      c.shadowBlur = fs * 0.25;
      c.fillStyle = '#f3e3c3';
      c.fillText(title, W / 2, H * (subtitle ? 0.46 : 0.5));
      if (subtitle) {
        c.font = `italic ${fs * 0.38}px Georgia, "Times New Roman", serif`;
        c.fillStyle = '#d8c39a';
        c.fillText(subtitle, W / 2, H * 0.46 + fs * 0.85);
      }
      // ornamental rules
      c.shadowBlur = 0;
      c.strokeStyle = 'rgba(216,195,154,0.6)';
      c.lineWidth = Math.max(1, fs * 0.03);
      const y = H * (subtitle ? 0.46 : 0.5) - fs * 0.75;
      c.beginPath();
      c.moveTo(W / 2 - fs * 2.5, y);
      c.lineTo(W / 2 + fs * 2.5, y);
      c.stroke();
    }
  }

  drawStatic() {
    const { ctx } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.art, 0, 0);
  }

  /* ---------- animation driver ---------- */

  run(kind, duration) {
    this.state = kind === 'fadein' ? 'showing' : 'revealing';
    const anim = { kind, duration: duration * 1000, t0: performance.now() };
    if (kind === 'burn') this.prepareBurn(anim);
    this.anim = anim;
    const step = (now) => {
      if (this.anim !== anim) return;
      const t = Math.min(1, (now - anim.t0) / anim.duration);
      this.drawFrame(anim, t, now);
      if (t < 1) return requestAnimationFrame(step);
      this.anim = null;
      if (kind === 'fadein') { this.state = 'shown'; this.drawStatic(); }
      else this.hide();
    };
    requestAnimationFrame(step);
  }

  drawFrame(anim, t, now) {
    const { ctx, art } = this;
    const W = this.canvas.width, H = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    ctx.clearRect(0, 0, W, H);

    switch (anim.kind) {
      case 'fadein':
        ctx.globalAlpha = easeInOut(t);
        ctx.drawImage(art, 0, 0);
        break;
      case 'fade':
        ctx.globalAlpha = 1 - easeInOut(t);
        ctx.drawImage(art, 0, 0);
        break;
      case 'curtain': {
        const y = -H * easeIn(t) * 1.05;
        ctx.drawImage(art, 0, y);
        const g = ctx.createLinearGradient(0, y + H, 0, y + H + H * 0.06);
        g.addColorStop(0, 'rgba(0,0,0,0.6)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, y + H, W, H * 0.06);
        break;
      }
      case 'iris': {
        ctx.drawImage(art, 0, 0);
        const R = easeIn(t) * Math.hypot(W, H) * 0.55;
        const g = ctx.createRadialGradient(W / 2, H / 2, R * 0.85, W / 2, H / 2, R + 2);
        g.addColorStop(0, 'rgba(0,0,0,1)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(W / 2, H / 2, R + 2, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'doors':
        this.drawDoors(t);
        break;
      case 'burn':
        this.drawBurn(anim, t, now);
        break;
    }
  }

  drawDoors(t) {
    const { ctx, art } = this;
    const W = this.canvas.width, H = this.canvas.height, half = W / 2;
    // the first 12% is the latch giving way: a sliver of light at the seam
    const crack = Math.min(1, t / 0.12);
    const open = t < 0.12 ? 0 : easeInOut((t - 0.12) / 0.88);
    const off = open * half * 1.02 + crack * W * 0.004;
    ctx.drawImage(art, 0, 0, half, H, -off, 0, half, H);
    ctx.drawImage(art, half, 0, half, H, half + off, 0, half, H);
    // door edges: shadow on the inner edge of each leaf
    const edge = W * 0.035;
    for (const [x, dir] of [[half - off, -1], [half + off, 1]]) {
      const g = ctx.createLinearGradient(x, 0, x - dir * edge, 0);
      g.addColorStop(0, 'rgba(0,0,0,0.75)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(Math.min(x, x - dir * edge), 0, edge, H);
    }
    // light spilling through the seam while it cracks open
    if (open < 0.4) {
      const a = (1 - open / 0.4) * crack;
      const g = ctx.createLinearGradient(half - W * 0.05, 0, half + W * 0.05, 0);
      g.addColorStop(0, 'rgba(255,220,150,0)');
      g.addColorStop(0.5, `rgba(255,230,170,${0.55 * a})`);
      g.addColorStop(1, 'rgba(255,220,150,0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = g;
      ctx.fillRect(half - W * 0.05, 0, W * 0.1, H);
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  /* ---------- burn effect ---------- */

  prepareBurn(anim) {
    const W = this.canvas.width, H = this.canvas.height;
    const scale = Math.max(3, Math.round(Math.max(W, H) / 480));
    const w = Math.ceil(W / scale), h = Math.ceil(H / scale);
    const field = new Float32Array(w * h);
    // ignition points: where the paper catches first
    const seeds = Array.from({ length: 3 + Math.floor(Math.random() * 3) }, () => ({
      x: (0.15 + Math.random() * 0.7) * w, y: (0.15 + Math.random() * 0.7) * h,
    }));
    const noise = makeNoise();
    const diag = Math.hypot(w, h);
    let lo = Infinity, hi = -Infinity;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let d = Infinity;
        for (const s of seeds) d = Math.min(d, Math.hypot(x - s.x, y - s.y));
        const n = fbm(noise, x / 38, y / 38);
        const v = (d / diag) * 1.6 + n * 0.55;
        field[y * w + x] = v;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    for (let i = 0; i < field.length; i++) field[i] = (field[i] - lo) / (hi - lo);

    const mk = () => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
    anim.burn = { w, h, scale, field, mask: mk(), fire: mk(), char: mk(), sparks: [], last: performance.now() };
  }

  drawBurn(anim, t, now) {
    const { ctx, art } = this;
    const W = this.canvas.width, H = this.canvas.height;
    const b = anim.burn;
    const p = -0.06 + t * 1.12; // burn front, in field units
    const FIRE = 0.035, CHAR = 0.06;

    const mctx = b.mask.getContext('2d'), fctx = b.fire.getContext('2d'), cctx = b.char.getContext('2d');
    const mImg = mctx.createImageData(b.w, b.h), fImg = fctx.createImageData(b.w, b.h), cImg = cctx.createImageData(b.w, b.h);
    const m = mImg.data, f = fImg.data, c = cImg.data;
    const flick = now * 0.004;
    const edge = [];
    for (let i = 0; i < b.field.length; i++) {
      const n = b.field[i], o = i * 4;
      if (n < p) continue; // burned through: mask stays transparent
      m[o + 3] = 255;
      const k = n - p;
      if (k < FIRE) {
        const q = k / FIRE; // 0 at the front, 1 at the inner edge of the flame
        const jitter = 0.85 + 0.15 * Math.sin(flick + i * 0.37);
        f[o] = 255;
        f[o + 1] = Math.round((210 - 150 * q) * jitter);
        f[o + 2] = Math.round(70 * (1 - q));
        f[o + 3] = Math.round(255 * (1 - q * 0.35));
        if (Math.random() < 0.004) edge.push(i);
      } else if (k < FIRE + CHAR) {
        const q = (k - FIRE) / CHAR;
        c[o] = 20; c[o + 1] = 10; c[o + 2] = 4;
        c[o + 3] = Math.round(240 * (1 - q));
      }
    }
    mctx.putImageData(mImg, 0, 0);
    fctx.putImageData(fImg, 0, 0);
    cctx.putImageData(cImg, 0, 0);

    // the cover, charred near the flames, cut away where it has burned
    ctx.drawImage(art, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(b.char, 0, 0, W, H);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(b.mask, 0, 0, W, H);

    // flames + glow
    ctx.globalCompositeOperation = 'lighter';
    ctx.filter = `blur(${Math.round(W / 160)}px)`;
    ctx.drawImage(b.fire, 0, 0, W, H);
    ctx.filter = 'none';
    ctx.drawImage(b.fire, 0, 0, W, H);

    // sparks drifting up from the burning edge
    const dt = Math.min(0.05, (now - b.last) / 1000);
    b.last = now;
    for (const i of edge.slice(0, Math.max(0, Math.min(12, 220 - b.sparks.length)))) {
      const x = (i % b.w) * b.scale, y = Math.floor(i / b.w) * b.scale;
      b.sparks.push({ x, y, vx: (Math.random() - 0.5) * W * 0.03, vy: -(0.03 + Math.random() * 0.08) * H, life: 1 });
    }
    b.sparks = b.sparks.filter((s) => (s.life -= dt * (0.8 + Math.random() * 0.6)) > 0);
    const r = Math.max(1.5, W / 900);
    for (const s of b.sparks) {
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vx += (Math.random() - 0.5) * W * 0.02 * dt;
      ctx.fillStyle = `rgba(255,${120 + Math.round(90 * s.life)},40,${s.life * 0.9})`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, r * (0.5 + s.life), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }
}

/* ---------- small value-noise helper ---------- */

function makeNoise() {
  const perm = new Uint8Array(512);
  const vals = new Float32Array(256);
  for (let i = 0; i < 256; i++) { perm[i] = i; vals[i] = Math.random(); }
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const h = (a, b) => vals[perm[(perm[a & 255] + b) & 255]];
    const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}

function fbm(noise, x, y) {
  let s = 0, amp = 0.5, f = 1;
  for (let o = 0; o < 4; o++) {
    s += amp * noise(x * f, y * f);
    f *= 2;
    amp *= 0.5;
  }
  return s;
}
