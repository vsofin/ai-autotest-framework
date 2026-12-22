// Quality ratchet for the test harness (`core/baseline.ts`).
//
// A baseline is not a "goal" but a pinned level. A drop means lost checks and
// fails CI; an increase prints a hint to raise the baseline deliberately.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type Baseline = {
    coverage?: Record<string, number>;
    completeness?: Record<string, number>;
    optimal?: Record<string, number>;
    note?: string;
};

export function readBaseline(path: string): Baseline | null {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8")) as Baseline;
}

/// Write a baseline section, preserving the others and `note`.
export function updateBaseline(
    path: string,
    section: "coverage" | "completeness" | "optimal",
    values: Record<string, number>,
    note?: string,
): Baseline {
    const current = readBaseline(path) ?? {};
    const next: Baseline = {
        ...current,
        [section]: { ...(current[section] ?? {}), ...values },
    };
    if (note) next.note = note;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    return next;
}

export type RatchetResult = { problem?: string; improved?: string };

/// Compare the current value with the baseline.
/// `down` direction is for metrics that should only fall (redundant cases).
export function checkRatchet({
    label,
    current,
    baseline,
    direction = "up",
}: {
    label: string;
    current: number;
    baseline: number;
    direction?: "up" | "down";
}): RatchetResult {
    const worse = direction === "up" ? current < baseline : current > baseline;
    const better = direction === "up" ? current > baseline : current < baseline;
    if (worse) {
        return {
            problem: `${label}: ${current}, baseline is ${baseline} — worse than pinned. Restore the checks or raise the baseline deliberately.`,
        };
    }
    if (better) {
        return { improved: `${label}: ${current}, baseline is ${baseline} — raise the baseline (--write-baseline).` };
    }
    return {};
}