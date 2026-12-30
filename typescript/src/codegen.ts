// Portable code generator and reconciliation of `specs/*.spec.ts` + `pages/*.ts` (`core/codegen.ts`).
//
// Parameterized by `ProjectConfig`: roles, fixtures and import paths come from
// the project config, without hardcoding any specific project.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import ts from "typescript";

import { keyOf, slug } from "./keys.js";
import { compareCodePoints, sameGeneratedText, sameText } from "./text.js";
import { analyzePageObject, duplicatePageKeys, loadAssertionHelpers, pageObjectId, readPageModuleText } from "./page-ast.js";
import { graphForTable, graphPageId, modelGraphs } from "./graph.js";
import { containsDataCall, isDataCall } from "./text-model.js";
import type {
    ModelCase,
    ModelExecution,
    ModelGraph,
    ModelNode,
    ModelState,
    ModelStep,
    ModelTable,
    ProjectConfig,
    TestModel,
} from "./types.js";

const SPEC_HEADER =
    "// GENERATED from the test model. Do not edit: edit the model\n" +
    "// and run the generator (`generate`).\n";

const PAGE_HEADER = (tableId: string) =>
    `// Page Objects for table ${tableId}.\n` +
    `// The function key is the step text slug (or an explicit #id); the stub message is the step text.\n`;

const isDynamicUrl = (url: string): boolean => /[:<>\[]/.test(url);

const FINGERPRINT_PREFIX = "// atf-generated-sha256: ";

function fingerprint(text: string): string {
    return createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
}

/// Add the content fingerprint of the generated page to its header.
function withFingerprint(body: string): string {
    const lines = body.split("\n");
    let insertAt = 0;
    for (let index = 0; index < lines.length; index += 1) {
        if (!lines[index].startsWith("//")) break;
        insertAt = index + 1;
    }
    lines.splice(insertAt, 0, `${FINGERPRINT_PREFIX}${fingerprint(body)}`);
    return lines.join("\n");
}

function splitFingerprint(text: string): { digest: string | null; body: string } {
    let digest: string | null = null;
    const kept: string[] = [];
    for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
        if (line.startsWith(FINGERPRINT_PREFIX)) {
            digest = line.slice(FINGERPRINT_PREFIX.length).trim();
            continue;
        }
        kept.push(line);
    }
    return { digest, body: kept.join("\n") };
}

/// True when the page still equals what the generator last wrote.
function isUnmodifiedGenerated(text: string): boolean {
    const { digest, body } = splitFingerprint(text);
    return digest !== null && digest === fingerprint(body);
}

function escapeString(value: string): string {
    return JSON.stringify(value);
}

function renderDataExpr(data: unknown): string {
    if (data === null || data === undefined) return "null";
    if (typeof data === "string") return isDataCall(data) ? data.trim() : escapeString(data);
    if (Array.isArray(data)) return `[${data.map((item) => renderDataExpr(item)).join(", ")}]`;
    if (typeof data === "object") {
        return `{${Object.entries(data as Record<string, unknown>)
            .map(([key, value]) => `${escapeString(key)}: ${renderDataExpr(value)}`)
            .join(", ")}}`;
    }
    return JSON.stringify(data);
}

function caseUsesDataGenerator(item: ModelCase): boolean {
    return item.steps.some(
        (s) => containsDataCall(s.data) || s.expects.some((e) => containsDataCall(e.data)),
    );
}

function resolveFixtureForRoles(roles: readonly string[], config: ProjectConfig): string {
    const byReqRole = new Map(config.roles.map((r) => [r.reqRole.toLowerCase(), r.fixture]));
    const bySheet = new Map(config.roles.map((r) => [r.sheet.toLowerCase(), r.fixture]));
    for (const role of roles) {
        const norm = role.trim().toLowerCase();
        const found = byReqRole.get(norm) ?? bySheet.get(norm);
        if (found) return found;
    }
    return config.roles[0]?.fixture ?? "guest";
}

/// Runtime defaults shared with the Python package.
export const RUNTIME_DEFAULTS = {
    stepImport: "ai-autotest-framework/runtime",
    dataImport: "ai-autotest-framework/runtime",
    pageImport: "ai-autotest-framework/runtime",
    baseFixtures: ["page"],
} as const;

export function resolveRuntime(config: ProjectConfig): {
    fixturesImport: string;
    openImport: { from: string; fn: string };
    stepImport: string;
    dataImport: string;
    pageImport: string;
    baseFixtures: string[];
    pagesImport?: string;
} {
    const runtime = (config.runtime ?? {}) as ProjectConfig["runtime"];
    return {
        fixturesImport: runtime.fixturesImport,
        openImport: runtime.openImport,
        stepImport: runtime.stepImport ?? RUNTIME_DEFAULTS.stepImport,
        dataImport: runtime.dataImport ?? RUNTIME_DEFAULTS.dataImport,
        pageImport: runtime.pageImport ?? RUNTIME_DEFAULTS.pageImport,
        baseFixtures: runtime.baseFixtures ?? [...RUNTIME_DEFAULTS.baseFixtures],
        pagesImport: runtime.pagesImport,
    };
}

const FRAMEWORK_RUNTIME = "ai-autotest-framework/runtime";

/// Context keys that `runCase` reserves. A fixture with one of these names is
/// passed under a `base<Name>` alias, so the generated object literal never
/// repeats a property (duplicate keys are a TypeScript error).
const RESERVED_CONTEXT_KEYS = new Set(["actions", "checks", "page", "step"]);

function contextEntry(fixture: string): string {
    if (!RESERVED_CONTEXT_KEYS.has(fixture)) return fixture;
    return `base${fixture.charAt(0).toUpperCase()}${fixture.slice(1)}: ${fixture}`;
}

