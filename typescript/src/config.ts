// Loading and normalization of the project configuration (`atf.config.mjs`).
//
// One configuration file holds all project specifics: paths, roles, runtime
// fixtures, the application source adapter, and domain-specific UTR patterns.
// The core (`typescript/src/*.ts`) knows nothing about a particular project.
//
// Supported: `atf.config.mjs`, `atf.config.js`, and `atf.config.ts`
// (the last one needs Node with type stripping, i.e. 22.18+, or `tsx`).

import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { RUNTIME_DEFAULTS } from "./codegen.js";
import type { ProjectConfig, ProjectPaths, ResolvedPaths } from "./types.js";

export const CONFIG_NAMES = ["atf.config.mjs", "atf.config.js", "atf.config.ts"] as const;

/// Typed identity helper: the editor checks the configuration, while the
/// runtime receives a plain object.
export function defineConfig(config: ProjectConfig): ProjectConfig {
    return config;
}

/// Fill in default artifact paths relative to `e2eDir`.
export function resolvePaths(paths: ProjectPaths): ResolvedPaths {
    const model = join(paths.e2eDir, "model");
    return {
        ...paths,
        modelDir: paths.modelDir ?? join(model, "tables"),
        modelJson: paths.modelJson ?? join(model, "model.json"),
        baseline: paths.baseline ?? join(model, "quality.baseline.json"),
        testidAllowlist: paths.testidAllowlist ?? join(model, "testid-allowlist.json"),
        knownIssues: paths.knownIssues ?? join(model, "known-issues.json"),
        retired: paths.retired ?? join(model, "retired.json"),
        deferred: paths.deferred ?? join(model, "deferred.json"),
        allureDir: paths.allureDir ?? join(paths.e2eDir, "allure-results"),
        manifestJson: paths.manifestJson ?? join(model, "requirements.json"),
        completenessJson: paths.completenessJson ?? join(model, "completeness.json"),
        completenessReport: paths.completenessReport ?? join(model, "completeness.report.md"),
        optimalJson: paths.optimalJson ?? join(model, "optimal.json"),
        optimalReport: paths.optimalReport ?? join(model, "optimal.report.md"),
        traceabilityJson: paths.traceabilityJson ?? join(model, "traceability.json"),
        resultsJson: paths.resultsJson ?? join(model, "results.json"),
    };
}

/// Relative paths in the configuration are resolved from the configuration's
/// own directory.
function absolutize(paths: ProjectPaths, base: string): ProjectPaths {
    const abs = (value: string | undefined) =>
        value === undefined || isAbsolute(value) ? value : resolve(base, value);
    const result: ProjectPaths = {
        ...paths,
        root: abs(paths.root) as string,
        e2eDir: abs(paths.e2eDir) as string,
        requirementsDir: abs(paths.requirementsDir) as string,
        requirementsIndex: abs(paths.requirementsIndex) as string,
        specsDir: abs(paths.specsDir) as string,
        pagesDir: abs(paths.pagesDir) as string,
        testIdScanDirs: paths.testIdScanDirs.map((dir) => resolve(base, dir)),
    };
    for (const key of [
        "modelDir",
        "modelJson",
        "baseline",
        "testidAllowlist",
        "knownIssues",
        "retired",
        "deferred",
        "allureDir",
        "manifestJson",
        "completenessJson",
        "completenessReport",
        "optimalJson",
        "optimalReport",
        "traceabilityJson",
        "resultsJson",
    ] as const) {
        if (paths[key] !== undefined) result[key] = abs(paths[key]);
    }
    return result;
}

/// Find the configuration file: explicit `--config`, otherwise the standard
/// names in `cwd`.
export function findConfigFile(file?: string, cwd = process.cwd()): string | null {
    if (file) {
        const full = resolve(cwd, file);
        return existsSync(full) ? full : null;
    }
    for (const name of CONFIG_NAMES) {
        const candidate = join(cwd, name);
        if (existsSync(candidate)) return candidate;
    }
    return null;
}

