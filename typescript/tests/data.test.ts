import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { Data, GENERATORS, createData } from "../src/data.js";
import * as runtime from "../src/runtime.js";

test("GENERATORS lists all built-in generators", () => {
    for (const name of ["text", "digits", "email", "int", "oneOf", "date", "env"]) {
        assert.equal(GENERATORS.has(name), true, name);
    }
});

test("Data.text and Data.digits return strings of the requested length", () => {
    assert.match(Data.text(10), /^[a-z0-9]{10}$/);
    assert.match(Data.digits(6), /^[0-9]{6}$/);
});

test("Data.int returns an integer string in the inclusive range", () => {
    assert.equal(Data.int(5, 5), "5");
    for (let index = 0; index < 200; index += 1) {
        const value = Number(Data.int(3, 7));
        assert.ok(Number.isInteger(value));
        assert.ok(value >= 3 && value <= 7, String(value));
    }
    assert.throws(() => Data.int(10, 1), /min <= max/);
});

test("Data.oneOf picks only from the given options", () => {
    for (let index = 0; index < 100; index += 1) {
        assert.ok(["a", "b", "c"].includes(Data.oneOf("a", "b", "c")));
    }
    assert.throws(() => Data.oneOf(), /at least one option/);
});

test("Data.date returns a valid calendar date within the year range", () => {
    for (let index = 0; index < 100; index += 1) {
        const value = Data.date(2000, 2002);
        assert.match(value, /^\d{4}-\d{2}-\d{2}$/);
        const [year, month, day] = value.split("-").map(Number);
        assert.ok(year >= 2000 && year <= 2002, value);
        const parsed = new Date(Date.UTC(year, month - 1, day));
        assert.equal(parsed.getUTCFullYear(), year);
        assert.equal(parsed.getUTCMonth() + 1, month);
        assert.equal(parsed.getUTCDate(), day);
    }
    assert.throws(() => Data.date(2020, 2019), /min <= max/);
});

test("Data.env reads E2E_DATA_<NAME> and falls back to the literal", () => {
    assert.equal(Data.env("goal", "e2e: goal"), "e2e: goal");
    process.env.E2E_DATA_GOAL = "e2e: env goal";
    try {
        assert.equal(Data.env("goal", "e2e: goal"), "e2e: env goal");
    } finally {
        delete process.env.E2E_DATA_GOAL;
    }
});

test("createData email domain priority: options -> ATF_EMAIL_DOMAIN -> example.test", () => {
    const previous = process.env.ATF_EMAIL_DOMAIN;
    delete process.env.ATF_EMAIL_DOMAIN;
    try {
        assert.match(Data.email(), /^e2e-\d+-[a-z]{6}@example\.test$/);

        process.env.ATF_EMAIL_DOMAIN = "env.test";
        assert.match(Data.email(), /^e2e-\d+-[a-z]{6}@env\.test$/);
        assert.match(createData().email(), /^e2e-\d+-[a-z]{6}@env\.test$/);

        const custom = createData({ emailDomain: "project.test" });
        assert.match(custom.email(), /^e2e-\d+-[a-z]{6}@project\.test$/);
    } finally {
        if (previous === undefined) delete process.env.ATF_EMAIL_DOMAIN;
        else process.env.ATF_EMAIL_DOMAIN = previous;
    }
});

test("createData shares the serial counter across instances in one process", () => {
    const first = createData({ emailDomain: "a.test" });
    const second = createData({ emailDomain: "b.test" });
    const serialOf = (email: string) => Number(/^e2e-(\d+)-/.exec(email)?.[1]);
    const a = serialOf(first.email());
    const b = serialOf(second.email());
    const c = serialOf(Data.email());
    assert.ok(a > 0 && b === a + 1 && c === b + 1, `${a}, ${b}, ${c}`);
});

test("runtime entry exposes explicit runtime exports without parser/AST dependencies", () => {
    const keys = Object.keys(runtime).sort();
    assert.deepEqual(keys, [
        "Data",
        "GENERATORS",
        "NestedTable",
        "NotImplemented",
        "ResourceTracker",
        "StateRef",
        "StepSkipped",
        "assertion",
        "caseToken",
        "clickJs",
        "compactText",
        "createData",
        "definePage",
        "diffLine",
        "enterCase",
        "graphExpectPage",
        "graphOpenMenu",
        "graphOpenPage",
        "keyOf",
        "normText",
        "normalizeEol",
        "pickOption",
        "resolveData",
        "runCase",
        "runChain",
        "sameGeneratedText",
        "sameText",
        "slug",
        "trackCleanup",
        "transliterate",
        "waitFor",
        "waitUntil",
    ]);

    for (const rel of ["../src/runtime.ts", "../src/step.ts", "../src/keys.ts", "../src/data.ts", "../src/text.ts"]) {
        const source = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
        assert.doesNotMatch(source, /from\s+["']typescript["']/, rel);
        assert.doesNotMatch(source, /from\s+["']node:fs["']/, rel);
    }
});