/// Context entries of the generated `runCase` call, guarded against duplicates.
function contextEntriesFor(fixtures: readonly string[]): string[] {
    const entries = fixtures.map(contextEntry);
    const keys = [
        "actions",
        "checks",
        "page",
        ...entries.map((entry) => entry.split(":")[0].trim()),
        "step",
    ];
    const seen = new Set<string>();
    for (const key of keys) {
        if (seen.has(key)) {
            throw new Error(
                `atf: the generated spec would repeat the context key "${key}". Rename the fixture in the project configuration.`,
            );
        }
        seen.add(key);
    }
    return entries;
}

function runtimeInjection(config: ProjectConfig): {
    imports: string[];
    fixtures: string[];
    entries: string[];
} {
    const runtime = config.runtime;
    const imports: string[] = [];
    const fixtures: string[] = [];
    const entries: string[] = [];
    if (runtime.buildFixture) {
        fixtures.push(runtime.buildFixture);
        entries.push(`build: ${runtime.buildFixture}`);
    }
    if (runtime.apiFixture) {
        fixtures.push(runtime.apiFixture);
        entries.push(`api: ${runtime.apiFixture}`);
    }
    const assertions = runtime.assertions ?? {};
    if (assertions.softAssert) {
        imports.push(
            `import { ${assertions.softAssert.fn} as _atfSoftAssert } from ${escapeString(assertions.softAssert.from)};`,
        );
        entries.push("softAssert: _atfSoftAssert");
    }
    if (assertions.knownBug) {
        imports.push(
            `import { ${assertions.knownBug.fn} as _atfKnownBug } from ${escapeString(assertions.knownBug.from)};`,
        );
        entries.push("knownBug: _atfKnownBug");
    }
    return { imports, fixtures: [...new Set(fixtures)], entries };
}

function appendContextEntries(entries: string[], extras: readonly string[]): string[] {
    const keys = new Set(entries.map((entry) => entry.split(":")[0].trim()));
    for (const entry of extras) {
        const key = entry.split(":")[0].trim();
        if (keys.has(key)) {
            throw new Error(`atf: the generated spec would repeat the context key "${key}". Rename the fixture in the project configuration.`);
        }
        keys.add(key);
        entries.push(entry);
    }
    return entries;
}

/// Module specifier of the Page Object module of a table: the configured
/// `runtime.pagesImport` prefix, otherwise the path of `pagesDir` relative to
/// `specsDir`.
function pagesImportSpecifier(config: ProjectConfig, tableId: string): string {
    const prefix = (config.runtime as { pagesImport?: string } | undefined)?.pagesImport;
    if (typeof prefix === "string" && prefix.trim()) {
        return `${prefix.trim().replace(/\.+$/, "")}.${tableId}`;
    }
    const specsDir = config.paths?.specsDir;
    const pagesDir = config.paths?.pagesDir;
    if (typeof specsDir === "string" && typeof pagesDir === "string" && specsDir && pagesDir) {
        const rel = relative(specsDir, pagesDir).split(sep).join("/");
        const normalized = rel.startsWith(".") ? rel : `./${rel}`;
        return `${normalized}/${tableId}`;
    }
    return `../pages/${tableId}`;
}

function tablePageId(
    table: ModelTable,
    tablesById?: ReadonlyMap<string, ModelTable>,
): string {
    if (tablesById && tablesById.has(table.id)) return pageObjectId(table.id, tablesById);
    return table.pageObject || table.id;
}

function pageGroups(tables: readonly ModelTable[]): {
    tablesById: Map<string, ModelTable>;
    groups: Map<string, ModelTable[]>;
} {
    const tablesById = new Map(tables.map((table) => [table.id, table]));
    const groups = new Map<string, ModelTable[]>();
    for (const table of tables) {
        const id = pageObjectId(table.id, tablesById);
        const list = groups.get(id) ?? [];
        list.push(table);
        groups.set(id, list);
    }
    return { tablesById, groups };
}

function tagOfMarker(marker: string): string {
    return marker.startsWith("@") ? marker : `@${marker}`;
}

