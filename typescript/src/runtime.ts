// Lightweight Node-only runtime entry (`ai-autotest-framework/runtime`).
//
// Exposes only what test workers and light scripts need, without pulling
// `typescript` or `node:fs` (parser/AST tooling stays on the root entry).
// Note: Node-only (not a browser entry), because `data.ts` uses `node:crypto`
// and `process.env`.

export { transliterate, slug, keyOf } from "./keys.js";
export { Data, GENERATORS, StateRef, caseToken, createData, enterCase, resolveData, type DataOptions } from "./data.js";
export { normalizeEol, sameGeneratedText, sameText, diffLine } from "./text.js";
export { NestedTable, clickJs, compactText, normText, pickOption } from "./nested.js";
export {
    NotImplemented,
    ResourceTracker,
    StepSkipped,
    assertion,
    graphExpectPage,
    graphOpenMenu,
    graphOpenPage,
    runCase,
    runChain,
    trackCleanup,
    waitFor,
    waitUntil,
    type CaseChainData,
    type CaseData,
    type CaseSegmentData,
    type CaseStepData,
    type RunCaseContext,
    type StepBody,
} from "./step.js";

import type { StepBody } from "./step.js";

export interface PageRegistry {
    actions: Map<string, StepBody>;
    checks: Map<string, StepBody>;
    action: (key: string, body: StepBody) => void;
    check: (key: string, body: StepBody) => void;
}

/// Page Object registry used by the generated stubs (parity with the Python
/// `define_page`). A project may still provide its own through `runtime.pageImport`.
export function definePage(): PageRegistry {
    const actions = new Map<string, StepBody>();
    const checks = new Map<string, StepBody>();
    return {
        actions,
        checks,
        action: (key, body) => {
            if (actions.has(key)) throw new Error(`duplicate action key "${key}" in Page Object`);
            actions.set(key, body);
        },
        check: (key, body) => {
            if (checks.has(key)) throw new Error(`duplicate check key "${key}" in Page Object`);
            checks.set(key, body);
        },
    };
}
