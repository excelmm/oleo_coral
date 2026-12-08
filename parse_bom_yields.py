"""Extract actual yields by day from a monthly BOM workbook.

Requires Python 3.10+ and openpyxl. Run with --help for command-line options.
"""

import argparse
import calendar
import csv
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from math import isclose
from pathlib import Path
import re
import sys

from openpyxl import load_workbook
from openpyxl.utils.cell import coordinate_to_tuple
from openpyxl.utils.exceptions import InvalidFileException


HEADERS = ("bom component", "yield bom", "yield actual", "quantity actual")
DAY_TAB = re.compile(r"0?[1-9]|[12][0-9]|3[01]")
PRODUCT_CODE = re.compile(r"^[a-z][a-z0-9]*-", re.IGNORECASE)


def clean(value):
    return " ".join(value.split()) if isinstance(value, str) else ""


def key(value):
    return clean(value).casefold()


def is_number(value):
    return type(value) in (int, float)


@dataclass
class Product:
    code: str
    quantity: float
    actual_yield: float
    bom_yield: float | None
    row: int


@dataclass
class Block:
    day: int
    sheet: str
    header_cell: str
    plant: str
    slate: str
    basis_code: str
    basis_quantity: float
    products: list[Product]

    @property
    def source(self):
        return f"{self.sheet}!{self.header_cell}"


def parse_block(sheet, header):
    row, col = header.row, header.column
    source = f"{sheet.title}!{header.coordinate}"
    plant = clean(sheet.cell(row - 1, col).value) if row > 1 else ""
    if not plant:
        raise ValueError(f"{source}: missing plant title above header.")

    # The data is contiguous in the component column, even when other
    # blocks alongside it start and end on different rows.
    entries = []
    for r in range(row + 1, sheet.max_row + 1):
        cells = [sheet.cell(r, col + offset) for offset in range(4)]
        if not PRODUCT_CODE.match(clean(cells[0].value)):
            break
        entries.append(cells)

    if len(entries) < 2:
        raise ValueError(f"{source}: expected output rows and a final basis row.")

    basis_code, _, basis_yield, basis_quantity = entries[-1]
    basis = basis_quantity.value
    if not is_number(basis) or basis < 0:
        raise ValueError(
            f"{sheet.title}!{basis_quantity.coordinate}: missing or invalid basis quantity. "
            "Recalculate and save the workbook in Excel if the cell contains a formula."
        )
    if basis == 0:
        if any(is_number(cells[3].value) and cells[3].value != 0 for cells in entries[:-1]):
            raise ValueError(f"{source}: output quantity is nonzero with a zero basis.")
        return None  # Inactive blocks have a zero basis and typically show #DIV/0!.
    if not is_number(basis_yield.value) or not isclose(basis_yield.value, 1, abs_tol=1e-6):
        raise ValueError(f"{source}: the last coded row lacks the expected 100% basis yield.")

    products = []
    for component, bom, actual, quantity in entries[:-1]:
        if not is_number(actual.value):
            raise ValueError(
                f"{sheet.title}!{actual.coordinate}: missing or invalid actual yield "
                f"({actual.value!r}). Check the source or recalculate and save it in Excel."
            )
        qty = quantity.value
        if qty is None and actual.value == 0:
            qty = 0  # A blank quantity divided by a positive basis is zero in Excel.
        if not is_number(qty) or not isclose(actual.value, qty / basis, abs_tol=1e-6):
            raise ValueError(
                f"{sheet.title}!{actual.coordinate}: actual yield does not reconcile "
                "to the row quantity divided by the reported basis."
            )
        products.append(Product(
            clean(component.value), qty, actual.value,
            bom.value if is_number(bom.value) else None, component.row,
        ))

    return Block(
        int(sheet.title), sheet.title, header.coordinate, plant, products[0].code,
        clean(basis_code.value), basis, products,
    )


def read_blocks(path, month):
    workbook = load_workbook(path, data_only=True, keep_links=False)
    blocks = []
    days = set()
    try:
        for sheet in workbook:
            if sheet.sheet_state != "visible" or not DAY_TAB.fullmatch(sheet.title):
                continue
            day = int(sheet.title)
            if day > calendar.monthrange(month.year, month.month)[1] or day in days:
                raise ValueError(f"Unexpected or duplicate day tab {sheet.title!r} for {month:%Y-%m}.")
            days.add(day)
            found_header = False
            for row in sheet.iter_rows(min_col=1, max_col=sheet.max_column):
                for index, cell in enumerate(row):
                    if key(cell.value) != HEADERS[0]:
                        continue
                    if tuple(key(c.value) for c in row[index:index + 4]) != HEADERS:
                        raise ValueError(f"{sheet.title}!{cell.coordinate}: unrecognised BOM headers.")
                    found_header = True
                    block = parse_block(sheet, cell)
                    if block is not None:
                        blocks.append(block)
            if not found_header:
                raise ValueError(f"Day tab {sheet.title!r} has no BOM headers.")
    finally:
        workbook.close()

    if not days:
        raise ValueError("No visible day tabs found. Expected tab names like '01' or '26'.")
    return sorted(blocks, key=lambda block: block.day)


