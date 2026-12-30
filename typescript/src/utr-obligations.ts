// Extraction and verification of testing obligations from UTR requirement text (Level 2).
//
// "UTR" here means Unified Text Requirements: short, unambiguous requirement
// statements written as Markdown tables. The detector is language-neutral in
// design: built-in patterns cover English, and a project can replace every
// pattern through `UtrObligationConfig` when its requirements are written in
// another language.

import { slug } from "./keys.js";
import type { ModelCase, UtrObligationConfig } from "./types.js";

export type ObligationKind = "negative" | "boundary" | "branches";

export interface Obligation {
    kind: ObligationKind;
    cue: string;
    covered: boolean;
    /// Significant requirement words that a proving case must mention.
    /// Used for branch obligations without quoted alternatives.
    terms?: string[];
}

// Unicode-aware word boundaries: work for any script.
const WB_L = "(?<![\\p{L}\\p{N}_])";
const WB_R = "(?![\\p{L}\\p{N}_])";
const word = (body: string, flags = "iu") => new RegExp(`${WB_L}(?:${body})${WB_R}`, flags);

/// Stateless `RegExp.test`: resets `lastIndex`, so `g`/`y` patterns from the
/// project config work on every call instead of alternating true/false.
function testPattern(pattern: RegExp, text: string): boolean {
    pattern.lastIndex = 0;
    const matched = pattern.test(text);
    pattern.lastIndex = 0;
    return matched;
}

const UNITS = "chars?|characters?|items?|entries?|records?|files?|bytes?|kb|mb|gb|seconds?|minutes?|hours?|days?|px|%";
const NUMBER_WORDS = "one|two|three|four|five|six|seven|eight|nine|ten";

const BASE_NEGATIVE_PATTERNS: RegExp[] = [
    word("cannot|can't"),
    word("must\\s+not|should\\s+not|shall\\s+not"),
    word("not\\s+(?:allowed|available|possible|permitted|shown|visible|enabled|selected|saved|sent|deleted|created|changed)"),
    word("is\\s+not\\s+(?:shown|visible|enabled|allowed|available|selected|saved|deleted|created|changed|listed|displayed)"),
    word("(?:is\\s+)?disabled"),
    word("(?:is\\s+)?hidden"),
    word("read[\\s-]?only"),
    word("only\\s+(?:the\\s+)?(?:owner|admin|administrator|authorized\\s+user|logged[\\s-]in\\s+user)"),
    word("no\\s+access|access\\s+denied|forbidden"),
    word("(?:is\\s+)?rejected|rejects"),
    word("does\\s+not\\s+(?:show|open|save|send|delete|create|change|allow|display|list|work)"),
    word("ignores?"),
    word("(?:returns?|shows?)\\s+an?\\s+error"),
];

const BASE_BOUNDARY_PATTERNS: RegExp[] = [
    new RegExp(`${WB_L}from\\s+[−-]?\\d+\\s+to\\s+\\d+(?:\\s*(?:${UNITS}))?${WB_R}`, "giu"),
    new RegExp(`${WB_L}between\\s+\\d+\\s+and\\s+\\d+(?:\\s*(?:${UNITS}))?${WB_R}`, "giu"),
    new RegExp(`${WB_L}up\\s+to\\s+\\d+(?:\\s*(?:${UNITS}))?${WB_R}`, "giu"),
    new RegExp(`${WB_L}at\\s+(?:most|least)\\s+(?:\\d+|${NUMBER_WORDS}|one\\s+of)${WB_R}`, "giu"),
    new RegExp(`${WB_L}no\\s+(?:more|less|fewer)\\s+than\\s+(?:\\d+|${NUMBER_WORDS})${WB_R}`, "giu"),
    new RegExp(`${WB_L}exactly\\s+(?:\\d+|${NUMBER_WORDS})${WB_R}`, "giu"),
    new RegExp(`${WB_L}(?:\\d+|${NUMBER_WORDS})\\s+(?:${UNITS})${WB_R}`, "giu"),
    new RegExp(`${WB_L}one\\s+of${WB_R}`, "giu"),
];

