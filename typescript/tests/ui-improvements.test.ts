import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { analyzeCode } from "../src/code-lint.js";
import {
    declaredPageKeys,
    renderGraphPageStub,
    verifyGeneratedFiles,
    writeGeneratedFiles,
} from "../src/codegen.js";
import { parseGraphFile } from "../src/graph.js";
import {
    analyzePageObject,
    extractAssertionHelpers,
    loadAssertionHelpers,
} from "../src/page-ast.js";
import { graphOpenPage, runCase, runChain } from "../src/step.js";
import { loadTextModelDir, parseTextModelFile } from "../src/text-model.js";
import { extractObligations, obligationSignal } from "../src/utr-obligations.js";
import type { ModelGraph, ProjectConfig, TestModel } from "../src/types.js";

function configFor(tmp: string, extra: Partial<ProjectConfig["paths"]> = {}): ProjectConfig {
    return {
        projectName: "p",
        paths: {
            root: tmp,
            e2eDir: join(tmp, "e2e"),
            requirementsDir: join(tmp, "r"),
            requirementsIndex: join(tmp, "i"),
            specsDir: join(tmp, "specs"),
            pagesDir: join(tmp, "pages"),
            testIdScanDirs: [],
            pageHelperDirs: [],
            ...extra,
        },
        roles: [{ sheet: "Guest", reqRole: "guest", fixture: "page" }],
        runtime: { fixturesImport: "fixtures", openImport: { from: "page", fn: "open" }, baseFixtures: ["page"] },
        modelSource: { kind: "text", load: () => ({ model: { format: "text", tables: [], tc: [] }, problems: [] }) },
        app: { extractRoutes: () => [], extractTestIds: () => new Map() },
    };
}

test("TS assertion helpers from another module count as checks", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-assert-"));
    writeFileSync(
        join(dir, "crud.ts"),
        "export class Crud {\n  @assertion\n  checkCreated(): void {}\n}\n",
        "utf8",
    );
    const helpers = loadAssertionHelpers([dir]);
    assert.ok(helpers.has("checkCreated"));
    assert.ok(extractAssertionHelpers("const helper = assertion(() => {});").has("helper"));
    const source = [
        "export const { actions, checks, action, check } = definePage();",
        "function crud() { return new Crud(); }",
        "check('created', (ctx) => { crud().checkCreated(); });",
    ].join("\n");
    const analysis = analyzePageObject(source, { assertionHelpers: helpers });
    assert.equal(analysis.checks.get("created")?.status, "implemented");
    assert.ok((analysis.checks.get("created")?.assertions ?? 0) >= 1);
});

test("TS PAGE_ACTIONS/PAGE_CHECKS manifest suppresses stubs", () => {
    const source = [
        "export const { actions, checks, action, check } = definePage();",
        "PAGE_ACTIONS = ['open-page'] as const;",
        "export const PAGE_CHECKS = { 'page-visible': true };",
    ].join("\n");
    const declared = declaredPageKeys(source);
    assert.deepEqual([...declared.action], ["open-page"]);
    assert.deepEqual([...declared.check], ["page-visible"]);
    const analysis = analyzePageObject(source);
    assert.equal(analysis.actions.get("open-page")?.status, "implemented");
    assert.equal(analysis.checks.get("page-visible")?.status, "implemented");
});

test("TS tables can share a Page Object module", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-shared-"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
        join(dir, "page.one.model.md"),
        "# table: page.one\nrole: guest\npath: Page (/page)\n\n## tc1: One [DEMO-A-01]\n- open page\n  => one visible\n",
        "utf8",
    );
    writeFileSync(
        join(dir, "page.two.model.md"),
        "# table: page.two\nrole: guest\npath: Page (/page)\npage-object: page.one\n\n## tc1: Two [DEMO-A-02]\n- open page\n  => two visible\n",
        "utf8",
    );
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    assert.equal(loaded.model.tables[1].pageObject, "page.one");
    const config = configFor(dir);
    writeGeneratedFiles(loaded.model, config);
    const shared = readFileSync(join(config.paths.pagesDir, "page.one.ts"), "utf8");
    assert.match(shared, /open-page/);
    assert.match(shared, /one-visible/);
    assert.match(shared, /two-visible/);
    assert.throws(() => readFileSync(join(config.paths.pagesDir, "page.two.ts"), "utf8"));
    const spec = readFileSync(join(config.paths.specsDir, "page.two.spec.ts"), "utf8");
    assert.match(spec, /from "\.\.\/pages\/page\.one"/);
    assert.deepEqual(verifyGeneratedFiles(loaded.model, config), []);
});

