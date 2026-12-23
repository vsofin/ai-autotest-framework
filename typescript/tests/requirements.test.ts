import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readRequirementDocuments, readRequirements } from "../src/requirements.js";

test("requirement tables inside fenced code blocks are ignored", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-req-"));
    writeFileSync(
        join(dir, "index.md"),
        [
            "| Epic | Code | Features |",
            "| --- | --- | --- |",
            "| Auth | `AUTH` | `LOGIN` Sign-in |",
            "",
        ].join("\n"),
        "utf8",
    );
    writeFileSync(
        join(dir, "auth.md"),
        [
            "# Authentication",
            "",
            "| Code | Requirement | Role | Screen | Check |",
            "| --- | --- | --- | --- | --- |",
            "| `AUTH-LOGIN-01` | A guest signs in. | guest | /login | UI |",
            "",
            "```md",
            "| `AUTH-LOGIN-02` | A fenced example. | guest | /login | UI |",
            "```",
            "",
            "~~~",
            "| `AUTH-LOGIN-03` | Another fence. | guest | /login | UI |",
            "~~~",
            "",
        ].join("\n"),
        "utf8",
    );
    assert.deepEqual([...readRequirements(dir).keys()], ["AUTH-LOGIN-01"]);
    const [doc] = readRequirementDocuments(dir);
    assert.equal(doc.requirements.length, 1);
    assert.equal(doc.requirements[0].code, "AUTH-LOGIN-01");
});

test("requirement documents are walked in code-point order", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-req-order-"));
    const table = (code: string) =>
        [
            "# Auth",
            "",
            "| Code | Requirement | Role | Screen | Check |",
            "| --- | --- | --- | --- | --- |",
            `| \`${code}\` | A guest signs in. | guest | /login | UI |`,
            "",
        ].join("\n");
    writeFileSync(join(dir, "B.md"), table("AUTH-LOGIN-01"), "utf8");
    writeFileSync(join(dir, "a.md"), table("AUTH-LOGIN-02"), "utf8");
    assert.deepEqual(
        readRequirementDocuments(dir).map((doc) => doc.file),
        ["B.md", "a.md"],
    );
});
