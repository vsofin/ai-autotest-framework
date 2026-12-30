// Requirement completeness validation (Levels 1–3).
//
// Checks real completeness, not merely "at least one case exists":
//   Level 1 (contract):
//     - requirement role and screen match the model sheet and case path;
//     - Page Object AST: stub vs empty/weak check without expect() vs real;
//     - full automation (every) vs partial (some);
//     - cases of the requirement have expectations and scoped req: notes;
//     - reference requirements are traced to unit tests (`// req: <CODE>`).
//   Level 2 (obligations from UTR text):
//     - negative, boundary, and branch conditions are extracted from the
//       requirement text and matched against steps, data, and expectations.
//   Level 3 (reverse code coverage):
//     - application routes ↔ requirement `Screen` ↔ model `path:`;
//     - `data-testid` in sources ↔ use in the test layer and `lib/`.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { checkRatchet, readBaseline, updateBaseline } from "./baseline.js";
import { normalizeRoute } from "./ts-app.js";
import {
    analyzePageObject,
    extractUsedTestIds,
    loadAssertionHelpers,
    pageObjectId,
    type PageAnalysis,
} from "./page-ast.js";
import {
    casesCorpus,
    casesCorpusForReq,
    evaluateObligations,
    extractObligations as coreExtractObligations,
    obligationElementKey,
    obligationSignal,
    type Obligation,
    type ObligationKind,
} from "./utr-obligations.js";
import { keyOf } from "./keys.js";
import { diffLine, sameText } from "./text.js";
import {
    MIN_REASON,
    evaluateTestIdPolicy,
    readTestIdPolicy,
    refreshLegacy,
    writeTestIdPolicy,
    type TestIdGateResult,
    type TestIdPolicy,
} from "./testid-gate.js";
import { epicOf, readDeferred, readEpicCatalog, readRequirements } from "./requirements.js";
import { readModelJson } from "./coverage.js";
import { caseStates, graphPageForCase, graphPageId, modelGraphs, routeKeysByCase } from "./graph.js";
import { readPageText } from "./model-view.js";
import { parseCliOptions } from "./cli-options.js";
import type { CodeReqRef, ProjectConfig, UtrObligationConfig } from "./types.js";

export {
    analyzePageObject,
    casesCorpus,
    casesCorpusForReq,
    evaluateObligations,
    extractUsedTestIds,
    normalizeRoute,
    obligationElementKey,
    obligationSignal,
    type Obligation,
    type ObligationKind,
    type PageAnalysis,
};

export type UnitReqRef = CodeReqRef;

/// Extract UTR obligations using the project's domain patterns.
export function extractObligations(text: string, config?: ProjectConfig): Obligation[] {
    return coreExtractObligations(text, config?.utr);
}

export interface StubCase {
    tc: string;
    /// Keys of the form `action:<key>` and `check:<key>`.
    keys: string[];
}

export interface RequirementCompleteness {
    code: string;
    epic: string;
    kind: string;
    role: string;
    screen: string;
    deferred: boolean;
    casesCount: number;
    automatedFull: boolean;
    automatedPartial: boolean;
    weakChecks: string[];
    casesWithoutExpects: string[];
    roleCovered: boolean;
    screenCovered: boolean;
    roleKnown: boolean;
    screenKnown: boolean;
    screenDynamic: boolean;
    multiReqCases: string[];
    /// Cases with stubs: a step or expectation has no implemented Page function.
    stubCases: StubCase[];
    unitRefs: UnitReqRef[];
    obligations: Obligation[];
    depthCovered: number;
    depthTotal: number;
    issues: string[];
}

/// Known model discrepancies that were deliberately exempted from the blocking check.
export type KnownIssues = {
    roleMismatches?: Record<string, string>;
    screenMismatches?: Record<string, string>;
};

export function readKnownIssues(path?: string): KnownIssues {
    if (!path || !existsSync(path)) return { roleMismatches: {}, screenMismatches: {} };
    const data = JSON.parse(readFileSync(path, "utf8"));
    return {
        roleMismatches: data.roleMismatches ?? {},
        screenMismatches: data.screenMismatches ?? {},
    };
}

