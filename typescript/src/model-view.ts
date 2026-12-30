// Assembly, summary and structural diff of the test model.
//
// The source of truth is the `*.model.md` directory (1 file = 1 table): plain text,
// readable in git diff and by LLMs. Here the model is assembled into a projection
// for tools (`model.json`), a summary is printed and the version diff is computed.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { modelOptions } from "./config.js";
import { keyOf } from "./keys.js";
import { readPageModuleText } from "./page-ast.js";
import {
    epicOf,
    readDeferred,
    readEpicCatalog,
    readRequirements,
} from "./requirements.js";
import { loadTextModelDir } from "./text-model.js";
import type {
    EpicCatalog,
    ModelCase,
    ModelStep,
    ModelTable,
    ProjectConfig,
    RequirementRecord,
    TestModel,
} from "./types.js";

export interface ModelCoverage {
    total: number;
    covered: number;
    uncovered: string[];
    deferred: string[];
}

/// Model with projections for reports and the admin console.
export interface LoadedModel {
    model: TestModel & {
        source: string;
        sheets: string[];
        epics: Record<string, Record<string, string[]>>;
    };
    problems: string[];
    coverage: ModelCoverage;
    requirements: Map<string, RequirementRecord>;
    catalog: EpicCatalog;
}

/// Full Page Object text: the main file plus its `pages/<id>/*.ts` sections.
export function readPageText(pagesDir: string, id: string): string {
    return readPageModuleText(pagesDir, id);
}

/// Order sheet names: role order from the config, then the rest alphabetically.
function orderedSheets(tables: readonly ModelTable[], roles: readonly string[]): string[] {
    const present = new Set(tables.map((t) => t.sheet).filter(Boolean));
    const result: string[] = [];
    for (const name of roles) {
        if (present.has(name)) {
            result.push(name);
            present.delete(name);
        }
    }
    return [...result, ...[...present].sort((a, b) => a.localeCompare(b))];
}

/// Build the `epics[epicName][featureName] = [table.id, ...]` index.
function buildEpicsIndex(
    tables: readonly ModelTable[],
    cases: readonly ModelCase[],
    requirements: Map<string, RequirementRecord>,
): Record<string, Record<string, string[]>> {
    const epics: Record<string, Record<string, string[]>> = {};
    const tableOrder = new Map(tables.map((t, idx) => [t.id, idx]));
    const orderedCases = [...cases].sort(
        (a, b) => (tableOrder.get(a.table) ?? 0) - (tableOrder.get(b.table) ?? 0) || a.num - b.num,
    );
    for (const item of orderedCases) {
        for (const code of item.reqs) {
            const rec = requirements.get(code);
            const epicName = rec?.epicName ?? rec?.epic ?? item.epic ?? epicOf(code);
            const featureName = rec?.featureName ?? rec?.feature ?? item.feature ?? "General";
            epics[epicName] ??= {};
            epics[epicName][featureName] ??= [];
            if (!epics[epicName][featureName].includes(item.table)) {
                epics[epicName][featureName].push(item.table);
            }
        }
    }
    return epics;
}

/// Compute coverage of UI requirements by model test cases.
function computeCoverage(
    cases: readonly ModelCase[],
    requirements: Map<string, RequirementRecord>,
    deferred: Set<string>,
): ModelCoverage {
    const coveredSet = new Set(cases.flatMap((c) => c.reqs));
    const uncovered: string[] = [];
    const deferredList: string[] = [];
    let total = 0;
    let covered = 0;
    for (const [code, req] of requirements) {
        if (req.kind !== "UI") continue;
        if (deferred.has(epicOf(code))) {
            deferredList.push(code);
            continue;
        }
        total += 1;
        if (coveredSet.has(code)) covered += 1;
        else uncovered.push(code);
    }
    return { total, covered, uncovered, deferred: deferredList };
}

