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

import json
import re
import time
import warnings
from contextlib import nullcontext
from typing import Any, Callable

try:
    import allure as _allure
except ImportError:  # pragma: no cover - Allure is an optional runtime dependency
    _allure = None

from .data import GENERATORS, Data, StateRef, case_token, create_data, enter_case
from .keys import key_of, slug, transliterate
from .text import diff_line, normalize_eol, same_generated_text, same_text


def resolve_data(value: Any, state: dict[str, Any]) -> Any:
    """Resolve lazy state references in step/expectation data recursively."""
    if isinstance(value, StateRef):
        if value.key not in state:
            raise KeyError(f"ATF state key {value.key!r} is not set")
        return state[value.key]
    if isinstance(value, dict):
        if set(value) == {"$state"} or set(value) == {"$ref"}:
            key = value.get("$state", value.get("$ref"))
            if key not in state:
                raise KeyError(f"ATF state key {key!r} is not set")
            return state[key]
        return {key: resolve_data(item, state) for key, item in value.items()}
    if isinstance(value, list):
        return [resolve_data(item, state) for item in value]
    return value


class NotImplementedStep(NotImplementedError):
    """Raised by generated Page Object stubs."""


class ResourceTracker:
    """LIFO cleanup registry shared by the actions of one case or chain.

    ``ctx.track_cleanup(callback)`` registers project teardown work; the runtime
    invokes the callbacks in reverse order after the case/chain finishes, even
    when a step fails. Cleanup errors are reported as warnings so they do not
    replace the original test failure.
    """

    def __init__(self) -> None:
        self._callbacks: list[Callable[[], Any]] = []

    def track(self, callback: Callable[[], Any]) -> Callable[[], Any]:
        self._callbacks.append(callback)
        return callback

    def __len__(self) -> int:
        return len(self._callbacks)

    def count(self) -> int:
        """Number of registered callbacks (parity with the TypeScript tracker)."""
        return len(self._callbacks)

    def cleanup(self) -> None:
        callbacks, self._callbacks = list(reversed(self._callbacks)), []
        for callback in callbacks:
            try:
                callback()
            except Exception as error:  # noqa: BLE001 - cleanup must not hide the test failure
                warnings.warn(f"ATF cleanup callback failed: {error!r}", RuntimeWarning, stacklevel=2)


class StepSkipped(Exception):
    """Raised by ``ctx.skip(reason)``; the runtime converts it to a test skip."""

    def __init__(self, reason: str = "") -> None:
        super().__init__(reason)
        self.reason = reason


def _raise_skip(reason: str) -> None:
    """Skip the current pytest test (or unittest.SkipTest outside pytest)."""
    try:
        import pytest
    except ImportError:  # pragma: no cover - pytest is optional in light runtime users
        import unittest

        raise unittest.SkipTest(reason) from None
    pytest.skip(reason)


_ATTACHMENT_TYPES = {
    "application/json": "JSON",
    "text/json": "JSON",
    "image/png": "PNG",
    "image/jpeg": "JPG",
    "text/csv": "CSV",
    "text/html": "HTML",
    "application/xml": "XML",
    "text/xml": "XML",
}


def _attach(name: str, body: Any, attachment_type: str | None = None, extension: str | None = None) -> Any:
    if _allure is None:
        return None
    try:
        options: dict[str, Any] = {"name": str(name)}
        if attachment_type:
            enum = getattr(_allure, "attachment_type", None)
            value = getattr(enum, attachment_type, None) if enum is not None else None
            if value is not None:
                options["attachment_type"] = value
        if extension:
            options["extension"] = extension
        return _allure.attach(body, **options)
    except Exception:  # noqa: BLE001 - attachments must never break a test
        return None


def assertion(func: Callable[..., Any] | None = None) -> Any:
    """Mark a Page Object helper as assertion-bearing for static analysis.

    Decorate reusable helpers in another module with ``@assertion`` (or the
    factory form ``@assertion()``); the AST analyzer then counts calls such as
    ``helper.check_created()`` as real checks instead of weak ones.
    """

    def mark(target: Callable[..., Any]) -> Callable[..., Any]:
        setattr(target, "__atf_assertion__", True)
        return target

    if func is None:
        return mark
    return mark(func)


def wait_until(
    predicate: Callable[[], Any],
    *,
    timeout: float = 10.0,
    interval: float = 0.2,
    msg: str = "",
) -> Any:
    """Poll ``predicate`` until it returns a truthy value or the timeout expires."""
    deadline = time.monotonic() + float(timeout)
    last_error: Exception | None = None
    while True:
        try:
            value = predicate()
            if value:
                return value
            last_error = None
        except Exception as error:  # noqa: BLE001 - transient polling errors are retried
            last_error = error
        if time.monotonic() >= deadline:
            detail = f" (last error: {last_error!r})" if last_error is not None else ""
            raise AssertionError(msg or f"condition was not met within {timeout}s{detail}")
        time.sleep(interval)


