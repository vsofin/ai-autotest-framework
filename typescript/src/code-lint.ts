// Static lint rules for TypeScript Page Object code: fixed sleeps,
// label-only assertions that do not inspect the actual value, and files the
// linter cannot read or parse.
//
// Every finding carries `file`, `line`, `rule`, `function` and `message`.
// `function` is the `check` key for `weak-literal-check` and the enclosing
// function (or its registry key) for the other rules.

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import ts from "typescript";

import { walkFiles } from "./page-ast.js";
import type { ProjectConfig } from "./types.js";

export interface CodeLintFinding {
    file: string;
    line: number;
    rule: "forbidden-sleep" | "weak-literal-check" | "unreadable-file";
    function: string;
    message: string;
}

/// Helpers that only look for a literal label inside the actual value.
const SUBSTRING_MATCHERS = new Set(["includes", "startsWith", "endsWith", "match"]);
/// Playwright matchers that assert on a literal label and are assertions themselves.
const TEXT_MATCHERS = new Set(["toContainText", "toHaveText"]);
const LITERAL_MATCHERS = new Set([...SUBSTRING_MATCHERS, ...TEXT_MATCHERS]);
const ASSERT_ENTRY_POINTS = new Set(["ok", "assert"]);
const SLEEP_CALLS = new Set(["waitForTimeout", "sleep"]);

function callName(expr: ts.Expression): string {
    if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
    if (ts.isIdentifier(expr)) return expr.text;
    return "";
}

function isLiteralMembership(node: ts.Expression): boolean {
    if (ts.isParenthesizedExpression(node)) return isLiteralMembership(node.expression);
    if (ts.isBinaryExpression(node)) {
        const op = node.operatorToken.kind;
        if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
            return isLiteralMembership(node.left) && isLiteralMembership(node.right);
        }
        if (op === ts.SyntaxKind.InKeyword) return ts.isStringLiteralLike(node.left);
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
        return isLiteralMembership(node.operand);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const name = node.expression.name.text;
        if (LITERAL_MATCHERS.has(name) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])) {
            return true;
        }
    }
    return false;
}

/// Registry key of a `check("key", fn)` / `action("key", fn)` callback, or the
/// name of the enclosing function.
function enclosingFunction(node: ts.Node): string {
    let current: ts.Node | undefined = node.parent;
    while (current) {
        if (ts.isFunctionLike(current)) {
            const parent = current.parent;
            if (parent && ts.isCallExpression(parent) && parent.arguments[1] === current) {
                const callee = callName(parent.expression);
                const firstArg = parent.arguments[0];
                if ((callee === "check" || callee === "action") && firstArg && ts.isStringLiteralLike(firstArg)) {
                    return firstArg.text;
                }
            }
            const name = (current as ts.FunctionLikeDeclaration).name;
            if (name && ts.isIdentifier(name)) return name.text;
            const owner = current.parent;
            if (owner && ts.isVariableDeclaration(owner) && ts.isIdentifier(owner.name)) return owner.name.text;
            return "";
        }
        current = current.parent;
    }
    return "";
}

