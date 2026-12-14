# Provenance: asd-ste100-skill

- Upstream: <https://github.com/danyuchn/asd-ste100-skill>
- Commit: `c5026c9e262e62bf8c500a46a195a92b2469765f` (branch `master`, 2026-12-14)
- Skill version: 0.4.1
- Author: Dustin Yuchen Teng
- License: MIT (see `LICENSE`)
- Vendored on: 2026-12-14
- Reason: this is the English-language analog of the Russian UTR skill.
  It applies ASD-STE100 (Simplified Technical English) to technical text.
  The copy is pinned to a commit and kept in the repository, so the framework
  does not depend on a mutable third-party branch.
- Changes: `.git` removed; no content changes.

## Contents

- `SKILL.md` — the rules and the workflow.
- `references/` — the rule reference and checklists.
- `scripts/ste-lint.py` — a deterministic Python linter for the structural
  STE rules. It is a reference implementation and is optional: the framework
  ships its own TypeScript linter (`atf utr-lint`, `src/utr-lint.ts`) that
  needs no Python.
- `examples/` — before/after examples.

## Standard

ASD-STE100 is a controlled-language standard published by ASD (AeroSpace and
Defense Industries Association of Europe). The skill applies the principles of
the standard; it does not reproduce the standard verbatim and does not grant
certification.