"""Regression tests for the high-priority and unity fixes.

Run with plain pytest; no network, Playwright, or pytest-playwright needed.
"""

from __future__ import annotations

import contextlib
import importlib.util
import io
import shutil
from pathlib import Path

import pytest

from ai_autotest_framework import baseline, manifest, optimal, results, testid_gate, traceability
from ai_autotest_framework.codegen import declared_page_keys, render_spec, verify_generated_files, write_generated_files
from ai_autotest_framework.completeness import analyze_completeness, collect_completeness, completeness_command
from ai_autotest_framework.config import _CallableModelSource, define_config, load_config
from ai_autotest_framework.coverage import coverage_command
from ai_autotest_framework.model_view import load_model, load_model_source, write_model_json
from ai_autotest_framework.page_ast import analyze_page_object
from ai_autotest_framework.runner import run_core_check
from ai_autotest_framework.testid_gate import empty_policy
from ai_autotest_framework.text_model import TextModelSource

BT = chr(96)


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def _write_project(
    root: Path,
    *,
    screen: str = "/login",
    model_data: str | None = None,
    routes: list[str] | None = None,
    data_generators: list[str] | None = None,
) -> None:
    for directory in ("docs/requirements", "e2e/model/tables", "e2e/pages", "e2e/specs"):
        (root / directory).mkdir(parents=True, exist_ok=True)
    _write(
        root / "docs/requirements/index.md",
        f"| Epic | Code | Features |\n| --- | --- | --- |\n| Auth | {BT}AUTH{BT} | {BT}LOGIN{BT} Sign-in |\n",
    )
    _write(
        root / "docs/requirements/auth.md",
        "| Code | Requirement | Role | Screen | Check |\n| --- | --- | --- | --- | --- |\n"
        f"| {BT}AUTH-LOGIN-01{BT} | A guest signs in. | guest | {screen} | UI |\n",
    )
    data_part = f" | {model_data}" if model_data else ""
    _write(
        root / "e2e/model/tables/auth.login.model.md",
        "# table: auth.login\nrole: guest\npath: Login (/login) -> Dashboard (/dashboard)\n\n"
        "## tc1: Sign in [AUTH-LOGIN-01]\n"
        f"- open login{data_part}\n"
        "  => dashboard visible [AUTH-LOGIN-01]\n",
    )
    lines = [
        "from ai_autotest_framework import define_config",
        "config = define_config(",
        "    projectName='probe',",
        "    language='python',",
        "    paths={'root': '.', 'e2eDir': 'e2e', 'requirementsDir': 'docs/requirements',",
        "           'requirementsIndex': 'docs/requirements/index.md', 'specsDir': 'e2e/specs',",
        "           'pagesDir': 'e2e/pages', 'testIdScanDirs': ['e2e/pages']},",
        "    roles=[{'sheet': 'Guest', 'reqRole': 'guest', 'fixture': 'guest'}],",
        "    runtime={'pagesImport': 'e2e.pages'},",
    ]
    if data_generators:
        lines.append(f"    dataGenerators={data_generators!r},")
    app_routes = routes if routes is not None else ["/login"]
    lines.append(f"    app={{'extractRoutes': lambda: {app_routes!r}, 'extractTestIds': lambda: {{}}}},")
    lines.append(")")
    _write(root / "atf.config.py", "\n".join(lines) + "\n")


def test_stub_page_object_fails_core_check(tmp_path):
    _write_project(tmp_path)
    config = load_config(str(tmp_path / "atf.config.py"))
    loaded = load_model(config)
    assert loaded["problems"] == []
    write_generated_files(loaded["model"], config)

    result = run_core_check(config, verify_code=True)

    assert result["ok"] is False
    assert "AUTH-LOGIN-01: Page Object action is not implemented (auth.login:open-login)" in result["problems"]
    assert "AUTH-LOGIN-01: Page Object check is not implemented (auth.login:dashboard-visible)" in result["problems"]
    assert result["summary"]["automatedFull"] == 0


def test_stub_page_object_fails_strict_completeness(tmp_path):
    _write_project(tmp_path)
    config = load_config(str(tmp_path / "atf.config.py"))
    loaded = load_model(config)
    write_generated_files(loaded["model"], config)
    write_model_json(loaded["model"], config["paths"]["modelJson"])

    report = collect_completeness(config)
    expected = "AUTH-LOGIN-01: Page Object stubs in cases: auth.login.tc1 (action:open-login, check:dashboard-visible)"
    row = next(item for item in report["rows"] if item["code"] == "AUTH-LOGIN-01")
    assert expected in row["issues"]
    assert expected in report["summary"]["hardDefects"]

    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        exit_code = completeness_command(config, ["--strict"])
    assert exit_code != 0


def _collision_config(base_fixtures: list[str]) -> dict:
    return {
        "projectName": "p",
        "paths": {},
        "roles": [
            {
                "sheet": "Guest",
                "reqRole": "guest",
                "fixture": "authenticated_page",
                "pageFixture": "authenticated_page",
            }
        ],
        "runtime": {
            "baseFixtures": base_fixtures,
            "pageFixture": "authenticated_page",
            "pagesImport": "e2e.pages",
        },
        "app": {},
    }


