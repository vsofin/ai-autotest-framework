# AI Autotest Framework

[Russian version](README.ru.md)

**Generate complete UI E2E autotests from a single prompt or a requirement change — and prove deterministically that nothing is missed.**

AI agents are fast at writing Playwright tests, but without deterministic guardrails you cannot tell whether the generated suite actually covers every requirement, tests negative and boundary paths, uses real assertions instead of empty stubs, or leaves UI screens untested.

**AI Autotest Framework (`atf`)** turns requirements and test models into a closed-loop, machine-verified contract:

1. You update a requirement table in Markdown (or give an AI agent a single prompt to add a feature and its tests).
2. The agent writes or updates compact `*.model.md` test cases and implements the Page Object methods.
3. `atf generate`, `atf verify`, and `atf check` deterministically verify that every requirement, every role, every negative/boundary/branch obligation, every route, and every `data-testid` is genuinely covered — with real assertions and a minimal non-redundant suite.

If the pipeline passes, coverage completeness is not an assumption — it is a verified fact.

The framework is project-agnostic. Any TypeScript project supplies its paths, roles, runtime fixtures, and source adapters through a single `atf.config.mjs` file.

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
| **Unambiguous requirements** | Deterministic controlled-language linter implementing an **ASD-STE100** (Simplified Technical English) and **UTR** table-structure rule set (`STE-01`–`STE-07`, `UTR-01`–`UTR-03`). Checks sentence length, passive voice, hedges, contractions, phrasal verbs, nominalizations, requirement codes, and table shape. | `typescript/src/utr-lint.ts` (`atf utr-lint`) |
| **Valid, deterministic test model** | Line-oriented **Markdown DSL parser** with exact `file:line` diagnostics, built-in data-generator validation, **Unicode-to-Latin transliteration** (`typescript/src/translit.json`), deterministic slugging, collision suffixing, and explicit `#id` conflict detection. | `typescript/src/text-model.ts`, `typescript/src/keys.ts` (`atf parse`) |
| **Zero drift between model and specs** | **Idempotent code generator** producing Playwright `*.spec.ts` and Page Object stubs (`pages/*.ts`), paired with line-ending-normalized exact diff verification (`sameText`, `diffLine`). | `typescript/src/codegen.ts`, `typescript/src/text.ts` (`atf generate`, `atf verify`) |
| **Real assertions, no AI stubs or cheating** | **TypeScript AST walker** (`ts.createSourceFile` + recursive AST traversal) over every Page Object method. Classifies each action/check as `implemented`, `stub` (`throw new NotImplemented`), or `weak` (missing `expect()`, trivial matchers like `toBeTruthy` / `toBeDefined` / `.not.toBeNull()`, or tautologies like `expect(true).toBe(true)`). | `typescript/src/page-ast.ts` (`atf check`, `atf completeness`) |
| **Level 1 — Contract completeness** | **Set/relational matching** across requirements, roles, normalized routes (`normalizeRoute`), model cases, and Page Object statuses. Verifies that every active UI requirement has full (`every`, not just `some`) automation, scoped `req:` expectations, and that non-UI (`reference`) requirements are linked to unit tests via `// req: CODE`. | `typescript/src/completeness.ts`, `typescript/src/requirements.ts`, `typescript/src/coverage.ts` |
| **Level 2 — Semantic obligation coverage** | **Pattern-based obligation extraction** from requirement text into three classes: **negative** (prohibitions, rejections, errors), **boundary** (limits, ranges, empty/max values), and **branch** (alternatives, conditions). Matches each extracted obligation against the corpus of steps, data, and expectations of the linked cases. Language-neutral and configurable via `utr`. | `typescript/src/utr-obligations.ts` (`atf completeness`, `atf check`) |
| **Level 3 — Reverse code coverage** | **AST & source extraction** of application routes and `data-testid` attributes from UI source files (`typescript/src/ts-app.ts`), cross-checked against `data-testid` usage parsed from Page Objects and test helpers (`typescript/src/page-ast.ts`). Enforces a strict `testid-policy.json` allowlist gate requiring a written reason (`MIN_REASON >= 8` chars) for any untested `data-testid`. | `typescript/src/ts-app.ts`, `typescript/src/testid-gate.ts`, `typescript/src/completeness.ts` |
| **Minimal non-redundant suite** | **Greedy Set Cover** over coverage elements (`req:<CODE>`, `role:<CODE>:<role>`, `obl:<CODE>:<kind>`). Partitions cases into `essential` (sole cover of an element), `selected` (greedy cover), `redundant` (100% subsumed by other cases), and `service`, while reporting uncovered `gaps`. | `typescript/src/optimal.ts` (`atf optimal`, `atf check`) |
| **No quality regressions** | **Monotonic ratchet baselines** comparing current counts of known gaps, weak checks, and redundant cases against committed baselines; any increase fails CI. | `typescript/src/baseline.ts` (`atf check`, `atf completeness`, `atf optimal`) |
| **End-to-end traceability & run proof** | **Bidirectional traceability graph** (`Requirement → Case → Step → Page Object Function`) combined with **Allure JSON result ingestion** to map actual Playwright execution outcomes back to requirement codes. | `typescript/src/traceability.ts`, `typescript/src/results.ts`, `typescript/src/manifest.ts`, `typescript/src/coverage.ts` |

