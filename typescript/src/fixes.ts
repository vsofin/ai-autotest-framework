// Safe autofixes for text models (atf parse --fix-standalone).

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CASE_HEADER_RE = /^##\s+tc(\d+)(?::.*)?$/;
const TABLE_RE = /^#\s+table:\s*(.+)$/;
const NODE_RE = /^node:\s*(.+)$/i;
const LINK_RE = /^->\s*link:\s*(.+)$/;
const STANDALONE_RE = /^standalone:\s*(.*)$/i;
const LINK_ONLY_RE = /^(?:link-only|link_only):\s*(.*)$/i;

function truthy(value: string): boolean {
    return ["true", "yes", "on", "1"].includes(value.trim().toLowerCase());
}

function falsy(value: string): boolean {
    return ["false", "no", "off", "0"].includes(value.trim().toLowerCase());
}

interface CaseDoc {
    num: number;
    header: number;
    standalone: boolean | null;
    /// Line indexes of every standalone: / link-only: line of this case.
    standaloneLines: number[];
}

export interface FixStandaloneOptions {
    /// Called after files are written; false restores every touched file.
    validate?: (changed: readonly string[]) => boolean;
}

/// Insert standalone: false into link-target cases that would run standalone.
/// Explicit standalone: true is replaced, the link_only alias is honoured, and
/// duplicate standalone lines collapse to one. Links without an explicit case
/// list target every case attached to the link node. Returns the list of
/// changed case ids; files are rewritten only when needed.
export function fixStandaloneTargets(directory: string, options: FixStandaloneOptions = {}): string[] {
    if (!existsSync(directory)) return [];
    const files = readdirSync(directory)
        .filter((name) => name.endsWith(".model.md"))
        .sort()
        .map((name) => join(directory, name));
    const documents: Array<{
        path: string;
        original: string;
        lines: string[];
        table: string;
        node: string;
        tableStandalone: boolean | null;
        cases: CaseDoc[];
    }> = [];
    const links: Array<{ node: string; cases: string[] }> = [];

    for (const file of files) {
        const original = readFileSync(file, "utf8");
        const lines = original.replace(/\r\n?/g, "\n").split("\n");
        if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
        let table = "";
        let node = "";
        let tableStandalone: boolean | null = null;
        const cases: CaseDoc[] = [];
        let current: CaseDoc | null = null;
        lines.forEach((raw, index) => {
            const trimmed = raw.trim();
            if (trimmed.startsWith("# ")) {
                const match = TABLE_RE.exec(trimmed);
                if (match) table = match[1].trim();
                return;
            }
            if (trimmed.startsWith("## ")) {
                const match = CASE_HEADER_RE.exec(trimmed);
                current = match
                    ? { num: Number(match[1]), header: index, standalone: null, standaloneLines: [] }
                    : null;
                if (current) cases.push(current);
                return;
            }
            const standaloneMatch = STANDALONE_RE.exec(trimmed);
            const linkOnlyMatch = LINK_ONLY_RE.exec(trimmed);
            if (!current) {
                if (standaloneMatch) {
                    if (truthy(standaloneMatch[1])) tableStandalone = true;
                    else if (falsy(standaloneMatch[1])) tableStandalone = false;
                } else if (linkOnlyMatch) {
                    if (truthy(linkOnlyMatch[1])) tableStandalone = false;
                    else if (falsy(linkOnlyMatch[1])) tableStandalone = true;
                } else {
                    const nodeMatch = NODE_RE.exec(trimmed);
                    if (nodeMatch) node = nodeMatch[1].trim();
                }
                return;
            }
            if (trimmed.startsWith("- ")) return;
            if (trimmed.startsWith("->")) {
                const match = LINK_RE.exec(trimmed);
                if (match && table) {
                    const rawLink = match[1];
                    const pipe = rawLink.indexOf("|");
                    const targetNode = (pipe >= 0 ? rawLink.slice(0, pipe) : rawLink).trim();
                    const casesPart = pipe >= 0 ? rawLink.slice(pipe + 1) : "";
                    const cases = casesPart
                        .split(",")
                        .map((item) => item.trim())
                        .filter(Boolean);
                    if (targetNode) links.push({ node: targetNode, cases });
                }
                return;
            }
            if (standaloneMatch) {
                const value = standaloneMatch[1];
                current.standaloneLines.push(index);
                if (truthy(value)) current.standalone = true;
                else if (falsy(value)) current.standalone = false;
            } else if (linkOnlyMatch) {
                const value = linkOnlyMatch[1];
                current.standaloneLines.push(index);
                if (truthy(value)) current.standalone = false;
                else if (falsy(value)) current.standalone = true;
            }
        });
        documents.push({ path: file, original, lines, table, node, tableStandalone, cases });
    }

    const casesByNode = new Map<string, string[]>();
    for (const document of documents) {
        if (!document.table || !document.node) continue;
        const ids = casesByNode.get(document.node) ?? [];
        for (const item of document.cases) ids.push(document.table + ".tc" + String(item.num));
        casesByNode.set(document.node, ids);
    }
    const targets = new Set<string>();
    for (const link of links) {
        const ids = link.cases.length ? link.cases : casesByNode.get(link.node) ?? [];
        for (const id of ids) targets.add(id);
    }

    const changed: string[] = [];
    const written: Array<{ path: string; original: string }> = [];
    for (const document of documents) {
        if (!document.table) continue;
        const lines = [...document.lines];
        let dirty = false;
        for (const item of [...document.cases].sort((a, b) => b.header - a.header)) {
            const caseId = document.table + ".tc" + String(item.num);
            if (!targets.has(caseId)) continue;
            const effective = item.standalone ?? document.tableStandalone ?? true;
            if (!effective) continue;
            const indexes = [...item.standaloneLines].sort((a, b) => a - b);
            if (!indexes.length) {
                lines.splice(item.header + 1, 0, "standalone: false");
            } else {
                const keep = indexes[indexes.length - 1];
                lines[keep] = "standalone: false";
                for (const index of indexes.slice(0, -1).reverse()) lines.splice(index, 1);
            }
            dirty = true;
            changed.push(caseId);
        }
        if (dirty) {
            writeFileSync(document.path, lines.join("\n").replace(/\n+$/, "") + "\n", "utf8");
            written.push({ path: document.path, original: document.original });
        }
    }
    changed.sort();
    if (options.validate && changed.length && !options.validate(changed)) {
        for (const file of written) writeFileSync(file.path, file.original, "utf8");
        return [];
    }
    return changed;
}
