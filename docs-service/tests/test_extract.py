import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook

from app.columns import FIELDS, match_columns
from app.extract import Unreadable, extract
from app.main import app
from app.numbers import read_number

SAMPLES = Path(__file__).parent.parent / "samples"
ITEMS = ["CC-4110", "CC-4120", "CC-4130"]


def run(name: str, currency: str = "EUR") -> dict:
    return extract((SAMPLES / name).read_bytes(), currency, ITEMS)


def flags(result: dict) -> set[tuple[str, str, str]]:
    found = {(line["itemNumber"], field, f["code"]) for line in result["lines"] for field, cell in line["cells"].items() for f in cell["flags"]}
    return found | {("", "currency", f["code"]) for f in result["currency"]["flags"]}


def values(result: dict, item: str) -> dict:
    return {f: c["value"] for f, c in next(l for l in result["lines"] if l["itemNumber"] == item)["cells"].items()}


def workbook(rows: list[list]) -> bytes:
    book, out = Workbook(), io.BytesIO()
    for row in rows:
        book.active.append(row)
    book.save(out)
    return out.getvalue()


HEAD = ["Part number", "Material", "Process", "Overhead", "Tooling", "Logistics", "Margin", "Total unit price"]


# The three samples from the brief


def test_clean_sample_has_no_flags():
    result = run("sample-1-clean.xlsx")
    assert flags(result) == set()
    assert result["currency"]["value"] == "EUR"
    assert values(result, "CC-4130") == dict(zip(FIELDS, [61.75, 33.10, 9.05, 7.40, 5.30, 8.40, 125.00]))
    assert all(c["confidence"] == 1 for line in result["lines"] for c in line["cells"].values())


def test_renamed_sample_reads_every_figure_and_doubts_one_column():
    result = run("sample-2-renamed-reordered.xlsx")
    assert values(result, "CC-4110") == dict(zip(FIELDS, [88.00, 49.10, 13.30, 9.20, 6.60, 12.20, 178.40]))
    assert values(result, "CC-4130") == dict(zip(FIELDS, [66.10, 34.00, 9.80, 6.90, 5.80, 8.60, 131.20]))
    # "Transport + packing" is a likely match for logistics, but not a certain one.
    assert flags(result) == {(item, "logistics", "unsure_column") for item in ITEMS}
    assert 'Column "OH" was read as overhead.' in result["notes"]


def test_broken_sample_gives_exactly_the_expected_flags():
    result = run("sample-3-missing-inconsistent.xlsx")
    assert flags(result) == {
        ("", "currency", "currency_mismatch"),
        ("CC-4110", "overhead", "missing"),
        ("CC-4120", "total", "total_mismatch"),
        ("CC-4130", "process", "not_a_number"),
    }
    cells = {line["itemNumber"]: line["cells"] for line in result["lines"]}
    assert cells["CC-4110"]["overhead"]["flags"][0]["suggestion"] == 12.00
    assert cells["CC-4120"]["total"]["flags"][0]["suggestion"] == 163.70
    assert cells["CC-4130"]["process"]["raw"] == "to be confirmed"
    assert any("CC-9999" in note for note in result["notes"])


# Things real workbooks do


@pytest.mark.parametrize(("text", "value"), [
    ("1,234.50", 1234.5), ("1.234,50", 1234.5), ("12,5", 12.5), ("€ 12.30", 12.3), ("1 234,50 EUR", 1234.5), ("1,234,567", 1234567), ("0", 0), (12, 12),
])
def test_reads_numbers_typed_in_different_styles(text, value):
    assert read_number(text).value == value
    assert read_number(text).problem is None


def test_says_when_a_number_could_mean_two_things():
    reading = read_number("1,234")
    assert reading.value == 1234 and reading.problem[0] == "ambiguous_number"


@pytest.mark.parametrize("text", ["12%", "about 5", "=A1", "1.2.3,4,5x", True])
def test_does_not_guess_at_text(text):
    assert read_number(text).value is None and read_number(text).problem


def test_no_column_is_used_for_two_fields():
    found = match_columns(["Material", "Material overhead", "Total"])
    assert found["material"].column == 0 and found["overhead"].column == 1
    assert len({m.column for m in found.values()}) == len(found)


def test_missing_row_and_missing_column_are_flagged():
    head = [h for h in HEAD if h != "Tooling"]
    result = extract(workbook([["Currency", "EUR"], head, ["CC-4110", 1, 1, 1, 1, 1, 5]]), "EUR", ITEMS)
    assert ("CC-4110", "tooling", "missing") in flags(result)
    assert all(("CC-4130", field, "missing") in flags(result) for field in FIELDS)


def test_formula_without_a_saved_result_is_flagged_not_read_as_empty():
    result = extract(workbook([["Currency", "EUR"], HEAD, ["CC-4110", 1, 1, 1, 1, 1, 1, "=SUM(B3:G3)"]]), "EUR", ["CC-4110"])
    assert flags(result) == {("CC-4110", "total", "formula_without_value")}
    assert result["lines"][0]["cells"]["total"]["flags"][0]["suggestion"] == 6


def test_negative_repeated_and_foreign_currency_cells_are_flagged():
    result = extract(workbook([["Currency", "EUR"], HEAD, ["CC-4110", -1, 1, 1, 1, 1, "$1", 4], ["CC-4110", 1, 1, 1, 1, 1, 1, 6]]), "EUR", ["CC-4110"])
    assert flags(result) == {("CC-4110", "material", "negative"), ("CC-4110", "margin", "currency_mismatch"), ("CC-4110", "total", "repeated_row")}


def test_missing_currency_is_flagged():
    assert ("", "currency", "missing") in flags(extract(workbook([HEAD, ["CC-4110", 1, 1, 1, 1, 1, 1, 6]]), "EUR", ["CC-4110"]))


@pytest.mark.parametrize("data", [b"", b"PK not really a zip", b"%PDF-1.7", workbook([["Hello"], ["Nothing here"]])])
def test_unusable_files_are_refused(data):
    with pytest.raises(Unreadable):
        extract(data, "EUR", ITEMS)


# The HTTP contract with the API


def test_endpoint_returns_fields_and_explains_refusals():
    client = TestClient(app)
    form = {"currency": "EUR", "items": '["CC-4110"]'}
    good = client.post("/extract", data=form, files={"file": ("a.xlsx", (SAMPLES / "sample-1-clean.xlsx").read_bytes())})
    assert good.status_code == 200
    assert set(good.json()["lines"][0]["cells"]["total"]) == {"value", "raw", "source", "confidence", "flags"}
    bad = client.post("/extract", data=form, files={"file": ("a.xlsx", b"nope")})
    assert bad.status_code == 422 and "could not be opened" in bad.json()["detail"]
