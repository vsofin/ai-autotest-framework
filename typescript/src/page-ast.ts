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

function decoratorIsAssertion(decorator: ts.Decorator): boolean {
    const expr = ts.isCallExpression(decorator.expression) ? decorator.expression.expression : decorator.expression;
    if (ts.isIdentifier(expr)) return expr.text === "assertion";
    if (ts.isPropertyAccessExpression(expr)) return expr.name.text === "assertion";
    return false;
}

function nodeDecorators(node: ts.Node): readonly ts.Decorator[] {
    if (typeof ts.canHaveDecorators === "function" && ts.canHaveDecorators(node)) {
        return ts.getDecorators(node) ?? [];
    }
    return ((node as unknown as { decorators?: readonly ts.Decorator[] }).decorators ?? []);
}

function wrappedInAssertion(expr: ts.Expression | undefined): boolean {
    if (!expr) return false;
    if (ts.isCallExpression(expr)) {
        const callee = expr.expression;
        if (ts.isIdentifier(callee)) return callee.text === "assertion";
        if (ts.isPropertyAccessExpression(callee)) return callee.name.text === "assertion";
    }
    return false;
}

/// Names of functions/methods marked with `@assertion` or `assertion(fn)`.
function aliasTarget(expr: ts.Expression | undefined, known: ReadonlySet<string>): boolean {
    if (!expr) return false;
    if (ts.isCallExpression(expr)) return wrappedInAssertion(expr);
    if (ts.isIdentifier(expr)) return known.has(expr.text) || expr.text === "assertion";
    return false;
}

function collectAliases(sf: ts.SourceFile, known: ReadonlySet<string>): Set<string> {
    const result = new Set<string>();
    let changed = true;
    while (changed) {
        changed = false;
        const current = new Set([...known, ...result]);
        for (const statement of sf.statements) {
            if (!ts.isVariableStatement(statement)) continue;
            for (const declaration of statement.declarationList.declarations) {
                if (!ts.isIdentifier(declaration.name) || !aliasTarget(declaration.initializer, current)) continue;
                if (!result.has(declaration.name.text)) {
                    result.add(declaration.name.text);
                    changed = true;
                }
            }
        }
    }
    return result;
}

export function extractAssertionHelpers(sourceText: string, known?: ReadonlySet<string>): Set<string> {
    const sf = ts.createSourceFile("helper.ts", sourceText, ts.ScriptTarget.Latest, true);
    const result = new Set<string>();
    const visit = (node: ts.Node) => {
        if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isFunctionExpression(node)) && node.name && ts.isIdentifier(node.name)) {
            if (nodeDecorators(node).some(decoratorIsAssertion)) result.add(node.name.text);
        }
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && wrappedInAssertion(node.initializer)) {
            result.add(node.name.text);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    for (const alias of collectAliases(sf, new Set([...(known ?? []), ...result]))) result.add(alias);
    return result;
}

export function loadAssertionHelpers(dirs: readonly string[] | undefined): Set<string> {
    const result = new Set<string>();
    const sources: string[] = [];
    for (const dir of dirs ?? []) {
        for (const file of walkFiles(dir, [".ts", ".tsx"])) {
            try {
                const text = readFileSync(file, "utf8");
                sources.push(text);
                for (const name of extractAssertionHelpers(text)) result.add(name);
            } catch {
                // unreadable helper files are reported by code-lint
            }
        }
    }
    let changed = true;
    while (changed) {
        changed = false;
        for (const text of sources) {
            for (const name of extractAssertionHelpers(text, result)) {
                if (result.has(name)) continue;
                result.add(name);
                changed = true;
            }
        }
    }
    return result;
}

function unwrapLiteralExpression(expr: ts.Expression): ts.Expression {
    let current = expr;
    while (
        ts.isParenthesizedExpression(current) ||
        ts.isAsExpression(current) ||
        ts.isSatisfiesExpression(current)
    ) {
        current = current.expression;
    }
    return current;
}

function manifestStringKeys(expr: ts.Expression | undefined): string[] {
    if (!expr) return [];
    const value = unwrapLiteralExpression(expr);
    if (ts.isArrayLiteralExpression(value)) {
        return value.elements.filter((item) => ts.isStringLiteralLike(item)).map((item) => (item as ts.StringLiteralLike).text);
    }
    if (ts.isObjectLiteralExpression(value)) {
        return value.properties
            .map((prop) => prop.name)
            .filter((name): name is ts.PropertyName => name !== undefined)
            .filter((name) => ts.isStringLiteralLike(name) || ts.isIdentifier(name))
            .map((name) => name.text);
    }
    return [];
}

