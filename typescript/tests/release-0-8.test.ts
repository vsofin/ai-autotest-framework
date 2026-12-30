import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { normalizeRoute } from "../src/ts-app.js";
import { analyzeCode } from "../src/code-lint.js";
import { renderSpec } from "../src/codegen.js";
import { fixStandaloneTargets } from "../src/fixes.js";
import { parseGraphFile } from "../src/graph.js";
import { NestedTable, compactText, normText, pickOption } from "../src/nested.js";
import { diffModels, modelText } from "../src/model-view.js";
import { loadAssertionHelpers } from "../src/page-ast.js";
import { runCase } from "../src/step.js";
import { sameGeneratedText, sameText } from "../src/text.js";
import { containsDataCall, formatTextModelTable, parseTextModelFile } from "../src/text-model.js";
import { evaluateObligations, extractObligations, obligationSignal } from "../src/utr-obligations.js";

function tempDir(prefix: string): string {
    return mkdtempSync(join(tmpdir(), prefix));
}

test("structured Data calls are detected, validated and rendered inside JSON", () => {
    const source = [
        "# table: demo",
        "role: user",
        "",
        "## tc1: Create [DEMO-E2E-01]",
        '- create record | {"Name": "Data.unique(\'default/e2e\')", "Ref": "Data.ref(\'created\')"}',
        "  => record created [DEMO-E2E-01]",
    ].join("\n");
    const parsed = parseTextModelFile(source, "demo.model.md");
    assert.deepEqual(parsed.problems, []);
    const data = parsed.cases[0]?.steps[0]?.data;
    assert.equal(containsDataCall(data), true);
    assert.match(formatTextModelTable(parsed.table!, parsed.cases), /Data\.unique\('default\/e2e'\)/);
    const bad = parseTextModelFile(
        "# table: demo\nrole: user\n\n## tc1: Bad [DEMO-E2E-01]\n- step | {\"Name\": \"Data.missing()\"}\n  => ok [DEMO-E2E-01]\n",
        "demo.model.md",
    );
    assert.ok(bad.problems.some((problem) => problem.includes("unknown data generator Data.missing")));
});

test("save: metadata parses, round-trips and stores action result in state", async () => {
    const source = [
        "# table: demo",
        "role: user",
        "",
        "## tc1: Save [DEMO-E2E-01]",
        "- create record #create",
        "  save: created",
        "- verify record #verify",
        "  => record uses saved name [DEMO-E2E-01]",
    ].join("\n");
    const parsed = parseTextModelFile(source, "demo.model.md");
    assert.deepEqual(parsed.problems, []);
    assert.equal(parsed.cases[0]?.steps[0]?.save, "created");
    assert.match(formatTextModelTable(parsed.table!, parsed.cases), /  save: created/);
    const seen: unknown[] = [];
    await runCase(
        { steps: parsed.cases[0]!.steps as any },
        {
            page: undefined,
            actions: new Map<string, any>([["create", () => "default/e2e-created"], ["verify", () => undefined]]),
            checks: new Map<string, any>([["record-uses-saved-name", (ctx: any) => seen.push(ctx.getState("created"))]]),
        },
    );
    assert.deepEqual(seen, ["default/e2e-created"]);
    const spec = renderSpec(parsed.table!, parsed.cases, {
        projectName: "demo",
        paths: {
            root: "/project",
            e2eDir: "/project/e2e",
            requirementsDir: "/project/docs/requirements",
            requirementsIndex: "/project/docs/requirements/index.md",
            specsDir: "/project/e2e/specs",
            pagesDir: "/project/e2e/pages",
            testIdScanDirs: [],
        },
        roles: [{ sheet: "User", reqRole: "user", fixture: "page" }],
        runtime: { fixturesImport: "../fixtures", openImport: { from: "../page", fn: "open" }, baseFixtures: ["page"] },
    } as any);
    assert.match(spec, /save: "created"/);
});

test("save without a preceding step is a problem", () => {
    const parsed = parseTextModelFile(
        "# table: demo\nrole: user\n\n## tc1: Case [DEMO-E2E-01]\nsave: x\n- step\n  => ok [DEMO-E2E-01]\n",
        "demo.model.md",
    );
    assert.ok(parsed.problems.some((problem) => problem.includes("save without a preceding step")));
});

test("assertion aliases are discovered", () => {
    const dir = tempDir("atf-alias-");
    writeFileSync(
        join(dir, "checks.ts"),
        "function assertion<T>(fn: T): T { return fn; }\n" +
            "const checkBoundRecord = assertion((ctx: any) => { if (!ctx) throw new Error(); });\n" +
            "const checkBoundService = checkBoundRecord;\n",
        "utf8",
    );
    const found = loadAssertionHelpers([dir]);
    assert.ok(found.has("checkBoundRecord"));
    assert.ok(found.has("checkBoundService"));
});

