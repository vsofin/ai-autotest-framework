// Runtime case runner for generated Python-style step models in TypeScript.
//
// The runner is project-agnostic: actions and checks come from the generated
// Page Object module, and the optional `step` callback lets the generated spec
// create Allure (or Playwright) steps around every action and expectation.

import { slug } from "./keys.js";

export class NotImplemented extends Error {
    constructor(step: string) {
        super(`not implemented: ${step}`);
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
        if (!action) throw new NotImplemented(modelStep.text);
        await runStep(modelStep.text, async () => {
            await action(pageContext, modelStep.data);
        });
        for (const expectation of modelStep.expects ?? []) {
            const checkKey = expectation.id ?? slug(expectation.text);
            const check = checks.get(checkKey);
            if (!check) throw new NotImplemented(expectation.text);
            await runStep(expectation.text, async () => {
                await check(pageContext, expectation.data ?? null);
            });
        }
    }
}
