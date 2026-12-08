"""Build the browser catalogs (stars, deep-sky objects, constellations).

Inputs (all public, open-licensed):
  * AT-HYG v3.2 (Tycho-2 + Gaia DR3 + HYG, 871k stars to V~11) CC BY-SA 4.0  https://github.com/astronexus/ATHYG-Database
  * HYG database v4.1   (variable-star names and ranges)   CC BY-SA 4.0  https://github.com/astronexus/HYG-Database
  * OpenNGC             (NGC / IC / Messier / addendum)    CC BY-SA 4.0  https://github.com/mattiaverga/OpenNGC
  * d3-celestial        (constellation lines and names)    BSD-3-Clause  https://github.com/ofrohn/d3-celestial

Outputs (compact JSON, written into web/data/):
  stars-0.json   mag <= 6.5   with names, Bayer/Flamsteed ids, HIP/HD/HR/Gliese/Tycho/Gaia ids
  stars-1.json   6.5 < mag <= 8.0
  stars/t2, t3   8 < mag <= 9.5, 9.5 < mag <= 11  (binary chunks; index in stars-deep.json)
  dso.json       ~14k NGC/IC/Messier/addendum objects with types, sizes, names
  constellations.json  stick figures + label positions + full names

Coordinates are ICRS (J2000 epoch, Tycho-2 / Gaia positions).
"""
from __future__ import annotations

import csv
import gzip
import io
import json
import math
import re
from pathlib import Path

GREEK = {
    "Alp": "α", "Bet": "β", "Gam": "γ", "Del": "δ", "Eps": "ε", "Zet": "ζ", "Eta": "η",
    "The": "θ", "Iot": "ι", "Kap": "κ", "Lam": "λ", "Mu": "μ", "Nu": "ν", "Xi": "ξ",
    "Omi": "ο", "Pi": "π", "Rho": "ρ", "Sig": "σ", "Tau": "τ", "Ups": "υ", "Phi": "φ",
    "Chi": "χ", "Psi": "ψ", "Ome": "ω",
}

# OpenNGC object type codes -> readable labels + a coarse class used for styling
DSO_TYPES = {
    "*": ("Star", "star"), "**": ("Double star", "star"), "*Ass": ("Stellar association", "cluster"),
    "OCl": ("Open cluster", "cluster"), "GCl": ("Globular cluster", "globular"),
    "Cl+N": ("Cluster with nebula", "nebula"), "G": ("Galaxy", "galaxy"), "GPair": ("Galaxy pair", "galaxy"),
    "GTrpl": ("Galaxy triplet", "galaxy"), "GGroup": ("Galaxy group", "galaxy"),
    "PN": ("Planetary nebula", "planetary"), "HII": ("H II region", "nebula"), "DrkN": ("Dark nebula", "dark"),
    "EmN": ("Emission nebula", "nebula"), "Neb": ("Nebula", "nebula"), "RfN": ("Reflection nebula", "nebula"),
    "SNR": ("Supernova remnant", "snr"), "Nova": ("Nova", "star"), "NonEx": ("Non-existent", "other"),
    "Dup": ("Duplicate", "other"), "Other": ("Other", "other"),
}


def _bayer(row) -> str:
    con = row["con"]
    b = row["bayer"]
    f = row["flam"]
    if b:
        g = b.rstrip("-0123456789")
        sup = b[len(g):].lstrip("-")
        greek = GREEK.get(g, g)
        return f"{greek}{sup} {con}" if con else ""
    if f:
        return f"{f} {con}" if con else ""
    return ""


def _f(v, nd=None):
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return round(x, nd) if nd is not None else x


CELL = 30  # deg; deep-star chunk grid (RA x Dec)
DEEP_FMT = "<ffhhffffHHHBxII"   # 44 bytes, see build_stars docstring
DEEP_FIELDS = ["ra", "dec", "mag_milli", "ci_milli", "dist_ly", "pmra", "pmdec", "rv", "spect", "tyc1", "tyc2", "tyc3", "hd", "hip"]


