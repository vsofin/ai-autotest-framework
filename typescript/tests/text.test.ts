import assert from "node:assert/strict";
import test from "node:test";

import { compareCodePoints, diffLine, normalizeEol, sameText } from "../src/text.js";

test("normalizeEol converts CRLF and lone CR to LF", () => {
    assert.equal(normalizeEol("a\r\nb\rc\n"), "a\nb\nc\n");
});

test("sameText ignores line-ending style only", () => {
    assert.equal(sameText("a\r\nb\n", "a\nb\n"), true);
    assert.equal(sameText("a\nb", "a\nb\n"), false);
    assert.equal(sameText(null, "a"), false);
});

test("diffLine names the first diverging line", () => {
    assert.equal(diffLine("a\nb\n", "a\nb\n"), "");
    assert.equal(diffLine("a\nx\n", "a\nb\n"), "line 2: file has x, expected b");
    assert.equal(diffLine(null, "a"), "file is missing");
});
test("compareCodePoints orders by Unicode code points, not UTF-16 units or locale", () => {
    assert.equal(compareCodePoints("a", "a"), 0);
    assert.ok(compareCodePoints("B", "a") < 0);
    assert.ok(compareCodePoints("a", "B") > 0);
    assert.ok(compareCodePoints("\u{1F600}", "\uFFFF") > 0);
});
