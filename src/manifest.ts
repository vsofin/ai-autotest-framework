// Requirements and test-case manifest for admin UIs and generated docs.
//
// Sources: the requirements documents (`*.md`) and the text model
// (`*.model.md`). The manifest is deterministic: it has no `generatedAt`, and
// file and requirement order follow the repository. The JSON file is a
// read-only projection, so consumers do not have to parse Markdown at runtime.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { diffLine, sameText } from "./text.js";
import { readEpicCatalog, readRequirementDocuments } from "./requirements.js";
import { loadModel } from "./model-view.js";
import { optionString, parseCliOptions } from "./cli-options.js";
import type { ProjectConfig } from "./types.js";

/// Build the manifest: documents, requirements, and model cases.
export function buildRequirementsManifest(config: ProjectConfig) {
    const catalog = readEpicCatalog(config.paths.requirementsIndex);
    const documents = readRequirementDocuments(config.paths.requirementsDir, { catalog });
    const requirements = documents.flatMap((doc) => doc.requirements);
    const { model } = loadModel(config);
    const cases = model.tc.map((item) => ({
        tc: item.id,
        table: item.table,
        title: item.title,
        epics: item.epics,
        features: item.features,
        reqs: item.reqs,
        roles: item.roles,
        steps: item.steps,
    }));
    return { version: 1, documents, requirements, cases };
}

/// Write the manifest JSON with a trailing newline.
export function writeRequirementsManifest(manifest: unknown, outPath: string): void {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

/// CLI command `manifest`: write the file, or only compare it with `--check`.
export function manifestCommand(config: ProjectConfig, argv: readonly string[]): number {
    const options = parseCliOptions(argv);
    const outPath = resolve(optionString(options, "out") ?? (config.paths.manifestJson as string));
    const manifest = buildRequirementsManifest(config);
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    if (options.get("check") === true) {
        const actual = existsSync(outPath) ? readFileSync(outPath, "utf8") : null;
        if (!sameText(actual, text)) {
            console.error(`Manifest is stale: ${outPath}. Run \`atf manifest\`.`);
            const line = diffLine(actual, text);
            if (line) console.error(`  ${line}`);
            return 1;
        }
        console.log(`Manifest is up to date: ${outPath}`);
        return 0;
    }
    writeRequirementsManifest(manifest, outPath);
    console.log(
        `Manifest: documents ${manifest.documents.length}, requirements ${manifest.requirements.length}, ` +
            `cases ${manifest.cases.length} → ${outPath}`,
    );
    return 0;
}