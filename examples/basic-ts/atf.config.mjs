import { fileURLToPath } from "node:url";

import { createTextModelSource, defineConfig } from "ai-autotest-framework";

// Gates-only example: it demonstrates `parse`/`generate`/`verify`/`check`/`utr-lint`
// without a Playwright config or test dependencies. For a runnable test example
// see `examples/basic-py`.
//
// The example runs from the repository root; the model directory is resolved
// against this file, not against the working directory.
const modelDir = fileURLToPath(new URL("./e2e/model/tables", import.meta.url));

export default defineConfig({
    projectName: "example-basic-ts",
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
        { sheet: "User", reqRole: "user", fixture: "user" },
    ],
    runtime: {
        fixturesImport: "../fixtures",
        openImport: { from: "../page", fn: "open" },
        stepImport: "../step",
        dataImport: "../data",
        pageImport: "../page",
        baseFixtures: ["page"],
    },
    modelSource: createTextModelSource(modelDir),
    app: {
        extractRoutes: () => ["/login", "/dashboard"],
        extractTestIds: () =>
            new Map([
                ["login-email", ["src/pages/login.ts"]],
                ["login-password", ["src/pages/login.ts"]],
                ["login-submit", ["src/pages/login.ts"]],
                ["dashboard", ["src/pages/dashboard.ts"]],
            ]),
    },
});