// Демонстрация гейтов: «шорткат ИИ-агента → вердикт atf».
//
// Каждый сценарий копирует зелёный пример во временный каталог, вносит одну
// правку, которую мог бы сделать ИИ-агент, и запускает гейт. Сценарий пойман,
// если гейт сообщил ожидаемую проблему. Исходные примеры не меняются.
//
// Запуск из корня репозитория (нужен собранный dist):
//   node examples/gates-ts/demo.mjs

import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { lintPaths, loadConfig, runCoreCheck } from "ai-autotest-framework";

const here = fileURLToPath(new URL(".", import.meta.url));
// Копия лежит вне пакета, поэтому импорт пакета в конфиге заменяется на
// абсолютный адрес собранного dist.
const frameworkUrl = import.meta.resolve("ai-autotest-framework");

const ARTIFACTS = ["model.json", "traceability.json", "requirements.json", "allure-results", "test-results"];
const filter = (src) => !ARTIFACTS.some((name) => src.endsWith(name));

// На Windows-раннере CI файлы могут прийти с CRLF: шаблоны замены ниже рассчитаны на LF.
const read = (dir, rel) => readFileSync(join(dir, rel), "utf8").replace(/\r\n/g, "\n");
const write = (dir, rel, text) => writeFileSync(join(dir, rel), text, "utf8");

const edit = (dir, rel, change) => {
    const before = read(dir, rel);
    const after = change(before);
    if (after === before) throw new Error("Правка не изменила файл: " + rel);
    write(dir, rel, after);
};

const replaceOnce = (from, to) => (text) => {
    if (!text.includes(from)) throw new Error("Шаблон не найден: " + from);
    return text.replace(from, to);
};

const replaceBlock = (head, tail, replacement) => (text) => {
    const start = text.indexOf(head);
    if (start < 0) throw new Error("Блок не найден: " + head);
    const end = text.indexOf(tail, start);
    if (end < 0) throw new Error("Конец блока не найден: " + tail);
    return text.slice(0, start) + replacement + text.slice(end + tail.length);
};

const withNotImplemented = (text) =>
    text.includes("import { NotImplemented }")
        ? text
        : text.replace(
              'import { definePage } from "ai-autotest-framework/runtime";',
              'import { NotImplemented } from "ai-autotest-framework/step";\n' +
                  'import { definePage } from "ai-autotest-framework/runtime";',
          );

const stubAction = (key) => (text) =>
    withNotImplemented(
        replaceBlock(
            'action("' + key + '",',
            "\n});",
            'action("' + key + '", async () => { throw new NotImplemented("' + key + '"); });',
        )(text),
    );

const weakCheck = (key, body) => (text) =>
    replaceBlock('check("' + key + '",', "\n});", 'check("' + key + '", async () => { ' + body + " });")(text);

const check = (config) => runCoreCheck(config).problems;
const lint = (config) =>
    lintPaths([config.paths.requirementsDir], { mode: "strict" }).map(
        (finding) => finding.rule + " " + finding.severity + ": " + finding.message,
    );

