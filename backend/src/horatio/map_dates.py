"""When something is on a troupe's maps, and how faded it is (#1637).

A location, a labelled point, a district, a domain claim and a feeding territory's shape
can each have a day it begins, a day it ends, and a fade: the days before its end over
which it grows fainter on the map. Each is staff's to set and to leave out. With no dates
it is always there, and nothing fades for its age alone.

It is there from its first day until its end date, on which it is gone; it is kept, as
history, for staff. The days are the troupe's own (`troupe_zones.rule_day`). Every
function here is asked about a day, today or any other, and reads nothing else, so that
whatever has dates can use them.
"""

from dataclasses import dataclass
from datetime import date
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from horatio.models import Location, MapArea, MapPin

# To come: not yet begun.
When = Literal["now", "ended", "to_come"]
# The longest fade: ten years.
MOST_FADE = 3650
# The database's checks on the three.
ENDS_AFTER_START = "starts_on is null or ends_on is null or ends_on >= starts_on"
FADES_TO_ITS_END = "fade_days is null or (fade_days > 0 and ends_on is not null)"


@dataclass(frozen=True)
class Dates:
    """The dates of something that doesn't keep them so itself, such as one whose end is
    worked out from its beginning."""

    starts_on: date | None = None
    ends_on: date | None = None
    fade_days: int | None = None


type Dated = "Location | MapArea | MapPin | Dates"


def when(thing: Dated, on: date) -> When:
    """Whether it is there on the day, has ended by then, or is still to come."""
    if thing.ends_on is not None and thing.ends_on <= on:
        return "ended"
    if thing.starts_on is not None and thing.starts_on > on:
        return "to_come"
    return "now"


def there(thing: Dated, on: date) -> bool:
    """Begun by that day and not ended: it ends on its end date."""
    return when(thing, on) == "now"


def ended(thing: Dated, on: date) -> bool:
    return when(thing, on) == "ended"


def fade(ends_on: date | None, fade_days: int | None, on: date) -> float:
    """How faded something is on the day, from 0, not at all, to 1, at its end: evenly
    over the `fade_days` before it ends. Never, with no end or no fade."""
    if ends_on is None or not fade_days:
        return 0.0
    left = (ends_on - on).days
    return min(1.0, max(0.0, 1 - left / fade_days))


def problem(
    starts_on: date | None, ends_on: date | None, fade_days: int | None, what: str = "It"
) -> str | None:
    """Why the dates can't be kept, if they can't."""
    if starts_on is not None and ends_on is not None and ends_on < starts_on:
        return f"{what} ends after it begins."
    if fade_days is not None and ends_on is None:
        return "Something that fades has an end date: give one, or no fade."
    if fade_days is not None and not 1 <= fade_days <= MOST_FADE:
        return f"A fade lasts from 1 to {MOST_FADE} days."
    return None
