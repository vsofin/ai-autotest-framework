import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { analyze as analyzeCoverage } from "../src/coverage.js";
import { verifyGeneratedFiles, writeGeneratedFiles } from "../src/codegen.js";
import { graphPageForCase, graphPageId, modelGraphs, routeKeysByCase } from "../src/graph.js";
import { keyOf } from "../src/keys.js";
import { formatTextModelTable, loadTextModelDir, parseTextModelFile } from "../src/text-model.js";
import type { ProjectConfig } from "../src/types.js";

function table(
    id: string,
    node: string,
    kind: string,
    role: string,
    req: string,
    extra = "",
): string {
    return `# table: ${id}
title: ${id}
node: ${node}
kind: ${kind}
${extra}role: ${role}

## tc1: ${id} [${req}]
- открыть раздел
  => раздел открыт [${req}]
`;
}

function writeRoleModel(): string {
    const dir = mkdtempSync(join(tmpdir(), "atf-graph-roles-"));
    writeFileSync(
        join(dir, "guest.graph.md"),
        `# graph: guest
role: гость
start: root
after-auth: entry

## node: root
title: Главная
url: /
start: true

## node: entry
title: Вход
url: /login/<токен>
menu-source: false

## node: books
title: Книги
url: /books
menu: Книги

## edge: root-to-entry
from: root
to: entry
- открыть вход
`,
    );
    writeFileSync(
        join(dir, "student.graph.md"),
        `# graph: student
role: ученик
start: root
after-auth: cabinet

## node: root
title: Главная
url: /
start: true

## node: cabinet
title: Кабинет
url: /cabinet
menu: Диалоги

## node: books
title: Книги
url: /books
menu: Книги

## node: abilities
title: Способности
url: /abilities
menu: Способности
`,
    );
    writeFileSync(join(dir, "guest.books.positive.model.md"), table("guest.books.positive", "books", "positive", "гость", "ADC-TEST-01"));
    writeFileSync(join(dir, "guest.books.negative.model.md"), table("guest.books.negative", "books", "negative", "гость", "ADC-TEST-02"));
    writeFileSync(join(dir, "student.books.positive.model.md"), table("student.books.positive", "books", "positive", "ученик", "ADC-TEST-03"));
    writeFileSync(join(dir, "student.books.negative.model.md"), table("student.books.negative", "books", "negative", "ученик", "ADC-TEST-04"));
    writeFileSync(join(dir, "student.cabinet.positive.model.md"), table("student.cabinet.positive", "cabinet", "positive", "ученик", "ADC-TEST-05"));
    writeFileSync(join(dir, "student.cabinet.negative.model.md"), table("student.cabinet.negative", "cabinet", "negative", "ученик", "ADC-TEST-06"));
    return dir;
}

function roleConfig(dir: string, loaded: ReturnType<typeof loadTextModelDir>): ProjectConfig {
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
        roles: [
            { sheet: "Гость", reqRole: "гость", fixture: "guest" },
            { sheet: "Ученик", reqRole: "ученик", fixture: "student" },
        ],
        runtime: {
            fixturesImport: "fixtures",
            openImport: { from: "page", fn: "open" },
            stepImport: "runtime",
            dataImport: "runtime",
            pageImport: "runtime",
            baseFixtures: ["page"],
            pagesImport: "pages",
        },
        modelSource: { kind: "text", load: () => loaded },
        app: { extractRoutes: () => [], extractTestIds: () => new Map() },
    } as unknown as ProjectConfig;
}

function tablePages(model: any): Map<string, { action: Set<string>; check: Set<string> }> {
    const pages = new Map<string, { action: Set<string>; check: Set<string> }>();
    for (const item of model.tc) {
        const entry = pages.get(item.table) ?? { action: new Set<string>(), check: new Set<string>() };
        for (const step of item.steps) {
            entry.action.add(keyOf(step));
            for (const exp of step.expects) entry.check.add(keyOf(exp));
        }
        pages.set(item.table, entry);
    }
    return pages;
}

