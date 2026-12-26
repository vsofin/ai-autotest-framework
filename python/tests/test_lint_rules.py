"""Lint rule sets (ste100/ru-utr), custom rules and the scoped obligation corpus."""

from __future__ import annotations

from pathlib import Path

from ai_autotest_framework import cases_corpus_for_req, evaluate_obligations, lint_text, utr_lint_command
from ai_autotest_framework.utr_obligations import extract_obligations


def test_ru_utr_ruleset_reports_russian_findings() -> None:
    table = "\n".join(
        [
            "| Code | Requirement | Role | Screen | Check |",
            "| --- | --- | --- | --- | --- |",
            "| `APP-UI-01` | В рамках проекта выполняется проверка; используется уникальный алгоритм. | guest | / | UI |",
        ]
    )
    found = lint_text(table, "doc.md", {"ruleset": "ru-utr"})
    ids = [item["rule"] for item in found]
    assert "RU-02" in ids
    assert "RU-03" in ids
    assert "RU-04" in ids
    assert "RU-08" in ids
    assert not any(rule.startswith("STE-") for rule in ids)
    clean = "\n".join(
        [
            "| Code | Requirement | Role | Screen | Check |",
            "| --- | --- | --- | --- | --- |",
            "| `APP-UI-02` | Пользователь открывает список заказов. | guest | / | UI |",
        ]
    )
    assert lint_text(clean, "doc.md", {"ruleset": "ru-utr"}) == []


def test_custom_rules_keep_severity_and_message() -> None:
    found = lint_text(
        "The user clicks the forbidden button.",
        "doc.md",
        {
            "rules": [
                {"id": "CUSTOM-01", "severity": "error", "pattern": "forbidden", "message": "do not use forbidden"}
            ]
        },
    )
    hit = next(item for item in found if item["rule"] == "CUSTOM-01")
    assert hit["severity"] == "error"
    assert hit["message"] == "do not use forbidden"


def test_utr_lint_command_reads_config(tmp_path: Path) -> None:
    (tmp_path / "req.md").write_text(
        "| Code | Requirement | Role | Screen | Check |\n| --- | --- | --- | --- | --- |\n"
        "| `APP-UI-01` | В рамках проекта пользователь открывает список заказов. | guest | / | UI |\n",
        encoding="utf-8",
    )
    base = {"paths": {"requirementsDir": str(tmp_path), "root": str(tmp_path)}}
    assert utr_lint_command({**base, "utr": {}}, ["--warnings-as-errors"]) == 0
    assert utr_lint_command({**base, "utr": {"lint": {"ruleset": "ru-utr"}}}, ["--warnings-as-errors"]) == 1
    custom = {
        "ruleset": "ru-utr",
        "rules": [{"id": "CUSTOM-02", "severity": "error", "pattern": "заказов", "message": "custom rule"}],
    }
    assert utr_lint_command({**base, "utr": {"lint": custom}}, []) == 1


def test_scoped_expectations_keep_step_context() -> None:
    item = {
        "title": "A 41 character name",
        "steps": [
            {"text": "fill the name", "data": "Data.text(41)", "expects": []},
            {
                "text": "submit",
                "data": None,
                "expects": [
                    {"text": "the name error is shown", "reqs": ["REQ-A-01"]},
                    {"text": "the form is closed", "reqs": ["REQ-B-02"]},
                ],
            },
        ],
    }
    corpus = cases_corpus_for_req([item], "REQ-A-01")
    assert "data.text(41)" in corpus
    assert "the name error is shown" in corpus
    assert "the form is closed" not in corpus
    obligations = extract_obligations("A product name has from 2 to 40 characters.")
    evaluated = evaluate_obligations(obligations, [item], "REQ-A-01")
    assert all(entry["covered"] for entry in evaluated)