/// Full completeness analysis across all three levels.
export function analyzeCompleteness({
    requirements,
    model,
    pages,
    deferred,
    unitRefs,
    appRoutes,
    appTestIds,
    usedTestIds,
    testIdPolicy,
    knownIssues = {},
    allKeyword = "all",
    nonUiRoles = [],
    utrConfig,
}: {
    requirements: Map<string, any>;
    model: any;
    pages: Map<string, PageAnalysis>;
    deferred: Set<string>;
    unitRefs: Map<string, UnitReqRef[]>;
    appRoutes: string[];
    appTestIds: Map<string, string[]>;
    usedTestIds: Set<string>;
    testIdPolicy: TestIdPolicy;
    knownIssues?: KnownIssues;
    /// Requirement-document keyword that means "all roles".
    allKeyword?: string;
    /// Roles that have no UI sheet (for example, the owner role).
    nonUiRoles?: string[];
    utrConfig?: UtrObligationConfig;
}) {
    const allRoleKeyword = allKeyword.trim().toLowerCase();
    const nonUiRoleSet = new Set(nonUiRoles.map((r) => r.trim().toLowerCase()));
    const casesByReq = new Map<string, any[]>();
    for (const tc of model?.tc ?? []) {
        for (const code of tc.reqs ?? []) {
            const list = casesByReq.get(code) ?? [];
            list.push(tc);
            casesByReq.set(code, list);
        }
    }

    // Route steps of a state graph run through the graph Page Object of the
    // table's graph (`table.graph`); multi-graph models keep one Page Object per role.
    const routeKeys = routeKeysByCase(model);
    const graphPageOf = (tc: any, route: any): { graphId: string | null; page: PageAnalysis | undefined } => {
        const ref = graphPageForCase(model, tc?.id ?? "");
        const graphId: string | null = route?.graph ?? ref.graphId;
        const pageId = route?.pageId ?? ref.pageId;
        return { graphId, page: pageId ? pages.get(pageId) : undefined };
    };

    const isCaseRealAutomated = (tc: any): { ok: boolean; weak: string[] } => {
        const page = pages.get(tc.table);
        if (!page) return { ok: false, weak: [] };
        let ok = true;
        const weak: string[] = [];
        for (const step of tc.steps ?? []) {
            const aKey = keyOf(step);
            if (page.actions.get(aKey)?.status !== "implemented") ok = false;
            for (const exp of step.expects ?? []) {
                const cKey = keyOf(exp);
                const info = page.checks.get(cKey);
                if (!info || info.status === "stub") {
                    ok = false;
                } else if (info.status === "weak") {
                    ok = false;
                    weak.push(`${tc.table}:${cKey}`);
                }
            }
        }
        const route = routeKeys.get(tc.id);
        if (route) {
            const { graphId, page: graphPage } = graphPageOf(tc, route);
            if (!graphPage) {
                ok = false;
            } else {
                for (const key of route.actions) {
                    if (graphPage.actions.get(key)?.status !== "implemented") ok = false;
                }
                for (const key of route.checks) {
                    const info = graphPage.checks.get(key);
                    if (!info || info.status === "stub") {
                        ok = false;
                    } else if (info.status === "weak") {
                        ok = false;
                        weak.push(`${graphId}:${key}`);
                    }
                }
            }
        }
        return { ok, weak };
    };

    // Case keys without an implemented Page function: stub or missing function.
    const stubKeysOf = (tc: any): string[] => {
        const page = pages.get(tc.table);
        const stub = (key: string, checks: boolean) => {
            if (!page) return true;
            const info = checks ? page.checks.get(key) : page.actions.get(key);
            return !info || info.status === "stub";
        };
        const keys = [
            ...(tc.steps ?? []).flatMap((step: any) => [
                ...(stub(keyOf(step), false) ? [`action:${keyOf(step)}`] : []),
                ...(step.expects ?? []).filter((e: any) => stub(keyOf(e), true)).map((e: any) => `check:${keyOf(e)}`),
            ]),
        ];
        const route = routeKeys.get(tc.id);
        if (route) {
            const { page: graphPage } = graphPageOf(tc, route);
            for (const key of route.actions) {
                const info = graphPage?.actions.get(key);
                if (!info || info.status === "stub") keys.push(`action:${key}`);
            }
            for (const key of route.checks) {
                const info = graphPage?.checks.get(key);
                if (!info || info.status === "stub") keys.push(`check:${key}`);
            }
        }
        return [...new Set(keys)].sort();
    };

    const rows: RequirementCompleteness[] = [];
    const hardDefects: string[] = [];

    for (const [code, req] of requirements) {
        const epic = epicOf(code);
        const isDeferred = req.kind === "UI" && deferred.has(epic);
        const cases = casesByReq.get(code) ?? [];
        const rRefs = unitRefs.get(code) ?? [];
        const issues: string[] = [];

        const weakChecks = new Set<string>();
        const casesWithoutExpects: string[] = [];
        const multiReqCases: string[] = [];
        const stubCases: StubCase[] = [];
        let automatedCount = 0;

        for (const tc of cases) {
            const res = isCaseRealAutomated(tc);
            if (res.ok) automatedCount += 1;
            for (const w of res.weak) weakChecks.add(w);
            const stubs = stubKeysOf(tc);
            if (stubs.length) stubCases.push({ tc: tc.id, keys: stubs });

            const totalExpects = (tc.steps ?? []).reduce((n: number, s: any) => n + (s.expects?.length ?? 0), 0);
            if (totalExpects === 0) casesWithoutExpects.push(tc.id);
            if ((tc.reqs?.length ?? 0) > 1) multiReqCases.push(tc.id);
        }

        const automatedFull = cases.length > 0 && automatedCount === cases.length;
        const automatedPartial = automatedCount > 0 && !automatedFull;

        // Role: compare the requirement `Role` with the case role sheets.
        const caseRoles = new Set<string>(cases.flatMap((c) => c.roles ?? []));
        let roleCovered = true;
        let roleKnown = false;
        let roleIssue = "";
        if (req.kind === "UI" && !isDeferred && cases.length > 0) {
            const role = String(req.role ?? "").trim().toLowerCase();
            if (role === allRoleKeyword) {
                roleCovered = caseRoles.size >= 2;
                if (!roleCovered) roleIssue = `role "${allRoleKeyword}", but the cases cover only one role (${[...caseRoles].join(", ")})`;
            } else if (role && !nonUiRoleSet.has(role)) {
                roleCovered = caseRoles.has(role);
                if (!roleCovered) {
                    roleIssue = `role "${role}", but the cases cover only [${[...caseRoles].join(", ")}]`;
                }
            }
        }
        if (roleIssue) {
            roleKnown = Boolean(knownIssues.roleMismatches?.[code]);
            issues.push(roleKnown ? `[known] ${roleIssue}` : roleIssue);
            if (!roleKnown) hardDefects.push(`${code}: ${roleIssue}`);
        }

        // Screen: compare the requirement route with case/execution state URLs.
        const rawScreen = String(req.screen ?? "");
        const screenGroups: string[][] = [];
        for (const chainPart of rawScreen.split(/\s*->\s*/)) {
            const tokens = chainPart
                .split(/[,\s]+/)
                .map(normalizeRoute)
                .filter((s) => s.startsWith("/"));
            if (tokens.length) screenGroups.push(tokens);
        }
        const reqScreens = screenGroups.flat();
        let screenCovered = true;
        let screenKnown = false;
        const screenDynamic = reqScreens.some((s) => s.includes(":param") || s.includes("{"));
        if (req.kind === "UI" && !isDeferred && cases.length > 0 && reqScreens.length > 0) {
            const caseUrls = new Set<string>();
            for (const tc of cases) {
                for (const st of caseStates(model, tc.id)) {
                    if (st.url) caseUrls.add(normalizeRoute(st.url));
                }
            }
            const matches = (screen: string): boolean => {
                if (screen.includes(":param") || screen.includes("{")) {
                    const parent = screen.replace(/(:\w+|\{[^}]+\}).*$/, "").replace(/\/+$/, "");
                    if (!parent || parent === "/") return true;
                    return [...caseUrls].some((u) => u === parent || u.startsWith(`${parent}/`));
                }
                return caseUrls.has(screen);
            };
            const missing: string[] = [];
            for (const group of screenGroups) {
                if (!group.some((screen) => matches(screen))) missing.push(...group);
            }
            screenCovered = missing.length === 0;
            if (!screenCovered) {
                const dynamicMissing = missing.some((s) => s.includes(":param") || s.includes("{"));
                const issue = dynamicMissing
                    ? `dynamic screen ${missing.join(", ")} is unreachable from the case state paths ([${[...caseUrls].join(", ")}])`
                    : `screen ${missing.join(", ")} does not occur in the case state paths ([${[...caseUrls].join(", ")}])`;
                screenKnown = Boolean(knownIssues.screenMismatches?.[code]);
                issues.push(screenKnown ? `[known] ${issue}` : issue);
            }
        }

        if (weakChecks.size > 0) {
            const list = [...weakChecks];
            issues.push(`weak checks without expect(): ${list.join(", ")}`);
            hardDefects.push(`${code}: weak checks without expect() (${list.join(", ")})`);
        }
        if (stubCases.length > 0) {
            const text = `${code}: Page Object stubs in cases: ${stubCases
                .map((stub) => `${stub.tc} (${stub.keys.join(", ")})`)
                .join("; ")}`;
            issues.push(text);
            hardDefects.push(text);
        }
        if (casesWithoutExpects.length > 0) {
            issues.push(`cases without expectations (Expected Result): ${casesWithoutExpects.join(", ")}`);
            hardDefects.push(`${code}: cases without Expected Result (${casesWithoutExpects.join(", ")})`);
        }
        if (req.kind === "UI" && !isDeferred && cases.length === 0) {
            issues.push("no case in the model");
            hardDefects.push(`${code}: UI requirement without a case in the model`);
        }
        if (req.kind !== "UI" && rRefs.length === 0) {
            issues.push("reference requirement without // req: in unit tests");
        }

        // If case expectations are scoped with `req:`, require at least one
        // Expected Result bound to this requirement.
        for (const tc of cases) {
            const expects = (tc.steps ?? []).flatMap((s: any) => s.expects ?? []);
            const hasScoped = expects.some((e: any) => Array.isArray(e.reqs) && e.reqs.length > 0);
            if (hasScoped && !expects.some((e: any) => Array.isArray(e.reqs) && e.reqs.includes(code))) {
                issues.push(`case ${tc.id}: the requirement is not bound to any Expected Result (req:)`);
            }
        }

        // Level 2: obligations from the UTR text.
        const obligations = evaluateObligations(
            coreExtractObligations(req.text ?? "", utrConfig),
            cases,
            code,
            utrConfig,
        );
        const depthTotal = obligations.length;
        const depthCovered = obligations.filter((o) => o.covered).length;

        rows.push({
            code,
            epic,
            kind: req.kind,
            role: req.role,
            screen: req.screen,
            deferred: isDeferred,
            casesCount: cases.length,
            automatedFull,
            automatedPartial,
            weakChecks: [...weakChecks],
            casesWithoutExpects,
            roleCovered,
            screenCovered,
            roleKnown,
            screenKnown,
            screenDynamic,
            multiReqCases,
            stubCases,
            unitRefs: rRefs,
            obligations,
            depthCovered,
            depthTotal,
            issues,
        });
    }

    // Level 3: reverse application-route coverage.
    const reqRoutesSet = new Set<string>();
    for (const req of requirements.values()) {
        for (const token of String(req.screen ?? "").split(/[,\s]+/)) {
            const norm = normalizeRoute(token);
            if (norm.startsWith("/")) reqRoutesSet.add(norm);
        }
    }
    const modelRoutesSet = new Set<string>();
    for (const table of model?.tables ?? []) {
        for (const st of table.states ?? []) {
            if (st.url) modelRoutesSet.add(normalizeRoute(st.url));
        }
        for (const screen of table.screens ?? []) modelRoutesSet.add(normalizeRoute(String(screen)));
    }
    for (const item of model?.tc ?? []) {
        for (const screen of item.screens ?? []) modelRoutesSet.add(normalizeRoute(String(screen)));
    }
    // Graph nodes without tables (start, intermediate) and every node a case
    // traverses are model states too.
    for (const graph of modelGraphs(model)) {
        for (const node of graph.nodes ?? []) {
            if (node.url) modelRoutesSet.add(normalizeRoute(node.url));
        }
    }
    for (const execution of model?.executions ?? []) {
        for (const st of execution.states ?? []) {
            if (st.url) modelRoutesSet.add(normalizeRoute(st.url));
        }
    }
    const routesWithoutRequirements = appRoutes.filter((r) => !reqRoutesSet.has(normalizeRoute(r)));
    const routesWithoutModel = appRoutes.filter((r) => !modelRoutesSet.has(normalizeRoute(r)));

    // Level 3: reverse `data-testid` coverage.
    const unusedTestIds = [...appTestIds.entries()]
        .filter(([id]) => !usedTestIds.has(id))
        .map(([id, files]) => ({ id, files }))
        .sort((a, b) => a.id.localeCompare(b.id));
    const testIdGate = evaluateTestIdPolicy({ appTestIds, usedIds: usedTestIds, policy: testIdPolicy });

    // Aggregate metrics.
    const uiActive = rows.filter((r) => r.kind === "UI" && !r.deferred);
    const refRows = rows.filter((r) => r.kind !== "UI");
    const obligationsTotal = uiActive.reduce((s, r) => s + r.depthTotal, 0);
    const obligationsCovered = uiActive.reduce((s, r) => s + r.depthCovered, 0);

    // Overloaded cases: requirement count exceeds expectation count (`reqs > expects`)
    // and the expectations do not explicitly bind every requirement with `req:`.
    const overloadedCases: Array<{ id: string; reqs: number; expects: number }> = [];
    for (const tc of model?.tc ?? []) {
        const reqs = tc.reqs ?? [];
        const expects = (tc.steps ?? []).flatMap((s: any) => s.expects ?? []);
        if (reqs.length <= expects.length) continue;
        const coveredByExpects = new Set(expects.flatMap((e: any) => e.reqs ?? []));
        const allExplicitlyScoped = reqs.every((r: string) => coveredByExpects.has(r));
        if (!allExplicitlyScoped) {
            overloadedCases.push({ id: tc.id, reqs: reqs.length, expects: expects.length });
        }
    }
    overloadedCases.sort((a, b) => b.reqs - b.expects - (a.reqs - a.expects) || a.id.localeCompare(b.id));

    const summary = {
        totalRequirements: rows.length,
        uiActive: uiActive.length,
        uiDeferred: rows.filter((r) => r.deferred).length,
        automatedFull: uiActive.filter((r) => r.automatedFull).length,
        automatedPartial: uiActive.filter((r) => r.automatedPartial).length,
        roleMismatches: uiActive.filter((r) => !r.roleCovered && !r.roleKnown).length,
        knownRoleMismatches: uiActive.filter((r) => r.roleKnown).length,
        screenMismatches: uiActive.filter((r) => !r.screenCovered && !r.screenKnown).length,
        knownScreenMismatches: uiActive.filter((r) => r.screenKnown).length,
        dynamicScreens: uiActive.filter((r) => r.screenDynamic).length,
        weakChecksCount: rows.reduce((s, r) => s + r.weakChecks.length, 0),
        casesWithoutExpects: rows.reduce((s, r) => s + r.casesWithoutExpects.length, 0),
        overloadedCasesCount: overloadedCases.length,
        overloadedCases,
        stubCasesCount: rows.reduce((s, r) => s + r.stubCases.length, 0),
        requirementsWithStubs: rows.filter((r) => r.stubCases.length > 0).length,
        referenceTotal: refRows.length,
        referenceCoveredByUnit: refRows.filter((r) => r.unitRefs.length > 0).length,
        obligationsTotal,
        obligationsCovered,
        appRoutesTotal: appRoutes.length,
        routesWithoutRequirements,
        routesWithoutModel,
        appTestIdsTotal: appTestIds.size,
        usedTestIdsCount: appTestIds.size - unusedTestIds.length,
        unusedTestIds,
        testIdGate,
        hardDefects,
    };

    return { summary, rows };
}

