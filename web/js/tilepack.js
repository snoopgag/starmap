// Tile packs: serve many small static files (HiPS tiles, star chunks) out of a few large
// "pack" files. Some hosts cap the number of files a site may have; a pack build
// (pipeline: python -m skypipe.pack) folds thousands of tiles into a handful of .bin files
// plus an index. When packs/index.json is present, requests for packed paths are answered
// from the packs (fetch and <img>), and everything else goes to the network as usual.
//
// index.json: { "files": ["p000.bin", ...], "prefixes": ["hips/dss2-color/Norder", ...],
//               "entries": { "<path relative to the site>": [fileIndex, offset, length] } }

const TYPES = { txt: 'text/plain', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', bin: 'application/octet-stream', fits: 'application/fits' };
const nativeFetch = window.fetch.bind(window);
let index = null;
let packDir = '';
const packs = new Map();
const siteBase = new URL('.', document.baseURI).href;

function keyFor(u) {
  let href;
  try { href = new URL(typeof u === 'string' ? u : u?.url ?? String(u), document.baseURI).href; } catch { return null; }
  if (!href.startsWith(siteBase)) return null;
  return decodeURIComponent(href.slice(siteBase.length).split(/[?#]/)[0]);
}
function loadPack(i) {
  if (!packs.has(i)) {
    packs.set(i, nativeFetch(packDir + index.files[i]).then((r) => {
      if (!r.ok) throw new Error(`pack ${index.files[i]}: HTTP ${r.status}`);
      if (index.encoding !== 'base64') return r.blob();
      return r.text().then((t) => {
        const bin = atob(t.trim());
        const u8 = new Uint8Array(bin.length);
        for (let k = 0; k < bin.length; k++) u8[k] = bin.charCodeAt(k);
        return new Blob([u8]);
      });
    }).catch((e) => { packs.delete(i); throw e; }));
  }
  return packs.get(i);
}
async function blobFor(key) {
  const [f, off, len] = index.entries[key];
  const pack = await loadPack(f);
  const ext = key.split('.').pop().toLowerCase();
  return pack.slice(off, off + len, TYPES[ext] || 'application/octet-stream');
}
const packed = (key) => key && index && Object.prototype.hasOwnProperty.call(index.entries, key);
const coveredButMissing = (key) => key && index && !packed(key) && index.prefixes.some((p) => key.startsWith(p));

export async function installTilePacks(url = 'packs/index.json') {
  try {
    const r = await nativeFetch(url, { cache: 'no-cache' });
    if (!r.ok) return false;
    index = await r.json();
  } catch { return false; }
  packDir = new URL('.', new URL(url, document.baseURI)).href;

  window.fetch = function (input, init) {
    const key = keyFor(input);
    if (packed(key)) {
      return blobFor(key).then((b) => new Response(b, { status: 200, headers: { 'Content-Type': b.type } }));
    }
    if (coveredButMissing(key)) return Promise.resolve(new Response('', { status: 404 }));
    return nativeFetch(input, init);
  };

  const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    configurable: true,
    enumerable: desc.enumerable,
    get() { return desc.get.call(this); },
    set(v) {
      const key = keyFor(v);
      if (!packed(key)) return desc.set.call(this, v);
      blobFor(key).then((b) => desc.set.call(this, URL.createObjectURL(b)))
        .catch(() => this.dispatchEvent(new Event('error')));
    },
  });
  return true;
}

export const tilePacksActive = () => !!index;
