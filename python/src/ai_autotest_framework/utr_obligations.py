"""Extraction and verification of testing obligations from UTR requirement text.

Built-in patterns cover English; a project can replace every pattern through
`utr` configuration when requirements are written in another language.
"""

from __future__ import annotations

import re
from typing import Any

from .keys import slug

Obligation = dict[str, Any]


def _cfg(config: Any, camel: str, snake: str | None = None, default: Any = None) -> Any:
    if config is None:
        return default
    if isinstance(config, dict):
        if camel in config:
            return config[camel]
        if snake and snake in config:
            return config[snake]
        return default
    if hasattr(config, camel):
        return getattr(config, camel)
    if snake and hasattr(config, snake):
        return getattr(config, snake)
    return default


def _as_pattern(value: Any) -> re.Pattern[str]:
    if isinstance(value, re.Pattern):
        return value
    return re.compile(str(value), re.IGNORECASE)


WB_L = r"(?<![\w])"
WB_R = r"(?![\w])"


def _word(body: str, flags: int = re.IGNORECASE) -> re.Pattern[str]:
    return re.compile(f"{WB_L}(?:{body}){WB_R}", flags)


UNITS = r"chars?|characters?|items?|entries?|records?|files?|bytes?|kb|mb|gb|seconds?|minutes?|hours?|days?|px|%"
NUMBER_WORDS = r"one|two|three|four|five|six|seven|eight|nine|ten"

BASE_NEGATIVE_PATTERNS: list[re.Pattern[str]] = [
    _word(r"cannot|can't"),
    _word(r"must\s+not|should\s+not|shall\s+not"),
    _word(
        r"not\s+(?:allowed|available|possible|permitted|shown|visible|enabled|selected|saved|sent|deleted|created|changed)"
    ),
    _word(
        r"is\s+not\s+(?:shown|visible|enabled|allowed|available|selected|saved|deleted|created|changed|listed|displayed)"
    ),
    _word(r"(?:is\s+)?disabled"),
    _word(r"(?:is\s+)?hidden"),
    _word(r"read[\s-]?only"),
    _word(r"only\s+(?:the\s+)?(?:owner|admin|administrator|authorized\s+user|logged[\s-]in\s+user)"),
    _word(r"no\s+access|access\s+denied|forbidden"),
    _word(r"(?:is\s+)?rejected|rejects"),
    _word(r"does\s+not\s+(?:show|open|save|send|delete|create|change|allow|display|list|work)"),
    _word(r"ignores?"),
    _word(r"(?:returns?|shows?)\s+an?\s+error"),
]

BASE_BOUNDARY_PATTERNS: list[re.Pattern[str]] = [
    re.compile(rf"{WB_L}from\s+[−-]?\d+\s+to\s+\d+(?:\s*(?:{UNITS}))?{WB_R}", re.IGNORECASE),
    re.compile(rf"{WB_L}between\s+\d+\s+and\s+\d+(?:\s*(?:{UNITS}))?{WB_R}", re.IGNORECASE),
    re.compile(rf"{WB_L}up\s+to\s+\d+(?:\s*(?:{UNITS}))?{WB_R}", re.IGNORECASE),
    re.compile(rf"{WB_L}at\s+(?:most|least)\s+(?:\d+|{NUMBER_WORDS}|one\s+of){WB_R}", re.IGNORECASE),
    re.compile(rf"{WB_L}no\s+(?:more|less|fewer)\s+than\s+(?:\d+|{NUMBER_WORDS}){WB_R}", re.IGNORECASE),
    re.compile(rf"{WB_L}exactly\s+(?:\d+|{NUMBER_WORDS}){WB_R}", re.IGNORECASE),
    re.compile(rf"{WB_L}(?:\d+|{NUMBER_WORDS})\s+(?:{UNITS}){WB_R}", re.IGNORECASE),
    re.compile(rf"{WB_L}one\s+of{WB_R}", re.IGNORECASE),
]

