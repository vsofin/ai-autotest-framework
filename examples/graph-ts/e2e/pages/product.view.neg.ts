// Page Object таблицы product.view.neg (узел product, отрицательная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("open-a-product-with-an-unknown-id", async ({ page }) => {
    await page.goto("/products/unknown-id");
});

check("the-not-found-error-is-visible", async ({ page }) => {
    await expect(page.getByTestId("product-not-found")).toBeVisible();
});
