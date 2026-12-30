// State graph support for the ATF text model.
//
// A graph file (`*.graph.md`) declares state nodes (URL templates) and explicit
// transitions. Menu transitions are synthesized from node `menu` labels. Tables
// attach to nodes with `node:` + `kind: positive|negative`. A graph may declare
// `role:` (one role or a comma-separated list); a model directory may hold one
// common graph or several role graphs with non-overlapping roles. Scenario
// links (`-> link: node | table.tcN, ...`) expand branches; link chains are
// limited to two redirects and cannot cross graphs.

import { GENERATORS } from "./data.js";
import { keyOf, resolveKeys, slug } from "./keys.js";
import { parseDataToken, splitDataSuffix, splitExplicitId } from "./text-model.js";
import type {
    GraphPolicy,
    ModelCase,
    ModelEdge,
    ModelExecution,
    ModelGraph,
    ModelLink,
    ModelNode,
    ModelSegment,
    ModelState,
    ModelStep,
    ModelTable,
    TestModel,
} from "./types.js";

export const MAX_LINKS = 2;
export const TABLE_KINDS = ["positive", "negative"] as const;
export const DEFAULT_MENU_STEP_TEXT = "открыть в главном меню раздел {label}";
export const DEFAULT_MENU_STEP_ID = "open-menu-{node}";
const GRAPH_ID_RE = /^[a-z0-9]+([._-][a-z0-9]+)*$/;

/// Substitute `{name}` placeholders of a graph policy template.
function applyTemplate(template: string, values: Record<string, string>): string {
    return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? values[key] : match));
}

export interface ParsedGraph {
    graph: ModelGraph | null;
    problems: string[];
}

