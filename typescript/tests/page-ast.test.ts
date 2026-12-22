import assert from "node:assert/strict";
import test from "node:test";

import { analyzePageObject } from "../src/page-ast.js";

const HEADER = [
    "import { definePage } from 'ai-autotest-framework/runtime';",
    "export const { actions, checks, action, check } = definePage();",
    "",
].join("\n");

test("an empty expect* helper does not count as an assertion", () => {
    const source = [
        HEADER,
        "function expectReady() { return true; }",
        "check('ready', async () => { expectReady(); });",
        "",
    ].join("\n");
    const analysis = analyzePageObject(source);
    assert.equal(analysis.checks.get("ready")?.status, "weak");
    assert.equal(analysis.checks.get("ready")?.assertions, 0);
});

test("a helper with a real expect makes the check implemented", () => {
    const source = [
        HEADER,
        "async function expectDashboard(ctx) { await expect(ctx.page).toBeVisible(); }",
        "check('ready', async (ctx) => { await expectDashboard(ctx); });",
        "",
    ].join("\n");
    const analysis = analyzePageObject(source);
    assert.equal(analysis.checks.get("ready")?.status, "implemented");
    assert.equal(analysis.checks.get("ready")?.assertions, 1);
});

test("assertions inside a nested function are not counted", () => {
    const source = [
        HEADER,
        "check('ready', async (ctx) => { const later = () => expect(ctx.page).toBeVisible(); });",
        "",
    ].join("\n");
    const analysis = analyzePageObject(source);
    assert.equal(analysis.checks.get("ready")?.status, "weak");
    assert.equal(analysis.checks.get("ready")?.assertions, 0);
});
