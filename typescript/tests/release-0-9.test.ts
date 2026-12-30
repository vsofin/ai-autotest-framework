import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { renderGraphSpec, renderSpec } from "../src/codegen.js";
import { analyzeCompleteness } from "../src/completeness.js";
import { caseToken, createData, enterCase } from "../src/data.js";
import { caseStates, graphPageForCase } from "../src/graph.js";
import { analyzePageObject } from "../src/page-ast.js";
import { runCase, runChain, StepSkipped } from "../src/step.js";
import { emptyPolicy } from "../src/testid-gate.js";
import { loadTextModelDir, parseTextModelFile } from "../src/text-model.js";
import type { ProjectConfig } from "../src/types.js";

const GRAPH = [
    "# graph: app",
    "start: root",
    "",
    "## node: root",
    "title: Root",
    "url: /",
    "",
    "## node: dashboard",
    "title: Dashboard",
    "url: /dashboard",
    "menu: Dashboard",
    "allow-single-kind: true",
    "",
    "## node: target",
    "title: Target",
    "url: /target",
    "menu: Target",
    "allow-single-kind: true",
    "",
].join("\n");

function table(id: string, lines: string[], node: string | null = "dashboard"): string {
    const header = [`# table: ${id}`, `title: ${id}`, "role: user"];
    if (node !== null) header.push(`node: ${node}`, "kind: positive");
    return [...header, "", ...lines, ""].join("\n");
}

function config(dir: string, runtime: Record<string, unknown> = {}): ProjectConfig {
    return {
        projectName: "test",
        paths: {
            root: dir,
            e2eDir: dir,
            requirementsDir: dir,
            requirementsIndex: join(dir, "index.md"),
            specsDir: join(dir, "specs"),
            pagesDir: join(dir, "pages"),
            testIdScanDirs: [],
        },
        roles: [{ sheet: "User", reqRole: "user", fixture: "user" }],
        runtime: {
            fixturesImport: "fixtures",
            openImport: { from: "page", fn: "open" },
            stepImport: "runtime",
            dataImport: "runtime",
            pageImport: "runtime",
            baseFixtures: ["page"],
            ...runtime,
        },
        modelSource: { kind: "text", load: () => ({ model: { format: "text", tables: [], tc: [] }, problems: [] }) },
        app: { extractRoutes: () => [], extractTestIds: () => new Map() },
    } as unknown as ProjectConfig;
}

test("Data.caseToken is stable within a case and changes across cases", () => {
    const data = createData();
    data.enterCase("demo.tc1");
    const first = data.caseToken("default/tr");
    assert.match(first, /^default\/tr-[0-9a-f]{8}$/);
    assert.equal(data.caseToken("default/tr"), first);
    assert.equal(data.caseToken("other"), `other-${first.split("-").at(-1)}`);
    data.enterCase("demo.tc2");
    assert.notEqual(data.caseToken("default/tr"), first);
    const other = createData();
    enterCase("demo.tc3");
    const shared = caseToken("shared");
    assert.equal(other.caseToken("shared"), shared);
    assert.equal(data.caseToken("shared"), shared);
});

test("Data.caseToken scope is isolated between concurrent async cases", async () => {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const run = async (id: string, delays: number[]) => {
        enterCase(id);
        const before = caseToken("concurrent");
        for (const delay of delays) {
            await sleep(delay);
            assert.equal(caseToken("concurrent"), before);
        }
        return before;
    };
    const [first, second] = await Promise.all([run("demo.a", [20, 20]), run("demo.b", [5, 25])]);
    assert.notEqual(first, second);
});

test("inline assertion marker recognizes wrapper calls", () => {
    const source = `
import { check } from "./runtime";
function call(ctx: any) { return false; }
check("wrapped", (ctx: any) => {
    call(ctx); // atf: assertion
});
check("weak", (ctx: any) => {
    call(ctx);
});
`;
    const analysis = analyzePageObject(source);
    assert.equal(analysis.checks.get("wrapped")?.status, "implemented");
    assert.equal(analysis.checks.get("weak")?.status, "weak");
});

test("inline assertion marker ignores strings and handles multiline calls", () => {
    const source = `
import { check } from "./runtime";
function call(ctx: any, text = "") { return false; }
check("string-only", (ctx: any) => {
    call(ctx, "# atf: assertion");
});
check("string-js", (ctx: any) => {
    call(ctx, "// atf: assertion");
});
check("multi-line", (ctx: any) => {
    call(
        ctx,
        "x",
    ); // atf: assertion
});
check("weak", (ctx: any) => {
    call(ctx);
});
`;
    const analysis = analyzePageObject(source);
    assert.equal(analysis.checks.get("string-only")?.status, "weak");
    assert.equal(analysis.checks.get("string-js")?.status, "weak");
    assert.equal(analysis.checks.get("multi-line")?.status, "implemented");
    assert.equal(analysis.checks.get("weak")?.status, "weak");
});

