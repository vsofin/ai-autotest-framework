// Ready-made source adapters for pure-TypeScript projects (`core/ts-app.ts`).
//
// Lets you attach the core to Next.js / React / Vue / Svelte / Node projects
// without regex over Rust files: parsing uses the TypeScript Compiler API.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";

import { walkFiles } from "./page-ast.js";
import { REQUIREMENT_CODE } from "./requirements.js";
import { compareCodePoints } from "./text.js";
import type { CodeReqRef } from "./types.js";

/// Normalize a route to compare the "Screen" column with the model and the router.
export function normalizeRoute(raw: string): string {
    const clean = String(raw ?? "")
        .trim()
        .replace(/^`|`$/g, "")
        .split(/[?#]/, 1)[0];
    if (!clean || !clean.startsWith("/")) return clean;
    const normalized = clean
        .replace(/<[^>]+>/g, ":param")
        .replace(/\[\.\.\.[^\]]+\]/g, ":param")
        .replace(/\[[^\]]+\]/g, ":param")
        .replace(/\{[^}]+\}/g, ":param")
        .replace(/:[a-zA-Z0-9_]+/g, ":param")
        .replace(/\/\d+(?=\/|$)/g, "/:param")
        .replace(/\/+$/, "");
    return normalized || "/";
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
    let current = expr;
    while (
        ts.isAsExpression(current) ||
        ts.isSatisfiesExpression(current) ||
        ts.isParenthesizedExpression(current)
    ) {
        current = current.expression;
    }
    return current;
}

/// Collect `const NAME = { KEY: "value" }` maps declared in the source file.
function collectFileConstValues(sf: ts.SourceFile): Map<string, string> {
    const values = new Map<string, string>();
    const visit = (node: ts.Node) => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
            const initializer = unwrapExpression(node.initializer);
            if (ts.isObjectLiteralExpression(initializer)) {
                for (const property of initializer.properties) {
                    if (!ts.isPropertyAssignment(property)) continue;
                    const propertyName = property.name;
                    const key =
                        ts.isIdentifier(propertyName) ||
                        ts.isStringLiteral(propertyName) ||
                        ts.isNumericLiteral(propertyName)
                            ? propertyName.text
                            : null;
                    if (!key) continue;
                    const value = unwrapExpression(property.initializer);
                    if (ts.isStringLiteralLike(value)) values.set(`${node.name.text}.${key}`, value.text);
                }
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return values;
}
/// Extract every `data-testid` from TS/TSX/JS/JSX files via the TypeScript AST.
///
/// Supports:
///   - `<button data-testid="submit-btn" />`
///   - `<button data-testid={"submit-btn"} />`
///   - `<button data-testid={TEST_IDS.SUBMIT} />` (when `constValues` is passed, or
///     the map is declared in the same file as `const NAME = { KEY: "value" }`).
export function extractTsTestIds(
    srcDirs: readonly string[],
    root: string,
    { constValues = new Map<string, string>() }: { constValues?: Map<string, string> } = {},
): Map<string, string[]> {
    const map = new Map<string, string[]>();
    const record = (id: string, rel: string) => {
        if (!/^[A-Za-z0-9_.:-]+$/.test(id)) return;
        const list = map.get(id) ?? [];
        if (!list.includes(rel)) list.push(rel);
        map.set(id, list);
    };

    for (const dir of srcDirs) {
        for (const file of walkFiles(dir, [".tsx", ".jsx", ".ts", ".js"])) {
            if (file.endsWith(".test.ts") || file.endsWith(".spec.ts") || file.endsWith(".d.ts")) continue;
            const text = readFileSync(file, "utf8");
            const rel = relative(root, file).split(sep).join("/");
            const kind = file.endsWith(".tsx")
                ? ts.ScriptKind.TSX
                : file.endsWith(".jsx")
                  ? ts.ScriptKind.JSX
                  : ts.ScriptKind.TS;
            const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
            const fileConstValues = collectFileConstValues(sf);

            const visit = (node: ts.Node) => {
                if (ts.isJsxAttribute(node) && node.name.getText(sf) === "data-testid" && node.initializer) {
                    if (ts.isStringLiteral(node.initializer)) {
                        record(node.initializer.text, rel);
                    } else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
                        const expr = node.initializer.expression;
                        if (ts.isStringLiteralLike(expr)) {
                            record(expr.text, rel);
                        } else if (ts.isPropertyAccessExpression(expr)) {
                            const key = expr.getText(sf);
                            const resolved =
                                fileConstValues.get(key) ??
                                constValues.get(key) ??
                                fileConstValues.get(expr.name.text) ??
                                constValues.get(expr.name.text);
                            if (resolved) record(resolved, rel);
                        }
                    }
                }
                ts.forEachChild(node, visit);
            };
            visit(sf);
        }
    }
    return map;
}

