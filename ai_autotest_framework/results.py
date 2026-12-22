"""Results of the generated Playwright specs (Allure `*-result.json`)."""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .cli_options import option_string, parse_cli_options
from .requirements import REQUIREMENT_CODE

_RANK = {"failed": 4, "broken": 3, "skipped": 2, "passed": 1, "unknown": 0}
_STATUSES = {"passed", "failed", "broken", "skipped"}


def _merge_status(previous: str, nxt: str) -> str:
    return nxt if _RANK.get(nxt, 0) > _RANK.get(previous, 0) else previous


def not_implemented_keys(result: dict[str, Any]) -> list[str]:
    keys: set[str] = set()

    def walk(node: Any) -> None:
        if not isinstance(node, dict):
            return
        todo = re.match(r"^TODO:\s*(.+)$", str(node.get("name") or "").strip())
        if todo and node.get("status") == "broken":
            keys.add(todo.group(1).strip())
        for step in node.get("steps") or []:
            walk(step)

    for step in result.get("steps") or []:
        walk(step)
    message = str((result.get("statusDetails") or {}).get("message") or "").strip()
    first_line = message.split("\n")[0] if message else ""
    skip = re.match(r"^(?:not implemented|missing):\s*(.+)$", first_line, re.IGNORECASE)
    if skip:
        for key in skip.group(1).split(","):
            if key.strip():
                keys.add(key.strip())
    for label in result.get("labels") or []:
        if isinstance(label, dict) and label.get("name") == "not-implemented" and label.get("value"):
            keys.add(str(label["value"]))
    return sorted(keys)


