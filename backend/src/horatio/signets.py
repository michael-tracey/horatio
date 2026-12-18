"""A character's signet (#1475): the seal pressed into the wax of its letters. An
initial in one of a few ornate styles and a wax colour. Every character has one: until
its player or staff choose otherwise, the first letter of its name, the first style and
deep red wax. Kept in `Character.signet`, only where it differs from that.

It is offered only where the character's troupe uses letters (horatio.letters), and
changed by those who write its letters: its player (or those an NPC is assigned to) and
the troupe's running staff.

What a recipient may see of a letter's seal is the letter's business, not the signet's:
a letter under an alias or unsigned (#1474) never shows the real character's signet,
and one forged (#1495) shows the forged character's.
Each letter keeps the seal it was sent with (#1491, `Letter.seal`): changing the signet
changes the letters sent after, never those before."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session

from horatio import audit, letters
from horatio.models import Character, Letter, Troupe, User

Style = Literal["decorative", "gothic", "roman"]
Wax = Literal["red", "black", "green", "navy", "gold", "purple"]

STYLES: tuple[Style, ...] = ("decorative", "gothic", "roman")
WAXES: tuple[Wax, ...] = ("red", "black", "green", "navy", "gold", "purple")


class SignetChoice(BaseModel):
    """What its player or staff chose: each part None for the default."""

    model_config = ConfigDict(extra="forbid")

    initial: str | None = Field(default=None, max_length=1)
    style: Style | None = None
    wax: Wax | None = None

    @field_validator("initial")
    @classmethod
    def one_letter(cls, value: str | None) -> str | None:
        if value is None or value == "":
            return None
        if not value.isalpha():
            raise ValueError("The initial is one letter.")
        return value.upper()


class Signet(BaseModel):
    """A character's signet as it stands, the defaults filled in."""

    initial: str | None
    style: Style
    wax: Wax
    # Nothing chosen: all from the defaults.
    default: bool


def default_initial(name: str) -> str | None:
    """The first letter of the name, as a capital; None for a name with no letter."""
    return next((ch.upper() for ch in name if ch.isalpha()), None)


def of(character: Character) -> Signet:
    chosen = SignetChoice.model_validate(character.signet or {})
    return Signet(
        initial=chosen.initial or default_initial(character.name),
        style=chosen.style or STYLES[0],
        wax=chosen.wax or WAXES[0],
        default=chosen == SignetChoice(),
    )


class Seal(BaseModel):
    """A letter's seal as those it came to see it (#1477): an initial (None for a plain
    seal), its style and its wax."""

    initial: str | None
    style: Style
    wax: Wax


def seal_of(db: Session, letter: Letter) -> Seal:
    """The seal on a letter, as anyone who may read it sees it: the one pressed into it
    as it was sent (#1491), whatever its sender's signet is now. One not yet sent shows
    the seal it would go out under."""
    if letter.seal is not None:
        return Seal.model_validate(letter.seal)
    return sealing(db, letter)


def sealing(db: Session, letter: Letter) -> Seal:
    """The seal a letter goes out under. Under an alias (#1474), the alias's initial in
    the default style and wax; unsigned, a plain seal: never the real character's
    signet. Forged (#1495), the forged character's signet as it stands, as a letter
    from them would show it, or the default from its name where it is gone. Otherwise
    its sender's signet as it stands, or, where the sender is gone, the default from
    the name it went under."""
    if letter.forged_as_name is not None:
        forged = db.get(Character, letter.forged_as_id) if letter.forged_as_id else None
        if forged is None:
            return Seal(
                initial=default_initial(letter.forged_as_name), style=STYLES[0], wax=WAXES[0]
            )
        found = of(forged)
        return Seal(initial=found.initial, style=found.style, wax=found.wax)
    if letter.signature == letters.UNSIGNED:
        return Seal(initial=None, style=STYLES[0], wax=WAXES[0])
    if letter.signature == letters.ALIAS:
        return Seal(initial=default_initial(letter.alias or ""), style=STYLES[0], wax=WAXES[0])
    character = db.get(Character, letter.sender_id) if letter.sender_id else None
    if character is None:
        return Seal(initial=default_initial(letter.sender_name), style=STYLES[0], wax=WAXES[0])
    found = of(character)
    return Seal(initial=found.initial, style=found.style, wax=found.wax)


def press(db: Session, letter: Letter) -> None:
    """Keep the seal on a letter as it is sent (#1491), its alias or unsigned already
    chosen, so a later change to its sender's signet doesn't reach it."""
    letter.seal = sealing(db, letter).model_dump()


def troupes_using_letters(troupes: list[Troupe]) -> list[Troupe]:
    return [t for t in troupes if letters.settings_of(t).mode != letters.OFF]


def may_change(db: Session, user: User, character: Character, troupes: list[Troupe]) -> bool:
    """Whether `user` may change the character's signet: where one of its troupes uses
    letters, as its player or that troupe's running staff."""
    for troupe in troupes_using_letters(troupes):
        how = letters.writing(db, user, character, troupe)
        if how.as_player or how.on_behalf:
            return True
    return False


def change(db: Session, user: User, character: Character, chosen: SignetChoice) -> None:
    """Keep what was chosen, only where it differs from the default."""
    kept = chosen.model_dump(exclude_none=True)
    if kept.get("initial") == default_initial(character.name):
        kept.pop("initial")
    if kept.get("style") == STYLES[0]:
        kept.pop("style")
    if kept.get("wax") == WAXES[0]:
        kept.pop("wax")
    if kept == (character.signet or {}):
        return
    character.signet = kept
    found = of(character)
    audit.record(
        db,
        user,
        "letter.signet",
        character_id=character.id,
        initial=found.initial or "",
        style=found.style,
        wax=found.wax,
    )
