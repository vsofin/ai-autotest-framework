from __future__ import annotations

from pathlib import Path

import pytest

from ai_autotest_framework.code_lint import analyze_code
from ai_autotest_framework.codegen import (
    declared_page_keys,
    render_graph_page_stub,
    verify_generated_files,
    write_generated_files,
)
from ai_autotest_framework.config import validate_config
from ai_autotest_framework.graph import parse_graph_file
from ai_autotest_framework.page_ast import (
    analyze_page_object,
    extract_assertion_helpers,
    load_assertion_helpers,
)
from ai_autotest_framework.runtime import PageContext, assertion, graph_open_menu, graph_open_page, run_case, run_chain, wait_until
from ai_autotest_framework.text_model import load_text_model_dir, parse_text_model_file
from ai_autotest_framework.traceability import build_traceability
from ai_autotest_framework.utr_obligations import extract_obligations, obligation_signal


def _gen_config(tmp_path, **extra):
    return {
        "projectName": "p",
        "paths": {
            "root": str(tmp_path),
            "e2eDir": str(tmp_path / "e2e"),
            "requirementsDir": str(tmp_path / "requirements"),
            "requirementsIndex": str(tmp_path / "requirements" / "index.md"),
            "specsDir": str(tmp_path / "specs"),
            "pagesDir": str(tmp_path / "pages"),
            "testIdScanDirs": [],
            "pageHelperDirs": [],
            **extra.get("paths", {}),
        },
        "roles": [{"sheet": "Guest", "reqRole": "guest", "fixture": "page"}],
        "runtime": {"baseFixtures": ["page"], "pageFixture": "page", "pagesImport": "pages"},
    }


def test_assertion_decorator_and_external_helper_are_visible(tmp_path):
    helper = tmp_path / "helpers" / "crud.py"
    helper.parent.mkdir()
    helper.write_text(
        "from ai_autotest_framework.runtime import assertion\n"
        "class Crud:\n"
        "    @assertion\n"
        "    def check_created(self, ctx):\n"
        "        pass\n",
        encoding="utf-8",
    )
    helpers = load_assertion_helpers([str(helper.parent)])
    assert "check_created" in helpers
    assert assertion(lambda: None) is not None

    source = """
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()

def _crud(ctx):
    return Crud()

@check("created")
def _created(ctx, data=None):
    _crud(ctx).check_created(ctx)
"""
    analysis = analyze_page_object(source, helpers)
    assert analysis["checks"]["created"]["status"] == "implemented"
    assert analysis["checks"]["created"]["assertions"] >= 1


def test_local_assertion_helper_decorator_is_counted():
    source = """
from ai_autotest_framework.runtime import assertion, define_page
actions, checks, action, check = define_page()

@assertion
def helper(ctx):
    pass

@check("ready")
def _ready(ctx, data=None):
    helper(ctx)
"""
    assert "helper" in extract_assertion_helpers(source)
    analysis = analyze_page_object(source)
    assert analysis["checks"]["ready"]["status"] == "implemented"


def test_page_manifest_declares_dynamic_keys_without_stubs(tmp_path):
    source = """
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()
PAGE_ACTIONS = ("open-page",)
PAGE_CHECKS = ["page-is-visible"]
"""
    declared = declared_page_keys(source)
    assert declared["action"] == {"open-page"}
    assert declared["check"] == {"page-is-visible"}
    analysis = analyze_page_object(source)
    assert analysis["actions"]["open-page"]["status"] == "implemented"
    assert analysis["checks"]["page-is-visible"]["status"] == "implemented"

    model = {
        "tables": [{"id": "demo", "roles": ["guest"], "path": [], "states": []}],
        "tc": [
            {
                "id": "demo.tc1",
                "num": 1,
                "table": "demo",
                "title": "Case",
                "roles": ["guest"],
                "reqs": [],
                "epics": [],
                "features": [],
                "tags": [],
                "steps": [{"text": "open page", "id": "open-page", "data": None, "expects": [{"text": "visible", "id": "page-is-visible"}]}],
            }
        ],
    }
    config = _gen_config(tmp_path)
    pages_dir = Path(config["paths"]["pagesDir"])
    pages_dir.mkdir(parents=True)
    (pages_dir / "demo.py").write_text(source, encoding="utf-8")
    write_generated_files(model, config)
    assert "NotImplementedError" not in (pages_dir / "demo.py").read_text(encoding="utf-8")
    assert verify_generated_files(model, config) == []


