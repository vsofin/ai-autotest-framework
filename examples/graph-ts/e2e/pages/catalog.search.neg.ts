// Page Object таблицы catalog.search.neg (узел catalog, отрицательная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("submit-the-search-without-a-query", async ({ page }) => {
    await page.getByTestId("catalog-search").fill("");
    await page.getByTestId("catalog-search-submit").click();
});

action("fill-the-search-field", async ({ page }, data) => {
    await page.getByTestId("catalog-search").fill(String(data ?? ""));
});

action("submit-the-search", async ({ page }) => {
    await page.getByTestId("catalog-search-submit").click();
});

check("the-empty-query-message-is-visible", async ({ page }) => {
    await expect(page.getByTestId("catalog-empty-query")).toBeVisible();
});

check("the-name-length-error-is-visible", async ({ page }) => {
    await expect(page.getByTestId("catalog-name-error")).toBeVisible();
});
