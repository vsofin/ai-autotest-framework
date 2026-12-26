// Page Object таблицы orders.list (граф customer, узел orders, положительная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("select-the-paid-status", async ({ page }) => {
    await page.getByTestId("orders-status").fill("paid");
});

check("the-order-list-shows-the-paid-order", async ({ page }) => {
    await expect(page.getByTestId("orders-list")).toContainText("Order 1");
});
