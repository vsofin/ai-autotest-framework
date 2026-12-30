"""Python Page Object analysis via the standard `ast` module.

Distinguishes stubs (`raise NotImplementedError` / `NotImplementedStep`), weak
`check()` functions without real assertions, and implemented checks. Supports
both decorator registration (`@action("key")`) and explicit calls
(`action("key", fn)`).
"""

from __future__ import annotations

import ast
import io
import re
import tokenize
from pathlib import Path
from typing import Any

PageEntryInfo = dict[str, Any]
PageAnalysis = dict[str, Any]

_PAGE_TESTID_HELPERS = {"test_id", "click_test_id", "expect_text", "expect_count", "expect_visible"}
_KNOWN_ASSERTION_HELPERS = {"expect_text", "expect_count", "expect_visible", "graph_expect_page"}
_TRIVIAL_EXPECT_MATCHERS = {"to_be_truthy", "to_be_defined"}
_NEGATED_TRIVIAL_MATCHERS = {"to_be_null", "to_be_none", "to_be_undefined", "to_be_falsy"}
_EQUALITY_MATCHERS = {"to_be", "to_equal", "to_strict_equal"}
_TESTID = r"[A-Za-z0-9_.:-]+"
_ASSERTION_MARKER_RE = re.compile(r"^#\s*atf:\s*assertion\b", re.I)


def _assertion_marker_comments(source: str) -> list[tuple[int, int, bool]]:
    """Return `(start_line, end_line, full_line)` for real ``# atf: assertion`` comments."""
    markers: list[tuple[int, int, bool]] = []
    lines = source.splitlines()
    try:
        tokens = tokenize.generate_tokens(io.StringIO(source).readline)
        for token in tokens:
            if token.type != tokenize.COMMENT or not _ASSERTION_MARKER_RE.match(token.string.strip()):
                continue
            line = token.start[0]
            text_line = lines[line - 1] if 0 <= line - 1 < len(lines) else ""
            full_line = text_line[: token.start[1]].strip() == ""
            markers.append((line, line, full_line))
    except (tokenize.TokenError, IndentationError):
        pass
    return markers


def page_file_stem(table_id: str) -> str:
    stem = re.sub(r"[^A-Za-z0-9_]", "_", table_id)
    if not stem or stem[0].isdigit():
        stem = f"_{stem}"
    return stem


def _const_str(node: ast.AST | None) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def _expect_chain_parts(call: ast.Call) -> tuple[str, list[str], ast.Call] | None:
    """Decompose `expect(...)[.not_]...matcher(...)` into `(matcher, chain attrs, expect call)`."""
    func = call.func
    if not isinstance(func, ast.Attribute):
        return None
    attributes: list[str] = []
    current: ast.AST = func.value
    while isinstance(current, ast.Attribute):
        attributes.append(current.attr)
        current = current.value
    if isinstance(current, ast.Call):
        inner = current.func
        if isinstance(inner, ast.Name) and inner.id == "expect":
            return func.attr, list(reversed(attributes)), current
        if isinstance(inner, ast.Attribute) and inner.attr == "expect":
            return func.attr, list(reversed(attributes)), current
    return None


def _is_expect_chain(call: ast.Call) -> bool:
    """True for `expect(...).matcher(...)` and chains with `.not_` etc."""
    return _expect_chain_parts(call) is not None


def _expect_matcher(call: ast.Call) -> str:
    func = call.func
    return func.attr if isinstance(func, ast.Attribute) else ""


def _is_literal_value(node: ast.AST) -> bool:
    if isinstance(node, ast.Constant):
        return node.value is None or isinstance(node.value, (str, int, float, bool))
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        operand = node.operand
        return isinstance(operand, ast.Constant) and isinstance(operand.value, (int, float)) and not isinstance(
            operand.value, bool
        )
    return False


def _is_trivial_expect_chain(matcher: str, chain_attrs: list[str], expect_call: ast.Call) -> bool:
    if matcher in _TRIVIAL_EXPECT_MATCHERS:
        return True
    if "not_" in chain_attrs and matcher in _NEGATED_TRIVIAL_MATCHERS:
        return True
    if matcher in _EQUALITY_MATCHERS:
        return bool(expect_call.args) and _is_literal_value(expect_call.args[0])
    return False


