"""first_pdf.py FILE.txt LINES DATE NAME: First's timetable (pdftotext -layout) as a spec for at_stops.py. Arrival rows are left out where a departure row follows; both directions together."""
import collections, json, re, sys
at, last, arr = collections.defaultdict(list), None, False
for l in open(sys.argv[1]):
    if m := re.search(r"Stop code: *(\S+)", l):
        if last is not None and not arr: at[m[1].lower()] += last
        last = None; continue
    t = re.findall(r"(?<!\S)([012]\d)([0-5]\d)(?!\S)", l)
    if t or "----" in l: last = [f"{a}:{b}" for a, b in t]; arr = bool(re.search(r"\barr\b", l))
print(json.dumps({"name": sys.argv[4], "lines": sys.argv[2].split(","), "agency": "First", "date": sys.argv[3], "at": {k.upper(): v for k, v in at.items() if v}}))
