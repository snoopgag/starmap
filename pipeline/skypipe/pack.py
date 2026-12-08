"""Fold a built site's many small files into a few pack files (see web/js/tilepack.js).

    python -m skypipe.pack web dist --max-files 400

Copies the site from `web` to `dist`, moving HiPS tiles (Norder*/...) and binary star
chunks into packs/p###.bin with an index, so hosts that cap the number of files per site
can still serve the whole map.  Packs are grouped by directory and order so the browser
only downloads the packs for the zoom levels and regions it is looking at.
"""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

PACKABLE = re.compile(r"^(hips/[^/]+/Norder\d+/.+\.(jpg|jpeg|png|webp)|hips/[^/]+/(properties|Moc\.fits)|data/stars/t\d+/c[\d_]+\.bin)$")
TARGET = 8 * 1024 * 1024


def group_of(rel: str) -> str:
    m = re.match(r"^(hips/[^/]+/Norder)(\d+)/", rel)
    if m:
        return f"{m[1]}{m[2]}"
    return rel.rsplit("/", 1)[0]


def build(src: Path, dst: Path, target: int = TARGET, b64: bool = False) -> dict:
    if dst.exists():
        shutil.rmtree(dst)
    files = sorted(p for p in src.rglob("*") if p.is_file())
    groups: dict[str, list[Path]] = {}
    for p in files:
        rel = p.relative_to(src).as_posix()
        if PACKABLE.match(rel):
            groups.setdefault(group_of(rel), []).append(p)
        else:
            out = dst / rel
            out.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(p, out)
    (dst / "packs").mkdir(parents=True, exist_ok=True)
    entries: dict[str, list[int]] = {}
    names: list[str] = []
    prefixes = sorted({g.rsplit("/Norder", 1)[0] + "/Norder" if "/Norder" in g else g + "/" for g in groups})
    for g in sorted(groups):
        buf = None
        size = 0
        def flush():
            nonlocal buf
            if buf:
                buf.close()
                buf = None
        for p in sorted(groups[g], key=lambda q: q.as_posix()):
            data = p.read_bytes()
            if buf is None or size + len(data) > target:
                flush()
                names.append(f"p{len(names):03d}.bin")
                buf = open(dst / "packs" / names[-1], "wb")
                size = 0
            entries[p.relative_to(src).as_posix()] = [len(names) - 1, size, len(data)]
            buf.write(data)
            size += len(data)
        flush()
    encoding = "raw"
    if b64:
        # Some hosts only serve known text/media types: ship packs as base64 text.
        import base64
        for i, n in enumerate(names):
            raw = dst / "packs" / n
            txt = raw.with_suffix(".txt")
            txt.write_bytes(base64.b64encode(raw.read_bytes()))
            raw.unlink()
            names[i] = txt.name
        encoding = "base64"
    (dst / "packs" / "index.json").write_text(json.dumps(
        {"files": names, "encoding": encoding, "prefixes": prefixes, "entries": entries}, separators=(",", ":")))
    n_out = sum(1 for p in dst.rglob("*") if p.is_file())
    total = sum(p.stat().st_size for p in dst.rglob("*") if p.is_file())
    print(f"packed {len(entries)} files into {len(names)} packs; site now {n_out} files, {total / 1e6:.1f} MB")
    return {"files": n_out, "packs": len(names), "packed": len(entries), "bytes": total}


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src", type=Path)
    ap.add_argument("dst", type=Path)
    ap.add_argument("--target-mb", type=float, default=8)
    ap.add_argument("--base64", action="store_true", help="write packs as base64 .txt (hosts that refuse .bin)")
    a = ap.parse_args()
    build(a.src, a.dst, int(a.target_mb * 1024 * 1024), a.base64)
