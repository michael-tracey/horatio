#!/bin/sh
# Fetches what world maps need besides their tiles (#1520) into one folder, for
# HORATIO_MAP_FILES_DIR: the fonts and icons their style uses, and the `pmtiles`
# program that takes a city's tiles from Protomaps' build of the world. The Dockerfile
# runs it, so the image has them at /app/map-files. For development, start-local.sh
# and e2e-local.sh run it into ~/.cache/horatio/map-files when that is missing or
# out of date, and CI keeps a copy in its cache; or run it yourself:
#
#   deploy/map-files.sh ~/horatio-map-files
#
# and set HORATIO_MAP_FILES_DIR to that folder (backend/.env). Each download is
# pinned to a version and checked against its SHA-256, so the image is the same from
# build to build; change the version and the hash together. A folder that already
# has these versions (its `version` file) is left as it is.
#
# Licences (kept in the folder's licences/):
#   fonts       Noto Sans, SIL Open Font License 1.1
#   icons       Protomaps' sprites, from the MIT-licensed tangrams/icons
#   pmtiles     go-pmtiles, BSD-3-Clause
set -eu

out=${1:?Usage: deploy/map-files.sh <folder>}

# github.com/protomaps/basemaps-assets, the commit of 31 Oct 2025.
ASSETS_COMMIT=028c18f713baecad011301ff7a69acc39bcc2ae7
ASSETS_SHA256=57e40e8c512bd8042d0a3a251f19d0d1c8523ad963c666c3c6643bada4dc92d0
# github.com/protomaps/go-pmtiles
PMTILES_VERSION=1.31.2
PMTILES_SHA256_X86_64=3ed7dbf4ec2e6dfe5e25b6f70d1ffc932729f93c86db353bf514dd71010a312f
PMTILES_SHA256_ARM64=f8bd47e7ea866863489cad588fbaf2f31f42e5821f7a03f009b3769f05801cb1

# What the folder's `version` file says once it holds these.
stamp="basemaps-assets $ASSETS_COMMIT, go-pmtiles $PMTILES_VERSION"
if [ "$(cat "$out/version" 2>/dev/null)" = "$stamp" ] && [ -x "$out/bin/pmtiles" ]; then
  echo "Map files are in $out already."
  exit 0
fi

case "$(uname -m)" in
  x86_64 | amd64) arch=x86_64 pmtiles_sha=$PMTILES_SHA256_X86_64 ;;
  aarch64 | arm64) arch=arm64 pmtiles_sha=$PMTILES_SHA256_ARM64 ;;
  *) echo "No pmtiles program for $(uname -m)." >&2; exit 1 ;;
esac

fetch() {  # url file sha256
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 -o "$2" "$1"
  else
    wget -q -O "$2" "$1"
  fi
  echo "$3  $2" | sha256sum -c - >/dev/null || { echo "$1 is not the file expected." >&2; exit 1; }
}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fetch "https://github.com/protomaps/basemaps-assets/archive/$ASSETS_COMMIT.tar.gz" \
  "$work/assets.tar.gz" "$ASSETS_SHA256"
fetch "https://github.com/protomaps/go-pmtiles/releases/download/v$PMTILES_VERSION/go-pmtiles_${PMTILES_VERSION}_Linux_$arch.tar.gz" \
  "$work/pmtiles.tar.gz" "$pmtiles_sha"

tar -xzf "$work/assets.tar.gz" -C "$work"
mkdir -p "$work/pmtiles" && tar -xzf "$work/pmtiles.tar.gz" -C "$work/pmtiles"
assets="$work/basemaps-assets-$ASSETS_COMMIT"

rm -rf "$out/version" "$out/fonts" "$out/sprites" "$out/bin" "$out/licences"
mkdir -p "$out/fonts" "$out/sprites" "$out/bin" "$out/licences"
for font in "Noto Sans Regular" "Noto Sans Medium" "Noto Sans Italic" "Noto Sans Devanagari Regular v1"; do
  cp -R "$assets/fonts/$font" "$out/fonts/"
done
# The style's version 5 uses the icons' version 4.
cp "$assets"/sprites/v4/light* "$assets"/sprites/v4/dark* "$out/sprites/"
cp "$work/pmtiles/pmtiles" "$out/bin/pmtiles"
chmod 755 "$out/bin/pmtiles"
cp "$assets/fonts/OFL.txt" "$out/licences/fonts-OFL.txt"
cp "$work/pmtiles/LICENSE" "$out/licences/go-pmtiles-LICENSE"
cat > "$out/licences/sprites.txt" <<'EOF'
The map's icons are Protomaps' sprites (github.com/protomaps/basemaps-assets),
derived from tangrams/icons, under the MIT licence:
https://github.com/tangrams/icons/blob/master/LICENSE.md
EOF
echo "$stamp" > "$out/version"
echo "Map files are in $out."
