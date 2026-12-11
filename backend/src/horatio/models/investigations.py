import uuid

from sqlalchemy import CheckConstraint, ForeignKey
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class IdentityTest(Record):
    """The Storyteller's secret test of an investigation into an Alternate Identity
    (Vol. II Issue 1 p. 88; horatio.identity_investigations): Mental + Investigation
    against Mental + Subterfuge, once the investigator has spent the actions they
    chose. It uses up the actions counted toward it. The cover holds, or it's broken.
    Running staff only ever see it."""

    __tablename__ = "identity_tests"
    __table_args__ = (CheckConstraint("result in ('holds', 'broken')", name="result"),)

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    investigator_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    target_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    # The identity by its name on the target's sheet ("" for one held without a
    # name); None when staff said there was none to find.
    identity: Mapped[str | None]
    # holds | broken
    result: Mapped[str]
    # The actions it used up, and the identity's dots then.
    actions: Mapped[int]
    dots: Mapped[int | None]
    # The response staff recorded it on, and its cycle.
    response_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("responses.id", ondelete="SET NULL")
    )
    cycle_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("downtime_cycles.id", ondelete="SET NULL")
    )
    tested_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))


class IdentityInvestigation(Record):
    """A downtime action that staff count toward investigating a character's
    Alternate Identity (horatio.identity_investigations): on its response, which of
    the target's identities (or none, when there's nothing to find), and how many
    actions it counts for. Until a test uses it up (`test_id`), it adds to the tally
    of its investigator against that identity, across cycles."""

    __tablename__ = "identity_investigations"
    __table_args__ = (CheckConstraint("actions > 0", name="actions"),)

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    response_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("responses.id", ondelete="CASCADE"), unique=True
    )
    cycle_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("downtime_cycles.id", ondelete="CASCADE"), index=True
    )
    investigator_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    target_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    identity: Mapped[str | None]
    actions: Mapped[int]
    test_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("identity_tests.id", ondelete="SET NULL"), index=True
    )
    counted_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
