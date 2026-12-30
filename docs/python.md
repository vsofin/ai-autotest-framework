# Python projects

The repository ships two implementations of the same contract:

- **TypeScript** (`typescript/src/`, built to `dist/`, npm package `ai-autotest-framework`) — for
  Playwright + `@playwright/test` projects. Run it with `npx atf` / `atf`.
- **Python** (`python/src/ai_autotest_framework/`, `pyproject.toml`, pip package
  `ai-autotest-framework`) — for `pytest` + `pytest-playwright` + Allure
  projects. Run it with `atf` or `atf-py` installed via `pip`, or with
  `python -m ai_autotest_framework`. Use `atf-py` when the npm `atf` binary is
  also on `PATH` (both packages expose an `atf` command).

Both share the Markdown requirements format, the `*.model.md` DSL, the
state-graph `*.graph.md` format, the JSON artifacts, and all CLI commands
(`parse`, `generate`, `verify`, `diff`, `check`, `coverage`, `completeness`,
`optimal`, `traceability`, `manifest`, `results`, `utr-lint`, `code-lint`).

Repository layout: `typescript/src` + `typescript/tests` for the TypeScript
port, `python/src/ai_autotest_framework` + `python/tests` for the Python port.
Both manifests (`package.json`, `pyproject.toml`) stay at the repository root so
that installing from a git tag works without a subdirectory fragment. The
Python package is importable only after installation
(`pip install -e ".[runtime,dev]"`); for a one-off run without installation set
`PYTHONPATH=python/src`.

## Install for Python

```bash
pip install ai-autotest-framework
# with pytest, pytest-playwright, playwright, and allure-pytest for generated tests:
pip install "ai-autotest-framework[runtime]"

# for development from a local checkout
pip install -e ".[runtime,dev]"
```

`runtime` installs `pytest`, `pytest-playwright`, `playwright`, `allure-pytest`,
and `pytest-subtests`; the framework core itself has no third-party dependencies.
Playwright browsers still need `python -m playwright install chromium`.

## Configuration: `atf.config.py`

```python
from pathlib import Path

from ai_autotest_framework import define_config, extract_test_ids_from_dirs

BASE = Path(__file__).resolve().parent

config = define_config(
    projectName="my-python-project",
    language="python",
    paths={
        "root": ".",
        "e2eDir": "e2e",
        "requirementsDir": "docs/requirements",
        "requirementsIndex": "docs/requirements/index.md",
        "specsDir": "e2e/specs",
        "pagesDir": "e2e/pages",
        "testIdScanDirs": ["e2e/pages"],       # where generated/hand-written Page Objects live
        "pageHelperDirs": ["e2e/helpers"],       # optional: @assertion helpers and code-lint scope
    },
    roles=[
        {"sheet": "Guest", "reqRole": "guest", "fixture": "page"},
        {"sheet": "User", "reqRole": "user", "fixture": "authenticated_page",
         "pageFixture": "authenticated_page"},
    ],
    runtime={
        "openImport": {"from": "e2e.page", "fn": "open"},
        "stepImport": "ai_autotest_framework.runtime",
        "dataImport": "ai_autotest_framework.runtime",
        "pageImport": "ai_autotest_framework.runtime",
        "pagesImport": "e2e.pages",           # prefix for generated `from <prefix>.<table> import ...`
        "pageFixture": "page",                # default page fixture; role may override it
        "baseFixtures": ["page"],
        "tableFixtures": {"services": ["service_entry"]},   # per-table extra fixtures
        "pytestMarker": "vadc_gui",                         # module-level pytest marker(s)
        "tableMarkers": {"auth.logout": ["serial"]},        # markers for one table
        # Optional: booted DUT build and authenticated API client in PageContext.
        "buildFixture": "dut_build",         # generated specs pass ctx.build
        "apiFixture": "vadc_api",            # generated specs pass ctx.api
        "assertions": {
            "softAssert": {"from": "proj.asserts", "fn": "soft_assert"},
            "knownBug": {"from": "proj.asserts", "fn": "known_bug"},
        },
        "graphNavigation": {
            "menuWaitMs": 300,
            "collapseButton": "Collapse",
            "urlAliases": {"dashboard": ["/", "/dashboard"]},
            "readySelectors": {"dashboard": ".dashboard"},
            "readyTimeout": 10,                  # seconds; readySelectors override a node ready
        },
    },
    app={
        "extractRoutes": lambda: ["/login", "/dashboard"],
        "extractTestIds": lambda: extract_test_ids_from_dirs([str(BASE / "src")], str(BASE)),
        # optional:
        # "scanUnitRequirementRefs": lambda: scan_unit_requirement_refs([str(BASE / "tests")], str(BASE)),
    },
)
```

