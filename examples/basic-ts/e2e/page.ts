// Minimal Page Object registry used by the example.
// A real project replaces this with its own helpers.

import type { Page } from "@playwright/test";

export type ActionBody = (context: { page: Page }, data?: unknown) => Promise<void>;

export interface PageRegistry {
    actions: Map<string, ActionBody>;
    checks: Map<string, ActionBody>;
    action: (key: string, body: ActionBody) => void;
    check: (key: string, body: ActionBody) => void;
}

export function definePage(): PageRegistry {
    const actions = new Map<string, ActionBody>();
    const checks = new Map<string, ActionBody>();
    return {
        actions,
        checks,
        action: (key, body) => actions.set(key, body),
        check: (key, body) => checks.set(key, body),
    };
}

export async function open(page: Page, url: string): Promise<void> {
    await page.goto(url);
}