// Runtime case runner for generated Python-style step models in TypeScript.
//
// The runner is project-agnostic: actions and checks come from the generated
// Page Object module, and the optional `step` callback lets the generated spec
// create Allure (or Playwright) steps around every action and expectation.

import { Buffer } from "node:buffer";
import { slug } from "./keys.js";
import { resolveData } from "./data.js";

export class NotImplemented extends Error {
    constructor(key: string) {
        super(`not implemented: ${key}`);
        this.name = "NotImplemented";
    }
}

/// Raised by `ctx.skip(reason)`; the runtime cleans resources and propagates it,
/// so the generated test wrapper can translate it into a runner skip.
export class StepSkipped extends Error {
    reason: string;

    constructor(reason = "") {
        super(reason);
        this.name = "StepSkipped";
        this.reason = reason;
    }
}

export interface CaseStepData {
    text: string;
    id?: string;
    data?: unknown;
    /// State key receiving the action return value (`save: <key>`).
    save?: string;
    expects: Array<{
        text: string;
        id?: string;
        data?: unknown;
    }>;
}

export interface CaseData {
    steps: CaseStepData[];
}

export interface CaseSegmentData {
    name: string;
    steps: CaseStepData[];
    /// Page functions of the segment's own table plus the graph transitions.
    /// When present they replace the chain-level maps, so two tables of a chain
    /// can declare the same key without overriding each other.
    actions?: Map<string, StepBody>;
    checks?: Map<string, StepBody>;
    /// Page of the segment when the chain switches roles (defaults to `context.page`).
    page?: unknown;
    /// Extra context values for the segment (fixtures, shared state).
    context?: Record<string, unknown>;
}

export interface CaseChainData {
    segments: CaseSegmentData[];
}

export type StepBody = (context: { page: any; [key: string]: unknown }, data?: any) => Promise<unknown> | unknown;

/// Mark a reusable Page Object helper as assertion-bearing for static analysis.
/// The TypeScript analyzer recognizes `@assertion` decorators / `assertion(fn)`
/// wrappers and counts calls to them as real checks. The factory form
/// `@assertion()` returns an identity decorator and marks helpers the same way.
export function assertion<T extends (...args: any[]) => any>(fn: T): T;
export function assertion(): <T extends (...args: any[]) => any>(fn: T) => T;
export function assertion(fn?: (...args: any[]) => any): any {
    if (fn === undefined) return <T extends (...args: any[]) => any>(target: T): T => target;
    return fn;
}

export interface RunCaseContext {
    actions: Map<string, StepBody>;
    checks: Map<string, StepBody>;
    page?: unknown;
    step?: (name: string, body: () => Promise<void> | void) => Promise<void> | void;
    build?: unknown;
    api?: unknown;
    softAssert?: (build: string, cond: unknown, options?: Record<string, unknown>) => unknown;
    knownBug?: (build: string, bugs: unknown, options?: Record<string, unknown>) => unknown;
    /// Case/chain-wide mutable state shared across all steps and segments.
    state?: Record<string, unknown>;
    /// Attachment callback (`ctx.attachText/Json/Bytes`); generated specs wire Allure here.
    attach?: (
        name: string,
        content: string | Buffer,
        options: { contentType: string; fileExtension?: string },
    ) => unknown;
    [key: string]: unknown;
}

/// LIFO cleanup registry used by one case/chain. Page functions call
/// `trackCleanup(ctx, callback)`; `runCase`/`runChain` invoke callbacks after
/// the last step even when a step failed.
export class ResourceTracker {
    private callbacks: Array<() => unknown> = [];

    track(callback: () => unknown): () => unknown {
        this.callbacks.push(callback);
        return callback;
    }

    count(): number {
        return this.callbacks.length;
    }

    async cleanup(): Promise<void> {
        const callbacks = this.callbacks.reverse();
        this.callbacks = [];
        const errors: unknown[] = [];
        for (const callback of callbacks) {
            try {
                await callback();
            } catch (error) {
                errors.push(error);
            }
        }
        for (const error of errors) {
            console.warn("ATF cleanup callback failed:", error);
        }
    }
}

export function trackCleanup(ctx: Record<string, unknown>, callback: () => unknown): () => unknown {
    let tracker = ctx._resources as ResourceTracker | undefined;
    if (!(tracker instanceof ResourceTracker)) {
        tracker = new ResourceTracker();
        ctx._resources = tracker;
    }
    return tracker.track(callback);
}

