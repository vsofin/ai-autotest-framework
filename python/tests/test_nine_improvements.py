from __future__ import annotations

import re
from contextlib import contextmanager
from pathlib import Path

import pytest

from ai_autotest_framework import Data, GENERATORS, analyze_code, read_requirements
from ai_autotest_framework.codegen import render_spec, verify_generated_files, write_generated_files
from ai_autotest_framework.graph import parse_graph_file
from ai_autotest_framework.runtime import PageContext, graph_expect_page, graph_open_page, run_case, run_chain
from ai_autotest_framework.text_model import load_text_model_dir, parse_text_model_file


def test_data_uuid_and_unique_generators():
    assert {"uuid", "unique"} <= GENERATORS
    assert re.fullmatch(r"[0-9a-f-]{36}", Data.uuid())
    value = Data.unique("default/hm")
    assert value.startswith("default/hm-") and len(value) > len("default/hm-")


def test_structured_data_is_parsed_and_generated(tmp_path):
    source = (
        "# table: demo\nrole: user\npath: Demo (/demo)\n\n"
        "## tc1: Structured data [DEMO-TEST-01]\n"
        '- do it | {"timeout": 10, "items": [1, 2]}\n'
        "  => done [DEMO-TEST-01]\n"
    )
    parsed = parse_text_model_file(source, "demo.model.md")
    assert parsed["problems"] == []
    step = parsed["cases"][0]["steps"][0]
    assert step["data"] == {"timeout": 10, "items": [1, 2]}
    config = {
        "paths": {"specsDir": str(tmp_path / "specs"), "pagesDir": str(tmp_path / "pages")},
        "roles": [{"sheet": "User", "reqRole": "user", "fixture": "page"}],
        "runtime": {"baseFixtures": ["page"], "pageFixture": "page", "pagesImport": "pages"},
    }
    spec = render_spec(parsed["table"], parsed["cases"], config)
    assert '"timeout": 10' in spec and '"items": [1, 2]' in spec


def test_runtime_context_build_api_assertions_and_cleanup():
    seen: list[object] = []

    def soft(build, cond, *, bugs, msg):
        seen.append(("soft", build, cond, list(bugs), msg))

    @contextmanager
    def known(build, bugs, msg="", swallow=(AssertionError,)):
        seen.append(("known", build, list(bugs)))
        try:
            yield
        except swallow:
            seen.append("swallowed")

    def action(ctx, data=None):
        seen.append(("ctx", ctx.build, ctx.api, data))
        ctx.soft_assert(False, bugs=["B-1"], msg="soft")
        with ctx.known_bug(["B-2"], msg="known"):
            raise AssertionError("bug")
        ctx.track_cleanup(lambda: seen.append("cleanup"))

    def check(ctx, data=None):
        seen.append(("wait", ctx.wait_until(lambda: True, timeout=1, interval=0.01)))

    run_case(
        {"steps": [{"text": "act", "data": {"x": 1}, "expects": [{"text": "chk"}]}]},
        page="PAGE",
        actions={"act": action},
        checks={"chk": check},
        build="8.6.0-dev-55250",
        api="API",
        _soft_assert=soft,
        _known_bug=known,
    )
    assert seen == [
        ("ctx", "8.6.0-dev-55250", "API", {"x": 1}),
        ("soft", "8.6.0-dev-55250", False, ["B-1"], "soft"),
        ("known", "8.6.0-dev-55250", ["B-2"]),
        "swallowed",
        ("wait", True),
        "cleanup",
    ]


def test_wait_until_times_out():
    ctx = PageContext(page=None)
    with pytest.raises(AssertionError, match="condition was not met"):
        ctx.wait_until(lambda: False, timeout=0.05, interval=0.01)


