"""Shared helpers for the local export checks: read an Isracard .xlsx and run the real parser on it.

Used by check_export.py, reconcile_exports.py, parse_report.py and samples_to_json.py.
Nothing is uploaded: the parser (apps_script/Import.gs) runs in Node on this Mac.
"""
import datetime as dt
import json
import os
import re
import subprocess
import warnings
from pathlib import Path

from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parent.parent
HEADER_MARK = "תאריך רכישה"
TOTAL_WORDS = ('סה"כ', "סה״כ")
# Isracard files have no default style; openpyxl warns about it on every file.
warnings.filterwarnings("ignore", message="Workbook contains no default style")


def cell(value):
    """An openpyxl value as JSON for the Node parser (dates as {"$date": ...})."""
    if isinstance(value, (dt.datetime, dt.date)):
        return {"$date": value.strftime("%Y-%m-%d")}
    return "" if value is None else value


def read_xlsx(path):
    """The file's cells as {"sheets": [{"name", "rows"}]}, the shape the Node parser expects."""
    book = load_workbook(path, read_only=True, data_only=True)
    return {"sheets": [
        {"name": ws.title, "rows": [[cell(v) for v in row] for row in ws.iter_rows(values_only=True)]}
        for ws in book.worksheets
    ]}


def run_parser(content):
    """Runs tests/parse_file.js --json. Returns {"rows": [...], "lines": [...]}."""
    env = dict(os.environ, TZ="Asia/Jerusalem")
    result = subprocess.run(["node", str(ROOT / "tests" / "parse_file.js"), "--json"],
                            input=json.dumps(content, ensure_ascii=False), text=True,
                            capture_output=True, env=env, check=True)
    return json.loads(result.stdout)


def text(value):
    return "" if value is None or value == "" else str(value).strip()


def money(value):
    """'₪ 2,131.95' / 1368.24 / '-39.08' -> float, or None."""
    if isinstance(value, (int, float)):
        return float(value)
    s = re.sub(r"[₪$€£,\s]", "", text(value))
    try:
        return float(s)
    except ValueError:
        return None


def sections(content):
    """Every header row with its section title, its columns and the bank's own total row.

    Returns [{sheet, header_row, title, cols, total}], total being the amount in the charge column
    of the 'סה"כ' row under that header (None if the section has no total row).
    """
    out = []
    for sheet in content["sheets"]:
        rows = sheet["rows"]
        current = None
        for i, row in enumerate(rows):
            cells = [text(c) for c in row]
            if HEADER_MARK in cells:
                title = next((text(r[0]) for r in reversed(rows[:i]) if any(text(c) for c in r)), "")
                current = {"sheet": sheet["name"], "header_row": i + 1, "title": title,
                           "cols": {name: cells.index(name) for name in cells if name}, "total": None}
                out.append(current)
                continue
            if current and any(w in c for c in cells for w in TOTAL_WORDS):
                charge = current["cols"].get("סכום חיוב")
                if charge is not None and charge < len(row):
                    current["total"] = money(row[charge])
    return out


def card_total(content):
    """The card total in the title rows (e.g. '₪ 2,131.95'), before the first header. None if absent."""
    for sheet in content["sheets"]:
        for row in sheet["rows"]:
            cells = [text(c) for c in row]
            if HEADER_MARK in cells:
                break
            for c in cells:
                if c.startswith("₪") and money(c) is not None:
                    return money(c)
    return None
