#!/usr/bin/env python3
"""Romania's official train timetable (XML) as GTFS.

    transit-ro-gtfs.py OUT.gtfs.zip COMPANY.xml[.gz]… [--stations transit-ro-stations.csv]
                       [--max-missing 7] [--min-usual 67]

S.C. Informatică Feroviară S.A. publishes one XML file per railway company on data.gov.ro, for a
whole timetable year. This writes the files given into one GTFS zip and prints what it left out;
a line that starts with "LOOK:" needs somebody. Standard library only, and the same input gives
the same bytes. What the fields mean was worked out from the files
(docs/data-sources/transit.md#romania-ro):

- A `Tren` is a train with its `ElementTrasa`, the sections between two operating points: OraP is
  the departure at the section's start, OraS the arrival at its end, in seconds of the day. They
  start again at 0 at midnight, so a time before the last one is on the next day. TipOprire says
  what happens at the section's start: C and A are stops for passengers, N is passed, T is a
  technical stop. The last section goes from the final station to itself.
- `CalendarTren` has dates and a bit field: bits 0 to 6 are Monday to Sunday, 7 "also on public
  holidays", 9 "not on public holidays". Bit 8 is always set, 14 marks the whole year.
- Trains "Auto…" are buses in place of a train. Where train and bus of one number have a stretch in
  common on a day, the train is there on paper only: it loses the stretch on that day.
- "72A" is train 72 with other times on other days; on a day both have, only 72 is kept. Two trains
  of a company between the same ends, with the same minute at one of them and at most TWICE_S apart
  at the other, are one train too: the one with fewer days, made for these, stays.
- All times are Romanian, also at the first station across the border, where the files end.

The files have no positions. They are in transit-ro-stations.csv (code, name, lat, lon, source).
A stop without one there is left out and the train keeps its other stops and its destination.

The meaning of the fields is a finding, not a promise. So a file is refused when it has a kind of
stop, a bit or a company not known here, a wait that isn't the one between its times, speeds no
train has, or far fewer trains than usual (--min-usual, in %). Exit status 1, and no file, when that is the first
file, or when more than --max-missing % of the stops have no position (4.6 % in 2026/27). Another file that is refused is left out.
"""

import argparse
import collections
import csv
import datetime as dt
import gzip
import io
import os
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

# the files only have the companies' codes
# (name, address, and in 2026/27 the trains on a usual day and the stops of a train)
AGENCIES = {
    "6100826": ("CFR Călători", "https://www.cfrcalatori.ro/", 1107, 15.3),
    "227098": ("Regio Călători", "https://www.regiocalatori.ro/", 280, 12.9),
    "228389": ("Transferoviar Călători", "https://transferoviarcalatori.ro/", 231, 14.7),
    "236025": ("Softrans", "https://www.softrans.ro/", 16, 10),
    "236037": ("Interregional Călători", "https://data.gov.ro/dataset/mers-tren-interregional-calatori", 199, 15.1),
    "237330": ("Astra Trans Carpatic", "https://astratranscarpatic.ro/", 15, 8.9),
    "247232": ("Ferotrafic TFI", "https://data.gov.ro/dataset/mers-tren-2024-2025-ferotrafic-tfi", 20, 8.2),
}
# CategorieTren → name, GTFS route_type
CATEGORIES = {
    "IC": ("InterCity", "102"),
    "IR": ("InterRegio", "103"),
    "IR-N": ("InterRegio de noapte", "105"),
    "R-E": ("Regio Expres", "106"),
    "R-M": ("Regio Metropolitan", "106"),
    "R": ("Regio", "106"),
}
# By the timetable's last day, the airport's night trains that are in the files on every day next to the
# usual ones, and leave within SPARE_S of them. Our conclusion, no publisher says so:
# - All but 7966 run over Chitila instead of Parc Mogoșoaia. Two trains never meet between two stations of the
#   airport's line, which looks like single track, but these would meet usual ones: 7962 and 7901, 7963 and
#   7908, 10129 and 10102, 10130 and 10103. So they are a plan for nights when the other line is closed.
#   Transferoviar's page doesn't have its own four.
# - 7966 is 10106 to the minute, over Parc Mogoșoaia too: one train under two companies.
# If that is wrong, the app shows trains that don't run on nights with the spare plan.
SPARE = {"20271211": {"228389": {"10129", "10130", "10131", "10132", "10132A"},
                      "6100826": {"7961", "7962", "7963", "7964", "7964A", "7966"}}}
