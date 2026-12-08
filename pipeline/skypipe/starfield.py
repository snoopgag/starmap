"""Render a catalogue-driven all-sky HiPS ("Catalog sky").

This is the map's always-available base layer: every star is drawn from its measured
position, brightness and colour (HYG = Hipparcos + Yale BSC + Gliese), on top of a soft
analytic Milky Way glow (disc, bulge, Great Rift, Magellanic Clouds).  It needs no external imagery, so
it works offline and inside sandboxed hosts, and it gives real telescope layers a precise
reference to sit on.

    python -m skypipe.starfield --hyg hygdata_v41.csv --out web/hips/catalog-sky --max-order 3
"""
from __future__ import annotations

import csv
import gzip
import json
import math
from pathlib import Path

import numpy as np
from astropy.wcs import WCS
from astropy_healpix import HEALPix
from astropy import units as u
from astropy.coordinates import SkyCoord, ICRS
from PIL import Image
from reproject.hips._utils import tile_header

from .hips import TILE, tile_path, write_properties, write_moc


def bv_to_rgb(bv: np.ndarray) -> np.ndarray:
    """B-V colour index -> linear RGB (Ballesteros 2012 temperature + Planck-ish fit)."""
    bv = np.clip(bv, -0.4, 2.0)
    t = 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62))
    t = t / 100.0
    r = np.where(t <= 66, 255, 329.698727446 * np.power(np.maximum(t - 60, 1e-3), -0.1332047592))
    g = np.where(t <= 66, 99.4708025861 * np.log(t) - 161.1195681661,
                 288.1221695283 * np.power(np.maximum(t - 60, 1e-3), -0.0755148492))
    b = np.where(t >= 66, 255, np.where(t <= 19, 0, 138.5177312231 * np.log(np.maximum(t - 10, 1e-3)) - 305.0447927307))
    rgb = np.stack([r, g, b], 1)
    rgb = np.clip(rgb, 0, 255) / 255.0
    # keep colours gentle, like a real photograph
    return 0.55 * rgb + 0.45


