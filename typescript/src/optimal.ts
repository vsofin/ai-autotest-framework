// Minimal case set: which model cases are actually needed.
//
// The coverage task is minimal (set cover): each case has a set of coverage
// elements, and the chosen set of cases must cover all elements. A case that
// covers only what others already cover is redundant: it lengthens the run and
// adds no checks. The tool names such cases, and the ratchet keeps their
// number from growing.
//
// Coverage elements (only active `UI` requirements, epic not in `deferred.json`):
//   `req:<CODE>`          — the case covers the requirement (`req:`);
//   `role:<CODE>:<role>`  — the case checks the requirement on behalf of a
//                           specific role (cases of different roles are not
//                           duplicates of each other);
//   `obl:<CODE>:<kind>`   — the signal part of a UTR obligation: a prohibition,
//                           boundary or branch is recognized from the case's
//                           steps and expectations.
//
// Case roles: `essential` — the only one covering an element; `selected` —
// chosen by greedy coverage; `redundant` — all its elements are covered by
// others; `service` — tag `system`/`integration` or no active requirements.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { checkRatchet, readBaseline, updateBaseline } from "./baseline.js";
import { parseCliOptions, optionString } from "./cli-options.js";
import {
    casesCorpusForReq,
    extractObligations,
    obligationElementKey,
    obligationSignal,
} from "./utr-obligations.js";
import { collect } from "./coverage.js";
import { epicOf } from "./requirements.js";
import type { ProjectConfig } from "./types.js";

export const OPTIMAL_VERSION = 1;

const SERVICE_TAGS = new Set(["system", "integration"]);

/// Coverage elements of a case: requirements and obligation signals.
export function caseElements(
    item: any,
    {
        requirements,
        deferred,
        config,
    }: { requirements: Map<string, any>; deferred: Set<string> | null; config?: ProjectConfig },
): { elements: Set<string>; active: string[]; service: boolean } {
    const elements = new Set<string>();
    const service = (item.tags ?? []).some((tag: string) => SERVICE_TAGS.has(tag));
    const active: string[] = [];
    const caseRoles = (item.roles ?? [])
        .map((role: string) => String(role ?? "").trim().toLowerCase())
        .filter(Boolean);
    for (const code of item.reqs ?? []) {
        const requirement = requirements.get(code);
        if (!requirement || requirement.kind !== "UI" || deferred?.has(epicOf(code))) continue;
        active.push(code);
        elements.add(`req:${code}`);
        for (const role of caseRoles) elements.add(`role:${code}:${role}`);
    }
    for (const code of active) {
        const corpus = casesCorpusForReq([item], code);
        const obligations = extractObligations(requirements.get(code).text ?? "", config?.utr);
        for (const obligation of obligations) {
            if (obligationSignal(obligation, corpus, config?.utr)) {
                elements.add(obligationElementKey(code, obligation, obligations));
            }
        }
    }
    return { elements, active, service };
}

