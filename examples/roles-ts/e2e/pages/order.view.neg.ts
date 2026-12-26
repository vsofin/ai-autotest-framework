// Page Object таблицы order.view.neg (граф customer, узел order, отрицательная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("open-an-order-of-another-customer", async ({ page }) => {
    await page.goto("/orders/other-customer-order");
});

check("the-access-denied-message-is-visible", async ({ page }) => {
    await expect(page.getByTestId("order-access-denied")).toBeVisible();
});
