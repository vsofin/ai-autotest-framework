// Page Object таблицы users.list (граф admin, узел users, положительная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("fill-the-user-search-field", async ({ page }, data) => {
    await page.getByTestId("users-search").fill(String(data ?? ""));
});

action("submit-the-user-search", async ({ page }) => {
    await page.getByTestId("users-search-submit").click();
});

check("the-user-list-shows-the-found-user", async ({ page }) => {
    await expect(page.getByTestId("users-list")).toContainText("user@example.com");
});