RU_UNITS = r"символ\w*|байт\w*|секунд\w*|минут\w*|час\w*|дн\w*|запис\w*|элемент\w*|файл\w*|%|px"
RU_NEGATIVE_PATTERNS: list[re.Pattern[str]] = [
    _word(r"не\s+мож(?:ет|ут|но)|невозможно|нельзя|запрещ\w*|не\s+должн\w*"),
    _word(
        r"не\s+(?:разреш\w*|допуска\w*|показ\w*|отображ\w*|сохран\w*|удал\w*|созда\w*|"
        r"измен\w*|выбира\w*|выбр\w*|актив\w*|доступ\w*|работа\w*|открыва\w*)"
    ),
    _word(r"недоступ\w*|скрыт\w*|отклон\w*|отказ\w*|ошибк\w*"),
    _word(r"только\s+для|доступ\s+запрещ\w*|нет\s+доступа"),
    _word(r"(?:вернул\w*|показ\w*)\s+ошибк\w*"),
]
RU_BOUNDARY_PATTERNS: list[re.Pattern[str]] = [
    re.compile(rf"{WB_L}от\s+[−-]?\d+\s+до\s+\d+(?:\s*(?:{RU_UNITS}))?{WB_R}", re.IGNORECASE),
    re.compile(rf"{WB_L}между\s+\d+\s+и\s+\d+(?:\s*(?:{RU_UNITS}))?{WB_R}", re.IGNORECASE),
    re.compile(rf"{WB_L}не\s+(?:более|больше)\s+\d+(?:\s*(?:{RU_UNITS}))?{WB_R}", re.IGNORECASE),
    re.compile(rf"{WB_L}не\s+(?:менее|меньше)\s+\d+(?:\s*(?:{RU_UNITS}))?{WB_R}", re.IGNORECASE),
    re.compile(rf"{WB_L}(?:ровно|точно)\s+\d+(?:\s*(?:{RU_UNITS}))?{WB_R}", re.IGNORECASE),
    re.compile(rf"{WB_L}\d+\s*(?:{RU_UNITS}){WB_R}", re.IGNORECASE),
]
RU_BRANCH_CONTEXT = _word(r"режим\w*|состояни\w*|статус\w*|вариант\w*|переключател\w*|параметр\w*")
RU_CONDITIONAL_BRANCH = _word(r"если|когда|иначе|в\s+случае\s+ошибки")
RU_OR_PATTERN = re.compile(r"\s+(?:или|либо)\s+", re.IGNORECASE)
# Broad by design for ru-utr: validation-error wording (ошибк*) and explicit
# negations (не сохранён, не удалён, ...) prove a negative obligation; a bare «не» is still rejected.
RU_NEGATIVE_SIGNAL = _word(
    r"нельзя|невозможно|недоступ\w*|запрещ\w*|скрыт\w*|отклон\w*|отказ\w*|"
    r"неактив\w*|отсутств\w*|ошибк\w*|не\s+показ\w*|не\s+работ\w*|"
    r"не\s+сохран\w*|не\s+примен\w*|не\s+отображ\w*|не\s+удал\w*|"
    r"не\s+создан\w*|не\s+измен\w*"
)
RU_BOUNDARY_EXPLICIT_SIGNAL = _word(
    r"превыш\w*|лимит\w*|границ\w*|диапазон\w*|максимум\w*|минимум\w*|не\s+более|не\s+менее"
)
RU_BOUNDARY_GENERIC_SIGNAL = _word(
    r"превыш\w*|лимит\w*|границ\w*|более|менее|больше|меньше|пуст\w*|ноль|0|максимум\w*|минимум\w*"
)


BRANCH_CONTEXT = _word(r"states?|modes?|status(?:es)?|options?|variants?|toggles?")
CONDITIONAL_BRANCH = _word(r"if|else|otherwise|when|on\s+error|in\s+case")
OR_PATTERN = re.compile(r"\s+or\s+", re.IGNORECASE)
QUOTED_PATTERN = re.compile(r"[«\"“]([^»\"”]+)[»\"”]")

WORD_NUMBERS = {
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "ten": 10,
}

