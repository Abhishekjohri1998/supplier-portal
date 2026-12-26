"""Turns a cost breakdown workbook into fields, each with a confidence and any reason for doubt."""

import io
import zipfile
from typing import Any

from openpyxl import load_workbook
from openpyxl.cell.cell import Cell
from openpyxl.worksheet.worksheet import Worksheet

from .columns import CERTAIN, FIELDS, NAMES, PARTS, Match, match_columns, normalise
from .numbers import CURRENCY_CODES, currencies_in, read_number

MAX_UNPACKED_BYTES = 200 * 1024 * 1024
MAX_ROWS, MAX_COLUMNS, HEADER_ROWS = 2000, 60, 40


class Unreadable(Exception):
    """The workbook cannot be used at all. The message is shown to the supplier."""


def flag(code: str, message: str, suggestion: float | None = None) -> dict[str, Any]:
    return {"code": code, "message": message, "suggestion": suggestion}


def open_workbook(data: bytes, values: bool):
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if sum(f.file_size for f in archive.infolist()) > MAX_UNPACKED_BYTES:
                raise Unreadable("The workbook is too large once unpacked.")
        return load_workbook(io.BytesIO(data), data_only=values)
    except Unreadable:
        raise
    except Exception as error:  # openpyxl raises many different types for damaged files
        raise Unreadable("The file could not be opened. It may be damaged or protected by a password.") from error


def rows_of(sheet: Worksheet) -> list[list[Cell]]:
    return [list(r) for r in sheet.iter_rows(max_row=min(sheet.max_row, MAX_ROWS), max_col=min(sheet.max_column, MAX_COLUMNS))]


def find_table(book) -> tuple[Worksheet, list[list[Cell]], int, dict[str, Match]]:
    """Finds the heading row on any sheet: the row that matches the most cost fields."""
    best = None
    for sheet in book.worksheets:
        rows = rows_of(sheet)
        for index, row in enumerate(rows[:HEADER_ROWS]):
            columns = match_columns([c.value for c in row])
            fields = [f for f in FIELDS if f in columns]
            rank = (len(fields), sum(columns[f].confidence for f in fields))
            if best is None or rank > best[0]:
                best = (rank, sheet, rows, index, columns)
    if best is None or best[0][0] < 3:
        raise Unreadable("No cost table was found. Please use the cost breakdown template.")
    return best[1:]


def read_currency(rows: list[list[Cell]], header: int, columns: dict[str, Match], expected: str) -> dict[str, Any]:
    seen: list[tuple[set[str], str, str]] = []  # (possible codes, text, cell)
    for row in rows[: header + 1]:
        for i, cell in enumerate(row):
            if normalise(cell.value) in {"currency", "currency code", "quote currency"} and i + 1 < len(row):
                answer = row[i + 1]
                codes = currencies_in(str(answer.value or "").upper(), CURRENCY_CODES)
                if codes:
                    seen.append((codes, str(answer.value).strip(), answer.coordinate))
    for field in FIELDS:
        if field in columns:
            cell = rows[header][columns[field].column]
            codes = currencies_in(str(cell.value), CURRENCY_CODES)
            if codes:
                seen.append((codes, str(cell.value).strip(), cell.coordinate))
    if not seen:
        return {"value": None, "source": None, "flags": [flag("missing", f"No currency is given. The RFQ asks for {expected}.")]}
    for codes, text, where in seen:
        if expected not in codes:
            value = sorted(codes)[0]
            return {"value": value, "source": where, "flags": [flag("currency_mismatch", f"The workbook says {value} ({where}), but the RFQ asks for {expected}.")]}
    return {"value": expected, "source": seen[0][2], "flags": []}


