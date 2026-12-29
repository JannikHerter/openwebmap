"""txc.py ARCHIVE.zip GTFS_DIR: which version of a British timetable counts on which day, from the original files (TransXChange, UK PTI Profile), and the GTFS trips it means.
The rule is the profile's ("Versioning in TxC-PTI" 2.0): a higher RevisionNumber replaces a lower one, among equal ones the OperatingPeriod that starts later replaces the
earlier one, both completely. What the text leaves open stays in: see superseded()."""
import collections, csv, datetime as dt, io, os, sys, xml.etree.ElementTree as ET, zipfile
WEEK = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
# (groups aren't allowed by the profile, but older files have them)
GROUPS = {"MondayToFriday": 31, "Weekend": 96, "MondayToSaturday": 63, "MondayToSunday": 127, **{f"Not{d}": 127 & ~(1 << i) for i, d in enumerate(WEEK)}, **{d: 1 << i for i, d in enumerate(WEEK)}}
FOREVER = dt.date.max
Version = collections.namedtuple("Version", "file noc service revision start end lines journeys")  # lines: names; journeys: [Journey]
Journey = collections.namedtuple("Journey", "code line departure weekdays inbound")  # departure: minutes of the day; weekdays: a bit each, Monday first; None: not said
def name(e): return e.tag.rpartition("}")[2]
def kids(e, *path):
    for p in path: e = [c for x in (e if isinstance(e, list) else [e]) for c in x if name(c) == p]
    return e
def text(e, *path): return next(((c.text or "").strip() for c in kids(e, *path)), "")
def weekdays(profiled):
    """Of a Service or VehicleJourney; None when it has no profile of its own, 0 for HolidaysOnly."""
    if not (p := kids(profiled, "OperatingProfile")): return None
    bits = 0
    for d in kids(p, "RegularDayType", "DaysOfWeek"):
        if not len(d): bits |= 127  # (an empty DaysOfWeek is every day in the schema)
        for x in d: bits |= GROUPS.get(name(x), 0)
    return bits
def minutes(t):
    h, m = t.split(":")[:2]; return (int(h) * 60 + int(m)) % 1440
def read(stream, file=""):
    """The versions in one file: one per Service element."""
    nocs, services, journeys, patterns = {}, [], {}, {}; stack = []
    for event, e in ET.iterparse(stream, ("start", "end")):
        if event == "start": stack.append(name(e)); continue
        stack.pop(); n, up = name(e), stack[-1] if stack else ""
        if up == "Operators" and n in ("Operator", "LicensedOperator"): nocs[e.get("id")] = text(e, "NationalOperatorCode") or text(e, "OperatorCode")
        elif up == "Services" and n == "Service":
            for p in kids(e, "StandardService", "JourneyPattern"): patterns[p.get("id")] = text(p, "Direction")
            services.append((text(e, "ServiceCode"), int(e.get("RevisionNumber") or 0), text(e, "RegisteredOperatorRef"), text(e, "OperatingPeriod", "StartDate"), text(e, "OperatingPeriod", "EndDate"),
                             {l.get("id"): text(l, "LineName") for l in kids(e, "Lines", "Line")}, weekdays(e)))
        elif up == "VehicleJourneys" and n == "VehicleJourney":
            journeys[text(e, "VehicleJourneyCode")] = (text(e, "ServiceRef"), text(e, "LineRef"), text(e, "DepartureTime"), weekdays(e), text(e, "JourneyPatternRef"), text(e, "VehicleJourneyRef"))
        # (big files: what is read can go)
        if up in ("VehicleJourneys", "Services", "TransXChange", "StopPoints", "RouteSections", "JourneyPatternSections"): e.clear()
    out = []
    for code, revision, operator, start, end, lines, usual in services:
        js = []
        for vj, (service, line, departure, w, pattern, like) in journeys.items():
            if service != code or not departure or line not in lines: continue
            seen = {vj}
            while w is None and like in journeys and like not in seen: seen.add(like); _, _, _, w, p, like = journeys[like]; pattern = pattern or p
            d = patterns.get(pattern, ""); js.append(Journey(vj, lines[line], minutes(departure), usual if w is None else w, d.startswith("inbound") if d else None))
        out.append(Version(file, nocs.get(operator, operator), code, revision, dt.date.fromisoformat(start), dt.date.fromisoformat(end) if end else FOREVER, frozenset(lines.values()), js))
    return out
def files(archive, path=""):
    """The XML files of a zip, also those in zips within it."""
    with zipfile.ZipFile(archive) as z:
        for i in sorted(z.namelist()):
            if i.lower().endswith(".xml"):
                with z.open(i) as f: yield path + i, f
            elif i.lower().endswith(".zip"):
                with z.open(i) as f: yield from files(f, f"{path}{i}/")