/// Read the text model directory together with the project requirements.
export function loadModel(
    config: ProjectConfig,
    {
        modelDir = config.paths.modelDir,
        docsDir = config.paths.requirementsDir,
        indexPath = config.paths.requirementsIndex,
        deferredPath = config.paths.deferred,
    }: {
        modelDir?: string;
        docsDir?: string;
        indexPath?: string;
        deferredPath?: string;
    } = {},
): LoadedModel {
    const catalog = readEpicCatalog(indexPath as string);
    const requirements = readRequirements(docsDir as string, { catalog });
    const deferred = readDeferred(deferredPath);
    // The configured model source is the source of truth; an explicit
    // `modelDir` override is used by callers that read an ad-hoc directory.
    const { model: base, problems } =
        modelDir !== config.paths.modelDir
            ? loadTextModelDir(modelDir as string, {
                  requirements,
                  catalog,
                  deferred,
                  generators: config.dataGenerators ? new Set(config.dataGenerators) : undefined,
                  options: modelOptions(config),
              })
            : config.modelSource.load({
                  requirements,
                  catalog,
                  deferred,
                  generators: config.dataGenerators ? new Set(config.dataGenerators) : undefined,
                  options: modelOptions(config),
              });

    // Stable order of tables (by sheet → id) and cases (by table → num).
    const sheetOrder = config.roles.map((role) => role.sheet);
    const sheetRank = (name: string) => {
        const idx = sheetOrder.indexOf(name);
        return idx >= 0 ? idx : sheetOrder.length;
    };
    const tables = [...base.tables].sort(
        (a, b) => sheetRank(a.sheet) - sheetRank(b.sheet) || a.id.localeCompare(b.id),
    );
    const tableRank = new Map(tables.map((t, idx) => [t.id, idx]));
    const tc = [...base.tc].sort(
        (a, b) => (tableRank.get(a.table) ?? 0) - (tableRank.get(b.table) ?? 0) || a.num - b.num,
    );

    const source = modelDir && modelDir.startsWith(config.paths.root)
        ? modelDir.slice(config.paths.root.length + 1).replace(/\\/g, "/")
        : modelDir;

    const model = {
        source: source ?? "",
        format: base.format,
        sheets: orderedSheets(tables, sheetOrder),
        epics: buildEpicsIndex(tables, tc, requirements),
        tables,
        tc,
        ...(base.graph ? { graph: base.graph } : {}),
        ...(base.graphs ? { graphs: base.graphs } : {}),
        ...(base.executions ? { executions: base.executions } : {}),
    };
    const coverage = computeCoverage(tc, requirements, deferred);
    return { model, problems, coverage, requirements, catalog };
}

/// Write the assembled model (`model.json`).
export function writeModelJson(model: unknown, outPath: string): void {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(model, null, 2)}\n`, "utf8");
}

/// Compact text summary of the model (`diff --text`).
export function modelText(model: TestModel): string {
    const lines = [`# ATF model (${model?.format ?? "?"})`];
    for (const table of model?.tables ?? []) {
        const path = (table.states ?? []).map((state) => state.url ?? state.title).join(" → ");
        lines.push(
            `table ${table.id} | ${table.sheet} | ${table.epic ?? "?"} / ${table.feature ?? "?"}` +
                ` | roles: ${(table.roles ?? []).join(",") || "-"} | path: ${path || "-"}`,
        );
    }
    const tables = new Map(model.tables.map((table) => [table.id, table]));
    for (const item of model?.tc ?? []) {
        const table = tables.get(item.table);
        const path = (table?.states ?? []).map((state) => state.url ?? state.title).join(" → ");
        lines.push(
            `case ${item.id} | ${item.title || "-"} | req: ${(item.reqs ?? []).join(",")}` +
                ` | roles: ${(item.roles ?? []).join(",") || "-"} | path: ${path || "-"}`,
        );
        for (const step of item.steps ?? []) {
            const savePart = step.save ? " | save: " + step.save : "";
            lines.push("  step " + step.id + " | " + step.text + " | data: " + (step.data ?? "-") + savePart);
            for (const expect of step.expects ?? []) {
                lines.push(
                    `    expect ${expect.id} | ${expect.text}` +
                        (expect.data ? ` | data: ${expect.data}` : ""),
                );
            }
        }
    }
    return lines.join("\n");
}

const codeList = (items: readonly string[] | undefined) => [...new Set(items ?? [])].sort();

