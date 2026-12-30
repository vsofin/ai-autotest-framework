#!/usr/bin/env node
// Command-line entry point of the AI Test Framework (`atf`).
//
// Usage:
//   atf <command> [--config=path] [options]
//
// Global option:
//   --config=path   Project configuration file (default: atf.config.mjs in cwd).

import { existsSync, readFileSync } from "node:fs";

import { loadConfig } from "./config.js";
import { completenessCommand } from "./completeness.js";
import { coverageCommand, readModelJson } from "./coverage.js";
import { diffModels, formatDiff, formatSummary, loadModel, modelText, writeModelJson } from "./model-view.js";
import { manifestCommand } from "./manifest.js";
import { optimalCommand } from "./optimal.js";
import { resultsCommand } from "./results.js";
import { runCoreCheck } from "./runner.js";
import { traceabilityCommand } from "./traceability.js";
import { verifyGeneratedFiles, writeGeneratedFiles } from "./codegen.js";
import { optionFlag, optionString, parseCliOptions } from "./cli-options.js";
import { fixStandaloneTargets } from "./fixes.js";
import { utrLintCommand } from "./utr-lint.js";
import { codeLintCommand } from "./code-lint.js";
import type { ProjectConfig } from "./types.js";

const COMMANDS = [
    "parse",
    "generate",
    "verify",
    "diff",
    "check",
    "coverage",
    "completeness",
    "optimal",
    "traceability",
    "manifest",
    "results",
    "utr-lint",
    "code-lint",
] as const;

type Command = (typeof COMMANDS)[number];

const HELP = `AI Test Framework (atf)

Text-first, AI-friendly end-to-end tests for TypeScript projects.
Test cases live in readable Markdown models; specs and Page Object stubs are
generated from them, and every step links to a requirement.

Usage:
  atf <command> [options]

Commands:
  parse         Parse *.model.md into model/model.json (--fix-standalone inserts standalone: false)
  generate      Generate Playwright specs and Page Object stubs
  verify        Verify that generated files match the model
  diff          Show the structural difference from the committed model
  check         Run the full static verification pipeline
  coverage      Report requirement coverage (case → automation → run)
  completeness  Validate requirement completeness (3 levels)
  optimal       Compute the minimal case set (set cover)
  traceability  Build requirement → case → step → Page-function links
  manifest      Build the requirements and cases manifest
  results       Build the latest run manifest from Allure results
  utr-lint      Check requirement text against Simplified Technical English
  code-lint     Check Page Object code for fixed sleeps and weak literal checks

Global options:
  --config=path   Project configuration file (default: atf.config.mjs)
  --help, -h      Show this help
  --version, -v   Show the version

See README.md and docs/ for details.
`;

function version(): string {
    try {
        const pkgUrl = new URL("../package.json", import.meta.url);
        if (existsSync(pkgUrl)) {
            const pkg = JSON.parse(readFileSync(pkgUrl, "utf8"));
            return String(pkg.version ?? "0.0.0");
        }
    } catch {
        // Fall through to the default below.
    }
    return "0.0.0";
}

/// Split argv into a command, global options, and command options.
function parseArgv(argv: readonly string[]): {
    command: string | null;
    configFile: string | undefined;
    rest: string[];
} {
    const rest: string[] = [];
    let configFile: string | undefined;
    let command: string | null = null;
    let skipNext = false;
    for (const arg of argv) {
        if (skipNext) {
            skipNext = false;
            continue;
        }
        const configMatch = /^--config=(.*)$/.exec(arg);
        if (configMatch) {
            configFile = configMatch[1];
            continue;
        }
        if (arg === "--config") {
            // `--config path` is supported for convenience.
            skipNext = true;
            continue;
        }
        if (!command && !arg.startsWith("-")) {
            command = arg;
            continue;
        }
        rest.push(arg);
    }
    return { command, configFile, rest };
}

/// Resolve `--config path` (space-separated form) from the raw argv.
function resolveConfigFile(argv: readonly string[], explicit: string | undefined): string | undefined {
    if (explicit !== undefined) return explicit;
    const index = argv.indexOf("--config");
    if (index >= 0 && index + 1 < argv.length) return argv[index + 1];
    return undefined;
}

async function main(argv: readonly string[]): Promise<number> {
    if (argv.includes("--help") || argv.includes("-h") || argv.length === 0) {
        console.log(HELP);
        return 0;
    }
    if (argv.includes("--version") || argv.includes("-v")) {
        console.log(version());
        return 0;
    }

    const { command, configFile, rest } = parseArgv(argv);
    if (!command || !(COMMANDS as readonly string[]).includes(command)) {
        console.error(`Unknown command: ${command ?? "(none)"}`);
        console.error(`Commands: ${COMMANDS.join(", ")}`);
        return 2;
    }

    const configPath = resolveConfigFile(argv, configFile);
    let config: ProjectConfig;
    try {
        config = await loadConfig(configPath);
    } catch (error) {
        console.error((error as Error).message);
        return 2;
    }

    switch (command as Command) {
        case "parse":
            return runParse(config, rest);
        case "generate":
            return runGenerate(config, rest);
        case "verify":
            return runVerify(config);
        case "diff":
            return runDiff(config, rest);
        case "check":
            return runCheck(config, rest);
        case "coverage":
            return coverageCommand(config, rest);
        case "completeness":
            return completenessCommand(config, rest);
        case "optimal":
            return optimalCommand(config, rest);
        case "traceability":
            return traceabilityCommand(config, rest);
        case "manifest":
            return manifestCommand(config, rest);
        case "results":
            return resultsCommand(config, rest);
        case "utr-lint":
            return utrLintCommand(config, rest);
        case "code-lint":
            return codeLintCommand(config, rest);
        default:
            return 2;
    }
}

