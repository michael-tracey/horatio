# The e2e suite's world map tiles

`toronto.pmtiles` is a small piece of central Toronto, for the real-world map tests
(`../maps.spec.ts`, #1534). The e2e stack takes every city's tiles from it
(`HORATIO_MAP_TILES_SOURCE` in `e2e-local.sh` and `.github/workflows/frontend.yml`),
so no test fetches anything from Protomaps. The made-up gazetteer the suite looks
addresses up in (`horatio.address_lookups.fake`) places every address inside it.

## What it holds

- The box from longitude −79.405 to −79.355 and latitude 43.635 to 43.675 (about
  Spadina Avenue to the Don, and the waterfront to Bloor Street), at zooms 10 to 12.
  Those are six tiles, which reach past the box: at zoom 12, from −79.45 to −79.28
  and 43.58 to 43.71. Closer in, MapLibre draws the zoom 12 tiles larger. Below
  zoom 10 nothing is drawn.
- 391,390 bytes, SHA-256
  `7f3dfc1a11c611f971e7452b4ec00ce8e3d1bc23521b7c67cfe651931df444f2`.

## How it was made

On 21 Dec 2026, with `pmtiles` 1.31.2 (`deploy/map-files.sh` fetches it), from
Protomaps' daily build of that day (tiles version 4.15.2):

    pmtiles extract https://build.protomaps.com/20261221.pmtiles toronto.pmtiles \
      --bbox=-79.405,43.635,-79.355,43.675 --minzoom=10 --maxzoom=12

Builds are kept for about a week, so a newer one would be cut the same way from
another date. Zoom 13 would add about 260 KB, and zooms 0 to 9 about 770 KB.

## Credit and licence

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
  under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/),
  which this file stays under.
- Made into vector tiles by [Protomaps](https://protomaps.com)' basemap build
  (github.com/protomaps/basemaps, whose code is BSD-3-Clause). Some of its land and
  water comes from Natural Earth, which is in the public domain.

Horatio shows both credits on every world map, as the ODbL asks.
