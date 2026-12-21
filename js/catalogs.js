// Catalogue layers: stars, deep-sky objects and constellations, revealed progressively
// with zoom. Positions come straight from the catalogues (J2000), so labels and markers
// sit exactly on the imagery underneath.

import * as sky from './sky.js';
import { bus, state, debounce } from './state.js';
import { LOD } from './config.js';
import { bvToCss, angularSep, D2R } from './astro.js';

const A = sky.lib;
export const stars = { tiers: [], loaded: [false, false, false, false], deep: null, chunks: new Map() };
let dsos = [];
let consts = [];
let cats = {};
let conOverlay = null;

// ---- label collision grid (reset every frame) --------------------------------
let occ = new Set();
let frameMark = 0;
(function tick() { occ = new Set(); frameMark++; requestAnimationFrame(tick); })();
export function claim(x, y, w, h) {
  const c = 18;
  const keys = [];
  for (let i = Math.floor(x / c); i <= Math.floor((x + w) / c); i++)
    for (let j = Math.floor((y - h) / c); j <= Math.floor(y / c); j++) keys.push(i + ':' + j);
  if (keys.some((k) => occ.has(k))) return false;
  keys.forEach((k) => occ.add(k));
  return true;
}

// ---- spatial index -----------------------------------------------------------
function makeGrid(items, getRaDec, cell = 2) {
  const g = new Map();
  items.forEach((it, i) => {
    const [ra, dec] = getRaDec(it);
    const key = Math.floor((dec + 90) / cell) * 1000 + Math.floor(ra / cell);
    (g.get(key) || g.set(key, []).get(key)).push(i);
  });
  return { g, cell };
}
function queryGrid(grid, ra0, dec0, radius) {
  const { g, cell } = grid;
  const out = [];
  const d0 = Math.max(-90, dec0 - radius), d1 = Math.min(90, dec0 + radius);
  const nearPole = d1 > 88 || d0 < -88;
  const cosd = Math.max(0.02, Math.cos(Math.min(89, Math.max(Math.abs(d0), Math.abs(d1))) * D2R));
  const dra = nearPole || radius / cosd > 180 ? 180 : radius / cosd;
  for (let db = Math.floor((d0 + 90) / cell); db <= Math.floor((d1 + 90) / cell); db++) {
    for (let r = ra0 - dra; r <= ra0 + dra + cell; r += cell) {
      const rb = Math.floor((((r % 360) + 360) % 360) / cell);
      const arr = g.get(db * 1000 + rb);
      if (arr) out.push(arr);
    }
  }
  const seen = new Set();
  return out.flat().filter((i) => (seen.has(i) ? false : (seen.add(i), true)));
}

// ---- loading -------------------------------------------------------------------
async function getJSON(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  if (!onProgress || !res.body) return res.json();
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length; onProgress(got);
  }
  return JSON.parse(new TextDecoder().decode(await new Blob(chunks).arrayBuffer()));
}

export async function loadCore(progress) {
  const [s0, c, d, deep] = await Promise.all([
    getJSON('data/stars-0.json', (n) => progress('stars', n)),
    getJSON('data/constellations.json'),
    getJSON('data/dso.json', (n) => progress('galaxies & nebulae', n)),
    getJSON('data/stars-deep.json').catch(() => null),
  ]);
  stars.deep = deep;
  stars.tiers[0] = s0; stars.loaded[0] = true;
  s0.grid = makeGrid(s0.rows, (r) => r);
  consts = c; dsos = d;
  state.data.constellations = c;
  state.data.dso = d;
  dsoGrid = makeGrid(dsos, (o) => [o.ra, o.dec]);
  return { stars: s0.rows.length, dso: d.length, consts: c.length };
}
let dsoGrid = null;

async function ensureTier(t) {
  if (t >= 2) return; // deep tiers load per sky cell (see ensureCells)
  if (stars.loaded[t] || stars.loaded[t] === 'loading') return;
  stars.loaded[t] = 'loading';
  const data = await getJSON(`data/stars-${t}.json`);
  data.grid = makeGrid(data.rows, (r) => r);
  stars.tiers[t] = data; stars.loaded[t] = true;
  refresh();
}
export async function loadAllStars() { await ensureTier(1); }

