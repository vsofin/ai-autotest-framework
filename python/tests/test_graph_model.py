from pathlib import Path

from ai_autotest_framework.codegen import render_graph_spec, verify_generated_files, write_generated_files
from ai_autotest_framework.graph import parse_graph_file
from ai_autotest_framework.text_model import load_text_model_dir

GRAPH = """# graph: vadc
start: root
after-auth: dashboard

## node: root
title: Главная страница
url: /
start: true

## node: login
title: Login
url: /login
menu-source: false

## node: dashboard
title: Dashboard
url: /dashboard
menu: Dashboard

## node: health-monitors
title: Health Monitors
url: /health-monitors
menu: Health Monitors

## node: target-groups
title: Target Groups
url: /target-groups
menu: Target Groups

## edge: login-to-dashboard
from: login
to: dashboard
- войти под учётной записью
"""

TABLE = """# table: {table}
title: {title}
node: {node}
kind: {kind}
role: user

## tc1: {title} [ADC-TEST-01]
- открыть состояние {node}
  => состояние {node} показано [ADC-TEST-01]
{tail}"""


def _write(tmp_path: Path, graph=GRAPH) -> Path:
    (tmp_path / "vadc.graph.md").write_text(graph, encoding="utf-8")
    for node in ("dashboard", "health-monitors", "target-groups"):
        for kind in ("positive", "negative"):
            table = f"{node.replace('-', '_')}.{kind}"
            tail = ""
            if node == "health-monitors" and kind == "positive":
                tail = "  -> link: target-groups | target_groups.positive.tc1, target_groups.negative.tc1\n"
            (tmp_path / f"{table}.model.md").write_text(
                TABLE.format(table=table, title=f"{node} {kind}", node=node, kind=kind, tail=tail),
                encoding="utf-8",
            )
    return tmp_path


def test_parse_graph_nodes_edges_and_menu_synthesis():
    parsed = parse_graph_file(GRAPH, "vadc.graph.md")
    assert parsed["problems"] == []
    graph = parsed["graph"]
    assert graph["start"] == "root"
    assert graph["afterAuth"] == "dashboard"
    assert {node["id"] for node in graph["nodes"]} == {"root", "login", "dashboard", "health-monitors", "target-groups"}
    assert any(edge["id"] == "login-to-dashboard" for edge in graph["edges"])


def test_graph_routes_and_link_expansion(tmp_path):
    loaded = load_text_model_dir(str(_write(tmp_path)))
    assert loaded["problems"] == []
    model = loaded["model"]
    assert model["format"] == "graph"
    graph = model["graph"]
    assert graph["startUrl"] == "/"
    # root -> health-monitors is one menu click; health-monitors -> target-groups is one menu click.
    assert graph["routes"]["health-monitors"]
    assert graph["routes"]["target-groups"]
    executions = model["executions"]
    assert len([item for item in executions if item["table"] == "health_monitors.positive"]) == 2
    linked = [item for item in executions if item["sourceCase"] == "health_monitors.positive.tc1"]
    assert {tuple(item["caseIds"]) for item in linked} == {
        ("health_monitors.positive.tc1", "target_groups.positive.tc1"),
        ("health_monitors.positive.tc1", "target_groups.negative.tc1"),
    }
    assert all(len(item["segments"]) == 2 for item in linked)
    assert all(segment["routeSteps"] for item in linked for segment in item["segments"])


def test_graph_spec_uses_root_open_click_route_and_subtests(tmp_path):
    loaded = load_text_model_dir(str(_write(tmp_path)))
    model = loaded["model"]
    table = next(item for item in model["tables"] if item["id"] == "health_monitors.positive")
    executions = [item for item in model["executions"] if item["table"] == table["id"]]
    config = {
        "paths": {"specsDir": str(tmp_path / "specs"), "pagesDir": str(tmp_path / "pages")},
        "runtime": {
            "pytestMarker": "vadc_gui",
            "baseFixtures": ["expect"],
            "pageFixture": "authenticated_page",
            "openImport": {"from": "e2e.page", "fn": "open"},
            "pagesImport": "pages",
        },
        "roles": [{"sheet": "User", "reqRole": "user", "fixture": "authenticated_page", "pageFixture": "authenticated_page"}],
    }
    spec = render_graph_spec(table, executions, model["graph"], model["tc"], config)
    assert 'open(authenticated_page, "/")' in spec
    assert "open-menu-health-monitors" in spec
    assert "open-menu-target-groups" in spec
    assert "run_chain(" in spec
    assert "subtests" in spec
    assert spec.endswith("\n") and not spec.endswith("\n\n")
    negative = next(item for item in model["tables"] if item["id"] == "health_monitors.negative")
    negative_execs = [item for item in model["executions"] if item["table"] == negative["id"]]
    negative_spec = render_graph_spec(negative, negative_execs, model["graph"], model["tc"], config)
    assert "run_case(" in negative_spec
    assert negative_spec.endswith("\n") and not negative_spec.endswith("\n\n")