const RU_UNITS = "символ[\\p{L}\\p{N}_]*|байт[\\p{L}\\p{N}_]*|секунд[\\p{L}\\p{N}_]*|минут[\\p{L}\\p{N}_]*|час[\\p{L}\\p{N}_]*|дн[\\p{L}\\p{N}_]*|запис[\\p{L}\\p{N}_]*|элемент[\\p{L}\\p{N}_]*|файл[\\p{L}\\p{N}_]*|%|px";
const RU_NEGATIVE_PATTERNS: RegExp[] = [
    word("не\\s+мож(?:ет|ут|но)|невозможно|нельзя|запрещ[\\p{L}\\p{N}_]*|не\\s+должн[\\p{L}\\p{N}_]*"),
    word(
        "не\\s+(?:разреш[\\p{L}\\p{N}_]*|допуска[\\p{L}\\p{N}_]*|показ[\\p{L}\\p{N}_]*|отображ[\\p{L}\\p{N}_]*|сохран[\\p{L}\\p{N}_]*|удал[\\p{L}\\p{N}_]*|созда[\\p{L}\\p{N}_]*|" +
            "измен[\\p{L}\\p{N}_]*|выбира[\\p{L}\\p{N}_]*|выбр[\\p{L}\\p{N}_]*|актив[\\p{L}\\p{N}_]*|доступ[\\p{L}\\p{N}_]*|работа[\\p{L}\\p{N}_]*|открыва[\\p{L}\\p{N}_]*)",
    ),
    word("недоступ[\\p{L}\\p{N}_]*|скрыт[\\p{L}\\p{N}_]*|отклон[\\p{L}\\p{N}_]*|отказ[\\p{L}\\p{N}_]*|ошибк[\\p{L}\\p{N}_]*"),
    word("только\\s+для|доступ\\s+запрещ[\\p{L}\\p{N}_]*|нет\\s+доступа"),
    word("(?:вернул[\\p{L}\\p{N}_]*|показ[\\p{L}\\p{N}_]*)\\s+ошибк[\\p{L}\\p{N}_]*"),
];
const RU_BOUNDARY_PATTERNS: RegExp[] = [
    new RegExp(`${WB_L}от\\s+[−-]?\\d+\\s+до\\s+\\d+(?:\\s*(?:${RU_UNITS}))?${WB_R}`, "giu"),
    new RegExp(`${WB_L}между\\s+\\d+\\s+и\\s+\\d+(?:\\s*(?:${RU_UNITS}))?${WB_R}`, "giu"),
    new RegExp(`${WB_L}не\\s+(?:более|больше)\\s+\\d+(?:\\s*(?:${RU_UNITS}))?${WB_R}`, "giu"),
    new RegExp(`${WB_L}не\\s+(?:менее|меньше)\\s+\\d+(?:\\s*(?:${RU_UNITS}))?${WB_R}`, "giu"),
    new RegExp(`${WB_L}(?:ровно|точно)\\s+\\d+(?:\\s*(?:${RU_UNITS}))?${WB_R}`, "giu"),
    new RegExp(`${WB_L}\\d+\\s*(?:${RU_UNITS})${WB_R}`, "giu"),
];
const RU_BRANCH_CONTEXT = word("режим[\\p{L}\\p{N}_]*|состояни[\\p{L}\\p{N}_]*|статус[\\p{L}\\p{N}_]*|вариант[\\p{L}\\p{N}_]*|переключател[\\p{L}\\p{N}_]*|параметр[\\p{L}\\p{N}_]*");
const RU_CONDITIONAL_BRANCH = word("если|когда|иначе|в\\s+случае\\s+ошибки");
const RU_OR_PATTERN = /\s+(?:или|либо)\s+/i;
// Broad by design for ru-utr: validation-error wording (ошибк*) and explicit
// negations (не сохранён, не удалён, ...) prove a negative obligation. A bare
// «не» is still rejected, unlike the English signal limited to `disabled`.
const RU_NEGATIVE_SIGNAL = word(
    "нельзя|невозможно|недоступ[\\p{L}\\p{N}_]*|запрещ[\\p{L}\\p{N}_]*|скрыт[\\p{L}\\p{N}_]*|отклон[\\p{L}\\p{N}_]*|отказ[\\p{L}\\p{N}_]*|" +
        "неактив[\\p{L}\\p{N}_]*|отсутств[\\p{L}\\p{N}_]*|ошибк[\\p{L}\\p{N}_]*|не\\s+показ[\\p{L}\\p{N}_]*|не\\s+работ[\\p{L}\\p{N}_]*|" +
        "не\\s+сохран[\\p{L}\\p{N}_]*|не\\s+примен[\\p{L}\\p{N}_]*|не\\s+отображ[\\p{L}\\p{N}_]*|не\\s+удал[\\p{L}\\p{N}_]*|" +
        "не\\s+создан[\\p{L}\\p{N}_]*|не\\s+измен[\\p{L}\\p{N}_]*",
);
const RU_BOUNDARY_EXPLICIT_SIGNAL = word(
    "превыш[\\p{L}\\p{N}_]*|лимит[\\p{L}\\p{N}_]*|границ[\\p{L}\\p{N}_]*|диапазон[\\p{L}\\p{N}_]*|максимум[\\p{L}\\p{N}_]*|минимум[\\p{L}\\p{N}_]*|не\\s+более|не\\s+менее",
);
const RU_BOUNDARY_GENERIC_SIGNAL = word(
    "превыш[\\p{L}\\p{N}_]*|лимит[\\p{L}\\p{N}_]*|границ[\\p{L}\\p{N}_]*|более|менее|больше|меньше|пуст[\\p{L}\\p{N}_]*|ноль|0|максимум[\\p{L}\\p{N}_]*|минимум[\\p{L}\\p{N}_]*",
);

