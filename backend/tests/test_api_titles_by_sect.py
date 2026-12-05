"""Titles by sect: a troupe gives its sects' titles, each only to a character of its
sect, and its own titles may have a sect and give status."""

import uuid
from collections.abc import Callable
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from horatio import titles
from horatio.models import (
    Character,
    CharacterTitle,
    CharacterTrait,
    RuleSet,
    TraitCategory,
    TraitDefinition,
)
from tests.api_helpers import Troupe
from tests.conftest import load_rules
from tests.test_api_npcs_titles import make_npc, member


@pytest.fixture
def troupe(client_for: Callable[[], TestClient], session: Session) -> Troupe:
    return Troupe(client_for, session)


def limit(troupe: Troupe, sects: list[str]) -> None:
    response = troupe.lead.client.patch(f"/troupes/{troupe.id}", json={"allowed_sects": sects})
    assert response.status_code == 200, response.text


def npc_of(troupe: Troupe, name: str, sect: str | None) -> str:
    npc: str = make_npc(troupe, name)["id"]
    if sect is not None:
        rated = troupe.storyteller.client.put(
            f"/characters/{npc}/npc/ratings",
            json={"category": "sect", "name": sect, "rating": None},
        )
        assert rated.status_code == 200, rated.text
    return npc


def give(troupe: Troupe, character_id: str, names: list[str]) -> Any:
    return troupe.assistant.client.put(
        f"/troupes/{troupe.id}/characters/{character_id}/titles", json={"titles": names}
    )


def listed(troupe: Troupe) -> dict[str, dict[str, Any]]:
    response = troupe.assistant.client.get(f"/troupes/{troupe.id}/titles")
    assert response.status_code == 200, response.text
    return {t["name"]: t for t in response.json()["titles"]}


def add(troupe: Troupe, name: str, sect: str | None, status: list[str]) -> Any:
    return troupe.assistant.client.post(
        f"/troupes/{troupe.id}/titles", json={"name": name, "sect": sect, "status": status}
    )


def test_a_camarilla_troupe_lists_camarilla_titles_and_those_of_no_sect(troupe: Troupe) -> None:
    limit(troupe, ["Camarilla"])

    found = listed(troupe)

    assert (found["Prince"]["sect"], found["Prince"]["status"]) == (
        "Camarilla",
        ["Authority", "Commander", "Sovereign"],
    )
    assert found["Soldier"]["sect"] is None
    assert not {"Bishop", "Baron", "Abbot"} & set(found)
    response = troupe.assistant.client.get(f"/troupes/{troupe.id}/titles").json()
    assert response["sects"] == ["Camarilla"]
    choices = {c["name"]: c["sect"] for c in response["status_choices"]}
    assert (choices["Guardian"], choices["Authority"]) == ("Camarilla", "General")
    assert "Blessed" not in choices


def test_a_troupe_of_any_sect_lists_every_sects_titles(troupe: Troupe) -> None:
    found = listed(troupe)

    assert {found[n]["sect"] for n in ("Prince", "Bishop", "Baron", "Soldier")} == {
        "Camarilla",
        "Sabbat",
        "Anarch",
        None,
    }
    seneschal = found["Seneschal"]
    assert seneschal["while_absent"] == [
        {"title": "Prince", "status": ["Authority"], "note": seneschal["while_absent"][0]["note"]}
    ]
    assert set(found["Bishop"]["choose_one"]) == {"Blessed", "Enforcer"}