def load_stars(hyg: Path):
    opener = gzip.open if hyg.suffix == ".gz" else open
    ra, dec, mag, ci = [], [], [], []
    with opener(hyg, "rt", encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            if r["proper"] == "Sol":
                continue
            try:
                ra.append(float(r["ra"]) * 15)
                dec.append(float(r["dec"]))
                mag.append(float(r["mag"]))
                ci.append(float(r["ci"]) if r["ci"] else 0.6)
            except ValueError:
                pass
    return np.array(ra), np.array(dec), np.array(mag), np.array(ci)


def milky_way_glow(ra: np.ndarray, dec: np.ndarray) -> np.ndarray:
    """Smooth analytic model of the Milky Way's diffuse light in galactic coordinates.

    A disc whose thickness and brightness peak toward the Galactic Centre, a bulge, the
    Great Rift dust lane (l = 10..60 deg) and the two Magellanic Clouds.  It is only a
    soft backdrop; every point of light on top of it is a catalogued star.
    """
    c = SkyCoord(ra * u.deg, dec * u.deg).galactic
    l = ((c.l.deg + 180) % 360) - 180
    b = c.b.deg
    width = 4.5 + 3.0 * np.cos(np.radians(l / 2)) ** 2
    disc = np.exp(-(b / width) ** 2) * (0.35 + 0.65 * np.exp(-(l / 70) ** 2))
    bulge = 0.55 * np.exp(-((l / 14) ** 2 + (b / 9) ** 2))
    rift = 1 - 0.55 * np.exp(-((l - 32) / 24) ** 2) * np.exp(-((b - 1.5) / 2.2) ** 2)
    glow = (disc + bulge) * rift
    for (lr, db, sz, amp) in ((280.47, -32.89, 4.5, 0.45), (302.8, -44.3, 2.2, 0.30)):  # LMC, SMC
        dl = ((c.l.deg - lr + 180) % 360 - 180) * np.cos(np.radians(db))
        glow += amp * np.exp(-((dl / sz) ** 2 + ((b - db) / (sz * 0.8)) ** 2))
    # seamless mottling: sum of sinusoids over the 3-D unit vector (no tile seams)
    x, y, z = c.cartesian.x.value, c.cartesian.y.value, c.cartesian.z.value
    tex = np.zeros_like(x)
    for k, (fx, fy, fz, ph) in enumerate(((7, 11, 5, 0.3), (17, 13, 23, 1.7), (37, 29, 31, 2.9), (71, 59, 67, 4.1))):
        tex += np.sin(fx * x + fy * y + ph) * np.sin(fy * y + fz * z + 2 * ph) * np.sin(fz * z + fx * x + 3 * ph) / (k + 1.2)
    glow = glow * np.clip(0.72 + 0.55 * tex, 0.25, 1.35)
    return np.clip(glow, 0, 1.3), np.exp(-((l / 25) ** 2 + (b / 12) ** 2))


def render(hyg: Path, out: Path, max_order: int = 3, log=print):
    out.mkdir(parents=True, exist_ok=True)
    ra, dec, mag, ci = load_stars(hyg)
    cols = bv_to_rgb(ci)
    frame = ICRS()
    sc = SkyCoord(ra * u.deg, dec * u.deg)
    for order in range(0, max_order + 1):
        hp = HEALPix(nside=2 ** order, order="nested", frame=frame)
        npx = hp.npix
        # assign each star to its tile (plus neighbours later via margin)
        tile_of = hp.skycoord_to_healpix(sc)
        res_arcsec = 412.258 / 2 ** order
        sigma = 0.75  # px
        m_lim = 6.0 + 1.6 * order  # fainter stars appear as you zoom
        gy, gx = np.mgrid[0:TILE, 0:TILE]
        for n in range(npx):
            hdr = tile_header(level=order, index=n, frame=frame, tile_dims=TILE)
            if isinstance(hdr, tuple):
                hdr = hdr[0]
            tw = WCS(hdr)
            # Milky Way glow
            wra, wdec = tw.pixel_to_world_values(gx, gy)
            good = np.isfinite(wra)
            glow = np.zeros(wra.shape, "f4")
            # evaluate on a 64x64 grid and upsample: the glow is smooth
            sub = (slice(None, None, 8), slice(None, None, 8))
            g, warm = milky_way_glow(np.nan_to_num(wra[sub]), np.nan_to_num(wdec[sub]))
            up = lambda a: np.where(good, np.asarray(Image.fromarray(a.astype("f4"), "F").resize((TILE, TILE), Image.BILINEAR)), 0)[::-1]
            glow, warm = up(g), up(warm)
            base = np.zeros((TILE, TILE, 3), "f4")
            base[..., 0] = 0.010 + glow * (0.105 + 0.05 * warm)
            base[..., 1] = 0.012 + glow * (0.100 + 0.02 * warm)
            base[..., 2] = 0.022 + glow * (0.120 - 0.03 * warm)
            # stars: those in this tile and its neighbours (halos cross edges)
            neigh = np.nan_to_num(hp.neighbours(n).ravel(), nan=-1).astype(int)
            sel = np.isin(tile_of, np.concatenate([[n], neigh[neigh >= 0]])) & (mag < m_lim)
            if sel.any():
                x, y = tw.world_to_pixel_values(ra[sel], dec[sel])
                y = TILE - 1 - y  # FITS -> image rows
                m = mag[sel]
                c = cols[sel]
                inside = (x > -40) & (x < TILE + 40) & (y > -40) & (y < TILE + 40)
                for xi, yi, mi, ci_ in zip(x[inside], y[inside], m[inside], c[inside]):
                    flux = 10 ** (-0.4 * (mi - m_lim + 1.0))
                    sb = min(max((m_lim - mi) / (m_lim + 1.5), 0.0), 1.0)  # 0 faint .. 1 brightest
                    sig = sigma + 2.4 * sb ** 2.2
                    hw = 3 + 16 * sb ** 1.5
                    amp_halo = 0.30 * sb ** 3
                    r = int(min(48, 3 * sig + (2.5 * hw if amp_halo > 0.01 else 0)))
                    x0, x1 = max(0, int(xi) - r), min(TILE, int(xi) + r + 1)
                    y0, y1 = max(0, int(yi) - r), min(TILE, int(yi) + r + 1)
                    if x0 >= x1 or y0 >= y1:
                        continue
                    dx = gx[y0:y1, x0:x1] - xi
                    dy = gy[y0:y1, x0:x1] - yi
                    d2 = dx * dx + dy * dy
                    core = np.exp(-d2 / (2 * sig ** 2)) * min(0.12 + flux, 1.6)
                    halo = amp_halo * np.exp(-np.sqrt(d2) / hw) * np.clip(1 - np.sqrt(d2) / (r + 1), 0, 1)
                    v = (core + halo)[..., None] * ci_[None, None, :]
                    base[y0:y1, x0:x1] += v
            img = np.clip(1 - np.exp(-base * 1.9), 0, 1)
            arr = (np.power(img, 0.85) * 255).astype(np.uint8)
            p = tile_path(out, order, n, "jpg")
            p.parent.mkdir(parents=True, exist_ok=True)
            Image.fromarray(arr, "RGB").save(p, quality=86)
        log(f"order {order}: {npx} tiles")
    # Allsky preview (order 3 strip of 64px thumbnails) speeds up the first frame in Aladin
    _allsky(out, min(3, max_order))
    write_properties(out, title="Catalog sky (HYG stars + Milky Way)",
                     description="Stars rendered from the HYG catalogue (Hipparcos, Yale BSC, Gliese) "
                                 "with an analytic Milky Way glow model.",
                     max_order=max_order, fmt="jpeg", credits="HYG database (CC BY-SA 4.0)",
                     creator_did="ivo://starmap/P/catalog-sky")
    write_moc(out, "jpg")


def _allsky(root: Path, order: int, thumb: int = 64):
    n = 12 * 4 ** order
    cols = int(math.sqrt(n))  # HiPS 1.0 §4.3.2: floor(sqrt(npix)) tiles per row
    rows = int(math.ceil(n / cols))
    sheet = Image.new("RGB", (cols * thumb, rows * thumb))
    for i in range(n):
        p = tile_path(root, order, i, "jpg")
        if p.exists():
            sheet.paste(Image.open(p).resize((thumb, thumb), Image.LANCZOS), ((i % cols) * thumb, (i // cols) * thumb))
    sheet.save(root / f"Norder{order}" / "Allsky.jpg", quality=85)


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--hyg", type=Path, required=True)
    ap.add_argument("--out", type=Path, default=Path("web/hips/catalog-sky"))
    ap.add_argument("--max-order", type=int, default=3)
    a = ap.parse_args(argv)
    render(a.hyg, a.out, a.max_order)


if __name__ == "__main__":
    main()
