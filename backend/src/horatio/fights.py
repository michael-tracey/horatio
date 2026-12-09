"""The round tracker for a fight in a scene (issue #1369), by MET: VtM core pp. 276–282.

A fight goes in turns. Each turn is an everyman round, in which everyone acts, then
up to three Celerity rounds, in which only those fast enough act: Rapidity (Celerity
3) acts in the first, Fleetness (Celerity 5) in the second as well, and the elder
power Quickness in the third (core pp. 122, 214). Each round a character has one
standard and one simple action; one who gives up both gets +5 initiative in the next
round it has actions in, never more than +5 (p. 278). Whoever starts the fight takes
a surprise action first (p. 278). In one round a character can be targeted by at
most two Physical attacks, one Mental and one Social, whether or not they land
(p. 282).

Rounds are counted here, never timed. The Celerity rounds a character acts in come
from its sheet, and staff can set them on its card: Horatio doesn't know whether
the Blood to activate Celerity was spent this turn, or a power such as Clotho's
Gift that gives the same rounds.
"""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Literal

# The most attacks of each kind at one character in one round (core p. 282).
Attack = Literal["physical", "mental", "social"]
LIMITS: dict[Attack, int] = {"physical": 2, "mental": 1, "social": 1}
# The initiative a hold gives (core p. 278).
HOLD_BONUS = 5
# The everyman round, then the first, second and third Celerity rounds.
LAST_ROUND = 3
QUICKNESS = "Celerity: Quickness"


def celerity_rounds(celerity: int, quickness: bool = False) -> int:
    """How many Celerity rounds a character acts in with Celerity active, from its
    Celerity rating and whether it has Quickness: the first with Rapidity (3), the
    second too with Fleetness (5), and the third with Quickness."""
    return (celerity >= 3) + (celerity >= 5) + (quickness and celerity >= 5)


def sheet_celerity_rounds(traits: Iterable[tuple[str, str, int | None]]) -> int:
    """The Celerity rounds the sheet gives, from its (category, name, rating) rows."""
    rows = list(traits)
    celerity = max(
        (r or 0 for c, n, r in rows if c == "disciplines" and n == "Celerity"), default=0
    )
    quickness = any(n == QUICKNESS for _, n, _ in rows)
    return celerity_rounds(celerity, quickness)


def acts_in(round: int, rounds: int) -> bool:
    """Whether a character with this many Celerity rounds acts in the round: everyone
    in the everyman round (0), and in Celerity round n those with n or more."""
    return round == 0 or rounds >= round


def last_round(rounds: Sequence[int]) -> int:
    """The turn's last round: the last Celerity round anyone in the fight acts in."""
    return min(max(rounds, default=0), LAST_ROUND)


def round_name(round: int) -> str:
    return [
        "Everyman round",
        "First Celerity round",
        "Second Celerity round",
        "Third Celerity round",
    ][round]


@dataclass
class Card:
    """A character's part in the round now."""

    rounds: int
    acted: bool = False
    holding: bool = False
    bonus: bool = False
    physical: int = 0
    mental: int = 0
    social: int = 0


def leave_round(card: Card, round: int) -> Card:
    """The card once the round is over: its actions and the attacks at it start again.
    A character that held both actions gets the +5 for the next round it acts in; one
    that acted in this round has used any +5 it had; one with no actions in it keeps
    its +5 for the round it next acts in."""
    bonus = card.holding if acts_in(round, card.rounds) else card.bonus
    return Card(rounds=card.rounds, bonus=bonus)


def next_round(
    turn: int, round: int, rounds: Sequence[int], to: Literal["round", "turn"]
) -> tuple[int, int]:
    """The turn and round after this one: the next Celerity round if anyone acts in it,
    otherwise the everyman round of the next turn; with `to` "turn", the next turn
    whatever rounds are left."""
    if to == "round" and round < last_round(rounds):
        return turn, round + 1
    return turn + 1, 0


def over_limit(card: Card) -> list[Attack]:
    """The kinds of attack the card has had more of this round than the book allows."""
    return [kind for kind, most in LIMITS.items() if getattr(card, kind) > most]
