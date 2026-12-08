// Boot sequence and wiring.
import { SITE, BASE_LAYERS, OVERLAYS } from './config.js';
import { bus, state, store } from './state.js';
import * as sky from './sky.js';
import * as cat from './catalogs.js';
import * as tel from './telescope.js';
import * as ui from './ui.js';
import * as prof from './profile.js';
import * as study from './study.js';
import * as tours from './tours.js';
import * as srch from './search.js';
import { altAz } from './astro.js';
import { installTilePacks } from './tilepack.js';

const $ = (s) => document.querySelector(s);
const bootMsg = (t) => { const el = $('#bootmsg'); if (el) el.textContent = t; };

async function exists(url) {
  try { const r = await fetch(url, { method: 'GET', cache: 'no-store' }); return r.ok; } catch { return false; }
}
async function probeLive() {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 3500);
    const r = await fetch(SITE.probeUrl, { signal: ctl.signal, mode: 'cors' });
    clearTimeout(t);
    return r.ok;
  } catch { return false; }
}

// Plain-#name hash routing works on every host (including sandboxed viewers):
//   #v-83p8221-m5p3911-0p5   -> ra 83.8221, dec -5.3911, fov 0.5
//   #img-weic2205a           -> fly to and show an image
const encNum = (x, d) => x.toFixed(d).replace('-', 'm').replace('.', 'p');
const decNum = (s) => +s.replace('m', '-').replace('p', '.');
function readHash() {
  const h = location.hash.slice(1);
  let m = h.match(/^v-(m?[\dp]+)-(m?[\dp]+)-([\dp]+)$/);
  if (m) return { ra: decNum(m[1]), dec: decNum(m[2]), fov: decNum(m[3]) };
  m = h.match(/^img-([a-z0-9-]+)$/i);
  if (m) return { image: m[1] };
  return null;
}
let hashTimer = 0;
function writeHash() {
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    const v = sky.view();
    const h = `#v-${encNum(v.ra, 4)}-${encNum(v.dec, 4)}-${encNum(v.fov, v.fov < 1 ? 4 : 2)}`;
    try { history.replaceState(null, '', h); } catch { /* sandboxed */ }
  }, 600);
}

function applyBase(id) {
  const l = BASE_LAYERS.find((x) => x.id === id);
  if (!l) return;
  state.base = id;
  sky.setBase(l);
  store.set('starmap.base', id);
  cat.refresh();
}
function applyOverlay(id, on, opacity) {
  const l = OVERLAYS.find((x) => x.id === id);
  const s = (state.overlays[id] = { ...(state.overlays[id] || { opacity: 1 }), on });
  if (opacity != null) s.opacity = opacity;
  if (on) sky.setOverlay(l, s.opacity ?? 1); else sky.removeOverlay(id);
  store.set('starmap.overlays', state.overlays);
}

function applyView(b) {
  if (b.base && BASE_LAYERS.some((l) => l.id === b.base) && (state.mode === 'live' || BASE_LAYERS.find((l) => l.id === b.base).kind === 'bundled')) applyBase(b.base);
  if (b.overlays) for (const id of b.overlays) if (!state.overlays[id]?.on) {
    const l = OVERLAYS.find((x) => x.id === id);
    if (l && (l.kind === 'bundled' ? state.available[id] : state.mode === 'live')) applyOverlay(id, true);
  }
  return sky.goTo(b.ra, b.dec, b.fov);
}

