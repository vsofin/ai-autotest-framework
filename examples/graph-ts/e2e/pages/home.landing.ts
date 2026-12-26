// Page Object таблицы home.landing (узел home, положительная).

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("open-the-home-page", async ({ page }) => {
    await page.goto("/");
});

check("the-home-title-is-visible", async ({ page }) => {
    await expect(page.getByTestId("home-title")).toBeVisible();
});

check("the-catalog-menu-item-is-visible", async ({ page }) => {
    await expect(page.getByTestId("menu-catalog")).toBeVisible();
});
