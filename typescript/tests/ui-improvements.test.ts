import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { analyzeCode } from "../src/code-lint.js";
import { validateConfig } from "../src/config.js";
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
import { graphOpenMenu, graphOpenPage, runCase, runChain, waitFor } from "../src/step.js";
import { loadTextModelDir, parseTextModelFile } from "../src/text-model.js";
import { buildTraceability } from "../src/traceability.js";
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

    const dir = mkdtempSync(join(tmpdir(), "atf-manifest-"));
    writeFileSync(
        join(dir, "demo.model.md"),
        "# table: demo\nrole: guest\npath: Page (/page)\n\n## tc1: Case [DEMO-A-01]\n- open page\n  => page visible\n",
        "utf8",
    );
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    const config = configFor(dir);
    mkdirSync(config.paths.pagesDir, { recursive: true });
    writeFileSync(join(config.paths.pagesDir, "demo.ts"), source, "utf8");
    writeGeneratedFiles(loaded.model, config);
    assert.doesNotMatch(readFileSync(join(config.paths.pagesDir, "demo.ts"), "utf8"), /NotImplemented/);
    assert.deepEqual(verifyGeneratedFiles(loaded.model, config), []);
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

test("TS obligations ignore UI literals and keep branch terms from the original text", () => {
    assert.deepEqual(extractObligations("Кнопка в состоянии `disabled`."), []);
    assert.deepEqual(extractObligations('Кнопка в состоянии "disabled".'), []);
    assert.deepEqual(extractObligations("Кнопка disabled.", { ignorePatterns: [/\bdisabled\b/] }), []);
    const negative = extractObligations("A guest cannot open the admin page.")[0];
    assert.equal(obligationSignal(negative, "the button is disabled"), true);
    // A verb form is not a state: it must not prove a negative obligation.
    assert.equal(obligationSignal(negative, "the button disables save"), false);
    const quoted = extractObligations("The toggle shows `In takt` or `Add to takt`.")[0];
    assert.deepEqual(quoted.terms, ["takt", "add"]);
    const conditional = extractObligations('If the "Delete" button is clicked, show confirmation.')[0];
    assert.deepEqual(conditional.terms, ["delete", "button"]);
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

test("TS parser rejects unknown page-object, cycles and self references", () => {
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

    const cycleDir = mkdtempSync(join(tmpdir(), "atf-pageobj-cycle-"));
    for (const [name, target] of [["a", "b"], ["b", "a"]]) {
        writeFileSync(
            join(cycleDir, `${name}.model.md`),
            `# table: ${name}\nrole: guest\npage-object: ${target}\n\n## tc1: ${name} [DEMO-B-02]\n- step\n  => ok\n`,
            "utf8",
        );
    }
    const cycle = loadTextModelDir(cycleDir);
    assert.ok(cycle.problems.some((item) => item.includes("cycle")));

    const selfDir = mkdtempSync(join(tmpdir(), "atf-pageobj-self-"));
    writeFileSync(
        join(selfDir, "a.model.md"),
        "# table: a\nrole: guest\npage-object: a\n\n## tc1: A [DEMO-B-03]\n- step\n  => ok\n",
        "utf8",
    );
    const self = loadTextModelDir(selfDir);
    assert.ok(self.problems.some((item) => item.includes("cannot refer to itself")));
});

test("TS ctx.waitFor waits for selectors, locators and predicates", async () => {
    const calls: unknown[] = [];
    const page = {
        locator: (selector: string) => ({
            first: () => ({ waitFor: (options: unknown) => calls.push(["selector", selector, options]) }),
        }),
    };
    const locatorTarget = { waitFor: (options: unknown) => calls.push(["locator", options]) };
    await runCase(
        { steps: [{ text: "wait", expects: [] }] },
        {
            actions: new Map([
                [
                    "wait",
                    async (ctx: any) => {
                        await ctx.waitFor(".grid", { state: "hidden", timeout: 2 });
                        await ctx.waitFor(locatorTarget, { timeout: 3 });
                        const value = await ctx.waitFor(() => "ready", { timeout: 1 });
                        calls.push(["predicate", value]);
                        await assert.rejects(() => ctx.waitFor(42), TypeError);
                    },
                ],
            ]),
            checks: new Map(),
            page,
        },
    );
    assert.deepEqual(calls, [
        ["selector", ".grid", { state: "hidden", timeout: 2000 }],
        ["locator", { state: "visible", timeout: 3000 }],
        ["predicate", "ready"],
    ]);

    await waitFor(page, ".grid", { timeout: 1 });
    assert.deepEqual(calls[calls.length - 1], ["selector", ".grid", { state: "visible", timeout: 1000 }]);

    await assert.rejects(
        () =>
            runCase(
                { steps: [{ text: "wait", expects: [] }] },
                {
                    actions: new Map([["wait", async (ctx: any) => { await ctx.waitFor(".grid"); }]]),
                    checks: new Map(),
                    page: null,
                },
            ),
        /requires a page/,
    );
});

test("TS node ready selector is used without readySelectors and graphOpenMenu waits for it", async () => {
    const parsed = parseGraphFile(
        "# graph: demo\nstart: root\n\n## node: root\nurl: /\nmenu: Root\nstart: true\nready: .root\n",
        "demo.graph.md",
    );
    const graph: ModelGraph = {
        ...(parsed.graph as ModelGraph),
        edges: [
            {
                id: "root-root",
                source: "root",
                target: "root",
                steps: [{ text: "open root", id: "open-menu-root", expects: [] }],
            },
        ],
    };
    const pageText = renderGraphPageStub(graph, configFor("/tmp"));
    assert.match(pageText, /ready: "\.root"/);
    assert.match(pageText, /readyTimeout: 10/);

    const calls: unknown[] = [];
    const page = {
        getByRole: (role: string) => ({
            isVisible: async () => true,
            click: async (options: unknown) => calls.push(["click", role, options]),
        }),
        locator: (selector: string) => ({
            first: () => ({ waitFor: (options: unknown) => calls.push(["wait", selector, options]) }),
        }),
    };
    await graphOpenMenu({ page }, "Root", { waitMs: 0, ready: ".root", readyTimeout: 2 });
    assert.deepEqual(calls, [
        ["click", "link", { force: true, noWaitAfter: true, timeout: 5000 }],
        ["wait", ".root", { state: "visible", timeout: 2000 }],
    ]);
});

test("TS method calls do not resolve to same-file helpers", () => {
    const source = [
        "export const { actions, checks, action, check } = definePage();",
        "class Helpers { isVisible(ctx: any) { expect(ctx).toBeTruthy(); } }",
        "check('weak', (ctx: any) => { ctx.page.isVisible(); });",
    ].join("\n");
    const analysis = analyzePageObject(source);
    assert.equal(analysis.checks.get("weak")?.status, "weak");
    assert.equal(analysis.checks.get("weak")?.assertions, 0);
});

test("TS code-lint honours allow relative to a nested helper directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-lint-nested-"));
    const pages = join(dir, "pages");
    const helpers = join(pages, "helpers");
    mkdirSync(helpers, { recursive: true });
    writeFileSync(
        join(helpers, "crud.ts"),
        "export class Crud { slow() { this.page.waitForTimeout(10); } }\n",
        "utf8",
    );
    const config = configFor(dir, { pageHelperDirs: [helpers] });
    assert.deepEqual(analyzeCode(config).map((item) => item.rule), ["forbidden-sleep"]);
    config.lint = { code: { allow: ["crud.ts:slow"] } };
    assert.deepEqual(analyzeCode(config), []);
    config.lint = { code: { allow: ["helpers/crud.ts:slow"] } };
    assert.deepEqual(analyzeCode(config), []);
});

