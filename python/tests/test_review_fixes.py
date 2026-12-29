from __future__ import annotations

import re
from pathlib import Path

import pytest

from ai_autotest_framework.code_lint import analyze_code
from ai_autotest_framework.codegen import (
    _graph_url_pattern,
    render_spec,
    verify_generated_files,
    write_generated_files,
)
from ai_autotest_framework.config import validate_config
from ai_autotest_framework.page_ast import analyze_page_object
from ai_autotest_framework.requirements import read_requirements
from ai_autotest_framework.runtime import run_chain
from ai_autotest_framework.text_model import parse_text_model_file


def _config(**runtime):
    return {
        "projectName": "demo",
        "paths": {
            "root": ".",
            "e2eDir": "e2e",
            "requirementsDir": "r",
            "requirementsIndex": "i",
            "specsDir": "s",
            "pagesDir": "p",
            "testIdScanDirs": [],
        },
        "roles": [{"sheet": "User", "reqRole": "user", "fixture": "page"}],
        "runtime": {"baseFixtures": ["page"], "pageFixture": "page", **runtime},
    }


def _gen_config(tmp_path, **runtime):
    return {
        "paths": {"specsDir": str(tmp_path / "specs"), "pagesDir": str(tmp_path / "pages")},
        "roles": [{"sheet": "User", "reqRole": "user", "fixture": "page"}],
        "runtime": {"baseFixtures": ["page"], "pageFixture": "page", "pagesImport": "pages", **runtime},
    }


def _graph_model(menu: str = "Dashboard") -> dict:
    return {
        "format": "text",
        "tables": [],
        "tc": [],
        "executions": [],
        "graphs": [
            {
                "id": "vadc",
                "start": "root",
                "afterAuth": "dashboard",
                "nodes": [
                    {"id": "root", "title": "Root", "url": "/", "menu": ""},
                    {"id": "dashboard", "title": "Dashboard", "url": "/dashboard", "menu": menu},
                ],
                "edges": [
                    {
                        "id": "root-to-dashboard",
                        "source": "root",
                        "target": "dashboard",
                        "steps": [
                            {
                                "text": "open the menu",
                                "id": "open-menu-dashboard",
                                "expects": [{"text": "opened", "id": "page-dashboard-opened"}],
                            }
                        ],
                    }
                ],
            }
        ],
    }


# --- configuration -----------------------------------------------------------


def test_graph_navigation_false_is_accepted():
    validate_config(_config(graphNavigation=False), "atf.config.py")


@pytest.mark.parametrize(
    "nav",
    [
        {"menuWaitMs": None},
        {"collapseButton": None},
        {"urlAliases": None},
        {"urlAliases": {"dashboard": [1]}},
        "yes",
    ],
)
def test_graph_navigation_rejects_invalid_values(nav):
    with pytest.raises(ValueError):
        validate_config(_config(graphNavigation=nav), "atf.config.py")


@pytest.mark.parametrize(
    "runtime",
    [
        {"buildFixture": "not an identifier"},
        {"apiFixture": ""},
        {"graphImport": "bad module"},
        {"assertions": {"softAssert": {"from": "proj.asserts", "fn": "soft-assert"}}},
        {"assertions": {"knownBug": {"from": "proj asserts", "fn": "known_bug"}}},
    ],
)
def test_runtime_identifiers_are_validated(runtime):
    with pytest.raises(ValueError):
        validate_config(_config(**runtime), "atf.config.py")


def test_lint_allow_is_validated():
    config = _config()
    config["lint"] = {"code": {"allow": "demo.py"}}
    with pytest.raises(ValueError):
        validate_config(config, "atf.config.py")
    config["lint"] = {"code": {"allow": ["demo.py:weak"]}}
    validate_config(config, "atf.config.py")


# --- code generation ---------------------------------------------------------


def test_context_key_collision_is_an_error():
    parsed = parse_text_model_file(
        "# table: demo\nrole: user\npath: Demo (/demo)\n\n## tc1: Case [DEMO-TEST-01]\n"
        "- do it\n  => done [DEMO-TEST-01]\n",
        "demo.model.md",
    )
    config = {
        "paths": {"specsDir": "s", "pagesDir": "p"},
        "roles": [{"sheet": "User", "reqRole": "user", "fixture": "page"}],
        "runtime": {
            "baseFixtures": ["page", "build"],
            "pageFixture": "page",
            "pagesImport": "pages",
            "buildFixture": "dut_build",
        },
    }
    with pytest.raises(ValueError, match="would repeat the context key"):
        render_spec(parsed["table"], parsed["cases"], config)


