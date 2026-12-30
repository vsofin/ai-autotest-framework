"""Shared CLI utilities: parsing `--flag`, `--name=value` and `--name value`."""

from __future__ import annotations

import re

CliOptions = dict[str, str | bool]

# Flags that never take a separate value argument (`--json path` keeps `json` a flag).
_VALUELESS_FLAGS = {
    "no-write",
    "text",
    "json",
    "no-verify",
    "static",
    "next",
    "check",
    "strict",
    "warnings-as-errors",
    "fix-standalone",
}


def parse_cli_options(argv: list[str]) -> CliOptions:
    options: CliOptions = {}
    index = 0
    while index < len(argv):
        arg = argv[index]
        index += 1
        match = re.match(r"^--([^=]+)(?:=(.*))?$", arg)
        if not match:
            continue
        name = match.group(1)
        inline = match.group(2)
        if inline is not None:
            options[name] = inline
        elif index < len(argv) and name not in _VALUELESS_FLAGS and not argv[index].startswith("--"):
            options[name] = argv[index]
            index += 1
        else:
            options[name] = True
    return options


def option_string(options: CliOptions, name: str) -> str | None:
    value = options.get(name)
    return value if isinstance(value, str) else None


def option_flag(options: CliOptions, name: str) -> bool:
    return options.get(name) is True
