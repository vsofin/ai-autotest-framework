"""Python code generator and reconciliation of `specs/test_*.py` + `pages/*.py`.

The generated tests use pytest + Playwright (sync API) + Allure. The Page
Object modules register actions/checks through the lightweight runtime registry
(`ai_autotest_framework.runtime.define_page`).
"""

from __future__ import annotations

import hashlib

import json
import re
from pathlib import Path
from typing import Any

from .graph import graph_for_table, model_graphs
from .keys import key_of, slug
from .page_ast import (
    analyze_page_object,
    declared_page_keys,
    duplicate_page_keys,
    load_assertion_helpers,
    page_file_stem,
    page_object_id,
    read_page_module_text,
)
from .text import same_generated_text, same_text
from .text_model import contains_data_call, is_data_call, normalize_pytest_marker

SPEC_HEADER = (
    "# GENERATED from the test model. Do not edit: edit the model\n"
    "# and run the generator (`generate`).\n"
    "# ruff: noqa\n"
)

PAGE_HEADER = (
    "# Page Objects for table {table_id}.\n"
    "# The function key is the step text slug (or an explicit #id); the stub message is the step text.\n"
    "# ruff: noqa\n"
)

_DYNAMIC_URL_RE = re.compile(r"[:<>\[]")


def _escape(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def _is_dynamic_url(url: str) -> bool:
    return bool(_DYNAMIC_URL_RE.search(url))


def _render_data_expr(data: Any) -> str:
    if data is None:
        return "None"
    if isinstance(data, str):
        return data.strip() if is_data_call(data) else _escape(data)
    if isinstance(data, dict):
        return "{" + ", ".join(f"{_escape(str(key))}: {_render_data_expr(value)}" for key, value in data.items()) + "}"
    if isinstance(data, list):
        return "[" + ", ".join(_render_data_expr(value) for value in data) + "]"
    if isinstance(data, bool):
        return "True" if data else "False"
    return repr(data)


def _case_uses_data_generator(item: dict[str, Any]) -> bool:
    for step in item.get("steps", []):
        if contains_data_call(step.get("data")) or any(
            contains_data_call(exp.get("data")) for exp in step.get("expects", [])
        ):
            return True
    return False


def _resolve_role_config(roles: list[str], config: dict[str, Any]) -> dict[str, Any]:
    roles_cfg = config.get("roles") or []
    for role in roles:
        norm = role.strip().lower()
        for candidate in roles_cfg:
            if str(candidate.get("reqRole", "")).lower() == norm or str(candidate.get("sheet", "")).lower() == norm:
                return candidate
    return roles_cfg[0] if roles_cfg else {}


def _resolve_fixture_for_roles(roles: list[str], config: dict[str, Any]) -> str:
    role_cfg = _resolve_role_config(roles, config)
    return str(role_cfg.get("fixture", "guest"))


def _test_name(item: dict[str, Any]) -> str:
    title_slug = slug(item.get("title") or "")
    suffix = f"_{title_slug.replace('-', '_')}" if title_slug else ""
    return f"test_tc{int(item.get('num', 0))}{suffix}"


def _module_import(config: dict[str, Any], table_id: str) -> str:
    pages_import = str(config.get("runtime", {}).get("pagesImport", "pages")).strip(".")
    stem = page_file_stem(table_id)
    return f"{pages_import}.{stem}" if pages_import else stem


def _table_page_id(table: dict[str, Any], tables_by_id: dict[str, dict[str, Any]] | None = None) -> str:
    if tables_by_id and table.get("id") in tables_by_id:
        return page_object_id(str(table["id"]), tables_by_id)
    return str(table.get("pageObject") or table["id"])


def _runtime_context_injection(config: dict[str, Any]) -> tuple[list[str], list[str], list[tuple[str, str]]]:
    """Return (extra import lines, extra fixture names, extra run_case kwargs)."""
    runtime = config.get("runtime") or {}
    imports: list[str] = []
    fixtures: list[str] = []
    kwargs: list[tuple[str, str]] = []
    build_fixture = runtime.get("buildFixture")
    if isinstance(build_fixture, str) and build_fixture.strip():
        fixtures.append(build_fixture.strip())
        kwargs.append(("build", build_fixture.strip()))
    api_fixture = runtime.get("apiFixture")
    if isinstance(api_fixture, str) and api_fixture.strip():
        fixtures.append(api_fixture.strip())
        kwargs.append(("api", api_fixture.strip()))
    assertions = runtime.get("assertions") or {}
    for key, context_key in (("softAssert", "_soft_assert"), ("knownBug", "_known_bug")):
        entry = assertions.get(key)
        if isinstance(entry, dict) and entry.get("from") and entry.get("fn"):
            alias = f"_atf{context_key}"
            imports.append(f"from {entry['from']} import {entry['fn']} as {alias}")
            kwargs.append((context_key, alias))
    return imports, fixtures, kwargs


def _add_unique_fixtures(fixtures: list[str], extra: list[str]) -> None:
    for fixture in extra:
        if fixture and fixture not in fixtures:
            fixtures.append(fixture)


def _name_list(value: Any) -> list[str]:
    if isinstance(value, (list, tuple)):
        return [str(item).strip() for item in value if str(item).strip()]
    return []


def _runtime_table_names(runtime: dict[str, Any], key: str, table_id: str | None) -> list[str]:
    if not table_id:
        return []
    mapping = runtime.get(key) or {}
    if not isinstance(mapping, dict):
        return []
    return _name_list(mapping.get(table_id))


def _marker_decorators(markers: list[str]) -> list[str]:
    return [f"@pytest.mark.{name}" for name in markers]


def _pytest_marker_name(raw: Any, source: str) -> str:
    name = normalize_pytest_marker(str(raw))
    if name is None:
        raise ValueError(
            f'atf: invalid pytest marker "{raw}" in {source}; '
            'use a Python identifier such as "smoke" or "flow_marker"'
        )
    return name


def _append_unique_kwargs(keyword_args: list[tuple[str, str]], extra: list[tuple[str, str]]) -> None:
    existing = {name for name, _ in keyword_args}
    for name, value in extra:
        if name in existing:
            raise ValueError(
                f'atf: the generated spec would repeat the context key "{name}". '
                "Rename the fixture in the project configuration."
            )
        keyword_args.append((name, value))
        existing.add(name)


def render_spec(
    table: dict[str, Any],
    cases: list[dict[str, Any]],
    config: dict[str, Any],
    tables_by_id: dict[str, dict[str, Any]] | None = None,
) -> str:
    """Generate the Python pytest spec text for one model table."""
    runtime = config.get("runtime") or {}
    uses_data = any(_case_uses_data_generator(item) for item in cases)
    runtime_imports, runtime_fixtures, runtime_kwargs = _runtime_context_injection(config)

    def static_urls_of(states: list[dict[str, Any]] | None) -> list[str]:
        return [
            str(state.get("url"))
            for state in (states or [])
            if state.get("url") and not _is_dynamic_url(str(state.get("url")))
        ]
    page_fixture_default = str(runtime.get("pageFixture") or "page")
    open_import = runtime.get("openImport")
    if isinstance(open_import, dict) and open_import.get("from") and open_import.get("fn"):
        open_fn = str(open_import["fn"])
        line_open = f"from {open_import['from']} import {open_fn}"
    else:
        open_fn = None
        line_open = None

    lines: list[str] = [SPEC_HEADER.rstrip("\n")]
    if table.get("path"):
        lines.append(f"# State path: {' → '.join(str(part) for part in table['path'])}")
    marker_names: list[str] = []
    configured_marker = runtime.get("pytestMarker")
    if isinstance(configured_marker, (list, tuple)):
        marker_names.extend(_pytest_marker_name(item, "runtime.pytestMarker") for item in configured_marker)
    elif configured_marker:
        marker_names.append(_pytest_marker_name(configured_marker, "runtime.pytestMarker"))
    table_markers = [
        _pytest_marker_name(item, f'runtime.tableMarkers["{table["id"]}"]')
        for item in _runtime_table_names(runtime, "tableMarkers", table["id"])
    ]
    model_table_markers = [
        _pytest_marker_name(item, f'table "{table["id"]}" markers') for item in _name_list(table.get("markers"))
    ]
    marker_names.extend([*table_markers, *model_table_markers])
    marker_names = list(dict.fromkeys(marker_names))
    case_markers_by_id = {
        str(item.get("id", "")): [
            _pytest_marker_name(marker, f'case "{item.get("id", "?")}" markers')
            for marker in _name_list(item.get("markers"))
        ]
        for item in cases
    }
    all_case_markers = [*marker_names, *[m for names in case_markers_by_id.values() for m in names]]
    lines.extend(
        [
            "",
            "import allure",
            *(["import pytest"] if all_case_markers else []),
            "",
            f"from {_module_import(config, _table_page_id(table, tables_by_id))} import actions, checks",
            f"from {runtime.get('stepImport', 'ai_autotest_framework.runtime')} import run_case",
            "from ai_autotest_framework.runtime import enter_case",
        ]
    )
    if line_open:
        lines.append(line_open)
    for import_line in runtime_imports:
        lines.append(import_line)
    if uses_data:
        lines.append(f"from {runtime.get('dataImport', 'ai_autotest_framework.runtime')} import Data")
    if len(marker_names) == 1:
        lines.extend(["", f"pytestmark = pytest.mark.{marker_names[0]}"])
    elif marker_names:
        joined = ", ".join(f"pytest.mark.{name}" for name in marker_names)
        lines.extend(["", f"pytestmark = [{joined}]"])
    lines.append("")

    for item in sorted(cases, key=lambda case: case.get("num", 0)):
        roles = item.get("roles") or table.get("roles") or []
        role_cfg = _resolve_role_config(roles, config)
        primary = str(role_cfg.get("fixture", "guest"))
        page_fixture = str(role_cfg.get("pageFixture") or page_fixture_default)
        role_fixtures = [str(item) for item in (role_cfg.get("fixtures") or [])]
        table_fixtures = [
            *_runtime_table_names(runtime, "tableFixtures", table["id"]),
            *_name_list(table.get("fixtures")),
            *_name_list(item.get("fixtures")),
        ]
        fixtures: list[str] = []
        for fixture in [
            *(runtime.get("baseFixtures") or []),
            *role_fixtures,
            *table_fixtures,
            *runtime_fixtures,
            primary,
        ]:
            if fixture and fixture not in fixtures:
                fixtures.append(str(fixture))
        if page_fixture and page_fixture not in fixtures:
            fixtures.insert(0, page_fixture)

        extra_markers = [
            name for name in case_markers_by_id.get(str(item.get("id", "")), []) if name not in marker_names
        ]
        lines.extend(_marker_decorators(extra_markers))
        lines.append(f"def {_test_name(item)}({', '.join(fixtures)}):")
        for epic in item.get("epics") or []:
            lines.append(f"    allure.dynamic.label('epic', {_escape(epic)})")
        for feature in item.get("features") or []:
            lines.append(f"    allure.dynamic.label('feature', {_escape(feature)})")
        for req in item.get("reqs") or []:
            lines.append(f"    allure.dynamic.label('story', {_escape(req)})")
        lines.append(f"    allure.dynamic.label('tc', {_escape(item['id'])})")
        for tag in [
            f"@{table['id']}",
            *[f"@{req}" for req in item.get("reqs", [])],
            *[f"@{tag}" for tag in item.get("tags", [])],
        ]:
            lines.append(f"    allure.dynamic.tag({_escape(tag)})")

        lines.append(f"    enter_case({_escape(item['id'])})")
        lines.append("    data = {")
        lines.append("        'steps': [")
        for step in item.get("steps", []):
            explicit_id = step.get("id") if step.get("id") and step.get("id") != slug(step.get("text", "")) else None
            lines.append("            {")
            lines.append(f"                'text': {_escape(step.get('text', ''))},")
            if explicit_id:
                lines.append(f"                'id': {_escape(str(explicit_id))},")
            lines.append(f"                'data': {_render_data_expr(step.get('data'))},")
            if step.get("save"):
                lines.append(f"                'save': {_escape(str(step['save']))},")
            lines.append("                'expects': [")
            for exp in step.get("expects", []):
                exp_id = exp.get("id") if exp.get("id") and exp.get("id") != slug(exp.get("text", "")) else None
                lines.append("                    {")
                lines.append(f"                        'text': {_escape(exp.get('text', ''))},")
                if exp_id:
                    lines.append(f"                        'id': {_escape(str(exp_id))},")
                if exp.get("data") is not None:
                    lines.append(f"                        'data': {_render_data_expr(exp.get('data'))},")
                lines.append("                    },")
            lines.append("                ],")
            lines.append("            },")
        lines.append("        ],")
        lines.append("    }")

        static_urls = static_urls_of(item.get("states") or table.get("states"))
        if static_urls:
            lines.append(f"    for url in {json.dumps(static_urls, ensure_ascii=False)}:")
            if open_fn:
                lines.append(f"        {open_fn}({page_fixture}, url)")
            else:
                lines.append(f"        {page_fixture}.goto(url)")
        keyword_args: list[tuple[str, str]] = [
            ("page", page_fixture),
            ("actions", "actions"),
            ("checks", "checks"),
        ]
        for fixture in fixtures:
            if fixture in (page_fixture, "data", "step"):
                continue
            if fixture in ("page", "actions", "checks"):
                keyword_args.append((f"base_{fixture}", fixture))
            else:
                keyword_args.append((fixture, fixture))
        _append_unique_kwargs(keyword_args, runtime_kwargs)
        keyword_names = [name for name, _ in keyword_args]
        duplicates = sorted({name for name in keyword_names if keyword_names.count(name) > 1})
        if duplicates:
            raise ValueError(
                f"Generated run_case call for {item.get('id', '?')} has duplicate keyword arguments: "
                f"{', '.join(duplicates)}"
            )
        extra_context = [f"{name}={value}" for name, value in keyword_args[3:]]
        extra = f", {', '.join(extra_context)}" if extra_context else ""
        lines.append(f"    run_case(data, page={page_fixture}, actions=actions, checks=checks{extra})")
        lines.append("")

    return "\n".join(lines).rstrip("\n") + "\n"


def expected_table_keys(cases: list[dict[str, Any]]) -> dict[str, dict[str, str]]:
    actions: dict[str, str] = {}
    checks: dict[str, str] = {}
    for item in cases:
        for step in item.get("steps", []):
            action_key = key_of(step)
            if action_key and action_key not in actions:
                actions[action_key] = str(step.get("text", ""))
            for exp in step.get("expects", []):
                check_key = key_of(exp)
                if check_key and check_key not in checks:
                    checks[check_key] = str(exp.get("text", ""))
    return {"actions": actions, "checks": checks}


def _fn_name(prefix: str, key: str, index: int) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_]", "_", key)
    if not cleaned or cleaned[0].isdigit():
        cleaned = f"_{cleaned}"
    return f"_{prefix}_{cleaned}_{index}"