test("empty table metadata is reported", () => {
    for (const field of ["screens", "fixtures", "markers"]) {
        const parsed = parseTextModelFile(
            "# table: demo\n" +
                "role: user\n" +
                "path: /demo\n" +
                `${field}:\n` +
                "\n" +
                "## tc1: Case [DEMO-TEST-01]\n" +
                "- do it\n" +
                "  => done [DEMO-TEST-01]\n",
            "demo.model.md",
        );
        assert.ok(parsed.problems.some((problem) => problem.includes(`table ${field} is empty`)));
    }
});

test("runCase skip cleans resources and throws StepSkipped", async () => {
    const events: string[] = [];
    const actions = new Map([
        [
            "act",
            (ctx: any) => {
                ctx.trackCleanup(() => events.push("cleanup"));
                ctx.skip("traffic unavailable");
            },
        ],
    ]);
    await assert.rejects(
        () => runCase({ steps: [{ text: "act", expects: [] }] }, { actions, checks: new Map(), page: {} }),
        (error: unknown) => error instanceof StepSkipped && /traffic unavailable/.test(error.reason),
    );
    assert.deepEqual(events, ["cleanup"]);
});

test("runChain skips a segment and still runs the rest", async () => {
    const calls: string[] = [];
    const actions = new Map<string, (ctx: any) => void>([
        [
            "skip",
            (ctx: any) => {
                calls.push("skip");
                ctx.skip("no infrastructure");
            },
        ],
        ["ok", () => calls.push("ok")],
    ]);
    const data = {
        segments: [
            { name: "s1", steps: [{ text: "skip", expects: [] }] },
            { name: "s2", steps: [{ text: "ok", expects: [] }] },
        ],
    };
    await assert.rejects(
        () => runChain(data, { actions, checks: new Map(), page: {} }),
        (error: unknown) => error instanceof StepSkipped && /chain segment\(s\) skipped/.test(error.reason),
    );
    assert.deepEqual(calls, ["skip", "ok"]);
});

test("attach helpers forward content and options to the attach callback", async () => {
    const calls: Array<{ name: string; content: string | Buffer; options?: Record<string, string> }> = [];
    const actions = new Map([
        [
            "attach",
            async (ctx: any) => {
                await ctx.attachText("raw", "hello");
                await ctx.attachJson("payload", { a: 1 });
                await ctx.attachBytes("image", new Uint8Array([1, 2]), { contentType: "image/png" });
                await ctx.attachText("markdown", "**hi**", { contentType: "text/markdown", fileExtension: "md" });
            },
        ],
    ]);
    await runCase(
        { steps: [{ text: "attach", expects: [] }] },
        {
            actions,
            checks: new Map(),
            page: {},
            attach: (name: string, content: string | Buffer, options: { contentType: string; fileExtension?: string }) => {
                calls.push({ name, content, options });
            },
        },
    );
    assert.equal(calls[0].content, "hello");
    assert.equal(calls[0].options?.contentType, "text/plain");
    assert.equal(calls[0].options?.fileExtension, "txt");
    assert.equal(calls[1].options?.contentType, "application/json");
    assert.match(String(calls[1].content), /"a": 1/);
    assert.equal(calls[2].options?.contentType, "image/png");
    assert.equal(Buffer.isBuffer(calls[2].content), true);
    assert.deepEqual([...(calls[2].content as Buffer)], [1, 2]);
    assert.equal(calls[3].options?.contentType, "text/markdown");
    assert.equal(calls[3].options?.fileExtension, "md");
});

test("attach helpers survive unserializable JSON and failing attach callbacks", async () => {
    const calls: Array<{ name: string; content: string; options?: Record<string, string> }> = [];
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const actions = new Map([
        [
            "attach",
            async (ctx: any) => {
                await ctx.attachJson("circular", circular);
                await ctx.attachJson("bigint", { value: 10n });
                await ctx.attachText("after", "still works");
            },
        ],
    ]);
    await runCase(
        { steps: [{ text: "attach", expects: [] }] },
        {
            actions,
            checks: new Map(),
            page: {},
            attach: (name: string, content: string | Buffer, options: { contentType: string }) => {
                calls.push({ name, content: String(content), options });
            },
        },
    );
    assert.equal(calls.length, 3);
    assert.match(calls[0].content, /\[Circular\]/);
    assert.match(calls[1].content, /"value": "10"/);
    assert.equal(calls[2].name, "after");

    await runCase(
        { steps: [{ text: "attach", expects: [] }] },
        {
            actions: new Map([
                [
                    "attach",
                    async (ctx: any) => {
                        await ctx.attachText("x", "y");
                    },
                ],
            ]),
            checks: new Map(),
            page: {},
            attach: () => {
                throw new Error("attachment failed");
            },
        },
    );
});

