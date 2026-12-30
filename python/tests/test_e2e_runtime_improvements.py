from __future__ import annotations

from pathlib import Path

import pytest

from ai_autotest_framework.data import Data, StateRef
from ai_autotest_framework.graph import attach_graph_model
from ai_autotest_framework.page_ast import duplicate_page_keys
from ai_autotest_framework.runtime import define_page, resolve_data, run_case, run_chain
from ai_autotest_framework.text_model import load_text_model_dir, parse_text_model_file
from ai_autotest_framework.utr_obligations import extract_obligations, obligation_signal


def test_standalone_false_is_parsed_and_skips_target_execution(tmp_path):
    graph = {
        "id": "demo",
        "start": "root",
        "nodes": [
            {"id": "root", "title": "Root", "url": "/", "menu": "Dashboard", "menuSource": True},
            {"id": "target", "title": "Target", "url": "/target", "menu": "Target", "menuSource": True},
        ],
        "edges": [],
    }
    tables = [
        {"id": "source", "node": "root", "kind": "positive", "roles": ["user"], "standalone": True},
        {"id": "target", "node": "target", "kind": "positive", "roles": ["user"], "standalone": True},
    ]
    cases = [
        {
            "id": "source.tc1",
            "num": 1,
            "table": "source",
            "title": "Source",
            "roles": ["user"],
            "reqs": [],
            "tags": [],
            "steps": [{"text": "open", "id": "open", "data": None, "expects": []}],
            "links": [{"node": "target", "cases": ["target.tc1"]}],
        },
        {
            "id": "target.tc1",
            "num": 1,
            "table": "target",
            "title": "Target",
            "roles": ["user"],
            "reqs": [],
            "tags": [],
            "standalone": False,
            "steps": [{"text": "check", "id": "check", "data": None, "expects": [{"text": "visible", "id": "visible"}]}],
        },
    ]
    problems, result = attach_graph_model(graph, tables, cases, file_label="demo", policy={"requireKindPairs": False, "allowStartTables": True})
    assert problems == []
    names = [e["name"] for e in result["executions"]]
    assert any("then_target_tc1" in name for name in names)
    assert not any(name == "test_target_tc1_target" for name in names)
    assert len(result["executions"]) == 1


def test_standalone_directive_round_trips_in_model_text():
    parsed = parse_text_model_file(
        "# table: demo\nrole: user\nstandalone: false\n\n"
        "## tc1: Case [DEMO-E2E-01]\n"
        "standalone: true\n"
        "- step\n"
        "  => ok [DEMO-E2E-01]\n",
        "demo.model.md",
    )
    assert parsed["problems"] == []
    assert parsed["table"]["standalone"] is False
    assert parsed["cases"][0]["standalone"] is True


def test_data_ref_and_dict_state_are_resolved_in_runtime():
    assert isinstance(Data.ref("name"), StateRef)
    seen = []

    def set_name(ctx, data=None):
        ctx.set_state("name", "default/e2e-demo")

    def use_ref(ctx, data=None):
        seen.append(data)

    run_case(
        {
            "steps": [
                {"text": "set", "id": "set", "data": None, "expects": []},
                {
                    "text": "use",
                    "id": "use",
                    "data": Data.ref("name"),
                    "expects": [],
                },
                {
                    "text": "use-dict",
                    "id": "use-dict",
                    "data": {"Name": {"$state": "name"}, "Other": [Data.ref("name")]},
                    "expects": [],
                },
            ]
        },
        page=None,
        actions={"set": set_name, "use": use_ref, "use-dict": use_ref},
        checks={},
    )
    assert seen == ["default/e2e-demo", {"Name": "default/e2e-demo", "Other": ["default/e2e-demo"]}]
    assert resolve_data({"x": {"$ref": "name"}}, {"name": "v"}) == {"x": "v"}


def test_duplicate_page_keys_and_runtime_registry_detect_duplicates():
    source = """
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()

@action("same")
def _one(ctx, data=None):
    pass

@action("same")
def _two(ctx, data=None):
    pass
"""
    assert duplicate_page_keys(source) == ["action:same"]
    actions, checks, action, check = define_page()
    action("k", lambda ctx, data=None: None)
    with pytest.raises(ValueError, match="duplicate action"):
        action("k", lambda ctx, data=None: None)
    check("c", lambda ctx, data=None: None)
    with pytest.raises(ValueError, match="duplicate check"):
        check("c", lambda ctx, data=None: None)


def test_direct_page_link_gets_fallback_edge():
    graph = {
        "id": "demo",
        "start": "direct",
        "nodes": [
            {"id": "direct", "title": "Direct", "url": "/direct", "menu": "", "menuSource": False},
            {"id": "target", "title": "Target", "url": "/target", "menu": "Target", "menuSource": True},
        ],
        "edges": [],
    }
    tables = [
        {"id": "direct", "node": "direct", "kind": "positive", "roles": ["user"]},
        {"id": "target", "node": "target", "kind": "positive", "roles": ["user"]},
    ]
    cases = [
        {
            "id": "direct.tc1",
            "num": 1,
            "table": "direct",
            "title": "Direct",
            "roles": ["user"],
            "reqs": [],
            "tags": [],
            "steps": [{"text": "open", "id": "open", "data": None, "expects": []}],
            "links": [{"node": "target", "cases": ["target.tc1"]}],
        },
        {
            "id": "target.tc1",
            "num": 1,
            "table": "target",
            "title": "Target",
            "roles": ["user"],
            "reqs": [],
            "tags": [],
            "steps": [{"text": "check", "id": "check", "data": None, "expects": [{"text": "visible", "id": "visible"}]}],
        },
    ]
    problems, result = attach_graph_model(graph, tables, cases, file_label="demo", policy={"requireKindPairs": False, "allowStartTables": True})
    assert problems == []
    edges = result["graph"]["edges"]
    assert any(edge["id"] == "direct-direct-target" for edge in edges)
    chain = next(e for e in result["executions"] if len(e["segments"]) > 1)
    assert any(step["id"] == "open-page-target" for step in chain["segments"][1]["routeSteps"])