/// Generate the Playwright spec text for one model table.
export function renderSpec(
    table: ModelTable,
    cases: readonly ModelCase[],
    config: ProjectConfig,
    tablesById?: ReadonlyMap<string, ModelTable>,
): string {
    const runtime = resolveRuntime(config);
    const injection = runtimeInjection(config);
    const usesData = cases.some(caseUsesDataGenerator);
    const staticUrlsOf = (states: ModelState[] | undefined) =>
        (states ?? []).map((st) => st.url).filter((u) => Boolean(u) && !isDynamicUrl(u));
    const usesAnyStaticUrls = cases.some((item) => staticUrlsOf(item.states ?? table.states).length > 0);

    const lines: string[] = [SPEC_HEADER];
    if (table.path?.length) {
        lines.push(`// State path: ${table.path.join(" → ")}`);
    }
    lines.push(
        "",
        `import { test } from ${escapeString(runtime.fixturesImport)};`,
        'import * as allure from "allure-js-commons";',
        "",
        `import { actions, checks } from ${escapeString(pagesImportSpecifier(config, tablePageId(table, tablesById)))};`,
        `import { runCase } from ${escapeString(runtime.stepImport)};`,
        `import { enterCase } from "${FRAMEWORK_RUNTIME}";`,
    );
    if (usesAnyStaticUrls) {
        lines.push(
            `import { ${runtime.openImport.fn} } from ${escapeString(runtime.openImport.from)};`,
        );
    }
    for (const importLine of injection.imports) lines.push(importLine);
    if (usesData) {
        lines.push(`import { Data } from ${escapeString(runtime.dataImport)};`);
    }
    lines.push("", `test.describe(${escapeString(table.id)}, () => {`);

    for (const item of [...cases].sort((a, b) => a.num - b.num)) {
        const primary = resolveFixtureForRoles(item.roles.length ? item.roles : table.roles, config);
        const fixtures = [
            ...new Set([
                ...runtime.baseFixtures,
                ...(config.runtime.tableFixtures?.[table.id] ?? []),
                ...(table.fixtures ?? []),
                ...(item.fixtures ?? []),
                ...injection.fixtures,
                primary,
            ]),
        ];
        // A role fixture exposes `page`; a bare Playwright page fixture does not.
        const pageExpr = `${primary}.page ?? ${primary}`;
        const contextEntries = appendContextEntries(contextEntriesFor(fixtures), injection.entries);
        const tags = [
            ...new Set([
                `@${table.id}`,
                ...(config.runtime.tableMarkers?.[table.id] ?? []).map(tagOfMarker),
                ...(table.markers ?? []).map(tagOfMarker),
                ...(item.markers ?? []).map(tagOfMarker),
                ...item.reqs.map((r) => `@${r}`),
                ...item.tags.map((t) => `@${t}`),
            ]),
        ];
        const testName = item.title ? `tc${item.num}: ${item.title}` : `tc${item.num}`;

        lines.push(
            `    test(${escapeString(testName)}, { tag: ${JSON.stringify(tags)} }, async ({ ${fixtures.join(", ")} }) => {`,
        );
        for (const epic of item.epics) lines.push(`        await allure.label("epic", ${escapeString(epic)});`);
        for (const feat of item.features) lines.push(`        await allure.label("feature", ${escapeString(feat)});`);
        for (const req of item.reqs) lines.push(`        await allure.label("story", ${escapeString(req)});`);
        lines.push(`        await allure.label("tc", ${escapeString(item.id)});`);

        lines.push(`        enterCase(${escapeString(item.id)});`);
        lines.push("        const data = {");
        lines.push("            steps: [");
        for (const step of item.steps) {
            const explicitId = step.id && step.id !== slug(step.text) ? step.id : null;
            lines.push("                {");
            lines.push(`                    text: ${escapeString(step.text)},`);
            if (explicitId) lines.push(`                    id: ${escapeString(explicitId)},`);
            lines.push(`                    data: ${renderDataExpr(step.data)},`);
            if (step.save) lines.push(`                    save: ${escapeString(step.save)},`);
            lines.push("                    expects: [");
            for (const exp of step.expects) {
                const expExplicitId = exp.id && exp.id !== slug(exp.text) ? exp.id : null;
                lines.push("                        {");
                lines.push(`                            text: ${escapeString(exp.text)},`);
                if (expExplicitId) lines.push(`                            id: ${escapeString(expExplicitId)},`);
                if (exp.data !== undefined && exp.data !== null) {
                    lines.push(`                            data: ${renderDataExpr(exp.data)},`);
                }
                lines.push("                        },");
            }
            lines.push("                    ],");
            lines.push("                },");
        }
        lines.push("            ],");
        lines.push("        };");

        const staticUrls = staticUrlsOf(item.states ?? table.states);
        if (staticUrls.length) {
            lines.push(`        for (const url of ${JSON.stringify(staticUrls)}) {`);
            lines.push(`            await ${runtime.openImport.fn}(${pageExpr}, url);`);
            lines.push("        }");
        }
        lines.push("        try {");
        lines.push(
            `            await runCase(data, { actions, checks, page: ${pageExpr}, ${contextEntries.join(", ")}, ` +
                "step: (name, body) => allure.step(name, body), " +
                "attach: (name, content, options) => allure.attachment(name, content, options) });",
        );
        lines.push("        } catch (error) {");
        lines.push(
            '            if (error instanceof Error && error.name === "StepSkipped") { test.skip(true, (error as { reason?: string }).reason ?? error.message); return; }',
        );
        lines.push("            throw error;");
        lines.push("        }");
        lines.push("    });", "");
    }

    lines.push("});", "");
    return lines.join("\n");
}


/// Keys of all action(...) and check(...) registrations declared in a Page
/// Object module. Read from the TypeScript AST through the same analyzer the
/// gate uses, so any quote style and indentation is recognized and a call on
/// another object (page.check("#terms")) is never mistaken for a registration.
export function declaredPageKeys(sourceText: string): { action: Set<string>; check: Set<string> } {
    const analysis = analyzePageObject(sourceText);
    return { action: new Set(analysis.actions.keys()), check: new Set(analysis.checks.keys()) };
}

/// Expected action and check keys for a model table.
export function expectedTableKeys(cases: readonly ModelCase[]): {
    actions: Map<string, string>;
    checks: Map<string, string>;
} {
    const actions = new Map<string, string>();
    const checks = new Map<string, string>();
    for (const item of cases) {
        for (const step of item.steps) {
            const ak = keyOf(step);
            if (ak && !actions.has(ak)) actions.set(ak, step.text);
            for (const exp of step.expects) {
                const ck = keyOf(exp);
                if (ck && !checks.has(ck)) checks.set(ck, exp.text);
            }
        }
    }
    return { actions, checks };
}

function dataUsage(items: readonly ModelCase[]): Map<string, Set<boolean>> {
    const usage = new Map<string, Set<boolean>>();
    const add = (key: string, hasData: boolean) => {
        if (!key) return;
        const flags = usage.get(key) ?? new Set<boolean>();
        flags.add(hasData);
        usage.set(key, flags);
    };
    for (const item of items) {
        for (const step of item.steps) {
            const actionKey = keyOf(step);
            if (actionKey) add(actionKey, step.data !== null && step.data !== undefined);
            for (const exp of step.expects) {
                const checkKey = keyOf(exp);
                if (checkKey) add(checkKey, exp.data !== null && exp.data !== undefined);
            }
        }
    }
    return usage;
}

