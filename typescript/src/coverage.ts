// Requirement coverage by automated tests: requirements → model → Page Objects → run.
//
// Three levels per requirement:
//   case          — the model has a case tagged `req: EPIC-FEATURE-NUMBER`;
//   automation    — every step and expectation of the case has an implemented
//                   Page function rather than a `NotImplemented` stub in the
//                   table's Page Objects module;
//   run           — from the latest Allure run (tag `@EPIC-FEATURE-NUMBER`).

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { checkRatchet, readBaseline, updateBaseline } from "./baseline.js";
import { graphPageForCase, graphPageId, modelGraphs, routeKeysByCase } from "./graph.js";
import { keyOf } from "./keys.js";
import { epicOf, readDeferred, readEpicCatalog, readRequirements } from "./requirements.js";
import { readAllureResults } from "./results.js";
import { parseCliOptions } from "./cli-options.js";
import type { ProjectConfig } from "./types.js";
import { readPageText } from "./model-view.js";
import { analyzePageObject, loadAssertionHelpers, pageObjectId } from "./page-ast.js";

export interface PageKeys {
    action: Set<string>;
    check: Set<string>;
}

export interface CoverageRow {
    code: string;
    epic: string;
    kind: string;
    visibility?: string;
    cases: number;
    automated: boolean;
    deferred: boolean;
    run: string;
}

export interface CoverageReport {
    rows: CoverageRow[];
    epics: Array<Record<string, any>>;
    total: Record<string, any>;
    allure?: boolean;
}

/// Read the built model (`model.json`). `null` — the model is missing.
export function readModelJson(path: string): any | null {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8"));
}

/// Implemented keys of a Page Objects file: `{ action: Set, check: Set }`.
///
/// Uses the same AST analyzer as the gate, so any quote style is recognized and
/// a stub or a weak check is never reported as automated.
export function implementedKeys(text: string, assertionHelpers?: ReadonlySet<string>): PageKeys {
    const analysis = analyzePageObject(text, { assertionHelpers });
    const action = new Set<string>();
    const check = new Set<string>();
    for (const [key, info] of analysis.actions) {
        if (info.status === "implemented") action.add(key);
    }
    for (const [key, info] of analysis.checks) {
        if (info.status === "implemented") check.add(key);
    }
    return { action, check };
}

/// Page Objects of every model table: `Map(table → { action, check })`.
export function readPages(
    pagesDir: string,
    tables: readonly { id: string; pageObject?: string | null }[],
    graphIds: string | readonly string[] | null = null,
    assertionHelpers?: ReadonlySet<string>,
): Map<string, PageKeys> {
    const pages = new Map<string, PageKeys>();
    const tablesById = new Map(tables.map((table) => [table.id, table]));
    for (const table of tables) {
        const pageId = pageObjectId(table.id, tablesById);
        if (!pages.has(pageId)) {
            pages.set(pageId, implementedKeys(readPageText(pagesDir, pageId), assertionHelpers));
        }
        pages.set(table.id, pages.get(pageId) as PageKeys);
    }
    const ids = graphIds == null ? [] : typeof graphIds === "string" ? [graphIds] : graphIds;
    for (const graphId of ids) {
        if (graphId) pages.set(graphId, implementedKeys(readPageText(pagesDir, graphId), assertionHelpers));
    }
    return pages;
}

/// A case is automated when every step and expectation has an implemented function.
export function isAutomated(item: any, page: PageKeys | undefined): boolean {
    if (!page) return false;
    for (const step of item.steps) {
        if (!page.action.has(keyOf(step))) return false;
        for (const expect of step.expects) if (!page.check.has(keyOf(expect))) return false;
    }
    return true;
}

