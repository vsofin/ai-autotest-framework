import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Data, StateRef, resolveData } from "../src/data.js";
import { duplicatePageKeys } from "../src/page-ast.js";
import { definePage } from "../src/runtime.js";
import { runCase, runChain } from "../src/step.js";
import { loadTextModelDir, parseTextModelFile } from "../src/text-model.js";
import { extractObligations, obligationSignal } from "../src/utr-obligations.js";
import type { UtrConfig } from "../src/types.js";

function modelDir(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "atf-e2e-"));
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text, "utf8");
    return dir;
}

test("standalone: false skips standalone execution but keeps link chain", () => {
    const dir = modelDir({
        "demo.graph.md": [
            "# graph: demo",
            "start: root",
            "## node: root",
            "title: Root",
            "url: /",
            "menu: Dashboard",
            "## node: target",
            "title: Target",
            "url: /target",
            "menu: Target",
        ].join("\n"),
        "source.model.md": [
            "# table: source",
            "role: user",
            "node: root",
            "kind: positive",
            "## tc1: Source [DEMO-E2E-01]",
            "- open",
            "  => ok [DEMO-E2E-01]",
            "  -> link: target | target.tc1",
        ].join("\n"),
        "target.model.md": [
            "# table: target",
            "role: user",
            "node: target",
            "kind: positive",
            "standalone: false",
            "## tc1: Target [DEMO-E2E-02]",
            "- check",
            "  => visible [DEMO-E2E-02]",
        ].join("\n"),
    });
    const loaded = loadTextModelDir(dir, { options: { graph: { requireKindPairs: false, allowStartTables: true } } });
    assert.deepEqual(loaded.problems, []);
    assert.equal(loaded.model.tables.find((t) => t.id === "target")?.standalone, false);
    const executions = loaded.model.executions ?? [];
    const targetExecutions = executions.filter((e) => e.segments.some((segment) => segment.caseId === "target.tc1"));
    assert.ok(targetExecutions.length > 0);
    assert.ok(targetExecutions.every((e) => e.segments.length > 1));
    assert.equal(executions.length, 1);
});

test("standalone directive round-trips", () => {
    const parsed = parseTextModelFile(
        "# table: demo\nrole: user\nstandalone: false\n\n## tc1: Case [DEMO-E2E-01]\nstandalone: true\n- step\n  => ok [DEMO-E2E-01]\n",
        "demo.model.md",
    );
    assert.deepEqual(parsed.problems, []);
    assert.equal(parsed.table?.standalone, false);
    assert.equal(parsed.cases[0].standalone, true);
});

test("Data.ref and dict state references resolve in runtime", async () => {
    assert.ok(Data.ref("name") instanceof StateRef);
    const seen: unknown[] = [];
    await runCase(
        {
            steps: [
                { text: "set", expects: [] },
                { text: "use", data: Data.ref("name"), expects: [] },
                { text: "use-dict", data: { Name: { $state: "name" }, Other: [Data.ref("name")] }, expects: [] },
            ],
        },
        {
            page: null,
            actions: new Map([
                ["set", (ctx: any) => { ctx.setState("name", "default/e2e-demo"); }],
                ["use", (_ctx: any, data: unknown) => { seen.push(data); }],
                ["use-dict", (_ctx: any, data: unknown) => { seen.push(data); }],
            ]),
            checks: new Map(),
        },
    );
    assert.deepEqual(seen, [
        "default/e2e-demo",
        { Name: "default/e2e-demo", Other: ["default/e2e-demo"] },
    ]);
    assert.deepEqual(resolveData({ x: { $ref: "name" } }, { name: "v" }), { x: "v" });
});

test("duplicate Page Object keys are reported and rejected by definePage", () => {
    const source = [
        "export const { actions, checks, action, check } = definePage();",
        "action('same', () => {});",
        "action('same', () => {});",
    ].join("\n");
    assert.deepEqual(duplicatePageKeys(source), ["action:same"]);
    const registry = definePage();
    registry.action("k", () => {});
    assert.throws(() => registry.action("k", () => {}), /duplicate action/);
    registry.check("c", () => {});
    assert.throws(() => registry.check("c", () => {}), /duplicate check/);
});

test("links from a direct page get a synthesized open-page edge", () => {
    const dir = modelDir({
        "demo.graph.md": [
            "# graph: demo",
            "start: direct",
            "## node: direct",
            "title: Direct",
            "url: /direct",
            "menu-source: false",
            "## node: target",
            "title: Target",
            "url: /target",
            "menu: Target",
        ].join("\n"),
        "direct.model.md": [
            "# table: direct",
            "role: user",
            "node: direct",
            "kind: positive",
            "## tc1: Direct [DEMO-E2E-01]",
            "- open",
            "  => ok [DEMO-E2E-01]",
            "  -> link: target | target.tc1",
        ].join("\n"),
        "target.model.md": [
            "# table: target",
            "role: user",
            "node: target",
            "kind: positive",
            "standalone: false",
            "## tc1: Target [DEMO-E2E-02]",
            "- check",
            "  => visible [DEMO-E2E-02]",
        ].join("\n"),
    });
    const loaded = loadTextModelDir(dir, { options: { graph: { requireKindPairs: false, allowStartTables: true } } });
    assert.deepEqual(loaded.problems, []);
    assert.ok(loaded.model.graph?.edges.some((edge) => edge.id === "direct-direct-target"));
    const chain = loaded.model.executions?.find((e) => e.segments.length > 1);
    assert.ok(chain?.segments[1].routeSteps.some((step) => step.id === "open-page-target"));
});

