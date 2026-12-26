// Page Object таблицы users.list.neg (граф admin, узел users, отрицательная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("fill-the-user-search-field", async ({ page }, data) => {
    await page.getByTestId("users-search").fill(String(data ?? ""));
});

action("submit-the-user-search", async ({ page }) => {
    await page.getByTestId("users-search-submit").click();
});

check("the-blocked-user-is-not-in-the-list", async ({ page }) => {
    await expect(page.getByTestId("users-blocked-row")).toBeHidden();
});
