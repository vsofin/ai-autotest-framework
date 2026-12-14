// Lightweight Node-only runtime entry (`ai-autotest-framework/runtime`).
//
// Exposes only what test workers and light scripts need, without pulling
// `typescript` or `node:fs` (parser/AST tooling stays on the root entry).
// Note: Node-only (not a browser entry), because `data.ts` uses `node:crypto`
// and `process.env`.

export { transliterate, slug, keyOf } from "./keys.js";
export { Data, GENERATORS, createData, type DataOptions } from "./data.js";
export { normalizeEol, sameText, diffLine } from "./text.js";