async function boot() {
  await installTilePacks();
  bootMsg('Checking connection to sky surveys…');
  const [live, hasMosaic, hasDss] = await Promise.all([
    probeLive(), exists('hips/telescope-mosaic/properties'), exists('hips/dss2-color/properties'),
  ]);
  state.mode = live ? 'live' : 'bundled';
  state.available = { mosaic: hasMosaic, 'dss-bundled': hasDss };
  document.body.dataset.mode = state.mode;

  const savedBase = store.get('starmap.base', null);
  const okBase = (id) => { const l = BASE_LAYERS.find((x) => x.id === id); return l && (l.kind === 'live' ? live : !l.optional || state.available[id]); };
  state.base = okBase(savedBase) ? savedBase : live ? 'dss' : hasDss ? 'dss-bundled' : 'catalog-sky';
  const start = readHash() || store.get('starmap.lastView', null) || SITE.start;

  bootMsg('Starting the sky engine…');
  const baseLayer = BASE_LAYERS.find((l) => l.id === state.base);
  await sky.initSky($('#sky'), { ra: start.ra ?? SITE.start.ra, dec: start.dec ?? SITE.start.dec, fov: start.fov ?? SITE.start.fov, baseUrl: baseLayer.url || baseLayer.hips });

  bootMsg('Loading star and galaxy catalogues…');
  await cat.loadCore((what, n) => bootMsg(`Loading ${what}… ${(n / 1e6).toFixed(1)} MB`));
  cat.initLayers();
  bootMsg('Placing telescope images…');
  await tel.loadImages();
  tel.initLayer();

  // overlays: restore saved state, defaulting to "on" flags
  const savedOv = store.get('starmap.overlays', {});
  for (const l of OVERLAYS) {
    const avail = l.kind === 'bundled' ? state.available[l.id] : live;
    if (!avail) continue;
    const s = savedOv[l.id];
    const on = s ? s.on : !!l.on;
    state.overlays[l.id] = { on: false, opacity: s?.opacity ?? 1 };
    if (on) applyOverlay(l.id, true, s?.opacity ?? 1);
  }

  ui.renderProfileChip();
  ui.initSearch();
  ui.initStatus();
  wire();
  prof.restoreCloudSession();

  bus.on('view', (v) => { store.set('starmap.lastView', { ra: v.ra, dec: v.dec, fov: v.fov }); writeHash(); });
  window.addEventListener('hashchange', () => { const h = readHash(); if (h) routeTo(h); });
  if (start.image) routeTo(start);

  $('#boot').classList.add('done');
  setTimeout(() => $('#boot').remove(), 700);
  if (!store.get('starmap.welcomed', false)) showWelcome();
  // console handle for debugging and power users
  window.starmap = { sky, cat, tel, srch, prof, study, state };
  // warm the deeper star tiers in the background
  setTimeout(() => cat.loadAllStars().then(srch.invalidate), 2500);
}

function routeTo(h) {
  if (h.image) {
    const r = tel.getImage(h.image);
    if (r) { ui.showCard({ kind: 'image', ...r }); tel.showImage(r); }
  } else sky.goTo(h.ra, h.dec, h.fov);
}

function showWelcome() {
  ui.openModal(`<h3>Welcome to Starmap</h3>
  <p>A zoomable atlas of the real sky. Every star sits at its catalogued position, and ${tel.allImages().length.toLocaleString()} images from Hubble, Webb, Roman and other observatories are placed by their astrometric solutions.</p>
  <ul class="tips"><li><b>Drag</b> to look around, <b>scroll or pinch</b> to zoom. Fainter stars and galaxies appear as you go deeper.</li><li><b>Search</b> for anything: Betelgeuse, M31, Pillars of Creation, HIP 32349, or 05h35m −05°23′.</li><li><b>Click</b> a star, galaxy or outlined image for its card.</li><li>Your bookmarks and study progress save to your <b>profile</b>.</li></ul>
  <div class="row end"><button class="btn" data-act="welcome-tour">Take the Webb tour</button><button class="btn primary" data-close>Start exploring</button></div>`);
  store.set('starmap.welcomed', true);
}

