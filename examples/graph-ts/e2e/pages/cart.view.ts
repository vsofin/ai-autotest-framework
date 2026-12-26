// Page Object таблицы cart.view (узел cart, положительная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("add-the-first-recommended-product-to-the-cart", async ({ page }) => {
    await page.getByTestId("cart-recommended-add").click();
});

check("the-cart-shows-the-added-product", async ({ page }) => {
    await expect(page.getByTestId("cart-items")).toContainText("Keyboard");
});