def test_page_object_shares_module_between_tables(tmp_path):
    model_dir = tmp_path / "tables"
    model_dir.mkdir()
    (model_dir / "page.one.model.md").write_text(
        "# table: page.one\nrole: guest\npath: Page (/page)\n\n"
        "## tc1: One [DEMO-A-01]\n- open page\n  => one visible\n",
        encoding="utf-8",
    )
    (model_dir / "page.two.model.md").write_text(
        "# table: page.two\nrole: guest\npath: Page (/page)\npage-object: page.one\n\n"
        "## tc1: Two [DEMO-A-02]\n- open page\n  => two visible\n",
        encoding="utf-8",
    )
    loaded = load_text_model_dir(str(model_dir))
    assert loaded["problems"] == []
    assert loaded["model"]["tables"][1]["pageObject"] == "page.one"

    config = _gen_config(tmp_path)
    write_generated_files(loaded["model"], config)
    pages_dir = Path(config["paths"]["pagesDir"])
    assert (pages_dir / "page_one.py").exists()
    assert not (pages_dir / "page_two.py").exists()
    shared = (pages_dir / "page_one.py").read_text(encoding="utf-8")
    assert '@action("open-page")' in shared
    assert '@check("one-visible")' in shared and '@check("two-visible")' in shared
    spec_two = (Path(config["paths"]["specsDir"]) / "test_page_two.py").read_text(encoding="utf-8")
    assert "from pages.page_one import actions, checks" in spec_two
    assert verify_generated_files(loaded["model"], config) == []


def test_page_object_validation_reports_unknown_and_cycle(tmp_path):
    model_dir = tmp_path / "tables"
    model_dir.mkdir()
    (model_dir / "a.model.md").write_text(
        "# table: a\nrole: guest\npage-object: missing\n\n## tc1: A [DEMO-B-01]\n- step\n  => ok\n",
        encoding="utf-8",
    )
    loaded = load_text_model_dir(str(model_dir))
    assert any("unknown table" in item for item in loaded["problems"])

    model_dir2 = tmp_path / "tables2"
    model_dir2.mkdir()
    for name, target in (("a", "b"), ("b", "a")):
        (model_dir2 / f"{name}.model.md").write_text(
            f"# table: {name}\nrole: guest\npage-object: {target}\n\n"
            f"## tc1: {name} [DEMO-B-02]\n- step\n  => ok\n",
            encoding="utf-8",
        )
    loaded2 = load_text_model_dir(str(model_dir2))
    assert any("cycle" in item for item in loaded2["problems"])


def test_shared_state_and_wait_for_in_runtime():
    seen: list[object] = []

    def action(ctx, data=None):
        ctx.set_state("answer", 42)
        seen.append(ctx.get_state("answer"))

    def check(ctx, data=None):
        seen.append(ctx.state["answer"])

    run_case(
        {"steps": [{"text": "act", "expects": [{"text": "chk"}]}]},
        page=None,
        actions={"act": action},
        checks={"chk": check},
    )
    assert seen == [42, 42]

    def set_state(ctx, data=None):
        ctx.set_state("segment", "two")

    def check_state(ctx, data=None):
        assert ctx.get_state("segment") == "two"

    run_chain(
        {
            "segments": [
                {"name": "s1", "steps": [{"text": "set", "expects": []}]},
                {"name": "s2", "steps": [{"text": "check", "expects": [{"text": "state"}]}]},
            ]
        },
        page=None,
        actions={"set": set_state, "check": check_state},
        checks={"state": check_state},
    )

    ctx = PageContext(page=None)
    assert wait_until(lambda: "ok", timeout=1) == "ok"

    class FakeLocator:
        def __init__(self):
            self.calls = []

        def wait_for(self, **kwargs):
            self.calls.append(kwargs)

    class FakePage:
        def __init__(self):
            self.locator_obj = FakeLocator()

        def locator(self, selector):
            return self.locator_obj

    page = FakePage()
    ctx.page = page
    ctx.wait_for(".grid", timeout=2)
    assert page.locator_obj.calls == [{"state": "visible", "timeout": 2000.0}]