function contractProblems(
    pageText: string,
    label: string,
    actionUsage: Map<string, Set<boolean>>,
    checkUsage: Map<string, Set<boolean>>,
    assertionHelpers?: ReadonlySet<string>,
): string[] {
    const analysis = analyzePageObject(pageText, { assertionHelpers });
    const problems: string[] = [];
    for (const [kind, usage, entries] of [
        ["action", actionUsage, analysis.actions],
        ["check", checkUsage, analysis.checks],
    ] as const) {
        for (const [key, flags] of usage.entries()) {
            const info = entries.get(key);
            if (!info || info.status === "stub") continue;
            if (flags.has(true) && !info.acceptsData) {
                problems.push(`${label}: ${kind}("${key}") does not accept data, but the model passes data`);
            }
            if (flags.has(false) && info.requiresData) {
                problems.push(`${label}: ${kind}("${key}") requires data, but the model has a step without data`);
            }
        }
    }
    return problems;
}

/// Generate the initial Page Object file with all `NotImplemented` stubs.
export function renderPageStub(table: ModelTable, cases: readonly ModelCase[], config: ProjectConfig): string {
    const runtime = resolveRuntime(config);
    const { actions, checks } = expectedTableKeys(cases);
    const lines: string[] = [
        PAGE_HEADER(table.id),
        `import { NotImplemented } from ${escapeString(runtime.stepImport)};`,
        `import { definePage } from ${escapeString(runtime.pageImport)};`,
        "",
        "export const { actions, checks, action, check } = definePage();",
        "",
    ];
    for (const key of actions.keys()) {
        lines.push(
            `action(${escapeString(key)}, async () => { throw new NotImplemented(${escapeString(key)}); });`,
        );
    }
    if (actions.size && checks.size) lines.push("");
    for (const key of checks.keys()) {
        lines.push(
            `check(${escapeString(key)}, async () => { throw new NotImplemented(${escapeString(key)}); });`,
        );
    }
    lines.push("");
    return lines.join("\n");
}


/// Expected action/check keys of a state-graph Page Object.
export function expectedGraphKeys(graph: ModelGraph): {
    actions: Map<string, string>;
    checks: Map<string, string>;
} {
    const actions = new Map<string, string>();
    const checks = new Map<string, string>();
    for (const edge of graph.edges ?? []) {
        for (const step of edge.steps ?? []) {
            const ak = keyOf(step);
            if (ak && !actions.has(ak)) actions.set(ak, step.text);
            for (const exp of step.expects ?? []) {
                const ck = keyOf(exp);
                if (ck && !checks.has(ck)) checks.set(ck, exp.text);
            }
        }
    }
    return { actions, checks };
}