export function parseGraphFile(
    source: string,
    fileLabel: string,
    { generators = GENERATORS }: { generators?: ReadonlySet<string> } = {},
): ParsedGraph {
    const problems: string[] = [];
    let graphId = "";
    let start = "";
    let afterAuth = "";
    let roles: string[] = [];
    const nodes: ModelNode[] = [];
    const edges: ModelEdge[] = [];
    let currentNode: ModelNode | null = null;
    type RawStep = ModelStep & { override?: string | null; line?: number };
    type RawExpectation = { text: string; override?: string | null; id?: string | null; data?: unknown };
    let currentEdge: (ModelEdge & { steps: RawStep[] }) | null = null;
    let currentEdgeStep: RawStep | null = null;
    const boolValue = (raw: string) => ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());

    const lines = source.replace(/\r\n?/g, "\n").split("\n");
    for (let i = 0; i < lines.length; i += 1) {
        const where = `${fileLabel}:${i + 1}`;
        const trimmed = lines[i].trim();
        if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("<!--")) continue;
        if (trimmed.startsWith("# ")) {
            const match = /^#\s+graph:\s*(.+)$/.exec(trimmed);
            if (!match) {
                problems.push(`${where}: expected header "# graph: <id>"`);
                continue;
            }
            graphId = match[1].trim();
            if (!GRAPH_ID_RE.test(graphId)) problems.push(`${where}: invalid graph id "${graphId}"`);
            currentNode = null;
            currentEdge = null;
            continue;
        }
        if (trimmed.startsWith("## ")) {
            const match = /^##\s+(node|edge):\s*(.+)$/.exec(trimmed);
            if (!match) {
                problems.push(`${where}: expected "## node: <id>" or "## edge: <id>"`);
                currentNode = null;
                currentEdge = null;
                continue;
            }
            const kind = match[1];
            const itemId = match[2].trim();
            if (kind === "node") {
                if (!GRAPH_ID_RE.test(itemId)) problems.push(`${where}: invalid node id "${itemId}"`);
                currentNode = {
                    id: itemId,
                    title: itemId,
                    url: "",
                    menu: "",
                    ready: "",
                    menuSource: null,
                    start: false,
                    afterAuth: false,
                    allowSingleKind: false,
                    allowStartTables: false,
                    line: i + 1,
                };
                nodes.push(currentNode);
                currentEdge = null;
            } else {
                if (!GRAPH_ID_RE.test(itemId)) problems.push(`${where}: invalid edge id "${itemId}"`);
                currentEdge = { id: itemId, source: "", target: "", steps: [], line: i + 1 };
                edges.push(currentEdge);
                currentNode = null;
                currentEdgeStep = null;
            }
            continue;
        }
        if (currentNode) {
            const meta = /^([a-z][a-z-]*):\s*(.*)$/i.exec(trimmed);
            if (!meta) {
                problems.push(`${where}: expected node field "key: value"`);
                continue;
            }
            const key = meta[1].toLowerCase();
            const value = meta[2].trim();
            if (key === "title") currentNode.title = value;
            else if (key === "url") currentNode.url = value;
            else if (key === "menu") currentNode.menu = value;
            else if (key === "ready") currentNode.ready = value;
            else if (key === "menu-source" || key === "menusource") currentNode.menuSource = boolValue(value);
            else if (key === "start") currentNode.start = boolValue(value);
            else if (key === "after-auth" || key === "afterauth") currentNode.afterAuth = boolValue(value);
            else if (key === "allow-single-kind" || key === "allowsinglekind") {
                currentNode.allowSingleKind = boolValue(value);
            } else if (key === "allow-start-tables" || key === "allowstarttables") {
                currentNode.allowStartTables = boolValue(value);
            } else problems.push(`${where}: unknown node field "${key}"`);
            continue;
        }
        if (currentEdge) {
            if (trimmed.startsWith("- ")) {
                const { head: beforeData, rawData } = splitDataSuffix(trimmed.slice(2));
                const { head: text, id } = splitExplicitId(beforeData);
                if (!text) {
                    problems.push(`${where}: empty edge step text`);
                    continue;
                }
                const data = rawData !== null ? parseDataToken(rawData, where, problems, generators) : null;
                currentEdgeStep = { text, override: id, data, expects: [], line: i + 1 };
                currentEdge.steps.push(currentEdgeStep);
                continue;
            }
            if (trimmed.startsWith("=> ")) {
                if (!currentEdgeStep) {
                    problems.push(`${where}: expectation "=>" without a preceding "-" step`);
                    continue;
                }
                const { head: beforeData, rawData } = splitDataSuffix(trimmed.slice(3));
                const { head: text, id } = splitExplicitId(beforeData);
                if (!text) {
                    problems.push(`${where}: empty edge expectation text`);
                    continue;
                }
                const data = rawData !== null ? parseDataToken(rawData, where, problems, generators) : null;
                (currentEdgeStep.expects as RawExpectation[]).push({ text, override: id, data });
                continue;
            }
            if (/^save:/i.test(trimmed)) {
                if (!currentEdgeStep) {
                    problems.push(where + ": save without a preceding step");
                    continue;
                }
                const key = trimmed.slice(trimmed.indexOf(":") + 1).trim();
                if (!key || /\s/.test(key)) problems.push(where + ": save requires a non-empty state key");
                else currentEdgeStep.save = key;
                continue;
            }
            const meta = /^([a-z][a-z-]*):\s*(.*)$/i.exec(trimmed);
            if (meta) {
                const key = meta[1].toLowerCase();
                const value = meta[2].trim();
                if (key === "from") currentEdge.source = value;
                else if (key === "to") currentEdge.target = value;
                else problems.push(`${where}: unknown edge field "${key}"`);
                continue;
            }
            problems.push(`${where}: expected edge field "from:/to:" or step "- ..."`);
            continue;
        }
        const meta = /^([a-z][a-z-]*):\s*(.*)$/i.exec(trimmed);
        if (meta) {
            const key = meta[1].toLowerCase();
            const value = meta[2].trim();
            if (key === "start") start = value;
            else if (key === "after-auth" || key === "afterauth") afterAuth = value;
            else if (key === "role" || key === "roles") {
                roles = [
                    ...new Set(
                        value
                            .split(",")
                            .map((role) => role.trim().toLowerCase())
                            .filter(Boolean),
                    ),
                ];
                if (!roles.length) problems.push(`${where}: graph role is empty`);
            } else problems.push(`${where}: unknown graph field "${key}"`);
            continue;
        }
        problems.push(`${where}: unexpected line "${trimmed}"`);
    }

    if (!graphId) {
        problems.push(`${fileLabel}: missing header "# graph: <id>"`);
        return { graph: null, problems };
    }
    const startNodes = nodes.filter((n) => n.start).map((n) => n.id);
    if (start) {
        if (startNodes.length && !startNodes.includes(start)) {
            problems.push(`${fileLabel}: graph start "${start}" conflicts with node start flags ${startNodes.join(", ")}`);
        }
        if (!startNodes.length) start = startNodes[0] ?? start;
    } else if (startNodes.length) start = startNodes[0];
    if (!start) problems.push(`${fileLabel}: graph start node is not defined (use "start: <node>" or "start: true" on a node)`);
    else if (!nodes.some((n) => n.id === start)) problems.push(`${fileLabel}: start node "${start}" is not declared`);
    const authNodes = nodes.filter((n) => n.afterAuth).map((n) => n.id);
    if (afterAuth) {
        if (authNodes.length && !authNodes.includes(afterAuth)) {
            problems.push(`${fileLabel}: after-auth "${afterAuth}" conflicts with node after-auth flags ${authNodes.join(", ")}`);
        }
        if (!authNodes.length) afterAuth = authNodes[0] ?? afterAuth;
    } else if (authNodes.length) afterAuth = authNodes[0];
    if (afterAuth && !nodes.some((n) => n.id === afterAuth)) {
        problems.push(`${fileLabel}: after-auth node "${afterAuth}" is not declared`);
    }
    const ids = new Set<string>();
    for (const node of nodes) {
        if (!node.url) problems.push(`${fileLabel}: node "${node.id}" has no url`);
        if (node.menuSource === null || node.menuSource === undefined) {
            // The resolved graph start can show the main menu even when the node
            // itself carries no `start: true` flag.
            node.menuSource = Boolean(node.menu) || node.id === start;
        }
        if (ids.has(node.id)) problems.push(`${fileLabel}: duplicate node "${node.id}"`);
        ids.add(node.id);
    }
    const edgeIds = new Set<string>();
    for (const edge of edges) {
        if (!edge.source || !edge.target) problems.push(`${fileLabel}: edge "${edge.id}" requires from: and to:`);
        for (const end of [edge.source, edge.target]) {
            if (end && !ids.has(end)) problems.push(`${fileLabel}: edge "${edge.id}" refers to unknown node "${end}"`);
        }
        if (!edge.steps.length) problems.push(`${fileLabel}: edge "${edge.id}" has no steps`);
        if (edgeIds.has(edge.id)) problems.push(`${fileLabel}: duplicate edge "${edge.id}"`);
        edgeIds.add(edge.id);
    }
    return {
        graph: {
            id: graphId,
            start,
            afterAuth,
            roles,
            file: fileLabel,
            nodes,
            edges: edges as ModelEdge[],
        },
        problems,
    };
}