def test_graph_node_ready_and_runtime_wait():
    graph = parse_graph_file(
        """# graph: demo
start: root

## node: root
url: /
start: true
ready: .root

## edge: root-dashboard
from: root
to: root
- open root
  => root opened
""",
        "demo.graph.md",
    )["graph"]
    assert graph["nodes"][0]["ready"] == ".root"

    model = {
        "id": "demo",
        "start": "root",
        "nodes": graph["nodes"],
        "edges": [
            {
                "id": "root-dashboard",
                "source": "root",
                "target": "root",
                "steps": [
                    {
                        "text": "open root",
                        "id": "open-page-root",
                        "expects": [{"text": "root opened", "id": "page-root-opened"}],
                    }
                ],
            }
        ],
    }
    config = {"runtime": {"graphNavigation": {"readySelectors": {"root": ".grid"}, "readyTimeout": 2}}}
    page_text = render_graph_page_stub(model, config)
    assert 'ready=".grid"' in page_text
    assert "ready_timeout=2.0" in page_text

    class FakeLocator:
        def __init__(self):
            self.calls = []
            self.first = self

        def wait_for(self, **kwargs):
            self.calls.append(kwargs)

    class FakePage:
        def __init__(self):
            self.loc = FakeLocator()
            self.goto_args = None

        def goto(self, url, **kwargs):
            self.goto_args = (url, kwargs)

        def locator(self, selector):
            return self.loc

    page = FakePage()
    graph_open_page(PageContext(page=page), "/", ready=".grid", ready_timeout=2)
    assert page.goto_args == ("/", {"wait_until": "domcontentloaded"})
    assert page.loc.calls == [{"state": "visible", "timeout": 2000.0}]


def test_obligations_ignore_ui_literals_and_keep_branch_terms():
    assert extract_obligations("Кнопка в состоянии `disabled`.") == []
    assert extract_obligations('Кнопка в состоянии "disabled".') == []
    assert extract_obligations("Кнопка disabled.", {"ignorePatterns": [r"\bdisabled\b"]}) == []
    negative = extract_obligations("A guest cannot open the admin page.")[0]
    assert obligation_signal(negative, "the button is disabled") is True
    # A verb form is not a state: it must not prove a negative obligation.
    assert obligation_signal(negative, "the button disables save") is False
    quoted = extract_obligations("The toggle shows `In takt` or `Add to takt`.")[0]
    assert quoted["terms"] == ["takt", "add"]
    conditional = extract_obligations('If the "Delete" button is clicked, show confirmation.')[0]
    assert conditional["terms"] == ["delete", "button"]


def test_code_lint_scans_helper_dirs_and_respects_allow(tmp_path):
    pages = tmp_path / "pages"
    helpers = tmp_path / "helpers"
    pages.mkdir()
    helpers.mkdir()
    (helpers / "crud.py").write_text(
        "class Crud:\n"
        "    def slow(self):\n"
        "        self.page.wait_for_timeout(10)\n",
        encoding="utf-8",
    )
    config = _gen_config(tmp_path, paths={"pageHelperDirs": [str(helpers)]})
    findings = analyze_code(config)
    assert [item["rule"] for item in findings] == ["forbidden-sleep"]
    config["lint"] = {"code": {"allow": ["crud.py:slow"]}}
    assert analyze_code(config) == []


def test_config_validates_new_options():
    config = _gen_config(Path("/tmp"))
    config["paths"]["pageHelperDirs"] = "not-a-list"
    with pytest.raises(ValueError):
        validate_config(config, "atf.config.py")
    config = _gen_config(Path("/tmp"))
    config["runtime"]["graphNavigation"] = {"readySelectors": {"root": ""}}
    with pytest.raises(ValueError):
        validate_config(config, "atf.config.py")
    for bad_timeout in (float("nan"), float("inf"), 0, -1, "5", True):
        config = _gen_config(Path("/tmp"))
        config["runtime"]["graphNavigation"] = {"readyTimeout": bad_timeout}
        with pytest.raises(ValueError):
            validate_config(config, "atf.config.py")
    config = _gen_config(Path("/tmp"))
    config["runtime"]["graphNavigation"] = {"readyTimeout": 2.5}
    validate_config(config, "atf.config.py")
    config = _gen_config(Path("/tmp"))
    config["utr"] = {"ignorePatterns": "nope"}
    with pytest.raises(ValueError):
        validate_config(config, "atf.config.py")


def test_method_calls_do_not_resolve_to_same_file_helpers():
    source = """
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()

class Helpers:
    def is_visible(self, ctx):
        assert ctx is not None

@check("weak")
def _weak(ctx, data=None):
    ctx.page.is_visible()
"""
    analysis = analyze_page_object(source)
    assert analysis["checks"]["weak"]["status"] == "weak"
    assert analysis["checks"]["weak"]["assertions"] == 0


def test_code_lint_honours_allow_relative_to_nested_helper_dir(tmp_path):
    pages = tmp_path / "pages"
    helpers = pages / "helpers"
    helpers.mkdir(parents=True)
    (helpers / "crud.py").write_text(
        "class Crud:\n"
        "    def slow(self):\n"
        "        self.page.wait_for_timeout(10)\n",
        encoding="utf-8",
    )
    config = _gen_config(tmp_path, paths={"pageHelperDirs": [str(helpers)]})
    assert [item["rule"] for item in analyze_code(config)] == ["forbidden-sleep"]
    config["lint"] = {"code": {"allow": ["crud.py:slow"]}}
    assert analyze_code(config) == []
    config["lint"] = {"code": {"allow": ["helpers/crud.py:slow"]}}
    assert analyze_code(config) == []