def test_the_troupes_titles_say_what_each_gives_or_why_not(troupe: Troupe) -> None:
    """Each title on the troupe's Titles page says what it is beyond its status: the
    title another name is for, why it gives none, its clan, or no rules yet (#340)."""
    found = listed(troupe)

    assert found["Master Harpy"]["alias_of"] == "Harpy"
    assert found["Master Harpy"]["status"] == ["Prominent", "Noble", "Guardian"]
    assert (found["Abbot"]["gives_none"], found["Abbot"]["page"]) == (
        "An Abbot gains no abiding status for the office.",
        "421",
    )
    assert (found["Pontifex"]["clan"], found["Pontifex"]["sect"]) == ("Tremere", None)
    assert (found["Trustee"]["no_rules_yet"], found["Trustee"]["status"]) == (True, [])
    plain = found["Prince"]
    assert (plain["alias_of"], plain["clan"], plain["gives_none"], plain["no_rules_yet"]) == (
        None,
        None,
        "",
        False,
    )


def test_a_title_goes_only_to_a_character_of_its_sect(troupe: Troupe) -> None:
    limit(troupe, ["Camarilla"])
    anarch = npc_of(troupe, "Baron Ruiz", "Anarch")
    nobody = npc_of(troupe, "Ghostly Figure", None)
    camarilla = member(troupe, "Elena")

    refused = give(troupe, anarch, ["Prince"])
    assert refused.status_code == 409
    assert refused.json()["detail"] == "Prince is a Camarilla title, and Baron Ruiz is Anarch."
    assert give(troupe, nobody, ["Prince"]).json()["detail"].endswith("has no sect.")
    # Another sect's title isn't one this troupe gives.
    assert give(troupe, camarilla, ["Bishop"]).status_code == 422
    # A title of no sect goes to anyone.
    assert give(troupe, anarch, ["Soldier"]).status_code == 200
    assert give(troupe, nobody, ["Soldier"]).status_code == 200
    assert give(troupe, camarilla, ["Prince", "Soldier"]).json() == {
        "titles": ["Prince", "Soldier"]
    }


def tab(troupe: Troupe, character_id: str) -> dict[str, Any]:
    """The character's titles as its Status & Titles tab has them, for staff."""
    response = troupe.storyteller.client.get(f"/characters/{character_id}/titles")
    assert response.status_code == 200, response.text
    return response.json()


def from_titles(troupe: Troupe, character_id: str) -> list[str]:
    """The status the character's active title gives it."""
    response = troupe.storyteller.client.get(f"/characters/{character_id}/status")
    assert response.status_code == 200, response.text
    return sorted(d["name"] for d in response.json()["derived"] if d["kind"] == "title")


def stock_npc(troupe: Troupe, name: str) -> str:
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npcs", json={"name": name, "npc_form": "stock"}
    )
    assert made.status_code == 201, made.text
    return str(made.json()["id"])


def test_staff_give_a_camarilla_npc_a_title_on_its_tab(troupe: Troupe) -> None:
    """#1243: staff give a sheeted NPC of the troupe's sect a title on its Status &
    Titles tab, as a player chooses one, and it gives the NPC its status."""
    limit(troupe, ["Camarilla"])
    vasquez = npc_of(troupe, "Prince Vasquez", "Camarilla")

    shown = tab(troupe, vasquez)
    assert (shown["acting"], shown["sect"]) == ("staff", "Camarilla")
    assert "Prince" in {c["name"] for c in shown["choices"] if c["open"]}
    took = troupe.storyteller.client.post(f"/characters/{vasquez}/titles", json={"name": "Prince"})

    assert took.status_code == 200, took.text
    assert [(h["name"], h["active"]) for h in took.json()["held"]] == [("Prince", True)]
    assert from_titles(troupe, vasquez) == ["Authority", "Commander", "Sovereign"]


