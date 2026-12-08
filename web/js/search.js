// Search: names (stars, Messier/NGC/IC, common names, constellations, telescope images,
// your bookmarks), catalogue numbers (HIP, HD, HR, Gliese) and coordinates in any common
// notation. When the CDS network is reachable, unknown names fall through to Sesame
// (SIMBAD + NED + VizieR), which knows tens of millions of objects.

import { state } from './state.js';
import { stars, starRecord, loadAllStars, loadAllDeep, deepRecord } from './catalogs.js';
import { parseCoords, fmtRA, fmtDec } from './astro.js';
import { allImages } from './telescope.js';
import { MISSIONS } from './config.js';
import * as sky from './sky.js';

const GREEK = { alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι',
  kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ',
  upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω' };

let index = null;
let genitives = null;

const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9α-ω]+/g, '');

function normalizeQuery(q) {
  let s = ' ' + q.toLowerCase() + ' ';
  for (const [k, v] of Object.entries(GREEK)) s = s.replace(new RegExp(`\\b${k}\\b`, 'g'), v);
  if (genitives) for (const [gen, abbr] of genitives) s = s.replace(new RegExp(`\\b${gen}\\b`, 'g'), abbr);
  s = s.replace(/\bmessier\s*/g, 'm').replace(/\bngc\s*0*/g, 'ngc').replace(/\bic\s*0*/g, 'ic');
  return norm(s);
}

function build() {
  index = [];
  const cons = state.data.constellations;
  genitives = cons.filter((c) => c.gen).map((c) => [c.gen.toLowerCase(), c.id.toLowerCase()]);
  for (const c of cons) {
    index.push({ keys: [norm(c.name), norm(c.id), norm(c.gen || '')], label: c.name, sub: 'Constellation', kind: 'constellation',
      ra: c.label[0], dec: c.label[1], fov: c.rank === 1 ? 40 : 28, ref: c });
  }
  for (const [t, D] of Object.entries(stars.deep?.tiers || {})) {
    for (const nm of D.names) {
      index.push({ keys: [...nm.n, ...nm.ids].map(norm), label: nm.n[0] || nm.ids[0], sub: `Star · mag ${nm.mag.toFixed(1)}`,
        kind: 'deepstar', ra: nm.ra, dec: nm.dec, fov: 0.6, ref: { tier: +t, ...nm }, mag: nm.mag });
    }
  }
  for (let t = 0; t < 2; t++) {
    const T = stars.tiers[t];
    if (!T || stars.loaded[t] !== true) continue;
    T.rows.forEach((r, i) => {
      if (r[5] < 0) return;
      const nm = T.names[r[5]];
      if (!nm.n.length && t > 0) return;
      const keys = [...nm.n, ...nm.ids].map(norm);
      index.push({ keys, label: nm.n[0] || nm.ids[0], sub: `Star · mag ${r[2].toFixed(1)}${nm.n[1] ? ' · ' + nm.n[1] : ''}`,
        kind: 'star', ra: r[0], dec: r[1], fov: 1.5, ref: { tier: t, idx: i }, mag: r[2] });
    });
  }
  for (const o of state.data.dso) {
    index.push({ keys: o.n.map(norm), label: o.n.length > 1 && o.n[0].startsWith('M') ? `${o.n[0]} · ${o.n.at(-1)}` : o.n[0],
      sub: `${o.t}${o.con ? ' in ' + o.con : ''}${o.mag ? ' · mag ' + o.mag : ''}`, kind: 'dso', ra: o.ra, dec: o.dec,
      fov: Math.max(0.15, ((o.maj || 6) / 60) * 3), ref: o, mag: o.mag ?? 14 });
  }
  for (const r of allImages()) {
    index.push({ keys: [norm(r.name), norm(r.id)], label: r.name, sub: `${MISSIONS[r.mission]?.label || r.mission} image`,
      kind: 'image', ra: r.ra, dec: r.dec, fov: Math.max(0.01, (r.fov || 0.1) * 1.6), ref: r, mission: r.mission });
  }
}

export function invalidate() { index = null; }

const KIND_BOOST = { constellation: 30, dso: 20, star: 18, deepstar: 10, image: 8, bookmark: 40 };

