"""Where closed conversations' histories are kept (#1466, horatio.conversation_history):
a Cloud Storage bucket, not the database or the server's disk, so the nightly backups
(deploy/backup.sh.j2) don't grow with every channel closed.

It is a private bucket (`HORATIO_CONVERSATIONS_BUCKET`, horatio.buckets), whose files
Horatio hands to people only after checking they may see them; or, in development and
tests, a folder on disk standing in for it (`HORATIO_CONVERSATIONS_DIR`).

With neither set, there is nowhere to keep a history, so no conversation is closed:
those due wait, and the troupe's Discord settings say why.
"""

from pathlib import Path

from horatio.buckets import Folder, Storage, bucket
from horatio.config import get_settings


def storage() -> Storage | None:
    """Where histories are kept here: the bucket, or a folder standing in for it, or
    None when neither is set up."""
    settings = get_settings()
    if settings.conversations_bucket:
        return bucket(settings.conversations_bucket)
    if settings.conversations_dir:
        return Folder(Path(settings.conversations_dir))
    return None


NOT_SET_UP = (
    "Horatio has nowhere to keep closed conversations' histories here"
    " (HORATIO_CONVERSATIONS_BUCKET isn't set), so none is closed: those due wait."
)