/// Structural model diff: tables, cases, steps, expectations and requirements.
export function diffModels(before: TestModel | null, after: TestModel) {
    const result = {
        tables: { added: [] as string[], removed: [] as string[] },
        cases: {
            added: [] as string[],
            removed: [] as string[],
            changed: [] as Array<{ id: string; changes: string[]; before: ModelCase; after: ModelCase }>,
        },
        steps: {
            added: [] as Array<{ case: string; id: string; text: string }>,
            removed: [] as Array<{ case: string; id: string; text: string }>,
            changed: [] as Array<{ case: string; id: string; before: ModelStep; after: ModelStep }>,
        },
        expects: {
            added: [] as Array<{ case: string; step: string; id: string; text: string }>,
            removed: [] as Array<{ case: string; step: string; id: string; text: string }>,
            changed: [] as Array<{ case: string; step: string; id: string; before: any; after: any }>,
        },
        requirements: { added: [] as string[], removed: [] as string[] },
        graphs: {
            added: [] as string[],
            removed: [] as string[],
            nodes: {
                added: [] as Array<{ graph: string; id: string }>,
                removed: [] as Array<{ graph: string; id: string }>,
                changed: [] as Array<{ graph: string; id: string; changes: string[] }>,
            },
            edges: {
                added: [] as Array<{ graph: string; id: string }>,
                removed: [] as Array<{ graph: string; id: string }>,
                changed: [] as Array<{ graph: string; id: string; changes: string[] }>,
            },
        },
        executions: {
            added: [] as string[],
            removed: [] as string[],
            changed: [] as Array<{ id: string; changes: string[] }>,
        },
    };

    const beforeTables = new Map((before?.tables ?? []).map((t) => [t.id, t]));
    const afterTables = new Map((after?.tables ?? []).map((t) => [t.id, t]));
    for (const id of afterTables.keys()) if (!beforeTables.has(id)) result.tables.added.push(id);
    for (const id of beforeTables.keys()) if (!afterTables.has(id)) result.tables.removed.push(id);

    const beforeCases = new Map((before?.tc ?? []).map((c) => [c.id, c]));
    const afterCases = new Map((after?.tc ?? []).map((c) => [c.id, c]));
    for (const id of afterCases.keys()) if (!beforeCases.has(id)) result.cases.added.push(id);
    for (const [id, item] of beforeCases) {
        const next = afterCases.get(id);
        if (!next) {
            result.cases.removed.push(id);
            continue;
        }
        const changes: string[] = [];
        if ((item.title ?? "") !== (next.title ?? "")) changes.push("title");
        if (codeList(item.reqs).join(",") !== codeList(next.reqs).join(",")) changes.push("requirements");
        if (codeList(item.roles).join(",") !== codeList(next.roles).join(",")) changes.push("role");
        if (codeList(item.tags).join(",") !== codeList(next.tags).join(",")) changes.push("tags");
        if (changes.length) result.cases.changed.push({ id, changes, before: item, after: next });

        const beforeSteps = new Map(item.steps.map((s) => [keyOf(s), s] as const));
        const afterSteps = new Map(next.steps.map((s) => [keyOf(s), s] as const));
        for (const [stepId, step] of afterSteps) {
            const prev = beforeSteps.get(stepId);
            if (!prev) {
                result.steps.added.push({ case: id, id: stepId, text: step.text });
                continue;
            }
            if (
                (prev.text ?? "") !== (step.text ?? "") ||
                (prev.data ?? null) !== (step.data ?? null) ||
                (prev.save ?? null) !== (step.save ?? null)
            ) {
                result.steps.changed.push({ case: id, id: stepId, before: prev, after: step });
            }
            const beforeExpects = new Map(prev.expects.map((e) => [keyOf(e), e] as const));
            const afterExpects = new Map(step.expects.map((e) => [keyOf(e), e] as const));
            for (const [expectId, expect] of afterExpects) {
                const old = beforeExpects.get(expectId);
                if (!old) {
                    result.expects.added.push({ case: id, step: stepId, id: expectId, text: expect.text });
                    continue;
                }
                if ((old.text ?? "") !== (expect.text ?? "") || (old.data ?? null) !== (expect.data ?? null)) {
                    result.expects.changed.push({ case: id, step: stepId, id: expectId, before: old, after: expect });
                }
            }
            for (const [expectId, expect] of beforeExpects) {
                if (!afterExpects.has(expectId)) {
                    result.expects.removed.push({ case: id, step: stepId, id: expectId, text: expect.text });
                }
            }
        }
        for (const [stepId, step] of beforeSteps) {
            if (!afterSteps.has(stepId)) result.steps.removed.push({ case: id, id: stepId, text: step.text });
        }
    }

    const beforeReqs = new Set((before?.tc ?? []).flatMap((c) => c.reqs));
    const afterReqs = new Set((after?.tc ?? []).flatMap((c) => c.reqs));
    for (const code of afterReqs) if (!beforeReqs.has(code)) result.requirements.added.push(code);
    for (const code of beforeReqs) if (!afterReqs.has(code)) result.requirements.removed.push(code);

    // Graphs: nodes, edges and their steps.
    const graphsOf = (model?: TestModel | null) => model?.graphs ?? (model?.graph ? [model.graph] : []);
    const beforeGraphs = new Map(graphsOf(before).map((graph) => [graph.id, graph]));
    const afterGraphs = new Map(graphsOf(after).map((graph) => [graph.id, graph]));
    for (const id of afterGraphs.keys()) if (!beforeGraphs.has(id)) result.graphs.added.push(id);
    for (const id of beforeGraphs.keys()) if (!afterGraphs.has(id)) result.graphs.removed.push(id);
    const stepSignature = (steps: ModelStep[] | undefined) =>
        JSON.stringify(
            (steps ?? []).map((step) => ({
                text: step.text,
                id: step.id ?? null,
                data: step.data ?? null,
                save: step.save ?? null,
                expects: (step.expects ?? []).map((exp) => ({
                    text: exp.text,
                    id: exp.id ?? null,
                    data: exp.data ?? null,
                })),
            })),
        );
    for (const [graphId, graph] of afterGraphs) {
        const previous = beforeGraphs.get(graphId);
        if (!previous) continue;
        const beforeNodes = new Map(previous.nodes.map((node) => [node.id, node]));
        const afterNodes = new Map(graph.nodes.map((node) => [node.id, node]));
        for (const id of afterNodes.keys()) if (!beforeNodes.has(id)) result.graphs.nodes.added.push({ graph: graphId, id });
        for (const id of beforeNodes.keys()) if (!afterNodes.has(id)) result.graphs.nodes.removed.push({ graph: graphId, id });
        for (const [id, node] of afterNodes) {
            const old = beforeNodes.get(id);
            if (!old) continue;
            const changes: string[] = [];
            for (const field of ["title", "url", "menu", "start", "afterAuth", "allowSingleKind", "allowStartTables"] as const) {
                if ((old[field] ?? "") !== (node[field] ?? "")) changes.push(field);
            }
            if (changes.length) result.graphs.nodes.changed.push({ graph: graphId, id, changes });
        }
        const beforeEdges = new Map(previous.edges.map((edge) => [edge.id, edge]));
        const afterEdges = new Map(graph.edges.map((edge) => [edge.id, edge]));
        for (const id of afterEdges.keys()) if (!beforeEdges.has(id)) result.graphs.edges.added.push({ graph: graphId, id });
        for (const id of beforeEdges.keys()) if (!afterEdges.has(id)) result.graphs.edges.removed.push({ graph: graphId, id });
        for (const [id, edge] of afterEdges) {
            const old = beforeEdges.get(id);
            if (!old) continue;
            const changes: string[] = [];
            if (old.source !== edge.source || old.target !== edge.target) changes.push("endpoints");
            if (stepSignature(old.steps) !== stepSignature(edge.steps)) changes.push("steps");
            if (changes.length) result.graphs.edges.changed.push({ graph: graphId, id, changes });
        }
    }

    // Executions: chains, route steps, roles.
    const beforeExecutions = new Map((before?.executions ?? []).map((item) => [item.id, item]));
    const afterExecutions = new Map((after.executions ?? []).map((item) => [item.id, item]));
    for (const id of afterExecutions.keys()) if (!beforeExecutions.has(id)) result.executions.added.push(id);
    for (const id of beforeExecutions.keys()) if (!afterExecutions.has(id)) result.executions.removed.push(id);
    for (const [id, execution] of afterExecutions) {
        const old = beforeExecutions.get(id);
        if (!old) continue;
        const changes: string[] = [];
        if (JSON.stringify(old.path ?? []) !== JSON.stringify(execution.path ?? [])) changes.push("path");
        if ((old.role ?? "") !== (execution.role ?? "")) changes.push("role");
        if (JSON.stringify(old.caseIds ?? []) !== JSON.stringify(execution.caseIds ?? [])) changes.push("cases");
        if ((old.links ?? 0) !== (execution.links ?? 0)) changes.push("links");
        if (changes.length) result.executions.changed.push({ id, changes });
    }
    return result;
}