const BRANCH_CONTEXT = word("states?|modes?|status(?:es)?|options?|variants?|toggles?");
const CONDITIONAL_BRANCH = word("if|else|otherwise|when|on\\s+error|in\\s+case");
const OR_PATTERN = /\s+or\s+/i;
const QUOTED_PATTERN = /[«"“]([^»"”]+)[»"”]/g;

const WORD_NUMBERS: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
};

const STOP_WORDS = new Set([
    "the", "and", "or", "to", "of", "in", "on", "for", "with", "is", "are",
    "a", "an", "if", "when", "then", "it", "this", "that", "be", "by",
    "from", "at", "as", "its", "their", "not", "no", "does", "do",
    "и", "в", "во", "на", "с", "со", "к", "ко", "по", "для", "не", "что",
    "это", "как", "при", "или", "если", "то", "но", "а", "о", "об", "от",
    "до", "из", "за", "у", "же", "бы", "его", "ее", "её", "их", "ним",
    "ней", "нем", "нём", "тот", "эта", "этот", "эти", "так", "там", "тут",
]);

function meaningfulTokens(text: string): string[] {
    return (String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
        (token) => token.length >= 3 && !STOP_WORDS.has(token),
    );
}

/// One closest meaningful word in the given direction from `from`.
function adjacentTerm(tokens: string[], from: number, step: number): string | undefined {
    for (let i = from; i >= 0 && i < tokens.length; i += step) {
        const token = tokens[i];
        if (token && !STOP_WORDS.has(token)) return token;
    }
    return undefined;
}

function termStem(token: string): string {
    // A short prefix tolerates Russian and English inflections without a
    // full morphological analyzer ("оценку" ↔ "оценить", "clicks" ↔ "click").
    return token.length > 4 ? token.slice(0, 4) : token;
}

function corpusHasTerm(corpus: string, term: string): boolean {
    const stem = termStem(term);
    const words = corpus.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    return words.some(
        (word) => word === term || (stem.length >= 4 && word.startsWith(stem)),
    );
}

