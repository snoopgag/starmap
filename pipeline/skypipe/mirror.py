"""Mirror the low orders of a public HiPS survey so the site works offline.

    python -m skypipe.mirror https://alasky.cds.unistra.fr/DSS/DSSColor web/hips/dss2-color --max-order 3

Orders 0-3 of a 512-px HiPS are 1,020 tiles (about 6.4' .. 51"/px), enough for a full-sky
backdrop when the CDS servers are unreachable.  Deeper zooms stream from CDS directly in
live mode.  Copies keep the survey's own `properties` (with its copyright line).
"""
from __future__ import annotations

import concurrent.futures as cf
import sys
import time
from pathlib import Path

import requests

UA = {"User-Agent": "starmap-pipeline/1.0 (HiPS mirror for offline use)"}


def fetch(session, url, tries=4):
    for i in range(tries):
        try:
            r = session.get(url, timeout=60)
            if r.status_code == 404:
                return None
            r.raise_for_status()
            return r.content
        except requests.RequestException:
            time.sleep(1.5 * (i + 1))
    return None


def mirror(base: str, out: Path, max_order: int = 3, workers: int = 12) -> int:
    base = base.rstrip("/")
    s = requests.Session()
    s.headers.update(UA)
    props = fetch(s, f"{base}/properties")
    if not props:
        raise SystemExit(f"cannot read {base}/properties")
    kv = dict(line.split("=", 1) for line in props.decode("utf-8", "replace").splitlines()
              if "=" in line and not line.lstrip().startswith("#"))
    kv = {k.strip(): v.strip() for k, v in kv.items()}
    fmt = kv.get("hips_tile_format", "jpeg").split()[0]
    ext = {"jpeg": "jpg"}.get(fmt, fmt)
    out.mkdir(parents=True, exist_ok=True)
    lines = []
    for line in props.decode("utf-8", "replace").splitlines():
        k = line.split("=", 1)[0].strip()
        if k == "hips_order":
            line = f"hips_order           = {max_order}"
        elif k == "hips_tile_format":
            line = f"hips_tile_format     = {fmt}"
        elif k in ("hips_service_url", "moc_sky_fraction") or k.startswith("hips_service_url_"):
            continue
        lines.append(line)
    lines.append(f"hips_mirror_of       = {base}")
    (out / "properties").write_text("\n".join(lines) + "\n")

    jobs = []
    for k in range(max_order + 1):
        for n in range(12 * 4 ** k):
            p = out / f"Norder{k}" / f"Dir{(n // 10000) * 10000}" / f"Npix{n}.{ext}"
            if not p.exists():
                jobs.append((f"{base}/Norder{k}/Dir{(n // 10000) * 10000}/Npix{n}.{ext}", p))
    allsky = out / "Norder3" / f"Allsky.{ext}"
    if not allsky.exists():
        jobs.append((f"{base}/Norder3/Allsky.{ext}", allsky))
    moc = out / "Moc.fits"
    if not moc.exists():
        jobs.append((f"{base}/Moc.fits", moc))

    got = 0
    def one(job):
        url, p = job
        data = fetch(s, url)
        if data:
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data)
            return 1
        return 0
    with cf.ThreadPoolExecutor(workers) as ex:
        for i, r in enumerate(ex.map(one, jobs), 1):
            got += r
            if i % 200 == 0:
                print(f"  {i}/{len(jobs)}")
    print(f"mirrored {got}/{len(jobs)} files from {base} into {out}")
    return got


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("base")
    ap.add_argument("out", type=Path)
    ap.add_argument("--max-order", type=int, default=3)
    a = ap.parse_args()
    sys.exit(0 if mirror(a.base, a.out, a.max_order) else 1)
