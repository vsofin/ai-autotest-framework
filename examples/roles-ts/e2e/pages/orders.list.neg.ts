// Page Object таблицы orders.list.neg (граф customer, узел orders, отрицательная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("select-an-unknown-status", async ({ page }, data) => {
    await page.getByTestId("orders-status").fill(String(data ?? ""));
});

check("the-status-error-is-visible", async ({ page }) => {
    await expect(page.getByTestId("orders-status-error")).toBeVisible();
});