test("assertion alias chains span files regardless of visit order", () => {
    const dir = tempDir("atf-alias-chain-");
    writeFileSync(join(dir, "a.ts"), "const aAlias = bAlias;\n", "utf8");
    writeFileSync(join(dir, "b.ts"), "const bAlias = cAlias;\n", "utf8");
    writeFileSync(
        join(dir, "c.ts"),
        "function assertion<T>(fn: T): T { return fn; }\n" +
            "const checkBase = assertion((ctx: any) => { if (!ctx) throw new Error(); });\n" +
            "const cAlias = checkBase;\n",
        "utf8",
    );
    const found = loadAssertionHelpers([dir]);
    assert.ok(found.has("aAlias"));
    assert.ok(found.has("bAlias"));
    assert.ok(found.has("cAlias"));
});

test("an arbitrary wrapper call is not treated as an assertion alias", () => {
    const dir = tempDir("atf-alias-call-");
    writeFileSync(
        join(dir, "checks.ts"),
        "function assertion<T>(fn: T): T { return fn; }\n" +
            "function wrap<T>(fn: T): T { return fn; }\n" +
            "const checkBase = assertion((ctx: any) => { if (!ctx) throw new Error(); });\n" +
            "const wrapped = wrap(checkBase);\n" +
            "const settings = { assertion: checkBase };\n" +
            "const flag = settings.assertion;\n",
        "utf8",
    );
    const found = loadAssertionHelpers([dir]);
    assert.ok(found.has("checkBase"));
    assert.equal(found.has("wrapped"), false);
    assert.equal(found.has("flag"), false);
});

test("ru negative signals accept error and not-saved wording", () => {
    const config = { obligationRuleset: "ru-utr" as const };
    const obligation = extractObligations("Кнопка не сохраняет пустую запись.", config)[0]!;
    assert.equal(obligation.kind, "negative");
    assert.equal(obligationSignal(obligation, "показана ошибка валидации", config), true);
    assert.equal(obligationSignal(obligation, "запись не сохранена", config), true);
});

test("strict branch coverage requires distinct step/expectation parts", () => {
    const config = { obligationRuleset: "ru-utr" as const, strictBranchCoverage: true };
    const branch = extractObligations('Режим "A" или "B" сохраняется.', config).find((item) => item.kind === "branches")!;
    const samePart = [
        {
            title: "A и B в одном ожидании",
            steps: [{ text: "открыть", data: null, expects: [{ text: "показаны A и B", data: null }] }],
        },
    ];
    assert.equal(evaluateObligations([branch], samePart as any, undefined, config)[0]?.covered, false);
    const separate = [
        {
            title: "Два режима",
            steps: [
                { text: "режим A", data: null, expects: [{ text: "A сохраняется", data: null }] },
                { text: "режим B", data: null, expects: [{ text: "B сохраняется", data: null }] },
            ],
        },
    ];
    assert.equal(evaluateObligations([branch], separate as any, undefined, config)[0]?.covered, true);
    const otherFlow = [
        {
            title: "Other flow",
            steps: [
                { text: "open page", data: null, expects: [{ text: "shows list", data: null }] },
                { text: "submit form", data: null, expects: [{ text: "dialog", data: null }] },
            ],
        },
    ];
    assert.equal(evaluateObligations([branch], otherFlow as any, undefined, config)[0]?.covered, false);
    const overlap = extractObligations('Режим "Банк" или "Банкомат" сохраняется.', config).find(
        (item) => item.kind === "branches",
    )!;
    const overlapCases = [
        {
            title: "Two options",
            steps: [
                { text: "Открыть Банкомат", data: null, expects: [{ text: "Открыт Банкомат", data: null }] },
                { text: "Открыть Банк", data: null, expects: [{ text: "Открыт Банк", data: null }] },
            ],
        },
    ];
    assert.equal(evaluateObligations([overlap], overlapCases as any, undefined, config)[0]?.covered, true);
});

test("code-lint inline allow-sleep suppresses only marked calls", () => {
    const root = tempDir("atf-lint-");
    const pages = join(root, "pages");
    mkdirSync(pages);
    writeFileSync(
        join(pages, "demo.ts"),
        [
            "function slow(page: any) {",
            "    page.waitForTimeout(10); // atf: allow-sleep -- angular re-render",
            "}",
            "function notAllowed(page: any) {",
            "    // atf: allow-sleep",
            "    page.waitForTimeout(10);",
            "}",
            "function trailing(page: any) {",
            "    page.waitForTimeout(10); // atf: allow-sleep -- first call",
            "    page.waitForTimeout(20);",
            "}",
            "function unmarked(page: any) {",
            "    page.waitForTimeout(10);",
            "}",
        ].join("\n"),
        "utf8",
    );
    const findings = analyzeCode({
        paths: { pagesDir: pages, pageHelperDirs: [] },
    } as any);
    assert.deepEqual(findings.map((finding) => finding.function), ["trailing", "unmarked"]);
    assert.ok(findings.every((finding) => finding.rule === "forbidden-sleep"));
});