function routeSteps(edge: ModelEdge): ModelStep[] {
    return edge.steps.map((step) => ({ ...step, expects: step.expects.map((e) => ({ ...e })) }));
}

function shortestRoute(
    nodes: ModelNode[],
    edges: ModelEdge[],
    source: string,
    target: string,
): ModelEdge[] | null {
    if (source === target) return [];
    const adjacency = new Map<string, Array<[string, ModelEdge]>>();
    for (const node of nodes) adjacency.set(node.id, []);
    for (const edge of [...edges].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
        if (!adjacency.has(edge.source)) adjacency.set(edge.source, []);
        adjacency.get(edge.source)!.push([edge.target, edge]);
    }
    const queue = [source];
    const seen = new Set([source]);
    const previous = new Map<string, [string, ModelEdge]>();
    while (queue.length) {
        const current = queue.shift()!;
        if (current === target) break;
        for (const [next, edge] of adjacency.get(current) ?? []) {
            if (seen.has(next)) continue;
            seen.add(next);
            previous.set(next, [current, edge]);
            queue.push(next);
        }
    }
    if (!previous.has(target)) return null;
    const route: ModelEdge[] = [];
    let current = target;
    while (current !== source) {
        const [prev, edge] = previous.get(current)!;
        route.push(edge);
        current = prev;
    }
    return route.reverse();
}

