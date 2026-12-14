import assert from "node:assert/strict";
import test from "node:test";

import { resolvePaths } from "../src/config.js";

test("resolvePaths fills default artifact paths from e2eDir", () => {
    const paths = resolvePaths({
        root: "/project",
        e2eDir: "/project/e2e",
        requirementsDir: "/project/docs/requirements",
        requirementsIndex: "/project/docs/requirements/index.md",
        specsDir: "/project/e2e/specs",
        pagesDir: "/project/e2e/pages",
        testIdScanDirs: [],
    });
    assert.equal(paths.modelDir, "/project/e2e/model/tables");
    assert.equal(paths.modelJson, "/project/e2e/model/model.json");
    assert.equal(paths.deferred, "/project/e2e/model/deferred.json");
    assert.equal(paths.allureDir, "/project/e2e/allure-results");
    assert.equal(paths.resultsJson, "/project/e2e/model/results.json");
});

test("resolvePaths keeps explicitly configured paths", () => {
    const paths = resolvePaths({
        root: "/project",
        e2eDir: "/project/e2e",
        requirementsDir: "/project/docs/requirements",
        requirementsIndex: "/project/docs/requirements/index.md",
        specsDir: "/project/e2e/specs",
        pagesDir: "/project/e2e/pages",
        testIdScanDirs: [],
        modelJson: "/project/tmp/model.json",
    });
    assert.equal(paths.modelJson, "/project/tmp/model.json");
});