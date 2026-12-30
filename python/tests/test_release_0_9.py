"""Tests for the 0.9.0 framework improvements."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

import ai_autotest_framework.runtime as runtime_module
from ai_autotest_framework.codegen import render_graph_spec, render_spec
from ai_autotest_framework.completeness import analyze_completeness
from ai_autotest_framework.config import validate_config
from ai_autotest_framework.data import create_data, enter_case
from ai_autotest_framework.graph import case_states, graph_page_for_case
from ai_autotest_framework.page_ast import analyze_page_object
from ai_autotest_framework.runtime import PageContext, run_case, run_chain
from ai_autotest_framework.testid_gate import empty_policy
from ai_autotest_framework.text_model import load_text_model_dir, parse_text_model_file


GRAPH = """# graph: app
start: root

## node: root
title: Root
url: /

## node: dashboard
title: Dashboard
url: /dashboard
menu: Dashboard
allow-single-kind: true

## node: target
title: Target
url: /target
menu: Target
allow-single-kind: true
"""


def _table(table_id: str, lines: list[str], *, node: str | None = "dashboard", kind: str = "positive") -> str:
    header = [f"# table: {table_id}", f"title: {table_id}", "role: user"]
    if node is not None:
        header.extend([f"node: {node}", f"kind: {kind}"])
    return "\n".join([*header, "", *lines, ""])


def _config(dirpath: Path, runtime: dict | None = None) -> dict:
    return {
        "projectName": "test",
        "paths": {
            "root": str(dirpath),
            "e2eDir": str(dirpath),
            "requirementsDir": str(dirpath),
            "requirementsIndex": str(dirpath / "index.md"),
            "specsDir": str(dirpath / "specs"),
            "pagesDir": str(dirpath / "pages"),
            "testIdScanDirs": [],
        },
        "roles": [{"sheet": "User", "reqRole": "user", "fixture": "user"}],
        "runtime": {
            "openImport": {"from": "e2e.page", "fn": "open"},
            "stepImport": "ai_autotest_framework.runtime",
            "dataImport": "ai_autotest_framework.runtime",
            "pageImport": "ai_autotest_framework.runtime",
            "pagesImport": "e2e.pages",
            "pageFixture": "page",
            "baseFixtures": ["page"],
            **(runtime or {}),
        },
    }


def test_case_token_is_stable_within_case_and_changes_between_cases():
    data = create_data()
    data.enter_case("demo.tc1")
    first = data.case_token("default/tr")
    assert first.startswith("default/tr-")
    assert data.case_token("default/tr") == first
    assert data.case_token("other") == f"other-{first.rsplit('-', 1)[-1]}"
    data.enter_case("demo.tc2")
    second = data.case_token("default/tr")
    assert second != first


def test_inline_assertion_marker_recognizes_wrapper_call():
    source = """
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()

def _call(ctx, data=None):
    return False

@check("wrapped")
def _wrapped(ctx, data=None):
    _call(ctx, data)  # atf: assertion

@check("next-line")
def _next_line(ctx, data=None):
    # atf: assertion
    _call(ctx, data)

@check("weak")
def _weak(ctx, data=None):
    _call(ctx, data)
