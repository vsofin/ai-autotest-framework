// Compact text format of the test model (`*.model.md`), optimized for LLM and git PR.
//
// 1 file = 1 table (screen/section). Requires no binary `.xmind`, `propose.ts`,
// `approval.json` or derived `<project>.json`: review happens directly via `git diff`.
//
// Grammar of the `*.model.md` file:
//   # table: <table.id>
//   title: <table title>                # optional
//   role: <role>[, <role2>]
//   tags: <tag1>, <tag2>                # optional
//   path: /cabinet -> /takt/:id         # or: Cabinet (/cabinet) -> Takt (/takt/:id)
//
//   ## tc1: <description> [REQ-A-01, REQ-A-02] @tag
//   - <step text> [#explicit-id] [| "literal" or Data.fn(...)]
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
    ModelSource,
    ModelState,
    ModelStep,
    ModelTable,
    RequirementRecord,
    TestModel,
} from "./types.js";

const STEPS_MAX = 25;
const TABLE_ID_RE = /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9_-]+)*$/;
const DATA_CALL_RE = /^Data\.([a-z][a-z0-9_]*)\(\s*[^()]*\)$/;
const EXPLICIT_ID_RE = /\s+#([a-z][a-z0-9_-]*)$/;
const TRAILING_REQS_RE = /\s+\[([^\]]+)\]$/;

export function isDataCall(text: string | null | undefined): boolean {
    return DATA_CALL_RE.test(String(text ?? "").trim());
}

function dataCallName(text: string): string | null {
    return DATA_CALL_RE.exec(text.trim())?.[1] ?? null;
}

/// Parse the data value after ` | `: a JSON string, `Data.<gen>(...)` or a bare literal.
export function parseDataToken(
    raw: string,
    where: string,
    problems: string[],
    generators: ReadonlySet<string> = GENERATORS,
): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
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
function formatDataToken(data: string): string {
    return isDataCall(data) ? data.trim() : JSON.stringify(data);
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
    let roles: string[] = [];
    let tableTags: string[] = [];
    let states: ModelState[] = [];
    let sheetName = "";

    interface RawCase {
        num: number;
        title: string;
        reqs: string[];
        tags: string[];
        line: number;
        links: ModelLink[];
        steps: Array<{
            text: string;
            override: string | null;
            data: string | null;
            line: number;
            expects: Array<{
                text: string;
                override: string | null;
                data: string | null;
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
            currentCase = { num, title, reqs, tags: [...new Set([...tableTags, ...tags])], line: lineNum, links: [], steps: [] };
            rawCases.push(currentCase);
            currentStep = null;
            continue;
        }

        // Table metadata before the first case.
        if (!currentCase) {
            const meta = /^([a-z]+):\s*(.*)$/i.exec(trimmed);
            if (meta) {
                const key = meta[1].toLowerCase();
                const val = meta[2].trim();
                if (key === "title") tableTitle = val;
                else if (key === "sheet") sheetName = val;
                else if (key === "node") nodeId = val;
                else if (key === "kind" || key === "table-kind" || key === "table_kind") tableKind = val.trim().toLowerCase();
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
            roles,
            tags: rawCase.tags,
            steps,
            path: tablePath,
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
    }: {
        requirements?: Map<string, RequirementRecord>;
        catalog?: EpicCatalog;
        deferred?: Set<string>;
        generators?: ReadonlySet<string>;
    } = {},
): { model: TestModel; problems: string[] } {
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

    const graphFiles = readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".graph.md"))
        .map((entry) => entry.name)
        .sort(compareCodePoints);
    let graph: ModelGraph | undefined;
    let executions: import("./types.js").ModelExecution[] = [];
    if (graphFiles.length) {
        if (graphFiles.length > 1) {
            problems.push(`only one graph file is supported in ${dir}; found ${graphFiles.length}`);
        }
        const parsedGraph = parseGraphFile(readFileSync(join(dir, graphFiles[0]), "utf8"), graphFiles[0]);
        problems.push(...parsedGraph.problems);
        if (parsedGraph.graph) {
            const attached = attachGraphModel(parsedGraph.graph, tables, tc, graphFiles[0]);
            problems.push(...attached.problems);
            graph = attached.graph;
            executions = attached.executions;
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

    return {
        model: {
            format: graph ? "graph" : "text",
            tables,
            tc,
            ...(graph ? { graph, executions } : {}),
        },
        problems,
    };
}

/// Create a `ModelSource` for a `*.model.md` directory.
export function createTextModelSource(
    dir: string,
    { generators }: { generators?: ReadonlySet<string> } = {},
): ModelSource {
    // `directory` is public so `loadConfig` can resolve a relative path against
    // the configuration file, exactly like the Python package does.
    const source: ModelSource & { directory: string; generators?: ReadonlySet<string> } = {
        kind: "text",
        directory: dir,
        generators,
        load: (ctx) =>
            loadTextModelDir(source.directory, {
                requirements: ctx.requirements,
                catalog: ctx.catalog,
                deferred: ctx.deferred,
                generators: ctx.generators ?? source.generators,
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

        for (const step of item.steps) {
            const autoKey = autoActions.keys[aIdx++];
            const idPart = step.id && step.id !== autoKey ? ` #${step.id}` : "";
            const dataPart = step.data !== null && step.data !== undefined ? ` | ${formatDataToken(step.data)}` : "";
            lines.push(`- ${step.text}${idPart}${dataPart}`);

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
