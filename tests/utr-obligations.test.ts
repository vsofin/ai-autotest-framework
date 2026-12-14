import assert from "node:assert/strict";
import test from "node:test";

import {
    evaluateObligations,
    extractObligations,
    obligationSignal,
} from "../src/utr-obligations.js";

test("English requirement text yields a negative obligation", () => {
    const obligations = extractObligations("A guest cannot open the admin page.");
    assert.equal(obligations.length, 1);
    assert.equal(obligations[0].kind, "negative");
});

test("boundary cues are extracted from ranges and limits", () => {
    const obligations = extractObligations("The name length is from 2 to 40 characters.");
    assert.ok(obligations.some((item) => item.kind === "boundary"));
});

test("branch cues are extracted from alternatives", () => {
    const obligations = extractObligations('The page shows "Accepted" or "Returned".');
    assert.ok(obligations.some((item) => item.kind === "branches"));
});

test("obligationSignal matches a proving case", () => {
    const obligations = extractObligations("A guest cannot open the admin page.");
    const signal = obligationSignal(obligations[0], "the access denied page is visible");
    assert.equal(signal, true);
});

test("evaluateObligations marks covered and uncovered obligations", () => {
    const obligations = extractObligations("A guest cannot open the admin page.");
    const cases = [
        {
            title: "Denied access",
            steps: [{ text: "open the admin page", expects: [{ text: "access is denied" }] }],
        },
    ];
    const result = evaluateObligations(obligations, cases, "AUTH-LOGIN-01");
    assert.equal(result.length, 1);
    assert.equal(result[0].covered, true);
});

test("custom patterns replace the defaults for another language", () => {
    const config = {
        negativePatterns: [/verboten/iu],
        boundaryPatterns: [],
    };
    const obligations = extractObligations("Das Oeffnen der Seite ist verboten.", config);
    assert.equal(obligations.length, 1);
    assert.equal(obligations[0].kind, "negative");
});