### Libraries & runtime stack

The framework core intentionally minimizes dependencies so that verification is fast, portable, and deterministic:

- **`typescript` (`^5.9.3`) — TypeScript Compiler API** (the sole runtime dependency): powers Page Object AST analysis, weak-assertion detection, `data-testid` extraction from TSX/TS sources, and code reference scanning.
- **Node.js Standard Library (`>=22.6`)**: `node:fs`, `node:path`, `node:url`, and `node:test` for zero-dependency file processing, CLI execution, and unit testing.
- **Playwright (`@playwright/test`)**: target execution runtime for the generated `*.spec.ts` files and Page Objects (peer requirement of the host project, not bundled in the core).
- **Allure Results (JSON)**: standard test-result format read by `atf results` and `atf coverage` to prove that every requirement not only has code, but actually passed in the latest run.
- **Controlled-language specifications (`vendor/`)**: MIT-licensed reference skills for **ASD-STE100** (Simplified Technical English) and **Russian UTR** (GOST R 58049-2017) used by authors and AI agents when writing requirements.

## Status

Pre-release (`0.2.x`). The public API is stable enough for external projects, though minor versions may evolve. The package is distributed via npm and PyPI as `ai-autotest-framework`; to install this revision from a tag, use `github:vsofin/ai-autotest-framework#v0.2.1`.

## Install

```bash
npm install --save-dev ai-autotest-framework
npx atf --help
```

Or install directly from the repository tag:

```bash
npm install --save-dev "github:vsofin/ai-autotest-framework#v0.2.1"
```

Requirements: Node.js 22.6 or later, TypeScript 5.9 (installed as a dependency). Playwright (`@playwright/test`) and `allure-js-commons` are required by the generated TypeScript specs, not by the framework core:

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

Then:

```bash
npx atf parse        # model/model.json + a summary
npx atf generate     # specs and Page Object stubs
npx atf verify       # fail if generated files drift from the model
npx atf check        # the full static completeness pipeline
```

The repository ships two examples: `examples/basic-ts` is a gates-only fixture for `parse`, `generate`, `verify`, `check`, and `utr-lint` (it has no Playwright config or test dependencies), while `examples/basic-py` is a runnable pytest example.

## The model format

One file is one table (a screen or a section). File name: `<table.id>.model.md`.

| Line | Meaning |
| --- | --- |
| `# table: <id>` | Table id, lowercase dotted slug (`auth.login`). Required. |
| `title: <text>` | Human title. Optional. |
| `role: <role>[, <role>]` | Roles of the table. Required. |
| `tags: <tag>, ...` | Tags inherited by every case. Optional. |
| `path: /a -> /b` | Screen chain. `Title (/url) -> Title (/url)` form is also accepted. |
| `## tc<N>: <title> [REQ-...] @tag` | A case. Requirement codes and tags are optional. |
| `- <step text> [#id] [\| "data"]` | A step. The explicit id stabilizes the generated function name. |
| `  => <text> [REQ-...] [\| "data"]` | An expectation of the step above. |

Data cells accept a literal (`"user@example.com"`), a number, or a built-in generator call (`Data.text()`, `Data.digits()`, `Data.email()`, `Data.int(min, max)`, `Data.oneOf(...)`, `Data.date(minYear, maxYear)`, `Data.env(name, fallback)`). A step may have several expectations.

### Lightweight runtime entry (`ai-autotest-framework/runtime`)

Test workers and light scripts can import runtime helpers from `"ai-autotest-framework/runtime"` without pulling `typescript` or `node:fs`:

```ts
import { GENERATORS, createData, keyOf } from "ai-autotest-framework/runtime";

export { GENERATORS };
export const Data = createData({ emailDomain: "my-project.test" });
```

