"""Assembly, summary and structural diff of the test model."""

from __future__ import annotations

import inspect
import json
import os
from pathlib import Path
from typing import Any

from .config import model_options
from .keys import key_of
from .page_ast import read_page_module_text
from .requirements import epic_of, read_deferred, read_epic_catalog, read_requirements
from .text_model import load_text_model_dir


def read_page_text(pages_dir: str, table_id: str) -> str:
    return read_page_module_text(pages_dir, table_id)


def _ordered_sheets(tables: list[dict[str, Any]], roles: list[str]) -> list[str]:
    present = {table.get("sheet") for table in tables if table.get("sheet")}
    result: list[str] = []
    for name in roles:
        if name in present:
            result.append(name)
            present.remove(name)
    return result + sorted(present)


def _build_epics_index(
    tables: list[dict[str, Any]],
    cases: list[dict[str, Any]],
    requirements: dict[str, dict[str, Any]],
) -> dict[str, dict[str, list[str]]]:
    epics: dict[str, dict[str, list[str]]] = {}
    table_order = {table["id"]: index for index, table in enumerate(tables)}
    ordered_cases = sorted(
        cases,
        key=lambda case: (table_order.get(case.get("table"), 0), case.get("num", 0)),
    )
    for item in ordered_cases:
        for code in item.get("reqs", []):
            rec = requirements.get(code)
            epic_name = (rec or {}).get("epicName") or (rec or {}).get("epic") or item.get("epic") or epic_of(code)
            feature_name = (
                (rec or {}).get("featureName") or (rec or {}).get("feature") or item.get("feature") or "General"
            )
            epics.setdefault(epic_name, {}).setdefault(feature_name, [])
            if item.get("table") not in epics[epic_name][feature_name]:
                epics[epic_name][feature_name].append(item.get("table"))
    return epics


def _compute_coverage(
    cases: list[dict[str, Any]],
    requirements: dict[str, dict[str, Any]],
    deferred: set[str],
) -> dict[str, Any]:
    covered_set = {code for case in cases for code in case.get("reqs", [])}
    uncovered: list[str] = []
    deferred_list: list[str] = []
    total = 0
    covered = 0
    for code, req in requirements.items():
        if req.get("kind") != "UI":
            continue
        if epic_of(code) in deferred:
            deferred_list.append(code)
            continue
        total += 1
        if code in covered_set:
            covered += 1
        else:
            uncovered.append(code)
    return {"total": total, "covered": covered, "uncovered": uncovered, "deferred": deferred_list}


def load_model_source(
    source: Any,
    *,
    requirements: Any = None,
    catalog: Any = None,
    deferred: Any = None,
    generators: Any = None,
    options: Any = None,
) -> dict[str, Any]:
    """Call a model source's `load`, passing `generators` and `options` only when accepted."""
    kwargs: dict[str, Any] = {
        "requirements": requirements,
        "catalog": catalog,
        "deferred": deferred,
    }
    load_fn = source.load
    accepts_kwargs = False
    params: set[str] = set()
    try:
        signature = inspect.signature(load_fn)
    except (TypeError, ValueError):
        accepts_kwargs = True
    else:
        for parameter in signature.parameters.values():
            if parameter.kind == inspect.Parameter.VAR_KEYWORD:
                accepts_kwargs = True
            else:
                params.add(parameter.name)
    if accepts_kwargs or "generators" in params:
        kwargs["generators"] = generators
    if accepts_kwargs or "options" in params:
        kwargs["options"] = options
    return load_fn(**kwargs)