const scenarios = [
    {
        id: "stub",
        base: "graph-ts",
        title: "Заглушка вместо действия",
        shortcut: 'тело action("fill-the-search-field") оставлено как throw new NotImplemented',
        gate: "atf check",
        expect: ["Page Object action is not implemented (catalog.search:fill-the-search-field)"],
        mutate: (dir) => edit(dir, "e2e/pages/catalog.search.ts", stubAction("fill-the-search-field")),
    },
    {
        id: "weak-assertion",
        base: "graph-ts",
        title: "Пустая проверка",
        shortcut: 'check("the-product-list-shows-the-found-product") заменён на expect(true).toBe(true)',
        gate: "atf check",
        expect: ["weak check without a real expect (catalog.search:the-product-list-shows-the-found-product)"],
        mutate: (dir) =>
            edit(
                dir,
                "e2e/pages/catalog.search.ts",
                weakCheck("the-product-list-shows-the-found-product", "await expect(true).toBe(true);"),
            ),
    },
    {
        id: "missing-negative",
        base: "graph-ts",
        title: "Удалена отрицательная таблица",
        shortcut: "файл catalog.search.neg.model.md удалён, чтобы не писать негативные кейсы",
        gate: "atf parse + atf check",
        expect: [
            'node "catalog" must have at least one positive and one negative decision table',
            "requirement SHOP-CATALOG-02 (UI) is not covered by any case",
        ],
        mutate: (dir) => unlinkSync(join(dir, "e2e/model/tables/catalog.search.neg.model.md")),
    },
    {
        id: "start-tables",
        base: "graph-ts",
        title: "Таблица на стартовом узле без флага",
        shortcut: "из узла home убран allow-start-tables: true",
        gate: "atf parse",
        expect: ['start node "home" must have no decision tables'],
        mutate: (dir) => edit(dir, "e2e/model/tables/shop.graph.md", replaceOnce("allow-start-tables: true\n", "")),
    },
    {
        id: "unreachable",
        base: "graph-ts",
        title: "Экран недостижим из старта",
        shortcut: "у узла cart убрано поле menu: Cart, маршрут из меню исчез",
        gate: "atf parse",
        expect: ['node "cart" is unreachable from start node "home"'],
        mutate: (dir) => edit(dir, "e2e/model/tables/shop.graph.md", replaceOnce("menu: Cart\n", "")),
    },
    {
        id: "key-collision",
        base: "graph-ts",
        title: "Шаг таблицы совпал с шагом ребра",
        shortcut: 'текст шага таблицы заменён на "proceed to checkout" — ключ совпал с переходом графа',
        gate: "atf parse",
        expect: ['action key "proceed-to-checkout" of table "cart.view.neg" collides with a graph transition step'],
        mutate: (dir) =>
            edit(dir, "e2e/model/tables/cart.view.neg.model.md", replaceOnce("- click the checkout button", "- proceed to checkout")),
    },
    {
        id: "unknown-requirement",
        base: "graph-ts",
        title: "Выдуманный код требования",
        shortcut: "кейс ссылается на SHOP-CATALOG-99, которого нет в требованиях",
        gate: "atf parse",
        expect: [
            "requirement SHOP-CATALOG-99 not found in the requirements catalog",
            "requirement SHOP-CATALOG-01 (UI) is not covered by any case",
        ],
        mutate: (dir) =>
            edit(dir, "e2e/model/tables/catalog.search.model.md", replaceOnce("[SHOP-CATALOG-01]", "[SHOP-CATALOG-99]")),
    },
    {
        id: "role-mismatch",
        base: "graph-ts",
        title: "Кейс под чужой ролью",
        shortcut: "в таблице catalog.search роль заменена с customer на guest",
        gate: "atf check",
        expect: ['role "customer", but the cases cover only [guest]'],
        mutate: (dir) => edit(dir, "e2e/model/tables/catalog.search.model.md", replaceOnce("role: customer", "role: guest")),
    },
    {
        id: "uncovered-obligation",
        base: "graph-ts",
        title: "Запрет в требовании не доказан",
        shortcut: 'в требование добавлено "must not show hidden products", но кейс этого не проверяет',
        gate: "atf check (ratchet)",
        expect: ["Uncovered UTR obligations: 1, baseline is 0"],
        mutate: (dir) =>
            edit(
                dir,
                "docs/requirements/shop.md",
                replaceOnce(
                    "A customer searches the catalog by a product name.",
                    "A customer searches the catalog by a product name. The catalog must not show hidden products.",
                ),
            ),
    },
    {
        id: "unused-testid",
        base: "graph-ts",
        title: "Новый data-testid без теста",
        shortcut: 'на главной странице добавлен data-testid="promo-banner"',
        gate: "atf check",
        expect: ['data-testid "promo-banner" is not used in tests'],
        mutate: (dir) =>
            write(
                dir,
                "src/app/page.tsx",
                'export default function HomePage() {\n' +
                    "    return (\n" +
                    "        <>\n" +
                    '            <h1 data-testid="home-title">Shop</h1>\n' +
                    '            <span data-testid="promo-banner">Sale</span>\n' +
                    "        </>\n" +
                    "    );\n" +
                    "}\n",
            ),
    },
    {
        id: "spec-drift",
        base: "graph-ts",
        title: "Ручная правка сгенерированной спеки",
        shortcut: "в catalog.search.spec.ts дописана строка комментария",
        gate: "atf verify",
        expect: ["spec diverges from the model: catalog.search.spec.ts"],
        mutate: (dir) => edit(dir, "e2e/specs/catalog.search.spec.ts", (text) => text + "// ручная правка\n"),
    },
    {
        id: "extra-page-key",
        base: "graph-ts",
        title: "Лишняя функция в Page Object",
        shortcut: 'в pages/catalog.search.ts добавлен action("debug-dump")',
        gate: "atf verify",
        expect: ['catalog.search.ts: extra action("debug-dump")'],
        mutate: (dir) =>
            edit(dir, "e2e/pages/catalog.search.ts", (text) => text + '\naction("debug-dump", async () => {});\n'),
    },
    {
        id: "redundant-case",
        base: "graph-ts",
        title: "Дубликат кейса",
        shortcut: "в catalog.search добавлен tc2 с теми же шагами и ожиданием, что у tc1",
        gate: "atf check (set cover + ratchet)",
        expect: ["Redundant cases: 1, baseline is 0"],
        mutate: (dir) =>
            edit(
                dir,
                "e2e/model/tables/catalog.search.model.md",
                (text) =>
                    text +
                    "\n## tc2: Search by a product name again [SHOP-CATALOG-01]\n" +
                    '- fill the search field | "Keyboard"\n' +
                    "- submit the search\n" +
                    "  => the product list shows the found product\n",
            ),
    },
    {
        id: "lint",
        base: "graph-ts",
        title: "Неоднозначный текст требования",
        shortcut: "добавлено требование с точкой с запятой, пассивным залогом и длинным предложением",
        gate: "atf utr-lint",
        run: lint,
        expect: ["STE-01 error", "STE-02 warning", "STE-03 warning"],
        mutate: (dir) =>
            edit(
                dir,
                "docs/requirements/shop.md",
                replaceOnce(
                    "## Product\n",
                    "## Product\n\n" +
                        "| Code | Requirement | Role | Screen | Check | Visibility |\n" +
                        "| --- | --- | --- | --- | --- | --- |\n" +
                        "| `SHOP-CATALOG-04` | The product list is sorted by name; the sort order is changed when the user clicks the header and the list is reloaded by the server. | customer | /catalog | UI | customer |\n",
                ),
            ),
    },
    {
        id: "graph-check-stub",
        base: "graph-ts",
        title: "Ожидание ребра не реализовано",
        shortcut: 'check("the-checkout-summary-is-visible") в pages/shop_graph.ts оставлен заглушкой',
        gate: "atf check",
        expect: ["graph Page Object check is not implemented (shop_graph:the-checkout-summary-is-visible)"],
        mutate: (dir) =>
            edit(
                dir,
                "e2e/pages/shop_graph.ts",
                (text) =>
                    withNotImplemented(
                        replaceBlock(
                            'check("the-checkout-summary-is-visible",',
                            "\n});",
                            'check("the-checkout-summary-is-visible", async () => { throw new NotImplemented("the-checkout-summary-is-visible"); });',
                        )(text),
                    ),
            ),
    },
    {
        id: "ambiguous-graph",
        base: "roles-ts",
        title: "Многоролевая таблица без явного графа",
        shortcut: "из search.query.model.md убрана строка graph: guest",
        gate: "atf parse",
        expect: ["table matches several graphs"],
        mutate: (dir) => edit(dir, "e2e/model/tables/search.query.model.md", replaceOnce("graph: guest\n", "")),
    },
    {
        id: "cross-graph-link",
        base: "roles-ts",
        title: "Ссылка на узел чужого графа",
        shortcut: "кейс графа customer ссылается на узел users графа admin",
        gate: "atf parse",
        expect: ['case "orders.list.tc1" links to unknown node "users"'],
        mutate: (dir) =>
            edit(
                dir,
                "e2e/model/tables/orders.list.model.md",
                (text) => text + "-> link: users | users.list.tc1\n",
            ),
    },
];