export function search(q, { bookmarks = [], limit = 12 } = {}) {
  q = q.trim();
  if (!q) return [];
  const out = [];
  const c = parseCoords(q);
  if (c) out.push({ label: `${fmtRA(c.ra)}  ${fmtDec(c.dec)}`, sub: c.frame === 'galactic' ? 'Galactic coordinates' : 'Coordinates (J2000)', kind: 'coords', ra: c.ra, dec: c.dec, fov: 0.5, score: 1000 });
  if (!index) build();
  const nq = normalizeQuery(q);
  const raw = norm(q);
  if (!nq) return out;
  const scored = [];
  for (const b of bookmarks) {
    const k = norm(b.name);
    if (k.includes(raw)) scored.push({ label: b.name, sub: 'Your bookmark', kind: 'bookmark', ra: b.ra, dec: b.dec, fov: b.fov, ref: b, score: 200 + (k.startsWith(raw) ? 50 : 0) });
  }
  for (const e of index) {
    let best = 0;
    for (const k of e.keys) {
      if (!k) continue;
      for (const qq of nq === raw ? [nq] : [nq, raw]) {
        if (k === qq) best = Math.max(best, 120);
        else if (k.startsWith(qq)) best = Math.max(best, 80 - Math.min(30, k.length - qq.length));
        else if (qq.length > 2 && k.includes(qq)) best = Math.max(best, 40 - Math.min(20, k.length - qq.length));
      }
    }
    if (best) scored.push({ ...e, score: best + (KIND_BOOST[e.kind] || 0) - (e.mag != null ? e.mag : 6) });
  }
  scored.sort((a, b) => b.score - a.score);
  // de-duplicate (e.g. star listed by proper name and Bayer)
  const seen = new Set();
  for (const s of scored) {
    const k = `${s.kind}:${s.ra.toFixed(3)}:${s.dec.toFixed(3)}`;
    if (seen.has(k)) continue;
    seen.add(k); out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}

// Catalogue numbers (HIP, HD, HR, TYC, Gaia DR3): bright tiers first, then the deep chunks.
export async function searchCatalogNumber(q) {
  const m = q.trim().match(/^(hip|hd|hr|tyc|gaia(?:\s*dr3)?)\s*([\d-]+)$/i);
  if (!m) return null;
  const kind = m[1].toLowerCase().replace(/\s.*/, '');
  const num = m[2];
  await loadAllStars();
  const want = kind === 'tyc' ? `TYC ${num}` : kind === 'gaia' ? `Gaia DR3 ${num}` : `${kind.toUpperCase()} ${+num}`;
  for (let t = 0; t < 2; t++) {
    const T = stars.tiers[t];
    if (!T) continue;
    for (let i = 0; i < T.rows.length; i++) {
      const r = T.rows[i];
      if (kind === 'hip' && r[4] === +num) return starRecord(t, i);
      if (r[5] >= 0 && T.names[r[5]].ids.includes(want)) return starRecord(t, i);
    }
  }
  if (kind === 'hr' || kind === 'gaia') return null;
  const tyc = kind === 'tyc' ? num.split('-').map(Number) : null;
  for (const c of await loadAllDeep()) {
    const RS = stars.deep.recordSize;
    for (let i = 0; i < c.n; i++) {
      const o = i * RS;
      if (kind === 'hip' && c.dv.getUint32(o + 40, true) === +num) return deepRecord(c.t, c.key, i);
      if (kind === 'hd' && c.dv.getUint32(o + 36, true) === +num) return deepRecord(c.t, c.key, i);
      if (tyc && c.dv.getUint16(o + 30, true) === tyc[0] && c.dv.getUint16(o + 32, true) === tyc[1] && c.dv.getUint8(o + 34) === tyc[2]) return deepRecord(c.t, c.key, i);
    }
  }
  return null;
}

export function resolveRemote(name) {
  return new Promise((resolve) => {
    if (state.mode !== 'live') return resolve(null);
    try {
      sky.engine().gotoObject(name, {
        success: (radec) => resolve({ ra: radec[0], dec: radec[1] }),
        error: () => resolve(null),
      }, { forceAnimation: false });
    } catch { resolve(null); }
  });
}
