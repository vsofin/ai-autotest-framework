from __future__ import annotations

from pathlib import Path

from ai_autotest_framework.app_source import normalize_route
from ai_autotest_framework.code_lint import analyze_code
from ai_autotest_framework.codegen import render_spec
from ai_autotest_framework.config import define_config
from ai_autotest_framework.fixes import fix_standalone_targets
from ai_autotest_framework.graph import parse_graph_file
from ai_autotest_framework.model_view import diff_models, model_text
from ai_autotest_framework.nested import NestedTable, compact_text, norm_text, pick_option
from ai_autotest_framework.page_ast import load_assertion_helpers
from ai_autotest_framework.runtime import run_case
from ai_autotest_framework.text import same_generated_text, same_text
from ai_autotest_framework.text_model import (
    contains_data_call,
    format_text_model_table,
    parse_text_model_file,
)
from ai_autotest_framework.utr_obligations import evaluate_obligations, extract_obligations, obligation_signal


def _config(tmp_path: Path) -> dict:
    cfg = define_config(
        projectName="demo",
        language="python",
        paths={
            "root": str(tmp_path),
            "pagesDir": str(tmp_path / "pages"),
            "specsDir": str(tmp_path / "specs"),
            "modelDir": str(tmp_path / "model"),
        },
        roles=[{"sheet": "User", "reqRole": "user", "fixture": "page"}],
    )
    return cfg


def test_structured_data_generators_are_rendered_and_imported(tmp_path):
    source = (
        "# table: demo\nrole: user\n\n"
        "## tc1: Create [DEMO-E2E-01]\n"
        "- create record | {\"Name\": \"Data.unique('default/e2e')\", \"Ref\": \"Data.ref('created')\"}\n"
        "  => record created [DEMO-E2E-01]\n"
    )
    parsed = parse_text_model_file(source, "demo.model.md")
    assert parsed["problems"] == []
    data = parsed["cases"][0]["steps"][0]["data"]
    assert contains_data_call(data)
    assert data["Name"] == "Data.unique('default/e2e')"
    rendered_model = format_text_model_table(parsed["table"], parsed["cases"])
    assert "Data.unique('default/e2e')" in rendered_model
    spec = render_spec(parsed["table"], parsed["cases"], _config(tmp_path))
    assert "from ai_autotest_framework.runtime import Data" in spec
    assert 'Data.unique(\'default/e2e\')' in spec
    assert 'Data.ref(\'created\')' in spec

    bad = parse_text_model_file(
        "# table: demo\nrole: user\n\n## tc1: Create [DEMO-E2E-01]\n- create | {\"Name\": \"Data.missing()\"}\n  => ok [DEMO-E2E-01]\n",
        "demo.model.md",
    )
    assert any("unknown data generator Data.missing" in problem for problem in bad["problems"])


def test_step_save_captures_action_result(tmp_path):
    source = (
        "# table: demo\nrole: user\n\n"
        "## tc1: Save [DEMO-E2E-01]\n"
        "- create record #create\n"
        "  save: created\n"
        "- verify record #verify\n"
        "  => record uses saved name [DEMO-E2E-01]\n"
    )
    parsed = parse_text_model_file(source, "demo.model.md")
    assert parsed["problems"] == []
    assert parsed["cases"][0]["steps"][0]["save"] == "created"
    rendered = format_text_model_table(parsed["table"], parsed["cases"])
    assert "  save: created" in rendered
    spec = render_spec(parsed["table"], parsed["cases"], _config(tmp_path))
    assert "'save': \"created\"" in spec

    def create(ctx, data=None):
        return "default/e2e-created"

    def verify(ctx, data=None):
        assert ctx.get_state("created") == "default/e2e-created"

    steps = parsed["cases"][0]["steps"]
    run_case(
        {"steps": steps},
        page=None,
        actions={"create": create, "verify": verify},
        checks={"record-uses-saved-name": lambda ctx, data=None: None},
    )


def test_save_without_step_is_a_problem():
    parsed = parse_text_model_file(
        "# table: demo\nrole: user\n\n## tc1: Case [DEMO-E2E-01]\nsave: x\n- step\n  => ok [DEMO-E2E-01]\n",
        "demo.model.md",
    )
    assert any("save without a preceding step" in problem for problem in parsed["problems"])


def test_assertion_aliases_are_discovered(tmp_path):
    helpers = tmp_path / "helpers"
    helpers.mkdir()
    (helpers / "checks.py").write_text(
        "from ai_autotest_framework.runtime import assertion\n\n"
        "@assertion\n"
        "def check_bound_record(ctx, data=None):\n"
        "    assert data\n\n"
        "check_bound_service = check_bound_record\n"
        "alias2 = check_bound_service\n",
        encoding="utf-8",
    )
    found = load_assertion_helpers([str(helpers)])
    assert {"check_bound_record", "check_bound_service", "alias2"} <= found


