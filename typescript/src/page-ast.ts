// Page Object analysis via the TypeScript AST (portable core).
//
// Distinguishes stubs (`throw new NotImplemented`), weak `check()` calls without
// real assertions (including formal `toBeTruthy`/`toBeDefined`/
// `.not.toBeNull()`/`expect(true).toBe(true)`) and full checks.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

import { compareCodePoints } from "./text.js";

export interface PageEntryInfo {
    status: "implemented" | "weak" | "stub";
    assertions: number;
    body: string;
    acceptsData?: boolean;
    requiresData?: boolean;
}

export interface PageAnalysis {
    actions: Map<string, PageEntryInfo>;
    checks: Map<string, PageEntryInfo>;
    testIds: Set<string>;
}

/// Trivial matchers: on their own they do not prove behavior.
const TRIVIAL_MATCHERS = new Set(["toBeTruthy", "toBeDefined"]);
const TRIVIAL_NEGATED_MATCHERS = new Set(["toBeNull", "toBeUndefined", "toBeFalsy"]);
const EQUALITY_MATCHERS = new Set(["toBe", "toEqual", "toStrictEqual"]);

/// `lib/page.ts` helpers that take `data-testid` as the second argument `(page, "id", ...)`.
const PAGE_TESTID_HELPERS = new Set(["testId", "clickTestId", "expectText", "expectCount", "expectVisible"]);

function isLiteralExpression(node: ts.Expression): boolean {
    if (
        ts.isStringLiteralLike(node) ||
        ts.isNumericLiteral(node) ||
        node.kind === ts.SyntaxKind.TrueKeyword ||
        node.kind === ts.SyntaxKind.FalseKeyword ||
        node.kind === ts.SyntaxKind.NullKeyword
    ) {
        return true;
    }
    return ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand);
}

/// Parse an `expect(...)[.not|.resolves|.rejects].<matcher>(...)` chain.
function unwrapExpectChain(expr: ts.Expression): {
    expectCall: ts.CallExpression;
    matcher: string;
    negated: boolean;
} | null {
    if (!ts.isPropertyAccessExpression(expr)) return null;
    const matcher = expr.name.text;
    let cur: ts.Expression = expr.expression;
    let negated = false;
    while (ts.isPropertyAccessExpression(cur)) {
        if (cur.name.text === "not") negated = !negated;
        cur = cur.expression;
    }
    if (!ts.isCallExpression(cur)) return null;
    const callee = cur.expression;
    const isExpectRoot =
        (ts.isIdentifier(callee) && callee.text === "expect") ||
        (ts.isPropertyAccessExpression(callee) &&
            ts.isIdentifier(callee.expression) &&
            callee.expression.text === "expect");
    if (!isExpectRoot) return null;
    return { expectCall: cur, matcher, negated };
}

function isTrivialExpect(chain: { expectCall: ts.CallExpression; matcher: string; negated: boolean }): boolean {
    if (TRIVIAL_MATCHERS.has(chain.matcher)) return true;
    if (chain.negated && TRIVIAL_NEGATED_MATCHERS.has(chain.matcher)) return true;
    if (
        EQUALITY_MATCHERS.has(chain.matcher) &&
        chain.expectCall.arguments.length > 0 &&
        isLiteralExpression(chain.expectCall.arguments[0])
    ) {
        return true;
    }
    return false;
}

/// Real assertion entry points: node `assert` and the `expect*` helpers of the
/// runtime. Other `expect*`/`assert*` names are ordinary module helpers resolved
/// by their bodies.
const KNOWN_ASSERTION_HELPERS = new Set(["expectText", "expectCount", "expectVisible", "graphExpectPage"]);

function isKnownAssertionCallee(expr: ts.Expression): boolean {
    if (ts.isIdentifier(expr)) {
        return expr.text === "assert" || KNOWN_ASSERTION_HELPERS.has(expr.text);
    }
    if (ts.isPropertyAccessExpression(expr)) {
        if (ts.isIdentifier(expr.expression) && expr.expression.text === "assert") return true;
        return isKnownAssertionCallee(expr.expression);
    }
    return false;
}

