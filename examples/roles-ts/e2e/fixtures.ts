// Фикстуры Playwright для сгенерированных спеков примера.
// У каждой роли своя страница: гейты и генератор выбирают фикстуру по роли
// таблицы, а маршруты берут из графа этой роли.

import { test as base, expect, type Page } from "@playwright/test";

export interface Session {
    page: Page;
}

export const test = base.extend<{ guest: Session; customer: Session; admin: Session }>({
    guest: async ({ page }, use) => {
        await use({ page });
    },
    customer: async ({ page }, use) => {
        await use({ page });
    },
    admin: async ({ page }, use) => {
        await use({ page });
    },
});

export { expect };