def test_a_stock_npc_takes_a_sect_and_its_titles(troupe: Troupe) -> None:
    """#1243: a Stock NPC has no sheet, so it had no sect, and a title of a sect
    goes only to a character of that sect: it could hold none. Staff now choose its
    sect, as a sheeted NPC's, and give it that sect's titles."""
    limit(troupe, ["Camarilla"])
    krol = stock_npc(troupe, "Doorman Krol")
    assert give(troupe, krol, ["Sheriff"]).json()["detail"].endswith("has no sect.")

    chosen = troupe.storyteller.client.put(
        f"/characters/{krol}/npc/ratings",
        json={"category": "sect", "name": "Camarilla", "rating": None},
    )

    assert chosen.status_code == 200, chosen.text
    stock = troupe.storyteller.client.get(f"/characters/{krol}/npc/stock").json()
    assert stock["sect"] == "Camarilla"
    assert "Sheriff" in {c["name"] for c in tab(troupe, krol)["choices"]}
    assert give(troupe, krol, ["Sheriff"]).status_code == 200
    assert from_titles(troupe, krol) == ["Enforcer", "Privileged"]
    # Its sect is the one trait it holds: the rest is still its rating's.
    refused = troupe.storyteller.client.put(
        f"/characters/{krol}/npc/ratings",
        json={"category": "skills", "name": "Brawl", "rating": 1},
    )
    assert refused.status_code == 409


def sects_of(session: Session, character_id: str) -> list[tuple[str, str]]:
    """The character's sects, each with the splat of the rule set it is from."""
    session.expire_all()
    return sorted(
        (splat, name)
        for splat, name in session.execute(
            select(RuleSet.splat, TraitDefinition.name)
            .join(TraitCategory, TraitCategory.rule_set_id == RuleSet.id)
            .join(TraitDefinition, TraitDefinition.category_id == TraitCategory.id)
            .join(CharacterTrait, CharacterTrait.trait_definition_id == TraitDefinition.id)
            .where(TraitCategory.key == "sect", CharacterTrait.character_id == character_id)
        )
    )


def choose_sect(troupe: Troupe, npc: str, sect: str) -> None:
    chosen = troupe.storyteller.client.put(
        f"/characters/{npc}/npc/ratings", json={"category": "sect", "name": sect, "rating": None}
    )
    assert chosen.status_code == 200, chosen.text


def change_kind(troupe: Troupe, npc: str, kind: str) -> None:
    changed = troupe.storyteller.client.put(
        f"/characters/{npc}/npc/stock",
        json={"npc_kind": kind, "rating": 2, "specializations": [], "notes": ""},
    )
    assert changed.status_code == 200, changed.text


@pytest.mark.usefixtures("ghoul_rules")
def test_a_stock_npc_changed_between_ghoul_and_vampire_keeps_one_sect(
    troupe: Troupe, session: Session
) -> None:
    """#1291: its sect was the old kind's rule set's, and choosing another gave it a
    second. It now takes the new rule set's sect of the same name."""
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npcs",
        json={"name": "Renfield", "npc_form": "stock", "npc_kind": "ghoul"},
    )
    assert made.status_code == 201, made.text
    renfield = made.json()["id"]
    choose_sect(troupe, renfield, "Camarilla")
    assert give(troupe, renfield, ["Sheriff"]).status_code == 200

    change_kind(troupe, renfield, "vampire")

    assert sects_of(session, renfield) == [("vampire", "Camarilla")]
    assert [(h["name"], h["out_of_sect"]) for h in tab(troupe, renfield)["held"]] == [
        ("Sheriff", False)
    ]
    choose_sect(troupe, renfield, "Sabbat")
    assert sects_of(session, renfield) == [("vampire", "Sabbat")]
    stock = troupe.storyteller.client.get(f"/characters/{renfield}/npc/stock").json()
    assert stock["sect"] == "Sabbat"
    assert give(troupe, renfield, ["Bishop"]).status_code == 200

    change_kind(troupe, renfield, "ghoul")
    assert sects_of(session, renfield) == [("ghoul", "Sabbat")]


