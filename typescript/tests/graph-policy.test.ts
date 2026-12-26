import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { expectedGraphKeys, expectedTableKeys, renderGraphSpec, verifyGeneratedFiles, writeGeneratedFiles } from "../src/codegen.js";
import { analyzeCompleteness } from "../src/completeness.js";
import { modelOptions, validateConfig } from "../src/config.js";
import { GENERATORS } from "../src/data.js";
import { caseStates, parseGraphFile, routeKeysByCase } from "../src/graph.js";
import { diffModels, formatDiff } from "../src/model-view.js";
import type { PageAnalysis } from "../src/page-ast.js";
import { emptyPolicy } from "../src/testid-gate.js";
import { formatTextModelTable, loadTextModelDir, parseTextModelFile } from "../src/text-model.js";
import type { ProjectConfig } from "../src/types.js";

function writeModel(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "atf-graph-policy-"));
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content, "utf8");
    return dir;
}

function table(id: string, node: string, kind: string, role: string, req: string, extra = ""): string {
    return `# table: ${id}
title: ${id}
node: ${node}
kind: ${kind}
${extra}role: ${role}

## tc1: ${id} [${req}]
- open the ${node} screen
  => the ${node} screen is visible [${req}]
`;
}

const BASE_GRAPH = `# graph: shop
start: home

## node: home
title: Home
url: /
start: true
allow-start-tables: true
allow-single-kind: true

## node: catalog
title: Catalog
url: /catalog
menu: Catalog

## node: product
title: Product
url: /products/:id

## node: cart
title: Cart
url: /cart
menu: Cart

## node: checkout
title: Checkout
url: /checkout
allow-single-kind: true

## edge: cart-to-checkout
from: cart
to: checkout
- proceed to checkout
`;

function baseFiles(): Record<string, string> {
    return {
        "shop.graph.md": BASE_GRAPH,
        "home.landing.model.md": table("home.landing", "home", "positive", "customer", "SHOP-HOME-01"),
        "catalog.list.model.md": table("catalog.list", "catalog", "positive", "customer", "SHOP-CATALOG-01"),
        "catalog.list.neg.model.md": table("catalog.list.neg", "catalog", "negative", "customer", "SHOP-CATALOG-02"),
        "product.view.model.md": table("product.view", "product", "positive", "customer", "SHOP-PRODUCT-01", "route: catalog\n"),
        "product.view.neg.model.md": table("product.view.neg", "product", "negative", "customer", "SHOP-PRODUCT-02", "route: catalog\n"),
        "cart.list.model.md": table("cart.list", "cart", "positive", "customer", "SHOP-CART-01"),
        "cart.list.neg.model.md": table("cart.list.neg", "cart", "negative", "customer", "SHOP-CART-02"),
        "checkout.pay.model.md": table("checkout.pay", "checkout", "positive", "customer", "SHOP-CHECKOUT-01"),
    };
}

function makeConfig(
    dir: string,
    loaded: ReturnType<typeof loadTextModelDir>,
    roles = [{ sheet: "Customer", reqRole: "customer", fixture: "customer" }],
): ProjectConfig {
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
        roles,
        runtime: {
            fixturesImport: "../fixtures",
            openImport: { from: "../page", fn: "open" },
            stepImport: "ai-autotest-framework/step",
            dataImport: "ai-autotest-framework/runtime",
            pageImport: "ai-autotest-framework/runtime",
            baseFixtures: ["page"],
        },
        modelSource: { kind: "text", load: () => loaded },
        app: { extractRoutes: () => [], extractTestIds: () => new Map() },
    } as unknown as ProjectConfig;
}

