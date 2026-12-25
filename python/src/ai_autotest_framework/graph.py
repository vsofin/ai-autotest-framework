"""State graph support for the ATF text model.

A graph file (`*.graph.md`) declares states (nodes) and explicit transitions
(edges).  Menu transitions are synthesized from node ``menu`` labels: every
node that can show the main menu can be reached from every such node in one
click.  Tables attach to nodes via ``node:`` + ``kind: positive|negative``.
Scenario links (`-> link: node | table.tcN, ...`) expand a branch into a chain
of e2e scenarios; link chains are limited to two redirects.
"""

from __future__ import annotations

import re
from collections import deque
from copy import deepcopy
from typing import Any

from .keys import key_of, resolve_keys, slug
from .page_ast import page_file_stem
from .text_model import (
    _parse_data_token,
    _split_data_suffix,
    _split_explicit_id,
)

GRAPH_ID_RE = re.compile(r"^[a-z0-9]+([._-][a-z0-9]+)*$")
MAX_LINKS = 2
TABLE_KINDS = ("positive", "negative")


def parse_graph_file(source: str, file_label: str) -> dict[str, Any]:
    """Parse one `*.graph.md` file."""
    problems: list[str] = []
    graph_id = ""
    start = ""
    after_auth = ""
    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    current_node: dict[str, Any] | None = None
    current_edge: dict[str, Any] | None = None

    def bool_value(raw: str) -> bool:
        return str(raw).strip().lower() in ("1", "true", "yes", "on")

    for index, raw in enumerate(re.sub(r"\r\n?", "\n", source).split("\n")):
        line_num = index + 1
        where = f"{file_label}:{line_num}"
        trimmed = raw.strip()
        if not trimmed or trimmed.startswith("//") or trimmed.startswith("<!--"):
            continue
        if trimmed.startswith("# "):
            match = re.match(r"^#\s+graph:\s*(.+)$", trimmed)
            if not match:
                problems.append(f'{where}: expected header "# graph: <id>"')
                continue
            graph_id = match.group(1).strip()
            if not GRAPH_ID_RE.match(graph_id):
                problems.append(f'{where}: invalid graph id "{graph_id}"')
            current_node = current_edge = None
            continue
        if trimmed.startswith("## "):
            match = re.match(r"^##\s+(node|edge):\s*(.+)$", trimmed)
            if not match:
                problems.append(f'{where}: expected "## node: <id>" or "## edge: <id>"')
                current_node = current_edge = None
                continue
            kind, item_id = match.group(1), match.group(2).strip()
            if kind == "node":
                if not GRAPH_ID_RE.match(item_id):
                    problems.append(f'{where}: invalid node id "{item_id}"')
                current_node = {"id": item_id, "title": item_id, "url": "", "menu": "", "menuSource": None, "start": False, "afterAuth": False, "line": line_num}
                nodes.append(current_node)
                current_edge = None
            else:
                if not GRAPH_ID_RE.match(item_id):
                    problems.append(f'{where}: invalid edge id "{item_id}"')
                current_edge = {"id": item_id, "source": "", "target": "", "steps": [], "line": line_num}
                edges.append(current_edge)
                current_node = None
            continue
        if current_node is not None:
            meta = re.match(r"^([a-z][a-z-]*):\s*(.*)$", trimmed, re.IGNORECASE)
            if not meta:
                problems.append(f'{where}: expected node field "key: value"')
                continue
            key, value = meta.group(1).lower(), meta.group(2).strip()
            if key == "title":
                current_node["title"] = value
            elif key == "url":
                current_node["url"] = value
            elif key == "menu":
                current_node["menu"] = value
            elif key in ("menu-source", "menuSource"):
                current_node["menuSource"] = bool_value(value)
            elif key == "start":
                current_node["start"] = bool_value(value)
            elif key in ("after-auth", "afterAuth"):
                current_node["afterAuth"] = bool_value(value)
            else:
                problems.append(f'{where}: unknown node field "{key}"')
            continue
        if current_edge is not None:
            if trimmed.startswith("- "):
                before_data, raw_data = _split_data_suffix(trimmed[2:])
                text, explicit_id = _split_explicit_id(before_data)
                if not text:
                    problems.append(f"{where}: empty edge step text")
                    continue
                data = _parse_data_token(raw_data, where, problems) if raw_data is not None else None
                current_edge["steps"].append({"text": text, "override": explicit_id, "data": data, "line": line_num, "expects": []})
                continue
            meta = re.match(r"^([a-z][a-z-]*):\s*(.*)$", trimmed, re.IGNORECASE)
            if meta:
                key, value = meta.group(1).lower(), meta.group(2).strip()
                if key == "from":
                    current_edge["source"] = value
                elif key == "to":
                    current_edge["target"] = value
                else:
                    problems.append(f'{where}: unknown edge field "{key}"')
                continue
            problems.append(f'{where}: expected edge field "from:/to:" or step "- ..."')
            continue
        meta = re.match(r"^([a-z][a-z-]*):\s*(.*)$", trimmed, re.IGNORECASE)
        if meta:
            key, value = meta.group(1).lower(), meta.group(2).strip()
            if key == "start":
                start = value
            elif key in ("after-auth", "afterAuth"):
                after_auth = value
            else:
                problems.append(f'{where}: unknown graph field "{key}"')
            continue
        problems.append(f'{where}: unexpected line "{trimmed}"')

    if not graph_id:
        problems.append(f'{file_label}: missing header "# graph: <id>"')
        return {"graph": None, "problems": problems}

    start_nodes = [node["id"] for node in nodes if node.get("start")]
    if start:
        if start_nodes and start not in start_nodes:
            problems.append(f'{file_label}: graph start "{start}" conflicts with node start flags {start_nodes}')
        start = start_nodes[0] if start_nodes else start
    elif start_nodes:
        start = start_nodes[0]
    if not start:
        problems.append(f'{file_label}: graph start node is not defined (use "start: <node>" or "start: true" on a node)')
    elif start not in {node["id"] for node in nodes}:
        problems.append(f'{file_label}: start node "{start}" is not declared')

    auth_nodes = [node["id"] for node in nodes if node.get("afterAuth")]
    if after_auth:
        if auth_nodes and after_auth not in auth_nodes:
            problems.append(f'{file_label}: after-auth "{after_auth}" conflicts with node after-auth flags {auth_nodes}')
        after_auth = auth_nodes[0] if auth_nodes else after_auth
    elif auth_nodes:
        after_auth = auth_nodes[0]
    if after_auth and after_auth not in {node["id"] for node in nodes}:
        problems.append(f'{file_label}: after-auth node "{after_auth}" is not declared')

    node_ids = {node["id"] for node in nodes}
    for node in nodes:
        if not node.get("url"):
            problems.append(f'{file_label}: node "{node["id"]}" has no url')
        if node.get("menuSource") is None:
            # The resolved graph start can show the main menu even when the node
            # itself carries no `start: true` flag.
            node["menuSource"] = bool(node.get("menu")) or node["id"] == start
    for edge in edges:
        if not edge.get("source") or not edge.get("target"):
            problems.append(f'{file_label}: edge "{edge["id"]}" requires from: and to:')
        for end in (edge.get("source"), edge.get("target")):
            if end and end not in node_ids:
                problems.append(f'{file_label}: edge "{edge["id"]}" refers to unknown node "{end}"')
        if not edge.get("steps"):
            problems.append(f'{file_label}: edge "{edge["id"]}" has no steps')

    seen_nodes: set[str] = set()
    for node in nodes:
        if node["id"] in seen_nodes:
            problems.append(f'{file_label}: duplicate node "{node["id"]}"')
        seen_nodes.add(node["id"])
    seen_edges: set[str] = set()
    for edge in edges:
        if edge["id"] in seen_edges:
            problems.append(f'{file_label}: duplicate edge "{edge["id"]}"')
        seen_edges.add(edge["id"])

    return {
        "graph": {"id": graph_id, "start": start, "afterAuth": after_auth, "nodes": nodes, "edges": edges, "file": file_label},
        "problems": problems,
    }


