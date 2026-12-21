// Thin wrapper around Aladin Lite (CDS) — the WebGL HEALPix renderer underneath the map.
// Everything else in the app talks to the sky through this module, so the engine could be
// swapped without touching features.

import A from '../vendor/aladin-lite/aladin.js';
import { bus } from './state.js';

let aladin = null;
let host = null;
const overlayLayers = new Map(); // id -> layer name in Aladin

const abs = (u) => (/^(https?:)?\/\//.test(u) || /^[A-Z0-9]+\/P\//i.test(u) ? u : new URL(u, location.href).href);

export async function initSky(el, { ra, dec, fov, baseUrl }) {
  host = el;
  await A.init;
  aladin = A.aladin(el, {
    survey: abs(baseUrl),
    target: `${ra} ${dec}`,
    fov,
    projection: 'SIN',
    cooFrame: 'ICRSd',
    showReticle: false,
    showZoomControl: false,
    showFullscreenControl: false,
    showLayersControl: false,
    showGotoControl: false,
    showFrame: false,
    showCooGrid: false,
    showCooGridControl: false,
    showProjectionControl: false,
    showSettingsControl: false,
    showShareControl: false,
    showSimbadPointerControl: false,
    showContextMenu: false,
    showStatusBar: false,
    showFov: false,
    showCooLocation: false,
    fullScreen: false,
    samp: false,
    realFullscreen: false,
    log: false,
    backgroundColor: 'rgb(2,3,7)',
    gridOptions: { color: 'rgb(120,150,200)', opacity: 0.35, labelSize: 11, thickness: 1 },
  });
  let t = 0;
  const emitView = () => {
    cancelAnimationFrame(t);
    t = requestAnimationFrame(() => bus.emit('view', view()));
  };
  aladin.on('positionChanged', emitView);
  aladin.on('zoomChanged', emitView);
  aladin.on('resizeChanged', emitView);
  aladin.on('mouseMove', (p) => bus.emit('pointer', p));
  aladin.on('objectClicked', (o) => o && bus.emit('objectClicked', o));
  aladin.on('footprintClicked', (o) => o && bus.emit('footprintClicked', o));
  aladin.on('click', (p) => bus.emit('skyClick', p));
  return aladin;
}

export const engine = () => aladin;
export const lib = A;

export function view() {
  const [ra, dec] = aladin.getRaDec();
  const [fw, fh] = aladin.getFov();
  return { ra, dec, fov: Math.max(fw, fh), fovW: fw, fovH: fh, width: host.clientWidth, height: host.clientHeight };
}

export function pxPerDeg() {
  const [fw] = aladin.getFov();
  return host.clientWidth / Math.max(fw, 1e-9);
}

export function goTo(ra, dec, fov, { animate = true, duration = 2.2 } = {}) {
  if (!animate) {
    aladin.gotoRaDec(ra, dec);
    if (fov) aladin.setFoV(fov);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const cur = view();
    const sep = Math.hypot((ra - cur.ra) * Math.cos((dec * Math.PI) / 180), dec - cur.dec);
    // zoom out, travel, zoom in — the "fly" feel of an Earth browser
    const outFov = Math.min(180, Math.max(cur.fov, fov || cur.fov, sep * 1.3));
    const travel = () => aladin.animateToRaDec(ra, dec, duration * 0.55, () => {
      if (fov) aladin.zoomToFoV(fov, duration * 0.45, resolve);
      else resolve();
    });
    if (outFov > cur.fov * 1.15 && sep > cur.fov * 0.6) aladin.zoomToFoV(outFov, duration * 0.3, travel);
    else travel();
  });
}

export function zoomBy(f) {
  const v = view();
  aladin.zoomToFoV(Math.min(200, Math.max(1e-5, v.fov * f)), 0.35);
}

export function setBase(layer) {
  const url = layer.url || layer.hips;
  const survey = A.imageHiPS(abs(url), { name: layer.name, imgFormat: layer.format, maxOrder: layer.maxOrder });
  aladin.setBaseImageLayer(survey);
}

export function setOverlay(layer, opacity = 1) {
  const name = `ov-${layer.id}`;
  const survey = A.imageHiPS(abs(layer.url || layer.hips), { name: layer.name, opacity });
  aladin.setOverlayImageLayer(survey, name);
  overlayLayers.set(layer.id, name);
}
export function setOverlayOpacity(id, opacity) {
  const name = overlayLayers.get(id);
  const l = name && aladin.getOverlayImageLayer(name);
  if (l) l.setOpacity(opacity);
}
export function removeOverlay(id) {
  const name = overlayLayers.get(id);
  if (name) { aladin.removeImageLayer(name); overlayLayers.delete(id); }
}

// A pointed image (JPEG/PNG/blob URL) with a WCS in FITS convention.
export function addWcsImage(name, url, wcs, opacity = 1) {
  return new Promise((resolve, reject) => {
    const img = A.image(url, {
      name, wcs, imgFormat: 'png', opacity,
      successCallback: () => resolve(img), errorCallback: (e) => reject(e),
    });
    aladin.setOverlayImageLayer(img, name);
  });
}
export function removeLayerByName(name) { try { aladin.removeImageLayer(name); } catch { /* gone */ } }
export function layerByName(name) { return aladin.getOverlayImageLayer(name); }

export function world2pix(ra, dec) { return aladin.world2pix(ra, dec); }
export function pix2world(x, y) { return aladin.pix2world(x, y); }
export function setGrid(on) { if (on) aladin.showCooGrid(); else aladin.hideCooGrid(); }
export function screenshot() { return aladin.getViewDataURL({ format: 'image/png' }); }