STOP_WORDS = {
    "the",
    "and",
    "or",
    "to",
    "of",
    "in",
    "on",
    "for",
    "with",
    "is",
    "are",
    "a",
    "an",
    "if",
    "when",
    "then",
    "it",
    "this",
    "that",
    "be",
    "by",
    "from",
    "at",
    "as",
    "its",
    "their",
    "not",
    "no",
    "does",
    "do",
    "и",
    "в",
    "во",
    "на",
    "с",
    "со",
    "к",
    "ко",
    "по",
    "для",
    "не",
    "что",
    "это",
    "как",
    "при",
    "или",
    "если",
    "то",
    "но",
    "а",
    "о",
    "об",
    "от",
    "до",
    "из",
    "за",
    "у",
    "же",
    "бы",
    "его",
    "ее",
    "её",
    "их",
    "ним",
    "ней",
    "нем",
    "нём",
    "тот",
    "эта",
    "этот",
    "эти",
    "так",
    "там",
    "тут",
}

_TOKEN_RE = re.compile(r"[^\W_]+", re.UNICODE)


def _meaningful_tokens(text: str) -> list[str]:
    return [
        token for token in _TOKEN_RE.findall(str(text or "").lower()) if len(token) >= 3 and token not in STOP_WORDS
    ]


def _adjacent_term(tokens: list[str], start: int, step: int) -> str | None:
    index = start
    while 0 <= index < len(tokens):
        token = tokens[index]
        if token and token not in STOP_WORDS:
            return token
        index += step
    return None


def _term_stem(token: str) -> str:
    return token[:4] if len(token) > 4 else token


def _corpus_has_term(corpus: str, term: str) -> bool:
    stem = _term_stem(term)
    words = _TOKEN_RE.findall(corpus.lower())
    return any(word == term or (len(stem) >= 4 and word.startswith(stem)) for word in words)


def _or_branch_terms(scan_text: str, text: str, pattern: re.Pattern[str]) -> list[str]:
    """Terms around a bare "or": the marker is located in the masked text, the words come from the original one."""
    match = pattern.search(scan_text)
    if not match:
        return []
    # The marker itself, without the whitespace runs that may cover masked
    # literals in `scan_text`: the offsets stay valid in the original text.
    raw = match.group(0)
    start = match.start() + len(raw) - len(raw.lstrip())
    end = start + len(raw.strip())
    left = _meaningful_tokens(text[:start])
    right = _meaningful_tokens(text[end:])
    terms: list[str] = []
    left_term = _adjacent_term(left, len(left) - 1, -1)
    right_term = _adjacent_term(right, 0, 1)
    if left_term:
        terms.append(left_term)
    if right_term:
        terms.append(right_term)
    return terms


def _condition_terms(scan_text: str, text: str, pattern: re.Pattern[str]) -> list[str]:
    """Terms after a conditional marker: located in the masked text, words from the original one."""
    match = pattern.search(scan_text)
    if not match:
        return []
    tail = re.split(r"[,.;:]", text[match.end() :], maxsplit=1)[0] or ""
    return _meaningful_tokens(tail)[:2]


NEGATIVE_SIGNAL = _word(
    r"not|cannot|can't|never|disabled|hidden|forbidden|denied|reject(?:s|ed)?|error|invalid|empty|missing|"
    r"no\s+access|read[\s-]?only|does\s+not|without|absent"
)
BOUNDARY_EXPLICIT_SIGNAL = _word(
    r"exceed(?:s|ed)?|limit(?:s|ed)?|boundary|maximum|max|minimum|min|no\s+more|at\s+most|fewer"
)
BOUNDARY_GENERIC_SIGNAL = _word(
    r"exceed(?:s|ed)?|limit(?:s|ed)?|boundary|more|less|greater|fewer|empty|zero|0|maximum|max|minimum|min"
)


def _mask_spans(text: str, patterns: list[Any]) -> str:
    """Blank code spans, quoted literals and ignored fragments, preserving offsets."""
    chars = list(text)
    for raw in patterns:
        try:
            pattern = _as_pattern(raw)
        except re.error:
            continue
        for match in pattern.finditer(text):
            for index in range(match.start(), match.end()):
                if chars[index] != "\n":
                    chars[index] = " "
    return "".join(chars)


