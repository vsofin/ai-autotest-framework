import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cliPath = join(repoRoot, "typescript", "src", "cli.ts");
const indexUrl = pathToFileURL(join(repoRoot, "typescript", "src", "index.ts")).href;

function runCli(args: string[]) {
    return spawnSync(process.execPath, ["--import", "tsx", cliPath, ...args], {
        cwd: repoRoot,
        encoding: "utf8",
    });
}

function makeProject(): string {
    const root = mkdtempSync(join(tmpdir(), "atf-cli-"));
    for (const directory of ["docs/requirements", "e2e/model/tables", "e2e/pages", "e2e/specs"]) {
        mkdirSync(join(root, directory), { recursive: true });
    }
    writeFileSync(
        join(root, "docs", "requirements", "index.md"),
        [
            "| Epic | Code | Features |",
            "| --- | --- | --- |",
            "| Auth | `AUTH` | `LOGIN` Sign-in |",
            "",
        ].join("\n"),
        "utf8",
    );
    writeFileSync(
        join(root, "docs", "requirements", "auth.md"),
        [
            "| Code | Requirement | Role | Screen | Check |",
            "| --- | --- | --- | --- | --- |",
            "| `AUTH-LOGIN-01` | A guest signs in. | guest | /login | UI |",
            "",
        ].join("\n"),
        "utf8",
    );
    writeFileSync(
        join(root, "e2e", "model", "tables", "auth.login.model.md"),
        [
            "# table: auth.login",
            "role: guest",
            "",
            "## tc1: Sign in [AUTH-LOGIN-01]",
            "- open login",
            "  => dashboard visible [AUTH-LOGIN-01]",
            "",
        ].join("\n"),
        "utf8",
    );
    writeFileSync(
        join(root, "atf.config.mjs"),
        [
            "import { createTextModelSource, defineConfig } from " + JSON.stringify(indexUrl) + ";",
            "",
            "export default defineConfig({",
            '    projectName: "cli-test",',
            "    paths: {",
            '        root: ".",',
            '        e2eDir: "e2e",',
            '        requirementsDir: "docs/requirements",',
            '        requirementsIndex: "docs/requirements/index.md",',
            '        specsDir: "e2e/specs",',
            '        pagesDir: "e2e/pages",',
            '        testIdScanDirs: ["e2e/pages"],',
            "    },",
            '    roles: [{ sheet: "Guest", reqRole: "guest", fixture: "guest" }],',
            "    runtime: {",
            '        fixturesImport: "../fixtures",',
            '        openImport: { from: "../page", fn: "open" },',
            "    },",
            '    modelSource: createTextModelSource("e2e/model/tables"),',
            '    app: { extractRoutes: () => ["/login"], extractTestIds: () => new Map() },',
            "});",
            "",
        ].join("\n"),
        "utf8",
    );
    return root;
}

test("check --json writes only JSON to stdout", () => {
    const result = runCli(["check", "--json", "--config", "examples/basic-ts/atf.config.mjs"]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.ok, true);
    assert.match(result.stderr, /Check: active UI/);
});

test("parse --no-write reports the skipped write and leaves model.json absent", () => {
    const root = makeProject();
    const result = runCli(["parse", "--no-write", "--config", join(root, "atf.config.mjs")]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Model not written \(--no-write\)\./);
    assert.doesNotMatch(result.stdout, /Model written:/);
    assert.equal(existsSync(join(root, "e2e", "model", "model.json")), false);
});

test("parse does not overwrite model.json when the model has problems", () => {
    const root = makeProject();
    const configPath = join(root, "atf.config.mjs");
    const modelJson = join(root, "e2e", "model", "model.json");

    const first = runCli(["parse", "--config", configPath]);
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.match(first.stdout, /Model written:/);
    const good = readFileSync(modelJson, "utf8");

    writeFileSync(
        join(root, "e2e", "model", "tables", "auth.login.model.md"),
        "# table: auth.login\nrole: guest\n## tc1: x\n- step | Data.unknown()\n  => ok\n",
        "utf8",
    );
    const broken = runCli(["parse", "--config", configPath]);
    assert.equal(broken.status, 1);
    assert.match(broken.stdout + broken.stderr, /Parse problems:/);
    assert.equal(readFileSync(modelJson, "utf8"), good);
});
