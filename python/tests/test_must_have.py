"""Regression tests for the must-have backlog items."""

from __future__ import annotations

import contextlib
import io
import json
import re
from pathlib import Path

from ai_autotest_framework import results
from ai_autotest_framework.cli import _run_check, _run_parse
from ai_autotest_framework.cli_options import parse_cli_options
from ai_autotest_framework.codegen import render_page_stub
from ai_autotest_framework.config import load_config
from ai_autotest_framework.page_ast import analyze_page_object
from ai_autotest_framework.requirements import read_requirements
from ai_autotest_framework.utr_obligations import extract_obligations, obligation_signal

BT = chr(96)


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def _minimal_project(root: Path) -> Path:
    for directory in ("docs/requirements", "e2e/model/tables", "e2e/pages", "e2e/specs"):
        (root / directory).mkdir(parents=True, exist_ok=True)
    _write(
        root / "docs/requirements/index.md",
        "| Epic | Code | Features |\n"
        "| --- | --- | --- |\n"
        f"| Auth | {BT}AUTH{BT} | {BT}LOGIN{BT} Sign-in |\n",
    )
    _write(
        root / "docs/requirements/auth.md",
        "| Code | Requirement | Role | Screen | Check |\n"
        "| --- | --- | --- | --- | --- |\n"
        f"| {BT}AUTH-LOGIN-01{BT} | A guest signs in. | guest | /login | UI |\n",
    )
    _write(
        root / "e2e/model/tables/auth.login.model.md",
        "# table: auth.login\n"
        "role: guest\n"
        "\n"
        "## tc1: Sign in [AUTH-LOGIN-01]\n"
        "- open login\n"
        "  => dashboard visible [AUTH-LOGIN-01]\n",
    )
    config_path = root / "atf.config.py"
    _write(
        config_path,
        """from ai_autotest_framework import define_config
config = define_config(
    projectName='probe',
    language='python',
    paths={'root': '.', 'e2eDir': 'e2e', 'requirementsDir': 'docs/requirements',
           'requirementsIndex': 'docs/requirements/index.md', 'specsDir': 'e2e/specs',
           'pagesDir': 'e2e/pages', 'testIdScanDirs': ['e2e/pages']},
    roles=[{'sheet': 'Guest', 'reqRole': 'guest', 'fixture': 'guest'}],
    runtime={'pagesImport': 'e2e.pages'},
    app={'extractRoutes': lambda: ['/login'], 'extractTestIds': lambda: {}},
)
""",
    )
    return config_path


def test_parse_cli_options_accepts_space_separated_values():
    options = parse_cli_options(
        [
            "--mode",
            "normal",
            "--min",
            "80",
            "--req",
            "AUTH-LOGIN-01",
            "--out",
            "out/qa/result.json",
            "--name=value",
            "--no-write",
        ]
    )
    assert options["mode"] == "normal"
    assert options["min"] == "80"
    assert options["req"] == "AUTH-LOGIN-01"
    assert options["out"] == "out/qa/result.json"
    assert options["name"] == "value"
    assert options["no-write"] is True


def test_parse_cli_options_keeps_value_less_flags_boolean():
    options = parse_cli_options(["--json", "docs/requirements", "--text", "--mode"])
    assert options["json"] is True
    assert options["text"] is True
    assert options["mode"] is True


def test_run_parse_no_write_does_not_create_model_json(tmp_path):
    config = load_config(str(_minimal_project(tmp_path)))
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = _run_parse(config, ["--no-write"])
    assert code == 0
    assert "Model not written (--no-write)." in out.getvalue()
    assert "Model written:" not in out.getvalue()
    assert not Path(config["paths"]["modelJson"]).exists()


def test_run_parse_keeps_previous_model_json_on_problems(tmp_path):
    config = load_config(str(_minimal_project(tmp_path)))
    model_json = Path(config["paths"]["modelJson"])
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        assert _run_parse(config, []) == 0
    good = model_json.read_text(encoding="utf-8")
    assert good

    _write(
        tmp_path / "e2e/model/tables/auth.login.model.md",
        "# table: auth.login\nrole: guest\n## tc1: x\n- step | Data.unknown()\n  => ok\n",
    )
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = _run_parse(config, [])
    assert code == 1
    assert "Parse problems:" in err.getvalue()
    assert model_json.read_text(encoding="utf-8") == good


