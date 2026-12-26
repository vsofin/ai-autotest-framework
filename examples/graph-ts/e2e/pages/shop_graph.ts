// Page Object графа shop: переходы между экранами.
// Ключи open-menu-<узел> синтезированы из поля menu: узлов графа, ключ
// proceed-to-checkout пришёл из шага явного ребра cart-to-checkout.

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("open-menu-catalog", async ({ page }) => {
    await page.getByTestId("menu-catalog").click();
});

action("open-menu-cart", async ({ page }) => {
    await page.getByTestId("menu-cart").click();
});

action("proceed-to-checkout", async ({ page }) => {
    await page.getByTestId("cart-checkout").click();
});

// Ожидание ребра: переход доказывает, что экран оплаты действительно открыт.
check("the-checkout-summary-is-visible", async ({ page }) => {
    await expect(page.getByTestId("checkout-cart-summary")).toBeVisible();
});
