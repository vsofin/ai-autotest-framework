// Page Object таблицы catalog.search (узел catalog, положительная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("fill-the-search-field", async ({ page }, data) => {
    await page.getByTestId("catalog-search").fill(String(data ?? ""));
});

action("submit-the-search", async ({ page }) => {
    await page.getByTestId("catalog-search-submit").click();
});

check("the-product-list-shows-the-found-product", async ({ page }) => {
    await expect(page.getByTestId("catalog-results")).toContainText("Keyboard");
});