Snake_case keys are accepted as aliases for all camelCase configuration keys
(`project_name`, `e2e_dir`, `req_role`, `test_id_scan_dirs`, etc.). JSON
(`atf.config.json`) and TOML (`atf.config.toml`, Python 3.11+) configurations
are also supported. Relative paths are resolved against the configuration file.

`app.extractRoutes`, `app.extractTestIds`, and
`app.scanUnitRequirementRefs` are callables. Built-in helpers:

- `extract_test_ids_from_dirs(dirs, root, const_values=None)` — scans
  `.html`, `.vue`, `.tsx`, `.ts`, `.js`, `.py` for `data-testid` attributes;
- `extract_file_router_routes(routes_dir)` — Next.js / SvelteKit / Nuxt-style
  file routers;
- `scan_unit_requirement_refs(dirs, root)` — scans `# req: CODE-1, CODE-2`
  comments (and TypeScript test names) for `reference` requirements.

## State graph model in Python

Python projects use the shared `*.graph.md` format together with graph tables.
Tables declare `node:` and `kind: positive|negative`; each node with tables has a
positive and a negative table unless the node sets `allow-single-kind: true`.
A directory may hold several role graphs (`role: <role>[, <role2>]` in the graph
header); roles must not overlap, tables attach by their `role:` (or explicitly by
`graph: <id>`), links cannot cross graphs, and `model.graphs` lists every graph
while `model.graph` is kept for a single graph. A table may set `route: <node>`
to stop graph route steps at a static predecessor before its steps open a dynamic
target; a case may override it with `route: <node>` after `## tcN`, and
`graph_page_for_case(model, case_id)` resolves the case graph Page Object.
`allow-start-tables: true` permits tables on the start node. Route nodes
are included in `execution.states`/`execution.path`. A graph spec:

- starts with `open()` of the root page URL;
- performs route steps from the graph Page Object (`<graph>_graph.py`) — menu
  clicks or explicit edge actions;
- merges actions/checks from every table referenced by a link chain;
- uses `run_case` for a single branch and `run_chain` with the pytest
  `subtests` fixture for chains created by `-> link: <node> | <table.tcN>, ...`.

Legacy `*.model.md` tables with `path:` continue to generate legacy specs and
Page Objects, so migration can be incremental. `atf parse`, `generate`, `verify`
and `completeness` support both table kinds.

Runtime helpers (`ai_autotest_framework.runtime`): `define_page`, `run_case`,
`run_chain`, `open_page`, `graph_open_menu`, `graph_open_page`,
`graph_expect_page`, `assertion`, `wait_until`, `wait_for`, `ResourceTracker`,
`Data`, `key_of`, `slug`, `transliterate`, `NestedTable`, `click_js`,
`pick_option`, `norm_text`, `compact_text`. `NestedTable` is the generic helper
for repeatable tables inside forms/drawers; `click_js` and `pick_option` handle
overlay-safe clicks and re-rendering comboboxes; `norm_text` / `compact_text`
normalize header and cell text for comparisons.