def test_russian_obligation_ruleset_is_opt_in():
    assert extract_obligations("Гость не может открыть раздел.") == []
    config = {"obligationRuleset": "ru-utr"}
    negative = extract_obligations("Гость не может открыть раздел.", config)
    assert negative and negative[0]["kind"] == "negative"
    assert obligation_signal(negative[0], "раздел недоступен", config) is True
    boundary = extract_obligations("Длина имени от 2 до 40 символов.", config)
    assert any(item["kind"] == "boundary" for item in boundary)
    branch = extract_obligations('Режим "A" или "B".', config)
    assert any(item["kind"] == "branches" for item in branch)

def test_link_only_alias_is_the_inverse_of_standalone():
    parsed = parse_text_model_file(
        "# table: demo\nrole: user\nlink-only: true\n\n"
        "## tc1: Case [DEMO-E2E-01]\n"
        "link-only: false\n"
        "- step\n"
        "  => ok [DEMO-E2E-01]\n",
        "demo.model.md",
    )
    assert parsed["problems"] == []
    assert parsed["table"]["standalone"] is False
    assert parsed["cases"][0]["standalone"] is True


def test_standalone_false_without_link_target_is_a_problem():
    graph = {
        "id": "demo",
        "start": "root",
        "nodes": [{"id": "root", "title": "Root", "url": "/", "menu": "Dashboard", "menuSource": True}],
        "edges": [],
    }
    tables = [{"id": "solo", "node": "root", "kind": "positive", "roles": ["user"], "standalone": False}]
    cases = [
        {
            "id": "solo.tc1",
            "num": 1,
            "table": "solo",
            "title": "Solo",
            "roles": ["user"],
            "reqs": [],
            "tags": [],
            "steps": [{"text": "open", "id": "open", "data": None, "expects": []}],
        }
    ]
    problems, result = attach_graph_model(
        graph, tables, cases, file_label="demo", policy={"requireKindPairs": False, "allowStartTables": True}
    )
    assert any("standalone: false" in problem and "solo.tc1" in problem for problem in problems)
    assert result["executions"] == []


def test_standalone_false_without_graph_is_a_problem(tmp_path):
    (tmp_path / "solo.model.md").write_text(
        "# table: solo\nrole: user\nstandalone: false\n\n"
        "## tc1: Solo [DEMO-E2E-01]\n"
        "- open\n"
        "  => ok [DEMO-E2E-01]\n",
        encoding="utf-8",
    )
    loaded = load_text_model_dir(tmp_path)
    assert any("standalone: false" in problem and "solo" in problem for problem in loaded["problems"])


def test_resolve_data_keeps_non_plain_objects():
    import datetime

    date = datetime.datetime(2020, 1, 1)
    resolved = resolve_data({"d": date, "r": Data.ref("name")}, {"name": "v"})
    assert resolved["d"] is date
    assert resolved["r"] == "v"


def test_duplicate_keys_count_every_decorator():
    source = (
        "from x import action, check\n"
        "class P:\n"
        '    @action("k")\n'
        '    @check("k")\n'
        "    def m1(self):\n"
        "        pass\n"
        "\n"
        '    @action("k")\n'
        '    @check("k")\n'
        "    def m2(self):\n"
        "        pass\n"
    )
    assert duplicate_page_keys(source) == ["action:k", "check:k"]


def test_duplicate_keys_accept_keyword_key():
    source = (
        "from x import action\n"
        '@action(key="k")\n'
        "def a(ctx):\n"
        "    pass\n"
        "\n"
        '@action(key="k")\n'
        "def b(ctx):\n"
        "    pass\n"
    )
    assert duplicate_page_keys(source) == ["action:k"]


def test_russian_negative_signal_ignores_bare_negation():
    config = {"obligationRuleset": "ru-utr"}
    negative = extract_obligations("Гость не может открыть раздел.", config)
    assert negative and negative[0]["kind"] == "negative"
    assert obligation_signal(negative[0], "пользователь не авторизован", config) is False
    assert obligation_signal(negative[0], "раздел недоступен", config) is True


def test_obligation_ruleset_auto_follows_lint_ruleset():
    text = "Гость не может открыть раздел."
    assert extract_obligations(text, {"obligationRuleset": "auto", "lint": {"ruleset": "ste100"}}) == []
    russian = extract_obligations(text, {"obligationRuleset": "auto", "lint": {"ruleset": "ru-utr"}})
    assert russian and russian[0]["kind"] == "negative"
    assert extract_obligations(text, {"obligationRuleset": "ru"})[0]["kind"] == "negative"


def test_state_refs_resolve_across_chain_segments_and_report_missing_keys():
    seen = []

    def set_name(ctx, data=None):
        ctx.set_state("name", "chain-value")

    def use_ref(ctx, data=None):
        seen.append(data)

    run_chain(
        {
            "segments": [
                {"name": "first", "steps": [{"text": "set", "id": "set", "data": None, "expects": []}]},
                {
                    "name": "second",
                    "steps": [{"text": "use", "id": "use", "data": Data.ref("name"), "expects": []}],
                },
            ]
        },
        page=None,
        actions={"set": set_name, "use": use_ref},
        checks={},
    )
    assert seen == ["chain-value"]
    with pytest.raises(KeyError, match="ATF state key"):
        resolve_data(Data.ref("missing"), {})
