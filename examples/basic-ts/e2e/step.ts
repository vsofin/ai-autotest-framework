// Minimal case runner used by the generated specs.

import type {
    ActionBody,
    PageRegistry,
} from "./page";

export class NotImplemented extends Error {
    constructor(step: string) {
        super(`not implemented: ${step}`);
        this.name = "NotImplemented";
    }
}

export interface CaseData {
    steps: Array<{
        text: string;
        id?: string;
        data: string | null;
        expects: Array<{ text: string; id?: string; data?: string | null }>;
    }>;
}

export async function runCase(
    data: CaseData,
    context: { page: unknown } & Record<string, unknown>,
): Promise<void> {
    const registry = context as unknown as PageRegistry & { page: unknown };
    for (const step of data.steps) {
        const key = step.id ?? slug(step.text);
        const action = registry.actions.get(key);
        if (!action) throw new NotImplemented(step.text);
        await action({ page: registry.page as never }, step.data);
        for (const expectation of step.expects) {
            const checkKey = expectation.id ?? slug(expectation.text);
            const check = registry.checks.get(checkKey);
            if (!check) throw new NotImplemented(expectation.text);
            await check({ page: registry.page as never }, expectation.data ?? null);
        }
    }
}

function slug(text: string): string {
    return text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}