test("flow table without node uses screens and keeps table fixtures and markers", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-flow-"));
    writeFileSync(join(dir, "app.graph.md"), GRAPH);
    writeFileSync(
        join(dir, "flow.model.md"),
        table(
            "flow",
            [
                "screens: /services, /target-groups",
                "fixtures: traffic",
                "markers: flow_marker",
                "",
                "## tc1: Flow [APP-FLOW-01]",
                "- prepare flow",
                "  => flow works [APP-FLOW-01]",
            ],
            null,
        ),
    );
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    const flow = loaded.model.tables.find((item) => item.id === "flow")!;
    assert.equal(flow.node, null);
    assert.deepEqual(flow.screens, ["/services", "/target-groups"]);
    assert.deepEqual(loaded.model.executions, []);
    const spec = renderSpec(
        flow,
        loaded.model.tc.filter((item) => item.table === "flow"),
        config(dir),
    );
    assert.match(spec, /def|async \(\{ page, traffic/);
    assert.ok(spec.includes("flow_marker"));
    assert.ok(!spec.includes("open-menu-"));
    assert.ok(spec.includes('enterCase("flow.tc1");'));
    assert.ok(!spec.includes("Data.enterCase"));
});

test("chain unions table fixtures and markers across tables", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-chain-"));
    writeFileSync(join(dir, "app.graph.md"), GRAPH);
    writeFileSync(
        join(dir, "a.model.md"),
        table("source", [
            "fixtures: source_fx",
            "",
            "## tc1: Source [APP-SOURCE-01]",
            "- open source",
            "  => source shown [APP-SOURCE-01]",
            "  -> link: target | target.tc1",
        ]),
    );
    writeFileSync(
        join(dir, "b.model.md"),
        table(
            "target",
            [
                "fixtures: target_fx",
                "markers: target_marker",
                "",
                "## tc1: Target [APP-TARGET-01]",
                "markers: case_marker",
                "- open target",
                "  => target shown [APP-TARGET-01]",
            ],
            "target",
        ),
    );
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    const source = loaded.model.tables.find((item) => item.id === "source")!;
    const executions = (loaded.model.executions ?? []).filter((item) => item.table === "source");
    const spec = renderGraphSpec(
        source,
        executions,
        loaded.model.graph!,
        loaded.model.tc,
        config(dir, { tableFixtures: { target: ["traffic"] }, tableMarkers: { target: ["traffic_marker"] } }),
        new Map(loaded.model.tables.map((item) => [item.id, item])),
    );
    const signature = spec.split("async ({ ")[1].split(" }")[0];
    assert.match(signature, /traffic/);
    assert.match(signature, /target_fx/);
    assert.match(signature, /source_fx/);
    assert.match(spec, /"@target_marker"/);
    assert.match(spec, /"@case_marker"/);
    assert.match(spec, /import \{ enterCase \} from "ai-autotest-framework\/runtime";/);
    assert.match(spec, /enterCase\("source\.tc1 → target\.tc1"\);/);
    assert.ok(!spec.includes("Data.enterCase"));
});

test("intermediate standalone:false link target does not start an extra chain", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-graph-"));
    writeFileSync(join(dir, "app.graph.md"), GRAPH);
    writeFileSync(
        join(dir, "a.model.md"),
        table("source", [
            "## tc1: Source [APP-SOURCE-01]",
            "- open source",
            "  => source shown [APP-SOURCE-01]",
            "  -> link: dashboard | middle.tc1",
        ]),
    );
    writeFileSync(
        join(dir, "b.model.md"),
        table("middle", [
            "## tc1: Middle [APP-MIDDLE-01]",
            "standalone: false",
            "- open middle",
            "  => middle shown [APP-MIDDLE-01]",
            "  -> link: target | target.tc1",
        ]),
    );
    writeFileSync(
        join(dir, "c.model.md"),
        table(
            "target",
            ["## tc1: Target [APP-TARGET-01]", "standalone: false", "- open target", "  => target shown [APP-TARGET-01]"],
            "target",
        ),
    );
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    assert.deepEqual(
        (loaded.model.executions ?? []).map((item) => item.sourceCase),
        ["source.tc1"],
    );
    assert.deepEqual(loaded.model.executions?.[0].caseIds, ["source.tc1", "middle.tc1", "target.tc1"]);
});