def _url_template_matches(url: str, template: str) -> bool:
    """Match a concrete route against a node URL template."""
    if not template:
        return False
    pattern = re.escape(template)
    pattern = re.sub(r"\\:([A-Za-z_][A-Za-z0-9_]*)", r"[^/?#]+", pattern)
    pattern = re.sub(r"\\\{([A-Za-z_][A-Za-z0-9_]*)\\\}", r"[^/?#]+", pattern)
    return bool(re.fullmatch(pattern, url))


def _route_steps(edge: dict[str, Any]) -> list[dict[str, Any]]:
    return deepcopy(edge.get("steps", []))


def _shortest_route(nodes: list[dict[str, Any]], edges: list[dict[str, Any]], source: str, target: str) -> list[dict[str, Any]] | None:
    if source == target:
        return []
    adjacency: dict[str, list[tuple[str, dict[str, Any]]]] = {node["id"]: [] for node in nodes}
    for edge in sorted(edges, key=lambda item: item.get("order", 0)):
        adjacency.setdefault(edge["source"], []).append((edge["target"], edge))
    queue = deque([source])
    previous: dict[str, tuple[str, dict[str, Any]]] = {}
    seen = {source}
    while queue:
        current = queue.popleft()
        if current == target:
            break
        for nxt, edge in adjacency.get(current, []):
            if nxt in seen:
                continue
            seen.add(nxt)
            previous[nxt] = (current, edge)
            queue.append(nxt)
    if target not in previous:
        return None
    route: list[dict[str, Any]] = []
    current = target
    while current != source:
        prev, edge = previous[current]
        route.append(edge)
        current = prev
    route.reverse()
    return route