def _is_trivial_assert(test: ast.AST) -> bool:
    if isinstance(test, ast.Constant):
        return True
    if isinstance(test, ast.UnaryOp) and isinstance(test.op, ast.Not):
        return isinstance(test.operand, ast.Constant)
    return False


def _is_assertion_decorator(node: ast.AST) -> bool:
    target = node.func if isinstance(node, ast.Call) else node
    if isinstance(target, ast.Name):
        return target.id == "assertion"
    if isinstance(target, ast.Attribute):
        return target.attr == "assertion"
    return False


def _has_assertion_decorator(node: ast.AST) -> bool:
    return any(_is_assertion_decorator(item) for item in getattr(node, "decorator_list", []))


def _alias_target(node: ast.AST | None, known: set[str]) -> bool:
    if isinstance(node, ast.Call):
        func = node.func
        return (isinstance(func, ast.Name) and func.id == "assertion") or (
            isinstance(func, ast.Attribute) and func.attr == "assertion"
        )
    if isinstance(node, ast.Name):
        return node.id in known or node.id == "assertion"
    return False


def _aliases(tree: ast.Module, known: set[str]) -> set[str]:
    result: set[str] = set()
    for statement in tree.body:
        if isinstance(statement, ast.Assign):
            targets: list[ast.AST] = list(statement.targets)
            value: ast.AST | None = statement.value
        elif isinstance(statement, ast.AnnAssign):
            targets = [statement.target]
            value = statement.value
        else:
            continue
        for target in targets:
            if isinstance(target, ast.Name) and _alias_target(value, known | result):
                result.add(target.id)
    return result


def extract_assertion_helpers(source_text: str, known: set[str] | None = None) -> set[str]:
    """Names of functions/methods decorated with ``@assertion`` and their aliases."""
    try:
        tree = ast.parse(source_text)
    except SyntaxError:
        return set()
    result: set[str] = set()
    for statement in tree.body:
        if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if _has_assertion_decorator(statement):
                result.add(statement.name)
        elif isinstance(statement, ast.ClassDef):
            for child in statement.body:
                if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)) and _has_assertion_decorator(child):
                    result.add(child.name)
    base = set(known or ())
    # fixed point: aliases may refer to earlier aliases in the same module
    changed = True
    while changed:
        added = _aliases(tree, base | result)
        changed = bool(added - result)
        result.update(added)
    return result


def load_assertion_helpers(dirs: list[str] | tuple[str, ...] | None) -> set[str]:
    """Collect ``@assertion`` helper names (including module aliases)."""
    sources: list[str] = []
    result: set[str] = set()
    for directory in dirs or []:
        for file in walk_files(str(directory), ".py"):
            try:
                text = Path(file).read_text(encoding="utf-8")
            except OSError:
                continue
            sources.append(text)
            result.update(extract_assertion_helpers(text))
    changed = True
    while changed:
        changed = False
        for text in sources:
            added = extract_assertion_helpers(text, result) - result
            if added:
                result.update(added)
                changed = True
    return result


def _string_keys(node: ast.AST | None) -> list[str]:
    if node is None:
        return []
    if isinstance(node, ast.Dict):
        keys = [key for key in node.keys if key is not None]
        return [value for item in keys if (value := _const_str(item)) is not None]
    if isinstance(node, (ast.Tuple, ast.List, ast.Set)):
        return [value for item in node.elts if (value := _const_str(item)) is not None]
    return []


def _manifest_keys(tree: ast.Module) -> dict[str, set[str]]:
    """Read explicit ``PAGE_ACTIONS`` / ``PAGE_CHECKS`` key manifests."""
    result: dict[str, set[str]] = {"action": set(), "check": set()}
    names = {"PAGE_ACTIONS": "action", "PAGE_CHECKS": "check"}
    for statement in tree.body:
        targets: list[ast.AST] = []
        value: ast.AST | None = None
        if isinstance(statement, ast.Assign):
            targets = list(statement.targets)
            value = statement.value
        elif isinstance(statement, ast.AnnAssign):
            targets = [statement.target]
            value = statement.value
        for target in targets:
            if isinstance(target, ast.Name) and target.id in names:
                result[names[target.id]].update(_string_keys(value))
    return result


