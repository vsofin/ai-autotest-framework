"""Command-line entry point of the AI Test Framework (`atf`).

Python projects use this CLI (installed via pip). TypeScript projects use the
Node CLI from the same repository; both share the Markdown model/requirements
format and the CLI commands.
"""

from __future__ import annotations

import json
import sys
from typing import Any

from .cli_options import parse_cli_options
from .code_lint import code_lint_command
from .codegen import verify_generated_files, write_generated_files
from .completeness import completeness_command
from .config import load_config
from .fixes import fix_standalone_targets
from .coverage import coverage_command, read_model_json
from .manifest import manifest_command
from .model_view import diff_models, format_diff, format_summary, load_model, model_text, write_model_json
from .optimal import optimal_command
from .results import results_command
from .runner import run_core_check
from .traceability import traceability_command
from .utr_lint import utr_lint_command

COMMANDS = (
    "parse",
    "generate",
    "verify",
    "diff",
    "check",
    "coverage",
    "completeness",
    "optimal",
    "traceability",
    "manifest",
    "results",
    "utr-lint",
    "code-lint",
)

HELP = """AI Test Framework (atf) — Python CLI

Text-first, AI-friendly end-to-end tests for Python and TypeScript projects.
This entry point serves Python (pytest + Playwright + Allure) projects; the
Node CLI serves TypeScript projects.

Usage:
  atf <command> [options]

Commands:
  parse         Parse *.model.md into model/model.json (--fix-standalone inserts standalone: false)
  generate      Generate pytest specs and Page Object stubs
  verify        Verify that generated files match the model
  diff          Show the structural difference from the committed model
  check         Run the full static verification pipeline
  coverage      Report requirement coverage (case -> automation -> run)
  completeness  Validate requirement completeness (3 levels)
  optimal       Compute the minimal case set (set cover)
  traceability  Build requirement -> case -> step -> Page-function links
  manifest      Build the requirements and cases manifest
  results       Build the latest run manifest from Allure results
  utr-lint      Check requirement text against Simplified Technical English
  code-lint     Check Page Object code for fixed sleeps and weak literal checks

Global options:
  --config=path   Project configuration file (default: atf.config.py)
  --help, -h      Show this help
  --version, -v   Show the version
"""


def version() -> str:
    from . import __version__

    return __version__


def _parse_argv(argv: list[str]) -> tuple[str | None, str | None, list[str]]:
    rest: list[str] = []
    config_file: str | None = None
    command: str | None = None
    skip_next = False
    for arg in argv:
        if skip_next:
            skip_next = False
            continue
        if arg.startswith("--config="):
            config_file = arg.split("=", 1)[1]
            continue
        if arg == "--config":
            skip_next = True
            continue
        if command is None and not arg.startswith("-"):
            command = arg
            continue
        rest.append(arg)
    return command, config_file, rest


def _resolve_config_file(argv: list[str], explicit: str | None) -> str | None:
    if explicit is not None:
        return explicit
    if "--config" in argv:
        index = argv.index("--config")
        if index + 1 < len(argv):
            return argv[index + 1]
    return None


def _standalone_fix_dir(config: dict[str, Any]) -> str | None:
    source = config.get("modelSource")
    if source is not None:
        directory = getattr(source, "directory", None)
        return directory if isinstance(directory, str) and directory else None
    return config["paths"].get("modelDir")


def _run_parse(config: dict[str, Any], argv: list[str]) -> int:
    options = parse_cli_options(argv)
    if options.get("fix-standalone") is True:
        directory = _standalone_fix_dir(config)
        if not directory:
            print("Standalone fix skipped: modelSource has no text model directory.")
        else:
            before = load_model(config)
            known = set(before["problems"])
            rejected = False

            def _validate(_changed: list[str]) -> bool:
                nonlocal rejected
                after = load_model(config)
                ok = all(problem in known for problem in after["problems"])
                if not ok:
                    rejected = True
                return ok

            changed = fix_standalone_targets(directory, validate=_validate)
            if rejected:
                print("Standalone fix skipped: it would make the model invalid.")
            elif changed:
                print(f"Fixed standalone: false for {len(changed)} case(s): {', '.join(changed)}")
            else:
                print("No standalone fixes needed.")
    loaded = load_model(config)
    print(format_summary(loaded["model"], loaded["problems"], loaded["coverage"]))
    if loaded["problems"]:
        print(
            f"Parse problems: {len(loaded['problems'])}. Fix the model and run `atf parse` again.",
            file=sys.stderr,
        )
        return 1
    if options.get("no-write") is True:
        print("Model not written (--no-write).")
        return 0
    write_model_json(loaded["model"], config["paths"]["modelJson"])
    print(f"Model written: {config['paths']['modelJson']}")
    return 0


