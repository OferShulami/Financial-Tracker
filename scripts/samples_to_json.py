"""Convert the anonymized exports in samples/ to JSON for the Node tests (tests/samples.test.js).

Writes tests/data/<name>.json (git-ignored, like samples/). Run it again after re-running the anonymizer.
Usage, from the project root:
    .venv/bin/python scripts/samples_to_json.py
"""
import json

from export_reader import ROOT, read_xlsx

SAMPLES = ROOT / "samples"
OUT = ROOT / "tests" / "data"


def main():
    OUT.mkdir(exist_ok=True)
    files = sorted(p for p in SAMPLES.glob("*-anon.xlsx") if not p.name.startswith("fake-"))
    for path in files:
        target = OUT / f"{path.stem}.json"
        target.write_text(json.dumps(read_xlsx(path), ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"OK  {path.name} -> {target.relative_to(ROOT)}")
    print(f"{len(files)} files written.")


if __name__ == "__main__":
    main()
