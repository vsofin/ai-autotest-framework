// Public API of the AI Test Framework.
//
// The core is project-agnostic: a project supplies paths, roles, runtime
// fixtures, and source adapters through `defineConfig` in `atf.config.mjs`.

export * from "./types.js";
export * from "./config.js";
export * from "./text.js";
export * from "./keys.js";
export * from "./data.js";
export * from "./requirements.js";
export * from "./text-model.js";
export * from "./graph.js";
export * from "./codegen.js";
export * from "./page-ast.js";
export * from "./ts-app.js";
export * from "./model-view.js";
export * from "./utr-obligations.js";
export * from "./utr-lint.js";

export { analyzePageObject as analyzePage } from "./page-ast.js";

export {
    describeRequirement as describeCoverage,
    readModelJson,
    implementedKeys,
    readPages,
    isAutomated,
    analyze as analyzeCoverage,
    formatTable as formatCoverageTable,
    nextRequirement,
    collect as collectCoverage,
    coverageCommand,
    type PageKeys,
    type CoverageRow,
    type CoverageReport,
    type CollectedCoverage,
} from "./coverage.js";

export {
    analyzeCompleteness,
    buildCompletenessManifest,
    collectCompleteness,
    completenessCommand,
    extractObligations,
    formatMarkdownReport,
    formatSummary as formatCompletenessSummary,
    readKnownIssues,
    renderCompletenessManifest,
    testIdGateProblems,
    type CompletenessReport,
    type KnownIssues,
    type RequirementCompleteness,
    type StubCase,
    type UnitReqRef,
} from "./completeness.js";

export {
    OPTIMAL_VERSION,
    analyzeOptimal,
    caseElements,
    describeRequirement as describeOptimal,
    formatOptimal,
    formatOptimalReport,
    optimalCommand,
} from "./optimal.js";

export {
    buildTraceability,
    collectTraceability,
    readRunResults,
    render as renderTraceability,
    traceabilityCommand,
} from "./traceability.js";

export * from "./manifest.js";
export * from "./results.js";
export * from "./runner.js";
export { analyzeCode, codeLintCommand, formatFindings, type CodeLintFinding } from "./code-lint.js";
export * from "./fixes.js";

export { NestedTable, clickJs, compactText, normText, pickOption } from "./nested.js";