def _obligation_ruleset(config: Any) -> str:
    if not isinstance(config, dict):
        return "en"
    raw = config.get("obligationRuleset", config.get("obligation_ruleset"))
    if raw == "auto":
        lint = config.get("lint") or {}
        raw = lint.get("ruleset") if isinstance(lint, dict) else None
    return "ru" if str(raw or "en").lower().startswith("ru") else "en"


def extract_obligations(text: str, config: Any = None) -> list[Obligation]:
    text = str(text or "")
    obligations: list[Obligation] = []
    ru = _obligation_ruleset(config) == "ru"
    default_negative = RU_NEGATIVE_PATTERNS if ru else BASE_NEGATIVE_PATTERNS
    default_boundary = RU_BOUNDARY_PATTERNS if ru else BASE_BOUNDARY_PATTERNS
    negative_patterns = list(_cfg(config, "negativePatterns", "negative_patterns", default_negative)) + list(
        _cfg(config, "extraNegativePatterns", "extra_negative_patterns", []) or []
    )
    boundary_patterns = list(_cfg(config, "boundaryPatterns", "boundary_patterns", default_boundary)) + list(
        _cfg(config, "extraBoundaryPatterns", "extra_boundary_patterns", []) or []
    )
    quoted_raw = _cfg(config, "quotedPattern", "quoted_pattern", QUOTED_PATTERN)
    ignore_patterns = [
        re.compile(r"`[^`]*`"),
        quoted_raw,
        *list(_cfg(config, "ignorePatterns", "ignore_patterns", []) or []),
    ]
    # UI labels and literals do not describe behavior obligations: mask them
    # before scanning for negative/boundary/branch cues.
    scan_text = _mask_spans(text, ignore_patterns)

    found_negative = False
    for raw in negative_patterns:
        pattern = _as_pattern(raw)
        match = pattern.search(scan_text)
        if match and not found_negative:
            found_negative = True
            obligations.append({"kind": "negative", "cue": match.group(0).strip(), "covered": False})

    candidates: list[dict[str, Any]] = []
    for raw in boundary_patterns:
        pattern = _as_pattern(raw)
        for match in pattern.finditer(scan_text):
            candidates.append({"start": match.start(), "end": match.end(), "cue": match.group(0).strip()})
    # Longest match wins at the same start; partial overlaps ("at most 5" vs
    # "5 items") merge into one obligation.
    candidates.sort(key=lambda span: (span["start"], -span["end"]))
    boundary_spans: list[dict[str, Any]] = []
    for candidate in candidates:
        if any(candidate["start"] < span["end"] and candidate["end"] > span["start"] for span in boundary_spans):
            continue
        if any(span["cue"].lower() == candidate["cue"].lower() for span in boundary_spans):
            continue
        boundary_spans.append(candidate)
    for span in boundary_spans:
        obligations.append({"kind": "boundary", "cue": span["cue"], "covered": False})

    quoted_pattern = _as_pattern(quoted_raw)
    quoted = [match.group(1).strip() for match in quoted_pattern.finditer(text)]
    or_default = RU_OR_PATTERN if ru else OR_PATTERN
    branch_default = RU_BRANCH_CONTEXT if ru else BRANCH_CONTEXT
    cond_default = RU_CONDITIONAL_BRANCH if ru else CONDITIONAL_BRANCH
    or_pattern = _as_pattern(_cfg(config, "orPattern", "or_pattern", or_default))
    has_or = or_pattern.search(scan_text) is not None
    branch_context = _as_pattern(_cfg(config, "branchContextPattern", "branch_context_pattern", branch_default))
    has_branch_context = branch_context.search(scan_text) is not None
    cond_pattern = _as_pattern(
        _cfg(config, "conditionalBranchPattern", "conditional_branch_pattern", cond_default)
    )
    cond_match = cond_pattern.search(scan_text)

    if has_or:
        terms = _or_branch_terms(scan_text, text, or_pattern)
        obligation: Obligation = {
            "kind": "branches",
            "cue": " / ".join(quoted[:4]) if len(quoted) >= 2 else 'alternative "or"',
            "covered": False,
        }
        if len(quoted) < 2 and terms:
            obligation["terms"] = terms
        obligations.append(obligation)
    elif has_branch_context and len(quoted) >= 2:
        obligations.append({"kind": "branches", "cue": " / ".join(quoted[:4]), "covered": False})
    elif cond_match:
        terms = _condition_terms(scan_text, text, cond_pattern)
        obligation = {
            "kind": "branches",
            "cue": f'condition "{cond_match.group(0).strip().lower()}"',
            "covered": False,
        }
        if terms:
            obligation["terms"] = terms
        obligations.append(obligation)

    return obligations


