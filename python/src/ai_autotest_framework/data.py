"""Test Data generators for the model -> auto-tests pipeline.

A Test Data node in the model is either a literal ("e2e: goal") or a generator
call `Data.<name>(arguments)`. The spec generator writes a literal as a string
and a call as an expression, so the value is produced at test run time.
"""

from __future__ import annotations

import calendar
import contextvars
import os
import secrets
import string
import uuid as _uuid

GENERATORS = {
    "text",
    "digits",
    "email",
    "int",
    "oneOf",
    "date",
    "env",
    "uuid",
    "unique",
    "ref",
    "case_token",
    "caseToken",
}

_LETTERS = string.ascii_lowercase
_DIGITS = string.digits
_serial = 0
_case_scope: contextvars.ContextVar[tuple[str, str] | None] = contextvars.ContextVar(
    "atf_case_scope", default=None
)


def enter_case(case_id: str) -> None:
    """Start a new case scope: :func:`case_token` returns one token for it."""
    _case_scope.set((str(case_id), secrets.token_hex(4)))


def case_token(prefix: str = "e2e") -> str:
    """Per-case stable token shared by every generator instance in the context."""
    current = _case_scope.get()
    if current is None:
        current = ("__default__", secrets.token_hex(4))
        _case_scope.set(current)
    base = str(prefix).strip() or "e2e"
    return f"{base}-{current[1]}"


class StateRef:
    """Lazy reference to a value in the current case/chain state."""
    def __init__(self, key: str) -> None:
        self.key = str(key)

    def __repr__(self) -> str:
        return f"StateRef({self.key!r})"


def _pick(alphabet: str, length: int | str) -> str:
    try:
        size = max(1, int(length))
    except (TypeError, ValueError):
        size = 1
    return "".join(secrets.choice(alphabet) for _ in range(size))


class DataGenerators:
    """Built-in Test Data generators with optional project defaults."""

    def __init__(self, email_domain: str | None = None) -> None:
        self._email_domain = email_domain.strip() if email_domain else None

    def text(self, length: int | str = 8) -> str:
        """String of Latin letters and digits: names, notes, titles."""
        return _pick(f"{_LETTERS}{_DIGITS}", length)

    def digits(self, length: int | str = 6) -> str:
        """Digits only: codes, numbers, identifiers."""
        return _pick(_DIGITS, length)

    def email(self) -> str:
        """Email unique within a run."""
        global _serial
        _serial += 1
        domain = self._email_domain or os.environ.get("ATF_EMAIL_DOMAIN", "").strip() or "example.test"
        return f"e2e-{_serial}-{_pick(_LETTERS, 6)}@{domain}"

    def int(self, min_value: int | str = 0, max_value: int | str = 100) -> str:
        """Integer in the inclusive range, returned as a string."""
        low = int(min_value)
        high = int(max_value)
        if low > high:
            raise ValueError(f"Data.int: expected a range min <= max, got {min_value}..{max_value}")
        return str(low + secrets.randbelow(high - low + 1))

    def one_of(self, *values: str) -> str:
        """One of the passed values."""
        if not values:
            raise ValueError("Data.oneOf: expected at least one option")
        return values[secrets.randbelow(len(values))]

    # camelCase alias for parity with the model syntax
    oneOf = one_of

    def date(self, min_year: int | str = 1950, max_year: int | str = 2015) -> str:
        """Date in `YYYY-MM-DD` format within the inclusive year range."""
        low = int(min_year)
        high = int(max_year)
        if low > high:
            raise ValueError(f"Data.date: expected a year range min <= max, got {min_year}..{max_year}")
        year = low + secrets.randbelow(high - low + 1)
        month = 1 + secrets.randbelow(12)
        day = 1 + secrets.randbelow(calendar.monthrange(year, month)[1])
        return f"{year:04d}-{month:02d}-{day:02d}"

    def env(self, name: str, fallback: str) -> str:
        """Data from the run environment: `Data.env("goal", "e2e: goal")`."""
        key = "E2E_DATA_" + "".join(
            char if char.isalnum() and char.isascii() else "_" for char in str(name).strip().upper()
        )
        return os.environ.get(key, fallback)

    def uuid(self) -> str:
        """Random UUID string for unique identifiers."""
        return str(_uuid.uuid4())

    def unique(self, prefix: str = "e2e") -> str:
        """Unique resource name with a prefix: ``default/hm-<hex>``."""
        base = str(prefix).strip() or "e2e"
        return f"{base}-{secrets.token_hex(4)}"

    def enter_case(self, case_id: str) -> None:
        """Start a new case scope: ``case_token`` returns one token for it."""
        enter_case(case_id)

    def case_token(self, prefix: str = "e2e") -> str:
        """Per-case stable token: same suffix in every step and check of the case."""
        return case_token(prefix)

    # camelCase alias for parity with the model syntax
    caseToken = case_token

    def ref(self, key: str) -> StateRef:
        """Reference a value stored in ctx.state by another step or segment."""
        return StateRef(str(key))


def create_data(options: dict | None = None, email_domain: str | None = None) -> DataGenerators:
    """Build a set of Test Data generators with optional project defaults."""
    if isinstance(options, dict):
        email_domain = options.get("emailDomain", email_domain)
    if email_domain is None and options is not None and not isinstance(options, dict):
        email_domain = getattr(options, "email_domain", None)
    return DataGenerators(email_domain=email_domain)


Data = create_data()
