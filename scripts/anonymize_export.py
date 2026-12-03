"""Make anonymized copies of Isracard exports, so Claude can learn their layout without your data.

What is kept:   sheet names, merged cells, every header row (rows containing "תאריך"),
                cell types (date / number / text), date values, number formats, sign and decimals.
What changes:   merchant names -> "בית עסק 1", "בית עסק 2"... (the same merchant keeps the same number),
                other free text in transaction rows -> "טקסט", every amount -> a random amount of the
                same size, every digit in text (card numbers, vouchers, notes) -> random digits.
Title rows above the first header keep their words (e.g. "עסקאות בחו\"ל"), with digits scrambled.

Usage, from the project root (put the real files in imports/ first):
    .venv/bin/python scripts/anonymize_export.py imports/*.xlsx
Writes samples/<name>-anon.xlsx. Open one and check it before telling Claude it is ready.
Only .xlsx (openpyxl cannot read old .xls; in Excel or Numbers: Save As / Export → .xlsx).
"""
import datetime as dt
import random
import re
import sys
from pathlib import Path

from openpyxl import Workbook, load_workbook

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "samples"
DATE_TEXT = re.compile(r"^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$")
KEEP_WORDS = ("סה\"כ", "סה״כ", "סך", "זיכוי", "תשלום", "מתוך", "עסקאות", "חו\"ל", "חו״ל", "בארץ",
              "₪", "$", "€", "£", "USD", "EUR", "GBP", "ILS", "דולר", "יורו", "שקל", "הוראת קבע", "ביטול")


def scramble_digits(text):
    return re.sub(r"\d", lambda _: str(random.randint(0, 9)), text)


def fake_number(value):
    if value == 0:
        return value
    size = abs(value)
    new = round(random.uniform(size * 0.5, size * 1.5) + 1, 2)
    if float(value).is_integer():
        new = round(new)
    return -new if value < 0 else new


def fake_amount_text(text):
    """'1,200.00' or '₪ 45.9' -> same shape, other digits."""
    return re.sub(r"\d", lambda _: str(random.randint(1, 9)), text)


def anonymize(path):
    src = load_workbook(path, data_only=True)
    dst = Workbook()
    dst.remove(dst.worksheets[0])
    merchants = {}
    for ws in src.worksheets:
        out = dst.create_sheet(ws.title)
        merchant_col = None
        in_table = False
        for row in ws.iter_rows():
            texts = [str(c.value).strip() if c.value is not None else "" for c in row]
            is_header = any("תאריך" in t for t in texts)
            if is_header:
                in_table = True
                merchant_col = next((i for i, t in enumerate(texts) if "בית עסק" in t or "בית העסק" in t), None)
            for i, cell in enumerate(row):
                v = cell.value
                if v is None:
                    continue
                if is_header or isinstance(v, (dt.datetime, dt.date, dt.time, bool)):
                    new = v
                elif isinstance(v, (int, float)):
                    new = fake_number(v)
                else:
                    s = str(v)
                    if DATE_TEXT.match(s.strip()):
                        new = s
                    elif in_table and i == merchant_col and not any(w in s for w in ("סה\"כ", "סה״כ", "סך")):
                        new = f"בית עסק {merchants.setdefault(s.strip(), len(merchants) + 1)}"
                    elif re.fullmatch(r"[\s₪$€\-+,.\d]+", s) and re.search(r"\d", s):
                        new = fake_amount_text(s)
                    elif not in_table or any(w in s for w in KEEP_WORDS):
                        new = scramble_digits(s)
                    else:
                        new = "טקסט"
                target = out.cell(row=cell.row, column=cell.column, value=new)
                target.number_format = cell.number_format
        for merged in ws.merged_cells.ranges:
            out.merge_cells(str(merged))
    OUT.mkdir(exist_ok=True)
    target = OUT / f"{path.stem}-anon.xlsx"
    dst.save(target)
    return target, len(merchants)


def main():
    paths = [Path(p) for p in sys.argv[1:]]
    if not paths:
        sys.exit("Usage: anonymize_export.py imports/*.xlsx")
    for p in paths:
        if p.suffix.lower() != ".xlsx":
            print(f"SKIPPED {p.name}: not .xlsx (save it as .xlsx first)")
            continue
        try:
            target, n = anonymize(p)
            print(f"OK  {p.name} -> {target.relative_to(ROOT)}  ({n} merchants masked)")
        except Exception as err:  # keep going with the other files
            print(f"FAILED {p.name}: {type(err).__name__}")


if __name__ == "__main__":
    main()