export function attachGraphModel(
    graph: ModelGraph,
    tables: ModelTable[],
    cases: ModelCase[],
    fileLabel = "graph",
    caseGraphById?: ReadonlyMap<string, string>,
    policy: GraphPolicy = {},
): { problems: string[]; graph: ModelGraph; executions: ModelExecution[] } {
    const problems: string[] = [];
    const requireKindPairs = policy.requireKindPairs !== false;
    const maxLinks = policy.maxLinks ?? MAX_LINKS;
    const menuStepText = policy.menuStep?.text?.trim() || DEFAULT_MENU_STEP_TEXT;
    const menuStepId = policy.menuStep?.id?.trim() || DEFAULT_MENU_STEP_ID;
    const nodes = graph.nodes;
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const start = graph.start;
    const urls = new Map<string, string>();
    for (const node of nodes) {
        if (urls.has(node.url)) {
            problems.push(`${fileLabel}: nodes "${urls.get(node.url)}" and "${node.id}" have the same URL template "${node.url}"`);
        } else urls.set(node.url, node.id);
    }
    const tablesByNode = new Map<string, ModelTable[]>();
    for (const node of nodes) tablesByNode.set(node.id, []);
    const graphTables: ModelTable[] = [];
    for (const table of tables) {
        const nodeId = table.node ?? "";
        const kind = String(table.kind ?? "").toLowerCase();
        if (!nodeId && !kind) {
            if (table.route) {
                problems.push(`${fileLabel}: table "${table.id}" has route without node: and kind:`);
            }
            // Legacy table outside the state graph; kept for gradual migration.
            continue;
        }
        if (!nodeId) {
            problems.push(`${fileLabel}: table "${table.id}" has kind without node: field`);
            continue;
        }
        const node = nodeById.get(nodeId);
        if (!node) {
            problems.push(`${fileLabel}: table "${table.id}" refers to unknown node "${nodeId}"`);
            continue;
        }
        if (!TABLE_KINDS.includes(kind as "positive" | "negative")) {
            problems.push(`${fileLabel}: table "${table.id}" must declare kind: positive or kind: negative`);
        } else table.kind = kind as "positive" | "negative";
        table.node = nodeId;
        table.graph = graph.id;
        if (table.route && !nodeById.has(table.route)) {
            problems.push(`${fileLabel}: table "${table.id}" route refers to unknown node "${table.route}"`);
        }
        table.states = [{ title: node.title || nodeId, url: node.url }];
        table.path = [node.title || nodeId];
        tablesByNode.get(nodeId)!.push(table);
        graphTables.push(table);
    }
    if (tablesByNode.get(start)?.length && !nodeById.get(start)?.allowStartTables && !policy.allowStartTables) {
        problems.push(`${fileLabel}: start node "${start}" must have no decision tables`);
    }
    for (const [nodeId, nodeTables] of tablesByNode) {
        if (!nodeTables.length || !requireKindPairs) continue;
        const kinds = new Set(nodeTables.map((t) => t.kind));
        const node = nodeById.get(nodeId);
        if (node?.allowSingleKind) {
            if (!kinds.has("positive") && !kinds.has("negative")) {
                problems.push(`${fileLabel}: node "${nodeId}" must have at least one positive or negative decision table`);
            }
            continue;
        }
        if (!kinds.has("positive") || !kinds.has("negative")) {
            problems.push(`${fileLabel}: node "${nodeId}" must have at least one positive and one negative decision table`);
        }
    }

    const explicitEdges = graph.edges;
    explicitEdges.forEach((edge, index) => {
        edge.order = index;
        edge.auto = false;
    });
    let order = explicitEdges.length;
    const autoEdges: ModelEdge[] = [];
    const menuTargets = nodes.filter((node) => (node.menu ?? "").trim());
    for (const source of nodes) {
        if (!source.menuSource) continue;
        for (const target of menuTargets) {
            if (target.id === source.id) continue;
            const label = target.menu || target.title || target.id;
            autoEdges.push({
                id: `menu-${source.id}-${target.id}`,
                source: source.id,
                target: target.id,
                steps: [
                    {
                        text: applyTemplate(menuStepText, { label, node: target.id }),
                        id: applyTemplate(menuStepId, { label, node: target.id }),
                        data: null,
                        expects: [],
                    },
                ],
                auto: true,
                order: order++,
            });
        }
    }
    const directEdges: ModelEdge[] = [];
    const knownEdgeIds = new Set([...explicitEdges, ...autoEdges].map((edge) => edge.id));
    for (const item of cases) {
        const sourceTable = tables.find((table) => table.id === item.table);
        const sourceNode = sourceTable?.node ?? "";
        if (!sourceNode || !nodeById.has(sourceNode)) continue;
        for (const link of item.links ?? []) {
            if (!nodeById.has(link.node)) continue;
            if (shortestRoute(nodes, [...explicitEdges, ...autoEdges, ...directEdges], sourceNode, link.node) !== null) {
                continue;
            }
            const target = nodeById.get(link.node);
            const url = target?.url ?? "";
            if (!url || /[:<>\[\]]/.test(url)) continue;
            const edgeId = `direct-${sourceNode}-${link.node}`;
            if (knownEdgeIds.has(edgeId)) continue;
            const title = target?.title || link.node;
            directEdges.push({
                id: edgeId,
                source: sourceNode,
                target: link.node,
                steps: [
                    {
                        text: `открыть страницу ${title}`,
                        id: `open-page-${link.node}`,
                        data: null,
                        expects: [{ text: `открыта страница ${title}`, id: `page-${link.node}-opened` }],
                    },
                ],
                auto: true,
                order: order++,
            });
            knownEdgeIds.add(edgeId);
        }
    }
    const allEdges = [...explicitEdges, ...autoEdges, ...directEdges];
    const flatSteps = allEdges.flatMap((edge) => edge.steps.map((step) => ({ step, edge })));
    const resolved = resolveKeys(
        flatSteps.map(({ step }) => ({ text: step.text, override: (step as any).override ?? step.id ?? null })),
    );
    for (const problem of resolved.problems) problems.push(`${fileLabel}: ${problem}`);
    flatSteps.forEach(({ step }, index) => {
        step.id = resolved.keys[index];
    });
    // Expectations on edge steps: the same key rules as table expectations.
    const flatExpects = allEdges.flatMap((edge) =>
        edge.steps.flatMap((step) => ((step.expects ?? []) as Array<{ text: string; override?: string | null; id?: string | null; data?: string | null }>).map((exp) => ({ exp }))),
    );
    const resolvedExpects = resolveKeys(
        flatExpects.map(({ exp }) => ({ text: exp.text, override: exp.override ?? exp.id ?? null })),
    );
    for (const problem of resolvedExpects.problems) problems.push(`${fileLabel}: ${problem}`);
    flatExpects.forEach(({ exp }, index) => {
        exp.id = resolvedExpects.keys[index];
    });
    // Drop parser-internal fields so the serialized graph is identical in both ports.
    for (const edge of allEdges) {
        edge.steps = edge.steps.map((step) => ({
            text: step.text,
            id: step.id,
            data: step.data ?? null,
            expects: (step.expects ?? []).map((exp: any) => ({
                text: exp.text,
                id: exp.id,
                ...(exp.data !== undefined && exp.data !== null ? { data: exp.data } : {}),
            })),
        }));
    }
    graph.edges = allEdges;

    for (const edge of allEdges) {
        if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) {
            problems.push(`${fileLabel}: edge "${edge.id}" refers to an unknown node`);
        }
    }

    const casesByTable = new Map<string, ModelCase[]>();
    for (const item of cases) {
        const list = casesByTable.get(item.table) ?? [];
        list.push(item);
        casesByTable.set(item.table, list);
    }
    const routes = new Map<string, ModelEdge[]>();
    for (const node of nodes) {
        const route = shortestRoute(nodes, allEdges, start, node.id);
        if (route === null) {
            const direct = tablesByNode.get(node.id)?.some((table) => {
                if (table.route) return false;
                const tableCases = casesByTable.get(table.id) ?? [];
                return tableCases.length === 0 || tableCases.some((item) => !item.route);
            });
            if (direct) problems.push(`${fileLabel}: node "${node.id}" is unreachable from start node "${start}"`);
            routes.set(node.id, []);
        } else routes.set(node.id, route);
    }
    for (const table of graphTables) {
        const routeTarget = table.route || table.node;
        if (routeTarget && shortestRoute(nodes, allEdges, start, routeTarget) === null) {
            problems.push(`${fileLabel}: table "${table.id}" cannot reach route node "${routeTarget}" from start node "${start}"`);
        }
    }
    for (const item of cases) {
        if (!item.route) continue;
        if (!nodeById.has(item.route)) {
            problems.push(`${fileLabel}: case "${item.id}" route refers to unknown node "${item.route}"`);
        } else if (shortestRoute(nodes, allEdges, start, item.route) === null) {
            problems.push(`${fileLabel}: case "${item.id}" cannot reach route node "${item.route}" from start node "${start}"`);
        }
    }

    const caseById = new Map(cases.map((item) => [item.id, item]));
    const tableById = new Map(tables.map((table) => [table.id, table]));
    const caseNode = new Map(cases.map((item) => [item.id, tableById.get(item.table)?.node ?? ""]));
    // Links that cannot produce a chained execution: an unknown node, no target
    // case attached to that node, or no route to it. Such a link is skipped and
    // the case keeps its own standalone execution (parity with the Python port).
    const invalidLinks = new Set<ModelLink>();
    for (const item of cases) {
        for (const link of item.links ?? []) {
            if (!nodeById.has(link.node)) {
                problems.push(`${fileLabel}: case "${item.id}" links to unknown node "${link.node}"`);
                invalidLinks.add(link);
                continue;
            }
            if (!link.cases.length) {
                link.cases = cases.filter((c) => caseNode.get(c.id) === link.node).map((c) => c.id);
            }
            const resolvedCases: string[] = [];
            for (const caseId of link.cases) {
                const target = caseById.get(caseId);
                if (!target) {
                    const ownerGraph = caseGraphById?.get(caseId);
                    if (ownerGraph && ownerGraph !== graph.id) {
                        problems.push(
                            `${fileLabel}: case "${item.id}" links to case "${caseId}" of graph "${ownerGraph}"; links cannot cross graphs`,
                        );
                    } else {
                        problems.push(`${fileLabel}: case "${item.id}" links to unknown case "${caseId}"`);
                    }
                    continue;
                }
                if (caseNode.get(caseId) !== link.node) {
                    problems.push(
                        `${fileLabel}: case "${item.id}" links to case "${caseId}" not attached to node "${link.node}"`,
                    );
                    continue;
                }
                resolvedCases.push(caseId);
            }
            link.cases = resolvedCases;
            if (!resolvedCases.length) {
                invalidLinks.add(link);
                continue;
            }
            let reachable = false;
            for (const caseId of resolvedCases) {
                const targetCase = caseById.get(caseId);
                const targetTable = tableById.get(targetCase?.table ?? "");
                const routeTarget = targetCase?.route || targetTable?.route || link.node;
                if (shortestRoute(nodes, allEdges, caseNode.get(item.id) ?? "", routeTarget) !== null) {
                    reachable = true;
                    continue;
                }
                problems.push(
                    `${fileLabel}: case "${item.id}" cannot reach route node "${routeTarget}" of link target node "${link.node}" from "${caseNode.get(item.id) ?? ""}"`,
                );
            }
            if (!reachable) invalidLinks.add(link);
        }
    }

    const executions: ModelExecution[] = [];
    const caseSteps = (caseId: string) => (caseById.get(caseId)?.steps ?? []).map((step) => ({ ...step, expects: step.expects.map((e) => ({ ...e })) }));
    const routeBetween = (source: string, target: string): { steps: ModelStep[]; nodes: string[] } | null => {
        const route = shortestRoute(nodes, allEdges, source, target);
        if (route === null) return null;
        return {
            steps: route.flatMap(routeSteps),
            nodes: [source, ...route.map((edge) => edge.target)],
        };
    };
    const makeExecution = (
        sourceTableId: string,
        sourceCaseId: string,
        segments: ModelSegment[],
        usedLinks: number,
        role: string,
    ) => {
        const chainCases = segments.map((segment) => caseById.get(segment.caseId)!);
        const multiRole = (caseById.get(sourceCaseId)?.roles?.length ?? 0) > 1;
        const reqs: string[] = [];
        const tags: string[] = [];
        const epics: string[] = [];
        const features: string[] = [];
        const roles: string[] = [];
        for (const c of chainCases) {
            for (const code of c.reqs) if (!reqs.includes(code)) reqs.push(code);
            for (const tag of c.tags) if (!tags.includes(tag)) tags.push(tag);
            for (const epic of c.epics) if (!epics.includes(epic)) epics.push(epic);
            for (const feature of c.features) if (!features.includes(feature)) features.push(feature);
            for (const role of c.roles) if (!roles.includes(role)) roles.push(role);
        }
        const chainNames = segments.map((segment) => segment.caseId);
        const visitedNodeIds: string[] = [];
        for (const segment of segments) {
            const trail = segment.routeNodes?.length ? segment.routeNodes : [segment.node];
            for (const nodeId of trail) {
                if (!nodeId) continue;
                if (visitedNodeIds[visitedNodeIds.length - 1] !== nodeId) visitedNodeIds.push(nodeId);
            }
            if (visitedNodeIds[visitedNodeIds.length - 1] !== segment.node) visitedNodeIds.push(segment.node);
        }
        const suffix = chainNames.length > 1 ? `__then_${chainNames.slice(1).map(slug).join("_")}` : "";
        const roleSuffix = multiRole && role ? `_for_${slug(role)}` : "";
        const baseName = `test_${slug(sourceCaseId.replace(/\./g, "_"))}${slug(chainCases[0].title ?? "") ? `_${slug(chainCases[0].title)}` : ""}${suffix ? `_${suffix}` : ""}${roleSuffix}`;
        let name = baseName.replace(/[^A-Za-z0-9_]/g, "_");
        if (!name || /^[0-9]/.test(name)) name = `_${name}`;
        let candidate = name;
        let index = 2;
        while (executions.some((e) => e.name === candidate)) candidate = `${name}_${index++}`;
        const title =
            chainNames.length > 1
                ? `${chainCases[0].title} → ${chainNames.slice(1).map((id) => caseById.get(id)?.title ?? id).join(" → ")}`
                : chainCases[0].title;
        const executionRole = role || roles[0] || "user";
        executions.push({
            id: chainNames.join(" → ") + (multiRole && role ? ` [${role}]` : ""),
            name: candidate,
            table: sourceTableId,
            sourceCase: sourceCaseId,
            role: executionRole,
            caseIds: chainNames,
            segments,
            title,
            reqs,
            epics,
            features,
            roles: roles.length ? roles : ["user"],
            tags,
            links: usedLinks,
            path: visitedNodeIds.map((nodeId) => nodeById.get(nodeId)?.title ?? nodeId),
            states: visitedNodeIds.map((nodeId) => ({
                title: nodeById.get(nodeId)?.title ?? nodeId,
                url: nodeById.get(nodeId)?.url ?? "",
            })),
        });
    };
    // Cases reached by at least one valid link run as chain segments, so
    // `standalone: false` is legitimate for them.
    const linkTargets = new Set<string>();
    for (const item of cases) {
        for (const link of item.links ?? []) {
            if (invalidLinks.has(link)) continue;
            for (const caseId of link.cases) linkTargets.add(caseId);
        }
    }
    const expandCase = (
        sourceTableId: string,
        sourceCaseId: string,
        currentCaseId: string,
        currentNode: string,
        segments: ModelSegment[],
        usedLinks: number,
        role: string,
        standalone: boolean,
    ) => {
        const item = caseById.get(currentCaseId)!;
        const links = (item.links ?? []).filter((link) => !invalidLinks.has(link));
        if (!links.length) {
            // A chain source whose links are all invalid falls back to its own
            // execution, unless it opted out of standalone runs.
            if (currentCaseId === sourceCaseId && !standalone) {
                if (!linkTargets.has(currentCaseId)) {
                    problems.push(
                        `${fileLabel}: case "${currentCaseId}" sets standalone: false but is not a link target, so it would produce no test`,
                    );
                }
                return;
            }
            makeExecution(sourceTableId, sourceCaseId, segments, usedLinks, role);
            return;
        }
        for (const link of links) {
            if (usedLinks >= maxLinks) {
                problems.push(`${fileLabel}: link chain from "${sourceCaseId}" exceeds ${maxLinks} redirects at node "${link.node}"`);
                continue;
            }
            for (const targetCaseId of link.cases) {
                const targetCase = caseById.get(targetCaseId);
                const targetTable = tableById.get(targetCase?.table ?? "");
                const routeTarget = targetCase?.route || targetTable?.route || link.node;
                const route = routeBetween(currentNode, routeTarget);
                if (route === null) {
                    problems.push(`${fileLabel}: no route from "${currentNode}" to route node "${routeTarget}" of link target node "${link.node}"`);
                    continue;
                }
                const nextSegments: ModelSegment[] = [
                    ...segments,
                    {
                        node: link.node,
                        caseId: targetCaseId,
                        routeSteps: route.steps.map((s) => ({ ...s, expects: s.expects.map((e) => ({ ...e })) })),
                        routeNodes: [...route.nodes],
                    },
                ];
                if (targetCase?.links?.length) {
                    expandCase(sourceTableId, sourceCaseId, targetCaseId, link.node, nextSegments, usedLinks + 1, role, standalone);
                } else {
                    makeExecution(sourceTableId, sourceCaseId, nextSegments, usedLinks + 1, role);
                }
            }
        }
    };
    for (const table of graphTables) {
        if (!table.node) continue;
        for (const item of cases.filter((c) => c.table === table.id).sort((a, b) => a.num - b.num)) {
            // Role matrix: a multi-role case gets one execution per role.
            const caseRoles = item.roles.length ? item.roles : table.roles;
            const rolesToRun = [...new Set(caseRoles.length ? caseRoles : ["user"])];
            for (const role of rolesToRun) {
                const routeTarget = item.route || table.route || table.node;
                const startRouteEdges = shortestRoute(nodes, allEdges, start, routeTarget) ?? [];
                const startRoute = startRouteEdges.flatMap(routeSteps).map((s) => ({ ...s, expects: s.expects.map((e) => ({ ...e })) }));
                const startRouteNodes =
                    routeTarget === start || startRouteEdges.length
                        ? [start, ...startRouteEdges.map((edge) => edge.target)]
                        : [routeTarget];
                const segments: ModelSegment[] = [
                    {
                        node: table.node,
                        caseId: item.id,
                        routeSteps: startRoute.map((s) => ({ ...s, expects: s.expects.map((e) => ({ ...e })) })),
                        routeNodes: [...startRouteNodes],
                    },
                ];
                const standalone = item.standalone ?? table.standalone ?? true;
                if (item.links?.length) {
                    // A link-target case with outgoing links is an intermediate
                    // segment: it must not start an extra chain of its own.
                    if (standalone === false && linkTargets.has(item.id)) continue;
                    expandCase(table.id, item.id, item.id, table.node, segments, 0, role, standalone);
                }
                else if (standalone) makeExecution(table.id, item.id, segments, 0, role);
                else if (!linkTargets.has(item.id)) {
                    problems.push(
                        `${fileLabel}: case "${item.id}" sets standalone: false but is not a link target, so it would produce no test`,
                    );
                }
            }
        }
    }
    // Page Object keys are merged across every table of a chain (and with the
    // graph transitions). Two tables that declare the same key would silently
    // override each other in the generated spec, so reject such a model.
    const tableKeys = new Map<string, { actions: Set<string>; checks: Set<string> }>();
    for (const table of tables) {
        const actions = new Set<string>();
        const checks = new Set<string>();
        for (const item of cases) {
            if (item.table !== table.id) continue;
            for (const step of item.steps ?? []) {
                actions.add(keyOf(step));
                for (const exp of step.expects ?? []) checks.add(keyOf(exp));
            }
        }
        tableKeys.set(table.id, { actions, checks });
    }
    const graphActionKeys = new Set<string>();
    const graphCheckKeys = new Set<string>();
    for (const edge of allEdges) {
        for (const step of edge.steps ?? []) {
            graphActionKeys.add(keyOf(step));
            for (const exp of step.expects ?? []) graphCheckKeys.add(keyOf(exp));
        }
    }
    for (const table of graphTables) {
        const keys = tableKeys.get(table.id);
        if (!keys) continue;
        for (const key of [...keys.actions].sort()) {
            if (!graphActionKeys.has(key)) continue;
            problems.push(
                `${fileLabel}: action key "${key}" of table "${table.id}" collides with a graph transition step; add an explicit #id to the table step`,
            );
        }
        for (const key of [...keys.checks].sort()) {
            if (!graphCheckKeys.has(key)) continue;
            problems.push(
                `${fileLabel}: check key "${key}" of table "${table.id}" collides with a graph transition expectation; add an explicit #id to the expectation`,
            );
        }
    }
    graph.routes = Object.fromEntries([...routes.entries()].map(([id, route]) => [id, route.map((edge) => edge.id)]));
    graph.startUrl = nodeById.get(start)?.url ?? "";
    graph.edgeSteps = flatSteps.map(({ step }) => ({ text: step.text, id: step.id ?? "", data: step.data ?? null }));
    return { problems, graph, executions };
}