/// Page Object for graph transitions. Standard menu/direct-page actions and
/// URL checks are generated from node metadata when graphNavigation is enabled.
export function renderGraphPageStub(graph: ModelGraph, config: ProjectConfig): string {
    const runtime = resolveRuntime(config);
    const { actions, checks } = expectedGraphKeys(graph);
    const navConfig = config.runtime.graphNavigation;
    const nav: {
        menuWaitMs?: number;
        collapseButton?: string;
        urlAliases?: Record<string, string | string[]>;
        readySelectors?: Record<string, string>;
        readyTimeout?: number;
    } | null = navConfig === false ? null : (navConfig ?? {});
    const nodes = new Map((graph.nodes ?? []).map((node) => [node.id, node]));
    // A Map reads own entries only: a node id like `constructor` must not
    // resolve to an inherited `Object.prototype` member.
    const readySelectors = new Map(Object.entries((nav?.readySelectors ?? {}) as Record<string, string>));
    const menuActions = new Map<string, { label: string; collapse: string; ready: string | null }>();
    const pageActions = new Map<string, { url: string; ready: string | null }>();
    const pageChecks = new Map<string, string>();
    const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const urlPattern = (node: ModelNode): string | null => {
        const aliases = nav?.urlAliases?.[node.id];
        const urls = typeof aliases === "string" ? [aliases] : aliases;
        const patterns =
            Array.isArray(urls) && urls.length
                ? urls
                : node.url && !isDynamicUrl(node.url)
                  ? [node.url]
                  : [];
        if (!patterns.length) return null;
        const parts = patterns.map((url) => (url === "/" ? "/" : escapeRegex(url)));
        // The path must start right after the origin, so `/admin/orders` never
        // satisfies a node whose url is `/orders`.
        return `^(?:[A-Za-z][A-Za-z0-9+.-]*://[^/?#]*)?(?:${parts.join("|")})(?:[/?#].*)?$`;
    };
    if (nav) {
        for (const edge of graph.edges ?? []) {
            const target = nodes.get(edge.target);
            if (!target) continue;
            const ready = readySelectors.get(target.id) || target.ready || null;
            for (const step of edge.steps ?? []) {
                const actionKey = keyOf(step);
                if (actionKey === `open-menu-${target.id}` && target.menu) {
                    menuActions.set(actionKey, {
                        label: target.menu,
                        collapse: nav.collapseButton ?? "Collapse",
                        ready,
                    });
                } else if (actionKey === `open-page-${target.id}` && target.url) {
                    pageActions.set(actionKey, { url: target.url, ready });
                }
                for (const exp of step.expects ?? []) {
                    const checkKey = keyOf(exp);
                    if (checkKey === `page-${target.id}-opened`) {
                        const pattern = urlPattern(target);
                        if (pattern) pageChecks.set(checkKey, pattern);
                    }
                }
            }
        }
    }
    const helperImports: string[] = [];
    if (menuActions.size) helperImports.push("graphOpenMenu");
    if (pageActions.size) helperImports.push("graphOpenPage");
    if (pageChecks.size) helperImports.push("graphExpectPage");
    const graphImport = config.runtime.graphImport ?? "ai-autotest-framework/runtime";
    const lines: string[] = [
        "// GENERATED state graph navigation. Do not edit: edit the graph/model",
        "// and run the generator (`generate`).",
    ];
    if (helperImports.length && graphImport !== runtime.pageImport) {
        lines.push(`import { definePage } from ${escapeString(runtime.pageImport)};`);
        lines.push(`import { ${helperImports.join(", ")} } from ${escapeString(graphImport)};`);
    } else if (helperImports.length) {
        lines.push(`import { definePage, ${helperImports.join(", ")} } from ${escapeString(runtime.pageImport)};`);
    } else {
        lines.push(`import { definePage } from ${escapeString(runtime.pageImport)};`);
    }
    lines.push(
        `import { NotImplemented } from ${escapeString(runtime.stepImport)};`,
        "",
        "export const { actions, checks, action, check } = definePage();",
        "",
    );
    const waitMs = Number(nav?.menuWaitMs ?? 300);
    const readyTimeout = Number(nav?.readyTimeout ?? 10);
    for (const key of actions.keys()) {
        const menu = menuActions.get(key);
        const page = pageActions.get(key);
        if (menu && nav) {
            const readyArgs = menu.ready
                ? `, ready: ${escapeString(menu.ready)}, readyTimeout: ${readyTimeout}`
                : "";
            lines.push(
                `action(${escapeString(key)}, async (ctx: any, _data?: unknown) => { await graphOpenMenu(ctx, ${escapeString(menu.label)}, { waitMs: ${waitMs}, collapse: ${escapeString(menu.collapse)}${readyArgs} }); });`,
            );
        } else if (page && nav) {
            const readyArgs = page.ready
                ? `, { ready: ${escapeString(page.ready)}, readyTimeout: ${readyTimeout} }`
                : "";
            lines.push(
                `action(${escapeString(key)}, async (ctx: any, _data?: unknown) => { await graphOpenPage(ctx, ${escapeString(page.url)}${readyArgs}); });`,
            );
        } else {
            lines.push(
                `action(${escapeString(key)}, async () => { throw new NotImplemented(${escapeString(key)}); });`,
            );
        }
    }
    if (actions.size && checks.size) lines.push("");
    for (const key of checks.keys()) {
        const pattern = pageChecks.get(key);
        if (pattern && nav) {
            lines.push(
                `check(${escapeString(key)}, async (ctx: any, _data?: unknown) => { await graphExpectPage(ctx, ${escapeString(pattern)}); });`,
            );
        } else {
            lines.push(
                `check(${escapeString(key)}, async () => { throw new NotImplemented(${escapeString(key)}); });`,
            );
        }
    }
    lines.push("");
    return withFingerprint(lines.join("\n"));
}

function executionUsesData(execution: ModelExecution, caseById: Map<string, ModelCase>): boolean {
    // Route steps and the branch steps of the segment are both rendered into
    // the spec, so both decide whether the `Data` import is needed.
    return execution.segments.some((segment) =>
        segmentSteps(segment, caseById).some(
            (step) => containsDataCall(step.data) || step.expects.some((e) => containsDataCall(e.data)),
        ),
    );
}

function renderStepsLines(steps: readonly ModelStep[], indent: string): string[] {
    const lines: string[] = [];
    for (const step of steps) {
        const explicitId = step.id && step.id !== slug(step.text) ? step.id : null;
        lines.push(`${indent}{`);
        lines.push(`${indent}    text: ${escapeString(step.text)},`);
        if (explicitId) lines.push(`${indent}    id: ${escapeString(explicitId)},`);
        lines.push(`${indent}    data: ${renderDataExpr(step.data)},`);
        if (step.save) lines.push(`${indent}    save: ${escapeString(step.save)},`);
        lines.push(`${indent}    expects: [`);
        for (const exp of step.expects) {
            const expId = exp.id && exp.id !== slug(exp.text) ? exp.id : null;
            lines.push(`${indent}        {`);
            lines.push(`${indent}            text: ${escapeString(exp.text)},`);
            if (expId) lines.push(`${indent}            id: ${escapeString(expId)},`);
            if (exp.data !== undefined && exp.data !== null) lines.push(`${indent}            data: ${renderDataExpr(exp.data)},`);
            lines.push(`${indent}        },`);
        }
        lines.push(`${indent}    ],`);
        lines.push(`${indent}},`);
    }
    return lines;
}

function segmentSteps(segment: ModelExecution["segments"][number], caseById: Map<string, ModelCase>): ModelStep[] {
    return [...(segment.routeSteps ?? []), ...(caseById.get(segment.caseId)?.steps ?? [])];
}