def test_graph_codegen_write_and_verify(tmp_path):
    loaded = load_text_model_dir(str(_write(tmp_path)))
    model = loaded["model"]
    config = {
        "paths": {"specsDir": str(tmp_path / "specs"), "pagesDir": str(tmp_path / "pages")},
        "runtime": {
            "pytestMarker": "vadc_gui",
            "baseFixtures": ["expect"],
            "pageFixture": "authenticated_page",
            "openImport": {"from": "e2e.page", "fn": "open"},
            "pagesImport": "pages",
        },
        "roles": [{"sheet": "User", "reqRole": "user", "fixture": "authenticated_page", "pageFixture": "authenticated_page"}],
    }
    written = write_generated_files(model, config)
    assert any(Path(item).name == "vadc_graph.py" for item in written)
    assert verify_generated_files(model, config) == []


def test_graph_reports_unreachable_node_and_missing_table_kind(tmp_path):
    graph = GRAPH.replace('## node: target-groups\ntitle: Target Groups\nurl: /target-groups\nmenu: Target Groups\n', '''## node: target-groups
title: Target Groups
url: /target-groups
menu-source: false
''')
    graph = graph.replace('## node: health-monitors\ntitle: Health Monitors\nurl: /health-monitors\nmenu: Health Monitors\n', '''## node: health-monitors
title: Health Monitors
url: /health-monitors
menu-source: false
''')
    loaded = load_text_model_dir(str(_write(tmp_path, graph)))
    problems = "\n".join(loaded["problems"])
    assert "unreachable" in problems


def test_graph_link_limit_two_redirects(tmp_path):
    d = _write(tmp_path)
    # Add a chain health -> target -> health (third link should be rejected or bounded).
    p = d / "target_groups.positive.model.md"
    p.write_text(
        p.read_text(encoding="utf-8").replace(
            "  => состояние target-groups показано [ADC-TEST-01]\n",
            "  => состояние target-groups показано [ADC-TEST-01]\n  -> link: health-monitors | health_monitors.positive.tc1\n",
        ),
        encoding="utf-8",
    )
    loaded = load_text_model_dir(str(d))
    problems = "\n".join(loaded["problems"])
    assert "exceeds 2 redirects" in problems


def test_graph_same_node_link_runs_chain_in_subtests(tmp_path):
    d = _write(tmp_path)
    # Add two cases to a table and link the first to the second within the same node.
    p = d / "target_groups.positive.model.md"
    p.write_text(
        p.read_text(encoding="utf-8").replace(
            "  => состояние target-groups показано [ADC-TEST-01]\n",
            "  => состояние target-groups показано [ADC-TEST-01]\n"
            "  -> link: target-groups | target_groups.negative.tc1\n",
        ),
        encoding="utf-8",
    )
    loaded = load_text_model_dir(str(d))
    assert loaded["problems"] == []
    execution = next(
        item for item in loaded["model"]["executions"]
        if item["sourceCase"] == "target_groups.positive.tc1"
    )
    assert execution["caseIds"] == ["target_groups.positive.tc1", "target_groups.negative.tc1"]
    assert execution["segments"][1]["routeSteps"] == []
    assert execution["links"] == 1


def test_graph_reports_missing_positive_negative_pair(tmp_path):
    d = _write(tmp_path)
    (d / "target_groups.negative.model.md").unlink()
    loaded = load_text_model_dir(str(d))
    assert any("positive and one negative" in problem for problem in loaded["problems"])
