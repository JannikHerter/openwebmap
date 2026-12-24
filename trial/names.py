"""names.py PREPARE.py FEEDS OUT.json: which headsigns of all files would go, and which long-distance trains have a line code like 601A."""
import collections, csv, glob, importlib.util, io, json, multiprocessing as mp, os, re, sys, zipfile
s = importlib.util.spec_from_file_location("prep", sys.argv[1]); prep = importlib.util.module_from_spec(s); s.loader.exec_module(prep)
CODE = re.compile(r"^(?:IC)?\d{3}[A-Z]$")
def one(p):
    z = zipfile.ZipFile(p); T = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig", errors="replace")); f = os.path.basename(p)[:-9]
    R = {r["route_id"]: (r.get("route_type", ""), r.get("route_short_name", ""), r.get("agency_id", "")) for r in T("routes.txt")}
    n = 0; gone = collections.Counter(); like = collections.Counter(); names = collections.defaultdict(collections.Counter); digits = collections.Counter()
    for t in T("trips.txt"):
        n += 1; h = t.get("trip_headsign") or ""; r = R.get(t["route_id"], ("", "", ""))
        if prep.is_code(h): gone[h] += 1
        elif re.search(r"\d", h): digits[h] += 1
        if CODE.match(r[1]): names[r[0]][r[1], (t.get("trip_short_name") or "")[:8]] += 1
    return f, n, sum(gone.values()), gone.most_common(400), digits.most_common(40), {k: (sum(v.values()), [x for x, _ in v.most_common(6)]) for k, v in names.items()}
if __name__ == "__main__":
    F = sorted(glob.glob(sys.argv[2] + "/*.gtfs.zip"), key=os.path.getsize, reverse=True)
    with mp.get_context("fork").Pool(4) as P: R = P.map(one, F, chunksize=1)
    json.dump(R, open(sys.argv[3], "w"), ensure_ascii=False)
    print("== line codes like 601A, by route type")
    for f, n, g, e, d, c in R:
        if c: print(" ", f, c)
    print("== codes as headsign:", sum(r[2] for r in R), "trips in", sum(r[2] > 0 for r in R), "of", len(R), "files")
    for f, n, g, e, d, c in sorted(R, key=lambda r: -r[2]):
        if g: print(f"  {f}: {g} of {n}", [x for x, _ in e[:12]])
