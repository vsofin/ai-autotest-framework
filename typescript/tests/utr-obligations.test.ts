import assert from "node:assert/strict";
import test from "node:test";

import {
    casesCorpusForReq,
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

test("bare or branches require both sides in the proving case", () => {
    const obligations = extractObligations("The page opens on a long tap or a right click.");
    const branch = obligations.find((item) => item.kind === "branches");
    assert.ok(branch);
    assert.deepEqual(branch.terms, ["tap", "right"]);
    assert.equal(obligationSignal(branch, "long tap and right click open the transfer"), true);
    assert.equal(obligationSignal(branch, "long tap opens the transfer"), false);
});

test("conditional branches use terms from the condition clause", () => {
    const obligations = extractObligations("If the browser supports WebGL2, show the globe button.");
    const branch = obligations.find((item) => item.kind === "branches");
    assert.ok(branch);
    assert.deepEqual(branch.terms, ["browser", "supports"]);
    assert.equal(obligationSignal(branch, "browser supports WebGL2: the button is visible"), true);
    assert.equal(obligationSignal(branch, "the globe button is visible"), false);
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

test("partially overlapping boundary cues merge into one obligation", () => {
    const obligations = extractObligations("The list shows at most 5 items.");
    const cues = obligations.filter((item) => item.kind === "boundary").map((item) => item.cue);
    assert.deepEqual(cues, ["at most 5"]);
});

test("global signal patterns stay stable across repeated calls", () => {
    const [obligation] = extractObligations("A guest cannot open the admin page.");
    assert.ok(obligation);
    const config = { negativeSignalPattern: /denied\b/gi };
    for (let i = 0; i < 3; i += 1) {
        assert.equal(obligationSignal(obligation, "access denied", config), true);
    }
});

test("scoped expectations keep every step as context but only the bound expectations", () => {
    const item = {
        title: "A 41 character name",
        steps: [
            { text: "fill the name", data: "Data.text(41)", expects: [] },
            {
                text: "submit",
                data: null,
                expects: [
                    { text: "the name error is shown", reqs: ["REQ-A-01"] },
                    { text: "the form is closed", reqs: ["REQ-B-02"] },
                ],
            },
        ],
    };
    const corpus = casesCorpusForReq([item], "REQ-A-01");
    assert.ok(corpus.includes("data.text(41)"));
    assert.ok(corpus.includes("the name error is shown"));
    assert.ok(!corpus.includes("the form is closed"));
    const obligations = extractObligations("A product name has from 2 to 40 characters.");
    const evaluated = evaluateObligations(obligations, [item], "REQ-A-01");
    assert.ok(evaluated.every((entry) => entry.covered));
});