/// Poll a predicate until it returns a truthy value.
export async function waitUntil<T>(
    predicate: () => T | Promise<T>,
    options: { timeout?: number; interval?: number; msg?: string } = {},
): Promise<T> {
    const timeout = options.timeout ?? 10;
    const interval = options.interval ?? 0.2;
    const deadline = Date.now() + timeout * 1000;
    let lastError: unknown = null;
    for (;;) {
        try {
            const value = await predicate();
            if (value) return value;
            lastError = null;
        } catch (error) {
            lastError = error;
        }
        if (Date.now() >= deadline) {
            const detail = lastError !== null ? ` (last error: ${String(lastError)})` : "";
            throw new Error(options.msg || `condition was not met within ${timeout}s${detail}`);
        }
        await new Promise((resolve) => setTimeout(resolve, interval * 1000));
    }
}

/// Wait for a callable, a CSS selector or a Playwright locator (parity with
/// the Python `wait_for`). `pageOrCtx` is a Playwright page or a context that
/// exposes `page`; `timeout` and `interval` are in seconds.
export async function waitFor(
    pageOrCtx: unknown,
    target: unknown,
    options: { state?: string; timeout?: number; interval?: number; msg?: string } = {},
): Promise<unknown> {
    if (typeof target === "function") {
        return waitUntil(target as () => unknown, options);
    }
    const holder = pageOrCtx as { page?: any; get?: (key: string) => unknown } | null | undefined;
    let page: any = holder && typeof holder === "object" && "page" in holder ? holder.page : pageOrCtx;
    if ((page === undefined || page === null) && holder && typeof holder.get === "function") {
        page = holder.get("page");
    }
    let resolved: any = target;
    if (typeof target === "string") {
        if (page === undefined || page === null) throw new Error("waitFor requires a page for a selector target");
        const locator = page.locator(target);
        resolved = typeof locator.first === "function" ? locator.first() : locator;
    }
    const timeout = (options.timeout ?? 10) * 1000;
    const readiness = options.state ?? "visible";
    if (resolved && typeof resolved.waitFor === "function") {
        return resolved.waitFor({ state: readiness, timeout });
    }
    throw new TypeError("waitFor expects a callable, a CSS selector or a Playwright locator");
}

async function runStep(
    step: RunCaseContext["step"],
    name: string,
    body: () => Promise<void> | void,
): Promise<void> {
    if (step) {
        await step(name, body);
        return;
    }
    await body();
}

function jsonSafe(value: unknown, ancestors: WeakSet<object>): unknown {
    if (typeof value === "bigint") return value.toString();
    if (value === null || typeof value !== "object") return value;
    if (ancestors.has(value)) return "[Circular]";
    if (Array.isArray(value)) {
        ancestors.add(value);
        const items = value.map((item) => jsonSafe(item, ancestors));
        ancestors.delete(value);
        return items;
    }
    ancestors.add(value);
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        result[key] = jsonSafe(item, ancestors);
    }
    ancestors.delete(value);
    return result;
}

function serializeJson(data: unknown): string {
    try {
        const text = JSON.stringify(jsonSafe(data, new WeakSet<object>()), null, 2);
        if (text !== undefined) return text;
    } catch {
        // Diagnostics must never break a test; fall through to a plain string.
    }
    try {
        return String(data);
    } catch {
        return "<unserializable data>";
    }
}

