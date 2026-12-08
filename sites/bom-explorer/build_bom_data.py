"""Build the local yield dashboard data from the validated daily extract."""

from calendar import month_abbr, month_name
from collections import defaultdict
from math import isclose, isfinite
from pathlib import Path
import argparse
import csv
import json
import re

from openpyxl import load_workbook

SITE = Path(__file__).resolve().parent
WORKSPACE = SITE.parents[1]
MONTHS = {
    name.lower(): month
    for names in (month_name, month_abbr)
    for month, name in enumerate(names)
    if name
}
MONTHS.update(januari=1, maret=3, mei=5, agustus=8)


def workbook_period(path, default_year):
    tokens = re.findall(r"[A-Za-z]+|\d{4}", path.stem.lower())
    month = next((MONTHS[token] for token in tokens if token in MONTHS), None)
    if month is None:
        raise ValueError(f"No reporting month in {path.name}")
    year = next((int(token) for token in tokens if token.isdigit()), default_year)
    return f"{year:04d}-{month:02d}"


def number(value):
    result = float(value)
    if not isfinite(result):
        raise ValueError(f"Non-finite quantity or yield: {value}")
    return int(result) if result.is_integer() else result


def build_dataset(extract, inputs, default_year):
    sources = {}
    for path in sorted(inputs.glob("*.xlsx")):
        if not path.name.startswith("~$"):
            period = workbook_period(path, default_year)
            if period in sources:
                raise ValueError(f"More than one source workbook for {period}")
            sources[period] = path.name

    days = defaultdict(dict)
    units = set()
    with extract.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            day, unit = row["day"], row["plant"]
            tab, header = row["sheet"], row["block_header"]
            feed, output = number(row["basis_quantity"]), number(row["actual_quantity"])
            reported = number(row["actual_yield_pct"])
            if feed <= 0 or not isclose(reported, 100 * output / feed, rel_tol=0, abs_tol=5.1e-7):
                raise ValueError(f"Actual yield does not reconcile on {day} {tab}!{header}")
            bom = number(row["bom_yield_pct"]) if row["bom_yield_pct"] != "" else None
            blocks = days[day]
            identity = {
                "unit": unit, "slate": row["slate"], "basis": row["basis_code"],
                "tab": tab, "header": header, "feed": feed,
            }
            key = tab, header
            if key not in blocks:
                blocks[key] = {**identity, "components": []}
            block = blocks[key]
            if any(block[field] != value for field, value in identity.items()):
                raise ValueError(f"Inconsistent block metadata on {day} {tab}!{header}")
            component = row["component"]
            if any(existing[0].casefold() == component.casefold() for existing in block["components"]):
                raise ValueError(f"Duplicate component on {day} {tab}!{header}: {component}")
            block["components"].append([component, output, bom])
            units.add(unit)

    if not days:
        raise ValueError(f"No actual yields in {extract}")
    return {
        "units": sorted(units),
        "sources": dict(sorted(sources.items())),
        "days": {day: list(blocks.values()) for day, blocks in sorted(days.items())},
    }


def read_mode_rates(path, dataset):
    if not path.is_file():
        return []
    known = {
        tuple(block[field].strip().casefold() for field in ("unit", "slate", "basis"))
        for blocks in dataset["days"].values()
        for block in blocks
    }
    workbook = load_workbook(path, read_only=True, data_only=True)
    rates = {}
    try:
        if "Mode run rates" not in workbook:
            return []
        rows = workbook["Mode run rates"].iter_rows(max_col=4, values_only=True)
        headers = ("Unit", "Mode (slate)", "Feed basis", "Reference run rate (MT/day)")
        if next(rows, None) != headers:
            raise ValueError(f"Unexpected Mode run rates headings in {path.name}")
        for line, (unit, slate, basis, value) in enumerate(rows, 2):
            if value is None or value == "":
                continue
            labels = (unit, slate, basis)
            if any(not isinstance(label, str) or not label.strip() for label in labels):
                raise ValueError(f"Mode run rates row {line} is missing a unit, slate or feed basis")
            key = tuple(label.strip().casefold() for label in labels)
            if key not in known:
                continue
            rate = number(value)
            if rate <= 0:
                raise ValueError(f"Mode run rates row {line} must have a positive reference rate")
            if key in rates and rates[key] != rate:
                raise ValueError(f"Conflicting reference rates on Mode run rates row {line}")
            rates[key] = rate
    finally:
        workbook.close()
    return [(*key, rate) for key, rate in sorted(rates.items())]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--extract", type=Path, default=WORKSPACE / "outputs" / "BOM All Months 2026_combined.csv")
    parser.add_argument("--inputs", type=Path, default=WORKSPACE / "inputs")
    parser.add_argument("--year", type=int, default=2026, help="Reporting year for workbooks named without a year")
    parser.add_argument("--glossary", type=Path, default=SITE.parent / "BoM Product Glossary.xlsx")
    parser.add_argument("--output", type=Path, default=SITE / "dist" / "bom-data.js")
    args = parser.parse_args()
    dataset = build_dataset(args.extract, args.inputs, args.year)
    dataset["referenceRates"] = read_mode_rates(args.glossary, dataset)
    payload = json.dumps(dataset, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
    args.output.write_text(f"globalThis.YIELD_DATA = {payload};\n", encoding="utf-8")
    blocks = sum(len(blocks) for blocks in dataset["days"].values())
    print(f"Built {len(dataset['days'])} actual-yield dates, {blocks} blocks, "
          f"{len(dataset['units'])} units and {len(dataset['referenceRates'])} default reference rates")


if __name__ == "__main__":
    main()
