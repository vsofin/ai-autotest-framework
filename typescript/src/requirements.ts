// Portable parser of UTR requirements from Markdown tables (`docs/requirements/`).
//
// Supports tables both with 5 columns (`Code | Requirement | Role | Screen | Check`)
// and with a 6th column (`Visibility`). Project-agnostic.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { compareCodePoints, normalizeEol } from "./text.js";
import type { EpicCatalog, EpicCatalogEntry, RequirementDocument, RequirementRecord } from "./types.js";

export const REQUIREMENT_CODE = /^([A-Z][A-Z0-9]*)-([A-Z][A-Z0-9_]*)-(\d{2,})$/;
const CODE_CELL = /^`([A-Z][A-Z0-9]*-[A-Z][A-Z0-9_]*-\d{2,})`$/;

export function parseRequirementCode(code: string): { epic: string; feature: string; number: string } | null {
    const match = REQUIREMENT_CODE.exec(String(code ?? "").trim());
    if (!match) return null;
    return { epic: match[1], feature: match[2], number: match[3] };
}

export const epicOf = (code: string): string => parseRequirementCode(code)?.epic ?? "";
export const featureOf = (code: string): string => parseRequirementCode(code)?.feature ?? "";

/// Catalog of epics and features from `docs/requirements/index.md`.
/// Line format: `| Epic | `CODE` | `CODE` Name, `CODE` Name |`.
export function readEpicCatalog(indexPath: string): EpicCatalog {
    const epics = new Map<string, EpicCatalogEntry>();
    if (!existsSync(indexPath)) return { epics };
    for (const line of readFileSync(indexPath, "utf8").split(/\r?\n/)) {
        if (!line.startsWith("|")) continue;
        const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
        if (cells.length < 3) continue;
        const codeMatch = /^`([A-Z][A-Z0-9]*)`$/.exec(cells[1]);
        if (!codeMatch) continue;
        const code = codeMatch[1];
        const name = cells[0].replace(/^`|`$/g, "").trim();
        // The "Requirements files" table (`| `access.md` | `ACCESS` | ... |`) must not
        // overwrite epics.
        if (/\.md$/i.test(name) || epics.has(code)) continue;
        const features = new Map<string, string>();
        for (const chunk of cells[2].split(",")) {
            const match = /`([A-Z][A-Z0-9_]*)`\s*(.*)$/.exec(chunk.trim());
            if (!match) continue;
            features.set(match[1], match[2].trim() || match[1]);
        }
        epics.set(code, { code, name, features });
    }
    return { epics };
}

