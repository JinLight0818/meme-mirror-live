#!/usr/bin/env python3
"""Point at the generated dedupe/contact review, or open it locally."""
from __future__ import annotations

import argparse
import webbrowser
from pathlib import Path

from common import DATA, read_json


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--open", action="store_true")
    args = parser.parse_args()
    path = DATA / "review" / "index.html"
    if not path.exists():
        print("No review page yet. Run: python3 python/build_catalog.py")
        return 1
    pairs = read_json(DATA / "report.json", {}).get("reviewPairs", [])
    print(f"{len(pairs)} unresolved dedupe pair(s).")
    for p in pairs:
        print(f"  {p['a']}  <->  {p['b']}  distance={p.get('distance')}  {p.get('label','')}")
    print(f"Review: {path}")
    print("Record decisions in data/dedupe_decisions.json, then rebuild.")
    if args.open:
        webbrowser.open(path.resolve().as_uri())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