def test_url_pattern_is_anchored_to_the_path_start():
    pattern = _graph_url_pattern("orders", {"id": "orders", "url": "/orders"}, {})
    assert re.search(pattern, "https://app.test/orders")
    assert re.search(pattern, "https://app.test/orders/42")
    assert not re.search(pattern, "https://app.test/admin/orders")
    assert not re.search(pattern, "https://app.test/ordersx")
    root = _graph_url_pattern("home", {"id": "home", "url": "/"}, {})
    assert re.search(root, "https://app.test/")
    assert not re.search(root, "https://app.test/admin")


def test_generated_graph_page_follows_the_model_until_it_is_edited(tmp_path):
    config = _gen_config(tmp_path)
    model = _graph_model()
    write_generated_files(model, config)
    page = tmp_path / "pages" / "vadc_graph.py"
    generated = page.read_text(encoding="utf-8")
    assert "atf-generated-sha256:" in generated
    assert verify_generated_files(model, config) == []

    model["graphs"][0]["nodes"][1]["menu"] = "Overview"
    assert any("out of date" in item for item in verify_generated_files(model, config))
    write_generated_files(model, config)
    assert "Overview" in page.read_text(encoding="utf-8")

    edited = page.read_text(encoding="utf-8").replace("Overview", "Hand written")
    page.write_text(edited, encoding="utf-8")
    model["graphs"][0]["nodes"][1]["menu"] = "Reports"
    write_generated_files(model, config)
    assert page.read_text(encoding="utf-8") == edited
    assert any("edited by hand" in item for item in verify_generated_files(model, config))


def test_graph_helpers_are_imported_from_the_framework_runtime(tmp_path):
    config = _gen_config(tmp_path, pageImport="proj.page")
    write_generated_files(_graph_model(), config)
    page = (tmp_path / "pages" / "vadc_graph.py").read_text(encoding="utf-8")
    assert "from proj.page import define_page" in page
    assert "from ai_autotest_framework.runtime import graph_open_menu, graph_expect_page" in page


# --- runtime -----------------------------------------------------------------


def test_run_chain_does_not_swallow_base_exceptions():
    calls: list[str] = []

    def boom(ctx, data=None):
        ctx.track_cleanup(lambda: calls.append("cleanup"))
        raise KeyboardInterrupt("ctrl-c")

    def never(ctx, data=None):
        calls.append("ran")

    data = {
        "segments": [
            {"name": "s1", "steps": [{"text": "boom", "expects": []}]},
            {"name": "s2", "steps": [{"text": "never", "expects": []}]},
        ]
    }
    with pytest.raises(KeyboardInterrupt):
        run_chain(data, page="PAGE", actions={"boom": boom, "never": never}, checks={})
    assert calls == ["cleanup"]


def test_run_chain_propagates_pytest_skip():
    def skip(ctx, data=None):
        pytest.skip("not applicable")

    data = {"segments": [{"name": "s1", "steps": [{"text": "skip", "expects": []}]}]}
    with pytest.raises(pytest.skip.Exception):
        run_chain(data, page="PAGE", actions={"skip": skip}, checks={})


# --- code lint ---------------------------------------------------------------


def test_code_lint_detects_idiomatic_literal_checks(tmp_path):
    pages = tmp_path / "pages"
    pages.mkdir()
    (pages / "demo.py").write_text(
        "from ai_autotest_framework.runtime import define_page\n"
        "actions, checks, action, check = define_page()\n\n"
        '@check("startswith")\ndef _a(ctx, data=None):\n    assert ctx.page.title().startswith("Dashboard")\n\n'
        '@check("contains")\ndef _b(ctx, data=None):\n    expect(ctx.page.locator("body")).to_contain_text("Dashboard")\n\n'
        '@check("strong")\ndef _c(ctx, data=None):\n'
        '    assert ctx.page.locator("#id").get_attribute("data-state") == "ready"\n',
        encoding="utf-8",
    )
    findings = analyze_code({"paths": {"pagesDir": str(pages)}})
    assert {item["function"] for item in findings} == {"startswith", "contains"}