def superseded(versions, line, lo, hi):
    """For the versions of one service that have this line: {position: days (bits from lo) on which another one replaces it} and why some stay beside a newer one.
    They stay when revision and start disagree about which is newer, and on weekdays or in a direction the newer one doesn't have at all: officially such trips have ended,
    but a file with a part of a line can't be told from it."""
    span = (hi - lo).days + 1; days = lambda v: ((1 << max(0, (min(v.end, hi) - lo).days + 1)) - 1) & ~((1 << max(0, (v.start - lo).days)) - 1) if v.end >= lo and v.start <= hi else 0
    has = [i for i, v in enumerate(versions) if any(j.line == line for j in v.journeys)]
    def runs(v): return {(d, j.inbound) for j in v.journeys if j.line == line for d in range(7) if j.weekdays and j.weekdays >> d & 1}
    gone, doubt = collections.defaultdict(int), collections.Counter()
    for i in has:
        for k in has:
            a, b = versions[i], versions[k]; both = days(a) & days(b)
            if i == k or not both or (a.revision, a.start) == (b.revision, b.start): continue  # (equal ones: parts of one version)
            if (b.revision, b.start) < (a.revision, a.start): continue
            if b.start < a.start: doubt["a higher revision that starts earlier"] += both.bit_count(); continue
            missing = {d for d, _ in runs(a) - runs(b)}
            for x in range(span):
                if both >> x & 1:
                    if (lo + dt.timedelta(x)).weekday() in missing: doubt["the newer one lacks this weekday or direction"] += 1
                    else: gone[i] |= 1 << x
    return dict(gone), doubt
def lost_days(versions, lo, hi):
    """{(operator, line, journey code, departure): [(weekdays, end, days that go)]}, one entry per version that has such a journey."""
    services = collections.defaultdict(list); out, doubts = collections.defaultdict(list), collections.Counter()
    for v in versions: services[v.noc, v.service].append(v)
    for (noc, _), vs in services.items():
        for line in set().union(*(v.lines for v in vs)):
            gone, doubt = superseded(vs, line, lo, hi); doubts += doubt
            for i, v in enumerate(vs):
                for j in v.journeys:
                    if j.line == line: out[noc, line, j.code, j.departure].append((j.weekdays, v.end, gone.get(i, 0)))
    return out, doubts
def trip_days(lost, noc, line, code, departure, week, end, clipped):
    """The days that go for a GTFS trip, or None when no original is found. Several versions may have a journey of this code and time: then only days that go in all of them.
    `clipped`: the GTFS' last day when the original has none (the converter writes a date of its own)."""
    fits = [g for w, e, g in lost.get((noc, line, code, departure % 1440), ()) if (w is None or not w or w == week) and (e == end or e == FOREVER and clipped)]
    if not fits: return None
    days = fits[0]
    for g in fits[1:]: days &= g
    return days
def match(folder, lost):
    """How well the GTFS' trips are found again: counts only."""
    rows = lambda n: csv.DictReader(io.TextIOWrapper(open(f"{folder}/{n}", "rb"), "utf-8-sig")); count = collections.Counter()
    noc = {a["agency_id"]: a.get("agency_noc", "") for a in rows("agency.txt")}; line = {r["route_id"]: (noc.get(r["agency_id"], ""), r["route_short_name"]) for r in rows("routes.txt")}
    cal = {c["service_id"]: (sum((c[d.lower()] == "1") << i for i, d in enumerate(WEEK)), dt.datetime.strptime(c["end_date"], "%Y%m%d").date(), c["start_date"]) for c in rows("calendar.txt")}
    trips = {t["trip_id"]: t for t in rows("trips.txt")}; first = {}
    for s in rows("stop_times.txt"):
        q = int(s["stop_sequence"])
        if s["trip_id"] not in first or q < first[s["trip_id"]][0]: first[s["trip_id"]] = q, s["departure_time"]
    for i, t in trips.items():
        if t["service_id"] not in cal or i not in first: count["no weekdays or times"] += 1; continue
        week, end, start = cal[t["service_id"]]; h, m = first[i][1].split(":")[:2]; open_end = end - dt.datetime.strptime(start, "%Y%m%d").date() > dt.timedelta(270)
        g = trip_days(lost, *line[t["route_id"]], t.get("vehicle_journey_code", ""), int(h) * 60 + int(m), week, end, open_end)
        count["not found" if g is None else "found, loses days" if g else "found, stays"] += 1
    return count
if __name__ == "__main__":
    lo = dt.date.today(); versions = [v for f, s in files(sys.argv[1]) for v in read(s, f)]; lost, doubts = lost_days(versions, lo, lo + dt.timedelta(59))
    print(f"{len(versions)} versions, {sum(len(v.journeys) for v in versions)} journeys; line-days kept in doubt: {dict(doubts)}")
    if len(sys.argv) > 2: print(dict(match(sys.argv[2], lost)))