/// Terms around a bare "or" match: one closest meaningful word on each side.
/// The marker is located in the masked text (literals do not create cues),
/// while the words come from the original text at the same offsets, so quoted
/// alternatives keep their own words as terms.
function orBranchTerms(scanText: string, text: string, pattern: RegExp): string[] {
    const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
    const rx = new RegExp(pattern.source, flags);
    const match = rx.exec(scanText);
    if (!match || match.index === undefined) return [];
    // The marker itself, without the whitespace runs that may cover masked
    // literals in `scanText`: the offsets stay valid in the original text.
    const lead = match[0].length - match[0].trimStart().length;
    const start = match.index + lead;
    const end = start + match[0].trim().length;
    const left = meaningfulTokens(text.slice(0, start));
    const right = meaningfulTokens(text.slice(end));
    const terms: string[] = [];
    const leftTerm = adjacentTerm(left, left.length - 1, -1);
    const rightTerm = adjacentTerm(right, 0, 1);
    if (leftTerm) terms.push(leftTerm);
    if (rightTerm) terms.push(rightTerm);
    return terms;
}

/// Terms after a conditional marker (`if`, `when`, `если`), capped so a long
/// tail of the sentence does not become a checklist of unrelated words. The
/// marker is located in the masked text; the words come from the original one.
function conditionTerms(scanText: string, text: string, pattern: RegExp): string[] {
    const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
    const rx = new RegExp(pattern.source, flags);
    const match = rx.exec(scanText);
    if (!match || match.index === undefined) return [];
    const tail = text.slice(match.index + match[0].length).split(/[,.;:]/)[0] ?? "";
    return meaningfulTokens(tail).slice(0, 2);
}

const NEGATIVE_SIGNAL = word(
    "not|cannot|can't|never|disabled|hidden|forbidden|denied|reject(?:s|ed)?|error|invalid|empty|missing|" +
        "no\\s+access|read[\\s-]?only|does\\s+not|without|absent",
);
const BOUNDARY_EXPLICIT_SIGNAL = word(
    "exceed(?:s|ed)?|limit(?:s|ed)?|boundary|maximum|max|minimum|min|no\\s+more|at\\s+most|fewer",
);
const BOUNDARY_GENERIC_SIGNAL = word(
    "exceed(?:s|ed)?|limit(?:s|ed)?|boundary|more|less|greater|fewer|empty|zero|0|maximum|max|minimum|min",
);

/// Blank code spans, quoted literals and ignored fragments, preserving offsets.
function maskSpans(text: string, patterns: readonly RegExp[]): string {
    const chars = text.split("");
    for (const raw of patterns) {
        const flags = raw.flags.includes("g") ? raw.flags : `${raw.flags}g`;
        let rx: RegExp;
        try {
            rx = new RegExp(raw.source, flags);
        } catch {
            continue;
        }
        for (const match of text.matchAll(rx)) {
            const start = match.index ?? 0;
            const end = start + match[0].length;
            for (let index = start; index < end; index += 1) {
                if (chars[index] !== "\n") chars[index] = " ";
            }
        }
    }
    return chars.join("");
}

function obligationRuleset(config?: UtrObligationConfig): "en" | "ru" {
    const raw = (config as { obligationRuleset?: string; lint?: { ruleset?: string } } | undefined)?.obligationRuleset;
    let value: string | undefined = raw;
    if (value === "auto") value = (config as { lint?: { ruleset?: string } } | undefined)?.lint?.ruleset;
    return String(value ?? "en").toLowerCase().startsWith("ru") ? "ru" : "en";
}

