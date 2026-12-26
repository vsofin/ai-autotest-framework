"""UTR linter: requirement text rules for CI.

Two built-in rule sets (option `ruleset`) plus project regex rules:

ste100 (English, default):
  STE-01  sentence too long (20 words strict, 25 words normal)
  STE-02  semicolon — write two sentences
  STE-03  passive voice — name the actor
  STE-04  hedged or vague word (may, might, various, etc.)
  STE-05  contraction — write the full form
  STE-06  phrasal verb — use one verb
  STE-07  nominalization — use the verb form

ru-utr (Russian, deterministic subset without morphology):
  RU-01  sentence too long (20 words strict, 25 words normal)
  RU-02  semicolon — write two sentences
  RU-03  bureaucratism — write simpler
  RU-04  verb and verbal noun — keep one verb
  RU-05  passive voice — name the actor
  RU-06  complex sentence — split it
  RU-07  vague formulation — name a number, term or feature
  RU-08  marketing word — replace with a measurable feature
  RU-09  dangling conjunction at the end of a sentence

Both rule sets:
  UTR-01  malformed requirement code in a table
  UTR-02  requirement table row has fewer than 5 columns
  UTR-03  empty required cell in a requirement row
  CUSTOM  project rules from `utr.lint.rules` (id, severity, pattern, flags, message)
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


def _ru(body: str) -> re.Pattern[str]:
    return re.compile(rf"(?<!\w)(?:{body})(?!\w)", re.IGNORECASE)


_RU_BUREAUCRATISM = _ru(
    r"в\s+рамках|в\s+целях|с\s+целью|в\s+связи\s+с|вследствие|в\s+этой\s+связи|на\s+основании|"
    r"в\s+настоящее\s+время|в\s+настоящий\s+момент|на\s+сегодняшний\s+день|на\s+данный\s+момент|"
    r"в\s+данном\s+случае|явля(?:ется|ться)|име(?:ет|ют)\s+место|следует\s+(?:отметить|подчеркнуть|учитывать)|"
    r"необходимо\s+отметить|важно\s+отметить|представляется\s+(?:необходимым|возможным)|"
    r"является\s+целесообразным|имеющ(?:ий|ая|ее|ие|его|ей|их)(?:ся)?|являющ(?:ий|ая|ее|ие|его|ей|их)(?:ся)?|"
    r"в\s+силу|до\s+сих\s+пор|таким\s+образом|отмечается,\s+что|в\s+результате\s+чего|"
    r"не\s+представляется\s+возможным|данн(?:ый|ая|ое|ые|ого|ом)"
)
_RU_VERB_OBJECT_NOUN = _ru(
    r"(?:произвед|произвест|производ|выполн|осуществ|провед|провес|провод|предостав|обеспеч|оказа|оказыва|"
    r"приня|принима|соверш|введ|ввест|ввод|сдела)[а-яё]*\s+(?:в\s+|во\s+|на\s+)?"
    r"[а-яё]+(?:ние|ния|нию|нием|нии|ция|ции|цию|цией|ость|ости|ка|ки|ку|ке|ок)"
)
_RU_PASSIVE_VOICE = _ru(
    r"(?:был|была|было|были|будет|будут|стал|стала|стало|стали)\s+[а-яё]+(?:н|ен|ан|ян|ён|т)(?:[аоы])?"
)
_RU_VAGUE_FORMULATION = _ru(
    r"как\s+можно\s+(?:скорее|быстрее)|в\s+ближайшее\s+время|в\s+кратчайшие\s+сроки|в\s+ряде\s+случаев|"
    r"в\s+некоторых\s+случаях|в\s+отдельных\s+случаях|некоторое\s+время|некоторый\s+период|"
    r"каким-либо\s+образом|любым\s+способом|как\s+угодно|в\s+разумных\s+пределах|"
    r"соответствующим\s+образом|надлежащим\s+образом|оптимальным\s+образом|при\s+необходимости|"
    r"в\s+случае\s+необходимости|как\s+правило|по\s+возможности|насколько\s+возможно|и\s+так\s+далее|"
    r"и\s+т\.\s?д\.|и\s+т\.\s?п\.|и\s+тому\s+подобное|"
    r"работа(?:ет|ют|ать)\s+корректно|не\s+работает\s+как\s+следует|"
    r"достаточно\s+(?:большой|маленький|длинный|короткий|высокий|низкий|быстрый|медленный|широкий|узкий|"
    r"глубокий|л[её]гкий|т[яё]жёлый|сложный|простой|частый|редкий|близкий|дал[её]кий|хороший|плохой|"
    r"слабый|сильный|ж[её]сткий|мягкий|строгий|новый|старый)"
)
_RU_MARKETING = _ru(
    r"уникальн[а-яё]*|инновационн[а-яё]*|революционн[а-яё]*|оптимальн[а-яё]*|идеальн[а-яё]*|"
    r"лучш[а-яё]*|мощн[а-яё]*|высокопроизводительн[а-яё]*|масштабируем[а-яё]*|интуитивн[а-яё]*|"
    r"бесшовн[а-яё]*|впечатляющ[а-яё]*|флагманск[а-яё]*|передов[а-яё]*|эффективн[а-яё]*|ультрасовременн[а-яё]*"
)
_RU_DANGLING_CONJUNCTION = re.compile(r"(?:^|\s)(?:и|или|либо|а|но|а\s+также|и/или)$", re.IGNORECASE)
_RU_COMPLEX_MARKERS = [
    _ru(marker)
    for marker in (
        r"и", r"или", r"а", r"но", r"же", r"ли", r"бы", r"то\s+есть", r"а\s+также", r"который",
        r"которая", r"которое", r"которые", r"которых", r"которым", r"которого", r"которой", r"если",
        r"когда", r"пока", r"поскольку", r"хотя", r"чтобы", r"в\s+случае", r"после\s+того", r"также",
        r"следовательно", r"поэтому", r"иначе", r"однако", r"потому\s+что", r"несмотря\s+на",
    )
]


def _count_ru_complex_markers(text: str) -> int:
    return sum(len(marker.findall(text)) for marker in _RU_COMPLEX_MARKERS)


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
    ruleset = options.get("ruleset", "ste100")
    if words > options["max_words"]:
        _push(
            findings,
            file,
            line,
            base_column,
            "RU-01" if ruleset == "ru-utr" else "STE-01",
            "error" if options["mode"] == "strict" else "warning",
            (
                f"в предложении {words} слов; предел — {options['max_words']}, разделите его"
                if ruleset == "ru-utr"
                else f"sentence has {words} words; the limit is {options['max_words']} — split it"
            ),
        )
    if ";" in text:
        _push(
            findings,
            file,
            line,
            base_column,
            "RU-02" if ruleset == "ru-utr" else "STE-02",
            "warning",
            "точка с запятой — напишите два предложения"
            if ruleset == "ru-utr"
            else "semicolon — write two sentences",
        )
    if ruleset == "ru-utr":
        for match in _RU_BUREAUCRATISM.finditer(text):
            _push(
                findings,
                file,
                line,
                base_column,
                "RU-03",
                "warning",
                f'канцеляризм "{match.group(0)}"; напишите проще',
            )
        for match in _RU_VERB_OBJECT_NOUN.finditer(text):
            _push(
                findings,
                file,
                line,
                base_column,
                "RU-04",
                "warning",
                f'глагол и отглагольное существительное "{match.group(0)}"; оставьте один глагол',
            )
        for match in _RU_PASSIVE_VOICE.finditer(text):
            _push(
                findings,
                file,
                line,
                base_column,
                "RU-05",
                "warning",
                f'пассивный залог "{match.group(0)}"; назовите исполнителя',
            )
        complex_markers = _count_ru_complex_markers(text)
        if words >= 10 and complex_markers >= 4:
            _push(
                findings,
                file,
                line,
                base_column,
                "RU-06",
                "warning",
                f"сложное предложение: {complex_markers} связок; разделите его",
            )
        for match in _RU_VAGUE_FORMULATION.finditer(text):
            _push(
                findings,
                file,
                line,
                base_column,
                "RU-07",
                "warning",
                f'расплывчатая формулировка "{match.group(0)}"; назовите число, срок или признак',
            )
        for match in _RU_MARKETING.finditer(text):
            _push(
                findings,
                file,
                line,
                base_column,
                "RU-08",
                "warning",
                f'маркетинговое слово "{match.group(0)}"; замените измеримым признаком',
            )
        if _RU_DANGLING_CONJUNCTION.search(text.rstrip(".!? ").strip()):
            _push(
                findings,
                file,
                line,
                base_column,
                "RU-09",
                "warning",
                "элемент заканчивается союзом; уберите союз или допишите продолжение",
            )
    else:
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
    for rule in options.get("rules") or []:
        pattern_flags = 0
        for flag in str(rule.get("flags") or ""):
            if flag == "i":
                pattern_flags |= re.IGNORECASE
            elif flag == "m":
                pattern_flags |= re.MULTILINE
            elif flag == "s":
                pattern_flags |= re.DOTALL
        try:
            pattern = re.compile(str(rule.get("pattern") or ""), pattern_flags)
        except re.error:
            continue
        for match in pattern.finditer(text):
            _push(
                findings,
                file,
                line,
                base_column,
                str(rule.get("id") or "CUSTOM"),
                str(rule.get("severity") or "warning"),
                str(rule.get("message") or f'matched "{match.group(0)}"'),
            )


def lint_text(text: str, file: str, options: dict[str, Any] | None = None) -> list[LintFinding]:
    options = options or {}
    mode = options.get("mode", "strict")
    resolved = {
        "mode": mode,
        "max_words": options.get("maxWords", options.get("max_words", 25 if mode == "normal" else 20)),
        "allowed_words": options.get("allowedWords", options.get("allowed_words", [])),
        "ruleset": options.get("ruleset", "ste100"),
        "rules": options.get("rules") or [],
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
    utr_cfg = config.get("utr") if isinstance(config, dict) else None
    lint = (utr_cfg or {}).get("lint") if isinstance(utr_cfg, dict) else None
    lint = lint if isinstance(lint, dict) else {}
    lint_options: dict[str, Any] = {"mode": mode, "rules": lint.get("rules") or []}
    if lint.get("ruleset"):
        lint_options["ruleset"] = lint["ruleset"]
    max_words = lint.get("maxWords", lint.get("max_words"))
    if max_words is not None:
        lint_options["maxWords"] = max_words
    allowed_words = lint.get("allowedWords", lint.get("allowed_words"))
    if allowed_words:
        lint_options["allowedWords"] = allowed_words
    findings = lint_paths(paths, lint_options)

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
