// Фикстуры Playwright для сгенерированных спеков примера.
// Ролевая фикстура отдаёт страницу; сгенерированный спек вызывает
// open(customer.page, url) и передаёт customer.page в runCase.

import { test as base, expect, type Page } from "@playwright/test";

export interface Session {
    page: Page;
}

export const test = base.extend<{ customer: Session }>({
    customer: async ({ page }, use) => {
        await use({ page });
    },
});

export { expect };