export type CompletenessReport = ReturnType<typeof analyzeCompleteness>;

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 100);

/// Short summary for the console.
export function formatSummary(report: CompletenessReport, projectName = "project"): string {
    const s = report.summary;
    const lines = [
        `=== Requirement completeness: ${projectName} ===`,
        `Level 1 (contract, active UI: ${s.uiActive}, deferred: ${s.uiDeferred}):`,
        `  Fully automated (every):             ${s.automatedFull}/${s.uiActive} (${pct(s.automatedFull, s.uiActive)}%), partial: ${s.automatedPartial}`,
        `  Weak check() without expect():       ${s.weakChecksCount}`,
        `  Cases without Expected Result:       ${s.casesWithoutExpects}`,
        `  Overloaded cases (reqs>expects):     ${s.overloadedCasesCount}`,
        `  Cases with NotImplemented stubs:     ${s.stubCasesCount} (requirements: ${s.requirementsWithStubs})`,
        `  Requirement role mismatches:         ${s.roleMismatches} (known: ${s.knownRoleMismatches})`,
        `  Requirement screen mismatches:       ${s.screenMismatches} (known: ${s.knownScreenMismatches}, dynamic: ${s.dynamicScreens})`,
        `  Reference requirements with // req:  ${s.referenceCoveredByUnit}/${s.referenceTotal} (${pct(s.referenceCoveredByUnit, s.referenceTotal)}%)`,
        `Level 2 (obligations from UTR text):`,
        `  Covered conditions (negative/boundary/branches): ${s.obligationsCovered}/${s.obligationsTotal} (${pct(s.obligationsCovered, s.obligationsTotal)}%)`,
        `Level 3 (reverse code coverage):`,
        `  Application routes in requirements:  ${s.appRoutesTotal - s.routesWithoutRequirements.length}/${s.appRoutesTotal}`,
        `  Application routes in the model:     ${s.appRoutesTotal - s.routesWithoutModel.length}/${s.appRoutesTotal}`,
        `  data-testid used in tests:           ${s.usedTestIdsCount}/${s.appTestIdsTotal} (${pct(s.usedTestIdsCount, s.appTestIdsTotal)}%), new without test: ${s.testIdGate.newUnused.length}`,
    ];
    if (s.testIdGate.staleLegacy.length || s.testIdGate.staleAllowed.length) {
        lines.push(
            `  Stale testid gate entries:           legacy ${s.testIdGate.staleLegacy.length}, allowed ${s.testIdGate.staleAllowed.length} (refresh with --write-testid-baseline)`,
        );
    }
    if (!s.testIdGate.ok) {
        lines.push(
            `data-testid gate: ${s.testIdGate.newUnused.length} new addresses without a test and ` +
                `${s.testIdGate.invalidAllowed.length} explanations shorter than ${MIN_REASON} characters.`,
        );
        for (const item of s.testIdGate.newUnused.slice(0, 10)) {
            lines.push(`  - ${item.id} (${item.files.join(", ")})`);
        }
        for (const id of s.testIdGate.invalidAllowed.slice(0, 10)) lines.push(`  - ${id}: explanation is too short`);
    }
    if (s.hardDefects.length) {
        lines.push(`Hard Level 1 defects: ${s.hardDefects.length}`);
        for (const d of s.hardDefects.slice(0, 15)) lines.push(`  - ${d}`);
    }
    return lines.join("\n");
}

