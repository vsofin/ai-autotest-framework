// Page Object таблицы order.view (граф customer, узел order, положительная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("open-the-first-order", async ({ page }) => {
    await page.getByTestId("orders-order-link").first().click();
});

check("the-order-number-is-visible", async ({ page }) => {
    await expect(page.getByTestId("order-number")).toBeVisible();
});

check("the-order-total-is-visible", async ({ page }) => {
    await expect(page.getByTestId("order-total")).toBeVisible();
});