def get_month(path, override):
    if override:
        if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", override):
            raise ValueError("--month must use YYYY-MM.")
        return date.fromisoformat(f"{override}-01")

    iso_month = re.search(r"(?<!\d)\d{4}[-_](?:0[1-9]|1[0-2])(?!\d)", path.stem)
    if iso_month:
        return date.fromisoformat(iso_month[0].replace("_", "-") + "-01")

    tokens = re.findall(r"[A-Za-z]+|\d+", path.stem)
    for index, token in enumerate(tokens[:-1]):
        year = tokens[index + 1]
        if len(year) != 4 or not year.isdigit():
            continue
        for number in range(1, 13):
            if key(token) in (key(calendar.month_name[number]), key(calendar.month_abbr[number])):
                return date(int(year), number, 1)
    raise ValueError("Could not infer the reporting month from the filename. Pass --month YYYY-MM.")


def make_rows(blocks, month, mode, split_variants):
    groups = defaultdict(list)
    for block in blocks:
        variant = tuple(sorted({key(product.code) for product in block.products})) if split_variants else ()
        groups[key(block.plant), key(block.slate), key(block.basis_code), variant].append(block)

    for (_, _, _, variant), runs in sorted(groups.items()):
        first = runs[0]
        common = {
            "month": f"{month:%Y-%m}", "plant": first.plant,
            "slate": first.slate, "basis_code": first.basis_code,
        }
        if split_variants:
            common["variant_components"] = " | ".join(variant)

        if mode == "daily":
            for block in runs:
                for product in block.products:
                    yield {
                        **common, "day": f"{month:%Y-%m}-{block.day:02d}",
                        "component": product.code,
                        "actual_quantity": product.quantity,
                        "basis_quantity": block.basis_quantity,
                        "actual_yield_pct": round(product.actual_yield * 100, 6),
                        "bom_yield_pct": (
                            round(product.bom_yield * 100, 6) if product.bom_yield is not None else None
                        ),
                        "sheet": block.sheet, "block_header": block.header_cell,
                        "source_row": product.row,
                    }
            continue

        basis = sum(block.basis_quantity for block in runs)
        coverage = {
            **common, "days_with_actuals": len({block.day for block in runs}), "blocks": len(runs),
        }
        if mode == "list":
            yield {**coverage, "basis_quantity": basis}
            continue

        names = {}
        quantities = defaultdict(int)
        for block in runs:
            for product in block.products:
                component_key = key(product.code)
                names.setdefault(component_key, product.code)
                quantities[component_key] += product.quantity
        for component_key, name in names.items():
            qty = quantities[component_key]
            yield {
                **coverage, "component": name, "actual_quantity": qty, "basis_quantity": basis,
                "actual_yield_pct": round(100 * qty / basis, 6),
            }


def warn_about_balance(blocks):
    for block in blocks:
        difference = sum(product.quantity for product in block.products) - block.basis_quantity
        if abs(difference) > 1:
            print(
                f"Warning: {block.source} ({block.plant} / {block.slate}): "
                f"output quantities minus the reported basis = {difference:+,.6g} "
                f"(basis {block.basis_quantity:,.6g}). Using the reported basis.",
                file=sys.stderr,
            )


def write_csv(stream, rows):
    writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
    writer.writeheader()
    writer.writerows(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path, help="One monthly BOM .xlsx workbook")
    parser.add_argument("--month", help="Reporting month as YYYY-MM. Defaults to the filename month.")
    parser.add_argument("--day", type=int, help="Only export this day of the reporting month")
    parser.add_argument("--plant", help="Exact plant title (case-insensitive)")
    parser.add_argument("--slate", help="Exact first product code (case-insensitive)")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--list", dest="mode", action="store_const", const="list",
                       help="List slates with actual production")
    modes.add_argument("--daily", dest="mode", action="store_const", const="daily",
                       help="Export one row per component per daily slate block (default)")
    modes.add_argument("--monthly", dest="mode", action="store_const", const="monthly",
                       help="Explicitly request a monthly summary")
    parser.set_defaults(mode="daily")
    parser.add_argument("--split-variants", action="store_true", help="Separate runs with different output code sets")
    parser.add_argument("-o", "--output", type=Path, help="Write a new CSV file. Defaults to standard output.")
    args = parser.parse_args()

    try:
        month = get_month(args.workbook, args.month)
        if args.day is not None and not 1 <= args.day <= calendar.monthrange(month.year, month.month)[1]:
            raise ValueError(f"--day must be a valid day of {month:%Y-%m}.")
        blocks = read_blocks(args.workbook, month)
        if args.day is not None:
            blocks = [block for block in blocks if block.day == args.day]
        if args.plant:
            blocks = [block for block in blocks if key(block.plant) == key(args.plant)]
        if args.slate:
            blocks = [block for block in blocks if key(block.slate) == key(args.slate)]
        if not blocks:
            raise ValueError("No active blocks match. Use --list without filters to see available slates.")

        warn_about_balance(blocks)
        rows = list(make_rows(blocks, month, args.mode, args.split_variants))
        if args.mode == "daily":
            rows.sort(key=lambda row: (
                row["day"], coordinate_to_tuple(row["block_header"]), row["source_row"],
            ))
        if args.output:
            with args.output.open("x", encoding="utf-8-sig", newline="") as stream:
                write_csv(stream, rows)
        else:
            write_csv(sys.stdout, rows)
    except (OSError, ValueError, InvalidFileException) as error:
        parser.exit(1, f"Error: {error}\n")


if __name__ == "__main__":
    main()