test("TS config validates the new options", () => {
    const raw = configFor("/tmp");
    const base = {
        ...raw,
        runtime: {
            ...raw.runtime,
            stepImport: "ai-autotest-framework/step",
            dataImport: "ai-autotest-framework",
            pageImport: "ai-autotest-framework/runtime",
        },
    };
    assert.throws(
        () => validateConfig({ ...base, paths: { ...base.paths, pageHelperDirs: "nope" as any } }),
        /pageHelperDirs/,
    );
    assert.throws(
        () => validateConfig({ ...base, runtime: { ...base.runtime, graphNavigation: { readySelectors: { root: "" } } } }),
        /readySelectors/,
    );
    assert.throws(
        () => validateConfig({ ...base, runtime: { ...base.runtime, graphNavigation: { readyTimeout: Number.NaN } } }),
        /readyTimeout/,
    );
    assert.throws(
        () => validateConfig({ ...base, runtime: { ...base.runtime, graphNavigation: { readyTimeout: Number.POSITIVE_INFINITY } } }),
        /readyTimeout/,
    );
    assert.throws(() => validateConfig({ ...base, utr: { ignorePatterns: ["x"] as any } }), /ignorePatterns/);
    validateConfig({ ...base, runtime: { ...base.runtime, graphNavigation: { readySelectors: { root: ".grid" }, readyTimeout: 2 } } });
});

test("TS traceability resolves a shared Page Object and assertion helpers", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-trace-"));
    const pagesDir = join(dir, "pages");
    const helpersDir = join(dir, "helpers");
    mkdirSync(pagesDir, { recursive: true });
    mkdirSync(helpersDir, { recursive: true });
    writeFileSync(join(helpersDir, "crud.ts"), "export const checkCreated = assertion(() => {});\n", "utf8");
    writeFileSync(
        join(pagesDir, "page.one.ts"),
        [
            "export const { actions, checks, action, check } = definePage();",
            "action('open-page', async () => {});",
            "check('one-visible', async (ctx: any) => { expect(ctx.value).toBe(1); });",
            "check('two-visible', async (ctx: any) => { expect(ctx.value).toBe(2); });",
            "check('created', async () => { checkCreated(); });",
        ].join("\n"),
        "utf8",
    );
    const model = {
        tables: [{ id: "page.one" }, { id: "page.two", pageObject: "page.one" }],
        tc: [
            {
                id: "page.two.tc1",
                table: "page.two",
                reqs: ["DEMO-A-02"],
                steps: [
                    {
                        text: "open page",
                        id: "open-page",
                        expects: [
                            { text: "two visible", id: "two-visible" },
                            { text: "created", id: "created" },
                        ],
                    },
                ],
            },
        ],
    };
    const data = buildTraceability({
        requirements: new Map([
            ["DEMO-A-02", { epic: "Demo", feature: "Page", kind: "UI", role: "guest", screen: "/page", file: "demo.md", text: "Two is visible." }],
        ]),
        model,
        deferred: new Set(),
        results: { generatedAt: null, requirements: {} },
        retired: new Map(),
        pagesDir,
        pageHelperDirs: [helpersDir],
    });
    assert.deepEqual(data.gaps, []);
    assert.ok(data.links.some((link) => link.type === "implemented-by" && link.to === "check:two-visible"));
    assert.ok(data.links.some((link) => link.type === "implemented-by" && link.to === "check:created"));
});
