"""Measure where each WWT image actually has pixels inside its square tile pyramid.

    python -m skypipe.bbox --registry ../web/data/images.json --cache ../work/bbox.json

WWT pyramids are square, but most pictures are not, so a large part of the pyramid is
empty.  Reading each image's single level-0 tile tells us the occupied box; the viewer
then only requests tiles inside it, which cuts the number of downloads (and 404s) when an
image is opened.  Results are stored as `bbox: [x0, y0, x1, y1]` in level-0 pixels
(0..256, top-down) and cached between runs.
"""
from __future__ import annotations

import io
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import requests
from PIL import Image

from .sources import UA, tile_url


def measure(rec: dict, session: requests.Session):
    w = rec.get("wwt") or {}
    if w.get("proj") != "tan":
        return None
    try:
        r = session.get(tile_url(w["url"], 0, 0, 0), timeout=30, headers=UA)
        if r.status_code != 200:
            return None
        im = Image.open(io.BytesIO(r.content)).convert("RGBA")
    except Exception:  # noqa: BLE001
        return None
    a = np.asarray(im)
    mask = a[..., 3] > 8 if a[..., 3].min() < 255 else a[..., :3].max(axis=2) > 6
    ys, xs = np.nonzero(mask)
    if not len(xs):
        return None
    # one level-0 pixel of margin on every side
    return [max(0, int(xs.min()) - 1), max(0, int(ys.min()) - 1),
            min(256, int(xs.max()) + 2), min(256, int(ys.max()) + 2)]


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--registry", type=Path, default=Path("web/data/images.json"))
    ap.add_argument("--cache", type=Path, default=Path("work/bbox.json"))
    a = ap.parse_args(argv)
    doc = json.loads(a.registry.read_text())
    cache = json.loads(a.cache.read_text()) if a.cache.exists() else {}
    todo = [r for r in doc["images"] if r.get("wwt", {}).get("proj") == "tan" and r["wwt"]["url"] not in cache]
    s = requests.Session()
    with ThreadPoolExecutor(16) as ex:
        for r, box in zip(todo, ex.map(lambda r: measure(r, s), todo)):
            cache[r["wwt"]["url"]] = box
    n = 0
    for r in doc["images"]:
        box = cache.get(r.get("wwt", {}).get("url", ""))
        if box:
            r["bbox"] = box
            n += 1
    a.cache.parent.mkdir(parents=True, exist_ok=True)
    a.cache.write_text(json.dumps(cache))
    a.registry.write_text(json.dumps(doc, separators=(",", ":"), ensure_ascii=False))
    print(f"bbox: measured {len(todo)} new, {n} images now have a bbox")


if __name__ == "__main__":
    main()
