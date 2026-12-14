# AI Autotest Framework

[Russian version](README.ru.md)

Text-first, AI-friendly end-to-end testing for TypeScript projects.

Test cases live in readable Markdown models. The framework compiles them into a
single model, generates Playwright specs and Page Object stubs, and links every
step to a requirement. CI gates check coverage, weak assertions, test-id
policy, requirement completeness, and the minimal case set.

The framework is project-agnostic. A project supplies paths, roles, runtime
fixtures, and source adapters through one configuration file.

## Why

- **Review tests like text.** A test case is a few lines of Markdown. Changes
  are reviewed in a normal `git diff`, without a binary editor or a DSL.
- **Generation, not handwriting.** Specs and Page Object stubs are generated
  from the model. `atf verify` fails when a generated file drifts from it.
- **Traceability by construction.** Every case names requirement codes. The
  toolchain reports requirement → case → step → Page-function links and the
  reverse code coverage.
- **AI-friendly.** The format is compact and unambiguous. An LLM can add a
  case, and a human can review the diff.
- **Quality gates.** Weak `expect()`, empty stubs, overloaded cases, redundant
  cases, missing `data-testid` — all are reported deterministically.

## Status

Pre-release (`0.1.x`). The public API is stable enough for the first external
project, but it can change in minor versions. The package is not published to
npm yet; install it from GitHub.

## Install

```bash
npm install --save-dev "github:vsofin/ai-autotest-framework#v0.1.0"
npx atf --help
```

Requirements: Node.js 22.6 or later, TypeScript 5.9 (installed as a
dependency). Playwright is required by the generated specs, not by the
framework core.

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
        emailDomain: "example.com",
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
npx atf check        # the full static pipeline
```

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

Data cells accept a literal (`"user@example.com"`), a number, or a built-in
generator call (`Data.email()`, `Data.uuid()`, `Data.phone()`). A step may have
several expectations.

The parser reports problems with file and line. `atf parse` exits non-zero on
problems, and `atf generate` refuses to run on a broken model.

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

Global option `--config=path` selects the configuration file; the default is
`atf.config.mjs` in the working directory.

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

The English analog of the Russian UTR (unified text requirements) skill. It
applies a deterministic subset of Simplified Technical English (ASD-STE100) and
of the UTR requirement-table structure:

```bash
npx atf utr-lint                    # lint docs/requirements in strict mode
npx atf utr-lint docs/requirements --mode=normal
npx atf utr-lint --json
```

Rules: long sentences, semicolons, passive voice, hedges, contractions,
phrasal verbs, nominalizations, plus table-structure checks (row width,
malformed codes, empty cells). Exit code 1 on errors. The linter checks form
only and never rewrites meaning. See [docs/utr.md](docs/utr.md) for the rule
table and for configuring obligation patterns in another language.

## Requirement documents

Requirements are Markdown tables:

```markdown
| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `AUTH-LOGIN-01` | A guest signs in with an email and a password. | guest | /login | UI | guest |
```

The `Check` column is the requirement kind: `UI` for a requirement that an
end-to-end case must cover, or another value (for example `reference`) for a
requirement proved by unit tests. The optional `Visibility` column names the
roles that see the requirement.

`docs/requirements/index.md` is the epic catalog: epic code, name, features.
Codes have the form `EPIC-FEATURE-NN`. The framework reads the epic and feature
names from the catalog.

## Completeness levels

The `completeness` command checks three independent levels:

1. **Contract** — every UI requirement has a role, a screen, an automated case,
   and either a full automation or an explicit known issue. Unit tests link to
   a requirement with `// req: CODE`.
2. **Obligations** — the requirement text implies negative, boundary, or branch
   checks, and some case proves each one. Detection is language-neutral; the
   patterns are configurable via `utr` in the configuration.
3. **Reverse coverage** — every route from the app code has a table, and every
   `data-testid` in the UI sources is used or listed in the allowlist.

## Relation to SVARGA

The framework is extracted from the E2E core of the
[SVARGA](https://github.com/vsofin/svarga) project. SVARGA keeps its
project-specific configuration; the framework holds the reusable engine.

## Vendored skills

The `vendor/` directory keeps two MIT-licensed skills, pinned for stability:

- `vendor/russian-utr-skill/` — the Russian UTR skill (Unified Text
  Requirements, based on GOST R 58049-2017).
- `vendor/asd-ste100-skill/` — the English analog, based on ASD-STE100
  Simplified Technical English, by Dustin Yuchen Teng.

Both are reference material for authors and AI agents. The framework itself
does not execute Python: the English linter is native TypeScript.

See `PROVENANCE.md` in each directory for origin, commit, and license.

## License

MIT. See [LICENSE](LICENSE).