// ---- deep tiers: 44-byte binary records in 30-degree RA/Dec chunks ------------------------
function cellsFor(t, ra0, dec0, radius) {
  const D = stars.deep;
  if (!D?.tiers[t]) return [];
  const C = D.cell, nRa = 360 / C;
  const d0 = Math.max(-90, dec0 - radius), d1 = Math.min(90, dec0 + radius);
  const out = [];
  for (let b = Math.floor((d0 + 90) / C); b <= Math.min(180 / C - 1, Math.floor((d1 + 90) / C)); b++) {
    const decEdge = Math.max(Math.abs(b * C - 90), Math.abs((b + 1) * C - 90));
    const cosd = Math.cos(Math.min(89.9, decEdge) * D2R);
    const span = decEdge > 89 || radius / Math.max(cosd, 1e-3) >= 180 ? 180 : radius / cosd;
    const keys = new Set();
    for (let r = ra0 - span; r <= ra0 + span + C; r += C / 2) keys.add(`${b}_${Math.floor((((r % 360) + 360) % 360) / C) % nRa}`);
    for (const k of keys) if (D.tiers[t].cells[k]) out.push(k);
  }
  return out;
}
async function loadChunk(t, key) {
  const id = `${t}/${key}`;
  if (stars.chunks.has(id)) return stars.chunks.get(id);
  const p = (async () => {
    const D = stars.deep;
    const buf = await (await fetch(`data/${D.tiers[t].dir}/c${key}.bin`)).arrayBuffer();
    const n = buf.byteLength / D.recordSize;
    const dv = new DataView(buf);
    const ra = new Float32Array(n), dec = new Float32Array(n), mag = new Float32Array(n), ci = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const o = i * D.recordSize;
      ra[i] = dv.getFloat32(o, true); dec[i] = dv.getFloat32(o + 4, true);
      mag[i] = dv.getInt16(o + 8, true) / 1000;
      const c = dv.getInt16(o + 10, true); ci[i] = c === -32768 ? NaN : c / 1000;
    }
    const chunk = { t, key, n, dv, ra, dec, mag, ci, ready: true };
    stars.chunks.set(id, chunk);
    return chunk;
  })();
  stars.chunks.set(id, p);
  return p;
}
export function deepRecord(t, key, i) {
  const D = stars.deep;
  const c = stars.chunks.get(`${t}/${key}`);
  const o = i * D.recordSize, dv = c.dv;
  const f = (k) => { const v = dv.getFloat32(o + k, true); return Number.isNaN(v) ? null : +v.toFixed(2); };
  const tyc = [dv.getUint16(o + 30, true), dv.getUint16(o + 32, true), dv.getUint8(o + 34)];
  const hd = dv.getUint32(o + 36, true), hip = dv.getUint32(o + 40, true);
  const ids = [hip ? `HIP ${hip}` : null, hd ? `HD ${hd}` : null, tyc[0] ? `TYC ${tyc.join('-')}` : null].filter(Boolean);
  const ci = c.ci[i];
  return {
    kind: 'star', tier: t, ra: c.ra[i], dec: c.dec[i], mag: +c.mag[i].toFixed(2), ci: Number.isNaN(ci) ? null : ci, hip,
    name: ids[0] || `Star at ${c.ra[i].toFixed(4)}, ${c.dec[i].toFixed(4)}`, names: [], ids,
    dist_ly: f(12), pmra: f(16), pmdec: f(20), rv: f(24), sp: D.spect[dv.getUint16(o + 28, true)] || '', variable: null, multiple: false,
  };
}
// Every deep chunk, for catalogue-number searches (≈35 MB, fetched only on request)
export async function loadAllDeep() {
  const D = stars.deep;
  if (!D) return [];
  const all = [];
  for (const t of Object.keys(D.tiers)) for (const k of Object.keys(D.tiers[t].cells)) all.push(loadChunk(+t, k));
  return Promise.all(all);
}

