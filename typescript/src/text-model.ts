// Compact text format of the test model (`*.model.md`), optimized for LLM and git PR.
//
// 1 file = 1 table (screen/section). Requires no binary `.xmind`, `propose.ts`,
// `approval.json` or derived `<project>.json`: review happens directly via `git diff`.
//
// Grammar of the `*.model.md` file:
//   # table: <table.id>
//   title: <table title>                # optional
//   node: <graph node>                  # optional, attaches to a graph node
//   kind: positive | negative           # optional, decision table kind
//   route: <graph node>                  # optional, route target before table steps
//   graph: <graph.id>                   # optional, explicit graph for multi-role tables
//
// Case-level override:
//   ## tcN: <text> [REQ-...]
//   route: <graph node>                 # optional, overrides table route for this case
//   role: <role>[, <role2>]
//   tags: <tag1>, <tag2>                # optional
//   path: /cabinet -> /takt/:id         # or: Cabinet (/cabinet) -> Takt (/takt/:id)
//
//   ## tc1: <description> [REQ-A-01, REQ-A-02] @tag
//   - <step text> [#explicit-id] [| "literal" or Data.fn(...)]
//     save: <state key>                 # optional, stores the action return value
//     => <expectation text> [#explicit-id] [REQ-A-01] [| "literal" or Data.fn(...)]

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { GENERATORS } from "./data.js";
import { attachGraphModel, parseGraphFile } from "./graph.js";
import { isRedundantId, resolveKeys } from "./keys.js";
import { REQUIREMENT_CODE, epicOf } from "./requirements.js";
import { compareCodePoints } from "./text.js";
import type {
    EpicCatalog,
    ModelCase,
    ModelExpectation,
    ModelGraph,
    ModelLink,
    ModelOptions,
    ModelSource,
    ModelState,
    ModelStep,
    ModelTable,
    RequirementRecord,
    TestModel,
} from "./types.js";

const STEPS_MAX = 25;
const TABLE_ID_RE = /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9_-]+)*$/;
const DATA_CALL_RE = /^Data\.([A-Za-z][A-Za-z0-9_]*)\(\s*[^()]*\)$/;
const EXPLICIT_ID_RE = /\s+#([a-z][a-z0-9_-]*)$/;
const TRAILING_REQS_RE = /\s+\[([^\]]+)\]$/;

export function isDataCall(text: unknown): boolean {
    return typeof text === "string" && DATA_CALL_RE.test(text.trim());
}

function dataCallName(text: string): string | null {
    return DATA_CALL_RE.exec(text.trim())?.[1] ?? null;
}

function dataCallNames(value: unknown): string[] {
    if (typeof value === "string") {
        const name = dataCallName(value);
        return name ? [name] : [];
    }
    if (Array.isArray(value)) return value.flatMap((item) => dataCallNames(item));
    if (value && typeof value === "object") {
        return Object.values(value as Record<string, unknown>).flatMap((item) => dataCallNames(item));
    }
    return [];
}

/// True when a data token or any nested JSON string is a `Data.<gen>(...)` call.
export function containsDataCall(value: unknown): boolean {
    return dataCallNames(value).length > 0;
}

/// Parse the data value after ` | `: a JSON string, `Data.<gen>(...)` or a bare literal.
export function parseDataToken(
    raw: string,
    where: string,
    problems: string[],
    generators: ReadonlySet<string> = GENERATORS,
): unknown {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        // A token that starts with `{` or `[` is always a JSON object or array.
        try {
            const parsed: unknown = JSON.parse(trimmed);
            for (const name of dataCallNames(parsed)) {
                if (!generators.has(name)) problems.push(`${where}: unknown data generator Data.${name}`);
            }
            return parsed;
        } catch {
            problems.push(`${where}: invalid structured data ${trimmed}`);
            return trimmed;
        }
    }
    if (trimmed.startsWith('"')) {
        try {
            const parsed = JSON.parse(trimmed);
            if (typeof parsed === "string") return parsed;
        } catch {
            problems.push(`${where}: invalid data string ${trimmed}`);
            return trimmed;
        }
    }
    const call = dataCallName(trimmed);
    if (call) {
        if (!generators.has(call)) {
            problems.push(`${where}: unknown data generator Data.${call}`);
        }
        return trimmed;
    }
    return trimmed;
}

/// Format a data value: a `Data.*(...)` call without quotes, a literal in JSON quotes.
function formatDataToken(data: unknown): string {
    if (typeof data === "string") return isDataCall(data) ? data.trim() : JSON.stringify(data);
    return JSON.stringify(data);
}

