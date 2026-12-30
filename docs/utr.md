# UTR for English projects

UTR (Unified Text Requirements) is a controlled language for requirement
statements. A reader must understand a requirement the same way the author
does, without asking a question. The Russian UTR skill applies the principles
of GOST R 58049-2017 to Russian technical text.

This framework also targets English projects. The English analog of UTR is
**Simplified Technical English (ASD-STE100)**. ASD-STE100 is a controlled
language with 53 writing rules and a controlled dictionary, published by ASD,
the AeroSpace and Defense Industries Association of Europe. It removes the two
main sources of misreading: words with several meanings and sentences with
several possible structures.

## What is included

| Path | What it is |
| --- | --- |
| `vendor/russian-utr-skill/` | The Russian UTR skill (MIT), vendored as a stable snapshot. |
| `vendor/asd-ste100-skill/` | The English analog (MIT), by Dustin Yuchen Teng, pinned to a commit. |
| `typescript/src/utr-lint.ts` | A deterministic TypeScript linter used by `atf utr-lint`. |

The vendored skills are reference material for authors and AI agents. The
framework does not run Python. The vendored `asd-ste100-skill` includes a more
complete Python linter (`scripts/ste-lint.py`); it is optional and useful when
you want the full rule set outside the framework.

## Linter rules

`atf utr-lint` implements a deterministic subset that suits CI:

| Rule | Check | Severity |
| --- | --- | --- |
| `STE-01` | Sentence longer than 20 words (strict) or 25 words (normal). | error in strict, warning in normal |
| `STE-02` | Semicolon: write two sentences. | warning |
| `STE-03` | Passive voice: name the actor. | warning |
| `STE-04` | Hedged or vague word: may, might, various, etc. | warning |
| `STE-05` | Contraction: write the full form. | warning |
| `STE-06` | Phrasal verb: use one plain verb. | warning |
| `STE-07` | Nominalization: use the verb form. | warning |
| `UTR-01` | Malformed requirement code in a table. | error |
| `UTR-02` | Requirement row has fewer than 5 columns. | error |
| `UTR-03` | Empty required cell in a requirement row. | error |

The linter checks form only. It never changes the meaning of the text.

```bash
npx atf utr-lint                          # docs/requirements, strict mode
npx atf utr-lint docs/requirements --mode=normal
npx atf utr-lint --json
npx atf utr-lint --warnings-as-errors
```

Exit code is 1 when an error is found, or when any finding is found with
`--warnings-as-errors`.

## Requirement obligations

The `completeness` command reads the requirement text and extracts
obligations:

- **negative** — the requirement forbids something (`cannot`, `must not`,
  `only the owner`, `read-only`, ...);
- **boundary** — the requirement sets a limit (`from 2 to 40`, `up to 10`,
  `exactly one`, ...);
- **branch** — the requirement describes alternatives (`if`, `otherwise`,
  `"Accepted" or "Returned"`, ...).

Each obligation must be proved by at least one case. Detection is
language-neutral by default (English patterns) and configurable:

Alternative branches without quoted labels are checked by the meaningful
words next to the alternative marker (for example, `tap` and `right` in
`long tap or right click`). Conditional branches are checked by the first
meaningful words of the condition clause.

With `utr.strictBranchCoverage: true`, every branch alternative must be
proved by a distinct step or expectation part instead of one combined phrase.
The `ru-utr` negative signal also accepts wording such as «ошибка» and
«не сохранён».

Inline code spans, quoted literals and `utr.ignorePatterns` are masked before
cues are detected, so a UI label such as `disabled` or "hidden" does not create
an obligation. Branch terms are still read from the original text at the same
offsets, so alternatives written as literals stay provable.
`utr.ignorePatterns` takes `RegExp` values in TypeScript and regex strings (or
compiled patterns) in Python.

`utr.obligationRuleset` selects the built-in pattern set: `"en"` (default),
`"ru"` or `"ru-utr"` for the Russian negative, boundary and branch patterns, and
`"auto"` to follow `utr.lint.ruleset`. Custom `negativePatterns` and
`boundaryPatterns` still replace the defaults of the selected set.

`atf check` fails on an uncovered obligation. A project that still has
legacy gaps pins their number in `completeness.obligationsUncovered` of the
baseline file; a new gap fails the ratchet. `atf completeness --baseline`
checks the same ratchet.

```js
export default defineConfig({
    // ...
    utr: {
        negativePatterns: [/verboten/iu],
        boundaryPatterns: [/von \d+ bis \d+/iu],
        extraNegativePatterns: [/gesperrt/iu],
        ignorePatterns: [/Altbestand/iu],
    },
});
```

`negativePatterns` and `boundaryPatterns` replace the defaults; `extra*`
patterns append to them. The other patterns (`orPattern`, `quotedPattern`,
`conditionalBranchPattern`, `branchContextPattern`, `ignorePatterns`, coverage signals) are
documented in `UtrObligationConfig` in `typescript/src/types.ts`.

The same patterns drive the obligation coverage elements
(`obl:<CODE>:<kind>`) of `atf optimal`, so `atf check` and `atf optimal` agree
on which cases prove a prohibition, a boundary, or a branch.

## Linter rule sets and custom rules

`atf utr-lint` supports two built-in rule sets and project regex rules,
configured by `utr.lint` in `atf.config`:

```js
utr: {
    lint: {
        ruleset: "ru-utr", // "ste100" (default) or "ru-utr"
        maxWords: 20,
        allowedWords: ["payload"],
        rules: [
            { id: "CUSTOM-01", severity: "error", pattern: "TODO", flags: "i", message: "remove TODO" },
        ],
    },
}
```

| Rule | Rule set | Check | Severity |
| --- | --- | --- | --- |
| `STE-01` / `RU-01` | both | Sentence longer than 20 words (strict) or 25 words (normal). | error in strict, warning in normal |
| `STE-02` / `RU-02` | both | Semicolon: write two sentences. | warning |
| `STE-03` | ste100 | Passive voice: name the actor. | warning |
| `STE-04` | ste100 | Hedged or vague word. | warning |
| `STE-05` | ste100 | Contraction. | warning |
| `STE-06` | ste100 | Phrasal verb. | warning |
| `STE-07` | ste100 | Nominalization. | warning |
| `RU-03` | ru-utr | Bureaucratism (канцеляризм): write simpler. | warning |
| `RU-04` | ru-utr | Verb + verbal noun: keep one verb. | warning |
| `RU-05` | ru-utr | Passive voice: name the actor. | warning |
| `RU-06` | ru-utr | Complex sentence (10+ words, 4+ connectives). | warning |
| `RU-07` | ru-utr | Vague formulation. | warning |
| `RU-08` | ru-utr | Marketing word. | warning |
| `RU-09` | ru-utr | Dangling conjunction at the end of a sentence. | warning |
| `UTR-01`–`UTR-03` | both | Requirement table structure (code, columns, cells). | error |
| `CUSTOM` | `rules` | Regex `pattern` (flags `i`, `m`, `s`) against every sentence. | as configured |

`ru-utr` is a deterministic subset of the Russian UTR rules (GOST R 58049-2017)
without morphology; the full rule set with morphology lives in
`vendor/russian-utr-skill`. `rules` are matched against each sentence after
inline code spans are blanked; the finding message is `message` or
`matched "<text>"`.

## Limits

Both the linter and obligation detection use regular expressions, not a
parser. They are deterministic and fast, and they can produce false positives.
Treat warnings as review hints. The tools do not certify compliance with
ASD-STE100 or GOST.
