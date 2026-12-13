#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "pytest>=8",
#     "requests>=2.31",
#     "rich>=13",
#     "python-dotenv>=1.0",
#     "google-auth>=2.20",
#     "google-auth-oauthlib>=1.2",
# ]
# ///
"""The pure parts of tools/import_backstories.py (#1448): matching names to Doc titles,
and joining the two forms into one backstory. The Google and Horatio parts are checked
by hand.

    uv run tools/tests/test_import_backstories.py
"""

import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "import_backstories.py"
spec = importlib.util.spec_from_file_location("import_backstories", SCRIPT)
assert spec is not None and spec.loader is not None
tool = importlib.util.module_from_spec(spec)
sys.modules["import_backstories"] = tool
spec.loader.exec_module(tool)


# --- name matching ------------------------------------------------------------------------


def test_normalise_drops_case_accents_and_punctuation() -> None:
    assert tool.normalise("Hélène  d'Arcy — Long Form") == "helene d arcy long form"
    assert tool.normalise("ÆTHELRED_the-Unready") == "aethelred the unready"


def test_name_words_leave_out_little_words() -> None:
    assert tool.name_words("Agnes de la Croix") == ["Agnes", "Croix"]
    assert tool.name_words('Agnes "Red" Moreau') == ["Agnes", "Red", "Moreau"]
    assert tool.name_words("Seamus O'Brien") == ["Seamus", "O'Brien"]
    # Kept as written: Drive matches accents as typed.
    assert tool.name_words("Hélène") == ["Hélène"]
    # Nothing left but little words: the name itself.
    assert tool.name_words("The X") == ["The X"]
    assert tool.name_words("Bob Bob") == ["Bob"]


@pytest.mark.parametrize(
    ("title", "score"),
    [
        ("Agnes Moreau - Short Form", 3),
        ("agnes  moreau (long)", 3),
        ("Moreau, Agnes: backstory", 2),
        ("Agnès Moreau", 3),
        ("Agnes - notes", 1),
        ("Moreau family tree", 1),
        ("Old Marrow", 0),
        ("", 0),
    ],
)
def test_match_score(title: str, score: int) -> None:
    assert tool.match_score(title, "Agnes Moreau") == score


def test_a_word_of_two_letters_alone_is_no_match() -> None:
    assert tool.match_score("Edward's notes", "Ed Kowalski") == 0
    assert tool.match_score("Ed Kowalski long form", "Ed Kowalski") == 3


def test_ranked_puts_the_best_match_first_then_the_newest() -> None:
    doc = tool.Doc
    docs = [
        doc("1", "Agnes notes", "a", "2026-01-01", ""),
        doc("2", "Agnes Moreau short form", "a", "2025-01-01", ""),
        doc("3", "Something else", "a", "2026-06-01", ""),
        doc("4", "Agnes Moreau long form", "a", "2026-02-01", ""),
    ]
    assert [d.id for d in tool.ranked(docs, "Agnes Moreau")] == ["4", "2", "1"]


@pytest.mark.parametrize(
    ("title", "form"),
    [
        ("Agnes Moreau - Short Form", "short"),
        ("Agnes Moreau (long form)", "long"),
        ("Agnes Moreau full backstory", "long"),
        ("Agnes Moreau", None),
        ("Shortbread recipes", None),
    ],
)
def test_guess_form(title: str, form: str | None) -> None:
    assert tool.guess_form(title) == form


def test_drive_query_escapes_quotes_and_looks_only_at_docs() -> None:
    query = tool.drive_query(["Seamus", "O'Brien"])
    assert query == (
        "mimeType = 'application/vnd.google-apps.document' and trashed = false"
        " and (name contains 'Seamus' or name contains 'O\\'Brien')"
    )
    assert "\\\\" in tool.drive_query(["back\\slash"])


@pytest.mark.parametrize(
    ("answer", "kind", "index"),
    [
        ("2", "pick", 1),
        (" 3 ", "pick", 2),
        ("", "none", -1),
        ("0", "none", -1),
        ("/", "search", -1),
        ("S", "skip", -1),
    ],
)
def test_parse_choice(answer: str, kind: str, index: int) -> None:
    assert tool.parse_choice(answer, 3) == tool.Choice(kind, index)


@pytest.mark.parametrize("answer", ["4", "-1", "x", "1.5"])
def test_parse_choice_refuses_what_is_not_on_the_list(answer: str) -> None:
    assert tool.parse_choice(answer, 3) is None


# --- joining the forms ---------------------------------------------------------------------


def test_the_short_form_comes_first_each_under_its_own_heading() -> None:
    joined = tool.join_forms("Born in 1890.\n", "\n# Childhood\n\nIn Dublin.\n\n## Later\n\nRain.")
    assert joined == (
        "# Short form\n\nBorn in 1890.\n\n"
        "# Long form\n\n## Childhood\n\nIn Dublin.\n\n### Later\n\nRain.\n"
    )


def test_a_form_not_given_or_empty_is_left_out() -> None:
    assert tool.join_forms(None, "In Dublin.") == "# Long form\n\nIn Dublin.\n"
    assert tool.join_forms("Born.", "  \n") == "# Short form\n\nBorn.\n"
    assert tool.join_forms(None, None) == ""


def test_demoting_headings_leaves_code_alone_and_stops_at_six() -> None:
    text = "# One\n```\n# not a heading\n```\n###### Six\n#hashtag\n   ## Indented\n    # code"
    assert tool.demote_headings(text) == (
        "## One\n```\n# not a heading\n```\n###### Six\n#hashtag\n   ### Indented\n    # code"
    )
    assert tool.demote_headings("~~~\n# in\n~~~\n# out") == "~~~\n# in\n~~~\n## out"


def test_pictures_carried_as_data_are_left_out() -> None:
    markdown = (
        "Before.\n\n![][image1]\n\nAfter ![a cat](data:image/png;base64,AAAA) end.\n\n"
        "[image1]: <data:image/png;base64,iVBORw0KGgo=>\n"
        "[link]: https://example.com\n"
    )
    text, count = tool.strip_embedded_images(markdown)
    assert count == 2
    assert "data:" not in text and "image1" not in text
    assert text == "Before.\n\nAfter  end.\n\n[link]: https://example.com"


def test_combine_replaces_or_appends() -> None:
    assert tool.combine("Old.\n\n", "New.\n", "replace") == "New.\n"
    assert tool.combine("Old.\n\n", "New.\n", "append") == "Old.\n\nNew.\n"
    assert tool.combine("  ", "New.\n", "append") == "New.\n"
    with pytest.raises(ValueError):
        tool.combine("Old.", "New.", "skip")


# --- a dry run writes nothing --------------------------------------------------------------


def test_a_dry_run_refuses_every_write_to_a_character() -> None:
    horatio = tool.Horatio("http://horatio.invalid", dry_run=True)
    with pytest.raises(tool.WriteRefused):
        horatio.call("PUT", "/characters/x/backstory", {"text": "", "version": 0})
    with pytest.raises(tool.WriteRefused):
        horatio.call("POST", "/characters/x/backstory/import", {"text": "", "version": 0})
    with pytest.raises(tool.WriteRefused):
        horatio.call("PUT", "/characters/x/backstory/draft", {"text": "", "based_on": 0})
    # Only signing in and out, and switching on custodian access for the sign-in.
    assert set(tool.SESSION_PATHS) == {
        "/auth/login",
        "/auth/second-step",
        "/auth/logout",
        "/custodian-access",
    }


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
