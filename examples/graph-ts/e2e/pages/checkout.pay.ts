// Page Object таблицы checkout.pay (узел checkout, положительная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("check-that-the-cart-is-not-empty", async ({ page }) => {
    await expect(page.getByTestId("checkout-cart-summary")).not.toHaveText("");
});

action("pay-with-a-test-card", async ({ page }, data) => {
    await page.getByTestId("checkout-card").fill(String(data ?? ""));
    await page.getByTestId("checkout-pay").click();
});

check("the-order-confirmation-is-visible", async ({ page }) => {
    await expect(page.getByTestId("checkout-confirmation")).toBeVisible();
});