function extractManifestKeys(sf: ts.SourceFile): { action: Set<string>; check: Set<string> } {
    const result = { action: new Set<string>(), check: new Set<string>() };
    const record = (name: string, value: ts.Expression | undefined) => {
        if (name === "PAGE_ACTIONS") {
            for (const key of manifestStringKeys(value)) result.action.add(key);
        } else if (name === "PAGE_CHECKS") {
            for (const key of manifestStringKeys(value)) result.check.add(key);
        }
    };
    for (const stmt of sf.statements) {
        if (ts.isVariableStatement(stmt)) {
            for (const decl of stmt.declarationList.declarations) {
                if (ts.isIdentifier(decl.name)) record(decl.name.text, decl.initializer);
            }
        } else if (
            ts.isExpressionStatement(stmt) &&
            ts.isBinaryExpression(stmt.expression) &&
            stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isIdentifier(stmt.expression.left)
        ) {
            record(stmt.expression.left.text, stmt.expression.right);
        }
    }
    return result;
}

interface AssertionMarkerComment {
    startLine: number;
    endLine: number;
    fullLine: boolean;
}

function assertionMarkerComments(sourceFile: ts.SourceFile): AssertionMarkerComment[] {
    const text = sourceFile.text;
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
    const markers: AssertionMarkerComment[] = [];
    for (;;) {
        const token = scanner.scan();
        if (token === ts.SyntaxKind.EndOfFileToken) break;
        if (token !== ts.SyntaxKind.SingleLineCommentTrivia && token !== ts.SyntaxKind.MultiLineCommentTrivia) continue;
        const start = scanner.getTokenPos();
        const end = scanner.getTextPos();
        const commentText = text.slice(start, end);
        if (!/\batf:\s*assertion\b/i.test(commentText)) continue;
        const startLine = sourceFile.getLineAndCharacterOfPosition(start).line;
        const endLine = sourceFile.getLineAndCharacterOfPosition(Math.max(start, end - 1)).line;
        const lineStart = sourceFile.getPositionOfLineAndCharacter(startLine, 0);
        const fullLine = text.slice(lineStart, start).trim() === "";
        markers.push({ startLine, endLine, fullLine });
    }
    return markers;
}