/// Minimal case set of the model (greedy coverage).
export function analyzeOptimal({
    requirements,
    model,
    deferred = null,
    config,
}: {
    requirements: Map<string, any>;
    model: any;
    deferred?: Set<string> | null;
    config?: ProjectConfig;
}) {
    const cases = [...(model?.tc ?? [])].sort((a, b) => a.id.localeCompare(b.id));
    const info = new Map<string, { elements: Set<string>; active: string[]; service: boolean }>();
    for (const item of cases) info.set(item.id, caseElements(item, { requirements, deferred, config }));

    const coverers = new Map<string, Set<string>>();
    for (const [id, { elements }] of info) {
        for (const element of elements) {
            if (!coverers.has(element)) coverers.set(element, new Set());
            coverers.get(element)!.add(id);
        }
    }

    const roles: Record<string, string> = {};
    for (const [id, { elements, service }] of info) {
        roles[id] = service || !elements.size ? "service" : "candidate";
    }
    // Everything that is not service takes part in coverage: roles are reassigned below.
    const participating = (id: string) => roles[id] !== "service";

    // Gaps: an obligation of a requirement with cases that no case closed with a
    // signal (the prohibition or boundary is not mentioned in steps and expectations).
    const withCases = new Set<string>(cases.flatMap((item) => info.get(item.id)!.active));
    const gaps: Array<{ element: string; cue: string }> = [];
    for (const code of [...withCases].sort()) {
        const obligations = extractObligations(requirements.get(code).text ?? "", config?.utr);
        for (const obligation of obligations) {
            const element = obligationElementKey(code, obligation, obligations);
            if (!coverers.has(element)) gaps.push({ element, cue: obligation.cue });
        }
    }

    // Essential: the only participant covering an element.
    const selected = new Set<string>();
    for (const ids of coverers.values()) {
        const active = [...ids].filter(participating);
        if (active.length === 1) selected.add(active[0]);
    }
    const essential = new Set(selected);

    // Greedy choice: the most not-yet-covered elements, on ties — the smaller id.
    const closed = new Set<string>();
    const closeBy = (id: string) => {
        for (const element of info.get(id)!.elements) closed.add(element);
    };
    for (const id of essential) closeBy(id);
    const pending = [...coverers.keys()].filter((element) => !closed.has(element)).sort();
    while (pending.length) {
        let best: string | null = null;
        let bestGain = 0;
        for (const [id, { elements }] of info) {
            if (!participating(id) || selected.has(id)) continue;
            const gain = [...elements].filter((element) => pending.includes(element)).length;
            if (gain > bestGain || (gain === bestGain && best !== null && gain > 0 && id.localeCompare(best) < 0)) {
                best = id;
                bestGain = gain;
            }
        }
        if (!best) break;
        selected.add(best);
        closeBy(best);
        for (let at = pending.length - 1; at >= 0; at -= 1) {
            if (info.get(best)!.elements.has(pending[at])) pending.splice(at, 1);
        }
    }

    for (const [id, role] of Object.entries(roles)) {
        if (role === "service") continue;
        roles[id] = essential.has(id) ? "essential" : selected.has(id) ? "selected" : "redundant";
    }
    const redundant = cases
        .filter((item) => roles[item.id] === "redundant")
        .map((item) => ({
            id: item.id,
            covers: [...info.get(item.id)!.elements].sort(),
            // Who else covers the same elements — candidates for merging.
            also: [...info.get(item.id)!.elements].sort().map((element) => ({
                element,
                cases: [...coverers.get(element)!].filter((id) => id !== item.id && participating(id)).sort(),
            })),
        }));
    const count = (role: string) => Object.values(roles).filter((value) => value === role).length;
    return {
        version: OPTIMAL_VERSION,
        totals: {
            cases: cases.length,
            elements: coverers.size,
            essential: count("essential"),
            selected: count("selected"),
            redundant: count("redundant"),
            service: count("service"),
            gaps: gaps.length,
        },
        roles,
        redundant,
        gaps,
        elements: Object.fromEntries(
            [...coverers.entries()].map(([element, ids]) => [element, [...ids].sort()]),
        ),
    };
}

const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);

/// Console summary.
export function formatOptimal(report: ReturnType<typeof analyzeOptimal>): string {
    const { totals } = report;
    const lines = [
        `Cases: ${totals.cases}; coverage elements: ${totals.elements}`,
        `  essential: ${totals.essential}, selected by coverage: ${totals.selected}, ` +
            `service: ${totals.service}; minimal set — ${percent(totals.essential + totals.selected, totals.cases)}% of the model`,
        `  redundant: ${totals.redundant}; obligations without a check: ${totals.gaps}`,
    ];
    for (const item of report.redundant) {
        const same = item.also
            .filter((entry) => entry.cases.length)
            .map((entry) => `${entry.element}: ${entry.cases.join(", ")}`);
        lines.push(`  - ${item.id}: ${item.covers.join(", ")}`);
        lines.push(`      also covered by: ${same.join("; ") || "none"}`);
    }
    for (const gap of report.gaps) lines.push(`  ! obligation without a check: ${gap.element} ("${gap.cue}")`);
    return lines.join("\n");
}

