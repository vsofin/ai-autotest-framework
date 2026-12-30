// Canonical types of the portable auto-test core.
//
// This module knows nothing about a specific project: any model (the textual
// DSL `*.model.md`, Xmind, and others) reduces to the single IR `TestModel`, and
// all project-specific details live in `ProjectConfig` (`atf.config.mjs`).

export interface RequirementRecord {
    code: string;
    epic: string;
    feature: string;
    epicName?: string;
    featureName?: string;
    text: string;
    role: string;
    screen: string;
    kind: string;
    visibility?: string;
    file: string;
    section?: string;
    line?: number;
}

export interface EpicCatalogEntry {
    code: string;
    name: string;
    features: Map<string, string>;
}

export interface EpicCatalog {
    epics: Map<string, EpicCatalogEntry>;
}

export interface RequirementDocument {
    file: string;
    title: string;
    markdown: string;
    epic: string | null;
    features: string[];
    requirements: RequirementRecord[];
}

export interface ModelExpectation {
    text: string;
    id?: string | null;
    data?: unknown;
    reqs?: string[];
}

export interface ModelStep {
    text: string;
    id?: string | null;
    data?: unknown;
    /// State key that receives the action return value (`save: <key>`).
    save?: string | null;
    expects: ModelExpectation[];
}

export interface ModelState {
    title: string;
    url: string;
    image?: string | null;
}

export interface ModelLink {
    node: string;
    cases: string[];
}

export interface ModelTable {
    id: string;
    title: string;
    node?: string | null;
    kind?: "positive" | "negative" | null;
    /// Resolved id of the state graph that owns the table (`table.graph = graph.id`).
    graph?: string | null;
    /// Explicit `graph:` field declared in the table file; kept separate from
    /// the resolved `graph` so formatting does not write computed values.
    graphDeclared?: string | null;
    /// Reuse the Page Object module of another table (shared page object).
    pageObject?: string | null;
    /// Whether cases of this table get standalone executions (default: true).
    standalone?: boolean | null;
    /// Node reached by graph route steps before the table steps run. Defaults
    /// to `node`; a static predecessor lets table steps open a dynamic target.
    route?: string | null;
    sheet: string;
    epic?: string | null;
    feature?: string | null;
    epics: string[];
    features: string[];
    roles: string[];
    tags: string[];
    path: string[];
    states?: ModelState[];
    /// Additional screens touched by a multi-page flow table (completeness and reverse route coverage).
    screens?: string[];
    /// Extra Playwright fixtures for every case of the table.
    fixtures?: string[];
    /// Extra Playwright tags for every case of the table.
    markers?: string[];
}

export interface ModelCase {
    id: string;
    num: number;
    table: string;
    title: string;
    sheet: string;
    epic?: string | null;
    feature?: string | null;
    reqs: string[];
    epics: string[];
    features: string[];
    stories: string[];
    roles: string[];
    tags: string[];
    steps: ModelStep[];
    links?: ModelLink[];
    /// Per-case override of the graph route target (defaults to `table.route`).
    route?: string | null;
    path?: string[];
    /// Per-case screen chain override (`path:` after the case header).
    states?: ModelState[];
    /// Per-case standalone execution override (`standalone: false`).
    standalone?: boolean | null;
    /// Additional screens of this case (flow tables).
    screens?: string[];
    /// Extra Playwright fixtures for this case only.
    fixtures?: string[];
    /// Extra Playwright tags for this case only.
    markers?: string[];
}

export interface ModelNode {
    id: string;
    title: string;
    url: string;
    menu: string;
    /// Optional selector to wait for after navigating to this node.
    ready?: string;
    menuSource?: boolean | null;
    start?: boolean;
    afterAuth?: boolean;
    /// Allows a node to have only positive or only negative decision tables.
    allowSingleKind?: boolean;
    /// Allows decision tables on the graph start node (for example a landing page).
    allowStartTables?: boolean;
    line?: number;
}

export interface ModelEdge {
    id: string;
    source: string;
    target: string;
    steps: ModelStep[];
    auto?: boolean;
    order?: number;
    line?: number;
}

export interface ModelSegment {
    node: string;
    caseId: string;
    routeSteps: ModelStep[];
    /// Nodes traversed by `routeSteps`, including the source node and `node`.
    routeNodes?: string[];
}

export interface ModelExecution {
    id: string;
    name: string;
    table: string;
    sourceCase: string;
    /// Role the execution runs as: a multi-role case gets one execution per role.
    role?: string | null;
    caseIds: string[];
    segments: ModelSegment[];
    title: string;
    reqs: string[];
    epics: string[];
    features: string[];
    roles: string[];
    tags: string[];
    links: number;
    path: string[];
    states: ModelState[];
}

