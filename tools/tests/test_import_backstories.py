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
joining the two forms into one backstory, and trimming Horatio's address (#1450). The
Google and Horatio parts are checked by hand.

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
        # As named in the user's Drive (#1450).
        ("long-form- Erin Yesse", "long"),
        ("Erin Yesse - Short Form - 29/05/2024 12:36pm", "short"),
        ("Erin Yesse shortform", "short"),
        ("Erin Yesse LongForm", "long"),
        ("Agnes Moreau", None),
        ("Shortbread recipes", None),
    ],
)
def test_guess_form(title: str, form: str | None) -> None:
    assert tool.guess_form(title) == form


doc = tool.Doc


def test_the_titles_settle_both_forms() -> None:
    long = doc("1", "long-form- Erin Yesse", "a", "2025-08-05", "")
    short = doc("2", "Erin Yesse - Short Form - 29/05/2024 12:36pm", "a", "2024-05-29", "")
    assert tool.forms_from_titles([long, short]) == (short, long)


def test_the_titles_settle_one_form_alone() -> None:
    short = doc("2", "Erin Yesse - Short Form", "a", "2024-05-29", "")
    assert tool.forms_from_titles([short]) == (short, None)


def test_with_both_forms_found_a_doc_that_is_neither_is_left_out() -> None:
    long = doc("1", "long-form- Evalda Sruoga", "a", "2025-12-22", "")
    short = doc("2", "Evalda Sruoga - Short Form - 14/05/2024 06:49pm", "a", "2024-05-14", "")
    story = doc("3", "The Trial of Snakes - Evalda", "b", "2025-11-27", "")
    assert tool.forms_from_titles([long, short, story]) == (short, long)


def test_the_titles_leave_it_to_the_person_when_in_doubt() -> None:
    short = doc("1", "Erin Yesse - Short Form", "a", "2024-05-29", "")
    newer = doc("2", "Erin Yesse - Short Form (redone)", "a", "2025-01-01", "")
    plain = doc("3", "Erin Yesse", "a", "2025-01-01", "")
    long = doc("4", "Erin Yesse long form", "a", "2025-08-05", "")
    assert tool.forms_from_titles([short, newer, long]) is None  # two short forms
    assert tool.forms_from_titles([short, plain]) is None  # the plain one may be the long
    assert tool.forms_from_titles([plain]) is None
    assert tool.forms_from_titles([]) is None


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


# Shaped as the user's own forms are, as Drive exports them as Markdown (#1450).
SHORT_FORM = """## Land of the Sky LARP Short Background \\- Erin Yesse

| Player Name | Amber |
| :---- | :---- |
| **Character Name** | Erin Yesse |
| **Clan / Bloodline** | Brujah |
| **Email** | someone@example.com |
| **Submitted** | 29/05/2024 12:36pm |
| **Primary?** | Primary |

**Lines and Veils**  
Nothing beyond the defaults.

**Is your character on a path, other than the path of Humanity? If so, what is it?**

**Tell us about your mortal life**  
Grew up in Eugene.

## Ancilla Questions (Only relevant if you picked “Ancilla”)

**Once you gained respect, what was your unlife like?**

## Wrapping Up 

**What is your publicly accessible background information for mortals?**  
Protest gear in every photo.
"""

LONG_FORM = """LotsLarp Long Form Character Background

| Character | Erin Yesse |
| :---- | :---- |
| Date Submitted | 10/06/2024 06:52pm |
| Email | someone@example.com |
| Year Embraced | 1999 |

## The Basics:

**Prey Exclusion**:  young women

## Neonate Questions:

## (You would have answered this section if you were planning on playing a neonate)

**What law of your sect did you have the most trouble adapting to?**  
All of it.

**Are there any aspects of your character you would like to immediately stand out to others?**

| Aloof  / Friendly | In between |
| :---- | :---: |
| **Bold /Timid** |  Very (A) |
"""


def test_the_forms_are_tidied_into_one_backstory() -> None:
    assert tool.join_forms(SHORT_FORM, LONG_FORM) == (
        "# Short form\n\n*Submitted 29/05/2024 12:36pm*\n\n"
        "- **Clan / Bloodline:** Brujah\n- **Primary?** Primary\n\n"
        "## Lines and Veils\n\nNothing beyond the defaults.\n\n"
        "## Tell us about your mortal life\n\nGrew up in Eugene.\n\n"
        "## Wrapping Up\n\n"
        "### What is your publicly accessible background information for mortals?\n\n"
        "Protest gear in every photo.\n\n"
        "# Long form\n\n*Submitted 10/06/2024 06:52pm*\n\n- **Year Embraced:** 1999\n\n"
        "## The Basics\n\n**Prey Exclusion**:  young women\n\n"
        "## Neonate Questions\n\n"
        "*(You would have answered this section if you were planning on playing a neonate)*\n\n"
        "### What law of your sect did you have the most trouble adapting to?\n\nAll of it.\n\n"
        "### Are there any aspects of your character you would like to immediately stand out"
        " to others?\n\n- **Aloof  / Friendly:** In between\n- **Bold /Timid:** Very (A)\n"
    )