function wire() {
  // clicks on the sky: our own hit-testing over catalogue + image layers
  let down = null;
  const skyEl = $('#sky');
  skyEl.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: Date.now() }; });
  skyEl.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5 || Date.now() - down.t > 600) return;
    const r = skyEl.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const hit = cat.pick(x, y) || (state.show.footprints ? tel.pick(x, y) : null);
    if (hit) ui.showCard(hit.kind ? hit : { kind: 'image', ...hit });
    else {
      const w = sky.pix2world(x, y);
      if (w) {
        const near = tel.imagesNear(w[0], w[1], 0.001).find((rec) => tel.pick(x, y) === rec);
        if (near) ui.showCard({ kind: 'image', ...near });
      }
    }
  });

  document.querySelectorAll('.nav button[data-panel]').forEach((b) => b.addEventListener('click', () => ui.showPanel(b.dataset.panel)));
  $('#zoomIn').onclick = () => sky.zoomBy(0.5);
  $('#zoomOut').onclick = () => sky.zoomBy(2);
  $('#home').onclick = () => sky.goTo(SITE.start.ra, SITE.start.dec, 120);
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input,textarea,select')) return;
    if (e.key === '/') { e.preventDefault(); $('#q').focus(); }
    else if (e.key === '+' || e.key === '=') sky.zoomBy(0.6);
    else if (e.key === '-') sky.zoomBy(1.6);
    else if (e.key === 'Escape') { ui.showCard(null); ui.hidePanel(); ui.closeModal(); tours.stop(); }
    else if (e.key === 'ArrowRight' && tours.current()) tours.next();
    else if (e.key === 'ArrowLeft' && tours.current()) tours.prev();
  });

  // tour HUD
  const hud = $('#tour');
  bus.on('tourStop', ({ tour, index, stop, rec }) => {
    hud.hidden = false;
    hud.innerHTML = `<div class="tmeta"><b>${tour.title}</b><span>${index + 1} / ${tour.stops.length}</span></div><h3></h3><p></p>
      <div class="row"><button class="btn" data-act="tour-prev" ${index ? '' : 'disabled'}>Previous</button><button class="btn primary" data-act="tour-next" ${index < tour.stops.length - 1 ? '' : 'disabled'}>Next stop</button><button class="btn" data-act="tour-stop">End tour</button></div>`;
    hud.querySelector('h3').textContent = rec ? rec.name : stop.image;
    hud.querySelector('p').textContent = stop.text;
  });
  bus.on('tourArrived', ({ rec }) => { if (rec && state.mode === 'live') tel.showImage(rec, { fly: false }); });
  bus.on('tourEnd', () => { hud.hidden = true; });

  ui.initActions(handlers);
}