/// Scan TypeScript unit/integration tests (`*.test.ts`, `*.spec.ts`) for
/// requirement references:
///   - a comment `// req: CODE-1, CODE-2` or `/* @req CODE-1 */`
///   - a requirement code right in the test name `test("CODE-1: ...")` / `it("CODE-1: ...")`.
export function scanTsUnitRequirementRefs(testDirs: readonly string[], root: string): Map<string, CodeReqRef[]> {
    const refs = new Map<string, CodeReqRef[]>();
    // `// req: CODE-1, CODE-2` and `/* @req CODE-1 */` without a colon.
    const commentRx = /(?:\/\/\/?|\/\*+)\s*(?:@?req\s*:\s*|@req\s+)([^\r\n*]+)/i;
    const testCallRx = /\b(?:test|it)\(\s*["'`]([^"'`]+)["'`]/;

    const add = (code: string, ref: CodeReqRef) => {
        const list = refs.get(code) ?? [];
        list.push(ref);
        refs.set(code, list);
    };

    for (const dir of testDirs) {
        for (const file of walkFiles(dir, [".test.ts", ".spec.ts", ".test.tsx", ".spec.tsx"])) {
            const lines = readFileSync(file, "utf8").split(/\r?\n/);
            const rel = relative(root, file).split(sep).join("/");
            for (let i = 0; i < lines.length; i += 1) {
                const line = lines[i];
                const comment = commentRx.exec(line);
                if (comment) {
                    const codes = comment[1]
                        .split(/[,\s]+/)
                        .map((s) => s.trim())
                        .filter((s) => REQUIREMENT_CODE.test(s));
                    if (codes.length) {
                        let fnName: string | null = null;
                        for (let j = i + 1; j < Math.min(lines.length, i + 6); j += 1) {
                            const m = testCallRx.exec(lines[j]);
                            if (m) {
                                fnName = m[1];
                                break;
                            }
                        }
                        for (const code of codes) add(code, { file: rel, line: i + 1, fnName });
                        continue;
                    }
                }
                const call = testCallRx.exec(line);
                if (call) {
                    for (const m of call[1].matchAll(/\b([A-Z][A-Z0-9]*-[A-Z][A-Z0-9_]*-\d{2,})\b/g)) {
                        if (REQUIREMENT_CODE.test(m[1])) {
                            add(m[1], { file: rel, line: i + 1, fnName: call[1] });
                        }
                    }
                }
            }
        }
    }
    return refs;
}

/// Extract routes from a file router (Next.js App Router `page.tsx`,
/// SvelteKit `+page.svelte`, Nuxt `pages/*.vue`).
export function extractFileRouterRoutes(routesDir: string): string[] {
    if (!existsSync(routesDir)) return [];
    const routes = new Set<string>();
    const walk = (dir: string, segments: string[]) => {
        for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
            compareCodePoints(a.name, b.name),
        )) {
            if (entry.name.startsWith("_") || entry.name.startsWith(".")) continue;
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                // Route groups `(auth)` in Next.js are not part of the URL.
                const nextSegments = /^\([^)]+\)$/.test(entry.name) ? segments : [...segments, entry.name];
                walk(full, nextSegments);
                continue;
            }
            if (/^(?:page|\+page)\.(?:tsx|ts|jsx|js|svelte|vue)$/.test(entry.name)) {
                const raw = `/${segments.join("/")}`;
                routes.add(normalizeRoute(raw));
            }
        }
    };
    walk(routesDir, []);
    return [...routes].sort();
}