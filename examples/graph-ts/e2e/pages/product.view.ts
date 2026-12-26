// Page Object таблицы product.view (узел product, положительная).
// Экран динамический: маршрут графа приводит на каталог или в корзину,
// а конкретный товар открывает шаг таблицы.

import { expect } from "@playwright/test";

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();

action("open-the-first-product", async ({ page }) => {
    await page.getByTestId("catalog-product-link").first().click();
});

action("open-the-product-from-the-cart", async ({ page }) => {
    await page.getByTestId("cart-product-link").click();
});

check("the-product-title-is-visible", async ({ page }) => {
    await expect(page.getByTestId("product-title")).toBeVisible();
});

check("the-product-price-is-visible", async ({ page }) => {
    await expect(page.getByTestId("product-price")).toBeVisible();
});