/// Generate the Playwright spec for one table in state-graph mode.
export function renderGraphSpec(
    table: ModelTable,
    executions: readonly ModelExecution[],
    graph: ModelGraph,
    cases: readonly ModelCase[],
    config: ProjectConfig,
    tablesById?: ReadonlyMap<string, ModelTable>,
): string {
    const runtime = resolveRuntime(config);
    const injection = runtimeInjection(config);
    const caseById = new Map(cases.map((item) => [item.id, item]));
    const usesData = executions.some((execution) => executionUsesData(execution, caseById));
    const graphImport = pagesImportSpecifier(config, graphPageId(graph));
    const tableIds: string[] = [];
    for (const execution of executions) {
        for (const segment of execution.segments) {
            const tableId = caseById.get(segment.caseId)?.table;
            if (tableId && !tableIds.includes(tableId)) tableIds.push(tableId);
        }
    }
    if (!tableIds.includes(table.id)) tableIds.unshift(table.id);
    const pageIds: string[] = [];
    const tablePageIds = new Map<string, string>();
    for (const tableId of tableIds) {
        const mapped = tablesById?.get(tableId) ?? ({ id: tableId } as ModelTable);
        const pageId = tablePageId(mapped, tablesById);
        tablePageIds.set(tableId, pageId);
        if (!pageIds.includes(pageId)) pageIds.push(pageId);
    }
    const lines: string[] = [
        SPEC_HEADER,
        `// State graph: ${graph.id} | start: ${graph.start}`,
        "",
        `import { test } from ${escapeString(runtime.fixturesImport)};`,
        'import * as allure from "allure-js-commons";',
        "",
    ];
    pageIds.forEach((pageId, idx) => {
        lines.push(
            `import { actions as tableActions${idx}, checks as tableChecks${idx} } from ${escapeString(pagesImportSpecifier(config, pageId))};`,
        );
    });
    lines.push(
        `import { actions as graphActions, checks as graphChecks } from ${escapeString(graphImport)};`,
        `import { runCase, runChain } from ${escapeString(runtime.stepImport)};`,
        `import { enterCase } from "${FRAMEWORK_RUNTIME}";`,
        `import { ${runtime.openImport.fn} } from ${escapeString(runtime.openImport.from)};`,
    );
    for (const importLine of injection.imports) lines.push(importLine);
    if (usesData) lines.push(`import { Data } from ${escapeString(runtime.dataImport)};`);
    const actionParts = ["...graphActions", ...pageIds.map((_, idx) => `...tableActions${idx}`)];
    const checkParts = ["...graphChecks", ...pageIds.map((_, idx) => `...tableChecks${idx}`)];
    lines.push(
        "",
        `const actions = new Map([${actionParts.join(", ")}]);`,
        `const checks = new Map([${checkParts.join(", ")}]);`,
        "",
    );
    lines.push(`test.describe(${escapeString(table.id)}, () => {`);
    for (const execution of executions) {
        const roles = execution.roles.length ? execution.roles : table.roles;
        const executionRole = execution.role ?? roles[0] ?? "";
        const primary = resolveFixtureForRoles(executionRole ? [executionRole] : roles, config);
        // Role matrix: every role of the test gets its own fixture; a chain
        // segment of another role runs on the page of that role.
        const roleFixtures = [...new Set(roles.map((role) => resolveFixtureForRoles([role], config)))];
        const segmentCases = execution.segments.map((segment) => caseById.get(segment.caseId)).filter(Boolean) as ModelCase[];
        const segmentTableIds = [...new Set([table.id, ...segmentCases.map((item) => item.table)])];
        const tableFixtures = [
            ...new Set([
                ...segmentTableIds.flatMap((tableId) => config.runtime.tableFixtures?.[tableId] ?? []),
                ...segmentTableIds.flatMap((tableId) => tablesById?.get(tableId)?.fixtures ?? []),
                ...segmentCases.flatMap((item) => item.fixtures ?? []),
            ]),
        ];
        const fixtures = [...new Set([...runtime.baseFixtures, ...roleFixtures, ...tableFixtures, ...injection.fixtures, primary])];
        const pageExpr = `${primary}.page ?? ${primary}`;
        const contextEntries = appendContextEntries(contextEntriesFor(fixtures), injection.entries);
        const tags = [
            ...new Set([
                `@${table.id}`,
                ...segmentTableIds.flatMap((tableId) => (config.runtime.tableMarkers?.[tableId] ?? []).map(tagOfMarker)),
                ...segmentTableIds.flatMap((tableId) => (tablesById?.get(tableId)?.markers ?? []).map(tagOfMarker)),
                ...segmentCases.flatMap((item) => (item.markers ?? []).map(tagOfMarker)),
                ...execution.reqs.map((r) => `@${r}`),
                ...execution.tags.map((t) => `@${t}`),
            ]),
        ];
        const testName = execution.title ? `${execution.id}: ${execution.title}` : execution.id;
        lines.push(`    test(${escapeString(testName)}, { tag: ${JSON.stringify(tags)} }, async ({ ${fixtures.join(", ")} }) => {`);
        for (const epic of execution.epics) lines.push(`        await allure.label("epic", ${escapeString(epic)});`);
        for (const feat of execution.features) lines.push(`        await allure.label("feature", ${escapeString(feat)});`);
        for (const req of execution.reqs) lines.push(`        await allure.label("story", ${escapeString(req)});`);
        lines.push(`        await allure.label("tc", ${escapeString(execution.id)});`);
        lines.push(`        enterCase(${escapeString(execution.id)});`);
        lines.push("        const data = {");
        lines.push("            segments: [");
        for (const segment of execution.segments) {
            // Every segment resolves its steps against its own table Page Object
            // (plus the graph transitions), so two tables of a chain may declare
            // the same key without overriding each other.
            const segmentCase = caseById.get(segment.caseId);
            const segmentTableId = segmentCase?.table;
            const segmentPageId = segmentTableId ? tablePageIds.get(segmentTableId) : undefined;
            const segmentTableIndex = segmentPageId ? pageIds.indexOf(segmentPageId) : -1;
            const segmentActions = ["...graphActions"];
            const segmentChecks = ["...graphChecks"];
            if (segmentTableIndex >= 0) {
                segmentActions.push(`...tableActions${segmentTableIndex}`);
                segmentChecks.push(`...tableChecks${segmentTableIndex}`);
            }
            const segmentRoles = segmentCase?.roles ?? [];
            const segmentRole =
                executionRole && segmentRoles.includes(executionRole) ? executionRole : (segmentRoles[0] ?? executionRole);
            const segmentFixture = resolveFixtureForRoles(segmentRole ? [segmentRole] : roles, config);
            lines.push("                {");
            lines.push(`                    name: ${escapeString(segment.caseId)},`);
            if (segmentFixture !== primary) {
                lines.push(`                    page: ${segmentFixture}.page ?? ${segmentFixture},`);
            }
            lines.push("                    steps: [");
            lines.push(...renderStepsLines(segmentSteps(segment, caseById), "                        "));
            lines.push("                    ],");
            lines.push(`                    actions: new Map([${segmentActions.join(", ")}]),`);
            lines.push(`                    checks: new Map([${segmentChecks.join(", ")}]),`);
            lines.push("                },");
        }
        lines.push("            ],");
        lines.push("        };");
        if (graph.startUrl) {
            lines.push(`        await ${runtime.openImport.fn}(${pageExpr}, ${escapeString(graph.startUrl)});`);
        }
        const stepExpr =
            "step: (name, body) => allure.step(name, body), " +
            "attach: (name, content, options) => allure.attachment(name, content, options)";
        lines.push("        try {");
        if (execution.segments.length > 1) {
            lines.push(
                `            await runChain(data, { actions, checks, page: ${pageExpr}, ${contextEntries.join(", ")}, ${stepExpr} });`,
            );
        } else {
            lines.push(
                `            await runCase({ steps: data.segments[0]?.steps ?? [] }, { actions: data.segments[0]?.actions ?? actions, checks: data.segments[0]?.checks ?? checks, page: ${pageExpr}, ${contextEntries.join(", ")}, ${stepExpr} });`,
            );
        }
        lines.push("        } catch (error) {");
        lines.push(
            '            if (error instanceof Error && error.name === "StepSkipped") { test.skip(true, (error as { reason?: string }).reason ?? error.message); return; }',
        );
        lines.push("            throw error;");
        lines.push("        }");
        lines.push("    });", "");
    }
    lines.push("});", "");
    return lines.join("\n");
}