test("role graphs attach tables by role and isolate routes", () => {
    const loaded = loadTextModelDir(writeRoleModel());
    assert.deepEqual(loaded.problems, []);
    const model = loaded.model;
    assert.equal(model.format, "graph");
    assert.equal(model.graph, undefined);
    assert.deepEqual(model.graphs?.map((item) => item.id), ["guest", "student"]);
    assert.deepEqual(model.graphs?.map((item) => item.roles), [["гость"], ["ученик"]]);
    const tablesById = new Map(model.tables.map((item) => [item.id, item]));
    assert.equal(tablesById.get("guest.books.positive")?.graph, "guest");
    assert.equal(tablesById.get("student.books.positive")?.graph, "student");
    const guestGraph = model.graphs!.find((item) => item.id === "guest")!;
    const studentGraph = model.graphs!.find((item) => item.id === "student")!;
    assert.ok(guestGraph.routes?.books?.length);
    assert.ok(studentGraph.routes?.abilities?.length);
    assert.ok(!Object.keys(guestGraph.routes ?? {}).includes("abilities"));
    const routeKeys = routeKeysByCase(model);
    assert.equal(routeKeys.get("guest.books.positive.tc1")?.graph, "guest");
    assert.equal(routeKeys.get("student.books.positive.tc1")?.graph, "student");
    assert.ok((routeKeys.get("guest.books.positive.tc1")?.actions ?? []).length > 0);
    assert.deepEqual(graphPageForCase(model, "guest.books.positive.tc1"), { graphId: "guest", pageId: "guest_graph" });
    assert.deepEqual(graphPageForCase(model, "student.books.positive.tc1"), { graphId: "student", pageId: "student_graph" });
    const guestTable = tablesById.get("guest.books.positive")!;
    const formattedGuest = formatTextModelTable(guestTable, model.tc.filter((item) => item.table === guestTable.id));
    assert.doesNotMatch(formattedGuest, /^graph:/m);
});

test("a single common graph keeps model.graph and exposes model.graphs", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-graph-common-"));
    writeFileSync(
        join(dir, "app.graph.md"),
        `# graph: app
start: root

## node: root
title: Root
url: /
start: true

## node: books
title: Books
url: /books
menu: Books
`,
    );
    writeFileSync(join(dir, "books.positive.model.md"), table("books.positive", "books", "positive", "user", "ADC-TEST-01"));
    writeFileSync(join(dir, "books.negative.model.md"), table("books.negative", "books", "negative", "user", "ADC-TEST-02"));
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    assert.equal(loaded.model.graph?.id, "app");
    assert.equal(loaded.model.graphs?.length, 1);
    assert.equal(loaded.model.graphs?.[0], loaded.model.graph);
    assert.equal(loaded.model.tables[0].graph, "app");
});

test("role conflicts and a common graph mixed with role graphs are reported", () => {
    const conflictDir = mkdtempSync(join(tmpdir(), "atf-graph-conflict-"));
    for (const file of ["a.graph.md", "b.graph.md"]) {
        writeFileSync(
            join(conflictDir, file),
            `# graph: ${file.slice(0, 1)}
role: ученик
start: root

## node: root
title: Root
url: /
start: true
`,
        );
    }
    const conflict = loadTextModelDir(conflictDir);
    assert.ok(conflict.problems.some((item) => item.includes('role "ученик" is already declared')));

    const mixedDir = mkdtempSync(join(tmpdir(), "atf-graph-mixed-"));
    writeFileSync(
        join(mixedDir, "common.graph.md"),
        `# graph: common
start: root

## node: root
title: Root
url: /
start: true
`,
    );
    writeFileSync(
        join(mixedDir, "student.graph.md"),
        `# graph: student
role: ученик
start: root

## node: root
title: Root
url: /
start: true
`,
    );
    const mixed = loadTextModelDir(mixedDir);
    assert.ok(mixed.problems.some((item) => item.includes("has no role and cannot be combined")));
});

