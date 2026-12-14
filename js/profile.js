// Profiles: who is using the map, and everything they keep — bookmarks, an observing
// log, objects they have seen, study progress and their observing location.
//
// Two storage back-ends behind one interface:
//   * Device profiles (default, always available): several named profiles in this
//     browser, optionally locked with a PIN (hashed with SHA-256, never stored in clear).
//   * Cloud accounts (optional): email + password via Supabase Auth, profile stored as one
//     JSON row protected by row-level security. Turn on by filling SITE.supabase in
//     config.js (see docs/PROFILES.md). Profiles then follow the person across devices.

import { SITE } from './config.js';
import { bus, store, debounce } from './state.js';

const KEY = 'starmap.profiles.v1';
const COLORS = ['#7fb6ff', '#ffb547', '#d59cff', '#6fe0c8', '#ff8fa3', '#a8d672'];

const blank = (name) => ({
  id: 'p' + Math.random().toString(36).slice(2, 10),
  name, color: COLORS[Math.floor(Math.random() * COLORS.length)],
  created: new Date().toISOString(), updated: new Date().toISOString(),
  location: null, // { lat, lon, label }
  bookmarks: [],  // { id, name, ra, dec, fov, base, overlays, note, created, target }
  log: [],        // { id, key, name, kind, ra, dec, date, instrument, seeing, notes }
  seen: {},       // key -> ISO date first observed (keys: 'M31', 'NGC 7000', 'HIP 32349', 'con:Ori')
  lists: [],      // { id, name, items: [{ key, name, ra, dec, kind }] }
  quiz: { played: 0, correct: 0, streak: 0, best: 0, history: [] },
  pinHash: null,
});

let db = store.get(KEY, null);
if (!db || !db.profiles) {
  const guest = blank('Stargazer');
  db = { active: guest.id, profiles: { [guest.id]: guest } };
  store.set(KEY, db);
}
let cloud = null; // { client, user }
const persist = debounce(async () => {
  store.set(KEY, db);
  if (cloud?.user && current().cloudId === cloud.user.id) {
    try {
      await cloud.client.from('profiles').upsert({ id: cloud.user.id, data: current(), updated_at: new Date().toISOString() });
    } catch (e) { console.warn('cloud save failed', e); }
  }
}, 400);

export const current = () => db.profiles[db.active];
export const all = () => Object.values(db.profiles);
export function update(fn) {
  fn(current());
  current().updated = new Date().toISOString();
  persist();
  bus.emit('profile', current());
}