def load_model(
    config: dict[str, Any],
    *,
    model_dir: str | None = None,
    docs_dir: str | None = None,
    index_path: str | None = None,
    deferred_path: str | None = None,
) -> dict[str, Any]:
    paths = config["paths"]
    model_dir = model_dir or paths["modelDir"]
    docs_dir = docs_dir or paths["requirementsDir"]
    index_path = index_path or paths["requirementsIndex"]
    deferred_path = deferred_path if deferred_path is not None else paths["deferred"]

    catalog = read_epic_catalog(index_path)
    requirements = read_requirements(docs_dir, catalog)
    deferred = read_deferred(deferred_path)
    generators = set(config["dataGenerators"]) if config.get("dataGenerators") else None
    options = model_options(config)
    if model_dir != paths["modelDir"]:
        loaded = load_text_model_dir(
            model_dir,
            requirements=requirements,
            catalog=catalog,
            deferred=deferred,
            generators=generators,
            options=options,
        )
    else:
        loaded = load_model_source(
            config["modelSource"],
            requirements=requirements,
            catalog=catalog,
            deferred=deferred,
            generators=generators,
            options=options,
        )
    base_model = loaded["model"]
    problems = list(loaded.get("problems", []))

    sheet_order = [str(role.get("sheet", "")) for role in config.get("roles", [])]

    def sheet_rank(name: str) -> int:
        return sheet_order.index(name) if name in sheet_order else len(sheet_order)

    tables = sorted(base_model.get("tables", []), key=lambda table: (sheet_rank(table.get("sheet", "")), table["id"]))
    table_rank = {table["id"]: index for index, table in enumerate(tables)}
    cases = sorted(
        base_model.get("tc", []),
        key=lambda case: (table_rank.get(case.get("table"), 0), case.get("num", 0)),
    )

    root = paths["root"]
    if model_dir.startswith(root):
        source = os.path.relpath(model_dir, root).replace(os.sep, "/")
    else:
        source = model_dir
    model = {
        "source": source or "",
        "format": base_model.get("format", "text"),
        "sheets": _ordered_sheets(tables, sheet_order),
        "epics": _build_epics_index(tables, cases, requirements),
        "tables": tables,
        "tc": cases,
    }
    if "graph" in base_model:
        model["graph"] = base_model["graph"]
    if "graphs" in base_model:
        model["graphs"] = base_model["graphs"]
    if "executions" in base_model:
        model["executions"] = base_model["executions"]
    coverage = _compute_coverage(cases, requirements, deferred)
    return {
        "model": model,
        "problems": problems,
        "coverage": coverage,
        "requirements": requirements,
        "catalog": catalog,
    }