/// `data-testid` gate defects as strings for the strict check.
export function testIdGateProblems(gate: TestIdGateResult): string[] {
    const problems: string[] = [];
    for (const item of gate.newUnused) {
        problems.push(`data-testid "${item.id}" is not used in tests and has no explanation (${item.files.join(", ")})`);
    }
    for (const id of gate.invalidAllowed) {
        problems.push(`data-testid "${id}": the allowed explanation is shorter than ${MIN_REASON} characters`);
    }
    return problems;
}

/// Detailed Markdown report (`model/completeness.report.md`).
export function formatMarkdownReport(report: CompletenessReport, projectName = "project"): string {
    const s = report.summary;
    const lines: string[] = [
        `# Requirement completeness report: ${projectName}`,
        "",
        "Generated by `atf completeness --report`.",
        "",
        "## Summary",
        "",
        "| Metric | Value |",
        "|---|---|",
        `| Active UI requirements | ${s.uiActive} (deferred: ${s.uiDeferred}) |`,
        `| Fully automated (all cases + real expect) | ${s.automatedFull} / ${s.uiActive} (${pct(s.automatedFull, s.uiActive)}%) |`,
        `| Partially automated | ${s.automatedPartial} |`,
        `| Weak \`check()\` without \`expect()\` | ${s.weakChecksCount} |`,
        `| Cases without \`Expected Result\` | ${s.casesWithoutExpects} |`,
        `| Overloaded cases (\`reqs > expects\`) | ${s.overloadedCasesCount} |`,
        `| Cases with \`NotImplemented\` stubs (no Page function) | ${s.stubCasesCount} (requirements: ${s.requirementsWithStubs}) |`,
        `| Requirement role mismatches | ${s.roleMismatches} (known: ${s.knownRoleMismatches}) |`,
        `| Requirement screen mismatches | ${s.screenMismatches} (known: ${s.knownScreenMismatches}) |`,
        `| Dynamic screens (target created by a model step) | ${s.dynamicScreens} |`,
        `| Reference requirements with \`// req:\` in unit tests | ${s.referenceCoveredByUnit} / ${s.referenceTotal} (${pct(s.referenceCoveredByUnit, s.referenceTotal)}%) |`,
        `| UTR obligations (negative/boundary/branches) | ${s.obligationsCovered} / ${s.obligationsTotal} (${pct(s.obligationsCovered, s.obligationsTotal)}%) |`,
        `| Application routes in requirements / model | ${s.appRoutesTotal - s.routesWithoutRequirements.length} / ${s.appRoutesTotal - s.routesWithoutModel.length} of ${s.appRoutesTotal} |`,
        `| \`data-testid\` used in tests | ${s.usedTestIdsCount} / ${s.appTestIdsTotal} (${pct(s.usedTestIdsCount, s.appTestIdsTotal)}%) |`,
        "",
    ];

    const roleGaps = report.rows.filter((r) => !r.roleCovered && !r.roleKnown);
    if (roleGaps.length) {
        lines.push("## Role mismatches (Level 1)", "");
        for (const r of roleGaps) {
            lines.push(`- \`${r.code}\` (${r.role}): ${r.issues.filter((i) => i.includes("role")).join("; ")}`);
        }
        lines.push("");
    }

    const knownRole = report.rows.filter((r) => r.roleKnown);
    if (knownRole.length) {
        lines.push("## Known role mismatches (allowlist `known-issues.json`)", "");
        for (const r of knownRole) {
            lines.push(`- \`${r.code}\` (${r.role}): ${r.issues.filter((i) => i.includes("role")).join("; ")}`);
        }
        lines.push("");
    }

    const screenGaps = report.rows.filter((r) => !r.screenCovered && !r.screenKnown);
    if (screenGaps.length) {
        lines.push("## Screen mismatches (Level 1)", "");
        for (const r of screenGaps) {
            lines.push(`- \`${r.code}\` (${r.screen}): ${r.issues.filter((i) => i.includes("screen")).join("; ")}`);
        }
        lines.push("");
    }

    const knownScreen = report.rows.filter((r) => r.screenKnown);
    if (knownScreen.length) {
        lines.push("## Known screen mismatches (allowlist `known-issues.json`)", "");
        for (const r of knownScreen) {
            lines.push(`- \`${r.code}\` (${r.screen}): ${r.issues.filter((i) => i.includes("screen")).join("; ")}`);
        }
        lines.push("");
    }

    if (s.dynamicScreens) {
        lines.push("## Dynamic screens (Level 1)", "");
        lines.push(
            `The target is created by a model step, so by contract it is absent from the state paths: ${s.dynamicScreens} requirements.`,
            "",
        );
    }

    if (s.overloadedCases.length) {
        lines.push("## Overloaded cases (`reqs > expects`)", "");
        lines.push(
            "A case carries more requirements than expectations (risk of attached requirements). " +
                "Split the case or bind each requirement to a specific `Expected Result` with a `req:` note.",
            "",
        );
        for (const item of s.overloadedCases) {
            lines.push(`- \`${item.id}\`: ${item.reqs} requirements for ${item.expects} expectations`);
        }
        lines.push("");
    }

    const stubRows = report.rows.filter((r) => r.stubCases.length);
    if (stubRows.length) {
        lines.push("## NotImplemented stubs (Level 1)", "");
        lines.push("A step or expectation of the case has no implemented Page function.", "");
        for (const r of stubRows) {
            lines.push(
                `- \`${r.code}\`: ${r.stubCases.map((stub) => `\`${stub.tc}\` (${stub.keys.length})`).join(", ")}`,
            );
        }
        lines.push("");
    }

    const uncoveredObligations = report.rows.filter(
        (r) => r.kind === "UI" && !r.deferred && r.depthCovered < r.depthTotal,
    );
    if (uncoveredObligations.length) {
        lines.push("## Uncovered UTR obligations (Level 2)", "");
        for (const r of uncoveredObligations) {
            const missing = r.obligations.filter((o) => !o.covered).map((o) => `${o.kind}: "${o.cue}"`);
            lines.push(`- \`${r.code}\` (${r.depthCovered}/${r.depthTotal}): ${missing.join(", ")}`);
        }
        lines.push("");
    }

    lines.push("## Reverse code coverage (Level 3)", "");
    lines.push(
        `- Application routes without requirements (${s.routesWithoutRequirements.length}): ${
            s.routesWithoutRequirements.length ? s.routesWithoutRequirements.map((r) => `\`${r}\``).join(", ") : "none"
        }`,
    );
    lines.push(
        `- Application routes without model states (${s.routesWithoutModel.length}): ${
            s.routesWithoutModel.length ? s.routesWithoutModel.map((r) => `\`${r}\``).join(", ") : "none"
        }`,
    );
    lines.push(
        `- Unused \`data-testid\` (${s.unusedTestIds.length}): ${
            s.unusedTestIds.length ? s.unusedTestIds.map((u: { id: string }) => `\`${u.id}\``).join(", ") : "none"
        }`,
    );
    lines.push("");
    lines.push("### `data-testid` gate", "");
    lines.push(
        `- Legacy (debt before the gate): ${s.testIdGate.legacyCount}; deliberate exceptions: ${s.testIdGate.allowedCount}.`,
    );
    lines.push(
        `- New addresses without a test: ${
            s.testIdGate.newUnused.length
                ? s.testIdGate.newUnused.map((u) => `\`${u.id}\` (${u.files.join(", ")})`).join(", ")
                : "none"
        }`,
    );
    if (s.testIdGate.invalidAllowed.length) {
        lines.push(
            `- Explanations that are too short: ${s.testIdGate.invalidAllowed.map((id) => `\`${id}\``).join(", ")}`,
        );
    }
    if (s.testIdGate.staleLegacy.length || s.testIdGate.staleAllowed.length) {
        lines.push(
            `- Stale entries: legacy ${s.testIdGate.staleLegacy.length}, allowed ${s.testIdGate.staleAllowed.length}. ` +
                "Remove them with `atf completeness --write-testid-baseline`.",
        );
    }
    lines.push("");

    return `${lines.join("\n")}\n`;
}

/// Collect everything from the repository.
export function collectCompleteness(config: ProjectConfig, { includeInternal = false } = {}) {
    const catalog = readEpicCatalog(config.paths.requirementsIndex);
    const requirements = readRequirements(config.paths.requirementsDir, { catalog });
    const model = readModelJson(config.paths.modelJson as string);
    if (!model) {
        throw new Error(`Missing ${config.paths.modelJson}: run \`atf parse\` first.`);
    }
    const deferred = readDeferred(config.paths.deferred) as Set<string>;

    const pages = new Map<string, PageAnalysis>();
    const pagesDir = config.paths.pagesDir;
    const assertionHelpers = loadAssertionHelpers(config.paths.pageHelperDirs);
    const tables: Array<{ id: string; pageObject?: string | null }> = model.tables ?? [];
    const tablesById = new Map(tables.map((table) => [table.id, table]));
    for (const table of tables) {
        const pageId = pageObjectId(table.id, tablesById);
        if (!pages.has(pageId)) {
            pages.set(pageId, analyzePageObject(readPageText(pagesDir, pageId), { assertionHelpers }));
        }
        pages.set(table.id, pages.get(pageId) as PageAnalysis);
    }
    for (const graph of modelGraphs(model)) {
        const graphStem = graphPageId(graph);
        pages.set(graphStem, analyzePageObject(readPageText(pagesDir, graphStem), { assertionHelpers }));
    }

    const unitRefs = config.app.scanUnitRequirementRefs?.() ?? new Map<string, UnitReqRef[]>();
    const appRoutes = config.app.extractRoutes();
    const appTestIds = config.app.extractTestIds();
    const usedTestIds = extractUsedTestIds(config.paths.testIdScanDirs);
    const testIdPolicy = readTestIdPolicy(config.paths.testidAllowlist as string);

    return analyzeCompleteness({
        requirements,
        model,
        pages,
        deferred,
        unitRefs,
        appRoutes,
        appTestIds,
        usedTestIds,
        testIdPolicy,
        knownIssues: readKnownIssues(config.paths.knownIssues),
        allKeyword: config.roleRules?.allKeyword ?? "all",
        nonUiRoles: config.roleRules?.nonUiRoles ?? [],
        utrConfig: config.utr,
        ...(includeInternal ? {} : {}),
    });
}

