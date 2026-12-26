import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
    createTextModelSource,
    defineConfig,
    extractFileRouterRoutes,
    extractTsTestIds,
} from "ai-autotest-framework";

// Пример ролевых графов: у каждой роли свой граф состояний, свои маршруты
// и свой Page Object переходов (<роль>_graph.ts).
//
// Запуск из корня репозитория (нужен собранный dist):
//   node --import tsx typescript/src/cli.ts check --config examples/roles-ts/atf.config.mjs
const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
    projectName: "example-roles-ts",
    paths: {
        root: ".",
        e2eDir: "e2e",
        requirementsDir: "docs/requirements",
        requirementsIndex: "docs/requirements/index.md",
        specsDir: "e2e/specs",
        pagesDir: "e2e/pages",
        testIdScanDirs: ["e2e/pages"],
    },
    roles: [
        { sheet: "Guest", reqRole: "guest", fixture: "guest" },
        { sheet: "Customer", reqRole: "customer", fixture: "customer" },
        { sheet: "Admin", reqRole: "admin", fixture: "admin" },
    ],
    graph: {
        menuStep: { text: "open the {label} section in the main menu", id: "open-menu-{node}" },
    },
    runtime: {
        fixturesImport: "../fixtures",
        openImport: { from: "../page", fn: "open" },
        stepImport: "ai-autotest-framework/step",
        dataImport: "ai-autotest-framework/runtime",
        pageImport: "ai-autotest-framework/runtime",
        baseFixtures: ["page"],
    },
    modelSource: createTextModelSource("e2e/model/tables"),
    app: {
        extractRoutes: () => extractFileRouterRoutes(join(root, "src", "app")),
        extractTestIds: () => extractTsTestIds([join(root, "src")], root),
    },
});
