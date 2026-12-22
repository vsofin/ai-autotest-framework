import assert from "node:assert/strict";
import test from "node:test";

import { renderSpec } from "../src/codegen.js";
import { notImplementedKeys } from "../src/results.js";
import { NotImplemented, runCase } from "../src/step.js";

test("runCase invokes actions and checks without a step callback", async () => {
    const calls: string[] = [];
    const actions = new Map([
        ["open-page", async () => { calls.push("action"); }],
    ]);
    const checks = new Map([
        ["page-visible", async () => { calls.push("check"); }],
    ]);
    await runCase(
        { steps: [{ text: "open page", data: null, expects: [{ text: "page visible" }] }] },
        { actions, checks, page: "PAGE" },
    );
    assert.deepEqual(calls, ["action", "check"]);
});

test("runCase wraps actions and expectations into provided steps", async () => {
    const events: string[] = [];
    const actions = new Map([["open-page", async (_ctx: unknown, data: unknown) => { events.push(`action:${data}`); }]]);
    const checks = new Map([["page-visible", async (_ctx: unknown, data: unknown) => { events.push(`check:${data}`); }]]);
    const step = async (name: string, body: () => Promise<void> | void) => {
        events.push(`step>${name}`);
        await body();
        events.push(`step<${name}`);
    };
    await runCase(
        {
            steps: [
                {
                    text: "open page",
                    data: "P",
                    expects: [{ text: "page visible", data: "C" }],
                },
            ],
        },
        { actions, checks, page: "PAGE", step },
    );
    assert.deepEqual(events, [
        "step>open page",
        "action:P",
        "step<open page",
        "step>page visible",
        "check:C",
        "step<page visible",
    ]);
});

test("runCase reports a missing page function as NotImplemented", async () => {
    await assert.rejects(
        () => runCase({ steps: [{ text: "missing", data: null, expects: [] }] }, { actions: new Map(), checks: new Map() }),
        NotImplemented,
    );
});

test("runCase forwards every fixture to the page functions", async () => {
    const contexts: Array<Record<string, unknown>> = [];
    const actions = new Map([
        ["open-page", async (ctx: Record<string, unknown>) => { contexts.push({ ...ctx }); }],
    ]);
    const checks = new Map([
        ["page-visible", async (ctx: Record<string, unknown>) => { contexts.push({ ...ctx }); }],
    ]);
    await runCase(
        { steps: [{ text: "open page", data: null, expects: [{ text: "page visible" }] }] },
        { actions, checks, page: "PAGE", guest: "GUEST", basePage: "BASE" },
    );
    assert.equal(contexts.length, 2);
    for (const context of contexts) {
        assert.equal(context.page, "PAGE");
        assert.equal(context.guest, "GUEST");
        assert.equal(context.basePage, "BASE");
        assert.equal("actions" in context, false);
        assert.equal("checks" in context, false);
        assert.equal("step" in context, false);
    }
});

test("renderSpec passes allure.step callback to runCase", () => {
    const spec = renderSpec(
        { id: "t", title: "T", sheet: "guest", epics: [], features: [], roles: ["guest"], tags: [], path: [] },
        [
            {
                id: "t.tc1",
                num: 1,
                table: "t",
                title: "Case",
                sheet: "guest",
                reqs: [],
                epics: [],
                features: [],
                stories: [],
                roles: ["guest"],
                tags: [],
                steps: [{ text: "open", expects: [] }],
            },
        ],
        {
            projectName: "p",
            paths: {} as never,
            roles: [{ sheet: "Guest", reqRole: "guest", fixture: "page" }],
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
        },
    );
    assert.match(spec, /step: \(name, body\) => allure\.step\(name, body\)/);
});

test("a missing page function carries the step key in the error message", async () => {
    await assert.rejects(
        () =>
            runCase(
                {
                    steps: [
                        {
                            text: "open page, then click",
                            data: null,
                            expects: [],
                        },
                    ],
                },
                { actions: new Map(), checks: new Map() },
            ),
        (error: unknown) => {
            assert.ok(error instanceof NotImplemented);
            assert.equal(error.message, "not implemented: open-page-then-click");
            return true;
        },
    );
    assert.deepEqual(
        notImplementedKeys({ statusDetails: { message: "not implemented: open-page-then-click" } }),
        ["open-page-then-click"],
    );
});

test("a missing check carries the expectation key in the error message", async () => {
    await assert.rejects(
        () =>
            runCase(
                {
                    steps: [
                        {
                            text: "open page",
                            data: null,
                            expects: [{ text: "dashboard, visible" }],
                        },
                    ],
                },
                {
                    actions: new Map([["open-page", async () => {}]]),
                    checks: new Map(),
                },
            ),
        (error: unknown) => {
            assert.ok(error instanceof NotImplemented);
            assert.equal(error.message, "not implemented: dashboard-visible");
            return true;
        },
    );
});
