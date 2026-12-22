import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { analyzeCompleteness } from "../src/completeness.js";
import { analyzePageObject } from "../src/page-ast.js";
import { readEpicCatalog, readRequirements } from "../src/requirements.js";
import { runCoreCheck } from "../src/runner.js";
import type { TestIdPolicy } from "../src/testid-gate.js";
import type { ModelCase, ModelTable, ProjectConfig, TestModel } from "../src/types.js";

const table: ModelTable = {
    id: "auth.login",
    title: "Auth login",
    sheet: "guest",
    epics: ["AUTH"],
    features: ["LOGIN"],
    roles: ["guest"],
    tags: [],
    path: [],
    states: [{ title: "Login", url: "/login" }],
};

const modelCase: ModelCase = {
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
};

const model: TestModel = { format: "text", tables: [table], tc: [modelCase] };

const REQUIREMENTS_INDEX = [
    "# Requirements catalog",
    "",
    "| Epic | Code | Features |",
    "| --- | --- | --- |",
    "| Authentication | `AUTH` | `LOGIN` Sign-in |",
    "",
].join("\n");

const REQUIREMENTS = [
    "# Authentication",
    "",
    "| Code | Requirement | Role | Screen | Check |",
    "| --- | --- | --- | --- | --- |",
    "| `AUTH-LOGIN-01` | A guest signs in with an email and a password. | guest | /login | UI |",
    "",
].join("\n");

const PAGE_HEADER = [
    "import { definePage } from 'ai-autotest-framework/runtime';",
    "",
    "export const { actions, checks, action, check } = definePage();",
    "",
].join("\n");

const STUB_PAGE = [
    PAGE_HEADER,
    "action('open-login-page', async () => { throw new NotImplemented('open login page'); });",
    "check('login-form-is-visible', async () => { throw new NotImplemented('login form is visible'); });",
    "",
].join("\n");

const WEAK_PAGE = [
    PAGE_HEADER,
    "action('open-login-page', async (ctx) => { await ctx.page.goto('/login'); });",
    "check('login-form-is-visible', async (ctx) => { await ctx.page.waitForSelector('#login'); });",
    "",
].join("\n");

const IMPLEMENTED_PAGE = [
    PAGE_HEADER,
    "action('open-login-page', async (ctx) => { await ctx.page.goto('/login'); });",
    "check('login-form-is-visible', async (ctx) => { expect(await ctx.page.isVisible('#login')).toBe(true); });",
    "",
].join("\n");

function makeProject(pageSource: string): ProjectConfig {
    const root = mkdtempSync(join(tmpdir(), "atf-gate-"));
    const requirementsDir = join(root, "docs", "requirements");
    const specsDir = join(root, "e2e", "specs");
    const pagesDir = join(root, "e2e", "pages");
    mkdirSync(requirementsDir, { recursive: true });
    mkdirSync(specsDir, { recursive: true });
    mkdirSync(pagesDir, { recursive: true });
    writeFileSync(join(requirementsDir, "index.md"), REQUIREMENTS_INDEX, "utf8");
    writeFileSync(join(requirementsDir, "auth.md"), REQUIREMENTS, "utf8");
    writeFileSync(join(pagesDir, "auth.login.ts"), pageSource, "utf8");
    return {
        projectName: "gate",
        paths: {
            root,
            e2eDir: join(root, "e2e"),
            requirementsDir,
            requirementsIndex: join(requirementsDir, "index.md"),
            specsDir,
            pagesDir,
            testIdScanDirs: [],
        },
        roles: [{ sheet: "Guest", reqRole: "guest", fixture: "guest" }],
        runtime: {
            fixturesImport: "../fixtures",
            openImport: { from: "../page", fn: "open" },
            baseFixtures: ["page"],
        },
        modelSource: { kind: "text", load: () => ({ model, problems: [] }) },
        app: { extractRoutes: () => [], extractTestIds: () => new Map() },
    };
}

const gateProblems = (problems: string[]): string[] =>
    problems.filter((problem) => /not implemented|weak check|stubs/.test(problem));

test("runCoreCheck fails when every Page Object entry is a stub", () => {
    const result = runCoreCheck(makeProject(STUB_PAGE), { verifyCode: false });
    assert.equal(result.ok, false);
    assert.equal(result.summary.automatedFull, 0);
    assert.ok(
        result.problems.includes(
            "AUTH-LOGIN-01: Page Object action is not implemented (auth.login:open-login-page)",
        ),
    );
    assert.ok(
        result.problems.includes(
            "AUTH-LOGIN-01: Page Object check is not implemented (auth.login:login-form-is-visible)",
        ),
    );
});

test("runCoreCheck reports a check without expect as a weak check", () => {
    const result = runCoreCheck(makeProject(WEAK_PAGE), { verifyCode: false });
    assert.equal(result.ok, false);
    assert.equal(result.summary.weakChecks, 1);
    assert.ok(
        result.problems.includes(
            "AUTH-LOGIN-01: weak check without a real expect (auth.login:login-form-is-visible)",
        ),
    );
});

test("runCoreCheck counts a fully implemented Page Object as automated", () => {
    const result = runCoreCheck(makeProject(IMPLEMENTED_PAGE), { verifyCode: false });
    assert.equal(result.summary.automatedFull, 1);
    assert.deepEqual(gateProblems(result.problems), []);
});

test("analyzeCompleteness turns stub cases into issues and hard defects", () => {
    const config = makeProject(STUB_PAGE);
    const policy: TestIdPolicy = { version: 1, legacy: [], allowed: {} };
    const report = analyzeCompleteness({
        requirements: readRequirements(config.paths.requirementsDir, {
            catalog: readEpicCatalog(config.paths.requirementsIndex),
        }),
        model,
        pages: new Map([["auth.login", analyzePageObject(STUB_PAGE)]]),
        deferred: new Set<string>(),
        unitRefs: new Map(),
        appRoutes: [],
        appTestIds: new Map(),
        usedTestIds: new Set<string>(),
        testIdPolicy: policy,
    });
    const expected =
        "AUTH-LOGIN-01: Page Object stubs in cases: auth.login.tc1 " +
        "(action:open-login-page, check:login-form-is-visible)";
    assert.ok(report.summary.hardDefects.includes(expected));
    assert.equal(report.summary.stubCasesCount, 1);
    assert.equal(report.summary.requirementsWithStubs, 1);
    assert.ok(report.rows[0].issues.includes(expected));
});

test("runCoreCheck rejects an app adapter with a wrong return type", () => {
    const config = makeProject(IMPLEMENTED_PAGE);
    const broken: ProjectConfig = {
        ...config,
        app: {
            extractRoutes: () => "nope" as unknown as string[],
            extractTestIds: () => new Map(),
        },
    };
    assert.throws(() => runCoreCheck(broken, { verifyCode: false }), /extractRoutes/);
});