Exported symbols: `transliterate`, `slug`, `keyOf`, `Data`, `GENERATORS`, `createData`, `normalizeEol`, `sameText`, `diffLine`. This entry is **Node-only** (not a browser entry), because `data.ts` uses `node:crypto` and `process.env`. Email domain resolution priority in `createData`: `options.emailDomain` → `process.env.ATF_EMAIL_DOMAIN` → `"example.test"`, with a shared per-process serial counter across instances. Parser helpers (`resolveKeys`, `isRedundantId`) remain on the root entry.

The parser reports problems with file and line. `atf parse` exits non-zero on problems, and `atf generate` refuses to run on a broken model.

## Commands

| Command | What it does |
| --- | --- |
| `atf parse` | Parse `*.model.md` into `model/model.json`; print a summary. |
| `atf generate` | Generate Playwright specs and Page Object stubs. |
| `atf verify` | Fail when generated files differ from the model. |
| `atf diff` | Show the structural difference from the committed model. |
| `atf check` | Run the full static pipeline (model, coverage, completeness, minimal set). |
| `atf coverage` | Requirement coverage: case → automation → latest run. |
| `atf completeness` | Three-level requirement completeness contract. |
| `atf optimal` | Minimal case set (set cover) and redundant cases. |
| `atf traceability` | Requirement → case → step → Page-function links. |
| `atf manifest` | Requirements and cases manifest for CI and reporting. |
| `atf results` | Latest run manifest from Allure results. |
| `atf utr-lint` | Check requirement text against Simplified Technical English. |

Global option `--config=path` selects the configuration file; the default is `atf.config.mjs` in the working directory.

### `atf check`

The static pipeline verifies:

1. The model parses, and every referenced requirement code exists.
2. Every active UI requirement has at least one case.
3. Every case is automated and has a meaningful assertion (no weak `expect()`).
4. Page Object stubs are implemented.
5. Obligations from requirement text (negative, boundary, branch) are covered.
6. The case set is close to minimal: redundant cases and coverage gaps.
7. `data-testid` usage follows the project policy.

### `atf utr-lint`

The English analog of the Russian UTR (unified text requirements) skill. It applies a deterministic subset of Simplified Technical English (ASD-STE100) and of the UTR requirement-table structure:

```bash
npx atf utr-lint                    # lint docs/requirements in strict mode
npx atf utr-lint docs/requirements --mode=normal
npx atf utr-lint --json
```

Rules: long sentences, semicolons, passive voice, hedges, contractions, phrasal verbs, nominalizations, plus table-structure checks (row width, malformed codes, empty cells). Exit code 1 on errors. The linter checks form only and never rewrites meaning. See [docs/utr.md](docs/utr.md) for the rule table and for configuring obligation patterns in another language.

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

- `vendor/russian-utr-skill/` — the Russian UTR skill (Unified Text Requirements, based on GOST R 58049-2017).
- `vendor/asd-ste100-skill/` — the English analog, based on ASD-STE100 Simplified Technical English, by Dustin Yuchen Teng.

Both are reference material for authors and AI agents. The framework itself does not execute Python: the English linter is native TypeScript.

See `PROVENANCE.md` in each directory for origin, commit, and license.

## License

MIT. See [LICENSE](LICENSE).

## Python projects

For pytest + Playwright + Allure projects install the Python package:

```bash
pip install ai-autotest-framework
# with pytest, pytest-playwright, playwright, and allure-pytest for generated tests:
pip install "ai-autotest-framework[runtime]"
# or, from a checkout:
pip install -e ".[runtime,dev]"
# or, from the repository tag:
pip install "ai-autotest-framework[runtime] @ git+https://github.com/vsofin/ai-autotest-framework@v0.2.1"
```

The framework core has no runtime dependencies. Generated Python specs require `pytest`, `pytest-playwright`, and `allure-pytest` (plus `playwright`), which the `runtime` extra installs.

Use `atf.config.py` and run the same commands (`atf parse|generate|verify|check|...`; `atf-py` is the same CLI under a non-colliding name when the npm `atf` is also on `PATH`).
See [docs/python.md](docs/python.md) and the runnable [examples/basic-py](examples/basic-py).

## Allure steps in TypeScript

Generated TypeScript specs pass `step: (name, body) => allure.step(name, body)` to `runCase`. Use the framework runner from `ai-autotest-framework/step` (the example `e2e/step.ts` re-exports it), or make a custom `runCase` call `context.step` around every action and check:

```ts
import { runCase } from "ai-autotest-framework/step";
```

`runCase` wraps each model step and each expectation into its own step when `context.step` is provided. Without `context.step` it still executes actions and checks, but no framework steps are recorded.
