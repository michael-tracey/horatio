import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from horatio.models.base import Record


class Letter(Record):
    """A letter from one character to one or more others of a troupe, written in
    Horatio (#1473, horatio.letters). Every letter is its own: a reply is a new letter
    that names the one it answers (`reply_to_id`), never a thread.

    `state` is where it stands: a `draft` its writer is still working on, `waiting`
    for a storyteller's approval, `refused` by one, `queued` to be delivered as the
    troupe's delivery setting says, `delivered`, `stopped` by staff before delivery
    (returned to the sender with their note), or `returned` because none of its
    recipients could have it. Staff can hold one not yet delivered (`held_at`), with a
    note to its sender, and release it later. A letter sent by a player character's
    player `counts` against the troupe's allowance; one refused, stopped or returned
    gives its letter back.

    #1474's touches: written in one of its sender's `language`s (read only by
    characters who know it), signed as one of its Alternate Identities (`alias`) or
    unsigned, `sealed` (with a description), and sent by one of its Retainers
    (`courier_id`). Before delivery staff can, as story, break its seal, or waylay its
    courier: the letter `lost` (never delivered, and not given back) or late (held
    until `late_until`, or the next batch).

    #1494: hidden away by its sender with a letter award (horatio.letter_awards), to
    be delivered on a date (`hidden_until`) or when staff say (`hidden_trigger`), with
    how it is hidden (`hidden_how`). Until then nothing of it reaches its recipients;
    staff can deliver it, change its trigger, or end it (`ended`: found and destroyed,
    say).

    #1496: secret writing with a letter award, a part in cipher or invisible ink
    (`secret`) beneath what anyone can read, and how it is hidden (`secret_method`).
    Only those staff say read it (`LetterSecretReader`); staff and its sender's side
    always do.

    #1495: forged, with a letter award, as another character of the troupe
    (`forged_as_id`, with its name kept in `forged_as_name`), and how it was forged
    (`forged_how`). Its recipients see the forged name and seal; `sender_id` stays the
    character who really wrote it, for its sender's side and staff."""

    __tablename__ = "letters"
    __table_args__ = (
        CheckConstraint(
            "state in ('draft', 'waiting', 'refused', 'queued', 'delivered', 'stopped',"
            " 'returned', 'lost', 'ended')",
            name="state",
        ),
        CheckConstraint(
            "hidden_trigger is null or hidden_trigger = 'staff'"
            " or (hidden_trigger = 'date' and hidden_until is not null)",
            name="hidden",
        ),
        CheckConstraint("signature in ('character', 'alias', 'unsigned')", name="signature"),
        CheckConstraint("waylaid is null or waylaid in ('lost', 'late')", name="waylaid"),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    # Who it is from: the character, with its name kept, so the letter still reads
    # properly once the character is deleted.
    sender_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL"), index=True
    )
    sender_name: Mapped[str]
    # Who wrote it: the character's player, the person an NPC is assigned to, or staff
    # writing on the character's behalf (`on_behalf`).
    written_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    on_behalf: Mapped[bool] = mapped_column(default=False, server_default="false")
    subject: Mapped[str] = mapped_column(default="", server_default="")
    body: Mapped[str] = mapped_column(default="", server_default="")
    state: Mapped[str]
    # The letter it answers, which a reply quotes and links back to.
    reply_to_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("letters.id", ondelete="SET NULL"), index=True
    )
    # When it was sent (what the allowance counts by), when it was ready to go out
    # (sent, or approved), and when it went out.
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    queued_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    counts: Mapped[bool] = mapped_column(default=False, server_default="false")
    # The storyteller who approved it, where the troupe asks for approval.
    decided_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Held by staff before delivery, and by whom.
    held_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    held_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # What staff said to its sender: why it was refused, held or stopped.
    note: Mapped[str | None]
    # Refused, stopped or returned: when, and by whom (None for Horatio).
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # #1474. The language it is written in; None for the troupe's everyday tongue.
    language: Mapped[str | None]
    # Signed by the character, as one of its Alternate Identities (`alias`, by the
    # name on its sheet), or not at all.
    signature: Mapped[str] = mapped_column(default="character", server_default="character")
    alias: Mapped[str | None]
    sealed: Mapped[bool] = mapped_column(default=False, server_default="false")
    seal_description: Mapped[str | None]
    # The seal pressed into it as it was sent (#1491, horatio.signets): {"initial",
    # "style", "wax"}, the alias and unsigned rules already applied, so a later change to
    # the sender's signet leaves it as it was. None until sent.
    seal: Mapped[dict[str, str | None] | None] = mapped_column(JSONB)
    # The Retainer carrying it, with its name kept.
    courier_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("retainers.id", ondelete="SET NULL")
    )
    courier_name: Mapped[str | None]
    # Its seal broken by staff before delivery, with a note only staff read.
    seal_broken_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    seal_broken_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    seal_note: Mapped[str | None]
    # Its courier waylaid: `lost` or `late`, and what its sender was told.
    waylaid: Mapped[str | None]
    waylaid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    waylaid_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    waylaid_message: Mapped[str | None]
    # Late: not delivered before this time.
    late_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # #1494. Hidden: delivered on `hidden_until` ("date") or when staff say ("staff");
    # and how it is hidden (where, who holds it), for its sender's side and staff.
    hidden_trigger: Mapped[str | None]
    hidden_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    hidden_how: Mapped[str | None]
    # #1496. Secret writing: its words (None: there is none; empty, a draft not yet
    # written), and how it is hidden (a cipher, invisible ink), for its sender's side
    # and staff.
    secret: Mapped[str | None]
    secret_method: Mapped[str | None]
    # #1495. Forged as another character, with its name kept, and how it was forged
    # (a sample of handwriting, a copied seal, a scribe), for its sender's side and staff.
    forged_as_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL"), index=True
    )
    forged_as_name: Mapped[str | None]
    forged_how: Mapped[str | None]


