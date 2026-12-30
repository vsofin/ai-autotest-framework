"""Reusable Playwright helpers for nested/repeatable tables and choice widgets.

These helpers handle UI patterns that repeat across projects: tables rendered
inside an edit form or drawer, Taiga/MUI-style comboboxes that re-render while
options load, and `choice-input` controls that open a chain of listboxes.
They only depend on the Playwright locator API and stay framework-agnostic.
"""

from __future__ import annotations

import re
import time
from typing import Any, Iterable


def assertion(func: Any = None) -> Any:
    """Mark a helper as assertion-bearing for the static AST analyzer."""

    def mark(target: Any) -> Any:
        setattr(target, "__atf_assertion__", True)
        return target

    if func is None:
        return mark
    return mark(func)


def norm_text(text: Any) -> str:
    value = "" if text is None else str(text)
    return re.sub(r"\s+", " ", value.replace("*", " ").strip().lower())


def compact_text(text: Any) -> str:
    return re.sub(r"\s+", "", "" if text is None else str(text)).lower()


def click_js(locator: Any) -> None:
    """Click an element through DOM events (safe when an overlay intercepts pointer events)."""
    method = getattr(locator, "evaluate", None)
    if callable(method):
        method(
            "el => { el.scrollIntoView && el.scrollIntoView({block: 'center'});"
            " if (el.focus) el.focus(); el.click(); }"
        )
    else:
        locator.click()


def _option_texts(options: Any) -> list[str]:
    try:
        return [norm_text(text) for text in options.all_text_contents()]
    except Exception:
        result: list[str] = []
        try:
            for index in range(options.count()):
                result.append(norm_text(options.nth(index).inner_text()))
        except Exception:
            return result
        return result


def pick_option(
    root: Any,
    value: Any,
    *,
    timeout: float = 3.0,
    interval: float = 0.15,
    locator_selector: str = '[role="option"]:visible',
) -> bool:
    """Pick the best matching visible option by exact, prefix, then substring text.

    All indexes of the current matcher are tried before a click failure is
    retried on the next polling iteration; a failed exact click never falls
    back to a less precise matcher.
    """
    wanted = norm_text(value)
    if not wanted:
        return False
    deadline = time.monotonic() + float(timeout)
    while True:
        options = root.locator(locator_selector)
        texts = _option_texts(options)
        for matcher in (
            lambda text: text == wanted,
            lambda text: text.startswith(wanted),
            lambda text: wanted in text,
        ):
            indexes = [index for index, text in enumerate(texts) if matcher(text)]
            if not indexes:
                continue
            for index in indexes:
                try:
                    click_js(options.nth(index))
                except Exception:
                    continue
                return True
            break
        if time.monotonic() >= deadline:
            return False
        time.sleep(interval)


