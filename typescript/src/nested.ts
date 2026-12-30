// Reusable Playwright helpers for nested/repeatable tables and choice widgets.
// Parity with the Python `ai_autotest_framework.nested` module.

export function normText(text: unknown): string {
    return String(text ?? "").replace(/\*/g, " ").trim().replace(/\s+/g, " ").toLowerCase();
}

export function compactText(text: unknown): string {
    return String(text ?? "").replace(/\s+/g, "").toLowerCase();
}

/// Click through DOM events (safe when an overlay intercepts pointer events).
export async function clickJs(locator: any): Promise<void> {
    if (typeof locator?.evaluate === "function") {
        await locator.evaluate((el: any) => {
            el.scrollIntoView?.({ block: "center" });
            el.focus?.();
            el.click();
        });
        return;
    }
    await locator.click();
}

async function optionTexts(options: any): Promise<string[]> {
    try {
        const texts = await options.allTextContents();
        return (texts as string[]).map((text) => normText(text));
    } catch {
        const result: string[] = [];
        try {
            const count = await options.count();
            for (let index = 0; index < count; index += 1) {
                result.push(normText(await options.nth(index).innerText()));
            }
        } catch {
            return result;
        }
        return result;
    }
}

export async function pickOption(
    root: any,
    value: unknown,
    options: { timeout?: number; interval?: number; selector?: string } = {},
): Promise<boolean> {
    const wanted = normText(value);
    if (!wanted) return false;
    const timeout = options.timeout ?? 3;
    const interval = options.interval ?? 0.15;
    const selector = options.selector ?? '[role="option"]:visible';
    const deadline = Date.now() + timeout * 1000;
    for (;;) {
        const opts = root.locator(selector);
        const texts = await optionTexts(opts);
        const matchers = [
            (text: string) => text === wanted,
            (text: string) => text.startsWith(wanted),
            (text: string) => text.includes(wanted),
        ];
        for (const matcher of matchers) {
            const indexes: number[] = [];
            texts.forEach((text, index) => {
                if (matcher(text)) indexes.push(index);
            });
            if (!indexes.length) continue;
            for (const index of indexes) {
                try {
                    await clickJs(opts.nth(index));
                    return true;
                } catch {
                    // re-rendered option: retry this matcher on the next polling iteration
                }
            }
            break;
        }
        if (Date.now() >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, interval * 1000));
    }
}

export class NestedTable {
    readonly headers: string[];
    readonly index: number;

    constructor(
        readonly page: any,
        readonly container: any,
        options: { headers?: readonly string[]; index?: number } = {},
    ) {
        this.headers = [...(options.headers ?? [])];
        this.index = options.index ?? 0;
    }

    private async wait(ms = 150): Promise<void> {
        if (typeof this.page?.waitForTimeout === "function") await this.page.waitForTimeout(ms);
    }

    async table(): Promise<any> {
        const tables = this.container.locator("table");
        const count = await tables.count();
        const matches: any[] = [];
        for (let index = 0; index < count; index += 1) {
            const table = tables.nth(index);
            const labels = ((await table.locator("thead th").all()) as any[]).map((th: any) => th.innerText());
            const normalized = (await Promise.all(labels)).map((label: string) => normText(label));
            if (this.headers.every((header) => normalized.includes(normText(header)))) matches.push(table);
        }
        if (this.index < matches.length) return matches[this.index];
        if (matches.length > 0) return matches[Math.min(this.index, matches.length - 1)];
        if (count > this.index) return tables.nth(this.index);
        throw new Error(`nested table [${this.headers.join(", ")}] not found`);
    }

    async headerLabels(): Promise<string[]> {
        const ths = (await (await this.table()).locator("thead th").all()) as any[];
        return Promise.all(ths.map(async (th: any) => normText(await th.innerText())));
    }

    async columnIndex(header: string): Promise<number> {
        const wanted = normText(header);
        const labels = await this.headerLabels();
        const index = labels.findIndex((label) => label === wanted || label.startsWith(`${wanted} `));
        if (index < 0) throw new Error(`column ${header} not found; headers: ${labels.join(", ")}`);
        return index;
    }

    async rows(): Promise<any> {
        return (await this.table()).locator("tbody tr");
    }

    async rowCount(): Promise<number> {
        return (await this.rows()).count();
    }

    async newButton(): Promise<any> {
        const table = await this.table();
        let button = table.getByRole("button", { name: "New", exact: true });
        if ((await button.count()) === 0) button = this.container.getByRole("button", { name: "New", exact: true });
        return button.last();
    }

    async addRow(values: Record<string, unknown>): Promise<any> {
        const before = await this.rowCount();
        await clickJs(await this.newButton());
        const deadline = Date.now() + 3000;
        while ((await this.rowCount()) <= before && Date.now() < deadline) await this.wait(100);
        if ((await this.rowCount()) <= before) throw new Error("new nested table row did not appear");
        const row = (await this.rows()).last();
        await this.fillRow(row, values);
        return row;
    }