def _run_generate(config: dict[str, Any]) -> int:
    loaded = load_model(config)
    if loaded["problems"]:
        for problem in loaded["problems"]:
            print(f"  - {problem}", file=sys.stderr)
        print("Model has problems; generation stopped.", file=sys.stderr)
        return 1
    written = write_generated_files(loaded["model"], config)
    if not written:
        print("Nothing to generate: specs and Page Objects are up to date.")
        return 0
    print(f"Generated files: {len(written)}")
    for file in written:
        print(f"  {file}")
    return 0


def _run_verify(config: dict[str, Any]) -> int:
    loaded = load_model(config)
    drift = verify_generated_files(loaded["model"], config)
    for problem in loaded["problems"]:
        print(f"  model: {problem}", file=sys.stderr)
    if drift:
        for problem in drift:
            print(f"  {problem}", file=sys.stderr)
        print(f"Drift: {len(drift)} problems. Run `atf generate` or update the model.", file=sys.stderr)
        return 1
    print("Generated specs and Page Objects match the model.")
    return 1 if loaded["problems"] else 0


def _run_diff(config: dict[str, Any], argv: list[str]) -> int:
    options = parse_cli_options(argv)
    loaded = load_model(config)
    before = read_model_json(config["paths"]["modelJson"])
    if options.get("text") is True:
        print(model_text(loaded["model"]))
    else:
        print(format_diff(diff_models(before, loaded["model"])))
    return 1 if loaded["problems"] else 0


def _run_check(config: dict[str, Any], argv: list[str]) -> int:
    options = parse_cli_options(argv)
    result = run_core_check(config, verify_code=options.get("no-verify") is not True)
    s = result["summary"]
    summary = (
        f"Check: active UI {s['uiActive']}, fully automated {s['automatedFull']}, "
        f"weak checks {s['weakChecks']}, overloaded cases {s['overloadedCases']}, "
        f"obligations {s['obligationsCovered']}/{s['obligationsTotal']}, "
        f"redundant cases {len(s['optimal']['redundant'])}, gaps {len(s['optimal']['gaps'])}."
    )
    if options.get("json") is True:
        print(summary, file=sys.stderr)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(summary)
        for warning in result["warnings"]:
            print(f"  warning: {warning}", file=sys.stderr)
        for problem in result["problems"]:
            print(f"  problem: {problem}", file=sys.stderr)
    return 0 if result["ok"] else 1


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv or "--help" in argv or "-h" in argv:
        print(HELP)
        return 0
    if "--version" in argv or "-v" in argv:
        print(version())
        return 0
    command, config_file, rest = _parse_argv(argv)
    if not command or command not in COMMANDS:
        print(f"Unknown command: {command or '(none)'}", file=sys.stderr)
        print(f"Commands: {', '.join(COMMANDS)}", file=sys.stderr)
        return 2
    config_path = _resolve_config_file(argv, config_file)
    try:
        config = load_config(config_path)
    except Exception as error:
        print(str(error), file=sys.stderr)
        return 2

    try:
        if command == "parse":
            return _run_parse(config, rest)
        if command == "generate":
            return _run_generate(config)
        if command == "verify":
            return _run_verify(config)
        if command == "diff":
            return _run_diff(config, rest)
        if command == "check":
            return _run_check(config, rest)
        if command == "coverage":
            return coverage_command(config, rest)
        if command == "completeness":
            return completeness_command(config, rest)
        if command == "optimal":
            return optimal_command(config, rest)
        if command == "traceability":
            return traceability_command(config, rest)
        if command == "manifest":
            return manifest_command(config, rest)
        if command == "results":
            return results_command(config, rest)
        if command == "utr-lint":
            return utr_lint_command(config, rest)
        if command == "code-lint":
            return code_lint_command(config, rest)
        return 2
    except Exception as error:
        print(str(error), file=sys.stderr)
        return 2


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