def _read_allure_result(file: Path) -> dict[str, Any] | None:
    try:
        result = json.loads(file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    labels = result.get("labels") or []
    tc = next(
        (str(label.get("value")) for label in labels if isinstance(label, dict) and label.get("name") == "tc"), ""
    )
    if not tc:
        return None
    status = result.get("status") if result.get("status") in _STATUSES else "unknown"
    duration = max(0, int(result.get("stop") or 0) - int(result.get("start") or 0))
    reqs = []
    for label in labels:
        if isinstance(label, dict) and label.get("name") == "tag":
            value = str(label.get("value", "")).lstrip("@")
            if REQUIREMENT_CODE.match(value):
                reqs.append(value)
    return {
        "tc": tc,
        "status": status,
        "durationMs": duration,
        "notImplemented": not_implemented_keys(result),
        "reqs": reqs,
    }


def read_allure_cases(directory: str) -> dict[str, dict[str, Any]]:
    cases: dict[str, dict[str, Any]] = {}
    base = Path(directory)
    if not base.exists():
        return cases
    for file in sorted(base.iterdir(), key=lambda p: p.name):
        if not file.name.endswith("-result.json"):
            continue
        result = _read_allure_result(file)
        if not result:
            continue
        previous = cases.get(result["tc"])
        if previous and _RANK.get(previous["status"], 0) >= _RANK.get(result["status"], 0):
            continue
        cases[result["tc"]] = {
            "tc": result["tc"],
            "status": result["status"],
            "durationMs": result["durationMs"],
            "notImplemented": result["notImplemented"],
        }
    return cases


def read_allure_results(directory: str) -> dict[str, dict[str, Any]]:
    results: dict[str, dict[str, Any]] = {}
    base = Path(directory)
    if not base.exists():
        return results
    for file in sorted(base.iterdir(), key=lambda p: p.name):
        if not file.name.endswith("-result.json"):
            continue
        result = _read_allure_result(file)
        if not result:
            continue
        status = result["status"]
        duration = result["durationMs"]
        tc = result["tc"]
        for code in result["reqs"]:
            current = results.get(code)
            if current:
                current["status"] = _merge_status(current["status"], status)
                current["durationMs"] += duration
                if tc and tc not in current["cases"]:
                    current["cases"].append(tc)
                for key in result["notImplemented"]:
                    if key not in current["notImplemented"]:
                        current["notImplemented"].append(key)
            else:
                results[code] = {
                    "status": status,
                    "durationMs": duration,
                    "cases": [tc] if tc else [],
                    "notImplemented": list(result["notImplemented"]),
                }
    for value in results.values():
        value["cases"].sort()
        value["notImplemented"].sort()
        if value["status"] == "skipped" and value["notImplemented"]:
            value["message"] = f"not implemented: {', '.join(value['notImplemented'])}"
    return results


def read_git_info(root: str) -> dict[str, str | None]:
    git_path = Path(root) / ".git"
    if not git_path.exists():
        return {"commit": None, "branch": None}
    git_dir = git_path
    if git_path.is_file():
        pointer = re.search(r"^gitdir:\s*(.+)$", git_path.read_text(encoding="utf-8"), re.MULTILINE)
        if not pointer:
            return {"commit": None, "branch": None}
        git_dir = (Path(root) / pointer.group(1).strip()).resolve()
    head_path = git_dir / "HEAD"
    if not head_path.exists():
        return {"commit": None, "branch": None}
    head = head_path.read_text(encoding="utf-8").strip()
    if not head.startswith("ref:"):
        return {"commit": head or None, "branch": "detached"}
    ref = head[4:].strip()
    branch = re.sub(r"^refs/heads/", "", ref)
    ref_path = git_dir / ref
    if ref_path.exists():
        return {"commit": ref_path.read_text(encoding="utf-8").strip() or None, "branch": branch}
    packed = git_dir / "packed-refs"
    if packed.exists():
        for line in packed.read_text(encoding="utf-8").splitlines():
            if not line or line.startswith("#"):
                continue
            parts = line.split(None, 1)
            if len(parts) == 2 and parts[1] == ref:
                return {"commit": parts[0], "branch": branch}
    return {"commit": None, "branch": branch}


def build_results_manifest(*, allure_dir: str, root: str) -> dict[str, Any]:
    requirements = read_allure_results(allure_dir)
    git = read_git_info(root)
    return {
        "version": 2,
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "commit": git["commit"],
        "branch": git["branch"],
        "requirements": requirements,
        "caseResults": read_allure_cases(allure_dir),
    }


def write_results_manifest(manifest: dict[str, Any], out_path: str) -> None:
    path = Path(out_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    data = dict(manifest)
    data["requirements"] = {code: manifest["requirements"][code] for code in sorted(manifest.get("requirements", {}))}
    data["caseResults"] = {
        code: manifest.get("caseResults", {})[code] for code in sorted(manifest.get("caseResults", {}))
    }
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def check_results_manifest(path: str) -> dict[str, Any]:
    counts = {"passed": 0, "skipped": 0, "failed": 0, "broken": 0, "unknown": 0}
    file = Path(path)
    if not file.exists():
        return {"ok": False, "problems": [f"results file not found: {path}"], "counts": counts, "commit": None}
    try:
        parsed = json.loads(file.read_text(encoding="utf-8"))
    except ValueError as error:
        return {
            "ok": False,
            "problems": [f"results.json is not valid JSON: {error}"],
            "counts": counts,
            "commit": None,
        }
    reqs = parsed.get("requirements") if isinstance(parsed, dict) else None
    if not isinstance(reqs, dict) or not reqs:
        return {
            "ok": False,
            "problems": ["results.json has no requirement results (`requirements` is empty)"],
            "counts": counts,
            "commit": parsed.get("commit")
            if isinstance(parsed, dict) and isinstance(parsed.get("commit"), str)
            else None,
        }
    problems: list[str] = []
    for code, entry in reqs.items():
        status = entry.get("status") if isinstance(entry, dict) and isinstance(entry.get("status"), str) else "unknown"
        counts[status] = counts.get(status, 0) + 1
        if status in ("failed", "broken"):
            problems.append(f"requirement {code}: {status}")
    for tc, entry in (parsed.get("caseResults") or {}).items():
        status = entry.get("status") if isinstance(entry, dict) and isinstance(entry.get("status"), str) else "unknown"
        if status in ("failed", "broken"):
            problems.append(f"case {tc}: {status}")
    return {
        "ok": not problems,
        "problems": problems,
        "counts": counts,
        "commit": parsed.get("commit") if isinstance(parsed.get("commit"), str) else None,
    }


def results_command(config: dict[str, Any], argv: list[str]) -> int:
    options = parse_cli_options(argv)
    paths = config["paths"]
    out_path = os.path.abspath(option_string(options, "out") or paths["resultsJson"])
    if options.get("check") is True:
        result = check_results_manifest(out_path)
        if not result["ok"]:
            print(f"Run results check failed ({out_path}):", file=os.sys.stderr)
            for problem in result["problems"][:30]:
                print(f"  - {problem}", file=os.sys.stderr)
            return 1
        short_commit = f", commit {result['commit'][:7]}" if result["commit"] else ""
        print(
            f"Run results OK: passed {result['counts']['passed']}, skipped {result['counts']['skipped']}, "
            f"failed 0, broken 0{short_commit}."
        )
        return 0
    allure_dir = os.path.abspath(option_string(options, "allure") or paths["allureDir"])
    manifest = build_results_manifest(allure_dir=allure_dir, root=paths["root"])
    write_results_manifest(manifest, out_path)
    print(f"Results: {len(manifest['requirements'])} requirements → {out_path}")
    return 0
