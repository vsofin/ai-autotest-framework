// English UTR linter: Simplified Technical English rules for requirement text.
//
// "UTR" (Unified Text Requirements) is a controlled language for requirement
// statements. The Russian UTR skill applies the principles of GOST R 58049-2017;
// the English analog is Simplified Technical English (ASD-STE100). This linter
// implements a deterministic subset of both, suitable for CI:
//
//   STE-01  sentence too long (20 words strict, 25 words normal)
//   STE-02  semicolon — write two sentences
//   STE-03  passive voice — name the actor
//   STE-04  hedged or vague word (may, might, various, etc.)
//   STE-05  contraction — write the full form
//   STE-06  phrasal verb — use one verb
//   STE-07  nominalization — use the verb form
//   UTR-01  malformed requirement code in a table
//   UTR-02  requirement table row has fewer than 5 columns
//   UTR-03  empty required cell in a requirement row
//
// The linter only checks form. It never changes the meaning of the text.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

import { optionString, parseCliOptions } from "./cli-options.js";
import { compareCodePoints } from "./text.js";
import type { ProjectConfig, UtrLintRuleConfig } from "./types.js";

export type LintSeverity = "error" | "warning";

export interface LintFinding {
    file: string;
    line: number;
    column: number;
    rule: string;
    severity: LintSeverity;
    message: string;
}

export interface LintOptions {
    /// `strict` for procedures and requirements, `normal` for explanatory prose.
    mode?: "strict" | "normal";
    /// Overrides the sentence-length limit.
    maxWords?: number;
    /// Words that a project treats as approved technical terms (skipped by STE-04).
    allowedWords?: readonly string[];
    /// Built-in rule set: `ste100` (English, default) or `ru-utr` (Russian).
    ruleset?: "ste100" | "ru-utr";
    /// Extra regex rules appended to the selected rule set.
    rules?: readonly UtrLintRuleConfig[];
}

const REQUIREMENT_CODE = /^`?([A-Z][A-Z0-9]*-[A-Z][A-Z0-9_]*-\d{2,})`?$/;
const CODE_LIKE = /^`?[A-Z][A-Z0-9_-]*-[A-Z0-9_-]+`?$/;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

const HEDGES = new Set([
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
]);

const CONTRACTION = /\b\p{L}+'(?:s|t|re|ve|ll|d|m)\b/giu;
const PASSIVE = /\b(?:is|are|was|were|be|been|being)\s+(?:\p{L}+(?:ed|en)|done|made|shown|given|taken|written|built|sent|kept|found)\b/giu;
const PHRASAL = /\b(?:set up|carry out|make sure|be sure|find out|turn on|turn off|go on|check out|look at)\b/giu;
const NOMINALIZATION = /\b(?:perform|carry out|make|take|give)\s+(?:a|an|the)\s+\p{L}+(?:tion|ment|ance|ence)\b/giu;

// Russian rule set (`ru-utr`): a deterministic subset of the Russian UTR linter
// rules (GOST R 58049-2017), without morphology.
const WB_L = "(?<![\\p{L}\\p{N}_])";
const WB_R = "(?![\\p{L}\\p{N}_])";
const ru = (body: string) => new RegExp(`${WB_L}(?:${body})${WB_R}`, "giu");

