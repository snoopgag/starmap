# Architecture

```
            open data (GitHub)                    image servers (NASA/ESA/WWT/CDS)
  AT-HYG, HYG, OpenNGC, d3-celestial      WWT tile pyramids, ESA/STScI releases, DSS2
                 |                                         |
        skypipe.catalogs                      skypipe.registry  (WCS for ~4,000 images)
        skypipe.starfield                     skypipe.ingest    (load -> solve -> reproject)
                 |                            skypipe.mirror    (offline survey backdrop)
                 v                                         v
   web/data/*.json, stars/*.bin           web/hips/<survey>/NorderK/DirD/NpixN.webp
                 \_______________________________________/
                                     |
                       static site (web/): Aladin Lite + ES modules
```

## The sky: HiPS on a HEALPix grid

Everything visual is a **HiPS** survey (IVOA standard): the sphere is cut into HEALPix cells,
order *k* has 12·4^k tiles of 512×512 px, and every order doubles the resolution
(order 0 ≈ 6.4′/px, order 8 ≈ 1.6″/px, order 13 ≈ 0.05″/px, which is Hubble/Webb scale).

Because the grid is fixed, any image with an astrometric solution (WCS) can be reprojected
onto it and **composited into the same tiles** as everything already there. That is what
makes the map extensible: a sharper image of the same patch of sky simply lands on deeper
tiles and is drawn over the coarser data.

Layers, bottom to top:

| layer | source | depth |
|---|---|---|
| Catalog sky | rendered from HYG + analytic Milky Way (`skypipe.starfield`) | orders 0–3, bundled |
| DSS2 colour / Mellinger / Gaia / PanSTARRS / DESI / 2MASS | CDS HiPS servers | live, all depths |
| DSS2 colour (offline) | `skypipe.mirror`, orders 0–3 | bundled by the workflow |
| Telescope mosaic | `skypipe.ingest` from `pipeline/showcase.yaml` | to order 13, bundled |
| Hubble / Webb / Euclid HiPS | CDS (`CDS/P/HST/EPO`, `CDS/P/JWST/EPO`, …) | live |
| Any registry image | its WWT tile pyramid, streamed and stitched in the browser | live |

## Image placement accuracy

* **WWT images** carry the WCS that the WorldWide Telescope team fitted for each release
  (`BaseDegreesPerTile`, rotation, offsets and centre). `skypipe.registry.wcs_for_tiled`
  converts this to a FITS TAN header; `tests/test_geometry.py` round-trips a synthetic
  pyramid through the whole pipeline at several rotations and checks stars land within
  ~3 tile pixels.
* **AVM-tagged releases** (ESA/Hubble, ESA/Webb, NOIRLab) are read with `pyavm`.
* **Releases without metadata** (Roman first light, December 2026) start from the target's
  catalogued centre and published field size, flagged `approximate` and drawn dashed. If an
  `ASTROMETRY_API_KEY` secret is set, `skypipe.solve` blind-solves the picture against the
  star field with astrometry.net, checks the parity and distance from the estimate, and
  replaces the estimate with the measured WCS.

## Catalogues and level of detail

| tier | limit | count | format | shown at field of view |
|---|---|---|---|---|
| 0 | V ≤ 6.5 | 8,892 | JSON, names + all ids | always (labels by zoom) |
| 1 | V ≤ 8 | 36,047 | JSON | ≤ 6° |
| 2 | V ≤ 9.5 | 156,805 | 44-byte records in 30° cells | ≤ 2.5° |
| 3 | V ≤ 11 | 669,392 | 44-byte records in 30° cells | ≤ 1.1° |

Positions are Tycho-2 / Gaia (ICRS, J2000), distances and motions from Gaia DR3 where
available (via AT-HYG v3.2). Deep-sky objects: OpenNGC (~12,600 NGC/IC/Messier/addendum).

## Viewer modules (`web/js`)

| module | role |
|---|---|
| `main.js` | boot, mode detection (live vs offline), routing (`#v-ra-dec-fov`, `#img-id`), actions |
| `sky.js` | thin wrapper over Aladin Lite (layers, WCS images, projection helpers) |
| `catalogs.js` | star tiers, deep-sky objects, constellations, LOD, picking, label collision |
| `telescope.js` | image registry, footprints, live WWT tile stitching with progressive detail |
| `search.js` | names, Bayer/Flamsteed, Messier/NGC/IC, HIP/HD/HR/TYC/Gaia, coordinates, Sesame |
| `profile.js` | local profiles, PINs, import/export, share codes, optional Supabase accounts |
| `study.js` | tonight's sky for a location/time, observing programmes, quiz, primers |
| `tours.js` | guided flights between images |
| `astro.js` | coordinates, precession, alt/az, rise/set, spectra, constellation lookup |
| `ui.js` | panels, cards, status bar |

## Adding imagery

* **One more WWT image in the mosaic:** add its id to `pipeline/showcase.yaml`.
* **A new release with AVM tags:** add an entry to a YAML file in `pipeline/sources/` with
  `source: {type: avm, url: ...}`.
* **A FITS mosaic (e.g. from MAST):** `source: {type: fits, path: ...}` or `rgb: [r, g, b]`.
* **A press image with no metadata:** `source: {type: manual, url, width_deg, rotation, solve: true}`.

Then run the *Build sky* workflow (Actions tab → Build sky → Run workflow).
