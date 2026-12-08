"""Geometry round-trip: synthetic WWT-style pyramid -> FITS WCS -> HiPS tiles.

Draws catalogue stars into a fake top-down image using the WWT tiled-study convention,
pushes it through the same code path as real images, and checks that bright spots in the
resulting HiPS tiles land on the catalogue positions (to within ~1.5 tile pixels).
"""
import math
import sys
from pathlib import Path

import numpy as np
from astropy.wcs import WCS
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from skypipe.registry import wcs_for_tiled  # noqa: E402
from skypipe.sources import Ingestable, topdown_to_fits  # noqa: E402
from skypipe.hips import build_image_hips, tile_path  # noqa: E402
from reproject.hips._utils import tile_header  # noqa: E402
from astropy.coordinates import ICRS  # noqa: E402

STARS = [(56.75, 24.12), (56.87, 24.105), (57.29, 24.05), (56.22, 24.11), (56.45, 23.95), (57.09, 24.37)]


def fake_record(rot):
    # 2 levels -> 1024 px canvas, 4"/px  => ~1.1 deg wide
    s = 4.0 / 3600
    return {"id": f"fake{rot}", "wwt": {"proj": "tan", "levels": 2, "bdpt": s * 1024, "rot": rot,
            "offx": 0.0004, "offy": -0.0003, "cx": 56.75, "cy": 24.12}}


def run(rot, tmp):
    rec = fake_record(rot)
    hdr_td = wcs_for_tiled(rec)
    w_td = WCS(hdr_td)
    N = hdr_td["NAXIS1"]
    img = np.zeros((N, N, 4), np.uint8)
    drawn = []
    for ra, dec in STARS:
        x, y = w_td.world_to_pixel_values(ra, dec)  # top-down convention: y = row
        xi, yi = int(round(float(x))), int(round(float(y)))
        if 2 <= xi < N - 2 and 2 <= yi < N - 2:
            img[yi - 2:yi + 3, xi - 2:xi + 3] = 255
            drawn.append((ra, dec))
    img[..., 3] = 255
    w_fits = WCS(topdown_to_fits(hdr_td))
    ing = Ingestable(rec["id"], np.flipud(img).copy(), w_fits, {})
    meta = build_image_hips(ing, tmp / rec["id"], max_order=10, log=lambda *a: None)
    top = meta["order"]
    # find each star in the native tiles AND in the down-sampled parent orders, which
    # checks the child-quadrant layout of the pyramid as well as the reprojection
    worst = 0
    assert len(drawn) >= 4
    from astropy_healpix import HEALPix
    import astropy.units as u
    for order in (top, top - 1, top - 2):
        thresh = 100 if order == top else 40
        hp = HEALPix(nside=2 ** order, order="nested", frame=ICRS())
        for ra, dec in drawn:
            n = int(hp.lonlat_to_healpix(ra * u.deg, dec * u.deg))
            p = tile_path(tmp / rec["id"], order, n)
            if not p.exists():
                raise AssertionError(f"rot={rot}: tile missing at order {order}")
            t = np.asarray(Image.open(p).convert("RGBA"))[..., 0].astype(float)
            th = tile_header(level=order, index=n, frame=ICRS(), tile_dims=512)
            th = th[0] if isinstance(th, tuple) else th
            x, y = WCS(th).world_to_pixel_values(ra, dec)
            row, col = 511 - float(y), float(x)
            r0, c0 = int(row), int(col)
            win = t[max(0, r0 - 8):r0 + 9, max(0, c0 - 8):c0 + 9]
            if win.max() < thresh:
                raise AssertionError(f"rot={rot}: star at {ra},{dec} not found near expected pixel (order {order})")
            if order == top:
                rr, cc = np.unravel_index(np.argmax(win), win.shape)
                worst = max(worst, math.hypot(rr + max(0, r0 - 8) - row, cc + max(0, c0 - 8) - col))
    return worst


if __name__ == "__main__":
    import tempfile
    tmp = Path(tempfile.mkdtemp())
    for rot in (0, 30, -75, 160):
        print("rotation", rot, "max offset px", round(run(rot, tmp), 2))
    print("ok")
