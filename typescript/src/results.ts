// Results of the generated Playwright specs.
//
// Only `allure-results/*-result.json` files with a `tc` label are read —
// the generator adds it. Hand-written scripts and unit tests do not appear
// in reports.
// Requirement status: failed > broken > skipped > passed; `passed` — only
// when all cases passed. `skipped` from a `NotImplemented` stub is not green,
// and it is explained too: the keys of the missing Page functions are read
// from the skip message, nested `TODO:` steps and `not-implemented` labels.
//
// The manifest remembers the commit and branch of the run so the report is
// tied to the code. Git is read from `.git/HEAD`, without child processes.

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { optionString, parseCliOptions } from "./cli-options.js";
import { compareCodePoints } from "./text.js";
import type { ProjectConfig } from "./types.js";

const REQUIREMENT = /^[A-Z][A-Z0-9]*-[A-Z][A-Z0-9_]*-\d{2,}$/;
const RANK: Record<string, number> = { failed: 4, broken: 3, skipped: 2, passed: 1, unknown: 0 };

export type RunStatus = "passed" | "failed" | "broken" | "skipped" | "unknown";

export interface CaseResult {
    tc: string;
    status: RunStatus;
    durationMs: number;
    notImplemented: string[];
}

export interface RequirementResult {
    status: RunStatus;
    durationMs: number;
    cases: string[];
    notImplemented: string[];
    message?: string;
}

/// Merge a case status into a requirement status: the worst wins.
function mergeStatus(previous: RunStatus, next: RunStatus): RunStatus {
    return RANK[next] > RANK[previous] ? next : previous;
}

/// Keys of the Page functions missing from the run: from the skip message
/// (`not implemented: a, b`), nested `TODO: <key>` steps and labels.
export function notImplementedKeys(result: any): string[] {
    const keys = new Set<string>();
    const walk = (node: any) => {
        const todo = /^TODO:\s*(.+)$/.exec(String(node?.name ?? "").trim());
        if (todo && node?.status === "broken") keys.add(todo[1].trim());
        for (const step of node?.steps ?? []) walk(step);
    };
    for (const step of result?.steps ?? []) walk(step);
    const message = String(result?.statusDetails?.message ?? "").trim();
    const skip = /^(?:not implemented|missing):\s*(.+)$/i.exec(message.split(/\r?\n/)[0]);
    if (skip) {
        for (const key of skip[1].split(",")) {
            if (key.trim()) keys.add(key.trim());
        }
    }
    for (const label of result?.labels ?? []) {
        if (label.name === "not-implemented" && label.value) keys.add(String(label.value));
    }
    return [...keys].sort();
}

/// Read one Allure result; `null` — a spec that was not generated (no `tc` label).
function readAllureResult(file: string) {
    let result: any;
    try {
        result = JSON.parse(readFileSync(file, "utf8"));
    } catch {
        return null;
    }
    const tc = String((result.labels ?? []).find((label: any) => label.name === "tc")?.value ?? "");
    if (!tc) return null;
    return {
        tc,
        status: (["passed", "failed", "broken", "skipped"].includes(result.status)
            ? result.status
            : "unknown") as RunStatus,
        durationMs: Math.max(0, Number(result.stop ?? 0) - Number(result.start ?? 0)),
        notImplemented: notImplementedKeys(result),
        reqs: (result.labels ?? [])
            .filter((label: any) => label.name === "tag")
            .map((label: any) => String(label.value).replace(/^@/, ""))
            .filter((value: string) => REQUIREMENT.test(value)),
    };
}

/// Results by case of the latest run.
export function readAllureCases(dir: string): Map<string, CaseResult> {
    const cases = new Map<string, CaseResult>();
    if (!existsSync(dir)) return cases;
    for (const name of readdirSync(dir).sort(compareCodePoints)) {
        if (!name.endsWith("-result.json")) continue;
        const result = readAllureResult(join(dir, name));
        if (!result) continue;
        // A repeat run of the same case: the worst status stays.
        const previous = cases.get(result.tc);
        if (previous && RANK[previous.status] >= RANK[result.status]) continue;
        const { reqs: _reqs, ...rest } = result;
        cases.set(result.tc, rest);
    }
    return cases;
}

/// Results by requirement.
export function readAllureResults(dir: string): Map<string, RequirementResult> {
    const results = new Map<string, RequirementResult>();
    if (!existsSync(dir)) return results;
    for (const name of readdirSync(dir).sort(compareCodePoints)) {
        if (!name.endsWith("-result.json")) continue;
        const result = readAllureResult(join(dir, name));
        if (!result) continue;
        const { status, durationMs, tc, reqs, notImplemented } = result;
        for (const code of reqs) {
            const current = results.get(code);
            if (current) {
                current.status = mergeStatus(current.status, status);
                current.durationMs += durationMs;
                if (tc && !current.cases.includes(tc)) current.cases.push(tc);
                for (const key of notImplemented) {
                    if (!current.notImplemented.includes(key)) current.notImplemented.push(key);
                }
            } else {
                results.set(code, { status, durationMs, cases: tc ? [tc] : [], notImplemented: [...notImplemented] });
            }
        }
    }
    for (const result of results.values()) {
        result.cases.sort();
        result.notImplemented.sort();
        // Why it was skipped: which Page functions were missing.
        result.message =
            result.status === "skipped" && result.notImplemented.length
                ? `not implemented: ${result.notImplemented.join(", ")}`
                : undefined;
    }
    return results;
}

