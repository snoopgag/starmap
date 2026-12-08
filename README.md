# Starmap

An interactive, zoomable map of the sky built from real telescope images (Hubble, James Webb
and the Nancy Grace Roman Space Telescope), placed with their astrometric solutions on top of
accurate star and galaxy catalogues. Pan and zoom like a globe; the deeper you go, the more
stars, galaxies and telescope detail appear.

**Features**

* Deep-zoom sky (HiPS/HEALPix) from a whole-sky backdrop down to Hubble/Webb resolution
* About 4,000 telescope images on the map (1,384 Hubble, 308 Webb, 6 Roman, plus ESO, Chandra,
  Spitzer and NOIRLab), each in its true position, orientation and scale; open any one to
  stream it at full detail
* A stitched telescope mosaic that new or sharper images composite into (`pipeline/`)
* 871,000 stars to magnitude 11 with Gaia DR3 distances and motions; 12,600 deep-sky objects;
  all 88 constellations with figures and boundaries
* Search by name, Bayer/Flamsteed, Messier/NGC/IC, HIP/HD/HR/Tycho/Gaia, coordinates, or any
  object known to CDS Sesame
* Star cards with real data: magnitude, distance, light travel time, spectral type,
  temperature, luminosity, proper motion, radial velocity, variability, catalogue ids
* Profiles with bookmarks, observing log, observed marks, study programmes (Messier,
  constellations, brightest stars), quizzes and "tonight's sky" for your location
* Optional cloud accounts (Supabase), see [docs/PROFILES.md](docs/PROFILES.md)
* Guided tours, shareable links (`#v-…`, `#img-…`), works offline with bundled layers

## Run it

```bash
cd web && python3 -m http.server 8000      # then open http://localhost:8000
```

Any static host works. The *Build sky* workflow publishes the complete site (with the
stitched mosaic and offline survey tiles) to the **`site`** branch on every build. To put it
online with GitHub Pages: make the repository public (or use a paid plan), then
*Settings → Pages → Deploy from branch → `site` / root*.

## Build the data

```bash
pip install -r pipeline/requirements.txt
cd pipeline
python -m skypipe.registry --wwt ../src/wwt-core-catalogs --extra sources --out ../web/data/images.json
python -m skypipe.catalogs --athyg ../src/athyg_m11.csv.gz --hyg ../src/hygdata_v41.csv \
    --openngc ../src/OpenNGC --d3 ../src/d3-celestial --out ../web/data
python -m skypipe.starfield --hyg ../src/hygdata_v41.csv --out ../web/hips/catalog-sky --max-order 3
python -m skypipe.mirror https://alasky.cds.unistra.fr/DSS/DSSColor ../web/hips/dss2-color
python -m skypipe.ingest --showcase showcase.yaml --work ../work --web ../web
```

For hosts that cap the number of files per site, `python -m skypipe.pack web dist` folds the
tiles and star chunks into a few pack files that `web/js/tilepack.js` serves transparently.

The workflow in `.github/workflows/build-sky.yml` does all of this. Set the optional
`ASTROMETRY_API_KEY` repository secret (free key from nova.astrometry.net) to have images
without published astrometry, such as Roman's first-light pictures, blind-solved against the
star field. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it fits together.

## Credits and licences

**Images.** Hubble: NASA, ESA and STScI. Webb: NASA, ESA, CSA and STScI. Roman: NASA, STScI,
Caltech/IPAC (first-light processing J. DePasquale, A. Pagan, R. Hurt, D. Fadda, M. Rizzo).
Each image also carries its own credit line, shown on its card and listed in
`web/data/images.json`. Image placements and tile pyramids come from the
[WorldWide Telescope](https://worldwidetelescope.org) core catalogues (MIT licence) and
are served by the AAS WorldWide Telescope project. NASA material is not copyrighted;
ESA/Hubble and ESA/Webb images are CC BY 4.0. Credit is required in all cases.

**Surveys (live mode).** Served by CDS, Strasbourg, through HiPS: DSS2 colour
(STScI/NASA, colourised by CDS), Mellinger Milky Way panorama, Gaia DR3, Pan-STARRS DR1,
DESI Legacy Surveys DR10, 2MASS, HST/JWST/Euclid outreach mosaics. Each survey's own credit
is shown in the Layers panel.

**Catalogues.** AT-HYG v3.2 and HYG v4.1 by David Nash / astronexus (CC BY-SA 4.0), built on
Tycho-2, Gaia DR3, Hipparcos, Yale BSC and Gliese. OpenNGC by Mattia Verga (CC BY-SA 4.0).
Constellation figures, names and boundaries from d3-celestial by Olaf Frohn (BSD 3-Clause).
The derived files in `web/data/` are therefore shared under CC BY-SA 4.0.

**Software.** [Aladin Lite](https://aladin.cds.unistra.fr/AladinLite/) v3 by CDS (LGPL-3.0),
vendored unmodified in `web/vendor/aladin-lite/`. Pipeline uses astropy, reproject,
astropy-healpix, pyavm, NumPy, SciPy and Pillow. Blind solving by
[astrometry.net](https://nova.astrometry.net). Name resolution by CDS Sesame.
