// Telescope images: the registry of pointed Hubble / Webb / Roman (and other) images,
// their footprints on the sky, and the live loader that streams an image's WWT tile
// pyramid, stitches the tiles it needs for the current zoom, and hands Aladin the result
// with an exact WCS so it lands on the right stars.

import * as sky from './sky.js';
import { bus, state, debounce } from './state.js';
import { MISSIONS } from './config.js';
import { D2R, R2D, angularSep } from './astro.js';
import { claim } from './catalogs.js';

const A = sky.lib;
let images = [];
let byId = new Map();
let grid = null;
let cat = null;
export let mosaic = null; // manifest of images baked into the bundled mosaic HiPS
const active = new Map(); // id -> { level, layers: [names], detail }

// ---- gnomonic (TAN) projection --------------------------------------------------
export function tanProject(ra0, dec0, ra, dec) {
  const a = (ra - ra0) * D2R, d0 = dec0 * D2R, d = dec * D2R;
  const cosc = Math.sin(d0) * Math.sin(d) + Math.cos(d0) * Math.cos(d) * Math.cos(a);
  return [(Math.cos(d) * Math.sin(a)) / cosc * R2D, (Math.cos(d0) * Math.sin(d) - Math.sin(d0) * Math.cos(d) * Math.cos(a)) / cosc * R2D];
}
export function tanDeproject(ra0, dec0, xi, eta) {
  const x = xi * D2R, y = eta * D2R, d0 = dec0 * D2R;
  const rho = Math.hypot(x, y);
  if (rho === 0) return [ra0, dec0];
  const c = Math.atan(rho);
  const dec = Math.asin(Math.cos(c) * Math.sin(d0) + (y * Math.sin(c) * Math.cos(d0)) / rho);
  const ra = ra0 * D2R + Math.atan2(x * Math.sin(c), rho * Math.cos(d0) * Math.cos(c) - y * Math.sin(d0) * Math.sin(c));
  return [((ra * R2D) % 360 + 360) % 360, dec * R2D];
}

// ---- WWT tiled-study geometry (see pipeline/skypipe/registry.py) ---------------------
// Top-down pixel convention (row 1 = top), level L canvas = 256 * 2^L px square.
export function wwtWcs(rec, level) {
  const w = rec.wwt;
  const fullN = 256 * 2 ** w.levels;
  const N = 256 * 2 ** level;
  const sFull = w.bdpt / fullN;
  const f = fullN / N;
  const s = sFull * f;
  const r = w.rot * D2R;
  return {
    N, s,
    crpix1: (fullN / 2 - w.offx / sFull) / f + 0.5,
    crpix2: (fullN / 2 + w.offy / sFull) / f + 0.5,
    cd: [[-s * Math.cos(r), -s * Math.sin(r)], [s * Math.sin(r), -s * Math.cos(r)]],
    crval: [w.cx, w.cy],
  };
}
// pixel (1-based, top-down) -> sky
export function pixToSky(g, x, y) {
  const dx = x - g.crpix1, dy = y - g.crpix2;
  const xi = g.cd[0][0] * dx + g.cd[0][1] * dy;
  const eta = g.cd[1][0] * dx + g.cd[1][1] * dy;
  return tanDeproject(g.crval[0], g.crval[1], xi, eta);
}
export function skyToPix(g, ra, dec) {
  const [xi, eta] = tanProject(g.crval[0], g.crval[1], ra, dec);
  const [[a, b], [c, d]] = g.cd;
  const det = a * d - b * c;
  return [(d * xi - b * eta) / det + g.crpix1, (-c * xi + a * eta) / det + g.crpix2];
}
// FITS (bottom-up) header for a crop [x0,y0,w,h] (0-based top-down) of the level canvas
export function fitsHeader(g, x0, y0, w, h) {
  const crpix1 = g.crpix1 - x0;
  const crpix2td = g.crpix2 - y0;
  return {
    NAXIS: 2, NAXIS1: w, NAXIS2: h, CTYPE1: 'RA---TAN', CTYPE2: 'DEC--TAN', CUNIT1: 'deg', CUNIT2: 'deg',
    RADESYS: 'ICRS', EQUINOX: 2000.0, CRVAL1: g.crval[0], CRVAL2: g.crval[1],
    CRPIX1: crpix1, CRPIX2: h + 1 - crpix2td,
    CD1_1: g.cd[0][0], CD1_2: -g.cd[0][1], CD2_1: g.cd[1][0], CD2_2: -g.cd[1][1],
  };
}