/// Read the requirements documents recursively in a stable order.
export function readRequirementDocuments(
    dir: string,
    { catalog }: { catalog?: EpicCatalog } = {},
): RequirementDocument[] {
    if (!existsSync(dir)) return [];
    const epicCatalog = catalog ?? readEpicCatalog(join(dir, "index.md"));
    const documents: RequirementDocument[] = [];
    const walk = (current: string) => {
        const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
            compareCodePoints(a.name, b.name),
        );
        for (const entry of entries) {
            const full = join(current, entry.name);
            if (entry.isDirectory()) {
                walk(full);
                continue;
            }
            if (!entry.name.endsWith(".md") || entry.name === "index.md") continue;
            const markdown = normalizeEol(readFileSync(full, "utf8"));
            const file = relative(dir, full).split(sep).join("/");
            const requirements: RequirementRecord[] = [];
            let title = entry.name.replace(/\.md$/, "");
            let section = "";
            let inFence = false;
            let lineNumber = 0;
            for (const line of markdown.split(/\r?\n/)) {
                lineNumber += 1;
                if (/^\s*(?:```|~~~)/.test(line)) {
                    inFence = !inFence;
                    continue;
                }
                if (inFence) continue;
                if (line.startsWith("# ") && title === entry.name.replace(/\.md$/, "")) {
                    title = line.slice(2).trim();
                    continue;
                }
                if (/^#{2,3}\s/.test(line)) {
                    section = line.trim();
                    continue;
                }
                if (!line.startsWith("|")) continue;
                const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
                if (cells.length < 5) continue;
                const match = CODE_CELL.exec(cells[0]);
                if (!match) continue;
                const code = match[1];
                const parsed = parseRequirementCode(code);
                if (!parsed) continue;
                const epic = epicCatalog.epics.get(parsed.epic);
                const featureName = epic?.features.get(parsed.feature) ?? parsed.feature;
                requirements.push({
                    code,
                    epic: parsed.epic,
                    feature: parsed.feature,
                    epicName: epic?.name ?? parsed.epic,
                    featureName,
                    text: cells[1],
                    role: cells[2],
                    screen: cells[3],
                    kind: cells[4].replace(/`/g, ""),
                    visibility: cells[5] ? cells[5].replace(/`/g, "") : undefined,
                    file,
                    section,
                    line: lineNumber,
                });
            }
            if (!requirements.length) continue;
            const epicCodes = [...new Set(requirements.map((item) => item.epic))];
            const features = [...new Set(requirements.map((item) => item.feature))];
            documents.push({
                file,
                title,
                markdown,
                epic: epicCodes.length === 1 ? epicCodes[0] : null,
                features,
                requirements,
            });
        }
    };
    walk(dir);
    return documents;
}

/// Read the flat requirements map `Map<code, RequirementRecord>`.
export function readRequirements(
    dir: string,
    { catalog, problems }: { catalog?: EpicCatalog; problems?: string[] } = {},
): Map<string, RequirementRecord> {
    const map = new Map<string, RequirementRecord>();
    const duplicates: string[] = [];
    for (const doc of readRequirementDocuments(dir, { catalog })) {
        for (const req of doc.requirements) {
            const previous = map.get(req.code);
            if (previous) {
                duplicates.push(
                    `${req.code}: duplicate requirement declared in ${previous.file}:${previous.line ?? "?"} and ${req.file}:${req.line ?? "?"}`,
                );
            }
            map.set(req.code, req);
        }
    }
    if (duplicates.length) {
        // Without a problems channel a duplicate code would silently resolve to
        // the last declaration and produce wrong coverage/traceability data.
        if (!problems) throw new Error(duplicates.join("; "));
        problems.push(...duplicates);
    }
    return map;
}

/// Deferred epics (`deferred.json`): `{ epics: ["ADMIN"] }`.
export function readDeferred(path: string | undefined): Set<string> {
    if (!path || !existsSync(path)) return new Set();
    const data = JSON.parse(readFileSync(path, "utf8")) as { epics?: unknown };
    return new Set(Array.isArray(data?.epics) ? data.epics.map((e) => String(e)) : []);
}

/// Registry of retired codes (`retired.json`): `{ codes: [{ code, reason }] }`.
export function readRetired(path: string | undefined): Map<string, string> {
    if (!path || !existsSync(path)) return new Map();
    const data = JSON.parse(readFileSync(path, "utf8")) as { codes?: Array<{ code?: string; reason?: string }> };
    return new Map(
        (data?.codes ?? [])
            .filter((item): item is { code: string; reason?: string } => Boolean(item?.code))
            .map((item) => [String(item.code), String(item.reason ?? "")]),
    );
}

/// Check retired-code consistency with the requirements and the model.
export function checkRetiredCodes(
    retired: Map<string, string>,
    requirements: Map<string, RequirementRecord>,
    cases: ReadonlyArray<{ id: string; reqs: string[] }>,
): string[] {
    const problems: string[] = [];
    for (const code of retired.keys()) {
        if (requirements.has(code)) {
            problems.push(`retired code ${code} is declared in the requirements again`);
        }
    }
    for (const item of cases) {
        for (const code of item.reqs) {
            if (retired.has(code)) {
                problems.push(`retired code ${code} is still referenced by case ${item.id}`);
            }
        }
    }
    return problems;
}

/// Extract technical notes `### CODE · ...` from a requirements markdown document.
export function extractTechNotes(markdown: string): Map<string, string> {
    const map = new Map<string, string>();
    const lines = markdown.split(/\r?\n/);
    let currentCodes: string[] = [];
    let buf: string[] = [];

    const flush = () => {
        const body = buf.join("\n").trim();
        if (currentCodes.length && body) {
            for (const code of currentCodes) {
                const prev = map.get(code);
                map.set(code, prev ? `${prev}\n\n${body}` : body);
            }
        }
        currentCodes = [];
        buf = [];
    };

    const expandCodes = (header: string): string[] => {
        const codes: string[] = [];
        for (const m of header.matchAll(/([A-Z][A-Z0-9]*-[A-Z][A-Z0-9_]*-)(\d{2,})[…–-](\d+)/g)) {
            const prefix = m[1];
            const start = Number(m[2]);
            const end = Number(m[3]);
            const width = m[2].length;
            if (end >= start && end - start <= 30) {
                for (let n = start; n <= end; n++) {
                    codes.push(`${prefix}${String(n).padStart(width, "0")}`);
                }
            }
        }
        for (const m of header.matchAll(/\b([A-Z][A-Z0-9]*-[A-Z][A-Z0-9_]*-\d{2,})\b/g)) {
            if (REQUIREMENT_CODE.test(m[1]) && !codes.includes(m[1])) codes.push(m[1]);
        }
        return codes;
    };

    for (const line of lines) {
        if (/^###\s+/.test(line)) {
            flush();
            currentCodes = expandCodes(line.slice(4));
            continue;
        }
        if (/^##\s+/.test(line)) {
            flush();
            continue;
        }
        if (currentCodes.length) buf.push(line);
    }
    flush();
    return map;
}