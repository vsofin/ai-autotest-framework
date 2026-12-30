"""Requirement coverage by automated tests: requirements -> model -> Page Objects -> run."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from .baseline import check_ratchet, read_baseline, update_baseline
from .cli_options import parse_cli_options
from .graph import graph_page_id, model_graphs, route_keys_by_case
from .keys import key_of
from .model_view import read_page_text
from .page_ast import analyze_page_object, load_assertion_helpers, page_object_id
from .requirements import epic_of, read_deferred, read_epic_catalog, read_requirements
from .results import read_allure_results


def read_model_json(path: str) -> Any | None:
    file = Path(path)
    if not file.exists():
        return None
    return json.loads(file.read_text(encoding="utf-8"))


def implemented_keys(text: str, assertion_helpers: set[str] | None = None) -> dict[str, set[str]]:
    """Implemented keys of a Page Object module: `{action: set, check: set}`."""
    analysis = analyze_page_object(text, assertion_helpers)
    actions = {key for key, info in analysis["actions"].items() if info["status"] != "stub"}
    checks = {key for key, info in analysis["checks"].items() if info["status"] != "stub"}
    return {"action": actions, "check": checks}


def read_pages(
    pages_dir: str,
    tables: list[dict[str, Any]],
    graph_id: str | list[str] | None = None,
    assertion_helpers: set[str] | None = None,
) -> dict[str, dict[str, set[str]]]:
    pages: dict[str, dict[str, set[str]]] = {}
    tables_by_id = {table["id"]: table for table in tables}
    for table in tables:
        page_id = page_object_id(table["id"], tables_by_id)
        if page_id not in pages:
            pages[page_id] = implemented_keys(read_page_text(pages_dir, page_id), assertion_helpers)
        pages[table["id"]] = pages[page_id]
    ids = [graph_id] if isinstance(graph_id, str) else list(graph_id or [])
    for item_id in ids:
        if item_id:
            pages[item_id] = implemented_keys(read_page_text(pages_dir, item_id), assertion_helpers)
    return pages


def is_automated(item: dict[str, Any], page: dict[str, set[str]] | None) -> bool:
    if not page:
        return False
    for step in item.get("steps", []):
        if key_of(step) not in page["action"]:
            return False
        for expect in step.get("expects", []):
            if key_of(expect) not in page["check"]:
                return False
    return True


def analyze(
    *,
    requirements: dict[str, dict[str, Any]],
    model: dict[str, Any],
    pages: dict[str, dict[str, set[str]]],
    statuses: dict[str, dict[str, Any]] | None,
    deferred: set[str] | None = None,
) -> dict[str, Any]:
    by_req: dict[str, list[dict[str, Any]]] = {}
    for item in model.get("tc", []):
        for code in item.get("reqs", []):
            by_req.setdefault(code, []).append(item)

    def is_deferred(code: str) -> bool:
        return bool(deferred and epic_of(code) in deferred)

    # Route steps of a state graph run through the graph Page Object of the
    # table's graph, so a case is automated only when its table functions and
    # its own graph route functions exist.
    route_keys = route_keys_by_case(model)
    tables_by_id = {table["id"]: table for table in model.get("tables", [])}
    graphs = model.get("graphs") or []
    fallback_graph_id = (model.get("graph") or {}).get("id") or (
        graphs[0].get("id") if len(graphs) == 1 else None
    )

    def graph_page_for(item: dict[str, Any], route: dict[str, Any]) -> dict[str, Any] | None:
        graph_id = (
            route.get("graph")
            or (tables_by_id.get(item.get("table", "")) or {}).get("graph")
            or fallback_graph_id
        )
        return pages.get(graph_page_id({"id": graph_id})) if graph_id else None

    def is_case_automated(item: dict[str, Any]) -> bool:
        if not is_automated(item, pages.get(item.get("table", ""))):
            return False
        route = route_keys.get(item.get("id", ""))
        if not route:
            return True
        graph_page = graph_page_for(item, route)
        if not graph_page:
            return False
        return all(key in graph_page["action"] for key in route["actions"]) and all(
            key in graph_page["check"] for key in route["checks"]
        )

    epics: dict[str, dict[str, Any]] = {}
    rows: list[dict[str, Any]] = []
    for code, requirement in requirements.items():
        epic = epic_of(code)
        cases = by_req.get(code, [])
        automated = any(is_case_automated(item) for item in cases)
        run = (statuses or {}).get(code)
        green = run.get("status") if run else "none"
        rows.append(
            {
                "code": code,
                "epic": epic,
                "kind": requirement.get("kind"),
                "visibility": requirement.get("visibility"),
                "cases": len(cases),
                "automated": automated,
                "deferred": requirement.get("kind") == "UI" and is_deferred(code),
                "run": green,
            }
        )
        bucket = epics.setdefault(
            epic,
            {
                "epic": epic,
                "total": 0,
                "ui": 0,
                "withCase": 0,
                "automated": 0,
                "green": 0,
                "reference": 0,
                "deferred": 0,
            },
        )
        bucket["total"] += 1
        if requirement.get("kind") == "UI":
            bucket["ui"] += 1
            if cases:
                bucket["withCase"] += 1
            if automated:
                bucket["automated"] += 1
            if green == "passed":
                bucket["green"] += 1
            if not cases and is_deferred(code):
                bucket["deferred"] += 1
        else:
            bucket["reference"] += 1

    epic_list = sorted(epics.values(), key=lambda item: item["epic"])
    total: dict[str, Any] = {
        "epic": "TOTAL",
        "total": 0,
        "ui": 0,
        "withCase": 0,
        "automated": 0,
        "green": 0,
        "reference": 0,
        "deferred": 0,
    }
    for item in epic_list:
        for key in ("total", "ui", "withCase", "automated", "green", "reference", "deferred"):
            total[key] += item[key]
    total["uiActive"] = total["ui"] - total["deferred"]
    return {"rows": rows, "epics": epic_list, "total": total}


def _percent(part: int, whole: int) -> int:
    return round(part * 100 / whole) if whole else 0


def describe_requirement(
    *,
    requirements: dict[str, dict[str, Any]],
    model: dict[str, Any],
    pages: dict[str, dict[str, set[str]]],
    code: str,
    requirements_dir: str = "requirements documents",
) -> list[str]:
    requirement = requirements.get(code)
    if not requirement:
        return [f"Requirement {code} is missing from {requirements_dir}."]
    lines = [f"{code}: {requirement.get('text')}"]
    lines.append(
        f"  epic {requirement.get('epicName') or requirement.get('epic')}, "
        f"feature {requirement.get('featureName') or requirement.get('feature')}, "
        f"role {requirement.get('role')}, screen {requirement.get('screen')}, "
        f"kind {requirement.get('kind')}, file {requirement.get('file')}"
    )
    cases = [item for item in model.get("tc", []) if code in item.get("reqs", [])]
    if not cases:
        lines.append("  no cases in the model")
        return lines
    for item in cases:
        page = pages.get(item.get("table", ""), {"action": set(), "check": set()})
        lines.append(f"  {item['id']} — {item.get('title') or '(no description)'} [{item.get('table')}]")
        for step in item.get("steps", []):
            key = key_of(step)
            mark = "ok" if key in page["action"] else "TODO"
            lines.append(f"    step    {mark:<4} {key} — {step.get('text')}")
            for expect in step.get("expects", []):
                expect_key = key_of(expect)
                expect_mark = "ok" if expect_key in page["check"] else "TODO"
                lines.append(f"      expect  {expect_mark:<4} {expect_key} — {expect.get('text')}")
    return lines


def format_table(report: dict[str, Any], *, allure: bool = True) -> str:
    head = ["Epic", "requirements", "UI", "with case", "deferred", "automated"]
    if allure:
        head.append("green")
    lines = [" | ".join(head)]
    for item in [*report["epics"], report["total"]]:
        cells = [
            str(item["epic"]),
            str(item["total"]),
            str(item["ui"]),
            str(item["withCase"]),
            str(item["deferred"]),
            f"{item['automated']} ({_percent(item['automated'], item['ui'] - item['deferred'])}%)",
        ]
        if allure:
            cells.append(str(item["green"]))
        lines.append(" | ".join(cells))
    total = report["total"]
    lines.append(
        f"Automated: {total['automated']} of {total['ui'] - total['deferred']} requirements "
        f"({_percent(total['automated'], total['ui'] - total['deferred'])}%); "
        f"deferred: {total['deferred']}; reference outside tests: {total['reference']}."
    )
    return "\n".join(lines)


def collect(config: dict[str, Any], *, with_allure: bool = True) -> dict[str, Any] | None:
    paths = config["paths"]
    catalog = read_epic_catalog(paths["requirementsIndex"])
    requirements = read_requirements(paths["requirementsDir"], catalog)
    model = read_model_json(paths["modelJson"])
    if not model:
        return None
    pages = read_pages(
        paths["pagesDir"],
        model.get("tables", []),
        [graph_page_id(graph) for graph in model_graphs(model)],
        load_assertion_helpers(paths.get("pageHelperDirs") or []),
    )
    deferred = read_deferred(paths["deferred"])
    allure = read_allure_results(paths["allureDir"]) if with_allure else None
    report = analyze(
        requirements=requirements,
        model=model,
        pages=pages,
        statuses=allure,
        deferred=deferred,
    )
    report["allure"] = allure is not None and len(allure) > 0
    return {
        "requirements": requirements,
        "model": model,
        "pages": pages,
        "deferred": deferred,
        "allure": allure,
        "report": report,
    }


def next_requirement(collected: dict[str, Any]) -> dict[str, Any] | None:
    report = collected["report"]
    model = collected["model"]
    pages = collected["pages"]
    candidates: list[dict[str, Any]] = []
    for row in report["rows"]:
        if row["kind"] != "UI" or row["automated"] or row["deferred"] or not row["cases"]:
            continue
        cases = [item for item in model.get("tc", []) if row["code"] in item.get("reqs", [])]
        todo = 0
        for item in cases:
            page = pages.get(item.get("table", ""))
            for step in item.get("steps", []):
                if not page or key_of(step) not in page["action"]:
                    todo += 1
                for expect in step.get("expects", []):
                    if not page or key_of(expect) not in page["check"]:
                        todo += 1
        candidates.append({"code": row["code"], "todo": todo, "cases": [item["id"] for item in cases]})
    candidates.sort(key=lambda item: (item["todo"], item["code"]))
    return candidates[0] if candidates else None


def coverage_command(config: dict[str, Any], argv: list[str]) -> int:
    options = parse_cli_options(argv)
    min_raw = options.get("min")
    min_value: float = 0
    if min_raw is not None:
        try:
            if min_raw is True:
                raise ValueError
            min_value = float(str(min_raw).strip())
        except ValueError:
            print("coverage: --min must be a number", file=os.sys.stderr)
            return 2
        if min_value != min_value or min_value in (float("inf"), float("-inf")):
            print("coverage: --min must be a number", file=os.sys.stderr)
            return 2
    paths = config["paths"]
    collected = collect(config, with_allure=options.get("static") is not True)
    if not collected:
        print(f"No {paths['modelJson']}: run `atf parse` first.", file=os.sys.stderr)
        return 2
    requirements = collected["requirements"]
    model = collected["model"]
    pages = collected["pages"]
    report = collected["report"]

    if options.get("next") is True:
        nxt = next_requirement(collected)
        if not nxt:
            print("All UI requirements with ready cases are automated.")
            return 0
        if options.get("json") is True:
            print(json.dumps(nxt, ensure_ascii=False, indent=2))
        else:
            print(f"Next requirement: {nxt['code']} — functions left: {nxt['todo']}, cases: {', '.join(nxt['cases'])}")
        return 0

    if options.get("json") is True:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(format_table(report, allure=report.get("allure", False)))
        uncovered = [row for row in report["rows"] if row["kind"] == "UI" and not row["cases"] and not row["deferred"]]
        if uncovered:
            print(f"Without a case in the model: {', '.join(row['code'] for row in uncovered)}")

    show = options.get("req")
    if show:
        for code in str(show).split(","):
            print(
                "\n".join(
                    describe_requirement(
                        requirements=requirements,
                        model=model,
                        pages=pages,
                        code=code.strip(),
                        requirements_dir=paths["requirementsDir"],
                    )
                )
            )
            print("")
    share = _percent(report["total"]["automated"], report["total"]["ui"] - report["total"]["deferred"])
    if min_value > 0 and share < min_value:
        print(f"Coverage {share}% is below the threshold {min_value}%.", file=os.sys.stderr)
        return 1

    baseline_flag = options.get("baseline")
    write_flag = options.get("write-baseline")
    default_baseline = paths["baseline"]
    if write_flag is not None:
        path = os.path.abspath(write_flag if isinstance(write_flag, str) else default_baseline)
        update_baseline(
            path,
            "coverage",
            {
                "automated": report["total"]["automated"],
                "ui": report["total"]["ui"] - report["total"]["deferred"],
            },
        )
        print(f"Coverage baseline written: {path}")
    if baseline_flag is not None:
        path = os.path.abspath(baseline_flag if isinstance(baseline_flag, str) else default_baseline)
        baseline = read_baseline(path)
        if not baseline or not baseline.get("coverage"):
            print(f"No coverage baseline: {path}", file=os.sys.stderr)
            return 2
        result = check_ratchet(
            label="Automated",
            current=report["total"]["automated"],
            baseline=baseline["coverage"]["automated"],
        )
        if result.get("problem"):
            print(result["problem"], file=os.sys.stderr)
            return 1
        if result.get("improved"):
            print(result["improved"])
    return 0