def test_run_chain_isolates_failures_aggregates_and_cleans_up():
    calls: list[str] = []

    def fail(ctx, data=None):
        raise AssertionError("boom")

    def ok(ctx, data=None):
        calls.append("ok")
        ctx.track_cleanup(lambda: calls.append("cleanup"))

    data = {
        "segments": [
            {"name": "s1", "steps": [{"text": "fail", "expects": []}]},
            {"name": "s2", "steps": [{"text": "ok", "expects": []}]},
        ]
    }
    with pytest.raises(AssertionError, match="chain segment\\(s\\) failed"):
        run_chain(data, page="PAGE", actions={"fail": fail, "ok": ok}, checks={})
    assert calls == ["ok", "cleanup"]


def test_graph_navigation_codegen_and_runtime_helpers(tmp_path):
    (tmp_path / "vadc.graph.md").write_text(
        """# graph: vadc
start: root
after-auth: dashboard

## node: root
title: Root
url: /
start: true

## node: dashboard
title: Dashboard
url: /dashboard
menu: Dashboard

## node: direct
title: Direct
url: /direct
menu-source: false

## edge: root-to-dashboard
from: root
to: dashboard
- открыть в главном меню раздел Dashboard #open-menu-dashboard
  => открыта страница Dashboard #page-dashboard-opened

## edge: root-to-direct
from: root
to: direct
- открыть страницу Direct #open-page-direct
  => открыта страница Direct #page-direct-opened
""",
        encoding="utf-8",
    )
    for table, node, kind in (("dashboard.positive", "dashboard", "positive"), ("dashboard.negative", "dashboard", "negative")):
        (tmp_path / f"{table}.model.md").write_text(
            f"# table: {table}\ntitle: {table}\nnode: {node}\nkind: {kind}\nrole: user\n\n"
            "## tc1: Check [DEMO-TEST-01]\n- open\n  => open [DEMO-TEST-01]\n",
            encoding="utf-8",
        )
    loaded = load_text_model_dir(str(tmp_path))
    assert loaded["problems"] == []
    config = {
        "paths": {"specsDir": str(tmp_path / "specs"), "pagesDir": str(tmp_path / "pages")},
        "roles": [{"sheet": "User", "reqRole": "user", "fixture": "page"}],
        "runtime": {
            "baseFixtures": ["page"],
            "pageFixture": "page",
            "pagesImport": "pages",
            "graphNavigation": {"urlAliases": {"dashboard": ["/", "/dashboard"]}},
        },
    }
    written = write_generated_files(loaded["model"], config)
    assert any(Path(item).name == "vadc_graph.py" for item in written)
    page = (tmp_path / "pages" / "vadc_graph.py").read_text(encoding="utf-8")
    assert "graph_open_menu" in page and "graph_open_page" in page and "graph_expect_page" in page
    assert "(?:/|/dashboard)" in page
    assert verify_generated_files(loaded["model"], config) == []

    class FakeExpect:
        def __init__(self):
            self.calls = []

        def __call__(self, page):
            self.calls.append(("page", page))
            return self

        def to_have_url(self, pattern, **kwargs):
            self.calls.append(("url", pattern, kwargs))

    ctx = PageContext(page="PAGE", expect=FakeExpect())
    graph_expect_page(ctx, r"/dashboard$", timeout=2)
    assert ctx.expect.calls[0] == ("page", "PAGE")
    assert isinstance(ctx.expect.calls[1][1], re.Pattern)
    assert ctx.expect.calls[1][2] == {"timeout": 2000.0}

    calls = []

    class FakePage:
        url = "/direct"

        def goto(self, url, **kwargs):
            calls.append(("goto", url, kwargs))

    graph_open_page(PageContext(page=FakePage()), "/direct")
    assert calls == [("goto", "/direct", {"wait_until": "domcontentloaded"})]