class _BodyInspector(ast.NodeVisitor):
    def __init__(
        self,
        assertion_helpers: set[str] | None = None,
        assertion_comments: list[tuple[int, int, bool]] | None = None,
    ) -> None:
        self.assertions = 0
        self.called_identifiers: set[str] = set()
        self.test_ids: set[str] = set()
        self.assertion_helpers = set(assertion_helpers or ())
        self.assertion_comments = assertion_comments or []

    def _assertion_allowed(self, start_line: int, end_line: int) -> bool:
        if not self.assertion_comments:
            return False
        for comment_start, comment_end, full_line in self.assertion_comments:
            if comment_start <= end_line and comment_end >= start_line:
                return True
            if full_line and comment_end == start_line - 1:
                return True
        return False

    def _record_testid_call(self, node: ast.Call) -> None:
        func = node.func
        if isinstance(func, ast.Attribute) and func.attr == "get_by_test_id" and node.args:
            test_id = _const_str(node.args[0])
            if test_id:
                self.test_ids.add(test_id)
        if isinstance(func, ast.Name) and func.id in _PAGE_TESTID_HELPERS and len(node.args) >= 2:
            test_id = _const_str(node.args[1])
            if test_id:
                self.test_ids.add(test_id)

    # Nested functions and classes are separate scopes: their bodies are not
    # assertions of the inspected function.
    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        return

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
        return

    def visit_Lambda(self, node: ast.Lambda) -> None:
        return

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        return

    def visit_Assert(self, node: ast.Assert) -> None:
        if not _is_trivial_assert(node.test):
            self.assertions += 1
        self.generic_visit(node)

    def visit_Call(self, node: ast.Call) -> None:
        self._record_testid_call(node)
        if self._assertion_allowed(node.lineno, getattr(node, "end_lineno", None) or node.lineno):
            self.assertions += 1
        if isinstance(node.func, ast.Attribute):
            matcher = node.func.attr
            chain = _expect_chain_parts(node)
            if chain is not None:
                matcher, chain_attrs, expect_call = chain
                # Count the whole expect chain once, then inspect arguments.
                if not _is_trivial_expect_chain(matcher, chain_attrs, expect_call):
                    self.assertions += 1
                for arg in node.args:
                    self.visit(arg)
                return
            if isinstance(node.func.value, ast.Call) and isinstance(node.func.value.func, ast.Name):
                if node.func.value.func.id == "expect":
                    # Inner call of an expect chain: do not count twice.
                    for arg in node.args:
                        self.visit(arg)
                    return
            # Only explicit `@assertion` helpers count for method calls: a name
            # like `page.is_visible()` must not match a same-file helper.
            if matcher in self.assertion_helpers:
                self.assertions += 1
        if isinstance(node.func, ast.Name):
            name = node.func.id
            if name == "expect":
                pass
            elif name in self.assertion_helpers:
                self.assertions += 1
            elif name == "assert" or name in _KNOWN_ASSERTION_HELPERS:
                self.assertions += 1
            else:
                self.called_identifiers.add(name)
        self.generic_visit(node)

    def visit_Constant(self, node: ast.Constant) -> None:
        if isinstance(node.value, str):
            for match in re.finditer(rf'data-testid=["\']?({_TESTID})["\']?', node.value):
                self.test_ids.add(match.group(1))


def _function_contract(node: ast.AST) -> dict[str, bool]:
    args = getattr(node, "args", None)
    if not isinstance(args, ast.arguments):
        return {"acceptsData": False, "requiresData": False}
    positional = [*getattr(args, "posonlyargs", []), *args.args]
    required_pos = max(0, len(positional) - len(args.defaults))
    # The runtime calls `action(ctx, data)` positionally, so only a second
    # positional parameter (or `*args`) can receive the step data.
    accepts = len(positional) >= 2 or args.vararg is not None
    requires = required_pos >= 2
    return {"acceptsData": accepts, "requiresData": requires}


