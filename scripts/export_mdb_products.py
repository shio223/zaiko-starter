#!/usr/bin/env python3
"""
_DatZaiko.mdb の T_PRODUCTS を CSV にエクスポート（読み取り専用）

使用例:
  python3 scripts/export_mdb_products.py
  python3 scripts/export_mdb_products.py --mdb /path/to/_DatZaiko.mdb --output data/products_from_mdb.csv
"""
from __future__ import annotations

import argparse
import csv
import os
import subprocess
import sys
from collections import Counter
from decimal import Decimal, InvalidOperation
from pathlib import Path

# 社内パスはリポジトリに含めない。--mdb か環境変数 ZAIKO_MDB_PATH で指定する。
_mdb_env = os.environ.get("ZAIKO_MDB_PATH")
DEFAULT_MDB = Path(_mdb_env) if _mdb_env else None
DEFAULT_MDBTOOLS = Path(__file__).resolve().parent.parent / ".mdbtools" / "bin" / "mdb-export"
DEFAULT_OUTPUT = Path(__file__).resolve().parent.parent / "data" / "products_from_mdb.csv"

MDB_COLUMNS = [
    "T_FIELD1",
    "T_FIELD2",
    "T_FIELD3",
    "T_FIELD4",
    "T_FIELD5",
    "T_FIELD6",
    "T_FIELD7",
    "T_FIELD8",
    "T_FIELD9",
    "LATEST_INVENTORY_DATA",
    "T_PRINT_COUNT",
]

CSV_COLUMNS = [
    "shelf_code",
    "supplier",
    "department",
    "part_number",
    "name",
    "quantity",
    "unit_price",
    "reorder_point",
    "note",
    "latest_inventory_count",
    "print_count",
]


def run_mdb_export(mdb_path: Path, mdbtools_bin: Path) -> str:
    exe = mdbtools_bin
    if not exe.exists():
        raise FileNotFoundError(f"mdbtools not found: {exe}")
    if not mdb_path.exists():
        raise FileNotFoundError(f"MDB not found: {mdb_path}")

    result = subprocess.run(
        [str(exe), str(mdb_path), "T_PRODUCTS"],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr or result.stdout or "mdb-export failed")
    return result.stdout


def normalize_text(value: str | None) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if text.upper() == "NULL":
        return ""
    return text


def parse_number(value: str | None) -> tuple[Decimal | None, str | None]:
    text = normalize_text(value)
    if text == "":
        return Decimal("0"), None
    try:
        return Decimal(text.replace(",", "")), None
    except (InvalidOperation, ValueError):
        return None, text


def map_row(row: dict[str, str]) -> dict[str, str | Decimal | int]:
    nums: dict[str, tuple[Decimal | None, str | None]] = {
        "quantity": parse_number(row.get("T_FIELD6")),
        "unit_price": parse_number(row.get("T_FIELD7")),
        "reorder_point": parse_number(row.get("T_FIELD8")),
        "latest_inventory_count": parse_number(row.get("LATEST_INVENTORY_DATA")),
    }
    for key, (parsed, raw) in nums.items():
        if parsed is None:
            raise ValueError(f"invalid number for {key}: {raw}")

    print_count_raw = normalize_text(row.get("T_PRINT_COUNT"))
    try:
        print_count = int(print_count_raw) if print_count_raw else 0
    except ValueError as exc:
        raise ValueError(f"invalid print_count: {print_count_raw}") from exc

    return {
        "shelf_code": normalize_text(row.get("T_FIELD1")),
        "supplier": normalize_text(row.get("T_FIELD2")),
        "department": normalize_text(row.get("T_FIELD3")),
        "part_number": normalize_text(row.get("T_FIELD4")),
        "name": normalize_text(row.get("T_FIELD5")),
        "quantity": nums["quantity"][0],
        "unit_price": nums["unit_price"][0],
        "reorder_point": nums["reorder_point"][0],
        "note": normalize_text(row.get("T_FIELD9")),
        "latest_inventory_count": nums["latest_inventory_count"][0],
        "print_count": print_count,
    }