test("generated text ignores trailing blank lines while sameText keeps its contract", () => {
    assert.equal(sameText("a\nb\n", "a\nb"), false);
    assert.equal(sameGeneratedText("a\nb\n\n", "a\nb\n"), true);
    assert.equal(sameGeneratedText("a\r\nb\r\n\r\n", "a\nb"), true);
});

test("route braces are normalized", () => {
    assert.equal(normalizeRoute("/users/{id}/edit"), "/users/:param/edit");
    assert.equal(normalizeRoute("/users/<id>"), "/users/:param");
});

test("fixStandaloneTargets inserts standalone and is idempotent", () => {
    const root = tempDir("atf-fix-");
    const modelDir = join(root, "model");
    mkdirSync(modelDir);
    writeFileSync(
        join(modelDir, "source.model.md"),
        "# table: source\nrole: user\n\n## tc1: Source [DEMO-E2E-01]\n- open\n  => ok [DEMO-E2E-01]\n  -> link: target | target.tc1\n",
        "utf8",
    );
    const target = join(modelDir, "target.model.md");
    writeFileSync(
        target,
        "# table: target\nrole: user\n\n## tc1: Target [DEMO-E2E-01]\n- step\n  => ok [DEMO-E2E-01]\n",
        "utf8",
    );
    assert.deepEqual(fixStandaloneTargets(modelDir), ["target.tc1"]);
    assert.match(readFileSync(target, "utf8"), /## tc1: Target \[DEMO-E2E-01\]\nstandalone: false\n/);
    assert.deepEqual(fixStandaloneTargets(modelDir), []);
});

test("fixStandaloneTargets honours link_only aliases, table overrides and explicit flags", () => {
    const root = tempDir("atf-fix-overrides-");
    const modelDir = join(root, "model");
    mkdirSync(modelDir);
    writeFileSync(
        join(modelDir, "source.model.md"),
        "# table: source\nrole: user\n\n## tc1: Source [DEMO-E2E-01]\n- open\n  => ok [DEMO-E2E-01]\n  -> link: target | target.tc1, target.tc2, target.tc3, target.tc4\n",
        "utf8",
    );
    const target = join(modelDir, "target.model.md");
    writeFileSync(
        target,
        [
            "# table: target",
            "role: user",
            "standalone: false",
            "",
            "## tc1: Link alias [DEMO-E2E-01]",
            "link_only: false",
            "- step",
            "  => ok [DEMO-E2E-01]",
            "",
            "## tc2: Inherited [DEMO-E2E-01]",
            "- step",
            "  => ok [DEMO-E2E-01]",
            "",
            "## tc3: Explicit [DEMO-E2E-01]",
            "standalone: true",
            "- step",
            "  => ok [DEMO-E2E-01]",
            "",
            "## tc4: Conflicting [DEMO-E2E-01]",
            "standalone: true",
            "link_only: false",
            "- step",
            "  => ok [DEMO-E2E-01]",
            "",
        ].join("\n"),
        "utf8",
    );
    assert.deepEqual(fixStandaloneTargets(modelDir, { validate: () => false }), []);
    assert.match(readFileSync(target, "utf8"), /link_only: false/);
    assert.deepEqual(fixStandaloneTargets(modelDir), ["target.tc1", "target.tc3", "target.tc4"]);
    const fixed = readFileSync(target, "utf8");
    assert.match(fixed, /## tc1: Link alias \[DEMO-E2E-01\]\nstandalone: false\n/);
    assert.match(fixed, /## tc2: Inherited \[DEMO-E2E-01\]\n- step/);
    assert.match(fixed, /## tc3: Explicit \[DEMO-E2E-01\]\nstandalone: false\n/);
    assert.match(fixed, /## tc4: Conflicting \[DEMO-E2E-01\]\nstandalone: false\n- step/);
    assert.doesNotMatch(fixed, /standalone: true|link_only/);
    assert.deepEqual(fixStandaloneTargets(modelDir), []);
});

test("nested helpers pick options and expose the table API", async () => {
    const log: string[] = [];
    const options = {
        async allTextContents() {
            return ["Add new", "default/e2e-target"];
        },
        async count() {
            return 2;
        },
        nth(index: number) {
            return {
                async evaluate() {
                    log.push("click:" + String(index));
                },
            };
        },
    };
    const root = { locator: () => options };
    assert.equal(await pickOption(root, "default/e2e-target", { timeout: 0.1 }), true);
    assert.deepEqual(log, ["click:1"]);
    assert.equal(normText("  Name\n* "), "name");
    assert.equal(compactText(" a b "), "ab");
    const table = new NestedTable(undefined, undefined, { headers: ["Name"], index: 0 });
    assert.deepEqual(table.headers, ["Name"]);
    assert.equal(table.index, 0);
});

test("pickOption retries all matches and never broadens after a failed exact click", async () => {
    function fake(texts: string[], failing: number[] = []) {
        const log: string[] = [];
        const options = {
            async allTextContents() {
                return texts;
            },
            async count() {
                return texts.length;
            },
            nth(index: number) {
                return {
                    async evaluate() {
                        if (failing.includes(index)) throw new Error("re-rendered");
                        log.push(String(index));
                    },
                };
            },
        };
        return { root: { locator: () => options }, log };
    }
    const duplicate = fake(["foo", "foo"], [0]);
    assert.equal(await pickOption(duplicate.root, "foo", { timeout: 0.05, interval: 0.01 }), true);
    assert.deepEqual(duplicate.log, ["1"]);

    const exact = fake(["Done soon", "Done"], [1]);
    assert.equal(await pickOption(exact.root, "Done", { timeout: 0.05, interval: 0.01 }), false);
    assert.deepEqual(exact.log, []);

    const immediate = fake(["foo"]);
    assert.equal(await pickOption(immediate.root, "foo", { timeout: 0 }), true);
    assert.deepEqual(immediate.log, ["0"]);
    assert.equal(await pickOption(immediate.root, "", { timeout: 0 }), false);
});

test("structured diff and text summary include save metadata", () => {
    const beforeSource =
        "# table: demo\nrole: user\n\n## tc1: Save [DEMO-E2E-01]\n- create record\n  save: old\n  => record created [DEMO-E2E-01]\n";
    const afterSource = beforeSource.replace("save: old", "save: new");
    const beforeParsed = parseTextModelFile(beforeSource, "demo.model.md");
    const afterParsed = parseTextModelFile(afterSource, "demo.model.md");
    const beforeModel = { format: "text", tables: [beforeParsed.table!], tc: beforeParsed.cases } as any;
    const afterModel = { format: "text", tables: [afterParsed.table!], tc: afterParsed.cases } as any;
    assert.equal(diffModels(beforeModel, afterModel).steps.changed.length, 1);
    assert.match(modelText(afterModel), /save: new/);
});

test("graph edge steps accept save metadata", () => {
    const source = [
        "# graph: demo",
        "start: home",
        "",
        "## node: home",
        "title: Home",
        "url: /",
        "start: true",
        "",
        "## node: next",
        "title: Next",
        "url: /next",
        "",
        "## edge: home-to-next",
        "from: home",
        "to: next",
        "- open next",
        "  save: opened",
        "  => next page is visible",
    ].join("\n");
    const parsed = parseGraphFile(source, "demo.graph.md");
    assert.deepEqual(parsed.problems, []);
    assert.equal(parsed.graph?.edges[0]?.steps[0]?.save, "opened");
});

test("fixStandaloneTargets marks implicit link targets attached to the node", () => {
    const root = tempDir("atf-fix-node-");
    const modelDir = join(root, "model");
    mkdirSync(modelDir);
    writeFileSync(
        join(modelDir, "source.model.md"),
        "# table: source\nrole: user\nnode: home\n\n## tc1: Source [DEMO-E2E-01]\n- open\n  => ok [DEMO-E2E-01]\n  -> link: target\n",
        "utf8",
    );
    writeFileSync(
        join(modelDir, "target.model.md"),
        "# table: target\nrole: user\nnode: target\n\n## tc1: Target [DEMO-E2E-01]\n- step\n  => ok [DEMO-E2E-01]\n\n## tc2: Other [DEMO-E2E-01]\n- step\n  => ok [DEMO-E2E-01]\n",
        "utf8",
    );
    writeFileSync(
        join(modelDir, "elsewhere.model.md"),
        "# table: elsewhere\nrole: user\nnode: elsewhere\n\n## tc1: Elsewhere [DEMO-E2E-01]\n- step\n  => ok [DEMO-E2E-01]\n",
        "utf8",
    );
    assert.deepEqual(fixStandaloneTargets(modelDir), ["target.tc1", "target.tc2"]);
    const fixed = readFileSync(join(modelDir, "target.model.md"), "utf8");
    assert.match(fixed, /## tc1: Target \[DEMO-E2E-01\]\nstandalone: false\n/);
    assert.match(fixed, /## tc2: Other \[DEMO-E2E-01\]\nstandalone: false\n/);
    assert.doesNotMatch(readFileSync(join(modelDir, "elsewhere.model.md"), "utf8"), /standalone/);
    assert.deepEqual(fixStandaloneTargets(modelDir), []);
});
