// Gate for `data-testid` addresses (`core/testid-gate.ts`): a new address must
// be used in a test or be explained in the allowlist.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/// Minimum length of an explanation: "needed" is not an explanation.
export const MIN_REASON = 8;

export interface TestIdPolicy {
    version: 1;
    note?: string;
    legacy: string[];
    allowed: Record<string, string>;
}

export interface TestIdGateResult {
    newUnused: { id: string; files: string[] }[];
    invalidAllowed: string[];
    staleLegacy: string[];
    staleAllowed: string[];
    legacyCount: number;
    allowedCount: number;
    ok: boolean;
}

export function emptyPolicy(): TestIdPolicy {
    return {
        version: 1,
        note: "data-testid gate: legacy — debt from before the gate; allowed — deliberate exceptions with an explanation. A new unused address fails completeness --strict.",
        legacy: [],
        allowed: {},
    };
}

export function readTestIdPolicy(path: string): TestIdPolicy {
    if (!existsSync(path)) return emptyPolicy();
    const data = JSON.parse(readFileSync(path, "utf8")) as Partial<TestIdPolicy>;
    return {
        version: 1,
        note: typeof data?.note === "string" ? data.note : undefined,
        legacy: Array.isArray(data?.legacy) ? data.legacy.filter((id): id is string => typeof id === "string") : [],
        allowed:
            data?.allowed && typeof data.allowed === "object" && !Array.isArray(data.allowed)
                ? Object.fromEntries(
                      Object.entries(data.allowed).filter(
                          (entry): entry is [string, string] => typeof entry[1] === "string",
                      ),
                  )
                : {},
    };
}

function uniqueSorted(values: string[]): string[] {
    return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

export function writeTestIdPolicy(path: string, policy: TestIdPolicy): void {
    mkdirSync(dirname(path), { recursive: true });
    const next: TestIdPolicy = {
        version: 1,
        ...(policy.note ? { note: policy.note } : {}),
        legacy: uniqueSorted(policy.legacy),
        allowed: Object.fromEntries(
            Object.entries(policy.allowed).sort(([a], [b]) => a.localeCompare(b)),
        ),
    };
    writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, "utf8");
}

export function evaluateTestIdPolicy({
    appTestIds,
    usedIds,
    policy,
}: {
    appTestIds: Map<string, string[]>;
    usedIds: Iterable<string>;
    policy: TestIdPolicy;
}): TestIdGateResult {
    const all = new Set(appTestIds.keys());
    const used = new Set(usedIds);
    const legacy = new Set(policy.legacy);
    const allowed = new Map(Object.entries(policy.allowed));
    const unused = [...all].filter((id) => !used.has(id)).sort((a, b) => a.localeCompare(b));

    const newUnused = unused.filter((id) => !legacy.has(id) && !allowed.has(id));
    const invalidAllowed = [...allowed.entries()]
        .filter(([id, reason]) => all.has(id) && reason.trim().length < MIN_REASON)
        .map(([id]) => id);
    const staleLegacy = [...legacy].filter((id) => !all.has(id) || used.has(id)).sort();
    const staleAllowed = [...allowed.keys()].filter((id) => !all.has(id) || used.has(id)).sort();

    return {
        newUnused: newUnused.map((id) => ({ id, files: appTestIds.get(id) ?? [] })),
        invalidAllowed,
        staleLegacy,
        staleAllowed,
        legacyCount: legacy.size,
        allowedCount: allowed.size,
        ok: newUnused.length === 0 && invalidAllowed.length === 0,
    };
}

export function refreshLegacy({
    currentUnused,
    policy,
    fileExists,
}: {
    currentUnused: Iterable<string>;
    policy: TestIdPolicy;
    fileExists: boolean;
}): { policy: TestIdPolicy; added: string[] } {
    const unused = new Set(currentUnused);
    if (!fileExists) {
        return { policy: { ...policy, legacy: uniqueSorted([...unused]) }, added: [] };
    }
    const allowed = new Set(Object.keys(policy.allowed));
    const added = [...unused]
        .filter((id) => !policy.legacy.includes(id) && !allowed.has(id))
        .sort((a, b) => a.localeCompare(b));
    const legacy = policy.legacy.filter((id) => unused.has(id));
    const keptAllowed = Object.fromEntries(
        Object.entries(policy.allowed).filter(([id]) => unused.has(id)),
    );
    return { policy: { ...policy, legacy: uniqueSorted(legacy), allowed: keptAllowed }, added };
}