function containsNotImplemented(node: ts.Node): boolean {
    let found = false;
    const visit = (n: ts.Node) => {
        if (found) return;
        if (ts.isThrowStatement(n) && n.expression && ts.isNewExpression(n.expression)) {
            const name = ts.isIdentifier(n.expression.expression) ? n.expression.expression.text : "";
            if (name === "NotImplemented") {
                found = true;
                return;
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(node);
    return found;
}

function inspectBody(node: ts.Node): {
    directAssertions: number;
    calledIdentifiers: Set<string>;
    testIds: Set<string>;
} {
    let directAssertions = 0;
    const calledIdentifiers = new Set<string>();
    const testIds = new Set<string>();

    const visit = (n: ts.Node) => {
        if (n !== node && ts.isFunctionLike(n)) return;
        if (ts.isCallExpression(n)) {
            const chain = unwrapExpectChain(n.expression);
            if (chain) {
                if (!isTrivialExpect(chain)) directAssertions += 1;
                for (const arg of chain.expectCall.arguments) visit(arg);
                for (const arg of n.arguments) visit(arg);
                return;
            }
            if (isKnownAssertionCallee(n.expression)) {
                directAssertions += 1;
            } else if (ts.isIdentifier(n.expression) && n.expression.text !== "expect") {
                calledIdentifiers.add(n.expression.text);
            }
            if (
                ts.isIdentifier(n.expression) &&
                PAGE_TESTID_HELPERS.has(n.expression.text) &&
                n.arguments.length >= 2 &&
                ts.isStringLiteralLike(n.arguments[1])
            ) {
                testIds.add(n.arguments[1].text);
            } else if (
                ts.isPropertyAccessExpression(n.expression) &&
                n.expression.name.text === "getByTestId" &&
                n.arguments.length > 0 &&
                ts.isStringLiteralLike(n.arguments[0])
            ) {
                testIds.add(n.arguments[0].text);
            }
        }
        if (ts.isStringLiteralLike(n)) {
            for (const match of n.text.matchAll(/data-testid=["']?([A-Za-z0-9_.:-]+)["']?/g)) {
                testIds.add(match[1]);
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(node);
    return { directAssertions, calledIdentifiers, testIds };
}

function functionContract(fn: ts.Node): { acceptsData: boolean; requiresData: boolean } {
    const parameters = (fn as ts.FunctionLikeDeclaration).parameters;
    if (!parameters) return { acceptsData: false, requiresData: false };
    if (parameters.length === 1 && parameters[0].dotDotDotToken) return { acceptsData: true, requiresData: false };
    if (parameters.length < 2) return { acceptsData: false, requiresData: false };
    const second = parameters[1];
    const required = !second.questionToken && !second.initializer && !second.dotDotDotToken;
    return { acceptsData: true, requiresData: required };
}

/// AST analysis of a single Page Object file: separates stubs, weak `check` calls
/// without a real `expect`, and full functions.
export function analyzePageObject(sourceText: string): PageAnalysis {
    const sf = ts.createSourceFile("page.ts", sourceText, ts.ScriptTarget.Latest, true);
    const helpers = new Map<string, { directAssertions: number; calledIdentifiers: Set<string> }>();
    const testIds = new Set<string>();

    for (const stmt of sf.statements) {
        if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body) {
            const info = inspectBody(stmt.body);
            helpers.set(stmt.name.text, info);
            for (const id of info.testIds) testIds.add(id);
        } else if (ts.isVariableStatement(stmt)) {
            for (const decl of stmt.declarationList.declarations) {
                if (
                    ts.isIdentifier(decl.name) &&
                    decl.initializer &&
                    (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
                ) {
                    const info = inspectBody(decl.initializer.body);
                    helpers.set(decl.name.text, info);
                    for (const id of info.testIds) testIds.add(id);
                }
            }
        }
    }

    const helperAssertions = (name: string, visited = new Set<string>()): number => {
        if (visited.has(name)) return 0;
        visited.add(name);
        const info = helpers.get(name);
        if (!info) return 0;
        let total = info.directAssertions;
        for (const callee of info.calledIdentifiers) {
            total += helperAssertions(callee, visited);
        }
        return total;
    };

    const actions = new Map<string, PageEntryInfo>();
    const checks = new Map<string, PageEntryInfo>();

    for (const stmt of sf.statements) {
        if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) continue;
        const call = stmt.expression;
        if (!ts.isIdentifier(call.expression)) continue;
        const kind = call.expression.text;
        if (kind !== "action" && kind !== "check") continue;
        if (call.arguments.length < 2 || !ts.isStringLiteralLike(call.arguments[0])) continue;

        const key = call.arguments[0].text;
        const fn = call.arguments[1];
        const body = sourceText.slice(stmt.getStart(sf), stmt.getEnd());

        const contract = functionContract(fn);
        if (containsNotImplemented(fn)) {
            const info: PageEntryInfo = { status: "stub", assertions: 0, body, ...contract };
            (kind === "action" ? actions : checks).set(key, info);
            continue;
        }

        const inspected = inspectBody(fn);
        for (const id of inspected.testIds) testIds.add(id);
        let assertions = inspected.directAssertions;
        for (const callee of inspected.calledIdentifiers) {
            assertions += helperAssertions(callee);
        }

        if (kind === "action") {
            actions.set(key, { status: "implemented", assertions, body, ...contract });
        } else {
            checks.set(key, {
                status: assertions > 0 ? "implemented" : "weak",
                assertions,
                body,
                ...contract,
            });
        }
    }

    return { actions, checks, testIds };
}

/// Recursively collect files with the given extension(s).
export function walkFiles(dir: string, exts: string | readonly string[], out: string[] = []): string[] {
    if (!existsSync(dir)) return out;
    const suffixes = typeof exts === "string" ? [exts] : exts;
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareCodePoints(a.name, b.name));
    for (const entry of entries) {
        if (entry.name === "target" || entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            walkFiles(full, suffixes, out);
        } else if (suffixes.some((ext) => entry.name.endsWith(ext))) {
            out.push(full);
        }
    }
    return out;
}

/// Extract every `data-testid` used in the test layer (`pages/` and `lib/`).
export function extractUsedTestIds(dirs: readonly string[]): Set<string> {
    const used = new Set<string>();
    for (const dir of dirs) {
        for (const file of walkFiles(dir, [".ts", ".tsx", ".js", ".jsx", ".vue", ".html"])) {
            const text = readFileSync(file, "utf8");
            for (const match of text.matchAll(/getByTestId\(\s*["'`]([A-Za-z0-9_.:-]+)["'`]\s*\)/g)) {
                used.add(match[1]);
            }
            for (const match of text.matchAll(
                /\b(?:testId|clickTestId|expectText|expectCount|expectVisible)\(\s*[^,\n]+,\s*["'`]([A-Za-z0-9_.:-]+)["'`]/g,
            )) {
                used.add(match[1]);
            }
            for (const match of text.matchAll(/data-testid=["']?([A-Za-z0-9_.:-]+)["']?/g)) {
                used.add(match[1]);
            }
        }
    }
    return used;
}

/// Read the Page Object table text together with the `pages/<tableId>/*.ts` sections.
export function readPageModuleText(pagesDir: string, tableId: string): string {
    const parts: string[] = [];
    for (const extension of [".ts", ".tsx"]) {
        const mainFile = join(pagesDir, `${tableId}${extension}`);
        if (existsSync(mainFile)) {
            parts.push(readFileSync(mainFile, "utf8"));
            break;
        }
    }
    const sectionDir = join(pagesDir, tableId);
    if (existsSync(sectionDir)) {
        for (const entry of readdirSync(sectionDir, { withFileTypes: true }).sort((a, b) =>
            compareCodePoints(a.name, b.name),
        )) {
            if (entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx"))) {
                parts.push(readFileSync(join(sectionDir, entry.name), "utf8"));
            }
        }
    }
    return parts.join("\n");
}