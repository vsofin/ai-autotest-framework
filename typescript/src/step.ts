// Runtime case runner for generated Python-style step models in TypeScript.
//
// The runner is project-agnostic: actions and checks come from the generated
// Page Object module, and the optional `step` callback lets the generated spec
// create Allure (or Playwright) steps around every action and expectation.

import { slug } from "./keys.js";

export class NotImplemented extends Error {
    constructor(key: string) {
        super(`not implemented: ${key}`);
        this.name = "NotImplemented";
    }
}

export interface CaseStepData {
    text: string;
    id?: string;
    data?: string | null;
    expects: Array<{
        text: string;
        id?: string;
        data?: string | null;
    }>;
}

export interface CaseData {
    steps: CaseStepData[];
}

export interface CaseSegmentData {
    name: string;
    steps: CaseStepData[];
    /// Page functions of the segment's own table plus the graph transitions.
    /// When present they replace the chain-level maps, so two tables of a chain
    /// can declare the same key without overriding each other.
    actions?: Map<string, StepBody>;
    checks?: Map<string, StepBody>;
    /// Page of the segment when the chain switches roles (defaults to `context.page`).
    page?: unknown;
    /// Extra context values for the segment (fixtures, shared state).
    context?: Record<string, unknown>;
}

export interface CaseChainData {
    segments: CaseSegmentData[];
}

export type StepBody = (context: { page: any; [key: string]: unknown }, data?: any) => Promise<void> | void;

export interface RunCaseContext {
    actions: Map<string, StepBody>;
    checks: Map<string, StepBody>;
    page?: unknown;
    step?: (name: string, body: () => Promise<void> | void) => Promise<void> | void;
    [key: string]: unknown;
}

/// Run one generated case. Actions and checks are executed in order; when
/// `context.step` is provided each model step and expectation is wrapped into
/// its own step (the generated specs pass `allure.step` here).
///
/// Every context value except the runner's own `actions`, `checks` and `step`
/// is forwarded to the Page functions, so role, base and table fixtures are
/// available as `ctx.<fixture>` (parity with the Python runtime).
export async function runCase(data: CaseData, context: RunCaseContext): Promise<void> {
    const { actions, checks, step, ...rest } = context;
    const pageContext = { ...rest, page: context.page };
    const runStep = async (name: string, body: () => Promise<void> | void): Promise<void> => {
        if (step) {
            await step(name, body);
            return;
        }
        await body();
    };

    for (const modelStep of data.steps ?? []) {
        const key = modelStep.id ?? slug(modelStep.text);
        const action = actions.get(key);
        if (!action) throw new NotImplemented(key);
        await runStep(modelStep.text, async () => {
            await action(pageContext, modelStep.data);
        });
        for (const expectation of modelStep.expects ?? []) {
            const checkKey = expectation.id ?? slug(expectation.text);
            const check = checks.get(checkKey);
            if (!check) throw new NotImplemented(checkKey);
            await runStep(expectation.text, async () => {
                await check(pageContext, expectation.data ?? null);
            });
        }
    }
}


/// Run a graph e2e chain: route + branch segments in order.
/// Each segment is wrapped in its own step so a failed branch does not hide the
/// next linked scenario from the report.
export async function runChain(data: CaseChainData, context: RunCaseContext): Promise<void> {
    const { step } = context;
    const runInStep = async (name: string, body: () => Promise<void> | void): Promise<void> => {
        if (step) {
            await step(name, body);
            return;
        }
        await body();
    };
    for (const segment of data.segments ?? []) {
        await runInStep(segment.name || "segment", async () => {
            const segmentContext: RunCaseContext = {
                ...context,
                ...(segment.context ?? {}),
                ...(segment.page !== undefined ? { page: segment.page } : {}),
                actions: segment.actions ?? context.actions,
                checks: segment.checks ?? context.checks,
            };
            await runCase({ steps: segment.steps }, segmentContext);
        });
    }
}