def _render_stub(prefix: str, key: str, index: int) -> str:
    message = _escape(f"not implemented: {key}")
    return (
        f"@{prefix}({_escape(key)})\n"
        f"def {_fn_name(prefix, key, index)}(ctx, data=None):\n"
        f"    raise NotImplementedError({message})\n"
    )


def render_page_stub(table: dict[str, Any], cases: list[dict[str, Any]], config: dict[str, Any]) -> str:
    runtime = config.get("runtime") or {}
    page_import = runtime.get("pageImport", "ai_autotest_framework.runtime")
    expected = expected_table_keys(cases)
    lines: list[str] = [
        PAGE_HEADER.format(table_id=table["id"]).rstrip("\n"),
        f"from {page_import} import define_page",
        "",
        "actions, checks, action, check = define_page()",
        "",
    ]
    index = 0
    for key in expected["actions"]:
        index += 1
        lines.append(_render_stub("action", key, index).rstrip("\n"))
        lines.append("")
    for key in expected["checks"]:
        index += 1
        lines.append(_render_stub("check", key, index).rstrip("\n"))
        lines.append("")
    return "\n".join(lines).rstrip("\n") + "\n"


def _graph_page_stem(graph: dict[str, Any]) -> str:
    return page_file_stem(f"{graph.get('id', 'graph')}_graph")


