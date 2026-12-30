// Single in-memory static verification pipeline (`core/runner.ts`).
//
// Runs in one pass without committed JSON artifacts:
//   requirements + retired + deferred → model (TextModel / Xmind) →
//   verify specs/pages → AST completeness + UTR obligations + testid gate →
//   minimal case set (set cover) → ratchet baseline.

import { existsSync, readFileSync } from "node:fs";

import { checkRatchet, readBaseline } from "./baseline.js";
import { modelOptions } from "./config.js";
import { evaluateTestIdPolicy, readTestIdPolicy, type TestIdGateResult } from "./testid-gate.js";
import { keyOf } from "./keys.js";
import { verifyGeneratedFiles } from "./codegen.js";
import { caseStates, graphPageForCase, graphPageId, modelGraphs, routeKeysByCase } from "./graph.js";
import {
    analyzePageObject,
    duplicatePageKeys,
    extractUsedTestIds,
    loadAssertionHelpers,
    pageObjectId,
    readPageModuleText,
    type PageAnalysis,
} from "./page-ast.js";
import {
    checkRetiredCodes,
    epicOf,
    readDeferred,
    readEpicCatalog,
    readRequirements,
    readRetired,
} from "./requirements.js";
import { normalizeRoute } from "./ts-app.js";
import type { ModelCase, ProjectConfig, RequirementRecord, TestModel } from "./types.js";
import {
    casesCorpusForReq,
    evaluateObligations,
    extractObligations,
    obligationElementKey,
    obligationSignal,
} from "./utr-obligations.js";

export interface CoreOptimalResult {
    cases: number;
    elements: number;
    essential: number;
    selected: number;
    redundant: string[];
    service: number;
    gaps: Array<{ element: string; cue: string }>;
}

const SERVICE_TAGS = new Set(["system", "integration"]);

/// Minimal case set (set cover) with no project-specific coupling.
export function analyzeCoreOptimal({
    requirements,
    model,
    deferred,
    utrConfig,
    eventByAction,
}: {
    requirements: Map<string, RequirementRecord>;
    model: TestModel;
    deferred: Set<string>;
    utrConfig?: ProjectConfig["utr"];
    eventByAction?: Map<string, string>;
}): CoreOptimalResult {
    const cases = [...model.tc].sort((a, b) => a.id.localeCompare(b.id));
    const info = new Map<string, { elements: Set<string>; active: string[]; service: boolean }>();

    for (const item of cases) {
        const elements = new Set<string>();
        const service = item.tags.some((t) => SERVICE_TAGS.has(t));
        const active: string[] = [];
        const roles = item.roles.map((r) => r.trim().toLowerCase()).filter(Boolean);

        for (const code of item.reqs) {
            const req = requirements.get(code);
            if (!req || req.kind !== "UI" || deferred.has(epicOf(code))) continue;
            active.push(code);
            elements.add(`req:${code}`);
            for (const role of roles) elements.add(`role:${code}:${role}`);
        }
        for (const code of active) {
            const corpus = casesCorpusForReq([item], code);
            const obligations = extractObligations(requirements.get(code)?.text ?? "", utrConfig);
            for (const ob of obligations) {
                if (obligationSignal(ob, corpus, utrConfig)) {
                    elements.add(obligationElementKey(code, ob, obligations));
                }
            }
        }
        if (eventByAction) {
            for (const step of item.steps) {
                const ev = eventByAction.get(keyOf(step));
                if (ev) elements.add(`event:${ev}`);
            }
        }
        info.set(item.id, { elements, active, service });
    }

    const coverers = new Map<string, Set<string>>();
    for (const [id, { elements }] of info) {
        for (const el of elements) {
            const set = coverers.get(el) ?? new Set<string>();
            set.add(id);
            coverers.set(el, set);
        }
    }

    const participating = (id: string) => {
        const entry = info.get(id)!;
        return !entry.service && entry.elements.size > 0;
    };

    const withCases = new Set(cases.flatMap((c) => info.get(c.id)!.active));
    const gaps: Array<{ element: string; cue: string }> = [];
    for (const code of [...withCases].sort()) {
        const obligations = extractObligations(requirements.get(code)?.text ?? "", utrConfig);
        for (const ob of obligations) {
            const element = obligationElementKey(code, ob, obligations);
            if (!coverers.has(element)) gaps.push({ element, cue: ob.cue });
        }
    }

    const selected = new Set<string>();
    for (const ids of coverers.values()) {
        const activeIds = [...ids].filter(participating);
        if (activeIds.length === 1) selected.add(activeIds[0]);
    }
    const essential = new Set(selected);

    const closed = new Set<string>();
    const closeBy = (id: string) => {
        for (const el of info.get(id)!.elements) closed.add(el);
    };
    for (const id of essential) closeBy(id);

    const pending = [...coverers.keys()].filter((el) => !closed.has(el)).sort();
    while (pending.length) {
        let best: string | null = null;
        let bestGain = 0;
        for (const [id, { elements }] of info) {
            if (!participating(id) || selected.has(id)) continue;
            const gain = pending.filter((el) => elements.has(el)).length;
            if (gain > bestGain || (gain === bestGain && best !== null && gain > 0 && id.localeCompare(best) < 0)) {
                best = id;
                bestGain = gain;
            }
        }
        if (!best) break;
        selected.add(best);
        closeBy(best);
        for (let i = pending.length - 1; i >= 0; i -= 1) {
            if (info.get(best)!.elements.has(pending[i])) pending.splice(i, 1);
        }
    }

    const redundant = cases
        .filter((c) => participating(c.id) && !selected.has(c.id))
        .map((c) => c.id);
    const serviceCount = cases.filter((c) => !participating(c.id)).length;

    return {
        cases: cases.length,
        elements: coverers.size,
        essential: essential.size,
        selected: selected.size - essential.size,
        redundant,
        service: serviceCount,
        gaps,
    };
}

