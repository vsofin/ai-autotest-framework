"""Application source adapters for Python and mixed/Angular projects.

Provides `normalize_route`, `data-testid` extraction from HTML/TSX/Vue/JS/Python
sources, unit-test requirement reference scanning (`# req: CODE`), and a file
router route extractor.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any

from .page_ast import walk_files
from .requirements import REQUIREMENT_CODE

_TESTID_RE = r"[A-Za-z0-9_.:-]+"
_TESTID_PATTERNS = [
    re.compile(rf'data-testid=["\']({_TESTID_RE})["\']'),
    re.compile(rf'data-testid=\{{\s*["\'`]({_TESTID_RE})["\'`]\s*\}}'),
    re.compile(rf'\[attr\.data-testid\]=["\']\'?({_TESTID_RE})\'?["\']'),
]
_TESTID_CONST_RE = re.compile(r"data-testid=\{\s*([A-Za-z0-9_.]+)\s*\}")


def normalize_route(raw: str) -> str:
    """Normalize a route to compare the Screen column with the model and router."""
    clean = str(raw or "").strip().strip("`")
    clean = re.split(r"[?#]", clean, maxsplit=1)[0]
    if not clean or not clean.startswith("/"):
        return clean
    normalized = clean
    normalized = re.sub(r"<[^>]+>", ":param", normalized)
    normalized = re.sub(r"\[\.\.\.[^\]]+\]", ":param", normalized)
    normalized = re.sub(r"\[[^\]]+\]", ":param", normalized)
    normalized = re.sub(r"\{[^}]+\}", ":param", normalized)
    normalized = re.sub(r":[a-zA-Z0-9_]+", ":param", normalized)
    normalized = re.sub(r"/\d+(?=/|$)", "/:param", normalized)
    normalized = re.sub(r"/+$", "", normalized)
    return normalized or "/"


def extract_test_ids_from_dirs(
    src_dirs: list[str],
    root: str,
    *,
    const_values: dict[str, str] | None = None,
    extensions: tuple[str, ...] = (".tsx", ".jsx", ".ts", ".js", ".vue", ".html", ".py"),
) -> dict[str, list[str]]:
    """Extract every `data-testid` from UI source files."""
    const_values = const_values or {}
    result: dict[str, list[str]] = {}

    def record(test_id: str, rel: str) -> None:
        if not re.fullmatch(_TESTID_RE, test_id):
            return
        files = result.setdefault(test_id, [])
        if rel not in files:
            files.append(rel)

    for directory in src_dirs:
        for file in walk_files(directory, extensions):
            if re.search(r"\.(?:test|spec)\.(?:[jt]sx?|py)$", file) or file.endswith(".d.ts"):
                continue
            try:
                text = Path(file).read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            rel = os.path.relpath(file, root).replace(os.sep, "/")
            for pattern in _TESTID_PATTERNS:
                for match in pattern.finditer(text):
                    record(match.group(1), rel)
            for match in _TESTID_CONST_RE.finditer(text):
                key = match.group(1)
                resolved = const_values.get(key) or const_values.get(key.split(".")[-1])
                if resolved:
                    record(resolved, rel)
    return result


def scan_unit_requirement_refs(
    test_dirs: list[str],
    root: str,
    *,
    extensions: tuple[str, ...] = (".py", ".test.ts", ".spec.ts", ".test.tsx", ".spec.tsx"),
) -> dict[str, list[dict[str, Any]]]:
    """Scan unit/integration tests for requirement references.

    Python: a comment `# req: CODE-1, CODE-2` / `# @req CODE-1` before a test
    function, or a code in a test name/string. TypeScript: the same as the
    Node adapter (`// req:` or test name).
    """
    refs: dict[str, list[dict[str, Any]]] = {}
    # `# req: CODE-1, CODE-2` and `# @req CODE-1` without a colon.
    comment_rx = re.compile(r"(?:///|//|/\*+|#+)\s*(?:@?req\s*:\s*|@req\s+)([^\r\n*]+)", re.IGNORECASE)
    py_test_rx = re.compile(r"^\s*(?:async\s+)?def\s+(test_[A-Za-z0-9_]*)\s*\(")
    ts_test_rx = re.compile(r"\b(?:test|it)\(\s*[\"'`]([^\"'`]+)[\"'`]")

    def add(code: str, ref: dict[str, Any]) -> None:
        refs.setdefault(code, []).append(ref)

    for directory in test_dirs:
        for file in walk_files(directory, extensions):
            try:
                lines = Path(file).read_text(encoding="utf-8", errors="replace").splitlines()
            except OSError:
                continue
            rel = os.path.relpath(file, root).replace(os.sep, "/")
            for index, line in enumerate(lines):
                comment = comment_rx.search(line)
                if comment:
                    codes = [
                        token.strip()
                        for token in re.split(r"[,\s]+", comment.group(1))
                        if REQUIREMENT_CODE.match(token.strip())
                    ]
                    if codes:
                        fn_name: str | None = None
                        for next_index in range(index + 1, min(len(lines), index + 6)):
                            py_match = py_test_rx.match(lines[next_index])
                            ts_match = ts_test_rx.search(lines[next_index])
                            if py_match or ts_match:
                                fn_name = (py_match or ts_match).group(1)
                                break
                        for code in codes:
                            add(code, {"file": rel, "line": index + 1, "fnName": fn_name})
                        continue
                py_match = py_test_rx.match(line)
                ts_match = ts_test_rx.search(line)
                if py_match or ts_match:
                    fn_name = (py_match or ts_match).group(1)
                    for match in re.finditer(r"\b([A-Z][A-Z0-9]*-[A-Z][A-Z0-9_]*-\d{2,})\b", fn_name):
                        if REQUIREMENT_CODE.match(match.group(1)):
                            add(match.group(1), {"file": rel, "line": index + 1, "fnName": fn_name})
    return refs


# Friendly aliases for configs
extract_test_ids = extract_test_ids_from_dirs
scan_requirement_refs = scan_unit_requirement_refs


def extract_file_router_routes(routes_dir: str) -> list[str]:
    """Extract routes from a file router (Next.js, SvelteKit, Nuxt, etc.)."""
    base = Path(routes_dir)
    if not base.exists():
        return []
    routes: set[str] = set()

    def walk(current: Path, segments: list[str]) -> None:
        for entry in sorted(current.iterdir(), key=lambda p: p.name):
            if entry.name.startswith("_") or entry.name.startswith("."):
                continue
            if entry.is_dir():
                next_segments = segments if re.match(r"^\([^)]+\)$", entry.name) else [*segments, entry.name]
                walk(entry, next_segments)
                continue
            if re.match(r"^(?:page|\+page)\.(?:tsx|ts|jsx|js|svelte|vue|py)$", entry.name):
                routes.add(normalize_route("/" + "/".join(segments)))

    walk(base, [])
    return sorted(routes)