/// Load the project configuration from a file (an ESM module with `default` or `config`).
export async function loadConfig(file?: string, cwd = process.cwd()): Promise<ProjectConfig> {
    const full = findConfigFile(file, cwd);
    if (!full) {
        const hint = file
            ? `file not found: ${resolve(cwd, file)}`
            : `none of ${CONFIG_NAMES.join(", ")} exists in ${cwd}`;
        throw new Error(`Project configuration not found: ${hint}. Create atf.config.mjs.`);
    }
    let loaded: Record<string, unknown>;
    try {
        loaded = (await import(pathToFileURL(full).href)) as Record<string, unknown>;
    } catch (error) {
        const message = (error as Error).message;
        const extra = full.endsWith(".ts")
            ? " A TypeScript configuration needs Node 22.18+ (type stripping) or running through tsx."
            : "";
        throw new Error(`Failed to load ${full}: ${message}.${extra}`);
    }
    const candidate = (loaded.default ?? loaded.config) as ProjectConfig | undefined;
    if (!candidate || typeof candidate !== "object") {
        throw new Error(`Configuration ${full} does not export a default object (export default defineConfig({...})).`);
    }
    // Runtime defaults mirror the Python package: a project only has to
    // declare `fixturesImport` and `openImport`.
    const runtime = { ...(candidate.runtime ?? {}) } as ProjectConfig["runtime"];
    runtime.stepImport ??= RUNTIME_DEFAULTS.stepImport;
    runtime.dataImport ??= RUNTIME_DEFAULTS.dataImport;
    runtime.pageImport ??= RUNTIME_DEFAULTS.pageImport;
    runtime.baseFixtures ??= [...RUNTIME_DEFAULTS.baseFixtures];
    candidate.runtime = runtime;

    validateConfig(candidate, full);
    if (candidate.language === "python") {
        throw new Error(
            `Configuration ${full} targets Python. Use the Python package instead: ` +
                "pip install git+https://github.com/vsofin/ai-autotest-framework && atf <command>.",
        );
    }
    // A relative model directory is resolved against the configuration file,
    // not against the working directory.
    const modelSource = candidate.modelSource as ProjectConfig["modelSource"] & { directory?: string };
    if (typeof modelSource.directory === "string" && !isAbsolute(modelSource.directory)) {
        modelSource.directory = resolve(dirname(full), modelSource.directory);
    }

    // Fill in the default artifact paths, then make every path absolute
    // relative to the configuration file.
    return { ...candidate, paths: resolvePaths(absolutize(candidate.paths, dirname(full))) };
}

/// Minimal shape validation: clear errors are better than a crash deep inside.
export function validateConfig(config: ProjectConfig, source = "atf.config"): void {
    const where = (field: string) => `${source}: field "${field}"`;
    if (typeof config.projectName !== "string" || !config.projectName.trim()) {
        throw new Error(`${where("projectName")} must be a non-empty string`);
    }
    if (config.language !== undefined && config.language !== "typescript" && config.language !== "python") {
        throw new Error(`${where("language")} must be "typescript" or "python"`);
    }
    for (const key of [
        "root",
        "e2eDir",
        "requirementsDir",
        "requirementsIndex",
        "specsDir",
        "pagesDir",
    ] as const) {
        if (typeof config.paths?.[key] !== "string" || !config.paths[key]) {
            throw new Error(`${where(`paths.${key}`)} must be a non-empty string`);
        }
    }
    if (
        !Array.isArray(config.paths.testIdScanDirs) ||
        config.paths.testIdScanDirs.some((dir) => typeof dir !== "string")
    ) {
        throw new Error(`${where("paths.testIdScanDirs")} must be an array of directories`);
    }
    if (!Array.isArray(config.roles) || !config.roles.length) {
        throw new Error(`${where("roles")} must be a non-empty array`);
    }
    const runtime = config.runtime;
    if (!runtime || typeof runtime !== "object") {
        throw new Error(`${where("runtime")} must be an object`);
    }
    if (typeof runtime.fixturesImport !== "string" || !runtime.fixturesImport) {
        throw new Error(`${where("runtime.fixturesImport")} must be a non-empty string`);
    }
    const open = runtime.openImport;
    if (!open || typeof open.from !== "string" || !open.from || typeof open.fn !== "string" || !open.fn) {
        throw new Error(`${where("runtime.openImport")} must provide non-empty { from, fn }`);
    }
    for (const key of ["stepImport", "dataImport", "pageImport"] as const) {
        if (typeof runtime[key] !== "string" || !runtime[key]) {
            throw new Error(`${where(`runtime.${key}`)} must be a non-empty string`);
        }
    }
    if (!Array.isArray(runtime.baseFixtures) || runtime.baseFixtures.some((f) => typeof f !== "string")) {
        throw new Error(`${where("runtime.baseFixtures")} must be an array of fixture names`);
    }
    if (!config.modelSource || typeof config.modelSource.load !== "function") {
        throw new Error(`${where("modelSource")} must provide load()`);
    }
    if (!config.app || typeof config.app.extractRoutes !== "function") {
        throw new Error(`${where("app.extractRoutes")} is required`);
    }
    if (typeof config.app.extractTestIds !== "function") {
        throw new Error(`${where("app.extractTestIds")} is required`);
    }
}