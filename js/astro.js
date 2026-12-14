// Positional astronomy helpers: formatting, parsing, frames, time, horizon coordinates.
// All angles in degrees unless a name says otherwise. Coordinates are ICRS / J2000.

export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;

export const norm360 = (a) => ((a % 360) + 360) % 360;
export const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

function pad(n, w = 2, d = 0) {
  const s = d ? n.toFixed(d) : String(Math.floor(n));
  const [i, f] = s.split('.');
  return i.padStart(w, '0') + (f !== undefined ? '.' + f : '');
}

export function fmtRA(ra, dp = 1) {
  let h = norm360(ra) / 15;
  let hh = Math.floor(h), mm = Math.floor((h - hh) * 60), ss = ((h - hh) * 60 - mm) * 60;
  if (+ss.toFixed(dp) >= 60) { ss = 0; mm += 1; }
  if (mm >= 60) { mm = 0; hh = (hh + 1) % 24; }
  return `${pad(hh)}h ${pad(mm)}m ${pad(ss, 2, dp)}s`;
}

export function fmtDec(dec, dp = 0) {
  const sgn = dec < 0 ? '−' : '+';
  const a = Math.abs(dec);
  let dd = Math.floor(a), mm = Math.floor((a - dd) * 60), ss = ((a - dd) * 60 - mm) * 60;
  if (+ss.toFixed(dp) >= 60) { ss = 0; mm += 1; }
  if (mm >= 60) { mm = 0; dd += 1; }
  return `${sgn}${pad(dd)}° ${pad(mm)}′ ${pad(ss, 2, dp)}″`;
}

export function fmtAngle(deg) {
  if (deg >= 1) return `${deg >= 10 ? deg.toFixed(0) : deg.toFixed(1)}°`;
  const am = deg * 60;
  if (am >= 1) return `${am >= 10 ? am.toFixed(0) : am.toFixed(1)}′`;
  const as = am * 60;
  return `${as >= 10 ? as.toFixed(0) : as.toFixed(1)}″`;
}

export function fmtDistanceLy(ly) {
  if (ly == null) return 'unknown';
  if (ly < 1000) return `${ly < 10 ? ly.toFixed(2) : ly < 100 ? ly.toFixed(1) : ly.toFixed(0)} light-years`;
  if (ly < 1e6) return `${(ly / 1000).toFixed(ly < 1e4 ? 2 : 1)} thousand light-years`;
  if (ly < 1e9) return `${(ly / 1e6).toFixed(1)} million light-years`;
  return `${(ly / 1e9).toFixed(2)} billion light-years`;
}