def _collision_table_and_cases():
    table = {"id": "t", "roles": ["guest"], "states": [], "path": []}
    cases = [
        {
            "id": "t.tc1",
            "num": 1,
            "table": "t",
            "title": "Case",
            "roles": ["guest"],
            "reqs": [],
            "epics": [],
            "features": [],
            "tags": [],
            "steps": [{"text": "open login", "data": None, "expects": [{"text": "visible"}]}],
        }
    ]
    return table, cases


def test_codegen_role_page_fixture_has_no_duplicate_keyword():
    table, cases = _collision_table_and_cases()
    spec = render_spec(table, cases, _collision_config(["page"]))

    compile(spec, "spec_probe.py", "exec")
    assert (
        "run_case(data, page=authenticated_page, actions=actions, checks=checks, base_page=page)"
        in spec
    )


def test_codegen_unresolvable_collision_raises():
    table, cases = _collision_table_and_cases()
    with pytest.raises(ValueError, match="duplicate keyword arguments"):
        render_spec(table, cases, _collision_config(["base_page", "page"]))


def test_declared_page_keys_ignores_attribute_calls_and_verifies(tmp_path):
    declarations = '''
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()
page.check("#module-attr")

@action("open")
def _open(ctx, data=None):
    ctx.page.check("#terms")
    page.check("#other")
    action("inside-fn", lambda ctx, data=None: None)

@rt_dummy.check("dotted-dec")
def _dotted(ctx, data=None):
    pass

@action(name="kw-action")
def _kw(ctx, data=None):
    pass

class Page:
    @check("class-check")
    def _c(self, ctx):
        ctx.page.check("#class-terms")

    action("class-explicit", lambda ctx, data=None: None)
'''
    keys = declared_page_keys(declarations)
    assert keys == {
        "action": {"open", "kw-action", "class-explicit"},
        "check": {"dotted-dec", "class-check"},
    }

    page_source = '''"""Page Object for probe."""
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()
page.check("#module-level")

@action("open-login")
def _open(ctx, data=None):
    ctx.page.check("#terms")
    page.check("#other")

@check("dashboard-visible")
def _visible(ctx, data=None):
    ctx.page.check("#terms")
    assert ctx.page.is_visible("#dashboard")
'''
    assert declared_page_keys(page_source) == {
        "action": {"open-login"},
        "check": {"dashboard-visible"},
    }
    assert "#terms" not in declared_page_keys(page_source)["check"]

    _write_project(tmp_path)
    config = load_config(str(tmp_path / "atf.config.py"))
    loaded = load_model(config)
    write_generated_files(loaded["model"], config)
    page_path = Path(config["paths"]["pagesDir"]) / "auth_login.py"
    page_path.write_text(page_source, encoding="utf-8", newline="\n")
    assert verify_generated_files(loaded["model"], config) == []


def test_trivial_expect_chains_are_weak():
    source = '''
from ai_autotest_framework.runtime import define_page
from playwright.sync_api import expect
actions, checks, action, check = define_page()

@check("literal-eq")
def _a(ctx, data=None):
    expect(True).to_be(True)

@check("negated-none")
def _b(ctx, data=None):
    expect(ctx.value).not_.to_be_none()

@check("negated-falsy")
def _c(ctx, data=None):
    expect(ctx.value).not_.to_be_falsy()

@check("truthy")
def _d(ctx, data=None):
    expect(ctx.value).to_be_truthy()

@check("real-eq")
def _e(ctx, data=None):
    expect(ctx.value).to_be("Dashboard")

@check("real-visible")
def _f(ctx, data=None):
    expect(ctx.value).to_be_visible()
'''
    analysis = analyze_page_object(source)
    statuses = {key: value["status"] for key, value in analysis["checks"].items()}
    assert statuses == {
        "literal-eq": "weak",
        "negated-none": "weak",
        "negated-falsy": "weak",
        "truthy": "weak",
        "real-eq": "implemented",
        "real-visible": "implemented",
    }


def test_normalize_keys_preserves_user_keyed_maps():
    config = define_config(
        runtime={
            "table_fixtures": {
                "admin.user_list": ["fixture_a"],
                "nested": {"some_key": {"inner_key": 1}},
            },
            "table_markers": {"admin.user_list": ["serial"]},
            "page_fixture": "page",
        }
    )
    runtime = config["runtime"]
    assert "admin.user_list" in runtime["tableFixtures"]
    assert "admin.userList" not in runtime["tableFixtures"]
    assert "admin.user_list" in runtime["tableMarkers"]
    assert "admin.userList" not in runtime["tableMarkers"]
    assert list(runtime["tableFixtures"]["nested"].keys()) == ["some_key"]
    assert list(runtime["tableFixtures"]["nested"]["some_key"].keys()) == ["inner_key"]
    assert runtime["pageFixture"] == "page"


