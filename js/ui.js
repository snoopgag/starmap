// User interface: panels, info cards, search box, status bar, toasts.
import * as sky from './sky.js';
import { bus, state, esc, debounce, store } from './state.js';
import { BASE_LAYERS, OVERLAYS, MISSIONS, LOD } from './config.js';
import * as astro from './astro.js';
import * as cat from './catalogs.js';
import * as tel from './telescope.js';
import * as srch from './search.js';
import * as prof from './profile.js';
import * as study from './study.js';
import * as tours from './tours.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const panel = $('#panel');
const card = $('#card');

// ---- toasts -----------------------------------------------------------------------------
export function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false; t.classList.add('on');
  clearTimeout(t._h); t._h = setTimeout(() => { t.classList.remove('on'); setTimeout(() => (t.hidden = true), 250); }, ms);
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); }
  catch { prompt2('Copy this', text); }
}
function prompt2(title, value) {
  openModal(`<h3>${esc(title)}</h3><textarea class="code" rows="4" readonly>${esc(value)}</textarea><div class="row end"><button class="btn" data-close>Close</button></div>`);
  $('#modal textarea').select();
}
export function openModal(html) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  m.hidden = false;
  m.onclick = (e) => { if (e.target === m || e.target.closest('[data-close]')) closeModal(); };
}
export function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; }

// ---- current view helpers -------------------------------------------------------------
const currentOverlays = () => Object.entries(state.overlays).filter(([, v]) => v.on).map(([k]) => k);
function snapshot(name) {
  const v = sky.view();
  return { name, ra: v.ra, dec: v.dec, fov: v.fov, base: state.base, overlays: currentOverlays() };
}