def expected_graph_keys(graph: dict[str, Any]) -> dict[str, dict[str, str]]:
    actions: dict[str, str] = {}
    checks: dict[str, str] = {}
    for edge in graph.get("edges", []):
        for step in edge.get("steps", []):
            action_key = key_of(step)
            if action_key and action_key not in actions:
                actions[action_key] = str(step.get("text", ""))
            for exp in step.get("expects", []):
                check_key = key_of(exp)
                if check_key and check_key not in checks:
                    checks[check_key] = str(exp.get("text", ""))
    return {"actions": actions, "checks": checks}


GRAPH_NAV_HEADER = (
    "# GENERATED state graph navigation. Do not edit: edit the graph/model\n"
    "# and run the generator (`generate`).\n"
)
FINGERPRINT_PREFIX = "# atf-generated-sha256: "


def _fingerprint(text: str) -> str:
    return hashlib.sha256(text.replace("\r\n", "\n").encode("utf-8")).hexdigest()


def _with_fingerprint(body: str) -> str:
    """Add the content fingerprint of the generated page to its header."""
    lines = body.split("\n")
    insert_at = 0
    for index, line in enumerate(lines):
        if not line.startswith("#"):
            break
        insert_at = index + 1
    lines.insert(insert_at, f"{FINGERPRINT_PREFIX}{_fingerprint(body)}")
    return "\n".join(lines)


def _split_fingerprint(text: str) -> tuple[str | None, str]:
    """Return the stored fingerprint and the text without the fingerprint line."""
    digest: str | None = None
    kept: list[str] = []
    for line in text.replace("\r\n", "\n").split("\n"):
        if line.startswith(FINGERPRINT_PREFIX):
            digest = line[len(FINGERPRINT_PREFIX):].strip()
            continue
        kept.append(line)
    return digest, "\n".join(kept)


