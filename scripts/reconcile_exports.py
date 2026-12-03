"""Check the parser against the bank's own totals in each Isracard export (local only).

For each file: runs the real parser (apps_script/Import.gs) and compares
  1. the sum of the rows read in each section with that section's 'סה"כ' row, and
  2. the card total in the title rows with the first section's total (checked on 13 real files:
     the card total covers only 'עסקאות למועד חיוב'; off-cycle rows are charged to the bank separately).
It also counts, per section, rows under the header vs rows read + rows skipped.
Prints only OK / differences and counts: no merchant names, no row list, so the output is safe to share.

Usage, from the project root:
    .venv/bin/python scripts/reconcile_exports.py imports/*.xlsx
Exit code 1 if any section total does not match.
"""
import sys
from pathlib import Path

from export_reader import card_total, read_xlsx, run_parser, sections

TOLERANCE = 0.01


def check(path):
    content = read_xlsx(path)
    result = run_parser(content)
    lines = result["lines"]
    rows = result["rows"]
    problems = []
    parts = []

    for sec in sections(content):
        bank_col = sec["cols"].get("שם בית עסק")
        # Rows of this section that name a merchant (leaves out section titles and legal text).
        mine = [ln for ln in lines if ln["sheet"] == sec["sheet"] and ln["header"] == sec["header_row"]
                and bank_col is not None and bank_col < len(ln["cells"]) and str(ln["cells"][bank_col]).strip()]
        read = [ln["parsed"] for ln in mine if ln["parsed"]]
        ils = sum(p["amount"] for p in read if p["currency"] == "ILS")
        other = [p for p in read if p["currency"] != "ILS"]
        label = sec["title"][:28] or f"row {sec['header_row']}"
        part = f"[{label}] {len(read)}/{len(mine)} rows read"
        if other:
            part += f", {len(other)} in foreign currency"
        if sec["total"] is not None:
            diff = round(ils - sec["total"], 2)
            if abs(diff) > TOLERANCE:
                problems.append(f"{label}: sum ₪{ils:.2f} vs bank ₪{sec['total']:.2f} (diff {diff:+.2f})")
                part += " MISMATCH"
            else:
                part += ", total OK"
        else:
            part += ", no bank total row"
        parts.append(part)

    # The whole-file run must give exactly the rows the line-by-line runs give.
    by_line = [ln["parsed"] for ln in lines if ln["parsed"]]
    if by_line != rows:
        problems.append("whole-file parse differs from row-by-row parse")

    card = card_total(content)
    secs = sections(content)
    first = secs[0]["total"] if secs else None
    card_note = "no card total"
    if card is not None and first is not None:
        diff = round(first - card, 2)
        card_note = "card total OK"
        if abs(diff) > TOLERANCE:
            card_note = f"card total differs by {diff:+.2f}"
            problems.append(card_note)

    status = "OK      " if not problems else "MISMATCH"
    print(f"{status} {Path(path).name}: {len(rows)} transactions; {'; '.join(parts)}; {card_note}")
    for p in problems:
        print(f"         - {p}")
    return not problems


def main():
    paths = sys.argv[1:]
    if not paths:
        sys.exit("Usage: reconcile_exports.py <export.xlsx> [...]")
    results = [check(p) for p in paths]
    print(f"\n{sum(results)}/{len(results)} files match the bank's section totals.")
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
