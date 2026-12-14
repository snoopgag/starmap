// Guided tours: curated flights between telescope images, with a short caption at each
// stop. Stops reference registry image ids so they always land on the real image
// footprint; text is checked against the publishers' release captions.

import * as sky from './sky.js';
import { getImage } from './telescope.js';
import { bus } from './state.js';

export const TOURS = [
  {
    id: 'webb-icons', title: 'Webb\'s greatest hits', mission: 'webb',
    intro: 'The images that introduced the James Webb Space Telescope to the world, and some favourites since.',
    stops: [
      { image: 'weic2205a', text: 'The "Cosmic Cliffs": the edge of the young star-forming region NGC 3324 in the Carina Nebula, about 7,600 light-years away. Webb\'s near-infrared view revealed hundreds of previously hidden newborn stars.' },
      { image: 'webb-delivers-deepest-infrared-image-of-universe', text: 'SMACS 0723: a galaxy cluster 4.6 billion light-years away acting as a gravitational lens. Webb\'s first deep field shows galaxies whose light left them more than 13 billion years ago.' },
      { image: 'jwst-stephan-s-quintet-nircam-and-miri', text: 'Stephan\'s Quintet in Pegasus: five galaxies, four of them locked in a gravitational dance about 290 million light-years away.' },
      { image: 'weic2211a', text: 'The Cartwheel Galaxy, about 500 million light-years away in Sculptor. Its ring formed when a smaller galaxy plunged through it.' },
      { image: 'pillarsofcreation_composite', text: 'The Pillars of Creation in the Eagle Nebula (M16), 6,500 light-years away: towers of cold gas and dust where new stars are forming.' },
      { image: 'weic2411a', text: 'The Horsehead Nebula in Orion, about 1,300 light-years away. Webb zoomed in on the illuminated top of the "mane".' },
      { image: 'weic2316a', text: 'Rho Ophiuchi, the closest star-forming region to Earth at about 390 light-years. This image marked Webb\'s first year of science.' },
      { image: 'weic2311a', text: 'Cassiopeia A, the expanding debris of a star that exploded about 340 years ago (as seen from Earth), 11,000 light-years away.' },
    ],
  },
  {
    id: 'hubble-icons', title: 'Hubble icons', mission: 'hubble',
    intro: 'Thirty-five years of Hubble, from the Pillars to the deepest view of the universe in visible light.',
    stops: [
      { image: 'heic1501a', text: 'Hubble\'s 2014 revisit of the Pillars of Creation, sharper and wider than the famous 1995 image.' },
      { image: 'heic0611b', text: 'The Hubble Ultra Deep Field: about 10,000 galaxies in a patch of sky in Fornax smaller than a tenth of the full Moon.' },
      { image: 'heic1502a', text: 'The sharpest ever view of the Andromeda Galaxy, assembled from 7,398 exposures. Zoom in: it resolves over 100 million individual stars.' },
      { image: 'heic1509a', text: 'Westerlund 2, a cluster of about 3,000 young stars, released for Hubble\'s 25th anniversary.' },
      { image: 'heic1608a', text: 'The Bubble Nebula (NGC 7635), blown by the wind of a massive young star in Cassiopeia.' },
      { image: 'heic1520a', text: 'Part of the Veil Nebula, the shredded remains of a star that exploded about 10,000 years ago in Cygnus.' },
      { image: 'heic1402b', text: 'The Tarantula Nebula in the Large Magellanic Cloud, the most active star-forming region in our galactic neighbourhood.' },
    ],
  },
  {
    id: 'compare', title: 'Hubble vs Webb: same place, different light', mission: 'webb',
    intro: 'Pairs of images of the same objects. Hubble sees mostly visible light; Webb sees infrared that passes through dust.',
    stops: [
      { image: 'heic1501a', text: 'Hubble\'s visible-light Pillars of Creation: the dust is opaque, glowing gas outlines the edges.' },
      { image: 'pillarsofcreation_composite', text: 'Webb\'s infrared view of the same pillars: the dust turns translucent and thousands of stars appear.' },
      { image: 'weic2301c', text: 'NGC 346 in the Small Magellanic Cloud, as Hubble sees it.' },
      { image: 'weic2301a', text: 'The same cluster through Webb\'s NIRCam, revealing ridges of dust and young stars still forming.' },
      { image: 'weic2307f', text: 'Hubble\'s view of the dying star Wolf-Rayet 124.' },
      { image: 'weic2307a', text: 'Webb\'s view of Wolf-Rayet 124: the cast-off dust glows in the infrared.' },
    ],
  },
  {
    id: 'roman-first-light', title: 'Roman first light (Dec 2026)', mission: 'roman',
    intro: 'The first images from NASA\'s Nancy Grace Roman Space Telescope, released 7 December 2026. Placements are approximate until NASA publishes astrometric data.',
    stops: [
      { image: 'roman-carina', text: 'The Carina Nebula complex: over a billion pixels covering about 19,000 square light-years.' },
      { image: 'roman-galactic-center', text: 'The core of the Milky Way: a mosaic of 28 Roman fields holding about 300 million stars.' },
      { image: 'roman-lmc', text: 'The central bar of the Large Magellanic Cloud, 160,000 light-years away.' },
      { image: 'roman-fornax-a', text: 'Fornax A and NGC 1317, 65 million light-years away. Faint shells of stars betray an ancient merger.' },
      { image: 'roman-abell-3128', text: 'A preview of Roman\'s deep fields: thousands of galaxies around the cluster Abell 3128.' },
      { image: 'roman-orion', text: 'The Orion Nebula, with discs of gas and dust that may become planetary systems.' },
    ],
  },
];

let playing = null;

export async function play(tour, from = 0) {
  stop();
  playing = { tour, i: from, timer: null };
  await go(from);
}
async function go(i) {
  if (!playing) return;
  const { tour } = playing;
  playing.i = i;
  const st = tour.stops[i];
  const rec = getImage(st.image);
  bus.emit('tourStop', { tour, index: i, stop: st, rec });
  if (rec) await sky.goTo(rec.ra, rec.dec, Math.max(0.01, (rec.fov || 0.1) * 1.4), { duration: 3 });
  bus.emit('tourArrived', { tour, index: i, rec });
}
export function next() { if (playing && playing.i < playing.tour.stops.length - 1) go(playing.i + 1); }
export function prev() { if (playing && playing.i > 0) go(playing.i - 1); }
export function stop() { if (playing) { bus.emit('tourEnd', playing.tour); playing = null; } }
export const current = () => playing;