function fixStandaloneDir(config: ProjectConfig): string | null {
    const source = config.modelSource as { directory?: unknown } | undefined;
    if (source !== undefined) {
        return typeof source.directory === "string" && source.directory.trim() ? source.directory : null;
    }
    return config.paths.modelDir ?? null;
}

function runParse(config: ProjectConfig, argv: readonly string[]): number {
    const options = parseCliOptions(argv);
    if (optionFlag(options, "fix-standalone")) {
        const directory = fixStandaloneDir(config);
        if (!directory) {
            console.log("Standalone fix skipped: modelSource has no text model directory.");
        } else {
            const before = loadModel(config);
            const known = new Set(before.problems);
            let rejected = false;
            const changed = fixStandaloneTargets(directory, {
                validate: () => {
                    const after = loadModel(config);
                    const ok = after.problems.every((problem) => known.has(problem));
                    if (!ok) rejected = true;
                    return ok;
                },
            });
            if (rejected) console.log("Standalone fix skipped: it would make the model invalid.");
            else if (changed.length) console.log(`Fixed standalone: false for ${changed.length} case(s): ${changed.join(", ")}`);
            else console.log("No standalone fixes needed.");
        }
    }
    const loaded = loadModel(config);
    console.log(formatSummary(loaded.model, loaded.problems, loaded.coverage));
    if (loaded.problems.length) {
        console.error(`Parse problems: ${loaded.problems.length}. Fix the model and run \`atf parse\` again.`);
        return 1;
    }
    if (options.get("no-write") === true) {
        console.log("Model not written (--no-write).");
        return 0;
    }
    writeModelJson(loaded.model, config.paths.modelJson as string);
    console.log(`Model written: ${config.paths.modelJson}`);
    return 0;
}

function runGenerate(config: ProjectConfig, _argv: readonly string[]): number {
    const loaded = loadModel(config);
    if (loaded.problems.length) {
        for (const problem of loaded.problems) console.error(`  - ${problem}`);
        console.error("Model has problems; generation stopped.");
        return 1;
    }
    const written = writeGeneratedFiles(loaded.model, config);
    if (!written.length) {
        console.log("Nothing to generate: specs and Page Objects are up to date.");
        return 0;
    }
    console.log(`Generated files: ${written.length}`);
    for (const file of written) console.log(`  ${file}`);
    return 0;
}

function runVerify(config: ProjectConfig): number {
    const loaded = loadModel(config);
    const drift = verifyGeneratedFiles(loaded.model, config);
    if (loaded.problems.length) {
        for (const problem of loaded.problems) console.error(`  model: ${problem}`);
    }
    if (drift.length) {
        for (const problem of drift) console.error(`  ${problem}`);
        console.error(`Drift: ${drift.length} problems. Run \`atf generate\` or update the model.`);
        return 1;
    }
    console.log("Generated specs and Page Objects match the model.");
    return loaded.problems.length ? 1 : 0;
}

function runDiff(config: ProjectConfig, argv: readonly string[]): number {
    const options = parseCliOptions(argv);
    const loaded = loadModel(config);
    const before = readModelJson(config.paths.modelJson as string);
    if (options.get("text") === true) {
        console.log(modelText(loaded.model));
    } else {
        console.log(formatDiff(diffModels(before, loaded.model)));
    }
    return loaded.problems.length ? 1 : 0;
}

function runCheck(config: ProjectConfig, argv: readonly string[]): number {
    const options = parseCliOptions(argv);
    const result = runCoreCheck(config, { verifyCode: options.get("no-verify") !== true });
    const s = result.summary;
    const summary =
        `Check: active UI ${s.uiActive}, fully automated ${s.automatedFull}, ` +
        `weak checks ${s.weakChecks}, overloaded cases ${s.overloadedCases}, ` +
        `obligations ${s.obligationsCovered}/${s.obligationsTotal}, ` +
        `redundant cases ${s.optimal.redundant.length}, gaps ${s.optimal.gaps.length}.`;
    if (options.get("json") === true) {
        console.error(summary);
        console.log(JSON.stringify(result, null, 2));
    } else {
        console.log(summary);
        for (const warning of result.warnings) console.warn(`  warning: ${warning}`);
        for (const problem of result.problems) console.error(`  problem: ${problem}`);
    }
    return result.ok ? 0 : 1;
}

main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(2);
    });