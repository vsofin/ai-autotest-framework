import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";

import { collectMarkdownFiles, lintText, utrLintCommand } from "../src/utr-lint.js";
import type { ProjectConfig } from "../src/types.js";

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

test("ru-utr ruleset reports Russian UTR findings", () => {
    const table = [
        "| Code | Requirement | Role | Screen | Check |",
        "| --- | --- | --- | --- | --- |",
        "| `APP-UI-01` | В рамках проекта выполняется проверка; используется уникальный алгоритм. | guest | / | UI |",
    ].join("\n");
    const found = lintText(table, "doc.md", { ruleset: "ru-utr" });
    const ids = found.map((item) => item.rule);
    assert.ok(ids.includes("RU-02"));
    assert.ok(ids.includes("RU-03"));
    assert.ok(ids.includes("RU-04"));
    assert.ok(ids.includes("RU-08"));
    assert.ok(!ids.some((id) => id.startsWith("STE-")));
    const clean = [
        "| Code | Requirement | Role | Screen | Check |",
        "| --- | --- | --- | --- | --- |",
        "| `APP-UI-02` | Пользователь открывает список заказов. | guest | / | UI |",
    ].join("\n");
    assert.deepEqual(lintText(clean, "doc.md", { ruleset: "ru-utr" }), []);
});

test("custom regex rules from options are applied and keep their severity", () => {
    const found = lintText("The user clicks the forbidden button.", "doc.md", {
        rules: [{ id: "CUSTOM-01", severity: "error", pattern: "forbidden", message: "do not use forbidden" }],
    });
    const hit = found.find((item) => item.rule === "CUSTOM-01");
    assert.ok(hit);
    assert.equal(hit!.severity, "error");
    assert.equal(hit!.message, "do not use forbidden");
});

test("utrLintCommand reads the rule set and rules from config.utr.lint", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-lint-config-"));
    writeFileSync(
        join(dir, "req.md"),
        "| Code | Requirement | Role | Screen | Check |\n| --- | --- | --- | --- | --- |\n| `APP-UI-01` | В рамках проекта пользователь открывает список заказов. | guest | / | UI |\n",
        "utf8",
    );
    const base = { paths: { requirementsDir: dir, root: dir } } as unknown as ProjectConfig;
    const log = console.log;
    const error = console.error;
    console.log = () => {};
    console.error = () => {};
    try {
        assert.equal(utrLintCommand({ ...base, utr: {} } as ProjectConfig, ["--warnings-as-errors"]), 0);
        assert.equal(
            utrLintCommand({ ...base, utr: { lint: { ruleset: "ru-utr" } } } as ProjectConfig, ["--warnings-as-errors"]),
            1,
        );
        assert.equal(
            utrLintCommand(
                {
                    ...base,
                    utr: {
                        lint: {
                            ruleset: "ru-utr",
                            rules: [{ id: "CUSTOM-02", severity: "error", pattern: "заказов", message: "custom rule" }],
                        },
                    },
                } as ProjectConfig,
                [],
            ),
            1,
        );
    } finally {
        console.log = log;
        console.error = error;
    }
});
