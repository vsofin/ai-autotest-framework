"""Runtime helpers for generated Python (pytest-playwright) tests.

The module is intentionally dependency-light: it does not import the parser,
the AST analyzer, or the CLI. Import it from Page Objects and generated specs as::

    from ai_autotest_framework.runtime import Data, define_page

    actions, checks, action, check = define_page()


    @action("open-the-login-page")
    def _open(ctx, data=None):
        ctx.page.goto("/login")
"""

from __future__ import annotations

from contextlib import nullcontext
from typing import Any, Callable

try:
    import allure as _allure
except ImportError:  # pragma: no cover - Allure is an optional runtime dependency
    _allure = None

from .data import GENERATORS, Data, create_data
from .keys import key_of, slug, transliterate
from .text import diff_line, normalize_eol, same_text


class NotImplementedStep(NotImplementedError):
    """Raised by generated Page Object stubs."""


class PageContext:
    """Context passed to Page Object actions and checks.

    `ctx.page` is always available; any extra keyword arguments (fixtures) are
    exposed as attributes as well.
    """

    def __init__(self, **values: Any) -> None:
        self.__dict__.update(values)

    def __getitem__(self, key: str) -> Any:
        return self.__dict__[key]

    def get(self, key: str, default: Any = None) -> Any:
        return self.__dict__.get(key, default)


class PageRegistry:
    """Registry of Page Object actions and checks used by `define_page`."""

    def __init__(self) -> None:
        self.actions: dict[str, Callable[..., Any]] = {}
        self.checks: dict[str, Callable[..., Any]] = {}

    def action(self, key: str, fn: Callable[..., Any] | None = None):
        def register(func: Callable[..., Any]):
            self.actions[key] = func
            return func

        if fn is not None:
            return register(fn)
        return register

    def check(self, key: str, fn: Callable[..., Any] | None = None):
        def register(func: Callable[..., Any]):
            self.checks[key] = func
            return func

        if fn is not None:
            return register(fn)
        return register


def define_page() -> tuple[
    dict[str, Callable[..., Any]],
    dict[str, Callable[..., Any]],
    Callable[..., Any],
    Callable[..., Any],
]:
    """Create an isolated Page Object registry.

    Returns `(actions, checks, action, check)`. `action` and `check` can be used
    as decorators::

        @action("open-the-login-page")
        def _open(ctx, data=None): ...
    """
    registry = PageRegistry()
    return registry.actions, registry.checks, registry.action, registry.check


def open_page(page: Any, url: str) -> Any:
    """Default `open` implementation used by generated specs."""
    return page.goto(url)


def run_case(
    data: dict[str, Any],
    *,
    page: Any,
    actions: dict[str, Callable[..., Any]],
    checks: dict[str, Callable[..., Any]],
    **context_values: Any,
) -> None:
    """Run one generated case: steps and their expectations in order."""
    context = PageContext(page=page, **context_values)

    def case_step(title: str):
        return _allure.step(title) if _allure is not None else nullcontext()

    for step in data.get("steps", []):
        key = step.get("id") or slug(step.get("text", ""))
        action = actions.get(key)
        if action is None:
            raise NotImplementedStep(f"not implemented: {key}")
        with case_step(step.get("text") or key):
            action(context, step.get("data"))
        for expectation in step.get("expects", []):
            check_key = expectation.get("id") or slug(expectation.get("text", ""))
            check = checks.get(check_key)
            if check is None:
                raise NotImplementedStep(f"not implemented: {check_key}")
            with case_step(expectation.get("text") or check_key):
                check(context, expectation.get("data"))




def run_chain(
    data: dict[str, Any],
    *,
    page: Any,
    actions: dict[str, Callable[..., Any]],
    checks: dict[str, Callable[..., Any]],
    subtests: Any = None,
    **context_values: Any,
) -> None:
    """Run a graph e2e chain: route + branch segments, optionally as subtests.

    `data` contains ``segments``, each with ``name`` and ``steps``.  When a
    link chain is executed with pytest-subtests, every segment is wrapped in
    its own subtest so a failed branch does not prevent the next linked
    scenario from running.
    """
    context = PageContext(page=page, **context_values)

    def case_step(title: str):
        return _allure.step(title) if _allure is not None else nullcontext()

    for segment in data.get("segments", []):
        name = segment.get("name") or "segment"
        # A segment may carry its own Page Object maps, so two tables of a chain
        # can declare the same key without overriding each other. A segment of
        # another role may also override its page and context.
        segment_actions = segment.get("actions") or actions
        segment_checks = segment.get("checks") or checks
        segment_values = dict(context.__dict__)
        if isinstance(segment.get("context"), dict):
            segment_values.update(segment["context"])
        if "page" in segment:
            segment_values["page"] = segment.get("page")
        segment_context = PageContext(**segment_values)
        wrapper = subtests.test(msg=name) if subtests is not None else nullcontext()
        with wrapper:
            for step in segment.get("steps", []):
                key = step.get("id") or slug(step.get("text", ""))
                action = segment_actions.get(key)
                if action is None:
                    raise NotImplementedStep(f"not implemented: {key}")
                with case_step(step.get("text") or key):
                    action(segment_context, step.get("data"))
                for expectation in step.get("expects", []):
                    check_key = expectation.get("id") or slug(expectation.get("text", ""))
                    check = segment_checks.get(check_key)
                    if check is None:
                        raise NotImplementedStep(f"not implemented: {check_key}")
                    with case_step(expectation.get("text") or check_key):
                        check(segment_context, expectation.get("data"))


__all__ = [
    "Data",
    "GENERATORS",
    "NotImplementedStep",
    "PageContext",
    "PageRegistry",
    "create_data",
    "define_page",
    "diff_line",
    "key_of",
    "normalize_eol",
    "open_page",
    "run_case",
    "run_chain",
    "same_text",
    "slug",
    "transliterate",
]