def _inspect_node(
    node: ast.AST | None,
    assertion_helpers: set[str] | None = None,
    assertion_comments: list[tuple[int, int, bool]] | None = None,
) -> dict[str, Any]:
    inspector = _BodyInspector(assertion_helpers, assertion_comments)
    if node is not None:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            body = node.body
            if isinstance(body, list):
                for statement in body:
                    inspector.visit(statement)
            else:
                inspector.visit(body)
        else:
            inspector.visit(node)
    return {
        "direct_assertions": inspector.assertions,
        "called_identifiers": inspector.called_identifiers,
        "test_ids": inspector.test_ids,
    }


def _contains_not_implemented(node: ast.AST) -> bool:
    for child in ast.walk(node):
        if isinstance(child, ast.Raise) and child.exc is not None:
            exc = child.exc
            if isinstance(exc, ast.Call):
                exc = exc.func
            if isinstance(exc, ast.Name) and "NotImplemented" in exc.id:
                return True
            if isinstance(exc, ast.Attribute) and "NotImplemented" in exc.attr:
                return True
        if isinstance(child, ast.Call) and isinstance(child.func, ast.Name):
            if "NotImplemented" in child.func.id:
                return True
    return False


def _action_kind(call: ast.Call) -> str | None:
    func = call.func
    if isinstance(func, ast.Name) and func.id in ("action", "check"):
        return func.id
    if isinstance(func, ast.Attribute) and func.attr in ("action", "check"):
        return func.attr
    return None


def _name_call_kind(call: ast.Call) -> str | None:
    """Explicit registration call only: `action(...)` / `check(...)`, not `page.check(...)`."""
    func = call.func
    if isinstance(func, ast.Name) and func.id in ("action", "check"):
        return func.id
    return None


def _module_and_class_statements(body: list[ast.stmt]):
    for statement in body:
        yield statement
        if isinstance(statement, ast.ClassDef):
            yield from statement.body


def _decorator_key(decorator: ast.AST) -> tuple[str, str] | None:
    if not isinstance(decorator, ast.Call):
        return None
    kind = _action_kind(decorator)
    if not kind:
        return None
    key = _const_str(decorator.args[0]) if decorator.args else None
    if key is None:
        for keyword in decorator.keywords:
            if keyword.arg in ("key", "name"):
                key = _const_str(keyword.value)
                break
    return (kind, key) if key is not None else None


def _functions_in(body: list[ast.stmt]):
    for statement in body:
        if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef)):
            yield statement
        elif isinstance(statement, ast.ClassDef):
            for child in statement.body:
                if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    yield child


