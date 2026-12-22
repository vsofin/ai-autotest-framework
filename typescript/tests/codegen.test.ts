import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import ts from "typescript";

import {
    declaredPageKeys,
    renderPageStub,
    renderSpec,
    verifyGeneratedFiles,
    writeGeneratedFiles,
} from "../src/codegen.js";
import type {
    ModelCase,
    ModelTable,
    ProjectConfig,
    ProjectPaths,
    ProjectRuntime,
    RoleConfig,
    TestModel,
} from "../src/types.js";

const table: ModelTable = {
    id: "auth.login",
    title: "Auth login",
    sheet: "guest",
    epics: ["AUTH"],
    features: ["LOGIN"],
    roles: ["guest"],
    tags: [],
    path: [],
};

const cases: ModelCase[] = [
    {
        id: "auth.login.tc1",
        num: 1,
        table: "auth.login",
        title: "Sign in",
        sheet: "guest",
        reqs: ["AUTH-LOGIN-01"],
        epics: ["AUTH"],
        features: ["LOGIN"],
        stories: ["AUTH-LOGIN-01"],
        roles: ["guest"],
        tags: [],
        steps: [{ text: "open login page", expects: [{ text: "login form is visible" }] }],
    },
];

const defaultPaths: ProjectPaths = {
    root: "/project",
    e2eDir: "/project/e2e",
    requirementsDir: "/project/docs/requirements",
    requirementsIndex: "/project/docs/requirements/index.md",
    specsDir: "/project/e2e/specs",
    pagesDir: "/project/e2e/pages",
    testIdScanDirs: [],
};

const defaultRuntime: ProjectRuntime = {
    fixturesImport: "../fixtures",
    openImport: { from: "../page", fn: "open" },
    baseFixtures: ["page"],
};

interface Overrides {
    paths?: ProjectPaths;
    roles?: RoleConfig[];
    runtime?: ProjectRuntime;
}

function makeConfig(overrides: Overrides = {}): ProjectConfig {
    return {
        projectName: "p",
        paths: overrides.paths ?? defaultPaths,
        roles: overrides.roles ?? [{ sheet: "Guest", reqRole: "guest", fixture: "guest" }],
        runtime: overrides.runtime ?? defaultRuntime,
        modelSource: {
            kind: "text",
            load: () => ({ model: { format: "text", tables: [], tc: [] }, problems: [] }),
        },
        app: { extractRoutes: () => [], extractTestIds: () => new Map() },
    };
}