    async fillRow(row: any, values: Record<string, unknown>): Promise<void> {
        for (const [header, value] of Object.entries(values)) {
            if (value === null || value === undefined) continue;
            const cell = row.locator("td").nth(await this.columnIndex(header));
            if ((await cell.locator("app-choice-input").count()) > 0 || (await cell.locator('[role="combobox"] button').count()) > 0) {
                await this.selectChoice(cell, value, header);
                continue;
            }
            const checkbox = cell.locator('input[type="checkbox"], [role="switch"]').first();
            if ((await checkbox.count()) > 0 && (await cell.locator('input[type="text"]').count()) === 0) {
                const want = Boolean(value);
                let checked = false;
                try {
                    checked = await checkbox.isChecked();
                } catch {
                    checked = String(await checkbox.getAttribute("aria-checked")).toLowerCase() === "true";
                }
                if (checked !== want) await clickJs(checkbox);
                await this.wait(100);
                continue;
            }
            const inp = cell.locator("input").first();
            if ((await inp.count()) === 0) {
                const textarea = cell.locator("textarea").first();
                if ((await textarea.count()) > 0) {
                    await textarea.fill(String(value));
                    await this.wait(80);
                    continue;
                }
                throw new Error(`cell ${header} has no input`);
            }
            const role = await inp.getAttribute("role");
            if (role === "combobox" || (await inp.getAttribute("tuiselect")) !== null) {
                await this.selectCombo(inp, value, header);
            } else {
                await inp.fill(String(value));
                try {
                    await inp.press("Tab", { timeout: 1000 });
                } catch {
                    await this.page?.keyboard?.press?.("Tab");
                }
                await this.wait(80);
            }
        }
    }

    async selectCombo(inp: any, value: unknown, header: string): Promise<void> {
        await clickJs(inp);
        await this.wait(200);
        if (!(await pickOption(this.page, value, { timeout: 2.5 }))) {
            const options = this.page.locator('[role="option"]:visible');
            if ((await options.count()) > 0) {
                await clickJs(options.first());
                await this.wait(200);
                return;
            }
            throw new Error(`option ${String(value)} not found in column ${header}`);
        }
    }

    async selectChoice(
        cell: any,
        value: unknown,
        header: string,
        options: { kinds?: readonly string[] } = {},
    ): Promise<void> {
        const wanted = normText(value);
        const kinds = new Set((options.kinds ?? ["target-group"]).map((item) => normText(item)));
        let trigger = cell.locator("app-choice-input button").first();
        if ((await trigger.count()) === 0) trigger = cell.locator('[role="combobox"] button').first();
        await clickJs(trigger);
        await this.wait(350);
        for (let attempt = 0; attempt < 4; attempt += 1) {
            const listbox = this.page.locator('[role="listbox"]:visible').last();
            const inner = listbox.locator('input[role="combobox"]').last();
            if ((await inner.count()) > 0 && (await inner.isVisible())) {
                if ((await inner.getAttribute("aria-expanded")) !== "true") {
                    await clickJs(inner);
                    await this.wait(300);
                }
            }
            const opts = this.page.locator('[role="option"]:visible');
            if (await pickOption(this.page, wanted, { timeout: 0.4 })) return;
            const texts = await optionTexts(opts);
            const kindIndex = texts.findIndex((text) => kinds.has(text));
            if (kindIndex >= 0) {
                await clickJs(opts.nth(kindIndex));
                await this.wait(300);
                continue;
            }
            break;
        }
        throw new Error(`option ${String(value)} not found in choice cell ${header}`);
    }

    async rowValues(row: any): Promise<Record<string, string>> {
        const result: Record<string, string> = {};
        const headerEls = ((await (await this.table()).locator("thead th").all()) as any[]);
        for (const headerEl of headerEls) {
            const header = String(await headerEl.innerText()).replace(/\*/g, "").trim();
            const cell = row.locator("td").nth(await this.columnIndex(header));
            const inp = cell.locator("input").first();
            if ((await inp.count()) > 0) {
                let value = "";
                try {
                    value = await inp.inputValue();
                } catch {
                    value = "";
                }
                if (!value) {
                    try {
                        value = (await inp.getAttribute("placeholder")) ?? "";
                    } catch {
                        value = "";
                    }
                }
                result[header] = value;
            } else {
                result[header] = String(await cell.innerText()).trim();
            }
        }
        return result;
    }

    async findRow(expected: Record<string, unknown>, timeout = 3): Promise<any | null> {
        const deadline = Date.now() + timeout * 1000;
        for (;;) {
            const rows = await this.rows();
            const count = await rows.count();
            for (let index = 0; index < count; index += 1) {
                const row = rows.nth(index);
                const got = await this.rowValues(row);
                if (Object.entries(expected).every(([header, value]) => compactText(got[header] ?? "").includes(compactText(value)))) {
                    return row;
                }
                let text = "";
                try {
                    text = compactText(await row.innerText());
                } catch {
                    text = "";
                }
                if (Object.values(expected).every((value) => text.includes(compactText(value)))) return row;
            }
            if (Date.now() >= deadline) return null;
            await this.wait(150);
        }
    }

    async checkRow(expected: Record<string, unknown>): Promise<void> {
        const row = await this.findRow(expected);
        if (!row) {
            const rows = await this.rows();
            const actual: Record<string, string>[] = [];
            for (let index = 0; index < (await rows.count()); index += 1) {
                actual.push(await this.rowValues(rows.nth(index)));
            }
            throw new Error(`nested row ${JSON.stringify(expected)} not found; actual: ${JSON.stringify(actual)}`);
        }
        const got = await this.rowValues(row);
        for (const [header, value] of Object.entries(expected)) {
            if (!compactText(got[header] ?? "").includes(compactText(value))) {
                throw new Error(`nested row field ${header}=${String(value)} was not saved: ${JSON.stringify(got)}`);
            }
        }
    }

    async deleteRow(expected: Record<string, unknown>): Promise<void> {
        const row = await this.findRow(expected);
        if (!row) throw new Error(`row ${JSON.stringify(expected)} not found for deletion`);
        let button = row.getByRole("button", { name: "Delete", exact: true });
        if ((await button.count()) === 0) {
            button = row.locator("td").last().getByRole("button", { name: "Delete", exact: true });
        }
        await clickJs(button.last());
        await this.wait(250);
    }
}