/// Write specs and missing Page Object stubs (existing implementations are preserved).
export function writeGeneratedFiles(model: TestModel, config: ProjectConfig): string[] {
    const written: string[] = [];
    mkdirSync(config.paths.specsDir, { recursive: true });
    mkdirSync(config.paths.pagesDir, { recursive: true });

    const tables = model.tables ?? [];
    const { tablesById, groups } = pageGroups(tables);
    for (const table of tables) {
        const cases = model.tc.filter((c) => c.table === table.id);
        const specPath = join(config.paths.specsDir, `${table.id}.spec.ts`);
        const graph = table.node ? graphForTable(model, table) : undefined;
        const specText = graph
            ? renderGraphSpec(
                  table,
                  (model.executions ?? []).filter((item) => item.table === table.id),
                  graph,
                  model.tc,
                  config,
                  tablesById,
              )
            : renderSpec(table, cases, config, tablesById);
        if (!existsSync(specPath) || !sameGeneratedText(readFileSync(specPath, "utf8"), specText)) {
            writeFileSync(specPath, specText, "utf8");
            written.push(specPath);
        }
    }
    for (const [pageId, groupTables] of groups) {
        const pagePath = join(config.paths.pagesDir, `${pageId}.ts`);
        const groupIds = new Set(groupTables.map((table) => table.id));
        const groupCases = model.tc.filter((item) => groupIds.has(item.table));
        const stubTable = { ...groupTables[0], id: pageId };
        appendPageStubs(
            pagePath,
            pageId,
            expectedTableKeys(groupCases),
            renderPageStub(stubTable, groupCases, config),
            written,
        );
    }
    for (const graph of modelGraphs(model)) {
        const id = graphPageId(graph);
        const pagePath = join(config.paths.pagesDir, `${id}.ts`);
        const graphText = renderGraphPageStub(graph, config);
        if (existsSync(pagePath)) {
            const current = readFileSync(pagePath, "utf8");
            if (current.startsWith("// GENERATED state graph navigation") && isUnmodifiedGenerated(current)) {
                if (!sameGeneratedText(current, graphText)) {
                    writeFileSync(pagePath, graphText, "utf8");
                    written.push(pagePath);
                }
                continue;
            }
        }
        appendPageStubs(pagePath, id, expectedGraphKeys(graph), graphText, written);
    }
    return written;
}

function appendPageStubs(
    pagePath: string,
    id: string,
    expected: { actions: Map<string, string>; checks: Map<string, string> },
    stubText: string,
    written: string[],
): void {
    if (!existsSync(pagePath)) {
        writeFileSync(pagePath, stubText, "utf8");
        written.push(pagePath);
        return;
    }
    const fullText = readPageModuleText(join(pagePath, ".."), id);
    const declared = declaredPageKeys(fullText);
    const additions: string[] = [];
    for (const key of expected.actions.keys()) {
        if (!declared.action.has(key)) {
            additions.push(`action(${escapeString(key)}, async () => { throw new NotImplemented(${escapeString(key)}); });`);
        }
    }
    for (const key of expected.checks.keys()) {
        if (!declared.check.has(key)) {
            additions.push(`check(${escapeString(key)}, async () => { throw new NotImplemented(${escapeString(key)}); });`);
        }
    }
    if (additions.length) {
        const current = readFileSync(pagePath, "utf8").trimEnd();
        writeFileSync(pagePath, `${current}\n\n${additions.join("\n")}\n`, "utf8");
        written.push(pagePath);
    }
}

