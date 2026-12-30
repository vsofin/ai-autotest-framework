// Traceability: typed links "requirement → case → step → Page function"
// and the status of the latest run.
//
// Sources: requirements documents (codes and texts), the test model
// `model.json`, Page Objects `pages/`, the latest run `results.json` and the
// retired-code registry `retired.json`.
//
// The `traceability.json` output is deterministic for unchanged inputs: the
// time is taken from the latest run, not "now". The file is committed together
// with `results.json` — reports and reviews see the same picture.
//
// Three link types:
//   requirement --covered-by--> case       (the model case is tagged `req:`)
//   case --has-step--> step                (a case step or expectation)
//   step --implemented-by--> action/check  (or a gap: no function in the Page Object)

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { graphPageForCase, graphPageId, modelGraphs, routeKeysByCase } from "./graph.js";
import { keyOf } from "./keys.js";
import { loadAssertionHelpers, pageObjectId } from "./page-ast.js";
import { diffLine, sameText } from "./text.js";
import { readDeferred, readEpicCatalog, readRequirements, readRetired } from "./requirements.js";
import { implementedKeys, readModelJson } from "./coverage.js";
import { readPageText } from "./model-view.js";
import { optionString, parseCliOptions } from "./cli-options.js";
import type { ProjectConfig } from "./types.js";

/// Registry of retired codes: `{ codes: [{ code, reason }] }`. A code that left
/// the requirements stays here as a tombstone — the number is never reused.
export { readRetired };

/// Requirement statuses from the latest run: `atf results` writes `results.json`.
export function readRunResults(path: string): { generatedAt: string | null; requirements: Record<string, any> } {
    if (!existsSync(path)) return { generatedAt: null, requirements: {} };
    try {
        const data = JSON.parse(readFileSync(path, "utf8"));
        return {
            generatedAt: data.generatedAt ?? null,
            requirements: data.requirements ?? {},
        };
    } catch {
        return { generatedAt: null, requirements: {} };
    }
}

/// Build traceability and structural problems.
export function buildTraceability({ requirements, model, deferred, results, retired, pagesDir, pageHelperDirs }: {
    requirements: Map<string, any>;
    model: any;
    deferred: Set<string>;
    results: { generatedAt: string | null; requirements: Record<string, any> };
    retired: Map<string, string>;
    pagesDir: string;
    pageHelperDirs?: readonly string[];
}) {
    const links: Array<{ type: string; from: string; to: string }> = [];
    const problems: string[] = [];
    const gaps: string[] = [];
    const known = new Set(requirements.keys());

    // Codes in the model: the "requirement — case" link and the registry check.
    const casesByReq = new Map<string, any[]>();
    for (const item of model?.tc ?? []) {
        for (const code of item.reqs ?? []) {
            if (!known.has(code)) {
                if (retired.has(code)) {
                    problems.push(`retired code ${code} is still marked in case ${item.id}`);
                } else {
                    problems.push(`code ${code} from case ${item.id} is missing from requirements documents`);
                }
                continue;
            }
            links.push({ type: "covered-by", from: `requirement:${code}`, to: `case:${item.id}` });
            const list = casesByReq.get(code) ?? [];
            list.push(item);
            casesByReq.set(code, list);
        }
    }

    for (const code of retired.keys()) {
        if (known.has(code)) problems.push(`retired code ${code} is declared again in requirements documents`);
    }

    const assertionHelpers = loadAssertionHelpers(pageHelperDirs);
    const tablesById = new Map<string, any>((model?.tables ?? []).map((table: any) => [table.id, table]));
    const pageKeys = new Map<string, { action: Set<string>; check: Set<string> }>();
    for (const table of model?.tables ?? []) {
        const pageId = pageObjectId(table.id, tablesById);
        if (!pageKeys.has(pageId)) {
            pageKeys.set(pageId, implementedKeys(readPageText(pagesDir, pageId), assertionHelpers));
        }
        pageKeys.set(table.id, pageKeys.get(pageId) as { action: Set<string>; check: Set<string> });
    }
    for (const graph of modelGraphs(model)) {
        const graphStem = graphPageId(graph);
        pageKeys.set(graphStem, implementedKeys(readPageText(pagesDir, graphStem), assertionHelpers));
    }
    const routeKeys = routeKeysByCase(model);

    // Steps and expectations: the link to Page functions; a missing function is a gap.
    for (const item of model?.tc ?? []) {
        const page = pageKeys.get(item.table) ?? { action: new Set(), check: new Set() };
        const pageName = pageObjectId(String(item.table), tablesById);
        for (const step of item.steps ?? []) {
            const stepId = `step:${item.id}#${keyOf(step)}`;
            links.push({ type: "has-step", from: `case:${item.id}`, to: stepId });
            const actionKey = keyOf(step);
            if (page.action.has(actionKey)) {
                links.push({ type: "implemented-by", from: stepId, to: `action:${actionKey}` });
            } else {
                links.push({ type: "missing", from: stepId, to: `action:${actionKey}` });
                gaps.push(`step ${item.id}/${actionKey} has no Page function in ${pageName}.ts`);
            }
            for (const expect of step.expects ?? []) {
                const expectId = `${stepId}/check#${keyOf(expect)}`;
                links.push({ type: "verified-by", from: stepId, to: expectId });
                const checkKey = keyOf(expect);
                if (page.check.has(checkKey)) {
                    links.push({ type: "implemented-by", from: expectId, to: `check:${checkKey}` });
                } else {
                    links.push({ type: "missing", from: expectId, to: `check:${checkKey}` });
                    gaps.push(`expectation ${item.id}/${checkKey} has no check in ${pageName}.ts`);
                }
            }
        }
    }

    // Route steps of a state graph: they run through the graph Page Object.
    for (const item of model?.tc ?? []) {
        const route = routeKeys.get(item.id);
        if (!route) continue;
        const ref = graphPageForCase(model, item.id);
        const graphId: string | null = route.graph ?? ref.graphId;
        const graphStem = graphId === ref.graphId ? ref.pageId : graphId ? graphPageId({ id: graphId }) : null;
        const graphPage = graphStem ? pageKeys.get(graphStem) : undefined;
        const pageName = graphStem ?? "graph";
        for (const actionKey of route.actions) {
            const stepId = `step:${item.id}#route:${actionKey}`;
            links.push({ type: "has-step", from: `case:${item.id}`, to: stepId });
            if (graphPage?.action.has(actionKey)) {
                links.push({ type: "implemented-by", from: stepId, to: `action:${actionKey}` });
            } else {
                links.push({ type: "missing", from: stepId, to: `action:${actionKey}` });
                gaps.push(`route step ${item.id}/${actionKey} has no Page function in ${pageName}.ts`);
            }
        }
        for (const checkKey of route.checks) {
            const stepId = `step:${item.id}#route:${checkKey}`;
            links.push({ type: "has-step", from: `case:${item.id}`, to: stepId });
            if (graphPage?.check.has(checkKey)) {
                links.push({ type: "implemented-by", from: stepId, to: `check:${checkKey}` });
            } else {
                links.push({ type: "missing", from: stepId, to: `check:${checkKey}` });
                gaps.push(`route expectation ${item.id}/${checkKey} has no check in ${pageName}.ts`);
            }
        }
    }

    // Requirement index: links, deferral, and the status of the latest run.
    const index: Record<string, any> = {};
    for (const [code, requirement] of requirements) {
        const cases = (casesByReq.get(code) ?? []).map((item) => ({
            id: item.id,
            table: item.table,
            title: item.title ?? "",
        }));
        const run = results.requirements?.[code] ?? null;
        index[code] = {
            epic: requirement.epic,
            feature: requirement.feature,
            kind: requirement.kind,
            role: requirement.role,
            screen: requirement.screen,
            file: requirement.file,
            text: requirement.text,
            deferred: requirement.kind === "UI" && deferred.has(requirement.epic),
            cases,
            status: run?.status ?? "unknown",
            durationMs: run?.durationMs ?? 0,
        };
        if (requirement.kind === "UI" && !cases.length && !index[code].deferred) {
            gaps.push(`requirement ${code} (UI) has no case in the model and is not deferred`);
        }
    }

    return {
        version: 2,
        generatedAt: results.generatedAt,
        links,
        requirements: index,
        gaps,
        retired: Object.fromEntries([...retired.entries()].sort(([a], [b]) => a.localeCompare(b))),
        problems,
    };
}