const RU_BUREAUCRATISM = ru(
    "в\\s+рамках|в\\s+целях|с\\s+целью|в\\s+связи\\s+с|вследствие|в\\s+этой\\s+связи|на\\s+основании|" +
        "в\\s+настоящее\\s+время|в\\s+настоящий\\s+момент|на\\s+сегодняшний\\s+день|на\\s+данный\\s+момент|" +
        "в\\s+данном\\s+случае|явля(?:ется|ться)|име(?:ет|ют)\\s+место|следует\\s+(?:отметить|подчеркнуть|учитывать)|" +
        "необходимо\\s+отметить|важно\\s+отметить|представляется\\s+(?:необходимым|возможным)|" +
        "является\\s+целесообразным|имеющ(?:ий|ая|ее|ие|его|ей|их)(?:ся)?|являющ(?:ий|ая|ее|ие|его|ей|их)(?:ся)?|" +
        "в\\s+силу|до\\s+сих\\s+пор|таким\\s+образом|отмечается,\\s+что|в\\s+результате\\s+чего|" +
        "не\\s+представляется\\s+возможным|данн(?:ый|ая|ое|ые|ого|ом)",
);
const RU_VERB_OBJECT_NOUN = ru(
    "(?:произвед|произвест|производ|выполн|осуществ|провед|провес|провод|предостав|обеспеч|оказа|оказыва|" +
        "приня|принима|соверш|введ|ввест|ввод|сдела)\\p{L}*\\s+(?:в\\s+|во\\s+|на\\s+)?" +
        "[а-яё]+(?:ние|ния|нию|нием|нии|ция|ции|цию|цией|ость|ости|ка|ки|ку|ке|ок)",
);
const RU_PASSIVE_VOICE = ru(
    "(?:был|была|было|были|будет|будут|стал|стала|стало|стали)\\s+" +
        "[а-яё]+(?:н|ен|ан|ян|ён|т)(?:[аоы])?",
);
const RU_VAGUE_FORMULATION = ru(
    "как\\s+можно\\s+(?:скорее|быстрее)|в\\s+ближайшее\\s+время|в\\s+кратчайшие\\s+сроки|в\\s+ряде\\s+случаев|" +
        "в\\s+некоторых\\s+случаях|в\\s+отдельных\\s+случаях|некоторое\\s+время|некоторый\\s+период|" +
        "каким-либо\\s+образом|любым\\s+способом|как\\s+угодно|в\\s+разумных\\s+пределах|" +
        "соответствующим\\s+образом|надлежащим\\s+образом|оптимальным\\s+образом|при\\s+необходимости|" +
        "в\\s+случае\\s+необходимости|как\\s+правило|по\\s+возможности|насколько\\s+возможно|и\\s+так\\s+далее|" +
        "и\\s+т\\.\\s?д\\.|и\\s+т\\.\\s?п\\.|и\\s+тому\\s+подобное|" +
        "работа(?:ет|ют|ать)\\s+корректно|не\\s+работает\\s+как\\s+следует|" +
        "достаточно\\s+(?:большой|маленький|длинный|короткий|высокий|низкий|быстрый|медленный|широкий|узкий|" +
        "глубокий|л[её]гкий|т[яё]жёлый|сложный|простой|частый|редкий|близкий|дал[её]кий|хороший|плохой|" +
        "слабый|сильный|ж[её]сткий|мягкий|строгий|новый|старый)",
);
const RU_MARKETING = ru(
    "уникальн\\p{L}*|инновационн\\p{L}*|революционн\\p{L}*|оптимальн\\p{L}*|идеальн\\p{L}*|лучш\\p{L}*|" +
        "мощн\\p{L}*|высокопроизводительн\\p{L}*|масштабируем\\p{L}*|интуитивн\\p{L}*|бесшовн\\p{L}*|" +
        "впечатляющ\\p{L}*|флагманск\\p{L}*|передов\\p{L}*|эффективн\\p{L}*|ультрасовременн\\p{L}*",
);
const RU_DANGLING_CONJUNCTION = new RegExp(`(?:^|\\s)(?:и|или|либо|а|но|а\\s+также|и/или)$`, "iu");
const RU_COMPLEX_MARKERS = [
    "и", "или", "а", "но", "же", "ли", "бы", "то\\s+есть", "а\\s+также", "который", "которая", "которое",
    "которые", "которых", "которым", "которого", "которой", "если", "когда", "пока", "поскольку", "хотя",
    "чтобы", "в\\s+случае", "после\\s+того", "также", "следовательно", "поэтому", "иначе", "однако",
    "потому\\s+что", "несмотря\\s+на",
].map((marker) => new RegExp(`${WB_L}(?:${marker})${WB_R}`, "iu"));