/// Page Object module id of the state graph: its transition (route) actions.
export function graphPageId(graph: { id: string }): string {
    return `${graph.id}_graph`;
}

/// Graphs of a model. Falls back to the single `model.graph` of 0.3.0 models.
export function modelGraphs(model: { graph?: ModelGraph; graphs?: ModelGraph[] } | null | undefined): ModelGraph[] {
    if (Array.isArray(model?.graphs) && model.graphs.length) return model.graphs;
    return model?.graph ? [model.graph] : [];
}

/// The graph that owns a table: resolved via `table.graph`, with the single
/// legacy `model.graph` fallback for 0.3.0 models.
export function graphForTable(
    model: { graph?: ModelGraph; graphs?: ModelGraph[] } | null | undefined,
    table: ModelTable | null | undefined,
): ModelGraph | undefined {
    const graphs = modelGraphs(model);
    if (!graphs.length) return undefined;
    if (table?.graph) return graphs.find((graph) => graph.id === table.graph);
    if (graphs.length === 1) return graphs[0];
    return undefined;
}

/// Graph Page Object reference of a case: resolves the case table and its
/// graph so gates do not duplicate the `route.graph → table.graph → model.graph`
/// fallback.
export function graphPageForCase(
    model: { graph?: ModelGraph; graphs?: ModelGraph[]; tables?: ModelTable[]; tc?: ModelCase[] } | null | undefined,
    caseId: string,
): { graphId: string | null; pageId: string | null } {
    const caseItem = model?.tc?.find((item) => item.id === caseId);
    const table = caseItem ? model?.tables?.find((item) => item.id === caseItem.table) : undefined;
    if (table && !table.node && !table.graph) return { graphId: null, pageId: null };
    const graphId =
        table?.graph ?? model?.graph?.id ?? (model?.graphs?.length === 1 ? model.graphs[0].id : null);
    return { graphId, pageId: graphId ? graphPageId({ id: graphId }) : null };
}

