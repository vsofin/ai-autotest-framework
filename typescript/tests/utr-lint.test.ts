import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";

import { collectMarkdownFiles, lintText } from "../src/utr-lint.js";

const rules = (text: string, options = {}) => lintText(text, "doc.md", options).map((item) => item.rule);

test("long sentences fail in strict mode", () => {
    const sentence = "The administrator can open the page and then change every field of the form before saving it to the database again.";
    const found = lintText(sentence, "doc.md", { mode: "strict" });
    assert.ok(found.some((item) => item.rule === "STE-01" && item.severity === "error"));
});

test("long sentences are warnings in normal mode", () => {
    const sentence =
        "The administrator can open the page and then change every field of the form before saving all values to the database for the next reporting period without any confirmation from the owner.";
    const found = lintText(sentence, "doc.md", { mode: "normal" });
    const item = found.find((entry) => entry.rule === "STE-01");
    assert.equal(item?.severity, "warning");
});

test("semicolons and contractions are reported", () => {
    const found = rules("Open the page; it's ready.");
    assert.ok(found.includes("STE-02"));
    assert.ok(found.includes("STE-05"));
});

test("a malformed requirement code is an error", () => {
    const table = [
        "| Code | Requirement | Role | Screen | Check |",
        "| --- | --- | --- | --- | --- |",
        "| `AUTH-LOGIN` | Sign in. | guest | /login | Dashboard. |",
    ].join("\n");
    const found = lintText(table, "doc.md");
    assert.ok(found.some((item) => item.rule === "UTR-01" && item.severity === "error"));
});

test("a narrow requirement row is an error", () => {
    const table = ["| Code | Requirement | Role |", "| --- | --- | --- |", "| `AUTH-LOGIN-01` | Sign in. | guest |"].join("\n");
    const found = lintText(table, "doc.md");
    assert.ok(found.some((item) => item.rule === "UTR-02" && item.severity === "error"));
});

test("an empty required cell is an error", () => {
    const table = [
        "| Code | Requirement | Role | Screen | Check |",
        "| --- | --- | --- | --- | --- |",
        "| `AUTH-LOGIN-01` | Sign in. | | /login | Dashboard. |",
    ].join("\n");
    const found = lintText(table, "doc.md");
    assert.ok(found.some((item) => item.rule === "UTR-03" && item.severity === "error"));
});

test("fenced code blocks are ignored", () => {
    const source = ["```", "This is a very long line that must not be checked at all because it is code in a fence.", "```"].join("\n");
    assert.deepEqual(rules(source), []);
});

test("clean requirement text has no findings", () => {
    const table = [
        "| Code | Requirement | Role | Screen | Check |",
        "| --- | --- | --- | --- | --- |",
        "| `AUTH-LOGIN-01` | A guest signs in with an email and a password. | guest | /login | The dashboard opens. |",
    ].join("\n");
    assert.deepEqual(rules(table), []);
});
test("collectMarkdownFiles orders entries by code points", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-lint-order-"));
    writeFileSync(join(dir, "B.md"), "Text.\n", "utf8");
    writeFileSync(join(dir, "a.md"), "Text.\n", "utf8");
    assert.deepEqual(collectMarkdownFiles(dir).map((file) => basename(file)), ["B.md", "a.md"]);
});
