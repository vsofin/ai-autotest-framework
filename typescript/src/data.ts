// Test Data generators for the model -> auto-tests pipeline.
//
// A Test Data node in the matrix is either a literal ("e2e: goal") or a generator
// call `Data.<name>(arguments)`. The spec generator writes a literal as a string
// and a call as an expression, so the value is produced at test run time, while
// the model only defines the shape of the data. The model is the customer: if a
// step needs unique data, that is visible in the matrix, not hidden in a Page
// function.
//
// Generators are fast and offline; data from one run does not collide.

import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";

/// Generator names known to the Test Data model.
export const GENERATORS = new Set(["text", "digits", "email", "int", "oneOf", "date", "env", "uuid", "unique", "ref", "caseToken", "case_token"]);

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";

/// Lazy reference to a value in the current case/chain state.
export class StateRef {
    constructor(public readonly key: string) {}
}

/// Resolve lazy state references in step/expectation data recursively.
export function resolveData(value: unknown, state: Record<string, unknown>): unknown {
    if (value instanceof StateRef) {
        if (!Object.prototype.hasOwnProperty.call(state, value.key)) {
            throw new Error(`ATF state key "${value.key}" is not set`);
        }
        return state[value.key];
    }
    if (Array.isArray(value)) return value.map((item) => resolveData(item, state));
    if (value && typeof value === "object") {
        const proto = Object.getPrototypeOf(value);
        // Date, Map, Set and class instances keep their prototype, exactly like
        // the Python port, which only rewrites dicts and lists.
        if (proto !== Object.prototype && proto !== null) return value;
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record);
        if (keys.length === 1 && (keys[0] === "$state" || keys[0] === "$ref")) {
            const key = record[keys[0]];
            if (typeof key === "string" && Object.prototype.hasOwnProperty.call(state, key)) return state[key];
            throw new Error(`ATF state key "${String(key)}" is not set`);
        }
        const resolved = Object.fromEntries(Object.entries(record).map(([key, item]) => [key, resolveData(item, state)]));
        for (const symbol of Object.getOwnPropertySymbols(record)) {
            const descriptor = Object.getOwnPropertyDescriptor(record, symbol);
            if (descriptor) Object.defineProperty(resolved, symbol, descriptor);
        }
        return resolved;
    }
    return value;
}

/// Options for `createData`: configures project-specific generator defaults.
export interface DataOptions {
    /// Domain for generated emails (`e2e-<serial>-<rand>@<domain>`).
    /// Priority: `options.emailDomain` -> `process.env.ATF_EMAIL_DOMAIN` -> `"example.test"`.
    emailDomain?: string;
}

/// Serial of the issued value, shared across all `createData()` instances in a
/// process so addresses generated in the same worker never collide.
let serial = 0;
interface CaseScope {
    id: string;
    token: string;
}

/// Current case scope for `caseToken`: one token per generated test invocation,
/// isolated between concurrent async tests and shared by all generator instances.
const caseScope = new AsyncLocalStorage<CaseScope>();

/// Start a new case scope in the current async context.
export function enterCase(caseId: string): void {
    caseScope.enterWith({ id: String(caseId), token: randomBytes(4).toString("hex") });
}

/// Per-case stable token: same suffix in every step and check of the case.
export function caseToken(prefix = "e2e"): string {
    let scope = caseScope.getStore();
    if (!scope) {
        scope = { id: "__default__", token: randomBytes(4).toString("hex") };
        caseScope.enterWith(scope);
    }
    const base = String(prefix).trim() || "e2e";
    return `${base}-${scope.token}`;
}

/// Random string of the given length from `alphabet`.
function pick(alphabet: string, length: number) {
    const size = Math.max(1, Math.trunc(Number(length)) || 1);
    let text = "";
    for (let index = 0; index < size; index += 1) text += alphabet[randomInt(alphabet.length)];
    return text;
}

/// Build a set of Test Data generators with optional project defaults.
export function createData(options?: DataOptions) {
    const configuredDomain = options?.emailDomain?.trim() || undefined;

    return {
        /// String of Latin letters and digits: names, notes, titles.
        text(length = 8) {
            return pick(`${LETTERS}${DIGITS}`, length);
        },

        /// Digits only: codes, numbers, identifiers.
        digits(length = 6) {
            return pick(DIGITS, length);
        },

        /// Email unique within a run: the address was not used by an earlier test.
        email() {
            serial += 1;
            const domain = configuredDomain ?? (process.env.ATF_EMAIL_DOMAIN?.trim() || "example.test");
            return `e2e-${serial}-${pick(LETTERS, 6)}@${domain}`;
        },

        /// Integer in the inclusive range. Returned as a string: step data is always a
        /// string, otherwise the generated spec would not match `ModelStep.data`.
        int(min = 0, max = 100) {
            const low = Math.trunc(Number(min));
            const high = Math.trunc(Number(max));
            if (!Number.isFinite(low) || !Number.isFinite(high) || low > high) {
                throw new Error(`Data.int: expected a range min <= max, got ${min}..${max}`);
            }
            return String(randomInt(low, high + 1));
        },

        /// One of the passed values: the choice stays in the model, not in the Page
        /// function body. Arguments are strings: `Data.oneOf("a", "b")`.
        oneOf(...values: string[]) {
            if (!values.length) throw new Error("Data.oneOf: expected at least one option");
            return values[randomInt(values.length)];
        },

        /// Date in `YYYY-MM-DD` format within the inclusive year range.
        date(minYear = 1950, maxYear = 2015) {
            const low = Math.trunc(Number(minYear));
            const high = Math.trunc(Number(maxYear));
            if (!Number.isFinite(low) || !Number.isFinite(high) || low > high) {
                throw new Error(`Data.date: expected a year range min <= max, got ${minYear}..${maxYear}`);
            }
            const year = randomInt(low, high + 1);
            const month = randomInt(1, 13);
            const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
            const day = randomInt(1, daysInMonth + 1);
            return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        },

        /// Data from the run environment: `Data.env("goal", "e2e: goal")`.
        /// The name is read as `E2E_DATA_<NAME>`; without the variable the literal stays.
        /// This way the same case can run with other data without editing the model.
        env(name: string, fallback: string) {
            const key = `E2E_DATA_${String(name).trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
            return process.env[key] ?? fallback;
        },

        /// Random UUID string for unique identifiers.
        uuid() {
            return randomUUID();
        },

        /// Unique resource name with a prefix: `default/hm-<hex>`.
        unique(prefix = "e2e") {
            const base = String(prefix).trim() || "e2e";
            return `${base}-${randomBytes(4).toString("hex")}`;
        },

        /// Start a new case scope: `caseToken` returns one token for it.
        enterCase(caseId: string) {
            enterCase(caseId);
        },

        /// Per-case stable token: same suffix in every step and check of the case.
        caseToken(prefix = "e2e") {
            return caseToken(prefix);
        },

        /// snake_case alias for parity with the Python port.
        case_token(prefix = "e2e") {
            return caseToken(prefix);
        },

        /// Reference a value stored in ctx.state by another step or segment.
        ref(key: string) {
            return new StateRef(String(key));
        },
    };
}

/// Default Test Data singleton for projects that use built-in defaults or `ATF_EMAIL_DOMAIN`.
export const Data = createData();