def test_run_check_json_writes_only_json_to_stdout(tmp_path):
    config = load_config(str(_minimal_project(tmp_path)))
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = _run_check(config, ["--json", "--no-verify"])
    parsed = json.loads(out.getvalue())
    assert isinstance(parsed["ok"], bool)
    assert "Check: active UI" in err.getvalue()
    assert code == (0 if parsed["ok"] else 1)


def test_requirement_tables_inside_fences_are_ignored(tmp_path):
    directory = tmp_path / "requirements"
    _write(
        directory / "index.md",
        "| Epic | Code | Features |\n| --- | --- | --- |\n"
        f"| Auth | {BT}AUTH{BT} | {BT}LOGIN{BT} Sign-in |\n",
    )
    _write(
        directory / "auth.md",
        "# Authentication\n\n"
        "| Code | Requirement | Role | Screen | Check |\n"
        "| --- | --- | --- | --- | --- |\n"
        f"| {BT}AUTH-LOGIN-01{BT} | A guest signs in. | guest | /login | UI |\n"
        "\n"
        f"{BT * 3}md\n"
        f"| {BT}AUTH-LOGIN-02{BT} | A fenced example. | guest | /login | UI |\n"
        f"{BT * 3}\n"
        "\n"
        "~~~\n"
        f"| {BT}AUTH-LOGIN-03{BT} | Another fence. | guest | /login | UI |\n"
        "~~~\n",
    )
    assert list(read_requirements(str(directory))) == ["AUTH-LOGIN-01"]


def test_empty_expect_helper_is_weak():
    source = """
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()

def expect_ready():
    return True

@check("ready")
def _ready(ctx, data=None):
    expect_ready()
"""
    analysis = analyze_page_object(source)
    assert analysis["checks"]["ready"]["status"] == "weak"
    assert analysis["checks"]["ready"]["assertions"] == 0


def test_helper_with_real_expect_is_implemented():
    source = """
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()

def expect_dashboard(ctx):
    expect(ctx.page.locator("#dashboard")).to_be_visible()

@check("ready")
def _ready(ctx, data=None):
    expect_dashboard(ctx)
"""
    analysis = analyze_page_object(source)
    assert analysis["checks"]["ready"]["status"] == "implemented"
    assert analysis["checks"]["ready"]["assertions"] == 1


def test_nested_function_assertions_are_ignored():
    source = """
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()

@check("ready")
def _ready(ctx, data=None):
    def later():
        assert ctx.page.is_visible("#x")
    return later
"""
    analysis = analyze_page_object(source)
    assert analysis["checks"]["ready"]["status"] == "weak"
    assert analysis["checks"]["ready"]["assertions"] == 0


def test_overlapping_boundary_cues_merge():
    obligations = extract_obligations("The list shows at most 5 items.")
    cues = [item["cue"] for item in obligations if item["kind"] == "boundary"]
    assert cues == ["at most 5"]


def test_global_signal_pattern_is_stable():
    obligations = extract_obligations("A guest cannot open the admin page.")
    assert obligations
    config = {"negativeSignalPattern": re.compile(r"denied\b", re.IGNORECASE)}
    for _ in range(3):
        assert obligation_signal(obligations[0], "access denied", config) is True


def test_generated_stub_and_parser_use_keys():
    table = {"id": "auth.login"}
    cases = [
        {
            "id": "auth.login.tc1",
            "num": 1,
            "table": "auth.login",
            "title": "Case",
            "roles": ["guest"],
            "reqs": [],
            "epics": [],
            "features": [],
            "tags": [],
            "steps": [
                {
                    "text": "open page, then click",
                    "data": None,
                    "expects": [{"text": "dashboard visible"}],
                }
            ],
        }
    ]
    config = {"projectName": "p", "paths": {}, "roles": [], "runtime": {}, "app": {}}
    page = render_page_stub(table, cases, config)
    assert 'raise NotImplementedError("not implemented: open-page-then-click")' in page
    assert 'raise NotImplementedError("not implemented: dashboard-visible")' in page
    keys = results.not_implemented_keys(
        {"statusDetails": {"message": "not implemented: open-page-then-click"}}
    )
    assert keys == ["open-page-then-click"]