def test_code_lint_skips_nested_functions_and_reports_unreadable_files(tmp_path):
    pages = tmp_path / "pages"
    pages.mkdir()
    (pages / "nested.py").write_text(
        "from ai_autotest_framework.runtime import define_page\n"
        "actions, checks, action, check = define_page()\n\n"
        '@check("nested")\ndef _n(ctx, data=None):\n'
        "    def helper():\n"
        '        assert "label" in ctx.page.locator("body").inner_text()\n'
        "    helper()\n"
        '    assert ctx.page.locator("#id").is_visible()\n',
        encoding="utf-8",
    )
    (pages / "broken.py").write_text("def (:\n", encoding="utf-8")
    findings = analyze_code({"paths": {"pagesDir": str(pages)}})
    rules = {(Path(item["file"]).name, item["rule"]) for item in findings}
    assert ("nested.py", "weak-literal-check") not in rules
    assert ("broken.py", "unreadable-file") in rules


def test_code_lint_allow_markers_use_relative_paths(tmp_path):
    pages = tmp_path / "pages"
    (pages / "sub").mkdir(parents=True)
    (pages / "sub" / "demo.py").write_text(
        "from ai_autotest_framework.runtime import define_page\n"
        "actions, checks, action, check = define_page()\n\n"
        '@action("slow")\ndef _slow(ctx, data=None):\n    ctx.page.wait_for_timeout(100)\n\n'
        '@check("weak")\ndef _weak(ctx, data=None):\n    assert "field" in ctx.page.locator("body").inner_text()\n',
        encoding="utf-8",
    )
    config = {"paths": {"pagesDir": str(pages)}}
    assert {item["rule"] for item in analyze_code(config)} == {"forbidden-sleep", "weak-literal-check"}
    config["lint"] = {"code": {"allow": ["sub/demo.py:_slow"]}}
    assert [item["rule"] for item in analyze_code(config)] == ["weak-literal-check"]


# --- model, contract and requirements ----------------------------------------


def test_keyword_only_data_is_not_accepted():
    source = (
        "from ai_autotest_framework.runtime import define_page\n"
        "actions, checks, action, check = define_page()\n\n"
        '@action("kw")\ndef _kw(ctx, *, data):\n    pass\n\n'
        '@action("pos")\ndef _pos(ctx, data=None):\n    pass\n'
    )
    analysis = analyze_page_object(source)
    assert analysis["actions"]["kw"]["acceptsData"] is False
    assert analysis["actions"]["pos"]["acceptsData"] is True


def test_structured_data_requires_valid_json():
    broken = parse_text_model_file(
        "# table: demo\nrole: user\npath: Demo (/demo)\n\n## tc1: Case [DEMO-TEST-01]\n"
        "- do it | {oops}\n  => done [DEMO-TEST-01]\n",
        "demo.model.md",
    )
    assert any("invalid structured data" in problem for problem in broken["problems"])
    parsed = parse_text_model_file(
        "# table: demo\nrole: user\npath: Demo (/demo)\n\n## tc1: Case [DEMO-TEST-01]\n"
        "- do it | [1, 2]\n  => done [DEMO-TEST-01]\n",
        "demo.model.md",
    )
    assert parsed["problems"] == []
    assert parsed["cases"][0]["steps"][0]["data"] == [1, 2]


def test_duplicate_requirements_fail_without_a_problems_channel(tmp_path):
    header = "| Code | Requirement | Role | Screen | Check |\n| --- | --- | --- | --- | --- |\n"
    (tmp_path / "a.md").write_text(header + "| `DEMO-LOGIN-01` | First | user | /a | UI |\n", encoding="utf-8")
    (tmp_path / "b.md").write_text(header + "| `DEMO-LOGIN-01` | Second | user | /b | UI |\n", encoding="utf-8")
    with pytest.raises(ValueError, match="duplicate requirement"):
        read_requirements(str(tmp_path))
    problems: list[str] = []
    read_requirements(str(tmp_path), {"epics": {}}, problems)
    assert len(problems) == 1