/// Split the trailing ` | <data>` off a step/expectation line.
export function splitDataSuffix(line: string): { head: string; rawData: string | null } {
    const idx = line.lastIndexOf(" | ");
    if (idx < 0) return { head: line.trim(), rawData: null };
    return { head: line.slice(0, idx).trim(), rawData: line.slice(idx + 3).trim() };
}

/// Split the optional trailing `[REQ-1, REQ-2]`, only if all items are requirement codes.
function splitTrailingReqs(text: string): { head: string; reqs: string[] } {
    const match = TRAILING_REQS_RE.exec(text);
    if (!match) return { head: text, reqs: [] };
    const tokens = match[1]
        .split(/[\s,]+/)
        .map((t) => t.trim())
        .filter(Boolean);
    if (!tokens.length || !tokens.every((t) => REQUIREMENT_CODE.test(t))) {
        return { head: text, reqs: [] };
    }
    return { head: text.slice(0, match.index).trim(), reqs: tokens };
}

/// Split the optional trailing `#explicit-id`.
export function splitExplicitId(text: string): { head: string; id: string | null } {
    const match = EXPLICIT_ID_RE.exec(text);
    if (!match) return { head: text, id: null };
    return { head: text.slice(0, match.index).trim(), id: match[1] };
}

/// Parse the `path: A (/a) -> B (/b)` or `path: /a -> /b` line.
function parseStatesLine(raw: string): ModelState[] {
    if (!raw.trim()) return [];
    return raw
        .split(/\s*->\s*/)
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
            const withTitle = /^(.*?)\s*\(([^()]+)\)$/.exec(part);
            if (withTitle) {
                return { title: withTitle[1].trim() || withTitle[2].trim(), url: withTitle[2].trim() };
            }
            return { title: part, url: part };
        });
}

export interface ParsedTextTable {
    table: ModelTable | null;
    cases: ModelCase[];
    problems: string[];
}