def test_codegen_injects_build_api_and_assertions(tmp_path):
    parsed = parse_text_model_file(
        "# table: demo\nrole: user\npath: Demo (/demo)\n\n## tc1: Case [DEMO-TEST-01]\n- do it\n  => done [DEMO-TEST-01]\n",
        "demo.model.md",
    )
    config = {
        "paths": {"specsDir": str(tmp_path / "specs"), "pagesDir": str(tmp_path / "pages")},
        "roles": [{"sheet": "User", "reqRole": "user", "fixture": "page"}],
        "runtime": {
            "baseFixtures": ["page"],
            "pageFixture": "page",
            "pagesImport": "pages",
            "buildFixture": "dut_build",
            "apiFixture": "vadc_api",
            "assertions": {
                "softAssert": {"from": "proj.asserts", "fn": "soft_assert"},
                "knownBug": {"from": "proj.asserts", "fn": "known_bug"},
            },
        },
    }
    spec = render_spec(parsed["table"], parsed["cases"], config)
    assert "from proj.asserts import soft_assert as _atf_soft_assert" in spec
    assert "from proj.asserts import known_bug as _atf_known_bug" in spec
    assert "dut_build, vadc_api" in spec
    assert "build=dut_build, api=vadc_api, _soft_assert=_atf_soft_assert, _known_bug=_atf_known_bug" in spec


def test_duplicate_requirement_codes_are_reported(tmp_path):
    (tmp_path / "a.md").write_text(
        "| Code | Requirement | Role | Screen | Check |\n| --- | --- | --- | --- | --- |\n"
        "| `DEMO-LOGIN-01` | First | user | /a | UI |\n",
        encoding="utf-8",
    )
    (tmp_path / "b.md").write_text(
        "| Code | Requirement | Role | Screen | Check |\n| --- | --- | --- | --- | --- |\n"
        "| `DEMO-LOGIN-01` | Second | user | /b | UI |\n",
        encoding="utf-8",
    )
    problems: list[str] = []
    read_requirements(str(tmp_path), {"epics": {}}, problems)
    assert len(problems) == 1
    assert "DEMO-LOGIN-01: duplicate requirement" in problems[0]
    assert "a.md:3" in problems[0] and "b.md:3" in problems[0]


def test_page_contract_validation_reports_data_mismatch(tmp_path):
    parsed = parse_text_model_file(
        '# table: demo\nrole: user\npath: Demo (/demo)\n\n## tc1: Case [DEMO-TEST-01]\n- do it | "x"\n  => done [DEMO-TEST-01]\n',
        "demo.model.md",
    )
    config = {
        "paths": {"specsDir": str(tmp_path / "specs"), "pagesDir": str(tmp_path / "pages")},
        "roles": [{"sheet": "User", "reqRole": "user", "fixture": "page"}],
        "runtime": {"baseFixtures": ["page"], "pageFixture": "page", "pagesImport": "pages"},
    }
    specs = tmp_path / "specs"
    pages = tmp_path / "pages"
    specs.mkdir()
    pages.mkdir()
    (specs / "test_demo.py").write_text(render_spec(parsed["table"], parsed["cases"], config), encoding="utf-8")
    (pages / "demo.py").write_text(
        "from ai_autotest_framework.runtime import define_page\n"
        "actions, checks, action, check = define_page()\n\n"
        '@action("do-it")\ndef _do(ctx):\n    pass\n\n'
        '@check("done")\ndef _done(ctx, data=None):\n    assert True\n',
        encoding="utf-8",
    )
    model = {"tables": [parsed["table"]], "tc": parsed["cases"], "executions": []}
    drift = verify_generated_files(model, config)
    assert any('action("do-it") does not accept data' in item for item in drift)


def test_code_lint_detects_sleep_and_weak_literal_check(tmp_path):
    pages = tmp_path / "pages"
    pages.mkdir()
    (pages / "demo.py").write_text(
        "from ai_autotest_framework.runtime import define_page\n"
        "actions, checks, action, check = define_page()\n\n"
        '@action("slow")\ndef _slow(ctx, data=None):\n    ctx.page.wait_for_timeout(100)\n\n'
        '@check("weak")\ndef _weak(ctx, data=None):\n    assert "field" in ctx.page.locator("body").inner_text()\n',
        encoding="utf-8",
    )
    config = {"paths": {"pagesDir": str(pages)}}
    findings = analyze_code(config)
    assert {item["rule"] for item in findings} == {"forbidden-sleep", "weak-literal-check"}
    config["lint"] = {"code": {"allow": ["demo.py:weak"]}}
    assert [item["rule"] for item in analyze_code(config)] == ["forbidden-sleep"]