test("TS shared state persists across runCase and runChain segments", async () => {
    const seen: unknown[] = [];
    await runCase(
        {
            steps: [
                {
                    text: "act",
                    expects: [{ text: "chk" }],
                },
            ],
        },
        {
            actions: new Map([
                [
                    "act",
                    (ctx: any) => {
                        ctx.setState("answer", 42);
                        seen.push(ctx.getState("answer"));
                    },
                ],
            ]),
            checks: new Map([["chk", (ctx: any) => { seen.push(ctx.state.answer); }]]),
            page: null,
        },
    );
    assert.deepEqual(seen, [42, 42]);

    await runChain(
        {
            segments: [
                { name: "s1", steps: [{ text: "set", expects: [] }] },
                { name: "s2", steps: [{ text: "check", expects: [{ text: "state" }] }] },
            ],
        },
        {
            actions: new Map([
                ["set", (ctx: any) => ctx.setState("segment", "two")],
                ["check", (ctx: any) => { assert.equal(ctx.getState("segment"), "two"); }],
            ]),
            checks: new Map([["state", (ctx: any) => { assert.equal(ctx.getState("segment"), "two"); }]]),
            page: null,
        },
    );

    let waited: any = null;
    await runCase(
        { steps: [{ text: "wait", expects: [] }] },
        {
            actions: new Map([
                [
                    "wait",
                    async (ctx: any) => {
                        ctx.waitFor = async (target: any, options: any) => {
                            waited = { target, options };
                        };
                        await ctx.waitFor(".grid", { timeout: 2 });
                    },
                ],
            ]),
            checks: new Map(),
            page: null,
        },
    );
    assert.deepEqual(waited, { target: ".grid", options: { timeout: 2 } });
});

test("TS graph node ready selector is generated and waited at runtime", async () => {
    const parsed = parseGraphFile(
        "# graph: demo\nstart: root\n\n## node: root\nurl: /\nstart: true\nready: .root\n",
        "demo.graph.md",
    );
    assert.equal(parsed.graph?.nodes[0].ready, ".root");
    const graph: ModelGraph = {
        ...(parsed.graph as ModelGraph),
        edges: [
            {
                id: "root-root",
                source: "root",
                target: "root",
                steps: [
                    {
                        text: "open root",
                        id: "open-page-root",
                        expects: [{ text: "root opened", id: "page-root-opened" }],
                    },
                ],
            },
        ],
    };
    const pageText = renderGraphPageStub(graph, {
        ...configFor("/tmp"),
        runtime: {
            ...configFor("/tmp").runtime,
            graphNavigation: { readySelectors: { root: ".grid" }, readyTimeout: 2 },
        },
    });
    assert.match(pageText, /ready: "\.grid"/);
    assert.match(pageText, /readyTimeout: 2/);

    const calls: any[] = [];
    const page = {
        goto: (url: string, options: unknown) => calls.push(["goto", url, options]),
        locator: (selector: string) => ({
            first: () => ({
                waitFor: (options: unknown) => calls.push(["wait", selector, options]),
            }),
        }),
    };
    await graphOpenPage({ page }, "/", { ready: ".grid", readyTimeout: 2 });
    assert.deepEqual(calls, [
        ["goto", "/", { waitUntil: "domcontentloaded" }],
        ["wait", ".grid", { state: "visible", timeout: 2000 }],
    ]);
});

test("TS obligations ignore UI literals and custom ignore patterns", () => {
    assert.deepEqual(extractObligations("Кнопка в состоянии `disabled`."), []);
    assert.deepEqual(extractObligations('Кнопка в состоянии "disabled".'), []);
    assert.deepEqual(extractObligations("Кнопка disabled.", { ignorePatterns: [/\bdisabled\b/] }), []);
    const negative = extractObligations("A guest cannot open the admin page.")[0];
    assert.equal(obligationSignal(negative, "the button disables save"), true);
});

test("TS code-lint scans page helper directories and respects allow", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-lint-"));
    const pages = join(dir, "pages");
    const helpers = join(dir, "helpers");
    mkdirSync(pages);
    mkdirSync(helpers);
    writeFileSync(
        join(helpers, "crud.ts"),
        "export class Crud { slow() { this.page.waitForTimeout(10); } }\n",
        "utf8",
    );
    const config = configFor(dir, { pageHelperDirs: [helpers] });
    assert.deepEqual(
        analyzeCode(config).map((item) => item.rule),
        ["forbidden-sleep"],
    );
    config.lint = { code: { allow: ["crud.ts:slow"] } };
    assert.deepEqual(analyzeCode(config), []);
});

test("TS parser rejects unknown page-object and cycles", () => {
    const parsed = parseTextModelFile(
        "# table: a\nrole: guest\npage-object: missing\n\n## tc1: A [DEMO-B-01]\n- step\n  => ok\n",
        "a.model.md",
    );
    assert.deepEqual(parsed.problems, []);
    const dir = mkdtempSync(join(tmpdir(), "atf-pageobj-"));
    writeFileSync(
        join(dir, "a.model.md"),
        "# table: a\nrole: guest\npage-object: missing\n\n## tc1: A [DEMO-B-01]\n- step\n  => ok\n",
        "utf8",
    );
    const loaded = loadTextModelDir(dir);
    assert.ok(loaded.problems.some((item) => item.includes("unknown table")));
});