def obligation_element_key(code: str, obligation: Obligation, all_obligations: list[Obligation]) -> str:
    same_kind = sum(1 for item in all_obligations if item["kind"] == obligation["kind"])
    if same_kind > 1:
        return f"obl:{code}:{obligation['kind']}:{slug(obligation['cue'])}"
    return f"obl:{code}:{obligation['kind']}"


def _case_text_parts(case: dict[str, Any], code: str | None = None) -> list[str]:
    steps = case.get("steps") or []
    has_scoped = any(
        isinstance(exp.get("reqs"), list) and bool(exp.get("reqs"))
        for step in steps
        for exp in (step.get("expects") or [])
    )
    parts: list[str] = []
    if code is None or not has_scoped:
        parts.append(str(case.get("title") or ""))
        for step in steps:
            parts.extend([str(step.get("text") or ""), str(step.get("data") or "")])
            for exp in step.get("expects") or []:
                parts.extend([str(exp.get("text") or ""), str(exp.get("data") or "")])
        return parts
    # Scoped expectations prove the requirement: every step text and data
    # stays as context, only the expectations bound to this code are included.
    parts.append(str(case.get("title") or ""))
    for step in steps:
        matched = [
            exp for exp in (step.get("expects") or []) if isinstance(exp.get("reqs"), list) and code in exp["reqs"]
        ]
        parts.extend([str(step.get("text") or ""), str(step.get("data") or "")])
        for exp in matched:
            parts.extend([str(exp.get("text") or ""), str(exp.get("data") or "")])
    return parts


def cases_corpus(cases: list[dict[str, Any]]) -> str:
    return " | ".join(part for case in cases for part in _case_text_parts(case)).lower()


def cases_corpus_for_req(cases: list[dict[str, Any]], code: str) -> str:
    return " | ".join(part for case in cases for part in _case_text_parts(case, code)).lower()


def _boundary_numbers(cue: str, word_numbers: dict[str, int]) -> list[int]:
    numbers: set[int] = set()
    for match in re.finditer(r"\d+", cue):
        numbers.add(int(match.group(0)))
    for word, value in word_numbers.items():
        if _word(re.escape(word)).search(cue):
            numbers.add(value)
    return sorted(numbers)


def _corpus_has_boundary_number(corpus: str, target: int) -> bool:
    candidates = {target, target + 1}
    if target >= 5:
        candidates.add(target - 1)
    for number in candidates:
        if re.search(rf"{WB_L}{number}{WB_R}", corpus):
            return True
        if re.search(rf"data\.text\(\s*{number}\s*\)", corpus, re.IGNORECASE):
            return True
    return False