def read_cell(cell: Cell | None, formula: Any, match: Match | None, expected_currency: str) -> dict[str, Any]:
    if match is None or cell is None:
        return {"value": None, "raw": None, "source": None, "confidence": 0.0, "flags": [flag("missing", "The workbook has no column for this figure.")]}
    reading = read_number(cell.value)
    flags = []
    if reading.problem:
        flags.append(flag(*reading.problem))
    elif reading.value is None and isinstance(formula, str) and formula.startswith("="):
        flags.append(flag("formula_without_value", "The cell holds a formula with no saved result. Open the file in Excel, save it and upload again."))
    elif reading.value is None:
        flags.append(flag("missing", "This figure is missing."))
    elif reading.value < 0:
        flags.append(flag("negative", "A cost cannot be below zero."))
    if reading.value is not None:
        if "%" in match.heading:
            flags.append(flag("percentage", f'"{match.heading}" looks like a percentage. The template asks for an amount.'))
        if match.confidence < CERTAIN:
            flags.append(flag("unsure_column", f'Read from "{match.heading}", which may not mean the same thing.'))
        shown_as = currencies_in(f"{cell.value if isinstance(cell.value, str) else ''} {cell.number_format}", CURRENCY_CODES)
        if shown_as and expected_currency not in shown_as:
            flags.append(flag("currency_mismatch", f"The cell is in {sorted(shown_as)[0]}, but the RFQ asks for {expected_currency}."))
    raw = None if cell.value is None else str(cell.value)[:100]
    return {"value": reading.value, "raw": raw, "source": cell.coordinate, "confidence": round(min(reading.confidence, match.confidence), 2), "flags": flags}


def check_total(cells: dict[str, dict[str, Any]]) -> None:
    """Compares the total with its parts. The same tolerance is used in the API (domain/costs.ts)."""
    total = cells["total"]["value"]
    missing = [p for p in PARTS if cells[p]["value"] is None]
    known = sum(cells[p]["value"] for p in PARTS if cells[p]["value"] is not None)
    if not missing and total is None:
        cells["total"]["flags"][-1]["suggestion"] = round(known, 4)
    elif len(missing) == 1 and total is not None and total - known >= 0:
        cells[missing[0]]["flags"][-1]["suggestion"] = round(total - known, 4)
    elif not missing and total is not None and abs(total - known) > max(0.01, abs(total) * 0.001):
        diff = total - known
        words = "more" if diff > 0 else "less"
        cells["total"]["flags"].append(flag("total_mismatch", f"Total is {abs(diff):.2f} {words} than the sum of its parts ({known:.2f}).", round(known, 4)))
        cells["total"]["confidence"] = min(cells["total"]["confidence"], 0.4)


def extract(data: bytes, currency: str, items: list[str]) -> dict[str, Any]:
    book = open_workbook(data, values=True)
    sheet, rows, header, columns = find_table(book)
    formulas = open_workbook(data, values=False)[sheet.title]
    notes = [
        f'Column "{m.heading}" was read as {NAMES[f][0]}.' for f, m in columns.items() if f != "item" and normalise(m.heading) != NAMES[f][0]
    ]
    if sheet.title != book.worksheets[0].title:
        notes.append(f'The cost table was found on the sheet "{sheet.title}".')

    key = lambda text: "".join(ch for ch in str(text or "").upper() if ch.isalnum())
    wanted = {key(i): i for i in items}
    body = [r for r in rows[header + 1 :] if any(c.value is not None for c in r)]
    by_item: dict[str, list[Cell]] = {}
    repeated: set[str] = set()
    in_order = "item" not in columns
    if in_order:
        by_item = dict(zip(wanted, body))
        notes.append("There is no part number column, so rows were matched by their order.")
    else:
        for row in body:
            cell = row[columns["item"].column]
            name = key(cell.value)
            if name in wanted and name in by_item:
                repeated.add(name)
            elif name in wanted:
                by_item[name] = row
            elif cell.value is not None and any(isinstance(c.value, (int, float)) for c in row):
                notes.append(f'Row {cell.row}: "{str(cell.value)[:40]}" is not part of this RFQ and was left out.')

    lines = []
    for name, item in wanted.items():
        row = by_item.get(name)
        cells = {}
        for field in FIELDS:
            match = columns.get(field)
            cell = row[match.column] if row and match else None
            cells[field] = read_cell(cell, formulas[cell.coordinate].value if cell is not None else None, match, currency)
            if row is None:
                cells[field]["flags"] = [flag("missing", f"The workbook has no row for {item}.")]
        if row is not None:
            check_total(cells)
        if name in repeated:
            cells["total"]["flags"].append(flag("repeated_row", f"{item} appears more than once. The first row was used."))
        if in_order and row is not None:
            cells["total"]["flags"].append(flag("unsure_row", "Matched by row order because there is no part number column."))
        lines.append({"itemNumber": item, "cells": cells})
    return {"currency": read_currency(rows, header, columns, currency), "lines": lines, "notes": notes}
