"""Build the telescope-image registry (web/data/images.json).

The registry is the master list of every pointed telescope image the map knows how to
place on the sky.  Each record carries a full astrometric solution (WCS) so the viewer
and the HiPS pipeline can reproject the pixels onto the celestial sphere.

Primary source: the WorldWide Telescope core catalogs (MIT licensed metadata,
https://github.com/WorldWideTelescope/wwt-core-catalogs).  WWT has astrometrically
registered thousands of public outreach images from ESA/Hubble, ESA/Webb, NASA,
Chandra, Spitzer, ESO, NOIRLab and others, and serves each one as a TAN-projection
tile pyramid.  Image pixels remain under their publishers' licences (see `credits`).

Extra sources (pipeline/sources/*.yaml) can add images that WWT does not have yet,
e.g. new Roman releases, using AVM-tagged JPEGs, FITS files, or a manual solution.

WWT tiled "study" geometry (see wwt_data_formats.ImageSet.set_position_from_wcs):
    N      = 256 * 2**TileLevels              virtual canvas size (pixels, square)
    s      = BaseDegreesPerTile / N           pixel scale (deg/pixel) at the deepest level
    ref_x  = N/2 - OffsetX / s                canvas pixel (top-down) where CenterX/CenterY lands
    ref_y  = N/2 + OffsetY / s
    CD     = s * [[-cos r, -sin r], [sin r, -cos r]]   (r = Rotation, JPEG-like/top-down parity)
"""
from __future__ import annotations

import json
import math
import re
import xml.etree.ElementTree as ET
from pathlib import Path

import yaml

MISSIONS = [
    # (mission key, label, test function on (name, credits, credits_url, url))
    ("roman", "Roman", lambda n, c, cu, u: any(k in (n + " " + c + " " + cu).lower() for k in
        ("roman space telescope", "nancy grace roman", "/roman/", "roman wfi"))),
    ("webb", "Webb", lambda n, c, cu, u: ("(hubble" not in n.lower()) and (
        "esawebb.org" in cu or "webbtelescope.org" in cu or "webb" in n.lower() or "jwst" in (n + c).lower()
        or ("csa" in c.lower() and "esa" in c.lower()))),
    ("chandra", "Chandra", lambda n, c, cu, u: "chandra" in (u + cu).lower()),
    ("spitzer", "Spitzer", lambda n, c, cu, u: "spitzer" in (u + cu).lower()),
    ("other", "Other", lambda n, c, cu, u: "nrao" in (u + cu).lower() or "sofia" in (u + cu).lower()),
    ("hubble", "Hubble", lambda n, c, cu, u: "esahubble.org" in cu or "hubblesite.org" in cu or "hubble" in (n + c).lower()
        or "/hst" in u.lower()),
    ("chandra", "Chandra", lambda n, c, cu, u: "chandra" in (cu + c).lower() or "cxc" in c.lower()),
    ("spitzer", "Spitzer", lambda n, c, cu, u: "spitzer" in (cu + c).lower()),
    ("eso", "ESO", lambda n, c, cu, u: "eso.org" in cu or c.startswith("ESO")),
    ("noirlab", "NOIRLab", lambda n, c, cu, u: any(k in cu for k in ("noirlab", "noao", "gemini"))),
    ("wise", "WISE", lambda n, c, cu, u: "wise" in cu),
    ("rubin", "Rubin", lambda n, c, cu, u: "rubin" in (u + cu).lower()),
]


def classify(name, credits, credits_url, url):
    for key, label, fn in MISSIONS:
        try:
            if fn(name, credits, credits_url, url):
                return key
        except Exception:
            pass
    return "other"


def slug_from(credits_url: str, name: str, used: set) -> str:
    m = re.search(r"/images/([A-Za-z0-9_-]+)/?$", credits_url or "")
    base = m.group(1) if m else (re.sub(r"[^A-Za-z0-9]+", "-", name.lower()).strip("-")[:48] or "image")
    s = base.lower()
    i = 2
    while s in used:
        s = f"{base.lower()}-{i}"
        i += 1
    used.add(s)
    return s


def load_places(places_dir: Path) -> dict:
    by_url = {}
    for f in sorted(places_dir.glob("sky_*.yml")):
        for doc in yaml.safe_load_all(f.read_text(encoding="utf-8")):
            if not doc:
                continue
            u = doc.get("foreground_image_set_url") or doc.get("background_image_set_url") or doc.get("image_set_url")
            if u and u not in by_url:
                by_url[u] = doc
    return by_url