test("Russian obligation ruleset is explicitly selectable", () => {
    assert.deepEqual(extractObligations("Гость не может открыть раздел."), []);
    const config = { obligationRuleset: "ru-utr" as const };
    const negative = extractObligations("Гость не может открыть раздел.", config);
    assert.equal(negative[0]?.kind, "negative");
    assert.equal(obligationSignal(negative[0], "раздел недоступен", config), true);
    assert.ok(extractObligations("Длина имени от 2 до 40 символов.", config).some((o) => o.kind === "boundary"));
    assert.ok(extractObligations('Режим "A" или "B".', config).some((o) => o.kind === "branches"));
});

test("link-only is the inverse of standalone", () => {
    const parsed = parseTextModelFile(
        "# table: demo\nrole: user\nlink-only: true\n\n## tc1: Case [DEMO-E2E-01]\nlink-only: false\n- step\n  => ok [DEMO-E2E-01]\n",
        "demo.model.md",
    );
    assert.deepEqual(parsed.problems, []);
    assert.equal(parsed.table?.standalone, false);
    assert.equal(parsed.cases[0].standalone, true);
});

test("standalone: false without a link target is a problem", () => {
    const dir = modelDir({
        "demo.graph.md": [
            "# graph: demo",
            "start: root",
            "## node: root",
            "title: Root",
            "url: /",
            "menu: Dashboard",
        ].join("\n"),
        "solo.model.md": [
            "# table: solo",
            "role: user",
            "node: root",
            "kind: positive",
            "standalone: false",
            "## tc1: Solo [DEMO-E2E-01]",
            "- open",
            "  => ok [DEMO-E2E-01]",
        ].join("\n"),
    });
    const loaded = loadTextModelDir(dir, { options: { graph: { requireKindPairs: false, allowStartTables: true } } });
    assert.ok(loaded.problems.some((problem) => problem.includes("standalone: false") && problem.includes("solo.tc1")));
    assert.equal(loaded.model.executions?.length ?? 0, 0);
});

test("standalone: false without a graph is a problem", () => {
    const dir = modelDir({
        "solo.model.md": [
            "# table: solo",
            "role: user",
            "standalone: false",
            "## tc1: Solo [DEMO-E2E-01]",
            "- open",
            "  => ok [DEMO-E2E-01]",
        ].join("\n"),
    });
    const loaded = loadTextModelDir(dir, {});
    assert.ok(loaded.problems.some((problem) => problem.includes("standalone: false") && problem.includes("solo")));
});

test("resolveData keeps non-plain objects intact", () => {
    const date = new Date(0);
    const map = new Map([["a", 1]]);
    const resolved = resolveData({ d: date, m: map, r: Data.ref("name") }, { name: "v" }) as Record<string, unknown>;
    assert.equal(resolved.d, date);
    assert.equal(resolved.m, map);
    assert.equal(resolved.r, "v");
});

test("duplicate keys count every decorator", () => {
    const source = [
        "class P {",
        '  @action("k")',
        '  @check("k")',
        "  m1() {}",
        '  @action("k")',
        '  @check("k")',
        "  m2() {}",
        "}",
    ].join("\n");
    assert.deepEqual(duplicatePageKeys(source), ["action:k", "check:k"]);
});

test("Russian negative signal ignores a bare negation", () => {
    const config = { obligationRuleset: "ru-utr" as const };
    const negative = extractObligations("Гость не может открыть раздел.", config);
    assert.equal(negative[0]?.kind, "negative");
    assert.equal(obligationSignal(negative[0], "пользователь не авторизован", config), false);
    assert.equal(obligationSignal(negative[0], "раздел недоступен", config), true);
});

test("obligationRuleset auto follows utr.lint.ruleset", () => {
    const text = "Гость не может открыть раздел.";
    const english: UtrConfig = { obligationRuleset: "auto", lint: { ruleset: "ste100" } };
    const russian: UtrConfig = { obligationRuleset: "auto", lint: { ruleset: "ru-utr" } };
    assert.deepEqual(extractObligations(text, english), []);
    assert.equal(extractObligations(text, russian)[0]?.kind, "negative");
    assert.equal(extractObligations(text, { obligationRuleset: "ru" })[0]?.kind, "negative");
});

test("state references resolve across chain segments and report missing keys", async () => {
    const seen: unknown[] = [];
    await runChain(
        {
            segments: [
                { name: "first", steps: [{ text: "set", expects: [] }] },
                { name: "second", steps: [{ text: "use", data: Data.ref("name"), expects: [] }] },
            ],
        },
        {
            page: null,
            actions: new Map([
                ["set", (ctx: any) => { ctx.setState("name", "chain-value"); }],
                ["use", (_ctx: any, data: unknown) => { seen.push(data); }],
            ]),
            checks: new Map(),
        },
    );
    assert.deepEqual(seen, ["chain-value"]);
    assert.throws(() => resolveData(Data.ref("missing"), {}), /ATF state key "missing" is not set/);
});
