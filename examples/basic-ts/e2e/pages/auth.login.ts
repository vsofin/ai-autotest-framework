// Page Object for the sign-in screen.

import { expect } from "@playwright/test";

import { definePage } from "../page";

export const { actions, checks, action, check } = definePage();

action("open-the-login-page", async ({ page }) => {
    await page.goto("/login");
});

action("fill-the-email-field", async ({ page }, data) => {
    await page.getByTestId("login-email").fill(String(data ?? ""));
});

action("fill-the-password-field", async ({ page }, data) => {
    await page.getByTestId("login-password").fill(String(data ?? ""));
});

action("click-the-sign-in-button", async ({ page }) => {
    await page.getByTestId("login-submit").click();
});

check("the-dashboard-is-visible", async ({ page }) => {
    await expect(page.getByTestId("dashboard")).toBeVisible();
});