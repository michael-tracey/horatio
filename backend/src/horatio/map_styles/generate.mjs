// Writes light.json and dark.json here: the map's layers in Protomaps' basemap style
// for English labels, from @protomaps/basemaps (BSD-3-Clause), one layer a line.
// horatio.map_tiles puts them in a style with Horatio's own tiles, fonts and icons.
//
// To change the style's version, in an empty folder outside the repo:
//   npm install @protomaps/basemaps@<version>
//   node <this file> <the folder>/node_modules/@protomaps/basemaps/dist/esm/index.js
// then set BASEMAPS_VERSION in horatio.map_tiles. The style must suit the tiles'
// major version (TILES_VERSION there) and the icons' (deploy/map-files.sh).
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const { layers, namedFlavor } = await import(pathToFileURL(process.argv[2]).href);
const here = dirname(fileURLToPath(import.meta.url));
for (const flavor of ["light", "dark"]) {
  const made = layers("protomaps", namedFlavor(flavor), { lang: "en" });
  const lines = made.map((layer) => JSON.stringify(layer));
  writeFileSync(join(here, `${flavor}.json`), `[\n${lines.join(",\n")}\n]\n`);
}