// Footprint corners on the sky: exact crop box if the pipeline measured it, else the
// published height as a square.
export function footprint(rec) {
  if (rec._fp) return rec._fp;
  if (rec.footprint) return (rec._fp = rec.footprint);
  if (rec.wwt?.proj === 'tan') {
    const g = wwtWcs(rec, 0);
    let box = rec.bbox; // level-0 pixels [x0,y0,x1,y1]
    if (!box) {
      const half = ((rec.fov || g.N * g.s * 0.6) / g.s) / 2;
      const cx = (g.N / 2) + 0.5, cy = (g.N / 2) + 0.5;
      box = [cx - half, cy - half, cx + half, cy + half];
    }
    rec._fp = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]].map(([x, y]) => pixToSky(g, x, y));
  } else {
    const h = (rec.fov || 0.05) / 2;
    rec._fp = [[-h, -h], [h, -h], [h, h], [-h, h]].map(([x, y]) => tanDeproject(rec.ra, rec.dec, x, y));
  }
  return rec._fp;
}

// ---- loading & layer -------------------------------------------------------------------
export async function loadImages() {
  const res = await fetch('data/images.json');
  const reg = await res.json();
  images = reg.images;
  try {
    const m = await fetch('data/mosaic.json');
    if (m.ok) mosaic = await m.json();
  } catch { /* no bundled mosaic */ }
  const baked = new Set((mosaic?.images || []).map((i) => i.id));
  for (const r of images) {
    r.baked = baked.has(r.id);
    const mi = mosaic?.images?.find((i) => i.id === r.id);
    if (mi?.footprint) r.footprint = mi.footprint;
    if (mi?.thumb) r.localThumb = mi.thumb;
    if (mi?.solved) { r.approximate = false; r.solved = mi.solved; }
  }
  byId = new Map(images.map((r) => [r.id, r]));
  state.data.images = images;
  grid = new Map();
  images.forEach((r, i) => {
    const key = Math.floor((r.dec + 90) / 3) * 1000 + Math.floor(r.ra / 3);
    (grid.get(key) || grid.set(key, []).get(key)).push(i);
  });
  return reg.counts;
}
export const getImage = (id) => byId.get(id);
export const allImages = () => images;

function visible(rec) {
  return state.missionFilter[rec.mission] !== false && (state.missionFilter[rec.mission] || false);
}

function drawFootprint(src, ctx) {
  if (!state.show.footprints) return;
  const rec = src.data.rec;
  if (!visible(rec)) return;
  const col = MISSIONS[rec.mission]?.color || '#aaa';
  const fp = footprint(rec);
  const pts = fp.map(([ra, dec]) => sky.world2pix(ra, dec));
  const isActive = active.has(rec.id);
  if (pts.some((p) => !p)) return;
  const size = Math.hypot(pts[0][0] - pts[2][0], pts[0][1] - pts[2][1]);
  ctx.save();
  if (size < 9) {
    ctx.fillStyle = col; ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.moveTo(src.x, src.y - 3.5); ctx.lineTo(src.x + 3.5, src.y); ctx.lineTo(src.x, src.y + 3.5); ctx.lineTo(src.x - 3.5, src.y);
    ctx.closePath(); ctx.fill();
  } else {
    ctx.strokeStyle = col;
    ctx.globalAlpha = isActive ? 0.95 : size > 900 ? 0.18 : 0.55;
    ctx.lineWidth = isActive ? 2 : 1.1;
    ctx.setLineDash(rec.approximate ? [6, 4] : []);
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath(); ctx.stroke();
    if (size > 70 && size < 1600) {
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.9;
      ctx.font = '600 11px "Inter", sans-serif';
      const top = pts.reduce((a, b) => (b[1] < a[1] ? b : a));
      const txt = `${MISSIONS[rec.mission]?.label || ''} · ${rec.name}`.slice(0, 60);
      if (!claim(top[0] + 4, top[1] - 5, ctx.measureText(txt).width, 12)) { ctx.restore(); return; }
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(3,5,10,.8)'; ctx.strokeText(txt, top[0] + 4, top[1] - 5);
      ctx.fillStyle = col; ctx.fillText(txt, top[0] + 4, top[1] - 5);
    }
  }
  ctx.restore();
}