export interface ModelGraph {
    id: string;
    start: string;
    afterAuth: string;
    /// Roles served by this graph; empty for a common graph.
    roles?: string[];
    startUrl?: string;
    file?: string;
    nodes: ModelNode[];
    edges: ModelEdge[];
    routes?: Record<string, string[]>;
    edgeSteps?: Array<{ text: string; id: string; data?: unknown }>;
}

export interface GraphMenuStepPolicy {
    /// Template of the synthesized menu step text; `{label}` is the node menu label.
    text: string;
    /// Template of the synthesized menu action key; `{node}` is the target node id.
    id: string;
}

/// Graph assembly policy: menu step language, kind pairs, start tables, chain limit.
export interface GraphPolicy {
    menuStep?: GraphMenuStepPolicy;
    /// Require a positive and a negative table on every node with tables (default: true).
    requireKindPairs?: boolean;
    /// Allow tables on the start node without the per-node `allow-start-tables` flag.
    allowStartTables?: boolean;
    /// Maximum number of scenario links in one chain (default: 2).
    maxLinks?: number;
}

/// Options a model source receives from the project configuration.
export interface ModelOptions {
    graph?: GraphPolicy;
}

export interface TestModel {
    format: "states" | "text" | "legacy" | "graph";
    tables: ModelTable[];
    tc: ModelCase[];
    /// All state graphs of the model (role graphs or a single common graph).
    graphs?: ModelGraph[];
    /// Kept for backward compatibility when the model has exactly one graph.
    graph?: ModelGraph;
    executions?: ModelExecution[];
}

export interface CodeReqRef {
    file: string;
    line: number;
    fnName: string | null;
}

export interface RoleConfig {
    /// Role sheet/section name (e.g. "Guest", "User").
    sheet: string;
    /// Value of the "Role" column in the requirements table (lowercased).
    reqRole: string;
    /// Playwright fixture name (e.g. `guest`, `user`, `admin`).
    fixture: string;
    /// Optional Xmind marker (only needed when Xmind is used).
    marker?: string;
}

export interface AppCodeAdapter {
    /// Extract UI routes from the application code.
    extractRoutes: () => string[];
    /// Map of normalized route -> source page file (used for agent hints).
    extractRouteFiles?: () => Map<string, string>;
    /// Extract every `data-testid` from UI sources (`id -> files`).
    extractTestIds: () => Map<string, string[]>;
    /// Scan unit/integration tests for requirement references (`// req:` / `@req`).
    scanUnitRequirementRefs?: () => Map<string, CodeReqRef[]>;
    /// Globs/prefixes of application sources whose change requires a full e2e run.
    sourcePrefixes?: string[];
}

export interface UtrObligationConfig {
    /// Extra patterns appended to the built-in English defaults.
    extraNegativePatterns?: RegExp[];
    extraBoundaryPatterns?: RegExp[];
    /// Full replacement sets, for requirement texts written in another language.
    negativePatterns?: RegExp[];
    boundaryPatterns?: RegExp[];
    /// Patterns whose matched text is ignored before obligation extraction
    /// (for example project-specific UI labels).
    ignorePatterns?: RegExp[];
    /// Built-in obligation pattern set: English (default), Russian, or auto
    /// (follow `lint.ruleset`).
    obligationRuleset?: "en" | "ru" | "ru-utr" | "auto";
    /// Require alternatives to be proved by distinct step/expectation parts.
    strictBranchCoverage?: boolean;
    /// Branch detection patterns.
    branchContextPattern?: RegExp;
    conditionalBranchPattern?: RegExp;
    orPattern?: RegExp;
    quotedPattern?: RegExp;
    /// Coverage signal patterns: how a test case proves an obligation.
    negativeSignalPattern?: RegExp;
    boundaryExplicitSignalPattern?: RegExp;
    boundaryGenericSignalPattern?: RegExp;
    /// Number words recognized in boundary cues (e.g. one, two ... ten).
    wordNumbers?: Record<string, number>;
}

export interface UtrLintRuleConfig {
    id: string;
    severity: "error" | "warning";
    /// Regular expression source tested against every sentence.
    pattern: string;
    flags?: string;
    message?: string;
}

/// Rules of `atf utr-lint`: a built-in rule set plus optional regex rules.
export interface UtrLintConfig {
    /// Built-in rule set: `ste100` (English, default) or `ru-utr` (Russian).
    ruleset?: "ste100" | "ru-utr";
    /// Sentence length limit in words (default: 20 strict, 25 normal).
    maxWords?: number;
    /// Words treated as approved terms by the hedge rule.
    allowedWords?: string[];
    /// Extra regex rules appended to the selected rule set.
    rules?: UtrLintRuleConfig[];
}