function inspectFile(file: string): CodeLintFinding[] {
    let text: string;
    try {
        text = readFileSync(file, "utf8");
    } catch (error) {
        return [
            {
                file,
                line: 1,
                rule: "unreadable-file",
                function: "",
                message: `cannot read the file: ${String(error)}`,
            },
        ];
    }
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const diagnostics = (sf as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
    if (diagnostics.length) {
        const first = diagnostics[0];
        return [
            {
                file,
                line: sf.getLineAndCharacterOfPosition(first.start ?? 0).line + 1,
                rule: "unreadable-file",
                function: "",
                message: `syntax error: ${ts.flattenDiagnosticMessageText(first.messageText, " ")}`,
            },
        ];
    }

    const findings: CodeLintFinding[] = [];
    const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const lines = text.split(/\r?\n/);
    const sleepAllowed = (line: number): boolean => {
        const sameLine = lines[line - 1] ?? "";
        if (/#\s*atf:\s*allow-sleep\b|\/\/\s*atf:\s*allow-sleep\b/i.test(sameLine)) return true;
        const previous = lines[line - 2] ?? "";
        return /^\s*(?:\/\/|#)\s*atf:\s*allow-sleep\b/i.test(previous);
    };

    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
            const name = callName(node.expression);
            if (SLEEP_CALLS.has(name)) {
                if (!sleepAllowed(lineOf(node))) {
                    findings.push({
                        file,
                        line: lineOf(node),
                        rule: "forbidden-sleep",
                        function: enclosingFunction(node),
                        message: `${name}(): use an explicit condition/polling wait instead of a fixed delay`,
                    });
                }
            }
            if (
                name === "check" &&
                node.arguments.length >= 2 &&
                ts.isStringLiteralLike(node.arguments[0]) &&
                (ts.isArrowFunction(node.arguments[1]) || ts.isFunctionExpression(node.arguments[1]))
            ) {
                const key = node.arguments[0].text;
                const fn = node.arguments[1] as ts.ArrowFunction | ts.FunctionExpression;
                const assertions: boolean[] = [];
                const collect = (child: ts.Node) => {
                    if (child !== fn.body && ts.isFunctionLike(child)) return;
                    if (ts.isCallExpression(child)) {
                        const callee = callName(child.expression);
                        if (ASSERT_ENTRY_POINTS.has(callee)) {
                            const test = child.arguments[0];
                            assertions.push(test !== undefined && isLiteralMembership(test));
                        } else if (TEXT_MATCHERS.has(callee)) {
                            assertions.push(isLiteralMembership(child));
                        }
                    }
                    ts.forEachChild(child, collect);
                };
                collect(fn.body);
                if (assertions.length > 0 && assertions.every(Boolean)) {
                    findings.push({
                        file,
                        line: lineOf(node),
                        rule: "weak-literal-check",
                        function: key,
                        message: `check("${key}") asserts only literal membership; compare the actual field/state value instead of label text`,
                    });
                }
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return findings;
}

/// A relative path that stays inside its base directory: not `..`, not a
/// parent, not absolute (another drive on Windows).
function isInside(rel: string): boolean {
    return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function analyzeCode(config: ProjectConfig): CodeLintFinding[] {
    const pagesDir = config.paths.pagesDir;
    const scanDirs = [pagesDir, ...(config.paths.pageHelperDirs ?? [])];
    // `lint.code.allow` entries are `<path>` (whole file) or `<path>:<function>`.
    const allow = new Set((config.lint?.code?.allow ?? []).map((item) => String(item)));
    // Candidate allow paths of every scanned file: relative to each directory
    // that contains it and to `pagesDir`. All candidates are collected before
    // the first visit, so a helper directory nested in `pagesDir` keeps both.
    const candidatesByFile = new Map<string, string[]>();
    const addCandidate = (file: string, candidate: string) => {
        const list = candidatesByFile.get(file);
        if (!list) candidatesByFile.set(file, [candidate]);
        else if (!list.includes(candidate)) list.push(candidate);
    };
    for (const scanDir of scanDirs) {
        if (!existsSync(scanDir)) continue;
        for (const file of walkFiles(scanDir, [".ts", ".tsx"])) {
            addCandidate(file, relative(scanDir, file).split(sep).join("/"));
        }
    }
    if (existsSync(pagesDir)) {
        for (const file of candidatesByFile.keys()) {
            const relPages = relative(pagesDir, file).split(sep).join("/");
            if (isInside(relPages)) addCandidate(file, relPages);
        }
    }
    const findings: CodeLintFinding[] = [];
    for (const [file, candidates] of candidatesByFile) {
        for (const item of inspectFile(file)) {
            if (
                candidates.some(
                    (candidate) =>
                        allow.has(candidate) ||
                        (item.function && allow.has(`${candidate}:${item.function}`)),
                )
            ) {
                continue;
            }
            findings.push(item);
        }
    }
    return findings;
}

export function formatFindings(findings: readonly CodeLintFinding[]): string {
    return findings.map((item) => `${item.file}:${item.line}: ${item.rule}: ${item.message}`).join("\n");
}

export function codeLintCommand(config: ProjectConfig, argv: readonly string[] = []): number {
    const findings = analyzeCode(config);
    if (argv.includes("--json")) {
        console.log(JSON.stringify(findings, null, 2));
    } else if (findings.length) {
        console.log(formatFindings(findings));
        console.error(`Code lint: ${findings.length} finding(s).`);
    } else {
        console.log("Code lint: no findings.");
    }
    return findings.length ? 1 : 0;
}