/// Build the canonical JSON projection (`model/completeness.json`).
export function buildCompletenessManifest(report: CompletenessReport) {
    const requirements: Record<string, any> = {};
    for (const r of [...report.rows].sort((a, b) => a.code.localeCompare(b.code))) {
        requirements[r.code] = {
            code: r.code,
            automatedFull: r.automatedFull,
            automatedPartial: r.automatedPartial,
            roleCovered: r.roleCovered,
            screenCovered: r.screenCovered,
            roleKnown: r.roleKnown,
            screenKnown: r.screenKnown,
            screenDynamic: r.screenDynamic,
            depthCovered: r.depthCovered,
            depthTotal: r.depthTotal,
            stubCases: r.stubCases,
            unitRefsCount: r.unitRefs.length,
            issues: r.issues,
        };
    }
    const { unusedTestIds, ...summaryCore } = report.summary;
    return {
        version: 1,
        summary: {
            ...summaryCore,
            unusedTestIds: unusedTestIds.map((u: { id: string }) => u.id),
        },
        requirements,
    };
}

/// Render `model/completeness.json` deterministically.
export function renderCompletenessManifest(report: CompletenessReport): string {
    return `${JSON.stringify(buildCompletenessManifest(report), null, 2)}\n`;
}

/// CLI command `completeness`.
export function completenessCommand(config: ProjectConfig, argv: readonly string[]): number {
    const options = parseCliOptions(argv);

    const report = collectCompleteness(config);
    const projectName = config.projectName;

    // Ratchet: the number of fully automated requirements must not drop.
    const baselineFlag = options.get("baseline");
    const writeBaselineFlag = options.get("write-baseline");
    const defaultBaseline = config.paths.baseline as string;
    if (writeBaselineFlag !== undefined) {
        const path = resolve(typeof writeBaselineFlag === "string" ? writeBaselineFlag : defaultBaseline);
        updateBaseline(path, "completeness", {
            automatedFull: report.summary.automatedFull,
            weakChecks: report.summary.weakChecksCount,
            casesWithoutExpects: report.summary.casesWithoutExpects,
            obligationsUncovered: report.summary.obligationsTotal - report.summary.obligationsCovered,
        });
        console.log(`Completeness baseline written: ${path}`);
    }
    if (baselineFlag !== undefined) {
        const path = resolve(typeof baselineFlag === "string" ? baselineFlag : defaultBaseline);
        const baseline = readBaseline(path);
        if (!baseline?.completeness) {
            console.error(`No completeness baseline: ${path}`);
            return 2;
        }
        const result = checkRatchet({
            label: "Fully automated",
            current: report.summary.automatedFull,
            baseline: baseline.completeness.automatedFull,
        });
        if (result.problem) {
            console.error(result.problem);
            return 1;
        }
        if (result.improved) console.log(result.improved);
        if (baseline.completeness.obligationsUncovered !== undefined) {
            const gaps = checkRatchet({
                label: "Uncovered UTR obligations",
                current: report.summary.obligationsTotal - report.summary.obligationsCovered,
                baseline: baseline.completeness.obligationsUncovered,
                direction: "down",
            });
            if (gaps.problem) {
                console.error(gaps.problem);
                return 1;
            }
            if (gaps.improved) console.log(gaps.improved);
        }
    }

    const writeOpt = options.get("write");
    const checkOpt = options.get("check") === true;

    const testIdBaselineFlag = options.get("write-testid-baseline");
    if (testIdBaselineFlag !== undefined) {
        const path = resolve(
            typeof testIdBaselineFlag === "string"
                ? testIdBaselineFlag
                : (config.paths.testidAllowlist as string),
        );
        const fileExists = existsSync(path);
        const policy = readTestIdPolicy(path);
        const { policy: next, added } = refreshLegacy({
            currentUnused: report.summary.unusedTestIds.map((u: { id: string }) => u.id),
            policy,
            fileExists,
        });
        if (added.length) {
            console.error("New unused data-testid values are not added to legacy automatically:");
            for (const id of added) console.error(`  - ${id}`);
            console.error(`Write a test or add an explanation to allowed in ${config.paths.testidAllowlist}.`);
            return 1;
        }
        writeTestIdPolicy(path, next);
        console.log(
            `data-testid gate: legacy ${next.legacy.length}, allowed ${Object.keys(next.allowed).length} → ${path}`,
        );
        return 0;
    }

    if (writeOpt || checkOpt) {
        const outPath = resolve(
            typeof writeOpt === "string" ? writeOpt : (config.paths.completenessJson as string),
        );
        const text = renderCompletenessManifest(report);
        if (checkOpt) {
            if (!sameText(existsSync(outPath) ? readFileSync(outPath, "utf8") : null, text)) {
                const actual = existsSync(outPath) ? readFileSync(outPath, "utf8") : null;
                console.error(`Completeness projection is stale: ${outPath}. Run \`atf completeness --write\`.`);
                const line = diffLine(actual, text);
                if (line) console.error(`  ${line}`);
                return 1;
            }
            console.log(`Completeness projection is up to date: ${outPath}`);
            if (options.get("strict") === true) {
                const testIdProblems = testIdGateProblems(report.summary.testIdGate);
                if (testIdProblems.length > 0) {
                    console.error(`Strict check failed: data-testid gate, ${testIdProblems.length} defects.`);
                    for (const problem of testIdProblems.slice(0, 20)) console.error(`  - ${problem}`);
                    return 1;
                }
                if (report.summary.hardDefects.length > 0) {
                    console.error(`Strict check failed: ${report.summary.hardDefects.length} hard Level 1 defects.`);
                    return 1;
                }
            }
            return 0;
        }
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, text, "utf8");
        console.log(`Completeness projection written: ${outPath}`);
    }

    const reportOpt = options.get("report");
    if (reportOpt) {
        const outPath = resolve(
            typeof reportOpt === "string" ? reportOpt : (config.paths.completenessReport as string),
        );
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, formatMarkdownReport(report, projectName), "utf8");
        console.log(`Completeness report written: ${outPath}`);
    }

    const reqFilter = options.get("req");
    if (typeof reqFilter === "string") {
        const wanted = new Set(reqFilter.split(",").map((s) => s.trim()));
        const filtered = report.rows.filter((r) => wanted.has(r.code));
        if (options.get("json") === true) {
            console.log(JSON.stringify(filtered, null, 2));
        } else {
            for (const r of filtered) {
                console.log(`${r.code} [${r.kind}, role=${r.role}, screen=${r.screen}]`);
                console.log(
                    `  cases: ${r.casesCount}, automation: ${r.automatedFull ? "full" : r.automatedPartial ? "partial" : "none"}, ` +
                        `obligations: ${r.depthCovered}/${r.depthTotal}`,
                );
                if (r.unitRefs.length) {
                    console.log(`  unit tests: ${r.unitRefs.map((x) => `${x.file}:${x.line}`).join(", ")}`);
                }
                for (const ob of r.obligations) {
                    console.log(`  [${ob.covered ? "ok" : "gap"}] ${ob.kind}: "${ob.cue}"`);
                }
                for (const issue of r.issues) console.log(`  ! ${issue}`);
            }
        }
        return 0;
    }

    if (options.get("json") === true) {
        console.log(JSON.stringify(report, null, 2));
    } else {
        console.log(formatSummary(report, projectName));
    }

    if (options.get("strict") === true) {
        const testIdProblems = testIdGateProblems(report.summary.testIdGate);
        if (testIdProblems.length > 0) {
            console.error(`Strict check failed: data-testid gate, ${testIdProblems.length} defects.`);
            for (const problem of testIdProblems.slice(0, 20)) console.error(`  - ${problem}`);
            return 1;
        }
        if (report.summary.hardDefects.length > 0) {
            console.error(`Strict check failed: ${report.summary.hardDefects.length} hard Level 1 defects.`);
            return 1;
        }
    }
    return 0;
}