"""
    analysis = analyze_page_object(source)
    assert analysis["checks"]["wrapped"]["status"] == "implemented"
    assert analysis["checks"]["next-line"]["status"] == "implemented"
    assert analysis["checks"]["weak"]["status"] == "weak"


def test_runtime_skip_cleans_resources_and_converts_to_pytest_skip():
    events: list[str] = []

    def action(ctx, data=None):
        ctx.track_cleanup(lambda: events.append("cleanup"))
        ctx.skip("traffic unavailable")

    with pytest.raises(pytest.skip.Exception, match="traffic unavailable"):
        run_case({"steps": [{"text": "act", "expects": []}]}, page=object(), actions={"act": action}, checks={})
    assert events == ["cleanup"]


def test_run_chain_skips_segment_and_runs_the_rest():
    calls: list[str] = []

    def skip(ctx, data=None):
        calls.append("skip")
        ctx.skip("no infrastructure")

    def ok(ctx, data=None):
        calls.append("ok")

    data = {
        "segments": [
            {"name": "s1", "steps": [{"text": "skip", "expects": []}]},
            {"name": "s2", "steps": [{"text": "ok", "expects": []}]},
        ]
    }
    actions = {"skip": skip, "ok": ok}
    with pytest.raises(pytest.skip.Exception, match="chain segment\\(s\\) skipped"):
        run_chain(data, page=object(), actions=actions, checks={})
    assert calls == ["skip", "ok"]


def test_runtime_attach_helpers_use_allure(monkeypatch):
    class FakeAllure:
        attachment_type = SimpleNamespace(TEXT="TEXT", JSON="JSON", PNG="PNG", CSV="CSV")

        def __init__(self) -> None:
            self.calls: list[tuple[object, dict]] = []

        def attach(self, body, **kwargs):
            self.calls.append((body, kwargs))

    fake = FakeAllure()
    monkeypatch.setattr(runtime_module, "_allure", fake)
    ctx = PageContext(page=None)
    ctx.attach_text("raw", "hello")
    ctx.attach_json("payload", {"a": 1})
    ctx.attach_bytes("image", b"png", mime_type="image/png", extension="png")
    assert fake.calls[0][0] == "hello"
    assert fake.calls[0][1]["attachment_type"] == "TEXT"
    assert fake.calls[1][1]["attachment_type"] == "JSON"
    assert '"a": 1' in fake.calls[1][0]
    assert fake.calls[2][0] == b"png"
    assert fake.calls[2][1]["attachment_type"] == "PNG"


def test_flow_table_without_node_and_with_screens(tmp_path):
    (tmp_path / "app.graph.md").write_text(GRAPH, encoding="utf-8")
    (tmp_path / "flow.model.md").write_text(
        _table(
            "flow",
            [
                "screens: /services, /target-groups",
                "fixtures: traffic",
                "markers: flow_marker",
                "",
                "## tc1: Flow [APP-FLOW-01]",
                "- prepare flow",
                "  => flow works [APP-FLOW-01]",
            ],
            node=None,
        ),
        encoding="utf-8",
    )
    loaded = load_text_model_dir(str(tmp_path))
    assert loaded["problems"] == []
    model = loaded["model"]
    table = next(item for item in model["tables"] if item["id"] == "flow")
    assert table["node"] is None
    assert table["screens"] == ["/services", "/target-groups"]
    assert model.get("executions", []) == []
    states = case_states(model, "flow.tc1")
    assert {state["url"] for state in states} == {"/services", "/target-groups"}

    spec = render_spec(table, [item for item in model["tc"] if item["table"] == "flow"], _config(tmp_path))
    assert "def test_tc1_flow" in spec
    assert "traffic" in spec.split("def test_tc1_flow", 1)[1].split("):", 1)[0]
    assert "open-menu-" not in spec
    assert "pytestmark = pytest.mark.flow_marker" in spec
    assert 'from ai_autotest_framework.runtime import enter_case' in spec
    assert 'enter_case("flow.tc1")' in spec


def test_chain_unions_table_fixtures_and_markers(tmp_path):
    (tmp_path / "app.graph.md").write_text(GRAPH, encoding="utf-8")
    source = _table(
        "source",
        [
            "fixtures: source_fx",
            "",
            "## tc1: Source [APP-SOURCE-01]",
            "- open source",
            "  => source shown [APP-SOURCE-01]",
            "  -> link: target | target.tc1",
        ],
    )
    target = _table(
        "target",
        [
            "fixtures: target_fx",
            "markers: target_marker",
            "",
            "## tc1: Target [APP-TARGET-01]",
            "markers: case_marker",
            "- open target",
            "  => target shown [APP-TARGET-01]",
        ],
        node="target",
    )
    (tmp_path / "a.model.md").write_text(source, encoding="utf-8")
    (tmp_path / "b.model.md").write_text(target, encoding="utf-8")
    loaded = load_text_model_dir(str(tmp_path))
    assert loaded["problems"] == []
    model = loaded["model"]
    table = next(item for item in model["tables"] if item["id"] == "source")
    executions = [item for item in model["executions"] if item["table"] == "source"]
    config = _config(tmp_path, {"tableFixtures": {"target": ["traffic"]}, "tableMarkers": {"target": ["traffic_marker"]}})
    spec = render_graph_spec(
        table, executions, model["graph"], model["tc"], config, {item["id"]: item for item in model["tables"]}
    )
    signature = spec.split("def test_", 1)[1].split("):", 1)[0]
    assert "traffic" in signature and "target_fx" in signature and "source_fx" in signature
    assert "@pytest.mark.target_marker" in spec
    assert "@pytest.mark.case_marker" in spec
    assert "from ai_autotest_framework.runtime import enter_case" in spec
    assert 'enter_case("' in spec
    assert "Data.enter_case" not in spec


def test_intermediate_standalone_false_does_not_start_extra_chain(tmp_path):
    (tmp_path / "app.graph.md").write_text(GRAPH, encoding="utf-8")
    (tmp_path / "a.model.md").write_text(
        _table(
            "source",
            [
                "## tc1: Source [APP-SOURCE-01]",
                "- open source",
                "  => source shown [APP-SOURCE-01]",
                "  -> link: dashboard | middle.tc1",
            ],
        ),
        encoding="utf-8",
    )
    (tmp_path / "b.model.md").write_text(
        _table(
            "middle",
            [
                "## tc1: Middle [APP-MIDDLE-01]",
                "standalone: false",
                "- open middle",
                "  => middle shown [APP-MIDDLE-01]",
                "  -> link: target | target.tc1",
            ],
        ),
        encoding="utf-8",
    )
    (tmp_path / "c.model.md").write_text(
        _table(
            "target",
            [
                "## tc1: Target [APP-TARGET-01]",
                "standalone: false",
                "- open target",
                "  => target shown [APP-TARGET-01]",
            ],
            node="target",
        ),
        encoding="utf-8",
    )
    loaded = load_text_model_dir(str(tmp_path))
    assert loaded["problems"] == []
    executions = loaded["model"]["executions"]
    assert [item["sourceCase"] for item in executions] == ["source.tc1"]
    assert executions[0]["caseIds"] == ["source.tc1", "middle.tc1", "target.tc1"]


def test_data_codegen_enters_case_scope(tmp_path):
    source = (
        "# table: demo\nrole: user\npath: Demo (/demo)\n\n"
        "## tc1: Case [DEMO-TEST-01]\n"
        '- create | {"name": "Data.caseToken(\'default/tr\')"}\n'
        "  => created [DEMO-TEST-01]\n"
    )
    parsed = parse_text_model_file(source, "demo.model.md")
    assert parsed["problems"] == []
    spec = render_spec(parsed["table"], parsed["cases"], _config(tmp_path))
    assert 'from ai_autotest_framework.runtime import enter_case' in spec
    assert 'enter_case("demo.tc1")' in spec
    assert "Data.enter_case" not in spec
    assert "Data.caseToken('default/tr')" in spec


def test_python_markers_are_validated_and_normalized(tmp_path):
    source = (
        "# table: demo\nrole: user\npath: Demo (/demo)\n"
        "markers: smoke, @regression\n\n"
        "## tc1: Case [DEMO-TEST-01]\n"
        "markers: @fast\n"
        "- do it\n"
        "  => done [DEMO-TEST-01]\n"
    )
    parsed = parse_text_model_file(source, "demo.model.md")
    assert parsed["problems"] == []
    assert parsed["table"]["markers"] == ["smoke", "regression"]
    assert parsed["cases"][0]["markers"] == ["fast"]
    spec = render_spec(parsed["table"], parsed["cases"], _config(tmp_path))
    assert "pytestmark = [pytest.mark.smoke, pytest.mark.regression]" in spec
    assert "@pytest.mark.fast" in spec
    compile(spec, "demo.py", "exec")

    invalid = (
        "# table: demo\nrole: user\npath: Demo (/demo)\n"
        "markers: flow-marker\n\n"
        "## tc1: Case [DEMO-TEST-01]\n"
        "markers: case-marker\n"
        "- do it\n"
        "  => done [DEMO-TEST-01]\n"
    )
    invalid_parsed = parse_text_model_file(invalid, "demo.model.md")
    problems = "\n".join(invalid_parsed["problems"])
    assert 'invalid pytest marker "flow-marker"' in problems
    assert 'invalid pytest marker "case-marker"' in problems


def test_invalid_python_markers_from_config_raise_clear_errors(tmp_path):
    config = _config(tmp_path)
    config["runtime"]["pytestMarker"] = "flow-marker"
    with pytest.raises(ValueError, match="invalid pytest marker"):
        render_spec({"id": "demo", "roles": ["user"]}, [], config)

    config = _config(tmp_path, {"tableMarkers": {"demo": ["@smoke", "bad-marker"]}})
    with pytest.raises(ValueError, match="runtime.tableMarkers"):
        render_spec({"id": "demo", "roles": ["user"]}, [], config)

    base = {
        "projectName": "test",
        "paths": {
            "root": ".",
            "e2eDir": ".",
            "requirementsDir": ".",
            "requirementsIndex": "index.md",
            "specsDir": "specs",
            "pagesDir": "pages",
            "testIdScanDirs": [],
        },
        "roles": [{"sheet": "User", "reqRole": "user", "fixture": "user"}],
        "runtime": {},
    }
    for runtime in (
        {"pytestMarker": "flow-marker"},
        {"pytestMarker": ["@smoke", "class"]},
        {"tableMarkers": {"demo": ["flow-marker"]}},
    ):
        with pytest.raises(ValueError, match="invalid pytest marker|array of valid pytest markers"):
            validate_config({**base, "runtime": runtime}, "atf.config")
    validate_config({**base, "runtime": {"pytestMarker": ["@smoke"], "tableMarkers": {"demo": ["@ui"]}}}, "atf.config")


def test_empty_table_metadata_is_reported():
    for field in ("screens", "fixtures", "markers"):
        source = (
            "# table: demo\n"
            "role: user\n"
            "path: /demo\n"
            f"{field}:\n"
            "\n"
            "## tc1: Case [DEMO-TEST-01]\n"
            "- do it\n"
            "  => done [DEMO-TEST-01]\n"
        )
        parsed = parse_text_model_file(source, "demo.model.md")
        assert any(f"table {field} is empty" in problem for problem in parsed["problems"])


def test_inline_assertion_marker_ignores_strings_and_handles_multiline_call():
    source = '''
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()

def _call(ctx, data=None, text=""):
    return False

@check("string-only")
def _string_only(ctx, data=None):
    _call(ctx, data, "# atf: assertion")

@check("multi-line")
def _multi_line(ctx, data=None):
    _call(
        ctx,
        data,
    )  # atf: assertion

@check("weak")
def _weak(ctx, data=None):
    _call(ctx, data)
'''
    analysis = analyze_page_object(source)
    assert analysis["checks"]["string-only"]["status"] == "weak"
    assert analysis["checks"]["multi-line"]["status"] == "implemented"
    assert analysis["checks"]["weak"]["status"] == "weak"


def test_case_token_is_shared_by_generator_instances_and_context_helper():
    first = create_data()
    second = create_data()
    enter_case("demo.tc1")
    token = second.case_token("default/tr")
    assert token.startswith("default/tr-")
    assert first.case_token("default/tr") == token
    enter_case("demo.tc2")
    assert second.case_token("default/tr") != token


def test_attach_json_survives_unserializable_data(monkeypatch):
    class FakeAllure:
        attachment_type = SimpleNamespace(TEXT="TEXT", JSON="JSON", PNG="PNG", CSV="CSV")

        def __init__(self) -> None:
            self.calls: list[tuple[object, dict]] = []

        def attach(self, body, **kwargs):
            self.calls.append((body, kwargs))

    fake = FakeAllure()
    monkeypatch.setattr(runtime_module, "_allure", fake)
    ctx = PageContext(page=None)
    circular: dict[str, object] = {}
    circular["self"] = circular
    ctx.attach_json("circular", circular)
    ctx.attach_json("opaque", {"value": object()})
    ctx.attach_text("raw", "hello")
    ctx.attach_bytes("data", "a,b", mime_type="text/csv")
    assert len(fake.calls) == 4
    assert "self" in str(fake.calls[0][0])
    assert "opaque" == fake.calls[1][1]["name"]
    assert fake.calls[2][1]["attachment_type"] == "TEXT"
    assert fake.calls[3][1]["extension"] == "csv"
    assert fake.calls[3][1]["attachment_type"] == "CSV"


def test_explicit_node_none_and_kind_none_are_flow_tables(tmp_path):
    (tmp_path / "app.graph.md").write_text(GRAPH, encoding="utf-8")
    (tmp_path / "flow.model.md").write_text(
        "# table: flow\n"
        "title: flow\n"
        "role: user\n"
        "node: none\n"
        "kind: none\n"
        "screens: /flow-one, /flow-two\n"
        "\n"
        "## tc1: Flow [APP-FLOW-01]\n"
        "- prepare flow\n"
        "  => flow works [APP-FLOW-01]\n",
        encoding="utf-8",
    )
    loaded = load_text_model_dir(str(tmp_path))
    assert loaded["problems"] == []
    table = next(item for item in loaded["model"]["tables"] if item["id"] == "flow")
    assert table["node"] is None
    assert table.get("kind") is None
    assert table["screens"] == ["/flow-one", "/flow-two"]
    assert loaded["model"]["executions"] == []
    assert graph_page_for_case(loaded["model"], "flow.tc1") == {"graphId": None, "pageId": None}


def test_case_level_fixtures_and_screens(tmp_path):
    (tmp_path / "app.graph.md").write_text(GRAPH, encoding="utf-8")
    (tmp_path / "flow.model.md").write_text(
        "# table: flow\n"
        "title: flow\n"
        "role: user\n"
        "node: none\n"
        "screens: /table-screen\n"
        "fixtures: table_fx\n"
        "\n"
        "## tc1: Flow [APP-FLOW-01]\n"
        "screens: /case-screen\n"
        "fixtures: case_fx\n"
        "- prepare flow\n"
        "  => flow works [APP-FLOW-01]\n",
        encoding="utf-8",
    )
    loaded = load_text_model_dir(str(tmp_path))
    assert loaded["problems"] == []
    table = next(item for item in loaded["model"]["tables"] if item["id"] == "flow")
    case = next(item for item in loaded["model"]["tc"] if item["id"] == "flow.tc1")
    assert case["fixtures"] == ["case_fx"]
    assert case["screens"] == ["/case-screen"]
    states = case_states(loaded["model"], "flow.tc1")
    assert {state["url"] for state in states} == {"/table-screen", "/case-screen"}
    spec = render_spec(table, [case], _config(tmp_path))
    signature = spec.split("def test_", 1)[1].split("):", 1)[0]
    assert "table_fx" in signature
    assert "case_fx" in signature
    assert 'enter_case("flow.tc1")' in spec


def test_screens_feed_reverse_route_coverage(tmp_path):
    (tmp_path / "app.graph.md").write_text(GRAPH, encoding="utf-8")
    (tmp_path / "flow.model.md").write_text(
        "# table: flow\n"
        "title: flow\n"
        "role: user\n"
        "node: none\n"
        "screens: /flow-one, /flow-two\n"
        "\n"
        "## tc1: Flow [APP-FLOW-01]\n"
        "- prepare flow\n"
        "  => flow works [APP-FLOW-01]\n",
        encoding="utf-8",
    )
    loaded = load_text_model_dir(str(tmp_path))
    report = analyze_completeness(
        requirements={},
        model=loaded["model"],
        pages={},
        deferred=set(),
        unit_refs={},
        app_routes=["/flow-one", "/flow-two", "/unmodelled"],
        app_test_ids={},
        used_test_ids=set(),
        test_id_policy=empty_policy(),
    )
    assert report["summary"]["routesWithoutModel"] == ["/unmodelled"]
