// Page Object таблицы signin.form.neg (граф guest, узел signin, отрицательная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("fill-the-email-field", async ({ page }, data) => {
    await page.getByTestId("signin-email").fill(String(data ?? ""));
});

action("click-the-sign-in-button", async ({ page }) => {
    await page.getByTestId("signin-submit").click();
});

check("the-password-error-is-visible", async ({ page }) => {
    await expect(page.getByTestId("signin-password-error")).toBeVisible();
});
