"""One-off migration: copy config/mapping.json into the 'מיפוי' tab of the system file.

Steps:
1. Run "הגדרות ייבוא" in the spreadsheet. It creates the file "מעקב כלכלי – מערכת".
2. Share that file (Editor) with the service account email from config/service_account.json.
3. From the project root:
       .venv/bin/python scripts/migrate_mapping.py "<link or ID of the system file>"
4. Optional: remove the service account from the file's sharing afterwards.

Prints counts only, never merchant names or secrets.
It refuses to run if the tab already has data, so it is safe to run twice.
"""
import json
import re
import sys
from pathlib import Path

from google.oauth2 import service_account
from googleapiclient.discovery import build

ROOT = Path(__file__).resolve().parent.parent
SECTION_TAB = {"shared": "בית", "ofer": "עופר", "shay": "שי"}
TAB = "מיפוי"
HEADER = ["bank_name", "tab", "display_name", "categories"]


def load_rows():
    mapping = json.loads((ROOT / "config" / "mapping.json").read_text(encoding="utf-8"))
    merged = {}  # (bank, tab) -> [display_name, [categories]]
    for section, data in mapping.items():
        tab = data.get("target_tab") or SECTION_TAB.get(section)
        if tab not in SECTION_TAB.values():
            continue
        for bank, info in data.get("keywords", {}).items():
            key = (bank.strip(), tab)
            cats = merged.setdefault(key, [info.get("display_name", ""), []])[1]
            for cat in info.get("categories", []):
                if cat and cat not in cats:
                    cats.append(cat)
    return [[bank, tab, name, "|".join(cats)] for (bank, tab), (name, cats) in merged.items()]


def main():
    if len(sys.argv) != 2:
        sys.exit('Usage: migrate_mapping.py "<link or ID of the system file>"')
    match = re.search(r"[-\w]{25,}", sys.argv[1])
    if not match:
        sys.exit("Could not find a spreadsheet ID in the argument")
    spreadsheet_id = match.group(0)

    rows = load_rows()
    creds = service_account.Credentials.from_service_account_file(
        str(ROOT / "config" / "service_account.json"),
        scopes=["https://www.googleapis.com/auth/spreadsheets"],
    )
    sheets = build("sheets", "v4", credentials=creds).spreadsheets()

    meta = sheets.get(spreadsheetId=spreadsheet_id, fields="sheets.properties.title").execute()
    titles = {s["properties"]["title"] for s in meta["sheets"]}
    if TAB in titles:
        existing = sheets.values().get(spreadsheetId=spreadsheet_id, range=f"'{TAB}'!A2:A").execute()
        if existing.get("values"):
            sys.exit(f"'{TAB}' already has {len(existing['values'])} rows. Nothing written.")
    else:
        sheets.batchUpdate(
            spreadsheetId=spreadsheet_id,
            body={"requests": [{"addSheet": {"properties": {"title": TAB}}}]},
        ).execute()

    sheets.values().update(
        spreadsheetId=spreadsheet_id,
        range=f"'{TAB}'!A1",
        valueInputOption="RAW",
        body={"values": [HEADER] + rows},
    ).execute()
    by_tab = {t: sum(1 for r in rows if r[1] == t) for t in SECTION_TAB.values()}
    print(f"Wrote {len(rows)} merchants to '{TAB}': {by_tab}")


if __name__ == "__main__":
    main()
