import re

import pytest
from ai_autotest_framework import (
    GENERATORS,
    Data,
    create_data,
    diff_line,
    is_redundant_id,
    key_of,
    normalize_eol,
    resolve_keys,
    same_text,
    slug,
)
from ai_autotest_framework.runtime import define_page, run_case


def test_normalize_eol_and_diff_line():
    assert normalize_eol("a\r\nb\rc\n") == "a\nb\nc\n"
    assert same_text("a\r\nb\n", "a\nb\n") is True
    assert same_text("a\nb", "a\nb\n") is False
    assert same_text(None, "a") is False
    assert diff_line("a\nb\n", "a\nb\n") == ""
    assert diff_line("a\nx\n", "a\nb\n") == "line 2: file has x, expected b"
    assert diff_line(None, "a") == "file is missing"


def test_slug_and_transliteration():
    assert slug("Open the login page") == "open-the-login-page"
    assert slug("counter 1") == "counter-1"
    assert slug("  spaced   text  ") == "spaced-text"
    assert slug("Открыть /mentor") == "otkryt-mentor"


def test_key_of_and_redundant_id():
    assert key_of({"text": "Open the page", "id": "open"}) == "open"
    assert key_of({"text": "Open the page"}) == "open-the-page"
    assert key_of("Open the page") == "open-the-page"
    assert is_redundant_id("Open the page", "open-the-page") is True
    assert is_redundant_id("Open the page", "open-the-page-2") is True
    assert is_redundant_id("Open the page", "open") is False
    assert is_redundant_id("Open the page", None) is False


def test_resolve_keys_merges_and_suffixes():
    keys, problems = resolve_keys([{"text": "Open the page"}, {"text": "Open the page"}, {"text": "Open the page!"}])
    assert problems == []
    assert keys == ["open-the-page", "open-the-page", "open-the-page-2"]
    _, problems = resolve_keys(
        [{"text": "First step", "override": "shared"}, {"text": "Second step", "override": "shared"}]
    )
    assert len(problems) == 1


def test_data_generators(monkeypatch):
    assert {"text", "digits", "email", "int", "oneOf", "date", "env"} <= GENERATORS
    assert re.fullmatch(r"[a-z0-9]{10}", Data.text(10))
    assert re.fullmatch(r"[0-9]{6}", Data.digits(6))
    assert Data.int(5, 5) == "5"
    for _ in range(50):
        value = int(Data.int(3, 7))
        assert 3 <= value <= 7
    with pytest.raises(ValueError, match="min <= max"):
        Data.int(10, 1)
    assert Data.one_of("a", "b", "c") in {"a", "b", "c"}
    with pytest.raises(ValueError, match="at least one option"):
        Data.one_of()
    for _ in range(50):
        value = Data.date(2000, 2002)
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", value)
        year, month, day = map(int, value.split("-"))
        assert 2000 <= year <= 2002
        assert 1 <= month <= 12 and 1 <= day <= 31
    with pytest.raises(ValueError, match="min <= max"):
        Data.date(2020, 2019)
    assert Data.env("goal", "e2e: goal") == "e2e: goal"
    monkeypatch.setenv("E2E_DATA_GOAL", "e2e: env goal")
    assert Data.env("goal", "e2e: goal") == "e2e: env goal"


def test_data_email_domain_priority(monkeypatch):
    monkeypatch.delenv("ATF_EMAIL_DOMAIN", raising=False)
    assert re.fullmatch(r"e2e-\d+-[a-z]{6}@example\.test", Data.email())
    monkeypatch.setenv("ATF_EMAIL_DOMAIN", "env.test")
    assert re.fullmatch(r"e2e-\d+-[a-z]{6}@env\.test", Data.email())
    custom = create_data({"emailDomain": "project.test"})
    assert re.fullmatch(r"e2e-\d+-[a-z]{6}@project\.test", custom.email())


def test_runtime_define_page_and_run_case():
    actions, checks, action, check = define_page()
    seen = []

    @action("do-it")
    def _do(ctx, data=None):
        seen.append(("action", ctx.page, data))

    @check("it-is-visible")
    def _check(ctx, data=None):
        seen.append(("check", ctx.page, data))

    run_case(
        {"steps": [{"text": "do it", "data": "x", "expects": [{"text": "it is visible", "data": None}]}]},
        page="PAGE",
        actions=actions,
        checks=checks,
    )
    assert seen == [("action", "PAGE", "x"), ("check", "PAGE", None)]
