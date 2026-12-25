#!/usr/bin/env python3
"""Romania's official train timetable (XML) as GTFS.

    transit-ro-gtfs.py OUT.gtfs.zip COMPANY.xml[.gz]… [--stations transit-ro-stations.csv]

S.C. Informatică Feroviară S.A. publishes one XML file per railway company on data.gov.ro, for a
whole timetable year. This writes the files given into one GTFS zip and prints what it left out.
Standard library only, and the same input gives the same bytes. What the fields mean was worked
out from the files (docs/data-sources/transit.md#romania-ro):

- A `Tren` is a train with its `ElementTrasa`, the sections between two operating points: OraP is
  the departure at the section's start, OraS the arrival at its end, in seconds of the day. They
  start again at 0 at midnight, so a time before the last one is on the next day. TipOprire says
  what happens at the section's start: C and A are stops for passengers, N is passed, T is a
  technical stop. The last section goes from the final station to itself.
- `CalendarTren` has dates and a bit field: bits 0 to 6 are Monday to Sunday, 7 "also on public
  holidays", 9 "not on public holidays". Bit 8 is always set, 14 marks the whole year.
- Trains "Auto…" are buses in place of a train. "72A" is train 72 with other times on other days;
  on a day both have, only 72 is kept.
- All times are Romanian, also at the first station across the border, where the files end.

The files have no positions. They are in transit-ro-stations.csv (code, name, lat, lon, source).
A stop without one there is left out and the train keeps its other stops and its destination.

Exit status 1, and no file, when an input isn't such a timetable or a company is unknown.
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
AGENCIES = {
    "6100826": ("CFR Călători", "https://www.cfrcalatori.ro/"),
    "227098": ("Regio Călători", "https://www.regiocalatori.ro/"),
    "228389": ("Transferoviar Călători", "https://transferoviarcalatori.ro/"),
    "236025": ("Softrans", "https://www.softrans.ro/"),
    "236037": ("Interregional Călători", "https://data.gov.ro/dataset/mers-tren-interregional-calatori"),
    "237330": ("Astra Trans Carpatic", "https://astratranscarpatic.ro/"),
    "247232": ("Ferotrafic TFI", "https://data.gov.ro/dataset/mers-tren-2024-2025-ferotrafic-tfi"),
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
        if end:
            departure = arrival
        now = int(section.get("OraS"))
        while now < departure:
            now += DAY
        if i == 0 or end or section.get("TipOprire") in ("C", "A"):
            # Ungheni and the border point 800 m on have one code: the station is the outer one
            if found and found[-1][0] == code:
                if end:
                    found[-1][1:] = [section.get("DenStaOrigine"), arrival, departure]
            else:
                found.append([code, section.get("DenStaOrigine"), arrival, departure])
    if len(found) > 1 and found[-1][2] - found[0][3] > 2 * DAY:
        raise ValueError(f"train {train.get('Numar')}: times don't add up")
    return found


def timetable(path):
    with open(path, "rb") as src:
        data = src.read()
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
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


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("out")
    parser.add_argument("files", nargs="+")
    parser.add_argument("--stations", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "transit-ro-stations.csv"))
    args = parser.parse_args()

    with open(args.stations, encoding="utf-8", newline="") as src:
        stations = {row["code"]: row for row in csv.DictReader(src)}

    routes, trips, times, services = {}, [], [], {}
    agencies, used, seen = set(), set(), collections.defaultdict(set)
    missing, idle, doubled, short = collections.Counter(), [], [], []
    names, spans, exports = {}, [], []
    for path in args.files:
        try:
            table = timetable(path)
            first, last = date(table.get("MtValabilDeLa")), date(table.get("MtValabilPinaLa"))
            spans.append((first, last))
            exports.append(table.get("DataExport"))
            # "72" before "72A"
            for train in sorted(table.iterfind("Trenuri/Tren"), key=lambda t: (len(t.get("Numar")), t.get("Numar"))):
                raw, agency, category = train.get("Numar"), train.get("Operator"), train.get("CategorieTren")
                if agency not in AGENCIES:
                    raise ValueError(f"train {raw}: unknown company {agency}")
                match = re.fullmatch(r"(auto)?(\d+)[a-z]?", raw, re.I)
                bus, number = (bool(match[1]), match[2]) if match else (False, raw)
                days = running_days(train, first, last)
                if not days:
                    idle.append(raw)
                    continue
                other = seen[agency, bus, number]
                if days & other:
                    doubled.append(raw)
                    days -= other
                    if not days:
                        continue
                other |= days
                stops = calls(train)
                kept = [s for s in stops if stations.get(s[0], {}).get("lat")]
                for code, name, *_ in stops:
                    if not stations.get(code, {}).get("lat"):
                        names.setdefault(code, name)
                        missing[code] += 1
                if len(kept) < 2:
                    short.append(raw)
                    continue
                agencies.add(agency)
                name, kind = BUS if bus else CATEGORIES.get(category, (category, "106"))
                route = f"{agency}-{'bus' if bus else category}"
                routes[route] = [route, agency, "", name, kind]
                service = services.setdefault(frozenset(days), f"s{len(services) + 1}")
                trip = f"{agency}-{raw}"
                end = stops[-1]
                headsign = stations[end[0]]["name"] if end[0] in stations else end[1].translate(COMMAS)
                trips.append([route, service, trip, headsign, f"{'Auto' if bus else category} {number}"])
                for n, (code, _, arrival, departure) in enumerate(kept, 1):
                    used.add(code)
                    times.append([trip, clock(arrival), clock(departure), code, n])
        except (OSError, EOFError, ValueError, TypeError, AttributeError, ET.ParseError) as error:
            sys.exit(f"{path}: {error}")
    if len({t[2] for t in trips}) < len(trips):
        sys.exit("a train is in the files twice")
    if not trips:
        sys.exit("no train runs")

    weekly, exceptions = [], []
    for days, service in services.items():
        row, more = calendar(service, days)
        weekly.append(row)
        exceptions += more
    tables = {
        "agency.txt": (["agency_id", "agency_name", "agency_url", "agency_timezone", "agency_lang"],
                       [[a, *AGENCIES[a], "Europe/Bucharest", "ro"] for a in sorted(agencies)]),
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
                          [[*SOURCES[0], "ro", f"{min(spans)[0]:%Y%m%d}", f"{max(s[1] for s in spans):%Y%m%d}", max(exports)]]),
        "attributions.txt": (["organization_name", "is_producer", "attribution_url"], [[n, 1, u] for n, u in SOURCES]),
    }
    stamp = date(max(exports)).timetuple()[:3] + (0, 0, 0)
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
    if idle:
        print(f"never run: {', '.join(idle)}")
    if doubled:
        print(f"on a day of the train with the same number (left out there): {', '.join(doubled)}")
    if short:
        print(f"fewer than two stops with a position: {', '.join(short)}")
    if missing:
        print(f"{sum(missing.values())} stops at {len(missing)} stations without a position left out: "
              + ", ".join(f"{names[c]} ({c}) {n}" for c, n in missing.most_common()))


if __name__ == "__main__":
    main()
