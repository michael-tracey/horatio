"""The bucket for what maps show (`HORATIO_MAPS_BUCKET`, #1607), so it doesn't fill the
server's disk and outlasts the server. One private bucket (horatio.buckets), in parts,
each only ever reached through its own prefix:

- `tiles/`: real-world maps' tiles, a file of 100 to 200 MB for each city
  (horatio.map_tiles). OpenStreetMap's data, which Horatio hands to anyone.
- `location-pictures/`: locations' pictures (horatio.location_pictures, #1608), each
  handed only to someone who may see it, asked anew for every request.

Without the setting there is no bucket: tiles stay in HORATIO_MAP_TILES_DIR, and
pictures in HORATIO_UPLOAD_DIR.
"""

from horatio import pictures
from horatio.buckets import Folder, Within, bucket
from horatio.config import get_settings

LOCATION_PICTURES = "location-pictures/"


def tiles() -> Within | None:
    """Where real-world maps' tiles are kept: the bucket's tiles/ alone, or None when
    they stay in the folder."""
    name = get_settings().maps_bucket
    return Within(bucket(name), "tiles/") if name else None


def location_pictures() -> Within | None:
    """Where locations' pictures are kept: the bucket's location-pictures/ alone, or None
    when they stay in the folder."""
    name = get_settings().maps_bucket
    return Within(bucket(name), LOCATION_PICTURES) if name else None


def location_pictures_folder() -> Folder | None:
    """The uploads folder's own location-pictures/: where they are kept without the
    bucket, and any from before it wait to be moved. None where pictures aren't set up."""
    root = pictures.upload_dir()
    return Folder(root / LOCATION_PICTURES) if root is not None else None