def validate_rows(rows: list[dict[str, str | Decimal | int]]) -> dict[str, object]:
    part_numbers = [str(r["part_number"]) for r in rows]
    null_parts = sum(1 for p in part_numbers if p == "")
    dup_counter = Counter(p for p in part_numbers if p)
    duplicates = {p: c for p, c in dup_counter.items() if c > 1}

    null_qty = sum(1 for r in rows if r["quantity"] is None)
    parse_errors: list[str] = []

    leading_zero_samples: list[str] = []
    for r in rows[:20]:
        for code_key in ("shelf_code", "part_number"):
            code = str(r[code_key])
            if code.startswith("0") and code not in leading_zero_samples:
                leading_zero_samples.append(code)

    return {
        "total": len(rows),
        "null_part_number": null_parts,
        "duplicate_part_numbers": duplicates,
        "duplicate_count": sum(c - 1 for c in duplicates.values()),
        "null_quantity": null_qty,
        "parse_errors": parse_errors,
        "leading_zero_samples": leading_zero_samples[:10],
    }


def write_csv(rows: list[dict[str, str | Decimal | int]], output_path: Path) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f, quoting=csv.QUOTE_MINIMAL)
        writer.writerow(CSV_COLUMNS)
        for row in rows:
            writer.writerow([
                str(row["shelf_code"]),
                str(row["supplier"]),
                str(row["department"]),
                str(row["part_number"]),
                str(row["name"]),
                format(row["quantity"], "f").rstrip("0").rstrip(".") if row["quantity"] != 0 else "0",
                format(row["unit_price"], "f").rstrip("0").rstrip(".") if row["unit_price"] != 0 else "0",
                format(row["reorder_point"], "f").rstrip("0").rstrip(".") if row["reorder_point"] != 0 else "0",
                str(row["note"]),
                format(row["latest_inventory_count"], "f").rstrip("0").rstrip(".") if row["latest_inventory_count"] != 0 else "0",
                str(row["print_count"]),
            ])


def main() -> int:
    parser = argparse.ArgumentParser(description="Export T_PRODUCTS from Access MDB to CSV")
    parser.add_argument("--mdb", type=Path, default=DEFAULT_MDB, required=DEFAULT_MDB is None)
    parser.add_argument("--mdbtools", type=Path, default=DEFAULT_MDBTOOLS)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()

    print(f"MDB (read-only): {args.mdb}")
    raw_csv = run_mdb_export(args.mdb, args.mdbtools)
    reader = csv.DictReader(raw_csv.splitlines())

    missing = [c for c in MDB_COLUMNS if reader.fieldnames and c not in reader.fieldnames]
    if missing:
        print(f"ERROR: missing MDB columns: {missing}", file=sys.stderr)
        return 1

    mapped: list[dict[str, str | Decimal | int]] = []
    for i, row in enumerate(reader, start=2):
        try:
            mapped.append(map_row(row))
        except ValueError as exc:
            print(f"ERROR line {i}: {exc}", file=sys.stderr)
            return 1

    report = validate_rows(mapped)
    write_csv(mapped, args.output)

    print("\n=== Export Report ===")
    print(f"Output: {args.output}")
    print(f"Total rows: {report['total']}")
    print(f"NULL part_number: {report['null_part_number']}")
    print(f"Duplicate part_number keys: {len(report['duplicate_part_numbers'])}")
    print(f"Extra duplicate rows: {report['duplicate_count']}")
    print(f"NULL quantity: {report['null_quantity']}")
    print(f"Leading-zero code samples: {report['leading_zero_samples']}")

    if report["null_part_number"]:
        print("WARNING: part_number が空の行があります", file=sys.stderr)
    if report["duplicate_part_numbers"]:
        print("WARNING: 品番重複があります", file=sys.stderr)
        for pn, count in list(report["duplicate_part_numbers"].items())[:5]:
            print(f"  {pn}: {count}件", file=sys.stderr)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
