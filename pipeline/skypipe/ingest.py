"""Stitch telescope images into the Starmap mosaic.

    python -m skypipe.ingest --showcase pipeline/showcase.yaml

For every image listed in the showcase file this:

  1. finds its record in web/data/images.json (built by skypipe.registry),
  2. loads the pixels with their astrometry (WWT tile pyramid, AVM tags, FITS or a manual
     placement that is blind-solved with astrometry.net when ASTROMETRY_API_KEY is set),
  3. reprojects it onto HEALPix tiles  -> work/images/<id>/   (cached between runs),
  4. merges every image pyramid, coarse first and sharpest on top -> web/hips/telescope-mosaic,
  5. writes web/data/mosaic.json (exact footprints, local thumbnails, solve status).

Adding a newer or sharper image later is just another line in the showcase file: it lands
on the same HEALPix tiles and is composited over what is already there.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import sys
import time
import traceback
from pathlib import Path

import numpy as np
import yaml
from PIL import Image

from . import hips
from .sources import Ingestable, load_avm, load_fits, load_manual, load_wwt


def _key(rec: dict, opts: dict) -> str:
    blob = json.dumps({"rec": {k: rec.get(k) for k in ("wwt", "source", "ra", "dec")}, **opts}, sort_keys=True)
    return hashlib.sha1(blob.encode()).hexdigest()[:16]


def load(rec: dict, max_px: int, cache: Path, solve: bool, log=print) -> Ingestable:
    src = rec.get("source")
    if rec.get("wwt"):
        return load_wwt(rec, max_px=max_px, cache=cache / "wwt")
    if not src:
        raise ValueError(f"{rec['id']}: no image source")
    t = src["type"]
    if t == "avm":
        return load_avm(src["url"], rec["id"], max_px=max_px)
    if t == "fits":
        return load_fits(src.get("path"), rec["id"], rgb=src.get("rgb"))
    if t == "manual":
        img = load_manual(src["url"], rec["id"], rec["ra"], rec["dec"], src["width_deg"],
                          src.get("rotation", 0.0), max_px=max_px)
        if src.get("avm_url"):
            try:
                return load_avm(src["avm_url"], rec["id"], max_px=max_px)
            except Exception as e:  # noqa: BLE001
                log(f"  AVM file unusable ({e}); keeping manual placement")
        if solve and src.get("solve") and os.environ.get("ASTROMETRY_API_KEY"):
            from .solve import SolveError, solve_rgba
            try:
                img.wcs = solve_rgba(img.rgba, ra=rec["ra"], dec=rec["dec"], width_deg=src["width_deg"], log=log)
                img.meta.update(approximate=False, solved="astrometry.net")
            except (SolveError, Exception) as e:  # noqa: BLE001
                log(f"  solve failed ({e}); keeping approximate placement")
        return img
    raise ValueError(f"unknown source type {t}")


def footprint(img: Ingestable, n: int = 4) -> list[list[float]]:
    """Outline of the image's opaque area on the sky (clockwise, degrees)."""
    a = img.rgba[..., 3] > 0
    ys, xs = np.nonzero(a)
    if not len(xs):
        return []
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    pts = []
    for i in range(n):
        pts.append((x0 + (x1 - x0) * i / n, y0))
    for i in range(n):
        pts.append((x1, y0 + (y1 - y0) * i / n))
    for i in range(n):
        pts.append((x1 - (x1 - x0) * i / n, y1))
    for i in range(n):
        pts.append((x0, y1 - (y1 - y0) * i / n))
    w = img.wcs.pixel_to_world([p[0] for p in pts], [p[1] for p in pts])
    return [[round(float(r), 6), round(float(d), 6)] for r, d in zip(w.ra.deg, w.dec.deg)]


