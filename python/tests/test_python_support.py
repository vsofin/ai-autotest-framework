import os
from pathlib import Path

from ai_autotest_framework import (
    analyze_page_object,
    extract_used_test_ids,
    resolve_paths,
)
from ai_autotest_framework.codegen import (
    declared_page_keys,
    render_spec,
    verify_generated_files,
    write_generated_files,
)
from ai_autotest_framework.config import load_config
from ai_autotest_framework.page_ast import page_file_stem


def test_resolve_paths_defaults():
    paths = resolve_paths(
        {
            "root": "/project",
            "e2eDir": "/project/e2e",
            "requirementsDir": "/project/docs/requirements",
            "requirementsIndex": "/project/docs/requirements/index.md",
            "specsDir": "/project/e2e/specs",
            "pagesDir": "/project/e2e/pages",
            "testIdScanDirs": [],
        }
    )
    model = os.path.join("/project/e2e", "model")
    assert paths["modelDir"] == os.path.join(model, "tables")
    assert paths["modelJson"] == os.path.join(model, "model.json")
    assert paths["deferred"] == os.path.join(model, "deferred.json")
    assert paths["allureDir"] == os.path.join("/project/e2e", "allure-results")
    assert paths["resultsJson"] == os.path.join(model, "results.json")


def test_analyze_page_object_decorators_and_stubs():
    source = """
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()

@action("open-page")
def _open(ctx, data=None):
    ctx.page.goto("/page")

@check("page-visible")
def _visible(ctx, data=None):
    assert ctx.page.url == "/page"

@check("weak-check")
def _weak(ctx, data=None):
    assert True

@check("stub-check")
def _stub(ctx, data=None):
    raise NotImplementedError("page visible")
"""
    analysis = analyze_page_object(source)
    assert analysis["actions"]["open-page"]["status"] == "implemented"
    assert analysis["checks"]["page-visible"]["status"] == "implemented"
    assert analysis["checks"]["page-visible"]["assertions"] == 1
    assert analysis["checks"]["weak-check"]["status"] == "weak"
    assert analysis["checks"]["stub-check"]["status"] == "stub"
    assert declared_page_keys(source)["action"] == {"open-page"}

    # explicit call style and helper assertion propagation
    source2 = """
from ai_autotest_framework.runtime import define_page
actions, checks, action, check = define_page()

def helper(page):
    assert page.is_visible("#x")

action("click", lambda ctx, data=None: ctx.page.click("#x"))
check("visible", lambda ctx, data=None: helper(ctx.page))
"""
    analysis2 = analyze_page_object(source2)
    assert analysis2["actions"]["click"]["status"] == "implemented"
    assert analysis2["checks"]["visible"]["status"] == "implemented"
    assert analysis2["checks"]["visible"]["assertions"] == 1


def test_extract_used_test_ids_python(tmp_path):
    pages = tmp_path / "pages"
    pages.mkdir()
    (pages / "login.py").write_text(
        'page.get_by_test_id("login-submit").click()\n'
        "page.locator('[data-testid=\"login-email\"]')\n"
        'expect_visible(page, "dashboard")\n',
        encoding="utf-8",
    )
    used = extract_used_test_ids([str(pages)])
    assert used == {"login-submit", "login-email", "dashboard"}