def attach_graph_model(
    graph: dict[str, Any],
    tables: list[dict[str, Any]],
    cases: list[dict[str, Any]],
    *,
    file_label: str = "graph",
) -> tuple[list[str], dict[str, Any]]:
    """Validate and attach graph metadata, routes and generated executions to a model."""
    problems: list[str] = []
    nodes = graph.get("nodes", [])
    node_by_id = {node["id"]: node for node in nodes}
    start = graph.get("start", "")
    after_auth = graph.get("afterAuth", "")

    # Unique URL templates per node.
    urls: dict[str, str] = {}
    for node in nodes:
        url = str(node.get("url") or "")
        if url in urls:
            problems.append(f'{file_label}: nodes "{urls[url]}" and "{node["id"]}" have the same URL template "{url}"')
        else:
            urls[url] = node["id"]

    # Attach tables to nodes and validate table metadata.
    tables_by_id = {table["id"]: table for table in tables}
    tables_by_node: dict[str, list[dict[str, Any]]] = {node["id"]: [] for node in nodes}
    graph_tables: list[dict[str, Any]] = []
    for table in tables:
        node_id = table.get("node")
        kind = str(table.get("kind") or "").lower()
        if not node_id and not kind:
            # Legacy table outside the state graph; kept for gradual migration.
            continue
        if not node_id:
            problems.append(f'{file_label}: table "{table["id"]}" has kind without node: field')
            continue
        if node_id not in node_by_id:
            problems.append(f'{file_label}: table "{table["id"]}" refers to unknown node "{node_id}"')
            continue
        if kind not in TABLE_KINDS:
            problems.append(f'{file_label}: table "{table["id"]}" must declare kind: positive or kind: negative')
        else:
            table["kind"] = kind
        node = node_by_id[node_id]
        table["node"] = node_id
        table["states"] = [{"title": node.get("title") or node_id, "url": node.get("url") or ""}]
        table["path"] = [node.get("title") or node_id]
        tables_by_node[node_id].append(table)
        graph_tables.append(table)

    if start and tables_by_node.get(start):
        problems.append(f'{file_label}: start node "{start}" must have no decision tables')
    for node_id, node_tables in tables_by_node.items():
        if not node_tables:
            continue
        kinds = {table.get("kind") for table in node_tables}
        if "positive" not in kinds or "negative" not in kinds:
            problems.append(
                f'{file_label}: node "{node_id}" must have at least one positive and one negative decision table'
            )

    # Build explicit edges; mark menu-source/targets and synthesize menu edges.
    explicit_edges = graph.get("edges", [])
    for index, edge in enumerate(explicit_edges):
        edge["order"] = index
        edge["auto"] = False
    order = len(explicit_edges)
    menu_targets = [node for node in nodes if str(node.get("menu") or "").strip()]
    auto_edges: list[dict[str, Any]] = []
    for source in nodes:
        if not source.get("menuSource"):
            continue
        for target in menu_targets:
            if target["id"] == source["id"]:
                continue
            label = str(target.get("menu") or target.get("title") or target["id"])
            auto_edges.append(
                {
                    "id": f"menu-{source['id']}-{target['id']}",
                    "source": source["id"],
                    "target": target["id"],
                    "steps": [
                        {
                            "text": f"открыть в главном меню раздел {label}",
                            "override": f"open-menu-{target['id']}",
                            "data": None,
                            "expects": [],
                        }
                    ],
                    "auto": True,
                    "order": order,
                }
            )
            order += 1
    all_edges = [*explicit_edges, *auto_edges]
    # Resolve action keys for all edge steps in deterministic order.
    flat_steps = [step for edge in all_edges for step in edge.get("steps", [])]
    keys, key_problems = resolve_keys([{"text": step.get("text"), "override": step.get("override")} for step in flat_steps])
    for problem in key_problems:
        problems.append(f"{file_label}: {problem}")
    cursor = 0
    for edge in all_edges:
        for step in edge.get("steps", []):
            step["id"] = keys[cursor]
            cursor += 1
    graph["edges"] = all_edges
    graph["nodes"] = nodes
    graph["start"] = start
    graph["afterAuth"] = after_auth

    # Validate edge endpoints after auto edges were added.
    for edge in all_edges:
        if edge["source"] not in node_by_id or edge["target"] not in node_by_id:
            problems.append(f'{file_label}: edge "{edge["id"]}" refers to an unknown node')

    # Shortest route from start to every node.
    routes: dict[str, list[dict[str, Any]]] = {}
    for node in nodes:
        route = _shortest_route(nodes, all_edges, start, node["id"])
        if route is None:
            if tables_by_node.get(node["id"]):
                problems.append(f'{file_label}: node "{node["id"]}" is unreachable from start node "{start}"')
            routes[node["id"]] = []
        else:
            routes[node["id"]] = route

    # Case index and link validation.
    case_by_id = {case["id"]: case for case in cases}
    case_node = {case["id"]: tables_by_id.get(case["table"], {}).get("node", "") for case in cases}
    for case in cases:
        links = case.get("links") or []
        for link in links:
            target_node = link.get("node")
            if target_node not in node_by_id:
                problems.append(f'{file_label}: case "{case["id"]}" links to unknown node "{target_node}"')
                link["_valid"] = False
                continue
            target_cases = link.get("cases") or []
            if not target_cases:
                target_cases = [item["id"] for item in cases if case_node.get(item["id"]) == target_node]
                link["cases"] = target_cases
            resolved = []
            for case_id in target_cases:
                target_case = case_by_id.get(case_id)
                if target_case is None:
                    problems.append(f'{file_label}: case "{case["id"]}" links to unknown case "{case_id}"')
                    continue
                if case_node.get(case_id) != target_node:
                    problems.append(
                        f'{file_label}: case "{case["id"]}" links to case "{case_id}" not attached to node "{target_node}"'
                    )
                    continue
                resolved.append(case_id)
            link["cases"] = resolved
            link["_valid"] = bool(resolved)
            # Link route must exist from this case's node to the target node.
            if _shortest_route(nodes, all_edges, case_node.get(case["id"], ""), target_node) is None:
                problems.append(
                    f'{file_label}: case "{case["id"]}" cannot reach link target node "{target_node}" from '
                    f'"{case_node.get(case["id"], "")}"'
                )
                link["_valid"] = False

    # Expand every branch into one or more concrete e2e executions.
    executions: list[dict[str, Any]] = []

    def case_steps(case_id: str) -> list[dict[str, Any]]:
        return deepcopy(case_by_id[case_id].get("steps", []))

    def route_steps_between(source: str, target: str) -> list[dict[str, Any]] | None:
        route = _shortest_route(nodes, all_edges, source, target)
        if route is None:
            return None
        return [step for edge in route for step in _route_steps(edge)]

    def make_execution(source_table_id: str, source_case_id: str, segments: list[dict[str, Any]], used_links: int) -> None:
        chain_cases = [case_by_id[item["case_id"]] for item in segments]
        reqs: list[str] = []
        tags: list[str] = []
        epics: list[str] = []
        features: list[str] = []
        roles: list[str] = []
        for item in chain_cases:
            for value in item.get("reqs", []):
                if value not in reqs:
                    reqs.append(value)
            for value in item.get("tags", []):
                if value not in tags:
                    tags.append(value)
            for value in item.get("epics", []):
                if value not in epics:
                    epics.append(value)
            for value in item.get("features", []):
                if value not in features:
                    features.append(value)
            for value in item.get("roles", []):
                if value not in roles:
                    roles.append(value)
        chain_names = [item["case_id"] for item in segments]
        suffix = ""
        if len(chain_names) > 1:
            suffix = "__then_" + "_".join(slug(name) for name in chain_names[1:])
        base_name = f"test_{slug(source_case_id.replace('.', '_'))}{('_' + slug(chain_cases[0].get('title', ''))).rstrip('_')}{('_' + suffix).rstrip('_')}"
        # Deterministic, collision-safe test name.
        existing = {execution["name"] for execution in executions}
        name = re.sub(r"[^A-Za-z0-9_]", "_", base_name)
        if not name or name[0].isdigit():
            name = f"_{name}"
        candidate = name
        index = 2
        while candidate in existing:
            candidate = f"{name}_{index}"
            index += 1
        source_case = case_by_id[source_case_id]
        title = source_case.get("title", "")
        if len(chain_names) > 1:
            title = f"{title} → " + " → ".join(case_by_id[cid].get("title", cid) for cid in chain_names[1:])
        execution_id = " → ".join(chain_names)
        node_sequence = [item["node"] for item in segments]
        executions.append(
            {
                "id": execution_id,
                "name": candidate,
                "table": source_table_id,
                "sourceCase": source_case_id,
                "caseIds": chain_names,
                "segments": segments,
                "title": title,
                "reqs": reqs,
                "tags": tags,
                "epics": epics,
                "features": features,
                "roles": roles or ["user"],
                "links": used_links,
                "path": [node_by_id[node_id].get("title") or node_id for node_id in node_sequence],
                "states": [{"title": node_by_id[node_id].get("title") or node_id, "url": node_by_id[node_id].get("url") or ""} for node_id in node_sequence],
            }
        )

    def expand_case(
        source_table_id: str,
        source_case_id: str,
        current_case_id: str,
        current_node: str,
        segments: list[dict[str, Any]],
        used_links: int,
    ) -> None:
        case = case_by_id[current_case_id]
        links = [link for link in (case.get("links") or []) if link.get("_valid", True)]
        if not links:
            make_execution(source_table_id, source_case_id, segments, used_links)
            return
        for link in links:
            target_node = link.get("node")
            if used_links >= MAX_LINKS:
                problems.append(
                    f'{file_label}: link chain from "{source_case_id}" exceeds {MAX_LINKS} redirects at node "{target_node}"'
                )
                continue
            route_steps = route_steps_between(current_node, target_node)
            if route_steps is None:
                problems.append(f'{file_label}: no route from "{current_node}" to link target node "{target_node}"')
                continue
            for target_case_id in link.get("cases", []):
                next_segments = [
                    *segments,
                    {
                        "node": target_node,
                        "case_id": target_case_id,
                        "routeSteps": deepcopy(route_steps),
                    },
                ]
                target_case = case_by_id[target_case_id]
                if target_case.get("links"):
                    expand_case(
                        source_table_id,
                        source_case_id,
                        target_case_id,
                        target_node,
                        next_segments,
                        used_links + 1,
                    )
                else:
                    make_execution(source_table_id, source_case_id, next_segments, used_links + 1)

    for table in graph_tables:
        node_id = table.get("node")
        if not node_id:
            continue
        start_route = [step for edge in routes.get(node_id, []) for step in _route_steps(edge)]
        for case in sorted((item for item in cases if item["table"] == table["id"]), key=lambda item: item.get("num", 0)):
            segments = [{"node": node_id, "case_id": case["id"], "routeSteps": deepcopy(start_route)}]
            if case.get("links"):
                expand_case(table["id"], case["id"], case["id"], node_id, segments, 0)
            else:
                make_execution(table["id"], case["id"], segments, 0)

    for case in cases:
        for link in case.get("links") or []:
            link.pop("_valid", None)
    # Page Object keys are merged across every table of a chain (and with the
    # graph transitions). Two tables that declare the same key would silently
    # override each other in the generated spec, so reject such a model.
    table_keys: dict[str, tuple[set[str], set[str]]] = {}
    for table in tables:
        actions: set[str] = set()
        checks: set[str] = set()
        for item in cases:
            if item.get("table") != table["id"]:
                continue
            for step in item.get("steps", []):
                actions.add(key_of(step))
                for expectation in step.get("expects", []):
                    checks.add(key_of(expectation))
        table_keys[table["id"]] = (actions, checks)

    graph_action_keys = {key_of(step) for edge in all_edges for step in edge.get("steps", [])}
    graph_check_keys = {
        key_of(expectation)
        for edge in all_edges
        for step in edge.get("steps", [])
        for expectation in step.get("expects", [])
    }

    for table in graph_tables:
        actions, checks = table_keys.get(table["id"], (set(), set()))
        for key in sorted(actions & graph_action_keys):
            problems.append(
                f'{file_label}: action key "{key}" of table "{table["id"]}" collides with a graph transition step; '
                "add an explicit #id to the table step"
            )
        for key in sorted(checks & graph_check_keys):
            problems.append(
                f'{file_label}: check key "{key}" of table "{table["id"]}" collides with a graph transition expectation; '
                "add an explicit #id to the expectation"
            )

    graph["routes"] = {node_id: [edge["id"] for edge in route] for node_id, route in routes.items()}
    graph["startUrl"] = node_by_id.get(start, {}).get("url", "")
    graph["afterAuth"] = after_auth
    graph["edgeSteps"] = [
        {"text": step["text"], "id": step["id"], "data": step.get("data")}
        for step in flat_steps
    ]
    return problems, {"graph": graph, "executions": executions}


def graph_page_id(graph: dict[str, Any]) -> str:
    """Page Object module stem of the state graph: its transition (route) actions."""
    return page_file_stem(f"{graph.get('id', 'graph')}_graph")


def route_keys_by_case(model: dict[str, Any]) -> dict[str, dict[str, list[str]]]:
    """Route-step keys required by every case.

    Each segment of each execution that runs the case contributes its
    transition steps. These keys live in the graph Page Object, not in the
    table Page Object, so every gate has to check both before it may call a
    case automated.
    """
    collected: dict[str, tuple[set[str], set[str]]] = {}
    for execution in model.get("executions") or []:
        for segment in execution.get("segments", []):
            case_id = segment.get("case_id")
            if not case_id:
                continue
            actions, checks = collected.setdefault(case_id, (set(), set()))
            for step in segment.get("routeSteps", []):
                actions.add(key_of(step))
                for expectation in step.get("expects", []):
                    checks.add(key_of(expectation))
    return {
        case_id: {"actions": sorted(actions), "checks": sorted(checks)}
        for case_id, (actions, checks) in collected.items()
    }
