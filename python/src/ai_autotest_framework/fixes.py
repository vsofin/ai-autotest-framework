"""Safe autofixes for text models (atf parse --fix-standalone)."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Callable

_CASE_HEADER_RE = re.compile(r"^##\s+tc(\d+)(?::.*)?$")
_TABLE_RE = re.compile(r"^#\s+table:\s*(.+)$")
_NODE_RE = re.compile(r"^node:\s*(.+)$", re.IGNORECASE)
_LINK_RE = re.compile(r"^->\s*link:\s*(.+)$")


def _truthy(value: str) -> bool:
    return value.strip().lower() in ("true", "yes", "on", "1")


def _falsy(value: str) -> bool:
    return value.strip().lower() in ("false", "no", "off", "0")


def _standalone_line_kind(lowered: str) -> str | None:
    if lowered.startswith("standalone:"):
        return "standalone"
    if lowered.startswith("link-only:") or lowered.startswith("link_only:"):
        return "link-only"
    return None


def _line_value(line: str) -> str:
    return line.split(":", 1)[1].strip()


def fix_standalone_targets(
    directory: str | Path,
    *,
    validate: Callable[[list[str]], bool] | None = None,
) -> list[str]:
    """Insert standalone: false into link-target cases that would run standalone.

    Returns the list of changed case ids (for example services.tc21).
    Explicit standalone: true is replaced, the link_only alias is honoured, and
    duplicate standalone lines collapse to one. Links without an explicit case
    list target every case attached to the link node. When validate returns
    False, every touched file is restored and the result is empty.
    """
    root = Path(directory)
    if not root.exists():
        return []
    files = sorted(path for path in root.iterdir() if path.is_file() and path.name.endswith(".model.md"))
    documents: list[dict[str, Any]] = []
    links: list[dict[str, Any]] = []

    for path in files:
        original_bytes = path.read_bytes()
        lines = original_bytes.decode("utf-8").splitlines()
        table_id = ""
        table_node = ""
        table_standalone: bool | None = None
        cases: list[dict[str, Any]] = []
        current: dict[str, Any] | None = None
        for index, raw in enumerate(lines):
            trimmed = raw.strip()
            lowered = trimmed.lower()
            if trimmed.startswith("# "):
                match = _TABLE_RE.match(trimmed)
                if match:
                    table_id = match.group(1).strip()
                continue
            if trimmed.startswith("## "):
                match = _CASE_HEADER_RE.match(trimmed)
                if match:
                    current = {
                        "num": int(match.group(1)),
                        "header": index,
                        "standalone": None,
                        "standalone_lines": [],
                    }
                    cases.append(current)
                else:
                    current = None
                continue
            kind = _standalone_line_kind(lowered)
            if current is None:
                if kind is not None:
                    value = _line_value(trimmed)
                    if kind == "standalone":
                        if _truthy(value):
                            table_standalone = True
                        elif _falsy(value):
                            table_standalone = False
                    else:
                        if _truthy(value):
                            table_standalone = False
                        elif _falsy(value):
                            table_standalone = True
                else:
                    node_match = _NODE_RE.match(trimmed)
                    if node_match:
                        table_node = node_match.group(1).strip()
                continue
            if trimmed.startswith("- "):
                continue
            if trimmed.startswith("->"):
                match = _LINK_RE.match(trimmed)
                if match and table_id:
                    node_part, _, cases_part = match.group(1).partition("|")
                    target_cases = [item.strip() for item in cases_part.split(",") if item.strip()]
                    target_node = node_part.strip()
                    if target_node:
                        links.append({"node": target_node, "cases": target_cases})
                continue
            if kind is not None:
                value = _line_value(trimmed)
                current["standalone_lines"].append(index)
                if kind == "standalone":
                    if _truthy(value):
                        current["standalone"] = True
                    elif _falsy(value):
                        current["standalone"] = False
                else:
                    if _truthy(value):
                        current["standalone"] = False
                    elif _falsy(value):
                        current["standalone"] = True
        documents.append(
            {
                "path": path,
                "original": original_bytes,
                "lines": lines,
                "table": table_id,
                "node": table_node,
                "table_standalone": table_standalone,
                "cases": cases,
            }
        )

    cases_by_node: dict[str, list[str]] = {}
    for document in documents:
        table_id = document["table"]
        node = document["node"]
        if not table_id or not node:
            continue
        bucket = cases_by_node.setdefault(node, [])
        for case in document["cases"]:
            bucket.append(f"{table_id}.tc{case['num']}")
    targets: set[str] = set()
    for link in links:
        ids = link["cases"] if link["cases"] else cases_by_node.get(link["node"], [])
        targets.update(ids)

    changed: list[str] = []
    written: list[tuple[Path, bytes]] = []
    for document in documents:
        table_id = document["table"]
        if not table_id:
            continue
        lines = list(document["lines"])
        dirty = False
        # Process bottom-up so inserted/replaced lines do not shift earlier case offsets.
        for case in sorted(document["cases"], key=lambda item: item["header"], reverse=True):
            case_id = f"{table_id}.tc{case['num']}"
            if case_id not in targets:
                continue
            effective = case["standalone"]
            if effective is None:
                effective = document["table_standalone"] if document["table_standalone"] is not None else True
            if not effective:
                continue
            indexes = sorted(case["standalone_lines"])
            if not indexes:
                lines.insert(case["header"] + 1, "standalone: false")
            else:
                lines[indexes[-1]] = "standalone: false"
                for index in reversed(indexes[:-1]):
                    del lines[index]
            dirty = True
            changed.append(case_id)
        if dirty:
            document["path"].write_text("\n".join(lines).rstrip("\n") + "\n", encoding="utf-8", newline="\n")
            written.append((document["path"], document["original"]))
    changed.sort()
    if validate is not None and changed and not validate(changed):
        for path, original in written:
            path.write_bytes(original)
        return []
    return changed


__all__ = ["fix_standalone_targets"]
