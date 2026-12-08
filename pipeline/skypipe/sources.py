"""Load telescope images together with their astrometric solution.

Every loader returns an `Ingestable`: an RGB(A) uint8 array whose row 0 is the BOTTOM of
the image (FITS order) and an astropy WCS in the same convention.  That is exactly what
`reproject` needs, so the HiPS builder never has to care where a picture came from.

Supported inputs
----------------
* ``wwt``     a registry record (web/data/images.json) -> download and assemble its WWT
              TAN tile pyramid at a chosen level.
* ``avm``     a JPEG/PNG/TIFF carrying AVM (Astronomy Visualization Metadata) tags, which
              ESA/Hubble, ESA/Webb, STScI and NOIRLab embed in their releases.
* ``fits``    a FITS file with a celestial WCS (e.g. a MAST drizzled product).
* ``manual``  any picture + centre / pixel scale / rotation (for releases that ship without
              metadata, e.g. a day-one press image).  Flagged as approximate.
"""
from __future__ import annotations

import io
import math
import time
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import requests
from astropy.io import fits
from astropy.wcs import WCS
from PIL import Image

from .registry import wcs_for_tiled

Image.MAX_IMAGE_PIXELS = None
UA = {"User-Agent": "starmap-pipeline/1.0 (+https://github.com/; sky atlas builder)"}


@dataclass
class Ingestable:
    id: str
    rgba: np.ndarray          # (H, W, 4) uint8, row 0 = bottom
    wcs: WCS                  # FITS convention matching rgba
    meta: dict = field(default_factory=dict)

    @property
    def pixel_scale_arcsec(self) -> float:
        return float(np.sqrt(abs(np.linalg.det(self.wcs.pixel_scale_matrix))) * 3600)


def topdown_to_fits(header: dict) -> dict:
    """Convert a top-down (row 1 = top) TAN header into FITS bottom-up convention."""
    h = dict(header)
    n2 = h["NAXIS2"]
    h["CRPIX2"] = n2 + 1 - h["CRPIX2"]
    h["CD1_2"] = -h.get("CD1_2", 0.0)
    h["CD2_2"] = -h.get("CD2_2", 0.0)
    return h


def _get(url: str, session: requests.Session, tries: int = 4) -> bytes | None:
    for i in range(tries):
        try:
            r = session.get(url, timeout=60, headers=UA)
            if r.status_code == 404:
                return None
            r.raise_for_status()
            return r.content
        except requests.RequestException:
            if i == tries - 1:
                raise
            time.sleep(2 * (i + 1))
    return None


def quadkey(level: int, x: int, y: int) -> str:
    """Bing-style quadtree key used by older WWT studies ({Q} in the URL template)."""
    return "".join(str(((x >> (i - 1)) & 1) + 2 * ((y >> (i - 1)) & 1)) for i in range(level, 0, -1))


def tile_url(template: str, level: int, x: int, y: int) -> str:
    import re as _re
    u = template.replace("{1}", str(level)).replace("{2}", str(x)).replace("{3}", str(y))
    u = u.replace("{Q}", quadkey(level, x, y))
    return _re.sub(r"\{S:(\d)\}", lambda m: m[1], u)


def load_wwt(rec: dict, max_px: int = 8192, level: int | None = None, cache: Path | None = None) -> Ingestable:
    """Assemble a WWT TAN pyramid at the deepest level whose canvas fits in max_px."""
    w = rec["wwt"]
    session = requests.Session()
    if w["proj"] == "sky":
        data = _get(w["url"], session)
        img = Image.open(io.BytesIO(data)).convert("RGBA")
        W, H = img.size
        s = w["bdpt"]
        r = math.radians(w["rot"])
        parity = -1 if w["bottomsUp"] else 1
        c, sn = -math.cos(parity * r), -math.sin(parity * r)
        hdr = {"NAXIS": 2, "NAXIS1": W, "NAXIS2": H, "CTYPE1": "RA---TAN", "CTYPE2": "DEC--TAN",
               "CRVAL1": w["cx"], "CRVAL2": w["cy"], "CRPIX1": w["offx"] + 0.5, "CRPIX2": H - w["offy"] + 0.5,
               "CD1_1": c * s * parity, "CD1_2": sn * s * parity, "CD2_1": -sn * s, "CD2_2": c * s}
        arr = np.flipud(np.asarray(img))
        return Ingestable(rec["id"], arr, WCS(hdr), {"source": "wwt-sky", "approximate": False})

    levels = w["levels"]
    if level is None:
        level = levels
        while level > 0 and 256 * 2 ** level > max_px * 1.5:
            level -= 1
    n = 2 ** level
    N = 256 * n
    canvas = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    got = 0
    ext = w["ext"]
    def fetch(xy):
        x, y = xy
        url = tile_url(w["url"], level, x, y)
        cpath = cache / rec["id"] / f"L{level}X{x}Y{y}{ext}" if cache else None
        if cpath and cpath.exists():
            return xy, cpath.read_bytes()
        try:
            data = _get(url, session)
        except requests.RequestException:
            data = None
        if data and cpath:
            cpath.parent.mkdir(parents=True, exist_ok=True)
            cpath.write_bytes(data)
        return xy, data

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(12) as ex:
        for (x, y), data in ex.map(fetch, [(x, y) for y in range(n) for x in range(n)]):
            if not data:
                continue
            try:
                tile = Image.open(io.BytesIO(data)).convert("RGBA")
            except Exception:  # noqa: BLE001  (a corrupt tile should not sink the image)
                continue
            canvas.paste(tile, (x * 256, y * 256))
            got += 1
    if not got:
        raise RuntimeError(f"no tiles for {rec['id']}")
    arr = np.asarray(canvas)
    # crop to the populated bounding box to keep reprojection cheap
    alpha = arr[..., 3]
    if ext == ".jpg":
        alpha = (arr[..., :3].max(axis=2) > 0).astype(np.uint8) * 255
        arr = arr.copy()
        arr[..., 3] = alpha
    ys, xs = np.nonzero(alpha)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    hdr = wcs_for_tiled(rec, level)
    hdr["CRPIX1"] -= x0
    hdr["CRPIX2"] -= y0
    hdr["NAXIS1"], hdr["NAXIS2"] = int(x1 - x0), int(y1 - y0)
    crop = arr[y0:y1, x0:x1]
    hdr = topdown_to_fits(hdr)
    return Ingestable(rec["id"], np.flipud(crop).copy(), WCS(hdr),
                      {"source": "wwt", "level": level, "tiles": got, "approximate": False})


