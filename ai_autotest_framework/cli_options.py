"""Shared CLI utilities: parsing `--flag` and `--name=value`."""

from __future__ import annotations

import re

CliOptions = dict[str, str | bool]


def parse_cli_options(argv: list[str]) -> CliOptions:
    options: CliOptions = {}
    for arg in argv:
        match = re.match(r"^--([^=]+)(?:=(.*))?$", arg)
        if match:
            options[match.group(1)] = match.group(2) if match.group(2) is not None else True
    return options


def option_string(options: CliOptions, name: str) -> str | None:
    value = options.get(name)
    return value if isinstance(value, str) else None


def option_flag(options: CliOptions, name: str) -> bool:
    return options.get(name) is True
