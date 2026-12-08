"""HiPS (Hierarchical Progressive Surveys) tile pyramids: build, merge, describe.

HiPS is the IVOA standard for multi-resolution sky maps.  The sphere is cut into HEALPix
cells; order k has 12 * 4**k tiles, each tile is a 512x512 image and every step down the
pyramid doubles the resolution (order 0 ~ 6.4'/px ... order 14 ~ 0.025"/px).  Because the
grid is fixed, images taken by different telescopes at different times fall onto the SAME
tiles, which is what lets new, sharper data be stitched into the existing map:

    image + WCS  --build_image_hips-->  work/images/<id>/   (one pyramid per image)
    all pyramids --merge_mosaic----->   web/hips/<mosaic>/  (one seamless pyramid)

Merging composites tiles in priority order (default: coarse first, sharpest last), and
where a sharp image goes deeper than a coarse neighbour, the coarse one is up-sampled from
its deepest tile so the mosaic never shows holes when you zoom past a lower-res image.
"""
from __future__ import annotations

import json
import math
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from astropy import units as u
from astropy.coordinates import SkyCoord
from astropy.wcs import WCS
from astropy_healpix import HEALPix
from PIL import Image
from reproject import reproject_interp
from reproject.hips._utils import tile_header

from .sources import Ingestable

TILE = 512
EXT = "webp"


def tile_path(root: Path, order: int, npix: int, ext: str = EXT) -> Path:
    return root / f"Norder{order}" / f"Dir{(npix // 10000) * 10000}" / f"Npix{npix}.{ext}"


def order_res_arcsec(order: int, tile: int = TILE) -> float:
    """Mean HEALPix pixel size (arcsec) of a HiPS tile pixel at `order`."""
    nside = tile * 2 ** order
    return math.degrees(math.sqrt(4 * math.pi / (12 * nside ** 2))) * 3600


def choose_order(pixel_scale_arcsec: float, max_order: int = 16) -> int:
    for k in range(0, max_order + 1):
        if order_res_arcsec(k) <= pixel_scale_arcsec * 1.05:
            return k
    return max_order


def _frame():
    from astropy.coordinates import ICRS
    return ICRS()


def _quadrant(q: int, size: int):
    """Pixel offset (x, y_from_top) of child q inside its parent tile (HiPS nested order).

    Verified against reproject's tile WCS (tests/test_geometry.py::check_quadrants):
    q=0 top-left, q=1 bottom-left, q=2 top-right, q=3 bottom-right.
    """
    return (q >> 1) * size // 2, (q & 1) * size // 2


def build_image_hips(img: Ingestable, out_dir: Path, max_order: int = 16, min_order: int = 0,
                     log=print) -> dict:
    """Reproject one image onto HEALPix tiles from its native order down to order 0."""
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)
    order = min(choose_order(img.pixel_scale_arcsec), max_order)
    H, W = img.rgba.shape[:2]
    corners = img.wcs.pixel_to_world([0, W - 1, W - 1, 0, (W - 1) / 2], [0, 0, H - 1, H - 1, (H - 1) / 2])
    center = corners[4]
    radius = max(center.separation(c).deg for c in corners[:4]) * 1.05
    hp = HEALPix(nside=2 ** order, order="nested", frame=_frame())
    # cone search must catch tiles whose centre is outside the radius but overlap it
    tile_radius = 1.5 * math.degrees(hp.pixel_resolution.to(u.rad).value)
    idx = hp.cone_search_skycoord(center, radius=(radius + tile_radius) * u.deg)
    log(f"  {img.id}: {W}x{H}px @ {img.pixel_scale_arcsec:.3f}\"/px -> order {order}, {len(idx)} candidate tiles")
    cube = np.moveaxis(img.rgba, 2, 0).astype("f4")  # (4, H, W): one interpolation for all bands
    written = []
    for n in idx:
        hdr = tile_header(level=order, index=int(n), frame=_frame(), tile_dims=TILE)
        if isinstance(hdr, tuple):
            hdr = hdr[0]
        tw = WCS(hdr)
        arr, fp = reproject_interp((cube, img.wcs), tw, shape_out=(4, TILE, TILE))
        out = np.moveaxis(np.nan_to_num(arr), 0, 2)
        if fp.ndim == 3:
            fp = fp[0]
        out[..., 3] *= fp
        if out[..., 3].max() < 1:
            continue
        tile = np.clip(out[::-1], 0, 255).astype(np.uint8)  # FITS bottom-up -> image top-down
        p = tile_path(out_dir, order, int(n))
        p.parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(tile, "RGBA").save(p, quality=88, method=4)
        written.append(int(n))
    levels = {order: written}
    _build_lower_orders(out_dir, order, written, min_order, levels)
    meta = {"id": img.id, "order": order, "tiles": {k: len(v) for k, v in levels.items()},
            "scale_arcsec": img.pixel_scale_arcsec, **img.meta,
            "center": [center.ra.deg, center.dec.deg], "radius_deg": radius,
            "footprint": [[c.ra.deg, c.dec.deg] for c in corners[:4]]}
    (out_dir / "image.json").write_text(json.dumps(meta, indent=1))
    return meta


