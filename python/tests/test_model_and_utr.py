from ai_autotest_framework import lint_text, parse_text_model_file
from ai_autotest_framework.optimal import analyze_optimal, case_elements
from ai_autotest_framework.utr_obligations import (
    evaluate_obligations,
    extract_obligations,
    obligation_signal,
)

SOURCE = """# table: auth.login
title: Sign-in
role: guest
tags: smoke
path: Login (/login) -> Dashboard (/dashboard)

## tc1: Successful sign-in [AUTH-LOGIN-01] @smoke
- open the login page
- fill the email field | "user@example.com"
- click the sign-in button
  => the dashboard is visible [AUTH-LOGIN-01] | "ok"
"""


def test_parse_text_model_file_metadata_and_cases():
    parsed = parse_text_model_file(SOURCE, "auth.login.model.md")
    assert parsed["problems"] == []
    table = parsed["table"]
    assert table["id"] == "auth.login"
    assert table["title"] == "Sign-in"
    assert table["roles"] == ["guest"]
    assert table["path"] == ["Login", "Dashboard"]
    assert table["states"] == [
        {"title": "Login", "url": "/login"},
        {"title": "Dashboard", "url": "/dashboard"},
    ]
    assert len(parsed["cases"]) == 1
    item = parsed["cases"][0]
    assert item["num"] == 1
    assert item["title"] == "Successful sign-in"
    assert item["reqs"] == ["AUTH-LOGIN-01"]
    assert item["tags"] == ["smoke"]
    assert len(item["steps"]) == 3
    assert item["steps"][1]["data"] == "user@example.com"
    assert item["steps"][2]["expects"][0]["text"] == "the dashboard is visible"
    assert item["steps"][2]["expects"][0]["data"] == "ok"


def test_parse_reports_missing_table_and_unknown_generator():
    parsed = parse_text_model_file("role: guest\n", "broken.model.md")
    assert parsed["table"] is None
    assert any("# table:" in problem for problem in parsed["problems"])

    source = "# table: t\nrole: guest\n## tc1: x\n- step | Data.unknown()\n  => ok\n"
    parsed = parse_text_model_file(source, "t.model.md")
    assert any("unknown" in problem for problem in parsed["problems"])


def test_parse_reports_duplicate_case():
    source = "# table: t\nrole: guest\n## tc1: a\n- step\n  => ok\n## tc1: b\n- step\n  => ok\n"
    parsed = parse_text_model_file(source, "t.model.md")
    assert any("duplicate case" in problem for problem in parsed["problems"])


def test_utr_lint_rules():
    def rules(text, options=None):
        return [item["rule"] for item in lint_text(text, "doc.md", options or {})]

    sentence = (
        "The administrator can open the page and then change every field of the form "
        "before saving it to the database again."
    )
    found = lint_text(sentence, "doc.md", {"mode": "strict"})
    assert any(item["rule"] == "STE-01" and item["severity"] == "error" for item in found)
    long_text = (
        "The administrator can open the page and then change every field of the form before saving "
        "all values to the database for the next reporting period without any confirmation from the owner."
    )
    found = lint_text(long_text, "doc.md", {"mode": "normal"})
    item = next((entry for entry in found if entry["rule"] == "STE-01"), None)
    assert item and item["severity"] == "warning"

    found = rules("Open the page; it's ready.")
    assert "STE-02" in found and "STE-05" in found

    table = "\n".join(
        [
            "| Code | Requirement | Role | Screen | Check |",
            "| --- | --- | --- | --- | --- |",
            "| `AUTH-LOGIN` | Sign in. | guest | /login | Dashboard. |",
        ]
    )
    assert any(item["rule"] == "UTR-01" and item["severity"] == "error" for item in lint_text(table, "doc.md"))

    narrow = "\n".join(
        [
            "| Code | Requirement | Role |",
            "| --- | --- | --- |",
            "| `AUTH-LOGIN-01` | Sign in. | guest |",
        ]
    )
    assert any(item["rule"] == "UTR-02" for item in lint_text(narrow, "doc.md"))

    empty_cell = "\n".join(
        [
            "| Code | Requirement | Role | Screen | Check |",
            "| --- | --- | --- | --- | --- |",
            "| `AUTH-LOGIN-01` | Sign in. | | /login | Dashboard. |",
        ]
    )
    assert any(item["rule"] == "UTR-03" for item in lint_text(empty_cell, "doc.md"))

    fenced = "\n".join(
        [
            "```",
            "This is a very long line that must not be checked at all because it is code in a fence.",
            "```",
        ]
    )
    assert rules(fenced) == []

    clean = "\n".join(
        [
            "| Code | Requirement | Role | Screen | Check |",
            "| --- | --- | --- | --- | --- |",
            "| `AUTH-LOGIN-01` | A guest signs in with an email and a password. | guest | /login | The dashboard opens. |",
        ]
    )
    assert rules(clean) == []