def test_codegen_python_generate_verify_and_diff(tmp_path):
    for sub in ("e2e/model/tables", "e2e/pages", "e2e/specs", "docs/requirements"):
        (tmp_path / sub).mkdir(parents=True)
    (tmp_path / "docs/requirements/index.md").write_text(
        "| Epic | Code | Features |\n| --- | --- | --- |\n| Auth | `AUTH` | `LOGIN` Sign-in |\n",
        encoding="utf-8",
    )
    (tmp_path / "docs/requirements/auth.md").write_text(
        "| Code | Requirement | Role | Screen | Check |\n"
        "| --- | --- | --- | --- | --- |\n"
        "| `AUTH-LOGIN-01` | A guest signs in. | guest | /login | UI |\n",
        encoding="utf-8",
    )
    (tmp_path / "e2e/model/tables/auth.login.model.md").write_text(
        "# table: auth.login\nrole: guest\npath: Login (/login)\n\n"
        "## tc1: Sign in [AUTH-LOGIN-01]\n- open login\n  => dashboard visible | Data.text(5)\n",
        encoding="utf-8",
    )
    config_path = tmp_path / "atf.config.py"
    config_path.write_text(
        "from ai_autotest_framework import define_config\n"
        "config = define_config(\n"
        "    projectName='p',\n"
        "    paths={'root': '.', 'e2eDir': 'e2e', 'requirementsDir': 'docs/requirements',\n"
        "           'requirementsIndex': 'docs/requirements/index.md', 'specsDir': 'e2e/specs',\n"
        "           'pagesDir': 'e2e/pages', 'testIdScanDirs': ['e2e/pages']},\n"
        "    roles=[{'sheet': 'Guest', 'reqRole': 'guest', 'fixture': 'guest'}],\n"
        "    runtime={'openImport': {'from': 'e2e.page', 'fn': 'open'}, 'pagesImport': 'e2e.pages'},\n"
        "    app={'extractRoutes': lambda: ['/login'], 'extractTestIds': lambda: {}},\n"
        ")\n",
        encoding="utf-8",
    )
    config = load_config(str(config_path))
    from ai_autotest_framework import load_model

    loaded = load_model(config)
    assert loaded["problems"] == []
    written = write_generated_files(loaded["model"], config)
    names = {Path(path).name for path in written}
    assert names == {"test_auth_login.py", "auth_login.py"}
    assert verify_generated_files(loaded["model"], config) == []

    spec = (tmp_path / "e2e/specs/test_auth_login.py").read_text(encoding="utf-8")
    assert "from e2e.pages.auth_login import actions, checks" in spec
    assert "from e2e.page import open" in spec
    assert "from ai_autotest_framework.runtime import run_case" in spec
    assert "from ai_autotest_framework.runtime import Data" in spec
    assert "Data.text(5)" in spec
    assert "run_case(data, page=page, actions=actions, checks=checks" in spec

    page = (tmp_path / "e2e/pages/auth_login.py").read_text(encoding="utf-8")
    assert '@action("open-login")' in page
    assert '@check("dashboard-visible")' in page
    assert "NotImplementedError" in page


def test_page_file_stem_sanitizes_table_id():
    assert page_file_stem("auth.login") == "auth_login"
    assert page_file_stem("1table") == "_1table"


def test_codegen_role_and_table_fixtures_and_markers():
    config = {
        "projectName": "p",
        "paths": {},
        "roles": [
            {"sheet": "Guest", "reqRole": "guest", "fixture": "page"},
            {
                "sheet": "User",
                "reqRole": "user",
                "fixture": "authenticated_page",
                "pageFixture": "authenticated_page",
                "fixtures": ["role_extra"],
            },
        ],
        "runtime": {
            "baseFixtures": ["expect"],
            "pageFixture": "page",
            "tableFixtures": {"t": ["table_extra"]},
            "pytestMarker": "ui",
            "tableMarkers": {"t": ["serial"]},
        },
        "app": {},
    }
    table = {"id": "t", "roles": ["user"], "states": [], "path": []}
    cases = [
        {
            "id": "t.tc1",
            "num": 1,
            "table": "t",
            "title": "Case",
            "roles": ["user"],
            "reqs": [],
            "epics": [],
            "features": [],
            "tags": [],
            "steps": [{"text": "step", "data": None, "expects": [{"text": "ok"}]}],
        }
    ]
    spec = render_spec(table, cases, config)
    assert "import pytest" in spec
    assert "pytestmark = [pytest.mark.ui, pytest.mark.serial]" in spec
    assert "def test_tc1_case(expect, role_extra, table_extra, authenticated_page):" in spec
    assert (
        "run_case(data, page=authenticated_page, actions=actions, checks=checks, "
        "expect=expect, role_extra=role_extra, table_extra=table_extra)"
    ) in spec