export interface UtrConfig extends UtrObligationConfig {
    /// Rules of `atf utr-lint`.
    lint?: UtrLintConfig;
}

export interface ModelSourceResult {
    model: TestModel;
    problems: string[];
}

export interface ModelSource {
    readonly kind: "text" | "xmind";
    load: (ctx: {
        requirements: Map<string, RequirementRecord>;
        catalog: EpicCatalog;
        deferred: Set<string>;
        /// Extra `Data.<name>()` generators declared by `dataGenerators`.
        generators?: ReadonlySet<string>;
        /// Project options derived from `ProjectConfig` (graph policy).
        options?: ModelOptions;
    }) => ModelSourceResult;
}

/// Project paths. Only the ones known to the consumer are required; the rest
/// are derived from `e2eDir` by `resolvePaths` (`config.ts`).
export interface ProjectPaths {
    root: string;
    e2eDir: string;
    requirementsDir: string;
    requirementsIndex: string;
    specsDir: string;
    pagesDir: string;
    testIdScanDirs: string[];
    /// Reusable Page Object helper directories (scanned for @assertion helpers
    /// and by code-lint).
    pageHelperDirs?: string[];
    /// Directory of `*.model.md` files (default `<e2eDir>/model/tables`).
    modelDir?: string;
    /// Compiled model (default `<e2eDir>/model/model.json`).
    modelJson?: string;
    baseline?: string;
    testidAllowlist?: string;
    knownIssues?: string;
    retired?: string;
    deferred?: string;
    /// Allure results (`*-result.json`), default `<e2eDir>/allure-results`.
    allureDir?: string;
    manifestJson?: string;
    completenessJson?: string;
    completenessReport?: string;
    optimalJson?: string;
    optimalReport?: string;
    traceabilityJson?: string;
    resultsJson?: string;
}

export interface ProjectRuntime {
    fixturesImport: string;
    openImport: { from: string; fn: string };
    /// Module of `runCase` / `NotImplemented` (default: the package runtime entry).
    stepImport?: string;
    /// Module of `Data` (default: the package runtime entry).
    dataImport?: string;
    /// Module of `definePage` (default: the package runtime entry).
    pageImport?: string;
    /// Module of the graph navigation helpers (default: the package runtime entry).
    graphImport?: string;
    /// Fixtures every generated test receives (default: `["page"]`).
    baseFixtures?: string[];
    /// Extra Playwright fixtures per model table id.
    tableFixtures?: Record<string, string[]>;
    /// Extra Playwright tags per model table id.
    tableMarkers?: Record<string, string[]>;
    /// Module prefix of the generated Page Objects (default: `pagesDir` relative to `specsDir`).
    pagesImport?: string;
    /// Fixture that provides the booted DUT build string (ctx.build).
    buildFixture?: string;
    /// Fixture that provides the authenticated project API client (ctx.api).
    apiFixture?: string;
    /// Project assertion providers injected into ctx.softAssert / ctx.knownBug.
    assertions?: {
        softAssert?: { from: string; fn: string };
        knownBug?: { from: string; fn: string };
    };
    /// Auto-generate graph navigation actions/checks from node url/menu metadata.
    graphNavigation?:
        | false
        | {
              menuWaitMs?: number;
              collapseButton?: string;
              urlAliases?: Record<string, string | string[]>;
              readySelectors?: Record<string, string>;
              readyTimeout?: number;
          };
}

export interface ProjectConfig {
    projectName: string;
    /// Target test stack. TypeScript projects use the Node CLI (`atf`);
    /// Python projects use the Python package (`pip install ai-autotest-framework`).
    language?: "typescript" | "python";
    paths: ProjectPaths;
    roles: RoleConfig[];
    /// Role conventions of the requirement documents: the keyword that means
    /// 'all roles', and roles that have no UI sheet.
    roleRules?: {
        allKeyword?: string;
        nonUiRoles?: string[];
    };
    /// Graph assembly policy: menu step templates, kind pairs, start tables, chain limit.
    graph?: GraphPolicy;
    runtime: ProjectRuntime;
    modelSource: ModelSource;
    app: AppCodeAdapter;
    utr?: UtrConfig;
    /// Static code lint options for `atf code-lint`.
    lint?: { code?: { allow?: string[] } };
    /// Additional `Data.<name>(...)` generator names (beyond the built-ins).
    dataGenerators?: readonly string[];
    llm?: {
        apiKeyEnv?: string;
        baseUrlEnv?: string;
        modelEnv?: string;
        defaultBaseUrl?: string;
        defaultModel?: string;
    };
}

/// `ProjectPaths` with all derived values.
export type ResolvedPaths = Required<Omit<ProjectPaths, "baseline" | "modelDir" | "modelJson">> & {
    modelDir: string;
    modelJson: string;
    baseline: string;
};