/// Human-readable `diffModels` output for the console.
export function formatDiff(diff: ReturnType<typeof diffModels>): string {
    const lines: string[] = [];
    const list = (title: string, items: string[]) => {
        if (!items.length) return;
        lines.push(title);
        for (const item of items) lines.push(`  ${item}`);
    };
    list("+ tables", diff.tables.added.map((id) => `+ ${id}`));
    list("− tables", diff.tables.removed.map((id) => `− ${id}`));
    for (const item of diff.cases.added) lines.push(`+ case ${item}`);
    for (const item of diff.cases.removed) lines.push(`− case ${item}`);
    for (const item of diff.cases.changed) {
        lines.push(`~ case ${item.id}: ${item.changes.join(", ")}`);
        if (item.changes.includes("title")) {
            lines.push(`    "${item.before.title}" → "${item.after.title}"`);
        }
        if (item.changes.includes("requirements")) {
            lines.push(`    req: ${codeList(item.before.reqs).join(", ") || "-"} → ${codeList(item.after.reqs).join(", ") || "-"}`);
        }
    }
    for (const item of diff.steps.added) lines.push(`+ step ${item.case}/${item.id}: ${item.text}`);
    for (const item of diff.steps.removed) lines.push(`− step ${item.case}/${item.id}: ${item.text}`);
    for (const item of diff.steps.changed) {
        const saveBefore = item.before.save ?? "-";
        const saveAfter = item.after.save ?? "-";
        const saveNote = saveBefore !== saveAfter ? ", save " + saveBefore + " → " + saveAfter : "";
        lines.push(
            `~ step ${item.case}/${item.id}: "${item.before.text}" → "${item.after.text}", data ${item.before.data ?? "-"} → ${item.after.data ?? "-"}${saveNote}`,
        );
    }
    for (const item of diff.expects.added) lines.push(`+ expectation ${item.case}/${item.step}/${item.id}: ${item.text}`);
    for (const item of diff.expects.removed) lines.push(`− expectation ${item.case}/${item.step}/${item.id}: ${item.text}`);
    for (const item of diff.expects.changed) {
        lines.push(`~ expectation ${item.case}/${item.step}/${item.id}: "${item.before.text}" → "${item.after.text}"`);
    }
    list("+ requirements", diff.requirements.added.map((code) => `+ ${code}`));
    list("− requirements", diff.requirements.removed.map((code) => `− ${code}`));
    list("+ graphs", diff.graphs.added.map((id) => `+ ${id}`));
    list("− graphs", diff.graphs.removed.map((id) => `− ${id}`));
    for (const item of diff.graphs.nodes.added) lines.push(`+ node ${item.graph}/${item.id}`);
    for (const item of diff.graphs.nodes.removed) lines.push(`− node ${item.graph}/${item.id}`);
    for (const item of diff.graphs.nodes.changed) lines.push(`~ node ${item.graph}/${item.id}: ${item.changes.join(", ")}`);
    for (const item of diff.graphs.edges.added) lines.push(`+ edge ${item.graph}/${item.id}`);
    for (const item of diff.graphs.edges.removed) lines.push(`− edge ${item.graph}/${item.id}`);
    for (const item of diff.graphs.edges.changed) lines.push(`~ edge ${item.graph}/${item.id}: ${item.changes.join(", ")}`);
    for (const item of diff.executions.added) lines.push(`+ execution ${item}`);
    for (const item of diff.executions.removed) lines.push(`− execution ${item}`);
    for (const item of diff.executions.changed) lines.push(`~ execution ${item.id}: ${item.changes.join(", ")}`);
    return lines.length ? lines.join("\n") : "No changes.";
}