export interface CoreCheckResult {
    ok: boolean;
    problems: string[];
    warnings: string[];
    summary: {
        uiActive: number;
        automatedFull: number;
        weakChecks: number;
        overloadedCases: number;
        obligationsCovered: number;
        obligationsTotal: number;
        obligationsUncovered: number;
        unitRefsCovered: number;
        unitRefsTotal: number;
        routesTotal: number;
        routesWithoutRequirements: string[];
        testIdGate: TestIdGateResult;
        optimal: CoreOptimalResult;
    };
}

interface KnownIssuesFile {
    roleMismatches?: Record<string, string>;
    screenMismatches?: Record<string, string>;
}

function readKnown(path: string | undefined): KnownIssuesFile {
    if (!path || !existsSync(path)) return {};
    return JSON.parse(readFileSync(path, "utf8")) as KnownIssuesFile;
}

/// Run the full static pipeline of a project in one in-memory pass.
export function runCoreCheck(
    config: ProjectConfig,
    { verifyCode = true }: { verifyCode?: boolean } = {},
): CoreCheckResult {
    const problems: string[] = [];
    const warnings: string[] = [];

    const catalog = readEpicCatalog(config.paths.requirementsIndex);
    const requirements = readRequirements(config.paths.requirementsDir, { catalog, problems });
    const deferred = readDeferred(config.paths.deferred);
    const retired = readRetired(config.paths.retired);
    const known = readKnown(config.paths.knownIssues);
    const baseline = config.paths.baseline ? readBaseline(config.paths.baseline) : null;
    const obligationsBaseline = baseline?.completeness?.obligationsUncovered;

    const loaded = config.modelSource.load({
        requirements,
        catalog,
        deferred,
        generators: config.dataGenerators ? new Set(config.dataGenerators) : undefined,
        options: modelOptions(config),
    });
    problems.push(...loaded.problems);
    const model = loaded.model;

    problems.push(...checkRetiredCodes(retired, requirements, model.tc));
    if (verifyCode) {
        problems.push(...verifyGeneratedFiles(model, config));
    }

    const pages = new Map<string, PageAnalysis>();
    const assertionHelpers = loadAssertionHelpers(config.paths.pageHelperDirs);
    const tablesById = new Map(model.tables.map((table) => [table.id, table]));
    for (const table of model.tables) {
        const pageId = pageObjectId(table.id, tablesById);
        if (!pages.has(pageId)) {
            const pageText = readPageModuleText(config.paths.pagesDir, pageId);
            pages.set(pageId, analyzePageObject(pageText, { assertionHelpers }));
            for (const duplicate of duplicatePageKeys(pageText)) {
                problems.push(`${pageId}: duplicate ${duplicate} in Page Object`);
            }
        }
        pages.set(table.id, pages.get(pageId) as PageAnalysis);
    }
    for (const graph of modelGraphs(model)) {
        const graphStem = graphPageId(graph);
        const graphText = readPageModuleText(config.paths.pagesDir, graphStem);
        pages.set(graphStem, analyzePageObject(graphText, { assertionHelpers }));
        for (const duplicate of duplicatePageKeys(graphText)) {
            problems.push(`${graphStem}: duplicate ${duplicate} in graph Page Object`);
        }
    }
    const routeKeys = routeKeysByCase(model);

    const casesByReq = new Map<string, ModelCase[]>();
    for (const tc of model.tc) {
        for (const code of tc.reqs) {
            const list = casesByReq.get(code) ?? [];
            list.push(tc);
            casesByReq.set(code, list);
        }
    }

    const allKeyword = (config.roleRules?.allKeyword ?? "all").toLowerCase();
    const nonUiRoles = new Set((config.roleRules?.nonUiRoles ?? []).map((r) => r.toLowerCase()));

    const unitRefs = config.app.scanUnitRequirementRefs?.() ?? new Map();
    const appRoutes = config.app.extractRoutes();
    if (!Array.isArray(appRoutes)) {
        throw new Error("app.extractRoutes() must return an array of routes");
    }
    const appTestIds = config.app.extractTestIds();
    if (!(appTestIds instanceof Map)) {
        throw new Error("app.extractTestIds() must return a Map of data-testid -> files");
    }
    const usedTestIds = extractUsedTestIds(config.paths.testIdScanDirs);
    const testIdPolicy = config.paths.testidAllowlist
        ? readTestIdPolicy(config.paths.testidAllowlist)
        : { version: 1 as const, legacy: [], allowed: {} };
    const testIdGate = evaluateTestIdPolicy({ appTestIds, usedIds: usedTestIds, policy: testIdPolicy });

    for (const item of testIdGate.newUnused) {
        problems.push(`data-testid "${item.id}" is not used in tests (${item.files.join(", ")})`);
    }
    for (const id of testIdGate.invalidAllowed) {
        problems.push(`data-testid "${id}": the explanation in allowed is too short`);
    }

    let uiActive = 0;
    let automatedFull = 0;
    let weakChecks = 0;
    let obligationsCovered = 0;
    let obligationsTotal = 0;
    let obligationsUncovered = 0;
    let unitRefsTotal = 0;
    let unitRefsCovered = 0;

    for (const [code, req] of requirements) {
        const isDeferred = req.kind === "UI" && deferred.has(epicOf(code));
        const cases = casesByReq.get(code) ?? [];
        if (req.kind !== "UI") {
            unitRefsTotal += 1;
            if ((unitRefs.get(code)?.length ?? 0) > 0) unitRefsCovered += 1;
            continue;
        }
        if (isDeferred) continue;
        uiActive += 1;

        if (!cases.length) {
            problems.push(`${code}: UI requirement has no case in the model`);
            continue;
        }

        let autoCases = 0;
        const seen = new Set<string>();
        for (const tc of cases) {
            const page = pages.get(tc.table);
            let caseOk = Boolean(page);
            for (const step of tc.steps) {
                const actionKey = keyOf(step);
                const actionInfo = page?.actions.get(actionKey);
                if (!actionInfo || actionInfo.status !== "implemented") {
                    caseOk = false;
                    seen.add(`${code}: Page Object action is not implemented (${tc.table}:${actionKey})`);
                }
                for (const exp of step.expects) {
                    const checkKey = keyOf(exp);
                    const info = page?.checks.get(checkKey);
                    if (!info || info.status === "stub") {
                        caseOk = false;
                        seen.add(`${code}: Page Object check is not implemented (${tc.table}:${checkKey})`);
                    } else if (info.status === "weak") {
                        caseOk = false;
                        weakChecks += 1;
                        seen.add(`${code}: weak check without a real expect (${tc.table}:${checkKey})`);
                    }
                }
            }
            // Route steps of a state graph run through the graph Page Object.
            const route = routeKeys.get(tc.id);
            if (route) {
                const ref = graphPageForCase(model, tc.id);
                const pageId = route.pageId ?? ref.pageId;
                const graphPage = pageId ? pages.get(pageId) : undefined;
                const label = pageId ?? route.graph ?? ref.graphId;
                for (const actionKey of route.actions) {
                    const info = graphPage?.actions.get(actionKey);
                    if (!info || info.status !== "implemented") {
                        caseOk = false;
                        seen.add(`${code}: graph Page Object action is not implemented (${label}:${actionKey})`);
                    }
                }
                for (const checkKey of route.checks) {
                    const info = graphPage?.checks.get(checkKey);
                    if (!info || info.status === "stub") {
                        caseOk = false;
                        seen.add(`${code}: graph Page Object check is not implemented (${label}:${checkKey})`);
                    } else if (info.status === "weak") {
                        caseOk = false;
                        weakChecks += 1;
                        seen.add(`${code}: weak check without a real expect (${label}:${checkKey})`);
                    }
                }
            }
            if (caseOk) autoCases += 1;
        }
        for (const message of seen) problems.push(message);
        if (autoCases === cases.length) automatedFull += 1;

        // Requirement role ↔ case roles.
        const caseRoles = new Set(cases.flatMap((c) => c.roles.map((r) => r.toLowerCase())));
        const reqRole = req.role.trim().toLowerCase();
        if (reqRole === allKeyword && caseRoles.size < 2 && !known.roleMismatches?.[code]) {
            problems.push(`${code}: role "${allKeyword}", but the cases cover only one role`);
        } else if (reqRole && reqRole !== allKeyword && !nonUiRoles.has(reqRole) && !caseRoles.has(reqRole)) {
            if (!known.roleMismatches?.[code]) {
                problems.push(`${code}: role "${reqRole}", but the cases cover only [${[...caseRoles].join(", ")}]`);
            }
        }

        // UTR obligations (Level 2).
        const obs = evaluateObligations(extractObligations(req.text, config.utr), cases, code, config.utr);
        obligationsTotal += obs.length;
        obligationsCovered += obs.filter((o) => o.covered).length;
        const missing = obs.filter((o) => !o.covered);
        obligationsUncovered += missing.length;
        if (missing.length && obligationsBaseline === undefined) {
            problems.push(
                `${code}: uncovered UTR obligations (${missing
                    .map((o) => `${o.kind}: ${o.cue}`)
                    .join(", ")})`,
            );
        }

        // Requirement screen ↔ state paths (warning unless allowlisted).
        const reqScreens = req.screen
            .split(/[,\s]+/)
            .map(normalizeRoute)
            .filter((s) => s.startsWith("/"));
        if (reqScreens.length) {
            const caseUrls = new Set(
                cases.flatMap((tc) => caseStates(model, tc.id).map((st) => normalizeRoute(st.url))),
            );
            const screenOk = reqScreens.some((s) => {
                if (s.includes(":param")) {
                    const parent = s.replace(/\/:param.*$/, "");
                    return !parent || parent === "/" || [...caseUrls].some((u) => u === parent || u.startsWith(`${parent}/`));
                }
                return caseUrls.has(s);
            });
            if (!screenOk && !known.screenMismatches?.[code]) {
                warnings.push(`${code}: screen ${reqScreens.join(", ")} is absent from the case state paths`);
            }
        }
    }

    // Overloaded cases (`reqs > expects` without explicit `expect.reqs`).
    let overloadedCases = 0;
    for (const tc of model.tc) {
        const expects = tc.steps.flatMap((s) => s.expects);
        if (tc.reqs.length <= expects.length) continue;
        const scoped = new Set(expects.flatMap((e) => e.reqs ?? []));
        if (!tc.reqs.every((r) => scoped.has(r))) {
            overloadedCases += 1;
            warnings.push(`overloaded case ${tc.id}: ${tc.reqs.length} requirements for ${expects.length} expectations`);
        }
    }

    // Reverse route coverage.
    const reqRoutesSet = new Set<string>();
    for (const req of requirements.values()) {
        for (const token of req.screen.split(/[,\s]+/)) {
            const norm = normalizeRoute(token);
            if (norm.startsWith("/")) reqRoutesSet.add(norm);
        }
    }
    const routesWithoutRequirements = appRoutes.filter((r) => !reqRoutesSet.has(normalizeRoute(r)));

    const optimal = analyzeCoreOptimal({ requirements, model, deferred, utrConfig: config.utr });

    // Ratchet baseline (when configured).
    if (baseline) {
        if (baseline?.completeness?.automatedFull !== undefined) {
            const r = checkRatchet({
                label: "Fully automated",
                current: automatedFull,
                baseline: baseline.completeness.automatedFull,
            });
            if (r.problem) problems.push(r.problem);
        }
        if (baseline?.optimal?.redundant !== undefined) {
            const r = checkRatchet({
                label: "Redundant cases",
                current: optimal.redundant.length,
                baseline: baseline.optimal.redundant,
                direction: "down",
            });
            if (r.problem) problems.push(r.problem);
        }
        if (obligationsBaseline !== undefined) {
            const r = checkRatchet({
                label: "Uncovered UTR obligations",
                current: obligationsUncovered,
                baseline: obligationsBaseline,
                direction: "down",
            });
            if (r.problem) problems.push(r.problem);
        }
    }

    return {
        ok: problems.length === 0,
        problems,
        warnings,
        summary: {
            uiActive,
            automatedFull,
            weakChecks,
            overloadedCases,
            obligationsCovered,
            obligationsTotal,
            obligationsUncovered,
            unitRefsCovered,
            unitRefsTotal,
            routesTotal: appRoutes.length,
            routesWithoutRequirements,
            testIdGate,
            optimal,
        },
    };
}