function minimalConfig(): ProjectConfig {
    return {
        projectName: "test",
        paths: {
            root: ".",
            e2eDir: "e2e",
            requirementsDir: "docs/requirements",
            requirementsIndex: "docs/requirements/index.md",
            specsDir: "e2e/specs",
            pagesDir: "e2e/pages",
            testIdScanDirs: [],
        },
        roles: [{ sheet: "Customer", reqRole: "customer", fixture: "customer" }],
        runtime: {
            fixturesImport: "../fixtures",
            openImport: { from: "../page", fn: "open" },
            stepImport: "ai-autotest-framework/step",
            dataImport: "ai-autotest-framework/runtime",
            pageImport: "ai-autotest-framework/runtime",
            baseFixtures: ["page"],
        },
        modelSource: { kind: "text", load: () => ({ model: { format: "text", tables: [], tc: [] }, problems: [] }) },
        app: { extractRoutes: () => [], extractTestIds: () => new Map() },
    } as unknown as ProjectConfig;
}

test("graph policy: defaults keep the Russian menu step text and the synthesized keys", () => {
    const loaded = loadTextModelDir(writeModel(baseFiles()));
    assert.deepEqual(loaded.problems, []);
    const edge = loaded.model.graph!.edges.find((item) => item.id === "menu-home-catalog")!;
    assert.equal(edge.steps[0].id, "open-menu-catalog");
    assert.equal(edge.steps[0].text, "открыть в главном меню раздел Catalog");
});

test("graph policy: menuStep templates, start tables, kind pairs and maxLinks are configurable", () => {
    // Menu step templates.
    const templateDir = writeModel(baseFiles());
    const templated = loadTextModelDir(templateDir, {
        options: { graph: { menuStep: { text: "open {label} ({node})", id: "nav-{node}" } } },
    });
    assert.deepEqual(templated.problems, []);
    const menuEdge = templated.model.graph!.edges.find((item) => item.id === "menu-home-catalog")!;
    assert.equal(menuEdge.steps[0].id, "nav-catalog");
    assert.equal(menuEdge.steps[0].text, "open Catalog (catalog)");

    // Start node tables: the per-node flag is checked, the policy allows them globally.
    const startFiles = baseFiles();
    startFiles["shop.graph.md"] = BASE_GRAPH.replace("allow-start-tables: true\n", "");
    const startDir = writeModel(startFiles);
    const strictStart = loadTextModelDir(startDir);
    assert.ok(strictStart.problems.some((item) => item.includes('start node "home" must have no decision tables')));
    const allowedStart = loadTextModelDir(startDir, { options: { graph: { allowStartTables: true } } });
    assert.deepEqual(allowedStart.problems, []);

    // Kind pairs: a node with only a positive table is rejected unless the policy allows it.
    const kindFiles = baseFiles();
    delete kindFiles["catalog.list.neg.model.md"];
    const kindDir = writeModel(kindFiles);
    const strictKind = loadTextModelDir(kindDir);
    assert.ok(strictKind.problems.some((item) => item.includes('node "catalog" must have at least one positive and one negative')));
    const relaxedKind = loadTextModelDir(kindDir, { options: { graph: { requireKindPairs: false } } });
    assert.deepEqual(relaxedKind.problems, []);

    // Link chain limit.
    const chainGraph = `# graph: chain
start: home

## node: home
title: Home
url: /
start: true
allow-start-tables: true
allow-single-kind: true

## node: a
title: A
url: /a
menu: A
allow-single-kind: true

## node: b
title: B
url: /b
menu: B
allow-single-kind: true

## node: c
title: C
url: /c
menu: C
allow-single-kind: true
`;
    const chainTable = (id: string, node: string, link: string) =>
        `# table: ${id}
title: ${id}
node: ${node}
kind: positive
role: customer

## tc1: ${id} [CHAIN-${node.toUpperCase()}-01]
- open ${node}
  => ${node} is visible
${link}`;
    const chainFiles: Record<string, string> = {
        "chain.graph.md": chainGraph,
        "home.landing.model.md": chainTable("home.landing", "home", ""),
        "a.list.model.md": chainTable("a.list", "a", "-> link: b | b.list.tc1\n"),
        "b.list.model.md": chainTable("b.list", "b", "-> link: c | c.list.tc1\n"),
        "c.list.model.md": chainTable("c.list", "c", ""),
    };
    const chainDir = writeModel(chainFiles);
    const fullChain = loadTextModelDir(chainDir);
    assert.deepEqual(fullChain.problems, []);
    assert.ok(
        fullChain.model.executions!.some((item) =>
            item.caseIds.join(">") === "a.list.tc1>b.list.tc1>c.list.tc1",
        ),
    );
    const shortChain = loadTextModelDir(chainDir, { options: { graph: { maxLinks: 1 } } });
    assert.ok(shortChain.problems.some((item) => item.includes('exceeds 1 redirects at node "c"')));
});