// ---- parsing ---------------------------------------------------------------
// Accepts: "10 45 03.6 -59 41 04", "10h45m03.6s -59d41m04s", "10:45:03 -59:41:04",
// "161.265 -59.684", "ra=161.2 dec=-59.6", "l=287.6 b=-0.6" / "G287.6-0.6" (galactic).
export function parseCoords(text) {
  const t = text.trim().toLowerCase().replace(/[,;]/g, ' ').replace(/[−–]/g, '-');
  let m = t.match(/^(?:l\s*=?\s*)([\d.]+)\s+(?:b\s*=?\s*)([-+]?[\d.]+)$/) || t.match(/^g\s*([\d.]+)\s*([-+][\d.]+)$/);
  if (m) {
    const { ra, dec } = galToEq(+m[1], +m[2]);
    return { ra, dec, frame: 'galactic' };
  }
  const cleaned = t.replace(/ra\s*=?/, '').replace(/dec\s*=?/, '').replace(/[hdms°'"′″:]/g, ' ').replace(/\s+/g, ' ').trim();
  const parts = cleaned.split(' ');
  if (!parts.every((p) => /^[-+]?\d+(\.\d+)?$/.test(p))) return null;
  const n = parts.map(Number);
  let ra, dec;
  if (n.length === 2) {
    [ra, dec] = n;
    if (/h/.test(t) && !/d/.test(t)) ra *= 15;
  } else if (n.length === 6) {
    ra = (n[0] + n[1] / 60 + n[2] / 3600) * 15;
    const sgn = parts[3].startsWith('-') ? -1 : 1;
    dec = sgn * (Math.abs(n[3]) + n[4] / 60 + n[5] / 3600);
  } else if (n.length === 4) {
    ra = (n[0] + n[1] / 60) * 15;
    const sgn = parts[2].startsWith('-') ? -1 : 1;
    dec = sgn * (Math.abs(n[2]) + n[3] / 60);
  } else return null;
  if (!(ra >= 0 && ra <= 360 && dec >= -90 && dec <= 90)) return null;
  return { ra, dec, frame: 'icrs' };
}

// ---- galactic <-> equatorial (IAU 1958 / J2000 rotation) ---------------------
const GAL = [
  [-0.0548755604162154, -0.8734370902348850, -0.4838350155487132],
  [0.4941094278755837, -0.4448296299600112, 0.7469822444972189],
  [-0.8676661490190047, -0.1980763734312015, 0.4559837761750669],
];
const vec = (lon, lat) => [Math.cos(lat * D2R) * Math.cos(lon * D2R), Math.cos(lat * D2R) * Math.sin(lon * D2R), Math.sin(lat * D2R)];
const sph = (v) => ({ lon: norm360(Math.atan2(v[1], v[0]) * R2D), lat: Math.asin(Math.max(-1, Math.min(1, v[2]))) * R2D });

export function eqToGal(ra, dec) {
  const v = vec(ra, dec);
  const g = GAL.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
  const s = sph(g);
  return { l: s.lon, b: s.lat };
}
export function galToEq(l, b) {
  const g = vec(l, b);
  const v = [0, 1, 2].map((i) => GAL[0][i] * g[0] + GAL[1][i] * g[1] + GAL[2][i] * g[2]);
  const s = sph(v);
  return { ra: s.lon, dec: s.lat };
}

export function angularSep(ra1, dec1, ra2, dec2) {
  const a = Math.sin(((dec2 - dec1) * D2R) / 2) ** 2 +
    Math.cos(dec1 * D2R) * Math.cos(dec2 * D2R) * Math.sin(((ra2 - ra1) * D2R) / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(a))) * R2D;
}

// ---- time and the observer's sky ---------------------------------------------
export function julianDate(date = new Date()) { return date.getTime() / 86400000 + 2440587.5; }

// Greenwich mean sidereal time in degrees (IAU 2006 approximation, < 0.1 s over centuries)
export function gmst(date = new Date()) {
  const jd = julianDate(date);
  const T = (jd - 2451545.0) / 36525;
  return norm360(280.46061837 + 360.98564736629 * (jd - 2451545) + 0.000387933 * T * T - (T * T * T) / 38710000);
}

// Precess J2000 -> date (IAU 1976, good to arcseconds for a planetarium view)
export function precess(ra, dec, date = new Date()) {
  const T = (julianDate(date) - 2451545.0) / 36525;
  const z = (0.6406161 * T + 0.0003041 * T * T) * D2R;
  const zeta = (0.6406161 * T + 0.0000839 * T * T) * D2R;
  const th = (0.5567530 * T - 0.0001185 * T * T) * D2R;
  const a = ra * D2R, d = dec * D2R;
  const A = Math.cos(d) * Math.sin(a + zeta);
  const B = Math.cos(th) * Math.cos(d) * Math.cos(a + zeta) - Math.sin(th) * Math.sin(d);
  const C = Math.sin(th) * Math.cos(d) * Math.cos(a + zeta) + Math.cos(th) * Math.sin(d);
  return { ra: norm360((Math.atan2(A, B) + z) * R2D), dec: Math.asin(C) * R2D };
}

export function altAz(ra, dec, lat, lon, date = new Date()) {
  const p = precess(ra, dec, date);
  const H = (gmst(date) + lon - p.ra) * D2R;
  const φ = lat * D2R, δ = p.dec * D2R;
  const sinAlt = Math.sin(φ) * Math.sin(δ) + Math.cos(φ) * Math.cos(δ) * Math.cos(H);
  const alt = Math.asin(sinAlt);
  const az = Math.atan2(-Math.sin(H) * Math.cos(δ), Math.cos(φ) * Math.sin(δ) - Math.sin(φ) * Math.cos(δ) * Math.cos(H));
  // Bennett refraction near the horizon
  let altDeg = alt * R2D;
  if (altDeg > -1) altDeg += 1.02 / Math.tan((altDeg + 10.3 / (altDeg + 5.11)) * D2R) / 60;
  return { alt: altDeg, az: norm360(az * R2D) };
}

// Approximate Sun position (Astronomical Almanac low-precision, ~0.01°)
export function sunRaDec(date = new Date()) {
  const n = julianDate(date) - 2451545.0;
  const L = norm360(280.46 + 0.9856474 * n);
  const g = norm360(357.528 + 0.9856003 * n) * D2R;
  const λ = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D2R;
  const ε = (23.439 - 0.0000004 * n) * D2R;
  return { ra: norm360(Math.atan2(Math.cos(ε) * Math.sin(λ), Math.cos(λ)) * R2D), dec: Math.asin(Math.sin(ε) * Math.sin(λ)) * R2D };
}

// Rise/transit/set for a fixed object (ignores refraction beyond the standard -0.5667°)
export function riseSet(ra, dec, lat, lon, date = new Date(), h0 = -0.5667) {
  const cosH = (Math.sin(h0 * D2R) - Math.sin(lat * D2R) * Math.sin(dec * D2R)) / (Math.cos(lat * D2R) * Math.cos(dec * D2R));
  const day = new Date(date); day.setHours(0, 0, 0, 0);
  const st0 = gmst(day);
  const transitHrs = norm360(ra - lon - st0) / 360.98564736629 * 24;
  const transit = new Date(day.getTime() + transitHrs * 3600e3);
  if (cosH < -1) return { circumpolar: true, transit };
  if (cosH > 1) return { neverRises: true, transit };
  const H = Math.acos(cosH) * R2D / 360.98564736629 * 24;
  return { rise: new Date(transit.getTime() - H * 3600e3), set: new Date(transit.getTime() + H * 3600e3), transit };
}

// ---- stellar astrophysics from catalogue values ------------------------------
export function bvToTemp(bv) {
  if (bv == null) return null;
  return 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62)); // Ballesteros (2012)
}
export function bvToCss(bv) {
  const t = (bvToTemp(bv ?? 0.6) || 5800) / 100;
  let r, g, b;
  r = t <= 66 ? 255 : 329.7 * Math.pow(t - 60, -0.1332);
  g = t <= 66 ? 99.47 * Math.log(t) - 161.1 : 288.1 * Math.pow(t - 60, -0.0755);
  b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5 * Math.log(t - 10) - 305.0;
  const c = (x) => Math.round(Math.max(0, Math.min(255, 0.6 * x + 0.4 * 255)));
  return `rgb(${c(r)},${c(g)},${c(b)})`;
}
export function absMag(mag, ly) { return ly ? mag - 5 * Math.log10(ly / 3.26156 / 10) : null; }
export function luminositySun(M) { return M == null ? null : Math.pow(10, (4.83 - M) / 2.5); }