test("Data.caseToken structured data is parsed and codegen enters case scope", () => {
    const parsed = parseTextModelFile(
        "# table: demo\nrole: user\npath: Demo (/demo)\n\n" +
            "## tc1: Case [DEMO-TEST-01]\n" +
            '- create | {"name": "Data.caseToken(\'default/tr\')"}\n' +
            "  => created [DEMO-TEST-01]\n",
        "demo.model.md",
    );
    assert.deepEqual(parsed.problems, []);
    const spec = renderSpec(parsed.table!, parsed.cases, config(tmpdir()));
    assert.match(spec, /import \{ enterCase \} from "ai-autotest-framework\/runtime";/);
    assert.match(spec, /enterCase\("demo\.tc1"\);/);
    assert.ok(!spec.includes("Data.enterCase"));
    assert.match(spec, /Data\.caseToken\('default\/tr'\)/);
});

test("generated specs do not require enterCase from a custom data provider", () => {
    const parsed = parseTextModelFile(
        "# table: demo\nrole: user\npath: Demo (/demo)\n\n" +
            "## tc1: Case [DEMO-TEST-01]\n" +
            "- fill | Data.email()\n" +
            "  => done [DEMO-TEST-01]\n",
        "demo.model.md",
    );
    assert.deepEqual(parsed.problems, []);
    const spec = renderSpec(parsed.table!, parsed.cases, config(tmpdir(), { dataImport: "../data" }));
    assert.match(spec, /import \{ Data \} from "\.\.\/data";/);
    assert.match(spec, /import \{ enterCase \} from "ai-autotest-framework\/runtime";/);
    assert.match(spec, /enterCase\("demo\.tc1"\);/);
    assert.ok(!spec.includes("Data.enterCase"));
});

test("explicit node:none and kind:none are flow tables outside the graph", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-flow-none-"));
    writeFileSync(join(dir, "app.graph.md"), GRAPH);
    writeFileSync(
        join(dir, "flow.model.md"),
        [
            "# table: flow",
            "title: flow",
            "role: user",
            "node: none",
            "kind: none",
            "screens: /flow-one, /flow-two",
            "",
            "## tc1: Flow [APP-FLOW-01]",
            "- prepare flow",
            "  => flow works [APP-FLOW-01]",
            "",
        ].join("\n"),
    );
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    const flow = loaded.model.tables.find((item) => item.id === "flow")!;
    assert.equal(flow.node, null);
    assert.ok(flow.kind == null);
    assert.deepEqual(flow.screens, ["/flow-one", "/flow-two"]);
    assert.deepEqual(loaded.model.executions, []);
    assert.deepEqual(graphPageForCase(loaded.model, "flow.tc1"), { graphId: null, pageId: null });
});

test("flow table screens feed reverse route coverage", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-flow-screens-"));
    writeFileSync(join(dir, "app.graph.md"), GRAPH);
    writeFileSync(
        join(dir, "flow.model.md"),
        [
            "# table: flow",
            "title: flow",
            "role: user",
            "node: none",
            "screens: /flow-one, /flow-two",
            "",
            "## tc1: Flow [APP-FLOW-01]",
            "- prepare flow",
            "  => flow works [APP-FLOW-01]",
            "",
        ].join("\n"),
    );
    const loaded = loadTextModelDir(dir);
    const report = analyzeCompleteness({
        requirements: new Map(),
        model: loaded.model,
        pages: new Map(),
        deferred: new Set(),
        unitRefs: new Map(),
        appRoutes: ["/flow-one", "/flow-two", "/unmodelled"],
        appTestIds: new Map(),
        usedTestIds: new Set(),
        testIdPolicy: emptyPolicy(),
    });
    assert.deepEqual(report.summary.routesWithoutModel, ["/unmodelled"]);
});

test("case-level fixtures and screens are applied to a flow table spec", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-flow-case-meta-"));
    writeFileSync(join(dir, "app.graph.md"), GRAPH);
    writeFileSync(
        join(dir, "flow.model.md"),
        [
            "# table: flow",
            "title: flow",
            "role: user",
            "node: none",
            "screens: /table-screen",
            "fixtures: table_fx",
            "",
            "## tc1: Flow [APP-FLOW-01]",
            "screens: /case-screen",
            "fixtures: case_fx",
            "- prepare flow",
            "  => flow works [APP-FLOW-01]",
            "",
        ].join("\n"),
    );
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    const flow = loaded.model.tables.find((item) => item.id === "flow")!;
    const flowCase = loaded.model.tc.find((item) => item.id === "flow.tc1")!;
    assert.deepEqual(flowCase.fixtures, ["case_fx"]);
    assert.deepEqual(flowCase.screens, ["/case-screen"]);
    assert.deepEqual(
        new Set(caseStates(loaded.model, "flow.tc1").map((state) => state.url)),
        new Set(["/table-screen", "/case-screen"]),
    );
    const spec = renderSpec(flow, [flowCase], config(dir));
    const signature = spec.split("async ({ ")[1].split(" }")[0];
    assert.match(signature, /table_fx/);
    assert.match(signature, /case_fx/);
    assert.match(spec, /enterCase\("flow\.tc1"\);/);
});