test("edge expectations: parsed, resolved, gated and merged into the generated spec", () => {
    const files = baseFiles();
    files["shop.graph.md"] = BASE_GRAPH + "  => checkout page is visible\n";
    const dir = writeModel(files);
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    const model = loaded.model;
    const graph = model.graph!;
    const edge = graph.edges.find((item) => item.id === "cart-to-checkout")!;
    assert.equal(edge.steps[0].id, "proceed-to-checkout");
    assert.equal(edge.steps[0].expects[0].id, "checkout-page-is-visible");
    assert.deepEqual([...expectedGraphKeys(graph).checks.keys()], ["checkout-page-is-visible"]);
    assert.ok(routeKeysByCase(model).get("checkout.pay.tc1")!.checks.includes("checkout-page-is-visible"));

    const config = makeConfig(dir, loaded);
    writeGeneratedFiles(model, config);
    const spec = readFileSync(join(dir, "specs", "cart.list.spec.ts"), "utf8");
    assert.ok(spec.includes('import { actions as graphActions, checks as graphChecks } from "../pages/shop_graph";'));
    assert.ok(spec.includes("const checks = new Map([...graphChecks, ...tableChecks0]);"));
    const stub = readFileSync(join(dir, "pages", "shop_graph.ts"), "utf8");
    assert.ok(stub.includes('check("checkout-page-is-visible", async () => { throw new NotImplemented("checkout-page-is-visible"); });'));

    // A graph Page Object without the check is drift.
    const withoutCheck = stub
        .split("\n")
        .filter((line) => !line.includes('checkout-page-is-visible'))
        .join("\n");
    writeFileSync(join(dir, "pages", "shop_graph.ts"), withoutCheck, "utf8");
    const drift = verifyGeneratedFiles(model, config);
    assert.ok(drift.some((item) => item.includes('shop_graph.ts: missing check("checkout-page-is-visible")')));

    // An expectation without a step is a parse problem.
    const orphan = parseGraphFile(
        "# graph: g\nstart: a\n\n## node: a\nurl: /\nstart: true\n\n## node: b\nurl: /b\n\n## edge: a-b\nfrom: a\nto: b\n  => lonely\n",
        "g.graph.md",
    );
    assert.ok(orphan.problems.some((item) => item.includes('expectation "=>" without a preceding "-" step')));
});

test("custom data generators are accepted in edge steps and expectations", () => {
    const files = baseFiles();
    files["shop.graph.md"] = BASE_GRAPH.replace(
        "- proceed to checkout\n",
        '- proceed to checkout | Data.custom()\n  => checkout page is visible | Data.custom()\n',
    );
    const dir = writeModel(files);
    const without = loadTextModelDir(dir);
    assert.ok(without.problems.some((item) => item.includes("unknown data generator Data.custom")));
    const withCustom = loadTextModelDir(dir, { generators: new Set([...GENERATORS, "custom"]) });
    assert.deepEqual(withCustom.problems, []);
});