/// Extract testing obligations from UTR requirement text (Level 2).
export function extractObligations(text: string, config?: UtrObligationConfig): Obligation[] {
    const obligations: Obligation[] = [];
    const ru = obligationRuleset(config) === "ru";
    const negativePatterns = [
        ...(config?.negativePatterns ?? (ru ? RU_NEGATIVE_PATTERNS : BASE_NEGATIVE_PATTERNS)),
        ...(config?.extraNegativePatterns ?? []),
    ];
    const boundaryPatterns = [
        ...(config?.boundaryPatterns ?? (ru ? RU_BOUNDARY_PATTERNS : BASE_BOUNDARY_PATTERNS)),
        ...(config?.extraBoundaryPatterns ?? []),
    ];
    const quotedRaw = config?.quotedPattern ?? QUOTED_PATTERN;
    const scanText = maskSpans(text, [
        /`[^`]*`/g,
        quotedRaw,
        ...(config?.ignorePatterns ?? []),
    ]);

    let foundNegative = false;
    for (const rx of negativePatterns) {
        rx.lastIndex = 0;
        const m = rx.exec(scanText);
        if (m && !foundNegative) {
            foundNegative = true;
            obligations.push({ kind: "negative", cue: m[0].trim(), covered: false });
        }
    }

    const candidates: Array<{ start: number; end: number; cue: string }> = [];
    for (const rawRx of boundaryPatterns) {
        const flags = rawRx.flags.includes("g") ? rawRx.flags : `${rawRx.flags}g`;
        const rx = new RegExp(rawRx.source, flags);
        for (const m of scanText.matchAll(rx)) {
            const start = m.index ?? 0;
            candidates.push({ start, end: start + m[0].length, cue: m[0].trim() });
        }
    }
    // Longest match wins at the same start; partial overlaps ("at most 5" vs
    // "5 items") merge into one obligation.
    candidates.sort((a, b) => a.start - b.start || b.end - a.end);
    const boundarySpans: Array<{ start: number; end: number; cue: string }> = [];
    for (const candidate of candidates) {
        if (boundarySpans.some((s) => candidate.start < s.end && candidate.end > s.start)) continue;
        if (boundarySpans.some((s) => s.cue.toLowerCase() === candidate.cue.toLowerCase())) continue;
        boundarySpans.push(candidate);
    }
    for (const span of boundarySpans) {
        obligations.push({ kind: "boundary", cue: span.cue, covered: false });
    }

    const quotedRx = new RegExp(
        quotedRaw.source,
        quotedRaw.flags.includes("g") ? quotedRaw.flags : `${quotedRaw.flags}g`,
    );
    const quoted = [...text.matchAll(quotedRx)].map((m) => m[1].trim());
    const orPattern = config?.orPattern ?? (ru ? RU_OR_PATTERN : OR_PATTERN);
    const hasOr = testPattern(orPattern, scanText);
    const hasBranchContext = testPattern(
        config?.branchContextPattern ?? (ru ? RU_BRANCH_CONTEXT : BRANCH_CONTEXT),
        scanText,
    );
    const condRx = config?.conditionalBranchPattern ?? (ru ? RU_CONDITIONAL_BRANCH : CONDITIONAL_BRANCH);
    condRx.lastIndex = 0;
    const condMatch = condRx.exec(scanText);

    if (hasOr) {
        const terms = orBranchTerms(scanText, text, orPattern);
        obligations.push({
            kind: "branches",
            cue: quoted.length >= 2 ? quoted.slice(0, 4).join(" / ") : 'alternative "or"',
            covered: false,
            ...(quoted.length < 2 && terms.length ? { terms } : {}),
        });
    } else if (hasBranchContext && quoted.length >= 2) {
        obligations.push({ kind: "branches", cue: quoted.slice(0, 4).join(" / "), covered: false });
    } else if (condMatch) {
        const terms = conditionTerms(scanText, text, condRx);
        obligations.push({
            kind: "branches",
            cue: `condition "${condMatch[0].trim().toLowerCase()}"`,
            covered: false,
            ...(terms.length ? { terms } : {}),
        });
    }

    return obligations;
}

/// Coverage-element key for a requirement obligation.
export function obligationElementKey(code: string, obligation: Obligation, all: readonly Obligation[]): string {
    const sameKind = all.filter((item) => item.kind === obligation.kind).length;
    return sameKind > 1
        ? `obl:${code}:${obligation.kind}:${slug(obligation.cue)}`
        : `obl:${code}:${obligation.kind}`;
}

type StepLike = {
    text?: string | null;
    data?: string | null;
    expects?: ReadonlyArray<{ text?: string | null; data?: string | null; reqs?: readonly string[] }>;
};
type CaseLike = Pick<ModelCase, "title" | "steps"> | { title?: string | null; steps?: readonly StepLike[] };

/// Case text: title, steps, data, and expectations form the signal corpus.
export function casesCorpus(cases: readonly CaseLike[]): string {
    return cases
        .flatMap((c) => [
            c.title ?? "",
            ...(c.steps ?? []).flatMap((s) => [
                s.text ?? "",
                s.data ?? "",
                ...(s.expects ?? []).flatMap((e) => [e.text ?? "", e.data ?? ""]),
            ]),
        ])
        .join(" | ")
        .toLowerCase();
}

/// Case text for one requirement: when a case scopes expectations with `req:`,
/// only the steps and expectations of that requirement are used.
export function casesCorpusForReq(cases: readonly CaseLike[], code: string): string {
    return cases
        .flatMap((c) => {
            const hasScopedExpects = (c.steps ?? []).some((s) =>
                (s.expects ?? []).some((e) => Array.isArray(e.reqs) && e.reqs.length > 0),
            );
            if (!hasScopedExpects) {
                return [
                    c.title ?? "",
                    ...(c.steps ?? []).flatMap((s) => [
                        s.text ?? "",
                        s.data ?? "",
                        ...(s.expects ?? []).flatMap((e) => [e.text ?? "", e.data ?? ""]),
                    ]),
                ];
            }
            // Scoped expectations prove the requirement: every step text and
            // data stays as context, only the expectations bound to this code
            // are included.
            return [
                c.title ?? "",
                ...(c.steps ?? []).flatMap((s) => [
                    s.text ?? "",
                    s.data ?? "",
                    ...(s.expects ?? [])
                        .filter((e) => Array.isArray(e.reqs) && e.reqs.includes(code))
                        .flatMap((e) => [e.text ?? "", e.data ?? ""]),
                ]),
            ];
        })
        .join(" | ")
        .toLowerCase();
}

function boundaryNumbers(cue: string, wordNumbers: Record<string, number>): number[] {
    const nums = new Set<number>();
    for (const m of cue.matchAll(/\d+/g)) {
        const n = Number(m[0]);
        if (Number.isFinite(n)) nums.add(n);
    }
    for (const [w, value] of Object.entries(wordNumbers)) {
        if (word(w).test(cue)) nums.add(value);
    }
    return [...nums];
}

function corpusHasBoundaryNumber(corpus: string, target: number): boolean {
    const candidates = new Set<number>([target, target + 1]);
    if (target >= 5) candidates.add(target - 1);
    for (const n of candidates) {
        if (new RegExp(`${WB_L}${n}${WB_R}`).test(corpus)) return true;
        if (new RegExp(`data\\.text\\(\\s*${n}\\s*\\)`, "i").test(corpus)) return true;
    }
    return false;
}

/// Signal part of an obligation: do the cases mention the prohibition,
/// boundary, or branches?
export function obligationSignal(
    obligation: Obligation,
    corpus: string,
    config?: UtrObligationConfig,
): boolean {
    const ru = obligationRuleset(config) === "ru";
    if (obligation.kind === "negative") {
        return testPattern(
            config?.negativeSignalPattern ?? (ru ? RU_NEGATIVE_SIGNAL : NEGATIVE_SIGNAL),
            corpus,
        );
    }
    if (obligation.kind === "boundary") {
        const targets = boundaryNumbers(obligation.cue, config?.wordNumbers ?? WORD_NUMBERS);
        if (targets.length > 0) {
            return (
                targets.some((n) => corpusHasBoundaryNumber(corpus, n)) ||
                testPattern(
                    config?.boundaryExplicitSignalPattern ??
                        (ru ? RU_BOUNDARY_EXPLICIT_SIGNAL : BOUNDARY_EXPLICIT_SIGNAL),
                    corpus,
                )
            );
        }
        return testPattern(
            config?.boundaryGenericSignalPattern ?? (ru ? RU_BOUNDARY_GENERIC_SIGNAL : BOUNDARY_GENERIC_SIGNAL),
            corpus,
        );
    }
    if (obligation.kind === "branches") {
        if (obligation.cue.includes(" / ")) {
            const items = obligation.cue.split(" / ").map((s) => s.toLowerCase());
            const hits = items.filter((item) => corpus.includes(item)).length;
            if (hits >= Math.min(3, items.length)) return true;
        }
        if (obligation.terms?.length) {
            return obligation.terms.every((term) => corpusHasTerm(corpus, term));
        }
    }
    return false;
}

function partText(value: unknown): string {
    if (typeof value === "string") return value;
    try {
        return JSON.stringify(value) ?? String(value);
    } catch {
        return String(value);
    }
}

function caseParts(c: CaseLike, code?: string): string[] {
    const steps = c.steps ?? [];
    const scoped = steps.some((s) => (s.expects ?? []).some((e) => Array.isArray(e.reqs) && e.reqs.length > 0));
    const parts: string[] = [];
    for (const step of steps) {
        if (step.text) parts.push(step.text);
        if (step.data !== null && step.data !== undefined) parts.push(partText(step.data));
        for (const exp of step.expects ?? []) {
            if (code !== undefined && scoped) {
                const reqs = Array.isArray(exp.reqs) ? exp.reqs : [];
                if (!reqs.includes(code)) continue;
            }
            if (exp.text) parts.push(exp.text);
            if (exp.data !== null && exp.data !== undefined) parts.push(partText(exp.data));
        }
    }
    return parts.map((part) => part.toLowerCase()).filter(Boolean);
}

function phraseInText(text: string, phrase: string): boolean {
    const wanted = phrase.trim().toLowerCase();
    if (!wanted) return false;
    const escaped = wanted.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
    const left = /^[\p{L}\p{N}_]/u.test(wanted) ? "(?<![\\p{L}\\p{N}_])" : "";
    const right = /[\p{L}\p{N}_]$/u.test(wanted) ? "(?![\\p{L}\\p{N}_])" : "";
    return new RegExp(left + escaped + right, "u").test(text);
}

/// Assign each item to a distinct part (augmenting-path matching), so one
/// short alternative can never greedily steal the part of a longer one.
function assignDistinct(
    parts: readonly string[],
    items: readonly string[],
    matches: (part: string, item: string) => boolean,
): boolean {
    if (!items.length) return false;
    const owner: number[] = new Array(parts.length).fill(-1);
    const assign = (itemIndex: number, seen: boolean[]): boolean => {
        const item = items[itemIndex];
        if (item === undefined) return false;
        for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
            if (seen[partIndex] || !matches(parts[partIndex] ?? "", item)) continue;
            seen[partIndex] = true;
            const previous = owner[partIndex] ?? -1;
            if (previous === -1 || assign(previous, seen)) {
                owner[partIndex] = itemIndex;
                return true;
            }
        }
        return false;
    };
    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
        if (!assign(itemIndex, new Array(parts.length).fill(false))) return false;
    }
    return true;
}

function strictBranchSignal(
    obligation: Obligation,
    cases: readonly CaseLike[],
    code?: string,
): boolean {
    const parts = cases.flatMap((c) => caseParts(c, code));
    if (obligation.cue.includes(" / ")) {
        const items = obligation.cue.split(" / ").map((item) => item.trim().toLowerCase());
        return assignDistinct(parts, items, phraseInText);
    }
    const terms = obligation.terms ?? [];
    if (!terms.length) return false;
    return assignDistinct(parts, terms, (part, term) => corpusHasTerm(part, term));
}

/// Check whether steps, data, and expectations of the linked cases close the
/// extracted obligations.
export function evaluateObligations(
    obligations: readonly Obligation[],
    cases: readonly CaseLike[],
    code?: string,
    config?: UtrObligationConfig,
): Obligation[] {
    const corpus = code ? casesCorpusForReq(cases, code) : casesCorpus(cases);
    const strict = Boolean(config?.strictBranchCoverage);
    return obligations.map((ob) => {
        let covered = cases.length > 0 && obligationSignal(ob, corpus, config);
        if (covered && strict && ob.kind === "branches") {
            covered = strictBranchSignal(ob, cases, code);
        }
        return { ...ob, covered };
    });
}
