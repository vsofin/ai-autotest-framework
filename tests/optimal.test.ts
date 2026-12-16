import assert from "node:assert/strict";
import test from "node:test";

import { analyzeOptimal, caseElements } from "../src/optimal.js";
import type { ProjectConfig, UtrObligationConfig } from "../src/types.js";

// Russian requirement text: the prohibition is extracted by the project
// patterns, and the proving case mentions it only in Russian.
const CODE = "STUDENTS-LIST-01";
const requirements = new Map<string, any>([
    [CODE, { kind: "UI", text: "Гость не может открыть раздел «Ученики»." }],
]);
const item = {
    id: "tc1",
    reqs: [CODE],
    steps: [{ text: "открыть раздел /students", expects: [{ text: "доступ запрещён" }] }],
};
const element = `obl:${CODE}:negative`;

const EXTRACTION: UtrObligationConfig = {
    negativePatterns: [/(?<![\p{L}\p{N}_])не\s+может(?![\p{L}\p{N}_])/iu],
};
const EXTRACTION_AND_SIGNAL: UtrObligationConfig = {
    ...EXTRACTION,
    negativeSignalPattern: /доступ\s+запрещ|недоступн/iu,
};

// The minimal-set analysis reads only `config.utr`, so a partial stub is enough.
const asConfig = (utr: UtrObligationConfig): ProjectConfig => ({ utr }) as unknown as ProjectConfig;

test("case elements honor the utr signal patterns of the project config", () => {
    const { elements } = caseElements(item, {
        requirements,
        deferred: null,
        config: asConfig(EXTRACTION_AND_SIGNAL),
    });
    assert.ok(elements.has(element));
});

test("case elements fall back to the built-in signal patterns", () => {
    // Extraction is configured, the signal pattern is not: the English default
    // cannot prove a Russian case, so the obligation stays open.
    const { elements } = caseElements(item, {
        requirements,
        deferred: null,
        config: asConfig(EXTRACTION),
    });
    assert.ok(elements.has(`req:${CODE}`));
    assert.equal(elements.has(element), false);
});

test("minimal-set report does not list a covered obligation as a gap", () => {
    const report = analyzeOptimal({
        requirements,
        model: { tc: [item] },
        config: asConfig(EXTRACTION_AND_SIGNAL),
    });
    assert.deepEqual(report.gaps, []);
    assert.deepEqual(report.elements[element], ["tc1"]);
});

test("minimal-set report lists an unproved obligation as a gap", () => {
    const report = analyzeOptimal({
        requirements,
        model: { tc: [item] },
        config: asConfig(EXTRACTION),
    });
    assert.deepEqual(
        report.gaps.map((gap) => gap.element),
        [element],
    );
});
