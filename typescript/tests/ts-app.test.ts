import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { extractFileRouterRoutes, extractTsTestIds, scanTsUnitRequirementRefs } from "../src/ts-app.js";

test("extractTsTestIds resolves const maps declared in the same file", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-ts-app-"));
    writeFileSync(
        join(dir, "form.tsx"),
        [
            'const TEST_IDS = { SUBMIT: "submit-btn", EMAIL: "email-input" } as const;',
            "export const Form = () => (",
            "    <form>",
            "        <button data-testid={TEST_IDS.SUBMIT}>Send</button>",
            "        <input data-testid={TEST_IDS.EMAIL} />",
            "    </form>",
            ");",
            "",
        ].join("\n"),
        "utf8",
    );
    const ids = extractTsTestIds([dir], dir);
    assert.deepEqual(ids.get("submit-btn"), ["form.tsx"]);
    assert.deepEqual(ids.get("email-input"), ["form.tsx"]);
});

test("extractTsTestIds still accepts constValues from the caller", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-ts-app-"));
    writeFileSync(
        join(dir, "form.tsx"),
        "export const Form = () => <button data-testid={TEST_IDS.SUBMIT}>Send</button>;\n",
        "utf8",
    );
    const ids = extractTsTestIds([dir], dir, {
        constValues: new Map([["TEST_IDS.SUBMIT", "from-caller"]]),
    });
    assert.deepEqual(ids.get("from-caller"), ["form.tsx"]);
});

test("scanTsUnitRequirementRefs accepts @req without a colon", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-ts-req-"));
    writeFileSync(
        join(dir, "auth.test.ts"),
        [
            "// req: AUTH-LOGIN-01",
            'test("signs in", () => {});',
            "",
            "/* @req AUTH-LOGIN-02 */",
            'test("signs out", () => {});',
            "",
        ].join("\n"),
        "utf8",
    );
    const refs = scanTsUnitRequirementRefs([dir], dir);
    assert.deepEqual(refs.get("AUTH-LOGIN-01")?.map((ref) => ref.fnName), ["signs in"]);
    assert.deepEqual(refs.get("AUTH-LOGIN-02")?.map((ref) => ref.fnName), ["signs out"]);
});

test("extractFileRouterRoutes ignores Next.js API route files", () => {
    const dir = mkdtempSync(join(tmpdir(), "atf-routes-"));
    mkdirSync(join(dir, "login"), { recursive: true });
    writeFileSync(join(dir, "login", "page.tsx"), "export default function Page() { return null; }\n", "utf8");
    mkdirSync(join(dir, "api"), { recursive: true });
    writeFileSync(join(dir, "api", "route.ts"), "export const GET = () => new Response();\n", "utf8");
    mkdirSync(join(dir, "Blog"), { recursive: true });
    writeFileSync(join(dir, "Blog", "page.tsx"), "export default function Page() { return null; }\n", "utf8");
    assert.deepEqual(extractFileRouterRoutes(dir), ["/Blog", "/login"]);
});
