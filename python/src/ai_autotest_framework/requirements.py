"""Portable parser of UTR requirements from Markdown tables (`docs/requirements/`).

Supports tables both with 5 columns (`Code | Requirement | Role | Screen | Check`)
and with a 6th column (`Visibility`). Project-agnostic.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .text import normalize_eol

REQUIREMENT_CODE = re.compile(r"^([A-Z][A-Z0-9]*)-([A-Z][A-Z0-9_]*)-(\d{2,})$")
_CODE_CELL = re.compile(r"^`([A-Z][A-Z0-9]*-[A-Z][A-Z0-9_]*-\d{2,})`$")


def parse_requirement_code(code: str) -> dict[str, str] | None:
    match = REQUIREMENT_CODE.match(str(code or "").strip())
    if not match:
        return None
    return {"epic": match.group(1), "feature": match.group(2), "number": match.group(3)}


def epic_of(code: str) -> str:
    parsed = parse_requirement_code(code)
    return parsed["epic"] if parsed else ""


def feature_of(code: str) -> str:
    parsed = parse_requirement_code(code)
    return parsed["feature"] if parsed else ""


def read_epic_catalog(index_path: str | None) -> dict[str, Any]:
    """Catalog of epics and features from `docs/requirements/index.md`.

    Line format: `| Epic | `CODE` | `CODE` Name, `CODE` Name |`.
    """
    epics: dict[str, Any] = {}
    if not index_path:
        return {"epics": epics}
    path = Path(index_path)
    if not path.exists():
        return {"epics": epics}
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.startswith("|"):
            continue
        cells = [cell.strip() for cell in line.split("|")[1:-1]]
        if len(cells) < 3:
            continue
        code_match = re.fullmatch(r"`([A-Z][A-Z0-9]*)`", cells[1])
        if not code_match:
            continue
        code = code_match.group(1)
        name = cells[0].strip("`").strip()
        if name.lower().endswith(".md") or code in epics:
            continue
        features: dict[str, str] = {}
        for chunk in cells[2].split(","):
            match = re.match(r"`([A-Z][A-Z0-9_]*)`\s*(.*)$", chunk.strip())
            if not match:
                continue
            features[match.group(1)] = match.group(2).strip() or match.group(1)
        epics[code] = {"code": code, "name": name, "features": features}
    return {"epics": epics}


def read_requirement_documents(
    directory: str,
    catalog: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    base = Path(directory)
    if not base.exists():
        return []
    epic_catalog = catalog if catalog is not None else read_epic_catalog(str(base / "index.md"))
    documents: list[dict[str, Any]] = []

    def walk(current: Path) -> None:
        entries = sorted(current.iterdir(), key=lambda p: p.name)
        for entry in entries:
            if entry.is_dir():
                walk(entry)
                continue
            if not entry.name.endswith(".md") or entry.name == "index.md":
                continue
            markdown = normalize_eol(entry.read_text(encoding="utf-8"))
            rel = entry.relative_to(base).as_posix()
            requirements: list[dict[str, Any]] = []
            title = entry.stem
            section = ""
            in_fence = False
            for line_number, line in enumerate(markdown.split("\n"), start=1):
                if re.match(r"^\s*(```|~~~)", line):
                    in_fence = not in_fence
                    continue
                if in_fence:
                    continue
                if line.startswith("# ") and title == entry.stem:
                    title = line[2:].strip()
                    continue
                if re.match(r"^#{2,3}\s", line):
                    section = line.strip()
                    continue
                if not line.startswith("|"):
                    continue
                cells = [cell.strip() for cell in line.split("|")[1:-1]]
                if len(cells) < 5:
                    continue
                match = _CODE_CELL.match(cells[0])
                if not match:
                    continue
                code = match.group(1)
                parsed = parse_requirement_code(code)
                if not parsed:
                    continue
                epic = epic_catalog.get("epics", {}).get(parsed["epic"])
                feature_name = (epic or {}).get("features", {}).get(parsed["feature"], parsed["feature"])
                record: dict[str, Any] = {
                    "code": code,
                    "epic": parsed["epic"],
                    "feature": parsed["feature"],
                    "epicName": (epic or {}).get("name", parsed["epic"]),
                    "featureName": feature_name,
                    "text": cells[1],
                    "role": cells[2],
                    "screen": cells[3],
                    "kind": cells[4].replace("`", ""),
                    "file": rel,
                    "section": section,
                    "line": line_number,
                }
                if len(cells) > 5 and cells[5]:
                    record["visibility"] = cells[5].replace("`", "")
                requirements.append(record)
            if not requirements:
                continue
            epic_codes = list(dict.fromkeys(item["epic"] for item in requirements))
            features = list(dict.fromkeys(item["feature"] for item in requirements))
            documents.append(
                {
                    "file": rel,
                    "title": title,
                    "markdown": markdown,
                    "epic": epic_codes[0] if len(epic_codes) == 1 else None,
                    "features": features,
                    "requirements": requirements,
                }
            )

    walk(base)
    return documents


def read_requirements(
    directory: str,
    catalog: dict[str, Any] | None = None,
    problems: list[str] | None = None,
) -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    duplicates: list[str] = []
    for document in read_requirement_documents(directory, catalog):
        for requirement in document["requirements"]:
            code = requirement["code"]
            previous = result.get(code)
            if previous is not None:
                old_pos = f"{previous.get('file', '?')}:{previous.get('line', '?')}"
                new_pos = f"{requirement.get('file', '?')}:{requirement.get('line', '?')}"
                duplicates.append(f"{code}: duplicate requirement declared in {old_pos} and {new_pos}")
            result[code] = requirement
    if duplicates:
        # Without a problems channel a duplicate code would silently resolve to
        # the last declaration and produce wrong coverage/traceability data.
        if problems is None:
            raise ValueError("; ".join(duplicates))
        problems.extend(duplicates)
    return result


def read_deferred(path: str | None) -> set[str]:
    """Deferred epics (`deferred.json`): `{ "epics": ["ADMIN"] }`."""
    if not path:
        return set()
    file = Path(path)
    if not file.exists():
        return set()
    data = json.loads(file.read_text(encoding="utf-8"))
    epics = data.get("epics") if isinstance(data, dict) else None
    return {str(item) for item in epics} if isinstance(epics, list) else set()


def read_retired(path: str | None) -> dict[str, str]:
    """Registry of retired codes (`retired.json`): `{ "codes": [{ code, reason }] }`."""
    if not path:
        return {}
    file = Path(path)
    if not file.exists():
        return {}
    data = json.loads(file.read_text(encoding="utf-8"))
    result: dict[str, str] = {}
    for item in (data.get("codes") if isinstance(data, dict) else None) or []:
        if isinstance(item, dict) and item.get("code"):
            result[str(item["code"])] = str(item.get("reason", ""))
    return result


def check_retired_codes(
    retired: dict[str, str],
    requirements: dict[str, dict[str, Any]],
    cases: list[dict[str, Any]],
) -> list[str]:
    problems: list[str] = []
    for code in retired:
        if code in requirements:
            problems.append(f"retired code {code} is declared in the requirements again")
    for item in cases:
        for code in item.get("reqs", []):
            if code in retired:
                problems.append(f"retired code {code} is still referenced by case {item.get('id')}")
    return problems


def extract_tech_notes(markdown: str) -> dict[str, str]:
    """Extract technical notes `### CODE · ...` from a requirements markdown document."""
    result: dict[str, str] = {}
    lines = markdown.split("\n")
    current_codes: list[str] = []
    buffer: list[str] = []

    def flush() -> None:
        nonlocal current_codes, buffer
        body = "\n".join(buffer).strip()
        if current_codes and body:
            for code in current_codes:
                previous = result.get(code)
                result[code] = f"{previous}\n\n{body}" if previous else body
        current_codes = []
        buffer = []

    def expand_codes(header: str) -> list[str]:
        codes: list[str] = []
        for match in re.finditer(r"([A-Z][A-Z0-9]*-[A-Z][A-Z0-9_]*-)(\d{2,})[…–-](\d+)", header):
            prefix, start_text, end_text = match.groups()
            start, end, width = int(start_text), int(end_text), len(start_text)
            if end >= start and end - start <= 30:
                codes.extend(f"{prefix}{n:0{width}d}" for n in range(start, end + 1))
        for match in re.finditer(r"\b([A-Z][A-Z0-9]*-[A-Z][A-Z0-9_]*-\d{2,})\b", header):
            code = match.group(1)
            if REQUIREMENT_CODE.match(code) and code not in codes:
                codes.append(code)
        return codes

    for line in lines:
        if re.match(r"^###\s+", line):
            flush()
            current_codes = expand_codes(line[4:])
            continue
        if re.match(r"^##\s+", line):
            flush()
            continue
        if current_codes:
            buffer.append(line)
    flush()
    return result