/// Parse one `*.model.md` file into a table and the list of cases of the canonical IR.
export function parseTextModelFile(
    source: string,
    fileLabel: string,
    {
        requirements,
        catalog,
        generators = GENERATORS,
    }: {
        requirements?: Map<string, RequirementRecord>;
        catalog?: EpicCatalog;
        generators?: ReadonlySet<string>;
    } = {},
): ParsedTextTable {
    const problems: string[] = [];
    const lines = source.replace(/\r\n?/g, "\n").split("\n");

    let tableId = "";
    let tableTitle = "";
    let nodeId = "";
    let tableKind = "";
    let tableRoute = "";
    let tableGraph = "";
    let tablePageObject = "";
    let tableStandalone: boolean | null = null;
    let roles: string[] = [];
    let tableTags: string[] = [];
    let tableScreens: string[] = [];
    let tableFixtures: string[] = [];
    let tableMarkers: string[] = [];
    let states: ModelState[] = [];
    let sheetName = "";

    interface RawCase {
        num: number;
        title: string;
        reqs: string[];
        tags: string[];
        line: number;
        route: string | null;
        roles: string[] | null;
        pathStates: ModelState[] | null;
        standalone: boolean | null;
        screens: string[] | null;
        fixtures: string[] | null;
        markers: string[] | null;
        links: ModelLink[];
        steps: Array<{
            text: string;
            override: string | null;
            data: unknown;
            line: number;
            expects: Array<{
                text: string;
                override: string | null;
                data: unknown;
                reqs: string[];
                line: number;
            }>;
        }>;
    }

    const rawCases: RawCase[] = [];
    let currentCase: RawCase | null = null;
    let currentStep: RawCase["steps"][number] | null = null;

    for (let i = 0; i < lines.length; i += 1) {
        const lineNum = i + 1;
        const where = `${fileLabel}:${lineNum}`;
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("<!--")) continue;

        if (trimmed.startsWith("# ")) {
            const match = /^#\s+table:\s*(.+)$/.exec(trimmed);
            if (!match) {
                problems.push(`${where}: expected header "# table: <id>"`);
                continue;
            }
            tableId = match[1].trim();
            if (!TABLE_ID_RE.test(tableId)) {
                problems.push(`${where}: invalid table id "${tableId}"`);
            }
            continue;
        }

        if (trimmed.startsWith("## ")) {
            const match = /^##\s+tc(\d+)(?::\s*(.*))?$/.exec(trimmed);
            if (!match) {
                problems.push(`${where}: expected case header "## tcN: <description> [REQ-...]"`);
                currentCase = null;
                currentStep = null;
                continue;
            }
            const num = Number(match[1]);
            let rest = (match[2] ?? "").trim();

            // Cut trailing `@tag` tags.
            const tags: string[] = [];
            while (/\s+@([a-z0-9_-]+)$/i.test(rest) || /^@([a-z0-9_-]+)$/i.test(rest)) {
                const tagMatch = /(?:^|\s+)@([a-z0-9_-]+)$/i.exec(rest)!;
                tags.unshift(tagMatch[1].toLowerCase());
                rest = rest.slice(0, tagMatch.index).trim();
            }

            const { head: title, reqs } = splitTrailingReqs(rest);
            if (!reqs.length) {
                problems.push(`${where}: case tc${num} has no requirement codes in [CODE, ...]`);
            }
            currentCase = {
                num,
                title,
                reqs,
                tags: [...new Set([...tableTags, ...tags])],
                line: lineNum,
                route: null,
                roles: null,
                pathStates: null,
                standalone: null,
                screens: null,
                fixtures: null,
                markers: null,
                links: [],
                steps: [],
            };
            rawCases.push(currentCase);
            currentStep = null;
            continue;
        }

        // Table metadata before the first case.
        if (!currentCase) {
            const meta = /^([a-z][a-z0-9_-]*):\s*(.*)$/i.exec(trimmed);
            if (meta) {
                const key = meta[1].toLowerCase();
                const val = meta[2].trim();
                if (key === "title") tableTitle = val;
                else if (key === "sheet") sheetName = val;
                else if (key === "node") {
                    nodeId = ["none", "null", "-", "false"].includes(val.trim().toLowerCase()) ? "" : val.trim();
                }
                else if (key === "kind" || key === "table-kind" || key === "table_kind") {
                    const kindValue = val.trim().toLowerCase();
                    tableKind = kindValue === "none" ? "" : kindValue;
                }
                else if (key === "screens" || key === "fixtures" || key === "markers") {
                    const parsed = [...new Set(val.split(",").map((item) => item.trim()).filter(Boolean))];
                    if (!parsed.length) problems.push(`${where}: table ${key} is empty`);
                    else if (key === "screens") tableScreens = parsed;
                    else if (key === "fixtures") tableFixtures = parsed;
                    else tableMarkers = parsed;
                }
                else if (key === "route") tableRoute = val.trim();
                else if (key === "graph" || key === "graph-id" || key === "graph_id") tableGraph = val.trim();
                else if (key === "page-object" || key === "page_object" || key === "pageobject") {
                    tablePageObject = val.trim();
                } else if (key === "standalone" || key === "link-only" || key === "link_only") {
                    const lowered = val.trim().toLowerCase();
                    if (["true", "yes", "on", "1", "false", "no", "off", "0"].includes(lowered)) {
                        const truthy = ["true", "yes", "on", "1"].includes(lowered);
                        // `link-only: true` means "only as a chain segment", the inverse of `standalone`.
                        tableStandalone = key === "standalone" ? truthy : !truthy;
                    } else {
                        problems.push(`${where}: field "${key}" must be true or false`);
                    }
                }
                else if (key === "role" || key === "roles") {
                    roles = val
                        .split(",")
                        .map((r) => r.trim().toLowerCase())
                        .filter(Boolean);
                } else if (key === "tags") {
                    tableTags = val
                        .split(",")
                        .map((t) => t.trim().toLowerCase())
                        .filter(Boolean);
                } else if (key === "path") {
                    states = parseStatesLine(val);
                } else {
                    problems.push(`${where}: unknown table field "${key}"`);
                }
                continue;
            }
            problems.push(`${where}: unexpected line outside a case "${trimmed}"`);
            continue;
        }

        // Case-level route override: `route: <node>`.
        if (/^route:/i.test(trimmed)) {
            const match = /^route:\s*(.*)$/i.exec(trimmed);
            const value = (match?.[1] ?? "").trim();
            if (!value) problems.push(`${where}: case route is empty`);
            else currentCase.route = value;
            continue;
        }

        if (/^save:/i.test(trimmed)) {
            if (!currentStep) {
                problems.push(`${where}: save without a preceding step`);
                continue;
            }
            const key = trimmed.slice(trimmed.indexOf(":") + 1).trim();
            if (!key || /\s/.test(key)) problems.push(`${where}: save requires a non-empty state key`);
            else (currentStep as { save?: string }).save = key;
            continue;
        }

        // Case-level overrides: `role:`, `tags:`, `path:`.
        const caseMeta = /^(roles?|tags|path|standalone|link-only|link_only|screens|fixtures|markers):\s*(.*)$/i.exec(trimmed);
        if (caseMeta) {
            const key = caseMeta[1].toLowerCase();
            const value = caseMeta[2].trim();
            if (key === "role" || key === "roles") {
                const parsed = value
                    .split(",")
                    .map((r) => r.trim().toLowerCase())
                    .filter(Boolean);
                if (!parsed.length) problems.push(`${where}: case role is empty`);
                else currentCase.roles = [...new Set(parsed)];
            } else if (key === "standalone" || key === "link-only" || key === "link_only") {
                const lowered = value.toLowerCase();
                if (["true", "yes", "on", "1", "false", "no", "off", "0"].includes(lowered)) {
                    const truthy = ["true", "yes", "on", "1"].includes(lowered);
                    // `link-only: true` means "only as a chain segment", the inverse of `standalone`.
                    currentCase.standalone = key === "standalone" ? truthy : !truthy;
                } else {
                    problems.push(`${where}: case field "${key}" must be true or false`);
                }
            } else if (key === "tags") {
                const parsed = value
                    .split(",")
                    .map((t) => t.trim().toLowerCase())
                    .filter(Boolean);
                currentCase.tags = [...new Set([...currentCase.tags, ...parsed])];
            } else if (key === "screens" || key === "fixtures" || key === "markers") {
                const parsed = [...new Set(value.split(",").map((item) => item.trim()).filter(Boolean))];
                if (!parsed.length) problems.push(`${where}: case ${key} is empty`);
                else currentCase[key as "screens" | "fixtures" | "markers"] = parsed;
            } else {
                const parsed = parseStatesLine(value);
                if (!parsed.length) problems.push(`${where}: case path is empty`);
                else currentCase.pathStates = parsed;
            }
            continue;
        }

        // Scenario link: `-> link: <node> [| <case-id>, ...]`.
        if (trimmed.startsWith("->")) {
            if (!currentCase) {
                problems.push(`${where}: scenario link without a case`);
                continue;
            }
            const match = /^->\s*link:\s*(.+)$/.exec(trimmed);
            if (!match) {
                problems.push(`${where}: expected "-> link: <node> [| <case-id>, ...]"`);
                continue;
            }
            const rawLink = match[1].trim();
            const pipe = rawLink.indexOf("|");
            const targetNode = (pipe >= 0 ? rawLink.slice(0, pipe) : rawLink).trim();
            const casesPart = pipe >= 0 ? rawLink.slice(pipe + 1) : "";
            const targetCases = casesPart
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean);
            if (!targetNode) {
                problems.push(`${where}: link requires a target node`);
                continue;
            }
            currentCase.links.push({ node: targetNode, cases: targetCases });
            continue;
        }

        // Case step: `- <text> [#id] [| <data>]`.
        if (trimmed.startsWith("- ")) {
            const { head: beforeData, rawData } = splitDataSuffix(trimmed.slice(2));
            const { head: text, id } = splitExplicitId(beforeData);
            if (!text) {
                problems.push(`${where}: empty step text`);
                continue;
            }
            if (id && isRedundantId(text, id)) {
                problems.push(`${where}: explicit key #${id} duplicates the text slug - not needed`);
            }
            const data = rawData !== null ? parseDataToken(rawData, where, problems, generators) : null;
            currentStep = { text, override: id, data, line: lineNum, expects: [] };
            currentCase.steps.push(currentStep);
            continue;
        }

        // Step expectation: `=> <text> [#id] [REQ-...] [| <data>]`.
        if (trimmed.startsWith("=> ")) {
            if (!currentStep) {
                problems.push(`${where}: expectation "=>" without a preceding "-" step`);
                continue;
            }
            const { head: beforeData, rawData } = splitDataSuffix(trimmed.slice(3));
            const { head: beforeReqs, reqs } = splitTrailingReqs(beforeData);
            const { head: text, id } = splitExplicitId(beforeReqs);
            if (!text) {
                problems.push(`${where}: empty expectation text`);
                continue;
            }
            if (id && isRedundantId(text, id)) {
                problems.push(`${where}: explicit key #${id} duplicates the text slug - not needed`);
            }
            const data = rawData !== null ? parseDataToken(rawData, where, problems, generators) : null;
            currentStep.expects.push({ text, override: id, data, reqs, line: lineNum });
            continue;
        }

        problems.push(`${where}: expected a step "- ..." or an expectation "=> ..."`);
    }

    if (!tableId) {
        problems.push(`${fileLabel}: missing header "# table: <id>"`);
        return { table: null, cases: [], problems };
    }
    if (!roles.length) {
        problems.push(`${fileLabel}: table role not specified (field "role:")`);
    }

    // Check tcN duplicates, step counts, expectations and requirement codes.
    const seenNums = new Set<number>();
    for (const item of rawCases) {
        const where = `${fileLabel}:${item.line}`;
        if (seenNums.has(item.num)) problems.push(`${where}: duplicate case tc${item.num}`);
        seenNums.add(item.num);
        if (!item.steps.length) problems.push(`${where}: case tc${item.num} has no steps`);
        if (item.steps.length > STEPS_MAX) {
            problems.push(`${where}: case tc${item.num} has ${item.steps.length} steps (max ${STEPS_MAX})`);
        }
        const totalExpects = item.steps.reduce((n, s) => n + s.expects.length, 0);
        if (!totalExpects) problems.push(`${where}: case tc${item.num} has no expectations (=>)`);

        const caseReqSet = new Set(item.reqs);
        if (requirements) {
            for (const code of item.reqs) {
                if (!requirements.has(code)) {
                    problems.push(`${where}: requirement ${code} not found in the requirements catalog`);
                }
            }
        }
        for (const step of item.steps) {
            for (const exp of step.expects) {
                for (const code of exp.reqs) {
                    if (!caseReqSet.has(code)) {
                        problems.push(
                            `${fileLabel}:${exp.line}: expectation references ${code}, which is not in the header of tc${item.num}`,
                        );
                    }
                }
            }
        }
    }

    // Resolve Page function keys (as in the Xmind model: a single `resolveKeys`).
    const allActions = rawCases.flatMap((c) => c.steps);
    const allChecks = rawCases.flatMap((c) => c.steps.flatMap((s) => s.expects));
    const actionKeys = resolveKeys(allActions.map((s) => ({ text: s.text, override: s.override })));
    const checkKeys = resolveKeys(allChecks.map((e) => ({ text: e.text, override: e.override })));
    for (const problem of [...actionKeys.problems, ...checkKeys.problems]) {
        problems.push(`${fileLabel}: ${problem}`);
    }

    const unique = (items: Array<string | null | undefined>): string[] => [
        ...new Set(items.filter((v): v is string => Boolean(v))),
    ];
    const resolveReqMeta = (codes: string[]) => {
        const epics: string[] = [];
        const features: string[] = [];
        for (const code of codes) {
            const rec = requirements?.get(code);
            if (rec) {
                epics.push(rec.epicName ?? rec.epic);
                features.push(rec.featureName ?? rec.feature);
            } else {
                const ep = epicOf(code);
                const catEp = catalog?.epics.get(ep);
                epics.push(catEp?.name ?? ep);
            }
        }
        return { epics: unique(epics), features: unique(features) };
    };

    const allTableReqs = unique(rawCases.flatMap((c) => c.reqs));
    const tableMeta = resolveReqMeta(allTableReqs);
    const sheet = sheetName || roles[0] || "";
    const tablePath = states.map((s) => s.title);

    const table: ModelTable = {
        id: tableId,
        title: tableTitle || `Table: ${tableId}`,
        node: nodeId || null,
        kind: (tableKind || null) as "positive" | "negative" | null,
        ...(tableRoute ? { route: tableRoute } : {}),
        ...(tableGraph ? { graphDeclared: tableGraph } : {}),
        ...(tablePageObject ? { pageObject: tablePageObject } : {}),
        ...(tableStandalone !== null ? { standalone: tableStandalone } : {}),
        ...(tableScreens.length ? { screens: tableScreens } : {}),
        ...(tableFixtures.length ? { fixtures: tableFixtures } : {}),
        ...(tableMarkers.length ? { markers: tableMarkers } : {}),
        sheet,
        epic: tableMeta.epics.length === 1 ? tableMeta.epics[0] : null,
        feature: tableMeta.features.length === 1 ? tableMeta.features[0] : null,
        epics: tableMeta.epics,
        features: tableMeta.features,
        roles,
        tags: tableTags,
        path: tablePath,
        states,
    };

    let aIdx = 0;
    let cIdx = 0;
    const cases: ModelCase[] = rawCases.map((rawCase) => {
        const steps: ModelStep[] = rawCase.steps.map((s) => {
            const stepId = actionKeys.keys[aIdx++];
            const expects: ModelExpectation[] = s.expects.map((e) => {
                const expId = checkKeys.keys[cIdx++];
                return {
                    text: e.text,
                    id: expId,
                    ...(e.data !== null ? { data: e.data } : {}),
                    ...(e.reqs.length ? { reqs: e.reqs } : {}),
                };
            });
            return {
                text: s.text,
                id: stepId,
                data: s.data,
                ...((s as { save?: string }).save ? { save: (s as { save?: string }).save } : {}),
                expects,
            };
        });
        const meta = resolveReqMeta(rawCase.reqs);
        return {
            id: `${tableId}.tc${rawCase.num}`,
            num: rawCase.num,
            table: tableId,
            node: nodeId || null,
            links: rawCase.links,
            title: rawCase.title,
            sheet,
            epic: meta.epics[0] ?? null,
            feature: meta.features[0] ?? null,
            reqs: rawCase.reqs,
            epics: meta.epics,
            features: meta.features,
            stories: rawCase.reqs,
            roles: rawCase.roles ?? roles,
            tags: rawCase.tags,
            steps,
            ...(rawCase.route ? { route: rawCase.route } : {}),
            ...(rawCase.standalone !== null ? { standalone: rawCase.standalone } : {}),
            ...(rawCase.screens ? { screens: rawCase.screens } : {}),
            ...(rawCase.fixtures ? { fixtures: rawCase.fixtures } : {}),
            ...(rawCase.markers ? { markers: rawCase.markers } : {}),
            ...(rawCase.pathStates
                ? { path: rawCase.pathStates.map((state) => state.title), states: rawCase.pathStates }
                : { path: tablePath }),
        };
    });

    return { table, cases, problems };
}