`PageContext` also exposes `ctx.build` / `ctx.api` (when `buildFixture` /
`apiFixture` are configured), `ctx.soft_assert(...)`, `ctx.known_bug(...)`,
`ctx.wait_until(...)`, `ctx.wait_for(...)`, `ctx.skip(reason)`,
`ctx.attach_text/attach_json/attach_bytes(...)`, `ctx.state` (shared across all
steps and chain segments, with `set_state` / `get_state`), and
`ctx.track_cleanup(callback)`. Registered cleanup callbacks run in LIFO order
after `run_case` / `run_chain`, even on failure; `ctx.skip` runs them too and in
a chain skips only the affected segment while the rest continue.
Structured step data can be a JSON object or array (`| {"timeout": 10}`); a
token that starts with `{` or `[` must be valid JSON. The built-in generators
include `Data.uuid()`, `Data.unique("prefix")` and `Data.case_token("prefix")`
(stable per generated test; the framework runtime's `enter_case(...)` helper is
emitted automatically for every generated test and shares the case scope across
all `create_data()` instances, including Page Object calls). A custom
`dataImport` provider does not need to implement `enter_case`.

`runtime.assertions` wires project providers into the context:
`softAssert: { from, fn }` becomes `ctx.soft_assert(cond, bugs=[...], msg=...)`
called as `fn(build, cond, bugs=[...], msg=...)`, `knownBug: { from, fn }`
becomes `ctx.known_bug(bugs, msg=..., swallow=(AssertionError,))` called as
`fn(build, bugs, msg=..., swallow=...)`. Without a provider `soft_assert`
behaves like `assert` and `known_bug` swallows nothing; with a provider `build`
is required. `from` must be a module path and `fn` an identifier.

`runtime.graphNavigation` (`menuWaitMs`, `collapseButton`, `urlAliases`,
`readySelectors`, `readyTimeout`, or `false` to disable) generates standard
`open-menu-*`, `open-page-*` and `page-*-opened` functions for the graph Page
Object from node `url` / `menu` / `ready` metadata; the helpers are imported
from `runtime.graphImport` (default: `ai_autotest_framework.runtime`). Ready
selectors wait for the target element after navigation. The generated page
carries an `atf-generated-sha256` fingerprint: `generate` rewrites it while it
is untouched, keeps a hand-edited file, and `verify` reports the drift.

A table may set `page-object: <table-id>` to reuse another table's Page Object
module (several tables on one UI page). Helper methods marked with `@assertion`
(or `@assertion()`) from `ai_autotest_framework.runtime` in `pageHelperDirs`
count as real checks when called from a Page Object; simple aliases inherit the
mark; only marked helpers count for method calls. A dynamically registered Page Object may declare
`PAGE_ACTIONS` / `PAGE_CHECKS` to suppress stubs and drift for the keys the
model uses. UTR obligation extraction ignores inline code and quoted literals
and honours `utr.ignorePatterns`; branch terms still come from the original text.
Set `utr.obligationRuleset: "ru-utr"` (or `"auto"`) to enable built-in Russian
negative/boundary/branch patterns; the Russian negative signal accepts «ошибка»
and «не сохранён», and `utr.strictBranchCoverage: true` requires alternate
branches to be proved by distinct step/expectation parts. Step data may
reference `ctx.state` with `Data.ref("key")` or `{"$state": "key"}`. `atf parse
--fix-standalone` marks link-target cases (including all cases attached to a link
node when the link has no case list) with `standalone: false`; it restores the
files when the fix would add model problems. Table/case `standalone: false` skips
standalone execution of a linked target case and is an error when the case is
not a link target or the model has no graph; direct-page links synthesize an
`open-page-*` transition when no menu route exists; duplicate action/check keys
are reported by verification and rejected by the runtime registry.

