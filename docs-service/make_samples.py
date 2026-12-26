"""Writes the template and the three filled samples. Run it again after changing them: python make_samples.py"""

from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

OUT = Path(__file__).parent / "samples"
HEADINGS = ["Part number", "Part name", "Material", "Process", "Overhead", "Tooling", "Logistics", "Margin", "Total unit price"]
ITEMS = [("CC-4110", "Front door, left"), ("CC-4120", "Front door, right"), ("CC-4130", "Bonnet")]


def write(name: str, headings: list[str], rows: list[list], currency: str | None, *, start: int = 6, sheet: str = "Cost breakdown", intro: str = "Cost breakdown per unit") -> None:
    book = Workbook()
    ws = book.active
    ws.title = sheet
    ws["A1"] = intro
    ws["A1"].font = Font(bold=True, size=14)
    if currency is not None:
        ws["A3"], ws["B3"] = "Currency", currency
        ws["A3"].font = Font(bold=True)
    for column, heading in enumerate(headings, 1):
        cell = ws.cell(start, column, heading)
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="1F4E79")
        cell.alignment = Alignment(wrap_text=True, vertical="center")
        ws.column_dimensions[get_column_letter(column)].width = max(13, len(heading) + 3)
    for r, row in enumerate(rows, start + 1):
        for column, value in enumerate(row, 1):
            cell = ws.cell(r, column, value)
            if isinstance(value, (int, float)):
                cell.number_format = "#,##0.00"
    book.save(OUT / name)


def main() -> None:
    OUT.mkdir(exist_ok=True)
    write("cost-breakdown-template.xlsx", HEADINGS, [[n, t] for n, t in ITEMS], "EUR")
    write("sample-1-clean.xlsx", HEADINGS, [
        ["CC-4110", "Front door, left", 84.20, 46.50, 12.40, 8.90, 6.10, 11.90, 170.00],
        ["CC-4120", "Front door, right", 84.20, 46.50, 12.40, 8.90, 6.10, 11.90, 170.00],
        ["CC-4130", "Bonnet", 61.75, 33.10, 9.05, 7.40, 5.30, 8.40, 125.00],
    ], "EUR")
    # Same figures in another order and under other names, lower on the sheet, with columns nobody asked for.
    write("sample-2-renamed-reordered.xlsx",
          ["Item no.", "Remarks", "Price per unit (EUR)", "Raw material cost", "Conversion cost", "Tool amortisation", "OH", "Profit", "Transport + packing", "MOQ"], [
        ["CC-4130", None, 131.20, 66.10, 34.00, 6.90, 9.80, 8.60, 5.80, 500],
        ["CC-4110", "LH", "178,40", 88.00, 49.10, 9.20, 13.30, 12.20, 6.60, 500],
        ["CC-4120", "RH", 178.40, 88.00, 49.10, 9.20, 13.30, 12.20, 6.60, 500],
    ], None, start=9, sheet="Offer", intro="Quotation - Nordform Components")
    # A missing figure, a total that does not add up, text instead of a price, and the wrong currency.
    write("sample-3-missing-inconsistent.xlsx", HEADINGS, [
        ["CC-4110", "Front door, left", 81.00, 45.20, None, 8.10, 6.40, 11.00, 163.70],
        ["CC-4120", "Front door, right", 81.00, 45.20, 12.00, 8.10, 6.40, 11.00, 173.70],
        ["CC-4130", "Bonnet", 59.90, "to be confirmed", 8.80, 7.00, 5.50, 8.10, 121.40],
        ["CC-9999", "Boot lid", 40.00, 20.00, 5.00, 4.00, 3.00, 5.00, 77.00],
    ], "USD")


if __name__ == "__main__":
    main()
