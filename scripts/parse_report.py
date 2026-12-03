"""Side-by-side report: every row of each Isracard export next to what the real parser made of it.

Writes one local Excel file (default reports/parse-report.xlsx, git-ignored):
  סיכום      one line per export: rows, read, skipped, parsed total vs the bank's total, status.
  <MM-YYYY>  every row under a header, as in the bank file, plus what the code read
             (date, merchant, amount, currency) and a status. Red = the code read something
             different from the cell; grey = skipped (with the reason).
  פלט הקוד   the exact table the code would queue, all files together, with a column that
             flags a transaction (same date, merchant, amount) that appears more than once.
The file holds real bank data when run on imports/: keep it on this Mac, do not upload or share it.

Usage, from the project root:
    .venv/bin/python scripts/parse_report.py imports/*.xlsx
    .venv/bin/python scripts/parse_report.py samples/*-anon.xlsx --out reports/samples-report.xlsx
"""
import re
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

from export_reader import ROOT, TOTAL_WORDS, card_total, money, read_xlsx, run_parser, sections, text

RED = PatternFill("solid", fgColor="F4CCCC")
GREY = PatternFill("solid", fgColor="E7E6E6")
GREEN = PatternFill("solid", fgColor="D9EAD3")
YELLOW = PatternFill("solid", fgColor="FFF2CC")
BOLD = Font(bold=True)
DATE_RE = re.compile(r"^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$")


def iso(value):
    """The cell's date as yyyy-mm-dd, read the plain way, or ''."""
    if isinstance(value, dict) and "$date" in value:
        return value["$date"]
    m = DATE_RE.match(text(value))
    if not m:
        return ""
    year = int(m[3]) + (2000 if len(m[3]) == 2 else 0)
    return f"{year}-{int(m[2]):02d}-{int(m[1]):02d}"


def shown(value):
    """A cell for display: dates back to dd.mm.yy."""
    if isinstance(value, dict) and "$date" in value:
        y, m, d = value["$date"].split("-")
        return f"{d}.{m}.{y[2:]}"
    return value


def skip_reason(cells, cols):
    """Why a row is not a transaction, judged from the cells (not from the code)."""
    get = lambda name: cells[cols[name]] if name in cols and cols[name] < len(cells) else ""
    bank = text(get("שם בית עסק"))
    if any(w in t for t in map(text, cells) for w in TOTAL_WORDS):
        return "שורת סה\"כ"
    if not bank:
        return "שורת טקסט / כותרת"
    if not iso(get("תאריך רכישה")):
        return "אין תאריך רכישה"
    amount = money(get("סכום חיוב"))
    if amount is None:
        return "סכום חיוב לא מספר"
    if amount == 0:
        return "חיוב 0 (הנחה מלאה)"
    return ""


def autosize(ws):
    for col in ws.columns:
        width = max((len(str(c.value)) for c in col if c.value is not None), default=4)
        ws.column_dimensions[get_column_letter(col[0].column)].width = min(max(width + 2, 6), 45)


def month_label(path):
    m = re.search(r"_(\d\d)_(\d{4})", Path(path).name)
    return f"{m[1]}-{m[2]}" if m else Path(path).stem[:28]


def file_sheet(book, path, content, result):
    """One sheet for one export. Returns summary numbers."""
    ws = book.create_sheet(month_label(path))
    ws.sheet_view.rightToLeft = True
    secs = {(s["sheet"], s["header_row"]): s for s in sections(content)}
    lines = result["lines"]
    width = max((len(ln["cells"]) for ln in lines), default=9)
    code_cols = ["→", "סטטוס", "תאריך שהקוד קרא", "בית עסק שהקוד קרא", "סכום שהקוד קרא", "מטבע", "הערה"]
    stats = {"merchant_rows": 0, "read": 0, "skipped": 0, "red": 0, "foreign": 0, "sum1": 0.0}

    last_header = None
    for ln in lines:
        sec = secs[(ln["sheet"], ln["header"])]
        if ln["header"] != last_header:  # a header line for each section
            last_header = ln["header"]
            ws.append([])
            ws.append([f"{sec['title']}  (שורה {sec['header_row']} בקובץ)"])
            ws.cell(ws.max_row, 1).font = BOLD
            header_cells = next(s["rows"][ln["header"] - 1] for s in content["sheets"] if s["name"] == ln["sheet"])
            ws.append(["שורה בקובץ"] + [text(c) for c in header_cells] + [""] * (width - len(header_cells)) + code_cols)
            for c in ws[ws.max_row]:
                c.font = BOLD
        cols = sec["cols"]
        cells = ln["cells"]
        reason = skip_reason(cells, cols)
        p = ln["parsed"]
        note, fill = "", None
        if p:
            stats["read"] += 1
            get = lambda name: cells[cols[name]] if name in cols and cols[name] < len(cells) else ""
            diffs = []
            if p["date"] != iso(get("תאריך רכישה")):
                diffs.append("תאריך")
            if p["bank"] != text(get("שם בית עסק")):
                diffs.append("בית עסק")
            if money(get("סכום חיוב")) is None or abs(p["amount"] - money(get("סכום חיוב"))) > 0.001:
                diffs.append("סכום")
            if reason:
                diffs.append(f"נקרא למרות: {reason}")
            if p["currency"] != "ILS":
                stats["foreign"] += 1
                note = f"יומר לשקלים בשער של יום הייבוא ({p['currency']})"
                fill = YELLOW
            elif sec is next(iter(secs.values())):
                stats["sum1"] += p["amount"]
            if p["amount"] < 0:
                note = "זיכוי (נשאר שלילי)"
            if diffs:
                fill, note = RED, "שונה מהקובץ: " + ", ".join(diffs)
                stats["red"] += 1
            status = "נקרא"
            out = ["", status, p["date"], p["bank"], p["amount"], p["currency"], note]
        else:
            if not reason:
                reason = "הקוד דילג, אבל זו נראית עסקה"
                fill = RED
                stats["red"] += 1
            else:
                fill = GREY
            if text(cells[cols.get("שם בית עסק", 1)] if cols.get("שם בית עסק", 1) < len(cells) else ""):
                stats["skipped"] += 1
            out = ["", f"דולג: {reason}", "", "", "", "", ""]
        if text(cells[cols.get("שם בית עסק", 1)] if cols.get("שם בית עסק", 1) < len(cells) else ""):
            stats["merchant_rows"] += 1
        ws.append([ln["row"]] + [shown(c) for c in cells] + [""] * (width - len(cells)) + out)
        if fill:
            for c in ws[ws.max_row]:
                c.fill = fill
    autosize(ws)
    return stats


