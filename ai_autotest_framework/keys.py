"""Step keys of the test model: text slug and collision resolution.

A Page-function key is the slug of the step or expectation text
(`Open the login page` -> `open-the-login-page`). An explicit `id:` label in
the model overrides the key. Cyrillic transliteration data lives in
`translit.json` so the source stays readable.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

_TRANSLIT_PATH = Path(__file__).with_name("translit.json")
try:
    _data = json.loads(_TRANSLIT_PATH.read_text(encoding="utf-8"))
    _TRANSLIT: dict[str, str] = {chr(item[0]): item[1] for item in _data}
except (OSError, ValueError, IndexError, TypeError) as error:
    raise RuntimeError(
        f"Cannot load the transliteration table {_TRANSLIT_PATH}: {error}. "
        "Restore translit.json from the package distribution."
    ) from error


def transliterate(text: str) -> str:
    """Transliterate a string: `Open /mentor` -> `open-mentor`."""
    out = []
    for char in str(text or "").lower():
        out.append(_TRANSLIT.get(char, char))
    return "".join(out)


def slug(text: str) -> str:
    """Slug of step text: lowercase Latin letters/digits joined by dashes."""
    transliterated = transliterate(text)
    return re.sub(r"^-+|-+$", "", re.sub(r"[^a-z0-9]+", "-", transliterated))


def key_of(entry: str | dict | None) -> str:
    """Page-function key for a model step or expectation: explicit id, else slug."""
    if isinstance(entry, str):
        return slug(entry)
    if not isinstance(entry, dict):
        return ""
    explicit = entry.get("id")
    if explicit:
        return str(explicit)
    return slug(str(entry.get("text") or ""))


def is_redundant_id(text: str, explicit_id: str | None) -> bool:
    """Does the id merely repeat the text slug or its suffixed form?"""
    base = slug(text)
    if not base or not explicit_id:
        return False
    return explicit_id == base or re.fullmatch(rf"{re.escape(base)}-\d+", explicit_id) is not None


def resolve_keys(entries: list[dict]) -> tuple[list[str], list[str]]:
    """Assign keys to steps/expectations of one table.

    `entries` are `{text, override}` in traversal order. Returns
    `(keys, problems)`. Identical texts share a key; different texts with the
    same slug get `-2`, `-3` suffixes.
    """
    problems: list[str] = []
    owners: dict[str, str] = {}
    key_by_text: dict[str, str] = {}
    keys: list[str] = []

    for entry in entries:
        text = str(entry.get("text") or "")
        override = entry.get("override")
        if override:
            owner = owners.get(override)
            if owner is not None and owner != text:
                problems.append(f'key "{override}" is already used by another text')
            owners[override] = text
            keys.append(override)
            continue
        if text not in key_by_text:
            base = slug(text)
            if not base:
                problems.append(f'cannot derive a key from text "{text}": add an id: label')
                key_by_text[text] = text
                keys.append(text)
                continue
            key = base
            number = 1
            while key in owners and owners[key] != text:
                number += 1
                key = f"{base}-{number}"
            owners[key] = text
            key_by_text[text] = key
        keys.append(key_by_text[text])

    return keys, problems
