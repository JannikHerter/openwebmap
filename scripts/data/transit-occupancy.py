"""Index SBB's second-class departure forecasts for the transit service (occupancy.ts)."""

import json
import sqlite3
import sys
import zipfile
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

ZURICH = ZoneInfo("Europe/Zurich")
LEVELS = {"manySeatsAvailable", "fewSeatsAvailable", "standingRoomOnly"}


def departures(feed, day):
    for train in feed["trains"]:
        for section in train["sections"]:
            shift = section["departureDayShift"]
            if shift not in (-1, 0, 1):
                continue
            actual_day = day + timedelta(days=shift)
            local = datetime.fromisoformat(f'{actual_day}T{section["departureTime"]}')
            departure = local.replace(tzinfo=ZURICH)
            # The file gives only wall time. Skip missing or ambiguous DST hours.
            if departure.utcoffset() != departure.replace(fold=1).utcoffset():
                continue
            levels = [item["occupancyLevel"] for item in section["expectedDepartureOccupancies"]
                      if item["fareClass"] == "secondClass"]
            level = levels[0] if len(levels) == 1 and levels[0] in LEVELS else None
            yield (feed["operatorRef"], train["trainNumber"], int(departure.timestamp()),
                   section["departureStationName"], section["destinationStationName"], level)


def build(archive, output, today):
    with zipfile.ZipFile(archive) as source, sqlite3.connect(output) as db:
        db.execute("""CREATE TABLE forecasts (
            agency TEXT, train TEXT, departure INTEGER, origin TEXT, next_stop TEXT, level TEXT,
            PRIMARY KEY (agency, train, departure, origin, next_stop)
        ) WITHOUT ROWID""")
        # Cover the next morning before the daily timetable refresh. Read one operator
        # at a time (the three-month archive expands to several GB).
        for day in (today, today + timedelta(days=1)):
            for operator in ("11", "33", "65", "82", "86"):
                name = f"{day}/operator-{operator}.json"
                if name not in source.namelist() or source.getinfo(name).file_size > 80_000_000:
                    continue
                feed = json.loads(source.read(name))
                if feed["opDate"] != str(day) or feed["operatorRef"] != operator:
                    continue
                # Never pick a winner when the same departure occurs twice.
                db.executemany("""INSERT INTO forecasts VALUES (?, ?, ?, ?, ?, ?)
                                  ON CONFLICT DO UPDATE SET level = NULL""",
                               departures(feed, day))
                del feed
        count = db.execute("SELECT COUNT(level) FROM forecasts").fetchone()[0]
        if not count:
            sys.exit("no Swiss occupancy forecasts")
        print(f"    {count} Swiss second-class departure forecasts")


if __name__ == "__main__":
    build(sys.argv[1], sys.argv[2], date.fromisoformat(sys.argv[3]))