/// Brief parse summary for the console.
export function formatSummary(
    model: LoadedModel["model"],
    problems: readonly string[],
    coverage: ModelCoverage | null = null,
): string {
    const lines: string[] = [];
    const steps = model.tc.reduce((sum, item) => sum + item.steps.length, 0);
    const expects = model.tc.reduce(
        (sum, item) => sum + item.steps.reduce((count, step) => count + step.expects.length, 0),
        0,
    );
    lines.push(`Sheets: ${model.sheets.length}, tables: ${model.tables.length}, cases: ${model.tc.length}`);
    lines.push(`Steps: ${steps}, expectations: ${expects}`);
    for (const [epic, features] of Object.entries(model.epics)) {
        const tables = Object.values(features).flat();
        lines.push(`  ${epic}: features ${Object.keys(features).length}, tables ${tables.length}`);
    }
    const reqs = new Set(model.tc.flatMap((item) => item.reqs));
    lines.push(`Requirements in cases: ${reqs.size}`);
    if (coverage) {
        lines.push(`Requirement coverage: ${coverage.covered} of ${coverage.total}`);
        if (coverage.uncovered.length) lines.push(`  without cases: ${coverage.uncovered.join(", ")}`);
        if (coverage.deferred.length) lines.push(`  deferred (deferred.json): ${coverage.deferred.length}`);
    }
    if (problems.length) {
        lines.push(`Problems (${problems.length}):`);
        for (const problem of problems) lines.push(`  - ${problem}`);
    } else {
        lines.push("No problems.");
    }
    return lines.join("\n");
}
