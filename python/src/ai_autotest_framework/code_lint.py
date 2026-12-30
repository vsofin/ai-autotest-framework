"""Static lint rules for Python Page Object code.

Complements the model checks: the model tells what a step waits for, while
this module looks for known anti-patterns in the implementation (fixed sleeps
and label-only assertions that do not inspect the actual value).

Every finding carries ``file``, ``line``, ``rule``, ``function`` and
``message``. ``function`` is the ``check`` key for ``weak-literal-check`` and
the enclosing function (or its ``check`` key) for the other rules.
"""

from __future__ import annotations

import ast
import json
import re
import sys
from pathlib import Path
from typing import Any

from .page_ast import walk_files

#: Helpers that only look for a literal label inside the actual value.
_SUBSTRING_MATCHERS = {"startswith", "endswith", "__contains__"}
#: Playwright matchers that assert on a literal label and are assertions themselves.
_TEXT_MATCHERS = {"to_contain_text", "to_have_text"}
_LITERAL_MATCHERS = _SUBSTRING_MATCHERS | _TEXT_MATCHERS
_SLEEP_CALLS = ("wait_for_timeout", "sleep")


def _call_name(node: ast.Call) -> str:
    func = node.func
    if isinstance(func, ast.Attribute):
        return func.attr
    if isinstance(func, ast.Name):
        return func.id
    return ""


def _decorator_check_key(decorator: ast.AST) -> str | None:
    if not isinstance(decorator, ast.Call):
        return None
    func = decorator.func
    if not (isinstance(func, ast.Name) and func.id == "check") and not (
        isinstance(func, ast.Attribute) and func.attr == "check"
    ):
        return None
    if decorator.args and isinstance(decorator.args[0], ast.Constant) and isinstance(decorator.args[0].value, str):
        return decorator.args[0].value
    return None


def _is_string_constant(node: ast.AST) -> bool:
    return isinstance(node, ast.Constant) and isinstance(node.value, str)


def _is_literal_membership(test: ast.AST) -> bool:
    if isinstance(test, ast.BoolOp):
        return bool(test.values) and all(_is_literal_membership(value) for value in test.values)
    if isinstance(test, ast.UnaryOp) and isinstance(test.op, ast.Not):
        return _is_literal_membership(test.operand)
    if isinstance(test, ast.Compare) and len(test.ops) == 1 and len(test.comparators) == 1:
        if isinstance(test.ops[0], (ast.In, ast.NotIn)) and _is_string_constant(test.left):
            return True
    if isinstance(test, ast.Call) and isinstance(test.func, ast.Attribute):
        if test.func.attr in _LITERAL_MATCHERS and test.args and _is_string_constant(test.args[0]):
            return True
    return False


def _own_nodes(node: ast.AST):
    """Yield the nodes of a function body without nested functions and classes."""
    stack = list(getattr(node, "body", []))
    while stack:
        current = stack.pop(0)
        yield current
        for child in ast.iter_child_nodes(current):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef)):
                continue
            stack.append(child)