test("a multi-role table needs an explicit graph and round-trips graph: in the table format", () => {
    const make = (explicit: boolean): ReturnType<typeof loadTextModelDir> => {
        const dir = mkdtempSync(join(tmpdir(), "atf-graph-explicit-"));
        for (const id of ["guest", "student"]) {
            writeFileSync(
                join(dir, `${id}.graph.md`),
                `# graph: ${id}
role: ${id === "guest" ? "гость" : "ученик"}
start: root

## node: root
title: Root
url: /
start: true

## node: books
title: Books
url: /books
menu: Books
allow-single-kind: true
`,
            );
        }
        writeFileSync(
            join(dir, "shared.model.md"),
            table(
                "shared.books.positive",
                "books",
                "positive",
                "гость, ученик",
                "ADC-TEST-01",
                explicit ? "graph: student\n" : "",
            ),
        );
        return loadTextModelDir(dir);
    };
    const ambiguous = make(false);
    assert.ok(ambiguous.problems.some((item) => item.includes("matches several graphs")));
    const explicit = make(true);
    assert.deepEqual(explicit.problems, []);
    const shared = explicit.model.tables.find((item) => item.id === "shared.books.positive")!;
    assert.equal(shared.graph, "student");
    assert.equal(shared.graphDeclared, "student");
    const source = formatTextModelTable(shared, explicit.model.tc);
    assert.match(source, /^graph: student$/m);
    const reparsed = parseTextModelFile(source, "shared.model.md");
    assert.deepEqual(reparsed.problems, []);
    assert.equal(reparsed.table?.graphDeclared, "student");
    assert.equal(reparsed.table?.graph, undefined);
});

test("a link to a case of another graph is rejected", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-graph-cross-link-"));
    for (const id of ["guest", "student"]) {
        writeFileSync(
            join(dir, `${id}.graph.md`),
            `# graph: ${id}
role: ${id === "guest" ? "гость" : "ученик"}
start: root

## node: root
title: Root
url: /
start: true

## node: books
title: Books
url: /books
menu: Books
`,
        );
    }
    writeFileSync(join(dir, "student.books.positive.model.md"), table("student.books.positive", "books", "positive", "ученик", "ADC-TEST-03"));
    writeFileSync(join(dir, "student.books.negative.model.md"), table("student.books.negative", "books", "negative", "ученик", "ADC-TEST-04"));
    writeFileSync(join(dir, "guest.books.negative.model.md"), table("guest.books.negative", "books", "negative", "гость", "ADC-TEST-02"));
    writeFileSync(
        join(dir, "guest.books.positive.model.md"),
        `# table: guest.books.positive
title: guest.books.positive
node: books
kind: positive
role: гость

## tc1: links to another role [ADC-TEST-01]
- открыть раздел
  => раздел открыт [ADC-TEST-01]
  -> link: books | student.books.positive.tc1
`,
    );
    const loaded = loadTextModelDir(dir);
    assert.ok(loaded.problems.some((item) => item.includes("links cannot cross graphs")));
});

test("intermediate route nodes appear in execution states and path", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-graph-intermediate-"));
    writeFileSync(
        join(dir, "app.graph.md"),
        `# graph: app
start: root

## node: root
title: Главная
url: /
start: true

## node: cabinet
title: Кабинет
url: /cabinet
menu: Диалоги

## node: takt
title: Такт
url: /takt/:id
menu-source: false

## edge: cabinet-to-takt
from: cabinet
to: takt
- открыть такт
`,
    );
    writeFileSync(join(dir, "cabinet.negative.model.md"), table("cabinet.negative", "cabinet", "negative", "user", "ADC-TEST-02"));
    writeFileSync(
        join(dir, "cabinet.positive.model.md"),
        `# table: cabinet.positive
title: cabinet.positive
node: cabinet
kind: positive
role: user

## tc1: Переход к такту [ADC-TEST-01]
- открыть раздел
  => раздел открыт [ADC-TEST-01]
  -> link: takt | takt.positive.tc1
`,
    );
    writeFileSync(join(dir, "takt.positive.model.md"), table("takt.positive", "takt", "positive", "user", "ADC-TEST-03"));
    writeFileSync(join(dir, "takt.negative.model.md"), table("takt.negative", "takt", "negative", "user", "ADC-TEST-04"));
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    const model = loaded.model;
    assert.equal(model.graph?.startUrl, "/");
    const direct = model.executions!.find((item) => item.sourceCase === "takt.positive.tc1")!;
    assert.deepEqual(direct.states?.map((item) => item.url), ["/", "/cabinet", "/takt/:id"]);
    assert.deepEqual(direct.path, ["Главная", "Кабинет", "Такт"]);
    assert.deepEqual(direct.segments[0].routeNodes, ["root", "cabinet", "takt"]);
    const linked = model.executions!.find((item) => item.sourceCase === "cabinet.positive.tc1")!;
    assert.equal(linked.segments.length, 2);
    assert.deepEqual(linked.states?.map((item) => item.url), ["/", "/cabinet", "/takt/:id"]);
});