`atf code-lint` checks Page Objects and `pageHelperDirs` for `forbidden-sleep`
(fixed delays), `weak-literal-check` (assertions that only look for a literal
label, including `startswith` / `endswith` / `to_contain_text` / `to_have_text`)
and `unreadable-file`; `lint.code.allow` suppresses entries by path relative to
`pagesDir` or a helper directory, optionally `path:function`; a justified fixed
wait may also carry inline `# atf: allow-sleep` on the call line or line above. Duplicate
requirement codes are an error in every command.

### Graph policy, role matrix and lint rules in Python

`atf.config.py` accepts the same options as `atf.config.mjs`:

```python
config = define_config(
    # ...
    graph={
        "menuStep": {"text": "open the {label} section", "id": "open-menu-{node}"},
        "requireKindPairs": True,
        "allowStartTables": False,
        "maxLinks": 2,
    },
    utr={
        "lint": {
            "ruleset": "ru-utr",
            "rules": [{"id": "CUSTOM-01", "severity": "warning", "pattern": "TODO"}],
        }
    },
)
```

A table with several roles (`role: guest, customer`) produces one execution per
role (`execution.role`, id suffix `[role]`, test function suffix `_for_<role>`);
a chain segment of another role gets its own `page` in `run_chain`, and the
role fixtures are passed as test arguments. `case_states(model, case_id)` returns
the start, route and table nodes of a case; edge steps accept `=>` expectations
(`expected_graph_keys(graph)["checks"]`); case-level `role:`, `tags:` and `path:`
override the table values after `## tcN`. `create_text_model_source(directory,
generators=..., options=...)` forwards `options` to the loader. The Python and
TypeScript ports write the same `model.json`.

## Generated files

For table `auth.login` the Python generator writes:

- `e2e/specs/test_auth_login.py` — pytest + Playwright sync tests with
  `allure.dynamic` labels/tags and a `data` dict passed to `run_case`;
- `e2e/pages/auth_login.py` — Page Object registry stub:

```python
from ai_autotest_framework.runtime import define_page

actions, checks, action, check = define_page()


@action("open-the-login-page")
def _action_open_the_login_page_1(ctx, data=None):
    raise NotImplementedError("open the login page")


@check("the-dashboard-is-visible")
def _action_the_dashboard_is_visible_2(ctx, data=None):
    raise NotImplementedError("the dashboard is visible")
```

Implement an action/check by replacing `raise NotImplementedError(...)` with
real Playwright code. `ctx.page` is the primary fixture (`pageFixture` or the
role's `pageFixture`); other fixtures from the generated test signature are
available as `ctx.<fixture>` too (for example `ctx.expect`).

Example implemented check:

```python
from playwright.sync_api import expect


@check("the-dashboard-is-visible")
def _dashboard_visible(ctx, data=None):
    expect(ctx.page.get_by_test_id("dashboard")).to_be_visible()
```

The Python AST analyzer treats a check as implemented when it contains a real
`assert`, `expect(...)` chain, or a call to a helper function that contains one.
Stubs are detected by `raise NotImplementedError` / `NotImplementedStep`.

## Commands

Both console scripts `atf` and `atf-py` run the same CLI, and
`python -m ai_autotest_framework` works without a script on `PATH`. Use `atf-py`
when the npm `atf` binary is also installed.

```bash
atf parse --config atf.config.py
atf generate --config atf.config.py
atf verify --config atf.config.py
atf check --config atf.config.py
atf completeness --config atf.config.py --strict
atf coverage --config atf.config.py
atf optimal --config atf.config.py
atf traceability --config atf.config.py
atf results --config atf.config.py
atf utr-lint --config atf.config.py
atf code-lint --config atf.config.py
```

File names for Python Page Objects are derived from the table id: dots and
other non-identifier characters become underscores (`auth.login` →
`auth_login.py`, spec `test_auth_login.py`). The spec imports the page module
through `runtime.pagesImport` (`e2e.pages.auth_login` in the example).

A complete runnable example is in [`examples/basic-py`](../examples/basic-py).
