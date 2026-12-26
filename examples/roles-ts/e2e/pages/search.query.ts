// Page Object таблицы search.query (граф guest, узел search, положительная).
// Таблица многоролевая (guest, customer) и явно привязана к графу guest.

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("fill-the-search-field", async ({ page }, data) => {
    await page.getByTestId("search-query").fill(String(data ?? ""));
});

action("submit-the-search", async ({ page }) => {
    await page.getByTestId("search-submit").click();
});

check("the-search-results-show-the-found-product", async ({ page }) => {
    await expect(page.getByTestId("search-results")).toContainText("Keyboard");
});