/// States of a case: every node traversed by its executions (start, route
/// nodes and the table node), with a fallback to the table states of legacy
/// tables. Gates use this single source instead of `table.states`.
export function caseStates(
    model: { tables?: ModelTable[]; tc?: ModelCase[]; executions?: ModelExecution[] } | null | undefined,
    caseId: string,
): ModelState[] {
    const states: ModelState[] = [];
    const seen = new Set<string>();
    const add = (state: ModelState) => {
        const key = `${state.title}\u0000${state.url}`;
        if (seen.has(key)) return;
        seen.add(key);
        states.push(state);
    };
    for (const execution of model?.executions ?? []) {
        const runsCase =
            execution.sourceCase === caseId ||
            (execution.caseIds ?? []).includes(caseId) ||
            (execution.segments ?? []).some((segment) => segment.caseId === caseId);
        if (!runsCase) continue;
        for (const state of execution.states ?? []) add(state);
    }
    const caseItem = model?.tc?.find((item) => item.id === caseId);
    const table = caseItem ? model?.tables?.find((item) => item.id === caseItem.table) : undefined;
    if (!states.length) {
        for (const state of table?.states ?? []) add(state);
    }
    for (const screen of [...(table?.screens ?? []), ...(caseItem?.screens ?? [])]) {
        add({ title: String(screen), url: String(screen) });
    }
    return states;
}