@pytest.mark.usefixtures("ghoul_rules")
def test_choosing_a_sect_drops_a_second_one_left_by_the_old_kind(
    troupe: Troupe, session: Session
) -> None:
    """#1291: an NPC changed before the fix holds the old rule set's sect beside its
    own. Choosing a sect replaces both."""
    made = troupe.storyteller.client.post(
        f"/troupes/{troupe.id}/npcs",
        json={"name": "Old Renfield", "npc_form": "stock", "npc_kind": "ghoul"},
    )
    assert made.status_code == 201, made.text
    renfield = made.json()["id"]
    choose_sect(troupe, renfield, "Camarilla")
    # As set_stock left it: a vampire still holding the ghoul rule set's sect.
    npc = session.get_one(Character, uuid.UUID(renfield))
    npc.npc_kind, npc.splat = "vampire", "vampire"
    sabbat = session.scalars(
        select(TraitDefinition.id)
        .join(TraitCategory, TraitDefinition.category_id == TraitCategory.id)
        .join(RuleSet, TraitCategory.rule_set_id == RuleSet.id)
        .where(
            RuleSet.splat == "vampire",
            TraitCategory.key == "sect",
            TraitDefinition.name == "Sabbat",
        )
    ).one()
    session.add(CharacterTrait(character_id=npc.id, trait_definition_id=sabbat))
    session.flush()
    assert sects_of(session, renfield) == [("ghoul", "Camarilla"), ("vampire", "Sabbat")]

    choose_sect(troupe, renfield, "Anarch")

    assert sects_of(session, renfield) == [("vampire", "Anarch")]


def test_the_migration_gives_each_character_one_sect_of_its_own_rule_set(
    engine: Engine, alembic_config: Config
) -> None:
    """#1291: a sect from another rule set goes to the character's own rule set's sect
    of that name, where it holds none there; otherwise it goes."""
    command.downgrade(alembic_config, "0294")
    user, troupe, rule_set, category = uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    moved, doubled, lost = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    try:
        with engine.begin() as connection:

            def run(sql: str, **params: Any) -> Any:
                return connection.execute(text(sql), params)

            run(
                "insert into users (id, email, display_name, handle)"
                " values (:id, 'sects@example.com', 'Sects', 'sects')",
                id=user,
            )
            run(
                "insert into troupes (id, name, lead_user_id) values (:id, 'Sects', :lead)",
                id=troupe,
                lead=user,
            )
            run(
                "insert into rule_sets (id, key, splat, name, version)"
                " values (:id, 'old_kind_1291', 'old_kind_1291', 'Old kind', 1)",
                id=rule_set,
            )
            run(
                "insert into trait_categories (id, rule_set_id, key, name, group_name, position,"
                " rated) values (:id, :rule_set, 'sect', 'Sect', 'Sect', 0, false)",
                id=category,
                rule_set=rule_set,
            )
            old = {
                name: run(
                    "insert into trait_definitions (category_id, name) values (:category, :name)"
                    " returning id",
                    category=category,
                    name=name,
                ).scalar_one()
                for name in ("Camarilla", "Nowhere")
            }
            sabbat = run(
                "select d.id from trait_definitions d"
                " join trait_categories k on k.id = d.category_id"
                " join rule_sets r on r.id = k.rule_set_id"
                " where r.splat = 'vampire' and k.key = 'sect' and d.name = 'Sabbat'"
                " and d.troupe_id is null"
            ).scalar_one()
            for character, name, held in (
                (moved, "Moved", [old["Camarilla"]]),
                (doubled, "Doubled", [old["Camarilla"], sabbat]),
                (lost, "Lost", [old["Nowhere"]]),
            ):
                run(
                    "insert into characters (id, player_id, splat, name, kind, npc_kind, npc_form,"
                    " owner_troupe_id) values (:id, :player, 'vampire', :name, 'npc', 'vampire',"
                    " 'stock', :troupe)",
                    id=character,
                    player=user,
                    name=name,
                    troupe=troupe,
                )
                for definition in held:
                    run(
                        "insert into character_traits (character_id, trait_definition_id)"
                        " values (:character, :definition)",
                        character=character,
                        definition=definition,
                    )

        command.upgrade(alembic_config, "head")

        with engine.connect() as connection:
            found = connection.execute(
                text(
                    "select c.name, r.splat, d.name from character_traits ct"
                    " join characters c on c.id = ct.character_id"
                    " join trait_definitions d on d.id = ct.trait_definition_id"
                    " join trait_categories k on k.id = d.category_id"
                    " join rule_sets r on r.id = k.rule_set_id"
                    " where c.owner_troupe_id = :troupe order by c.name"
                ),
                {"troupe": troupe},
            ).all()
        assert [tuple(r) for r in found] == [
            ("Doubled", "vampire", "Sabbat"),
            ("Moved", "vampire", "Camarilla"),
        ]
    finally:
        command.upgrade(alembic_config, "head")
        with engine.begin() as connection:
            for sql in (
                "delete from character_traits where character_id in (:a, :b, :c)",
                "delete from characters where id in (:a, :b, :c)",
            ):
                connection.execute(text(sql), {"a": moved, "b": doubled, "c": lost})
            connection.execute(
                text("delete from trait_definitions where category_id = :id"), {"id": category}
            )
            connection.execute(
                text("delete from trait_categories where id = :id"), {"id": category}
            )
            connection.execute(text("delete from rule_sets where id = :id"), {"id": rule_set})
            connection.execute(text("delete from troupes where id = :id"), {"id": troupe})
            connection.execute(text("delete from users where id = :id"), {"id": user})
        load_rules(engine)