const handlers = {
  'close-panel': () => ui.hidePanel(),
  'close-card': () => ui.showCard(null),
  'welcome-tour': () => { ui.closeModal(); tours.play(tours.TOURS[0]); },
  tour: (el) => { const t = tours.TOURS.find((x) => x.id === el.dataset.id); ui.hidePanel(); tours.play(t); },
  'tour-next': () => tours.next(), 'tour-prev': () => tours.prev(), 'tour-stop': () => tours.stop(),
  image: (el) => { const r = tel.getImage(el.dataset.id); if (r) { ui.showCard({ kind: 'image', ...r }); sky.goTo(r.ra, r.dec, Math.max(0.01, (r.fov || 0.1) * 1.6)); } },
  dso: (el) => { const o = state.data.dso.find((x) => x.id === el.dataset.id); if (o) { ui.showCard({ kind: 'dso', ...o }); sky.goTo(o.ra, o.dec, Math.max(0.2, ((o.maj || 6) / 60) * 3)); } },
  goto: (el) => sky.goTo(+el.dataset.ra, +el.dataset.dec, +el.dataset.fov),
  mission: (el) => { state.missionFilter[el.dataset.id] = !state.missionFilter[el.dataset.id]; tel.refresh(); ui.renderImages(); },
  'img-show': async (el) => {
    const r = tel.getImage(el.dataset.id);
    ui.toast(state.mode === 'live' ? 'Stitching image tiles…' : 'Flying to image…');
    try {
      const res = await tel.showImage(r, { onProgress: (d, n) => d === n || ui.toast(`Stitching image tiles… ${d}/${n}`, 1500) });
      if (!res.ok && res.reason === 'offline') ui.toast('This image streams on the hosted site. Offline copies show the stitched mosaic only.', 5000);
      else if (res.ok && !res.baked) ui.toast('Image placed. Zoom in: sharper tiles load automatically.');
      ui.showCard({ kind: 'image', ...r });
    } catch (e) { ui.toast(e.message || 'Could not load this image', 5000); }
  },
  'img-hide': (el) => { tel.hideImage(el.dataset.id); const r = tel.getImage(el.dataset.id); if (state.selected?.id === r.id) ui.showCard({ kind: 'image', ...r }); },
  'img-opacity': (el) => tel.setImageOpacity(el.dataset.id, el.value / 100),
  base: (el) => { applyBase(el.value); },
  overlay: (el) => { applyOverlay(el.dataset.id, el.checked); ui.renderLayers(); },
  'overlay-opacity': (el) => { state.overlays[el.dataset.id].opacity = el.value / 100; sky.setOverlayOpacity(el.dataset.id, el.value / 100); store.set('starmap.overlays', state.overlays); },
  show: (el) => { state.show[el.dataset.id] = el.checked; if (el.dataset.id === 'grid') sky.setGrid(el.checked); cat.refresh(); tel.refresh(); },
  'add-bookmark': (f, e, fd) => { prof.addBookmark(ui.snapshot(fd.get('name'))); ui.toast('View saved'); },
  'goto-bm': (el) => { const b = prof.current().bookmarks.find((x) => x.id === el.dataset.id); if (b) applyView(b); },
  'del-bm': (el) => prof.removeBookmark(el.dataset.id),
  'share-bm': (el) => { const b = prof.current().bookmarks.find((x) => x.id === el.dataset.id); ui.copy(prof.viewCode(b)); },
  'note-bm': (el) => {
    const b = prof.current().bookmarks.find((x) => x.id === el.dataset.id);
    ui.openModal(`<h3>Note for ${b.name.replace(/[<>&"]/g, '')}</h3><form data-act="save-note" data-id="${b.id}" class="stack"><textarea class="field" name="note" rows="3"></textarea><div class="row end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`);
    document.querySelector('#modal textarea').value = b.note || '';
  },
  'save-note': (f, e, fd) => { prof.editBookmark(f.dataset.id, { note: fd.get('note') }); ui.closeModal(); },
  'open-code': (f, e, fd) => { const v = prof.parseViewCode(fd.get('code')); if (v) applyView(v); else ui.toast('That is not a valid share code'); },
  'study-tab': (el) => { ui.studyState.setTab(el.dataset.id); ui.renderStudy(); },
  'set-loc': (f, e, fd) => {
    let lat = parseFloat(fd.get('lat')), lon = parseFloat(fd.get('lon')), label = 'Custom location';
    if (fd.get('city')) { const [a, b, ...n] = fd.get('city').split(','); lat = +a; lon = +b; label = n.join(','); }
    if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) return ui.toast('Enter a latitude between −90 and 90 and a longitude between −180 and 180');
    if (label === 'Custom location') label = `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
    prof.setLocation({ lat, lon, label });
  },
  'change-loc': () => prof.setLocation(null),
  seen: (el) => prof.toggleSeen(el.dataset.key),
  'quiz-start': (el) => {
    const q = study.quizQuestion(el.dataset.kind);
    q.kind = el.dataset.kind;
    q.restore = {};
    for (const k of q.hide) { q.restore[k] = state.show[k]; state.show[k] = false; }
    ui.studyState.quiz = q;
    cat.refresh();
    sky.goTo(q.ra, q.dec, q.fov);
    ui.renderStudy();
  },
  'quiz-pick': (el) => {
    const q = ui.studyState.quiz;
    q.picked = el.dataset.v;
    const ok = q.picked === q.answer;
    prof.update((p) => { p.quiz.played++; if (ok) { p.quiz.correct++; p.quiz.streak++; p.quiz.best = Math.max(p.quiz.best, p.quiz.streak); } else p.quiz.streak = 0; });
    for (const [k, v] of Object.entries(q.restore)) state.show[k] = v;
    cat.refresh();
    ui.toast(ok ? 'Correct!' : `It was ${q.answer}`);
    ui.renderStudy();
  },
  'log-view': (f, e, fd) => {
    const v = sky.view();
    prof.logObservation({ name: fd.get('name'), instrument: fd.get('instrument'), seeing: fd.get('seeing'), notes: fd.get('notes'), ra: v.ra, dec: v.dec, fov: v.fov, kind: 'view' });
    ui.toast('Logged');
  },
  'del-log': (el) => prof.removeObservation(el.dataset.id),
  'card-bookmark': () => { const t = state.cardTarget; prof.addBookmark({ name: t.name, ra: t.ra, dec: t.dec, fov: t.fov || sky.view().fov, base: state.base, overlays: Object.keys(state.overlays).filter((k) => state.overlays[k].on), target: t.key }); ui.toast(`Bookmarked ${t.name}`); },
  'card-seen': () => { prof.toggleSeen(state.cardTarget.key); ui.showCard(state.selected); },
  'card-log': () => {
    const t = state.cardTarget;
    const loc = prof.current().location;
    const alt = loc ? altAz(t.ra, t.dec, loc.lat, loc.lon).alt : null;
    ui.openModal(`<h3>Log an observation</h3><p class="muted"></p><form class="stack" data-act="card-log-save"><input class="field" name="instrument" placeholder="Instrument (eyes, binoculars, telescope…)"><select class="field" name="seeing"><option value="">Seeing</option><option>Excellent</option><option>Good</option><option>Fair</option><option>Poor</option></select><textarea class="field" name="notes" rows="3" placeholder="What did you notice?"></textarea><div class="row end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`);
    document.querySelector('#modal p').textContent = `${t.name}${alt != null ? ` · currently ${alt.toFixed(0)}° above your horizon` : ''}`;
  },
  'card-log-save': (f, e, fd) => {
    const t = state.cardTarget;
    prof.logObservation({ key: t.key, name: t.name, kind: t.kind, ra: t.ra, dec: t.dec, fov: t.fov, instrument: fd.get('instrument'), seeing: fd.get('seeing'), notes: fd.get('notes') });
    ui.closeModal(); ui.toast('Observation logged'); ui.showCard(state.selected);
  },
  rename: (f, e, fd) => prof.update((p) => { p.name = (fd.get('name') || '').trim() || p.name; }),
  switch: async (el) => {
    const target = prof.all().find((p) => p.id === el.dataset.id);
    if (target.pinHash) {
      ui.openModal(`<h3>Enter PIN for ${target.name.replace(/[<>&"]/g, '')}</h3><form class="stack" data-act="switch-pin" data-id="${target.id}"><input class="field" type="password" name="pin" inputmode="numeric" autofocus><div class="row end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Unlock</button></div></form>`);
      return;
    }
    await prof.switchTo(el.dataset.id);
  },
  'switch-pin': async (f, e, fd) => { const r = await prof.switchTo(f.dataset.id, fd.get('pin')); if (r.ok) ui.closeModal(); else ui.toast(r.reason); },
  'new-profile': (f, e, fd) => { prof.create(fd.get('name').trim()); ui.toast('Profile created'); },
  pin: async (f, e, fd) => { await prof.setPin(fd.get('pin')); ui.toast(fd.get('pin') ? 'PIN set' : 'PIN removed'); },
  export: () => ui.copy(prof.exportProfile()),
  import: () => ui.openModal(`<h3>Restore a backup</h3><form class="stack" data-act="import-save"><textarea class="field code" name="data" rows="6" placeholder="Paste a backup copied from Starmap"></textarea><div class="row end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Restore</button></div></form>`),
  'import-save': (f, e, fd) => { try { prof.importProfile(fd.get('data')); ui.closeModal(); ui.toast('Profile restored'); } catch (err) { ui.toast(err.message); } },
  'delete-profile': () => ui.openModal(`<h3>Delete this profile?</h3><p>Its bookmarks, log and progress on this device will be removed. Copy a backup first if you might want them.</p><div class="row end"><button class="btn" data-close>Keep it</button><button class="btn danger" data-act="delete-profile-yes">Delete</button></div>`),
  'delete-profile-yes': () => { prof.remove(prof.current().id); ui.closeModal(); },
  'cloud-in': async (f, e, fd, submitter) => {
    try {
      if (submitter?.value === 'up') { const r = await prof.cloudSignUp(fd.get('email'), fd.get('password')); ui.toast(r.needsConfirm ? 'Check your email to confirm your account, then sign in.' : 'Account created', 6000); }
      else { await prof.cloudSignIn(fd.get('email'), fd.get('password')); ui.toast('Signed in'); }
    } catch (err) { ui.toast(err.message || 'Sign-in failed', 5000); }
  },
  'cloud-out': async () => { await prof.cloudSignOut(); ui.toast('Signed out'); },
};

boot().catch((e) => {
  console.error(e);
  const msg = String(e?.message || e);
  bootMsg(/webgl/i.test(msg)
    ? 'This sky map needs WebGL 2 for its graphics. Turn on hardware acceleration in your browser settings, or try another browser or device.'
    : 'Something went wrong starting the map: ' + msg);
});
