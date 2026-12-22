"""Minimal case set: which model cases are actually needed (set cover)."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from .baseline import check_ratchet, read_baseline, update_baseline
from .cli_options import option_string, parse_cli_options
from .coverage import collect
from .requirements import epic_of
from .utr_obligations import (
    cases_corpus_for_req,
    extract_obligations,
    obligation_element_key,
    obligation_signal,
)

OPTIMAL_VERSION = 1
SERVICE_TAGS = {"system", "integration"}


def case_elements(
    item: dict[str, Any],
    *,
    requirements: dict[str, dict[str, Any]],
    deferred: set[str] | None,
    config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    elements: set[str] = set()
    service = any(tag in SERVICE_TAGS for tag in item.get("tags", []))
    active: list[str] = []
    case_roles = [str(role).strip().lower() for role in item.get("roles", []) if str(role).strip()]
    for code in item.get("reqs", []):
        requirement = requirements.get(code)
        if not requirement or requirement.get("kind") != "UI" or (deferred and epic_of(code) in deferred):
            continue
        active.append(code)
        elements.add(f"req:{code}")
        for role in case_roles:
            elements.add(f"role:{code}:{role}")
    for code in active:
        corpus = cases_corpus_for_req([item], code)
        obligations = extract_obligations(requirements[code].get("text", ""), (config or {}).get("utr"))
        for obligation in obligations:
            if obligation_signal(obligation, corpus, (config or {}).get("utr")):
                elements.add(obligation_element_key(code, obligation, obligations))
    return {"elements": elements, "active": active, "service": service}


def analyze_optimal(
    *,
    requirements: dict[str, dict[str, Any]],
    model: dict[str, Any],
    deferred: set[str] | None = None,
    config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    cases = sorted(model.get("tc", []), key=lambda item: item["id"])
    info: dict[str, dict[str, Any]] = {}
    for item in cases:
        info[item["id"]] = case_elements(item, requirements=requirements, deferred=deferred, config=config)

    coverers: dict[str, set[str]] = {}
    for case_id, entry in info.items():
        for element in entry["elements"]:
            coverers.setdefault(element, set()).add(case_id)

    roles: dict[str, str] = {}
    for case_id, entry in info.items():
        roles[case_id] = "service" if entry["service"] or not entry["elements"] else "candidate"

    def participating(case_id: str) -> bool:
        return roles[case_id] != "service"

    with_cases = {code for item in cases for code in info[item["id"]]["active"]}
    gaps: list[dict[str, str]] = []
    for code in sorted(with_cases):
        obligations = extract_obligations(requirements[code].get("text", ""), (config or {}).get("utr"))
        for obligation in obligations:
            element = obligation_element_key(code, obligation, obligations)
            if element not in coverers:
                gaps.append({"element": element, "cue": obligation["cue"]})

    selected: set[str] = set()
    for ids in coverers.values():
        active_ids = [case_id for case_id in ids if participating(case_id)]
        if len(active_ids) == 1:
            selected.add(active_ids[0])
    essential = set(selected)

    closed: set[str] = set()

    def close_by(case_id: str) -> None:
        closed.update(info[case_id]["elements"])

    for case_id in essential:
        close_by(case_id)
    pending = sorted(element for element in coverers if element not in closed)
    while pending:
        best: str | None = None
        best_gain = 0
        for case_id, entry in info.items():
            if not participating(case_id) or case_id in selected:
                continue
            gain = sum(1 for element in entry["elements"] if element in pending)
            if gain > best_gain or (gain == best_gain and best is not None and gain > 0 and case_id < best):
                best = case_id
                best_gain = gain
        if not best:
            break
        selected.add(best)
        close_by(best)
        pending = [element for element in pending if element not in info[best]["elements"]]

    for case_id, role in list(roles.items()):
        if role == "service":
            continue
        if case_id in essential:
            roles[case_id] = "essential"
        elif case_id in selected:
            roles[case_id] = "selected"
        else:
            roles[case_id] = "redundant"

    redundant = [
        {
            "id": item["id"],
            "covers": sorted(info[item["id"]]["elements"]),
            "also": [
                {
                    "element": element,
                    "cases": sorted(
                        case_id for case_id in coverers[element] if case_id != item["id"] and participating(case_id)
                    ),
                }
                for element in sorted(info[item["id"]]["elements"])
            ],
        }
        for item in cases
        if roles[item["id"]] == "redundant"
    ]

    def count(role: str) -> int:
        return sum(1 for value in roles.values() if value == role)

    return {
        "version": OPTIMAL_VERSION,
        "totals": {
            "cases": len(cases),
            "elements": len(coverers),
            "essential": count("essential"),
            "selected": count("selected"),
            "redundant": count("redundant"),
            "service": count("service"),
            "gaps": len(gaps),
        },
        "roles": roles,
        "redundant": redundant,
        "gaps": gaps,
        "elements": {element: sorted(ids) for element, ids in coverers.items()},
    }


def _percent(part: int, whole: int) -> int:
    return round(part * 100 / whole) if whole else 0


def format_optimal(report: dict[str, Any]) -> str:
    totals = report["totals"]
    lines = [
        f"Cases: {totals['cases']}; coverage elements: {totals['elements']}",
        f"  essential: {totals['essential']}, selected by coverage: {totals['selected']}, "
        f"service: {totals['service']}; minimal set — "
        f"{_percent(totals['essential'] + totals['selected'], totals['cases'])}% of the model",
        f"  redundant: {totals['redundant']}; obligations without a check: {totals['gaps']}",
    ]
    for item in report["redundant"]:
        same = [f"{entry['element']}: {', '.join(entry['cases'])}" for entry in item["also"] if entry["cases"]]
        lines.append(f"  - {item['id']}: {', '.join(item['covers'])}")
        lines.append(f"      also covered by: {'; '.join(same) or 'none'}")
    for gap in report["gaps"]:
        lines.append(f'  ! obligation without a check: {gap["element"]} ("{gap["cue"]}")')
    return "\n".join(lines)


def format_optimal_report(report: dict[str, Any], project_name: str = "the project") -> str:
    totals = report["totals"]
    lines = [
        f"# Minimal case set: {project_name}",
        "",
        "Generated by `atf optimal --report`.",
        "",
        "| Metric | Value |",
        "|---|---|",
        f"| Cases in the model | {totals['cases']} |",
        f"| Coverage elements | {totals['elements']} |",
        f"| Essential (only case of an element) | {totals['essential']} |",
        f"| Selected by coverage | {totals['selected']} |",
        f"| Redundant | {totals['redundant']} |",
        f"| Service (system / integration, no active requirements) | {totals['service']} |",
        f"| Obligations without a check | {totals['gaps']} |",
        "",
        "## Redundant cases",
        "",
    ]
    if not report["redundant"]:
        lines.extend(["None.", ""])
    for item in report["redundant"]:
        lines.append(f"- `{item['id']}`")
        for entry in item["also"]:
            covered = ", ".join(f"`{case_id}`" for case_id in entry["cases"]) or "service cases only"
            lines.append(f"  - `{entry['element']}` is also covered by {covered}")
    lines.extend(["", "## Obligations without a check", ""])
    lines.append("A requirement with cases whose cases never mention a prohibition, boundary, or branch.")
    lines.append("")
    if report["gaps"]:
        lines.extend(f'- `{gap["element"]}`: "{gap["cue"]}"' for gap in report["gaps"])
    else:
        lines.append("None.")
    lines.append("")
    return "\n".join(lines) + "\n"


def describe_requirement(report: dict[str, Any], model: dict[str, Any], code: str) -> list[str]:
    lines = [f"Requirement {code}:"]
    for item in model.get("tc", []):
        if code not in item.get("reqs", []):
            continue
        elements = [element for element, ids in report["elements"].items() if item["id"] in ids]
        lines.append(f"  {item['id']} [{report['roles'].get(item['id'])}]: {', '.join(elements) or '-'}")
    if len(lines) == 1:
        lines.append("  no cases in the model")
    return lines


def optimal_command(config: dict[str, Any], argv: list[str]) -> int:
    options = parse_cli_options(argv)
    paths = config["paths"]
    collected = collect(config, with_allure=False)
    if not collected:
        print(f"No {paths['modelJson']}: run `atf parse` first.", file=os.sys.stderr)
        return 2
    report = analyze_optimal(
        requirements=collected["requirements"],
        model=collected["model"],
        deferred=collected["deferred"],
        config=config,
    )

    baseline_flag = options.get("baseline")
    default_baseline = paths["baseline"]
    if options.get("write-baseline") is not None:
        path = os.path.abspath(option_string(options, "write-baseline") or default_baseline)
        update_baseline(path, "optimal", {"redundant": report["totals"]["redundant"]})
        print(f"Minimal-set baseline written: {path}")
    if baseline_flag is not None:
        path = os.path.abspath(option_string(options, "baseline") or default_baseline)
        baseline = read_baseline(path)
        if not baseline or not baseline.get("optimal"):
            print(f"No minimal-set baseline: {path}", file=os.sys.stderr)
            return 2
        result = check_ratchet(
            label="Redundant cases",
            current=report["totals"]["redundant"],
            baseline=baseline["optimal"]["redundant"],
            direction="down",
        )
        if result.get("problem"):
            print(result["problem"], file=os.sys.stderr)
            return 1
        if result.get("improved"):
            print(result["improved"])

    if options.get("json") is True:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0
    req_filter = options.get("req")
    if isinstance(req_filter, str):
        for code in req_filter.split(","):
            print("\n".join(describe_requirement(report, collected["model"], code.strip())))
        return 0

    print(format_optimal(report))
    out_path = os.path.abspath(paths["optimalJson"])
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    Path(out_path).write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"Written: {out_path}")
    if options.get("report") is not None:
        report_path = os.path.abspath(paths["optimalReport"])
        Path(report_path).parent.mkdir(parents=True, exist_ok=True)
        Path(report_path).write_text(format_optimal_report(report, config["projectName"]), encoding="utf-8", newline="\n")
        print(f"Report written: {report_path}")
    return 0
