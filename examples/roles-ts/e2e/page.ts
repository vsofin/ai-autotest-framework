// Навигация проекта: сгенерированные спеки вызывают open(page, url).

import type { Page } from "@playwright/test";

export async function open(page: Page, url: string): Promise<void> {
    await page.goto(url);
}
