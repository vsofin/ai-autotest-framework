import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadTextModelDir } from "../src/text-model.js";
import { renderGraphSpec, writeGeneratedFiles, verifyGeneratedFiles } from "../src/codegen.js";
import type { ProjectConfig } from "../src/types.js";

const GRAPH = `# graph: vadc
start: root
after-auth: dashboard

## node: root
title: Главная страница
url: /
start: true

## node: dashboard
title: Dashboard
url: /dashboard
menu: Dashboard

## node: target-groups
title: Target Groups
url: /target-groups
menu: Target Groups
`;

function writeModel(): string {
    const dir = mkdtempSync(join(tmpdir(), "atf-graph-"));
    writeFileSync(join(dir, "vadc.graph.md"), GRAPH);
    for (const node of ["dashboard", "target-groups"]) {
        for (const kind of ["positive", "negative"]) {
            const table = `${node.replace(/-/g, "_")}.${kind}`;
            const tail = node === "dashboard" && kind === "positive"
                ? "  -> link: target-groups | target_groups.positive.tc1\n"
                : "";
            writeFileSync(
                join(dir, `${table}.model.md`),
                `# table: ${table}\ntitle: ${node} ${kind}\nnode: ${node}\nkind: ${kind}\nrole: user\n\n` +
                    `## tc1: ${node} ${kind} [ADC-TEST-01]\n- открыть состояние ${node}\n` +
                    `  => состояние ${node} показано [ADC-TEST-01]\n${tail}`,
            );
        }
    }
    return dir;
}

test("TS graph routes and link expansion", () => {
    const dir = writeModel();
    const loaded = loadTextModelDir(dir);
    assert.deepEqual(loaded.problems, []);
    assert.equal(loaded.model.format, "graph");
    assert.ok(loaded.model.graph?.routes?.["target-groups"]?.length);
    const linked = (loaded.model.executions ?? []).filter((e) => e.sourceCase === "dashboard.positive.tc1");
    assert.equal(linked.length, 1);
    assert.deepEqual(linked[0].caseIds, ["dashboard.positive.tc1", "target_groups.positive.tc1"]);
});

test("TS graph codegen writes and verifies", () => {
    const dir = writeModel();
    const loaded = loadTextModelDir(dir);
    const config = {
        projectName: "test",
        paths: {
            root: dir, e2eDir: dir, requirementsDir: dir, requirementsIndex: join(dir, "index.md"),
            specsDir: join(dir, "specs"), pagesDir: join(dir, "pages"), testIdScanDirs: [],
        },
        roles: [{ sheet: "User", reqRole: "user", fixture: "user" }],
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
    const table = loaded.model.tables.find((t) => t.id === "dashboard.positive")!;
    const spec = renderGraphSpec(
        table,
        (loaded.model.executions ?? []).filter((e) => e.table === table.id),
        loaded.model.graph!,
        loaded.model.tc,
        config,
    );
    assert.match(spec, /open\(user\.page \?\? user, "\/"\)/);
    assert.match(spec, /runChain\(/);
    assert.match(spec, /open-menu-dashboard/);
    assert.ok(spec.endsWith("\n") && !spec.endsWith("\n\n"));
    const written = writeGeneratedFiles(loaded.model, config);
    assert.ok(written.some((path) => path.endsWith("vadc_graph.ts")));
    assert.deepEqual(verifyGeneratedFiles(loaded.model, config), []);
});
