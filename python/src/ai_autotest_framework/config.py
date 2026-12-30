"""Loading and normalization of the project configuration for Python projects.

Supported files: `atf.config.py`, `atf.config.json`, `atf.config.toml`.
The schema mirrors the TypeScript configuration (`atf.config.mjs`), with
snake_case keys accepted as Python-friendly aliases.
"""

from __future__ import annotations

import importlib.util
import json
import math
import os
import re
import sys
from pathlib import Path
from typing import Any

from .text_model import create_text_model_source, normalize_pytest_marker

CONFIG_NAMES = ("atf.config.py", "atf.config.json", "atf.config.toml")


def model_options(config: dict[str, Any]) -> dict[str, Any] | None:
    """Options a model source receives from the project configuration."""
    graph = config.get("graph")
    return {"graph": graph} if graph else None


def _snake_to_camel(name: str) -> str:
    if "_" not in name or any(char.isupper() for char in name):
        return name
    head, *tail = name.split("_")
    return head + "".join(part[:1].upper() + part[1:] for part in tail)


_USER_KEYED_MAPS = {"tableFixtures", "tableMarkers", "urlAliases", "readySelectors"}

_IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_MODULE_RE = re.compile(r"^\.*[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$")


def _preserve_keys(value: Any) -> Any:
    """Keep dict keys verbatim (used for user-keyed maps such as tableFixtures)."""
    if isinstance(value, dict):
        return {key: _preserve_keys(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_preserve_keys(item) for item in value]
    return value


def _normalize_keys(value: Any) -> Any:
    if isinstance(value, dict):
        result: dict[str, Any] = {}
        for key, item in value.items():
            normalized = _snake_to_camel(key) if isinstance(key, str) else key
            if normalized in _USER_KEYED_MAPS:
                result[normalized] = _preserve_keys(item)
            else:
                result[normalized] = _normalize_keys(item)
        return result
    if isinstance(value, list):
        return [_normalize_keys(item) for item in value]
    return value


def define_config(config: dict[str, Any] | None = None, **kwargs: Any) -> dict[str, Any]:
    """Identity helper for `atf.config.py`: `config = define_config({...})`."""
    data = dict(config or {})
    data.update(kwargs)
    return _normalize_keys(data)


def resolve_paths(paths: dict[str, Any]) -> dict[str, Any]:
    """Fill in default artifact paths relative to `e2eDir`."""
    e2e = str(paths["e2eDir"])
    model = os.path.join(e2e, "model")
    result = dict(paths)
    result.setdefault("modelDir", os.path.join(model, "tables"))
    result.setdefault("modelJson", os.path.join(model, "model.json"))
    result.setdefault("baseline", os.path.join(model, "quality.baseline.json"))
    result.setdefault("testidAllowlist", os.path.join(model, "testid-allowlist.json"))
    result.setdefault("pageHelperDirs", [])
    result.setdefault("knownIssues", os.path.join(model, "known-issues.json"))
    result.setdefault("retired", os.path.join(model, "retired.json"))
    result.setdefault("deferred", os.path.join(model, "deferred.json"))
    result.setdefault("allureDir", os.path.join(e2e, "allure-results"))
    result.setdefault("manifestJson", os.path.join(model, "requirements.json"))
    result.setdefault("completenessJson", os.path.join(model, "completeness.json"))
    result.setdefault("completenessReport", os.path.join(model, "completeness.report.md"))
    result.setdefault("optimalJson", os.path.join(model, "optimal.json"))
    result.setdefault("optimalReport", os.path.join(model, "optimal.report.md"))
    result.setdefault("traceabilityJson", os.path.join(model, "traceability.json"))
    result.setdefault("resultsJson", os.path.join(model, "results.json"))
    return result


def _absolutize(paths: dict[str, Any], base: str) -> dict[str, Any]:
    def absolute(value: str | None) -> str | None:
        if value is None or os.path.isabs(value):
            return value
        return os.path.abspath(os.path.join(base, value))

    result = dict(paths)
    for key in (
        "root",
        "e2eDir",
        "requirementsDir",
        "requirementsIndex",
        "specsDir",
        "pagesDir",
    ):
        result[key] = absolute(result.get(key))
    result["testIdScanDirs"] = [
        os.path.abspath(os.path.join(base, directory)) for directory in paths.get("testIdScanDirs", [])
    ]
    result["pageHelperDirs"] = [
        os.path.abspath(os.path.join(base, directory)) for directory in paths.get("pageHelperDirs", [])
    ]
    for key in (
        "modelDir",
        "modelJson",
        "baseline",
        "testidAllowlist",
        "knownIssues",
        "retired",
        "deferred",
        "allureDir",
        "manifestJson",
        "completenessJson",
        "completenessReport",
        "optimalJson",
        "optimalReport",
        "traceabilityJson",
        "resultsJson",
    ):
        if result.get(key) is not None:
            result[key] = absolute(result[key])
    return result


def find_config_file(file: str | None = None, cwd: str | None = None) -> str | None:
    cwd = cwd or os.getcwd()
    if file:
        full = os.path.abspath(os.path.join(cwd, file))
        return full if os.path.exists(full) else None
    for name in CONFIG_NAMES:
        candidate = os.path.join(cwd, name)
        if os.path.exists(candidate):
            return candidate
    return None


class _CallableModelSource:
    kind = "text"

    def __init__(self, loader):
        self._loader = loader

    def load(self, *, requirements=None, catalog=None, deferred=None, generators=None):
        # Custom sources manage their own generators; accept and ignore the keyword.
        return self._loader(requirements=requirements, catalog=catalog, deferred=deferred)


def _load_python_config(path: str) -> Any:
    module_name = f"_atf_config_{abs(hash(path))}"
    spec = importlib.util.spec_from_file_location(module_name, path)
    if spec is None or spec.loader is None:
        raise ValueError(f"Cannot load Python config: {path}")
    module = importlib.util.module_from_spec(spec)
    directory = os.path.dirname(path)
    inserted = False
    if directory and directory not in sys.path:
        sys.path.insert(0, directory)
        inserted = True
    try:
        spec.loader.exec_module(module)
    finally:
        if inserted:
            try:
                sys.path.remove(directory)
            except ValueError:
                pass
    candidate = getattr(module, "config", None)
    if candidate is None:
        candidate = getattr(module, "default", None)
    if callable(candidate):
        candidate = candidate()
    return candidate


def _load_raw(path: str) -> Any:
    if path.endswith(".py"):
        return _load_python_config(path)
    if path.endswith(".json"):
        return json.loads(Path(path).read_text(encoding="utf-8"))
    if path.endswith(".toml"):
        try:
            import tomllib
        except ModuleNotFoundError as error:  # pragma: no cover - Python < 3.11
            raise ValueError("TOML config requires Python 3.11+ (tomllib)") from error
        with open(path, "rb") as stream:
            return tomllib.load(stream)
    raise ValueError(f"Unsupported config format: {path}")


def validate_config(config: dict[str, Any], source: str = "atf.config") -> None:
    def where(field: str) -> str:
        return f'{source}: field "{field}"'

    if not isinstance(config.get("projectName"), str) or not config["projectName"].strip():
        raise ValueError(f"{where('projectName')} must be a non-empty string")
    paths = config.get("paths")
    if not isinstance(paths, dict):
        raise ValueError(f"{where('paths')} must be an object")
    for key in ("root", "e2eDir", "requirementsDir", "requirementsIndex", "specsDir", "pagesDir"):
        if not isinstance(paths.get(key), str) or not paths.get(key):
            raise ValueError(f"{where(f'paths.{key}')} must be a non-empty string")
    if not isinstance(paths.get("testIdScanDirs"), list):
        raise ValueError(f"{where('paths.testIdScanDirs')} must be an array of directories")
    if "pageHelperDirs" in paths and (
        not isinstance(paths["pageHelperDirs"], list)
        or any(not isinstance(item, str) or not item for item in paths["pageHelperDirs"])
    ):
        raise ValueError(f"{where('paths.pageHelperDirs')} must be an array of directories")
    if not isinstance(config.get("roles"), list) or not config.get("roles"):
        raise ValueError(f"{where('roles')} must be a non-empty array")
    for role in config["roles"]:
        if not isinstance(role, dict) or not role.get("fixture"):
            raise ValueError(f"{where('roles')} entries must provide fixture")
    runtime_cfg = config.get("runtime")
    if runtime_cfg is not None:
        if not isinstance(runtime_cfg, dict):
            raise ValueError(f'{where("runtime")} must be an object')
        for key in ("buildFixture", "apiFixture"):
            if key not in runtime_cfg:
                continue
            value = runtime_cfg[key]
            if not isinstance(value, str) or not _IDENTIFIER_RE.match(value):
                raise ValueError(f'{where(f"runtime.{key}")} must be a fixture identifier')
        if "graphImport" in runtime_cfg:
            value = runtime_cfg["graphImport"]
            if not isinstance(value, str) or not _MODULE_RE.match(value):
                raise ValueError(f'{where("runtime.graphImport")} must be a module path')
        if "pytestMarker" in runtime_cfg:
            marker = runtime_cfg["pytestMarker"]
            entries = [marker] if isinstance(marker, str) else marker
            if not isinstance(entries, list) or not entries:
                raise ValueError(
                    f'{where("runtime.pytestMarker")} must be a pytest marker or an array of markers'
                )
            for entry in entries:
                if not isinstance(entry, str) or normalize_pytest_marker(entry) is None:
                    raise ValueError(
                        f'{where("runtime.pytestMarker")}: invalid pytest marker "{entry}"; '
                        'use a Python identifier such as "smoke" or "flow_marker"'
                    )
        if "tableMarkers" in runtime_cfg:
            table_markers = runtime_cfg["tableMarkers"]
            if not isinstance(table_markers, dict):
                raise ValueError(f'{where("runtime.tableMarkers")} must be an object')
            for table_id, markers in table_markers.items():
                if not isinstance(markers, list) or any(
                    not isinstance(marker, str) or normalize_pytest_marker(marker) is None
                    for marker in markers
                ):
                    raise ValueError(
                        f'{where(f"runtime.tableMarkers.{table_id}")} must be an array of valid pytest markers'
                    )
        if "assertions" in runtime_cfg:
            assertions = runtime_cfg["assertions"]
            if not isinstance(assertions, dict):
                raise ValueError(f'{where("runtime.assertions")} must be an object')
            for key in ("softAssert", "knownBug"):
                if key not in assertions:
                    continue
                entry = assertions[key]
                if (
                    not isinstance(entry, dict)
                    or not isinstance(entry.get("from"), str)
                    or not _MODULE_RE.match(entry["from"])
                    or not isinstance(entry.get("fn"), str)
                    or not _IDENTIFIER_RE.match(entry["fn"])
                ):
                    raise ValueError(
                        f'{where(f"runtime.assertions.{key}")} must provide a module path "from" and an identifier "fn"'
                    )
        if "graphNavigation" in runtime_cfg:
            nav = runtime_cfg["graphNavigation"]
            if nav is not False:
                if not isinstance(nav, dict):
                    raise ValueError(f'{where("runtime.graphNavigation")} must be an object or false')
                if "menuWaitMs" in nav:
                    wait_ms = nav["menuWaitMs"]
                    if not isinstance(wait_ms, int) or isinstance(wait_ms, bool) or wait_ms < 0:
                        raise ValueError(
                            f'{where("runtime.graphNavigation.menuWaitMs")} must be a non-negative integer'
                        )
                if "collapseButton" in nav:
                    collapse = nav["collapseButton"]
                    if not isinstance(collapse, str) or not collapse.strip():
                        raise ValueError(
                            f'{where("runtime.graphNavigation.collapseButton")} must be a non-empty string'
                        )
                if "urlAliases" in nav:
                    aliases = nav["urlAliases"]
                    if not isinstance(aliases, dict):
                        raise ValueError(f'{where("runtime.graphNavigation.urlAliases")} must be an object')
                    for node_id, patterns in aliases.items():
                        if isinstance(patterns, str):
                            patterns = [patterns]
                        if not isinstance(patterns, list) or any(
                            not isinstance(item, str) or not item for item in patterns
                        ):
                            raise ValueError(
                                f'{where(f"runtime.graphNavigation.urlAliases.{node_id}")} must be a string or array of strings'
                            )
                if "readySelectors" in nav:
                    selectors = nav["readySelectors"]
                    if not isinstance(selectors, dict) or any(
                        not isinstance(node_id, str)
                        or not node_id
                        or not isinstance(selector, str)
                        or not selector.strip()
                        for node_id, selector in selectors.items()
                    ):
                        raise ValueError(
                            f'{where("runtime.graphNavigation.readySelectors")} must map node ids to non-empty selectors'
                        )
                if "readyTimeout" in nav:
                    timeout = nav["readyTimeout"]
                    if (
                        not isinstance(timeout, (int, float))
                        or isinstance(timeout, bool)
                        or not math.isfinite(timeout)
                        or timeout <= 0
                    ):
                        raise ValueError(
                            f'{where("runtime.graphNavigation.readyTimeout")} must be a positive number'
                        )
    lint_cfg = config.get("lint")
    if lint_cfg is not None:
        if not isinstance(lint_cfg, dict):
            raise ValueError(f'{where("lint")} must be an object')
        code_cfg = lint_cfg.get("code")
        if code_cfg is not None:
            if not isinstance(code_cfg, dict):
                raise ValueError(f'{where("lint.code")} must be an object')
            allow = code_cfg.get("allow")
            if allow is not None and (
                not isinstance(allow, list) or any(not isinstance(item, str) or not item for item in allow)
            ):
                raise ValueError(f'{where("lint.code.allow")} must be an array of non-empty strings')
    graph_policy = config.get("graph")
    if graph_policy is not None:
        if not isinstance(graph_policy, dict):
            raise ValueError(f'{where("graph")} must be an object')
        menu_step = graph_policy.get("menuStep", graph_policy.get("menu_step"))
        if menu_step is not None:
            if (
                not isinstance(menu_step, dict)
                or not isinstance(menu_step.get("text"), str)
                or not menu_step["text"].strip()
                or not isinstance(menu_step.get("id"), str)
                or not menu_step["id"].strip()
            ):
                raise ValueError(f'{where("graph.menuStep")} must provide non-empty {{ text, id }}')
            if "{label}" not in menu_step["text"]:
                raise ValueError(f'{where("graph.menuStep.text")} must contain the {{label}} placeholder')
            if "{node}" not in menu_step["id"]:
                raise ValueError(f'{where("graph.menuStep.id")} must contain the {{node}} placeholder')
        for camel, snake in (("requireKindPairs", "require_kind_pairs"), ("allowStartTables", "allow_start_tables")):
            value = graph_policy.get(camel, graph_policy.get(snake))
            if value is not None and not isinstance(value, bool):
                raise ValueError(f"{where(f'graph.{camel}')} must be a boolean")
        max_links = graph_policy.get("maxLinks", graph_policy.get("max_links"))
        if max_links is not None and (
            not isinstance(max_links, int) or isinstance(max_links, bool) or max_links < 0
        ):
            raise ValueError(f'{where("graph.maxLinks")} must be a non-negative integer')
    utr_cfg = config.get("utr")
    if isinstance(utr_cfg, dict):
        ignore = utr_cfg.get("ignorePatterns", utr_cfg.get("ignore_patterns"))
        if ignore is not None:
            if not isinstance(ignore, list):
                raise ValueError(f'{where("utr.ignorePatterns")} must be an array of patterns')
            for index, raw in enumerate(ignore):
                if isinstance(raw, re.Pattern):
                    continue
                if not isinstance(raw, str) or not raw:
                    raise ValueError(
                        f'{where(f"utr.ignorePatterns[{index}]")} must be a non-empty regex string'
                    )
                try:
                    re.compile(raw)
                except re.error as error:
                    raise ValueError(f'{where(f"utr.ignorePatterns[{index}]")}: {error}') from error
    if isinstance(utr_cfg, dict):
        ruleset = utr_cfg.get("obligationRuleset", utr_cfg.get("obligation_ruleset"))
        if ruleset is not None and ruleset not in ("en", "ru", "ru-utr", "auto"):
            raise ValueError(f'{where("utr.obligationRuleset")} must be "en", "ru", "ru-utr" or "auto"')
    if isinstance(utr_cfg, dict):
        strict = utr_cfg.get("strictBranchCoverage", utr_cfg.get("strict_branch_coverage"))
        if strict is not None and not isinstance(strict, bool):
            raise ValueError(f'{where("utr.strictBranchCoverage")} must be true or false')
    if isinstance(utr_cfg, dict) and utr_cfg.get("lint") is not None:
        lint = utr_cfg["lint"]
        if not isinstance(lint, dict):
            raise ValueError(f'{where("utr.lint")} must be an object')
        ruleset = lint.get("ruleset")
        if ruleset is not None and ruleset not in ("ste100", "ru-utr"):
            raise ValueError(f'{where("utr.lint.ruleset")} must be "ste100" or "ru-utr"')
        rules = lint.get("rules")
        if rules is not None:
            if not isinstance(rules, list):
                raise ValueError(f'{where("utr.lint.rules")} must be an array')
            for index, rule in enumerate(rules):
                if (
                    not isinstance(rule, dict)
                    or not isinstance(rule.get("id"), str)
                    or not rule["id"].strip()
                    or not isinstance(rule.get("pattern"), str)
                    or not rule["pattern"]
                ):
                    raise ValueError(
                        f'{where(f"utr.lint.rules[{index}]")} must provide non-empty {{ id, pattern }}'
                    )
                if rule.get("severity") not in ("error", "warning"):
                    raise ValueError(
                        f'{where(f"utr.lint.rules[{index}].severity")} must be "error" or "warning"'
                    )
                try:
                    re.compile(rule["pattern"])
                except re.error as error:
                    raise ValueError(f'{where(f"utr.lint.rules[{index}].pattern")}: {error}') from error


def load_config(file: str | None = None, cwd: str | None = None) -> dict[str, Any]:
    full = find_config_file(file, cwd)
    if not full:
        hint = (
            f"file not found: {os.path.abspath(os.path.join(cwd or os.getcwd(), file))}"
            if file
            else (f"none of {', '.join(CONFIG_NAMES)} exists in {cwd or os.getcwd()}")
        )
        raise ValueError(f"Project configuration not found: {hint}. Create atf.config.py.")
    raw = _normalize_keys(_load_raw(full))
    if not isinstance(raw, dict):
        raise ValueError(f"Configuration {full} does not define a config object (config = {{...}}).")
    language = raw.get("language", "python")
    if language != "python":
        raise ValueError(
            f'This Python CLI supports language="python"; got "{language}". '
            "Use the Node CLI (npx atf) for TypeScript projects."
        )
    raw["language"] = "python"
    validate_config(raw, full)

    paths = resolve_paths(raw["paths"])
    raw["paths"] = _absolutize(paths, os.path.dirname(full))

    runtime = dict(raw.get("runtime") or {})
    runtime.setdefault("stepImport", "ai_autotest_framework.runtime")
    runtime.setdefault("dataImport", "ai_autotest_framework.runtime")
    runtime.setdefault("pageImport", "ai_autotest_framework.runtime")
    runtime.setdefault("pagesImport", "pages")
    runtime.setdefault("baseFixtures", ["page"])
    runtime.setdefault(
        "pageFixture", runtime.get("baseFixtures", ["page"])[0] if runtime.get("baseFixtures") else "page"
    )
    raw["runtime"] = runtime

    config_dir = os.path.dirname(full)
    configured_generators = raw.get("dataGenerators")
    generators = set(configured_generators) if configured_generators else None
    model_source = raw.get("modelSource")
    if model_source is None:
        model_source = create_text_model_source(raw["paths"]["modelDir"], generators=generators)
    elif isinstance(model_source, str):
        model_source = create_text_model_source(
            model_source if os.path.isabs(model_source) else os.path.abspath(os.path.join(config_dir, model_source)),
            generators=generators,
        )
    elif callable(model_source) and not hasattr(model_source, "load"):
        model_source = _CallableModelSource(model_source)
    if generators and hasattr(model_source, "generators") and getattr(model_source, "generators", None) is None:
        model_source.generators = generators
    directory = getattr(model_source, "directory", None)
    if isinstance(directory, str) and not os.path.isabs(directory):
        model_source.directory = os.path.abspath(os.path.join(config_dir, directory))
    if not hasattr(model_source, "load"):
        raise ValueError(f'{full}: field "modelSource" must provide load()')
    raw["modelSource"] = model_source

    app = dict(raw.get("app") or {})
    app.setdefault("extractRoutes", lambda: [])
    app.setdefault("extractTestIds", lambda: {})
    app.setdefault("scanUnitRequirementRefs", lambda: {})
    if isinstance(app.get("extractRoutes"), (list, tuple)):
        routes = list(app["extractRoutes"])
        app["extractRoutes"] = lambda routes=routes: list(routes)
    raw["app"] = app
    return raw


def get_path(config: dict[str, Any], key: str) -> Any:
    return config["paths"][key]


def get_utr(config: dict[str, Any]) -> Any:
    return config.get("utr")


def get_role_rules(config: dict[str, Any]) -> dict[str, Any]:
    return config.get("roleRules") or {}