function buildPageContext(context: RunCaseContext): { page: any; [key: string]: unknown } {
    const { actions: _actions, checks: _checks, step: _step, softAssert, knownBug, attach, ...rest } = context;
    const state =
        rest.state && typeof rest.state === "object" && !Array.isArray(rest.state)
            ? (rest.state as Record<string, unknown>)
            : {};
    const pageContext: { page: any; [key: string]: unknown } = { ...rest, state, page: context.page };
    const requireBuild = (name: string): string => {
        if (context.build === undefined || context.build === null) {
            throw new Error(`ctx.${name} requires runtime.buildFixture in atf.config`);
        }
        return String(context.build);
    };
    pageContext.softAssert = (cond: unknown, options: Record<string, unknown> = {}) => {
        if (!softAssert) {
            if (!cond) throw new Error(typeof options.msg === "string" ? options.msg : "soft assertion failed");
            return undefined;
        }
        return softAssert(requireBuild("softAssert"), cond, options);
    };
    pageContext.knownBug = (bugs: unknown, options: Record<string, unknown> = {}) => {
        // Without a project provider nothing is swallowed.
        if (!knownBug) return undefined;
        return knownBug(requireBuild("knownBug"), bugs, options);
    };
    pageContext.setState = (key: string, value: unknown) => {
        // `defineProperty` keeps keys like `__proto__` as own properties.
        Object.defineProperty(state, key, { value, writable: true, enumerable: true, configurable: true });
        return value;
    };
    pageContext.getState = (key: string, fallback: unknown = undefined) =>
        Object.prototype.hasOwnProperty.call(state, key) ? state[key] : fallback;
    pageContext.trackCleanup = (callback: () => unknown) => trackCleanup(pageContext, callback);
    pageContext.waitUntil = (
        predicate: () => unknown,
        options: { timeout?: number; interval?: number; msg?: string } = {},
    ) => waitUntil(predicate, options);
    pageContext.waitFor = (
        target: unknown,
        options: { state?: string; timeout?: number; interval?: number; msg?: string } = {},
    ) => waitFor(pageContext, target, options);
    pageContext.skip = (reason = "") => {
        throw new StepSkipped(String(reason));
    };
    const safeAttach = async (
        name: string,
        content: string | Buffer,
        options: { contentType: string; fileExtension?: string },
    ) => {
        if (!attach) return undefined;
        try {
            return await attach(String(name), content, options);
        } catch {
            return undefined;
        }
    };
    pageContext.attachText = async (
        name: string,
        content: unknown,
        options: { contentType?: string; fileExtension?: string } = {},
    ) => {
        return safeAttach(String(name), String(content), {
            contentType: options.contentType?.trim() || "text/plain",
            fileExtension: options.fileExtension?.trim() || "txt",
        });
    };
    pageContext.attachJson = async (
        name: string,
        data: unknown,
        options: { contentType?: string; fileExtension?: string } = {},
    ) => {
        return safeAttach(String(name), serializeJson(data), {
            contentType: options.contentType?.trim() || "application/json",
            fileExtension: options.fileExtension?.trim() || "json",
        });
    };
    pageContext.attachBytes = async (
        name: string,
        content: string | Uint8Array,
        options: { contentType?: string; fileExtension?: string } = {},
    ) => {
        const payload = typeof content === "string" ? content : Buffer.from(content);
        const contentType = options.contentType?.trim() || "application/octet-stream";
        const fileExtension = options.fileExtension?.trim();
        return safeAttach(String(name), payload, {
            contentType,
            ...(fileExtension ? { fileExtension } : {}),
        });
    };
    return pageContext;
}

/// Run one generated case. Actions and checks are executed in order; when
/// `context.step` is provided each model step and expectation is wrapped into
/// its own step (the generated specs pass `allure.step` here).
///
/// Every context value except the runner's own `actions`, `checks` and `step`
/// is forwarded to the Page functions, so role, base and table fixtures are
/// available as `ctx.<fixture>` (parity with the Python runtime).
export async function runCase(data: CaseData, context: RunCaseContext): Promise<void> {
    const { actions, checks } = context;
    const pageContext = buildPageContext(context);
    const resources = new ResourceTracker();
    pageContext._resources = resources;
    try {
        for (const modelStep of data.steps ?? []) {
            const key = modelStep.id ?? slug(modelStep.text);
            const action = actions.get(key);
            if (!action) throw new NotImplemented(key);
            await runStep(context.step, modelStep.text, async () => {
                const result = await action(
                    pageContext,
                    resolveData(modelStep.data, pageContext.state as Record<string, unknown>),
                );
                if (modelStep.save) {
                    (pageContext.setState as (key: string, value: unknown) => unknown)(modelStep.save, result);
                }
            });
            for (const expectation of modelStep.expects ?? []) {
                const checkKey = expectation.id ?? slug(expectation.text);
                const check = checks.get(checkKey);
                if (!check) throw new NotImplemented(checkKey);
                await runStep(context.step, expectation.text, async () => {
                    await check(pageContext, resolveData(expectation.data ?? null, pageContext.state as Record<string, unknown>));
                });
            }
        }
    } finally {
        await resources.cleanup();
    }
}

