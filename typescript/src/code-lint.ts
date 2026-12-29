// Static lint rules for TypeScript Page Object code: fixed sleeps and
// label-only assertions that do not inspect the actual value.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

import { walkFiles } from "./page-ast.js";
import type { ProjectConfig } from "./types.js";

export interface CodeLintFinding {
    file: string;
    line: number;
    rule: "forbidden-sleep" | "weak-literal-check";
    function: string;
    message: string;
}

function isLiteralMembership(node: ts.Expression): boolean {
    if (ts.isParenthesizedExpression(node)) return isLiteralMembership(node.expression);
    if (ts.isBinaryExpression(node)) {
        const op = node.operatorToken.kind;
        if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
            return isLiteralMembership(node.left) && isLiteralMembership(node.right);
        }
        if (op === ts.SyntaxKind.InKeyword || op === ts.SyntaxKind.InstanceOfKeyword) {
            return ts.isStringLiteralLike(node.left);
        }
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
        return isLiteralMembership(node.operand);
    }
    return false;
}

function callName(expr: ts.Expression): string {
    if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
    if (ts.isIdentifier(expr)) return expr.text;
    return "";
}

function inspectFile(file: string): CodeLintFinding[] {
    const text = readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const findings: CodeLintFinding[] = [];

    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
            const name = callName(node.expression);
            if (name === "waitForTimeout" || name === "sleep") {
                findings.push({
                    file,
                    line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
                    rule: "forbidden-sleep",
                    function: "",
                    message: `${name}(): use an explicit condition/polling wait instead of a fixed delay`,
                });
            }
            if (
                name === "check" &&
                node.arguments.length >= 2 &&
                ts.isStringLiteralLike(node.arguments[0]) &&
                (ts.isArrowFunction(node.arguments[1]) || ts.isFunctionExpression(node.arguments[1]))
            ) {
                const key = node.arguments[0].text;
                const fn = node.arguments[1] as ts.ArrowFunction | ts.FunctionExpression;
                const assertions: ts.Expression[] = [];
                const inspectBody = (child: ts.Node) => {
                    if (child !== fn.body && ts.isFunctionLike(child)) return;
                    if (ts.isCallExpression(child)) {
                        const callee = callName(child.expression);
                        if (callee === "ok" || callee === "assert") {
                            const test = child.arguments[0];
                            if (test && isLiteralMembership(test)) assertions.push(test);
                            else if (callee === "ok") assertions.push(child.arguments[0] ?? child);
                        }
                    }
                    ts.forEachChild(child, inspectBody);
                };
                inspectBody(fn.body);
                const rawAsserts: ts.CallExpression[] = [];
                const collectAsserts = (child: ts.Node) => {
                    if (child !== fn.body && ts.isFunctionLike(child)) return;
                    if (ts.isCallExpression(child)) {
                        const callee = callName(child.expression);
                        if (callee === "ok" || callee === "assert") rawAsserts.push(child);
                    }
                    ts.forEachChild(child, collectAsserts);
                };
                collectAsserts(fn.body);
                if (
                    rawAsserts.length > 0 &&
                    assertions.length === rawAsserts.length &&
                    rawAsserts.every((call) => {
                        const test = call.arguments[0];
                        return test !== undefined && isLiteralMembership(test);
                    })
                ) {
                    findings.push({
                        file,
                        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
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

export function analyzeCode(config: ProjectConfig): CodeLintFinding[] {
    const pagesDir = config.paths.pagesDir;
    if (!existsSync(pagesDir)) return [];
    const findings: CodeLintFinding[] = [];
    for (const file of walkFiles(pagesDir, ".ts")) {
        findings.push(...inspectFile(file));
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