def _variables(hyg_csv: Path) -> dict:
    """HIP -> (var name, min mag, max mag) from HYG v4.1 (AT-HYG has no variability data)."""
    out = {}
    opener = gzip.open if hyg_csv.suffix == ".gz" else open
    with opener(hyg_csv, "rt", encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            if r.get("var") and r["hip"]:
                out[int(r["hip"])] = [r["var"], _f(r.get("var_min"), 2), _f(r.get("var_max"), 2)]
    return out


def build_stars(athyg_csv: Path, hyg_csv: Path, out_dir: Path) -> dict:
    """Stars from AT-HYG v3.2 (Tycho-2 positions, Gaia DR3 distances/motions, to V ~ 11).

    Tiers 0-1 (V <= 8, ~45k stars) are JSON with names; each row is
      ra, dec (deg, J2000) | mag (V) | ci (B-V) | hip | name (index or -1)
      dist_ly | sp (index into spectral table) | pmra, pmdec (mas/yr) | rv (km/s) | flags
    Tiers 2-3 (8 < V <= 11, ~825k stars) are little-endian binary chunks on a 30-degree
    RA/Dec grid, 44 bytes per star (struct "<ffhhffffHHHBxII"):
      ra f32, dec f32, mag*1000 i16, ci*1000 i16 (-32768 = none), dist_ly f32 (NaN = none),
      pmra f32, pmdec f32, rv f32 (NaN), spect u16, Tycho-2 id (u16, u16, u8), HD u32, HIP u32
    """
    import struct
    variables = _variables(hyg_csv)
    opener = gzip.open if athyg_csv.suffix == ".gz" else open
    tiers = [{"file": "stars-0.json", "max": 6.5}, {"file": "stars-1.json", "max": 8.0},
             {"dir": "stars/t2", "max": 9.5}, {"dir": "stars/t3", "max": 99}]
    for t in tiers:
        t.update(rows=[], names=[], spect=[], spidx={}, cells={})
    deep_spect, deep_spidx = [], {}
    nan = float("nan")
    with opener(athyg_csv, "rt", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            if row["proper"] == "Sol":
                continue
            ra, dec, mag = _f(row["ra"]), _f(row["dec"]), _f(row["mag"])
            if ra is None or dec is None or mag is None:
                continue
            ra *= 15.0
            ci = _f(row["ci"], 3)
            hip = int(row["hip"]) if row["hip"] else 0
            dist_pc = _f(row["dist"])
            dist_ly = round(dist_pc * 3.26156, 2) if dist_pc and 0 < dist_pc < 100000 else None
            sp = (row["spect"] or "").strip()
            pmra, pmdec, rv = _f(row["pm_ra"], 2), _f(row["pm_dec"], 2), _f(row["rv"], 2)
            ti = next(i for i, t in enumerate(tiers) if mag <= t["max"])
            tier = tiers[ti]
            if ti >= 2:
                if sp not in deep_spidx:
                    deep_spidx[sp] = len(deep_spect)
                    deep_spect.append(sp)
                tyc = [int(x) for x in row["tyc"].split("-")] if row["tyc"] else [0, 0, 0]
                rec = struct.pack(DEEP_FMT, ra, dec, int(round(mag * 1000)), int(round(ci * 1000)) if ci is not None else -32768,
                                  dist_ly if dist_ly is not None else nan, pmra if pmra is not None else nan,
                                  pmdec if pmdec is not None else nan, rv if rv is not None else nan,
                                  deep_spidx[sp], tyc[0], tyc[1], tyc[2], int(row["hd"] or 0), hip)
                key = f"{int((dec + 90) // CELL)}_{int(ra // CELL) % (360 // CELL)}"
                tier["cells"].setdefault(key, []).append(rec)
                # named deep stars still get a search entry
                by = _bayer(row)
                if row["proper"] or by or row["hr"]:
                    tier["names"].append({"n": [x for x in (row["proper"], by) if x], "ids": [f"HIP {hip}"] if hip else [],
                                          "ra": round(ra, 5), "dec": round(dec, 5), "mag": round(mag, 2)})
                continue
            label_bits = [x for x in (row["proper"], _bayer(row)) if x]
            ids = []
            if hip:
                ids.append(f"HIP {hip}")
            if row["hd"]:
                ids.append(f"HD {row['hd']}")
            if row["hr"]:
                ids.append(f"HR {row['hr']}")
            if row["gl"]:
                ids.append(row["gl"].replace("Gl", "Gliese ").replace("  ", " ").strip())
            if row["tyc"]:
                ids.append(f"TYC {row['tyc']}")
            if row["gaia"]:
                ids.append(f"Gaia DR3 {row['gaia']}")
            var = variables.get(hip)
            entry = {"n": label_bits, "ids": ids}
            if ti == 0:
                entry["con"] = row["con"]
                entry["src"] = "|".join(row[k] for k in ("pos_src", "dist_src", "pm_src", "rv_src"))
            if var:
                entry["var"] = var
            name_idx = len(tier["names"])
            tier["names"].append(entry)
            if sp not in tier["spidx"]:
                tier["spidx"][sp] = len(tier["spect"])
                tier["spect"].append(sp)
            flags = 1 if var else 0
            tier["rows"].append([round(ra, 5), round(dec, 5), round(mag, 2), ci, hip, name_idx, dist_ly,
                                 tier["spidx"][sp], pmra, pmdec, rv, flags])
    summary = {}
    for t in tiers[:2]:
        t["rows"].sort(key=lambda r: r[2])
        payload = {"fields": ["ra", "dec", "mag", "ci", "hip", "name", "dist_ly", "sp", "pmra", "pmdec", "rv", "flags"],
                   "names": t["names"], "spect": t["spect"], "rows": t["rows"]}
        (out_dir / t["file"]).write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False))
        summary[t["file"]] = len(t["rows"])
    index = {"format": DEEP_FMT, "recordSize": struct.calcsize(DEEP_FMT), "fields": DEEP_FIELDS, "cell": CELL,
             "spect": deep_spect, "tiers": {}}
    for ti, t in enumerate(tiers[2:], start=2):
        d = out_dir / t["dir"]
        if d.exists():
            import shutil
            shutil.rmtree(d)
        d.mkdir(parents=True)
        cells = {}
        for key, recs in t["cells"].items():
            # brightest first inside each chunk so partial reads are still useful
            recs.sort(key=lambda b: struct.unpack_from("<h", b, 8)[0])
            (d / f"c{key}.bin").write_bytes(b"".join(recs))
            cells[key] = len(recs)
        index["tiers"][str(ti)] = {"dir": t["dir"], "maxMag": t["max"], "cells": cells, "names": t["names"]}
        summary[t["dir"]] = sum(cells.values())
    (out_dir / "stars-deep.json").write_text(json.dumps(index, separators=(",", ":"), ensure_ascii=False))
    for old in ("stars-2.json",):
        (out_dir / old).unlink(missing_ok=True)
    return summary