/// Load all `*.model.md` from a directory into a canonical `TestModel`.
export function loadTextModelDir(
    dir: string,
    {
        requirements,
        catalog,
        deferred = new Set<string>(),
        generators = GENERATORS,
        options,
    }: {
        requirements?: Map<string, RequirementRecord>;
        catalog?: EpicCatalog;
        deferred?: Set<string>;
        generators?: ReadonlySet<string>;
        options?: ModelOptions;
    } = {},
): { model: TestModel; problems: string[] } {
    const graphPolicy = options?.graph ?? {};
    const tables: ModelTable[] = [];
    const tc: ModelCase[] = [];
    const problems: string[] = [];

    if (!existsSync(dir)) {
        problems.push(`text model directory not found: ${dir}`);
        return { model: { format: "text", tables, tc }, problems };
    }

    const files = readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".model.md"))
        .map((entry) => entry.name)
        .sort(compareCodePoints);

    const seenTables = new Set<string>();
    for (const file of files) {
        const parsed = parseTextModelFile(readFileSync(join(dir, file), "utf8"), file, {
            requirements,
            catalog,
            generators,
        });
        problems.push(...parsed.problems);
        if (!parsed.table) continue;
        if (seenTables.has(parsed.table.id)) {
            problems.push(`${file}: duplicate table "${parsed.table.id}"`);
            continue;
        }
        seenTables.add(parsed.table.id);
        tables.push(parsed.table);
        tc.push(...parsed.cases);
    }

    const tablesById = new Map(tables.map((table) => [table.id, table]));
    for (const table of tables) {
        const target = table.pageObject;
        if (!target) continue;
        if (!tablesById.has(target)) {
            problems.push(`${table.id}: page-object refers to unknown table "${target}"`);
            continue;
        }
        if (target === table.id) {
            problems.push(`${table.id}: page-object cannot refer to itself`);
            continue;
        }
        const seen = new Set<string>([table.id]);
        let current: string | undefined = target;
        while (current && tablesById.has(current)) {
            if (seen.has(current)) {
                problems.push(`${table.id}: page-object chain has a cycle`);
                break;
            }
            seen.add(current);
            current = tablesById.get(current)?.pageObject ?? undefined;
        }
    }

    const graphFiles = readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".graph.md"))
        .map((entry) => entry.name)
        .sort(compareCodePoints);
    const graphs: ModelGraph[] = [];
    const executions: import("./types.js").ModelExecution[] = [];
    if (graphFiles.length) {
        const parsedGraphs: ModelGraph[] = [];
        for (const file of graphFiles) {
            const parsedGraph = parseGraphFile(readFileSync(join(dir, file), "utf8"), file, { generators });
            problems.push(...parsedGraph.problems);
            if (parsedGraph.graph) parsedGraphs.push(parsedGraph.graph);
        }
        // A common graph (without role) cannot share a directory with other
        // graphs; role graphs must not overlap on a role.
        const ids = new Map<string, string>();
        const roleOwners = new Map<string, string>();
        const commonGraphs = parsedGraphs.filter((item) => !(item.roles ?? []).length);
        if (commonGraphs.length > 1 || (commonGraphs.length === 1 && parsedGraphs.length > 1)) {
            for (const item of commonGraphs) {
                problems.push(
                    `${item.file ?? "graph"}: graph "${item.id}" has no role and cannot be combined with other graphs in ${dir}`,
                );
            }
        }
        for (const item of parsedGraphs) {
            const file = item.file ?? "graph";
            let valid = true;
            const previous = ids.get(item.id);
            if (previous) {
                problems.push(`${file}: duplicate graph id "${item.id}" (also in ${previous})`);
                valid = false;
            } else ids.set(item.id, file);
            const roles = item.roles ?? [];
            if (!roles.length && parsedGraphs.length > 1) valid = false;
            for (const role of roles) {
                const owner = roleOwners.get(role);
                if (owner) {
                    problems.push(`${file}: role "${role}" is already declared by graph "${owner}"`);
                    valid = false;
                }
            }
            if (!valid) continue;
            for (const role of roles) roleOwners.set(role, item.id);
            graphs.push(item);
        }

        const groupByGraph = new Map<ModelGraph, { tables: ModelTable[]; cases: ModelCase[] }>(
            graphs.map((item) => [item, { tables: [], cases: [] }]),
        );
        const graphById = new Map(graphs.map((item) => [item.id, item]));
        const casesByTable = new Map<string, ModelCase[]>();
        for (const item of tc) {
            const list = casesByTable.get(item.table) ?? [];
            list.push(item);
            casesByTable.set(item.table, list);
        }
        for (const table of tables) {
            const nodeId = table.node ?? "";
            const kind = String(table.kind ?? "").toLowerCase();
            const explicitId = (table.graphDeclared ?? table.graph ?? "").trim();
            const routeId = (table.route ?? "").trim();
            if (!nodeId && !kind && !explicitId && !routeId) continue; // legacy table outside graphs
            if (!graphs.length) continue;
            let target: ModelGraph | undefined;
            if (explicitId) {
                target = graphById.get(explicitId);
                if (!target) {
                    problems.push(`${table.id}: table refers to unknown graph "${explicitId}"`);
                    continue;
                }
                if (!nodeId && !kind) {
                    problems.push(`${table.id}: table declares graph "${explicitId}" without node: and kind:`);
                    continue;
                }
                const targetRoles = target.roles ?? [];
                if (targetRoles.length && !table.roles.some((role) => targetRoles.includes(role))) {
                    problems.push(
                        `${table.id}: table role(s) [${table.roles.join(", ")}] do not match graph "${target.id}" role(s) [${targetRoles.join(", ")}]`,
                    );
                    continue;
                }
            } else {
                if (!nodeId && !kind) continue;
                const matches = graphs.filter((item) => {
                    const graphRoles = item.roles ?? [];
                    return !graphRoles.length || table.roles.some((role) => graphRoles.includes(role));
                });
                if (!matches.length) {
                    problems.push(
                        `${table.id}: table with node/kind has role(s) [${table.roles.join(", ")}] not covered by any graph`,
                    );
                    continue;
                }
                if (matches.length > 1) {
                    problems.push(
                        `${table.id}: table matches several graphs (${matches.map((item) => item.id).join(", ")}); add explicit graph: <id>`,
                    );
                    continue;
                }
                target = matches[0];
            }
            const group = groupByGraph.get(target)!;
            group.tables.push(table);
            group.cases.push(...(casesByTable.get(table.id) ?? []));
        }
        const caseGraphById = new Map<string, string>();
        for (const [item, group] of groupByGraph) {
            for (const caseItem of group.cases) caseGraphById.set(caseItem.id, item.id);
        }
        for (const item of graphs) {
            const group = groupByGraph.get(item)!;
            const attached = attachGraphModel(
                item,
                group.tables,
                group.cases,
                item.file ?? "graph",
                caseGraphById,
                graphPolicy,
            );
            problems.push(...attached.problems);
            executions.push(...attached.executions);
        }
    }

    // `standalone: false` only means something for chain segments of a graph.
    if (!graphs.length) {
        for (const table of tables) {
            if (table.standalone === false) {
                problems.push(`${table.id}: standalone: false has no effect without a graph; remove it or declare a graph`);
            }
        }
        for (const item of tc) {
            if (item.standalone === false) {
                problems.push(`case ${item.id}: standalone: false has no effect without a graph; remove it or declare a graph`);
            }
        }
    }

    // Check UI requirement coverage (except deferred epics).
    if (requirements) {
        const covered = new Set(tc.flatMap((item) => item.reqs));
        for (const [code, req] of requirements) {
            if (req.kind === "UI" && !deferred.has(epicOf(code)) && !covered.has(code)) {
                problems.push(`requirement ${code} (UI) is not covered by any case in *.model.md`);
            }
        }
    }

    const graph = graphs.length === 1 ? graphs[0] : undefined;
    return {
        model: {
            format: graphs.length ? "graph" : "text",
            tables,
            tc,
            ...(graphs.length ? { graphs, ...(graph ? { graph } : {}), executions } : {}),
        },
        problems,
    };
}

