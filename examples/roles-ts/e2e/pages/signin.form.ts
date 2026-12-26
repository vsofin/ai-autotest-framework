// Page Object таблицы signin.form (граф guest, узел signin, положительная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("fill-the-email-field", async ({ page }, data) => {
    await page.getByTestId("signin-email").fill(String(data ?? ""));
});

action("fill-the-password-field", async ({ page }, data) => {
    await page.getByTestId("signin-password").fill(String(data ?? ""));
});

action("click-the-sign-in-button", async ({ page }) => {
    await page.getByTestId("signin-submit").click();
});

check("the-user-menu-is-visible", async ({ page }) => {
    await expect(page.getByTestId("user-menu")).toBeVisible();
});