function countRuComplexMarkers(text: string): number {
    let count = 0;
    for (const marker of RU_COMPLEX_MARKERS) {
        count += text.match(new RegExp(marker.source, marker.flags + "g"))?.length ?? 0;
    }
    return count;
}

/// Split text into sentences while tolerating common abbreviations
/// (`e.g.`, `i.e.`, `etc.`): a boundary requires whitespace and a capital,
/// digit, or opening quote after the punctuation.
function splitSentences(text: string): Array<{ text: string; offset: number }> {
    const chunks: Array<{ text: string; offset: number }> = [];
    const boundary = /[.!?]+(?=\s+(?:["“'(]?[A-Z0-9])|$)/g;
    let start = 0;
    for (const match of text.matchAll(boundary)) {
        const end = (match.index ?? 0) + match[0].length;
        const sentence = text.slice(start, end);
        if (sentence.trim()) chunks.push({ text: sentence, offset: start });
        start = end;
    }
    const tail = text.slice(start);
    if (tail.trim()) chunks.push({ text: tail, offset: start });
    return chunks;
}

function wordCount(text: string): number {
    return text.match(WORD)?.length ?? 0;
}

/// Remove inline code spans while preserving length, so columns stay meaningful.
function blankInlineCode(text: string): string {
    return text.replace(/`[^`]*`/g, (span) => " ".repeat(span.length));
}

function push(
    findings: LintFinding[],
    file: string,
    line: number,
    column: number,
    rule: string,
    severity: LintSeverity,
    message: string,
): void {
    findings.push({ file, line, column, rule, severity, message });
}

function lintSentence(
    findings: LintFinding[],
    file: string,
    line: number,
    baseColumn: number,
    raw: string,
    options: Required<Pick<LintOptions, "mode" | "maxWords">> & LintOptions,
): void {
    const text = blankInlineCode(raw);
    const words = wordCount(text);
    const ruleset = options.ruleset ?? "ste100";
    if (words > options.maxWords) {
        push(
            findings,
            file,
            line,
            baseColumn,
            ruleset === "ru-utr" ? "RU-01" : "STE-01",
            options.mode === "strict" ? "error" : "warning",
            ruleset === "ru-utr"
                ? `в предложении ${words} слов; предел — ${options.maxWords}, разделите его`
                : `sentence has ${words} words; the limit is ${options.maxWords} — split it`,
        );
    }
    if (text.includes(";")) {
        push(
            findings,
            file,
            line,
            baseColumn,
            ruleset === "ru-utr" ? "RU-02" : "STE-02",
            "warning",
            ruleset === "ru-utr" ? "точка с запятой — напишите два предложения" : "semicolon — write two sentences",
        );
    }
    if (ruleset === "ru-utr") {
        for (const m of text.matchAll(RU_BUREAUCRATISM)) {
            push(findings, file, line, baseColumn, "RU-03", "warning", `канцеляризм "${m[0]}"; напишите проще`);
        }
        for (const m of text.matchAll(RU_VERB_OBJECT_NOUN)) {
            push(
                findings,
                file,
                line,
                baseColumn,
                "RU-04",
                "warning",
                `глагол и отглагольное существительное "${m[0]}"; оставьте один глагол`,
            );
        }
        for (const m of text.matchAll(RU_PASSIVE_VOICE)) {
            push(findings, file, line, baseColumn, "RU-05", "warning", `пассивный залог "${m[0]}"; назовите исполнителя`);
        }
        const complexMarkers = countRuComplexMarkers(text);
        if (words >= 10 && complexMarkers >= 4) {
            push(
                findings,
                file,
                line,
                baseColumn,
                "RU-06",
                "warning",
                `сложное предложение: ${complexMarkers} связок; разделите его`,
            );
        }
        for (const m of text.matchAll(RU_VAGUE_FORMULATION)) {
            push(
                findings,
                file,
                line,
                baseColumn,
                "RU-07",
                "warning",
                `расплывчатая формулировка "${m[0]}"; назовите число, срок или признак`,
            );
        }
        for (const m of text.matchAll(RU_MARKETING)) {
            push(
                findings,
                file,
                line,
                baseColumn,
                "RU-08",
                "warning",
                `маркетинговое слово "${m[0]}"; замените измеримым признаком`,
            );
        }
        if (RU_DANGLING_CONJUNCTION.test(text.replace(/[.!?]+$/u, "").trim())) {
            push(
                findings,
                file,
                line,
                baseColumn,
                "RU-09",
                "warning",
                "элемент заканчивается союзом; уберите союз или допишите продолжение",
            );
        }
    } else {
        for (const m of text.matchAll(CONTRACTION)) {
            push(findings, file, line, baseColumn, "STE-05", "warning", `contraction "${m[0]}"; write the full form`);
        }
        for (const m of text.matchAll(PASSIVE)) {
            push(findings, file, line, baseColumn, "STE-03", "warning", `passive voice "${m[0]}"; name the actor`);
        }
        for (const m of text.matchAll(PHRASAL)) {
            push(findings, file, line, baseColumn, "STE-06", "warning", `phrasal verb "${m[0]}"; use one verb`);
        }
        for (const m of text.matchAll(NOMINALIZATION)) {
            push(findings, file, line, baseColumn, "STE-07", "warning", `nominalization "${m[0]}"; use the verb form`);
        }
        const allowed = new Set((options.allowedWords ?? []).map((w) => w.toLowerCase()));
        for (const m of text.matchAll(WORD)) {
            const word = m[0].toLowerCase().replace(/[.,;:]+$/, "");
            if (HEDGES.has(word) && !allowed.has(word)) {
                push(findings, file, line, baseColumn, "STE-04", "warning", `vague or hedged word "${m[0]}"`);
            }
        }
    }
    for (const rule of options.rules ?? []) {
        const flags = rule.flags ?? "u";
        const pattern = new RegExp(rule.pattern, flags.includes("g") ? flags : `${flags}g`);
        for (const m of text.matchAll(pattern)) {
            push(findings, file, line, baseColumn, rule.id, rule.severity, rule.message ?? `matched "${m[0]}"`);
        }
    }
}

/// Lint one Markdown document.
export function lintText(text: string, file: string, options: LintOptions = {}): LintFinding[] {
    const resolved = {
        mode: options.mode ?? "strict",
        maxWords: options.maxWords ?? (options.mode === "normal" ? 25 : 20),
        allowedWords: options.allowedWords ?? [],
        ruleset: options.ruleset ?? "ste100",
        rules: options.rules ?? [],
    } as LintOptions & { mode: "strict" | "normal"; maxWords: number };

    const findings: LintFinding[] = [];
    const lines = text.split(/\r?\n/);
    let inFence = false;
    let tableHeaderSeen = false;

    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        const lineNumber = index + 1;

        if (/^\s*(```|~~~)/.test(line)) {
            inFence = !inFence;
            continue;
        }
        if (inFence) continue;

        if (/^\s*\|/.test(line)) {
            const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
            const isSeparator = cells.every((cell) => /^:?-{3,}:?$/.test(cell));
            if (isSeparator) {
                tableHeaderSeen = true;
                continue;
            }
            if (!tableHeaderSeen) continue; // header row of this table
            const codeCell = cells[0];
            // Only requirement tables are checked: a data row must start with a
            // requirement code. Catalog tables and other tables are skipped.
            if (!CODE_LIKE.test(codeCell)) continue;
            if (cells.length < 5) {
                push(findings, file, lineNumber, 1, "UTR-02", "error", "requirement row has fewer than 5 columns");
                continue;
            }
            if (!REQUIREMENT_CODE.test(codeCell)) {
                push(
                    findings,
                    file,
                    lineNumber,
                    1,
                    "UTR-01",
                    "error",
                    `malformed requirement code "${codeCell}"; expected a \`EPIC-FEATURE-NN\` cell`,
                );
            }
            for (const column of [1, 2, 3, 4]) {
                if (!cells[column]) {
                    push(
                        findings,
                        file,
                        lineNumber,
                        line.indexOf("|", line.indexOf("|") + 1) + 1,
                        "UTR-03",
                        "error",
                        `empty required cell in column ${column + 1}`,
                    );
                }
            }
            const sentence = cells[1];
            if (sentence) lintSentence(findings, file, lineNumber, line.indexOf(sentence) + 1, sentence, resolved);
            continue;
        }

        tableHeaderSeen = false;
        const prose = line.replace(/^\s*#+\s*/, "").trim();
        if (!prose) continue;
        const column = line.indexOf(prose) + 1;
        for (const sentence of splitSentences(prose)) {
            lintSentence(findings, file, lineNumber, column + sentence.offset, sentence.text, resolved);
        }
    }

    return findings;
}

/// Lint a single file.
export function lintFile(path: string, options: LintOptions = {}): LintFinding[] {
    return lintText(readFileSync(path, "utf8"), path, options);
}

/// Collect Markdown files under a path (file or directory) in stable order.
export function collectMarkdownFiles(path: string): string[] {
    if (!existsSync(path)) return [];
    const stat = statSync(path);
    if (stat.isFile()) return path.endsWith(".md") ? [path] : [];
    const files: string[] = [];
    const entries = readdirSync(path, { withFileTypes: true }).sort((a, b) => compareCodePoints(a.name, b.name));
    for (const entry of entries) {
        const full = join(path, entry.name);
        if (entry.isDirectory()) files.push(...collectMarkdownFiles(full));
        else if (entry.name.endsWith(".md")) files.push(full);
    }
    return files;
}

/// Lint several paths.
export function lintPaths(paths: readonly string[], options: LintOptions = {}): LintFinding[] {
    const findings: LintFinding[] = [];
    for (const path of paths) {
        for (const file of collectMarkdownFiles(resolve(path))) findings.push(...lintFile(file, options));
    }
    return findings;
}

/// Format one finding for the console, with a path relative to `root`.
export function formatFinding(finding: LintFinding, root: string): string {
    const file = relative(root, finding.file).split(sep).join("/");
    return `${file}:${finding.line}:${finding.column}: ${finding.severity}: ${finding.rule} ${finding.message}`;
}

/// CLI command `utr-lint`.
export function utrLintCommand(config: ProjectConfig, argv: readonly string[]): number {
    const options = parseCliOptions(argv);
    const positional: string[] = [];
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        // Skip the value of a space-separated option (`--mode normal`).
        if (arg === "--mode" || arg === "--config") {
            index += 1;
            continue;
        }
        if (!arg.startsWith("-")) positional.push(arg);
    }
    const paths = positional.length ? positional : [config.paths.requirementsDir];
    for (const path of paths) {
        if (!existsSync(path)) {
            console.error(`UTR lint: path not found: ${path}`);
            return 2;
        }
    }
    const mode = optionString(options, "mode") === "normal" ? "normal" : "strict";
    const lint = config.utr?.lint ?? {};
    const findings = lintPaths(paths, {
        mode,
        ruleset: lint.ruleset,
        maxWords: lint.maxWords,
        allowedWords: lint.allowedWords,
        rules: lint.rules,
    });

    if (options.get("json") === true) {
        console.log(JSON.stringify({ mode, findings }, null, 2));
    } else if (!findings.length) {
        console.log(`UTR lint: no findings (${mode}).`);
    } else {
        for (const finding of findings) console.error(formatFinding(finding, config.paths.root));
        const errors = findings.filter((f) => f.severity === "error").length;
        const warnings = findings.length - errors;
        console.error(`UTR lint (${mode}): ${errors} errors, ${warnings} warnings.`);
    }

    const errors = findings.filter((f) => f.severity === "error").length;
    const strictWarnings = options.get("warnings-as-errors") === true ? findings.length : 0;
    return errors > 0 || strictWarnings > 0 ? 1 : 0;
}