export function initLayer() {
  cat = A.catalog({ name: 'Telescope images', shape: drawFootprint, sourceSize: 10, onClick: () => {} });
  sky.engine().addCatalog(cat);
  bus.on('view', debounce(refresh, 120));
  bus.on('view', debounce(updateDetail, 450));
  refresh();
}

let lastKey = '';
export function refresh() {
  if (!cat) return;
  const v = sky.view();
  const key = `${v.ra.toFixed(2)}|${v.dec.toFixed(2)}|${v.fov.toFixed(3)}|${JSON.stringify(state.missionFilter)}|${state.show.footprints}`;
  if (key === lastKey) return;
  lastKey = key;
  const radius = Math.min(180, v.fov * 0.8 + 0.3);
  const list = [];
  for (const r of images) {
    if (!visible(r)) continue;
    if (v.fov < 120 && angularSep(v.ra, v.dec, r.ra, r.dec) > radius + (r.fov || 0)) continue;
    list.push(A.source(r.ra, r.dec, { rec: r, kind: 'image' }));
  }
  cat.removeAll();
  cat.addSources(list);
  bus.emit('imagesInView', list.length);
}

export function imagesNear(ra, dec, radiusDeg, filterAll = false) {
  return images.filter((r) => (filterAll || visible(r)) && angularSep(ra, dec, r.ra, r.dec) < radiusDeg + (r.fov || 0) / 2)
    .sort((a, b) => angularSep(ra, dec, a.ra, a.dec) - angularSep(ra, dec, b.ra, b.dec));
}