/// Route-step keys required by every case: each segment of each execution
/// that runs the case contributes its transition steps. These keys live in
/// the graph Page Object, not in the table Page Object, so every gate has to
/// check both before it may call a case automated.
export interface RouteKeys {
    actions: string[];
    checks: string[];
    /// Id of the graph Page Object owner (`table.graph`), `null` for legacy tables.
    graph: string | null;
    /// Module id of the graph Page Object (`<graph>_graph`), resolved by `graphPageForCase`.
    pageId: string | null;
}

export function routeKeysByCase(model: TestModel): Map<string, RouteKeys> {
    const collected = new Map<string, { actions: Set<string>; checks: Set<string>; graph: string | null; pageId: string | null }>();
    for (const execution of model.executions ?? []) {
        for (const segment of execution.segments ?? []) {
            const entry = collected.get(segment.caseId) ?? {
                actions: new Set<string>(),
                checks: new Set<string>(),
                graph: null,
                pageId: null,
            };
            const ref = graphPageForCase(model, segment.caseId);
            if (ref.graphId) entry.graph = ref.graphId;
            if (ref.pageId) entry.pageId = ref.pageId;
            for (const step of segment.routeSteps ?? []) {
                entry.actions.add(keyOf(step));
                for (const exp of step.expects ?? []) entry.checks.add(keyOf(exp));
            }
            collected.set(segment.caseId, entry);
        }
    }
    const out = new Map<string, RouteKeys>();
    for (const [caseId, entry] of collected) {
        out.set(caseId, {
            actions: [...entry.actions].sort(),
            checks: [...entry.checks].sort(),
            graph: entry.graph,
            pageId: entry.pageId,
        });
    }
    return out;
}

export { _shortestRouteForTests };
const _shortestRouteForTests = shortestRoute;
