// Study tools for learning the night sky:
//   * Tonight: what is above your horizon right now, rise/transit/set times, darkness.
//   * Programs: Messier catalogue, the 88 constellations, the 50 brightest stars —
//     tick objects off as you observe them; progress is saved to your profile.
//   * Quiz: the map flies somewhere and you name what is in the middle.

import { altAz, riseSet, sunRaDec, angularSep } from './astro.js';
import { state } from './state.js';
import { stars } from './catalogs.js';

export const CITIES = [
  ['London', 51.507, -0.128], ['New York', 40.713, -74.006], ['Los Angeles', 34.052, -118.244],
  ['Chicago', 41.878, -87.630], ['Toronto', 43.653, -79.383], ['Mexico City', 19.433, -99.133],
  ['São Paulo', -23.551, -46.633], ['Buenos Aires', -34.604, -58.382], ['Paris', 48.857, 2.352],
  ['Berlin', 52.520, 13.405], ['Madrid', 40.417, -3.704], ['Rome', 41.903, 12.496], ['Cairo', 30.044, 31.236],
  ['Lagos', 6.524, 3.379], ['Nairobi', -1.292, 36.822], ['Cape Town', -33.925, 18.424], ['Dubai', 25.205, 55.271],
  ['Mumbai', 19.076, 72.878], ['Delhi', 28.614, 77.209], ['Beijing', 39.904, 116.407], ['Tokyo', 35.676, 139.650],
  ['Seoul', 37.567, 126.978], ['Singapore', 1.352, 103.820], ['Sydney', -33.869, 151.209], ['Auckland', -36.848, 174.763],
  ['Honolulu', 21.307, -157.858], ['Reykjavík', 64.147, -21.942], ['Santiago (Atacama skies)', -33.449, -70.669],
  ['Mauna Kea, Hawaiʻi', 19.821, -155.468], ['La Palma, Canary Islands', 28.757, -17.885],
];

export function darkness(lat, lon, date = new Date()) {
  const s = sunRaDec(date);
  const alt = altAz(s.ra, s.dec, lat, lon, date).alt;
  const label = alt > 0 ? 'Daytime' : alt > -6 ? 'Civil twilight' : alt > -12 ? 'Nautical twilight' : alt > -18 ? 'Astronomical twilight' : 'Fully dark';
  return { sunAlt: alt, label, dark: alt <= -12 };
}

// Objects worth looking at, with what's needed to see them.
export function tonight(loc, date = new Date(), { minAlt = 15 } = {}) {
  const out = [];
  for (const o of state.data.dso) {
    if (!o.n[0].startsWith('M')) continue;
    const h = altAz(o.ra, o.dec, loc.lat, loc.lon, date);
    out.push({ kind: 'dso', key: o.n[0], name: o.n.length > 2 ? `${o.n[0]} · ${o.n.at(-1)}` : o.n[0], sub: o.t, ra: o.ra, dec: o.dec,
      mag: o.mag, alt: h.alt, az: h.az, eye: o.mag != null && o.mag < 5.5 ? 'naked eye' : o.mag != null && o.mag < 8.5 ? 'binoculars' : 'telescope', ref: o });
  }
  const T = stars.tiers[0];
  if (T) T.rows.slice(0, 60).forEach((r, i) => {
    const nm = r[5] >= 0 ? T.names[r[5]] : null;
    if (!nm?.n?.length) return;
    const h = altAz(r[0], r[1], loc.lat, loc.lon, date);
    out.push({ kind: 'star', key: nm.ids[0] || nm.n[0], name: nm.n[0], sub: `Star · mag ${r[2].toFixed(1)}`, ra: r[0], dec: r[1], mag: r[2], alt: h.alt, az: h.az, eye: 'naked eye', ref: { tier: 0, idx: i } });
  });
  return out.filter((o) => o.alt >= minAlt).sort((a, b) => b.alt - a.alt);
}

export function compass(az) {
  return ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(az / 22.5) % 16];
}

export function visibility(ra, dec, loc, date = new Date()) {
  const h = altAz(ra, dec, loc.lat, loc.lon, date);
  const rs = riseSet(ra, dec, loc.lat, loc.lon, date);
  return { ...h, ...rs };
}