// ---- panels -----------------------------------------------------------------------------
const PANELS = { explore: renderExplore, images: renderImages, layers: renderLayers, saved: renderSaved, study: renderStudy, profile: renderProfile };
let openPanel = null;
export function showPanel(id) {
  if (openPanel === id) { hidePanel(); return; }
  openPanel = id;
  $$('.nav button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.panel === id));
  panel.hidden = false;
  panel.dataset.panel = id;
  PANELS[id]();
  document.body.classList.add('panel-open');
}
export function hidePanel() {
  openPanel = null; panel.hidden = true;
  $$('.nav button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
  document.body.classList.remove('panel-open');
}
const rerender = debounce(() => openPanel && PANELS[openPanel](), 250);
bus.on('profile', () => { rerender(); renderProfileChip(); });
bus.on('view', () => { if (openPanel === 'explore' || openPanel === 'images') rerender(); });
bus.on('activeImages', () => openPanel === 'images' && rerender());

function head(title, sub = '') {
  return `<div class="phead"><div><h2>${esc(title)}</h2>${sub ? `<p class="muted">${sub}</p>` : ''}</div><button class="icon" data-act="close-panel" aria-label="Close panel">✕</button></div>`;
}

function renderExplore() {
  const v = sky.view();
  const con = astro.constellationAt(v.ra, v.dec, state.data.constellations);
  const imgs = tel.imagesNear(v.ra, v.dec, v.fov * 0.6).slice(0, 8);
  const dsos = state.data.dso.filter((o) => astro.angularSep(v.ra, v.dec, o.ra, o.dec) < v.fov * 0.55)
    .filter((o) => o.n[0].startsWith('M') || (o.mag ?? 99) < (v.fov > 20 ? 9 : 13)).slice(0, 8);
  const gal = astro.eqToGal(v.ra, v.dec);
  panel.innerHTML = `${head('Explore', con ? `You are looking toward <b>${esc(con.name)}</b>` : '')}
  <div class="pbody">
    <div class="facts">
      <div><span>Centre</span><b>${astro.fmtRA(v.ra, 0)}<br>${astro.fmtDec(v.dec)}</b></div>
      <div><span>Galactic</span><b>l ${gal.l.toFixed(2)}°<br>b ${gal.b.toFixed(2)}°</b></div>
      <div><span>Field of view</span><b>${astro.fmtAngle(v.fov)}</b></div>
    </div>
    <h3>Telescope images here</h3>
    ${imgs.length ? `<ul class="list">${imgs.map(imgItem).join('')}</ul>` : '<p class="muted">No pointed images in this field for the selected telescopes. Zoom out, or turn on more telescopes under Images.</p>'}
    <h3>Galaxies, nebulae and clusters</h3>
    ${dsos.length ? `<ul class="list">${dsos.map(dsoItem).join('')}</ul>` : '<p class="muted">Nothing catalogued at this zoom. Zoom in to reveal fainter objects.</p>'}
    <h3>Guided tours</h3>
    <ul class="list">${tours.TOURS.map((t) => `<li><button class="item" data-act="tour" data-id="${t.id}"><i class="dot" style="--c:${MISSIONS[t.mission].color}"></i><span><b>${esc(t.title)}</b><small>${t.stops.length} stops · ${esc(t.intro)}</small></span></button></li>`).join('')}</ul>
  </div>`;
}

const imgItem = (r) => `<li><button class="item" data-act="image" data-id="${esc(r.id)}"><i class="dot" style="--c:${MISSIONS[r.mission]?.color}"></i><span><b>${esc(r.name)}</b><small>${esc(MISSIONS[r.mission]?.label)} · ${r.scale ? r.scale.toFixed(3) + '″/px' : ''}${r.approximate ? ' · approximate position' : ''}${r.baked ? ' · in mosaic' : ''}${tel.isActive(r.id) ? ' · showing' : ''}</small></span></button></li>`;
const dsoItem = (o) => `<li><button class="item" data-act="dso" data-id="${esc(o.id)}"><i class="dot ring"></i><span><b>${esc(o.n.length > 2 && o.n[0].startsWith('M') ? `${o.n[0]} · ${o.n.at(-1)}` : o.n[0])}</b><small>${esc(o.t)}${o.mag ? ' · mag ' + o.mag : ''}${prof.isSeen(o.n[0]) ? ' · seen ✓' : ''}</small></span></button></li>`;

let imageQuery = '';
function renderImages() {
  const counts = {};
  tel.allImages().forEach((r) => (counts[r.mission] = (counts[r.mission] || 0) + 1));
  const v = sky.view();
  const q = imageQuery.toLowerCase();
  let list = tel.allImages().filter((r) => state.missionFilter[r.mission]);
  if (q) list = list.filter((r) => r.name.toLowerCase().includes(q) || r.desc?.toLowerCase().includes(q));
  list = list.map((r) => [astro.angularSep(v.ra, v.dec, r.ra, r.dec), r]).sort((a, b) => a[0] - b[0]).slice(0, 60).map((x) => x[1]);
  const actives = tel.activeIds().map(tel.getImage).filter(Boolean);
  panel.innerHTML = `${head('Telescope images', `${tel.allImages().length.toLocaleString()} images placed by their astrometric solutions`)}
  <div class="pbody">
    <div class="chips">${Object.entries(MISSIONS).filter(([k]) => counts[k]).map(([k, m]) => `<button class="chip" aria-pressed="${!!state.missionFilter[k]}" data-act="mission" data-id="${k}" style="--c:${m.color}">${m.label} <small>${counts[k]}</small></button>`).join('')}</div>
    ${state.mode !== 'live' ? `<p class="note">This copy is running offline, so it shows the images baked into the telescope mosaic. On the hosted site every image streams in at full resolution.</p>` : ''}
    ${actives.length ? `<h3>Showing now</h3><ul class="list">${actives.map((r) => `<li class="row"><span class="grow">${esc(r.name)}</span><input type="range" min="0" max="100" value="100" aria-label="Opacity" data-act="img-opacity" data-id="${esc(r.id)}"><button class="icon" data-act="img-hide" data-id="${esc(r.id)}" aria-label="Hide">✕</button></li>`).join('')}</ul>` : ''}
    <input class="field" type="search" placeholder="Filter images by name or subject" value="${esc(imageQuery)}" data-act="image-filter">
    <h3>${q ? 'Matches' : 'Nearest to the view'}</h3>
    <ul class="list">${list.map(imgItem).join('') || '<li class="muted">No matches.</li>'}</ul>
  </div>`;
}

function renderLayers() {
  const base = BASE_LAYERS.filter((l) => !l.optional || state.available[l.id]);
  const ovs = OVERLAYS.filter((l) => !l.optional || state.available[l.id]);
  const dis = (l) => l.kind === 'live' && state.mode !== 'live';
  panel.innerHTML = `${head('Layers', state.mode === 'live' ? 'Live surveys from the CDS HiPS network are available.' : 'Offline mode: bundled layers only.')}
  <div class="pbody">
    <h3>Background sky</h3>
    <ul class="list">${base.map((l) => `<li><label class="opt ${dis(l) ? 'off' : ''}"><input type="radio" name="base" value="${l.id}" ${state.base === l.id ? 'checked' : ''} ${dis(l) ? 'disabled' : ''} data-act="base"><span><b>${esc(l.name)}</b><small>${esc(l.desc)}</small><small class="credit">${esc(l.credit)}</small></span></label></li>`).join('')}</ul>
    <h3>Telescope layers</h3>
    <ul class="list">${ovs.map((l) => { const s = state.overlays[l.id] || {}; return `<li><label class="opt ${dis(l) ? 'off' : ''}"><input type="checkbox" ${s.on ? 'checked' : ''} ${dis(l) ? 'disabled' : ''} data-act="overlay" data-id="${l.id}"><span><b>${esc(l.name)}</b><small>${esc(l.desc)}</small><small class="credit">${esc(l.credit)}</small></span></label>${s.on ? `<input type="range" min="0" max="100" value="${Math.round((s.opacity ?? 1) * 100)}" data-act="overlay-opacity" data-id="${l.id}" aria-label="${esc(l.name)} opacity">` : ''}</li>`; }).join('')}</ul>
    <h3>Labels and guides</h3>
    <div class="toggles">${[['constellations', 'Constellation lines'], ['conLabels', 'Constellation names'], ['starNames', 'Star names'], ['stars', 'Catalogue stars (crisp dots)'], ['dso', 'Galaxies & nebulae'], ['footprints', 'Image outlines'], ['grid', 'Coordinate grid']]
      .map(([k, t]) => `<label class="switch"><input type="checkbox" ${state.show[k] ? 'checked' : ''} data-act="show" data-id="${k}"><span>${t}</span></label>`).join('')}</div>
  </div>`;
}

function renderSaved() {
  const p = prof.current();
  panel.innerHTML = `${head('Saved views', `Bookmarks in <b>${esc(p.name)}</b>'s profile`)}
  <div class="pbody">
    <form class="row" data-act="add-bookmark"><input class="field grow" name="name" placeholder="Name this view" required maxlength="80"><button class="btn primary">Save view</button></form>
    <ul class="list">${p.bookmarks.map((b) => `<li class="bm"><button class="item" data-act="goto-bm" data-id="${b.id}"><i class="dot" style="--c:${p.color}"></i><span><b>${esc(b.name)}</b><small>${astro.fmtRA(b.ra, 0)} ${astro.fmtDec(b.dec)} · ${astro.fmtAngle(b.fov)}${b.note ? ' · ' + esc(b.note) : ''}</small></span></button>
      <div class="row tight"><button class="link" data-act="note-bm" data-id="${b.id}">Note</button><button class="link" data-act="share-bm" data-id="${b.id}">Share code</button><button class="link danger" data-act="del-bm" data-id="${b.id}">Delete</button></div></li>`).join('') || '<li class="muted">No bookmarks yet. Find something beautiful and save it.</li>'}</ul>
    <h3>Open a share code</h3>
    <form class="row" data-act="open-code"><input class="field grow" name="code" placeholder="sm1:…" required><button class="btn">Go</button></form>
  </div>`;
}

let studyTab = store.get('starmap.studyTab', 'tonight');
let quiz = null;
function renderStudy() {
  const p = prof.current();
  const tabs = [['tonight', 'Tonight'], ['programs', 'Programs'], ['quiz', 'Quiz'], ['log', 'Log'], ['learn', 'Learn']];
  let body = '';
  if (studyTab === 'tonight') {
    if (!p.location) {
      body = `<p>Set where you observe from to see what's up tonight.</p>${locationForm()}`;
    } else {
      const d = study.darkness(p.location.lat, p.location.lon);
      const list = study.tonight(p.location).slice(0, 30);
      body = `<div class="facts"><div><span>From</span><b>${esc(p.location.label)}</b></div><div><span>Sky now</span><b>${d.label}</b></div><div><span>Sun</span><b>${d.sunAlt.toFixed(0)}°</b></div></div>
      <p class="muted">Highest first. Altitude is degrees above your horizon; direction is the compass bearing.</p>
      <ul class="list">${list.map((o) => `<li><button class="item" data-act="goto" data-ra="${o.ra}" data-dec="${o.dec}" data-fov="${o.kind === 'star' ? 6 : 2}"><i class="dot ${o.kind === 'dso' ? 'ring' : ''}"></i><span><b>${esc(o.name)}</b><small>${esc(o.sub)} · ${o.alt.toFixed(0)}° up in the ${study.compass(o.az)} · ${o.eye}${prof.isSeen(o.key) ? ' · seen ✓' : ''}</small></span></button></li>`).join('') || '<li class="muted">Nothing on the list is above 15° right now.</li>'}</ul>
      <button class="link" data-act="change-loc">Change location</button>`;
    }
  } else if (studyTab === 'programs') {
    body = study.programs().map((pg) => {
      const done = pg.items.filter((i) => p.seen[i.key]).length;
      return `<details class="prog"><summary><b>${esc(pg.title)}</b><span class="bar"><i style="width:${(done / Math.max(1, pg.items.length)) * 100}%"></i></span><small>${done} / ${pg.items.length}</small></summary><p class="muted">${esc(pg.blurb)}</p>
      <ul class="checks">${pg.items.map((i) => `<li><label><input type="checkbox" ${p.seen[i.key] ? 'checked' : ''} data-act="seen" data-key="${esc(i.key)}"> <span>${esc(i.name)}</span></label><button class="link" data-act="goto" data-ra="${i.ra}" data-dec="${i.dec}" data-fov="${i.kind === 'constellation' ? 35 : i.kind === 'star' ? 8 : 1.5}">Find</button></li>`).join('')}</ul></details>`;
    }).join('');
  } else if (studyTab === 'quiz') {
    const q = p.quiz;
    body = `<div class="facts"><div><span>Answered</span><b>${q.played}</b></div><div><span>Correct</span><b>${q.played ? Math.round((q.correct / q.played) * 100) : 0}%</b></div><div><span>Best streak</span><b>${q.best}</b></div></div>
    ${quiz ? `<p class="qprompt">${esc(quiz.prompt)}</p><div class="qgrid">${quiz.choices.map((c) => `<button class="btn ${quiz.picked ? (c === quiz.answer ? 'good' : c === quiz.picked ? 'bad' : '') : ''}" data-act="quiz-pick" data-v="${esc(c)}" ${quiz.picked ? 'disabled' : ''}>${esc(c)}</button>`).join('')}</div>${quiz.picked ? `<button class="btn primary" data-act="quiz-start" data-kind="${quiz.kind}">Next question</button>` : ''}` :
      `<p>The map flies somewhere and hides the labels. Name what's in the middle.</p>`}
    <div class="row wrap">${[['constellation', 'Constellations'], ['star', 'Bright stars'], ['messier', 'Messier objects']].map(([k, t]) => `<button class="btn" data-act="quiz-start" data-kind="${k}">${t}</button>`).join('')}</div>`;
  } else if (studyTab === 'log') {
    body = `<p class="muted">Log an observation from any object's card, or add a note for the current view.</p>
    <form class="stack" data-act="log-view"><input class="field" name="name" placeholder="What did you observe?" required><input class="field" name="instrument" placeholder="Instrument (eyes, 10×50 binoculars, 8″ Dobsonian…)"><select class="field" name="seeing"><option value="">Seeing</option><option>Excellent</option><option>Good</option><option>Fair</option><option>Poor</option></select><textarea class="field" name="notes" rows="2" placeholder="Notes"></textarea><button class="btn primary">Add to log</button></form>
    <ul class="list">${p.log.map((e) => `<li class="bm"><button class="item" data-act="goto" data-ra="${e.ra}" data-dec="${e.dec}" data-fov="${e.fov || 2}"><span><b>${esc(e.name)}</b><small>${new Date(e.date).toLocaleString()}${e.instrument ? ' · ' + esc(e.instrument) : ''}${e.seeing ? ' · seeing ' + esc(e.seeing) : ''}</small>${e.notes ? `<small>${esc(e.notes)}</small>` : ''}</span></button><div class="row tight"><button class="link danger" data-act="del-log" data-id="${e.id}">Delete</button></div></li>`).join('') || '<li class="muted">Your log is empty.</li>'}</ul>`;
  } else {
    body = study.PRIMERS.map((x) => `<details class="prog"><summary><b>${esc(x.title)}</b></summary><p>${esc(x.text)}</p></details>`).join('');
  }
  panel.innerHTML = `${head('Study the sky', `Progress saves to <b>${esc(p.name)}</b>'s profile`)}
  <div class="tabs" role="tablist">${tabs.map(([k, t]) => `<button role="tab" aria-selected="${studyTab === k}" data-act="study-tab" data-id="${k}">${t}</button>`).join('')}</div>
  <div class="pbody">${body}</div>`;
}
function locationForm() {
  return `<form class="stack" data-act="set-loc"><select class="field" name="city"><option value="">Choose a city…</option>${study.CITIES.map(([n, la, lo]) => `<option value="${la},${lo},${esc(n)}">${esc(n)}</option>`).join('')}</select>
  <div class="row"><input class="field" name="lat" placeholder="Latitude (e.g. 51.5)" inputmode="decimal"><input class="field" name="lon" placeholder="Longitude (e.g. -0.13)" inputmode="decimal"></div><button class="btn primary">Save location</button></form>`;
}

function renderProfile() {
  const p = prof.current();
  const cloud = prof.cloudConfigured();
  const user = prof.cloudUser();
  panel.innerHTML = `${head('Profile', 'Your bookmarks, log and study progress live in your profile')}
  <div class="pbody">
    <div class="who"><i class="avatar" style="--c:${p.color}">${esc(p.name.slice(0, 1).toUpperCase())}</i><div><b>${esc(p.name)}</b><small class="muted">${user ? 'Signed in as ' + esc(user.email) + ' · synced' : 'Saved on this device'}${p.pinHash ? ' · PIN locked' : ''}</small></div></div>
    <div class="facts"><div><span>Bookmarks</span><b>${p.bookmarks.length}</b></div><div><span>Observed</span><b>${Object.keys(p.seen).length}</b></div><div><span>Log entries</span><b>${p.log.length}</b></div></div>
    <form class="row" data-act="rename"><input class="field grow" name="name" value="${esc(p.name)}" maxlength="40" aria-label="Profile name"><button class="btn">Rename</button></form>
    ${cloud ? (user ? `<button class="btn" data-act="cloud-out">Sign out</button>` : `<h3>Sign in to sync across devices</h3>
      <form class="stack" data-act="cloud-in"><input class="field" type="email" name="email" placeholder="Email" required autocomplete="email"><input class="field" type="password" name="password" placeholder="Password (8+ characters)" minlength="8" required autocomplete="current-password"><div class="row"><button class="btn primary" name="mode" value="in">Sign in</button><button class="btn" name="mode" value="up">Create account</button></div></form>`)
      : `<p class="note">Accounts that sync across devices switch on when the site owner connects a Supabase project (docs/PROFILES.md). Until then, profiles are kept in this browser.</p>`}
    <h3>Profiles on this device</h3>
    <ul class="list">${prof.all().map((x) => `<li class="row"><button class="item grow" data-act="switch" data-id="${x.id}"><i class="avatar sm" style="--c:${x.color}">${esc(x.name.slice(0, 1).toUpperCase())}</i><span><b>${esc(x.name)}${x.id === p.id ? ' · active' : ''}</b><small>${x.bookmarks.length} bookmarks · ${Object.keys(x.seen).length} observed${x.pinHash ? ' · PIN' : ''}</small></span></button></li>`).join('')}</ul>
    <form class="row" data-act="new-profile"><input class="field grow" name="name" placeholder="New profile name" maxlength="40" required><button class="btn">Add</button></form>
    <h3>Privacy and backup</h3>
    <form class="row" data-act="pin"><input class="field grow" name="pin" type="password" inputmode="numeric" placeholder="${p.pinHash ? 'New PIN (blank removes it)' : 'Set a PIN for this profile'}" maxlength="12"><button class="btn">${p.pinHash ? 'Update' : 'Set PIN'}</button></form>
    <div class="row wrap"><button class="btn" data-act="export">Copy backup</button><button class="btn" data-act="import">Restore backup</button>${prof.all().length > 1 ? `<button class="btn danger" data-act="delete-profile">Delete this profile</button>` : ''}</div>
  </div>`;
}

export function renderProfileChip() {
  const p = prof.current();
  const b = $('#profileBtn');
  b.innerHTML = `<i class="avatar sm" style="--c:${p.color}">${esc(p.name.slice(0, 1).toUpperCase())}</i><span>${esc(p.name)}</span>`;
}

// ---- info cards ---------------------------------------------------------------------------
export function showCard(item) {
  state.selected = item;
  if (!item) { card.hidden = true; return; }
  const p = prof.current();
  let html = '';
  if (item.kind === 'star') html = starCard(item, p);
  else if (item.kind === 'dso') html = dsoCard(item, p);
  else if (item.kind === 'image') html = imageCard(item);
  else if (item.kind === 'constellation') html = conCard(item, p);
  else if (item.kind === 'coords') html = `<header><h2>${astro.fmtRA(item.ra)} ${astro.fmtDec(item.dec)}</h2></header><div class="cbody"><p class="muted">Position (J2000)</p>${cardActions(item)}</div>`;
  card.innerHTML = `<button class="icon close" data-act="close-card" aria-label="Close">✕</button>${html}`;
  card.hidden = false;
}

function kv(rows) { return `<dl class="kv">${rows.filter((r) => r && r[1] != null && r[1] !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`; }
const linkOut = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)} ↗</a>`;

function starCard(s, p) {
  const M = astro.absMag(s.mag, s.dist_ly);
  const L = astro.luminositySun(M);
  const T = astro.bvToTemp(s.ci);
  const con = astro.constellationAt(s.ra, s.dec, state.data.constellations);
  const pmTot = s.pmra != null ? Math.hypot(s.pmra, s.pmdec) : null;
  const key = s.ids[0] || s.name;
  const left = s.dist_ly ? Math.round(new Date().getFullYear() - s.dist_ly) : null;
  const vis = p.location ? study.visibility(s.ra, s.dec, p.location) : null;
  const simbad = `https://simbad.cds.unistra.fr/simbad/sim-id?Ident=${encodeURIComponent(s.ids.find((i) => i.startsWith('HIP')) || s.ids.find((i) => i.startsWith('Gaia')) || s.ids[0] || s.name)}`;
  return `<header><i class="swatch" style="--c:${astro.bvToCss(s.ci)}"></i><div><h2>${esc(s.names[0] || s.ids[0] || 'Star')}</h2><p class="muted">${esc([s.names.slice(1).join(' · '), con ? 'in ' + con.name : ''].filter(Boolean).join(' · '))}</p></div></header>
  <div class="cbody">
    ${s.dist_ly ? `<p class="lede">${s.dist_ly < 1e4 ? `The light reaching you now left this star around ${left < 0 ? Math.abs(left).toLocaleString() + ' BCE' : left + ' CE'}.` : ''} ${L ? `It gives off ${L >= 1 ? '<b>' + (L >= 100 ? Math.round(L).toLocaleString() : L.toFixed(1)) + ' times</b> the Sun\'s visible light' : '<b>' + (L * 100).toFixed(L < 0.01 ? 2 : 1) + '%</b> of the Sun\'s visible light'}.` : ''}</p>` : ''}
    ${kv([
      ['Apparent magnitude', s.mag.toFixed(2) + (s.variable ? ` (variable${s.variable[1] != null && s.variable[2] != null ? `, ${Math.min(s.variable[1], s.variable[2])} to ${Math.max(s.variable[1], s.variable[2])}` : ''})` : '')],
      ['Distance', s.dist_ly ? astro.fmtDistanceLy(s.dist_ly) + ` (${(s.dist_ly / 3.26156).toFixed(s.dist_ly < 100 ? 2 : 0)} pc)` : 'not well measured'],
      ['Spectral type', s.sp ? `${esc(s.sp)}<small>${esc(astro.describeSpectrum(s.sp) || '')}</small>` : null],
      ['Absolute magnitude', M != null ? M.toFixed(2) : null],
      ['Surface temperature', T ? `≈ ${Math.round(T / 50) * 50} K <small>from B−V colour ${s.ci?.toFixed(2)}</small>` : null],
      ['Proper motion', pmTot != null ? `${pmTot.toFixed(1)} mas/yr <small>RA ${s.pmra} · Dec ${s.pmdec}</small>` : null],
      ['Radial velocity', s.rv ? `${s.rv > 0 ? '+' : ''}${s.rv} km/s <small>${s.rv > 0 ? 'moving away' : 'approaching'}</small>` : null],
      ['Position (J2000)', `${astro.fmtRA(s.ra)}<br>${astro.fmtDec(s.dec, 1)}`],
      ['Catalogue IDs', esc(s.ids.join(' · '))],
      s.dist_ly && s.dist_ly < 1e5 ? ['Light travel time', `${s.dist_ly < 1 ? (s.dist_ly * 365.25).toFixed(0) + ' days' : Math.round(s.dist_ly).toLocaleString() + ' years'}`] : null,
      s.multiple ? ['System', 'Component of a multiple star'] : null,
      vis ? ['From ' + esc(p.location.label), visText(vis)] : null,
    ])}
    <p class="src">Data: AT-HYG v3.2 (${sourceText(s.src)}) · ${linkOut(simbad, 'Full record in SIMBAD')}</p>
    ${cardActions({ ...s, key, kind: 'star' })}
  </div>`;
}
function sourceText(src) {
  if (!src) return 'Tycho-2 positions, Gaia DR3 distances and motions where available';
  const [pos, dist, pm, rv] = src.split('|');
  const nm = (x) => ({ T: 'Tycho-2', HIP: 'Hipparcos', G_R3: 'Gaia DR3', G_R2: 'Gaia DR2', GL: 'Gliese', HYG: 'HYG', OTHER: 'other' }[x] || x || '—');
  return `position ${nm(pos)}, distance ${nm(dist)}, motion ${nm(pm)}${rv ? ', velocity ' + nm(rv) : ''}`;
}
function visText(v) {
  const t = (d) => d?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `${v.alt.toFixed(0)}° altitude now · ${v.circumpolar ? 'never sets' : v.neverRises ? 'never rises here' : `rises ${t(v.rise)}, sets ${t(v.set)}`} · highest ${t(v.transit)}`;
}

function dsoCard(o, p) {
  const sizeTxt = o.maj ? `${o.maj.toFixed(o.maj < 10 ? 1 : 0)}′${o.min ? ' × ' + o.min.toFixed(o.min < 10 ? 1 : 0) + '′' : ''}` : null;
  const imgs = tel.imagesNear(o.ra, o.dec, Math.max(0.05, (o.maj || 5) / 60), true).filter((r) => ['hubble', 'webb', 'roman'].includes(r.mission)).slice(0, 6);
  const vis = p.location ? study.visibility(o.ra, o.dec, p.location) : null;
  const zDist = o.z && o.z > 0.003 ? (o.z * 299792.458 / 70) * 3.26156e6 : null;
  return `<header><i class="swatch ring"></i><div><h2>${esc(o.n[0])}${o.n.length > 1 ? ' · ' + esc(o.n.at(-1)) : ''}</h2><p class="muted">${esc(o.t)}${o.con ? ' in ' + esc(o.con) : ''}</p></div></header>
  <div class="cbody">
    ${kv([
      ['Also known as', esc(o.n.slice(1, -1).join(' · '))],
      ['Magnitude', o.mag],
      ['Apparent size', sizeTxt],
      ['Morphology', o.h ? esc(o.h) : null],
      ['Redshift', o.z ? `${o.z}${zDist ? ` <small>≈ ${astro.fmtDistanceLy(zDist)} (Hubble law, H₀ = 70)</small>` : ''}` : null],
      ['Position (J2000)', `${astro.fmtRA(o.ra)}<br>${astro.fmtDec(o.dec)}`],
      vis ? ['From ' + esc(p.location.label), visText(vis)] : null,
    ])}
    ${imgs.length ? `<h3>Telescope images</h3><ul class="list">${imgs.map(imgItem).join('')}</ul>` : ''}
    <p class="src">Data: OpenNGC · ${linkOut(`https://simbad.cds.unistra.fr/simbad/sim-id?Ident=${encodeURIComponent(o.n[0])}`, 'SIMBAD')} · ${linkOut(`https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(o.n.at(-1))}`, 'Wikipedia')}</p>
    ${cardActions({ kind: 'dso', key: o.n[0], name: o.n.length > 2 ? `${o.n[0]} · ${o.n.at(-1)}` : o.n[0], ra: o.ra, dec: o.dec, fov: Math.max(0.2, ((o.maj || 6) / 60) * 3) })}
  </div>`;
}

function imageCard(r) {
  const m = MISSIONS[r.mission] || MISSIONS.other;
  const thumb = r.localThumb || (state.mode === 'live' ? r.thumb : null);
  const showing = tel.isActive(r.id);
  return `<header><i class="swatch" style="--c:${m.color}"></i><div><h2>${esc(r.name)}</h2><p class="muted">${esc(m.label)}${r.con ? ' · ' + esc(r.con) : ''}</p></div></header>
  <div class="cbody">
    ${thumb ? `<img class="thumb" src="${esc(thumb)}" alt="" loading="lazy">` : ''}
    ${r.solved ? `<p class="note">Position measured from the stars in the picture (${esc(r.solved)} blind solve).</p>` : ''}
    ${r.approximate ? `<p class="note">Approximate placement: no astrometric solution has been published for this release yet. The outline is dashed until the pipeline solves it.</p>` : ''}
    ${r.desc ? `<p>${esc(r.desc)}</p>` : ''}
    ${kv([
      ['Resolution', r.scale ? `${r.scale.toFixed(3)}″ per pixel` : null],
      ['Field height', r.fov ? astro.fmtAngle(r.fov) : null],
      ['Centre (J2000)', `${astro.fmtRA(r.ra, 0)}<br>${astro.fmtDec(r.dec)}`],
      ['Credit', esc(r.credits)],
    ])}
    <div class="row wrap">
      <button class="btn primary" data-act="${showing ? 'img-hide' : 'img-show'}" data-id="${esc(r.id)}">${showing ? 'Hide image' : r.baked && state.mode !== 'live' ? 'Fly to image' : 'Show image'}</button>
      ${r.creditsUrl ? linkOut(r.creditsUrl, 'Original release') : ''}
    </div>
    ${cardActions({ kind: 'image', key: 'img:' + r.id, name: r.name, ra: r.ra, dec: r.dec, fov: (r.fov || 0.1) * 1.5 })}
  </div>`;
}

function conCard(c, p) {
  const starsIn = (cat.stars.tiers[0]?.rows || []).filter((r) => r[5] >= 0 && cat.stars.tiers[0].names[r[5]].con === c.id).slice(0, 5)
    .map((r) => cat.stars.tiers[0].names[r[5]].n[0]).filter(Boolean);
  return `<header><i class="swatch ring"></i><div><h2>${esc(c.name)}</h2><p class="muted">Constellation · genitive ${esc(c.gen)} · ${esc(c.id)}</p></div></header>
  <div class="cbody">${kv([['Brightest stars', esc(starsIn.join(', '))], ['Seen', prof.isSeen('con:' + c.id) ? 'Yes ✓' : 'Not yet']])}
  ${cardActions({ kind: 'constellation', key: 'con:' + c.id, name: c.name, ra: c.label[0], dec: c.label[1], fov: 40 })}</div>`;
}

function cardActions(t) {
  const seen = t.key && prof.isSeen(t.key);
  state.cardTarget = t;
  return `<div class="actions"><button class="btn" data-act="card-bookmark">☆ Bookmark</button>${t.key ? `<button class="btn" data-act="card-seen">${seen ? '✓ Observed' : 'Mark observed'}</button>` : ''}<button class="btn" data-act="card-log">Log observation</button></div>`;
}

// ---- search box ---------------------------------------------------------------------------
export function initSearch() {
  const input = $('#q');
  const box = $('#results');
  let results = [];
  let sel = 0;
  const render = () => {
    box.hidden = !results.length;
    box.innerHTML = results.map((r, i) => `<li role="option" aria-selected="${i === sel}" data-i="${i}"><b>${esc(r.label)}</b><small>${esc(r.sub)}</small></li>`).join('');
  };
  const run = debounce(() => {
    results = srch.search(input.value, { bookmarks: prof.current().bookmarks });
    sel = 0; render();
  }, 80);
  input.addEventListener('input', run);
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(results.length - 1, sel + 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); render(); e.preventDefault(); }
    else if (e.key === 'Escape') { results = []; render(); input.blur(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (results[sel]) return choose(results[sel]);
      const star = await srch.searchCatalogNumber(input.value);
      if (star) { sky.goTo(star.ra, star.dec, 1); showCard(star); return; }
      const remote = await srch.resolveRemote(input.value);
      if (remote) { toast(`Found ${input.value} via SIMBAD/Sesame`); sky.goTo(remote.ra, remote.dec, 0.5); }
      else toast(state.mode === 'live' ? 'No match found' : 'No match in the offline catalogue. Try a coordinate, Messier/NGC number or star name.');
    }
  });
  box.addEventListener('pointerdown', (e) => { const li = e.target.closest('li'); if (li) { e.preventDefault(); choose(results[+li.dataset.i]); } });
  input.addEventListener('blur', () => setTimeout(() => { results = []; render(); }, 150));
  function choose(r) {
    results = []; render(); input.value = r.label; input.blur();
    sky.goTo(r.ra, r.dec, r.fov);
    if (r.kind === 'star') showCard(cat.starRecord(r.ref.tier, r.ref.idx));
    else if (r.kind === 'deepstar') srch.searchCatalogNumber(r.ref.ids[0] || '').then((st) => st && showCard({ ...st, names: r.ref.n }));
    else if (r.kind === 'dso') showCard({ kind: 'dso', ...r.ref });
    else if (r.kind === 'image') { showCard({ kind: 'image', ...r.ref, ...tel.getImage(r.ref.id) }); }
    else if (r.kind === 'constellation') showCard({ kind: 'constellation', ...r.ref });
    else if (r.kind === 'coords') showCard({ kind: 'coords', ra: r.ra, dec: r.dec });
  }
}

// ---- status bar ----------------------------------------------------------------------------
let ptr = null;
export function initStatus() {
  const st = $('#status');
  bus.on('pointer', (p) => { ptr = p; draw(); });
  bus.on('view', draw);
  function draw() {
    const v = sky.view();
    const order = Math.max(0, Math.min(29, Math.round(Math.log2(412 / ((v.fov * 3600) / v.width)))));
    const res = (v.fov * 3600) / v.width;
    const lvl = LOD.starDots.filter((l) => v.fov <= l.fov).length;
    const where = ptr && ptr.ra != null ? `${astro.fmtRA(ptr.ra, 0)}  ${astro.fmtDec(ptr.dec)}` : `${astro.fmtRA(v.ra, 0)}  ${astro.fmtDec(v.dec)}`;
    st.innerHTML = `<span class="mono">${where}</span><span>FOV ${astro.fmtAngle(v.fov)}</span><span title="Sky resolution on screen">${res >= 1 ? res.toFixed(res > 10 ? 0 : 1) + '″' : (res * 1000).toFixed(0) + ' mas'}/px · tile level ${order}</span><span class="meter" title="How much catalogue detail is revealed">${'●'.repeat(1 + lvl)}${'○'.repeat(Math.max(0, LOD.starDots.length - lvl))}</span><span class="badge ${state.mode}">${state.mode === 'live' ? 'Live surveys' : 'Offline copy'}</span>`;
  }
  draw();
}

// ---- event delegation ------------------------------------------------------------------------
export function initActions(handlers) {
  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.tagName === 'FORM' || (el.tagName === 'INPUT' && el.type !== 'button')) return;
    const fn = handlers[el.dataset.act];
    if (fn) { e.preventDefault(); await fn(el, e); }
  });
  document.addEventListener('change', (e) => {
    const el = e.target.closest('[data-act]');
    const fn = el && handlers[el.dataset.act];
    if (fn && (el.tagName === 'INPUT' || el.tagName === 'SELECT')) fn(el, e);
  });
  document.addEventListener('input', (e) => {
    const el = e.target.closest('[data-act]');
    if (el && el.type === 'range' && handlers[el.dataset.act]) handlers[el.dataset.act](el, e);
    if (el && el.dataset.act === 'image-filter') { imageQuery = el.value; debounce(renderImagesKeepFocus, 200)(); }
  });
  document.addEventListener('submit', async (e) => {
    const f = e.target.closest('form[data-act]');
    if (!f) return;
    e.preventDefault();
    const fn = handlers[f.dataset.act];
    if (fn) await fn(f, e, new FormData(f), e.submitter);
  });
}
function renderImagesKeepFocus() {
  if (openPanel !== 'images') return;
  const pos = $('#panel [data-act=image-filter]')?.selectionStart;
  renderImages();
  const inp = $('#panel [data-act=image-filter]');
  if (inp) { inp.focus(); inp.setSelectionRange(pos, pos); }
}

export { renderStudy, renderLayers, renderSaved, renderProfile, renderImages, copy, snapshot };
export const studyState = {
  setTab(t) { studyTab = t; store.set('starmap.studyTab', t); },
  get quiz() { return quiz; }, set quiz(q) { quiz = q; },
};