def _is_unmodified_generated(text: str) -> bool:
    """True when the page still equals what the generator last wrote."""
    digest, body = _split_fingerprint(text)
    return digest is not None and digest == _fingerprint(body)


def _graph_navigation_config(config: dict[str, Any]) -> dict[str, Any] | None:
    runtime = config.get("runtime") or {}
    nav = runtime.get("graphNavigation")
    if nav is False:
        return None
    if nav is None:
        return {}
    return nav if isinstance(nav, dict) else {}


def _graph_url_pattern(node_id: str, node: dict[str, Any], nav: dict[str, Any]) -> str | None:
    aliases = nav.get("urlAliases") or {}
    urls = aliases.get(node_id)
    if isinstance(urls, str):
        urls = [urls]
    if not isinstance(urls, list) or not urls:
        url = node.get("url")
        if not url or _is_dynamic_url(str(url)):
            return None
        urls = [str(url)]
    parts: list[str] = []
    for url in urls:
        text = str(url)
        parts.append("/" if text == "/" else re.escape(text))
    # The path must start right after the origin, so `/admin/orders` never
    # satisfies a node whose url is `/orders`.
    return r"^(?:[A-Za-z][A-Za-z0-9+.-]*://[^/?#]*)?" + "(?:" + "|".join(parts) + r")(?:[/?#].*)?$"


def _python_fn_suffix(key: str) -> str:
    return re.sub(r"[^A-Za-z0-9_]", "_", key)


def render_graph_page_stub(graph: dict[str, Any], config: dict[str, Any]) -> str:
    runtime = config.get("runtime") or {}
    page_import = runtime.get("pageImport", "ai_autotest_framework.runtime")
    graph_import = runtime.get("graphImport") or "ai_autotest_framework.runtime"
    expected = expected_graph_keys(graph)
    nav = _graph_navigation_config(config)
    nodes = {str(node.get("id")): node for node in graph.get("nodes", [])}
    menu_actions: dict[str, tuple[str, str, str | None]] = {}
    page_actions: dict[str, tuple[str, str | None]] = {}
    page_checks: dict[str, str] = {}
    if nav is not None:
        wait_ms = int(nav.get("menuWaitMs", 300))
        collapse = str(nav.get("collapseButton", "Collapse"))
        ready_selectors = nav.get("readySelectors") or {}
        for edge in graph.get("edges", []):
            target = nodes.get(str(edge.get("target", "")))
            if not target:
                continue
            target_id = str(target.get("id", ""))
            ready = ready_selectors.get(target_id) or target.get("ready") or None
            for step in edge.get("steps", []):
                action_key = key_of(step)
                if action_key == f"open-menu-{target_id}" and target.get("menu"):
                    menu_actions[action_key] = (str(target.get("menu")), collapse, str(ready) if ready else None)
                elif action_key == f"open-page-{target_id}" and target.get("url"):
                    page_actions[action_key] = (str(target.get("url")), str(ready) if ready else None)
                for exp in step.get("expects", []):
                    check_key = key_of(exp)
                    if check_key == f"page-{target_id}-opened":
                        pattern = _graph_url_pattern(target_id, target, nav)
                        if pattern:
                            page_checks[check_key] = pattern
    helper_imports: list[str] = []
    if menu_actions:
        helper_imports.append("graph_open_menu")
    if page_actions:
        helper_imports.append("graph_open_page")
    if page_checks:
        helper_imports.append("graph_expect_page")
    lines: list[str] = [GRAPH_NAV_HEADER.rstrip("\n"), "# ruff: noqa"]
    if helper_imports:
        if graph_import == page_import:
            lines.append(f"from {page_import} import define_page, {', '.join(helper_imports)}")
        else:
            lines.append(f"from {page_import} import define_page")
            lines.append(f"from {graph_import} import {', '.join(helper_imports)}")
    else:
        lines.append(f"from {page_import} import define_page")
    lines.extend(["", "actions, checks, action, check = define_page()", ""])
    index = 0
    wait_ms = int((nav or {}).get("menuWaitMs", 300))
    collapse = str((nav or {}).get("collapseButton", "Collapse"))
    ready_timeout = float((nav or {}).get("readyTimeout", 10.0))
    for key in expected["actions"]:
        index += 1
        if key in menu_actions and nav is not None:
            label, collapse_label, ready = menu_actions[key]
            args = f"wait_ms={wait_ms}, collapse={_escape(collapse_label)}"
            if ready:
                args += f", ready={_escape(ready)}, ready_timeout={ready_timeout}"
            lines.append(f'@action({_escape(key)})')
            lines.append(f"def _a_{index}_{_python_fn_suffix(key)}(ctx, data=None):")
            lines.append(f"    graph_open_menu(ctx, {_escape(label)}, {args})")
            lines.append("")
        elif key in page_actions and nav is not None:
            url, ready = page_actions[key]
            args = f", ready={_escape(ready)}, ready_timeout={ready_timeout}" if ready else ""
            lines.append(f'@action({_escape(key)})')
            lines.append(f"def _a_{index}_{_python_fn_suffix(key)}(ctx, data=None):")
            lines.append(f"    graph_open_page(ctx, {_escape(url)}{args})")
            lines.append("")
        else:
            lines.append(_render_stub("action", key, index).rstrip("\n"))
            lines.append("")
    for key in expected["checks"]:
        index += 1
        if key in page_checks and nav is not None:
            lines.append(f'@check({_escape(key)})')             
            lines.append(f"def _c_{index}_{_python_fn_suffix(key)}(ctx, data=None):")
            lines.append(f"    graph_expect_page(ctx, {_escape(page_checks[key])})")
            lines.append("")
        else:
            lines.append(_render_stub("check", key, index).rstrip("\n"))
            lines.append("")
    return _with_fingerprint("\n".join(lines).rstrip("\n") + "\n")


def _execution_uses_data(execution: dict[str, Any], case_by_id: dict[str, dict[str, Any]]) -> bool:
    # Route steps and the branch steps of the segment are both rendered into the
    # spec, so both decide whether the `Data` import is needed.
    for segment in execution.get("segments", []):
        for step in _segment_steps(segment, case_by_id):
            if contains_data_call(step.get("data")) or any(
                contains_data_call(exp.get("data")) for exp in step.get("expects", [])
            ):
                return True
    return False


