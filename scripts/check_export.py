"""Check how the importer reads a real Isracard export, on this Mac only (nothing is uploaded).

It reads the .xlsx with openpyxl and runs the real Apps Script parser (apps_script/Import.gs)
through Node, then prints a summary: how many transactions, the total, refunds, months, and any
rows it skipped. By default it prints no merchant names, so the summary is safe to share.

Usage, from the project root:
    .venv/bin/python scripts/check_export.py imports/<file>.xlsx
    .venv/bin/python scripts/check_export.py imports/<file>.xlsx --show   # also list every row (private)

Note: Google converts the file in the real system, so cell types may differ slightly.
Only .xlsx is supported here (openpyxl cannot read old .xls files).
"""
import json
import os
import subprocess
import sys
from pathlib import Path

from export_reader import ROOT, read_xlsx


def main():
    args = [a for a in sys.argv[1:] if a != "--show"]
    if len(args) != 1:
        sys.exit("Usage: check_export.py <export.xlsx> [--show]")
    path = Path(args[0])
    if path.suffix.lower() != ".xlsx":
        sys.exit("Only .xlsx files can be checked locally. In Excel: Save As → .xlsx, then try again.")

    content = read_xlsx(path)
    env = dict(os.environ, TZ="Asia/Jerusalem", SHOW_ROWS="1" if "--show" in sys.argv else "0")
    result = subprocess.run(["node", str(ROOT / "tests" / "parse_file.js")],
                            input=json.dumps(content, ensure_ascii=False), text=True, env=env)
    sys.exit(result.returncode)


if __name__ == "__main__":
    main()