// ---- observing programmes ----------------------------------------------------------------
export function programs() {
  const messier = state.data.dso.filter((o) => /^M\d+$/.test(o.n[0]))
    .sort((a, b) => +a.n[0].slice(1) - +b.n[0].slice(1))
    .map((o) => ({ key: o.n[0], name: o.n.length > 2 ? `${o.n[0]} · ${o.n.at(-1)}` : o.n[0], sub: o.t, ra: o.ra, dec: o.dec, kind: 'dso' }));
  const cons = state.data.constellations.slice().sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => ({ key: 'con:' + c.id, name: c.name, sub: c.gen, ra: c.label[0], dec: c.label[1], kind: 'constellation' }));
  const T = stars.tiers[0];
  const bright = T ? T.rows.slice(0, 80).map((r) => (r[5] >= 0 ? { r, nm: T.names[r[5]] } : null)).filter((x) => x?.nm?.n?.length).slice(0, 50)
    .map(({ r, nm }) => ({ key: nm.ids[0] || nm.n[0], name: nm.n[0], sub: `mag ${r[2].toFixed(2)}${nm.n[1] ? ' · ' + nm.n[1] : ''}`, ra: r[0], dec: r[1], kind: 'star' })) : [];
  return [
    { id: 'messier', title: 'Messier catalogue', blurb: 'Charles Messier\'s 110 bright nebulae, clusters and galaxies: the classic first observing list.', items: messier },
    { id: 'constellations', title: 'All 88 constellations', blurb: 'Learn the IAU constellations. Tick one off once you can find it unaided.', items: cons },
    { id: 'bright', title: '50 brightest stars', blurb: 'The navigational stars of the night sky, brightest first.', items: bright },
  ];
}

// ---- quiz -------------------------------------------------------------------------------------
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

export function quizQuestion(kind) {
  if (kind === 'constellation') {
    const pool = state.data.constellations.filter((c) => c.rank <= 2);
    const ans = pool[Math.floor(Math.random() * pool.length)];
    const near = pool.filter((c) => c !== ans).sort((a, b) => angularSep(ans.label[0], ans.label[1], a.label[0], a.label[1]) - angularSep(ans.label[0], ans.label[1], b.label[0], b.label[1]));
    const choices = shuffle([ans, ...shuffle(near.slice(0, 6)).slice(0, 3)]).map((c) => c.name);
    return { prompt: 'Which constellation is in the middle of the view?', answer: ans.name, choices, ra: ans.label[0], dec: ans.label[1], fov: 38, hide: ['conLabels'] };
  }
  if (kind === 'messier') {
    const pool = state.data.dso.filter((o) => /^M\d+$/.test(o.n[0]) && o.n.length > 2);
    const ans = pool[Math.floor(Math.random() * pool.length)];
    const label = (o) => `${o.n[0]} · ${o.n.at(-1)}`;
    const others = shuffle(pool.filter((o) => o !== ans)).slice(0, 3);
    return { prompt: 'Which object is at the centre?', answer: label(ans), choices: shuffle([ans, ...others]).map(label), ra: ans.ra, dec: ans.dec, fov: Math.max(0.6, ((ans.maj || 10) / 60) * 3), hide: ['dso'] };
  }
  // bright stars
  const T = stars.tiers[0];
  const pool = T.rows.slice(0, 120).map((r) => ({ r, nm: r[5] >= 0 ? T.names[r[5]] : null })).filter((x) => x.nm?.n?.length && x.nm.n[0].length > 2 && !/^[α-ω]/.test(x.nm.n[0]));
  const ans = pool[Math.floor(Math.random() * Math.min(pool.length, 60))];
  const others = shuffle(pool.filter((x) => x !== ans)).slice(0, 3);
  return { prompt: 'Which star is marked at the centre?', answer: ans.nm.n[0], choices: shuffle([ans, ...others]).map((x) => x.nm.n[0]), ra: ans.r[0], dec: ans.r[1], fov: 24, hide: ['starNames'] };
}

export const PRIMERS = [
  { title: 'Right ascension and declination', text: 'The sky\'s latitude and longitude. Declination runs from +90° (north celestial pole) to −90°. Right ascension is measured eastward in hours (0h–24h; 1h = 15°) from the March equinox. Positions here are J2000, the standard epoch used by modern catalogues.' },
  { title: 'Magnitudes', text: 'Brightness on a reversed log scale: each step of 1 is 2.512× fainter, so 5 magnitudes is exactly 100×. Sirius is −1.46, the faintest naked-eye stars from a dark site are about +6.5, and Hubble reaches past +31.' },
  { title: 'Spectral classes', text: 'Stars are sorted by surface temperature as O, B, A, F, G, K, M (hottest to coolest). A Roman numeral gives size: V main-sequence dwarfs like the Sun, III giants, I supergiants. Betelgeuse is M1–2 Ia–ab, a red supergiant.' },
  { title: 'Light-years and look-back time', text: 'A light-year is the distance light travels in a year, about 9.46 trillion km. The light you see from a star 600 light-years away left it 600 years ago, so the sky is a picture of the past.' },
  { title: 'Why Webb sees through dust', text: 'Dust grains scatter blue and visible light far more than infrared. Webb observes at 0.6–28 µm, so it sees stars forming inside clouds that look opaque to Hubble, and galaxies so distant their light is stretched into the infrared.' },
  { title: 'How this map is stitched', text: 'Each telescope image comes with a World Coordinate System solution: a precise mapping from its pixels to the sky. The pipeline reprojects every image onto the same HEALPix grid, at every zoom level, so pictures from different telescopes and years overlap exactly.' },
];