// screen-space hit test: smallest footprint that contains the point
export function pick(x, y) {
  let best = null;
  for (const s of cat?.getSources() || []) {
    const rec = s.data.rec;
    const pts = footprint(rec).map(([ra, dec]) => sky.world2pix(ra, dec));
    if (pts.some((p) => !p)) continue;
    const area = Math.abs(pts.reduce((a, p, i) => { const q = pts[(i + 1) % 4]; return a + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
    let inside = false;
    if (area < 80) inside = Math.hypot(s.x - x, s.y - y) < 7;
    else {
      for (let i = 0, j = 3; i < 4; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    if (inside && (!best || area < best.area)) best = { rec, area };
  }
  return best?.rec || null;
}

// ---- live streaming of WWT pyramids ------------------------------------------------------
// WWT tile URL templates: {1}=level {2}=x {3}=y, or a Bing-style quadkey {Q} with server {S:n}
const quadkey = (L, x, y) => { let q = ''; for (let i = L; i > 0; i--) q += ((x >> (i - 1)) & 1) + 2 * ((y >> (i - 1)) & 1); return q; };
const tileURL = (w, L, x, y) => w.url.replace('{1}', L).replace('{2}', x).replace('{3}', y)
  .replace('{Q}', quadkey(L, x, y)).replace(/\{S:(\d)\}/, '$1');

function loadTile(url) {
  return new Promise((resolve) => {
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = url;
  });
}

async function stitch(rec, level, crop, onProgress) {
  const w = rec.wwt;
  const [x0, y0, cw, ch] = crop;
  const canvas = document.createElement('canvas');
  canvas.width = cw; canvas.height = ch;
  const ctx = canvas.getContext('2d');
  const tx0 = Math.floor(x0 / 256), ty0 = Math.floor(y0 / 256);
  const tx1 = Math.floor((x0 + cw - 1) / 256), ty1 = Math.floor((y0 + ch - 1) / 256);
  const jobs = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) jobs.push([tx, ty]);
  let done = 0, got = 0;
  const queue = jobs.slice();
  const worker = async () => {
    while (queue.length) {
      const [tx, ty] = queue.shift();
      const im = await loadTile(tileURL(w, level, tx, ty));
      if (im) { ctx.drawImage(im, tx * 256 - x0, ty * 256 - y0); got++; }
      onProgress?.(++done, jobs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(16, jobs.length) }, worker));
  if (!got) throw new Error('No tiles could be loaded (offline, or the host blocks image requests).');
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  return URL.createObjectURL(blob);
}

function imageBox(rec, level) {
  const N = 256 * 2 ** level;
  if (rec.bbox) {
    const f = 2 ** level;
    return [Math.max(0, Math.floor(rec.bbox[0] * f)), Math.max(0, Math.floor(rec.bbox[1] * f)),
      Math.min(N, Math.ceil(rec.bbox[2] * f)), Math.min(N, Math.ceil(rec.bbox[3] * f))];
  }
  return [0, 0, N, N];
}

const levelFor = (rec, maxPx) => {
  let L = rec.wwt.levels;
  while (L > 0) {
    const b = imageBox(rec, L);
    if (Math.max(b[2] - b[0], b[3] - b[1]) <= maxPx) break;
    L--;
  }
  return L;
};
async function stitchLayer(rec, L, name, onProgress) {
  const b = imageBox(rec, L);
  const url = await stitch(rec, L, [b[0], b[1], b[2] - b[0], b[3] - b[1]], onProgress);
  await sky.addWcsImage(name, url, fitsHeader(wwtWcs(rec, L), b[0], b[1], b[2] - b[0], b[3] - b[1]));
  return url;
}

// Opening an image: the tiles start downloading while the view is still flying there.
// A quick low-resolution pass (a handful of tiles) appears first, then the sharp pass
// (up to ~2k px) replaces it; zooming in further triggers updateDetail().
export async function showImage(rec, { fly = true, onProgress } = {}) {
  const flight = fly ? sky.goTo(rec.ra, rec.dec, Math.max(0.004, (rec.fov || 0.1) * 1.6)) : Promise.resolve();
  if (state.mode !== 'live' || rec.wwt?.proj !== 'tan') {
    await flight;
    if (rec.baked) return { ok: true, baked: true };
    if (state.mode !== 'live') return { ok: false, reason: 'offline' };
  }
  if (active.has(rec.id)) { await flight; return { ok: true }; }
  const Lfull = levelFor(rec, 2048);
  const Lquick = Math.min(Lfull, levelFor(rec, 512));
  const entry = { level: Lquick, layers: [], detail: null, url: null };
  active.set(rec.id, entry);
  bus.emit('activeImages', [...active.keys()]);
  try {
    const quickName = `img-${rec.id}-q`;
    const [quickUrl] = await Promise.all([stitchLayer(rec, Lquick, quickName), flight]);
    if (!active.has(rec.id)) { sky.removeLayerByName(quickName); return { ok: false, reason: 'closed' }; }
    entry.layers = [quickName]; entry.url = quickUrl;
    if (Lfull > Lquick) {
      const name = `img-${rec.id}`;
      const url = await stitchLayer(rec, Lfull, name, onProgress);
      if (!active.has(rec.id)) { sky.removeLayerByName(name); return { ok: false, reason: 'closed' }; }
      sky.removeLayerByName(quickName);
      URL.revokeObjectURL(quickUrl);
      Object.assign(entry, { level: Lfull, layers: [name], url });
    }
    return { ok: true, level: entry.level };
  } catch (e) {
    active.delete(rec.id);
    bus.emit('activeImages', [...active.keys()]);
    throw e;
  }
}

export function hideImage(id) {
  const a = active.get(id);
  if (!a) return;
  a.layers.forEach(sky.removeLayerByName);
  if (a.detail) sky.removeLayerByName(a.detail.name);
  active.delete(id);
  bus.emit('activeImages', [...active.keys()]);
}
export const isActive = (id) => active.has(id);
export const activeIds = () => [...active.keys()];
export function setImageOpacity(id, o) {
  const a = active.get(id);
  if (!a) return;
  [...a.layers, a.detail?.name].filter(Boolean).forEach((n) => sky.layerByName(n)?.setOpacity(o));
}

// When zoomed in past the first-pass resolution, stitch a sharper crop of just the
// visible part of the image at a deeper pyramid level.
async function updateDetail() {
  if (state.mode !== 'live') return;
  const v = sky.view();
  const screenScale = v.fov / v.width; // deg per screen px
  for (const [id, a] of active) {
    const rec = byId.get(id);
    if (!rec?.wwt) continue;
    const w = rec.wwt;
    let L = a.level;
    while (L < w.levels && wwtWcs(rec, L).s > screenScale * 1.15) L++;
    if (L <= a.level) { if (a.detail) { sky.removeLayerByName(a.detail.name); a.detail = null; } continue; }
    const g = wwtWcs(rec, L);
    // viewport corners -> level-L pixels
    const corners = [[0, 0], [v.width, 0], [v.width, v.height], [0, v.height]].map(([x, y]) => sky.pix2world(x, y)).filter(Boolean);
    if (corners.length < 4) continue;
    const pix = corners.map(([ra, dec]) => skyToPix(g, ra, dec));
    const box = imageBox(rec, L);
    let x0 = Math.max(box[0], Math.floor(Math.min(...pix.map((p) => p[0])) - 256));
    let y0 = Math.max(box[1], Math.floor(Math.min(...pix.map((p) => p[1])) - 256));
    let x1 = Math.min(box[2], Math.ceil(Math.max(...pix.map((p) => p[0])) + 256));
    let y1 = Math.min(box[3], Math.ceil(Math.max(...pix.map((p) => p[1])) + 256));
    if (x1 - x0 < 16 || y1 - y0 < 16) continue;
    while ((x1 - x0) * (y1 - y0) > 4096 * 4096 && L > a.level + 1) { L--; x0 >>= 1; y0 >>= 1; x1 >>= 1; y1 >>= 1; }
    const key = `${L}:${x0}:${y0}:${x1}:${y1}`;
    if (a.detail?.key === key) continue;
    if (a.detail && a.detail.L === L && a.detail.x0 <= x0 && a.detail.y0 <= y0 && a.detail.x1 >= x1 && a.detail.y1 >= y1) continue;
    const gL = wwtWcs(rec, L);
    try {
      const url = await stitch(rec, L, [x0, y0, x1 - x0, y1 - y0]);
      const name = `img-${id}-detail-${Date.now()}`;
      await sky.addWcsImage(name, url, fitsHeader(gL, x0, y0, x1 - x0, y1 - y0));
      if (a.detail) { sky.removeLayerByName(a.detail.name); URL.revokeObjectURL(a.detail.url); }
      a.detail = { name, key, L, x0, y0, x1, y1, url };
      bus.emit('detail', { id, level: L, of: w.levels });
    } catch (e) { console.warn('detail load failed', e); }
  }
}

// Pixel scale (arcsec/px) of the best data for a point: used by the "detail meter".
export function bestScaleAt(ra, dec) {
  let best = null;
  for (const r of imagesNear(ra, dec, 0.01, true)) {
    const fp = footprint(r);
    const inside = angularSep(ra, dec, r.ra, r.dec) < (r.fov || 0.05) * 0.6;
    if (inside && (!best || r.scale < best.scale)) best = r;
    void fp;
  }
  return best;
}