def test_data_generators_are_honored(tmp_path):
    _write_project(tmp_path, model_data="Data.phone()", data_generators=["phone"])
    config = load_config(str(tmp_path / "atf.config.py"))
    assert config["modelSource"].generators == {"phone"}

    loaded = load_model(config)
    assert loaded["problems"] == []

    fresh = TextModelSource(config["paths"]["modelDir"])
    assert fresh.load(generators={"phone"})["problems"] == []

    class CustomSource:
        def load(self, *, requirements=None, catalog=None, deferred=None):
            return {"model": {"tables": [], "tc": []}, "problems": []}

    assert load_model_source(CustomSource(), generators={"phone"})["problems"] == []

    callback = _CallableModelSource(
        lambda **kwargs: {"model": {"tables": [], "tc": []}, "problems": []}
    )
    assert callback.load(generators={"phone"})["problems"] == []


def test_comma_separated_screen_tokens(tmp_path):
    _write_project(tmp_path, screen="/login, /elsewhere", routes=["/login"])
    config = load_config(str(tmp_path / "atf.config.py"))

    result = run_core_check(config, verify_code=False)
    assert [warning for warning in result["warnings"] if "screen" in warning] == []
    assert result["summary"]["routesWithoutRequirements"] == []

    loaded = load_model(config)
    report = analyze_completeness(
        requirements=loaded["requirements"],
        model=loaded["model"],
        pages={},
        deferred=set(),
        unit_refs={},
        app_routes=["/login"],
        app_test_ids={},
        used_test_ids=set(),
        test_id_policy=empty_policy(),
    )
    row = next(item for item in report["rows"] if item["code"] == "AUTH-LOGIN-01")
    assert row["screenCovered"] is True
    assert report["summary"]["routesWithoutRequirements"] == []


def test_writers_emit_lf_only(tmp_path):
    _write_project(tmp_path)
    config = load_config(str(tmp_path / "atf.config.py"))
    loaded = load_model(config)

    def assert_lf(path):
        data = Path(path).read_bytes()
        assert data
        assert b"\r" not in data, str(path)

    model_json = tmp_path / "out_model.json"
    write_model_json(loaded["model"], str(model_json))
    assert_lf(model_json)

    generated = write_generated_files(loaded["model"], config)
    assert generated
    for path in generated:
        assert_lf(path)

    manifest_json = tmp_path / "out_manifest.json"
    manifest.write_requirements_manifest({"a": 1}, str(manifest_json))
    assert_lf(manifest_json)

    baseline_json = tmp_path / "out_baseline.json"
    baseline.update_baseline(str(baseline_json), "coverage", {"automated": 0})
    assert_lf(baseline_json)

    testid_json = tmp_path / "out_testid.json"
    testid_gate.write_test_id_policy(str(testid_json), empty_policy())
    assert_lf(testid_json)

    results_json = tmp_path / "out_results.json"
    results.write_results_manifest({"a": 1}, str(results_json))
    assert_lf(results_json)

    write_model_json(loaded["model"], config["paths"]["modelJson"])
    completeness_json = tmp_path / "out_completeness.json"
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        assert completeness_command(config, ["--write=" + str(completeness_json)]) == 0
    assert_lf(completeness_json)

    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        optimal.optimal_command(config, ["--report"])
    assert_lf(config["paths"]["optimalJson"])
    assert_lf(config["paths"]["optimalReport"])

    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        traceability.traceability_command(config, [])
    assert_lf(config["paths"]["traceabilityJson"])


def test_coverage_min_non_numeric_exits_2():
    stderr = io.StringIO()
    with contextlib.redirect_stderr(stderr):
        code = coverage_command({"paths": {}}, ["--min=abc"])
    assert code == 2
    assert stderr.getvalue().strip() == "coverage: --min must be a number"


def test_cli_dispatch_does_not_leak_tracebacks(monkeypatch):
    import ai_autotest_framework.cli as cli

    def boom(*args, **kwargs):
        raise RuntimeError("boom-probe")

    monkeypatch.setattr(cli, "load_config", lambda path=None: {"paths": {}})
    monkeypatch.setattr(cli, "coverage_command", boom)
    stderr = io.StringIO()
    with contextlib.redirect_stderr(stderr):
        code = cli.main(["coverage"])
    assert code == 2
    assert stderr.getvalue().strip() == "boom-probe"
    assert "Traceback" not in stderr.getvalue()


def test_transliteration_missing_table_fails_loudly(tmp_path):
    import ai_autotest_framework.keys as keys_module

    target = tmp_path / "keys_probe.py"
    shutil.copyfile(Path(keys_module.__file__), target)
    spec = importlib.util.spec_from_file_location("keys_probe_missing_translit", target)
    module = importlib.util.module_from_spec(spec)
    with pytest.raises(RuntimeError) as exc_info:
        spec.loader.exec_module(module)
    message = str(exc_info.value)
    assert "translit.json" in message
    assert str(target.parent) in message