SPARE_S = 30 * 60
STOPS, NO_STOPS = {"C", "A"}, {"N", "T"}
BITS = 0b100001111111111
TWICE_S = 20 * 60
LOOK_SHARE = 0.9  # of a company's usual trains and stops: fewer is worth a look
MAX_BYTES = 300_000_000  # (CFR's file has 25 MB)
BUS = ("Autobuz în locul trenului", "714")
PUBLISHER = "S.C. Informatică Feroviară S.A."
SOURCES = [
    (PUBLISHER, "https://data.gov.ro/organization/sc-informatica-feroviara-sa"),
    ("European Union Agency for Railways (ERA), RINF", "https://doi.org/10.5281/zenodo.16413403"),
    ("Agenția de Informații Geospațiale a Apărării",
     "https://data.gov.ro/dataset/denumiri-geografice-pentru-teritoriul-romaniei"),
    ("GeoNames", "https://www.geonames.org/"),
    ("Wikidata", "https://www.wikidata.org/"),
]
COMMAS = str.maketrans("şţŞŢ", "șțȘȚ")  # the files have cedillas, Romanian has commas
DAY = 86400
ONE = dt.timedelta(days=1)


def holidays(year):
    """Romania's public holidays (Codul muncii, art. 139)."""
    # Orthodox Easter: the Julian calendar's, 13 days later in ours until 2099
    d = (19 * (year % 19) + 15) % 30
    e = (2 * (year % 4) + 4 * (year % 7) - d + 34) % 7
    easter = dt.date(year, (d + e + 114) // 31, (d + e + 114) % 31 + 1) + 13 * ONE
    fixed = [(1, 1), (1, 2), (1, 6), (1, 7), (1, 24), (5, 1), (6, 1), (8, 15), (11, 30), (12, 1), (12, 25), (12, 26)]
    return {dt.date(year, m, d) for m, d in fixed} | {easter + n * ONE for n in (-2, 0, 1, 49, 50)}


def date(text):
    return dt.datetime.strptime(text, "%Y%m%d").date()


def running_days(train, first, last):
    days = set()
    for row in train.iterfind("RestrictiiTren/CalendarTren"):
        if row.get("Tip") != "Da":
            raise ValueError(f"train {train.get('Numar')}: unknown calendar type {row.get('Tip')}")
        bits = int(row.get("Zile"))
        if bits & ~BITS or not bits & 1 << 8:
            raise ValueError(f"train {train.get('Numar')}: unknown days {bits}")
        # some ranges start in the year before or end after the timetable
        day, end = max(date(row.get("DeLa")), first), min(date(row.get("PinaLa")), last)
        while day <= end:
            runs = bits >> day.weekday() & 1
            if bits & (1 << 7 | 1 << 9) and day in holidays(day.year):
                runs = bits >> 7 & 1
            if runs:
                days.add(day)
            day += ONE
    return days


def calls(train):
    """The stops for passengers: [code, name, arrival, departure]."""
    found, now = [], 0
    sections = train.findall("Trase/Trasa/ElementTrasa")
    for i, section in enumerate(sections):
        end = i == len(sections) - 1
        code, arrival, departure = section.get("CodStaOrigine"), now, int(section.get("OraP"))
        if i == 0:
            arrival = departure
        while departure < arrival:
            departure += DAY
        if i and departure - arrival != int(section.get("StationareSecunde")):
            raise ValueError(f"train {train.get('Numar')}: another wait than between its times at {code}")
        if section.get("TipOprire") not in STOPS | NO_STOPS:
            raise ValueError(f"train {train.get('Numar')}: unknown kind of stop {section.get('TipOprire')}")
        if end:
            departure = arrival
        now = int(section.get("OraS"))
        while now < departure:
            now += DAY
        if i == 0 or end or section.get("TipOprire") in STOPS:
            # Ungheni and the border point 800 m on have one code: the station is the outer one
            if found and found[-1][0] == code:
                if end:
                    found[-1][1:] = [section.get("DenStaOrigine"), arrival, departure]
            else:
                found.append([code, section.get("DenStaOrigine"), arrival, departure])
    return found


def timetable(path):
    with open(path, "rb") as src:
        data = src.read()
    if data[:2] == b"\x1f\x8b":
        with gzip.open(io.BytesIO(data)) as src:
            data = src.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("too big")
    if b"<!DOCTYPE" in data or b"<!ENTITY" in data:
        raise ValueError("has a DTD")
    found = ET.fromstring(data).find("XmlMts/Mt")
    if found is None or found.find("Trenuri/Tren") is None:
        raise ValueError("no trains")
    return found


def clock(seconds):
    return f"{seconds // 3600:02}:{seconds // 60 % 60:02}:{seconds % 60:02}"


def calendar(service, days):
    """One weekly pattern with exceptions."""
    first, last = min(days), max(days)
    every = [first + n * ONE for n in range((last - first).days + 1)]
    runs = collections.Counter(d.weekday() for d in days)
    all_days = collections.Counter(d.weekday() for d in every)
    week = [int(runs[n] * 2 > all_days[n]) for n in range(7)]
    row = [service, *week, f"{first:%Y%m%d}", f"{last:%Y%m%d}"]
    return row, [[service, f"{d:%Y%m%d}", 1 if d in days else 2] for d in every if (d in days) != bool(week[d.weekday()])]


class Train:
    def __init__(self, raw, agency, category, days, stops):
        match = re.fullmatch(r"(auto)?(\d+)[a-z]?", raw, re.I)
        self.bus, self.number = (bool(match[1]), match[2]) if match else (False, raw)
        self.raw, self.agency, self.category, self.days, self.stops = raw, agency, category, days, stops
        self.id = f"{agency}-{raw}"
        self.spare = False

    def ends(self):
        return self.agency, self.bus, self.stops[0][0], self.stops[-1][0]


def company(path, least):
    """One file's trains, those that never run, what is worth a look, and its first and last day and day
    of export."""
    table = timetable(path)
    first, last = date(table.get("MtValabilDeLa")), date(table.get("MtValabilPinaLa"))
    spare = SPARE.get(f"{last:%Y%m%d}")
    trains, idle, looks, metres, seconds = [], [], [], 0, 0
    # "72" before "72A"
    for train in sorted(table.iterfind("Trenuri/Tren"), key=lambda t: (len(t.get("Numar")), t.get("Numar"))):
        raw, agency = train.get("Numar"), train.get("Operator")
        if agency not in AGENCIES:
            raise ValueError(f"train {raw}: unknown company {agency}")
        days, stops = running_days(train, first, last), calls(train)
        metres += sum(int(s.get("Km")) for s in train.iterfind("Trase/Trasa/ElementTrasa"))
        seconds += stops[-1][2] - stops[0][3]
        if not days:
            idle.append(raw)
            continue
        trains.append(Train(raw, agency, train.get("CategorieTren"), days, stops))
        trains[-1].spare = raw in (spare or {}).get(agency, ())
    if not 15 < metres / max(seconds, 1) * 3.6 < 150:  # (41 to 75 km/h in 2026/27)
        raise ValueError(f"trains with {metres / max(seconds, 1) * 3.6:.0f} km/h")
    if not trains:
        raise ValueError("no train runs")
    for agency in sorted({t.agency for t in trains}):
        own = [t for t in trains if t.agency == agency]
        per_day = collections.Counter(d for t in own for d in t.days)
        typical = sorted(per_day[first + n * ONE] for n in range((last - first).days + 1))[(last - first).days // 2]
        name, _, *usual = AGENCIES[agency]
        for what, is_now, was in zip(("trains a day", "stops per train"), (typical, sum(len(t.stops) for t in own) / len(own)), usual):
            text = f"{is_now:.4g} {what} of {name}, usually {was}"
            if is_now * 100 < was * least:
                raise ValueError(text)
            if is_now < was * LOOK_SHARE:
                looks.append(text)
        if spare is None and any(agency in entry for entry in SPARE.values()):
            looks.append(f"{name}'s timetable until {last}: SPARE doesn't say which night trains to the airport are spare")
    return trains, idle, looks, (first, last, table.get("DataExport"))


def without_spares(trains):
    """Takes the days from spare trains on which a usual one runs (SPARE). Returns what it did, and the
    spare trains that stay on some days, as texts."""
    usual, said, stay = collections.defaultdict(list), [], []
    for train in trains:
        if not train.spare and not train.bus:
            usual[train.stops[0][0], train.stops[-1][0]].append(train)
    for train in (t for t in trains if t.spare):
        days = set()
        for other in usual[train.stops[0][0], train.stops[-1][0]]:
            if abs((train.stops[0][3] - other.stops[0][3] + DAY // 2) % DAY - DAY // 2) <= SPARE_S:
                days |= other.days
        if both := train.days & days:
            said.append(f"{train.raw} on {len(both)} days")
        train.days = train.days - days
        if train.days:
            stay.append(f"{train.raw} on {len(train.days)} days")
    return said, stay


def once(trains):
    """Takes the days from trains that are there twice. Returns what it did, as text."""
    said, numbers, ends = [], collections.defaultdict(list), collections.defaultdict(list)
    for train in trains:
        for other in numbers[train.agency, train.bus, train.number]:
            both = train.days & other.days
            # ("A" may also be a second bus, on another stretch)
            if both and len({s[0] for s in train.stops} & {s[0] for s in other.stops}) > 1:
                said.append(f"{train.raw} on {len(both)} days of {other.raw}")
                train.days = train.days - both
        numbers[train.agency, train.bus, train.number].append(train)
        ends[train.ends()].append(train)
    for group in ends.values():
        # the one with fewer days is made for these days
        group.sort(key=lambda t: len(t.days))
        for n, train in enumerate(group):
            for other in group[:n]:
                apart = (abs(train.stops[0][3] // 60 - other.stops[0][3] // 60) * 60,
                         abs(train.stops[-1][2] // 60 - other.stops[-1][2] // 60) * 60)
                if min(apart) == 0 and max(apart) <= TWICE_S and (both := train.days & other.days):
                    said.append(f"{train.raw} on {len(both)} days of {other.raw}")
                    train.days = train.days - both
    return said


def without_buses(trains):
    """Cuts the stretches of trains that a bus of the same number runs instead. Returns all trains, and
    what it did."""
    buses, parts, said, new = collections.defaultdict(list), collections.Counter(), [], []
    for train in trains:
        if train.bus:
            buses[train.agency, train.number].append(train)
    todo = [t for t in trains if not t.bus]
    for train in todo:  # which grows by the parts: another bus may run on another stretch
        for bus in buses[train.agency, train.number]:
            at = {s[0]: n for n, s in enumerate(train.stops)}
            shared = [at[s[0]] for s in bus.stops if s[0] in at]
            both = train.days & bus.days
            if not both or len(shared) < 2 or shared[0] >= shared[-1]:
                continue
            train.days = train.days - both
            said.append(f"{train.raw} from {train.stops[shared[0]][1]} to {train.stops[shared[-1]][1]} on {len(both)} days")
            for stops in (train.stops[:shared[0] + 1], train.stops[shared[-1]:]):
                if len(stops) > 1:
                    part = Train(train.raw, train.agency, train.category, both, stops)
                    parts[train.agency, train.raw] += 1
                    part.id += f"-part{parts[train.agency, train.raw]}"
                    new.append(part)
                    todo.append(part)
    return trains + new, said


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("out")
    parser.add_argument("files", nargs="+")
    parser.add_argument("--stations", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "transit-ro-stations.csv"))
    parser.add_argument("--max-missing", type=float, default=7)
    parser.add_argument("--min-usual", type=float, default=67)
    args = parser.parse_args()

    with open(args.stations, encoding="utf-8", newline="") as src:
        stations = {row["code"]: row for row in csv.DictReader(src)}

    trains, idle, looks, spans, refused = [], [], [], [], []
    for n, path in enumerate(args.files):
        try:
            found, never, look, span = company(path, args.min_usual)
        except (OSError, EOFError, ValueError, TypeError, AttributeError, IndexError, ET.ParseError) as error:
            if n == 0:
                sys.exit(f"{path}: {error}")
            refused.append(f"{os.path.basename(path)}: {getattr(error, 'strerror', None) or error}")
            continue
        trains, idle, looks = trains + found, idle + never, looks + look
        spans.append(span)
    if len({t.id for t in trains}) < len(trains):
        sys.exit("a train is in the files twice")
    spares, stay = without_spares(trains)
    if stay:
        looks.append(f"spare night trains without a usual one near them, kept: {', '.join(stay)}")
    doubled = once(trains)
    trains, cut = without_buses(trains)

    routes, trips, times, services = {}, [], [], {}
    used, missing, names, short, calls_in_all = set(), collections.Counter(), {}, [], 0
    for train in (t for t in trains if t.days):
        kept = [s for s in train.stops if stations.get(s[0], {}).get("lat")]
        calls_in_all += len(train.stops)
        for code, name, *_ in train.stops:
            if not stations.get(code, {}).get("lat"):
                names.setdefault(code, name)
                missing[code] += 1
        if len(kept) < 2:
            short.append(train.raw)
            continue
        name, kind = BUS if train.bus else CATEGORIES.get(train.category, (train.category, "106"))
        route = f"{train.agency}-{'bus' if train.bus else train.category}"
        routes[route] = [route, train.agency, "", name, kind]
        service = services.setdefault(frozenset(train.days), f"s{len(services) + 1}")
        end = train.stops[-1]
        headsign = stations[end[0]]["name"] if end[0] in stations else end[1].translate(COMMAS)
        trips.append([route, service, train.id, headsign, f"{'Auto' if train.bus else train.category} {train.number}"])
        for n, (code, _, arrival, departure) in enumerate(kept, 1):
            used.add(code)
            times.append([train.id, clock(arrival), clock(departure), code, n])
    gone = sum(missing.values())
    listed = ", ".join(f"{names[c]} ({c}) {n}" for c, n in missing.most_common())
    if gone * 100 > calls_in_all * args.max_missing:
        sys.exit(f"{gone} of {calls_in_all} stops have no position, more than {args.max_missing:g} %: {listed[:300]}")
    if not trips:
        sys.exit("no train with two stops that have a position")
    agencies = {r[1] for r in routes.values()}

    weekly, exceptions = [], []
    for days, service in services.items():
        row, more = calendar(service, days)
        weekly.append(row)
        exceptions += more
    tables = {
        "agency.txt": (["agency_id", "agency_name", "agency_url", "agency_timezone", "agency_lang"],
                       [[a, *AGENCIES[a][:2], "Europe/Bucharest", "ro"] for a in sorted(agencies)]),
        "stops.txt": (["stop_id", "stop_name", "stop_lat", "stop_lon"],
                      [[c, stations[c]["name"], stations[c]["lat"], stations[c]["lon"]] for c in sorted(used)]),
        "routes.txt": (["route_id", "agency_id", "route_short_name", "route_long_name", "route_type"],
                       [routes[r] for r in sorted(routes)]),
        "trips.txt": (["route_id", "service_id", "trip_id", "trip_headsign", "trip_short_name"], trips),
        "stop_times.txt": (["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"], times),
        "calendar.txt": (["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
                          "start_date", "end_date"], weekly),
        "calendar_dates.txt": (["service_id", "date", "exception_type"], exceptions),
        "feed_info.txt": (["feed_publisher_name", "feed_publisher_url", "feed_lang", "feed_start_date", "feed_end_date",
                           "feed_version"],
                          [[*SOURCES[0], "ro", f"{min(s[0] for s in spans):%Y%m%d}", f"{max(s[1] for s in spans):%Y%m%d}",
                            max(s[2] for s in spans)]]),
        "attributions.txt": (["organization_name", "is_producer", "attribution_url"], [[n, 1, u] for n, u in SOURCES]),
    }
    stamp = date(max(s[2] for s in spans)).timetuple()[:3] + (0, 0, 0)
    part = args.out + ".part"
    with zipfile.ZipFile(part, "w") as z:
        for name, (header, rows) in tables.items():
            text = io.StringIO()
            csv.writer(text, lineterminator="\n").writerows([header, *rows])
            info = zipfile.ZipInfo(name, stamp)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, text.getvalue())
    os.replace(part, args.out)

    print(f"{len(trips)} trains, {len(times)} stops of theirs at {len(used)} stations, {len(services)} calendars")
    for text in refused:
        print(f"LOOK: left out {text}")
    for text in looks:
        print(f"LOOK: {text}")
    if new := [c for c in missing if c not in stations]:
        print(f"LOOK: stations that aren't in {os.path.basename(args.stations)}: " + ", ".join(f"{names[c]} ({c})" for c in new))
    if unknown := sorted({t.category for t in trains} - set(CATEGORIES)):
        print(f"LOOK: kinds of trains without a name: {', '.join(unknown)}")
    for what, found in (("never run", idle), ("spare night trains left out", spares), ("twice, left out", doubled),
                        ("a bus runs instead, cut", cut), ("fewer than two stops with a position", short)):
        if found:
            print(f"{what}: {', '.join(found)}")
    if missing:
        print(f"{gone} of {calls_in_all} stops at {len(missing)} stations without a position left out: {listed}")


if __name__ == "__main__":
    main()