test("allow-start-tables permits a decision table on the start node", () => {
    const make = (allowed: boolean): ReturnType<typeof loadTextModelDir> => {
        const dir = mkdtempSync(join(tmpdir(), "atf-graph-start-table-"));
        writeFileSync(
            join(dir, "app.graph.md"),
            `# graph: app
start: root

## node: root
title: Landing
url: /
start: true
allow-single-kind: true
${allowed ? "allow-start-tables: true\n" : ""}
`,
        );
        writeFileSync(join(dir, "landing.positive.model.md"), table("landing.positive", "root", "positive", "guest", "ADC-TEST-01"));
        return loadTextModelDir(dir);
    };
    assert.ok(make(false).problems.some((item) => item.includes('start node "root" must have no decision tables')));
    const allowed = make(true);
    assert.deepEqual(allowed.problems, []);
    assert.equal(allowed.model.executions?.[0].states?.[0].url, "/");
});

test("table route reaches a static predecessor before a dynamic node", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-graph-route-"));
    writeFileSync(
        join(dir, "app.graph.md"),
        `# graph: app
start: root

## node: root
title: Главная
url: /
start: true

## node: cabinet
title: Кабинет
url: /cabinet
allow-single-kind: true

## node: diary
title: Дневник
url: /diary
menu-source: false

## node: takt
title: Такт
url: /takt/:id
menu-source: false
allow-single-kind: true

## edge: root-to-cabinet
from: root
to: cabinet
- Открыть кабинет #open-cabinet

## edge: root-to-diary
from: root
to: diary
- Открыть дневник #open-diary
`,
    );
    writeFileSync(
        join(dir, "cabinet.positive.model.md"),
        `# table: cabinet.positive
node: cabinet
kind: positive
role: user

## tc1: Перейти к такту [ADC-TEST-01]
- Открыть кабинет
  => кабинет открыт [ADC-TEST-01]
  -> link: takt | takt.positive.tc1
`,
    );
    writeFileSync(
        join(dir, "takt.positive.model.md"),
        `# table: takt.positive
node: takt
route: cabinet
kind: positive
role: user

## tc1: Открыть динамический такт [ADC-TEST-02]
- Открыть такт
  => такт открыт [ADC-TEST-02]

## tc2: Открыть такт из дневника [ADC-TEST-03]
route: diary
- Открыть такт из дневника
  => такт открыт [ADC-TEST-03]
`,
    );
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    const table = loaded.model.tables.find((item) => item.id === "takt.positive")!;
    assert.equal(table.route, "cabinet");
    const direct = loaded.model.executions!.find((item) => item.sourceCase === "takt.positive.tc1")!;
    assert.deepEqual(direct.segments[0].routeNodes, ["root", "cabinet"]);
    assert.deepEqual(direct.states?.map((item) => item.url), ["/", "/cabinet", "/takt/:id"]);
    assert.deepEqual(routeKeysByCase(loaded.model).get("takt.positive.tc1")?.actions, ["open-cabinet"]);
    const fromDiary = loaded.model.executions!.find((item) => item.sourceCase === "takt.positive.tc2")!;
    assert.deepEqual(fromDiary.segments[0].routeNodes, ["root", "diary"]);
    assert.deepEqual(fromDiary.states?.map((item) => item.url), ["/", "/diary", "/takt/:id"]);
    assert.equal(loaded.model.tc.find((item) => item.id === "takt.positive.tc2")?.route, "diary");
    const taktTable = loaded.model.tables.find((item) => item.id === "takt.positive")!;
    const renderedTakt = formatTextModelTable(taktTable, loaded.model.tc.filter((item) => item.table === taktTable.id));
    assert.match(renderedTakt, /## tc2: Открыть такт из дневника \[ADC-TEST-03\]\nroute: diary/);
    const linked = loaded.model.executions!.find((item) => item.sourceCase === "cabinet.positive.tc1")!;
    assert.equal(linked.segments.length, 2);
    assert.deepEqual(linked.segments[1].routeNodes, ["cabinet"]);
    assert.deepEqual(linked.states?.map((item) => item.url), ["/", "/cabinet", "/takt/:id"]);
});