def wait_for(
    page_or_ctx: Any,
    target: Any,
    *,
    state: str = "visible",
    timeout: float = 10.0,
    interval: float = 0.2,
    msg: str = "",
) -> Any:
    """Wait for a callable, CSS selector string or Playwright locator.

    Useful from reusable helpers that receive either ``ctx`` or ``page``.
    A callable is polled through :func:`wait_until`; a selector is resolved
    against the page; a locator uses Playwright's ``wait_for``.
    """
    if callable(target):
        return wait_until(target, timeout=timeout, interval=interval, msg=msg)
    page = page_or_ctx.page if hasattr(page_or_ctx, "page") else page_or_ctx
    if page is None and hasattr(page_or_ctx, "get"):
        page = page_or_ctx.get("page")
    if isinstance(target, str):
        if page is None:
            raise RuntimeError("wait_for requires a page for a selector target")
        locator = page.locator(target)
        target = locator.first if hasattr(locator, "first") else locator
    waiter = getattr(target, "wait_for", None)
    if waiter is None:
        raise TypeError("wait_for expects a callable, a CSS selector or a Playwright locator")
    return waiter(state=state, timeout=float(timeout) * 1000)


class PageContext:
    """Context passed to Page Object actions and checks.

    `ctx.page` is always available; any extra keyword arguments (fixtures) are
    exposed as attributes as well. The runtime adds build/known-bug/soft-assert
    helpers, polling, shared step state, and a cleanup registry for project
    actions.
    """

    def __init__(self, **values: Any) -> None:
        self.__dict__.update(values)
        if not isinstance(self.__dict__.get("state"), dict):
            self.__dict__["state"] = {}

    def __getitem__(self, key: str) -> Any:
        return self.__dict__[key]

    def get(self, key: str, default: Any = None) -> Any:
        return self.__dict__.get(key, default)

    def set_state(self, key: str, value: Any) -> Any:
        """Store a value in the case/chain-wide shared state."""
        self.state[key] = value
        return value

    def get_state(self, key: str, default: Any = None) -> Any:
        """Read a value from the case/chain-wide shared state."""
        return self.state.get(key, default)

    def track_cleanup(self, callback: Callable[[], Any]) -> Callable[[], Any]:
        """Register a teardown callback for the current case/chain."""
        tracker = self.get("_resources")
        if not isinstance(tracker, ResourceTracker):
            tracker = ResourceTracker()
            self.__dict__["_resources"] = tracker
        return tracker.track(callback)

    def wait_until(
        self,
        predicate: Callable[[], Any],
        *,
        timeout: float = 10.0,
        interval: float = 0.2,
        msg: str = "",
    ) -> Any:
        """Poll ``predicate`` until it returns a truthy value or the timeout expires."""
        return wait_until(predicate, timeout=timeout, interval=interval, msg=msg)

    def wait_for(
        self,
        target: Any,
        *,
        state: str = "visible",
        timeout: float = 10.0,
        interval: float = 0.2,
        msg: str = "",
    ) -> Any:
        """Wait for a callable, CSS selector or Playwright locator."""
        return wait_for(self, target, state=state, timeout=timeout, interval=interval, msg=msg)

    def skip(self, reason: str = "") -> None:
        """Skip the current test; cleanup callbacks still run."""
        raise StepSkipped(str(reason))

    def attach_text(self, name: str, content: Any) -> Any:
        """Attach a text block to the current Allure step."""
        return _attach(name, str(content), "TEXT", "txt")

    def attach_json(self, name: str, data: Any) -> Any:
        """Attach a JSON document to the current Allure step."""
        try:
            body = json.dumps(data, ensure_ascii=False, indent=2, default=str)
        except Exception:  # noqa: BLE001 - diagnostics must never break a test
            try:
                body = repr(data)
            except Exception:  # noqa: BLE001
                body = "<unserializable data>"
        return _attach(name, body, "JSON", "json")

    def attach_bytes(
        self,
        name: str,
        content: bytes | bytearray | str,
        *,
        mime_type: str | None = None,
        extension: str | None = None,
    ) -> Any:
        """Attach binary content to the current Allure step."""
        body = content.encode("utf-8") if isinstance(content, str) else bytes(content)
        attachment_type = _ATTACHMENT_TYPES.get(str(mime_type or "").lower())
        if extension is None and mime_type:
            extension = {
                "application/json": "json",
                "text/json": "json",
                "text/plain": "txt",
                "text/csv": "csv",
                "image/png": "png",
                "image/jpeg": "jpg",
                "text/html": "html",
                "application/xml": "xml",
                "text/xml": "xml",
            }.get(str(mime_type).lower(), "bin")
        if mime_type is None and attachment_type is None:
            attachment_type = "TEXT"
        return _attach(name, body, attachment_type, extension)

    def soft_assert(self, cond: Any, *, bugs: Any = None, msg: str = "") -> None:
        """Project-configured known-bug aware assertion."""
        provider = self.get("_soft_assert")
        if provider is None:
            if not cond:
                raise AssertionError(msg)
            return
        build = self.get("build")
        if build is None:
            raise RuntimeError("ctx.soft_assert requires runtime.buildFixture in atf.config")
        provider(str(build), cond, bugs=list(bugs or []), msg=msg)

    def known_bug(self, bugs: Any = None, *, msg: str = "", swallow: tuple[type[BaseException], ...] = (AssertionError,)):
        """Project-configured context manager for known-bug blocks."""
        provider = self.get("_known_bug")
        if provider is None:
            return nullcontext()
        build = self.get("build")
        if build is None:
            raise RuntimeError("ctx.known_bug requires runtime.buildFixture in atf.config")
        return provider(str(build), list(bugs or []), msg=msg, swallow=swallow)


