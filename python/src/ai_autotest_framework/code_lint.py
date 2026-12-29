"""Static lint rules for Python Page Object code.

Complements the model checks: the model tells what a step waits for, while
this module looks for known anti-patterns in the implementation (fixed sleeps
and label-only assertions that do not inspect the actual value).
"""

from __future__ import annotations

import ast
import json
import sys
from pathlib import Path
from typing import Any

from .page_ast import walk_files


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


def _is_literal_membership(test: ast.AST) -> bool:
    if isinstance(test, ast.BoolOp):
        return bool(test.values) and all(_is_literal_membership(value) for value in test.values)
    if isinstance(test, ast.UnaryOp) and isinstance(test.op, ast.Not):
        return _is_literal_membership(test.operand)
    if isinstance(test, ast.Compare) and len(test.ops) == 1 and len(test.comparators) == 1:
        if isinstance(test.ops[0], (ast.In, ast.NotIn)):
            left = test.left
            if isinstance(left, ast.Constant) and isinstance(left.value, str):
                return True
    return False


def _inspect_file(path: Path) -> list[dict[str, Any]]:
    try:
        tree = ast.parse(path.read_text(encoding="utf-8"))
    except (OSError, SyntaxError):
        return []
    findings: list[dict[str, Any]] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            name = _call_name(node)
            if name in ("wait_for_timeout", "sleep"):
                findings.append(
                    {
                        "file": str(path),
                        "line": node.lineno,
                        "rule": "forbidden-sleep",
                        "function": "",
                        "message": f"{name}(): use an explicit condition/polling wait instead of a fixed delay",
                    }
                )
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            check_keys = [key for dec in node.decorator_list if (key := _decorator_check_key(dec))]
            if not check_keys:
                continue
            asserts = [child for child in ast.walk(node) if isinstance(child, ast.Assert)]
            if asserts and all(_is_literal_membership(item.test) for item in asserts):
                findings.append(
                    {
                        "file": str(path),
                        "line": node.lineno,
                        "rule": "weak-literal-check",
                        "function": check_keys[0],
                        "message": (
                            f'check("{check_keys[0]}") asserts only literal membership; '
                            "compare the actual field/state value instead of label text"
                        ),
                    }
                )
    return findings


def analyze_code(config: dict[str, Any]) -> list[dict[str, Any]]:
    pages_dir = Path(config["paths"]["pagesDir"])
    if not pages_dir.exists():
        return []
    lint_cfg = ((config.get("lint") or {}).get("code") or {}) if isinstance(config.get("lint"), dict) else {}
    allow = {str(item) for item in (lint_cfg.get("allow") or [])}
    findings: list[dict[str, Any]] = []
    for file in walk_files(str(pages_dir), ".py"):
        for item in _inspect_file(Path(file)):
            marker = f"{Path(file).name}:{item['function']}" if item.get("function") else Path(file).name
            if marker in allow:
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
