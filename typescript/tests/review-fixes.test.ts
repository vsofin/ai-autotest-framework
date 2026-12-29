import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { analyzeCode } from "../src/code-lint.js";
import { renderGraphPageStub, renderSpec, verifyGeneratedFiles, writeGeneratedFiles } from "../src/codegen.js";
import { validateConfig } from "../src/config.js";
import { graphPageId } from "../src/graph.js";
import { readRequirements } from "../src/requirements.js";
import { graphExpectPage, runCase, runChain } from "../src/step.js";
import { parseTextModelFile } from "../src/text-model.js";
import type { ModelGraph, ProjectConfig, TestModel } from "../src/types.js";

function baseConfig(dir: string, runtime: Record<string, unknown> = {}): ProjectConfig {
    return {
        projectName: "demo",
        paths: {
            root: dir,
            e2eDir: join(dir, "e2e"),
            requirementsDir: join(dir, "r"),
            requirementsIndex: join(dir, "index.md"),
            specsDir: join(dir, "specs"),
            pagesDir: join(dir, "pages"),
            testIdScanDirs: [],
        },
        roles: [{ sheet: "User", reqRole: "user", fixture: "page" }],
        runtime: {
            fixturesImport: "../fixtures",
            openImport: { from: "../page", fn: "open" },
            stepImport: "../step",
            dataImport: "../data",
            pageImport: "../page",
            baseFixtures: ["page"],
            ...runtime,
        },
        modelSource: { kind: "text", load: () => ({ model: { format: "text", tables: [], tc: [] }, problems: [] }) },
        app: { extractRoutes: () => [], extractTestIds: () => new Map() },
    } as unknown as ProjectConfig;
}

function graphModel(menu = "Dashboard"): ModelGraph {
    return {
        id: "vadc",
        start: "root",
        afterAuth: "dashboard",
        nodes: [
            { id: "root", title: "Root", url: "/", menu: "" },
            { id: "dashboard", title: "Dashboard", url: "/dashboard", menu },
        ],
        edges: [
            {
                id: "root-to-dashboard",
                source: "root",
                target: "dashboard",
                steps: [
                    {
                        text: "open the menu",
                        id: "open-menu-dashboard",
                        expects: [{ text: "opened", id: "page-dashboard-opened" }],
                    },
                ],
            },
        ],
    } as unknown as ModelGraph;
}

function graphTestModel(menu = "Dashboard"): TestModel {
    return {
        format: "text",
        tables: [],
        tc: [],
        executions: [],
        graphs: [graphModel(menu)],
    } as unknown as TestModel;
}

// --- configuration -----------------------------------------------------------

test("configuration accepts graphNavigation: false and rejects invalid runtime values", () => {
    const base = baseConfig(tmpdir());
    validateConfig({ ...base, runtime: { ...base.runtime, graphNavigation: false } } as ProjectConfig);
    assert.throws(
        () => validateConfig({ ...base, runtime: { ...base.runtime, graphNavigation: { menuWaitMs: null } } } as never),
        /menuWaitMs/,
    );
    assert.throws(
        () => validateConfig({ ...base, runtime: { ...base.runtime, graphNavigation: { urlAliases: null } } } as never),
        /urlAliases/,
    );
    assert.throws(
        () => validateConfig({ ...base, runtime: { ...base.runtime, buildFixture: "not an identifier" } } as never),
        /buildFixture/,
    );
    assert.throws(
        () => validateConfig({ ...base, runtime: { ...base.runtime, graphImport: "bad module" } } as never),
        /graphImport/,
    );
    assert.throws(
        () =>
            validateConfig({
                ...base,
                runtime: { ...base.runtime, assertions: { softAssert: { from: "proj/asserts", fn: "soft-assert" } } },
            } as never),
        /assertions/,
    );
    assert.throws(() => validateConfig({ ...base, lint: { code: { allow: "demo.ts" } } } as never), /allow/);
    validateConfig({ ...base, lint: { code: { allow: ["demo.ts:weak"] } } } as never);
});

// --- code generation ---------------------------------------------------------

test("context key collision is an error", () => {
    const parsed = parseTextModelFile(
        "# table: demo\nrole: user\npath: Demo (/demo)\n\n## tc1: Case [DEMO-TEST-01]\n- do it\n  => done [DEMO-TEST-01]\n",
        "demo.model.md",
    );
    const config = baseConfig(tmpdir(), { baseFixtures: ["page", "build"], buildFixture: "dut_build" });
    assert.throws(() => renderSpec(parsed.table!, parsed.cases, config), /would repeat the context key/);
});