def _downsample_rgba(a: np.ndarray) -> np.ndarray:
    a = a.astype("f4")
    al = a[..., 3:4]
    rgb = a[..., :3] * al
    def pool(x):
        return (x[0::2, 0::2] + x[1::2, 0::2] + x[0::2, 1::2] + x[1::2, 1::2]) / 4
    al2 = pool(al)
    rgb2 = pool(rgb) / np.maximum(al2, 1e-6)
    return np.concatenate([rgb2, al2], axis=2)


def _build_lower_orders(root: Path, order: int, indices: list[int], min_order: int, levels: dict, ext: str = EXT):
    cur = indices
    for k in range(order - 1, min_order - 1, -1):
        parents = sorted(set(n // 4 for n in cur))
        for p in parents:
            canvas = np.zeros((TILE, TILE, 4), "f4")
            for q in range(4):
                cp = tile_path(root, k + 1, 4 * p + q, ext)
                if not cp.exists():
                    continue
                child = np.asarray(Image.open(cp).convert("RGBA"))
                x, y = _quadrant(q, TILE)
                canvas[y:y + TILE // 2, x:x + TILE // 2] = _downsample_rgba(child)
            if canvas[..., 3].max() < 1:
                continue
            path = tile_path(root, k, p, ext)
            path.parent.mkdir(parents=True, exist_ok=True)
            img = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8), "RGBA")
            if ext == "jpg":
                img = img.convert("RGB")
            img.save(path, quality=88)
        levels[k] = parents
        cur = parents


def _scan(root: Path) -> dict[int, set[int]]:
    out: dict[int, set[int]] = {}
    for od in root.glob("Norder*"):
        k = int(od.name[6:])
        s = out.setdefault(k, set())
        for f in od.glob(f"Dir*/Npix*.{EXT}"):
            s.add(int(f.stem[4:]))
    return out


def merge_mosaic(inputs: list[Path], out_dir: Path, title: str, description: str,
                 credits: list[str], log=print) -> dict:
    """Composite per-image pyramids (bottom -> top in list order) into one HiPS."""
    tmp = out_dir.with_name(out_dir.name + ".tmp")
    if tmp.exists():
        shutil.rmtree(tmp)
    tmp.mkdir(parents=True)
    scans = [(p, _scan(p)) for p in inputs]
    max_orders = [max(s) if s else -1 for _, s in scans]
    all_orders = sorted(set(k for _, s in scans for k in s))
    total = 0
    unions = {k: set().union(*(s.get(k, set()) for _, s in scans)) for k in all_orders}
    # Complete every refined tile: when any child of a tile exists, make all four, filling
    # the others from coarser images.  Viewers draw a missing child as a hole rather than
    # falling back to the parent, so without this a sharp image punches gaps into the
    # coarser image around it.
    for k in all_orders[1:]:
        for parent in {n >> 2 for n in unions[k]} & unions.get(k - 1, set()):
            unions[k].update(4 * parent + q for q in range(4))
    for k in all_orders:
        union = unions[k]
        for n in sorted(union):
            canvas = Image.new("RGBA", (TILE, TILE), (0, 0, 0, 0))
            for (root, s), mo in zip(scans, max_orders):
                if n in s.get(k, ()):
                    canvas = Image.alpha_composite(canvas, Image.open(tile_path(root, k, n)).convert("RGBA"))
                elif mo >= 0 and k > mo:
                    d = k - mo
                    anc = n >> (2 * d)
                    if anc in s.get(mo, ()):
                        x = y = 0
                        size = TILE
                        for j in range(d - 1, -1, -1):
                            q = (n >> (2 * j)) & 3
                            size //= 2
                            dx, dy = _quadrant(q, 2 * size)
                            x += dx
                            y += dy
                        if size < 2:
                            continue
                        src = Image.open(tile_path(root, mo, anc)).convert("RGBA")
                        crop = src.crop((x, y, x + size, y + size)).resize((TILE, TILE), Image.BICUBIC)
                        canvas = Image.alpha_composite(canvas, crop)
            if canvas.getchannel("A").getextrema()[1] == 0:
                continue
            p = tile_path(tmp, k, n)
            p.parent.mkdir(parents=True, exist_ok=True)
            canvas.save(p, quality=86, method=4)
            total += 1
    max_order = max(all_orders) if all_orders else 0
    write_properties(tmp, title=title, description=description, max_order=max_order,
                     fmt=EXT, credits="; ".join(credits), creator_did=f"ivo://starmap/P/{out_dir.name}")
    write_moc(tmp)
    if out_dir.exists():
        shutil.rmtree(out_dir)
    tmp.rename(out_dir)
    log(f"mosaic {out_dir.name}: {total} tiles, orders 0..{max_order}")
    return {"tiles": total, "max_order": max_order}


def write_properties(root: Path, *, title: str, description: str, max_order: int, fmt: str,
                     credits: str, creator_did: str, min_order: int = 0, frame: str = "equatorial"):
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
    props = {
        "creator_did": creator_did,
        "obs_title": title,
        "obs_description": description,
        "obs_copyright": credits,
        "dataproduct_type": "image",
        "hips_version": "1.4",
        "hips_release_date": now,
        "hips_status": "public master clonableOnce",
        "hips_tile_format": fmt,
        "hips_tile_width": str(TILE),
        "hips_order": str(max_order),
        "hips_order_min": str(min_order),
        "hips_frame": frame,
        "hips_builder": "starmap skypipe",
    }
    (root / "properties").write_text("".join(f"{k:<20}= {v}\n" for k, v in props.items()))


def write_moc(root: Path, ext: str = EXT) -> int:
    """Write Moc.fits (IVOA MOC 1.1, NUNIQ) listing the leaf tiles of a HiPS.

    Clients use it to skip requests for tiles that do not exist, which matters for a
    sparse mosaic made of pointed images.
    """
    from astropy.io import fits
    tiles: dict[int, set[int]] = {}
    for od in root.glob("Norder*"):
        if not od.is_dir():
            continue
        k = int(od.name[6:])
        tiles[k] = {int(f.stem[4:]) for f in od.glob(f"Dir*/Npix*.{ext}")}
    if not tiles:
        return 0
    orders = sorted(tiles)
    uniq = []
    for k in orders:
        deeper = tiles.get(k + 1, set())
        parents_of_deeper = {n // 4 for n in deeper}
        for n in tiles[k]:
            # keep only leaves; a parent whose four children all exist is implied by them
            if n in parents_of_deeper and all((4 * n + q) in deeper for q in range(4)):
                continue
            if n in parents_of_deeper:
                continue  # partially refined: deeper leaves describe it
            uniq.append(4 * 4 ** k + n)
    uniq = np.array(sorted(set(uniq)), dtype=">i8")
    col = fits.Column(name="UNIQ", format="K", array=uniq)
    hdu = fits.BinTableHDU.from_columns([col])
    h = hdu.header
    h["PIXTYPE"] = "HEALPIX"; h["ORDERING"] = "NUNIQ"; h["COORDSYS"] = "C"
    h["MOCORDER"] = max(orders); h["MOCTOOL"] = "starmap skypipe"; h["MOCVERS"] = "1.1"; h["MOCDIM"] = "SPACE"
    fits.HDUList([fits.PrimaryHDU(), hdu]).writeto(root / "Moc.fits", overwrite=True)
    return len(uniq)