async function sha(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('starmap:' + text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function create(name) {
  const p = blank(name || 'Stargazer');
  db.profiles[p.id] = p;
  db.active = p.id;
  persist(); bus.emit('profile', p);
  return p;
}
export async function switchTo(id, pin) {
  const p = db.profiles[id];
  if (!p) return { ok: false, reason: 'No such profile' };
  if (p.pinHash && (await sha(pin || '')) !== p.pinHash) return { ok: false, reason: 'Wrong PIN' };
  db.active = id; persist(); bus.emit('profile', p);
  return { ok: true };
}
export async function setPin(pin) {
  const h = pin ? await sha(pin) : null;
  update((p) => { p.pinHash = h; });
}
export function remove(id) {
  delete db.profiles[id];
  if (!Object.keys(db.profiles).length) create('Stargazer');
  else if (db.active === id) db.active = Object.keys(db.profiles)[0];
  persist(); bus.emit('profile', current());
}
export function exportProfile() {
  const p = { ...current() }; delete p.pinHash;
  return JSON.stringify({ starmapProfile: 1, profile: p }, null, 1);
}
export function importProfile(text) {
  const j = JSON.parse(text);
  const p = j.profile || j;
  if (!p || !Array.isArray(p.bookmarks)) throw new Error('This does not look like a Starmap profile.');
  const merged = { ...blank(p.name || 'Imported'), ...p, id: 'p' + Math.random().toString(36).slice(2, 10), pinHash: null };
  db.profiles[merged.id] = merged; db.active = merged.id; persist(); bus.emit('profile', merged);
  return merged;
}

// ---- bookmarks ---------------------------------------------------------------------
export function addBookmark(b) {
  const bm = { id: 'b' + Date.now().toString(36), created: new Date().toISOString(), note: '', ...b };
  update((p) => p.bookmarks.unshift(bm));
  return bm;
}
export function editBookmark(id, patch) { update((p) => { const b = p.bookmarks.find((x) => x.id === id); if (b) Object.assign(b, patch); }); }
export function removeBookmark(id) { update((p) => { p.bookmarks = p.bookmarks.filter((b) => b.id !== id); }); }

// Share codes: a compact, copy-pasteable string for one view (works in any host).
export function viewCode(v) {
  const parts = [v.ra.toFixed(5), v.dec.toFixed(5), v.fov.toPrecision(4), v.base || '', (v.overlays || []).join('.'), v.name || ''];
  return 'sm1:' + btoa(unescape(encodeURIComponent(parts.join('|')))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function parseViewCode(code) {
  const m = code.trim().match(/^sm1:([A-Za-z0-9_-]+)$/);
  if (!m) return null;
  try {
    const s = decodeURIComponent(escape(atob(m[1].replace(/-/g, '+').replace(/_/g, '/'))));
    const [ra, dec, fov, base, ov, name] = s.split('|');
    return { ra: +ra, dec: +dec, fov: +fov, base: base || null, overlays: ov ? ov.split('.') : [], name: name || '' };
  } catch { return null; }
}

// ---- observing log & seen-lists -------------------------------------------------------
export function logObservation(entry) {
  const e = { id: 'o' + Date.now().toString(36), date: new Date().toISOString(), instrument: '', seeing: '', notes: '', ...entry };
  update((p) => {
    p.log.unshift(e);
    if (e.key && !p.seen[e.key]) p.seen[e.key] = e.date;
  });
  return e;
}
export function removeObservation(id) { update((p) => { p.log = p.log.filter((e) => e.id !== id); }); }
export function toggleSeen(key) { update((p) => { if (p.seen[key]) delete p.seen[key]; else p.seen[key] = new Date().toISOString(); }); }
export const isSeen = (key) => !!current().seen[key];
export function setLocation(loc) { update((p) => { p.location = loc; }); }

export function addToList(listName, item) {
  update((p) => {
    let l = p.lists.find((x) => x.name === listName);
    if (!l) { l = { id: 'l' + Date.now().toString(36), name: listName, items: [] }; p.lists.push(l); }
    if (!l.items.some((i) => i.key === item.key)) l.items.push(item);
  });
}
export function removeFromList(listId, key) { update((p) => { const l = p.lists.find((x) => x.id === listId); if (l) l.items = l.items.filter((i) => i.key !== key); }); }

// ---- cloud accounts (Supabase) ---------------------------------------------------------
export const cloudConfigured = () => !!(SITE.supabase.url && SITE.supabase.anonKey);
export const cloudUser = () => cloud?.user || null;

async function client() {
  if (cloud?.client) return cloud.client;
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm');
  cloud = { client: createClient(SITE.supabase.url, SITE.supabase.anonKey), user: null };
  return cloud.client;
}

async function attachCloud(user) {
  cloud.user = user;
  const c = cloud.client;
  const { data } = await c.from('profiles').select('data').eq('id', user.id).maybeSingle();
  let p;
  if (data?.data) {
    p = { ...blank(user.email.split('@')[0]), ...data.data };
  } else {
    // first sign-in: carry the current device profile up to the account
    p = { ...current(), name: current().name === 'Stargazer' ? user.email.split('@')[0] : current().name };
  }
  p.id = 'cloud-' + user.id; p.cloudId = user.id; p.email = user.email; p.pinHash = null;
  db.profiles[p.id] = p; db.active = p.id;
  persist(); bus.emit('profile', p);
}

export async function cloudSignUp(email, password) {
  const c = await client();
  const { data, error } = await c.auth.signUp({ email, password });
  if (error) throw error;
  if (data.user && data.session) await attachCloud(data.user);
  return { needsConfirm: !data.session };
}
export async function cloudSignIn(email, password) {
  const c = await client();
  const { data, error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  await attachCloud(data.user);
}
export async function cloudSignOut() {
  if (!cloud) return;
  await cloud.client.auth.signOut();
  const id = 'cloud-' + cloud.user?.id;
  cloud.user = null;
  delete db.profiles[id];
  if (!Object.keys(db.profiles).length) create('Stargazer'); else db.active = Object.keys(db.profiles)[0];
  persist(); bus.emit('profile', current());
}
export async function restoreCloudSession() {
  if (!cloudConfigured()) return;
  try {
    const c = await client();
    const { data } = await c.auth.getSession();
    if (data.session?.user) await attachCloud(data.session.user);
  } catch (e) { console.info('cloud accounts unavailable here', e.message); }
}
