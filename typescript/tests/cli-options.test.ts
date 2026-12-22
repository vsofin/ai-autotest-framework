import assert from "node:assert/strict";
import test from "node:test";

import { parseCliOptions } from "../src/cli-options.js";

test("parseCliOptions accepts space-separated values", () => {
    const options = parseCliOptions([
        "--mode",
        "normal",
        "--min",
        "80",
        "--req",
        "AUTH-LOGIN-01",
        "--out",
        "out/qa/result.json",
        "--allure",
        "e2e/allure-results",
        "--name=value",
        "--no-write",
    ]);
    assert.equal(options.get("mode"), "normal");
    assert.equal(options.get("min"), "80");
    assert.equal(options.get("req"), "AUTH-LOGIN-01");
    assert.equal(options.get("out"), "out/qa/result.json");
    assert.equal(options.get("allure"), "e2e/allure-results");
    assert.equal(options.get("name"), "value");
    assert.equal(options.get("no-write"), true);
});

test("parseCliOptions keeps value-less flags boolean before a positional argument", () => {
    const options = parseCliOptions(["--json", "docs/requirements", "--text"]);
    assert.equal(options.get("json"), true);
    assert.equal(options.get("text"), true);
});

test("parseCliOptions keeps bare flags boolean", () => {
    const options = parseCliOptions(["--no-write", "--json", "--mode"]);
    assert.equal(options.get("no-write"), true);
    assert.equal(options.get("json"), true);
    assert.equal(options.get("mode"), true);
});
