#!/usr/bin/env python3
"""Compare the candidate geocoder index with the live one, before moving either directory.

Arguments are the two meta.json paths (new, live), then the required lower-case ISO codes.
Print the new document count on success, including for a first install without a live index.
"""

import json
import os
from pathlib import Path
import sys


def counts(path):
    meta = json.loads(path.read_text(encoding="utf-8"))
    docs = meta.get("docs")
    if type(docs) is not int or docs < 1:
        sys.exit(f"ERROR: no positive document count in {path}")
    codes = meta.get("country_codes", [])
    if not isinstance(codes, list) or not all(isinstance(c, str) for c in codes):
        sys.exit(f"ERROR: invalid country codes in {path}")
    if len(set(codes)) != len(codes):
        sys.exit(f"ERROR: repeated country in {path}")
    result = {code: {} for code in codes}
    # Older images on the serve host only recorded which countries had documents.
    if "country_docs" not in meta and "country_housenumbers" not in meta:
        return docs, result
    for key, label in [("docs", "documents"), ("housenumbers", "house numbers")]:
        values = meta.get("country_" + key)
        if (not isinstance(values, list) or len(values) != len(codes)
                or any(type(n) is not int or n < 0 for n in values)
                or type(meta.get(key)) is not int or sum(values) != meta[key]):
            sys.exit(f"ERROR: inconsistent country totals for {label} in {path}")
        for code, n in zip(codes, values):
            result[code][label] = n
    return docs, result


def main():
    new, live, *countries = sys.argv[1:]
    if not countries:
        sys.exit("ERROR: no required countries for the search index")
    allow = os.getenv("GEOCODER_ALLOW_SHRINK") == "1"
    docs, after = counts(Path(new))
    old_docs, before = counts(Path(live)) if Path(live).is_file() else (None, {})
    if any(before.values()) and not any(after.values()):
        sys.exit("ERROR: new index lost per-country counts. Use a newer geocoder image.")
    hint = "For an intentional reduction, set GEOCODER_ALLOW_SHRINK=1."
    # A missing or truncated small country can hide behind a growing total.
    for code in countries:
        if code not in after or after[code].get("documents") == 0:
            sys.exit(f"ERROR: new index has no documents for {code}")
        for label, n in after[code].items():
            old = before.get(code, {}).get(label)
            if not allow and old and n * 10 < old * 9:
                sys.exit(f"ERROR: {code} has {n} {label}, the live index {old} (< 90 %). {hint}")
    if not allow and old_docs and docs * 10 < old_docs * 9:
        sys.exit(f"ERROR: new index has {docs} documents, the live one {old_docs} (< 90 %). {hint}")
    print(docs)


if __name__ == "__main__":
    try:
        main()
    except (OSError, TypeError, ValueError, AttributeError) as err:
        sys.exit(f"ERROR: invalid search index metadata: {err}")