def obligation_signal(obligation: Obligation, corpus: str, config: Any = None) -> bool:
    kind = obligation.get("kind")
    ru = _obligation_ruleset(config) == "ru"
    if kind == "negative":
        default_signal = RU_NEGATIVE_SIGNAL if ru else NEGATIVE_SIGNAL
        pattern = _as_pattern(_cfg(config, "negativeSignalPattern", "negative_signal_pattern", default_signal))
        return pattern.search(corpus) is not None
    if kind == "boundary":
        targets = _boundary_numbers(
            obligation.get("cue", ""),
            _cfg(config, "wordNumbers", "word_numbers", WORD_NUMBERS),
        )
        if targets:
            default_explicit = RU_BOUNDARY_EXPLICIT_SIGNAL if ru else BOUNDARY_EXPLICIT_SIGNAL
            explicit = _as_pattern(
                _cfg(
                    config,
                    "boundaryExplicitSignalPattern",
                    "boundary_explicit_signal_pattern",
                    default_explicit,
                )
            )
            return (
                any(_corpus_has_boundary_number(corpus, number) for number in targets)
                or explicit.search(corpus) is not None
            )
        default_generic = RU_BOUNDARY_GENERIC_SIGNAL if ru else BOUNDARY_GENERIC_SIGNAL
        generic = _as_pattern(
            _cfg(config, "boundaryGenericSignalPattern", "boundary_generic_signal_pattern", default_generic)
        )
        return generic.search(corpus) is not None
    if kind == "branches":
        cue = obligation.get("cue", "")
        if " / " in cue:
            items = [item.lower() for item in cue.split(" / ")]
            hits = sum(1 for item in items if item in corpus)
            if hits >= min(3, len(items)):
                return True
        terms = obligation.get("terms") or []
        if terms:
            return all(_corpus_has_term(corpus, term) for term in terms)
    return False


def _case_parts(case: dict[str, Any], code: str | None) -> list[str]:
    """Atomic step/expectation texts of a case, without its title."""
    steps = case.get("steps") or []
    has_scoped = any(
        isinstance(exp.get("reqs"), list) and bool(exp.get("reqs"))
        for step in steps
        for exp in (step.get("expects") or [])
    )
    parts: list[str] = []
    for step in steps:
        parts.append(str(step.get("text") or ""))
        if step.get("data") is not None:
            parts.append(str(step.get("data")))
        for exp in step.get("expects") or []:
            if code is not None and has_scoped:
                reqs = exp.get("reqs") or []
                if code not in reqs:
                    continue
            parts.append(str(exp.get("text") or ""))
            if exp.get("data") is not None:
                parts.append(str(exp.get("data")))
    return [part.lower() for part in parts if part]


def _phrase_in_text(text: str, phrase: str) -> bool:
    wanted = phrase.strip().lower()
    if not wanted:
        return False
    left = r"(?<!\w)" if re.match(r"\w", wanted) else ""
    right = r"(?!\w)" if re.search(r"\w$", wanted) else ""
    return re.search(left + re.escape(wanted) + right, text) is not None


def _assign_distinct(parts: list[str], items: list[str], matches: Any) -> bool:
    """Assign each item to a distinct part using augmenting-path matching."""
    if not items:
        return False
    owner = [-1] * len(parts)

    def assign(item_index: int, seen: list[bool]) -> bool:
        item = items[item_index]
        for part_index, part in enumerate(parts):
            if seen[part_index] or not matches(part, item):
                continue
            seen[part_index] = True
            previous = owner[part_index]
            if previous == -1 or assign(previous, seen):
                owner[part_index] = item_index
                return True
        return False

    for item_index in range(len(items)):
        if not assign(item_index, [False] * len(parts)):
            return False
    return True


def _strict_branch_signal(obligation: Obligation, cases: list[dict[str, Any]], code: str | None, config: Any) -> bool:
    """Require branch alternatives to be proved by distinct step/expectation parts."""
    parts = [part for case in cases for part in _case_parts(case, code)]
    cue = obligation.get("cue", "")
    if " / " in cue:
        items = [item.strip().lower() for item in cue.split(" / ")]
        return _assign_distinct(parts, items, _phrase_in_text)
    terms = obligation.get("terms") or []
    if not terms:
        return False
    return _assign_distinct(parts, terms, _corpus_has_term)


def evaluate_obligations(
    obligations: list[Obligation],
    cases: list[dict[str, Any]],
    code: str | None = None,
    config: Any = None,
) -> list[Obligation]:
    corpus = cases_corpus_for_req(cases, code) if code else cases_corpus(cases)
    strict_branches = bool(_cfg(config, "strictBranchCoverage", "strict_branch_coverage", False))
    result: list[Obligation] = []
    for obligation in obligations:
        covered = bool(cases) and obligation_signal(obligation, corpus, config)
        if covered and strict_branches and obligation.get("kind") == "branches":
            covered = _strict_branch_signal(obligation, cases, code, config)
        result.append({**obligation, "covered": covered})
    return result