def main():
    args = sys.argv[1:]
    out = ROOT / "reports" / "parse-report.xlsx"
    if "--out" in args:
        i = args.index("--out")
        out = Path(args[i + 1])
        del args[i:i + 2]
    if not args:
        sys.exit("Usage: parse_report.py <export.xlsx> [...] [--out reports/x.xlsx]")
    paths = sorted(args, key=lambda p: (month_label(p)[3:], month_label(p)[:2]))

    book = Workbook()
    book.remove(book.worksheets[0])
    summary = book.create_sheet("סיכום")
    summary.sheet_view.rightToLeft = True
    summary.append(["קובץ", "חודש", "שורות עם בית עסק", "נקראו", "דולגו", "במטבע זר",
                    "סכום שהקוד קרא (למועד חיוב)", "סה\"כ של הבנק", "הפרש", "סכום הכרטיס בכותרת", "שורות אדומות", "סטטוס"])
    for c in summary[1]:
        c.font = BOLD

    all_rows = []
    for path in paths:
        content = read_xlsx(path)
        result = run_parser(content)
        stats = file_sheet(book, path, content, result)
        secs = sections(content)
        bank = secs[0]["total"] if secs else None
        diff = round(stats["sum1"] - bank, 2) if bank is not None else None
        ok = stats["red"] == 0 and diff is not None and abs(diff) <= 0.01 \
            and [ln["parsed"] for ln in result["lines"] if ln["parsed"]] == result["rows"]
        summary.append([Path(path).name, month_label(path), stats["merchant_rows"], stats["read"], stats["skipped"],
                        stats["foreign"], round(stats["sum1"], 2), bank, diff, card_total(content), stats["red"],
                        "OK" if ok else "לבדוק"])
        summary.cell(summary.max_row, 12).fill = GREEN if ok else RED
        all_rows += [(Path(path).name, r) for r in result["rows"]]

    code = book.create_sheet("פלט הקוד")
    code.sheet_view.rightToLeft = True
    code.append(["קובץ", "תאריך", "בית עסק", "סכום", "מטבע", "מופיע יותר מפעם אחת"])
    for c in code[1]:
        c.font = BOLD
    seen = {}
    for name, r in all_rows:
        seen.setdefault((r["date"], r["bank"], r["amount"]), []).append(name)
    for name, r in all_rows:
        where = seen[(r["date"], r["bank"], r["amount"])]
        repeat = f"{len(where)} פעמים: " + ", ".join(where) if len(where) > 1 else ""
        code.append([name, r["date"], r["bank"], r["amount"], r["currency"], repeat])
        if repeat:
            for c in code[code.max_row]:
                c.fill = YELLOW
    autosize(summary)
    autosize(code)

    out.parent.mkdir(exist_ok=True)
    book.save(out)
    flagged = sum(1 for row in summary.iter_rows(min_row=2, values_only=True) if row[-1] != "OK")
    repeats = sum(1 for v in seen.values() if len(v) > 1)
    print(f"Wrote {out.relative_to(ROOT) if out.is_relative_to(ROOT) else out}: {len(paths)} files, "
          f"{len(all_rows)} transactions, {flagged} files to check, {repeats} transactions seen more than once (the page will ask about each).")


if __name__ == "__main__":
    main()