def _render_steps_block(steps: list[dict[str, Any]], indent: str) -> list[str]:
    lines: list[str] = []
    for step in steps:
        explicit_id = step.get("id") if step.get("id") and step.get("id") != slug(step.get("text", "")) else None
        lines.append(f"{indent}{{")
        lines.append(f"{indent}    'text': {_escape(step.get('text', ''))},")
        if explicit_id:
            lines.append(f"{indent}    'id': {_escape(str(explicit_id))},")
        lines.append(f"{indent}    'data': {_render_data_expr(step.get('data'))},")
        if step.get("save"):
            lines.append(f"{indent}    'save': {_escape(str(step['save']))},")
        lines.append(f"{indent}    'expects': [")
        for exp in step.get("expects", []):
            exp_id = exp.get("id") if exp.get("id") and exp.get("id") != slug(exp.get("text", "")) else None
            lines.append(f"{indent}        {{")
            lines.append(f"{indent}            'text': {_escape(exp.get('text', ''))},")
            if exp_id:
                lines.append(f"{indent}            'id': {_escape(str(exp_id))},")
            if exp.get("data") is not None:
                lines.append(f"{indent}            'data': {_render_data_expr(exp.get('data'))},")
            lines.append(f"{indent}        }},")
        lines.append(f"{indent}    ],")
        lines.append(f"{indent}}},")
    return lines


