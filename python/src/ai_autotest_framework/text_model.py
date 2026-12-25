"""Compact text format of the test model (`*.model.md`), optimized for LLM and git PR.

1 file = 1 table (screen/section). Grammar:

    # table: <table.id>
    title: <table title>                # optional
    role: <role>[, <role2>]
    tags: <tag1>, <tag2>                # optional
    path: /cabinet -> /takt/:id         # or: Cabinet (/cabinet) -> Takt (/takt/:id)

    ## tc1: <description> [REQ-A-01, REQ-A-02] @tag
    - <step text> [#explicit-id] [| "literal" or Data.fn(...)]
      => <expectation text> [#explicit-id] [REQ-A-01] [| "literal" or Data.fn(...)]
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .data import GENERATORS
from .keys import is_redundant_id, resolve_keys
from .requirements import REQUIREMENT_CODE, epic_of

STEPS_MAX = 25
TABLE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*(\.[a-z0-9_-]+)*$")
DATA_CALL_RE = re.compile(r"^Data\.([a-z][a-z0-9_]*)\(\s*[^()]*\)$")
EXPLICIT_ID_RE = re.compile(r"\s+#([a-z][a-z0-9_-]*)$")
TRAILING_REQS_RE = re.compile(r"\s+\[([^\]]+)\]$")


def is_data_call(text: str | None) -> bool:
    return bool(DATA_CALL_RE.match(str(text or "").strip()))


def _data_call_name(text: str) -> str | None:
    match = DATA_CALL_RE.match(text.strip())
    return match.group(1) if match else None


def _parse_data_token(
    raw: str,
    where: str,
    problems: list[str],
    generators: set[str] | frozenset[str] = GENERATORS,
) -> str | None:
    trimmed = raw.strip()
    if not trimmed:
        return None
    if trimmed.startswith('"'):
        try:
            parsed = json.loads(trimmed)
            if isinstance(parsed, str):
                return parsed
        except ValueError:
            problems.append(f"{where}: invalid data string {trimmed}")
            return trimmed
    call = _data_call_name(trimmed)
    if call:
        if call not in generators:
            problems.append(f"{where}: unknown data generator Data.{call}")
        return trimmed
    return trimmed


def _format_data_token(data: str) -> str:
    return data.strip() if is_data_call(data) else json.dumps(data, ensure_ascii=False)


def _split_data_suffix(line: str) -> tuple[str, str | None]:
    index = line.rfind(" | ")
    if index < 0:
        return line.strip(), None
    return line[:index].strip(), line[index + 3 :].strip()


def _split_trailing_reqs(text: str) -> tuple[str, list[str]]:
    match = TRAILING_REQS_RE.search(text)
    if not match:
        return text, []
    tokens = [token.strip() for token in re.split(r"[\s,]+", match.group(1)) if token.strip()]
    if not tokens or not all(REQUIREMENT_CODE.match(token) for token in tokens):
        return text, []
    return text[: match.start()].strip(), tokens


def _split_explicit_id(text: str) -> tuple[str, str | None]:
    match = EXPLICIT_ID_RE.search(text)
    if not match:
        return text, None
    return text[: match.start()].strip(), match.group(1)


def _parse_states_line(raw: str) -> list[dict[str, str]]:
    if not raw.strip():
        return []
    states: list[dict[str, str]] = []
    for part in re.split(r"\s*->\s*", raw):
        part = part.strip()
        if not part:
            continue
        with_title = re.match(r"^(.*?)\s*\(([^()]+)\)$", part)
        if with_title:
            title = with_title.group(1).strip() or with_title.group(2).strip()
            states.append({"title": title, "url": with_title.group(2).strip()})
        else:
            states.append({"title": part, "url": part})
    return states


def parse_text_model_file(
    source: str,
    file_label: str,
    *,
    requirements: dict[str, dict[str, Any]] | None = None,
    catalog: dict[str, Any] | None = None,
    generators: set[str] | frozenset[str] | None = None,
) -> dict[str, Any]:
    """Parse one `*.model.md` file into a table and the canonical IR cases."""
    generators = generators if generators is not None else GENERATORS
    problems: list[str] = []
    lines = re.sub(r"\r\n?", "\n", source).split("\n")

    table_id = ""
    table_title = ""
    node_id = ""
    table_kind = ""
    roles: list[str] = []
    table_tags: list[str] = []
    states: list[dict[str, str]] = []
    sheet_name = ""

    raw_cases: list[dict[str, Any]] = []
    current_case: dict[str, Any] | None = None
    current_step: dict[str, Any] | None = None

    for index, raw in enumerate(lines):
        line_num = index + 1
        where = f"{file_label}:{line_num}"
        trimmed = raw.strip()
        if not trimmed or trimmed.startswith("//") or trimmed.startswith("<!--"):
            continue

        if trimmed.startswith("# "):
            match = re.match(r"^#\s+table:\s*(.+)$", trimmed)
            if not match:
                problems.append(f'{where}: expected header "# table: <id>"')
                continue
            table_id = match.group(1).strip()
            if not TABLE_ID_RE.match(table_id):
                problems.append(f'{where}: invalid table id "{table_id}"')
            continue

        if trimmed.startswith("## "):
            match = re.match(r"^##\s+tc(\d+)(?::\s*(.*))?$", trimmed)
            if not match:
                problems.append(f'{where}: expected case header "## tcN: <description> [REQ-...]"')
                current_case = None
                current_step = None
                continue
            num = int(match.group(1))
            rest = (match.group(2) or "").strip()
            tags: list[str] = []
            while True:
                tag_match = re.search(r"(?:^|\s+)@([a-z0-9_-]+)$", rest, re.IGNORECASE)
                if not tag_match:
                    break
                tags.insert(0, tag_match.group(1).lower())
                rest = rest[: tag_match.start()].strip()
            title, reqs = _split_trailing_reqs(rest)
            if not reqs:
                problems.append(f"{where}: case tc{num} has no requirement codes in [CODE, ...]")
            current_case = {
                "num": num,
                "title": title,
                "reqs": reqs,
                "tags": list(dict.fromkeys([*table_tags, *tags])),
                "line": line_num,
                "steps": [],
                "links": [],
            }
            raw_cases.append(current_case)
            current_step = None
            continue

        if current_case is None:
            meta = re.match(r"^([a-z]+):\s*(.*)$", trimmed, re.IGNORECASE)
            if meta:
                key = meta.group(1).lower()
                val = meta.group(2).strip()
                if key == "title":
                    table_title = val
                elif key == "sheet":
                    sheet_name = val
                elif key == "node":
                    node_id = val
                elif key in ("kind", "table-kind", "table_kind"):
                    table_kind = val.strip().lower()
                elif key in ("role", "roles"):
                    roles = [item.strip().lower() for item in val.split(",") if item.strip()]
                elif key == "tags":
                    table_tags = [item.strip().lower() for item in val.split(",") if item.strip()]
                elif key == "path":
                    states = _parse_states_line(val)
                else:
                    problems.append(f'{where}: unknown table field "{key}"')
                continue
            problems.append(f'{where}: unexpected line outside a case "{trimmed}"')
            continue

        if trimmed.startswith("->"):
            if current_case is None:
                problems.append(f'{where}: scenario link without a case')
                continue
            match = re.match(r"^->\s*link:\s*(.+)$", trimmed)
            if not match:
                problems.append(f'{where}: expected "-> link: <node> [| <case-id>, ...]"')
                continue
            raw_link = match.group(1).strip()
            node_part, _, cases_part = raw_link.partition("|")
            target_node = node_part.strip()
            target_cases = [item.strip() for item in cases_part.split(",") if item.strip()] if cases_part else []
            if not target_node:
                problems.append(f"{where}: link requires a target node")
                continue
            current_case["links"].append({"node": target_node, "cases": target_cases, "line": line_num})
            continue

        if trimmed.startswith("- "):
            before_data, raw_data = _split_data_suffix(trimmed[2:])
            text, explicit_id = _split_explicit_id(before_data)
            if not text:
                problems.append(f"{where}: empty step text")
                continue
            if explicit_id and is_redundant_id(text, explicit_id):
                problems.append(f"{where}: explicit key #{explicit_id} duplicates the text slug - not needed")
            data = _parse_data_token(raw_data, where, problems, generators) if raw_data is not None else None
            current_step = {
                "text": text,
                "override": explicit_id,
                "data": data,
                "line": line_num,
                "expects": [],
            }
            current_case["steps"].append(current_step)
            continue

        if trimmed.startswith("=> "):
            if current_step is None:
                problems.append(f'{where}: expectation "=>" without a preceding "-" step')
                continue
            before_data, raw_data = _split_data_suffix(trimmed[3:])
            before_reqs, reqs = _split_trailing_reqs(before_data)
            text, explicit_id = _split_explicit_id(before_reqs)
            if not text:
                problems.append(f"{where}: empty expectation text")
                continue
            if explicit_id and is_redundant_id(text, explicit_id):
                problems.append(f"{where}: explicit key #{explicit_id} duplicates the text slug - not needed")
            data = _parse_data_token(raw_data, where, problems, generators) if raw_data is not None else None
            current_step["expects"].append(
                {"text": text, "override": explicit_id, "data": data, "reqs": reqs, "line": line_num}
            )
            continue

        problems.append(f'{where}: expected a step "- ..." or an expectation "=> ..."')

    if not table_id:
        problems.append(f'{file_label}: missing header "# table: <id>"')
        return {"table": None, "cases": [], "problems": problems}
    if not roles:
        problems.append(f'{file_label}: table role not specified (field "role:")')

    seen_nums: set[int] = set()
    for item in raw_cases:
        where = f"{file_label}:{item['line']}"
        if item["num"] in seen_nums:
            problems.append(f"{where}: duplicate case tc{item['num']}")
        seen_nums.add(item["num"])
        if not item["steps"]:
            problems.append(f"{where}: case tc{item['num']} has no steps")
        if len(item["steps"]) > STEPS_MAX:
            problems.append(f"{where}: case tc{item['num']} has {len(item['steps'])} steps (max {STEPS_MAX})")
        total_expects = sum(len(step["expects"]) for step in item["steps"])
        if not total_expects:
            problems.append(f"{where}: case tc{item['num']} has no expectations (=>)")

        case_req_set = set(item["reqs"])
        if requirements is not None:
            for code in item["reqs"]:
                if code not in requirements:
                    problems.append(f"{where}: requirement {code} not found in the requirements catalog")
        for step in item["steps"]:
            for exp in step["expects"]:
                for code in exp["reqs"]:
                    if code not in case_req_set:
                        problems.append(
                            f"{file_label}:{exp['line']}: expectation references {code}, "
                            f"which is not in the header of tc{item['num']}"
                        )

    all_actions = [step for item in raw_cases for step in item["steps"]]
    all_checks = [exp for item in raw_cases for step in item["steps"] for exp in step["expects"]]
    action_keys, action_problems = resolve_keys(
        [{"text": step["text"], "override": step["override"]} for step in all_actions]
    )
    check_keys, check_problems = resolve_keys(
        [{"text": exp["text"], "override": exp["override"]} for exp in all_checks]
    )
    for problem in [*action_problems, *check_problems]:
        problems.append(f"{file_label}: {problem}")

    def unique(items: list[str | None]) -> list[str]:
        result: list[str] = []
        for item in items:
            if item and item not in result:
                result.append(item)
        return result

    def resolve_req_meta(codes: list[str]) -> tuple[list[str], list[str]]:
        epics: list[str] = []
        features: list[str] = []
        for code in codes:
            rec = (requirements or {}).get(code)
            if rec:
                epics.append(rec.get("epicName") or rec.get("epic"))
                features.append(rec.get("featureName") or rec.get("feature"))
            else:
                epic = epic_of(code)
                cat_epic = ((catalog or {}).get("epics") or {}).get(epic)
                epics.append((cat_epic or {}).get("name", epic))
        return unique(epics), unique(features)

    all_table_reqs = unique([code for item in raw_cases for code in item["reqs"]])
    table_epics, table_features = resolve_req_meta(all_table_reqs)
    sheet = sheet_name or (roles[0] if roles else "")
    table_path = [state["title"] for state in states]

    table = {
        "id": table_id,
        "title": table_title or f"Table: {table_id}",
        "node": node_id or None,
        "kind": table_kind or None,
        "sheet": sheet,
        "epic": table_epics[0] if len(table_epics) == 1 else None,
        "feature": table_features[0] if len(table_features) == 1 else None,
        "epics": table_epics,
        "features": table_features,
        "roles": roles,
        "tags": table_tags,
        "path": table_path,
        "states": states,
    }

    action_index = 0
    check_index = 0
    cases: list[dict[str, Any]] = []
    for raw_case in raw_cases:
        steps: list[dict[str, Any]] = []
        for step in raw_case["steps"]:
            step_id = action_keys[action_index]
            action_index += 1
            expects: list[dict[str, Any]] = []
            for exp in step["expects"]:
                exp_id = check_keys[check_index]
                check_index += 1
                record: dict[str, Any] = {"text": exp["text"], "id": exp_id}
                if exp["data"] is not None:
                    record["data"] = exp["data"]
                if exp["reqs"]:
                    record["reqs"] = exp["reqs"]
                expects.append(record)
            steps.append({"text": step["text"], "id": step_id, "data": step["data"], "expects": expects})
        epics, features = resolve_req_meta(raw_case["reqs"])
        cases.append(
            {
                "id": f"{table_id}.tc{raw_case['num']}",
                "num": raw_case["num"],
                "table": table_id,
                "node": node_id or None,
                "links": raw_case.get("links", []),
                "title": raw_case["title"],
                "sheet": sheet,
                "epic": epics[0] if epics else None,
                "feature": features[0] if features else None,
                "reqs": raw_case["reqs"],
                "epics": epics,
                "features": features,
                "stories": raw_case["reqs"],
                "roles": roles,
                "tags": raw_case["tags"],
                "steps": steps,
                "path": table_path,
            }
        )

    return {"table": table, "cases": cases, "problems": problems}


def load_text_model_dir(
    directory: str,
    *,
    requirements: dict[str, dict[str, Any]] | None = None,
    catalog: dict[str, Any] | None = None,
    deferred: set[str] | None = None,
    generators: set[str] | frozenset[str] | None = None,
) -> dict[str, Any]:
    tables: list[dict[str, Any]] = []
    cases: list[dict[str, Any]] = []
    problems: list[str] = []
    deferred = deferred or set()

    path = Path(directory)
    if not path.exists():
        problems.append(f"text model directory not found: {directory}")
        return {"model": {"format": "text", "tables": tables, "tc": cases}, "problems": problems}

    files = sorted((p for p in path.iterdir() if p.is_file() and p.name.endswith(".model.md")), key=lambda p: p.name)
    seen_tables: set[str] = set()
    for file in files:
        parsed = parse_text_model_file(
            file.read_text(encoding="utf-8"),
            file.name,
            requirements=requirements,
            catalog=catalog,
            generators=generators,
        )
        problems.extend(parsed["problems"])
        table = parsed["table"]
        if not table:
            continue
        if table["id"] in seen_tables:
            problems.append(f'{file.name}: duplicate table "{table["id"]}"')
            continue
        seen_tables.add(table["id"])
        tables.append(table)
        cases.extend(parsed["cases"])

    graph_files = sorted((p for p in path.iterdir() if p.is_file() and p.name.endswith(".graph.md")), key=lambda p: p.name)
    graph = None
    executions: list[dict[str, Any]] = []
    if graph_files:
        if len(graph_files) > 1:
            problems.append(f"only one graph file is supported in {directory}; found {len(graph_files)}")
        from .graph import attach_graph_model, parse_graph_file

        parsed_graph = parse_graph_file(graph_files[0].read_text(encoding="utf-8"), graph_files[0].name)
        problems.extend(parsed_graph["problems"])
        graph = parsed_graph["graph"]
        if graph is not None:
            graph_problems, attached = attach_graph_model(graph, tables, cases, file_label=graph_files[0].name)
            problems.extend(graph_problems)
            graph = attached["graph"]
            executions = attached["executions"]

    if requirements is not None:
        covered = {code for item in cases for code in item["reqs"]}
        for code, req in requirements.items():
            if req.get("kind") == "UI" and epic_of(code) not in deferred and code not in covered:
                problems.append(f"requirement {code} (UI) is not covered by any case in *.model.md")

    model = {"format": "graph" if graph is not None else "text", "tables": tables, "tc": cases}
    if graph is not None:
        model["graph"] = graph
        model["executions"] = executions
    return {"model": model, "problems": problems}


class TextModelSource:
    kind = "text"

    def __init__(self, directory: str, generators: set[str] | frozenset[str] | None = None) -> None:
        self.directory = directory
        self.generators = generators

    def load(self, *, requirements=None, catalog=None, deferred=None, generators=None):
        return load_text_model_dir(
            self.directory,
            requirements=requirements,
            catalog=catalog,
            deferred=deferred,
            generators=self.generators if self.generators is not None else generators,
        )


def create_text_model_source(directory: str, generators: set[str] | None = None) -> TextModelSource:
    return TextModelSource(directory, generators=generators)


def format_text_model_table(table: dict[str, Any], cases: list[dict[str, Any]]) -> str:
    ordered = sorted(cases, key=lambda item: item["num"])
    auto_actions, _ = resolve_keys([{"text": step["text"]} for item in ordered for step in item["steps"]])
    auto_checks, _ = resolve_keys(
        [{"text": exp["text"]} for item in ordered for step in item["steps"] for exp in step["expects"]]
    )

    lines: list[str] = [f"# table: {table['id']}"]
    if table.get("title") and table["title"] != f"Table: {table['id']}":
        lines.append(f"title: {table['title']}")
    if table.get("node"):
        lines.append(f"node: {table['node']}")
    if table.get("kind"):
        lines.append(f"kind: {table['kind']}")
    if table.get("sheet") and table.get("roles") and table["sheet"] != table["roles"][0]:
        lines.append(f"sheet: {table['sheet']}")
    if table.get("roles"):
        lines.append(f"role: {', '.join(table['roles'])}")
    if table.get("tags"):
        lines.append(f"tags: {', '.join(table['tags'])}")
    if table.get("states"):
        parts = [
            f"{state['title']} ({state['url']})"
            if state.get("title") and state["title"] != state["url"]
            else state["url"]
            for state in table["states"]
        ]
        lines.append(f"path: {' -> '.join(parts)}")

    action_index = 0
    check_index = 0
    for item in ordered:
        lines.append("")
        extra_tags = [tag for tag in item.get("tags", []) if tag not in table.get("tags", [])]
        tag_part = " " + " ".join(f"@{tag}" for tag in extra_tags) if extra_tags else ""
        req_part = f" [{', '.join(item['reqs'])}]" if item.get("reqs") else ""
        title_part = f": {item['title']}" if item.get("title") else ""
        lines.append(f"## tc{item['num']}{title_part}{req_part}{tag_part}")
        for step in item["steps"]:
            auto_key = auto_actions[action_index]
            action_index += 1
            id_part = f" #{step['id']}" if step.get("id") and step["id"] != auto_key else ""
            data_part = f" | {_format_data_token(step['data'])}" if step.get("data") is not None else ""
            lines.append(f"- {step['text']}{id_part}{data_part}")
            for exp in step["expects"]:
                auto_check = auto_checks[check_index]
                check_index += 1
                exp_id_part = f" #{exp['id']}" if exp.get("id") and exp["id"] != auto_check else ""
                exp_req_part = f" [{', '.join(exp['reqs'])}]" if exp.get("reqs") else ""
                exp_data_part = f" | {_format_data_token(exp['data'])}" if exp.get("data") is not None else ""
                lines.append(f"  => {exp['text']}{exp_id_part}{exp_req_part}{exp_data_part}")
        for link in item.get("links") or []:
            node_part = link.get("node", "")
            cases_part = ", ".join(link.get("cases") or [])
            lines.append(f"  -> link: {node_part}" + (f" | {cases_part}" if cases_part else ""))
    return "\n".join(lines) + "\n"