def _sexa_to_deg(s: str, is_ra: bool) -> float | None:
    if not s:
        return None
    sign = -1 if s.strip().startswith("-") else 1
    parts = s.strip().lstrip("+-").split(":")
    v = float(parts[0]) + float(parts[1]) / 60 + float(parts[2]) / 3600
    return v * 15 if is_ra else sign * v


def build_dso(openngc_dir: Path, out_dir: Path) -> int:
    rows = []
    for fname in ("NGC.csv", "addendum.csv"):
        with open(openngc_dir / "database_files" / fname, encoding="utf-8") as fh:
            for r in csv.DictReader(fh, delimiter=";"):
                t = r["Type"]
                if t in ("NonEx", "Dup", "*", "**", "Nova"):
                    continue
                ra = _sexa_to_deg(r["RA"], True)
                dec = _sexa_to_deg(r["Dec"], False)
                if ra is None or dec is None:
                    continue
                name = r["Name"]
                pretty = name
                if name.startswith("NGC") or name.startswith("IC"):
                    pre = "NGC" if name.startswith("NGC") else "IC"
                    num = name[len(pre):].lstrip("0") or "0"
                    pretty = f"{pre} {num}"
                else:
                    mm = re.match(r"^([A-Za-z]+)0*(\d+.*)$", name)
                    if mm:
                        pretty = f"{mm.group(1)} {mm.group(2)}"
                names = [pretty]
                if r["M"]:
                    names.insert(0, f"M{int(r['M'])}")
                common = [c for c in (r["Common names"] or "").split(",") if c]
                mag = r["V-Mag"] or r["B-Mag"]
                label, klass = DSO_TYPES.get(t, (t, "other"))
                rows.append({
                    "id": names[0], "n": names + common, "t": label, "c": klass,
                    "ra": round(ra, 5), "dec": round(dec, 5),
                    "maj": float(r["MajAx"]) if r["MajAx"] else None,
                    "min": float(r["MinAx"]) if r["MinAx"] else None,
                    "pa": float(r["PosAng"]) if r["PosAng"] else None,
                    "mag": float(mag) if mag else None,
                    "con": r["Const"], "z": float(r["Redshift"]) if r["Redshift"] else None,
                    "h": r["Hubble"] or None,
                })
    # Messier objects that OpenNGC files under other catalogs (M40, M45 etc.) live in addendum already.
    rows.sort(key=lambda d: (d["mag"] if d["mag"] is not None else 99))
    (out_dir / "dso.json").write_text(json.dumps(rows, separators=(",", ":"), ensure_ascii=False))
    return len(rows)