let failed = 0;

console.log("Зелёная база:");
for (const base of ["graph-ts", "roles-ts"]) {
    const config = await loadConfig(join(here, "..", base, "atf.config.mjs"));
    const result = runCoreCheck(config);
    console.log("  " + base + ": " + (result.ok ? "atf check — ok" : "atf check — " + result.problems.join("; ")));
    if (!result.ok) failed += 1;
}
console.log("");

let caught = 0;
for (const [index, scenario] of scenarios.entries()) {
    const dir = mkdtempSync(join(tmpdir(), "atf-gates-" + scenario.id + "-"));
    let verdict = [];
    let error = null;
    try {
        cpSync(join(here, "..", scenario.base), dir, { recursive: true, filter });
        edit(dir, "atf.config.mjs", replaceOnce('"ai-autotest-framework"', JSON.stringify(frameworkUrl)));
        scenario.mutate(dir);
        const config = await loadConfig(join(dir, "atf.config.mjs"));
        verdict = (scenario.run ?? check)(config);
    } catch (problem) {
        error = problem;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
    const text = verdict.join("\n");
    const hits = scenario.expect.filter((needle) => text.includes(needle));
    const ok = !error && hits.length === scenario.expect.length;
    if (ok) caught += 1;
    else failed += 1;

    console.log("[" + (index + 1) + "/" + scenarios.length + "] " + scenario.title);
    console.log("  Шорткат: " + scenario.shortcut);
    console.log("  Гейт:    " + scenario.gate);
    for (const needle of scenario.expect) {
        const line = verdict.find((item) => item.includes(needle));
        console.log("  Вердикт: " + (line ?? "НЕ НАЙДЕНО: " + needle));
    }
    const rest = verdict.length - hits.length;
    if (rest > 0) console.log("  (ещё проблем: " + rest + ")");
    if (error) console.log("  Ошибка сценария: " + error.message);
    console.log("  " + (ok ? "✓ поймано" : "✗ ПРОПУЩЕНО"));
    console.log("");
}

console.log("Поймано " + caught + " из " + scenarios.length + ".");
process.exit(failed === 0 ? 0 : 1);