test("case-level role, tags and path override the table values and round-trip", () => {
    const legacy = `# table: legacy.screen
title: Legacy
role: guest
path: /a -> /b

## tc1: Default path [APP-UI-01]
- open the screen
  => the screen is visible

## tc2: Override [APP-UI-02]
role: guest, customer
tags: slow, smoke
path: /a -> /c
- open the screen
  => the screen is visible
`;
    const parsed = parseTextModelFile(legacy, "legacy.screen.model.md");
    assert.deepEqual(parsed.problems, []);
    const [tc1, tc2] = parsed.cases;
    assert.deepEqual(tc1.roles, ["guest"]);
    assert.deepEqual(tc2.roles, ["guest", "customer"]);
    assert.deepEqual(tc2.tags, ["slow", "smoke"]);
    assert.deepEqual(tc2.states, [{ title: "/a", url: "/a" }, { title: "/c", url: "/c" }]);
    assert.deepEqual(tc2.path, ["/a", "/c"]);
    assert.equal(tc1.states, undefined);

    const text = formatTextModelTable(parsed.table!, parsed.cases);
    assert.ok(text.includes("role: guest, customer\n"));
    assert.ok(text.includes("path: /a -> /c\n"));
    const reparsed = parseTextModelFile(text, "legacy.screen.model.md");
    assert.deepEqual(reparsed.problems, []);
    const again = reparsed.cases.find((item) => item.num === 2)!;
    assert.deepEqual(again.roles, ["guest", "customer"]);
    assert.deepEqual(again.states, [{ title: "/a", url: "/a" }, { title: "/c", url: "/c" }]);
    assert.deepEqual(again.tags, tc2.tags);

    const broken = parseTextModelFile("# table: t\nrole: guest\n\n## tc1: X [APP-UI-03]\nrole:\n- step\n  => done\n", "t.model.md");
    assert.ok(broken.problems.some((item) => item.includes("case role is empty")));
});

test("role matrix: a multi-role case runs once per role with its own fixture", () => {
    const files: Record<string, string> = {
        "shop.graph.md": `# graph: shop
start: home

## node: home
title: Home
url: /
start: true
allow-start-tables: true
allow-single-kind: true

## node: catalog
title: Catalog
url: /catalog
menu: Catalog
allow-single-kind: true
`,
        "home.landing.model.md": table("home.landing", "home", "positive", "guest", "SHOP-HOME-01"),
        "catalog.search.model.md": `# table: catalog.search
title: Search by name
node: catalog
kind: positive
role: guest, customer

## tc1: Search by name [SHOP-SEARCH-01]
- fill the search field
  => the product list is shown
`,
    };
    const dir = writeModel(files);
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    const model = loaded.model;
    const executions = model.executions!.filter((item) => item.sourceCase === "catalog.search.tc1");
    assert.equal(executions.length, 2);
    assert.deepEqual(executions.map((item) => item.role), ["guest", "customer"]);
    assert.deepEqual(executions.map((item) => item.id), [
        "catalog.search.tc1 [guest]",
        "catalog.search.tc1 [customer]",
    ]);
    assert.deepEqual(executions.map((item) => item.name), [
        "test_catalog_search_tc1_search_by_name_for_guest",
        "test_catalog_search_tc1_search_by_name_for_customer",
    ]);
    const config = makeConfig(dir, loaded, [
        { sheet: "Guest", reqRole: "guest", fixture: "guest" },
        { sheet: "Customer", reqRole: "customer", fixture: "customer" },
    ]);
    const tableItem = model.tables.find((item) => item.id === "catalog.search")!;
    const spec = renderGraphSpec(
        tableItem,
        model.executions!.filter((item) => item.table === tableItem.id),
        model.graph!,
        model.tc,
        config,
    );
    assert.ok(spec.includes('test("catalog.search.tc1 [guest]: Search by name"'));
    assert.ok(spec.includes('test("catalog.search.tc1 [customer]: Search by name"'));
    assert.ok(spec.includes("async ({ page, guest, customer })"));
    assert.ok(spec.includes('open(guest.page ?? guest, "/")'));
    assert.ok(spec.includes('open(customer.page ?? customer, "/")'));
});

