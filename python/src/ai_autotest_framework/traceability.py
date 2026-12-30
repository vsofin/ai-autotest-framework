"""Traceability: typed links "requirement -> case -> step -> Page function"."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from .cli_options import option_string, parse_cli_options
from .coverage import implemented_keys, read_model_json
from .graph import graph_page_id, model_graphs, route_keys_by_case
from .keys import key_of
from .model_view import read_page_text
from .page_ast import load_assertion_helpers, page_object_id
from .requirements import read_deferred, read_epic_catalog, read_requirements, read_retired
from .text import diff_line, same_text


def read_run_results(path: str | None) -> dict[str, Any]:
    if not path:
        return {"generatedAt": None, "requirements": {}}
    file = Path(path)
    if not file.exists():
        return {"generatedAt": None, "requirements": {}}
    try:
        data = json.loads(file.read_text(encoding="utf-8"))
    except ValueError:
        return {"generatedAt": None, "requirements": {}}
    return {"generatedAt": data.get("generatedAt"), "requirements": data.get("requirements") or {}}


def build_traceability(
    *,
    requirements: dict[str, dict[str, Any]],
    model: dict[str, Any],
    deferred: set[str],
    results: dict[str, Any],
    retired: dict[str, str],
    pages_dir: str,
    page_helper_dirs: list[str] | None = None,
) -> dict[str, Any]:
    links: list[dict[str, str]] = []
    problems: list[str] = []
    gaps: list[str] = []
    known = set(requirements)

    cases_by_req: dict[str, list[dict[str, Any]]] = {}
    for item in model.get("tc", []):
        for code in item.get("reqs", []):
            if code not in known:
                if code in retired:
                    problems.append(f"retired code {code} is still marked in case {item['id']}")
                else:
                    problems.append(f"code {code} from case {item['id']} is missing from requirements documents")
                continue
            links.append({"type": "covered-by", "from": f"requirement:{code}", "to": f"case:{item['id']}"})
            cases_by_req.setdefault(code, []).append(item)

    for code in retired:
        if code in known:
            problems.append(f"retired code {code} is declared again in requirements documents")

    assertion_helpers = load_assertion_helpers(page_helper_dirs)
    tables_by_id = {table["id"]: table for table in model.get("tables", [])}
    page_keys: dict[str, dict[str, set[str]]] = {}
    for table in model.get("tables", []):
        page_id = page_object_id(table["id"], tables_by_id)
        if page_id not in page_keys:
            page_keys[page_id] = implemented_keys(read_page_text(pages_dir, page_id), assertion_helpers)
        page_keys[table["id"]] = page_keys[page_id]
    for graph in model_graphs(model):
        graph_stem = graph_page_id(graph)
        page_keys[graph_stem] = implemented_keys(read_page_text(pages_dir, graph_stem), assertion_helpers)
    route_keys = route_keys_by_case(model)
    graphs = model.get("graphs") or []
    fallback_graph_id = (model.get("graph") or {}).get("id") or (
        graphs[0].get("id") if len(graphs) == 1 else None
    )

    for item in model.get("tc", []):
        page = page_keys.get(item.get("table", ""), {"action": set(), "check": set()})
        page_name = page_object_id(str(item.get("table", "")), tables_by_id)
        for step in item.get("steps", []):
            step_id = f"step:{item['id']}#{key_of(step)}"
            links.append({"type": "has-step", "from": f"case:{item['id']}", "to": step_id})
            action_key = key_of(step)
            if action_key in page["action"]:
                links.append({"type": "implemented-by", "from": step_id, "to": f"action:{action_key}"})
            else:
                links.append({"type": "missing", "from": step_id, "to": f"action:{action_key}"})
                gaps.append(f"step {item['id']}/{action_key} has no Page function in {page_name}.py")
            for expect in step.get("expects", []):
                expect_id = f"{step_id}/check#{key_of(expect)}"
                links.append({"type": "verified-by", "from": step_id, "to": expect_id})
                check_key = key_of(expect)
                if check_key in page["check"]:
                    links.append({"type": "implemented-by", "from": expect_id, "to": f"check:{check_key}"})
                else:
                    links.append({"type": "missing", "from": expect_id, "to": f"check:{check_key}"})
                    gaps.append(f"expectation {item['id']}/{check_key} has no check in {page_name}.py")

    # Route steps of a state graph: they run through the graph Page Object.
    for item in model.get("tc", []):
        route = route_keys.get(item.get("id", ""))
        if not route:
            continue
        graph_id = (
            route.get("graph")
            or (tables_by_id.get(item.get("table", "")) or {}).get("graph")
            or fallback_graph_id
        )
        graph_stem = graph_page_id({"id": graph_id}) if graph_id else None
        graph_page = page_keys.get(graph_stem) if graph_stem else None
        page_name = graph_stem or "graph"
        for action_key in route["actions"]:
            step_id = f"step:{item['id']}#route:{action_key}"
            links.append({"type": "has-step", "from": f"case:{item['id']}", "to": step_id})
            if graph_page and action_key in graph_page["action"]:
                links.append({"type": "implemented-by", "from": step_id, "to": f"action:{action_key}"})
            else:
                links.append({"type": "missing", "from": step_id, "to": f"action:{action_key}"})
                gaps.append(f"route step {item['id']}/{action_key} has no Page function in {page_name}.py")
        for check_key in route["checks"]:
            step_id = f"step:{item['id']}#route:{check_key}"
            links.append({"type": "has-step", "from": f"case:{item['id']}", "to": step_id})
            if graph_page and check_key in graph_page["check"]:
                links.append({"type": "implemented-by", "from": step_id, "to": f"check:{check_key}"})
            else:
                links.append({"type": "missing", "from": step_id, "to": f"check:{check_key}"})
                gaps.append(f"route expectation {item['id']}/{check_key} has no check in {page_name}.py")

    index: dict[str, Any] = {}
    for code, requirement in requirements.items():
        cases = [
            {"id": item["id"], "table": item["table"], "title": item.get("title") or ""}
            for item in cases_by_req.get(code, [])
        ]
        run = (results.get("requirements") or {}).get(code)
        index[code] = {
            "epic": requirement.get("epic"),
            "feature": requirement.get("feature"),
            "kind": requirement.get("kind"),
            "role": requirement.get("role"),
            "screen": requirement.get("screen"),
            "file": requirement.get("file"),
            "text": requirement.get("text"),
            "deferred": requirement.get("kind") == "UI" and requirement.get("epic") in deferred,
            "cases": cases,
            "status": (run or {}).get("status", "unknown"),
            "durationMs": (run or {}).get("durationMs", 0),
        }
        if requirement.get("kind") == "UI" and not cases and not index[code]["deferred"]:
            gaps.append(f"requirement {code} (UI) has no case in the model and is not deferred")

    return {
        "version": 2,
        "generatedAt": results.get("generatedAt"),
        "links": links,
        "requirements": index,
        "gaps": gaps,
        "retired": {code: retired[code] for code in sorted(retired)},
        "problems": problems,
    }


def render(data: dict[str, Any]) -> str:
    requirements = {code: data["requirements"][code] for code in sorted(data.get("requirements", {}))}
    payload = {**data, "requirements": requirements}
    return json.dumps(payload, ensure_ascii=False, indent=2) + "\n"


def collect_traceability(config: dict[str, Any]) -> dict[str, Any] | None:
    paths = config["paths"]
    catalog = read_epic_catalog(paths["requirementsIndex"])
    requirements = read_requirements(paths["requirementsDir"], catalog)
    model = read_model_json(paths["modelJson"])
    if not model:
        return None
    return build_traceability(
        requirements=requirements,
        model=model,
        deferred=read_deferred(paths["deferred"]),
        results=read_run_results(paths["resultsJson"]),
        retired=read_retired(paths["retired"]),
        pages_dir=paths["pagesDir"],
        page_helper_dirs=paths.get("pageHelperDirs") or [],
    )


def traceability_command(config: dict[str, Any], argv: list[str]) -> int:
    options = parse_cli_options(argv)
    paths = config["paths"]
    out = os.path.abspath(option_string(options, "out") or paths["traceabilityJson"])
    check = options.get("check") is True
    data = collect_traceability(config)
    if not data:
        print(f"No {paths['modelJson']}: run `atf parse` first.", file=os.sys.stderr)
        return 2
    text = render(data)
    if check:
        current = Path(out).read_text(encoding="utf-8") if Path(out).exists() else None
        failed = False
        if not same_text(current, text):
            print(f"Traceability is stale: {out}. Run `atf traceability`", file=os.sys.stderr)
            line = diff_line(current, text)
            if line:
                print(f"  {line}", file=os.sys.stderr)
            failed = True
        if data.get("problems"):
            for problem in data["problems"]:
                print(f"  problem: {problem}", file=os.sys.stderr)
            failed = True
        return 1 if failed else 0
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    Path(out).write_text(text, encoding="utf-8", newline="\n")
    for problem in data.get("problems", []):
        print(f"  problem: {problem}", file=os.sys.stderr)
    print(
        f"Traceability: {len(data['requirements'])} requirements, "
        f"{len(data['links'])} links, {len(data['gaps'])} gaps, "
        f"{len(data.get('problems', []))} problems → {out}"
    )
    return 1 if data.get("problems") else 0