/// Canonical JSON: stable order of requirements and keys.
export function render(data: ReturnType<typeof buildTraceability>): string {
    const requirements: Record<string, any> = {};
    for (const code of Object.keys(data.requirements).sort((a, b) => a.localeCompare(b))) {
        requirements[code] = data.requirements[code];
    }
    return `${JSON.stringify({ ...data, requirements }, null, 2)}\n`;
}

/// Collect from the repository. Extracted for tests and `--check`.
export function collectTraceability(config: ProjectConfig) {
    const catalog = readEpicCatalog(config.paths.requirementsIndex);
    const requirements = readRequirements(config.paths.requirementsDir, { catalog });
    const model = readModelJson(config.paths.modelJson as string);
    if (!model) return null;
    const deferred = readDeferred(config.paths.deferred);
    const results = readRunResults(config.paths.resultsJson as string);
    const retired = readRetired(config.paths.retired);
    return buildTraceability({
        requirements,
        model,
        deferred,
        results,
        retired,
        pagesDir: config.paths.pagesDir,
        pageHelperDirs: config.paths.pageHelperDirs,
    });
}

/// CLI command `traceability`.
export function traceabilityCommand(config: ProjectConfig, argv: readonly string[]): number {
    const options = parseCliOptions(argv);
    const out = resolve(optionString(options, "out") ?? (config.paths.traceabilityJson as string));
    const check = options.get("check") === true;
    const data = collectTraceability(config);
    if (!data) {
        console.error(`No ${config.paths.modelJson}: run \`atf parse\` first.`);
        return 2;
    }
    const text = render(data);

    if (check) {
        const current = existsSync(out) ? readFileSync(out, "utf8") : null;
        let failed = false;
        if (!sameText(current, text)) {
            console.error(`Traceability is stale: ${out}. Run \`atf traceability\``);
            const line = diffLine(current, text);
            if (line) console.error(`  ${line}`);
            failed = true;
        }
        if (data.problems.length) {
            for (const problem of data.problems) console.error(`  problem: ${problem}`);
            failed = true;
        }
        return failed ? 1 : 0;
    }

    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text, "utf8");
    for (const problem of data.problems) console.error(`  problem: ${problem}`);
    console.log(
        `Traceability: ${Object.keys(data.requirements).length} requirements, ` +
            `${data.links.length} links, ${data.gaps.length} gaps, ${data.problems.length} problems → ${out}`,
    );
    return data.problems.length ? 1 : 0;
}