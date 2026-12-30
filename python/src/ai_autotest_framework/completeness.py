"""Requirement completeness validation (Levels 1-3)."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

from .app_source import normalize_route
from .baseline import check_ratchet, read_baseline, update_baseline
from .cli_options import parse_cli_options
from .coverage import read_model_json
from .graph import case_states, graph_page_id, model_graphs, route_keys_by_case
from .keys import key_of
from .model_view import read_page_text
from .page_ast import analyze_page_object, extract_used_test_ids, load_assertion_helpers, page_object_id
from .requirements import epic_of, read_deferred, read_epic_catalog, read_requirements
from .testid_gate import (
    MIN_REASON,
    evaluate_test_id_policy,
    read_test_id_policy,
    refresh_legacy,
    write_test_id_policy,
)
from .text import diff_line, same_text
from .utr_obligations import (
    evaluate_obligations,
)
from .utr_obligations import (
    extract_obligations as core_extract_obligations,
)


def extract_obligations(text: str, config: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    return core_extract_obligations(text, (config or {}).get("utr"))


def read_known_issues(path: str | None) -> dict[str, dict[str, str]]:
    if not path:
        return {"roleMismatches": {}, "screenMismatches": {}}
    file = Path(path)
    if not file.exists():
        return {"roleMismatches": {}, "screenMismatches": {}}
    data = json.loads(file.read_text(encoding="utf-8"))
    return {
        "roleMismatches": data.get("roleMismatches") or {},
        "screenMismatches": data.get("screenMismatches") or {},
    }


def analyze_completeness(
    *,
    requirements: dict[str, dict[str, Any]],
    model: dict[str, Any],
    pages: dict[str, dict[str, Any]],
    deferred: set[str],
    unit_refs: dict[str, list[dict[str, Any]]],
    app_routes: list[str],
    app_test_ids: dict[str, list[str]],
    used_test_ids: set[str],
    test_id_policy: dict[str, Any],
    known_issues: dict[str, dict[str, str]] | None = None,
    all_keyword: str = "all",
    non_ui_roles: list[str] | None = None,
    utr_config: Any = None,
) -> dict[str, Any]:
    known_issues = known_issues or {"roleMismatches": {}, "screenMismatches": {}}
    non_ui_roles = non_ui_roles or []
    tables_by_id = {table["id"]: table for table in model.get("tables", [])}
    all_role_keyword = all_keyword.strip().lower()
    non_ui_role_set = {role.strip().lower() for role in non_ui_roles}
    cases_by_req: dict[str, list[dict[str, Any]]] = {}
    for tc in model.get("tc", []):
        for code in tc.get("reqs", []):
            cases_by_req.setdefault(code, []).append(tc)

    # Route steps of a state graph run through the graph Page Object of the
    # table's graph (`table.graph`); multi-graph models keep one Page Object per role.
    route_keys = route_keys_by_case(model)
    graphs = model.get("graphs") or []
    fallback_graph_id = (model.get("graph") or {}).get("id") or (
        graphs[0].get("id") if len(graphs) == 1 else None
    )

    def graph_page_of(tc: dict[str, Any], route: dict[str, Any]) -> tuple[str | None, dict[str, Any] | None]:
        graph_id = (
            route.get("graph")
            or (tables_by_id.get(tc.get("table")) or {}).get("graph")
            or fallback_graph_id
        )
        if not graph_id:
            return None, None
        return graph_id, pages.get(graph_page_id({"id": graph_id}))

    def is_case_real_automated(tc: dict[str, Any]) -> dict[str, Any]:
        page = pages.get(tc.get("table", ""))
        if not page:
            return {"ok": False, "weak": []}
        ok = True
        weak: list[str] = []
        for step in tc.get("steps", []):
            action_key = key_of(step)
            if (page.get("actions", {}).get(action_key) or {}).get("status") != "implemented":
                ok = False
            for exp in step.get("expects", []):
                check_key = key_of(exp)
                info = page.get("checks", {}).get(check_key)
                if not info or info.get("status") == "stub":
                    ok = False
                elif info.get("status") == "weak":
                    ok = False
                    weak.append(f"{tc.get('table')}:{check_key}")
        route = route_keys.get(tc.get("id", ""))
        if route:
            graph_id, graph_page = graph_page_of(tc, route)
            if not graph_page:
                ok = False
            else:
                for key in route["actions"]:
                    if (graph_page.get("actions", {}).get(key) or {}).get("status") != "implemented":
                        ok = False
                for key in route["checks"]:
                    info = graph_page.get("checks", {}).get(key)
                    if not info or info.get("status") == "stub":
                        ok = False
                    elif info.get("status") == "weak":
                        ok = False
                        weak.append(f"{graph_id}:{key}")
        return {"ok": ok, "weak": weak}

    def stub_keys_of(tc: dict[str, Any]) -> list[str]:
        page = pages.get(tc.get("table", ""))

        def is_stub(key: str, checks: bool) -> bool:
            if not page:
                return True
            mapping = page.get("checks", {}) if checks else page.get("actions", {})
            info = mapping.get(key)
            return not info or info.get("status") == "stub"

        keys: list[str] = []
        for step in tc.get("steps", []):
            if is_stub(key_of(step), False):
                keys.append(f"action:{key_of(step)}")
            for exp in step.get("expects", []):
                if is_stub(key_of(exp), True):
                    keys.append(f"check:{key_of(exp)}")
        route = route_keys.get(tc.get("id", ""))
        if route:
            _, graph_page = graph_page_of(tc, route)
            for key in route["actions"]:
                info = (graph_page or {}).get("actions", {}).get(key)
                if not info or info.get("status") == "stub":
                    keys.append(f"action:{key}")
            for key in route["checks"]:
                info = (graph_page or {}).get("checks", {}).get(key)
                if not info or info.get("status") == "stub":
                    keys.append(f"check:{key}")
        return sorted(set(keys))

    rows: list[dict[str, Any]] = []
    hard_defects: list[str] = []

    for code, req in requirements.items():
        epic = epic_of(code)
        is_deferred_req = req.get("kind") == "UI" and epic in deferred
        cases = cases_by_req.get(code, [])
        refs = unit_refs.get(code, [])
        issues: list[str] = []

        weak_checks: set[str] = set()
        cases_without_expects: list[str] = []
        multi_req_cases: list[str] = []
        stub_cases: list[dict[str, Any]] = []
        automated_count = 0

        for tc in cases:
            res = is_case_real_automated(tc)
            if res["ok"]:
                automated_count += 1
            weak_checks.update(res["weak"])
            stubs = stub_keys_of(tc)
            if stubs:
                stub_cases.append({"tc": tc["id"], "keys": stubs})
            total_expects = sum(len(step.get("expects", [])) for step in tc.get("steps", []))
            if total_expects == 0:
                cases_without_expects.append(tc["id"])
            if len(tc.get("reqs", [])) > 1:
                multi_req_cases.append(tc["id"])

        automated_full = bool(cases) and automated_count == len(cases)
        automated_partial = automated_count > 0 and not automated_full

        case_roles = {role for tc in cases for role in tc.get("roles", [])}
        role_covered = True
        role_known = False
        role_issue = ""
        if req.get("kind") == "UI" and not is_deferred_req and cases:
            role = str(req.get("role") or "").strip().lower()
            if role == all_role_keyword:
                role_covered = len(case_roles) >= 2
                if not role_covered:
                    role_issue = (
                        f'role "{all_role_keyword}", but the cases cover only one role '
                        f"({', '.join(sorted(case_roles))})"
                    )
            elif role and role not in non_ui_role_set:
                role_covered = role in case_roles
                if not role_covered:
                    role_issue = f'role "{role}", but the cases cover only [{", ".join(sorted(case_roles))}]'
        if role_issue:
            role_known = bool((known_issues.get("roleMismatches") or {}).get(code))
            issues.append(f"[known] {role_issue}" if role_known else role_issue)
            if not role_known:
                hard_defects.append(f"{code}: {role_issue}")

        raw_screen = str(req.get("screen") or "")
        screen_groups: list[list[str]] = []
        for chain_part in re.split(r"\s*->\s*", raw_screen):
            tokens = [
                normalize_route(token)
                for token in re.split(r"[,\s]+", chain_part)
                if token
            ]
            tokens = [screen for screen in tokens if screen.startswith("/")]
            if tokens:
                screen_groups.append(tokens)
        req_screens = [screen for group in screen_groups for screen in group]
        screen_dynamic = any(":param" in screen or "{" in screen for screen in req_screens)
        screen_covered = True
        screen_known = False
        if req.get("kind") == "UI" and not is_deferred_req and cases and req_screens:
            case_urls: set[str] = set()
            for tc in cases:
                for state in case_states(model, tc.get("id", "")):
                    if state.get("url"):
                        case_urls.add(normalize_route(state["url"]))

            def screen_matches(screen: str, known_urls: set[str] = case_urls) -> bool:
                if ":param" in screen or "{" in screen:
                    parent = re.sub(r"(:\w+|\{[^}]+\}).*$", "", screen).rstrip("/")
                    if not parent or parent == "/":
                        return True
                    return any(url == parent or url.startswith(f"{parent}/") for url in known_urls)
                return screen in known_urls

            # Comma-separated screens in one group are alternatives (legacy);
            # a chain `A -> B` requires every screen on the generated route.
            missing: list[str] = []
            for group in screen_groups:
                if not any(screen_matches(screen) for screen in group):
                    missing.extend(group)
            screen_covered = not missing
            if not screen_covered:
                if any(":param" in screen or "{" in screen for screen in missing):
                    issue = (
                        f"dynamic screen {', '.join(missing)} is unreachable from the case state paths "
                        f"([{', '.join(sorted(case_urls))}])"
                    )
                else:
                    issue = (
                        f"screen {', '.join(missing)} does not occur in the case state paths "
                        f"([{', '.join(sorted(case_urls))}])"
                    )
                screen_known = bool((known_issues.get("screenMismatches") or {}).get(code))
                issues.append(f"[known] {issue}" if screen_known else issue)

        if weak_checks:
            weak_list = sorted(weak_checks)
            issues.append(f"weak checks without expect(): {', '.join(weak_list)}")
            hard_defects.append(f"{code}: weak checks without expect() ({', '.join(weak_list)})")
        if cases_without_expects:
            issues.append(f"cases without expectations (Expected Result): {', '.join(cases_without_expects)}")
            hard_defects.append(f"{code}: cases without Expected Result ({', '.join(cases_without_expects)})")
        if stub_cases:
            stub_message = f"{code}: Page Object stubs in cases: " + "; ".join(
                f"{s['tc']} ({', '.join(s['keys'])})" for s in stub_cases
            )
            issues.append(stub_message)
            hard_defects.append(stub_message)
        if req.get("kind") == "UI" and not is_deferred_req and not cases:
            issues.append("no case in the model")
            hard_defects.append(f"{code}: UI requirement without a case in the model")
        if req.get("kind") != "UI" and not refs:
            issues.append("reference requirement without // req: in unit tests")

        for tc in cases:
            expects = [exp for step in tc.get("steps", []) for exp in step.get("expects", [])]
            has_scoped = any(isinstance(exp.get("reqs"), list) and exp.get("reqs") for exp in expects)
            if has_scoped and not any(isinstance(exp.get("reqs"), list) and code in exp["reqs"] for exp in expects):
                issues.append(f"case {tc['id']}: the requirement is not bound to any Expected Result (req:)")

        obligations = evaluate_obligations(
            core_extract_obligations(req.get("text") or "", utr_config),
            cases,
            code,
            utr_config,
        )
        depth_total = len(obligations)
        depth_covered = sum(1 for obligation in obligations if obligation.get("covered"))

        rows.append(
            {
                "code": code,
                "epic": epic,
                "kind": req.get("kind"),
                "role": req.get("role"),
                "screen": req.get("screen"),
                "deferred": is_deferred_req,
                "casesCount": len(cases),
                "automatedFull": automated_full,
                "automatedPartial": automated_partial,
                "weakChecks": sorted(weak_checks),
                "casesWithoutExpects": cases_without_expects,
                "roleCovered": role_covered,
                "screenCovered": screen_covered,
                "roleKnown": role_known,
                "screenKnown": screen_known,
                "screenDynamic": screen_dynamic,
                "multiReqCases": multi_req_cases,
                "stubCases": stub_cases,
                "unitRefs": refs,
                "obligations": obligations,
                "depthCovered": depth_covered,
                "depthTotal": depth_total,
                "issues": issues,
            }
        )

    req_routes_set: set[str] = set()
    for req in requirements.values():
        for token in re.split(r"[,\s]+", str(req.get("screen") or "")):
            if not token:
                continue
            norm = normalize_route(token)
            if norm.startswith("/"):
                req_routes_set.add(norm)
    model_routes_set: set[str] = set()
    for table in model.get("tables", []):
        for state in table.get("states") or []:
            if state.get("url"):
                model_routes_set.add(normalize_route(state["url"]))
        for screen in table.get("screens") or []:
            model_routes_set.add(normalize_route(str(screen)))
    for item in model.get("tc", []):
        for screen in item.get("screens") or []:
            model_routes_set.add(normalize_route(str(screen)))
    # Graph nodes without tables (start, intermediate) and every node a case
    # traverses are model states too.
    for graph in model_graphs(model):
        for node in graph.get("nodes") or []:
            if node.get("url"):
                model_routes_set.add(normalize_route(node["url"]))
    for execution in model.get("executions") or []:
        for state in execution.get("states") or []:
            if state.get("url"):
                model_routes_set.add(normalize_route(state["url"]))
    routes_without_requirements = [route for route in app_routes if normalize_route(route) not in req_routes_set]
    routes_without_model = [route for route in app_routes if normalize_route(route) not in model_routes_set]

    unused_test_ids = sorted(
        ({"id": test_id, "files": files} for test_id, files in app_test_ids.items() if test_id not in used_test_ids),
        key=lambda item: item["id"],
    )
    test_id_gate = evaluate_test_id_policy(
        app_test_ids=app_test_ids,
        used_ids=used_test_ids,
        policy=test_id_policy,
    )

    ui_active = [row for row in rows if row["kind"] == "UI" and not row["deferred"]]
    ref_rows = [row for row in rows if row["kind"] != "UI"]
    obligations_total = sum(row["depthTotal"] for row in ui_active)
    obligations_covered = sum(row["depthCovered"] for row in ui_active)

    overloaded_cases: list[dict[str, Any]] = []
    for tc in model.get("tc", []):
        reqs = tc.get("reqs", [])
        expects = [exp for step in tc.get("steps", []) for exp in step.get("expects", [])]
        if len(reqs) <= len(expects):
            continue
        covered_by_expects = {code for exp in expects for code in (exp.get("reqs") or [])}
        if not all(code in covered_by_expects for code in reqs):
            overloaded_cases.append({"id": tc["id"], "reqs": len(reqs), "expects": len(expects)})
    overloaded_cases.sort(key=lambda item: (-(item["reqs"] - item["expects"]), item["id"]))

    summary = {
        "totalRequirements": len(rows),
        "uiActive": len(ui_active),
        "uiDeferred": sum(1 for row in rows if row["deferred"]),
        "automatedFull": sum(1 for row in ui_active if row["automatedFull"]),
        "automatedPartial": sum(1 for row in ui_active if row["automatedPartial"]),
        "roleMismatches": sum(1 for row in ui_active if not row["roleCovered"] and not row["roleKnown"]),
        "knownRoleMismatches": sum(1 for row in ui_active if row["roleKnown"]),
        "screenMismatches": sum(1 for row in ui_active if not row["screenCovered"] and not row["screenKnown"]),
        "knownScreenMismatches": sum(1 for row in ui_active if row["screenKnown"]),
        "dynamicScreens": sum(1 for row in ui_active if row["screenDynamic"]),
        "weakChecksCount": sum(len(row["weakChecks"]) for row in rows),
        "casesWithoutExpects": sum(len(row["casesWithoutExpects"]) for row in rows),
        "overloadedCasesCount": len(overloaded_cases),
        "overloadedCases": overloaded_cases,
        "stubCasesCount": sum(len(row["stubCases"]) for row in rows),
        "requirementsWithStubs": sum(1 for row in rows if row["stubCases"]),
        "referenceTotal": len(ref_rows),
        "referenceCoveredByUnit": sum(1 for row in ref_rows if row["unitRefs"]),
        "obligationsTotal": obligations_total,
        "obligationsCovered": obligations_covered,
        "appRoutesTotal": len(app_routes),
        "routesWithoutRequirements": routes_without_requirements,
        "routesWithoutModel": routes_without_model,
        "appTestIdsTotal": len(app_test_ids),
        "usedTestIdsCount": len(app_test_ids) - len(unused_test_ids),
        "unusedTestIds": unused_test_ids,
        "testIdGate": test_id_gate,
        "hardDefects": hard_defects,
    }
    return {"summary": summary, "rows": rows}


def _pct(part: int, whole: int) -> int:
    return round(part * 100 / whole) if whole else 100


def format_summary(report: dict[str, Any], project_name: str = "project") -> str:
    s = report["summary"]
    lines = [
        f"=== Requirement completeness: {project_name} ===",
        f"Level 1 (contract, active UI: {s['uiActive']}, deferred: {s['uiDeferred']}):",
        f"  Fully automated (every):             {s['automatedFull']}/{s['uiActive']} "
        f"({_pct(s['automatedFull'], s['uiActive'])}%), partial: {s['automatedPartial']}",
        f"  Weak check() without expect():       {s['weakChecksCount']}",
        f"  Cases without Expected Result:       {s['casesWithoutExpects']}",
        f"  Overloaded cases (reqs>expects):     {s['overloadedCasesCount']}",
        f"  Cases with NotImplemented stubs:     {s['stubCasesCount']} (requirements: {s['requirementsWithStubs']})",
        f"  Requirement role mismatches:         {s['roleMismatches']} (known: {s['knownRoleMismatches']})",
        f"  Requirement screen mismatches:       {s['screenMismatches']} "
        f"(known: {s['knownScreenMismatches']}, dynamic: {s['dynamicScreens']})",
        f"  Reference requirements with // req:  {s['referenceCoveredByUnit']}/{s['referenceTotal']} "
        f"({_pct(s['referenceCoveredByUnit'], s['referenceTotal'])}%)",
        "Level 2 (obligations from UTR text):",
        f"  Covered conditions (negative/boundary/branches): {s['obligationsCovered']}/{s['obligationsTotal']} "
        f"({_pct(s['obligationsCovered'], s['obligationsTotal'])}%)",
        "Level 3 (reverse code coverage):",
        f"  Application routes in requirements:  "
        f"{s['appRoutesTotal'] - len(s['routesWithoutRequirements'])}/{s['appRoutesTotal']}",
        f"  Application routes in the model:     "
        f"{s['appRoutesTotal'] - len(s['routesWithoutModel'])}/{s['appRoutesTotal']}",
        f"  data-testid used in tests:           {s['usedTestIdsCount']}/{s['appTestIdsTotal']} "
        f"({_pct(s['usedTestIdsCount'], s['appTestIdsTotal'])}%), "
        f"new without test: {len(s['testIdGate']['newUnused'])}",
    ]
    gate = s["testIdGate"]
    if gate["staleLegacy"] or gate["staleAllowed"]:
        lines.append(
            f"  Stale testid gate entries:           legacy {len(gate['staleLegacy'])}, "
            f"allowed {len(gate['staleAllowed'])} (refresh with --write-testid-baseline)"
        )
    if not gate["ok"]:
        lines.append(
            f"data-testid gate: {len(gate['newUnused'])} new addresses without a test and "
            f"{len(gate['invalidAllowed'])} explanations shorter than {MIN_REASON} characters."
        )
        for item in gate["newUnused"][:10]:
            lines.append(f"  - {item['id']} ({', '.join(item['files'])})")
        for test_id in gate["invalidAllowed"][:10]:
            lines.append(f"  - {test_id}: explanation is too short")
    if s["hardDefects"]:
        lines.append(f"Hard Level 1 defects: {len(s['hardDefects'])}")
        for defect in s["hardDefects"][:15]:
            lines.append(f"  - {defect}")
    return "\n".join(lines)


def test_id_gate_problems(gate: dict[str, Any]) -> list[str]:
    problems: list[str] = []
    for item in gate["newUnused"]:
        problems.append(
            f'data-testid "{item["id"]}" is not used in tests and has no explanation ({", ".join(item["files"])})'
        )
    for test_id in gate["invalidAllowed"]:
        problems.append(f'data-testid "{test_id}": the allowed explanation is shorter than {MIN_REASON} characters')
    return problems


def format_markdown_report(report: dict[str, Any], project_name: str = "project") -> str:
    s = report["summary"]
    lines = [
        f"# Requirement completeness report: {project_name}",
        "",
        "Generated by `atf completeness --report`.",
        "",
        "## Summary",
        "",
        "| Metric | Value |",
        "|---|---|",
        f"| Active UI requirements | {s['uiActive']} (deferred: {s['uiDeferred']}) |",
        f"| Fully automated (all cases + real expect) | {s['automatedFull']} / {s['uiActive']} "
        f"({_pct(s['automatedFull'], s['uiActive'])}%) |",
        f"| Partially automated | {s['automatedPartial']} |",
        f"| Weak `check()` without `expect()` | {s['weakChecksCount']} |",
        f"| Cases without `Expected Result` | {s['casesWithoutExpects']} |",
        f"| Overloaded cases (`reqs > expects`) | {s['overloadedCasesCount']} |",
        f"| Cases with `NotImplemented` stubs (no Page function) | {s['stubCasesCount']} "
        f"(requirements: {s['requirementsWithStubs']}) |",
        f"| Requirement role mismatches | {s['roleMismatches']} (known: {s['knownRoleMismatches']}) |",
        f"| Requirement screen mismatches | {s['screenMismatches']} (known: {s['knownScreenMismatches']}) |",
        f"| Dynamic screens (target created by a model step) | {s['dynamicScreens']} |",
        f"| Reference requirements with `// req:` in unit tests | {s['referenceCoveredByUnit']} / "
        f"{s['referenceTotal']} ({_pct(s['referenceCoveredByUnit'], s['referenceTotal'])}%) |",
        f"| UTR obligations (negative/boundary/branches) | {s['obligationsCovered']} / "
        f"{s['obligationsTotal']} ({_pct(s['obligationsCovered'], s['obligationsTotal'])}%) |",
        f"| Application routes in requirements / model | "
        f"{s['appRoutesTotal'] - len(s['routesWithoutRequirements'])} / "
        f"{s['appRoutesTotal'] - len(s['routesWithoutModel'])} of {s['appRoutesTotal']} |",
        f"| `data-testid` used in tests | {s['usedTestIdsCount']} / {s['appTestIdsTotal']} "
        f"({_pct(s['usedTestIdsCount'], s['appTestIdsTotal'])}%) |",
        "",
    ]

    role_gaps = [row for row in report["rows"] if not row["roleCovered"] and not row["roleKnown"]]
    if role_gaps:
        lines.extend(["## Role mismatches (Level 1)", ""])
        for row in role_gaps:
            lines.append(
                f"- `{row['code']}` ({row['role']}): {'; '.join(issue for issue in row['issues'] if 'role' in issue)}"
            )
        lines.append("")

    known_role = [row for row in report["rows"] if row["roleKnown"]]
    if known_role:
        lines.extend(["## Known role mismatches (allowlist `known-issues.json`)", ""])
        for row in known_role:
            lines.append(
                f"- `{row['code']}` ({row['role']}): {'; '.join(issue for issue in row['issues'] if 'role' in issue)}"
            )
        lines.append("")

    screen_gaps = [row for row in report["rows"] if not row["screenCovered"] and not row["screenKnown"]]
    if screen_gaps:
        lines.extend(["## Screen mismatches (Level 1)", ""])
        for row in screen_gaps:
            lines.append(
                f"- `{row['code']}` ({row['screen']}): "
                f"{'; '.join(issue for issue in row['issues'] if 'screen' in issue)}"
            )
        lines.append("")

    known_screen = [row for row in report["rows"] if row["screenKnown"]]
    if known_screen:
        lines.extend(["## Known screen mismatches (allowlist `known-issues.json`)", ""])
        for row in known_screen:
            lines.append(
                f"- `{row['code']}` ({row['screen']}): "
                f"{'; '.join(issue for issue in row['issues'] if 'screen' in issue)}"
            )
        lines.append("")

    if s["dynamicScreens"]:
        lines.extend(
            [
                "## Dynamic screens (Level 1)",
                "",
                f"The target is created by a model step, so by contract it is absent from the state paths: "
                f"{s['dynamicScreens']} requirements.",
                "",
            ]
        )

    if s["overloadedCases"]:
        lines.extend(
            [
                "## Overloaded cases (`reqs > expects`)",
                "",
                "A case carries more requirements than expectations (risk of attached requirements). "
                "Split the case or bind each requirement to a specific `Expected Result` with a `req:` note.",
                "",
            ]
        )
        for item in s["overloadedCases"]:
            lines.append(f"- `{item['id']}`: {item['reqs']} requirements for {item['expects']} expectations")
        lines.append("")

    stub_rows = [row for row in report["rows"] if row["stubCases"]]
    if stub_rows:
        lines.extend(
            [
                "## NotImplemented stubs (Level 1)",
                "",
                "A step or expectation of the case has no implemented Page function.",
                "",
            ]
        )
        for row in stub_rows:
            stubs = ", ".join(f"`{stub['tc']}` ({len(stub['keys'])})" for stub in row["stubCases"])
            lines.append(f"- `{row['code']}`: {stubs}")
        lines.append("")

    uncovered_obligations = [
        row
        for row in report["rows"]
        if row["kind"] == "UI" and not row["deferred"] and row["depthCovered"] < row["depthTotal"]
    ]
    if uncovered_obligations:
        lines.extend(["## Uncovered UTR obligations (Level 2)", ""])
        for row in uncovered_obligations:
            missing = [
                f'{obligation["kind"]}: "{obligation["cue"]}"'
                for obligation in row["obligations"]
                if not obligation.get("covered")
            ]
            lines.append(f"- `{row['code']}` ({row['depthCovered']}/{row['depthTotal']}): {', '.join(missing)}")
        lines.append("")

    req_routes = ", ".join(f"`{route}`" for route in s["routesWithoutRequirements"]) or "none"
    model_routes = ", ".join(f"`{route}`" for route in s["routesWithoutModel"]) or "none"
    unused_ids = ", ".join(f"`{item['id']}`" for item in s["unusedTestIds"]) or "none"
    new_unused = (
        ", ".join(f"`{item['id']}` ({', '.join(item['files'])})" for item in s["testIdGate"]["newUnused"]) or "none"
    )
    lines.extend(
        [
            "## Reverse code coverage (Level 3)",
            "",
            f"- Application routes without requirements ({len(s['routesWithoutRequirements'])}): {req_routes}",
            f"- Application routes without model states ({len(s['routesWithoutModel'])}): {model_routes}",
            f"- Unused `data-testid` ({len(s['unusedTestIds'])}): {unused_ids}",
            "",
            "### `data-testid` gate",
            "",
            f"- Legacy (debt before the gate): {s['testIdGate']['legacyCount']}; "
            f"deliberate exceptions: {s['testIdGate']['allowedCount']}.",
            f"- New addresses without a test: {new_unused}",
        ]
    )
    if s["testIdGate"]["invalidAllowed"]:
        invalid = ", ".join(f"`{test_id}`" for test_id in s["testIdGate"]["invalidAllowed"])
        lines.append(f"- Explanations that are too short: {invalid}")
    if s["testIdGate"]["staleLegacy"] or s["testIdGate"]["staleAllowed"]:
        lines.append(
            f"- Stale entries: legacy {len(s['testIdGate']['staleLegacy'])}, "
            f"allowed {len(s['testIdGate']['staleAllowed'])}. "
            "Remove them with `atf completeness --write-testid-baseline`."
        )
    lines.append("")
    return "\n".join(lines) + "\n"


def collect_completeness(config: dict[str, Any], *, include_internal: bool = False) -> dict[str, Any]:
    paths = config["paths"]
    catalog = read_epic_catalog(paths["requirementsIndex"])
    requirements = read_requirements(paths["requirementsDir"], catalog)
    model = read_model_json(paths["modelJson"])
    if not model:
        raise ValueError(f"Missing {paths['modelJson']}: run `atf parse` first.")
    deferred = read_deferred(paths["deferred"])
    assertion_helpers = load_assertion_helpers(paths.get("pageHelperDirs") or [])
    tables_by_id = {table["id"]: table for table in model.get("tables", [])}
    pages: dict[str, Any] = {}
    for table in model.get("tables", []):
        page_id = page_object_id(table["id"], tables_by_id)
        if page_id not in pages:
            pages[page_id] = analyze_page_object(
                read_page_text(paths["pagesDir"], page_id), assertion_helpers
            )
        pages[table["id"]] = pages[page_id]
    for graph in model_graphs(model):
        graph_stem = graph_page_id(graph)
        pages[graph_stem] = analyze_page_object(read_page_text(paths["pagesDir"], graph_stem), assertion_helpers)
    app = config.get("app") or {}
    unit_refs = app.get("scanUnitRequirementRefs", lambda: {})() if callable(app.get("scanUnitRequirementRefs")) else {}
    app_routes = app.get("extractRoutes", lambda: [])() if callable(app.get("extractRoutes")) else []
    app_test_ids = app.get("extractTestIds", lambda: {})() if callable(app.get("extractTestIds")) else {}
    used_test_ids = extract_used_test_ids(paths["testIdScanDirs"])
    test_id_policy = read_test_id_policy(paths["testidAllowlist"])
    role_rules = config.get("roleRules") or {}
    return analyze_completeness(
        requirements=requirements,
        model=model,
        pages=pages,
        deferred=deferred,
        unit_refs=unit_refs,
        app_routes=app_routes,
        app_test_ids=app_test_ids,
        used_test_ids=used_test_ids,
        test_id_policy=test_id_policy,
        known_issues=read_known_issues(paths["knownIssues"]),
        all_keyword=role_rules.get("allKeyword", "all"),
        non_ui_roles=role_rules.get("nonUiRoles", []),
        utr_config=config.get("utr"),
    )


def build_completeness_manifest(report: dict[str, Any]) -> dict[str, Any]:
    requirements: dict[str, Any] = {}
    for row in sorted(report["rows"], key=lambda item: item["code"]):
        requirements[row["code"]] = {
            "code": row["code"],
            "automatedFull": row["automatedFull"],
            "automatedPartial": row["automatedPartial"],
            "roleCovered": row["roleCovered"],
            "screenCovered": row["screenCovered"],
            "roleKnown": row["roleKnown"],
            "screenKnown": row["screenKnown"],
            "screenDynamic": row["screenDynamic"],
            "depthCovered": row["depthCovered"],
            "depthTotal": row["depthTotal"],
            "stubCases": row["stubCases"],
            "unitRefsCount": len(row["unitRefs"]),
            "issues": row["issues"],
        }
    summary = dict(report["summary"])
    summary["unusedTestIds"] = [item["id"] for item in summary.pop("unusedTestIds")]
    return {"version": 1, "summary": summary, "requirements": requirements}


def render_completeness_manifest(report: dict[str, Any]) -> str:
    return json.dumps(build_completeness_manifest(report), ensure_ascii=False, indent=2) + "\n"


def completeness_command(config: dict[str, Any], argv: list[str]) -> int:
    options = parse_cli_options(argv)
    paths = config["paths"]
    report = collect_completeness(config)
    project_name = config["projectName"]

    baseline_flag = options.get("baseline")
    write_baseline_flag = options.get("write-baseline")
    default_baseline = paths["baseline"]
    if write_baseline_flag is not None:
        path = os.path.abspath(write_baseline_flag if isinstance(write_baseline_flag, str) else default_baseline)
        update_baseline(
            path,
            "completeness",
            {
                "automatedFull": report["summary"]["automatedFull"],
                "weakChecks": report["summary"]["weakChecksCount"],
                "casesWithoutExpects": report["summary"]["casesWithoutExpects"],
                "obligationsUncovered": report["summary"]["obligationsTotal"] - report["summary"]["obligationsCovered"],
            },
        )
        print(f"Completeness baseline written: {path}")
    if baseline_flag is not None:
        path = os.path.abspath(baseline_flag if isinstance(baseline_flag, str) else default_baseline)
        baseline = read_baseline(path)
        if not baseline or not baseline.get("completeness"):
            print(f"No completeness baseline: {path}", file=os.sys.stderr)
            return 2
        result = check_ratchet(
            label="Fully automated",
            current=report["summary"]["automatedFull"],
            baseline=baseline["completeness"]["automatedFull"],
        )
        if result.get("problem"):
            print(result["problem"], file=os.sys.stderr)
            return 1
        if result.get("improved"):
            print(result["improved"])
        if baseline["completeness"].get("obligationsUncovered") is not None:
            gaps = check_ratchet(
                label="Uncovered UTR obligations",
                current=report["summary"]["obligationsTotal"] - report["summary"]["obligationsCovered"],
                baseline=baseline["completeness"]["obligationsUncovered"],
                direction="down",
            )
            if gaps.get("problem"):
                print(gaps["problem"], file=os.sys.stderr)
                return 1
            if gaps.get("improved"):
                print(gaps["improved"])

    write_opt = options.get("write")
    check_opt = options.get("check") is True

    testid_baseline_flag = options.get("write-testid-baseline")
    if testid_baseline_flag is not None:
        path = os.path.abspath(
            testid_baseline_flag if isinstance(testid_baseline_flag, str) else paths["testidAllowlist"]
        )
        file_exists = Path(path).exists()
        policy = read_test_id_policy(path)
        refreshed = refresh_legacy(
            current_unused=[item["id"] for item in report["summary"]["unusedTestIds"]],
            policy=policy,
            file_exists=file_exists,
        )
        if refreshed["added"]:
            print("New unused data-testid values are not added to legacy automatically:", file=os.sys.stderr)
            for test_id in refreshed["added"]:
                print(f"  - {test_id}", file=os.sys.stderr)
            print(
                f"Write a test or add an explanation to allowed in {paths['testidAllowlist']}.",
                file=os.sys.stderr,
            )
            return 1
        write_test_id_policy(path, refreshed["policy"])
        print(
            f"data-testid gate: legacy {len(refreshed['policy']['legacy'])}, "
            f"allowed {len(refreshed['policy']['allowed'])} → {path}"
        )
        return 0

    if write_opt or check_opt:
        out_path = os.path.abspath(write_opt if isinstance(write_opt, str) else paths["completenessJson"])
        text = render_completeness_manifest(report)
        if check_opt:
            actual = Path(out_path).read_text(encoding="utf-8") if Path(out_path).exists() else None
            if not same_text(actual, text):
                print(
                    f"Completeness projection is stale: {out_path}. Run `atf completeness --write`.",
                    file=os.sys.stderr,
                )
                line = diff_line(actual, text)
                if line:
                    print(f"  {line}", file=os.sys.stderr)
                return 1
            print(f"Completeness projection is up to date: {out_path}")
            if options.get("strict") is True:
                testid_problems = test_id_gate_problems(report["summary"]["testIdGate"])
                if testid_problems:
                    print(
                        f"Strict check failed: data-testid gate, {len(testid_problems)} defects.",
                        file=os.sys.stderr,
                    )
                    for problem in testid_problems[:20]:
                        print(f"  - {problem}", file=os.sys.stderr)
                    return 1
                if report["summary"]["hardDefects"]:
                    print(
                        f"Strict check failed: {len(report['summary']['hardDefects'])} hard Level 1 defects.",
                        file=os.sys.stderr,
                    )
                    return 1
            return 0
        Path(out_path).parent.mkdir(parents=True, exist_ok=True)
        Path(out_path).write_text(text, encoding="utf-8", newline="\n")
        print(f"Completeness projection written: {out_path}")

    report_opt = options.get("report")
    if report_opt:
        out_path = os.path.abspath(report_opt if isinstance(report_opt, str) else paths["completenessReport"])
        Path(out_path).parent.mkdir(parents=True, exist_ok=True)
        Path(out_path).write_text(format_markdown_report(report, project_name), encoding="utf-8", newline="\n")
        print(f"Completeness report written: {out_path}")

    req_filter = options.get("req")
    if isinstance(req_filter, str):
        wanted = {code.strip() for code in req_filter.split(",")}
        filtered = [row for row in report["rows"] if row["code"] in wanted]
        if options.get("json") is True:
            print(json.dumps(filtered, ensure_ascii=False, indent=2))
        else:
            for row in filtered:
                print(f"{row['code']} [{row['kind']}, role={row['role']}, screen={row['screen']}]")
                automation = "full" if row["automatedFull"] else ("partial" if row["automatedPartial"] else "none")
                print(
                    f"  cases: {row['casesCount']}, automation: {automation}, "
                    f"obligations: {row['depthCovered']}/{row['depthTotal']}"
                )
                if row["unitRefs"]:
                    refs = ", ".join(f"{ref['file']}:{ref['line']}" for ref in row["unitRefs"])
                    print(f"  unit tests: {refs}")
                for obligation in row["obligations"]:
                    mark = "ok" if obligation.get("covered") else "gap"
                    print(f'  [{mark}] {obligation["kind"]}: "{obligation["cue"]}"')
                for issue in row["issues"]:
                    print(f"  ! {issue}")
        return 0

    if options.get("json") is True:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(format_summary(report, project_name))

    if options.get("strict") is True:
        testid_problems = test_id_gate_problems(report["summary"]["testIdGate"])
        if testid_problems:
            print(
                f"Strict check failed: data-testid gate, {len(testid_problems)} defects.",
                file=os.sys.stderr,
            )
            for problem in testid_problems[:20]:
                print(f"  - {problem}", file=os.sys.stderr)
            return 1
        if report["summary"]["hardDefects"]:
            print(
                f"Strict check failed: {len(report['summary']['hardDefects'])} hard Level 1 defects.",
                file=os.sys.stderr,
            )
            return 1
    return 0