const SP_CLASS = {
  O: 'Blue, extremely hot (>30,000 K) and massive', B: 'Blue-white, very hot (10,000–30,000 K)',
  A: 'White, hot (7,500–10,000 K)', F: 'Yellow-white (6,000–7,500 K)', G: 'Yellow, Sun-like (5,200–6,000 K)',
  K: 'Orange, cooler (3,700–5,200 K)', M: 'Red, cool (2,400–3,700 K)', W: 'Wolf–Rayet: hot, stripped, losing mass fast',
  C: 'Carbon star: cool, sooty red giant', S: 'S-type: cool giant rich in zirconium oxide', D: 'White dwarf: a dead stellar core',
  L: 'Brown dwarf / very cool star', T: 'Methane brown dwarf',
};
const LUM_CLASS = [
  [/^(Ia0|Ia\+|0)/, 'hypergiant'], [/^(Ia|Iab|Ib)(?!I)/, 'supergiant'], [/^II(?!I)/, 'bright giant'], [/^III/, 'giant'],
  [/^IV/, 'subgiant'], [/^VI|^sd/, 'subdwarf'], [/^V/, 'main-sequence (dwarf) star'],
];
export function describeSpectrum(sp) {
  if (!sp) return null;
  const cls = sp.match(/[OBAFGKMWCSDLT]/);
  const base = cls ? SP_CLASS[cls[0]] : null;
  const rest = sp.slice(cls ? sp.indexOf(cls[0]) + 1 : 0).replace(/^[\d.]+/, '').replace(/^[/-][OBAFGKM]?[\d.]*/, '').trim();
  const lum = LUM_CLASS.find(([re]) => re.test(rest));
  return [base, lum ? lum[1] : null].filter(Boolean).join('; ');
}

// ---- constellation membership (IAU boundaries, J2000 vertices) ------------------
// Ray-cast along the meridian toward the north pole; Ursa Minor encloses the pole.
export function constellationAt(ra, dec, consts) {
  for (const c of consts) {
    const b = c.bounds;
    if (!b || b.length < 3) continue;
    let crossings = 0;
    for (let i = 0; i < b.length; i++) {
      const [a1, d1] = b[i];
      const [a2, d2] = b[(i + 1) % b.length];
      const da = wrap180(a2 - a1);
      if (da === 0) continue;
      const t = wrap180(ra - a1) / da;
      if (t < 0 || t >= 1) continue;
      const dAt = d1 + t * (d2 - d1);
      if (dAt > dec) crossings++;
    }
    const inside = (crossings % 2 === 1) !== (c.id === 'UMi');
    if (inside) return c;
  }
  return null;
}
