import assert from "node:assert/strict";
import test from "node:test";

import { formatTextModelTable, parseTextModelFile } from "../src/text-model.js";

const SOURCE = `# table: auth.login
title: Sign-in
role: guest
tags: smoke
path: Login (/login) -> Dashboard (/dashboard)

## tc1: Successful sign-in [AUTH-LOGIN-01] @smoke
- open the login page
- fill the email field | "user@example.com"
- click the sign-in button
  => the dashboard is visible [AUTH-LOGIN-01] | "ok"
`;

test("parseTextModelFile reads the table header and metadata", () => {
    const parsed = parseTextModelFile(SOURCE, "auth.login.model.md");
    assert.deepEqual(parsed.problems, []);
    assert.ok(parsed.table);
    assert.equal(parsed.table.id, "auth.login");
    assert.equal(parsed.table.title, "Sign-in");
    assert.deepEqual(parsed.table.roles, ["guest"]);
    assert.deepEqual(parsed.table.path, ["Login", "Dashboard"]);
    assert.deepEqual(parsed.table.states, [
        { title: "Login", url: "/login" },
        { title: "Dashboard", url: "/dashboard" },
    ]);
});

test("parseTextModelFile reads cases, steps, data and expectations", () => {
    const parsed = parseTextModelFile(SOURCE, "auth.login.model.md");
    assert.equal(parsed.cases.length, 1);
    const item = parsed.cases[0];
    assert.equal(item.num, 1);
    assert.equal(item.title, "Successful sign-in");
    assert.deepEqual(item.reqs, ["AUTH-LOGIN-01"]);
    assert.deepEqual(item.tags, ["smoke"]);
    assert.equal(item.steps.length, 3);
    assert.equal(item.steps[1].data, "user@example.com");
    assert.equal(item.steps[2].expects[0].text, "the dashboard is visible");
    assert.equal(item.steps[2].expects[0].data, "ok");
});

test("parseTextModelFile reports a missing table id", () => {
    const parsed = parseTextModelFile("role: guest\n", "broken.model.md");
    assert.equal(parsed.table, null);
    assert.ok(parsed.problems.some((problem) => problem.includes("# table:")));
});

test("parseTextModelFile rejects an unknown data generator", () => {
    const source = "# table: t\nrole: guest\n## tc1: x\n- step | Data.unknown()\n  => ok\n";
    const parsed = parseTextModelFile(source, "t.model.md");
    assert.ok(parsed.problems.some((problem) => problem.includes("unknown")));
});

test("parseTextModelFile reports a duplicate case number", () => {
    const source =
        "# table: t\nrole: guest\n## tc1: a\n- step\n  => ok\n## tc1: b\n- step\n  => ok\n";
    const parsed = parseTextModelFile(source, "t.model.md");
    assert.ok(parsed.problems.some((problem) => problem.includes("duplicate case")));
});
test("formatTextModelTable keeps empty string data on steps and expectations", () => {
    const source = [
        "# table: t",
        "role: guest",
        "## tc1: x [AUTH-LOGIN-01]",
        '- step | ""',
        '  => ok | ""',
        "",
    ].join("\n");
    const parsed = parseTextModelFile(source, "t.model.md");
    assert.deepEqual(parsed.problems, []);
    assert.equal(parsed.cases[0].steps[0].data, "");
    assert.equal(parsed.cases[0].steps[0].expects[0].data, "");
    const rendered = formatTextModelTable(parsed.table!, parsed.cases);
    assert.ok(rendered.includes('- step | ""'));
    assert.ok(rendered.includes('  => ok | ""'));
    const reparsed = parseTextModelFile(rendered, "t.model.md");
    assert.deepEqual(reparsed.problems, []);
    assert.equal(reparsed.cases[0].steps[0].data, "");
    assert.equal(reparsed.cases[0].steps[0].expects[0].data, "");
});