test("generated URL pattern is anchored to the path start", () => {
    const stub = renderGraphPageStub(graphModel(), baseConfig(tmpdir()));
    const literal = /graphExpectPage\(ctx, ("(?:[^"\\]|\\.)*")/.exec(stub);
    assert.ok(literal, "the generated check must embed the URL pattern");
    const regex = new RegExp(JSON.parse(literal![1]) as string);
    assert.ok(regex.test("https://app.test/dashboard"));
    assert.ok(regex.test("https://app.test/dashboard/42"));
    assert.ok(!regex.test("https://app.test/admin/dashboard"));
    assert.ok(!regex.test("https://app.test/dashboardx"));
});

test("generated graph page follows the model until it is edited", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-graph-review-"));
    const config = baseConfig(dir);
    const model = graphTestModel();
    writeGeneratedFiles(model, config);
    const pagePath = join(config.paths.pagesDir, `${graphPageId(graphModel())}.ts`);
    assert.ok(readFileSync(pagePath, "utf8").includes("atf-generated-sha256:"));
    assert.deepEqual(verifyGeneratedFiles(model, config), []);

    const changed = graphTestModel("Overview");
    assert.ok(verifyGeneratedFiles(changed, config).some((item) => item.includes("out of date")));
    writeGeneratedFiles(changed, config);
    assert.ok(readFileSync(pagePath, "utf8").includes("Overview"));

    const edited = readFileSync(pagePath, "utf8").replace("Overview", "Hand written");
    writeFileSync(pagePath, edited, "utf8");
    const again = graphTestModel("Reports");
    writeGeneratedFiles(again, config);
    assert.equal(readFileSync(pagePath, "utf8"), edited);
    assert.ok(verifyGeneratedFiles(again, config).some((item) => item.includes("edited by hand")));
});

test("graph helpers are imported from the package runtime by default", () => {
    const stub = renderGraphPageStub(graphModel(), baseConfig(tmpdir(), { pageImport: "proj/page" }));
    assert.ok(stub.includes('import { definePage } from "proj/page";'));
    assert.ok(stub.includes('from "ai-autotest-framework/runtime"'));
});

// --- runtime -----------------------------------------------------------------

test("graphExpectPage reports the current URL on timeout and rethrows other errors", async () => {
    const timeoutError = new Error("Timeout 1000ms exceeded");
    timeoutError.name = "TimeoutError";
    const page = {
        url: () => "https://app.test/orders",
        waitForURL: async () => {
            throw timeoutError;
        },
    };
    await assert.rejects(
        () => graphExpectPage({ page }, "^/dashboard", { timeout: 1 }),
        (error: Error) => {
            assert.match(error.message, /URL does not match \^\/dashboard: https:\/\/app\.test\/orders/);
            assert.equal(error.cause, timeoutError);
            return true;
        },
    );

    const other = new Error("page closed");
    const closed = {
        url: () => "",
        waitForURL: async () => {
            throw other;
        },
    };
    await assert.rejects(
        () => graphExpectPage({ page: closed }, "x"),
        (error: unknown) => error === other,
    );
});

test("runChain keeps the first failure as the error cause", async () => {
    const first = new Error("boom");
    const actions = new Map<string, any>([
        ["fail", async () => { throw first; }],
        ["ok", async () => undefined],
    ]);
    await assert.rejects(
        () =>
            runChain(
                {
                    segments: [
                        { name: "s1", steps: [{ text: "fail", expects: [] }] },
                        { name: "s2", steps: [{ text: "ok", expects: [] }] },
                    ],
                } as never,
                { actions, checks: new Map(), page: {} },
            ),
        (error: Error) => {
            assert.equal(error.cause, first);
            return true;
        },
    );
});

test("runChain rebinds ctx helpers for a segment context", async () => {
    const seen: string[] = [];
    const actions = new Map<string, any>([
        ["go", async (ctx: any) => { ctx.softAssert(true); }],
    ]);
    await runChain(
        {
            segments: [
                { name: "s1", steps: [{ text: "go", expects: [] }], context: { build: "seg-build" } },
            ],
        } as never,
        {
            actions,
            checks: new Map(),
            page: {},
            build: "base-build",
            softAssert: (build: string) => {
                seen.push(build);
                return undefined;
            },
        },
    );
    assert.deepEqual(seen, ["seg-build"]);
});

test("page context exposes trackCleanup and waitUntil like the Python runtime", async () => {
    const calls: string[] = [];
    const actions = new Map<string, any>([
        [
            "go",
            async (ctx: any) => {
                ctx.trackCleanup(() => calls.push("cleanup"));
                assert.equal(await ctx.waitUntil(() => "ready", { timeout: 1 }), "ready");
            },
        ],
    ]);
    await runCase({ steps: [{ text: "go", expects: [] }] } as never, { actions, checks: new Map(), page: {} });
    assert.deepEqual(calls, ["cleanup"]);
});