/// Summary by requirements and epics. `deferred` — epics whose model is deferred.
export function analyze({ requirements, model, pages, statuses, deferred = null }: {
    requirements: Map<string, any>;
    model: any;
    pages: Map<string, PageKeys>;
    statuses: Map<string, { status: string }> | null;
    deferred?: Set<string> | null;
}): CoverageReport {
    const byReq = new Map<string, any[]>();
    for (const item of model?.tc ?? []) {
        for (const code of item.reqs) {
            const list = byReq.get(code) ?? [];
            list.push(item);
            byReq.set(code, list);
        }
    }
    const isDeferred = (code: string) => Boolean(deferred?.has(epicOf(code)));

    // Route steps of a state graph run through the graph Page Object of the
    // table's graph, so a case is automated only when its table functions and
    // its own graph route functions exist.
    const routeKeys = routeKeysByCase(model);
    const graphPageFor = (item: any): PageKeys | undefined => {
        const ref = graphPageForCase(model, item.id);
        return ref.pageId ? pages.get(ref.pageId) : undefined;
    };
    const isCaseAutomated = (item: any): boolean => {
        if (!isAutomated(item, pages.get(item.table))) return false;
        const route = routeKeys.get(item.id);
        if (!route) return true;
        const graphPage = graphPageFor(item);
        if (!graphPage) return false;
        for (const key of route.actions) if (!graphPage.action.has(key)) return false;
        for (const key of route.checks) if (!graphPage.check.has(key)) return false;
        return true;
    };

    const epics = new Map<string, any>();
    const rows: CoverageRow[] = [];
    for (const [code, requirement] of requirements) {
        const epic = epicOf(code);
        const cases = byReq.get(code) ?? [];
        const automated = cases.some(isCaseAutomated);
        const run = statuses?.get(code) ?? null;
        const green = !run ? "none" : run.status;
        rows.push({
            code,
            epic,
            kind: requirement.kind,
            visibility: requirement.visibility,
            cases: cases.length,
            automated,
            deferred: requirement.kind === "UI" && isDeferred(code),
            run: green,
        });

        const bucket = epics.get(epic) ?? {
            epic,
            total: 0,
            ui: 0,
            withCase: 0,
            automated: 0,
            green: 0,
            reference: 0,
            deferred: 0,
        };
        bucket.total += 1;
        if (requirement.kind === "UI") {
            bucket.ui += 1;
            if (cases.length) bucket.withCase += 1;
            if (automated) bucket.automated += 1;
            if (green === "passed") bucket.green += 1;
            if (!cases.length && isDeferred(code)) bucket.deferred += 1;
        } else {
            bucket.reference += 1;
        }
        epics.set(epic, bucket);
    }

    const list = [...epics.values()].sort((a, b) => a.epic.localeCompare(b.epic));
    const total: Record<string, any> = {
        epic: "TOTAL",
        total: 0,
        ui: 0,
        withCase: 0,
        automated: 0,
        green: 0,
        reference: 0,
        deferred: 0,
    };
    for (const item of list) {
        for (const key of ["total", "ui", "withCase", "automated", "green", "reference", "deferred"]) {
            total[key] += item[key];
        }
    }
    total.uiActive = total.ui - total.deferred;
    return { rows, epics: list, total };
}

const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);

/// Requirement breakdown: model cases, steps and expectations with Page-function keys.
export function describeRequirement({ requirements, model, pages, code, requirementsDir = "requirements documents" }: {
    requirements: Map<string, any>;
    model: any;
    pages: Map<string, PageKeys>;
    code: string;
    requirementsDir?: string;
}): string[] {
    const requirement = requirements.get(code);
    if (!requirement) return [`Requirement ${code} is missing from ${requirementsDir}.`];
    const lines = [`${code}: ${requirement.text}`];
    lines.push(
        `  epic ${requirement.epicName ?? requirement.epic}, feature ${requirement.featureName ?? requirement.feature}, ` +
            `role ${requirement.role}, screen ${requirement.screen}, kind ${requirement.kind}, file ${requirement.file}`,
    );
    const cases = (model?.tc ?? []).filter((item: any) => item.reqs.includes(code));
    if (!cases.length) {
        lines.push("  no cases in the model");
        return lines;
    }
    for (const item of cases) {
        const page = pages.get(item.table) ?? { action: new Set(), check: new Set() };
        lines.push(`  ${item.id} — ${item.title || "(no description)"} [${item.table}]`);
        for (const step of item.steps) {
            const key = keyOf(step);
            const mark = page.action.has(key) ? "ok" : "TODO";
            lines.push(`    step    ${mark.padEnd(4)} ${key} — ${step.text}`);
            for (const expect of step.expects) {
                const expectKey = keyOf(expect);
                const expectMark = page.check.has(expectKey) ? "ok" : "TODO";
                lines.push(`      expect  ${expectMark.padEnd(4)} ${expectKey} — ${expect.text}`);
            }
        }
    }
    return lines;
}

/// Coverage table for the console.
export function formatTable(report: CoverageReport, { allure = true } = {}): string {
    const head = ["Epic", "requirements", "UI", "with case", "deferred", "automated"];
    if (allure) head.push("green");
    const lines = [head.join(" | ")];
    for (const item of [...report.epics, report.total]) {
        const cells = [
            item.epic,
            item.total,
            item.ui,
            item.withCase,
            item.deferred,
            `${item.automated} (${percent(item.automated, item.ui - item.deferred)}%)`,
        ];
        if (allure) cells.push(item.green);
        lines.push(cells.join(" | "));
    }
    lines.push(
        `Automated: ${report.total.automated} of ${report.total.ui - report.total.deferred} requirements ` +
            `(${percent(report.total.automated, report.total.ui - report.total.deferred)}%); ` +
            `deferred: ${report.total.deferred}; reference outside tests: ${report.total.reference}.`,
    );
    return lines.join("\n");
}

export interface CollectedCoverage {
    requirements: Map<string, any>;
    model: any;
    pages: Map<string, PageKeys>;
    deferred: Set<string>;
    allure: Map<string, any> | null;
    report: CoverageReport;
}