/// Names repeated inside one object literal or one destructuring pattern:
/// exactly what `tsc` reports as TS1117 / TS2300.
function repeatedKeys(source: string): string[] {
    const sf = ts.createSourceFile("spec.ts", source, ts.ScriptTarget.Latest, true);
    const repeated: string[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isObjectLiteralExpression(node)) {
            const names = new Set<string>();
            for (const property of node.properties) {
                if (ts.isSpreadAssignment(property)) continue;
                const name = property.name?.getText(sf);
                if (!name) continue;
                if (names.has(name)) repeated.push(name);
                names.add(name);
            }
        }
        if (ts.isObjectBindingPattern(node)) {
            const names = new Set<string>();
            for (const element of node.elements) {
                const name = (element.propertyName ?? element.name).getText(sf);
                if (names.has(name)) repeated.push(name);
                names.add(name);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return repeated;
}

test("generated spec never repeats a context property (TS1117 regression)", () => {
    const spec = renderSpec(table, cases, makeConfig());
    assert.deepEqual(repeatedKeys(spec), []);
    assert.match(spec, /page: guest\.page \?\? guest/);
    assert.match(spec, /basePage: page/);
});

test("a role fixture with a reserved name is passed under a base alias", () => {
    const roles: RoleConfig[] = [{ sheet: "Guest", reqRole: "guest", fixture: "actions" }];
    const spec = renderSpec(table, cases, makeConfig({ roles }));
    assert.deepEqual(repeatedKeys(spec), []);
    assert.match(spec, /async \(\{ page, actions \}\)/);
    assert.match(spec, /baseActions: actions/);
});

test("a role fixture equal to a base fixture is not repeated", () => {
    const roles: RoleConfig[] = [{ sheet: "Guest", reqRole: "guest", fixture: "page" }];
    const spec = renderSpec(table, cases, makeConfig({ roles }));
    assert.deepEqual(repeatedKeys(spec), []);
    assert.match(spec, /async \(\{ page \}\)/);
});

test("generation refuses a configuration that would repeat a context key", () => {
    const runtime: ProjectRuntime = { ...defaultRuntime, baseFixtures: ["actions", "baseActions"] };
    assert.throws(
        () => renderSpec(table, cases, makeConfig({ runtime })),
        /repeat the context key "baseActions"/,
    );
});

test("the Page Object import follows specsDir -> pagesDir and runtime.pagesImport", () => {
    assert.match(renderSpec(table, cases, makeConfig()), /from "\.\.\/pages\/auth\.login"/);
    const nested = makeConfig({ paths: { ...defaultPaths, specsDir: "/project/e2e/specs/deep" } });
    assert.match(renderSpec(table, cases, nested), /from "\.\.\/\.\.\/pages\/auth\.login"/);
    const prefixed = makeConfig({ runtime: { ...defaultRuntime, pagesImport: "@app/pages" } });
    assert.match(renderSpec(table, cases, prefixed), /from "@app\/pages\.auth\.login"/);
});

test("declaredPageKeys reads any quote style and ignores calls on other objects", () => {
    const source = [
        "import { definePage } from 'ai-autotest-framework/runtime';",
        "",
        "export const { actions, checks, action, check } = definePage();",
        "",
        "action('open-login-page', async (ctx) => { await ctx.page.goto('/login'); });",
        "    check(\"login-form-is-visible\", async (ctx) => { expect(await ctx.page.isVisible('#login')).toBe(true); });",
        "await page.check('#terms');",
        "await page.action('not-a-registration');",
        "",
    ].join("\n");
    const declared = declaredPageKeys(source);
    assert.deepEqual([...declared.action], ["open-login-page"]);
    assert.deepEqual([...declared.check], ["login-form-is-visible"]);
});

test("writeGeneratedFiles keeps an implementation declared with single quotes", () => {
    const root = mkdtempSync(join(tmpdir(), "atf-codegen-"));
    const specsDir = join(root, "e2e", "specs");
    const pagesDir = join(root, "e2e", "pages");
    mkdirSync(specsDir, { recursive: true });
    mkdirSync(pagesDir, { recursive: true });
    const pagePath = join(pagesDir, "auth.login.ts");
    const pageSource = [
        "import { definePage } from 'ai-autotest-framework/runtime';",
        "",
        "export const { actions, checks, action, check } = definePage();",
        "",
        "action('open-login-page', async (ctx) => { await ctx.page.goto('/login'); });",
        "check('login-form-is-visible', async (ctx) => { expect(await ctx.page.isVisible('#login')).toBe(true); });",
        "",
    ].join("\n");
    writeFileSync(pagePath, pageSource, "utf8");

    const config = makeConfig({
        paths: {
            root,
            e2eDir: join(root, "e2e"),
            requirementsDir: join(root, "docs", "requirements"),
            requirementsIndex: join(root, "docs", "requirements", "index.md"),
            specsDir,
            pagesDir,
            testIdScanDirs: [],
        },
    });
    const model: TestModel = { format: "text", tables: [table], tc: cases };

    const written = writeGeneratedFiles(model, config);

    assert.deepEqual(written, [join(specsDir, "auth.login.spec.ts")]);
    assert.equal(readFileSync(pagePath, "utf8"), pageSource);
    assert.deepEqual(verifyGeneratedFiles(model, config), []);
});

test("a generated Page Object stub passes the function key to NotImplemented", () => {
    const stub = renderPageStub(table, cases, makeConfig());
    assert.ok(
        stub.includes('action("open-login-page", async () => { throw new NotImplemented("open-login-page"); });'),
    );
    assert.ok(
        stub.includes(
            'check("login-form-is-visible", async () => { throw new NotImplemented("login-form-is-visible"); });',
        ),
    );
});
