"""Quality ratchet for the test harness."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any


def read_baseline(path: str) -> dict[str, Any] | None:
    file = Path(path)
    if not file.exists():
        return None
    return json.loads(file.read_text(encoding="utf-8"))


def update_baseline(
    path: str,
    section: str,
    values: dict[str, int],
    note: str | None = None,
) -> dict[str, Any]:
    """Write a baseline section, preserving the others and `note`."""
    current = read_baseline(path) or {}
    next_data = dict(current)
    next_data[section] = {**(current.get(section) or {}), **values}
    if note:
        next_data["note"] = note
    file = Path(path)
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(json.dumps(next_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    return next_data


def check_ratchet(
    *,
    label: str,
    current: int,
    baseline: int,
    direction: str = "up",
) -> dict[str, str]:
    """Compare the current value with the baseline.

    `down` direction is for metrics that should only fall (redundant cases).
    """
    worse = current < baseline if direction == "up" else current > baseline
    better = current > baseline if direction == "up" else current < baseline
    if worse:
        return {
            "problem": (
                f"{label}: {current}, baseline is {baseline} — worse than pinned. "
                "Restore the checks or raise the baseline deliberately."
            )
        }
    if better:
        return {"improved": f"{label}: {current}, baseline is {baseline} — raise the baseline (--write-baseline)."}
    return {}
