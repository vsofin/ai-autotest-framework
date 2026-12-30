"""Single in-memory static verification pipeline (`atf check`)."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .app_source import normalize_route
from .baseline import check_ratchet, read_baseline
from .codegen import verify_generated_files
from .config import model_options
from .graph import case_states, graph_page_id, model_graphs, route_keys_by_case
from .keys import key_of
from .model_view import load_model_source, read_page_text
from .page_ast import (
    analyze_page_object,
    duplicate_page_keys,
    extract_used_test_ids,
    load_assertion_helpers,
    page_object_id,
)
from .requirements import (
    check_retired_codes,
    epic_of,
    read_deferred,
    read_epic_catalog,
    read_requirements,
    read_retired,
)
from .testid_gate import evaluate_test_id_policy, read_test_id_policy
from .utr_obligations import (
    cases_corpus_for_req,
    evaluate_obligations,
    extract_obligations,
    obligation_element_key,
    obligation_signal,
)

SERVICE_TAGS = {"system", "integration"}


def analyze_core_optimal(
    *,
    requirements: dict[str, dict[str, Any]],
    model: dict[str, Any],
    deferred: set[str],
    utr_config: Any = None,
    event_by_action: dict[str, str] | None = None,
) -> dict[str, Any]:
    cases = sorted(model.get("tc", []), key=lambda item: item["id"])
    info: dict[str, dict[str, Any]] = {}
    for item in cases:
        elements: set[str] = set()
        service = any(tag in SERVICE_TAGS for tag in item.get("tags", []))
        active: list[str] = []
        roles = [str(role).strip().lower() for role in item.get("roles", []) if str(role).strip()]
        for code in item.get("reqs", []):
            req = requirements.get(code)
            if not req or req.get("kind") != "UI" or epic_of(code) in deferred:
                continue
            active.append(code)
            elements.add(f"req:{code}")
            for role in roles:
                elements.add(f"role:{code}:{role}")
        for code in active:
            corpus = cases_corpus_for_req([item], code)
            obligations = extract_obligations(requirements.get(code, {}).get("text", ""), utr_config)
            for obligation in obligations:
                if obligation_signal(obligation, corpus, utr_config):
                    elements.add(obligation_element_key(code, obligation, obligations))
        if event_by_action:
            for step in item.get("steps", []):
                event = event_by_action.get(key_of(step))
                if event:
                    elements.add(f"event:{event}")
        info[item["id"]] = {"elements": elements, "active": active, "service": service}

    coverers: dict[str, set[str]] = {}
    for case_id, entry in info.items():
        for element in entry["elements"]:
            coverers.setdefault(element, set()).add(case_id)

    def participating(case_id: str) -> bool:
        entry = info[case_id]
        return not entry["service"] and bool(entry["elements"])

    with_cases = {code for case in cases for code in info[case["id"]]["active"]}
    gaps: list[dict[str, str]] = []
    for code in sorted(with_cases):
        obligations = extract_obligations(requirements.get(code, {}).get("text", ""), utr_config)
        for obligation in obligations:
            element = obligation_element_key(code, obligation, obligations)
            if element not in coverers:
                gaps.append({"element": element, "cue": obligation["cue"]})

    selected: set[str] = set()
    for ids in coverers.values():
        active_ids = [case_id for case_id in ids if participating(case_id)]
        if len(active_ids) == 1:
            selected.add(active_ids[0])
    essential = set(selected)

    closed: set[str] = set()

    def close_by(case_id: str) -> None:
        closed.update(info[case_id]["elements"])

    for case_id in essential:
        close_by(case_id)
    pending = sorted(element for element in coverers if element not in closed)
    while pending:
        best: str | None = None
        best_gain = 0
        for case_id, entry in info.items():
            if not participating(case_id) or case_id in selected:
                continue
            gain = sum(1 for element in entry["elements"] if element in pending)
            if gain > best_gain or (gain == best_gain and best is not None and gain > 0 and case_id < best):
                best = case_id
                best_gain = gain
        if not best:
            break
        selected.add(best)
        close_by(best)
        pending = [element for element in pending if element not in info[best]["elements"]]

    redundant = [case["id"] for case in cases if participating(case["id"]) and case["id"] not in selected]
    service_count = sum(1 for case in cases if not participating(case["id"]))
    return {
        "cases": len(cases),
        "elements": len(coverers),
        "essential": len(essential),
        "selected": len(selected) - len(essential),
        "redundant": redundant,
        "service": service_count,
        "gaps": gaps,
    }


def _read_known(path: str | None) -> dict[str, Any]:
    if not path:
        return {}
    file = Path(path)
    if not file.exists():
        return {}
    return json.loads(file.read_text(encoding="utf-8"))


def run_core_check(config: dict[str, Any], *, verify_code: bool = True) -> dict[str, Any]:
    paths = config["paths"]
    problems: list[str] = []
    warnings: list[str] = []

    catalog = read_epic_catalog(paths["requirementsIndex"])
    requirements = read_requirements(paths["requirementsDir"], catalog, problems)
    deferred = read_deferred(paths["deferred"])
    retired = read_retired(paths["retired"])
    known = _read_known(paths["knownIssues"])
    baseline = read_baseline(paths["baseline"]) if paths.get("baseline") else None
    obligations_baseline = ((baseline or {}).get("completeness") or {}).get("obligationsUncovered")

    generators = set(config["dataGenerators"]) if config.get("dataGenerators") else None
    loaded = load_model_source(
        config["modelSource"],
        requirements=requirements,
        catalog=catalog,
        deferred=deferred,
        generators=generators,
        options=model_options(config),
    )
    problems.extend(loaded.get("problems", []))
    model = loaded["model"]

    problems.extend(check_retired_codes(retired, requirements, model.get("tc", [])))
    if verify_code:
        problems.extend(verify_generated_files(model, config))

    assertion_helpers = load_assertion_helpers(paths.get("pageHelperDirs") or [])
    tables_by_id = {table["id"]: table for table in model.get("tables", [])}
    pages: dict[str, dict[str, Any]] = {}
    for table in model.get("tables", []):
        page_id = page_object_id(table["id"], tables_by_id)
        if page_id not in pages:
            page_text = read_page_text(paths["pagesDir"], page_id)
            pages[page_id] = analyze_page_object(page_text, assertion_helpers)
            for duplicate in duplicate_page_keys(page_text):
                problems.append(f"{page_id}: duplicate {duplicate} in Page Object")
        pages[table["id"]] = pages[page_id]
    for graph in model_graphs(model):
        graph_stem = graph_page_id(graph)
        graph_text = read_page_text(paths["pagesDir"], graph_stem)
        pages[graph_stem] = analyze_page_object(graph_text, assertion_helpers)
        for duplicate in duplicate_page_keys(graph_text):
            problems.append(f"{graph_stem}: duplicate {duplicate} in graph Page Object")
    route_keys = route_keys_by_case(model)
    graphs = model.get("graphs") or []
    fallback_graph_id = (model.get("graph") or {}).get("id") or (
        graphs[0].get("id") if len(graphs) == 1 else None
    )

    cases_by_req: dict[str, list[dict[str, Any]]] = {}
    for tc in model.get("tc", []):
        for code in tc.get("reqs", []):
            cases_by_req.setdefault(code, []).append(tc)
    role_rules = config.get("roleRules") or {}
    all_keyword = str(role_rules.get("allKeyword", "all")).lower()
    non_ui_roles = {str(role).lower() for role in role_rules.get("nonUiRoles", [])}

    app = config.get("app") or {}
    scan_unit = app.get("scanUnitRequirementRefs")
    unit_refs = scan_unit() if callable(scan_unit) else {}
    extract_routes = app.get("extractRoutes")
    app_routes = extract_routes() if callable(extract_routes) else []
    extract_test_ids = app.get("extractTestIds")
    app_test_ids = extract_test_ids() if callable(extract_test_ids) else {}
    used_test_ids = extract_used_test_ids(paths["testIdScanDirs"])
    test_id_policy = read_test_id_policy(paths["testidAllowlist"])
    test_id_gate = evaluate_test_id_policy(
        app_test_ids=app_test_ids,
        used_ids=used_test_ids,
        policy=test_id_policy,
    )
    for item in test_id_gate["newUnused"]:
        problems.append(f'data-testid "{item["id"]}" is not used in tests ({", ".join(item["files"])})')
    for test_id in test_id_gate["invalidAllowed"]:
        problems.append(f'data-testid "{test_id}": the explanation in allowed is too short')

    ui_active = 0
    automated_full = 0
    weak_checks = 0
    obligations_covered = 0
    obligations_total = 0
    obligations_uncovered = 0
    unit_refs_total = 0
    unit_refs_covered = 0

    for code, req in requirements.items():
        is_deferred = req.get("kind") == "UI" and epic_of(code) in deferred
        cases = cases_by_req.get(code, [])
        if req.get("kind") != "UI":
            unit_refs_total += 1
            if unit_refs.get(code):
                unit_refs_covered += 1
            continue
        if is_deferred:
            continue
        ui_active += 1
        if not cases:
            problems.append(f"{code}: UI requirement has no case in the model")
            continue

        auto_cases = 0
        seen: dict[str, None] = {}
        for tc in cases:
            page = pages.get(tc.get("table", ""))
            case_ok = page is not None
            for step in tc.get("steps", []):
                a_key = key_of(step)
                a_info = (page or {}).get("actions", {}).get(a_key)
                if not a_info or a_info.get("status") != "implemented":
                    case_ok = False
                    seen.setdefault(f"{code}: Page Object action is not implemented ({tc['table']}:{a_key})", None)
                for exp in step.get("expects", []):
                    c_key = key_of(exp)
                    info = (page or {}).get("checks", {}).get(c_key)
                    if not info or info.get("status") == "stub":
                        case_ok = False
                        seen.setdefault(f"{code}: Page Object check is not implemented ({tc['table']}:{c_key})", None)
                    elif info.get("status") == "weak":
                        case_ok = False
                        weak_checks += 1
                        seen.setdefault(f"{code}: weak check without a real expect ({tc['table']}:{c_key})", None)
            # Route steps of a state graph run through the graph Page Object.
            route = route_keys.get(tc.get("id", ""))
            if route:
                page_id = route.get("pageId") or (
                    graph_page_id({"id": route.get("graph")}) if route.get("graph") else None
                )
                graph_page = pages.get(page_id) if page_id else None
                label = page_id or route.get("graph") or fallback_graph_id
                for a_key in route["actions"]:
                    a_info = (graph_page or {}).get("actions", {}).get(a_key)
                    if not a_info or a_info.get("status") != "implemented":
                        case_ok = False
                        seen.setdefault(f"{code}: graph Page Object action is not implemented ({label}:{a_key})", None)
                for c_key in route["checks"]:
                    info = (graph_page or {}).get("checks", {}).get(c_key)
                    if not info or info.get("status") == "stub":
                        case_ok = False
                        seen.setdefault(f"{code}: graph Page Object check is not implemented ({label}:{c_key})", None)
                    elif info.get("status") == "weak":
                        case_ok = False
                        weak_checks += 1
                        seen.setdefault(f"{code}: weak check without a real expect ({label}:{c_key})", None)
            if case_ok:
                auto_cases += 1
        for message in seen:
            problems.append(message)
        if auto_cases == len(cases):
            automated_full += 1

        case_roles = {role.lower() for case in cases for role in case.get("roles", [])}
        req_role = str(req.get("role") or "").strip().lower()
        known_role = (known.get("roleMismatches") or {}).get(code)
        if req_role == all_keyword and len(case_roles) < 2 and not known_role:
            problems.append(f'{code}: role "{all_keyword}", but the cases cover only one role')
        elif (
            req_role
            and req_role != all_keyword
            and req_role not in non_ui_roles
            and req_role not in case_roles
            and not known_role
        ):
            problems.append(f'{code}: role "{req_role}", but the cases cover only [{", ".join(sorted(case_roles))}]')

        obs = evaluate_obligations(
            extract_obligations(req.get("text", ""), config.get("utr")),
            cases,
            code,
            config.get("utr"),
        )
        obligations_total += len(obs)
        obligations_covered += sum(1 for item in obs if item.get("covered"))
        missing = [item for item in obs if not item.get("covered")]
        obligations_uncovered += len(missing)
        if missing and obligations_baseline is None:
            details = ", ".join(f"{item['kind']}: {item['cue']}" for item in missing)
            problems.append(f"{code}: uncovered UTR obligations ({details})")

        req_screens = [
            normalize_route(token)
            for token in re.split(r"[,\s]+", str(req.get("screen") or ""))
            if token
        ]
        req_screens = [screen for screen in req_screens if screen.startswith("/")]
        if req_screens:
            case_urls = {
                normalize_route(state["url"])
                for tc in cases
                for state in case_states(model, tc.get("id", ""))
                if state.get("url")
            }
            screen_ok = False
            for screen in req_screens:
                if ":param" in screen:
                    parent = screen.split("/:param", 1)[0]
                    if (
                        not parent
                        or parent == "/"
                        or any(url == parent or url.startswith(f"{parent}/") for url in case_urls)
                    ):
                        screen_ok = True
                        break
                elif screen in case_urls:
                    screen_ok = True
                    break
            if not screen_ok and not (known.get("screenMismatches") or {}).get(code):
                warnings.append(f"{code}: screen {', '.join(req_screens)} is absent from the case state paths")

    overloaded_cases = 0
    for tc in model.get("tc", []):
        expects = [exp for step in tc.get("steps", []) for exp in step.get("expects", [])]
        if len(tc.get("reqs", [])) <= len(expects):
            continue
        scoped = {code for exp in expects for code in (exp.get("reqs") or [])}
        if not all(code in scoped for code in tc.get("reqs", [])):
            overloaded_cases += 1
            warnings.append(
                f"overloaded case {tc['id']}: {len(tc.get('reqs', []))} requirements for {len(expects)} expectations"
            )

    req_routes_set: set[str] = set()
    for req in requirements.values():
        for token in re.split(r"[,\s]+", str(req.get("screen") or "")):
            if not token:
                continue
            norm = normalize_route(token)
            if norm.startswith("/"):
                req_routes_set.add(norm)
    routes_without_requirements = [route for route in app_routes if normalize_route(route) not in req_routes_set]

    optimal = analyze_core_optimal(
        requirements=requirements,
        model=model,
        deferred=deferred,
        utr_config=config.get("utr"),
    )

    if baseline:
        completeness = baseline.get("completeness") or {}
        if completeness.get("automatedFull") is not None:
            result = check_ratchet(
                label="Fully automated",
                current=automated_full,
                baseline=completeness["automatedFull"],
            )
            if result.get("problem"):
                problems.append(result["problem"])
        optimal_baseline = baseline.get("optimal") or {}
        if optimal_baseline.get("redundant") is not None:
            result = check_ratchet(
                label="Redundant cases",
                current=len(optimal["redundant"]),
                baseline=optimal_baseline["redundant"],
                direction="down",
            )
            if result.get("problem"):
                problems.append(result["problem"])
        if obligations_baseline is not None:
            result = check_ratchet(
                label="Uncovered UTR obligations",
                current=obligations_uncovered,
                baseline=obligations_baseline,
                direction="down",
            )
            if result.get("problem"):
                problems.append(result["problem"])

    return {
        "ok": not problems,
        "problems": problems,
        "warnings": warnings,
        "summary": {
            "uiActive": ui_active,
            "automatedFull": automated_full,
            "weakChecks": weak_checks,
            "overloadedCases": overloaded_cases,
            "obligationsCovered": obligations_covered,
            "obligationsTotal": obligations_total,
            "obligationsUncovered": obligations_uncovered,
            "unitRefsCovered": unit_refs_covered,
            "unitRefsTotal": unit_refs_total,
            "routesTotal": len(app_routes),
            "routesWithoutRequirements": routes_without_requirements,
            "testIdGate": test_id_gate,
            "optimal": optimal,
        },
    }