def test_an_npc_of_another_sect_holds_its_sects_titles(troupe: Troupe) -> None:
    """#1243: a Sabbat NPC in a Camarilla troupe can be a Bishop, as its catalogue has
    the Sabbat's traits (#1238), with the status the title gives in the Sabbat. A
    player's character of the Sabbat there still can't."""
    rook = member(troupe, "Rook", sect="Sabbat")
    limit(troupe, ["Camarilla"])
    alvaro = npc_of(troupe, "Bishop Alvaro", "Sabbat")

    choices = {c["name"] for c in tab(troupe, alvaro)["choices"]}
    assert {"Bishop", "Ductus", "Soldier"} <= choices
    assert not {"Prince", "Baron"} & choices
    assert give(troupe, alvaro, ["Ductus"]).status_code == 200
    took = troupe.storyteller.client.post(
        f"/characters/{alvaro}/titles", json={"name": "Bishop", "active": True}
    )
    assert took.status_code == 200, took.text
    assert not any(h["out_of_sect"] for h in took.json()["held"])
    # Blessed or Enforcer, chosen each game, and Ordained while the Archbishop is away (p. 419).
    assert from_titles(troupe, alvaro) == ["Blessed", "Enforcer", "Ordained"]
    holders = listed(troupe)["Bishop"]["holders"]
    assert [(h["character_name"], h["out_of_sect"]) for h in holders] == [("Bishop Alvaro", False)]

    refused = give(troupe, rook, ["Bishop"])
    assert refused.status_code == 422, refused.text
    assert "Bishop" not in {c["name"] for c in tab(troupe, rook)["choices"]}


def test_a_house_title_has_a_sect_and_gives_status(troupe: Troupe, session: Session) -> None:
    limit(troupe, ["Camarilla"])
    elena = member(troupe, "Elena")

    made = add(troupe, "Master of Elysium", "Camarilla", ["Guardian"])

    assert made.status_code == 201, made.text
    title = {t["name"]: t for t in made.json()["titles"]}["Master of Elysium"]
    assert (title["sect"], title["status"], title["house"]) == ("Camarilla", ["Guardian"], True)
    assert give(troupe, elena, ["Master of Elysium"]).status_code == 200
    # What #252 reads to give the holder its status.
    data = titles.title_data(session, uuid.UUID(troupe.id))
    assert (data["Master of Elysium"].sect, data["Master of Elysium"].status) == (
        "Camarilla",
        ("Guardian",),
    )
    assert data["Prince"].status == ("Authority", "Commander", "Sovereign")
    assert data["Bishop"].sect == "Sabbat"  # not narrowed to the troupe's sects
    assert listed(troupe)["Master of Elysium"]["holders"] == [
        {
            "character_id": elena,
            "character_name": "Elena",
            "sect": "Camarilla",
            "out_of_sect": False,
            "active": True,
        }
    ]