def analyze_page_object(source_text: str, assertion_helpers: set[str] | None = None) -> PageAnalysis:
    """AST analysis of a single Python Page Object file/module text.

    ``assertion_helpers`` may list function/method names decorated with
    ``@assertion`` in external helper modules; calls to them count as checks.
    """
    try:
        tree = ast.parse(source_text)
    except SyntaxError:
        return {"actions": {}, "checks": {}, "testIds": set()}

    local_assertion_helpers = extract_assertion_helpers(source_text)
    assertion_helpers = set(assertion_helpers or ()) | local_assertion_helpers
    assertion_comments = _assertion_marker_comments(source_text)
    helpers: dict[str, dict[str, Any]] = {}
    test_ids: set[str] = set()

    def collect_function(func: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        info = _inspect_node(func, assertion_helpers, assertion_comments)
        helpers[func.name] = {
            "direct_assertions": info["direct_assertions"],
            "called_identifiers": info["called_identifiers"],
            **_function_contract(func),
        }
        test_ids.update(info["test_ids"])

    for func in _functions_in(tree.body):
        collect_function(func)

    def helper_assertions(name: str, visited: set[str] | None = None) -> int:
        visited = visited or set()
        if name in visited:
            return 0
        visited.add(name)
        info = helpers.get(name)
        if not info:
            return 0
        total = info["direct_assertions"]
        for callee in info["called_identifiers"]:
            total += helper_assertions(callee, visited)
        return total

    actions: dict[str, PageEntryInfo] = {}
    checks: dict[str, PageEntryInfo] = {}

    def register(kind: str, key: str, body_node: ast.AST, source_node: ast.AST) -> None:
        segment = ast.get_source_segment(source_text, source_node) or ""
        contract = _function_contract(body_node if isinstance(body_node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)) else source_node)
        if _contains_not_implemented(body_node):
            entry = {"status": "stub", "assertions": 0, "body": segment, **contract}
            (actions if kind == "action" else checks)[key] = entry
            return
        info = _inspect_node(body_node, assertion_helpers, assertion_comments)
        test_ids.update(info["test_ids"])
        assertions = info["direct_assertions"]
        for callee in info["called_identifiers"]:
            assertions += helper_assertions(callee)
        if kind == "action":
            actions[key] = {"status": "implemented", "assertions": assertions, "body": segment, **contract}
        else:
            checks[key] = {
                "status": "implemented" if assertions > 0 else "weak",
                "assertions": assertions,
                "body": segment,
                **contract,
            }

    for statement in _module_and_class_statements(tree.body):
        if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for decorator in statement.decorator_list:
                parsed = _decorator_key(decorator)
                if parsed:
                    register(parsed[0], parsed[1], statement, statement)
        elif isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Call):
            call = statement.value
            kind = _name_call_kind(call)
            if not kind or len(call.args) < 2:
                continue
            key = _const_str(call.args[0])
            if key is None:
                continue
            fn_arg = call.args[1]
            if isinstance(fn_arg, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
                register(kind, key, fn_arg, statement)
            elif isinstance(fn_arg, ast.Name) and fn_arg.id in helpers:
                info = helpers[fn_arg.id]
                assertions = info["direct_assertions"]
                for callee in info["called_identifiers"]:
                    assertions += helper_assertions(callee)
                contract = {
                    "acceptsData": info.get("acceptsData", False),
                    "requiresData": info.get("requiresData", False),
                }
                if kind == "action":
                    actions[key] = {
                        "status": "implemented",
                        "assertions": assertions,
                        "body": ast.get_source_segment(source_text, statement) or "",
                        **contract,
                    }
                else:
                    checks[key] = {
                        "status": "implemented" if assertions > 0 else "weak",
                        "assertions": assertions,
                        "body": ast.get_source_segment(source_text, statement) or "",
                        **contract,
                    }

    manifest = _manifest_keys(tree)
    for key in manifest["action"]:
        if key not in actions:
            actions[key] = {
                "status": "implemented",
                "assertions": 1,
                "body": "PAGE_ACTIONS",
                "acceptsData": True,
                "requiresData": False,
            }
    for key in manifest["check"]:
        if key not in checks:
            checks[key] = {
                "status": "implemented",
                "assertions": 1,
                "body": "PAGE_CHECKS",
                "acceptsData": True,
                "requiresData": False,
            }
    return {"actions": actions, "checks": checks, "testIds": test_ids}


def duplicate_page_keys(source_text: str) -> list[str]:
    """Return Page Object keys registered more than once: `action:key` / `check:key`."""
    try:
        tree = ast.parse(source_text)
    except SyntaxError:
        return []
    counts: dict[tuple[str, str], int] = {}
    for statement in _module_and_class_statements(tree.body):
        if isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Call):
            call = statement.value
            kind = _name_call_kind(call)
            key = _const_str(call.args[0]) if kind and call.args else None
            if kind and key:
                counts[(kind, key)] = counts.get((kind, key), 0) + 1
    # Every decorated function counts at any nesting depth, and a function with
    # several decorators registers every one of them (parity with TypeScript).
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for decorator in node.decorator_list:
                parsed = _decorator_key(decorator)
                if parsed:
                    counts[parsed] = counts.get(parsed, 0) + 1
    return [f"{kind}:{key}" for (kind, key), count in sorted(counts.items()) if count > 1]