test("role matrix: a chain segment of another role gets its own page", () => {
    const files: Record<string, string> = {
        "shop.graph.md": `# graph: shop
start: home

## node: home
title: Home
url: /
start: true
allow-start-tables: true
allow-single-kind: true

## node: catalog
title: Catalog
url: /catalog
menu: Catalog
allow-single-kind: true

## node: order
title: Order
url: /order
allow-single-kind: true
`,
        "home.landing.model.md": table("home.landing", "home", "positive", "guest", "SHOP-HOME-01"),
        "catalog.search.model.md": `# table: catalog.search
title: Catalog search
node: catalog
kind: positive
role: student

## tc1: Search [SHOP-SEARCH-01]
- fill the search field
  => the product list is shown
-> link: order | order.view.tc1
`,
        "order.view.model.md": `# table: order.view
title: Order
node: order
kind: positive
route: catalog
role: guest

## tc1: Open the order [SHOP-ORDER-01]
- open the first order
  => the order is visible
`,
    };
    const dir = writeModel(files);
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    const model = loaded.model;
    const config = makeConfig(dir, loaded, [
        { sheet: "Guest", reqRole: "guest", fixture: "guest" },
        { sheet: "Student", reqRole: "student", fixture: "student" },
    ]);
    const tableItem = model.tables.find((item) => item.id === "catalog.search")!;
    const spec = renderGraphSpec(
        tableItem,
        model.executions!.filter((item) => item.table === tableItem.id),
        model.graph!,
        model.tc,
        config,
    );
    assert.ok(spec.includes("async ({ page, student, guest })"));
    assert.ok(spec.includes('await open(student.page ?? student, "/")'));
    assert.ok(spec.includes("page: guest.page ?? guest"));
});

test("caseStates returns start, route and table nodes; completeness matches dynamic screens and graph-only routes", () => {
    const dir = writeModel(baseFiles());
    const loaded = loadTextModelDir(dir);
    const model = loaded.model;
    assert.deepEqual(caseStates(model, "product.view.tc1").map((item) => item.url), ["/", "/catalog", "/products/:id"]);
    assert.deepEqual(caseStates(model, "checkout.pay.tc1").map((item) => item.url), ["/", "/cart", "/checkout"]);
    const legacyDir = writeModel({
        "legacy.model.md": "# table: legacy\nrole: guest\npath: /a -> /b\n\n## tc1: Legacy [APP-UI-01]\n- open the screen\n  => the screen is visible\n",
    });
    const legacy = loadTextModelDir(legacyDir).model;
    assert.deepEqual(caseStates(legacy, "legacy.tc1").map((item) => item.url), ["/a", "/b"]);

    const pages = new Map<string, PageAnalysis>();
    const implemented = () => ({ status: "implemented" as const, assertions: 1, body: "" });
    for (const tableItem of model.tables) {
        const cases = model.tc.filter((item) => item.table === tableItem.id);
        const keys = expectedTableKeys(cases);
        pages.set(tableItem.id, {
            actions: new Map([...keys.actions.keys()].map((key) => [key, implemented()])),
            checks: new Map([...keys.checks.keys()].map((key) => [key, implemented()])),
            testIds: new Set(),
        });
    }
    const graphKeys = expectedGraphKeys(model.graph!);
    pages.set("shop_graph", {
        actions: new Map([...graphKeys.actions.keys()].map((key) => [key, implemented()])),
        checks: new Map([...graphKeys.checks.keys()].map((key) => [key, implemented()])),
        testIds: new Set(),
    });
    const requirement = (code: string, text: string, screen: string) => ({
        code,
        epic: "SHOP",
        feature: code.split("-")[1],
        epicName: "Shop",
        featureName: code.split("-")[1],
        text,
        role: "customer",
        screen,
        kind: "UI",
        file: "shop.md",
    });
    const requirements = new Map<string, any>([
        ["SHOP-HOME-01", requirement("SHOP-HOME-01", "A customer opens the home page.", "/")],
        ["SHOP-PRODUCT-01", requirement("SHOP-PRODUCT-01", "A customer opens a product page.", "/products/:id")],
        ["SHOP-CHECKOUT-01", requirement("SHOP-CHECKOUT-01", "A customer pays for the order.", "/checkout")],
    ]);
    const report = analyzeCompleteness({
        requirements,
        model,
        pages,
        deferred: new Set(),
        unitRefs: new Map(),
        appRoutes: ["/", "/catalog", "/products/:param", "/cart", "/checkout"],
        appTestIds: new Map(),
        usedTestIds: new Set(),
        testIdPolicy: emptyPolicy(),
    });
    const productRow = report.rows.find((row: any) => row.code === "SHOP-PRODUCT-01")!;
    assert.equal(productRow.screenCovered, true);
    assert.equal(report.summary.screenMismatches, 0);
    assert.equal(report.summary.dynamicScreens, 1);
    assert.deepEqual(report.summary.routesWithoutModel, []);
});