/// Create a `ModelSource` for a `*.model.md` directory.
export function createTextModelSource(
    dir: string,
    { generators, options }: { generators?: ReadonlySet<string>; options?: ModelOptions } = {},
): ModelSource {
    // `directory` is public so `loadConfig` can resolve a relative path against
    // the configuration file, exactly like the Python package does.
    const source: ModelSource & {
        directory: string;
        generators?: ReadonlySet<string>;
        options?: ModelOptions;
    } = {
        kind: "text",
        directory: dir,
        generators,
        options,
        load: (ctx) =>
            loadTextModelDir(source.directory, {
                requirements: ctx.requirements,
                catalog: ctx.catalog,
                deferred: ctx.deferred,
                generators: ctx.generators ?? source.generators,
                options: ctx.options ?? source.options,
            }),
    };
    return source;
}

/// Serialize a table and its cases from `TestModel` into compact `*.model.md`.
///
/// Explicit `#id` is written only where the key differs from the automatic
/// `resolveKeys` (statechart exceptions or splitting identical text).
export function formatTextModelTable(table: ModelTable, cases: readonly ModelCase[]): string {
    const ordered = [...cases].sort((a, b) => a.num - b.num);
    const autoActions = resolveKeys(ordered.flatMap((c) => c.steps.map((s) => ({ text: s.text }))));
    const autoChecks = resolveKeys(
        ordered.flatMap((c) => c.steps.flatMap((s) => s.expects.map((e) => ({ text: e.text })))),
    );

    const lines: string[] = [`# table: ${table.id}`];
    if (table.title && table.title !== `Table: ${table.id}`) {
        lines.push(`title: ${table.title}`);
    }
    if (table.node) lines.push(`node: ${table.node}`);
    if (table.kind) lines.push(`kind: ${table.kind}`);
    if (table.route) lines.push(`route: ${table.route}`);
    if (table.graphDeclared) lines.push(`graph: ${table.graphDeclared}`);
    if (table.pageObject) lines.push(`page-object: ${table.pageObject}`);
    if (table.standalone === false) lines.push("standalone: false");
    if (table.sheet && table.sheet !== table.roles[0]) {
        lines.push(`sheet: ${table.sheet}`);
    }
    if (table.roles.length) {
        lines.push(`role: ${table.roles.join(", ")}`);
    }
    if (table.tags.length) {
        lines.push(`tags: ${table.tags.join(", ")}`);
    }
    if (table.states?.length) {
        const pathParts = table.states.map((st) =>
            st.title && st.title !== st.url ? `${st.title} (${st.url})` : st.url,
        );
        lines.push(`path: ${pathParts.join(" -> ")}`);
    }

    let aIdx = 0;
    let cIdx = 0;
    for (const item of ordered) {
        lines.push("");
        const extraTags = item.tags.filter((t) => !table.tags.includes(t));
        const tagPart = extraTags.length ? ` ${extraTags.map((t) => `@${t}`).join(" ")}` : "";
        const reqPart = item.reqs.length ? ` [${item.reqs.join(", ")}]` : "";
        const titlePart = item.title ? `: ${item.title}` : "";
        lines.push(`## tc${item.num}${titlePart}${reqPart}${tagPart}`);
        if (item.route && item.route !== table.route) lines.push(`route: ${item.route}`);
        if (item.standalone !== null && item.standalone !== undefined && item.standalone !== table.standalone) {
            lines.push(`standalone: ${item.standalone ? "true" : "false"}`);
        }
        if (item.roles.length && item.roles.join(",") !== (table.roles ?? []).join(",")) {
            lines.push(`role: ${item.roles.join(", ")}`);
        }
        if (item.states?.length && JSON.stringify(item.states) !== JSON.stringify(table.states ?? [])) {
            const stateParts = item.states.map((st) =>
                st.title && st.title !== st.url ? `${st.title} (${st.url})` : st.url,
            );
            lines.push(`path: ${stateParts.join(" -> ")}`);
        }

        for (const step of item.steps) {
            const autoKey = autoActions.keys[aIdx++];
            const idPart = step.id && step.id !== autoKey ? ` #${step.id}` : "";
            const dataPart = step.data !== null && step.data !== undefined ? ` | ${formatDataToken(step.data)}` : "";
            lines.push(`- ${step.text}${idPart}${dataPart}`);
            if (step.save) lines.push(`  save: ${step.save}`);

            for (const exp of step.expects) {
                const autoCheckKey = autoChecks.keys[cIdx++];
                const expIdPart = exp.id && exp.id !== autoCheckKey ? ` #${exp.id}` : "";
                const expReqPart = exp.reqs?.length ? ` [${exp.reqs.join(", ")}]` : "";
                const expDataPart = exp.data !== null && exp.data !== undefined ? ` | ${formatDataToken(exp.data)}` : "";
                lines.push(`  => ${exp.text}${expIdPart}${expReqPart}${expDataPart}`);
            }
        }
        for (const link of item.links ?? []) {
            lines.push(`  -> link: ${link.node}${link.cases.length ? ` | ${link.cases.join(", ")}` : ""}`);
        }
    }

    return `${lines.join("\n")}\n`;
}
