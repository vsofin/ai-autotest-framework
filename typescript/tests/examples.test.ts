// The shipped examples are executable documentation: every example must keep
// passing the static pipeline, and the gates demo must keep catching every
// shortcut. The example configurations import the package by name, so the
// tests need a built `dist` (`npm run build`, or `npm ci` via `prepare`).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadConfig } from "../src/config.js";
import { loadModel } from "../src/model-view.js";

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cliPath = join(repoRoot, "typescript", "src", "cli.ts");

function runCli(args: string[]) {
    return spawnSync(process.execPath, ["--import", "tsx", cliPath, ...args], {
        cwd: repoRoot,
        encoding: "utf8",
    });
}

function runNode(script: string) {
    return spawnSync(process.execPath, [join(repoRoot, script)], { cwd: repoRoot, encoding: "utf8" });
}

test("examples: the package is built", () => {
    assert.ok(
        existsSync(join(repoRoot, "dist", "index.js")),
        "dist/index.js is missing: run `npm run build` before the example tests",
    );
});

for (const example of ["basic-ts", "graph-ts", "roles-ts"]) {
    const config = `examples/${example}/atf.config.mjs`;

    test(`${example}: the model parses without problems`, () => {
        const result = runCli(["parse", "--no-write", "--config", config]);
        assert.equal(result.status, 0, result.stderr || result.stdout);
        assert.match(result.stdout, /No problems\./);
    });

    test(`${example}: generated specs and Page Objects match the model`, () => {
        const result = runCli(["verify", "--config", config]);
        assert.equal(result.status, 0, result.stderr || result.stdout);
    });

    test(`${example}: the static pipeline passes`, () => {
        const result = runCli(["check", "--json", "--config", config]);
        assert.equal(result.status, 0, result.stderr || result.stdout);
        const report = JSON.parse(result.stdout);
        assert.equal(report.ok, true);
        assert.deepEqual(report.problems, []);
        assert.equal(report.summary.automatedFull, report.summary.uiActive);
        assert.equal(report.summary.weakChecks, 0);
        assert.equal(report.summary.obligationsUncovered, 0);
        assert.deepEqual(report.summary.optimal.redundant, []);
        assert.deepEqual(report.summary.optimal.gaps, []);
    });

    test(`${example}: requirement text passes the UTR linter`, () => {
        const result = runCli(["utr-lint", "--config", config]);
        assert.equal(result.status, 0, result.stderr || result.stdout);
    });
}

test("roles-ts: inspect.mjs resolves the graph Page Object and the role of every case", () => {
    const result = runNode("examples/roles-ts/inspect.mjs");
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /search\.query\.tc1\s+guest\s+guest\s+guest_graph\s+home → search/);
    assert.match(result.stdout, /search\.query\.tc1\s+customer\s+guest\s+guest_graph\s+home → search/);
    assert.match(result.stdout, /order\.view\.tc1\s+customer\s+customer\s+customer_graph\s+orders → order/);
});

test("roles-ts and roles-py produce the same model", async (t) => {
    const python = spawnSync("python", ["--version"], { encoding: "utf8" });
    if (python.status !== 0) {
        t.skip("python is not available: the cross-port parity test is skipped");
        return;
    }
    const tsLoaded = loadModel(await loadConfig("examples/roles-ts/atf.config.mjs", repoRoot));
    // На Windows-раннере stdout Python может быть в cp1252: не-ASCII символы
    // (например, «→» в модели) ломают печать, поэтому JSON выводим ASCII-экранированным.
    const script = [
        "import json, sys",
        "sys.path.insert(0, 'python/src')",
        "from ai_autotest_framework import load_config, load_model",
        "config = load_config('examples/roles-py/atf.config.py')",
        "print(json.dumps(load_model(config)['model'], ensure_ascii=True))",
    ].join("; ");
    const result = spawnSync("python", ["-c", script], {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const pythonModel = JSON.parse(result.stdout);
    const tsModel = JSON.parse(JSON.stringify(tsLoaded.model));
    assert.deepEqual(pythonModel, tsModel);
});

test("gates-ts: every AI shortcut is caught by a gate", () => {
    const result = runNode("examples/gates-ts/demo.mjs");
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Поймано (\d+) из \1\./);
    assert.doesNotMatch(result.stdout, /ПРОПУЩЕНО/);
});