def test_tidying_never_keeps_the_players_email_or_name() -> None:
    joined = tool.join_forms(SHORT_FORM, LONG_FORM)
    assert "@" not in joined
    assert "Amber" not in joined


def test_a_form_of_another_kind_comes_through_as_written() -> None:
    text = "# Childhood\n\nIn Dublin, **in the rain**.\n\n## Later\n\n- one\n- two"
    assert tool.tidy_form(text) == (text, None)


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


# --- Horatio's address (#1450) ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("typed", "address"),
    [
        ("https://horatio.example.com", "https://horatio.example.com"),
        ("https://horatio.example.com/", "https://horatio.example.com"),
        ("  http://localhost:5173  ", "http://localhost:5173"),
        ("HTTPS://Horatio.Example.COM", "https://horatio.example.com"),
        ("http://[::1]:8000/", "http://[::1]:8000"),
    ],
)
def test_an_address_alone_is_kept(typed: str, address: str) -> None:
    assert tool.horatio_address(typed) == (address, False)


@pytest.mark.parametrize(
    ("typed", "address"),
    [
        # What was pasted in #1450: every call went to the login endpoint.
        ("https://horatio.lotslarp.org/api/auth/login?", "https://horatio.lotslarp.org"),
        ("https://horatio.example.com/api", "https://horatio.example.com"),
        ("https://horatio.example.com/api/", "https://horatio.example.com"),
        ("http://localhost:5173/troupes/abc/characters", "http://localhost:5173"),
        ("https://horatio.example.com?next=/home", "https://horatio.example.com"),
        ("https://horatio.example.com/#/sheet", "https://horatio.example.com"),
        ("https://horatio.example.com:8443/login?x=1#y", "https://horatio.example.com:8443"),
        ("https://me:secret@horatio.example.com", "https://horatio.example.com"),
        # Without a scheme: https://, or http:// on this machine.
        ("horatio.lotslarp.org", "https://horatio.lotslarp.org"),
        ("horatio.example.com/api", "https://horatio.example.com"),
        ("localhost:5173", "http://localhost:5173"),
        ("127.0.0.1:8000/api", "http://127.0.0.1:8000"),
    ],
)
def test_a_path_query_or_fragment_is_dropped_and_said(typed: str, address: str) -> None:
    assert tool.horatio_address(typed) == (address, True)


@pytest.mark.parametrize(
    "typed",
    [
        "ftp://horatio.example.com",
        "http:horatio.example.com",
        "//horatio.example.com",
        "",
    ],
)
def test_an_address_without_http_is_refused_with_an_example(typed: str) -> None:
    with pytest.raises(ValueError, match=r"http:// or https://.*https://horatio\.example\.com"):
        tool.horatio_address(typed)


def test_an_address_without_a_host_or_with_a_bad_port_is_refused() -> None:
    with pytest.raises(ValueError, match="no host"):
        tool.horatio_address("https://")
    with pytest.raises(ValueError, match="port"):
        tool.horatio_address("https://horatio.example.com:port")


class Answer:
    def __init__(self, status: int, body: object) -> None:
        self.status_code = status
        self.body = body

    def json(self) -> object:
        if isinstance(self.body, str):
            raise ValueError("not JSON")
        return self.body


@pytest.mark.parametrize(
    ("answer", "horatio"),
    [
        (Answer(200, {"status": "ok"}), True),
        (Answer(200, "<!doctype html><title>Some site</title>"), False),
        (Answer(404, {"detail": "Not Found"}), False),
        (Answer(200, {"status": "up"}), False),
    ],
)
def test_only_a_horatio_health_answer_is_horatio(
    monkeypatch: pytest.MonkeyPatch, answer: Answer, horatio: bool
) -> None:
    asked: list[str] = []

    def get(url: str, **_: object) -> Answer:
        asked.append(url)
        return answer

    monkeypatch.setattr(tool.requests, "get", get)
    problem = tool.Horatio.not_horatio("https://horatio.example.com")
    assert asked == ["https://horatio.example.com/api/health"]
    if horatio:
        assert problem is None
    else:
        assert problem is not None and "isn't Horatio" in problem


def test_a_host_that_cannot_be_reached_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    def get(url: str, **_: object) -> None:
        raise tool.requests.ConnectionError("refused")

    monkeypatch.setattr(tool.requests, "get", get)
    problem = tool.Horatio.not_horatio("http://localhost:5173")
    assert problem is not None and problem.startswith("Couldn't reach http://localhost:5173")


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