def write_model_json(model: Any, out_path: str) -> None:
    path = Path(out_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(model, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def model_text(model: dict[str, Any]) -> str:
    lines = [f"# ATF model ({model.get('format', '?')})"]
    for table in model.get("tables", []):
        path = " → ".join(str(state.get("url") or state.get("title")) for state in (table.get("states") or []))
        lines.append(
            f"table {table['id']} | {table.get('sheet')} | {table.get('epic') or '?'} / {table.get('feature') or '?'}"
            f" | roles: {','.join(table.get('roles') or []) or '-'} | path: {path or '-'}"
        )
    tables = {table["id"]: table for table in model.get("tables", [])}
    for item in model.get("tc", []):
        table = tables.get(item.get("table"))
        path = " → ".join(str(state.get("url") or state.get("title")) for state in ((table or {}).get("states") or []))
        lines.append(
            f"case {item['id']} | {item.get('title') or '-'} | req: {','.join(item.get('reqs') or [])}"
            f" | roles: {','.join(item.get('roles') or []) or '-'} | path: {path or '-'}"
        )
        for step in item.get("steps", []):
            save_part = f" | save: {step['save']}" if step.get("save") else ""
            lines.append(
                f"  step {step.get('id')} | {step.get('text')} | data: {step.get('data') or '-'}{save_part}"
            )
            for exp in step.get("expects", []):
                lines.append(
                    f"    expect {exp.get('id')} | {exp.get('text')}"
                    + (f" | data: {exp['data']}" if exp.get("data") else "")
                )
    return "\n".join(lines)


def _code_list(items: list[str] | None) -> list[str]:
    return sorted(set(items or []))


def diff_models(before: dict[str, Any] | None, after: dict[str, Any]) -> dict[str, Any]:
    result: dict[str, Any] = {
        "tables": {"added": [], "removed": []},
        "cases": {"added": [], "removed": [], "changed": []},
        "steps": {"added": [], "removed": [], "changed": []},
        "expects": {"added": [], "removed": [], "changed": []},
        "requirements": {"added": [], "removed": []},
        "graphs": {
            "added": [],
            "removed": [],
            "nodes": {"added": [], "removed": [], "changed": []},
            "edges": {"added": [], "removed": [], "changed": []},
        },
        "executions": {"added": [], "removed": [], "changed": []},
    }
    before_tables = {table["id"]: table for table in (before or {}).get("tables", [])}
    after_tables = {table["id"]: table for table in after.get("tables", [])}
    result["tables"]["added"] = [id_ for id_ in after_tables if id_ not in before_tables]
    result["tables"]["removed"] = [id_ for id_ in before_tables if id_ not in after_tables]

    before_cases = {case["id"]: case for case in (before or {}).get("tc", [])}
    after_cases = {case["id"]: case for case in after.get("tc", [])}
    result["cases"]["added"] = [id_ for id_ in after_cases if id_ not in before_cases]
    for case_id, item in before_cases.items():
        nxt = after_cases.get(case_id)
        if not nxt:
            result["cases"]["removed"].append(case_id)
            continue
        changes: list[str] = []
        if (item.get("title") or "") != (nxt.get("title") or ""):
            changes.append("title")
        if _code_list(item.get("reqs")) != _code_list(nxt.get("reqs")):
            changes.append("requirements")
        if _code_list(item.get("roles")) != _code_list(nxt.get("roles")):
            changes.append("role")
        if _code_list(item.get("tags")) != _code_list(nxt.get("tags")):
            changes.append("tags")
        if changes:
            result["cases"]["changed"].append({"id": case_id, "changes": changes, "before": item, "after": nxt})

        before_steps = {key_of(step): step for step in item.get("steps", [])}
        after_steps = {key_of(step): step for step in nxt.get("steps", [])}
        for step_id, step in after_steps.items():
            prev = before_steps.get(step_id)
            if not prev:
                result["steps"]["added"].append({"case": case_id, "id": step_id, "text": step.get("text")})
                continue
            if (
                (prev.get("text") or "") != (step.get("text") or "")
                or (prev.get("data") or None) != (step.get("data") or None)
                or (prev.get("save") or None) != (step.get("save") or None)
            ):
                result["steps"]["changed"].append({"case": case_id, "id": step_id, "before": prev, "after": step})
            before_expects = {key_of(exp): exp for exp in prev.get("expects", [])}
            after_expects = {key_of(exp): exp for exp in step.get("expects", [])}
            for expect_id, expect in after_expects.items():
                old = before_expects.get(expect_id)
                if not old:
                    result["expects"]["added"].append(
                        {"case": case_id, "step": step_id, "id": expect_id, "text": expect.get("text")}
                    )
                    continue
                if (old.get("text") or "") != (expect.get("text") or "") or (old.get("data") or None) != (
                    expect.get("data") or None
                ):
                    result["expects"]["changed"].append(
                        {"case": case_id, "step": step_id, "id": expect_id, "before": old, "after": expect}
                    )
            for expect_id, expect in before_expects.items():
                if expect_id not in after_expects:
                    result["expects"]["removed"].append(
                        {"case": case_id, "step": step_id, "id": expect_id, "text": expect.get("text")}
                    )
        for step_id, step in before_steps.items():
            if step_id not in after_steps:
                result["steps"]["removed"].append({"case": case_id, "id": step_id, "text": step.get("text")})

    before_reqs = {code for case in (before or {}).get("tc", []) for code in case.get("reqs", [])}
    after_reqs = {code for case in after.get("tc", []) for code in case.get("reqs", [])}
    result["requirements"]["added"] = sorted(after_reqs - before_reqs)
    result["requirements"]["removed"] = sorted(before_reqs - after_reqs)

    # Graphs: nodes, edges and their steps.
    def graphs_of(model: dict[str, Any] | None) -> list[dict[str, Any]]:
        graphs = (model or {}).get("graphs") or []
        if graphs:
            return list(graphs)
        graph = (model or {}).get("graph")
        return [graph] if graph else []

    before_graphs = {graph["id"]: graph for graph in graphs_of(before)}
    after_graphs = {graph["id"]: graph for graph in graphs_of(after)}
    result["graphs"]["added"] = [graph_id for graph_id in after_graphs if graph_id not in before_graphs]
    result["graphs"]["removed"] = [graph_id for graph_id in before_graphs if graph_id not in after_graphs]

    def step_signature(steps: list[dict[str, Any]] | None) -> str:
        return json.dumps(
            [
                {
                    "text": step.get("text"),
                    "id": step.get("id"),
                    "data": step.get("data"),
                    "save": step.get("save"),
                    "expects": [
                        {"text": exp.get("text"), "id": exp.get("id"), "data": exp.get("data")}
                        for exp in (step.get("expects") or [])
                    ],
                }
                for step in (steps or [])
            ],
            ensure_ascii=False,
        )

    for graph_id, graph in after_graphs.items():
        previous = before_graphs.get(graph_id)
        if not previous:
            continue
        before_nodes = {node["id"]: node for node in previous.get("nodes") or []}
        after_nodes = {node["id"]: node for node in graph.get("nodes") or []}
        for node_id in after_nodes:
            if node_id not in before_nodes:
                result["graphs"]["nodes"]["added"].append({"graph": graph_id, "id": node_id})
        for node_id in before_nodes:
            if node_id not in after_nodes:
                result["graphs"]["nodes"]["removed"].append({"graph": graph_id, "id": node_id})
        for node_id, node in after_nodes.items():
            old = before_nodes.get(node_id)
            if not old:
                continue
            changes = [
                field
                for field in ("title", "url", "menu", "start", "afterAuth", "allowSingleKind", "allowStartTables")
                if (old.get(field) or "") != (node.get(field) or "")
            ]
            if changes:
                result["graphs"]["nodes"]["changed"].append({"graph": graph_id, "id": node_id, "changes": changes})
        before_edges = {edge["id"]: edge for edge in previous.get("edges") or []}
        after_edges = {edge["id"]: edge for edge in graph.get("edges") or []}
        for edge_id in after_edges:
            if edge_id not in before_edges:
                result["graphs"]["edges"]["added"].append({"graph": graph_id, "id": edge_id})
        for edge_id in before_edges:
            if edge_id not in after_edges:
                result["graphs"]["edges"]["removed"].append({"graph": graph_id, "id": edge_id})
        for edge_id, edge in after_edges.items():
            old = before_edges.get(edge_id)
            if not old:
                continue
            changes: list[str] = []
            if old.get("source") != edge.get("source") or old.get("target") != edge.get("target"):
                changes.append("endpoints")
            if step_signature(old.get("steps")) != step_signature(edge.get("steps")):
                changes.append("steps")
            if changes:
                result["graphs"]["edges"]["changed"].append({"graph": graph_id, "id": edge_id, "changes": changes})

    # Executions: chains, route steps, roles.
    before_executions = {item["id"]: item for item in (before or {}).get("executions") or []}
    after_executions = {item["id"]: item for item in after.get("executions") or []}
    result["executions"]["added"] = [item_id for item_id in after_executions if item_id not in before_executions]
    result["executions"]["removed"] = [item_id for item_id in before_executions if item_id not in after_executions]
    for item_id, execution in after_executions.items():
        old = before_executions.get(item_id)
        if not old:
            continue
        changes = []
        if (old.get("path") or []) != (execution.get("path") or []):
            changes.append("path")
        if (old.get("role") or "") != (execution.get("role") or ""):
            changes.append("role")
        if (old.get("caseIds") or []) != (execution.get("caseIds") or []):
            changes.append("cases")
        if (old.get("links") or 0) != (execution.get("links") or 0):
            changes.append("links")
        if changes:
            result["executions"]["changed"].append({"id": item_id, "changes": changes})
    return result


def format_diff(diff: dict[str, Any]) -> str:
    lines: list[str] = []

    def add_list(title: str, items: list[str]) -> None:
        if not items:
            return
        lines.append(title)
        lines.extend(f"  {item}" for item in items)

    add_list("+ tables", [f"+ {item}" for item in diff["tables"]["added"]])
    add_list("− tables", [f"− {item}" for item in diff["tables"]["removed"]])
    for item in diff["cases"]["added"]:
        lines.append(f"+ case {item}")
    for item in diff["cases"]["removed"]:
        lines.append(f"− case {item}")
    for item in diff["cases"]["changed"]:
        lines.append(f"~ case {item['id']}: {', '.join(item['changes'])}")
        if "title" in item["changes"]:
            lines.append(f'    "{item["before"].get("title")}" → "{item["after"].get("title")}"')
        if "requirements" in item["changes"]:
            before_reqs = ", ".join(_code_list(item["before"].get("reqs"))) or "-"
            after_reqs = ", ".join(_code_list(item["after"].get("reqs"))) or "-"
            lines.append(f"    req: {before_reqs} → {after_reqs}")
    for item in diff["steps"]["added"]:
        lines.append(f"+ step {item['case']}/{item['id']}: {item['text']}")
    for item in diff["steps"]["removed"]:
        lines.append(f"− step {item['case']}/{item['id']}: {item['text']}")
    for item in diff["steps"]["changed"]:
        save_before = item["before"].get("save") or "-"
        save_after = item["after"].get("save") or "-"
        save_note = f", save {save_before} → {save_after}" if save_before != save_after else ""
        lines.append(
            f'~ step {item["case"]}/{item["id"]}: "{item["before"].get("text")}" → '
            f'"{item["after"].get("text")}", data {item["before"].get("data") or "-"} → {item["after"].get("data") or "-"}{save_note}'
        )
    for item in diff["expects"]["added"]:
        lines.append(f"+ expectation {item['case']}/{item['step']}/{item['id']}: {item['text']}")
    for item in diff["expects"]["removed"]:
        lines.append(f"− expectation {item['case']}/{item['step']}/{item['id']}: {item['text']}")
    for item in diff["expects"]["changed"]:
        lines.append(
            f"~ expectation {item['case']}/{item['step']}/{item['id']}: "
            f'"{item["before"].get("text")}" → "{item["after"].get("text")}"'
        )
    add_list("+ requirements", [f"+ {item}" for item in diff["requirements"]["added"]])
    add_list("− requirements", [f"− {item}" for item in diff["requirements"]["removed"]])
    add_list("+ graphs", [f"+ {item}" for item in diff["graphs"]["added"]])
    add_list("− graphs", [f"− {item}" for item in diff["graphs"]["removed"]])
    for item in diff["graphs"]["nodes"]["added"]:
        lines.append(f"+ node {item['graph']}/{item['id']}")
    for item in diff["graphs"]["nodes"]["removed"]:
        lines.append(f"− node {item['graph']}/{item['id']}")
    for item in diff["graphs"]["nodes"]["changed"]:
        lines.append(f"~ node {item['graph']}/{item['id']}: {', '.join(item['changes'])}")
    for item in diff["graphs"]["edges"]["added"]:
        lines.append(f"+ edge {item['graph']}/{item['id']}")
    for item in diff["graphs"]["edges"]["removed"]:
        lines.append(f"− edge {item['graph']}/{item['id']}")
    for item in diff["graphs"]["edges"]["changed"]:
        lines.append(f"~ edge {item['graph']}/{item['id']}: {', '.join(item['changes'])}")
    for item in diff["executions"]["added"]:
        lines.append(f"+ execution {item}")
    for item in diff["executions"]["removed"]:
        lines.append(f"− execution {item}")
    for item in diff["executions"]["changed"]:
        lines.append(f"~ execution {item['id']}: {', '.join(item['changes'])}")
    return "\n".join(lines) if lines else "No changes."


def format_summary(model: dict[str, Any], problems: list[str], coverage: dict[str, Any] | None = None) -> str:
    lines: list[str] = []
    steps = sum(len(item.get("steps", [])) for item in model.get("tc", []))
    expects = sum(len(step.get("expects", [])) for item in model.get("tc", []) for step in item.get("steps", []))
    lines.append(
        f"Sheets: {len(model.get('sheets', []))}, tables: {len(model.get('tables', []))}, cases: {len(model.get('tc', []))}"
    )
    lines.append(f"Steps: {steps}, expectations: {expects}")
    for epic, features in model.get("epics", {}).items():
        tables = [table for tables in features.values() for table in tables]
        lines.append(f"  {epic}: features {len(features)}, tables {len(tables)}")
    reqs = {code for item in model.get("tc", []) for code in item.get("reqs", [])}
    lines.append(f"Requirements in cases: {len(reqs)}")
    if coverage:
        lines.append(f"Requirement coverage: {coverage['covered']} of {coverage['total']}")
        if coverage["uncovered"]:
            lines.append(f"  without cases: {', '.join(coverage['uncovered'])}")
        if coverage["deferred"]:
            lines.append(f"  deferred (deferred.json): {len(coverage['deferred'])}")
    if problems:
        lines.append(f"Problems ({len(problems)}):")
        lines.extend(f"  - {problem}" for problem in problems)
    else:
        lines.append("No problems.")
    return "\n".join(lines)
