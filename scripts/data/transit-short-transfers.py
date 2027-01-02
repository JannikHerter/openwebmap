"""Keep who can make a short change, alongside the timetable that uses its time for everyone.

    transit-short-transfers.py BUILD DATASET...

Use the prepared files that MOTIS read, including the fallback to a zip (import-transit.sh).
Only pairs where a named exception lowers an explicit minimum need checking on plans.
"""

import csv
import io
from pathlib import Path
import sqlite3
import sys
import zipfile


def rows(folder, name):
    with folder.joinpath(name).open("rb") as f:
        reader = csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig", errors="replace", newline=""))
        reader.fieldnames = [h.strip() for h in reader.fieldnames or []]
        if name == "transfers.txt" and not any(
            key in reader.fieldnames for key in ("from_trip_id", "to_trip_id", "from_route_id", "to_route_id")
        ):
            return
        yield from reader


def rules(folder, tag):
    if not folder.joinpath("transfers.txt").is_file():
        return

    # As in nigiri-transfers.patch. A shorter time at a station counts for its platforms too.
    def selector(row, side):
        for kind in ("trip", "route"):
            value = (row.get(f"{side}_{kind}_id") or "").strip()
            if value:
                return f"{kind}:{tag}_{value}"
        return ""

    named, general = {}, {}
    for row in rows(folder, "transfers.txt"):
        try:
            kind = int(row.get("transfer_type") or 0)
            seconds = int(row.get("min_transfer_time") or 0)
        except ValueError:
            continue
        pair = ((row.get("from_stop_id") or "").strip(), (row.get("to_stop_id") or "").strip())
        if kind not in (0, 1, 2) or not all(pair):
            continue
        minutes = (max(0, seconds) + 59) // 60
        who = selector(row, "from"), selector(row, "to")
        if any(who):
            times = named.setdefault(pair, {})
            times[who] = min(minutes, times.get(who, minutes))
        elif seconds > 0 or kind == 1:
            general[pair] = min(minutes, general.get(pair, minutes))
    if not named or not general:
        return

    parents = {s["stop_id"].strip(): s["parent_station"].strip() for s in rows(folder, "stops.txt")
               if s.get("parent_station") and s.get("stop_id")}
    for (a, b), ordinary in general.items():
        # We're repairing shortcuts only. A more specific row can override a
        # shorter rule, but we never require more than the ordinary minimum here.
        times = {}
        for start in (a, parents.get(a)):
            for end in (b, parents.get(b)):
                for who, minutes in named.get((start, end), {}).items():
                    times[who] = min(minutes, times.get(who, ordinary))
        if not times or min(times.values()) >= ordinary:
            continue
        times["", ""] = ordinary
        for (arriving, leaving), minutes in times.items():
            yield f"{tag}_{a}", f"{tag}_{b}", arriving, leaving, minutes


def build(root, datasets):
    path = root / "data/short-transfers.sqlite"
    path.unlink(missing_ok=True)
    with sqlite3.connect(path) as db:
        db.execute("""CREATE TABLE rules (
            origin TEXT, destination TEXT, arriving TEXT, leaving TEXT, minutes INTEGER,
            PRIMARY KEY (origin, destination, arriving, leaving)) WITHOUT ROWID""")
        for tag in datasets:
            folder = root / "feeds" / tag
            try:
                if folder.is_dir():
                    db.executemany("INSERT INTO rules VALUES (?,?,?,?,?)", rules(folder, tag))
                else:
                    with zipfile.ZipFile(root.parent / "feeds" / f"{tag}.gtfs.zip") as z:
                        db.executemany("INSERT INTO rules VALUES (?,?,?,?,?)", rules(zipfile.Path(z), tag))
            except (csv.Error, zipfile.BadZipFile, KeyError) as e:
                print(f"    {tag}: could not read transfer rules: {e}", file=sys.stderr)
        print(f"    {db.total_changes} rules for changes with short connections")


if __name__ == "__main__":
    build(Path(sys.argv[1]), sys.argv[2:])