def load_avm(path_or_url: str, id: str, max_px: int = 12000) -> Ingestable:
    """Read an AVM-tagged image (needs `pyavm`)."""
    from pyavm import AVM
    if str(path_or_url).startswith("http"):
        data = _get(path_or_url, requests.Session())
        tmp = Path("/tmp") / f"avm_{id}{Path(path_or_url).suffix or '.jpg'}"
        tmp.write_bytes(data)
        path = tmp
    else:
        path = Path(path_or_url)
    avm = AVM.from_image(str(path))
    img = Image.open(path).convert("RGBA")
    wcs = avm.to_wcs(target_image=str(path))
    scale = 1.0
    if max(img.size) > max_px:
        scale = max_px / max(img.size)
        img = img.resize((int(img.width * scale), int(img.height * scale)), Image.LANCZOS)
        hdr = wcs.to_header()
        hdr["CRPIX1"] = (hdr["CRPIX1"] - 0.5) * scale + 0.5
        hdr["CRPIX2"] = (hdr["CRPIX2"] - 0.5) * scale + 0.5
        wcs = WCS(hdr)
        wcs.wcs.cd = wcs.pixel_scale_matrix / scale if not wcs.wcs.has_cd() else wcs.wcs.cd / scale
    arr = np.flipud(np.asarray(img)).copy()
    return Ingestable(id, arr, wcs, {"source": "avm", "approximate": False, "downscale": scale})


def load_fits(path: str, id: str, rgb: list[str] | None = None) -> Ingestable:
    """Single FITS (grey, asinh-stretched) or three FITS files as R,G,B on a shared WCS."""
    files = rgb or [path]
    chans = []
    wcs = None
    for f in files:
        with fits.open(f) as hl:
            hdu = next(h for h in hl if h.data is not None and h.data.ndim >= 2)
            d = np.nan_to_num(hdu.data.astype("f4"))
            wcs = wcs or WCS(hdu.header).celestial
            lo, hi = np.percentile(d, [0.5, 99.7])
            d = np.arcsinh((d - lo) / max(hi - lo, 1e-9) * 10) / np.arcsinh(10)
            chans.append((np.clip(d, 0, 1) * 255).astype(np.uint8))
    if len(chans) == 1:
        chans = chans * 3
    a = np.where(chans[0] + chans[1] + chans[2] > 0, 255, 0).astype(np.uint8)
    arr = np.dstack(chans + [a])
    return Ingestable(id, arr, wcs, {"source": "fits", "approximate": False})


def load_manual(path_or_url: str, id: str, ra: float, dec: float, width_deg: float,
                rotation_deg: float = 0.0, max_px: int = 8192) -> Ingestable:
    """Place a picture by centre + angular width + position angle (north through east)."""
    if str(path_or_url).startswith("http"):
        data = _get(path_or_url, requests.Session())
        img = Image.open(io.BytesIO(data))
    else:
        img = Image.open(path_or_url)
    img = img.convert("RGBA")
    if max(img.size) > max_px:
        f = max_px / max(img.size)
        img = img.resize((int(img.width * f), int(img.height * f)), Image.LANCZOS)
    W, H = img.size
    s = width_deg / W
    r = math.radians(rotation_deg)
    hdr = {"NAXIS": 2, "NAXIS1": W, "NAXIS2": H, "CTYPE1": "RA---TAN", "CTYPE2": "DEC--TAN",
           "CRVAL1": ra, "CRVAL2": dec, "CRPIX1": W / 2 + 0.5, "CRPIX2": H / 2 + 0.5,
           "CD1_1": -s * math.cos(r), "CD1_2": s * math.sin(r),
           "CD2_1": s * math.sin(r), "CD2_2": s * math.cos(r)}
    arr = np.flipud(np.asarray(img)).copy()
    return Ingestable(id, arr, WCS(hdr), {"source": "manual", "approximate": True})