def test_a_house_title_gives_only_abiding_status_of_its_sect(troupe: Troupe) -> None:
    limit(troupe, ["Camarilla"])

    assert add(troupe, "Hound", "Camarilla", ["Blessed"]).json()["detail"] == (
        "Blessed is Sabbat status: only a Sabbat title gives it."
    )
    assert add(troupe, "Hound", "Camarilla", ["Loyal"]).status_code == 422  # fleeting
    assert (
        add(troupe, "Hound", "Sabbat", []).json()["detail"].endswith("does not give Sabbat titles.")
    )
    assert add(troupe, "Hound", None, ["Guardian"]).status_code == 422
    # With no sect, it can give general status.
    made = add(troupe, "Mayor's Liaison", None, ["Prominent"])
    assert made.status_code == 201, made.text
    assert listed(troupe)["Mayor's Liaison"]["sect"] is None


def test_changing_a_house_title_changes_it_for_all_who_hold_it(
    troupe: Troupe, session: Session
) -> None:
    add(troupe, "Master of Elysium", "Camarilla", ["Guardian"])
    elena = member(troupe, "Elena")
    marco = member(troupe, "Marco")
    give(troupe, elena, ["Master of Elysium"])
    give(troupe, marco, ["Master of Elysium"])
    path = f"/troupes/{troupe.id}/titles/Master of Elysium"

    changed = troupe.assistant.client.put(
        path, json={"sect": "Camarilla", "status": ["Guardian", "Prominent"]}
    )

    assert changed.status_code == 200, changed.text
    title = {t["name"]: t for t in changed.json()["titles"]}["Master of Elysium"]
    assert title["status"] == ["Guardian", "Prominent"]
    assert [h["character_name"] for h in title["holders"]] == ["Elena", "Marco"]
    data = titles.title_data(session, uuid.UUID(troupe.id))
    assert data["Master of Elysium"].status == ("Guardian", "Prominent")
    messages = [e["message"] for e in troupe.lead.client.get(f"/troupes/{troupe.id}/log").json()]
    assert messages[0] == (
        "assistant changed the title Master of Elysium: now Camarilla, giving Guardian, Prominent."
    )
    # Only a troupe's own titles change.
    assert (
        troupe.assistant.client.put(
            f"/troupes/{troupe.id}/titles/Prince", json={"sect": None, "status": []}
        ).status_code
        == 409
    )
    assert troupe.narrator.client.put(path, json={"status": []}).status_code == 403


def test_a_title_held_out_of_sect_is_kept_and_flagged(troupe: Troupe, session: Session) -> None:
    limit(troupe, ["Camarilla"])
    elena = member(troupe, "Elena")
    # Given before titles had sects.
    session.add(
        CharacterTitle(troupe_id=uuid.UUID(troupe.id), character_id=uuid.UUID(elena), name="Bishop")
    )
    session.commit()

    bishop = listed(troupe)["Bishop"]
    assert (bishop["offered"], bishop["holders"][0]["out_of_sect"]) == (False, True)
    roster = troupe.lead.client.get(f"/troupes/{troupe.id}/characters").json()
    assert (roster[0]["sect"], roster[0]["out_of_sect_titles"]) == ("Camarilla", ["Bishop"])

    # It stays while she is given others, and can be taken.
    assert give(troupe, elena, ["Bishop", "Harpy"]).json() == {"titles": ["Bishop", "Harpy"]}
    assert give(troupe, elena, ["Harpy"]).json() == {"titles": ["Harpy"]}
    assert "Bishop" not in listed(troupe)
