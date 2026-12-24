"""A scheduled game's venue as the troupe's members read it (horatio.venues, #1379),
on the game, at check-in, on the Play View for the night and on the game's page for
staff. The endpoints are with the game's (horatio.api.checkin) and the Play View's
(horatio.api.play)."""

import uuid
from typing import Literal

from pydantic import BaseModel, Field

from horatio import venues

Effect = Literal["remove_beast", "reminder", "status", "background"]


class GameVenueQualityOut(BaseModel):
    """One of an Elysium's qualities, and what it does at a game held there."""

    name: str
    text: str
    page: str | None
    # What it does at the game; None for nothing the game offers.
    effect: Effect | None


class GameVenueOut(BaseModel):
    name: str
    elysium: bool
    # Its prohibitions under the domain's courtesies, as staff keep them on the
    # location (Vol. II Issue 1 p. 130); "" for none written, or not an Elysium.
    prohibitions: str
    qualities: list[GameVenueQualityOut]


class VenueChoiceOut(BaseModel):
    """One of the troupe's locations a game can be held at, for staff."""

    id: uuid.UUID
    name: str
    elysium: bool
    # False for the one chosen already, if it isn't there on the day of the game (#1637).
    there: bool = True


class VenueIn(BaseModel):
    # One of the troupe's locations, or None.
    location_id: uuid.UUID | None = None
    # Without a location: a place named in free text, such as a hired hall, with no
    # effects. "" for none.
    venue_name: str = Field(default="", max_length=venues.VENUE_NAME)


class VenueCandidateOut(BaseModel):
    character_id: uuid.UUID
    character_name: str
    given: bool
    # Why it can't be given now; "" when it can.
    held_back: str


class VenueOfferOut(BaseModel):
    """An Elysium quality's gift to those at the game, for staff to confirm."""

    quality: str
    text: str
    page: str | None
    effect: Literal["status", "background"]
    # What it gives: "Courteous", "Fame +1".
    gives: str
    candidates: list[VenueCandidateOut]


class VenueGiveIn(BaseModel):
    quality: str = Field(min_length=1, max_length=120)
    character_ids: list[uuid.UUID] = Field(default_factory=list[uuid.UUID], max_length=500)


class VenueRefusedOut(BaseModel):
    character_name: str
    why: str


class VenueGivenOut(BaseModel):
    given: list[str]
    refused: list[VenueRefusedOut]


def venue_out(venue: venues.Venue | None) -> GameVenueOut | None:
    if venue is None:
        return None
    return GameVenueOut(
        name=venue.name,
        elysium=venue.elysium,
        prohibitions=venue.prohibitions,
        qualities=[
            GameVenueQualityOut(
                name=q.name,
                text=q.text,
                page=q.page,
                effect=q.at_game.effect if q.at_game else None,
            )
            for q in venue.qualities
        ],
    )


def offer_out(offer: venues.Offer) -> VenueOfferOut:
    at_game = offer.at_game
    effect: Literal["status", "background"] = (
        "status" if at_game.effect == "status" else "background"
    )
    return VenueOfferOut(
        quality=offer.quality.name,
        text=offer.quality.text,
        page=offer.quality.page,
        effect=effect,
        gives=at_game.status if effect == "status" else f"{at_game.trait} +{at_game.delta}",
        candidates=[
            VenueCandidateOut(
                character_id=c.character.id,
                character_name=c.character.name,
                given=c.given,
                held_back=c.held_back,
            )
            for c in offer.candidates
        ],
    )