def test_assertion_factory_form_marks_helpers():
    @assertion()
    def helper(ctx):
        return True

    assert helper(None) is True
    assert "helper" in extract_assertion_helpers("@assertion()\ndef helper(ctx):\n    pass\n")
    source = """
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()

@check("ready")
def _ready(ctx, data=None):
    helper(ctx)
"""
    analysis = analyze_page_object(source, {"helper"})
    assert analysis["checks"]["ready"]["status"] == "implemented"


def test_node_ready_without_config_and_graph_open_menu_waits():
    graph = parse_graph_file(
        """# graph: demo
start: root

## node: root
url: /
menu: Root
start: true
ready: .root
""",
        "demo.graph.md",
    )["graph"]
    model = {
        "id": "demo",
        "start": "root",
        "nodes": graph["nodes"],
        "edges": [
            {
                "id": "root-root",
                "source": "root",
                "target": "root",
                "steps": [{"text": "open root", "id": "open-menu-root", "expects": []}],
            }
        ],
    }
    page_text = render_graph_page_stub(model, {"runtime": {}})
    assert 'ready=".root"' in page_text
    assert "ready_timeout=10.0" in page_text

    class FakeLocator:
        def __init__(self):
            self.calls = []
            self.first = self

        def wait_for(self, **kwargs):
            self.calls.append(kwargs)

    class FakeLink:
        def __init__(self, calls):
            self.calls = calls

        def is_visible(self):
            return True

        def click(self, **kwargs):
            self.calls.append(("click", kwargs))

    class FakePage:
        def __init__(self):
            self.calls = []
            self.loc = FakeLocator()

        def get_by_role(self, role, **kwargs):
            return FakeLink(self.calls)

        def locator(self, selector):
            return self.loc

    page = FakePage()
    graph_open_menu(PageContext(page=page), "Root", wait_ms=0, ready=".root", ready_timeout=2)
    assert page.calls == [("click", {"force": True, "no_wait_after": True, "timeout": 5000})]
    assert page.loc.calls == [{"state": "visible", "timeout": 2000.0}]


def test_traceability_resolves_shared_page_object(tmp_path):
    pages_dir = tmp_path / "pages"
    helpers_dir = tmp_path / "helpers"
    pages_dir.mkdir()
    helpers_dir.mkdir()
    (helpers_dir / "crud.py").write_text(
        "from ai_autotest_framework.runtime import assertion\n"
        "@assertion\n"
        "def check_created(ctx):\n"
        "    pass\n",
        encoding="utf-8",
    )
    (pages_dir / "page_one.py").write_text(
        "from ai_autotest_framework.runtime import define_page\n"
        "actions, checks, action, check = define_page()\n"
        "@action(\"open-page\")\n"
        "def _open(ctx, data=None):\n"
        "    pass\n"
        "@check(\"two-visible\")\n"
        "def _two(ctx, data=None):\n"
        "    assert ctx is not None\n"
        "@check(\"created\")\n"
        "def _created(ctx, data=None):\n"
        "    check_created(ctx)\n",
        encoding="utf-8",
    )
    model = {
        "tables": [{"id": "page.one"}, {"id": "page.two", "pageObject": "page.one"}],
        "tc": [
            {
                "id": "page.two.tc1",
                "table": "page.two",
                "reqs": ["DEMO-A-02"],
                "title": "Two",
                "steps": [
                    {
                        "text": "open page",
                        "id": "open-page",
                        "expects": [
                            {"text": "two visible", "id": "two-visible"},
                            {"text": "created", "id": "created"},
                        ],
                    }
                ],
            }
        ],
    }
    data = build_traceability(
        requirements={
            "DEMO-A-02": {
                "epic": "Demo",
                "feature": "Page",
                "kind": "UI",
                "role": "guest",
                "screen": "/page",
                "file": "demo.md",
                "text": "Two is visible.",
            }
        },
        model=model,
        deferred=set(),
        results={"generatedAt": None, "requirements": {}},
        retired={},
        pages_dir=str(pages_dir),
        page_helper_dirs=[str(helpers_dir)],
    )
    assert data["gaps"] == []
    assert any(link["type"] == "implemented-by" and link["to"] == "check:two-visible" for link in data["links"])
    assert any(link["type"] == "implemented-by" and link["to"] == "check:created" for link in data["links"])