def thumbnail(img: Ingestable, path: Path, size: int = 320):
    im = Image.fromarray(np.flipud(img.rgba)).convert("RGBA")
    bbox = im.getchannel("A").getbbox()
    if bbox:
        im = im.crop(bbox)
    im.thumbnail((size, size), Image.LANCZOS)
    bg = Image.new("RGB", im.size, (0, 0, 0))
    bg.paste(im, mask=im.getchannel("A"))
    path.parent.mkdir(parents=True, exist_ok=True)
    bg.save(path, "JPEG", quality=82)


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--showcase", type=Path, default=Path("pipeline/showcase.yaml"))
    ap.add_argument("--registry", type=Path, default=Path("web/data/images.json"))
    ap.add_argument("--work", type=Path, default=Path("work"))
    ap.add_argument("--web", type=Path, default=Path("web"))
    ap.add_argument("--max-px", type=int, default=None, help="override the showcase max_px")
    ap.add_argument("--max-order", type=int, default=None)
    ap.add_argument("--only", nargs="*", help="process only these ids (others reuse cache)")
    ap.add_argument("--no-solve", action="store_true")
    a = ap.parse_args(argv)

    cfg = yaml.safe_load(a.showcase.read_text())
    max_px = a.max_px or cfg.get("max_px", 4096)
    max_order = a.max_order or cfg.get("max_order", 13)
    reg = json.loads(a.registry.read_text())["images"]
    by_id = {r["id"]: r for r in reg}
    ids: list[str] = []
    for item in cfg["images"]:
        if isinstance(item, str):
            ids.append(item)
        elif "mission" in item:
            ids += [r["id"] for r in reg if r["mission"] == item["mission"] and r.get("source")]
    ids = list(dict.fromkeys(ids))

    work = a.work
    out_images = []
    pyramids = []
    t_all = time.time()
    for i, id_ in enumerate(ids, 1):
        rec = by_id.get(id_)
        if not rec:
            print(f"[{i}/{len(ids)}] {id_}: not in registry, skipped")
            continue
        opts = {"max_px": max_px, "max_order": max_order, "solve": not a.no_solve and bool(os.environ.get("ASTROMETRY_API_KEY"))}
        key = _key(rec, opts)
        pdir = work / "images" / id_
        meta_p = pdir / "image.json"
        thumb_rel = f"data/thumbs/{id_}.jpg"
        cached = meta_p.exists() and json.loads(meta_p.read_text()).get("key") == key
        if cached and not (a.only and id_ in a.only):
            meta = json.loads(meta_p.read_text())
            print(f"[{i}/{len(ids)}] {id_}: cached (order {meta['order']})")
        else:
            t0 = time.time()
            print(f"[{i}/{len(ids)}] {id_}: {rec['name'][:60]}")
            try:
                img = load(rec, max_px, work / "cache", opts["solve"])
                H, W = img.rgba.shape[:2]
                print(f"  {W}x{H} px at {img.pixel_scale_arcsec:.3f}\"/px ({img.meta.get('source')})")
                info = hips.build_image_hips(img, pdir, max_order=max_order, log=lambda s: print("  " + s))
                meta = {
                    "key": key, "id": id_, "order": info.get("order"), "tiles": info.get("tiles"),
                    "scale": img.pixel_scale_arcsec, "footprint": footprint(img),
                    "approximate": bool(img.meta.get("approximate")), "solved": img.meta.get("solved"),
                    "px": [W, H],
                }
                thumbnail(img, pdir / "thumb.jpg")
                meta_p.write_text(json.dumps(meta))
                print(f"  done in {time.time() - t0:.0f}s")
            except Exception as e:  # noqa: BLE001
                print(f"  FAILED: {e}")
                traceback.print_exc(limit=2)
                continue
        tdst = a.web / thumb_rel
        tdst.parent.mkdir(parents=True, exist_ok=True)
        tdst.write_bytes((pdir / "thumb.jpg").read_bytes())
        pyramids.append((meta["scale"], pdir))
        out_images.append({"id": id_, "order": meta["order"], "footprint": meta["footprint"], "thumb": thumb_rel,
                           "approximate": meta["approximate"], "solved": meta.get("solved"),
                           "scale": round(meta["scale"], 4)})

    if not pyramids:
        print("nothing to merge")
        sys.exit(1)
    # coarse first, sharpest last (on top)
    pyramids.sort(key=lambda p: -p[0])
    credits = sorted({by_id[m["id"]]["credits"] for m in out_images if by_id[m["id"]].get("credits")})
    res = hips.merge_mosaic([p for _, p in pyramids], a.web / "hips" / "telescope-mosaic",
                            title="Starmap telescope mosaic",
                            description="Hubble, Webb and Roman images reprojected onto one HEALPix grid",
                            credits=["NASA, ESA, CSA, STScI and the image teams listed in data/mosaic.json"])
    (a.web / "data" / "mosaic.json").write_text(json.dumps({
        "built": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "max_order": res["max_order"], "tiles": res["tiles"], "images": out_images, "credits": credits,
    }, separators=(",", ":"), ensure_ascii=False))
    print(f"mosaic: {len(out_images)} images, {res['tiles']} tiles, orders 0..{res['max_order']} "
          f"in {(time.time() - t_all) / 60:.1f} min")


if __name__ == "__main__":
    main()