function inspectBody(
    node: ts.Node,
    assertionHelpers: ReadonlySet<string> = new Set(),
    sourceFile?: ts.SourceFile,
): {
    directAssertions: number;
    calledIdentifiers: Set<string>;
    testIds: Set<string>;
} {
    let directAssertions = 0;
    const calledIdentifiers = new Set<string>();
    const testIds = new Set<string>();
    const markerComments = sourceFile ? assertionMarkerComments(sourceFile) : [];
    const assertionAllowed = (n: ts.Node): boolean => {
        if (!sourceFile) return false;
        const startLine = sourceFile.getLineAndCharacterOfPosition(n.getStart(sourceFile)).line;
        const endLine = sourceFile.getLineAndCharacterOfPosition(n.getEnd()).line;
        for (const marker of markerComments) {
            if (marker.startLine <= endLine && marker.endLine >= startLine) return true;
            if (marker.fullLine && marker.endLine === startLine - 1) return true;
        }
        return false;
    };

    const visit = (n: ts.Node) => {
        if (n !== node && ts.isFunctionLike(n)) return;
        if (ts.isCallExpression(n)) {
            if (assertionAllowed(n)) directAssertions += 1;
            const chain = unwrapExpectChain(n.expression);
            if (chain) {
                if (!isTrivialExpect(chain)) directAssertions += 1;
                for (const arg of chain.expectCall.arguments) visit(arg);
                for (const arg of n.arguments) visit(arg);
                return;
            }
            const calleeName = ts.isIdentifier(n.expression)
                ? n.expression.text
                : ts.isPropertyAccessExpression(n.expression)
                  ? n.expression.name.text
                  : "";
            if (calleeName && assertionHelpers.has(calleeName)) {
                directAssertions += 1;
            } else if (isKnownAssertionCallee(n.expression)) {
                directAssertions += 1;
            } else if (ts.isIdentifier(n.expression) && calleeName !== "expect") {
                // Only plain calls resolve against same-file helpers: a method
                // name (`page.isVisible()`) must not match a helper of that name.
                calledIdentifiers.add(calleeName);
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
export function analyzePageObject(
    sourceText: string,
    options: { assertionHelpers?: ReadonlySet<string> } = {},
): PageAnalysis {
    const sf = ts.createSourceFile("page.ts", sourceText, ts.ScriptTarget.Latest, true);
    const assertionHelpers = new Set<string>([
        ...(options.assertionHelpers ?? []),
        ...extractAssertionHelpers(sourceText),
    ]);
    const helpers = new Map<string, { directAssertions: number; calledIdentifiers: Set<string> }>();
    const testIds = new Set<string>();

    for (const stmt of sf.statements) {
        if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body) {
            const info = inspectBody(stmt.body, assertionHelpers, sf);
            helpers.set(stmt.name.text, info);
            for (const id of info.testIds) testIds.add(id);
        } else if (ts.isVariableStatement(stmt)) {
            for (const decl of stmt.declarationList.declarations) {
                if (
                    ts.isIdentifier(decl.name) &&
                    decl.initializer &&
                    (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
                ) {
                    const info = inspectBody(decl.initializer.body, assertionHelpers, sf);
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

        const inspected = inspectBody(fn, assertionHelpers, sf);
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

    const manifest = extractManifestKeys(sf);
    for (const key of manifest.action) {
        if (!actions.has(key)) {
            actions.set(key, {
                status: "implemented",
                assertions: 1,
                body: "PAGE_ACTIONS",
                acceptsData: true,
                requiresData: false,
            });
        }
    }
    for (const key of manifest.check) {
        if (!checks.has(key)) {
            checks.set(key, {
                status: "implemented",
                assertions: 1,
                body: "PAGE_CHECKS",
                acceptsData: true,
                requiresData: false,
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

/// Return Page Object keys registered more than once: `action:key` / `check:key`.
export function duplicatePageKeys(sourceText: string): string[] {
    const sf = ts.createSourceFile("page.ts", sourceText, ts.ScriptTarget.Latest, true);
    const counts = new Map<string, number>();
    const record = (kind: string, key: string) => {
        const id = `${kind}:${key}`;
        counts.set(id, (counts.get(id) ?? 0) + 1);
    };
    for (const stmt of sf.statements) {
        if (ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression)) {
            const call = stmt.expression;
            if (
                ts.isIdentifier(call.expression) &&
                (call.expression.text === "action" || call.expression.text === "check") &&
                call.arguments.length >= 1 &&
                ts.isStringLiteralLike(call.arguments[0])
            ) {
                record(call.expression.text, call.arguments[0].text);
            }
        } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && ts.canHaveDecorators(stmt)) {
            const visit = (node: ts.Node) => {
                if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && ts.canHaveDecorators(node)) {
                    for (const dec of ts.getDecorators(node) ?? []) {
                        const expr = ts.isCallExpression(dec.expression) ? dec.expression.expression : dec.expression;
                        const kind = ts.isIdentifier(expr)
                            ? expr.text
                            : ts.isPropertyAccessExpression(expr)
                              ? expr.name.text
                              : "";
                        if ((kind === "action" || kind === "check") && ts.isCallExpression(dec.expression)) {
                            const arg = dec.expression.arguments[0];
                            if (arg && ts.isStringLiteralLike(arg)) record(kind, arg.text);
                        }
                    }
                }
                ts.forEachChild(node, visit);
            };
            visit(stmt);
        }
    }
    return [...counts.entries()].filter(([, count]) => count > 1).map(([id]) => id).sort();
}

/// Resolve the Page Object module id for a table (`pageObject` shares one module).
export function pageObjectId(
    tableId: string,
    tablesById: ReadonlyMap<string, { pageObject?: string | null }> = new Map(),
): string {
    let current = tableId;
    const seen = new Set<string>();
    while (tablesById.has(current) && !seen.has(current)) {
        seen.add(current);
        const target = tablesById.get(current)?.pageObject;
        if (!target || target === current) return current;
        current = target;
    }
    return current;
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
