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
    data?: string | null;
    reqs?: string[];
}

export interface ModelStep {
    text: string;
    id?: string | null;
    data?: string | null;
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
    sheet: string;
    epic?: string | null;
    feature?: string | null;
    epics: string[];
    features: string[];
    roles: string[];
    tags: string[];
    path: string[];
    states?: ModelState[];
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
    path?: string[];
}

export interface ModelNode {
    id: string;
    title: string;
    url: string;
    menu: string;
    menuSource?: boolean | null;
    start?: boolean;
    afterAuth?: boolean;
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
}

export interface ModelExecution {
    id: string;
    name: string;
    table: string;
    sourceCase: string;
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
    startUrl?: string;
    file?: string;
    nodes: ModelNode[];
    edges: ModelEdge[];
    routes?: Record<string, string[]>;
    edgeSteps?: Array<{ text: string; id: string; data?: string | null }>;
}

export interface TestModel {
    format: "states" | "text" | "legacy" | "graph";
    tables: ModelTable[];
    tc: ModelCase[];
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
    /// Fixtures every generated test receives (default: `["page"]`).
    baseFixtures?: string[];
    /// Module prefix of the generated Page Objects (default: `pagesDir` relative to `specsDir`).
    pagesImport?: string;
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
    runtime: ProjectRuntime;
    modelSource: ModelSource;
    app: AppCodeAdapter;
    utr?: UtrObligationConfig;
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