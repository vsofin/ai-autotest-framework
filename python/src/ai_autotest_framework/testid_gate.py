"""Gate for `data-testid` addresses: a new address must be used in a test or
explained in the allowlist.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Iterable

MIN_REASON = 8

TestIdPolicy = dict[str, Any]
TestIdGateResult = dict[str, Any]


def empty_policy() -> TestIdPolicy:
    return {
        "version": 1,
        "note": (
            "data-testid gate: legacy — debt from before the gate; allowed — deliberate exceptions with an explanation. "
            "A new unused address fails completeness --strict."
        ),
        "legacy": [],
        "allowed": {},
    }


def read_test_id_policy(path: str) -> TestIdPolicy:
    file = Path(path)
    if not file.exists():
        return empty_policy()
    data = json.loads(file.read_text(encoding="utf-8"))
    note = data.get("note") if isinstance(data, dict) else None
    legacy = data.get("legacy") if isinstance(data, dict) else None
    allowed = data.get("allowed") if isinstance(data, dict) else None
    return {
        "version": 1,
        "note": note if isinstance(note, str) else None,
        "legacy": [item for item in legacy if isinstance(item, str)] if isinstance(legacy, list) else [],
        "allowed": {key: value for key, value in allowed.items() if isinstance(key, str) and isinstance(value, str)}
        if isinstance(allowed, dict)
        else {},
    }


def _unique_sorted(values: Iterable[str]) -> list[str]:
    return sorted(set(values))


def write_test_id_policy(path: str, policy: TestIdPolicy) -> None:
    file = Path(path)
    file.parent.mkdir(parents=True, exist_ok=True)
    next_data: dict[str, Any] = {"version": 1}
    if policy.get("note"):
        next_data["note"] = policy["note"]
    next_data["legacy"] = _unique_sorted(policy.get("legacy", []))
    next_data["allowed"] = {key: policy["allowed"][key] for key in sorted(policy.get("allowed", {}))}
    file.write_text(json.dumps(next_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def evaluate_test_id_policy(
    *,
    app_test_ids: dict[str, list[str]],
    used_ids: Iterable[str],
    policy: TestIdPolicy,
) -> TestIdGateResult:
    all_ids = set(app_test_ids)
    used = set(used_ids)
    legacy = set(policy.get("legacy", []))
    allowed = dict(policy.get("allowed", {}))
    unused = sorted(test_id for test_id in all_ids if test_id not in used)

    new_unused = [test_id for test_id in unused if test_id not in legacy and test_id not in allowed]
    invalid_allowed = [
        test_id for test_id, reason in allowed.items() if test_id in all_ids and len(reason.strip()) < MIN_REASON
    ]
    stale_legacy = sorted(test_id for test_id in legacy if test_id not in all_ids or test_id in used)
    stale_allowed = sorted(test_id for test_id in allowed if test_id not in all_ids or test_id in used)

    return {
        "newUnused": [{"id": test_id, "files": app_test_ids.get(test_id, [])} for test_id in new_unused],
        "invalidAllowed": invalid_allowed,
        "staleLegacy": stale_legacy,
        "staleAllowed": stale_allowed,
        "legacyCount": len(legacy),
        "allowedCount": len(allowed),
        "ok": not new_unused and not invalid_allowed,
    }


def refresh_legacy(
    *,
    current_unused: Iterable[str],
    policy: TestIdPolicy,
    file_exists: bool,
) -> dict[str, Any]:
    unused = set(current_unused)
    if not file_exists:
        return {"policy": {**policy, "legacy": _unique_sorted(unused)}, "added": []}
    allowed = set(policy.get("allowed", {}))
    added = sorted(test_id for test_id in unused if test_id not in policy.get("legacy", []) and test_id not in allowed)
    legacy = [test_id for test_id in policy.get("legacy", []) if test_id in unused]
    kept_allowed = {test_id: reason for test_id, reason in policy.get("allowed", {}).items() if test_id in unused}
    return {
        "policy": {**policy, "legacy": _unique_sorted(legacy), "allowed": kept_allowed},
        "added": added,
    }
