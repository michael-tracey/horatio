"""The bucket for what maps show (`HORATIO_MAPS_BUCKET`, #1607), so it doesn't fill the
server's disk and outlasts the server. One private bucket (horatio.buckets), in parts,
each only ever reached through its own prefix:

- `tiles/`: real-world maps' tiles, a file of 100 to 200 MB for each city
  (horatio.map_tiles). OpenStreetMap's data, which Horatio hands to anyone.

Without the setting there is no bucket: tiles stay in HORATIO_MAP_TILES_DIR.
"""

from horatio.buckets import Within, bucket
from horatio.config import get_settings


def tiles() -> Within | None:
    """Where real-world maps' tiles are kept: the bucket's tiles/ alone, or None when
    they stay in the folder."""
    name = get_settings().maps_bucket
    return Within(bucket(name), "tiles/") if name else None