def test_assertion_alias_chain_spans_files_and_ignores_wrapper_calls(tmp_path):
    helpers = tmp_path / "helpers"
    helpers.mkdir()
    (helpers / "a.py").write_text("a_alias = b_alias\n", encoding="utf-8")
    (helpers / "b.py").write_text("b_alias = c_alias\n", encoding="utf-8")
    (helpers / "c.py").write_text(
        "from ai_autotest_framework.runtime import assertion\n\n"
        "@assertion\n"
        "def check_base(ctx, data=None):\n"
        "    assert data\n\n"
        "c_alias = check_base\n",
        encoding="utf-8",
    )
    found = load_assertion_helpers([str(helpers)])
    assert {"check_base", "c_alias", "b_alias", "a_alias"} <= found

    (helpers / "d.py").write_text(
        "from ai_autotest_framework.runtime import assertion\n\n"
        "def wrap(fn):\n"
        "    return fn\n\n"
        "@assertion\n"
        "def check_other(ctx, data=None):\n"
        "    assert data\n\n"
        "wrapped = wrap(check_other)\n\n"
        "class Holder:\n"
        "    assertion = check_other\n\n"
        "flag = Holder.assertion\n",
        encoding="utf-8",
    )
    found = load_assertion_helpers([str(helpers)])
    assert "check_other" in found
    assert "wrapped" not in found
    assert "flag" not in found


def test_ru_negative_signal_accepts_error_and_not_saved_wording():
    config = {"obligationRuleset": "ru-utr"}
    obligation = extract_obligations("Кнопка не сохраняет пустую запись.", config)[0]
    assert obligation["kind"] == "negative"
    assert obligation_signal(obligation, "показана ошибка валидации", config) is True
    assert obligation_signal(obligation, "запись не сохранена", config) is True


def test_strict_branch_coverage_requires_distinct_parts():
    config = {"obligationRuleset": "ru-utr", "strictBranchCoverage": True}
    obligation = extract_obligations('Режим "A" или "B" сохраняется.', config)
    branch = next(item for item in obligation if item["kind"] == "branches")
    same_part = [
        {
            "title": "A и B в одном ожидании",
            "steps": [{"text": "открыть", "expects": [{"text": "показаны A и B"}]}],
        }
    ]
    assert evaluate_obligations([branch], same_part, code=None, config=config)[0]["covered"] is False
    separate = [
        {
            "title": "Два режима",
            "steps": [
                {"text": "режим A", "expects": [{"text": "A сохраняется"}]},
                {"text": "режим B", "expects": [{"text": "B сохраняется"}]},
            ],
        }
    ]
    assert evaluate_obligations([branch], separate, code=None, config=config)[0]["covered"] is True
    other_flow = [
        {
            "title": "Other flow",
            "steps": [
                {"text": "open page", "expects": [{"text": "shows list"}]},
                {"text": "submit form", "expects": [{"text": "dialog"}]},
            ],
        }
    ]
    assert evaluate_obligations([branch], other_flow, code=None, config=config)[0]["covered"] is False
    overlap = next(
        item
        for item in extract_obligations('Режим "Банк" или "Банкомат" сохраняется.', config)
        if item["kind"] == "branches"
    )
    overlap_cases = [
        {
            "title": "Two options",
            "steps": [
                {"text": "Открыть Банкомат", "expects": [{"text": "Открыт Банкомат"}]},
                {"text": "Открыть Банк", "expects": [{"text": "Открыт Банк"}]},
            ],
        }
    ]
    assert evaluate_obligations([overlap], overlap_cases, code=None, config=config)[0]["covered"] is True


def test_code_lint_inline_allow_sleep(tmp_path):
    pages = tmp_path / "pages"
    pages.mkdir()
    (pages / "demo.py").write_text(
        "def slow(page):\n"
        "    page.wait_for_timeout(10)  # atf: allow-sleep -- angular re-render\n\n"
        "def not_allowed(page):\n"
        "    # atf: allow-sleep\n"
        "    page.wait_for_timeout(10)\n\n"
        "def trailing(page):\n"
        "    page.wait_for_timeout(10)  # atf: allow-sleep -- first call\n"
        "    page.wait_for_timeout(20)\n\n"
        "def unmarked(page):\n"
        "    page.wait_for_timeout(10)\n",
        encoding="utf-8",
    )
    config = _config(tmp_path)
    config["modelSource"] = None
    findings = analyze_code(config)
    assert [item["function"] for item in findings] == ["trailing", "unmarked"]
    assert all(item["rule"] == "forbidden-sleep" for item in findings)