test("diffModels reports graph nodes, edges and execution changes", () => {
    const before = loadTextModelDir(writeModel(baseFiles())).model;
    const changedFiles = baseFiles();
    changedFiles["shop.graph.md"] = BASE_GRAPH.replace("menu: Catalog", "menu: Catalogue").replace(
        "- proceed to checkout\n",
        "- proceed to checkout\n  => checkout page is visible\n",
    );
    const after = loadTextModelDir(writeModel(changedFiles)).model;
    const diff = diffModels(before, after);
    assert.ok(diff.graphs.nodes.changed.some((item: any) => item.graph === "shop" && item.id === "catalog" && item.changes.includes("menu")));
    assert.ok(diff.graphs.edges.changed.some((item: any) => item.id === "cart-to-checkout" && item.changes.includes("steps")));
    const text = formatDiff(diff);
    assert.ok(text.includes("~ node shop/catalog: menu"));
    assert.ok(text.includes("~ edge shop/cart-to-checkout: steps"));

    const chainedFiles = baseFiles();
    chainedFiles["cart.list.model.md"] = baseFiles()["cart.list.model.md"] + "-> link: checkout | checkout.pay.tc1\n";
    const chained = loadTextModelDir(writeModel(chainedFiles)).model;
    const diff2 = diffModels(before, chained);
    assert.ok(diff2.executions.added.some((id: string) => id === "cart.list.tc1 → checkout.pay.tc1"));
    assert.ok(formatDiff(diff2).includes("+ execution cart.list.tc1 → checkout.pay.tc1"));
});

test("config validation checks the graph policy and the lint rules; modelOptions exposes the policy", () => {
    const config = (extra: Record<string, unknown>) => ({ ...minimalConfig(), ...extra }) as ProjectConfig;
    assert.throws(() => validateConfig(config({ graph: { menuStep: { text: "open menu", id: "menu-{node}" } } })), /\{label\}/);
    assert.throws(() => validateConfig(config({ graph: { menuStep: { text: "open {label}", id: "menu" } } })), /\{node\}/);
    assert.throws(() => validateConfig(config({ graph: { maxLinks: -1 } })), /maxLinks/);
    assert.throws(() => validateConfig(config({ graph: { requireKindPairs: "yes" } })), /requireKindPairs/);
    assert.throws(() => validateConfig(config({ utr: { lint: { ruleset: "other" } } })), /ruleset/);
    assert.throws(
        () => validateConfig(config({ utr: { lint: { rules: [{ id: "X", severity: "fatal", pattern: "a" }] } } })),
        /severity/,
    );
    assert.doesNotThrow(() =>
        validateConfig(
            config({
                graph: {
                    menuStep: { text: "open {label}", id: "menu-{node}" },
                    maxLinks: 0,
                    requireKindPairs: false,
                    allowStartTables: true,
                },
                utr: { lint: { ruleset: "ru-utr", rules: [{ id: "X-01", severity: "warning", pattern: "слово" }] } },
            }),
        ),
    );
    assert.deepEqual(modelOptions(config({ graph: { maxLinks: 1 } })), { graph: { maxLinks: 1 } });
    assert.equal(modelOptions(minimalConfig()), undefined);
});
