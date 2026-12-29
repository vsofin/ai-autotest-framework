import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { analyzeCode } from "../src/code-lint.js";
import { renderGraphPageStub, renderSpec } from "../src/codegen.js";
import { Data, GENERATORS } from "../src/data.js";
import { runChain, trackCleanup, waitUntil } from "../src/step.js";
import { parseTextModelFile } from "../src/text-model.js";

test("Data.uuid and Data.unique generate unique values", () => {
    assert.equal(GENERATORS.has("uuid"), true);
    assert.equal(GENERATORS.has("unique"), true);
    assert.match(Data.uuid(), /^[0-9a-f-]{36}$/);
    const value = Data.unique("default/hm");
    assert.ok(value.startsWith("default/hm-"));
});

test("structured data is parsed and rendered into the spec", () => {
    const parsed = parseTextModelFile(
        '# table: demo\nrole: user\npath: Demo (/demo)\n\n## tc1: Structured [DEMO-TEST-01]\n- do it | {"timeout": 10, "items": [1, 2]}\n  => done [DEMO-TEST-01]\n',
        "demo.model.md",
    );
    assert.deepEqual(parsed.problems, []);
    const step = parsed.cases[0].steps[0];
    assert.deepEqual(step.data, { timeout: 10, items: [1, 2] });
    const spec = renderSpec(parsed.table!, parsed.cases, {
        projectName: "p",
        paths: {} as never,
        roles: [{ sheet: "User", reqRole: "user", fixture: "page" }],
        runtime: {
            fixturesImport: "../fixtures",
            openImport: { from: "../page", fn: "open" },
            stepImport: "../step",
            dataImport: "../data",
            pageImport: "../page",
            baseFixtures: ["page"],
        },
        modelSource: { kind: "text", load: () => ({ model: { format: "text", tables: [], tc: [] }, problems: [] }) },
        app: { extractRoutes: () => [], extractTestIds: () => new Map() },
    });
    assert.ok(spec.includes('"timeout":10') || spec.includes('"timeout": 10'));
});

test("runChain isolates failures, aggregates them and cleans up", async () => {
    const calls: string[] = [];
    const actions = new Map<string, any>([
        ["fail", async () => { throw new Error("boom"); }],
        ["ok", async (ctx: Record<string, unknown>) => {
            calls.push("ok");
            trackCleanup(ctx, () => calls.push("cleanup"));
        }],
    ]);
    await assert.rejects(
        () =>
            runChain(
                {
                    segments: [
                        { name: "s1", steps: [{ text: "fail", expects: [] }] },
                        { name: "s2", steps: [{ text: "ok", expects: [] }] },
                    ],
                },
                { actions, checks: new Map(), page: {} },
            ),
        /chain segment\(s\) failed/,
    );
    assert.deepEqual(calls, ["ok", "cleanup"]);
});

test("waitUntil polls a predicate and fails on timeout", async () => {
    let attempts = 0;
    const value = await waitUntil(() => (++attempts >= 3 ? "ready" : false), { timeout: 1, interval: 0.01 });
    assert.equal(value, "ready");
    await assert.rejects(
        () => waitUntil(() => false, { timeout: 0.02, interval: 0.005 }),
        /condition was not met/,
    );
});

test("graph navigation stub is generated from node metadata", () => {
    const graph = {
        id: "vadc",
        start: "root",
        afterAuth: "dashboard",
        nodes: [
            { id: "root", title: "Root", url: "/", menu: "" },
            { id: "dashboard", title: "Dashboard", url: "/dashboard", menu: "Dashboard" },
            { id: "direct", title: "Direct", url: "/direct", menu: "", menuSource: false },
        ],
        edges: [
            {
                id: "root-to-dashboard",
                source: "root",
                target: "dashboard",
                steps: [{
                    text: "open Dashboard",
                    id: "open-menu-dashboard",
                    expects: [{ text: "Dashboard opened", id: "page-dashboard-opened" }],
                }],
            },
            {
                id: "root-to-direct",
                source: "root",
                target: "direct",
                steps: [{
                    text: "open Direct",
                    id: "open-page-direct",
                    expects: [{ text: "Direct opened", id: "page-direct-opened" }],
                }],
            },
        ],
    };
    const stub = renderGraphPageStub(graph as never, {
        runtime: {
            fixturesImport: "../fixtures",
            openImport: { from: "../page", fn: "open" },
            pageImport: "ai-autotest-framework/runtime",
            stepImport: "ai-autotest-framework/runtime",
            graphNavigation: { urlAliases: { dashboard: ["/", "/dashboard"] } },
        },
    } as never);
    assert.ok(stub.includes("graphOpenMenu"));
    assert.ok(stub.includes("graphOpenPage"));
    assert.ok(stub.includes("graphExpectPage"));
});

test("code lint detects fixed sleeps and weak literal checks", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-code-lint-"));
    const pages = join(dir, "pages");
    mkdirSync(pages);
    writeFileSync(
        join(pages, "demo.ts"),
        'action("slow", async (ctx) => { await ctx.page.waitForTimeout(100); });\n' +
            'check("weak", async (ctx) => { assert.ok((await ctx.page.locator("body").innerText()).includes("field")); });\n',
    );
    const findings = analyzeCode({ paths: { pagesDir: pages } } as never);
    assert.deepEqual(new Set(findings.map((item) => item.rule)), new Set(["forbidden-sleep", "weak-literal-check"]));
});
