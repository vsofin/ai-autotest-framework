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
import type { ProjectConfig } from "./types.js";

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
    if (words > options.maxWords) {
        push(
            findings,
            file,
            line,
            baseColumn,
            "STE-01",
            options.mode === "strict" ? "error" : "warning",
            `sentence has ${words} words; the limit is ${options.maxWords} — split it`,
        );
    }
    if (text.includes(";")) {
        push(findings, file, line, baseColumn, "STE-02", "warning", "semicolon — write two sentences");
    }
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

/// Lint one Markdown document.
export function lintText(text: string, file: string, options: LintOptions = {}): LintFinding[] {
    const resolved = {
        mode: options.mode ?? "strict",
        maxWords: options.maxWords ?? (options.mode === "normal" ? 25 : 20),
        allowedWords: options.allowedWords ?? [],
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
    const findings = lintPaths(paths, { mode });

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