// Lightweight Node-only runtime entry (`ai-autotest-framework/runtime`).
//
// Exposes only what test workers and light scripts need, without pulling
// `typescript` or `node:fs` (parser/AST tooling stays on the root entry).
// Note: Node-only (not a browser entry), because `data.ts` uses `node:crypto`
// and `process.env`.

export { transliterate, slug, keyOf } from "./keys.js";
export { Data, GENERATORS, createData, type DataOptions } from "./data.js";
export { normalizeEol, sameText, diffLine } from "./text.js";
export {
    NotImplemented,
    ResourceTracker,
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
        action: (key, body) => actions.set(key, body),
        check: (key, body) => checks.set(key, body),
    };
}
