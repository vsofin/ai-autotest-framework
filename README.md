# AI Autotest Framework

[Russian version](README.ru.md)

**Generate complete UI E2E autotests from a single prompt or a requirement change — and prove deterministically that nothing is missed.**

AI agents are fast at writing Playwright tests, but without deterministic guardrails you cannot tell whether the generated suite actually covers every requirement, tests negative and boundary paths, uses real assertions instead of empty stubs, or leaves UI screens untested.

**AI Autotest Framework (`atf`)** turns requirements and test models into a closed-loop, machine-verified contract:

1. You update a requirement table in Markdown (or give an AI agent a single prompt to add a feature and its tests).
2. The agent writes or updates compact `*.model.md` test cases and implements the Page Object methods.
3. `atf generate`, `atf verify`, and `atf check` deterministically verify that every requirement, every role, every negative/boundary/branch obligation, every route, and every `data-testid` is genuinely covered — with real assertions and a minimal non-redundant suite.

If the pipeline passes, coverage completeness is not an assumption — it is a verified fact.

The framework is project-agnostic and ships matching TypeScript and Python implementations: TypeScript projects supply their paths, roles, runtime fixtures, and source adapters through a single `atf.config.mjs` file, and Python projects use `atf.config.py` for the same contract (see [Python projects](#python-projects)).

## One-prompt & requirement-driven workflow

```text
Requirement change / single AI prompt
        │
        ▼
  docs/requirements/*.md   ──(atf utr-lint)──▶ unambiguous, machine-parseable requirements
        │
        ▼
  e2e/model/tables/*.model.md ──(atf parse)──▶ canonical model.json
        │
        ▼
  atf generate / atf verify ──▶ Playwright *.spec.ts + Page Object stubs (zero drift)
        │
        ▼
  atf check                 ──▶ AST assertion gate + 3-level completeness + Set Cover + testid gate
        │
        ▼
  Playwright + Allure       ──(atf results / atf coverage)──▶ verified end-to-end run coverage
```

- **One prompt, full loop.** An AI agent receives a requirement change, updates the Markdown model, runs `atf generate`, fills in the Page Object methods, and iterates until `atf check` exits `0`.
- **No silent shortcuts.** An agent cannot satisfy coverage with `throw new NotImplemented`, empty checks, `expect(true).toBe(true)`, or `toBeTruthy()` — TypeScript AST analysis rejects them.
- **No forgotten edge cases.** Prohibitions, limits, and branches written in requirement text are automatically extracted as formal obligations that test cases must prove.
- **No untested UI.** Reverse code coverage scans application routes and `data-testid` attributes in your source code and flags anything missing from the test suite.
- **Review tests like text.** A test case is a few lines of Markdown reviewed in a normal `git diff`.

## How completeness is proved: algorithms and libraries

Confidence in 100% UI E2E coverage is achieved through deterministic static analysis and graph/optimization algorithms — never by heuristics or LLM self-grading.

### Algorithms

| Guarantee | Algorithm / Method | Module / Command |
| --- | --- | --- |
| **Unambiguous requirements** | Deterministic controlled-language linter implementing an **ASD-STE100** (Simplified Technical English) and **UTR** table-structure rule set (`STE-01`–`STE-07`, `UTR-01`–`UTR-03`). Checks sentence length, semicolons, passive voice, hedges, contractions, phrasal verbs, nominalizations, requirement codes, and table shape. | `typescript/src/utr-lint.ts` (`atf utr-lint`) |
| **Valid, deterministic test model** | Line-oriented **Markdown DSL parser** with exact `file:line` diagnostics, built-in data-generator validation, **Unicode-to-Latin transliteration** (`typescript/src/translit.json`), deterministic slugging, collision suffixing, and explicit `#id` conflict detection. | `typescript/src/text-model.ts`, `typescript/src/keys.ts` (`atf parse`) |
| **Zero drift between model and specs** | **Idempotent code generator** producing Playwright `*.spec.ts` and Page Object stubs (`pages/*.ts`), paired with line-ending-normalized exact diff verification (`sameText`, `diffLine`). | `typescript/src/codegen.ts`, `typescript/src/text.ts` (`atf generate`, `atf verify`) |
| **Real assertions, no AI stubs or cheating** | **TypeScript AST walker** (`ts.createSourceFile` + recursive AST traversal) over every Page Object method. Classifies each action/check as `implemented`, `stub` (`throw new NotImplemented`), or `weak` (missing `expect()`, trivial matchers like `toBeTruthy` / `toBeDefined` / `.not.toBeNull()`, or tautologies like `expect(true).toBe(true)`). | `typescript/src/page-ast.ts` (`atf check`, `atf completeness`) |
| **Level 1 — Contract completeness** | **Set/relational matching** across requirements, roles, normalized routes (`normalizeRoute`), model cases, and Page Object statuses. Verifies that every active UI requirement has full (`every`, not just `some`) automation, scoped `req:` expectations, and that non-UI (`reference`) requirements are linked to unit tests via `// req: CODE` or `@req CODE` comments. | `typescript/src/completeness.ts`, `typescript/src/requirements.ts`, `typescript/src/coverage.ts` |
| **Level 2 — Semantic obligation coverage** | **Pattern-based obligation extraction** from requirement text into three classes: **negative** (prohibitions, rejections, errors), **boundary** (limits, ranges, empty/max values), and **branch** (alternatives, conditions). Matches each extracted obligation against the corpus of steps, data, and expectations of the linked cases. Language-neutral and configurable via `utr`. | `typescript/src/utr-obligations.ts` (`atf completeness`, `atf check`) |
| **Level 3 — Reverse code coverage** | **AST & source extraction** of application routes and `data-testid` attributes from UI source files (`typescript/src/ts-app.ts`), cross-checked against `data-testid` usage parsed from Page Objects and test helpers (`typescript/src/page-ast.ts`). The `testid-allowlist.json` gate fails on a new untested `data-testid` or on an `allowed` explanation shorter than `MIN_REASON = 8` characters; legacy debt is tracked in `legacy`. | `typescript/src/ts-app.ts`, `typescript/src/testid-gate.ts`, `typescript/src/completeness.ts` |
| **Minimal non-redundant suite** | **Greedy Set Cover** over coverage elements (`req:<CODE>`, `role:<CODE>:<role>`, `obl:<CODE>:<kind>`). Partitions cases into `essential` (sole cover of an element), `selected` (greedy cover), `redundant` (100% subsumed by other cases), and `service`, while reporting uncovered `gaps`. | `typescript/src/optimal.ts` (`atf optimal`, `atf check`) |
| **No quality regressions** | **Ratchet baselines** in `quality.baseline.json` pin automated requirements, uncovered obligations, and redundant cases; a regression against the pinned value fails CI, and an improvement suggests raising the baseline. | `typescript/src/baseline.ts` (`atf check`, `atf coverage`, `atf completeness`, `atf optimal`) |
| **End-to-end traceability & run proof** | **Bidirectional traceability graph** (`Requirement → Case → Step → Page Object Function`) combined with **Allure JSON result ingestion** to map actual Playwright execution outcomes back to requirement codes. | `typescript/src/traceability.ts`, `typescript/src/results.ts`, `typescript/src/manifest.ts`, `typescript/src/coverage.ts` |

### Libraries & runtime stack

The framework core intentionally minimizes dependencies so that verification is fast, portable, and deterministic:

- **`typescript` (`^5.9.3`) — TypeScript Compiler API** (the sole runtime dependency): powers Page Object AST analysis, weak-assertion detection, `data-testid` extraction from TSX/TS sources, and code reference scanning.
- **Node.js Standard Library (`>=22.6`)**: `node:fs`, `node:path`, `node:url`, and `node:test` for zero-dependency file processing, CLI execution, and unit testing.
- **Playwright (`@playwright/test`)**: target execution runtime for the generated `*.spec.ts` files and Page Objects (peer requirement of the host project, not bundled in the core).
- **Allure Results (JSON)**: standard test-result format read by `atf results` and `atf coverage` to prove that every requirement not only has code, but actually passed in the latest run.
- **Controlled-language specifications (`vendor/`)**: MIT-licensed reference skills for **ASD-STE100** (Simplified Technical English) and **Russian UTR** (GOST R 58049-2017) used by authors and AI agents when writing requirements.

## Status

Current release: `0.9.0` (`0.9.x`, pre-1.0). The public API is stable enough for external projects, though minor versions may evolve. The package is distributed via npm and PyPI as `ai-autotest-framework`; to install this revision from a tag, use `github:vsofin/ai-autotest-framework#v0.9.0`.

## Install

```bash
npm install --save-dev ai-autotest-framework
npx atf --help
```

Or install directly from the repository tag:

```bash
npm install --save-dev "github:vsofin/ai-autotest-framework#v0.9.0"
```

Requirements: Node.js 22.6 or later, TypeScript 5.9 (installed as a dependency). The generated TypeScript specs import `@playwright/test` and `allure-js-commons`; `@playwright/test` is installed by the host project, and `allure-js-commons` is declared as an optional peer dependency (`>=3.0.0`):

```bash
npm install --save-dev @playwright/test allure-js-commons
```

## Quick start

```text
my-project/
  atf.config.mjs
  e2e/
    model/tables/auth.login.model.md
    pages/
    specs/
  docs/requirements/
    index.md
    auth.md
```

`e2e/model/tables/auth.login.model.md`:

```markdown
# table: auth.login
title: Login
role: guest
path: Login (/login)

## tc1: Successful login [AUTH-LOGIN-01] @smoke
- open the login page
- fill the email field | "user@example.com"
- fill the password field | "secret"
- click the sign-in button
  => the dashboard is visible [AUTH-LOGIN-01]
```

`atf.config.mjs`:

```js
import { createTextModelSource, defineConfig } from "ai-autotest-framework";

export default defineConfig({
    projectName: "my-project",
    paths: {
        root: ".",
        e2eDir: "e2e",
        requirementsDir: "docs/requirements",
        requirementsIndex: "docs/requirements/index.md",
        specsDir: "e2e/specs",
        pagesDir: "e2e/pages",
        testIdScanDirs: ["src", "app"],
    },
    roles: [
        { sheet: "Guest", reqRole: "guest", fixture: "guest" },
        { sheet: "User", reqRole: "user", fixture: "user" },
    ],
    runtime: {
        fixturesImport: "../fixtures",
        openImport: { from: "../page", fn: "open" },
        stepImport: "../step",
        dataImport: "../data",
        pageImport: "../page",
        baseFixtures: ["page"],
    },
    modelSource: createTextModelSource("e2e/model/tables"),
    app: {
        extractRoutes: () => ["/login", "/dashboard"],
        extractTestIds: () => new Map(),
    },
});
```

Relative paths in the configuration are resolved against the configuration file.

Then:

```bash
npx atf parse        # e2e/model/model.json + a summary (--no-write skips the write)
npx atf generate     # specs and Page Object stubs
npx atf verify       # fail if generated files drift from the model
npx atf check        # the full static completeness pipeline
```

The repository ships runnable examples in `examples/`: `basic-ts` and `basic-py` show the minimal `path:` model, `graph-ts` shows a state graph with edge expectations, `route:`, `-> link:` chains and the `data-testid` gate, `roles-ts` and `roles-py` show role graphs, the role matrix and `graphPageForCase` on the same model in both stacks, and `gates-ts` demonstrates every gate catching an AI shortcut. Each example has its own README; all of them are verified by `npm test` and `pytest`.

## The model format

One file is one table (a screen or a section). File name: `<table.id>.model.md`.

| Line | Meaning |
| --- | --- |
| `# table: <id>` | Table id, lowercase dotted slug (`auth.login`). Required. |
| `title: <text>` | Human title. Optional. |
| `role: <role>[, <role>]` | Roles of the table. Required. |
| `tags: <tag>, ...` | Tags inherited by every case. Optional. |
| `path: /a -> /b` | Screen chain. `Title (/url) -> Title (/url)` form is also accepted. |
| `node: none` / `screens: /a, /b` | Flow table outside the state graph (multi-page scenarios driven by Page Object actions); `screens` declares the touched URLs for completeness and reverse route coverage. |
| `fixtures: a, b` / `markers: m1, m2` | Extra fixtures and runner markers for every case of the table (`pytest` markers in Python; Playwright tags in TypeScript). Optional. |
| `## tc<N>: <title> [REQ-...] @tag` | A case. Requirement codes and tags are optional. |
| `route: ...` / `role: ...` / `tags: ...` / `path: ...` / `fixtures: ...` / `markers: ...` / `screens: ...` after `## tcN` | Case-level overrides: graph route target, roles (role matrix), tags, screen chain, extra fixtures/markers/screens. Optional. |
| `- <step text> [#id] [\| "data"]` | A step. The explicit id stabilizes the generated function name. |
| `  save: <key>` | Store the action return value in `ctx.state` under `<key>`; later data can use `Data.ref("<key>")` / `{"$state": "<key>"}`. |
| `  => <text> [REQ-...] [\| "data"]` | An expectation of the step above. |

Data cells accept a literal (`"user@example.com"`), a number, or a built-in generator call (`Data.text()`, `Data.digits()`, `Data.email()`, `Data.int(min, max)`, `Data.oneOf(...)`, `Data.date(minYear, maxYear)`, `Data.env(name, fallback)`, `Data.unique(prefix)`, `Data.caseToken(prefix)` / `Data.case_token(prefix)`). `caseToken` returns one stable `<prefix>-<hex>` value for every step and check of the generated test. The framework runtime's `enter_case` / `enterCase` helper is emitted automatically before the case data of every generated test, so Page Object actions and checks share the same value even when the test has no `Data.*` expressions in the model; a custom `dataImport` provider does not need to implement this helper. A step may have several expectations. Structured JSON data may contain generator or state references as string expressions: `| {"Name": "Data.unique('default/e2e')", "Ref": "Data.ref('created')"}`. They are evaluated per generated test and nested `{"$state": "key"}` / `{"$ref": "key"}` objects are resolved recursively at runtime.

### Lightweight runtime entry (`ai-autotest-framework/runtime`)

Test workers and light scripts can import runtime helpers from `"ai-autotest-framework/runtime"` without pulling `typescript` or `node:fs`:

```ts
import { GENERATORS, createData, keyOf } from "ai-autotest-framework/runtime";

export { GENERATORS };
export const Data = createData({ emailDomain: "my-project.test" });
```

Exported runtime values: `transliterate`, `slug`, `keyOf`, `Data`, `GENERATORS`, `createData`, `enterCase`, `caseToken`, `normalizeEol`, `sameText`, `sameGeneratedText`, `diffLine`, `runCase`, `runChain`, `NotImplemented`, `StepSkipped`, `definePage`, `ResourceTracker`, `NestedTable`, `clickJs`, `pickOption`, `normText`, `compactText`, `graphOpenMenu`, `graphOpenPage`, `graphExpectPage`, `trackCleanup`, `waitUntil`; exported types: `DataOptions`, `CaseData`, `CaseChainData`, `CaseSegmentData`, `CaseStepData`, `RunCaseContext`, `StepBody`, `PageRegistry`. `definePage()` returns the action/check registry used by generated Page Object stubs (parity with Python `define_page`). This entry is **Node-only** (not a browser entry), because `data.ts` uses `node:crypto` and `process.env`. Email domain resolution priority in `createData`: `options.emailDomain` → `process.env.ATF_EMAIL_DOMAIN` → `"example.test"`, with a shared per-process serial counter across instances. The current case scope is shared by all generator instances created with `createData` and isolated between concurrent async tests; a custom `dataImport` module that wants `caseToken` should be built with `createData`. Parser helpers (`resolveKeys`, `isRedundantId`) remain on the root entry.

The parser reports problems with file and line. `atf parse` exits non-zero on problems and leaves the existing `model.json` untouched, and `atf generate` refuses to run on a broken model.

## Commands

| Command | What it does |
| --- | --- |
| `atf parse` | Parse `*.model.md` into `<e2eDir>/model/model.json` (default `e2e/model/model.json`); print a summary. `--fix-standalone` inserts `standalone: false` into link-target cases that inherit standalone execution (a link without an explicit case list marks every case attached to its target node); files stay untouched when the fix would introduce model problems. |
| `atf generate` | Generate Playwright specs and Page Object stubs. |
| `atf verify` | Fail when generated files differ from the model. |
| `atf diff` | Show the structural difference from the saved `model.json` (`--text` prints the current model). |
| `atf check` | Run the full static pipeline (model, generated-file drift, completeness, obligations, test-id gate, minimal set). |
| `atf coverage` | Requirement coverage: case → automation → latest run. |
| `atf completeness` | Three-level requirement completeness contract. |
| `atf optimal` | Minimal case set (set cover) and redundant cases. |
| `atf traceability` | Requirement → case → step → Page-function links. |
| `atf manifest` | Requirements and cases manifest for CI and reporting. |
| `atf results` | Latest run manifest from Allure results. |
| `atf utr-lint` | Check requirement text against Simplified Technical English. |
| `atf code-lint` | Check Page Object code for fixed sleeps and weak literal checks. |

The global option `--config=<path>` (or `--config <path>`) selects the configuration file. Without it, `atf` looks for `atf.config.mjs`, `atf.config.js`, or `atf.config.ts` in the working directory (`atf.config.ts` requires Node 22.18+ or `tsx`). `--help`/`-h` and `--version`/`-v` are also available.

### `atf check`

The static pipeline verifies:

1. The model parses, and every referenced requirement code exists.
2. Generated specs and Page Object stubs match the model (`--no-verify` skips this check).
3. Every active UI requirement has at least one case.
4. Every case is automated and has a meaningful assertion (no weak `expect()`).
5. Page Object stubs are implemented.
6. Obligations from requirement text (negative, boundary, branch) are covered; a baseline may pin existing gaps.
7. `data-testid` usage follows the project policy (`testid-allowlist.json`).

The summary also reports the minimal case set (redundant cases and gaps), and ratchet baselines from `quality.baseline.json` fail on regressions. `--json` prints the result as JSON on stdout and the summary on stderr.

### `atf utr-lint`

The English analog of the Russian UTR (simplified technical Russian, based on GOST R 58049-2017) skill. It applies a deterministic subset of Simplified Technical English (ASD-STE100) and of the UTR requirement-table structure:

```bash
npx atf utr-lint                    # lint docs/requirements in strict mode
npx atf utr-lint docs/requirements --mode=normal
npx atf utr-lint --json
npx atf utr-lint --warnings-as-errors
```

Rules: long sentences, semicolons, passive voice, hedges, contractions, phrasal verbs, nominalizations, plus table-structure checks (row width, malformed codes, empty cells). Exit code 1 on errors, or on any finding with `--warnings-as-errors`. The linter checks form only and never rewrites meaning. See [docs/utr.md](docs/utr.md) for the rule table and for configuring obligation patterns in another language.

`utr.lint` in the project config selects the rule set and adds custom regex rules:

```js
utr: {
    lint: {
        ruleset: "ste100", // "ste100" (English, default) or "ru-utr" (Russian)
        maxWords: 20,
        allowedWords: ["payload"],
        rules: [{ id: "CUSTOM-01", severity: "warning", pattern: "TODO", message: "remove TODO" }],
    },
}
```

The `ru-utr` rule set (`RU-01`–`RU-09`) covers sentence length, semicolons, bureaucratisms, verb + verbal noun, passive voice, complex sentences, vague formulations, marketing words, and dangling conjunctions.

### `atf code-lint`

Static rules for Page Object code:

```bash
npx atf code-lint            # findings on stdout, summary on stderr
npx atf code-lint --json
```

- `forbidden-sleep` — a fixed delay (`waitForTimeout`, `sleep`) instead of an explicit condition.
- `weak-literal-check` — a `check` whose assertions only look for a literal label (`"x" in value`, `value.includes("x")`, `toContainText("x")`) instead of the actual field or state value.
- `unreadable-file` — a Page Object the linter cannot read or parse.

Exit code 1 when there is at least one finding. `paths.pageHelperDirs` adds reusable helper directories to the scan; they are also scanned for `@assertion` helpers. `lint.code.allow` in the project config suppresses entries by path relative to `pagesDir` or to a helper directory, optionally per function:

```js
lint: { code: { allow: ["pages/legacy.ts", "pages/shop.ts:weak-label"] } },
```

A justified fixed wait can be suppressed inline on the call line or the line above: `page.waitForTimeout(300); // atf: allow-sleep -- angular re-render` (Python/TS comments use the same `atf: allow-sleep` marker).

### Runtime context and graph navigation

Generated specs pass the project fixtures into the Page Object context:

- `runtime.buildFixture` / `runtime.apiFixture` provide `ctx.build` / `ctx.api`.
- `runtime.assertions` injects `ctx.softAssert(cond, options)` and `ctx.knownBug(bugs, options)`. Without a provider `softAssert` behaves like `assert` and `knownBug` swallows nothing; with a provider `build` is required.
- `ctx.waitUntil(predicate, { timeout, interval, msg })` polls until the predicate is truthy; `ctx.waitFor(target, { state, timeout })` waits for a CSS selector, a Playwright locator or a predicate (also exported as `waitFor(pageOrCtx, target, options)`; `timeout` and `interval` are seconds); `ctx.trackCleanup(callback)` (or `trackCleanup(ctx, callback)`) registers teardown that runs LIFO after `runCase` / `runChain`, even when a step fails.
- `ctx.state` is a shared dictionary for the whole case/chain (`ctx.setState(key, value)` / `ctx.getState(key, fallback)`); all chain segments see the same object. A model step with `save: <key>` stores the action return value there automatically.
- `ctx.skip(reason)` raises a framework skip: cleanup callbacks still run, and in a chain only the affected segment is skipped while the remaining segments execute. Generated TypeScript specs translate it to `test.skip(true, reason)`.
- `ctx.attach_text/json/bytes(name, content)` in Python and `ctx.attachText/Json/Bytes(name, content, options)` in TypeScript attach diagnostics (HTTP response, logs, JSON) to the current Allure step; generated TypeScript specs wire `allure.attachment(...)` automatically. TypeScript `options` accepts `contentType` and `fileExtension`; Python `attach_bytes` accepts `mime_type` and `extension`. Serialization failures and attach callback errors are ignored so diagnostics never break a test.
- Step data after `|` may be a JSON object or array (`| {"timeout": 10}`); a token that starts with `{` or `[` must be valid JSON. Nested strings such as `"Data.unique('e2e')"` and `"Data.ref('created')"` are rendered as runtime expressions.
- `NestedTable` (runtime export, both stacks) wraps a repeatable table inside a form/drawer: locate it by header labels, add/fill/delete rows, read row values, select combobox/choice-input values; `clickJs` / `click_js` and `pickOption` / `pick_option` are the underlying overlay-safe helpers, and `normText` / `norm_text` and `compactText` / `compact_text` normalize UI text for comparisons.

`runtime.graphNavigation` (`menuWaitMs`, `collapseButton`, `urlAliases`, `readySelectors`, `readyTimeout`, or `false` to disable) generates `open-menu-*`, `open-page-*` and `page-*-opened` functions from the node `url` / `menu` / `ready` metadata; the helpers come from `runtime.graphImport` (default: the package runtime entry). A node may declare `ready: <selector>` (or `readySelectors` in config, which takes precedence); the generated navigation waits for that selector after opening the page, with `readyTimeout` in seconds (default 10). The generated graph Page Object carries an `atf-generated-sha256` fingerprint: `generate` rewrites it while it is untouched, keeps a hand-edited file, and `verify` reports the drift.

Page Objects share one module per table by default; `page-object: <table-id>` in a table header makes several model tables reuse the same Page Object file (for example when one UI page has two datagrids). Reusable helper methods may be marked with `@assertion` (TypeScript) or `@assertion` from `ai_autotest_framework.runtime` (Python); a plain TypeScript function uses `const helper = assertion(fn)`. Simple aliases (`const alias = helper`, `alias = helper`) inherit the assertion mark. Only explicitly marked helpers count for method calls (`obj.method()`), so a method name never matches a same-file helper by accident. A wrapper call can also be marked inline with `# atf: assertion` (Python) or `// atf: assertion` (TypeScript) on the call line or the line above when the call is hidden behind dynamic dispatch. `paths.pageHelperDirs` tells the analyzer where to find them. A Page Object with dynamically registered keys may declare `PAGE_ACTIONS` / `PAGE_CHECKS` (arrays or object keys) to suppress generated stubs and drift for those keys; a manifest key the model never uses is still reported as an extra key.

Duplicate action/check keys are rejected by the runtime registry and reported by `verify` / `check`. A table or case may set `standalone: false` (alias `link-only: true`) so a linked target case is generated only as a chain segment, not as an independent test. Run `atf parse --fix-standalone` to mark link-target cases automatically. `standalone: false` is an error when the case is not a link target or when the model has no graph, because it would produce no test. Links from direct pages (`menu-source: false`) get a synthesized direct `open-page-*` transition when the target node has a static URL. A linked chain collects `tableFixtures`, `tableMarkers`, `fixtures:` and `markers:` from every table and case participating in the chain. A table with `node: none` is not attached to the graph: its cases run from the table Page Object without route steps, and its `screens:` feed completeness and reverse route coverage. Step/expectation data can reference `ctx.state` with `Data.ref("key")` or `{"$state": "key"}` / `{"$ref": "key"}`; values are resolved for every action/check, including linked chain segments.

UTR obligation extraction ignores inline code and quoted literals (`disabled`, `hidden` in UI labels do not create obligations) and accepts `utr.ignorePatterns` for additional project terms. Branch terms are still read from the original text, so alternatives written as literals stay provable. Set `utr.obligationRuleset: "ru-utr"` (or `"auto"` to follow `utr.lint.ruleset`) for built-in Russian negative/boundary/branch patterns; the default remains English for compatibility. The `ru-utr` negative signal also accepts wording such as «ошибка» and «не сохранён». Set `utr.strictBranchCoverage: true` to require branch alternatives to be proved by distinct step or expectation parts instead of one combined phrase.

Duplicate requirement codes are an error in every command, not only in `atf check`.
## Requirement documents

Requirements are Markdown tables:

```markdown
| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `AUTH-LOGIN-01` | A guest signs in with an email and a password. | guest | /login | UI | guest |
```

The `Check` column is the requirement kind: `UI` for a requirement that an end-to-end case must cover, or another value (for example `reference`) for a requirement proved by unit tests. The optional `Visibility` column names the roles that see the requirement.

`docs/requirements/index.md` is the epic catalog: epic code, name, features. Codes have the form `EPIC-FEATURE-NN`. The framework reads the epic and feature names from the catalog.

## Vendored skills

The `vendor/` directory keeps two MIT-licensed skills, pinned for stability:

- `vendor/russian-utr-skill/` — the Russian UTR skill (simplified technical Russian, based on GOST R 58049-2017).
- `vendor/asd-ste100-skill/` — the English analog, based on ASD-STE100 Simplified Technical English, by Dustin Yuchen Teng.

Both are reference material for authors and AI agents; the framework does not load them at runtime. `atf utr-lint` is implemented natively in both packages (TypeScript and Python) and does not run the vendored scripts.

See `PROVENANCE.md` in each directory for origin, commit, and license.

## License

MIT. See [LICENSE](LICENSE).

## Python projects

For pytest + Playwright + Allure projects install the Python package:

```bash
pip install ai-autotest-framework
# with pytest, pytest-playwright, playwright, allure-pytest, and pytest-subtests for generated tests:
pip install "ai-autotest-framework[runtime]"
# or, from a checkout:
pip install -e ".[runtime,dev]"
# or, from the repository tag:
pip install "ai-autotest-framework[runtime] @ git+https://github.com/vsofin/ai-autotest-framework@v0.9.0"
```

The framework core has no runtime dependencies. Generated Python specs require `pytest`, `pytest-playwright`, `allure-pytest`, and `pytest-subtests` (for chained scenarios), plus `playwright`; the `runtime` extra installs all of them. Install Playwright browsers separately with `python -m playwright install chromium`.

Configuration is `atf.config.py` (`atf.config.json` and `atf.config.toml` on Python 3.11+ are also supported). Run `atf` or `atf-py` (the same CLI under a non-colliding name when the npm `atf` is on `PATH`), or `python -m ai_autotest_framework`, with the same commands (`parse|generate|verify|check|...`). Relative paths resolve against the configuration file.
See [docs/python.md](docs/python.md) and the runnable [examples/basic-py](examples/basic-py).

## Allure steps in TypeScript

Generated TypeScript specs pass `step: (name, body) => allure.step(name, body)` to `runCase`. Use the framework runner from `ai-autotest-framework/step` (the example `e2e/step.ts` re-exports it), or make a custom `runCase` call `context.step` around every action and check:

```ts
import { runCase } from "ai-autotest-framework/step";
```

`runCase` wraps each model step and each expectation into its own step when `context.step` is provided. Without `context.step` it still executes actions and checks, but no framework steps are recorded.

### State graph and transitions

A model directory may contain one or more `*.graph.md` files that declare state
nodes (URL templates) and explicit transitions. A graph header may carry
`role: <role>[, <role2>]`; role graphs must have non-overlapping roles, and a
common graph without `role:` cannot be combined with them. Each graph is
validated and traversed independently: URL templates, menu edges and shortest
routes never cross graphs, and a table with `node:`/`kind:` attaches to the graph
whose roles include its `role:` (a multi-role table selects one explicitly with
`graph: <graph.id>`). Chained `-> link:` targets must belong to the same graph.
Tables attach to nodes with `node:` and `kind: positive|negative`; every node
with tables needs both kinds unless it sets `allow-single-kind: true`. A table
may set `route: <node>` when graph route steps must stop at a static predecessor
and the table steps open a dynamic target such as `/takt/:id`; a case may
override it with a `route: <node>` line after `## tcN`. The start node may
carry tables only with `allow-start-tables: true`. `graphPageForCase(model,
caseId)` resolves the graph Page Object of a case, and `graphDeclared` keeps an
explicit `graph:` field separate from the resolved `table.graph`. Nodes
with `menu: <label>` are reachable from every menu-enabled node in one click; a
root node without tables is the start state. Table branches may link to other
scenarios with `-> link: <node> | <table.tcN>, ...`; the framework expands links
into separate e2e scenarios via shortest routes (at most two redirects), starts
every generated test with `open()` of the root page, and runs chained branches
with `runChain` (TypeScript) or `run_chain` with pytest `subtests` (Python).
`execution.states` and `execution.path` include every node traversed by the
route steps (start and intermediate screens). Graph Page Objects
(`<graph>_graph.py` / `<graph>_graph.ts`) contain the menu-click route actions
of their graph; the assembled model keeps `model.graphs` for all graphs and
`model.graph` for a single graph. Legacy `*.model.md` tables with `path:`
continue to work alongside graph tables during migration.

- **Edge expectations.** An explicit `## edge:` step may carry `=>` expectations
  like a table step; they resolve into graph Page Object checks and are merged
  into every spec of the graph.
- **Graph policy.** The `graph` section of `atf.config` controls assembly:
  `menuStep: { text, id }` templates (`{label}`, `{node}`; default Russian text
  and the `open-menu-{node}` key), `requireKindPairs` (default `true`),
  `allowStartTables` (default `false`), `maxLinks` (default `2`). The options reach
  the model source through `ModelSource.load(ctx.options)`.
- **Role matrix.** A table with several roles produces one execution per role
  (`execution.role`, test id suffix `[role]`), each with the fixture of its role;
  a chain segment of another role gets its own `page` in `runChain`/`run_chain`.
- **Case states and diff.** `caseStates(model, caseId)` returns the start, route
  and table nodes of a case and is used by `atf check` and `atf completeness`;
  `atf diff` reports changed graph nodes, edges and executions. The TypeScript
  and Python ports write the same `model.json`.

Requirements with `Screen: /a -> /b` require every screen on the generated
route; comma-separated screens remain alternatives.