def wcs_for_tiled(rec: dict, level: int | None = None) -> dict:
    """FITS-style WCS (top-down pixel convention) for a WWT tiled study at `level`.

    The returned header describes the full 256*2**level square canvas.  Pixel row 1 is
    the TOP row (JPEG-like); Aladin Lite and reproject's AVM reader use the same
    convention for PNG/JPEG data.
    """
    L = rec["wwt"]["levels"] if level is None else level
    full_N = 256 * 2 ** rec["wwt"]["levels"]
    N = 256 * 2 ** L
    s_full = rec["wwt"]["bdpt"] / full_N
    f = full_N / N
    s = s_full * f
    ref_x = (full_N / 2 - rec["wwt"]["offx"] / s_full) / f
    ref_y = (full_N / 2 + rec["wwt"]["offy"] / s_full) / f
    r = math.radians(rec["wwt"]["rot"])
    return {
        "NAXIS": 2, "NAXIS1": N, "NAXIS2": N,
        "CTYPE1": "RA---TAN", "CTYPE2": "DEC--TAN",
        "CRVAL1": rec["wwt"]["cx"], "CRVAL2": rec["wwt"]["cy"],
        "CRPIX1": ref_x + 0.5, "CRPIX2": ref_y + 0.5,
        "CD1_1": -s * math.cos(r), "CD1_2": -s * math.sin(r),
        "CD2_1": s * math.sin(r), "CD2_2": -s * math.cos(r),
        "CUNIT1": "deg", "CUNIT2": "deg", "RADESYS": "ICRS", "EQUINOX": 2000.0,
    }


def build(wwt_dir: Path, out: Path, extra_dir: Path | None = None) -> dict:
    places = load_places(wwt_dir / "places")
    tree = ET.parse(wwt_dir / "imagesets" / "sky__visible.xml")
    used: set = set()
    recs = []
    for el in tree.getroot().iter("ImageSet"):
        a = el.attrib
        proj = a.get("Projection")
        levels = int(a.get("TileLevels", "0"))
        if not ((proj == "Tan" and levels > 0) or proj == "SkyImage"):
            continue
        url = a["Url"].replace("http://", "https://")
        if "virtualearth.net" in url:
            # ~300 early studies were hosted on the retired Bing tile servers; their tiles
            # no longer resolve, so they cannot be shown or stitched.
            continue
        name = a.get("Name", "").strip()
        credits = (el.findtext("Credits") or "").strip()
        curl = (el.findtext("CreditsUrl") or "").strip()
        thumb = (el.findtext("ThumbnailUrl") or "").replace("http://", "https://")
        place = places.get(a["Url"]) or places.get(url) or {}
        desc = place.get("description") or el.findtext("Description") or ""
        desc = re.sub(r"\s*\[Image description:.*?\]\s*", " ", desc, flags=re.S).strip()
        bdpt = float(a["BaseDegreesPerTile"])
        if proj == "Tan":
            scale = bdpt / (256 * 2 ** levels)
        else:
            scale = bdpt
        zoom = place.get("zoom_level")
        height_deg = (zoom / (6 * 1.7)) if zoom else None
        ra = place.get("ra_hr", None)
        rec = {
            "id": slug_from(curl, name, used),
            "name": name,
            "mission": classify(name, credits, curl, url),
            "ra": round(ra * 15 if ra is not None else float(a["CenterX"]), 6),
            "dec": round(place.get("dec_deg", float(a["CenterY"])), 6),
            "fov": round(height_deg, 5) if height_deg else None,
            "scale": scale * 3600,  # arcsec / pixel at full resolution
            "con": place.get("constellation", ""),
            "credits": credits, "creditsUrl": curl, "thumb": thumb,
            "desc": desc[:600],
            "wwt": {
                "proj": "tan" if proj == "Tan" else "sky",
                "url": url, "ext": a.get("FileType", ".png"), "levels": levels, "bdpt": bdpt,
                "rot": float(a.get("Rotation", 0)), "offx": float(a.get("OffsetX", 0)),
                "offy": float(a.get("OffsetY", 0)), "cx": float(a["CenterX"]), "cy": float(a["CenterY"]),
                "bottomsUp": a.get("BottomsUp") == "True",
            },
        }
        recs.append(rec)

    # Extra, hand-curated sources (Roman releases, AVM images, etc.)
    if extra_dir and extra_dir.exists():
        for f in sorted(extra_dir.glob("*.yaml")):
            doc = yaml.safe_load(f.read_text()) or {}
            for item in doc.get("images", []):
                item.setdefault("id", slug_from(item.get("creditsUrl", ""), item["name"], used))
                recs.append(item)

    counts = {}
    for r in recs:
        counts[r["mission"]] = counts.get(r["mission"], 0) + 1
    payload = {
        "version": 1,
        "source": "WorldWide Telescope core catalogs + pipeline/sources",
        "counts": counts,
        "images": recs,
    }
    out.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False))
    return counts


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--wwt", type=Path, required=True, help="wwt-core-catalogs checkout")
    ap.add_argument("--extra", type=Path, default=Path("pipeline/sources"))
    ap.add_argument("--out", type=Path, default=Path("web/data/images.json"))
    a = ap.parse_args(argv)
    print(build(a.wwt, a.out, a.extra))


if __name__ == "__main__":
    main()