class NestedTable:
    """Operations on a repeatable table scoped to a form/drawer/section.

    Args:
        page: Playwright page (used for waits and option popups).
        container: Locator containing the nested table.
        headers: Header labels that identify the table (stars are ignored).
        index: Selects among several matching tables inside ``container``.
    """

    def __init__(self, page: Any, container: Any, *, headers: Iterable[str] | None = None, index: int = 0) -> None:
        self.page = page
        self.container = container
        self.headers = [str(header) for header in (headers or [])]
        self.index = int(index)

    def _wait(self, ms: int = 150) -> None:
        if hasattr(self.page, "wait_for_timeout"):
            self.page.wait_for_timeout(ms)

    def table(self) -> Any:
        tables = self.container.locator("table")
        matches = []
        for index in range(tables.count()):
            table = tables.nth(index)
            labels = [norm_text(th.inner_text()) for th in table.locator("thead th").all()]
            if all(norm_text(header) in labels for header in self.headers):
                matches.append(table)
        if self.index < len(matches):
            return matches[self.index]
        if matches:
            return matches[min(self.index, len(matches) - 1)]
        if tables.count() > self.index:
            return tables.nth(self.index)
        raise AssertionError(f"nested table {self.headers!r} not found")

    def header_labels(self) -> list[str]:
        return [norm_text(th.inner_text()) for th in self.table().locator("thead th").all()]

    def column_index(self, header: str) -> int:
        wanted = norm_text(header)
        for index, label in enumerate(self.header_labels()):
            if label == wanted or label.startswith(wanted + " "):
                return index
        raise AssertionError(f"column {header!r} not found; headers: {self.header_labels()}")

    def rows(self) -> Any:
        return self.table().locator("tbody tr")

    def row_count(self) -> int:
        return self.rows().count()

    def new_button(self) -> Any:
        button = self.table().get_by_role("button", name="New", exact=True)
        if button.count() == 0:
            button = self.container.get_by_role("button", name="New", exact=True)
        return button.last

    def add_row(self, values: dict[str, Any]) -> Any:
        before = self.rows().count()
        click_js(self.new_button())
        deadline = time.monotonic() + 3.0
        while self.rows().count() <= before and time.monotonic() < deadline:
            self._wait(100)
        if self.rows().count() <= before:
            raise AssertionError("new nested table row did not appear")
        row = self.rows().last
        self.fill_row(row, values)
        return row

    def fill_row(self, row: Any, values: dict[str, Any]) -> None:
        for header, value in values.items():
            if value is None:
                continue
            cell = row.locator("td").nth(self.column_index(header))
            if cell.locator("app-choice-input").count() or cell.locator('[role="combobox"] button').count():
                self.select_choice(cell, value, header)
                continue
            checkbox = cell.locator('input[type="checkbox"], [role="switch"]').first
            if checkbox.count() and not cell.locator('input[type="text"]').count():
                want = bool(value)
                checked = False
                try:
                    checked = bool(checkbox.is_checked())
                except Exception:
                    checked = str(checkbox.get_attribute("aria-checked")).lower() == "true"
                if checked != want:
                    click_js(checkbox)
                self._wait(100)
                continue
            inp = cell.locator("input").first
            if inp.count() == 0:
                textarea = cell.locator("textarea").first
                if textarea.count():
                    textarea.fill(str(value))
                    self._wait(80)
                    continue
                raise AssertionError(f"cell {header!r} has no input")
            role = inp.get_attribute("role")
            if role == "combobox" or inp.get_attribute("tuiselect") is not None:
                self.select_combo(inp, value, header)
            else:
                inp.fill(str(value))
                try:
                    inp.press("Tab", timeout=1000)
                except Exception:
                    if hasattr(self.page, "keyboard"):
                        self.page.keyboard.press("Tab")
                self._wait(80)

    def select_combo(self, inp: Any, value: Any, header: str) -> None:
        click_js(inp)
        self._wait(200)
        if not pick_option(self.page, value, timeout=2.5):
            options = self.page.locator('[role="option"]:visible')
            if options.count():
                click_js(options.first)
                self._wait(200)
                return
            raise AssertionError(f"option {value!r} not found in column {header!r}")

    def select_choice(self, cell: Any, value: Any, header: str, *, kinds: Iterable[str] = ("target-group",)) -> None:
        wanted = norm_text(value)
        trigger = cell.locator("app-choice-input button").first
        if trigger.count() == 0:
            trigger = cell.locator('[role="combobox"] button').first
        click_js(trigger)
        self._wait(350)
        kind_set = {norm_text(item) for item in kinds}
        for _ in range(4):
            listbox = self.page.locator('[role="listbox"]:visible').last
            inner = listbox.locator('input[role="combobox"]').last
            if inner.count() and inner.is_visible():
                if inner.get_attribute("aria-expanded") != "true":
                    click_js(inner)
                    self._wait(300)
            options = self.page.locator('[role="option"]:visible')
            if pick_option(self.page, wanted, timeout=0.4):
                return
            try:
                texts = _option_texts(options)
            except Exception:
                texts = []
            kind_index = next((i for i, text in enumerate(texts) if text in kind_set), None)
            if kind_index is not None:
                click_js(options.nth(kind_index))
                self._wait(300)
                continue
            break
        raise AssertionError(f"option {value!r} not found in choice cell {header!r}")

    def row_values(self, row: Any) -> dict[str, str]:
        result: dict[str, str] = {}
        labels = [th.inner_text().replace("*", "").strip() for th in self.table().locator("thead th").all()]
        for header in labels:
            cell = row.locator("td").nth(self.column_index(header))
            inp = cell.locator("input").first
            if inp.count():
                try:
                    value = inp.input_value()
                except Exception:
                    value = ""
                if not value:
                    try:
                        value = inp.get_attribute("placeholder") or ""
                    except Exception:
                        value = ""
                result[header] = value
            else:
                result[header] = cell.inner_text().strip()
        return result

    def find_row(self, expected: dict[str, Any], *, timeout: float = 3.0) -> Any | None:
        deadline = time.monotonic() + timeout
        while True:
            for index in range(self.rows().count()):
                row = self.rows().nth(index)
                got = self.row_values(row)
                if all(compact_text(value) in compact_text(got.get(header, "")) for header, value in expected.items()):
                    return row
                try:
                    text = compact_text(row.inner_text())
                except Exception:
                    text = ""
                if all(compact_text(value) in text for value in expected.values()):
                    return row
            if time.monotonic() >= deadline:
                return None
            self._wait(150)

    @assertion
    def check_row(self, expected: dict[str, Any]) -> None:
        row = self.find_row(expected)
        if row is None:
            actual = [self.row_values(self.rows().nth(i)) for i in range(self.rows().count())]
            raise AssertionError(f"nested row {expected!r} not found; actual: {actual}")
        got = self.row_values(row)
        for header, value in expected.items():
            assert compact_text(value) in compact_text(got.get(header, "")), (
                f"nested row field {header}={value!r} was not saved: {got!r}"
            )

    def delete_row(self, expected: dict[str, Any]) -> None:
        row = self.find_row(expected)
        assert row is not None, f"row {expected!r} not found for deletion"
        button = row.get_by_role("button", name="Delete", exact=True)
        if button.count() == 0:
            button = row.locator("td").last.get_by_role("button", name="Delete", exact=True)
        click_js(button.last)
        self._wait(250)


__all__ = ["NestedTable", "click_js", "compact_text", "norm_text", "pick_option"]