/// Run a graph e2e chain: route + branch segments in order.
/// A failed segment is isolated: remaining segments still run, and an aggregate
/// error is thrown at the end so the chain cannot look green by accident.
export async function runChain(data: CaseChainData, context: RunCaseContext): Promise<void> {
    const failures: Array<{ name: string; error: unknown }> = [];
    const skipped: Array<{ name: string; reason: string }> = [];
    const resources = new ResourceTracker();
    const sharedState =
        context.state && typeof context.state === "object" && !Array.isArray(context.state)
            ? context.state
            : {};
    try {
        for (const segment of data.segments ?? []) {
            const name = segment.name || "segment";
            const runSegment = async () => {
                // Rebuild the context so `ctx.softAssert` / `ctx.knownBug` use the
                // values of this segment instead of the chain defaults. The shared
                // state dictionary is always the same object across segments.
                const segmentContext = buildPageContext({
                    ...context,
                    ...(segment.context ?? {}),
                    state: sharedState,
                    ...(segment.page !== undefined ? { page: segment.page } : {}),
                } as RunCaseContext);
                segmentContext._resources = resources;
                const actions = segment.actions ?? context.actions;
                const checks = segment.checks ?? context.checks;
                for (const modelStep of segment.steps ?? []) {
                    const key = modelStep.id ?? slug(modelStep.text);
                    const action = actions.get(key);
                    if (!action) throw new NotImplemented(key);
                    await runStep(context.step, modelStep.text, async () => {
                        const result = await action(
                            segmentContext,
                            resolveData(modelStep.data, segmentContext.state as Record<string, unknown>),
                        );
                        if (modelStep.save) {
                            (segmentContext.setState as (key: string, value: unknown) => unknown)(modelStep.save, result);
                        }
                    });
                    for (const expectation of modelStep.expects ?? []) {
                        const checkKey = expectation.id ?? slug(expectation.text);
                        const check = checks.get(checkKey);
                        if (!check) throw new NotImplemented(checkKey);
                        await runStep(context.step, expectation.text, async () => {
                            await check(segmentContext, resolveData(expectation.data ?? null, segmentContext.state as Record<string, unknown>));
                        });
                    }
                }
            };
            try {
                await runStep(context.step, name, runSegment);
            } catch (error) {
                if (error instanceof StepSkipped) skipped.push({ name, reason: error.reason });
                else failures.push({ name, error });
            }
        }
        if (failures.length) {
            const details = failures
                .map(({ name, error }) => `${name}: ${error instanceof Error ? error.name : "Error"}: ${String(error)}`)
                .join("; ");
            throw new Error(`chain segment(s) failed (${failures.length}): ${details}`, { cause: failures[0].error });
        }
        if (skipped.length) {
            const details = skipped.map(({ name, reason }) => `${name}: ${reason}`).join("; ");
            throw new StepSkipped(`chain segment(s) skipped (${skipped.length}): ${details}`);
        }
    } finally {
        await resources.cleanup();
    }
}

function contextPage(ctx: Record<string, unknown>): any {
    return ctx.page ?? (ctx as any).page;
}

async function waitGraphReady(
    page: any,
    ready: string | null | undefined,
    timeoutSeconds: number,
): Promise<void> {
    if (!ready) return;
    const locator = page.locator(ready);
    const target = typeof locator.first === "function" ? locator.first() : locator;
    await target.waitFor({ state: "visible", timeout: timeoutSeconds * 1000 });
}

export async function graphOpenMenu(
    ctx: Record<string, unknown>,
    label: string,
    options: { waitMs?: number; collapse?: string; ready?: string | null; readyTimeout?: number } = {},
): Promise<void> {
    const page = contextPage(ctx);
    const waitMs = options.waitMs ?? 300;
    const collapse = options.collapse ?? "Collapse";
    const link = page.getByRole("link", { name: label, exact: true });
    if (!(await link.isVisible())) {
        const toggle = page.getByRole("button", { name: collapse });
        if ((await toggle.count()) && (await toggle.isVisible())) {
            await toggle.click();
            if (waitMs) await page.waitForTimeout(waitMs);
        }
    }
    try {
        await link.click({ force: true, noWaitAfter: true, timeout: 5000 });
    } catch {
        let href: string | null = null;
        try {
            href = await link.getAttribute("href");
        } catch {
            href = null;
        }
        if (href) {
            await page.goto(href, { waitUntil: "domcontentloaded" });
        } else {
            await link.evaluate((el: { click: () => void }) => el.click());
        }
    }
    if (waitMs) await page.waitForTimeout(waitMs);
    await waitGraphReady(page, options.ready, options.readyTimeout ?? 10);
}

export async function graphOpenPage(
    ctx: Record<string, unknown>,
    url: string,
    options: { ready?: string | null; readyTimeout?: number } = {},
): Promise<void> {
    const page = contextPage(ctx);
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await waitGraphReady(page, options.ready, options.readyTimeout ?? 10);
}

export async function graphExpectPage(
    ctx: Record<string, unknown>,
    pattern: string,
    options: { timeout?: number } = {},
): Promise<void> {
    const page = contextPage(ctx);
    const regex = new RegExp(pattern);
    const timeout = options.timeout ?? 10;
    const currentUrl = () => (typeof page.url === "function" ? page.url() : String(page.url ?? ""));
    if (typeof page.waitForURL === "function") {
        try {
            await page.waitForURL(regex, { timeout: timeout * 1000 });
            return;
        } catch (error) {
            // Only a timeout means "the URL never matched"; anything else is a real failure.
            if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
            throw new Error(`URL does not match ${pattern}: ${currentUrl()}`, { cause: error });
        }
    }
    await waitUntil(() => regex.test(currentUrl()), {
        timeout,
        msg: `URL does not match ${pattern}: ${currentUrl()}`,
    });
}