class PageRegistry:
    """Registry of Page Object actions and checks used by `define_page`."""

    def __init__(self) -> None:
        self.actions: dict[str, Callable[..., Any]] = {}
        self.checks: dict[str, Callable[..., Any]] = {}

    def action(self, key: str, fn: Callable[..., Any] | None = None):
        def register(func: Callable[..., Any]):
            if key in self.actions:
                raise ValueError(f'duplicate action key "{key}" in Page Object')
            self.actions[key] = func
            return func

        if fn is not None:
            return register(fn)
        return register

    def check(self, key: str, fn: Callable[..., Any] | None = None):
        def register(func: Callable[..., Any]):
            if key in self.checks:
                raise ValueError(f'duplicate check key "{key}" in Page Object')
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


def _ctx_page(ctx: Any) -> Any:
    return ctx.page if hasattr(ctx, "page") else ctx["page"]


def _wait_ready(ctx: Any, ready: str | None, timeout: float) -> None:
    if not ready:
        return
    page = _ctx_page(ctx)
    locator = page.locator(ready)
    if hasattr(locator, "first"):
        locator = locator.first
    locator.wait_for(state="visible", timeout=float(timeout) * 1000)


def graph_open_menu(
    ctx: Any,
    label: str,
    *,
    wait_ms: int = 300,
    collapse: str = "Collapse",
    ready: str | None = None,
    ready_timeout: float = 10.0,
) -> None:
    """Open a sidebar menu item; expands a collapsed sidebar when needed."""
    page = _ctx_page(ctx)
    link = page.get_by_role("link", name=label, exact=True)
    if not link.is_visible():
        toggle = page.get_by_role("button", name=collapse)
        if toggle.count() and toggle.is_visible():
            toggle.click()
            if wait_ms:
                page.wait_for_timeout(wait_ms)
    try:
        link.click(force=True, no_wait_after=True, timeout=5000)
    except Exception:
        # SPA can be busy and block the synthetic click; fall back to the link href.
        href = None
        try:
            href = link.get_attribute("href")
        except Exception:
            href = None
        if href:
            page.goto(href, wait_until="domcontentloaded")
        else:
            link.evaluate("el => el.click()")
    if wait_ms:
        page.wait_for_timeout(wait_ms)
    _wait_ready(ctx, ready, ready_timeout)


def graph_open_page(
    ctx: Any,
    url: str,
    *,
    ready: str | None = None,
    ready_timeout: float = 10.0,
) -> None:
    """Open a direct page (menu-source: false) without waiting for full load."""
    page = _ctx_page(ctx)
    page.goto(url, wait_until="domcontentloaded")
    _wait_ready(ctx, ready, ready_timeout)


def graph_expect_page(ctx: Any, pattern: str, *, timeout: float | None = None) -> None:
    """Assert that the current URL matches ``pattern`` (regex string)."""
    page = _ctx_page(ctx)
    compiled = re.compile(pattern)
    target = 10.0 if timeout is None else float(timeout)
    expect = ctx.get("expect") if hasattr(ctx, "get") else getattr(ctx, "expect", None)
    if expect is not None:
        expect(page).to_have_url(compiled, timeout=target * 1000)
        return
    if hasattr(ctx, "wait_until"):
        ctx.wait_until(lambda: compiled.search(page.url), timeout=target, msg=f"URL does not match {pattern!r}: {page.url}")
        return
    deadline = time.monotonic() + target
    while not compiled.search(page.url):
        if time.monotonic() >= deadline:
            raise AssertionError(f"URL does not match {pattern!r}: {page.url}")
        time.sleep(0.2)