test("allow-single-kind permits a node without a negative table", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-graph-single-kind-"));
    writeFileSync(
        join(dir, "app.graph.md"),
        `# graph: app
start: root

## node: root
title: Root
url: /
start: true

## node: outlook
title: Outlook
url: /outlook
menu: Outlook
allow-single-kind: true

## node: diary
title: Diary
url: /diary
menu: Diary
`,
    );
    writeFileSync(join(dir, "outlook.positive.model.md"), table("outlook.positive", "outlook", "positive", "user", "ADC-TEST-01"));
    writeFileSync(join(dir, "diary.positive.model.md"), table("diary.positive", "diary", "positive", "user", "ADC-TEST-02"));
    const loaded = loadTextModelDir(dir);
    assert.ok(!loaded.problems.some((item) => item.includes('node "outlook" must have')));
    assert.ok(loaded.problems.some((item) => item.includes('node "diary" must have at least one positive and one negative')));
});

test("codegen selects the graph by table.graph and writes every graph Page Object", () => {
    const dir = writeRoleModel();
    const loaded = loadTextModelDir(dir);
    const config = roleConfig(dir, loaded);
    const model = loaded.model;
    const written = writeGeneratedFiles(model, config);
    assert.ok(written.some((item) => item.endsWith(join("pages", "guest_graph.ts"))));
    assert.ok(written.some((item) => item.endsWith(join("pages", "student_graph.ts"))));
    const studentTable = model.tables.find((item) => item.id === "student.books.positive")!;
    const guestTable = model.tables.find((item) => item.id === "guest.books.positive")!;
    assert.equal(studentTable.graph, "student");
    assert.equal(guestTable.graph, "guest");
    assert.deepEqual(verifyGeneratedFiles(model, config), []);
    const studentSpecPath = join(config.paths.specsDir, "student.books.positive.spec.ts");
    const guestSpecPath = join(config.paths.specsDir, "guest.books.positive.spec.ts");
    assert.match(readFileSync(studentSpecPath, "utf8"), /student_graph/);
    assert.match(readFileSync(guestSpecPath, "utf8"), /guest_graph/);
    rmSync(join(config.paths.pagesDir, "student_graph.ts"));
    assert.ok(verifyGeneratedFiles(model, config).includes("missing graph Page Object: student_graph.ts"));
});

test("coverage checks the graph Page Object of each role", () => {
    const dir = writeRoleModel();
    const loaded = loadTextModelDir(dir);
    const model = loaded.model;
    const requirements = new Map<string, any>([
        ["ADC-TEST-01", { kind: "UI", visibility: "user" }],
        ["ADC-TEST-03", { kind: "UI", visibility: "user" }],
    ]);
    const pages = tablePages(model);
    const routeKeys = routeKeysByCase(model);
    const records = [...routeKeys.entries()].map(([id, route]) => ({ id, route }));
    assert.equal(records.find((item) => item.id === "guest.books.positive.tc1")?.route.graph, "guest");
    assert.equal(records.find((item) => item.id === "student.books.positive.tc1")?.route.graph, "student");
    const initial = analyzeCoverage({ requirements, model, pages, statuses: null });
    assert.equal(initial.rows.find((row) => row.code === "ADC-TEST-01")?.automated, false);
    assert.equal(initial.rows.find((row) => row.code === "ADC-TEST-03")?.automated, false);
    const withGuest = new Map(pages);
    const guestRoute = routeKeys.get("guest.books.positive.tc1")!;
    withGuest.set(graphPageId({ id: "guest" }), {
        action: new Set(guestRoute.actions),
        check: new Set(guestRoute.checks),
    });
    const afterGuest = analyzeCoverage({ requirements, model, pages: withGuest, statuses: null });
    assert.equal(afterGuest.rows.find((row) => row.code === "ADC-TEST-01")?.automated, true);
    assert.equal(afterGuest.rows.find((row) => row.code === "ADC-TEST-03")?.automated, false);
    const withBoth = new Map(withGuest);
    const studentRoute = routeKeys.get("student.books.positive.tc1")!;
    withBoth.set(graphPageId({ id: "student" }), {
        action: new Set(studentRoute.actions),
        check: new Set(studentRoute.checks),
    });
    const afterBoth = analyzeCoverage({ requirements, model, pages: withBoth, statuses: null });
    assert.equal(afterBoth.rows.find((row) => row.code === "ADC-TEST-03")?.automated, true);
});