def _segment_steps(segment: dict[str, Any], case_by_id: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    case = case_by_id.get(segment.get("caseId"), {})
    return [*segment.get("routeSteps", []), *case.get("steps", [])]


def render_graph_spec(
    table: dict[str, Any],
    executions: list[dict[str, Any]],
    graph: dict[str, Any],
    cases: list[dict[str, Any]],
    config: dict[str, Any],
    tables_by_id: dict[str, dict[str, Any]] | None = None,
) -> str:
    """Generate the Python spec for one table in state-graph mode."""
    runtime = config.get("runtime") or {}
    case_by_id = {case["id"]: case for case in cases}
    uses_data = any(_execution_uses_data(execution, case_by_id) for execution in executions)
    page_fixture_default = str(runtime.get("pageFixture") or "page")
    open_import = runtime.get("openImport")
    if isinstance(open_import, dict) and open_import.get("from") and open_import.get("fn"):
        open_fn = str(open_import["fn"])
        line_open = f"from {open_import['from']} import {open_fn}"
    else:
        open_fn = None
        line_open = None
    graph_module = _module_import(config, graph.get("id", "graph") + "_graph")
    # A linked e2e can run branches from several tables; import every table's
    # Page Object used by this spec and merge its actions/checks.
    table_ids: list[str] = []
    for execution in executions:
        for segment in execution.get("segments", []):
            case = case_by_id.get(segment.get("caseId"), {})
            table_id = case.get("table")
            if table_id and table_id not in table_ids:
                table_ids.append(table_id)
    if table["id"] not in table_ids:
        table_ids.insert(0, table["id"])
    page_ids: list[str] = []
    table_page_ids: dict[str, str] = {}
    tables_map = tables_by_id or {}
    for table_id in table_ids:
        page_id = _table_page_id(tables_map.get(table_id, {"id": table_id}), tables_map)
        table_page_ids[table_id] = page_id
        if page_id not in page_ids:
            page_ids.append(page_id)
    lines: list[str] = [SPEC_HEADER.rstrip("\n")]
    lines.append(f"# State graph: {graph.get('id', 'graph')} | start: {graph.get('start', '')}")
    marker_names: list[str] = []
    configured_marker = runtime.get("pytestMarker")
    if isinstance(configured_marker, (list, tuple)):
        marker_names.extend(_pytest_marker_name(item, "runtime.pytestMarker") for item in configured_marker)
    elif configured_marker:
        marker_names.append(_pytest_marker_name(configured_marker, "runtime.pytestMarker"))
    table_markers = [
        _pytest_marker_name(item, f'runtime.tableMarkers["{table["id"]}"]')
        for item in _runtime_table_names(runtime, "tableMarkers", table["id"])
    ]
    model_table_markers = [
        _pytest_marker_name(item, f'table "{table["id"]}" markers') for item in _name_list(table.get("markers"))
    ]
    marker_names.extend([*table_markers, *model_table_markers])
    marker_names = list(dict.fromkeys(marker_names))

    def segment_cases(execution: dict[str, Any]) -> list[dict[str, Any]]:
        return [case_by_id.get(segment.get("caseId"), {}) for segment in execution.get("segments", [])]

    def execution_table_ids(execution: dict[str, Any]) -> list[str]:
        ids: list[str] = []
        for case in segment_cases(execution):
            table_id = case.get("table")
            if table_id and table_id not in ids:
                ids.append(table_id)
        if table["id"] not in ids:
            ids.insert(0, table["id"])
        return ids

    def execution_markers(execution: dict[str, Any]) -> list[str]:
        names: list[str] = []
        for table_id in execution_table_ids(execution):
            names.extend(
                _pytest_marker_name(item, f'runtime.tableMarkers["{table_id}"]')
                for item in _runtime_table_names(runtime, "tableMarkers", table_id)
            )
            names.extend(
                _pytest_marker_name(item, f'table "{table_id}" markers')
                for item in _name_list((tables_map.get(table_id) or {}).get("markers"))
            )
        for case in segment_cases(execution):
            names.extend(
                _pytest_marker_name(item, f'case "{case.get("id", "?")}" markers')
                for item in _name_list(case.get("markers"))
            )
        return list(dict.fromkeys(names))

    def execution_fixtures(execution: dict[str, Any]) -> list[str]:
        names: list[str] = []
        for table_id in execution_table_ids(execution):
            names.extend(_runtime_table_names(runtime, "tableFixtures", table_id))
            names.extend(_name_list((tables_map.get(table_id) or {}).get("fixtures")))
        for case in segment_cases(execution):
            names.extend(_name_list(case.get("fixtures")))
        return list(dict.fromkeys(names))

    extra_markers_by_execution = [
        [name for name in execution_markers(execution) if name not in marker_names] for execution in executions
    ]
    has_any_markers = bool(marker_names) or any(extra_markers_by_execution)
    imports = [
        "",
        "import allure",
        *(["import pytest"] if has_any_markers else []),
        "",
    ]
    for idx, page_id in enumerate(page_ids):
        imports.append(
            f"from {_module_import(config, page_id)} import actions as table_actions_{idx}, checks as table_checks_{idx}"
        )
    imports.append(f"from {graph_module} import actions as graph_actions, checks as graph_checks")
    imports.append(f"from {runtime.get('stepImport', 'ai_autotest_framework.runtime')} import run_case, run_chain")
    imports.append("from ai_autotest_framework.runtime import enter_case")
    lines.extend(imports)
    runtime_imports, runtime_fixtures, runtime_kwargs = _runtime_context_injection(config)
    if line_open:
        lines.append(line_open)
    for import_line in runtime_imports:
        lines.append(import_line)
    if uses_data:
        lines.append(f"from {runtime.get('dataImport', 'ai_autotest_framework.runtime')} import Data")
    merge_actions = ", ".join(["**graph_actions", *[f"**table_actions_{i}" for i in range(len(page_ids))]])
    merge_checks = ", ".join(["**graph_checks", *[f"**table_checks_{i}" for i in range(len(page_ids))]])
    lines.extend(["", f"actions = {{{merge_actions}}}", f"checks = {{{merge_checks}}}", ""])
    if len(marker_names) == 1:
        lines.extend(["pytestmark = pytest.mark." + marker_names[0], ""])
    elif marker_names:
        joined = ", ".join(f"pytest.mark.{name}" for name in marker_names)
        lines.extend(["pytestmark = [" + joined + "]", ""])
    lines.append("")

    start_url = graph.get("startUrl") or ""
    for execution_index, execution in enumerate(executions):
        roles = execution.get("roles") or table.get("roles") or []
        execution_role = execution.get("role") or (roles[0] if roles else "")
        role_cfg = _resolve_role_config([execution_role] if execution_role else roles, config)
        primary = str(role_cfg.get("fixture", "guest"))
        page_fixture = str(role_cfg.get("pageFixture") or page_fixture_default)
        role_fixtures = [str(item) for item in (role_cfg.get("fixtures") or [])]
        # Role matrix: every role of the test gets its own fixture.
        role_matrix_fixtures = [
            str(_resolve_role_config([role], config).get("fixture", "")) for role in roles
        ]
        role_page_fixtures = [
            str(_resolve_role_config([role], config).get("pageFixture") or page_fixture_default)
            for role in roles
        ]
        table_fixtures = execution_fixtures(execution)
        fixtures: list[str] = []
        for fixture in [
            *(runtime.get("baseFixtures") or []),
            *role_fixtures,
            *table_fixtures,
            *role_matrix_fixtures,
            *role_page_fixtures,
            *runtime_fixtures,
            primary,
        ]:
            if fixture and fixture not in fixtures:
                fixtures.append(str(fixture))
        if page_fixture and page_fixture not in fixtures:
            fixtures.insert(0, page_fixture)
        segments = execution.get("segments", [])
        if len(segments) > 1 and "subtests" not in fixtures:
            fixtures.append("subtests")
        extra_markers = extra_markers_by_execution[execution_index]
        lines.extend(_marker_decorators(extra_markers))
        lines.append(f"def {execution['name']}({', '.join(fixtures)}):")
        for epic in execution.get("epics") or []:
            lines.append(f"    allure.dynamic.label('epic', {_escape(epic)})")
        for feature in execution.get("features") or []:
            lines.append(f"    allure.dynamic.label('feature', {_escape(feature)})")
        for req in execution.get("reqs") or []:
            lines.append(f"    allure.dynamic.label('story', {_escape(req)})")
        lines.append(f"    allure.dynamic.label('tc', {_escape(execution['id'])})")
        for tag in [f"@{table['id']}", *[f"@{req}" for req in execution.get("reqs", [])], *[f"@{tag}" for tag in execution.get("tags", [])]]:
            lines.append(f"    allure.dynamic.tag({_escape(tag)})")
        lines.append(f"    enter_case({_escape(execution['id'])})")
        lines.append("    data = {")
        lines.append("        'segments': [")
        for segment in segments:
            steps = _segment_steps(segment, case_by_id)
            # Every segment resolves its steps against its own table Page Object
            # (plus the graph transitions), so two tables of a chain may declare
            # the same key without overriding each other.
            segment_case = case_by_id.get(segment.get("caseId"), {})
            segment_table = segment_case.get("table")
            segment_page_id = table_page_ids.get(segment_table or "", "")
            table_index = page_ids.index(segment_page_id) if segment_page_id in page_ids else -1
            action_parts = ["**graph_actions"]
            check_parts: list[str] = ["**graph_checks"]
            if table_index >= 0:
                action_parts.append(f"**table_actions_{table_index}")
                check_parts.append(f"**table_checks_{table_index}")
            segment_roles = segment_case.get("roles") or []
            segment_role = (
                execution_role
                if execution_role and execution_role in segment_roles
                else (segment_roles[0] if segment_roles else execution_role)
            )
            segment_page = str(
                _resolve_role_config([segment_role] if segment_role else roles, config).get("pageFixture")
                or page_fixture_default
            )
            lines.append("            {")
            lines.append(f"                'name': {_escape(segment.get('caseId', ''))},")
            if segment_page and segment_page != page_fixture:
                lines.append(f"                'page': {segment_page},")
            lines.append("                'steps': [")
            lines.extend(_render_steps_block(steps, "                    "))
            lines.append("                ],")
            lines.append(f"                'actions': {{{', '.join(action_parts)}}},")
            lines.append(f"                'checks': {{{', '.join(check_parts)}}},")
            lines.append("            },")
        lines.append("        ],")
        lines.append("    }")
        if start_url:
            if open_fn:
                lines.append(f"    {open_fn}({page_fixture}, {_escape(start_url)})")
            else:
                lines.append(f"    {page_fixture}.goto({_escape(start_url)})")
        keyword_args: list[tuple[str, str]] = [("page", page_fixture), ("actions", "actions"), ("checks", "checks")]
        for fixture in fixtures:
            if fixture in (page_fixture, "data", "step", "subtests"):
                continue
            if fixture in ("page", "actions", "checks"):
                keyword_args.append((f"base_{fixture}", fixture))
            else:
                keyword_args.append((fixture, fixture))
        if "subtests" in fixtures:
            keyword_args.append(("subtests", "subtests"))
        _append_unique_kwargs(keyword_args, runtime_kwargs)
        extra_context = [f"{name}={value}" for name, value in keyword_args[3:]]
        extra = f", {', '.join(extra_context)}" if extra_context else ""
        if len(segments) > 1:
            lines.append(f"    run_chain(data, page={page_fixture}, actions=actions, checks=checks{extra})")
        else:
            # For a single segment run the same structure via run_case.
            lines.append(
                f"    run_case({{'steps': data['segments'][0]['steps']}}, page={page_fixture}, "
                f"actions=data['segments'][0]['actions'], checks=data['segments'][0]['checks']{extra})"
            )
        lines.append("")
    return "\n".join(lines).rstrip("\n") + "\n"


def _append_missing_stubs(page_path: Path, page_text: str, expected: dict[str, dict[str, str]], prefix_label: str) -> bool:
    declared = declared_page_keys(page_text)
    additions: list[str] = []
    index = 0
    for key in expected["actions"]:
        if key not in declared["action"]:
            index += 1
            additions.append(_render_stub("action", key, index))
    for key in expected["checks"]:
        if key not in declared["check"]:
            index += 1
            additions.append(_render_stub("check", key, index))
    if not additions:
        return False
    current = page_path.read_text(encoding="utf-8").rstrip()
    page_path.write_text(current + "\n\n" + "\n".join(additions).rstrip("\n") + "\n", encoding="utf-8", newline="\n")
    return True


def _page_groups(tables: list[dict[str, Any]]) -> tuple[dict[str, dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    tables_by_id = {table["id"]: table for table in tables}
    groups: dict[str, list[dict[str, Any]]] = {}
    for table in tables:
        groups.setdefault(page_object_id(table["id"], tables_by_id), []).append(table)
    return tables_by_id, groups


def write_generated_files(model: dict[str, Any], config: dict[str, Any]) -> list[str]:
    written: list[str] = []
    specs_dir = Path(config["paths"]["specsDir"])
    pages_dir = Path(config["paths"]["pagesDir"])
    specs_dir.mkdir(parents=True, exist_ok=True)
    pages_dir.mkdir(parents=True, exist_ok=True)

    executions = model.get("executions") or []
    tables = model.get("tables", [])
    tables_by_id, page_groups = _page_groups(tables)
    for table in tables:
        cases = [case for case in model.get("tc", []) if case.get("table") == table["id"]]
        stem = page_file_stem(table["id"])
        spec_path = specs_dir / f"test_{stem}.py"
        graph = graph_for_table(model, table) if table.get("node") else None
        if graph is not None:
            table_executions = [item for item in executions if item.get("table") == table["id"]]
            spec_text = render_graph_spec(
                table, table_executions, graph, model.get("tc", []), config, tables_by_id
            )
        else:
            spec_text = render_spec(table, cases, config, tables_by_id)
        if not spec_path.exists() or not same_generated_text(spec_path.read_text(encoding="utf-8"), spec_text):
            spec_path.write_text(spec_text, encoding="utf-8", newline="\n")
            written.append(str(spec_path))

    for page_id, group_tables in page_groups.items():
        stem = page_file_stem(page_id)
        page_path = pages_dir / f"{stem}.py"
        group_ids = {table["id"] for table in group_tables}
        group_cases = [case for case in model.get("tc", []) if case.get("table") in group_ids]
        if not page_path.exists():
            stub_table = dict(group_tables[0])
            stub_table["id"] = page_id
            page_path.write_text(render_page_stub(stub_table, group_cases, config), encoding="utf-8", newline="\n")
            written.append(str(page_path))
        else:
            full_text = read_page_module_text(str(pages_dir), page_id)
            if _append_missing_stubs(page_path, full_text, expected_table_keys(group_cases), "table"):
                written.append(str(page_path))

    for graph in model_graphs(model):
        graph_stem = _graph_page_stem(graph)
        graph_page_path = pages_dir / f"{graph_stem}.py"
        expected_graph = expected_graph_keys(graph)
        graph_text = render_graph_page_stub(graph, config)
        if not graph_page_path.exists():
            graph_page_path.write_text(graph_text, encoding="utf-8", newline="\n")
            written.append(str(graph_page_path))
        else:
            existing_text = graph_page_path.read_text(encoding="utf-8")
            if existing_text.startswith("# GENERATED state graph navigation") and _is_unmodified_generated(
                existing_text
            ):
                if not same_generated_text(existing_text, graph_text):
                    graph_page_path.write_text(graph_text, encoding="utf-8", newline="\n")
                    written.append(str(graph_page_path))
            elif _append_missing_stubs(graph_page_path, existing_text, expected_graph, "graph"):
                written.append(str(graph_page_path))
    return written


def _data_usage(items: list[dict[str, Any]]) -> dict[str, set[bool]]:
    """Map key -> set of observed data presence flags (True = payload, False = none)."""
    usage: dict[str, set[bool]] = {}
    for item in items:
        for step in item.get("steps", []):
            key = key_of(step)
            if key:
                usage.setdefault(key, set()).add(step.get("data") is not None)
            for exp in step.get("expects", []):
                check_key = key_of(exp)
                if check_key:
                    usage.setdefault(check_key, set()).add(exp.get("data") is not None)
    return usage


def _contract_problems(
    page_text: str,
    label: str,
    action_usage: dict[str, set[bool]],
    check_usage: dict[str, set[bool]],
    assertion_helpers: set[str] | None = None,
) -> list[str]:
    analysis = analyze_page_object(page_text, assertion_helpers)
    problems: list[str] = []
    for kind, usage in (("action", action_usage), ("check", check_usage)):
        entries = analysis.get(kind + "s", {})
        for key, flags in usage.items():
            info = entries.get(key)
            if not info or info.get("status") == "stub":
                continue
            if True in flags and not info.get("acceptsData", False):
                problems.append(f'{label}: {kind}("{key}") does not accept data, but the model passes data')
            if False in flags and info.get("requiresData", False):
                problems.append(f'{label}: {kind}("{key}") requires data, but the model has a step without data')
    return problems


def verify_generated_files(model: dict[str, Any], config: dict[str, Any]) -> list[str]:
    drift: list[str] = []
    specs_dir = Path(config["paths"]["specsDir"])
    pages_dir = Path(config["paths"]["pagesDir"])
    expected_specs: set[str] = set()
    assertion_helpers = load_assertion_helpers(config.get("paths", {}).get("pageHelperDirs") or [])

    executions = model.get("executions") or []
    tables = model.get("tables", [])
    tables_by_id, page_groups = _page_groups(tables)
    for table in tables:
        cases = [case for case in model.get("tc", []) if case.get("table") == table["id"]]
        stem = page_file_stem(table["id"])
        spec_name = f"test_{stem}.py"
        expected_specs.add(spec_name)
        spec_path = specs_dir / spec_name
        graph = graph_for_table(model, table) if table.get("node") else None
        if graph is not None:
            table_executions = [item for item in executions if item.get("table") == table["id"]]
            expected_spec = render_graph_spec(
                table, table_executions, graph, model.get("tc", []), config, tables_by_id
            )
        else:
            expected_spec = render_spec(table, cases, config, tables_by_id)
        if not spec_path.exists():
            drift.append(f"missing spec: {spec_name}")
        elif not same_generated_text(spec_path.read_text(encoding="utf-8"), expected_spec):
            drift.append(f"spec diverges from the model: {spec_name}")

    for page_id, group_tables in page_groups.items():
        stem = page_file_stem(page_id)
        full_page_text = read_page_module_text(str(pages_dir), page_id)
        if not full_page_text:
            drift.append(f"missing Page Object: {stem}.py")
            continue
        for duplicate in duplicate_page_keys(full_page_text):
            drift.append(f'{stem}.py: duplicate {duplicate}')
        group_ids = {table["id"] for table in group_tables}
        group_cases = [case for case in model.get("tc", []) if case.get("table") in group_ids]
        declared = declared_page_keys(full_page_text)
        expected = expected_table_keys(group_cases)
        for key in expected["actions"]:
            if key not in declared["action"]:
                drift.append(f'{stem}.py: missing action("{key}")')
        for key in expected["checks"]:
            if key not in declared["check"]:
                drift.append(f'{stem}.py: missing check("{key}")')
        for key in declared["action"]:
            if key not in expected["actions"]:
                drift.append(f'{stem}.py: extra action("{key}")')
        for key in declared["check"]:
            if key not in expected["checks"]:
                drift.append(f'{stem}.py: extra check("{key}")')
        action_usage: dict[str, set[bool]] = {}
        check_usage: dict[str, set[bool]] = {}
        for case in group_cases:
            for key, flags in _data_usage([case]).items():
                if key in expected["actions"]:
                    action_usage.setdefault(key, set()).update(flags)
                if key in expected["checks"]:
                    check_usage.setdefault(key, set()).update(flags)
        drift.extend(
            _contract_problems(full_page_text, f"{stem}.py", action_usage, check_usage, assertion_helpers)
        )

    for graph in model_graphs(model):
        graph_stem = _graph_page_stem(graph)
        graph_page_path = pages_dir / f"{graph_stem}.py"
        expected_graph = expected_graph_keys(graph)
        if not graph_page_path.exists():
            drift.append(f"missing graph Page Object: {graph_stem}.py")
        else:
            existing_graph_text = graph_page_path.read_text(encoding="utf-8")
            if existing_graph_text.startswith("# GENERATED state graph navigation") and not same_generated_text(
                existing_graph_text, render_graph_page_stub(graph, config)
            ):
                if _is_unmodified_generated(existing_graph_text):
                    drift.append(f"{graph_stem}.py: generated graph Page Object is out of date; run `generate`")
                else:
                    drift.append(
                        f"{graph_stem}.py: generated graph Page Object was edited by hand; "
                        "delete it or restore the generated version"
                    )
            for duplicate in duplicate_page_keys(existing_graph_text):
                drift.append(f'{graph_stem}.py: duplicate {duplicate}')
            declared = declared_page_keys(existing_graph_text)
            for key in expected_graph["actions"]:
                if key not in declared["action"]:
                    drift.append(f'{graph_stem}.py: missing action("{key}")')
            for key in expected_graph["checks"]:
                if key not in declared["check"]:
                    drift.append(f'{graph_stem}.py: missing check("{key}")')
            for key in declared["action"]:
                if key not in expected_graph["actions"]:
                    drift.append(f'{graph_stem}.py: extra action("{key}")')
            for key in declared["check"]:
                if key not in expected_graph["checks"]:
                    drift.append(f'{graph_stem}.py: extra check("{key}")')
            graph_action_usage: dict[str, set[bool]] = {}
            graph_check_usage: dict[str, set[bool]] = {}
            for edge in graph.get("edges", []):
                for key, flags in _data_usage([{"steps": edge.get("steps", [])}]).items():
                    if key in expected_graph["actions"]:
                        graph_action_usage.setdefault(key, set()).update(flags)
                    if key in expected_graph["checks"]:
                        graph_check_usage.setdefault(key, set()).update(flags)
            drift.extend(
                _contract_problems(
                    existing_graph_text,
                    f"{graph_stem}.py",
                    graph_action_usage,
                    graph_check_usage,
                    assertion_helpers,
                )
            )

    if specs_dir.exists():
        for entry in sorted(path.name for path in specs_dir.iterdir()):
            if entry.startswith("test_") and entry.endswith(".py") and entry not in expected_specs:
                drift.append(f"extra spec without a table in the model: {entry}")
    return drift
