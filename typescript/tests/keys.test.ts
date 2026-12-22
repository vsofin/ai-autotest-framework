import assert from "node:assert/strict";
import test from "node:test";

import { isRedundantId, keyOf, resolveKeys, slug } from "../src/keys.js";

test("slug builds a stable key from step text", () => {
    assert.equal(slug("Open the login page"), "open-the-login-page");
    assert.equal(slug("counter 1"), "counter-1");
    assert.equal(slug("  spaced   text  "), "spaced-text");
});

test("transliteration keeps non-Latin project text usable as a key", () => {
    // The table is data, not code; this guards the data file wiring.
    // The sample text is built from code points to keep the source ASCII-only.
    const sample = String.fromCharCode(0x41e, 0x442, 0x43a, 0x440, 0x44b, 0x442, 0x44c) + " /mentor";
    assert.equal(slug(sample), "otkryt-mentor");
});

test("keyOf prefers an explicit id over the text slug", () => {
    assert.equal(keyOf({ text: "Open the page", id: "open" }), "open");
    assert.equal(keyOf({ text: "Open the page" }), "open-the-page");
    assert.equal(keyOf("Open the page"), "open-the-page");
});

test("isRedundantId flags ids that repeat the text slug", () => {
    assert.equal(isRedundantId("Open the page", "open-the-page"), true);
    assert.equal(isRedundantId("Open the page", "open-the-page-2"), true);
    assert.equal(isRedundantId("Open the page", "open"), false);
    assert.equal(isRedundantId("Open the page", null), false);
});

test("resolveKeys merges identical texts and suffixes collisions", () => {
    const { keys, problems } = resolveKeys([
        { text: "Open the page" },
        { text: "Open the page" },
        { text: "Open the page!", },
    ]);
    assert.deepEqual(problems, []);
    assert.equal(keys[0], "open-the-page");
    assert.equal(keys[1], "open-the-page");
    assert.equal(keys[2], "open-the-page-2");
});

test("resolveKeys reports a conflicting explicit id", () => {
    const { problems } = resolveKeys([
        { text: "First step", override: "shared" },
        { text: "Second step", override: "shared" },
    ]);
    assert.equal(problems.length, 1);
});