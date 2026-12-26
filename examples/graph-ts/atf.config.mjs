import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
    createTextModelSource,
    defineConfig,
    extractFileRouterRoutes,
    extractTsTestIds,
    scanTsUnitRequirementRefs,
} from "ai-autotest-framework";

// Пример статического конвейера для проекта на TypeScript: один общий граф
// состояний, таблицы решений, готовые адаптеры исходников (файловый роутер,
// data-testid, ссылки требований в unit-тестах).
//
// Запуск из корня репозитория (нужен собранный dist):
//   node --import tsx typescript/src/cli.ts check --config examples/graph-ts/atf.config.mjs
const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
    projectName: "example-graph-ts",
    paths: {
        root: ".",
        e2eDir: "e2e",
        requirementsDir: "docs/requirements",
        requirementsIndex: "docs/requirements/index.md",
        specsDir: "e2e/specs",
        pagesDir: "e2e/pages",
        testIdScanDirs: ["e2e/pages"],
    },
    roles: [{ sheet: "Customer", reqRole: "customer", fixture: "customer" }],
    // Текст синтезированного шага меню — настройка проекта, а не свойство ядра.
    graph: {
        menuStep: { text: "open the {label} section in the main menu", id: "open-menu-{node}" },
    },
    runtime: {
        fixturesImport: "../fixtures",
        openImport: { from: "../page", fn: "open" },
        // Рантайм пакета: runCase/runChain, Data и definePage без своих обёрток.
        stepImport: "ai-autotest-framework/step",
        dataImport: "ai-autotest-framework/runtime",
        pageImport: "ai-autotest-framework/runtime",
        baseFixtures: ["page"],
    },
    modelSource: createTextModelSource("e2e/model/tables"),
    app: {
        extractRoutes: () => extractFileRouterRoutes(join(root, "src", "app")),
        extractTestIds: () => extractTsTestIds([join(root, "src")], root),
        scanUnitRequirementRefs: () => scanTsUnitRequirementRefs([join(root, "tests")], root),
    },
});