// ---- star records ----------------------------------------------------------------
export function starRecord(tier, idx) {
  const T = stars.tiers[tier];
  const r = T.rows[idx];
  const nm = r[5] >= 0 ? T.names[r[5]] : null;
  const labels = nm ? nm.n : [];
  const ids = nm ? nm.ids : (r[4] ? [`HIP ${r[4]}`] : []);
  return {
    kind: 'star', tier, idx, ra: r[0], dec: r[1], mag: r[2], ci: r[3], hip: r[4],
    name: labels[0] || ids[0] || `Star at ${r[0].toFixed(3)}, ${r[1].toFixed(3)}`,
    names: labels, ids, dist_ly: r[6], sp: T.spect[r[7]] || '', pmra: r[8], pmdec: r[9], rv: r[10],
    variable: nm?.var || null, multiple: !!(r[11] & 2), con: nm?.con || '', src: nm?.src || null,
  };
}

// ---- drawing -----------------------------------------------------------------------
const FONT = '500 12px "Inter", system-ui, sans-serif';
function label(ctx, text, x, y, color = 'rgba(225,232,245,.92)', font = FONT) {
  ctx.font = font;
  const w = ctx.measureText(text).width;
  if (!claim(x, y, w, 12)) return false;
  ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(3,5,10,.75)'; ctx.strokeText(text, x, y);
  ctx.fillStyle = color; ctx.fillText(text, x, y);
  return true;
}

function fovNow() { return sky.view().fov; }

