// Site configuration and the layer catalogue.
//
// "bundled" layers ship with the site (web/hips/...), so they work anywhere, including
// sandboxed previews.  "live" layers stream from the CDS HiPS network (Strasbourg) and
// need open internet; they are offered automatically when reachable.

export const SITE = {
  name: 'Starmap',
  // Optional cloud accounts (Supabase).  Leave blank for device-only profiles.
  // See docs/PROFILES.md for the two-minute setup and the table schema.
  supabase: { url: '', anonKey: '' },
  probeUrl: 'https://alasky.cds.unistra.fr/DSS/DSSColor/properties',
  start: { ra: 83.82, dec: -5.39, fov: 60 },
};

export const MISSIONS = {
  hubble: { label: 'Hubble', color: '#7fb6ff', blurb: 'NASA/ESA Hubble Space Telescope · visible and ultraviolet, since 1990' },
  webb: { label: 'Webb', color: '#ffb547', blurb: 'NASA/ESA/CSA James Webb Space Telescope · infrared, since 2022' },
  roman: { label: 'Roman', color: '#d59cff', blurb: 'NASA Nancy Grace Roman Space Telescope · wide-field infrared, first light 2026' },
  chandra: { label: 'Chandra', color: '#6fe0c8', blurb: 'NASA Chandra X-ray Observatory' },
  spitzer: { label: 'Spitzer', color: '#ff8d8d', blurb: 'NASA Spitzer Space Telescope · infrared, 2003–2020' },
  eso: { label: 'ESO', color: '#b9c3d6', blurb: 'European Southern Observatory (VLT, VISTA, VST)' },
  noirlab: { label: 'NOIRLab', color: '#a8d672', blurb: 'NSF NOIRLab (Gemini, Kitt Peak, CTIO)' },
  wise: { label: 'WISE', color: '#f0a3c7', blurb: 'NASA Wide-field Infrared Survey Explorer' },
  other: { label: 'Other', color: '#9aa4b2', blurb: 'Other observatories and composites' },
};

// Base layers: one is shown at a time, under everything else.
export const BASE_LAYERS = [
  { id: 'catalog-sky', name: 'Catalog sky', kind: 'bundled', url: 'hips/catalog-sky',
    desc: '119,000 catalogued stars drawn at their measured positions, brightness and colour.',
    credit: 'HYG database (Hipparcos, Yale BSC, Gliese) · CC BY-SA 4.0' },
  { id: 'dss-bundled', name: 'Digitized Sky Survey (offline)', kind: 'bundled', url: 'hips/dss2-color', optional: true,
    desc: 'Photographic all-sky survey from Palomar and UK Schmidt plates, low-resolution copy.',
    credit: 'DSS: STScI/NASA, Caltech, ROE, AAO · HiPS by CDS' },
  { id: 'dss', name: 'Digitized Sky Survey', kind: 'live', hips: 'CDS/P/DSS2/color',
    desc: 'Whole sky in true colour from Palomar and UK Schmidt plates, about 1″ per pixel.',
    credit: 'DSS: STScI/NASA, Caltech, ROE, AAO · HiPS by CDS' },
  { id: 'mellinger', name: 'Milky Way panorama', kind: 'live', hips: 'CDS/P/Mellinger/color',
    desc: 'Axel Mellinger\'s naked-eye-scale colour mosaic of the whole Milky Way.',
    credit: 'A. Mellinger · HiPS by CDS' },
  { id: 'gaia', name: 'Gaia DR3 star density', kind: 'live', hips: 'CDS/P/DM/flux-color-Rp-G-Bp/I/355/gaiadr3',
    desc: '1.8 billion stars measured by ESA Gaia, rendered in their true colours.',
    credit: 'ESA/Gaia/DPAC · HiPS by CDS' },
  { id: 'panstarrs', name: 'Pan-STARRS', kind: 'live', hips: 'CDS/P/PanSTARRS/DR1/color-z-zg-g',
    desc: 'Deep colour survey of three quarters of the sky from Haleakalā, ~0.25″ per pixel.',
    credit: 'Pan-STARRS1 (IfA Hawaii) · HiPS by CDS' },
  { id: 'legacy', name: 'DESI Legacy Surveys', kind: 'live', hips: 'CDS/P/DESI-Legacy-Surveys/DR10/color',
    desc: 'The deepest wide colour imaging of the extragalactic sky.',
    credit: 'DESI Legacy Imaging Surveys / LBNL / NOIRLab · HiPS by CDS' },
  { id: '2mass', name: '2MASS infrared', kind: 'live', hips: 'CDS/P/2MASS/color',
    desc: 'Near-infrared all-sky survey that sees through Milky Way dust.',
    credit: '2MASS: UMass/IPAC-Caltech, NASA, NSF · HiPS by CDS' },
];

// Overlays: stacked above the base, each with its own opacity.
export const OVERLAYS = [
  { id: 'mosaic', name: 'Telescope mosaic', kind: 'bundled', url: 'hips/telescope-mosaic', optional: true, on: true,
    desc: 'Hubble, Webb and Roman images reprojected and stitched into one seamless map by this site\'s pipeline.',
    credit: 'See each image for credits (NASA, ESA, CSA, STScI)' },
  { id: 'jwst-epo', name: 'Webb release images (all)', kind: 'live', hips: 'CDS/P/JWST/EPO', on: true,
    desc: 'Every ESA/Webb public release image, reprojected by CDS.', credit: 'ESA/Webb, NASA, CSA · HiPS by CDS' },
  { id: 'hst-epo', name: 'Hubble release images (all)', kind: 'live', hips: 'CDS/P/HST/EPO', on: true,
    desc: 'ESA/Hubble public release images, reprojected by CDS.', credit: 'ESA/Hubble, NASA · HiPS by CDS' },
  { id: 'euclid', name: 'Euclid early release', kind: 'live', hips: 'CDS/P/Euclid/ERO/color',
    desc: 'ESA Euclid\'s first deep, wide colour images.', credit: 'ESA/Euclid/Euclid Consortium/NASA · HiPS by CDS' },
  { id: 'phat', name: 'Hubble Andromeda (PHAT)', kind: 'live', hips: 'CDS/P/HST/PHAT/color',
    desc: 'Hubble\'s 1.5-billion-pixel survey of the Andromeda Galaxy\'s disc.', credit: 'NASA, ESA, J. Dalcanton et al. · HiPS by CDS' },
  { id: 'eso-epo', name: 'ESO release images', kind: 'live', hips: 'CDS/P/ESO/EPO',
    desc: 'European Southern Observatory public images.', credit: 'ESO · HiPS by CDS' },
];

// Level-of-detail rules: what the catalogue layers reveal as you zoom (fov in degrees).
export const LOD = {
  starNames: [{ fov: 200, mag: 1.6 }, { fov: 90, mag: 2.6 }, { fov: 40, mag: 3.8 }, { fov: 15, mag: 5.0 }, { fov: 5, mag: 99 }],
  starDots: [{ fov: 14, tier: 0 }, { fov: 6, tier: 1 }, { fov: 2.5, tier: 2 }, { fov: 1.1, tier: 3 }],
  dso: [{ fov: 200, mag: 6.5, messierOnly: true }, { fov: 50, mag: 9 }, { fov: 18, mag: 11 }, { fov: 6, mag: 13 }, { fov: 2, mag: 99 }],
};