/// Reconcile generated `specs/` and `pages/` with the model without writing to disk.
export function verifyGeneratedFiles(model: TestModel, config: ProjectConfig): string[] {
    const drift: string[] = [];
    const expectedSpecs = new Set<string>();
    const assertionHelpers = loadAssertionHelpers(config.paths.pageHelperDirs);
    const tables = model.tables ?? [];
    const { tablesById, groups } = pageGroups(tables);

    for (const table of tables) {
        const cases = model.tc.filter((c) => c.table === table.id);
        const specName = `${table.id}.spec.ts`;
        expectedSpecs.add(specName);
        const specPath = join(config.paths.specsDir, specName);
        const graph = table.node ? graphForTable(model, table) : undefined;
        const expectedSpec = graph
            ? renderGraphSpec(
                  table,
                  (model.executions ?? []).filter((item) => item.table === table.id),
                  graph,
                  model.tc,
                  config,
                  tablesById,
              )
            : renderSpec(table, cases, config, tablesById);
        if (!existsSync(specPath)) {
            drift.push(`missing spec: ${specName}`);
        } else if (!sameGeneratedText(readFileSync(specPath, "utf8"), expectedSpec)) {
            drift.push(`spec diverges from the model: ${specName}`);
        }
    }

    for (const [pageId, groupTables] of groups) {
        const fullPageText = readPageModuleText(config.paths.pagesDir, pageId);
        if (!fullPageText) {
            drift.push(`missing Page Object: ${pageId}.ts`);
            continue;
        }
        const groupIds = new Set(groupTables.map((table) => table.id));
        const groupCases = model.tc.filter((item) => groupIds.has(item.table));
        for (const duplicate of duplicatePageKeys(fullPageText)) {
            drift.push(`${pageId}.ts: duplicate ${duplicate}`);
        }
        const declared = declaredPageKeys(fullPageText);
        const expected = expectedTableKeys(groupCases);
        for (const key of expected.actions.keys()) {
            if (!declared.action.has(key)) drift.push(`${pageId}.ts: missing action("${key}")`);
        }
        for (const key of expected.checks.keys()) {
            if (!declared.check.has(key)) drift.push(`${pageId}.ts: missing check("${key}")`);
        }
        for (const key of declared.action) {
            if (!expected.actions.has(key)) drift.push(`${pageId}.ts: extra action("${key}")`);
        }
        for (const key of declared.check) {
            if (!expected.checks.has(key)) drift.push(`${pageId}.ts: extra check("${key}")`);
        }
        const usage = dataUsage(groupCases);
        const actionUsage = new Map<string, Set<boolean>>();
        const checkUsage = new Map<string, Set<boolean>>();
        for (const [key, flags] of usage.entries()) {
            if (expected.actions.has(key)) actionUsage.set(key, flags);
            if (expected.checks.has(key)) checkUsage.set(key, flags);
        }
        drift.push(...contractProblems(fullPageText, `${pageId}.ts`, actionUsage, checkUsage, assertionHelpers));
    }

    for (const graph of modelGraphs(model)) {
        const id = graphPageId(graph);
        const fullPageText = readPageModuleText(config.paths.pagesDir, id);
        const expected = expectedGraphKeys(graph);
        if (!fullPageText) {
            drift.push(`missing graph Page Object: ${id}.ts`);
        } else {
            if (
                fullPageText.startsWith("// GENERATED state graph navigation") &&
                !sameGeneratedText(fullPageText, renderGraphPageStub(graph, config))
            ) {
                drift.push(
                    isUnmodifiedGenerated(fullPageText)
                        ? `${id}.ts: generated graph Page Object is out of date; run \`generate\``
                        : `${id}.ts: generated graph Page Object was edited by hand; delete it or restore the generated version`,
                );
            }
            for (const duplicate of duplicatePageKeys(fullPageText)) {
                drift.push(`${id}.ts: duplicate ${duplicate}`);
            }
            const declared = declaredPageKeys(fullPageText);
            for (const key of expected.actions.keys()) {
                if (!declared.action.has(key)) drift.push(`${id}.ts: missing action("${key}")`);
            }
            for (const key of expected.checks.keys()) {
                if (!declared.check.has(key)) drift.push(`${id}.ts: missing check("${key}")`);
            }
            for (const key of declared.action) {
                if (!expected.actions.has(key)) drift.push(`${id}.ts: extra action("${key}")`);
            }
            for (const key of declared.check) {
                if (!expected.checks.has(key)) drift.push(`${id}.ts: extra check("${key}")`);
            }
            const graphUsage = dataUsage(
                (graph.edges ?? []).map((edge, index) => ({
                    id: `edge-${index}`,
                    num: 0,
                    table: "",
                    title: "",
                    sheet: "",
                    reqs: [],
                    epics: [],
                    features: [],
                    stories: [],
                    roles: [],
                    tags: [],
                    steps: edge.steps ?? [],
                })),
            );
            const actionUsage = new Map<string, Set<boolean>>();
            const checkUsage = new Map<string, Set<boolean>>();
            for (const [key, flags] of graphUsage.entries()) {
                if (expected.actions.has(key)) actionUsage.set(key, flags);
                if (expected.checks.has(key)) checkUsage.set(key, flags);
            }
            drift.push(...contractProblems(fullPageText, `${id}.ts`, actionUsage, checkUsage, assertionHelpers));
        }
    }

    if (existsSync(config.paths.specsDir)) {
        for (const entry of readdirSync(config.paths.specsDir).sort(compareCodePoints)) {
            if (entry.endsWith(".spec.ts") && !expectedSpecs.has(entry)) {
                drift.push(`extra spec without a table in the model: ${entry}`);
            }
        }
    }
    return drift;
}
