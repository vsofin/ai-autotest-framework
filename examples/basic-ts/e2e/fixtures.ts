// Playwright fixtures used by the generated specs.
//
// A role fixture exposes `page`; the generated spec calls `open(guest.page, url)`
// and passes `guest.page` to `runCase`.

import { test as base, expect, type Page } from "@playwright/test";

export interface Session {
    page: Page;
}

export const test = base.extend<{ guest: Session; user: Session }>({
    guest: async ({ page }, use) => {
        await use({ page });
    },
    user: async ({ page }, use) => {
        await use({ page });
    },
});

export { expect };