/// Collect requirements, model, Page Objects and the report from the repository.
export function collect(config: ProjectConfig, { withAllure = true }: { withAllure?: boolean } = {}): CollectedCoverage | null {
    const catalog = readEpicCatalog(config.paths.requirementsIndex);
    const requirements = readRequirements(config.paths.requirementsDir, { catalog });
    const model = readModelJson(config.paths.modelJson as string);
    if (!model) return null;
    const pages = readPages(
        config.paths.pagesDir,
        model.tables,
        modelGraphs(model).map((graph) => graphPageId(graph)),
        loadAssertionHelpers(config.paths.pageHelperDirs),
    );
    const deferred = readDeferred(config.paths.deferred);
    const allure = withAllure ? readAllureResults(config.paths.allureDir as string) : null;
    const report = analyze({ requirements, model, pages, statuses: allure, deferred });
    report.allure = allure !== null && allure.size > 0;
    return { requirements, model, pages, deferred, allure, report };
}

/// The next non-automated `UI` requirement that has a ready case.
///
/// Sorting is by the number of remaining functions: cases where most of the
/// work is already done come first. `null` — every requirement with cases is automated.
export function nextRequirement({ report, model, pages }: CollectedCoverage): { code: string; todo: number; cases: string[] } | null {
    const candidates: Array<{ code: string; todo: number; cases: string[] }> = [];
    for (const row of report.rows) {
        if (row.kind !== "UI" || row.automated || row.deferred || !row.cases) continue;
        const cases = (model.tc ?? []).filter((item: any) => item.reqs.includes(row.code));
        let todo = 0;
        for (const item of cases) {
            const page = pages.get(item.table);
            for (const step of item.steps) {
                if (!page?.action?.has(keyOf(step))) todo += 1;
                for (const expect of step.expects) {
                    if (!page?.check?.has(keyOf(expect))) todo += 1;
                }
            }
        }
        candidates.push({ code: row.code, todo, cases: cases.map((item: any) => item.id) });
    }
    candidates.sort((a, b) => a.todo - b.todo || a.code.localeCompare(b.code));
    return candidates[0] ?? null;
}

/// CLI command `coverage`.
export function coverageCommand(config: ProjectConfig, argv: readonly string[]): number {
    const options = parseCliOptions(argv);

    const collected = collect(config, { withAllure: options.get("static") !== true });
    if (!collected) {
        console.error(`No ${config.paths.modelJson}: run \`atf parse\` first.`);
        return 2;
    }
    const { requirements, model, pages, report } = collected;

    if (options.get("next") === true) {
        const next = nextRequirement(collected);
        if (!next) {
            console.log("All UI requirements with ready cases are automated.");
            return 0;
        }
        if (options.get("json") === true) {
            console.log(JSON.stringify(next, null, 2));
        } else {
            console.log(
                `Next requirement: ${next.code} — functions left: ${next.todo}, ` +
                    `cases: ${next.cases.join(", ")}`,
            );
        }
        return 0;
    }

    if (options.get("json") === true) {
        console.log(JSON.stringify(report, null, 2));
    } else {
        console.log(formatTable(report, { allure: report.allure }));
        const uncovered = report.rows.filter((row) => row.kind === "UI" && !row.cases && !row.deferred);
        if (uncovered.length) console.log(`Without a case in the model: ${uncovered.map((row) => row.code).join(", ")}`);
    }

    const minRaw = options.get("min");
    let min = 0;
    if (minRaw !== undefined) {
        const parsed = typeof minRaw === "string" ? Number(minRaw) : Number.NaN;
        if (!Number.isFinite(parsed)) {
            console.error("coverage: --min must be a number");
            return 2;
        }
        min = parsed;
    }
    const show = options.get("req");
    if (show) {
        for (const code of String(show).split(",")) {
            console.log(describeRequirement({ requirements, model, pages, code: code.trim(), requirementsDir: config.paths.requirementsDir }).join("\n"));
            console.log("");
        }
    }
    const share = percent(report.total.automated, report.total.ui - report.total.deferred);
    if (min > 0 && share < min) {
        console.error(`Coverage ${share}% is below the threshold ${min}%.`);
        return 1;
    }

    const baselineFlag = options.get("baseline");
    const writeFlag = options.get("write-baseline");
    const defaultBaseline = config.paths.baseline as string;
    if (writeFlag !== undefined) {
        const path = resolve(typeof writeFlag === "string" ? writeFlag : defaultBaseline);
        updateBaseline(path, "coverage", {
            automated: report.total.automated,
            ui: report.total.ui - report.total.deferred,
        });
        console.log(`Coverage baseline written: ${path}`);
    }
    if (baselineFlag !== undefined) {
        const path = resolve(typeof baselineFlag === "string" ? baselineFlag : defaultBaseline);
        const baseline = readBaseline(path);
        if (!baseline?.coverage) {
            console.error(`No coverage baseline: ${path}`);
            return 2;
        }
        const result = checkRatchet({
            label: "Automated",
            current: report.total.automated,
            baseline: baseline.coverage.automated,
        });
        if (result.problem) {
            console.error(result.problem);
            return 1;
        }
        if (result.improved) console.log(result.improved);
    }
    return 0;
}