def run_case(
    data: dict[str, Any],
    *,
    page: Any,
    actions: dict[str, Callable[..., Any]],
    checks: dict[str, Callable[..., Any]],
    **context_values: Any,
) -> None:
    """Run one generated case: steps and their expectations in order."""
    resources = ResourceTracker()
    state = context_values.get("state")
    if not isinstance(state, dict):
        state = {}
    context = PageContext(page=page, _resources=resources, **{**context_values, "state": state})

    def case_step(title: str):
        return _allure.step(title) if _allure is not None else nullcontext()

    skip_reason: str | None = None
    try:
        for step in data.get("steps", []):
            key = step.get("id") or slug(step.get("text", ""))
            action = actions.get(key)
            if action is None:
                raise NotImplementedStep(f"not implemented: {key}")
            with case_step(step.get("text") or key):
                result = action(context, resolve_data(step.get("data"), context.state))
                if step.get("save"):
                    context.set_state(str(step["save"]), result)
            for expectation in step.get("expects", []):
                check_key = expectation.get("id") or slug(expectation.get("text", ""))
                check = checks.get(check_key)
                if check is None:
                    raise NotImplementedStep(f"not implemented: {check_key}")
                with case_step(expectation.get("text") or check_key):
                    check(context, resolve_data(expectation.get("data"), context.state))
    except StepSkipped as error:
        skip_reason = error.reason
    finally:
        resources.cleanup()
    if skip_reason is not None:
        _raise_skip(skip_reason)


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

    A failed segment is recorded and the remaining segments still run. At the end
    an aggregate ``AssertionError`` fails the parent test, so a broken linked
    branch is visible both in pytest/Allure and in the chain summary.
    """
    resources = ResourceTracker()
    state = context_values.get("state")
    if not isinstance(state, dict):
        state = {}
    context = PageContext(page=page, _resources=resources, **{**context_values, "state": state})
    failures: list[tuple[str, BaseException]] = []
    skipped: list[tuple[str, str]] = []

    def case_step(title: str):
        return _allure.step(title) if _allure is not None else nullcontext()

    def execute_segment(segment: dict[str, Any]) -> None:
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
        segment_values["state"] = state
        segment_context = PageContext(**segment_values)
        for step in segment.get("steps", []):
            key = step.get("id") or slug(step.get("text", ""))
            action = segment_actions.get(key)
            if action is None:
                raise NotImplementedStep(f"not implemented: {key}")
            with case_step(step.get("text") or key):
                result = action(segment_context, resolve_data(step.get("data"), segment_context.state))
                if step.get("save"):
                    segment_context.set_state(str(step["save"]), result)
            for expectation in step.get("expects", []):
                check_key = expectation.get("id") or slug(expectation.get("text", ""))
                check = segment_checks.get(check_key)
                if check is None:
                    raise NotImplementedStep(f"not implemented: {check_key}")
                with case_step(expectation.get("text") or check_key):
                    check(segment_context, resolve_data(expectation.get("data"), segment_context.state))

    def run_segment(segment: dict[str, Any], name: str, raise_on_failure: bool) -> None:
        try:
            execute_segment(segment)
        except StepSkipped as error:
            skipped.append((name, error.reason))
        except Exception as error:  # noqa: BLE001 - keep the chain going
            failures.append((name, error))
            if raise_on_failure:
                raise

    skip_reason: str | None = None
    try:
        for segment in data.get("segments", []):
            name = segment.get("name") or "segment"
            if subtests is not None:
                with subtests.test(msg=name):
                    run_segment(segment, name, True)
            else:
                run_segment(segment, name, False)
        if failures:
            details = "; ".join(f"{name}: {type(error).__name__}: {error}" for name, error in failures)
            raise AssertionError(f"chain segment(s) failed ({len(failures)}): {details}") from failures[0][1]
        if skipped:
            details = "; ".join(f"{name}: {reason}" for name, reason in skipped)
            skip_reason = f"chain segment(s) skipped ({len(skipped)}): {details}"
    finally:
        resources.cleanup()
    if skip_reason is not None:
        _raise_skip(skip_reason)


from .nested import NestedTable, click_js, compact_text, norm_text, pick_option  # noqa: E402  (re-exported runtime helpers)


__all__ = [
    "Data",
    "NestedTable",
    "click_js",
    "compact_text",
    "norm_text",
    "pick_option",
    "GENERATORS",
    "NotImplementedStep",
    "PageContext",
    "PageRegistry",
    "ResourceTracker",
    "StateRef",
    "StepSkipped",
    "assertion",
    "case_token",
    "create_data",
    "define_page",
    "diff_line",
    "enter_case",
    "graph_expect_page",
    "graph_open_menu",
    "graph_open_page",
    "key_of",
    "normalize_eol",
    "open_page",
    "run_case",
    "run_chain",
    "resolve_data",
    "same_text",
    "same_generated_text",
    "slug",
    "transliterate",
    "wait_for",
    "wait_until",
]
