// State graph support for the ATF text model.
//
// A graph file (`*.graph.md`) declares state nodes (URL templates) and explicit
// transitions. Menu transitions are synthesized from node `menu` labels. Tables
// attach to nodes with `node:` + `kind: positive|negative`. Scenario links
// (`-> link: node | table.tcN, ...`) expand branches; link chains are limited
// to two redirects.

import { keyOf, resolveKeys, slug } from "./keys.js";
import { parseDataToken, splitDataSuffix, splitExplicitId } from "./text-model.js";
import type {
    ModelCase,
    ModelEdge,
    ModelExecution,
    ModelGraph,
    ModelLink,
    ModelNode,
    ModelSegment,
    ModelStep,
    ModelTable,
    TestModel,
} from "./types.js";

export const MAX_LINKS = 2;
export const TABLE_KINDS = ["positive", "negative"] as const;
const GRAPH_ID_RE = /^[a-z0-9]+([._-][a-z0-9]+)*$/;

export interface ParsedGraph {
    graph: ModelGraph | null;
    problems: string[];
}

export function parseGraphFile(source: string, fileLabel: string): ParsedGraph {
    const problems: string[] = [];
    let graphId = "";
    let start = "";
    let afterAuth = "";
    const nodes: ModelNode[] = [];
    const edges: ModelEdge[] = [];
    let currentNode: ModelNode | null = null;
    let currentEdge: (ModelEdge & { steps: Array<ModelStep & { override?: string | null; line?: number }> }) | null = null;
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
                currentNode = { id: itemId, title: itemId, url: "", menu: "", menuSource: null, start: false, afterAuth: false, line: i + 1 };
                nodes.push(currentNode);
                currentEdge = null;
            } else {
                if (!GRAPH_ID_RE.test(itemId)) problems.push(`${where}: invalid edge id "${itemId}"`);
                currentEdge = { id: itemId, source: "", target: "", steps: [], line: i + 1 };
                edges.push(currentEdge);
                currentNode = null;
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
            else if (key === "menu-source" || key === "menusource") currentNode.menuSource = boolValue(value);
            else if (key === "start") currentNode.start = boolValue(value);
            else if (key === "after-auth" || key === "afterauth") currentNode.afterAuth = boolValue(value);
            else problems.push(`${where}: unknown node field "${key}"`);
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
                const data = rawData !== null ? parseDataToken(rawData, where, problems) : null;
                currentEdge.steps.push({ text, override: id, data, expects: [], line: i + 1 });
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
            else problems.push(`${where}: unknown graph field "${key}"`);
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
): { problems: string[]; graph: ModelGraph; executions: ModelExecution[] } {
    const problems: string[] = [];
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
        table.states = [{ title: node.title || nodeId, url: node.url }];
        table.path = [node.title || nodeId];
        tablesByNode.get(nodeId)!.push(table);
        graphTables.push(table);
    }
    if (tablesByNode.get(start)?.length) {
        problems.push(`${fileLabel}: start node "${start}" must have no decision tables`);
    }
    for (const [nodeId, nodeTables] of tablesByNode) {
        if (!nodeTables.length) continue;
        const kinds = new Set(nodeTables.map((t) => t.kind));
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
                        text: `открыть в главном меню раздел ${label}`,
                        id: `open-menu-${target.id}`,
                        data: null,
                        expects: [],
                    },
                ],
                auto: true,
                order: order++,
            });
        }
    }
    const allEdges = [...explicitEdges, ...autoEdges];
    const flatSteps = allEdges.flatMap((edge) => edge.steps.map((step) => ({ step, edge })));
    const resolved = resolveKeys(
        flatSteps.map(({ step }) => ({ text: step.text, override: (step as any).override ?? step.id ?? null })),
    );
    for (const problem of resolved.problems) problems.push(`${fileLabel}: ${problem}`);
    flatSteps.forEach(({ step }, index) => {
        step.id = resolved.keys[index];
    });
    graph.edges = allEdges;

    for (const edge of allEdges) {
        if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) {
            problems.push(`${fileLabel}: edge "${edge.id}" refers to an unknown node`);
        }
    }

    const routes = new Map<string, ModelEdge[]>();
    for (const node of nodes) {
        const route = shortestRoute(nodes, allEdges, start, node.id);
        if (route === null) {
            if (tablesByNode.get(node.id)?.length) {
                problems.push(`${fileLabel}: node "${node.id}" is unreachable from start node "${start}"`);
            }
            routes.set(node.id, []);
        } else routes.set(node.id, route);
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
                    problems.push(`${fileLabel}: case "${item.id}" links to unknown case "${caseId}"`);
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
            if (!resolvedCases.length) invalidLinks.add(link);
            if (shortestRoute(nodes, allEdges, caseNode.get(item.id) ?? "", link.node) === null) {
                problems.push(
                    `${fileLabel}: case "${item.id}" cannot reach link target node "${link.node}" from "${caseNode.get(item.id) ?? ""}"`,
                );
                invalidLinks.add(link);
            }
        }
    }

    const executions: ModelExecution[] = [];
    const caseSteps = (caseId: string) => (caseById.get(caseId)?.steps ?? []).map((step) => ({ ...step, expects: step.expects.map((e) => ({ ...e })) }));
    const routeStepsBetween = (source: string, target: string): ModelStep[] | null => {
        const route = shortestRoute(nodes, allEdges, source, target);
        if (route === null) return null;
        return route.flatMap(routeSteps);
    };
    const makeExecution = (sourceTableId: string, sourceCaseId: string, segments: ModelSegment[], usedLinks: number) => {
        const chainCases = segments.map((segment) => caseById.get(segment.caseId)!);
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
        const suffix = chainNames.length > 1 ? `__then_${chainNames.slice(1).map(slug).join("_")}` : "";
        const baseName = `test_${slug(sourceCaseId.replace(/\./g, "_"))}${slug(chainCases[0].title ?? "") ? `_${slug(chainCases[0].title)}` : ""}${suffix ? `_${suffix}` : ""}`;
        let name = baseName.replace(/[^A-Za-z0-9_]/g, "_");
        if (!name || /^[0-9]/.test(name)) name = `_${name}`;
        let candidate = name;
        let index = 2;
        while (executions.some((e) => e.name === candidate)) candidate = `${name}_${index++}`;
        const title =
            chainNames.length > 1
                ? `${chainCases[0].title} → ${chainNames.slice(1).map((id) => caseById.get(id)?.title ?? id).join(" → ")}`
                : chainCases[0].title;
        executions.push({
            id: chainNames.join(" → "),
            name: candidate,
            table: sourceTableId,
            sourceCase: sourceCaseId,
            caseIds: chainNames,
            segments,
            title,
            reqs,
            epics,
            features,
            roles: roles.length ? roles : ["user"],
            tags,
            links: usedLinks,
            path: segments.map((s) => nodeById.get(s.node)?.title ?? s.node),
            states: segments.map((s) => ({ title: nodeById.get(s.node)?.title ?? s.node, url: nodeById.get(s.node)?.url ?? "" })),
        });
    };
    const expandCase = (
        sourceTableId: string,
        sourceCaseId: string,
        currentCaseId: string,
        currentNode: string,
        segments: ModelSegment[],
        usedLinks: number,
    ) => {
        const item = caseById.get(currentCaseId)!;
        const links = (item.links ?? []).filter((link) => !invalidLinks.has(link));
        if (!links.length) {
            makeExecution(sourceTableId, sourceCaseId, segments, usedLinks);
            return;
        }
        for (const link of links) {
            if (usedLinks >= MAX_LINKS) {
                problems.push(`${fileLabel}: link chain from "${sourceCaseId}" exceeds ${MAX_LINKS} redirects at node "${link.node}"`);
                continue;
            }
            const steps = routeStepsBetween(currentNode, link.node);
            if (steps === null) {
                problems.push(`${fileLabel}: no route from "${currentNode}" to link target node "${link.node}"`);
                continue;
            }
            for (const targetCaseId of link.cases) {
                const nextSegments: ModelSegment[] = [
                    ...segments,
                    { node: link.node, caseId: targetCaseId, routeSteps: steps.map((s) => ({ ...s, expects: s.expects.map((e) => ({ ...e })) })) },
                ];
                const targetCase = caseById.get(targetCaseId)!;
                if (targetCase.links?.length) {
                    expandCase(sourceTableId, sourceCaseId, targetCaseId, link.node, nextSegments, usedLinks + 1);
                } else {
                    makeExecution(sourceTableId, sourceCaseId, nextSegments, usedLinks + 1);
                }
            }
        }
    };
    for (const table of graphTables) {
        if (!table.node) continue;
        const startRoute = (routes.get(table.node) ?? []).flatMap(routeSteps).map((s) => ({ ...s, expects: s.expects.map((e) => ({ ...e })) }));
        for (const item of cases.filter((c) => c.table === table.id).sort((a, b) => a.num - b.num)) {
            const segments: ModelSegment[] = [{ node: table.node, caseId: item.id, routeSteps: startRoute.map((s) => ({ ...s, expects: s.expects.map((e) => ({ ...e })) })) }];
            if (item.links?.length) expandCase(table.id, item.id, item.id, table.node, segments, 0);
            else makeExecution(table.id, item.id, segments, 0);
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
export function graphPageId(graph: ModelGraph): string {
    return `${graph.id}_graph`;
}

/// Route-step keys required by every case: each segment of each execution
/// that runs the case contributes its transition steps. These keys live in
/// the graph Page Object, not in the table Page Object, so every gate has to
/// check both before it may call a case automated.
export function routeKeysByCase(model: TestModel): Map<string, { actions: string[]; checks: string[] }> {
    const collected = new Map<string, { actions: Set<string>; checks: Set<string> }>();
    for (const execution of model.executions ?? []) {
        for (const segment of execution.segments ?? []) {
            const entry = collected.get(segment.caseId) ?? { actions: new Set<string>(), checks: new Set<string>() };
            for (const step of segment.routeSteps ?? []) {
                entry.actions.add(keyOf(step));
                for (const exp of step.expects ?? []) entry.checks.add(keyOf(exp));
            }
            collected.set(segment.caseId, entry);
        }
    }
    const out = new Map<string, { actions: string[]; checks: string[] }>();
    for (const [caseId, entry] of collected) {
        out.set(caseId, { actions: [...entry.actions].sort(), checks: [...entry.checks].sort() });
    }
    return out;
}

export { _shortestRouteForTests };
const _shortestRouteForTests = shortestRoute;
