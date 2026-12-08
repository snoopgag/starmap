"""Blind astrometric solving with nova.astrometry.net.

Press images released without metadata (like Roman's first-light pictures) start with an
approximate placement.  Solving the star field gives an exact WCS: astrometry.net matches
quads of stars in the picture against the Tycho-2/Gaia index and returns a TAN solution.

Needs an API key (free account at https://nova.astrometry.net) in ASTROMETRY_API_KEY.
Images are uploaded as private (publicly_visible = n).

Pixel convention: for JPEG/PNG uploads astrometry.net counts rows from the TOP of the
picture.  We upload the picture the right way up and convert the returned header to the
bottom-up convention our `Ingestable` uses, then verify the parity (press images are
north-up/east-left, i.e. det(CD) < 0 in FITS orientation) and that the solution lands near
the expected position before accepting it.
"""
from __future__ import annotations

import io
import json
import math
import os
import time

import numpy as np
import requests
from astropy.io import fits
from astropy.wcs import WCS
from PIL import Image

API = "https://nova.astrometry.net/api"


class SolveError(RuntimeError):
    pass


def _post(session: requests.Session, path: str, payload: dict, files=None) -> dict:
    data = {"request-json": json.dumps(payload)}
    r = session.post(f"{API}/{path}", data=data, files=files, timeout=120)
    r.raise_for_status()
    out = r.json()
    if out.get("status") == "error":
        raise SolveError(out.get("errormessage", "astrometry.net error"))
    return out


def solve_rgba(rgba_bottom_up: np.ndarray, *, ra: float, dec: float, width_deg: float,
               api_key: str | None = None, timeout_s: int = 900, log=print) -> WCS:
    """Solve an (H, W, 4) bottom-up array; return a WCS in the same bottom-up convention."""
    api_key = api_key or os.environ.get("ASTROMETRY_API_KEY")
    if not api_key:
        raise SolveError("ASTROMETRY_API_KEY not set")
    H, W = rgba_bottom_up.shape[:2]
    img = Image.fromarray(np.flipud(rgba_bottom_up)[..., :3])
    # Astrometry.net works best on ~2000 px uploads; it scales the solution back for us.
    f = min(1.0, 2400 / max(W, H))
    if f < 1:
        img = img.resize((round(W * f), round(H * f)), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=92)

    s = requests.Session()
    s.headers["User-Agent"] = "starmap-pipeline/1.0"
    session = _post(s, "login", {"apikey": api_key})["session"]
    sub = _post(s, "upload", {
        "session": session, "publicly_visible": "n", "allow_commercial_use": "n",
        "allow_modifications": "n", "scale_units": "degwidth",
        "scale_lower": width_deg * 0.6, "scale_upper": width_deg * 1.6,
        "center_ra": ra, "center_dec": dec, "radius": max(1.0, width_deg * 2),
        "tweak_order": 0, "crpix_center": True,
    }, files={"file": ("image.jpg", buf.getvalue(), "image/jpeg")})["subid"]
    log(f"  astrometry.net submission {sub}")

    t0 = time.time()
    job = None
    while time.time() - t0 < timeout_s:
        time.sleep(10)
        info = s.get(f"{API}/submissions/{sub}", timeout=60).json()
        jobs = [j for j in info.get("jobs", []) if j]
        if jobs:
            job = jobs[0]
            st = s.get(f"{API}/jobs/{job}", timeout=60).json().get("status")
            if st == "success":
                break
            if st == "failure":
                raise SolveError(f"astrometry.net could not solve (job {job})")
    else:
        raise SolveError("astrometry.net timed out")

    r = s.get(f"https://nova.astrometry.net/wcs_file/{job}", timeout=120)
    r.raise_for_status()
    hdr = fits.Header.fromstring(r.content.decode("latin-1"))
    w_up = WCS(hdr)
    # Scale the solution back to the full-size picture, then flip to bottom-up rows.
    cd = w_up.pixel_scale_matrix * f
    crpix1 = (w_up.wcs.crpix[0] - 0.5) / f + 0.5
    crpix2 = (w_up.wcs.crpix[1] - 0.5) / f + 0.5
    def build(flip: bool) -> WCS:
        h = {"NAXIS": 2, "NAXIS1": W, "NAXIS2": H, "CTYPE1": "RA---TAN", "CTYPE2": "DEC--TAN",
             "CRVAL1": float(w_up.wcs.crval[0]), "CRVAL2": float(w_up.wcs.crval[1]),
             "CRPIX1": crpix1, "CRPIX2": (H + 1 - crpix2) if flip else crpix2,
             "CD1_1": cd[0, 0], "CD1_2": -cd[0, 1] if flip else cd[0, 1],
             "CD2_1": cd[1, 0], "CD2_2": -cd[1, 1] if flip else cd[1, 1]}
        return WCS(h)

    wcs = build(True)
    if np.linalg.det(wcs.pixel_scale_matrix) > 0:   # solver used bottom-up rows after all
        wcs = build(False)
    c = wcs.pixel_to_world((W - 1) / 2, (H - 1) / 2)
    sep = math.degrees(math.acos(min(1, math.sin(math.radians(dec)) * math.sin(c.dec.rad)
                                     + math.cos(math.radians(dec)) * math.cos(c.dec.rad)
                                     * math.cos(c.ra.rad - math.radians(ra)))))
    if sep > max(0.5, width_deg):
        raise SolveError(f"solution is {sep:.2f} deg from the expected position; rejected")
    scale = math.sqrt(abs(np.linalg.det(wcs.pixel_scale_matrix))) * 3600
    log(f"  solved: centre {c.ra.deg:.5f} {c.dec.deg:+.5f}, {scale:.3f}\"/px, {sep * 60:.1f}' from estimate")
    return wcs
