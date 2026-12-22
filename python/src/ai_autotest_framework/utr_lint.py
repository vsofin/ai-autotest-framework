"""English UTR linter: Simplified Technical English rules for requirement text.

Implements a deterministic subset for CI:

  STE-01  sentence too long (20 words strict, 25 words normal)
  STE-02  semicolon — write two sentences
  STE-03  passive voice — name the actor
  STE-04  hedged or vague word (may, might, various, etc.)
  STE-05  contraction — write the full form
  STE-06  phrasal verb — use one verb
  STE-07  nominalization — use the verb form
  UTR-01  malformed requirement code in a table
  UTR-02  requirement table row has fewer than 5 columns
  UTR-03  empty required cell in a requirement row
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

from .cli_options import option_string, parse_cli_options

LintFinding = dict[str, Any]

_REQUIREMENT_CODE = re.compile(r"^`?([A-Z][A-Z0-9]*-[A-Z][A-Z0-9_]*-\d{2,})`?$")
_CODE_LIKE = re.compile(r"^`?[A-Z][A-Z0-9_-]*-[A-Z0-9_-]+`?$")
_WORD = re.compile(r"[^\W_][^\W_'’-]*", re.UNICODE)

_HEDGES = {
    "may",
    "might",
    "could",
    "possibly",
    "probably",
    "perhaps",
    "usually",
    "normally",
    "appropriate",
    "suitable",
    "various",
    "some",
    "several",
    "etc",
    "and/or",
}

_CONTRACTION = re.compile(r"\b[^\W\d_]+'(?:s|t|re|ve|ll|d|m)\b", re.IGNORECASE)
_PASSIVE = re.compile(
    r"\b(?:is|are|was|were|be|been|being)\s+(?:[^\W\d_]+(?:ed|en)|done|made|shown|given|taken|written|built|sent|kept|found)\b",
    re.IGNORECASE,
)
_PHRASAL = re.compile(
    r"\b(?:set up|carry out|make sure|be sure|find out|turn on|turn off|go on|check out|look at)\b",
    re.IGNORECASE,
)
_NOMINALIZATION = re.compile(
    r"\b(?:perform|carry out|make|take|give)\s+(?:a|an|the)\s+[^\W\d_]+(?:tion|ment|ance|ence)\b",
    re.IGNORECASE,
)
_BOUNDARY = re.compile(r'[.!?]+(?=\s+(?:["“\'(]?[A-Z0-9])|$)')


def _split_sentences(text: str) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    start = 0
    for match in _BOUNDARY.finditer(text):
        end = match.end()
        sentence = text[start:end]
        if sentence.strip():
            chunks.append({"text": sentence, "offset": start})
        start = end
    tail = text[start:]
    if tail.strip():
        chunks.append({"text": tail, "offset": start})
    return chunks


def _word_count(text: str) -> int:
    return len(_WORD.findall(text))


def _blank_inline_code(text: str) -> str:
    return re.sub(r"`[^`]*`", lambda match: " " * len(match.group(0)), text)


def _push(findings, file, line, column, rule, severity, message) -> None:
    findings.append(
        {"file": file, "line": line, "column": column, "rule": rule, "severity": severity, "message": message}
    )


def _lint_sentence(findings, file, line, base_column, raw, options) -> None:
    text = _blank_inline_code(raw)
    words = _word_count(text)
    if words > options["max_words"]:
        _push(
            findings,
            file,
            line,
            base_column,
            "STE-01",
            "error" if options["mode"] == "strict" else "warning",
            f"sentence has {words} words; the limit is {options['max_words']} — split it",
        )
    if ";" in text:
        _push(findings, file, line, base_column, "STE-02", "warning", "semicolon — write two sentences")
    for match in _CONTRACTION.finditer(text):
        _push(
            findings,
            file,
            line,
            base_column,
            "STE-05",
            "warning",
            f'contraction "{match.group(0)}"; write the full form',
        )
    for match in _PASSIVE.finditer(text):
        _push(
            findings, file, line, base_column, "STE-03", "warning", f'passive voice "{match.group(0)}"; name the actor'
        )
    for match in _PHRASAL.finditer(text):
        _push(findings, file, line, base_column, "STE-06", "warning", f'phrasal verb "{match.group(0)}"; use one verb')
    for match in _NOMINALIZATION.finditer(text):
        _push(
            findings,
            file,
            line,
            base_column,
            "STE-07",
            "warning",
            f'nominalization "{match.group(0)}"; use the verb form',
        )
    allowed = {word.lower() for word in options.get("allowed_words") or []}
    for match in _WORD.finditer(text):
        word = match.group(0).lower().rstrip(".,;:")
        if word in _HEDGES and word not in allowed:
            _push(findings, file, line, base_column, "STE-04", "warning", f'vague or hedged word "{match.group(0)}"')


def lint_text(text: str, file: str, options: dict[str, Any] | None = None) -> list[LintFinding]:
    options = options or {}
    mode = options.get("mode", "strict")
    resolved = {
        "mode": mode,
        "max_words": options.get("maxWords", options.get("max_words", 25 if mode == "normal" else 20)),
        "allowed_words": options.get("allowedWords", options.get("allowed_words", [])),
    }
    findings: list[LintFinding] = []
    lines = re.split(r"\r?\n", text)
    in_fence = False
    table_header_seen = False

    for index, line in enumerate(lines):
        line_number = index + 1
        if re.match(r"^\s*(```|~~~)", line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue

        if re.match(r"^\s*\|", line):
            cells = [cell.strip() for cell in line.split("|")[1:-1]]
            is_separator = bool(cells) and all(re.fullmatch(r":?-{3,}:?", cell) for cell in cells)
            if is_separator:
                table_header_seen = True
                continue
            if not table_header_seen:
                continue
            code_cell = cells[0] if cells else ""
            if not _CODE_LIKE.match(code_cell):
                continue
            if len(cells) < 5:
                _push(findings, file, line_number, 1, "UTR-02", "error", "requirement row has fewer than 5 columns")
                continue
            if not _REQUIREMENT_CODE.match(code_cell):
                _push(
                    findings,
                    file,
                    line_number,
                    1,
                    "UTR-01",
                    "error",
                    f'malformed requirement code "{code_cell}"; expected a `EPIC-FEATURE-NN` cell',
                )
            bar = line.find("|")
            second_bar = line.find("|", bar + 1) if bar >= 0 else -1
            column_pos = second_bar + 1 if second_bar >= 0 else 1
            for column in range(1, 5):
                if column >= len(cells) or not cells[column]:
                    _push(
                        findings,
                        file,
                        line_number,
                        column_pos,
                        "UTR-03",
                        "error",
                        f"empty required cell in column {column + 1}",
                    )
            sentence = cells[1] if len(cells) > 1 else ""
            if sentence:
                _lint_sentence(findings, file, line_number, line.find(sentence) + 1, sentence, resolved)
            continue

        table_header_seen = False
        prose = re.sub(r"^\s*#+\s*", "", line).strip()
        if not prose:
            continue
        column = line.find(prose) + 1
        for sentence in _split_sentences(prose):
            _lint_sentence(
                findings,
                file,
                line_number,
                column + sentence["offset"],
                sentence["text"],
                resolved,
            )
    return findings


def lint_file(path: str, options: dict[str, Any] | None = None) -> list[LintFinding]:
    return lint_text(Path(path).read_text(encoding="utf-8"), path, options or {})


def collect_markdown_files(path: str) -> list[str]:
    target = Path(path)
    if not target.exists():
        return []
    if target.is_file():
        return [str(target)] if target.name.endswith(".md") else []
    files: list[str] = []
    for entry in sorted(target.iterdir(), key=lambda p: p.name):
        if entry.is_dir():
            files.extend(collect_markdown_files(str(entry)))
        elif entry.name.endswith(".md"):
            files.append(str(entry))
    return files


def lint_paths(paths: list[str], options: dict[str, Any] | None = None) -> list[LintFinding]:
    findings: list[LintFinding] = []
    for path in paths:
        for file in collect_markdown_files(os.path.abspath(path)):
            findings.extend(lint_file(file, options or {}))
    return findings


def format_finding(finding: LintFinding, root: str) -> str:
    try:
        file = os.path.relpath(finding["file"], root).replace(os.sep, "/")
    except ValueError:
        file = finding["file"]
    return (
        f"{file}:{finding['line']}:{finding['column']}: {finding['severity']}: {finding['rule']} {finding['message']}"
    )


def _config_path(config: Any, key: str) -> str:
    paths = config.get("paths", {}) if isinstance(config, dict) else getattr(config, "paths", {})
    if isinstance(paths, dict):
        return paths[key]
    return getattr(paths, key)


def utr_lint_command(config: Any, argv: list[str]) -> int:
    options = parse_cli_options(argv)
    positional: list[str] = []
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg in ("--mode", "--config"):
            index += 2
            continue
        if not arg.startswith("-"):
            positional.append(arg)
        index += 1
    paths = positional or [_config_path(config, "requirementsDir")]
    for path in paths:
        if not Path(path).exists():
            print(f"UTR lint: path not found: {path}", file=os.sys.stderr)
            return 2
    mode = "normal" if option_string(options, "mode") == "normal" else "strict"
    findings = lint_paths(paths, {"mode": mode})

    if options.get("json") is True:
        print(json.dumps({"mode": mode, "findings": findings}, ensure_ascii=False, indent=2))
    elif not findings:
        print(f"UTR lint: no findings ({mode}).")
    else:
        for finding in findings:
            print(format_finding(finding, _config_path(config, "root")), file=os.sys.stderr)
        errors = sum(1 for finding in findings if finding["severity"] == "error")
        warnings = len(findings) - errors
        print(f"UTR lint ({mode}): {errors} errors, {warnings} warnings.", file=os.sys.stderr)

    errors = sum(1 for finding in findings if finding["severity"] == "error")
    strict_warnings = len(findings) if options.get("warnings-as-errors") is True else 0
    return 1 if errors > 0 or strict_warnings > 0 else 0