def test_generated_text_ignores_trailing_blank_lines_but_same_text_keeps_contract():
    assert same_text("a\nb\n", "a\nb") is False
    assert same_generated_text("a\nb\n\n", "a\nb\n") is True
    assert same_generated_text("a\r\nb\r\n\r\n", "a\nb") is True


def test_route_braces_are_normalized():
    assert normalize_route("/users/{id}/edit") == "/users/:param/edit"
    assert normalize_route("/users/<id>") == "/users/:param"
    assert normalize_route("/users/42") == "/users/:param"


def test_fix_standalone_targets_inserts_and_is_idempotent(tmp_path):
    model_dir = tmp_path / "model"
    model_dir.mkdir()
    source = model_dir / "source.model.md"
    target = model_dir / "target.model.md"
    source.write_text(
        "# table: source\nrole: user\n\n## tc1: Source [DEMO-E2E-01]\n"
        "- open\n  => ok [DEMO-E2E-01]\n  -> link: target | target.tc1\n",
        encoding="utf-8",
    )
    target.write_text(
        "# table: target\nrole: user\n\n## tc1: Target [DEMO-E2E-01]\n"
        "- step\n  => ok [DEMO-E2E-01]\n",
        encoding="utf-8",
    )
    changed = fix_standalone_targets(model_dir)
    assert changed == ["target.tc1"]
    text = target.read_text(encoding="utf-8")
    assert "## tc1: Target [DEMO-E2E-01]\nstandalone: false\n" in text
    assert fix_standalone_targets(model_dir) == []


def test_fix_standalone_targets_honours_alias_overrides_and_conflicts(tmp_path):
    model_dir = tmp_path / "model"
    model_dir.mkdir()
    (model_dir / "source.model.md").write_text(
        "# table: source\nrole: user\n\n## tc1: Source [DEMO-E2E-01]\n"
        "- open\n  => ok [DEMO-E2E-01]\n"
        "  -> link: target | target.tc1, target.tc2, target.tc3, target.tc4\n",
        encoding="utf-8",
    )
    target = model_dir / "target.model.md"
    target.write_text(
        "# table: target\nrole: user\nstandalone: false\n\n"
        "## tc1: Link alias [DEMO-E2E-01]\nlink_only: false\n- step\n  => ok [DEMO-E2E-01]\n\n"
        "## tc2: Inherited [DEMO-E2E-01]\n- step\n  => ok [DEMO-E2E-01]\n\n"
        "## tc3: Explicit [DEMO-E2E-01]\nstandalone: true\n- step\n  => ok [DEMO-E2E-01]\n\n"
        "## tc4: Conflicting [DEMO-E2E-01]\nstandalone: true\nlink_only: false\n- step\n  => ok [DEMO-E2E-01]\n",
        encoding="utf-8",
    )
    assert fix_standalone_targets(model_dir, validate=lambda _changed: False) == []
    assert "link_only: false" in target.read_text(encoding="utf-8")
    assert fix_standalone_targets(model_dir) == ["target.tc1", "target.tc3", "target.tc4"]
    fixed = target.read_text(encoding="utf-8")
    assert "## tc1: Link alias [DEMO-E2E-01]\nstandalone: false\n" in fixed
    assert "## tc2: Inherited [DEMO-E2E-01]\n- step" in fixed
    assert "## tc3: Explicit [DEMO-E2E-01]\nstandalone: false\n" in fixed
    assert "## tc4: Conflicting [DEMO-E2E-01]\nstandalone: false\n- step" in fixed
    assert "standalone: true" not in fixed
    assert "link_only" not in fixed
    assert fix_standalone_targets(model_dir) == []


class _FakeOption:
    def __init__(self, log: list[str], text: str) -> None:
        self.log = log
        self.text = text

    def evaluate(self, script: str) -> None:
        self.log.append(f"click:{self.text}")

    def inner_text(self) -> str:
        return self.text


class _FakeOptions:
    def __init__(self, log: list[str], texts: list[str]) -> None:
        self.log = log
        self.texts = texts
        self.first = _FakeOption(log, texts[0]) if texts else None

    def all_text_contents(self) -> list[str]:
        return list(self.texts)

    def count(self) -> int:
        return len(self.texts)

    def nth(self, index: int) -> _FakeOption:
        return _FakeOption(self.log, self.texts[index])


class _FakeRoot:
    def __init__(self, texts: list[str], log: list[str]) -> None:
        self.texts = texts
        self.log = log

    def locator(self, selector: str) -> _FakeOptions:
        return _FakeOptions(self.log, self.texts)


def test_nested_helpers_pick_option_and_table_api():
    log: list[str] = []
    root = _FakeRoot(["Add new", "default/e2e-target"], log)
    assert pick_option(root, "default/e2e-target", timeout=0.1) is True
    assert "click:default/e2e-target" in log
    assert norm_text("  Name\n* ") == "name"
    assert compact_text(" a b ") == "ab"
    table = NestedTable(None, None, headers=["Name"], index=0)
    assert table.headers == ["Name"] and table.index == 0


