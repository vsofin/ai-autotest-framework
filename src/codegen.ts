// Portable code generator and reconciliation of `specs/*.spec.ts` + `pages/*.ts` (`core/codegen.ts`).
//
// Parameterized by `ProjectConfig`: roles, fixtures and import paths come from
// the project config, without hardcoding any specific project.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { keyOf, slug } from "./keys.js";
import { sameText } from "./text.js";
import { readPageModuleText } from "./page-ast.js";
import { isDataCall } from "./text-model.js";
import type { ModelCase, ModelTable, ProjectConfig, TestModel } from "./types.js";

const SPEC_HEADER =
    "// GENERATED from the test model. Do not edit: edit the model\n" +
    "// and run the generator (`generate`).\n";

const PAGE_HEADER = (tableId: string) =>
    `// Page Objects for table ${tableId}.\n` +
    `// The function key is the step text slug (or an explicit #id); the stub message is the step text.\n`;

const isDynamicUrl = (url: string): boolean => /[:<>\[]/.test(url);

function escapeString(value: string): string {
    return JSON.stringify(value);
}

function renderDataExpr(data: string | null | undefined): string {
    if (data === null || data === undefined) return "null";
    return isDataCall(data) ? data.trim() : escapeString(data);
}

function caseUsesDataGenerator(item: ModelCase): boolean {
    return item.steps.some(
        (s) => isDataCall(s.data) || s.expects.some((e) => isDataCall(e.data)),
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

/// Generate the Playwright spec text for one model table.
export function renderSpec(table: ModelTable, cases: readonly ModelCase[], config: ProjectConfig): string {
    const usesData = cases.some(caseUsesDataGenerator);
    const staticUrls = (table.states ?? [])
        .map((st) => st.url)
        .filter((u) => Boolean(u) && !isDynamicUrl(u));

    const lines: string[] = [SPEC_HEADER];
    if (table.path?.length) {
        lines.push(`// State path: ${table.path.join(" → ")}`);
    }
    lines.push(
        "",
        `import { test } from ${escapeString(config.runtime.fixturesImport)};`,
        'import * as allure from "allure-js-commons";',
        "",
        `import { actions, checks } from "../pages/${table.id}";`,
        `import { runCase } from ${escapeString(config.runtime.stepImport)};`,
    );
    if (staticUrls.length) {
        lines.push(
            `import { ${config.runtime.openImport.fn} } from ${escapeString(config.runtime.openImport.from)};`,
        );
    }
    if (usesData) {
        lines.push(`import { Data } from ${escapeString(config.runtime.dataImport)};`);
    }
    lines.push("", `test.describe(${escapeString(table.id)}, () => {`);

    for (const item of [...cases].sort((a, b) => a.num - b.num)) {
        const primary = resolveFixtureForRoles(item.roles.length ? item.roles : table.roles, config);
        const fixtures = [...config.runtime.baseFixtures, primary];
        const tags = [
            `@${table.id}`,
            ...item.reqs.map((r) => `@${r}`),
            ...item.tags.map((t) => `@${t}`),
        ];
        const testName = item.title ? `tc${item.num}: ${item.title}` : `tc${item.num}`;

        lines.push(
            `    test(${escapeString(testName)}, { tag: ${JSON.stringify(tags)} }, async ({ ${fixtures.join(", ")} }) => {`,
        );
        for (const epic of item.epics) lines.push(`        await allure.label("epic", ${escapeString(epic)});`);
        for (const feat of item.features) lines.push(`        await allure.label("feature", ${escapeString(feat)});`);
        for (const req of item.reqs) lines.push(`        await allure.label("story", ${escapeString(req)});`);
        lines.push(`        await allure.label("tc", ${escapeString(item.id)});`);

        lines.push("        const data = {");
        lines.push("            steps: [");
        for (const step of item.steps) {
            const explicitId = step.id && step.id !== slug(step.text) ? step.id : null;
            lines.push("                {");
            lines.push(`                    text: ${escapeString(step.text)},`);
            if (explicitId) lines.push(`                    id: ${escapeString(explicitId)},`);
            lines.push(`                    data: ${renderDataExpr(step.data)},`);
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

        if (staticUrls.length) {
            lines.push(`        for (const url of ${JSON.stringify(staticUrls)}) {`);
            lines.push(`            await ${config.runtime.openImport.fn}(${primary}.page, url);`);
            lines.push("        }");
        }
        lines.push(
            `        await runCase(data, { actions, checks, page: ${primary}.page, ${fixtures.join(", ")} });`,
        );
        lines.push("    });", "");
    }

    lines.push("});", "");
    return lines.join("\n");
}

/// Extract all `action(...)` and `check(...)` keys declared in the Page Object text.
export function declaredPageKeys(sourceText: string): { action: Set<string>; check: Set<string> } {
    const action = new Set<string>();
    const check = new Set<string>();
    for (const match of sourceText.matchAll(/^(action|check)\("((?:[^"\\]|\\.)*)"/gm)) {
        const key = match[2].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
        (match[1] === "action" ? action : check).add(key);
    }
    return { action, check };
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

/// Generate the initial Page Object file with all `NotImplemented` stubs.
export function renderPageStub(table: ModelTable, cases: readonly ModelCase[], config: ProjectConfig): string {
    const { actions, checks } = expectedTableKeys(cases);
    const lines: string[] = [
        PAGE_HEADER(table.id),
        `import { NotImplemented } from ${escapeString(config.runtime.stepImport)};`,
        `import { definePage } from ${escapeString(config.runtime.pageImport)};`,
        "",
        "export const { actions, checks, action, check } = definePage();",
        "",
    ];
    for (const [key, text] of actions) {
        lines.push(
            `action(${escapeString(key)}, async () => { throw new NotImplemented(${escapeString(text)}); });`,
        );
    }
    if (actions.size && checks.size) lines.push("");
    for (const [key, text] of checks) {
        lines.push(
            `check(${escapeString(key)}, async () => { throw new NotImplemented(${escapeString(text)}); });`,
        );
    }
    lines.push("");
    return lines.join("\n");
}

/// Write specs and missing Page Object stubs (existing implementations are preserved).
export function writeGeneratedFiles(model: TestModel, config: ProjectConfig): string[] {
    const written: string[] = [];
    mkdirSync(config.paths.specsDir, { recursive: true });
    mkdirSync(config.paths.pagesDir, { recursive: true });

    for (const table of model.tables) {
        const cases = model.tc.filter((c) => c.table === table.id);
        const specPath = join(config.paths.specsDir, `${table.id}.spec.ts`);
        const specText = renderSpec(table, cases, config);
        if (!existsSync(specPath) || !sameText(readFileSync(specPath, "utf8"), specText)) {
            writeFileSync(specPath, specText, "utf8");
            written.push(specPath);
        }

        const pagePath = join(config.paths.pagesDir, `${table.id}.ts`);
        if (!existsSync(pagePath)) {
            writeFileSync(pagePath, renderPageStub(table, cases, config), "utf8");
            written.push(pagePath);
        } else {
            const fullText = readPageModuleText(config.paths.pagesDir, table.id);
            const declared = declaredPageKeys(fullText);
            const expected = expectedTableKeys(cases);
            const additions: string[] = [];
            for (const [key, text] of expected.actions) {
                if (!declared.action.has(key)) {
                    additions.push(
                        `action(${escapeString(key)}, async () => { throw new NotImplemented(${escapeString(text)}); });`,
                    );
                }
            }
            for (const [key, text] of expected.checks) {
                if (!declared.check.has(key)) {
                    additions.push(
                        `check(${escapeString(key)}, async () => { throw new NotImplemented(${escapeString(text)}); });`,
                    );
                }
            }
            if (additions.length) {
                const current = readFileSync(pagePath, "utf8").trimEnd();
                writeFileSync(pagePath, `${current}\n\n${additions.join("\n")}\n`, "utf8");
                written.push(pagePath);
            }
        }
    }
    return written;
}

/// Reconcile generated `specs/` and `pages/` with the model without writing to disk.
export function verifyGeneratedFiles(model: TestModel, config: ProjectConfig): string[] {
    const drift: string[] = [];
    const expectedSpecs = new Set<string>();

    for (const table of model.tables) {
        const cases = model.tc.filter((c) => c.table === table.id);
        const specName = `${table.id}.spec.ts`;
        expectedSpecs.add(specName);
        const specPath = join(config.paths.specsDir, specName);
        const expectedSpec = renderSpec(table, cases, config);
        if (!existsSync(specPath)) {
            drift.push(`missing spec: ${specName}`);
        } else if (!sameText(readFileSync(specPath, "utf8"), expectedSpec)) {
            drift.push(`spec diverges from the model: ${specName}`);
        }

        const fullPageText = readPageModuleText(config.paths.pagesDir, table.id);
        if (!fullPageText) {
            drift.push(`missing Page Object: ${table.id}.ts`);
            continue;
        }
        const declared = declaredPageKeys(fullPageText);
        const expected = expectedTableKeys(cases);
        for (const key of expected.actions.keys()) {
            if (!declared.action.has(key)) drift.push(`${table.id}.ts: missing action("${key}")`);
        }
        for (const key of expected.checks.keys()) {
            if (!declared.check.has(key)) drift.push(`${table.id}.ts: missing check("${key}")`);
        }
        for (const key of declared.action) {
            if (!expected.actions.has(key)) drift.push(`${table.id}.ts: extra action("${key}")`);
        }
        for (const key of declared.check) {
            if (!expected.checks.has(key)) drift.push(`${table.id}.ts: extra check("${key}")`);
        }
    }

    if (existsSync(config.paths.specsDir)) {
        for (const entry of readdirSync(config.paths.specsDir)) {
            if (entry.endsWith(".spec.ts") && !expectedSpecs.has(entry)) {
                drift.push(`extra spec without a table in the model: ${entry}`);
            }
        }
    }
    return drift;
}
