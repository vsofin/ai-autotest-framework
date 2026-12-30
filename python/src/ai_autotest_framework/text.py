"""Comparison of text artifacts independent of line endings.

The repository always uses LF, but a Windows working copy may contain CRLF:
an artifact must not appear stale because of that.
"""

from __future__ import annotations

import re


def normalize_eol(text: str) -> str:
    """Normalize CRLF and lone CR to LF."""
    return re.sub(r"\r\n?", "\n", text)


def _trim_trailing_blank_lines(text: str) -> str:
    lines = normalize_eol(text).split("\n")
    while lines and lines[-1].strip() == "":
        lines.pop()
    return "\n".join(lines)


def same_text(actual: str | None, expected: str) -> bool:
    """True if `actual` is present and matches `expected` regardless of EOL."""
    return actual is not None and normalize_eol(actual) == normalize_eol(expected)


def same_generated_text(actual: str | None, expected: str) -> bool:
    """Compare generated artifacts ignoring EOL and trailing blank lines (backlog M-03)."""
    return actual is not None and _trim_trailing_blank_lines(actual) == _trim_trailing_blank_lines(expected)


def diff_line(actual: str | None, expected: str) -> str:
    """Name the first line where the artifact diverges from the expected text."""
    if actual is None:
        return "file is missing"

    def lines(text: str) -> list[str]:
        result = normalize_eol(text).split("\n")
        if result and result[-1] == "":
            result.pop()
        return result

    have = lines(actual)
    want = lines(expected)
    limit = max(len(have), len(want))
    for index in range(limit):
        if index < len(have) and index < len(want) and have[index] == want[index]:
            continue
        left = have[index] if index < len(have) else "<end of file>"
        right = want[index] if index < len(want) else "<end of file>"
        return f"line {index + 1}: file has {left.strip()}, expected {right.strip()}"
    return ""