/// The commit and branch of the working copy without calling git: read `.git/HEAD` and ref.
/// `commit: null` — not a git checkout or an unresolved ref.
export function readGitInfo(root: string): { commit: string | null; branch: string | null } {
    const gitPath = join(root, ".git");
    if (!existsSync(gitPath)) return { commit: null, branch: null };
    let gitDir = gitPath;
    if (statSync(gitPath).isFile()) {
        const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitPath, "utf8"));
        if (!pointer) return { commit: null, branch: null };
        gitDir = resolve(root, pointer[1].trim());
    }
    const headPath = join(gitDir, "HEAD");
    if (!existsSync(headPath)) return { commit: null, branch: null };
    const head = readFileSync(headPath, "utf8").trim();
    if (!head.startsWith("ref:")) {
        return { commit: head || null, branch: "detached" };
    }
    const ref = head.slice(4).trim();
    const branch = ref.replace(/^refs\/heads\//, "");
    const refPath = join(gitDir, ref);
    if (existsSync(refPath)) return { commit: readFileSync(refPath, "utf8").trim() || null, branch };
    const packed = join(gitDir, "packed-refs");
    if (existsSync(packed)) {
        for (const line of readFileSync(packed, "utf8").split(/\r?\n/)) {
            if (!line || line.startsWith("#")) continue;
            const [commit, name] = line.split(/\s+/, 2);
            if (name === ref) return { commit, branch };
        }
    }
    return { commit: null, branch };
}

/// Build the run results manifest.
export function buildResultsManifest({ allureDir, root }: { allureDir: string; root: string }) {
    const requirements = readAllureResults(allureDir);
    const git = readGitInfo(root);
    return {
        version: 2,
        generatedAt: new Date().toISOString(),
        commit: git.commit,
        branch: git.branch,
        requirements,
        caseResults: readAllureCases(allureDir),
    };
}

/// Write the results manifest; `requirements` is an object, not a Map.
/// Requirements and cases are sorted by code: the order of Allure files must not change the diff.
export function writeResultsManifest(manifest: any, outPath: string): void {
    mkdirSync(dirname(outPath), { recursive: true });
    const json = {
        ...manifest,
        requirements: Object.fromEntries(
            [...manifest.requirements].sort(([a], [b]) => String(a).localeCompare(String(b))),
        ),
        // Cases — by identifier: the order of Allure files does not change the diff.
        caseResults: Object.fromEntries(
            [...(manifest.caseResults ?? new Map())].sort(([a], [b]) => String(a).localeCompare(String(b))),
        ),
    };
    writeFileSync(outPath, `${JSON.stringify(json, null, 2)}\n`, "utf8");
}

/// Check a committed `results.json`: the file is valid, non-empty and without `failed`/`broken`.
/// `skipped` is allowed while the model's automation is being brought to 100%.
export function checkResultsManifest(path: string): {
    ok: boolean;
    problems: string[];
    counts: Record<string, number>;
    commit: string | null;
} {
    const counts: Record<string, number> = { passed: 0, skipped: 0, failed: 0, broken: 0, unknown: 0 };
    if (!existsSync(path)) {
        return { ok: false, problems: [`results file not found: ${path}`], counts, commit: null };
    }
    let parsed: any;
    try {
        parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
        return {
            ok: false,
            problems: [`results.json is not valid JSON: ${(error as Error).message}`],
            counts,
            commit: null,
        };
    }
    const reqs = parsed?.requirements;
    if (!reqs || typeof reqs !== "object" || Array.isArray(reqs) || Object.keys(reqs).length === 0) {
        return {
            ok: false,
            problems: ["results.json has no requirement results (`requirements` is empty)"],
            counts,
            commit: typeof parsed?.commit === "string" ? parsed.commit : null,
        };
    }
    const problems: string[] = [];
    for (const [code, entry] of Object.entries<any>(reqs)) {
        const status = typeof entry?.status === "string" ? entry.status : "unknown";
        counts[status] = (counts[status] ?? 0) + 1;
        if (status === "failed" || status === "broken") {
            problems.push(`requirement ${code}: ${status}`);
        }
    }
    for (const [tc, entry] of Object.entries<any>(parsed?.caseResults ?? {})) {
        const status = typeof entry?.status === "string" ? entry.status : "unknown";
        if (status === "failed" || status === "broken") {
            problems.push(`case ${tc}: ${status}`);
        }
    }
    return {
        ok: problems.length === 0,
        problems,
        counts,
        commit: typeof parsed?.commit === "string" ? parsed.commit : null,
    };
}

/// CLI command `results`.
export function resultsCommand(config: ProjectConfig, argv: readonly string[]): number {
    const options = parseCliOptions(argv);
    const outPath = resolve(optionString(options, "out") ?? (config.paths.resultsJson as string));
    if (options.get("check") === true) {
        const result = checkResultsManifest(outPath);
        if (!result.ok) {
            console.error(`Run results check failed (${outPath}):`);
            for (const problem of result.problems.slice(0, 30)) console.error(`  - ${problem}`);
            return 1;
        }
        const shortCommit = result.commit ? `, commit ${result.commit.slice(0, 7)}` : "";
        console.log(
            `Run results OK: passed ${result.counts.passed}, skipped ${result.counts.skipped}, ` +
                `failed 0, broken 0${shortCommit}.`,
        );
        return 0;
    }
    const allureDir = resolve(optionString(options, "allure") ?? (config.paths.allureDir as string));
    const manifest = buildResultsManifest({ allureDir, root: config.paths.root });
    writeResultsManifest(manifest, outPath);
    console.log(`Results: ${manifest.requirements.size} requirements → ${outPath}`);
    return 0;
}