def test_obligations_extract_and_signal():
    obligations = extract_obligations("A guest cannot open the admin page.")
    assert len(obligations) == 1 and obligations[0]["kind"] == "negative"
    assert obligation_signal(obligations[0], "the access denied page is visible") is True

    boundary = extract_obligations("The name length is from 2 to 40 characters.")
    assert any(item["kind"] == "boundary" for item in boundary)

    branches = extract_obligations('The page shows "Accepted" or "Returned".')
    assert any(item["kind"] == "branches" for item in branches)

    bare = extract_obligations("The page opens on a long tap or a right click.")
    branch = next(item for item in bare if item["kind"] == "branches")
    assert branch["terms"] == ["tap", "right"]
    assert obligation_signal(branch, "long tap and right click open the transfer") is True
    assert obligation_signal(branch, "long tap opens the transfer") is False

    conditional = extract_obligations("If the browser supports WebGL2, show the globe button.")
    branch = next(item for item in conditional if item["kind"] == "branches")
    assert branch["terms"] == ["browser", "supports"]
    assert obligation_signal(branch, "browser supports WebGL2: the button is visible") is True
    assert obligation_signal(branch, "the globe button is visible") is False

    cases = [
        {
            "title": "Denied access",
            "steps": [{"text": "open the admin page", "expects": [{"text": "access is denied"}]}],
        }
    ]
    result = evaluate_obligations(obligations, cases, "AUTH-LOGIN-01")
    assert result[0]["covered"] is True

    custom = extract_obligations("Das Oeffnen der Seite ist verboten.", {"negativePatterns": [r"verboten"]})
    assert len(custom) == 1 and custom[0]["kind"] == "negative"


def test_optimal_case_elements():
    code = "STUDENTS-LIST-01"
    requirements = {code: {"kind": "UI", "text": "Гость не может открыть раздел «Ученики»."}}
    item = {
        "id": "tc1",
        "reqs": [code],
        "steps": [{"text": "открыть раздел /students", "expects": [{"text": "доступ запрещён"}]}],
    }
    element = f"obl:{code}:negative"
    extraction = {"negativePatterns": [r"(?<![\w])не\s+может(?![\w])"]}
    extraction_and_signal = {**extraction, "negativeSignalPattern": r"доступ\s+запрещ|недоступн"}

    result = case_elements(item, requirements=requirements, deferred=None, config={"utr": extraction_and_signal})
    assert element in result["elements"]

    result = case_elements(item, requirements=requirements, deferred=None, config={"utr": extraction})
    assert f"req:{code}" in result["elements"]
    assert element not in result["elements"]

    report = analyze_optimal(requirements=requirements, model={"tc": [item]}, config={"utr": extraction_and_signal})
    assert report["gaps"] == []
    assert report["elements"][element] == ["tc1"]

    report = analyze_optimal(requirements=requirements, model={"tc": [item]}, config={"utr": extraction})
    assert [gap["element"] for gap in report["gaps"]] == [element]
