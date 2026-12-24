"""One day of the Swiss actual data (CSV on stdin) as a small text file on stdout, without looking at what happened.

    T <trip> <operator> <product> <kind> <line> <vehicle's day> <x: extra><c: cancelled>
    <stop> <planned arrival> <seconds late> <how known> <planned departure> <seconds late> <how known> <p: passes through><c: cancelled here>
    S <stop> <name>

Tab separated. Planned times in minutes since midnight of the operating day, "-" where there is none. How known: R real,
G estimated afterwards, P last forecast, U unknown.
"""
import sys

DAYS: dict[str, int] = {}


def minutes(text: str, day: str) -> int:
    from datetime import date

    d = text[:10]
    if d not in DAYS:
        a, b = (date(int(x[6:10]), int(x[3:5]), int(x[:2])) for x in (d, day))
        DAYS[d] = (a - b).days * 1440
    return DAYS[d] + int(text[11:13]) * 60 + int(text[14:16])


def event(planned: str, actual: str, status: str, day: str) -> str:
    if not planned:
        return "-\t-\t-"
    at = minutes(planned, day)
    how = {"REAL": "R", "GESCHAETZT": "G", "PROGNOSE": "P", "": "P"}.get(status, "U")
    if not actual or how == "U":
        return f"{at}\t-\tU"
    late = (minutes(actual, day) - at) * 60 + int(actual[17:19] or 0)
    return f"{at}\t{late}\t{how}"


def main() -> None:
    rows = iter(sys.stdin)
    head = next(rows).lstrip("\ufeff").rstrip("\r\n").split(";")
    want = ("BETRIEBSTAG FAHRT_BEZEICHNER BETREIBER_ABK PRODUKT_ID VERKEHRSMITTEL_TEXT LINIEN_TEXT UMLAUF_ID ZUSATZFAHRT_TF "
            "FAELLT_AUS_TF BPUIC HALTESTELLEN_NAME ANKUNFTSZEIT AN_PROGNOSE AN_PROGNOSE_STATUS ABFAHRTSZEIT AB_PROGNOSE "
            "AB_PROGNOSE_STATUS DURCHFAHRT_TF").split()
    col = [head.index(w) for w in want]
    names: dict[str, str] = {}
    last, trips, stops, odd = None, 0, 0, 0
    out = sys.stdout.write
    for row in rows:
        f = row.rstrip("\r\n").split(";")
        if len(f) != len(head):
            odd += 1
            continue
        day, trip, op, product, kind, line, block, extra, gone, stop, name, pa, aa, sa, pd, ad, sd, by = [f[c] for c in col]
        if trip != last:
            last = trip
            trips += 1
            out(f"T\t{trip}\t{op}\t{product}\t{kind}\t{line}\t{block}\t{'x' if extra == 'true' else ''}{'c' if gone == 'true' else ''}\n")
        names.setdefault(stop, name)
        stops += 1
        out(f"{stop}\t{event(pa, aa, sa, day)}\t{event(pd, ad, sd, day)}\t{'p' if by == 'true' else ''}{'c' if gone == 'true' else ''}\n")
    for stop, name in names.items():
        out(f"S\t{stop}\t{name}\n")
    print(f"{trips} trips, {stops} calls, {len(names)} stops, {odd} odd rows", file=sys.stderr)
    if odd > stops // 1000 or stops < 100_000:
        sys.exit("that is not a whole day")


main()