def test_nested_helpers_pick_option_edge_cases():
    class FailingOption:
        def __init__(self, log: list[str], index: int, failing: set[int]) -> None:
            self.log = log
            self.index = index
            self.failing = failing

        def evaluate(self, script: str) -> None:
            if self.index in self.failing:
                raise RuntimeError("re-rendered")
            self.log.append(str(self.index))

    class Options:
        def __init__(self, texts: list[str], log: list[str], failing: set[int]) -> None:
            self.texts = texts
            self.log = log
            self.failing = failing
            self.first = self.nth(0) if texts else None

        def all_text_contents(self) -> list[str]:
            return list(self.texts)

        def count(self) -> int:
            return len(self.texts)

        def nth(self, index: int) -> FailingOption:
            return FailingOption(self.log, index, self.failing)

    class Root:
        def __init__(self, texts: list[str], log: list[str], failing: set[int]) -> None:
            self.texts = texts
            self.log = log
            self.failing = failing

        def locator(self, selector: str) -> Options:
            return Options(self.texts, self.log, self.failing)

    log: list[str] = []
    assert pick_option(Root(["foo", "foo"], log, {0}), "foo", timeout=0.05, interval=0.01) is True
    assert log == ["1"]
    log2: list[str] = []
    assert pick_option(Root(["Done soon", "Done"], log2, {1}), "Done", timeout=0.05, interval=0.01) is False
    assert log2 == []
    log3: list[str] = []
    root3 = Root(["foo"], log3, set())
    assert pick_option(root3, "foo", timeout=0) is True
    assert log3 == ["0"]
    assert pick_option(root3, "", timeout=0) is False
    assert norm_text(None) == ""


def test_model_diff_and_text_include_save():
    before_source = (
        "# table: demo\nrole: user\n\n## tc1: Save [DEMO-E2E-01]\n"
        "- create record\n  save: old\n  => record created [DEMO-E2E-01]\n"
    )
    after_source = before_source.replace("save: old", "save: new")
    before = parse_text_model_file(before_source, "demo.model.md")
    after = parse_text_model_file(after_source, "demo.model.md")
    before_model = {"format": "text", "tables": [before["table"]], "tc": before["cases"]}
    after_model = {"format": "text", "tables": [after["table"]], "tc": after["cases"]}
    assert len(diff_models(before_model, after_model)["steps"]["changed"]) == 1
    assert "save: new" in model_text(after_model)


def test_graph_edge_steps_accept_save_metadata():
    source = (
        "# graph: demo\nstart: home\n\n"
        "## node: home\ntitle: Home\nurl: /\nstart: true\n\n"
        "## node: next\ntitle: Next\nurl: /next\n\n"
        "## edge: home-to-next\nfrom: home\nto: next\n- open next\n  save: opened\n  => next page is visible\n"
    )
    parsed = parse_graph_file(source, "demo.graph.md")
    assert parsed["problems"] == []
    assert parsed["graph"]["edges"][0]["steps"][0]["save"] == "opened"


def test_fix_standalone_targets_marks_implicit_link_targets(tmp_path):
    model_dir = tmp_path / "model"
    model_dir.mkdir()
    (model_dir / "source.model.md").write_text(
        "# table: source\nrole: user\nnode: home\n\n## tc1: Source [DEMO-E2E-01]\n"
        "- open\n  => ok [DEMO-E2E-01]\n  -> link: target\n",
        encoding="utf-8",
    )
    target = model_dir / "target.model.md"
    target.write_text(
        "# table: target\nrole: user\nnode: target\n\n"
        "## tc1: Target [DEMO-E2E-01]\n- step\n  => ok [DEMO-E2E-01]\n\n"
        "## tc2: Other [DEMO-E2E-01]\n- step\n  => ok [DEMO-E2E-01]\n",
        encoding="utf-8",
    )
    elsewhere = model_dir / "elsewhere.model.md"
    elsewhere.write_text(
        "# table: elsewhere\nrole: user\nnode: elsewhere\n\n"
        "## tc1: Elsewhere [DEMO-E2E-01]\n- step\n  => ok [DEMO-E2E-01]\n",
        encoding="utf-8",
    )
    assert fix_standalone_targets(model_dir) == ["target.tc1", "target.tc2"]
    fixed = target.read_text(encoding="utf-8")
    assert "## tc1: Target [DEMO-E2E-01]\nstandalone: false\n" in fixed
    assert "## tc2: Other [DEMO-E2E-01]\nstandalone: false\n" in fixed
    assert "standalone" not in elsewhere.read_text(encoding="utf-8")
    assert fix_standalone_targets(model_dir) == []