test("softAssert without a provider asserts and requires build with a provider", async () => {
    const failing = new Map<string, any>([
        ["go", async (ctx: any) => { ctx.softAssert(false, { msg: "nope" }); }],
    ]);
    await assert.rejects(
        () => runCase({ steps: [{ text: "go", expects: [] }] } as never, { actions: failing, checks: new Map(), page: {} }),
        /nope/,
    );

    const withProvider = new Map<string, any>([
        ["go", async (ctx: any) => { ctx.softAssert(true); }],
    ]);
    await assert.rejects(
        () =>
            runCase({ steps: [{ text: "go", expects: [] }] } as never, {
                actions: withProvider,
                checks: new Map(),
                page: {},
                softAssert: () => undefined,
            }),
        /requires runtime.buildFixture/,
    );
});

// --- code lint ---------------------------------------------------------------

test("code lint detects idiomatic literal checks, allows markers and reports unreadable files", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-lint-review-"));
    const pages = join(dir, "pages");
    mkdirSync(join(pages, "sub"), { recursive: true });
    writeFileSync(
        join(pages, "sub", "demo.ts"),
        [
            'action("slow", async (ctx: any) => { await ctx.page.waitForTimeout(100); });',
            'check("includes", async (ctx: any) => { assert.ok((await ctx.page.locator("body").innerText()).includes("Dashboard")); });',
            'check("containText", async (ctx: any) => { await expect(ctx.page.locator("body")).toContainText("Dashboard"); });',
            'check("strong", async (ctx: any) => { assert.equal(await ctx.page.locator("#id").getAttribute("data-state"), "ready"); });',
        ].join("\n"),
    );
    writeFileSync(
        join(pages, "nested.ts"),
        [
            'check("nested", async (ctx: any) => {',
            '    const helper = async () => { assert.ok((await ctx.page.locator("body").innerText()).includes("label")); };',
            "    await helper();",
            '    await expect(ctx.page.locator("#id")).toBeVisible();',
            "});",
        ].join("\n"),
    );
    writeFileSync(join(pages, "broken.ts"), "export const = ;\n");

    const findings = analyzeCode({ paths: { pagesDir: pages } } as never);
    assert.deepEqual(
        findings.filter((item) => item.rule === "weak-literal-check").map((item) => item.function).sort(),
        ["containText", "includes"],
    );
    assert.ok(findings.some((item) => item.rule === "forbidden-sleep" && item.function === "slow"));
    assert.ok(findings.some((item) => item.file.endsWith("broken.ts") && item.rule === "unreadable-file"));

    const allowed = analyzeCode({ paths: { pagesDir: pages }, lint: { code: { allow: ["sub/demo.ts:slow"] } } } as never);
    assert.equal(allowed.filter((item) => item.rule === "forbidden-sleep").length, 0);
});

// --- model and requirements --------------------------------------------------

test("structured data must be valid JSON", () => {
    const broken = parseTextModelFile(
        "# table: demo\nrole: user\npath: Demo (/demo)\n\n## tc1: Case [DEMO-TEST-01]\n- do it | {oops}\n  => done [DEMO-TEST-01]\n",
        "demo.model.md",
    );
    assert.ok(broken.problems.some((problem) => problem.includes("invalid structured data")));
    const parsed = parseTextModelFile(
        "# table: demo\nrole: user\npath: Demo (/demo)\n\n## tc1: Case [DEMO-TEST-01]\n- do it | [1, 2]\n  => done [DEMO-TEST-01]\n",
        "demo.model.md",
    );
    assert.deepEqual(parsed.problems, []);
    assert.deepEqual(parsed.cases[0].steps[0].data, [1, 2]);
});

test("duplicate requirement codes fail without a problems channel", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-req-review-"));
    const header = "| Code | Requirement | Role | Screen | Check |\n| --- | --- | --- | --- | --- |\n";
    writeFileSync(join(dir, "a.md"), `${header}| \`DEMO-LOGIN-01\` | First | user | /a | UI |\n`);
    writeFileSync(join(dir, "b.md"), `${header}| \`DEMO-LOGIN-01\` | Second | user | /b | UI |\n`);
    assert.throws(() => readRequirements(dir), /duplicate requirement/);
    const problems: string[] = [];
    readRequirements(dir, { problems });
    assert.equal(problems.length, 1);
});