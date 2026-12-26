"""Matches the supplier's column headings to the fields of the client's template."""

import re
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher

from .numbers import CURRENCY_CODES

PARTS = ["material", "process", "overhead", "tooling", "logistics", "margin"]
FIELDS = [*PARTS, "total"]

# The first name of each field is the template's own heading.
NAMES = {
    "item": ["part number", "part no", "part", "item", "item number", "item no", "article number", "pn", "material number"],
    "material": ["material", "raw material", "raw material cost", "material cost", "materials", "rm cost"],
    "process": ["process", "processing", "process cost", "conversion cost", "manufacturing cost", "production cost", "machining", "labour and machine"],
    "overhead": ["overhead", "overheads", "oh", "sg&a", "general overhead", "admin overhead", "indirect cost"],
    "tooling": ["tooling", "tooling cost", "tool cost", "tool amortisation", "tool amortization", "tooling per part", "dies and moulds"],
    "logistics": ["logistics", "logistics cost", "freight", "transport", "transport cost", "shipping", "delivery cost", "packaging and freight"],
    "margin": ["margin", "profit", "profit margin", "supplier margin", "markup"],
    "total": ["total unit price", "total", "unit price", "price per unit", "piece price", "total price", "total cost per unit", "price each"],
}
CERTAIN = 0.9  # below this the buyer is asked to check
POSSIBLE = 0.7  # below this the heading is treated as unknown


def normalise(heading: object) -> str:
    text = unicodedata.normalize("NFKC", str(heading or "")).lower()
    text = re.sub(r"[(\[].*?[)\]]", " ", text)  # units and currencies in brackets
    text = re.sub(r"[^\w&%]+", " ", text.replace("_", " "))
    words = [w for w in text.split() if w.upper() not in CURRENCY_CODES]
    return " ".join(words)


def score(heading: str, field: str) -> float:
    """1.0 for the template's own heading, 0.95 for a known other name, lower for a likeness."""
    names = NAMES[field]
    if heading == names[0]:
        return 1.0
    if heading in names:
        return 0.95
    likeness = max(SequenceMatcher(None, heading, name).ratio() for name in names)
    words = set(heading.split())
    # "transport packing" shares a whole word with "transport": a fair hint, but not a certain one.
    shared = 0.8 if any(set(name.split()) <= words for name in names if len(name) > 3) else 0.0
    return max(likeness * 0.88, shared)


@dataclass
class Match:
    column: int
    heading: str
    confidence: float


def match_columns(headings: list[object]) -> dict[str, Match]:
    """Pairs each field with its best column. No column is used twice."""
    pairs = []
    for column, raw in enumerate(headings):
        text = normalise(raw)
        if text:
            pairs += [(score(text, field), field, column, str(raw).strip()) for field in NAMES]
    found: dict[str, Match] = {}
    used: set[int] = set()
    for value, field, column, raw in sorted(pairs, key=lambda p: (-p[0], p[2])):
        if value >= POSSIBLE and field not in found and column not in used:
            found[field] = Match(column, raw, round(value, 2))
            used.add(column)
    return found