function drawStar(src, ctx) {
  const fov = fovNow();
  const r = src.data.row;
  const crisp = state.base === 'catalog-sky' || state.base === 'dss-bundled';
  if (state.show.stars && crisp) {
    const lim = fov < 2.2 ? 14 : fov < 5 ? 10 : 8;
    const size = Math.max(0.7, (lim - r[2]) * 0.55) * Math.min(2.2, 1 + 2.5 / Math.max(fov, 0.3));
    const col = bvToCss(Number.isFinite(r[3]) ? r[3] : 0.6);
    ctx.beginPath();
    ctx.fillStyle = col;
    ctx.globalAlpha = 0.95;
    ctx.arc(src.x, src.y, Math.min(size, 9), 0, 2 * Math.PI);
    ctx.fill();
    if (r[2] < 3) {
      const g = ctx.createRadialGradient(src.x, src.y, 0, src.x, src.y, size * 3.2);
      g.addColorStop(0, col.replace('rgb', 'rgba').replace(')', ',.35)')); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(src.x, src.y, size * 3.2, 0, 2 * Math.PI); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  if (state.show.starNames && src.data.label && src.data.tier === 0) {
    const rule = LOD.starNames.find((l) => fov >= l.fov / 2.2) || LOD.starNames.at(-1);
    if (r[2] <= rule.mag || fov < 5) label(ctx, src.data.label, src.x + 7, src.y - 5, 'rgba(255,236,200,.9)');
  }
}

const DSO_COLORS = {
  galaxy: '#ff9fb2', nebula: '#7fe3c4', planetary: '#8fd8ff', snr: '#ffb36b', cluster: '#ffe08a',
  globular: '#ffd36b', dark: '#9aa7bd', other: '#c9d1e0',
};
function drawDso(src, ctx) {
  const o = src.data.o;
  const fov = fovNow();
  const ppd = sky.pxPerDeg();
  const col = DSO_COLORS[o.c] || '#ccc';
  const maj = Math.max(((o.maj || 1) / 60) * ppd, 5);
  const min = Math.max(((o.min || o.maj || 1) / 60) * ppd, 4);
  // screen angle of celestial north at this point
  const n = sky.world2pix(o.ra, Math.min(89.999, o.dec + 0.01));
  let ang = 0;
  if (n) ang = Math.atan2(n[1] - src.y, n[0] - src.x) + Math.PI / 2;
  const pa = ((o.pa ?? 0) * Math.PI) / 180;
  ctx.save();
  ctx.translate(src.x, src.y);
  ctx.rotate(ang - pa);
  ctx.strokeStyle = col;
  ctx.globalAlpha = maj > 400 ? 0.25 : 0.7;
  ctx.lineWidth = 1.2;
  ctx.setLineDash(o.c === 'cluster' ? [3, 3] : []);
  ctx.beginPath();
  ctx.ellipse(0, 0, min / 2, maj / 2, 0, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.restore();
  ctx.globalAlpha = 1;
  const big = o.n[0].startsWith('M') || maj > 30 || fov < 3;
  if (state.show.dso && big) {
    const name = o.n[0].startsWith('M') && o.n.length > 2 && fov < 30 ? `${o.n[0]} · ${o.n.at(-1)}` : o.n[0];
    label(ctx, name, src.x + Math.min(min / 2, 50) + 4, src.y + 4, col);
  }
}

function drawConLabel(src, ctx) {
  const fov = fovNow();
  if (!state.show.conLabels || fov < 6 || fov > 210) return;
  const c = src.data.c;
  if (fov > 120 && c.rank > 1) return;
  ctx.font = '600 12px "Sora", "Inter", sans-serif';
  const t = c.name.toUpperCase().split('').join(' ');
  const w = ctx.measureText(t).width;
  if (!claim(src.x - w / 2, src.y, w, 14)) return;
  ctx.fillStyle = 'rgba(150,180,230,.55)';
  ctx.fillText(t, src.x - w / 2, src.y);
}

// ---- layer setup -------------------------------------------------------------------
function densify(seg) {
  const out = [seg[0]];
  for (let i = 1; i < seg.length; i++) {
    const [a1, d1] = seg[i - 1], [a2, d2] = seg[i];
    const sep = angularSep(a1, d1, a2, d2);
    const n = Math.ceil(sep / 2);
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      let da = a2 - a1; if (da > 180) da -= 360; if (da < -180) da += 360;
      out.push([(a1 + da * t + 360) % 360, d1 + (d2 - d1) * t]);
    }
  }
  return out;
}

export function initLayers() {
  const al = sky.engine();
  conOverlay = A.graphicOverlay({ name: 'Constellations', color: 'rgba(120,160,230,0.42)', lineWidth: 1.1 });
  al.addOverlay(conOverlay);
  for (const c of consts) for (const seg of c.lines) conOverlay.add(A.polyline(densify(seg)));

  cats.con = A.catalog({ name: 'Constellation names', shape: drawConLabel, sourceSize: 1 });
  al.addCatalog(cats.con);
  cats.con.addSources(consts.map((c) => A.source(c.label[0], c.label[1], { c })));

  cats.dso = A.catalog({ name: 'Galaxies & nebulae', shape: drawDso, sourceSize: 14, onClick: () => {} });
  al.addCatalog(cats.dso);
  cats.stars = A.catalog({ name: 'Stars', shape: drawStar, sourceSize: 12, onClick: () => {} });
  al.addCatalog(cats.stars);

  bus.on('view', debounce(refresh, 90));
  refresh();
}

let lastKey = '';
export function refresh() {
  if (!cats.stars) return;
  const v = sky.view();
  const radius = Math.min(180, v.fov * 0.8 + 0.5);
  const key = [v.ra.toFixed(2), v.dec.toFixed(2), v.fov.toFixed(3), state.base, JSON.stringify(state.show), stars.loaded.join()].join('|');
  if (key === lastKey) return;
  lastKey = key;

  conOverlay[state.show.constellations && v.fov > 3 ? 'show' : 'hide']();
  // The bundled catalogue sky is only 51"/px; past that, fade it and let the crisp
  // catalogue dots carry the view so nothing looks pixelated.
  const baseL = sky.engine().getBaseImageLayer?.();
  if (baseL?.setOpacity) baseL.setOpacity(['catalog-sky', 'dss-bundled'].includes(state.base) ? Math.max(0.12, Math.min(1, (v.fov - 1) / 6)) : 1);
  cats.con[state.show.conLabels ? 'show' : 'hide']();

  // stars: names always from tier 0; dots by zoom
  const want = LOD.starDots.filter((l) => v.fov <= l.fov).map((l) => l.tier);
  want.forEach((t) => t > 0 && ensureTier(t));
  const srcs = [];
  const nameRule = LOD.starNames.find((l) => v.fov >= l.fov / 2.2) || LOD.starNames.at(-1);
  for (let t = 0; t < 2; t++) {
    const T = stars.tiers[t];
    if (!T || stars.loaded[t] !== true) continue;
    const dots = want.includes(t);
    const ids = v.fov > 100 ? T.rows.map((_, i) => i) : queryGrid(T.grid, v.ra, v.dec, radius);
    for (const i of ids) {
      const r = T.rows[i];
      const nm = r[5] >= 0 ? T.names[r[5]] : null;
      const lab = nm && nm.n.length ? nm.n[0] : null;
      const named = t === 0 && lab && r[2] <= Math.max(nameRule.mag, 2);
      if (!dots && !named) continue;
      if (v.fov <= 100 && angularSep(v.ra, v.dec, r[0], r[1]) > radius) continue;
      srcs.push(A.source(r[0], r[1], { row: r, tier: t, idx: i, label: lab, kind: 'star' }));
    }
  }
  for (const t of [2, 3]) {
    if (!want.includes(t) || !stars.deep) continue;
    for (const key of cellsFor(t, v.ra, v.dec, radius)) {
      const c = stars.chunks.get(`${t}/${key}`);
      if (!c || !c.ready) { loadChunk(t, key).then(() => { lastKey = ''; refresh(); }); continue; }
      for (let i = 0; i < c.n; i++) {
        if (Math.abs(c.dec[i] - v.dec) > radius) continue;
        if (angularSep(v.ra, v.dec, c.ra[i], c.dec[i]) > radius) continue;
        srcs.push(A.source(c.ra[i], c.dec[i], { row: [c.ra[i], c.dec[i], c.mag[i], c.ci[i]], tier: t, key, idx: i, kind: 'star' }));
        if (srcs.length > 9000) break;
      }
    }
  }
  cats.stars.removeAll();
  cats.stars.addSources(srcs);

  // deep-sky objects
  const rule = LOD.dso.find((l) => v.fov >= l.fov / 2.5) || LOD.dso.at(-1);
  const ids = v.fov > 100 ? dsos.map((_, i) => i) : queryGrid(dsoGrid, v.ra, v.dec, radius);
  const ds = [];
  if (state.show.dso) {
    for (const i of ids) {
      const o = dsos[i];
      const isM = o.n[0].startsWith('M');
      if (rule.messierOnly && !isM) continue;
      if (!isM && (o.mag ?? 15) > rule.mag) continue;
      if (o.c === 'other') continue;
      ds.push(A.source(o.ra, o.dec, { o, kind: 'dso', idx: i }));
    }
  }
  cats.dso.removeAll();
  cats.dso.addSources(ds);
  bus.emit('lod', { stars: srcs.length, dso: ds.length, fov: v.fov });
}

// ---- picking (we hit-test ourselves so custom shapes stay clickable) --------------
export function pick(x, y) {
  const v = sky.view();
  const best = { d: 14, item: null };
  for (const s of cats.stars?.getSources?.() || cats.stars?.sources || []) {
    const p = sky.world2pix(s.ra, s.dec);
    if (!p) continue;
    const d = Math.hypot(p[0] - x, p[1] - y);
    if (d < best.d) { best.d = d; best.item = s.data.tier >= 2 ? deepRecord(s.data.tier, s.data.key, s.data.idx) : starRecord(s.data.tier, s.data.idx); }
  }
  if (!best.item) {
    for (const s of cats.dso?.getSources?.() || cats.dso?.sources || []) {
      const p = sky.world2pix(s.ra, s.dec);
      if (!p) continue;
      const o = s.data.o;
      const rpx = Math.max(10, ((o.maj || 1) / 120) * sky.pxPerDeg());
      const d = Math.hypot(p[0] - x, p[1] - y);
      if (d < rpx && d < best.d + rpx) { best.d = d; best.item = { kind: 'dso', ...o }; }
    }
  }
  void v;
  return best.item;
}

export const allConstellations = () => consts;
export const allDso = () => dsos;