def declared_page_keys(source_text: str) -> dict[str, set[str]]:
    """Extract all action/check keys declared in Python Page Object text."""
    action: set[str] = set()
    check: set[str] = set()
    try:
        tree = ast.parse(source_text)
    except SyntaxError:
        return {"action": action, "check": check}

    for statement in _module_and_class_statements(tree.body):
        if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for decorator in statement.decorator_list:
                parsed = _decorator_key(decorator)
                if parsed:
                    (action if parsed[0] == "action" else check).add(parsed[1])
        elif isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Call):
            call = statement.value
            kind = _name_call_kind(call)
            if kind and call.args:
                key = _const_str(call.args[0])
                if key is not None:
                    (action if kind == "action" else check).add(key)
    manifest = _manifest_keys(tree)
    action.update(manifest["action"])
    check.update(manifest["check"])
    return {"action": action, "check": check}


def walk_files(directory: str, extensions: str | tuple[str, ...] | list[str]) -> list[str]:
    """Recursively collect files with the given extension(s), sorted."""
    path = Path(directory)
    if not path.exists():
        return []
    suffixes = (extensions,) if isinstance(extensions, str) else tuple(extensions)
    result: list[str] = []

    def walk(current: Path) -> None:
        for entry in sorted(current.iterdir(), key=lambda p: p.name):
            if entry.name in ("target", "node_modules") or entry.name.startswith("."):
                continue
            if entry.is_dir():
                walk(entry)
            elif any(entry.name.endswith(suffix) for suffix in suffixes):
                result.append(str(entry))

    walk(path)
    return result


def extract_used_test_ids(dirs: list[str]) -> set[str]:
    """Extract every `data-testid` used in the test layer (`pages/` and `lib/`)."""
    used: set[str] = set()
    extensions = (".py", ".ts", ".tsx", ".js", ".jsx", ".html", ".vue")
    for directory in dirs:
        for file in walk_files(directory, extensions):
            try:
                text = Path(file).read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            for pattern in (
                rf"get_by_test_id\(\s*[\"'`]({_TESTID})[\"'`]",
                rf"\b(?:test_id|click_test_id|expect_text|expect_count|expect_visible)\(\s*[^,\n]+,\s*[\"'`]({_TESTID})[\"'`]",
                rf"data-testid=[\"']?({_TESTID})[\"']?",
                rf"data-testid=\{{\s*[\"'`]({_TESTID})[\"'`]",
            ):
                for match in re.finditer(pattern, text):
                    used.add(match.group(1))
    return used


def page_object_id(table_id: str, tables_by_id: dict[str, dict[str, Any]] | None = None) -> str:
    """Resolve a table to the id of the Page Object module that owns its actions.

    ``pageObject: <table-id>`` lets several model tables share one Page Object
    module (for example two datagrids on the same page). Cycles and unknown
    targets are ignored here and reported by the model validation.
    """
    tables_by_id = tables_by_id or {}
    current = table_id
    seen: set[str] = set()
    while current in tables_by_id and current not in seen:
        seen.add(current)
        target = tables_by_id[current].get("pageObject")
        if not target or target == current:
            return current
        current = str(target)
    return current


def read_page_module_text(pages_dir: str, table_id: str) -> str:
    """Read the Python Page Object module text for a table.

    Supports `pages/<stem>.py`, `pages/<table.id>.py`, and optional section
    package `pages/<stem>/*.py`.
    """
    base = Path(pages_dir)
    stem = page_file_stem(table_id)
    parts: list[str] = []
    for name in (f"{stem}.py", f"{table_id}.py"):
        main = base / name
        if main.exists():
            parts.append(main.read_text(encoding="utf-8"))
            break
    for dirname in (stem, table_id):
        section_dir = base / dirname
        if section_dir.exists() and section_dir.is_dir():
            for entry in sorted(section_dir.iterdir(), key=lambda p: p.name):
                if entry.is_file() and entry.name.endswith(".py"):
                    parts.append(entry.read_text(encoding="utf-8"))
            break
    return "\n".join(parts)
