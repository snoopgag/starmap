// Tiny event bus + shared app state.
const handlers = new Map();
export const bus = {
  on(evt, fn) { (handlers.get(evt) || handlers.set(evt, new Set()).get(evt)).add(fn); return () => handlers.get(evt).delete(fn); },
  emit(evt, data) { for (const fn of handlers.get(evt) || []) { try { fn(data); } catch (e) { console.error(`[${evt}]`, e); } } },
};

export const state = {
  mode: 'bundled',          // 'bundled' | 'live' (live = CDS network reachable)
  base: 'catalog-sky',
  overlays: {},             // id -> { on, opacity }
  show: { constellations: true, conLabels: true, starNames: true, dso: true, footprints: true, grid: false, stars: true },
  missionFilter: { hubble: true, webb: true, roman: true, chandra: false, spitzer: false, eso: false, noirlab: false, wise: false, other: false },
  data: { stars: [], dso: [], constellations: [], images: [], mosaic: null, tours: [] },
  selected: null,
};

export const store = {
  get(key, fallback) { try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch { return false; } },
};

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