class LetterRecipient(Record):
    """A character a letter is to. Its name is kept, as the sender's is. Delivered,
    and once its player (or those its NPC is assigned to) opened it, read; or returned
    to the sender unread, the character having met Final Death or retired before the
    letter went out.

    A reply to a letter under an alias (#1474) goes to its real sender, written to the
    alias (`shown_as`): its writer sees only the alias. A character can be a letter's
    recipient twice, once by its name and once by an alias.

    Burned by its character (#1498), where the troupe lets characters destroy letters:
    gone for that character and those who speak for it, and kept for staff, with when
    and by whom. Its other recipients and its sender keep theirs.

    Passed on in a package (#1497, horatio.letter_packages): a character it came to
    encloses it in a letter of its own, and once that arrives the letter is gone from it
    (`passed_at`), and its package's recipient holds it by a row of its own, which names
    the package it came in (`via_letter_id`). Its sender and other recipients never
    see that row; staff do."""

    __tablename__ = "letter_recipients"
    __table_args__ = (
        Index(
            "uq_letter_recipients_letter_id",
            "letter_id",
            "character_id",
            text("coalesce(shown_as, '')"),
            text("coalesce(via_letter_id, '00000000-0000-0000-0000-000000000000'::uuid)"),
            unique=True,
        ),
        CheckConstraint("returned_why in ('final_death', 'retired')", name="returned_why"),
    )

    letter_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("letters.id", ondelete="CASCADE"), index=True
    )
    character_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("characters.id", ondelete="SET NULL"), index=True
    )
    character_name: Mapped[str]
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    returned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    returned_why: Mapped[str | None]
    shown_as: Mapped[str | None]
    burned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    burned_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # #1497: the package it came in, for one passed on; and when this character passed
    # it on in a package of its own, once that arrived.
    via_letter_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("letters.id", ondelete="SET NULL"), index=True
    )
    passed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class LetterSecretReader(Record):
    """One of a letter's recipients and its secret writing (#1496): given the key by
    its writer (`named`), and able to read it once staff say so (`allowed_at`), `how`:
    holding the key, having found it, or having broken it."""

    __tablename__ = "letter_secret_readers"
    __table_args__ = (
        UniqueConstraint("letter_id", "character_id"),
        CheckConstraint("how is null or how in ('key', 'found', 'broke')", name="how"),
        CheckConstraint("(allowed_at is null) = (how is null)", name="allowed"),
    )

    letter_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("letters.id", ondelete="CASCADE"), index=True
    )
    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    named: Mapped[bool] = mapped_column(default=False, server_default="false")
    how: Mapped[str | None]
    allowed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    allowed_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class LetterGrant(Record):
    """Extra letters a storyteller gave one character for one period of the troupe's
    allowance (the cycle or week that began at `period_start`), with a reason, as
    allowance adjustments give downtime actions."""

    __tablename__ = "letter_grants"

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    period_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    count: Mapped[int]
    reason: Mapped[str]
    granted_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))


class LetterAward(Record):
    """A power over letters a storyteller awarded a character from its downtime
    (#1494, horatio.letter_awards), as a downtime effect. `kind` says which: "hide", to
    hide a letter away; "secret", secret writing (#1496). Good for one letter, until
    the troupe's next cycle opens; `letter_id` is the letter it went on, once sent."""

    __tablename__ = "letter_awards"

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str]
    # The response staff awarded it from; undoing it there removes it.
    response_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("responses.id", ondelete="CASCADE"), index=True
    )
    awarded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    awarded_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    letter_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("letters.id", ondelete="SET NULL"), index=True
    )


class LetterExamination(Record):
    """What staff found when a character examined a letter it holds, as a downtime
    action (#1495, horatio.letter_examinations), recorded from that action's response:
    `nothing`, a `forgery`, or its true `writer` (with the name found kept). It shows
    on the letter for that character alone."""

    __tablename__ = "letter_examinations"
    __table_args__ = (
        CheckConstraint("finding in ('nothing', 'forgery', 'writer')", name="finding"),
    )

    troupe_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("troupes.id"), index=True)
    letter_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("letters.id", ondelete="CASCADE"), index=True
    )
    character_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("characters.id", ondelete="CASCADE"), index=True
    )
    # The response it was found from: one finding each; undoing it there removes it.
    response_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("responses.id", ondelete="CASCADE"), unique=True
    )
    finding: Mapped[str]
    writer_name: Mapped[str | None]
    found_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
