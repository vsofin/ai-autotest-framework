// Page Object графа guest: переходы публичной части (пункты главного меню).
// Ключи open-menu-<узел> синтезированы из поля menu: узлов графа.

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("open-menu-signin", async ({ page }) => {
    await page.getByTestId("menu-signin").click();
});

action("open-menu-search", async ({ page }) => {
    await page.getByTestId("menu-search").click();
});