class _Inspector(ast.NodeVisitor):
    def __init__(self, path: Path, lines: list[str] | None = None) -> None:
        self.path = path
        self.lines = lines or []
        self.findings: list[dict[str, Any]] = []
        self._scope: list[tuple[str, str | None]] = []

    def _sleep_allowed(self, line: int) -> bool:
        if not self.lines:
            return False
        same_line = self.lines[line - 1] if 0 <= line - 1 < len(self.lines) else ""
        if re.search(r"#\s*atf:\s*allow-sleep\b", same_line, re.I):
            return True
        previous = self.lines[line - 2] if 0 <= line - 2 < len(self.lines) else ""
        return re.match(r"^\s*#\s*atf:\s*allow-sleep\b", previous, re.I) is not None

    def _function_name(self) -> str:
        if not self._scope:
            return ""
        name, check_key = self._scope[-1]
        return check_key or name

    def _visit_function(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        check_keys = [key for dec in node.decorator_list if (key := _decorator_check_key(dec))]
        if check_keys:
            assertions: list[bool] = []
            for child in _own_nodes(node):
                if isinstance(child, ast.Assert):
                    assertions.append(_is_literal_membership(child.test))
                elif (
                    isinstance(child, ast.Call)
                    and isinstance(child.func, ast.Attribute)
                    and child.func.attr in _TEXT_MATCHERS
                ):
                    assertions.append(_is_literal_membership(child))
            if assertions and all(assertions):
                self.findings.append(
                    {
                        "file": str(self.path),
                        "line": node.lineno,
                        "rule": "weak-literal-check",
                        "function": check_keys[0],
                        "message": (
                            f'check("{check_keys[0]}") asserts only literal membership; '
                            "compare the actual field/state value instead of label text"
                        ),
                    }
                )
        self._scope.append((node.name, check_keys[0] if check_keys else None))
        self.generic_visit(node)
        self._scope.pop()

    visit_FunctionDef = _visit_function
    visit_AsyncFunctionDef = _visit_function

    def visit_Call(self, node: ast.Call) -> None:
        name = _call_name(node)
        if name in _SLEEP_CALLS:
            if self._sleep_allowed(node.lineno):
                self.generic_visit(node)
                return
            self.findings.append(
                {
                    "file": str(self.path),
                    "line": node.lineno,
                    "rule": "forbidden-sleep",
                    "function": self._function_name(),
                    "message": f"{name}(): use an explicit condition/polling wait instead of a fixed delay",
                }
            )
        self.generic_visit(node)


def _inspect_file(path: Path) -> list[dict[str, Any]]:
    try:
        source = path.read_text(encoding="utf-8")
    except OSError as error:
        return [
            {
                "file": str(path),
                "line": 1,
                "rule": "unreadable-file",
                "function": "",
                "message": f"cannot read the file: {error}",
            }
        ]
    try:
        tree = ast.parse(source)
    except SyntaxError as error:
        return [
            {
                "file": str(path),
                "line": error.lineno or 1,
                "rule": "unreadable-file",
                "function": "",
                "message": f"syntax error: {error.msg}",
            }
        ]
    inspector = _Inspector(path, source.splitlines())
    inspector.visit(tree)
    return inspector.findings


def analyze_code(config: dict[str, Any]) -> list[dict[str, Any]]:
    paths = config.get("paths") or {}
    pages_dir = Path(paths["pagesDir"])
    scan_dirs = [pages_dir, *(Path(item) for item in (paths.get("pageHelperDirs") or []))]
    lint_cfg = ((config.get("lint") or {}).get("code") or {}) if isinstance(config.get("lint"), dict) else {}
    allow = {str(item) for item in (lint_cfg.get("allow") or [])}
    # Candidate allow paths of every scanned file: relative to each directory
    # that contains it and to `pagesDir`. All candidates are collected before
    # the first visit, so a helper directory nested in `pagesDir` keeps both.
    candidates_by_file: dict[Path, list[str]] = {}

    def add_candidate(path: Path, candidate: str) -> None:
        entries = candidates_by_file.setdefault(path, [])
        if candidate not in entries:
            entries.append(candidate)

    for scan_dir in scan_dirs:
        if not scan_dir.exists():
            continue
        for file in walk_files(str(scan_dir), ".py"):
            path = Path(file).resolve()
            try:
                add_candidate(path, path.relative_to(scan_dir.resolve()).as_posix())
            except ValueError:
                add_candidate(path, path.name)
    if pages_dir.exists():
        for path in list(candidates_by_file):
            try:
                add_candidate(path, path.relative_to(pages_dir.resolve()).as_posix())
            except ValueError:
                pass
    findings: list[dict[str, Any]] = []
    for path, candidates in candidates_by_file.items():
        for item in _inspect_file(path):
            function = item.get("function") or ""
            # `lint.code.allow` entries are `<path>` (whole file) or `<path>:<function>`.
            if any(
                candidate in allow or (function and f"{candidate}:{function}" in allow)
                for candidate in candidates
            ):
                continue
            findings.append(item)
    return findings


def format_findings(findings: list[dict[str, Any]]) -> str:
    lines = []
    for item in findings:
        lines.append(f"{item['file']}:{item['line']}: {item['rule']}: {item['message']}")
    return "\n".join(lines)


def code_lint_command(config: dict[str, Any], argv: list[str] | None = None) -> int:
    findings = analyze_code(config)
    if argv and "--json" in argv:
        print(json.dumps(findings, ensure_ascii=False, indent=2))
    elif findings:
        print(format_findings(findings))
        print(f"Code lint: {len(findings)} finding(s).", file=sys.stderr)
    else:
        print("Code lint: no findings.")
    return 1 if findings else 0