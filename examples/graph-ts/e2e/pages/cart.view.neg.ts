// Page Object таблицы cart.view.neg (узел cart, отрицательная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("click-the-checkout-button", async ({ page }) => {
    await page.getByTestId("cart-checkout").click();
});

check("the-empty-cart-message-is-visible", async ({ page }) => {
    await expect(page.getByTestId("cart-empty")).toBeVisible();
});