def _wrap_ra(lon: float) -> float:
    return lon % 360.0


def build_constellations(d3_dir: Path, out_dir: Path) -> int:
    lines = json.loads((d3_dir / "data" / "constellations.lines.json").read_text())
    meta = json.loads((d3_dir / "data" / "constellations.json").read_text())
    by_id = {f["id"]: f for f in meta["features"]}
    out = []
    for f in lines["features"]:
        cid = f["id"]
        m = by_id.get(cid, {})
        props = m.get("properties", {})
        pt = m.get("geometry", {}).get("coordinates", [0, 0])
        out.append({
            "id": cid, "name": props.get("name", cid), "gen": props.get("gen", ""),
            "rank": int(props.get("rank", 3)),
            "label": [round(_wrap_ra(pt[0]), 3), round(pt[1], 3)],
            "lines": [[[round(_wrap_ra(lon), 4), round(lat, 4)] for lon, lat in seg]
                      for seg in f["geometry"]["coordinates"]],
        })
    bounds = json.loads((d3_dir / "data" / "constellations.bounds.json").read_text())
    bmap = {f["id"]: [[round(_wrap_ra(lon), 4), round(lat, 4)] for lon, lat in f["geometry"]["coordinates"][0]]
            for f in bounds["features"]}
    for c in out:
        c["bounds"] = bmap.get(c["id"], [])
    (out_dir / "constellations.json").write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False))
    return len(out)


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--hyg", type=Path, required=True, help="hygdata_v41.csv(.gz) (variable-star data)")
    ap.add_argument("--athyg", type=Path, required=True, help="AT-HYG v3.2 subset, e.g. athyg_32_reduced_m11.csv.gz")
    ap.add_argument("--openngc", type=Path, required=True, help="OpenNGC checkout")
    ap.add_argument("--d3", type=Path, required=True, help="d3-celestial checkout")
    ap.add_argument("--out", type=Path, default=Path("web/data"))
    a = ap.parse_args(argv)
    a.out.mkdir(parents=True, exist_ok=True)
    print("stars", build_stars(a.athyg, a.hyg, a.out))
    print("dso", build_dso(a.openngc, a.out))
    print("constellations", build_constellations(a.d3, a.out))


if __name__ == "__main__":
    main()
