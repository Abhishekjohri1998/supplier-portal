"""Reads a price from a cell that may hold a number, a formula result or typed text."""

import re
from dataclasses import dataclass

CURRENCY_CODES = {"EUR", "USD", "GBP", "INR", "JPY", "CNY", "KRW", "SEK", "CHF", "PLN", "CZK", "THB", "MXN", "TRY", "BRL"}
SYMBOLS = {"€": {"EUR"}, "£": {"GBP"}, "₹": {"INR"}, "₩": {"KRW"}, "¥": {"JPY", "CNY"}, "$": {"USD"}}
EMPTY = {"", "-", "–", "—", "n/a", "na", "tbd", "tbc", "none", "?"}


@dataclass
class Reading:
    value: float | None
    confidence: float = 1.0
    problem: tuple[str, str] | None = None  # (code, message)


def currencies_in(text: str, codes: set[str]) -> set[str]:
    """Every currency a piece of text could mean. '¥' can be two of them."""
    found = {c for c in re.findall(r"[A-Z]{3}", text) if c in codes}
    for symbol, meaning in SYMBOLS.items():
        if symbol in text:
            found |= meaning
    return found


def read_number(value: object) -> Reading:
    if value is None:
        return Reading(None, 0.0)
    if isinstance(value, bool):
        return Reading(None, 0.0, ("not_a_number", "The cell holds true or false, not a price."))
    if isinstance(value, (int, float)):
        return Reading(round(float(value), 4))
    text = str(value).strip()
    if text.lower() in EMPTY:
        return Reading(None, 0.0)
    # Only currencies and spaces may stand next to the number. Any other word means it needs a person.
    digits = re.sub(rf"(?i)\b({'|'.join(sorted(CURRENCY_CODES))})\b|[€£₹₩¥$\s']", "", text)
    if "%" in text:
        return Reading(None, 0.0, ("not_a_number", f'"{text[:40]}" is a percentage. The template asks for an amount.'))
    if not re.fullmatch(r"-?\d[\d.,]*", digits):
        return Reading(None, 0.0, ("not_a_number", f'"{text[:40]}" is not a price.'))

    comma, dot = digits.rfind(","), digits.rfind(".")
    unsure = None
    if comma >= 0 and dot >= 0:  # whichever comes last is the decimal mark
        digits = digits.replace(",", "") if dot > comma else digits.replace(".", "").replace(",", ".")
    elif re.fullmatch(r"-?\d{1,3}([.,]\d{3})+", digits):  # "1,234" could be 1234 or 1.234
        several = digits.count(",") + digits.count(".") > 1
        digits = re.sub(r"[.,]", "", digits)
        if not several:
            unsure = ("ambiguous_number", f'"{text}" was read as {digits}. It could also be a decimal.')
    else:
        digits = digits.replace(",", ".")
    try:
        number = round(float(digits), 4)
    except ValueError:
        return Reading(None, 0.0, ("not_a_number", f'"{text[:40]}" is not a price.'))
    return Reading(number, 0.6 if unsure else 0.9, unsure)