/// Markdown report.
export function formatOptimalReport(report: ReturnType<typeof analyzeOptimal>, projectName = "the project"): string {
    const { totals } = report;
    const lines = [
        `# Minimal case set: ${projectName}`,
        "",
        "Generated by `atf optimal --report`.",
        "",
        "| Metric | Value |",
        "|---|---|",
        `| Cases in the model | ${totals.cases} |`,
        `| Coverage elements | ${totals.elements} |`,
        `| Essential (only case of an element) | ${totals.essential} |`,
        `| Selected by coverage | ${totals.selected} |`,
        `| Redundant | ${totals.redundant} |`,
        `| Service (system / integration, no active requirements) | ${totals.service} |`,
        `| Obligations without a check | ${totals.gaps} |`,
        "",
    ];
    lines.push("## Redundant cases", "");
    if (!report.redundant.length) lines.push("None.", "");
    for (const item of report.redundant) {
        lines.push(`- \`${item.id}\``);
        for (const entry of item.also) {
            lines.push(
                `  - \`${entry.element}\` is also covered by ${
                    entry.cases.map((id) => `\`${id}\``).join(", ") || "service cases only"
                }`,
            );
        }
    }
    lines.push("", "## Obligations without a check", "");
    lines.push("A requirement with cases whose cases never mention a prohibition, boundary, or branch.", "");
    lines.push(
        report.gaps.length ? report.gaps.map((gap) => `- \`${gap.element}\`: "${gap.cue}"`).join("\n") : "None.",
        "",
    );
    return `${lines.join("\n")}\n`;
}

/// Requirement breakdown: the coverage elements of each case.
export function describeRequirement(report: ReturnType<typeof analyzeOptimal>, model: any, code: string): string[] {
    const lines = [`Requirement ${code}:`];
    for (const item of model.tc.filter((entry: any) => entry.reqs?.includes(code))) {
        const elements = Object.entries(report.elements)
            .filter(([, ids]) => (ids as string[]).includes(item.id))
            .map(([element]) => element);
        lines.push(`  ${item.id} [${report.roles[item.id]}]: ${elements.join(", ") || "-"}`);
    }
    if (lines.length === 1) lines.push("  no cases in the model");
    return lines;
}

/// CLI command `optimal`.
export function optimalCommand(config: ProjectConfig, argv: readonly string[]): number {
    const options = parseCliOptions(argv);
    const collected = collect(config, { withAllure: false });
    if (!collected) {
        console.error(`No ${config.paths.modelJson}: run \`atf parse\` first.`);
        return 2;
    }
    const report = analyzeOptimal({ ...collected, config });

    const baselineFlag = options.get("baseline");
    const defaultBaseline = config.paths.baseline as string;
    if (options.get("write-baseline") !== undefined) {
        const path = resolve(optionString(options, "write-baseline") ?? defaultBaseline);
        updateBaseline(path, "optimal", { redundant: report.totals.redundant });
        console.log(`Minimal-set baseline written: ${path}`);
    }
    if (baselineFlag !== undefined) {
        const path = resolve(optionString(options, "baseline") ?? defaultBaseline);
        const baseline = readBaseline(path);
        if (!baseline?.optimal) {
            console.error(`No minimal-set baseline: ${path}`);
            return 2;
        }
        const result = checkRatchet({
            label: "Redundant cases",
            current: report.totals.redundant,
            baseline: baseline.optimal.redundant,
            direction: "down",
        });
        if (result.problem) {
            console.error(result.problem);
            return 1;
        }
        if (result.improved) console.log(result.improved);
    }

    if (options.get("json") === true) {
        console.log(JSON.stringify(report, null, 2));
        return 0;
    }
    const reqFilter = options.get("req");
    if (typeof reqFilter === "string") {
        for (const code of reqFilter.split(",").map((code) => code.trim())) {
            console.log(describeRequirement(report, collected.model, code).join("\n"));
        }
        return 0;
    }

    console.log(formatOptimal(report));
    const outPath = resolve(config.paths.optimalJson as string);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(`Written: ${outPath}`);
    if (options.get("report") !== undefined) {
        const reportPath = resolve(config.paths.optimalReport as string);
        mkdirSync(dirname(reportPath), { recursive: true });
        writeFileSync(reportPath, formatOptimalReport(report, config.projectName), "utf8");
        console.log(`Report written: ${reportPath}`);
    }
    return 0;
}