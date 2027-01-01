#!/usr/bin/env python3
"""Unpacks a GTFS feed for the MOTIS import (scripts/data/import-transit.sh).

    transit-prepare-feed.py FEED.gtfs.zip OUT_DIR [--first-day YYYY-MM-DD --days N]
                            [--drop-agency NAME]… [--drop-line LINE@NAME]… [--only-agency NAME]…
                            [--rail-class TYPE|sncf|numbers|hzpp] [--rail-name NAME]
                            [--rail-lines LINE=TYPE[ NAME],…]
                            [--bus-class TYPE] [--bus-lines LINE=TYPE,…]
                            [--headsigns none|line] [--trip-transfers drop]
                            [--filler-transfer SECONDS] [--not-in OTHER.gtfs.zip [--not-in-m METRES]]
                            [--not-in-bus-line LINE@NAME]… [--same-trips merge|any-number]

Writes the feed's files into OUT_DIR (through OUT_DIR.part, renamed when complete) and prints
what it changed. Twelve reasons (docs/data-sources/transit.md#import-memory):

1. **A folder, not a zip.** MOTIS (nigiri) unpacks each file of a zip into its heap, the
   whole stop_times.txt at once (4.5 GB for DELFI), next to the trips it is building from
   it. From a folder it maps the files instead: page cache the kernel can drop and re-read.
2. **Only trips that run in the imported days.** With --first-day/--days, trips whose
   service has no day from first day − 7 to first day + days + 7 are left out (with their
   stop_times and frequencies rows), except the trips a stay-seated transfer names. MOTIS
   reads every trip into memory and keeps its id in tt.bin even when it never runs in the
   window (DELFI: a quarter of its trips).
   Calendars, stops and routes stay complete, and so does transfers.txt but for 4.
   With --not-in (`not_in`) neither are the trips that another file of the same publisher has
   for all their passengers: some of Renfe's regional trains are in its file of the suburban ones too.
   With --not-in-m (`not_in_m`) the other file is another publisher's, whose stops have other ids: a
   station is the same one at most that far away. Only trains are compared by default. With --not-in-bus-line
   (`not_in_bus_lines`), compare the named lines to the other file's buses and coaches instead.
3. **Long-distance trains coded as plain rail** (route_type 2): the Dutch feed has NS
   International's ICE, Eurostar, EuroCity, Nightjet and GoVolta, Luxembourg's has CFL's
   TGV. MOTIS takes route_type 2 as regional, so "local and regional transport only" kept
   them (an ICE between Köln and Düsseldorf from the Dutch copy of the train). Their
   routes.txt rows get the class (CLASS) instead, with a number behind the name too. Four kinds of feeds don't say it in a line's
   name (--rail-class, `rail_class` in transit-feeds.jsonl):
   - an operator's own file with nothing but such trains (Eurostar's lines are named "BEBMI ->
     FRPNO"): all its plain rail gets the route_type given. And the name (--rail-name, `rail_name`)
     where the file has station codes or cities for one: people would read "NLAMA -> FRPNO".
   - "sncf": SNCF's file has TGVs, Intercités, regional trains and coaches as plain rail, some of
     them on one line. Each of its stop ids names the product (`StopPoint:OCETGV INOUI-87686006`),
     so a trip gets its product's class (SNCF_CLASS). A line with trips of two classes becomes
     two lines: the second one's id has the class added. The file also has every train's number
     as its headsign ("L1 to 23376"). As long as that is so, the column is named trip_short_name,
     and MOTIS gives the last stop as the direction.
   - "hzpp": Croatian trains carry just their number. The express and intercity trains are below
     900 or in the 1000s, the local and accelerated trains in the 900s and from 2000 up.
   - "numbers": the train's number has its class ("RJX 662" in ÖBB's file, NUMBER_CLASS), and the
     line is only a code ("A3") that trains of several classes share. A long-distance train gets
     the class, on a line of its own without a short name, and MOTIS names it "RJX 662".
   Names that mean something in one country only are in the list (--rail-lines, `rail_lines`):
   "F4=102" for Norway's long-distance line F4 (elsewhere F4 may be a suburban train), and with
   another name behind it "rail=2 Irish Rail", for a file that names its lines "rail". "Ex #=102" is
   for all lines that are a class and a train's number ("Ex 44"), and also where the file has a class of
   its own for them: Slovakia's expresses are "interregional" (103) in it, regional for MOTIS.
   **Coaches coded as plain buses** (route_type 3, local transport too) likewise: an operator's file
   with nothing but coaches gets the route_type of --bus-class (`bus_class`). Single lines get
   theirs with --bus-lines (`bus_lines`): Lisbon's trams and funiculars are buses in its file. And where the
   headsigns are codes ("NCE" for Nice), --headsigns none (`headsigns`) gives that column and the
   stops' own headsigns a name MOTIS doesn't read, and it shows the last stop. In every file, a trip whose headsign is a code by
   its shape ("5802", "R462-03-R", "310_1-4_Retour": is_code) or only says "Aller" or "Retour" loses it, for the same reason. So does a train whose headsign is
   one word in capitals that no station of its line has in its name ("UZAR", a code on the RER in Paris, or "CIVIS", a kind of train near
   Madrid: train_codes). Only trains: a bus may well end in a village after which no stop is named.
   **DELFI codes the long-distance trains of small operators as regional rail** (106), all on a
   line "DRF" (DELFI_LONG_DISTANCE). They get their operator's class, or 102, and its name:
   people would read "DRF" for European Sleeper's night train.
4. **Stay-seated transfers that can't be unrolled.** nigiri joins the trips that stay-seated
   transfers (type 4) link into every possible chain. Where trips are listed twice and linked
   to both copies of the next one (overlapping calendars in the Swiss feed), the chains are
   exponentially many: the CI import with the Swiss feed took an hour at a 10 GB heap (a minute
   without it), and the Swiss feed alone stayed in "Stay Seated" for over 10 minutes (22 s and
   2 GB without type 4 rows). nigiri stops after 10,000 steps since motis-project/nigiri#433 (after MOTIS 2.11.4),
   each step a chain from a first trip, whole or begun, whose days overlap. Here the same
   chains are counted, without their days (so this may catch a few more groups than nigiri),
   and instead of cutting the walk short, the type 4 transfers of a group with more than
   SEATED_MAX_CHAINS chains, or a cycle, are all left out (Swiss feed of 2026-12-11: 12 of
   230,474 groups, 1,401 of 339,743 rows; their trips all have a block_id, which MOTIS joins
   too).
5. **Operators another feed has** (--drop-agency, `drop_agencies` in transit-feeds.jsonl): the
   trips on the routes of the agencies with that name are left out. Or only one line of an
   operator (--drop-line, `replaces_lines`): a tram across the border. Or the other way round
   (--only-agency, `only_agencies`): of a region's collection only the networks without a feed
   of their own, and only the stops of those (the others would stand next to the same stops of
   the networks' own feeds, and MOTIS links stops that are near each other).
6. **Transfers between two trips** (--trip-transfers drop, `trip_transfers` in
   transit-feeds.jsonl): "bus 401 waits for train S4" is a transfer row that names both trips,
   often with 0 minutes. MOTIS reads it as the time to change between those stops for everybody:
   0 minutes at 365 stops of Brno's file and 231 of Prague's. Rows for the change within one stop
   are left out. Those between two stops that have a time for all trips come last: MOTIS makes the
   way from the first row, and our patch (nigiri-transfers.patch) takes from the others only that
   some may change faster. The other rows stay, for the link: between two stops MOTIS takes at least
   2 minutes and the walk.
7. **White lines.** White is what GTFS means by no colour, but some publishers write it out (all
   of Zagreb's lines). An app would draw a white line on the map and a white badge on white. Those
   lines' two colour columns are emptied, and the apps take their own colours.
8. **A filler as the time to change** (--filler-transfer, `filler_transfer` in
   transit-feeds.jsonl, for DELFI 180): three quarters of DELFI's rows from a stop to itself
   say 180 s, from the change between two buses at one pole to the one across a station. MOTIS
   takes that as the least time a change needs, so a bus that leaves 2 minutes after the other
   comes in was never offered, and the trip before it, an hour earlier, was. Between poles only
   buses call at, at most BUS_CHANGE_M apart, the filler becomes BUS_CHANGE_S. Rows with another
   time, or for certain lines or trips, stay.
9. **The same trip once per set of days** (--same-trips merge, for every feed whose trips no
   realtime data names): "Monday to Thursday", "Friday" and "Boxing Day" are often three trips with
   the same calls. In Great Britain's bus files these are half of all stop times. The one that runs until
   the latest day stays, so that its id is still there after the next days' imports, and runs on
   the days of all. Only trips that are the same in all a passenger could notice
   (SAME_TRIP, and every column of the stop times), and that no other row names. A bus's or
   tram's own number isn't: DELFI's differs from one set of days to the next. Trips that one
   vehicle runs one after the other (block_id) are merged as a whole chain. A realtime feed
   names a trip by its id, so transit-feeds.py leaves the option out for a feed that has one,
   unless its messages name no trips (rt_trips).
   any-number (`same_trips` in transit-feeds.jsonl): a regional train that runs twice on a day, the same
   in all but its number, runs once on it. SNCB has 55 such trains on a weekday. The apps don't show the number, but
   the boards know a neighbour's copy of a train by it: on a day with only one of the two, that one stays.
10. **Each shape once**: of the lines on the map only those of a trip that is imported, and of
   those that are the same only the first. In some of Great Britain's files three of four are copies.
11. **Calls at stops in a wrong place** (`misplaced`), in every file: a bus in Guadeloupe calls at latitude 0, longitude 0, one in
   London at a stop near Soest in Germany. A search "rides" there and goes on from the wrong place. Only the call is
   left out, never the trip, and no position is corrected. A call goes when its stop is out of reach from the calls before and
   after it, while those fit each other: farther than MISPLACED_KM, and faster than any vehicle of that kind (`fastest`),
   even with a minute of rounding on both times. With several such stops in a trip the most calls that one vehicle can make one after
   the other are the right ones. Nothing is left out when that would be more than MISPLACED_SHARE of a trip, or calls in
   several places of the region (up to END_KM away): then its order or its times are wrong, or it's an on-demand line with
   its stops in no order, and nobody can say which calls are right. Times that run backwards are wrong too. The first and last call have only one neighbour, and
   which of the two is wrong is less sure: they only go when they are more than END_KM away and no plane is that fast. The
   first call of a trip of frequencies.txt stays, because its times count from there. Calls at latitude 0, longitude 0
   (an empty position is that for MOTIS) always go, but for this first call, and unless fewer than two others are left.
   Nothing goes when the trip would then begin or end with a call without a time: MOTIS would drop it. (Two trips of a
   block that change over at such a stop aren't one ride for MOTIS any more.) A file that would lose more than MISPLACED_FILE_SHARE of its calls
   stays as it is. The line this prints is for the publisher, in the day's report, which also says when there are many
   more than the day before (transit-feeds.py).
12. **A night bus in two service days** (`one_night`), in every file: Rome's has the bus at 1:54 as 25:54 of the day before and
   as 1:54 of the new one, so a board shows it twice. The new day's copy goes, on the days when the day before has the trip:
   that is the one Rome's realtime data doesn't name. Only a trip that is the same on the same line, in the same direction, with
   the same stops, the same times to the second and the same access (SAME_ACCESS), and none that calls anywhere before midnight.
   Two such trips of one service day stay two here, they may be two buses (9. makes one of them, with or without this), and
   against one trip of the day before only one goes. A trip that people may stay seated in for the next one (block_id) only goes
   with all others its vehicle makes on that day, and only when one vehicle makes them all on the day before too. One that
   another file names stays. So do both in a night when the clocks change. A file that would lose more than ONE_NIGHT_SHARE of any day's
   trips stays as it is. The day's report has the line this prints, as with 11.

Everything else is copied byte for byte, but without empty lines: MOTIS stops reading a file
at the first one, without a word (one that ends in CRLF it takes for a row without values).

Exit status 1 when the feed can't be read: the caller then imports the zip as it is, unless the
zip has stay-seated transfers (from the zip MOTIS would get the groups that can't be unrolled too:
the import stops instead). A feed none of whose trips would be kept (not started yet, ended, or
read differently here than by MOTIS) is unpacked whole.

The files are read as MOTIS reads them (nigiri's GTFS loader at the commit MOTIS 2.11.4
pins): a row is a line (a quote never joins lines), header names are trimmed, ids are
compared as they stand, except a frequencies row's trip id, which MOTIS trims.

MOTIS decides whether to import a folder again from its files' names, sizes and times. So
every file gets the same time: the zip's, plus a few seconds that depend on this script and
the window. Unpacking the same download again with the same script and window gives the
same times, and MOTIS skips the import. A new download, script or window changes them.
"""

import array
import collections
import csv
import datetime as dt
import errno
import io
import math
import mmap
import os
import re
import shutil
import sys
import unicodedata
import zipfile
import zlib
import zoneinfo

# route_short_name (lower case) → GTFS route_type: 101 high-speed, 102 long-distance, 105 sleeper
CLASS = {
    "ice": "101", "eurostar": "101", "tgv": "101", "thalys": "101",
    "eurocity": "102", "eurocity direct": "102", "ec": "102", "ece": "102", "govolta": "102",
    "nightjet": "105", "nj": "105", "en": "105", "euronight": "105", "european sleeper": "105",
    "nachtzug": "105",
}
# the same where the name has the train's number too ("EC 114" in Slovenia's file). "IC" and
# "IC14" are lines, of the Dutch Intercitys for one, and stay regional
NUMBERED_CLASS = {**CLASS, "ic": "102", "ics": "102"}
NUMBERED = re.compile(r"(\D+) \d+")
# the same in a file whose numbers name every train's class (--rail-class numbers): "D 733" and
# "RJ 110" are only clear there. An InterRegio (103) is regional for MOTIS, but known by its number
NUMBER_CLASS = {**NUMBERED_CLASS, "rjx": "101", "rj": "101", "fr": "101", "d": "102", "ir": "103"}
# ÖBB's code for a regional train without a line: "202-T". Its number says more
OEBB_NO_LINE = re.compile(r"\d+-[A-Z]")
# DELFI's line (route_short_name, route_type) for the long-distance trains of operators without
# lines of their own: night trains, WESTbahn, charter trains. ("DRB" are the regional ones.)
DELFI_LONG_DISTANCE = ("DRF", "106")
# SNCF's products by the name in its stop ids → GTFS route_type, "2" for the regional ones.
# "Train" is Ouigo's slower train on the old lines (Paris - Bordeaux)
SNCF_CLASS = {
    "Train TER": "2", "TramTrain": "2", "Navette": "2",
    "TGV INOUI": "101", "OUIGO": "101", "Lyria": "101", "ICE": "101",
    "INTERCITES": "102", "Train": "102", "INTERCITES de nuit": "105",
    # coaches: a region's instead of its train, and those one books like a TGV. (The shuttles
    # to the TGV stations of Meuse and Lorraine are of that kind too, but on bus lines already,
    # and stay buses: only plain rail is classed)
    "Car TER": "3", "Car à réservation": "200",
}
SNCF_STOP = re.compile(r"StopPoint:OCE(.+)-\d+")
# days kept on either side of the window: MOTIS loads from the day before the first day, and a
# trip of an earlier service day can run into the window after midnight (times past 24:00)
MARGIN_DAYS = 7
# nigiri's limit (seated.cc kMaxSeatedCombinationSteps since nigiri#433)
SEATED_MAX_CHAINS = 10_000
# The least time to change between two buses, for poles this close. The planner of the state of
# Baden-Württemberg (EFA) takes 1 min at such stops; 2 min is also the least MOTIS takes for the
# walks it adds between stops itself. BUS_CHANGE_M: a minute's walk at the 1.2 m/s of our own
# walks (apps/transit), which leaves the other minute to spare.
BUS_CHANGE_S = 120
BUS_CHANGE_M = 72
# The columns of trips.txt MOTIS reads, but for the trip's id, its days and its block: trips that
# differ in one of them stay two (9.). Of other columns (GB's vehicle_journey_code) nobody sees anything.
SAME_TRIP = ("route_id", "trip_headsign", "trip_short_name", "direction_id", "shape_id", "bikes_allowed",
             "cars_allowed", "wheelchair_accessible", "pickup_type", "trip_route_type", "ticketing_trip_id",
             "ticketing_type")
# What two trips of a night bus must have in common besides (12.): without it one of them may be the only one a
# passenger can take
SAME_ACCESS = ("bikes_allowed", "cars_allowed", "wheelchair_accessible", "pickup_type", "trip_route_type",
               "ticketing_type")
# Regional to MOTIS: route types that aren't high-speed, long-distance or night trains
REGIONAL_TRAINS = {2, 103, 104, 106, 107, 108, 109, 403, 404}
# 11.: rides of up to MISPLACED_KM are never looked at, and a trip's first and last one only from END_KM on. Many
# times are rounded to the minute, so both of a ride's may be a minute off
MISPLACED_KM = 10
END_KM = 100
ROUNDED_S = 120
PLANE_KMH = 1200
# Where more of a trip's calls are out of reach, its order or its times are wrong, or it runs on demand
MISPLACED_SHARE = 1 / 3
# Where more of a file's calls would go, and more than a few, its positions or times are wrong as a whole: nothing is
# left out. (Guadeloupe's has 4 %, the next one 0.7 %)
MISPLACED_FILE_SHARE, MISPLACED_FEW = 0.1, 100
# 12.: with more trips than this share of a day's, and more than a few, the file's days are wrong as a whole: nothing is
# left out. (Rome has 2 %)
ONE_NIGHT_SHARE, ONE_NIGHT_FEW = 0.1, 100
# A block with more trips isn't one vehicle's day, and comparing them all takes long
BLOCK_MAX_TRIPS = 5_000
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


def gtfs_date(s):
    s = s.strip()
    return dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))


def fields(line, encoding="utf-8"):
    """The fields of one line of a CSV. A row is a line: MOTIS reads every GTFS file line by
    line (utl::line_range splits at every line break, and a quote only groups text within its
    line), so a quote never joins lines here either. No file is read in another way."""
    return next(csv.reader([line.decode(encoding)]), [])


def trim(s):
    """Without the white space MOTIS skips around a header's names and a few values
    (utl::cstr::trim: blanks, tabs, line breaks)."""
    return s.strip(" \t\n")


def header(line):
    """A header line's column names, as MOTIS matches them: without a byte order mark, trimmed."""
    return [trim(h) for h in fields(line, "utf-8-sig")]


def read_rows(z, name):
    """A file of the zip row by row, as dicts by the header's names (a short row: without
    the missing ones; no empty lines). Trip and line ids without the blanks around them, see
    filter_rows."""
    with z.open(name) as raw:
        src = io.BufferedReader(raw, 1 << 20)
        head = header(src.readline())
        for line in src:
            values = fields(line)
            if not values:
                continue
            row = dict(zip(head, values))
            for k in ("trip_id", "route_id"):
                if k in row:
                    row[k] = trim(row[k])
            yield row


def is_seated(transfer_type):
    """Whether a transfer_type is 4 (stay seated), read as the number MOTIS reads ("04" too)."""
    v = trim(transfer_type or "")
    return v.isascii() and v.isdigit() and int(v) == 4


def unrollable_seated(z):
    """The trips of the stay-seated groups (trips linked by type 4 transfers) with more than
    SEATED_MAX_CHAINS chains from a first trip (to any trip of the group), or with a cycle."""
    nxt, prev = {}, {}
    for r in read_rows(z, "transfers.txt"):
        a, b = r.get("from_trip_id"), r.get("to_trip_id")
        if is_seated(r.get("transfer_type", "")) and a and b:
            nxt.setdefault(a, set()).add(b)
            prev.setdefault(b, set()).add(a)
    seen, out = set(), set()
    for start in list(nxt):
        if start in seen:
            continue
        group, stack = [], [start]
        seen.add(start)
        while stack:
            t = stack.pop()
            group.append(t)
            for u in nxt.get(t, set()) | prev.get(t, set()):
                if u not in seen:
                    seen.add(u)
                    stack.append(u)
        # chains: in topological order (first trips first), a trip's count is the sum of the
        # previous ones'
        ins = {t: len(prev.get(t, ())) for t in group}
        order = [t for t in group if not ins[t]]
        for t in order:
            for u in nxt.get(t, ()):
                ins[u] -= 1
                if not ins[u]:
                    order.append(u)
        if len(order) < len(group):  # a cycle
            out.update(group)
            continue
        # the chains from a first trip and their beginnings, as nigiri's walk counts its steps:
        # in topological order, a trip ends as many as reach it
        ways, total = {}, 0
        for t in order:
            before = prev.get(t)
            ways[t] = min(SEATED_MAX_CHAINS + 1, sum(ways[u] for u in before)) if before else 1
            total += ways[t]
        if total > SEATED_MAX_CHAINS:
            out.update(group)
    return out


def links_across_blocks(z, drop, keep=None):
    """How many stay-seated transfers from a trip of `drop` MOTIS doesn't join another way:
    it joins the trips of one block_id itself, but not a block one of whose trips is in a
    stay-seated transfer that stays (nigiri then leaves the block to those transfers). Only
    rows whose two trips are imported (`keep`, None for all) count: MOTIS ignores the others."""
    left, stays = [], []  # (from, to) of the stay-seated transfers left out, and of those kept
    for r in read_rows(z, "transfers.txt"):
        a, b = r.get("from_trip_id"), r.get("to_trip_id")
        if is_seated(r.get("transfer_type", "")) and a and b and (
            keep is None or (a in keep and b in keep)
        ):
            (left if a in drop else stays).append((a, b))
    # the blocks of these trips only (not of the feed's 3 M trips: 0.4 GB more for one log line)
    named = {t for pair in left + stays for t in pair}
    block = {r.get("trip_id"): r.get("block_id", "") for r in read_rows(z, "trips.txt")
             if r.get("trip_id") in named}
    # (a row naming a trip trips.txt doesn't have: MOTIS ignores it)
    kept = {block[t] for pair in stays if pair[0] in block and pair[1] in block for t in pair
            if block[t]}
    n = 0
    for a, b in left:
        x = block.get(a)
        n += not x or x != block.get(b) or x in kept
    return n


def filter_seated(src, dst, drop):
    """Copies transfers.txt (binary files) without the stay-seated rows from a trip of
    `drop`, byte for byte. Returns how many it left out."""
    first = src.readline()
    dst.write(first)
    head = header(first)
    if "transfer_type" not in head or "from_trip_id" not in head:
        shutil.copyfileobj(src, dst, 1 << 20)
        return 0
    ty, a = head.index("transfer_type"), head.index("from_trip_id")
    left = 0
    for line in src:
        r = fields(line)
        if len(r) > max(ty, a) and is_seated(r[ty]) and r[a] in drop:
            left += 1
            continue
        dst.write(line)
    return left


def filter_trip_transfers(src, dst):
    """Copies transfers.txt without the rows that name trips at one stop, and with those last that
    name trips but no way of their own (6. above), byte for byte. `src` is read twice. Returns how
    many it left out, and how many it put last."""
    first = src.readline()
    dst.write(first)
    head = header(first)
    cols = {name: head.index(name) for name in ("from_stop_id", "to_stop_id", "transfer_type",
                                                "from_trip_id", "to_trip_id") if name in head}

    def row(line):
        r = fields(line)
        return {name: r[i] for name, i in cols.items() if len(r) > i}

    def names_trips(r):  # (a stay-seated row is about the vehicle, not about a change)
        return bool(r.get("from_trip_id") or r.get("to_trip_id")) and not is_seated(r.get("transfer_type", ""))

    start = src.tell()
    # (MOTIS doesn't read type 3, "not possible")
    general = {(r.get("from_stop_id"), r.get("to_stop_id")) for r in map(row, src)
               if not names_trips(r) and trim(r.get("transfer_type", "")) not in ("3", "4")}
    src.seek(start)
    left, last = 0, []
    for line in src:
        r = row(line)
        stops = r.get("from_stop_id"), r.get("to_stop_id")
        if not line.endswith(b"\n"):
            line += b"\n"
        if names_trips(r) and stops[0] == stops[1]:
            left += 1
        elif names_trips(r) and stops in general:
            last.append(line)
        else:
            dst.write(line)
    dst.writelines(last)
    return left, len(last)


def service_days(z, names, lo, hi):
    """The days in [lo, hi] of each service_id (calendar minus/plus calendar_dates)."""
    days = {}  # service_id → set of days in the window
    if "calendar.txt" in names:
        for r in read_rows(z, "calendar.txt"):
            if not r:
                continue
            start, end = max(gtfs_date(r["start_date"]), lo), min(gtfs_date(r["end_date"]), hi)
            on = [r.get(w, "0").strip() == "1" for w in WEEKDAYS]
            s = days.setdefault(r["service_id"], set())
            d = start
            while d <= end:
                if on[d.weekday()]:
                    s.add(d)
                d += dt.timedelta(days=1)
    if "calendar_dates.txt" in names:
        for r in read_rows(z, "calendar_dates.txt"):
            if not r:
                continue
            d = gtfs_date(r["date"])
            if lo <= d <= hi:
                s = days.setdefault(r["service_id"], set())
                if r["exception_type"].strip() == "1":
                    s.add(d)
                else:
                    s.discard(d)
    return days


def last_days(z, names):
    """The last day of each service_id, also after the imported ones, as its file has it (YYYYMMDD)."""
    last = {}
    for name, column in (("calendar.txt", "end_date"), ("calendar_dates.txt", "date")):
        for r in read_rows(z, name) if name in names else ():
            if r and r.get("exception_type", "1").strip() == "1":
                last[r["service_id"]] = max(last.get(r["service_id"], ""), r[column].strip())
    return last


def is_rail(route_type):
    ty = trim(route_type or "")
    return ty == "2" or len(ty) == 3 and "100" <= ty <= "117"


def trains_of(z):
    """The trips on rail lines."""
    lines = {r["route_id"] for r in read_rows(z, "routes.txt") if "route_id" in r and is_rail(r.get("route_type"))}
    return {r["trip_id"] for r in read_rows(z, "trips.txt") if "trip_id" in r and r.get("route_id") in lines}


def stops_near(z, other, metres):
    """{stop of z: the ids of the other file's stops at most `metres` away}. Their times must be of one zone."""
    zones = [{trim(r.get("agency_timezone", "")) for r in read_rows(f, "agency.txt")} for f in (z, other)]
    # (Prague's, Bratislava's and Vienna's clocks have been the same since 1979)
    offsets = [{tuple(zoneinfo.ZoneInfo(name).utcoffset(dt.datetime(dt.date.today().year, m, 1)) for m in (1, 7))
                for name in names} for names in zones]
    if offsets[0] != offsets[1] or len(offsets[0]) != 1:
        raise ValueError(f"times of other zones: {zones}")

    def points(f):
        for r in read_rows(f, "stops.txt"):
            if trim(r.get("stop_lat", "")) and trim(r.get("stop_lon", "")):
                yield r["stop_id"], float(r["stop_lat"]), float(r["stop_lon"])

    size = metres / 111_200  # (a cell is that high, and at least as wide with the columns looked at below)
    cells = collections.defaultdict(list)
    for stop, lat, lon in points(other):
        cells[math.floor(lat / size), math.floor(lon / size)].append((stop, lat, lon))
    near = {}
    for stop, lat, lon in points(z):
        wide = math.cos(math.radians(lat))
        i, j, columns = math.floor(lat / size), math.floor(lon / size), math.ceil(1 / max(wide, 0.1))
        near[stop] = [o for a in range(i - 1, i + 2) for b in range(j - columns, j + columns + 1)
                      for o, y, x in cells.get((a, b), ())
                      if math.hypot(y - lat, (x - lon) * wide) * 111_200 <= metres]
    return near


def bus_copies(z, other, keep, lines, near, running, days, blocks):
    """A local bus may cover just part of a regional coach's route. Match its calls in order:
    two nearby stops at the same minute must not both match a single call, even on a loop."""
    routes = routes_left_out(z, (), (), lines)
    compare = {r["trip_id"] for r in read_rows(z, "trips.txt")
               if r.get("trip_id") in keep and r.get("route_id") in routes}
    compare -= trips_not_by_bus(z)

    def calls(feed, trips):
        result = collections.defaultdict(list)
        for r in read_rows(feed, "stop_times.txt"):
            if r.get("trip_id") in trips:
                times = tuple(trim(r[k]).zfill(8)[:5] if trim(r[k]) else "" for k in ("arrival_time", "departure_time"))
                access = tuple(trim(r.get(k, "")) or "0" for k in ("pickup_type", "drop_off_type"))
                result[r["trip_id"]].append((int(r["stop_sequence"]), r["stop_id"], times, access))
        for stops in result.values():
            stops.sort()
        return result

    local = calls(z, days)
    # Keep through rides. A block can also contain unrelated trips of the same vehicle.
    ends = {t: (cs[0][2][1], cs[0][1], cs[-1][1]) for t, cs in local.items()}
    for block in blocks.values():
        for group in chains(block, ends, days):
            if len(group) > 1:
                compare.difference_update(group)

    coaches = calls(other, running.keys() - trips_not_by_bus(other))
    at = collections.defaultdict(set)
    for t, stops in coaches.items():
        for _, stop, times, _ in stops:
            at[stop, times].add(t)

    def covers(stops, coach):
        remaining = iter(coach)
        for i, (_, stop, times, (board, leave)) in enumerate(stops):
            if not all(times):
                return False
            if not any(s in near.get(stop, ()) and times == when
                       and (i == len(stops) - 1 or board == "1" or pick == board)
                       and (i == 0 or leave == "1" or drop == leave)
                       for _, s, when, (pick, drop) in remaining):
                return False
        return True

    found = set()
    for t in compare:
        stops = local[t]
        if len(stops) < 2:
            continue
        _, first, times, _ = stops[0]
        candidates = {u for s in near.get(first, ()) for u in at.get((s, times), ())}
        if days[t] <= set().union(*(running[u] for u in candidates if covers(stops, coaches[u]))):
            found.add(t)
    return found


def trips_in(z, other, keep, lo, hi, metres=None, bus_lines=()):
    """The trips of `keep` that another file has too, for everybody who takes them:
    with every stop (by its id) at the same minute in one of its trips, on each of their days in [lo, hi],
    and boarding and leaving allowed wherever they allow it. (Renfe's regional trains often don't between
    a city's stations: the suburban file has those rides.) Where people can stay on from one trip to the
    next (block_id), that trip also needs every ride between this one and the others of its block. With
    `metres` the other file is another publisher's: only trains, and its stops at most that far away
    instead of those with the same id (for buses see bus_copies). A trip of frequencies.txt stands for many: it stays, and has none."""

    def times(r):
        return {trim(r[c]).zfill(8)[:5] for c in ("arrival_time", "departure_time") if trim(r.get(c, ""))}

    def minute(time):
        return int(time[:2]) * 60 + int(time[3:])

    def allows(r):
        return tuple(trim(r.get(c, "")) != "1" for c in ("pickup_type", "drop_off_type"))

    near = trains = None
    if bus_lines and not metres:
        raise ValueError("--not-in-bus-line needs --not-in-m")
    if metres is not None:
        near = stops_near(z, other, metres)
        if not bus_lines:
            trains, keep = trains_of(other), keep & trains_of(z)
    names = {i.filename for i in other.infolist()}
    often, their_often = ({r.get("trip_id") for r in read_rows(f, "frequencies.txt")}
                          if "frequencies.txt" in f.namelist() else set() for f in (z, other))
    keep = keep - often
    theirs, running = service_days(other, names, lo, hi), {}
    for r in read_rows(other, "trips.txt"):
        if r.get("trip_id") and r["trip_id"] not in their_often and theirs.get(r.get("service_id")) and (trains is None or r["trip_id"] in trains):
            running[r["trip_id"]] = theirs[r["service_id"]]
    ours = service_days(z, {i.filename for i in z.infolist()}, lo, hi)
    days, blocks = {}, {}
    for r in read_rows(z, "trips.txt"):
        if r.get("trip_id") and ours.get(r.get("service_id")):
            days[r["trip_id"]] = ours[r["service_id"]]
            if block := trim(r.get("block_id", "")):
                blocks.setdefault(block, []).append(r["trip_id"])
    if bus_lines:
        return bus_copies(z, other, keep, bus_lines, near, running, days, blocks)
    # (at the last stop of the one trip the other one may wait: the arrival counts as well)
    at = {}  # (stop, minute) → {trip: (boarding, leaving, its arrival and departure)}
    for r in read_rows(other, "stop_times.txt"):
        if r.get("trip_id") in running:
            for t in times(r):
                at.setdefault((r["stop_id"], t), {})[r["trip_id"]] = (*allows(r), times(r))

    def there(stop, minutes):
        """The other file's trips at this stop in one of these minutes: {trip: (boarding, leaving)}. Not boarding
        where it leaves earlier than ours, nor leaving where it arrives later: somebody would miss a connection.
        By a minute it may where it has a single time: for some 600 of Renfe's trains one file has 6:30 and
        6:31, the other only 6:31."""
        first, last = (minute(pick(minutes)) for pick in (min, max)) if minutes else (0, 0)
        found = {}
        for s in [stop] if near is None else near.get(stop, ()):
            for t in minutes:
                for u, (board, leave, its) in at.get((s, t), {}).items():
                    off = 1 if len(its) == 1 else 0
                    can = board and minute(max(its)) >= last - off, leave and minute(min(its)) <= first + off
                    # (two platforms near this one: whatever one of them allows)
                    found[u] = tuple(map(any, zip(can, found.get(u, can)))) if near is not None else found.get(u, can)
        return found

    same = {}
    for r in read_rows(z, "stop_times.txt"):
        trip = r.get("trip_id")
        if trip in keep and same.get(trip) != set():
            here = set(there(r["stop_id"], times(r)))
            same[trip] = here & same[trip] if trip in same else here
    same = {t: us for t, us in same.items() if us and t in days}
    rest = {t: [] for t in same}  # the other trips of its block on its days
    for block in blocks.values():
        for t in block:
            if t in same:
                rest[t] = [o for o in block if o != t and days[o] & days[t]]
    calls = {t: [] for t in {*same}.union(*rest.values())}
    for r in read_rows(z, "stop_times.txt"):
        if r.get("trip_id") in calls:
            calls[r["trip_id"]].append((int(r["stop_sequence"]), r["stop_id"], times(r), allows(r)))
    for stops in calls.values():
        stops.sort(key=lambda c: c[0])
    found = set()
    for trip, us in same.items():
        if often.intersection(rest[trip]):
            continue
        # nobody leaves at the first stop or boards at the last
        need = [(stop, minutes, (ours[0] and i < len(calls[trip]) - 1, ours[1] and i > 0))
                for i, (_, stop, minutes, ours) in enumerate(calls[trip])]
        for other in filter(None, map(calls.get, rest[trip])):
            # from the stops before this trip people come, to those after it they go on
            # (which one is first tells the departure at its first stop; both when that is the same minute)
            its, this = (max(c[0][2], default="") for c in (other, calls[trip]))
            if its <= this:
                need += [(stop, minutes, (can[0], False)) for _, stop, minutes, can in other[:-1]]
            if its >= this:
                need += [(stop, minutes, (False, can[1])) for _, stop, minutes, can in other[1:]]
        for stop, minutes, (board, leave) in need:
            if board or leave:
                can = there(stop, minutes)
                us = {u for u in us if u in can and can[u][0] >= board and can[u][1] >= leave}
        if days[trip] <= set().union(*(running[u] for u in us)):
            found.add(trip)
    return found


def routes_left_out(z, drop, only, lines=()):
    """The route_ids of the agencies named in `drop` and of the `lines` ("LINE@agency", or
    "LINE LONG NAME@agency" where the agency has several lines of that name), and with `only` those of
    all the other agencies."""
    named = {}
    for r in read_rows(z, "agency.txt"):
        agency, name = trim(r.get("agency_id", "")), trim(r.get("agency_name", ""))
        # (the routes don't tell which of the two they are: maybe one that must not come in)
        if only and (name in only) != (named.setdefault(agency, name) in only):
            raise ValueError(f"{name} and {named[agency]} have the same agency_id")
        named[agency] = name
    if missing := {*drop, *only} - {*named.values()}:
        print(f"    no agency is named {', '.join(sorted(missing))} any more: see its line in transit-feeds.jsonl")
    if only and not {*only} & {*named.values()}:
        raise ValueError("none of the agencies to import is in the feed")
    ids = {i for i, name in named.items() if name in drop or (only and name not in only)}
    # (with `only` also a route whose agency isn't in the file)
    left, found, kept = set(), set(), False
    for r in read_rows(z, "routes.txt"):
        agency = trim(r.get("agency_id", ""))
        short, long = trim(r.get("route_short_name", "")), trim(r.get("route_long_name", ""))
        named_here = {f"{short}@{named.get(agency)}", f"{short} {long}@{named.get(agency)}"} & {*lines}
        found |= named_here
        if agency in ids or named_here or (only and agency not in named):
            left.add(r["route_id"])
        else:
            kept = True
    if only and not kept:
        raise ValueError("the agencies to import have no route")
    if missing := {*lines} - found:
        print(f"    no line is {', '.join(sorted(missing))} any more: see transit-feeds.jsonl")
    return left


def is_bus(route_type):
    """Whether a GTFS route_type is a bus of any kind: the basic ones (3 bus, 11 trolleybus)
    and the extended ones (200s coach, 700s bus, 800s trolleybus)."""
    v = trim(route_type or "")
    return v in ("3", "11") or (len(v) == 3 and v.isascii() and v.isdigit() and v[0] in "278")


def trips_not_by_bus(z):
    """The ids of all trips by train, tram, ferry …"""
    buses = {r.get("route_id") for r in read_rows(z, "routes.txt") if is_bus(r.get("route_type"))}
    return {r["trip_id"] for r in read_rows(z, "trips.txt")
            if r.get("trip_id") and r.get("route_id") not in buses}


def cell(line, col):
    """One field of a line of a CSV, without parsing the rest of the line where that is safe."""
    cells = line.rstrip(b"\r\n").split(b",", col + 1)
    if b'"' not in line:
        return cells[col].decode("utf-8") if len(cells) > col else None
    if len(cells) > col:
        v = cells[col]
        if len(v) > 1 and v[:1] == b'"' == v[-1:]:
            v = v[1:-1]
        if b'"' not in v and not any(b'"' in c for c in cells[:col]):
            return v.decode("utf-8")
    r = fields(line)
    return r[col] if len(r) > col else None


def shorten_fillers(path, z, filler, not_bus):
    """Rewrites transfers.txt: the rows with `filler` seconds between bus poles close together
    get BUS_CHANGE_S (see 8.), the others stay byte for byte. `not_bus`: the stops something
    else than a bus calls at. Returns how many rows it changed."""
    at = {}
    for r in read_rows(z, "stops.txt"):
        if r.get("stop_id") and r["stop_id"] not in not_bus:
            try:
                at[r["stop_id"]] = (float(r["stop_lat"]), float(r["stop_lon"]))
            except (KeyError, ValueError):
                pass  # no position: its rows stay
    changed = 0
    with open(path, "rb") as src, open(path + ".part", "wb") as dst:
        first = src.readline()
        dst.write(first)
        head = header(first)
        for line in src:
            r = dict(zip(head, fields(line)))
            a, b = at.get(r.get("from_stop_id")), at.get(r.get("to_stop_id"))
            named = any(r.get(f"{end}_{what}_id") for end in ("from", "to") for what in ("route", "trip"))
            if (a and b and not named and trim(r.get("transfer_type", "")) == "2"
                    and trim(r.get("min_transfer_time", "")) == str(filler)
                    and math.hypot(a[0] - b[0], (a[1] - b[1]) * math.cos(math.radians(a[0])))
                    * 111_320 <= BUS_CHANGE_M):
                r["min_transfer_time"] = str(BUS_CHANGE_S)
                line = csv_line([r.get(h, "") for h in head], line)
                changed += 1
            dst.write(line)
    os.replace(path + ".part", path)
    return changed


def stops_of(z, trips):
    """The stop_ids the trips call at, with their stations."""
    used = {r.get("stop_id") for r in read_rows(z, "stop_times.txt") if r.get("trip_id") in trips}
    station = {r.get("stop_id"): r.get("parent_station") for r in read_rows(z, "stops.txt")}
    return used | {station.get(s) for s in used} - {None, ""}


def filter_stops(src, dst, stops):
    """Copies stops.txt or transfers.txt (binary files) without the rows that name another stop
    than these, byte for byte. Returns (rows, kept)."""
    first = src.readline()
    dst.write(first)
    head = header(first)
    cols = [head.index(c) for c in ("stop_id", "from_stop_id", "to_stop_id") if c in head]
    rows = kept = 0
    for line in src:
        rows += 1
        r = fields(line)
        if all(len(r) > c and (r[c] in stops or not r[c]) for c in cols):
            dst.write(line)
            kept += 1
    return rows, kept


def sncf_classes(z, keep=None):
    """SNCF's file (3. above): ({route_id: its route_types, the most frequent one first},
    {trip_id: the route_id of its class}, only of the trips that aren't on their line's first
    type). Lines that aren't plain rail are left as they are."""
    with z.open("routes.txt") as raw:
        head = header(raw.readline())
        rid, rt = head.index("route_id"), head.index("route_type")
        # (the rows classify_routes changes)
        rail = {r[rid] for r in map(fields, raw) if len(r) == len(head) and r[rt] == "2"}
    route = {r["trip_id"]: r["route_id"] for r in read_rows(z, "trips.txt")
             if r.get("route_id") in rail and (keep is None or r.get("trip_id") in keep)}
    types, unknown = {}, set()
    for r in read_rows(z, "stop_times.txt"):
        t = r.get("trip_id")
        if t in route and t not in types:
            product = SNCF_STOP.fullmatch(r.get("stop_id", ""))
            types[t] = SNCF_CLASS.get(product[1], "2") if product else "2"
            if not product or product[1] not in SNCF_CLASS:
                unknown.add(product[1] if product else r.get("stop_id", ""))
    if unknown:
        print(f"    SNCF products without a class (SNCF_CLASS), taken as regional: {', '.join(sorted(unknown)[:5])}")
    return lines_by_class(types, route)


def number_classes(z, keep=None, hzpp=False):
    """The same by the class in the train's number ("RJX 662", NUMBER_CLASS)."""
    rail = {r["route_id"] for r in read_rows(z, "routes.txt") if trim(r.get("route_type", "")) == "2"}
    types, route = {}, {}
    for r in read_rows(z, "trips.txt"):
        t = r.get("trip_id")
        if r.get("route_id") in rail and (keep is None or t in keep):
            name = trim(r.get("trip_short_name", "")).lower()
            if hzpp:
                types[t] = "102" if re.fullmatch(r"[1-8]?\d{2}|1\d{3}", name) else "2"
            else:
                number = NUMBERED.fullmatch(name)
                types[t] = NUMBER_CLASS.get(number[1], "2") if number else "2"
            route[t] = r["route_id"]
    return lines_by_class(types, route)


def lines_by_class(types, route):
    """{trip_id: route_type} and {trip_id: route_id} as sncf_classes returns them."""
    count = collections.defaultdict(collections.Counter)
    for t, ty in types.items():
        count[route[t]][ty] += 1
    of = {r: sorted(c, key=lambda ty: (-c[ty], ty)) for r, c in count.items()}
    return of, {t: f"{route[t]}:{ty}" for t, ty in types.items() if ty != of[route[t]][0]}


def numbers_for_headsigns(z, keep=None):
    """Whether the headsign of every trip (of `keep`) is a number, and no column has the train's
    number."""
    trips = [r for r in read_rows(z, "trips.txt") if keep is None or r.get("trip_id") in keep]
    return bool(trips) and all(
        "trip_short_name" not in r and trim(r.get("trip_headsign", "")).isdecimal() for r in trips)


def csv_line(row, like):
    """A row as a line of a CSV, with the line break of the line `like`."""
    out = io.StringIO(newline="")
    csv.writer(out, lineterminator="\r\n" if like.endswith(b"\r\n") else "\n").writerow(row)
    return out.getvalue().encode("utf-8")


# A word: three letters in a row
WORD = re.compile(r"[^\W\d_]{3}")
# A code with words in it: "310_1-4_Retour", "HLP_L6_S_FDS_ALLER_1"
WORDY_CODE = re.compile(r"\S*_\S*")
# "Outbound" and "return", what 13 French files and Paris' have for some of their lines
SENSE = re.compile(r"aller|retour", re.I)


def is_code(headsign):
    """Whether a headsign is the operator's code for the run ("5802", "R462-03-R", "L7 13h08", "Aller")
    and not a destination. One that names places stays, however odd ("7h05 NIORT - LA ROCHELLE"):
    the last stop may be just "Gare routière"."""
    return bool(SENSE.fullmatch(headsign.strip())) or bool(re.search(r"\d", headsign)) and (
        not WORD.search(headsign) or bool(WORDY_CODE.fullmatch(headsign.strip()))
    )


# One word in capitals, no digit: a code ("UZAR") or a place ("LYON"). Two letters may be a
# short form people know
CAPITALS = re.compile(r"[^\W\d_]{3,}")


def words(name):
    """The words of a name, in capitals and without accents."""
    plain = "".join(c for c in unicodedata.normalize("NFD", name) if not unicodedata.combining(c))
    return re.findall(r"[^\W\d_]+", plain.upper())


def train_codes(z, names):
    """The trips of trains whose headsign is one word in capitals that is in no name of a station
    on their line."""
    if not {"routes.txt", "trips.txt", "stops.txt", "stop_times.txt"} <= names:
        return set()
    rail = {r["route_id"] for r in read_rows(z, "routes.txt")
            if re.fullmatch(r"2|10\d", trim(r.get("route_type", ""))) and "route_id" in r}
    line_of, signs = {}, {}
    for r in read_rows(z, "trips.txt") if rail else ():
        if r.get("route_id") in rail and "trip_id" in r:
            line_of[r["trip_id"]] = r["route_id"]
            sign = r.get("trip_headsign", "").strip()
            if CAPITALS.fullmatch(sign) and sign.isupper():
                signs[r["trip_id"]] = sign
    if not signs:
        return set()
    calls = {line_of[t]: set() for t in signs}
    with z.open("stop_times.txt") as raw:
        src = io.BufferedReader(raw, 1 << 20)
        head = header(src.readline())
        trip, stop = head.index("trip_id"), head.index("stop_id")
        for line in src:
            of = line_of.get(trim(cell(line, trip) or ""))
            if of in calls:
                calls[of].add(trim(cell(line, stop) or ""))
    stops = {trim(r["stop_id"]): r for r in read_rows(z, "stops.txt") if "stop_id" in r}
    known = {}
    for line, ids in calls.items():
        ids |= {trim(stops[i].get("parent_station", "")) for i in ids if i in stops}
        known[line] = {w for i in ids if i in stops for w in words(stops[i].get("stop_name", ""))}
    return {t for t, sign in signs.items() if not known[line_of[t]].issuperset(words(sign))}


# A value of only blanks, not the first one of its line
BLANK = re.compile(rb',"?[ \t]+"?[,\r\n]')


def filter_rows(src, dst, keep_trip, route_of=None, headsigns=None, calls_of=(), stops=None, codes=None,
                trim_ids=False, line_names=None, coded=()):
    """Copies a CSV (binary files) keeping the header and the rows whose trip_id keep_trip
    accepts, byte for byte, without empty lines, except the trips that change their line (`route_of`: trip_id →
    route_id) and those with a code as their headsign, which lose it (`codes`: a list, gets
    them; `coded`: trips known to have one, see train_codes), as blanks around one and the line in front of it with an arrow ("197 -> Cm. Wolski", all of
    Warsaw's; `line_names`: route_id → name). A stop's own headsign that is only blanks goes too: MOTIS shows it instead of
    the trip's (all of Rome's metro). `headsigns`: pairs of column names to replace. Adds the stops of the trips in
    `calls_of` to `stops`, of rows left out too. `trim_ids`: writes the trip ids without the blanks
    around them, which MOTIS takes for a part of the id: Renfe pads those of trips.txt, but not the
    same ones in stop_times.txt (15 % of its trains had no stops). Line ids lose them always, as in
    classify_routes: Renfe pads those of routes.txt, and MOTIS had 78 of its 130,290 trains.
    Returns (rows, kept)."""
    first = src.readline()
    renamed = first
    for old, new in headsigns or ():
        renamed = renamed.replace(old, new)
    dst.write(renamed)
    head = header(first)
    col = head.index("trip_id")
    sign = head.index("trip_headsign") if codes is not None and "trip_headsign" in head else None
    at_stop = head.index("stop_headsign") if "stop_headsign" in head else None
    stop_col = head.index("stop_id") if calls_of else -1
    line_col = head.index("route_id") if "route_id" in head else None
    rows = kept = 0
    for line in src:
        if line in (b"\n", b"\r\n"):
            continue
        rows += 1
        r = None
        if col == 0 and not line.startswith(b'"'):  # the usual layout: no CSV parsing
            tid = line.split(b",", 1)[0].decode("utf-8")
        else:
            r = fields(line)
            tid = r[col] if len(r) > col else None
        if tid is not None and tid != trim(tid):
            tid = trim(tid)
            if trim_ids:
                r = r or fields(line)
                r[col] = tid
                line = csv_line(r, line)
        if line_col is not None:
            of = cell(line, line_col) if r is None else r[line_col] if len(r) > line_col else ""
            if of and of != trim(of):
                r = r or fields(line)
                r[line_col] = trim(of)
                line = csv_line(r, line)
        if tid in calls_of:
            stops.add(cell(line, stop_col))
        if tid is None or keep_trip(tid):
            if route_of and tid in route_of:
                r = fields(line)
                r[head.index("route_id")] = route_of[tid]
                line = csv_line(r, line)
            if at_stop is not None and BLANK.search(line):
                try:
                    if (own := cell(line, at_stop)) and not own.strip():
                        r = r or fields(line)
                        r[at_stop] = ""
                        line = csv_line(r, line)
                except UnicodeDecodeError:
                    pass  # (one row in another encoding stays, or the whole feed would fail)
            if sign is not None:
                headsign = cell(line, sign) if r is None else r[sign] if len(r) > sign else None
                # (Renfe's suburban trains have only blanks: without any, MOTIS shows the last stop)
                shown = headsign.strip() if headsign else headsign
                if shown and line_names and " -> " in shown:
                    of, _, to = shown.partition(" -> ")
                    if of == line_names.get(trim(fields(line)[line_col])):
                        shown = to.strip()
                if shown and (tid in coded or is_code(shown)):
                    codes.append(shown)
                    shown = ""
                if shown != headsign:
                    r = r or fields(line)
                    r[sign] = shown
                    line = csv_line(r, line)
            dst.write(line)
            kept += 1
    return rows, kept


def class_of(name):
    """The route_type of a plain rail line by its name, None for a regional one."""
    name = name.strip().lower()
    numbered = NUMBERED.fullmatch(name)
    return CLASS.get(name) or (NUMBERED_CLASS.get(numbered[1]) if numbered else None)


def lines_of(text, option="--rail-lines", types=r"2|1\d\d"):
    """{line: (route_type, its new name or None)} of --rail-lines. "Ex #": a class with a train's number."""
    lines = {}
    for part in map(str.strip, text.split(",")):
        line, _, to = part.partition("=")
        cls, _, name = to.partition(" ")
        if not line or not re.fullmatch(types, cls):
            raise ValueError(f"{option}: {part!r}")
        lines[line] = cls, name or None
    return lines


def classify_routes(src, dst, operators, rail_class=None, types=None, rail_name=None, bus_class=None,
                    rail_lines=None, by_number=False, bus_lines=None):
    """routes.txt (binary files) with CLASS and DELFI_LONG_DISTANCE applied; returns the changed
    short names. Only a changed row is written anew, the others are copied byte for byte.
    `operators`: agency_id → agency_name. `rail_class`: the route_type of all plain rail,
    `rail_name` its new short name, `bus_class` the route_type of all plain buses. `types`: the
    route_types of a route_id's trips (sncf_classes, number_classes), whose row comes once for each;
    `by_number`: the ones that aren't plain rail, or have no line, without a short name (MOTIS then
    shows the train's number). `rail_lines`, `bus_lines`: lines_of()."""
    first = src.readline()
    dst.write(first)
    head = header(first)
    changed = []
    if "route_short_name" not in head and not rail_class and not types and not bus_class:  # nothing to class
        shutil.copyfileobj(src, dst, 1 << 20)
        return changed
    rt, rid = head.index("route_type"), head.index("route_id")
    name = head.index("route_short_name") if "route_short_name" in head else rid
    gone = {*(bus_lines or ())}
    for line in src:
        r = fields(line)
        if len(r) > rid and r[rid] != trim(r[rid]):
            # (a file that pads its ids pads the names too)
            r = [trim(c) for c in r]
            line = csv_line(r, line)
        bus = bus_class
        if bus_lines and trim(r[name] if len(r) == len(head) else "") in bus_lines:
            bus = bus_lines[trim(r[name])][0]
            gone.discard(trim(r[name]))
        if bus and len(r) == len(head) and trim(r[rt]) == "3":
            r[rt] = bus
            changed.append(r[name].strip())
            dst.write(csv_line(r, line))
            continue
        if len(r) == len(head) and (r[name], r[rt]) == DELFI_LONG_DISTANCE:
            r[name] = operators.get(dict(zip(head, r)).get("agency_id")) or r[name]
            r[rt] = CLASS.get(r[name].lower(), "102")
            changed.append(r[name])
            dst.write(csv_line(r, line))
            continue
        of_class = rail_lines and len(r) == len(head) and re.fullmatch(r"(\D+ )\d+", trim(r[name]))
        line_of = (rail_lines or {}).get(of_class[1] + "#") if of_class and is_rail(r[rt]) else None
        if not line_of and (len(r) != len(head) or r[rt] != "2"):
            dst.write(line)
            continue
        if line_of := line_of or (rail_lines or {}).get(trim(r[name])):
            r[rt], r[name] = line_of[0], line_of[1] or r[name]
            changed.append(r[name].strip())
            dst.write(csv_line(r, line))
            continue
        route, short = r[rid], r[name]
        if by_number and name != rid and OEBB_NO_LINE.fullmatch(trim(short)):
            changed.append(short.strip())
            r[name] = short = ""
            line = csv_line(r, line)
        classes = (types or {}).get(route) or [rail_class or class_of(r[name]) or "2"]
        for i, cls in enumerate(classes):
            if cls == "2" and not i:
                # (the file's last line may have no line break, and another row can follow)
                dst.write(line if line.endswith(b"\n") or len(classes) == 1 else line + b"\n")
                continue
            r[rt], r[rid] = cls, f"{route}:{cls}" if i else route
            changed.append(r[name].strip())
            if rail_name and name != rid:
                r[name] = rail_name
            if by_number and name != rid:
                r[name] = short if cls == "2" else ""
            dst.write(csv_line(r, line))
    if gone:
        print(f"    no line is {', '.join(sorted(gone))} any more: see `bus_lines` in transit-feeds.jsonl")
    return changed


def without_white(path):
    """Empties the colours of the lines in a routes.txt whose colour is white; returns how many."""
    with open(path, "rb") as src:
        lines = src.readlines()
    head = header(lines[0]) if lines else []
    if "route_color" not in head:
        return 0
    color = head.index("route_color")
    both = [color] + ([head.index("route_text_color")] if "route_text_color" in head else [])
    white = 0
    for i, line in enumerate(lines[1:], 1):
        r = fields(line)
        if len(r) != len(head) or r[color].strip().lstrip("#").lower() != "ffffff":
            continue
        for col in both:
            r[col] = ""
        lines[i] = csv_line(r, line) if line.endswith(b"\n") else csv_line(r, line).rstrip(b"\n")
        white += 1
    if white:
        with open(path, "wb") as dst:
            dst.writelines(lines)
    return white


class Folder:
    """An unpacked feed, to be read like a zip."""

    def __init__(self, path):
        self.path = path

    def open(self, name):
        return open(os.path.join(self.path, name), "rb")


def named_trips(z, names):
    """The trips that rows of other files name: transfers, frequencies, translations …"""
    named = set()
    for name, cols in (("transfers.txt", ("from_trip_id", "to_trip_id")), ("frequencies.txt", ("trip_id",)),
                       ("attributions.txt", ("trip_id",)), ("translations.txt", ("record_id",))):
        if name in names:
            for r in read_rows(z, name):
                named.update(trim(r[c]) for c in cols if r.get(c))
    return named


def chains(trips, ends, on):
    """The trips of one block in groups that MOTIS joins, on one day or another, to one ride: people
    stay seated from a trip to a later one that starts at its last stop (nigiri's block::rule_services).
    `ends`: trip → (first departure, first stop, last stop). `on`: trip → its days."""
    trips = sorted(trips, key=lambda t: ends[t][0])
    starts, group = {}, {t: t for t in trips}

    def root(t):
        while group[t] != t:
            group[t] = group[group[t]]
            t = group[t]
        return t

    for t in trips:
        starts.setdefault(ends[t][1], []).append(t)
    for t in trips:
        for u in starts.get(ends[t][2], ()):
            if u != t and ends[u][0] >= ends[t][0] and on[u] & on[t]:
                group[root(u)] = root(t)
    out = {}
    for t in trips:
        out.setdefault(root(t), []).append(t)
    return list(out.values())


def id_and_rest(line, col):
    """A line's id (its field `col`), and all of the rest, to compare with another line's."""
    if col == 0 and not line.startswith(b'"'):
        i, _, rest = line.partition(b",")
        return i.decode("utf-8"), rest.rstrip(b"\r\n")
    r = line.rstrip(b"\r\n").split(b",") if b'"' not in line else [x.encode() for x in fields(line)]
    if len(r) <= col:
        return None, None
    i = r.pop(col).decode("utf-8")
    return i, tuple(r)


def fastest(route_type):
    """The km/h no vehicle of a route_type reaches from one stop to the next, as the crow flies: well above the real
    ones, since what a file calls a bus may be a ferry or a train."""
    v = trim(route_type or "")
    kind = int(v) if v.isascii() and v.isdigit() else 3
    if 1100 <= kind < 1200:
        return PLANE_KMH
    return 450 if kind == 2 or 100 <= kind < 200 else 200


def seconds(time):
    """A GTFS time in seconds, None for none."""
    m = re.fullmatch(r"(\d+):(\d\d)(?::(\d\d))?", trim(time))
    return int(m[1]) * 3600 + int(m[2]) * 60 + int(m[3] or 0) if m else None


def km_between(a, b):
    """Kilometres between two (latitude, longitude) in radians."""
    h = math.sin((b[0] - a[0]) / 2) ** 2 + math.cos(a[0]) * math.cos(b[0]) * math.sin((b[1] - a[1]) / 2) ** 2
    return 12_742 * math.asin(min(1, math.sqrt(h)))


def misplaced(calls, at, kmh, fixed_start=False):
    """Which calls of a trip are at a stop its vehicle can't have been at (11. above): their places in `calls`,
    [(stop, arrival, departure)] in their order. `at`: stop → position. `kmh`: how fast it may be. `fixed_start`: the
    first call stays."""
    wrong = {*out_of_reach(calls, at, kmh, fixed_start)}
    left = [c for i, c in enumerate(calls) if i not in wrong]
    # (MOTIS drops a trip whose first call has no departure or whose last one no arrival)
    return sorted(wrong) if left and left[0][2] is not None and left[-1][1] is not None else []


def out_of_reach(calls, at, kmh, fixed_start):
    """misplaced() without a look at what is left of the trip."""
    known = [(i, at[stop], arrival, departure) for i, (stop, arrival, departure) in enumerate(calls) if stop in at]
    # Nobody waits at latitude 0, longitude 0: that is a position somebody never filled in
    nowhere = [i for i, place, *_ in known if km_between(place, (0, 0)) < 1 and (i or not fixed_start)]
    known = [c for c in known if km_between(c[1], (0, 0)) >= 1]
    if len(known) < 2:
        return []
    times = [t for _, *both in calls for t in both if t is not None]
    # (times that run backwards are wrong themselves)
    if len(known) < 3 or any(a > b for a, b in zip(times, times[1:])):
        return nowhere
    # A stop without times has all the time between the timed ones around it
    left, there, time = [], [], None
    for _, _, _, departure in known:
        time = time if departure is None else departure
        left.append(time)
    time = None
    for _, _, arrival, _ in reversed(known):
        time = time if arrival is None else arrival
        there.append(time)
    there.reverse()

    def possible(i, j, far=MISPLACED_KM, fastest_kmh=kmh):
        km = km_between(known[i][1], known[j][1])
        return km <= far or left[i] is None or there[j] is None or (
            km * 3600 <= fastest_kmh * (there[j] - left[i] + ROUNDED_S))

    n = len(known)
    if all(possible(i, i + 1) for i in range(n - 1)):
        return nowhere
    # The most calls one vehicle can make one after the other: the others are the odd ones
    most, before = [1] * n, [None] * n
    for j in range(n):
        for i in range(j - 1, -1, -1):
            if most[i] >= most[j] and possible(i, j):
                most[j], before[j] = most[i] + 1, i
    i = max(range(n), key=lambda i: most[i])
    if n - most[i] > MISPLACED_SHARE * n:
        return nowhere
    kept = []
    while i is not None:
        kept.append(i)
        i = before[i]
    kept.reverse()
    found = []
    for i in sorted({*range(n)} - {*kept}):
        a = max((k for k in kept if k < i), default=None)
        b = min((k for k in kept if k > i), default=None)
        if a is not None and b is not None:
            if not possible(a, i) and not possible(i, b):
                found.append(i)
        # (only one neighbour: that far off, or it stays)
        elif not (possible(i, b, END_KM, PLANE_KMH) if a is None else possible(a, i, END_KM, PLANE_KMH)):
            if a is not None or not fixed_start:
                found.append(i)
    # Calls in several places of the region: not a position is wrong but the trip's order, and which calls are right
    # nobody can say
    region = [i for i in found if min(km_between(known[i][1], known[k][1]) for k in kept) <= END_KM]
    if any(km_between(known[region[0]][1], known[i][1]) > 1 for i in region[1:]):
        found = [i for i in found if i not in region]
    # What stays isn't only the kept ones: a call that one next to it can be reached from or gets to stays with it
    while stay := [i for i in found if any(possible(*sorted((i, k))) for k in (
            max((k for k in range(i) if k not in found), default=None),
            min((k for k in range(i + 1, n) if k not in found), default=None)) if k is not None)]:
        found = [i for i in found if i not in stay]
    return [*nowhere, *(known[i][0] for i in found)]


def leave_out_misplaced(folder):
    """Leaves the calls at stops in a wrong place out of an unpacked feed (11. above). Returns
    {stop_id: [calls left out, its km to the next stop its vehicle did get to, that stop's id, a trip_id]}, how many calls
    the feed has, and whether they were left out: not when they are too many."""
    z, names = Folder(folder), set(os.listdir(folder))
    if not {"stops.txt", "routes.txt", "trips.txt", "stop_times.txt"} <= names:
        return {}, 0, False
    at, number = {}, {}
    for r in read_rows(z, "stops.txt"):
        try:
            # (MOTIS takes an empty position for 0, 0, and of two rows for a stop the last one)
            lat, lon = float(trim(r["stop_lat"] or "") or 0), float(trim(r["stop_lon"] or "") or 0)
        except (KeyError, ValueError):
            continue  # (no position: nothing to say about it)
        if math.isfinite(lat) and math.isfinite(lon):
            # (MOTIS cuts what is out of bounds: 5151234, without its point, is the North Pole there)
            at[r["stop_id"]] = math.radians(max(-90, min(90, lat))), math.radians(max(-180, min(180, lon)))
            number.setdefault(r["stop_id"].encode(), len(number))
    places, size = list(at.values()), len(at)
    distance = {}  # (each pair of stops is measured once: 0 up to MISPLACED_KM)

    def odd(stops):
        """Whether a trip with these stops in their order is worth a closer look: it goes far twice (there and
        back, maybe with stops in between), or very far once."""
        far = 0
        for pair in zip(stops, stops[1:]):
            km = distance.get(pair)
            if km is None:
                km = km_between(places[pair[0]], places[pair[1]])
                km = distance[pair] = km if km > MISPLACED_KM else 0
            if km and (far or km > END_KM):
                return True
            far = far or km
        return False

    # Most files have a trip's rows one after the other, in their order. Those of the others are put in order first.
    # `maybe`: trip → where its rows are in the file, [(start, end)]
    maybe, seen, scattered, looks = {}, set(), set(), {}

    def worth(stops):
        stops = tuple(stops)
        if (is_odd := looks.get(stops)) is None:
            is_odd = looks[stops] = odd(stops)
        return is_odd

    path = os.path.join(folder, "stop_times.txt")
    with open(path, "rb") as raw:
        first = raw.readline()
        head = header(first)
        col, stop, seq, arr, dep = map(head.index, ("trip_id", "stop_id", "stop_sequence", "arrival_time", "departure_time"))
        last = max(col, stop, seq)

        def cells(line, last):
            return line.rstrip(b"\r\n").split(b",", last + 1) if b'"' not in line else [x.encode() for x in fields(line)]

        trip, order, stops, start, here, total = None, -1, [], 0, len(first), 0
        for line in raw:
            at_line = here
            here += len(line)
            c = cells(line, last)
            if len(c) <= last:
                continue
            total += 1
            if c[col] != trip:
                if worth(stops):
                    maybe[trip] = [(start, at_line)]
                trip, order, stops, start = c[col], -1, [], at_line
                if trip in seen:
                    scattered.add(trip)
                seen.add(trip)
            i = int(c[seq])
            if i < order:
                scattered.add(trip)
            order = i
            if (place := number.get(c[stop])) is not None:
                stops.append(place)
        if worth(stops):
            maybe[trip] = [(start, here)]
    del seen
    if scattered:
        rows, here = {}, len(first)
        with open(path, "rb") as raw:
            raw.readline()
            for line in raw:
                c = cells(line, last)
                if len(c) > last and c[col] in scattered:
                    calls, lines = rows.setdefault(c[col], (array.array("q"), array.array("q")))
                    lines.extend((here, here + len(line)))
                    if (place := number.get(c[stop])) is not None:
                        calls.append(int(c[seq]) * size + place)
                here += len(line)
        for trip, (calls, lines) in rows.items():
            maybe.pop(trip, None)
            if worth(i % size for i in sorted(calls)):
                maybe[trip] = [*zip(lines[::2], lines[1::2])]
        del rows
    del distance, looks
    if not maybe:
        return {}, total, False

    kind = {r.get("route_id"): r.get("route_type") for r in read_rows(z, "routes.txt")}
    kmh = {r["trip_id"].encode(): fastest(kind.get(r.get("route_id"))) for r in read_rows(z, "trips.txt")
           if r.get("trip_id", "").encode() in maybe}
    # (the times of these count from their first call)
    often = ({r.get("trip_id", "").encode() for r in read_rows(z, "frequencies.txt")}
             if "frequencies.txt" in names else set())
    last, gone, found = max(last, arr, dep), [], {}
    with open(path, "rb") as raw:
        for trip in maybe.keys() & kmh.keys():
            rows = []
            for start, end in maybe[trip]:
                raw.seek(start)
                while start < end:
                    line = raw.readline()
                    c = cells(line, last)
                    if len(c) > last:
                        rows.append((int(c[seq]), c[stop].decode(), seconds(c[arr].decode()), seconds(c[dep].decode()),
                                     (start, start + len(line))))
                    start += len(line)
            rows.sort(key=lambda c: c[0])
            wrong = misplaced([c[1:4] for c in rows], at, kmh[trip], trip in often)
            for i in wrong:
                stop_id = rows[i][1]
                gone.append(rows[i][4])
                near = min((k for k in range(len(rows)) if k not in wrong and rows[k][1] in at), key=lambda k: abs(k - i))
                n = found.setdefault(stop_id, [0, 0, None, None])
                n[0] += 1
                if (km := km_between(at[stop_id], at[rows[near][1]])) > n[1]:
                    n[1:] = km, rows[near][1], trip.decode()
    left_out = 0 < len(gone) <= max(MISPLACED_FEW, MISPLACED_FILE_SHARE * total)
    if left_out:
        with open(path, "rb") as src, open(path + ".new", "wb") as dst:
            for start, end in sorted(gone):
                copy(src, dst, start - src.tell())
                src.seek(end)
            shutil.copyfileobj(src, dst, 1 << 20)
        os.replace(path + ".new", path)
    return found, total, left_out


def copy(src, dst, size):
    """Copies the next `size` bytes."""
    while size and (some := src.read(min(size, 1 << 20))):
        dst.write(some)
        size -= len(some)


def plain(text):
    """A publisher's name for the report: without the characters that mean something there."""
    return re.sub(r"[^\w .,:/()'-]|::|//|www\.", " ", text or "")[:80]


def misplaced_line(wrong, total, left_out, folder):
    """What leave_out_misplaced() found, as one line for the import's log and report. """
    names = {r.get("stop_id"): plain(r.get("stop_name")) for r in read_rows(Folder(folder), "stops.txt")}
    worst = sorted(wrong.items(), key=lambda s: -s[1][1])
    return (f"    {sum(n for n, *_ in wrong.values())} of {total} calls "
            + ("left out, " if left_out else "NOT left out, too many to be single mistakes, ")
            + f"at {len(wrong)} stops in a wrong place: "
            + "; ".join(f"{names.get(stop)} ({plain(stop)}) {km:.0f} km from {names.get(near)}, trip {plain(trip)}"
                        for stop, (_, km, near, trip) in worst[:8])
            + (" …" if len(worst) > 8 else ""))


def slim_shapes(folder):
    """Leaves out of an unpacked feed the shapes no trip has, and those that are another one's copy
    (10. above). Returns (shapes, kept), None when there is nothing to leave out."""
    z = Folder(folder)
    if not {"trips.txt", "shapes.txt"} <= set(os.listdir(folder)):
        return None
    for name in ("trips.txt", "shapes.txt"):
        with z.open(name) as src:
            if "shape_id" not in header(src.readline()):
                return None
    used = {r["shape_id"] for r in read_rows(z, "trips.txt") if r.get("shape_id")}
    # (all points of a shape as a number, as in merge_days)
    points = {}
    with z.open("shapes.txt") as src:
        col = header(src.readline()).index("shape_id")
        for line in src:
            i, rest = id_and_rest(line, col)
            if i in used:
                points[i] = hash((points.get(i, 0), rest))
            elif i:
                points[i] = None
    first, other = {}, {}
    for i, h in points.items():
        if h is not None and first.setdefault(h, i) != i:
            other[i] = first[h]
    kept = set(first.values())
    if len(kept) == len(points):
        return None
    for name in ("shapes.txt", "trips.txt"):
        with z.open(name) as src, open(os.path.join(folder, name + ".new"), "wb") as dst:
            line = src.readline()
            dst.write(line)
            col = header(line).index("shape_id")
            for line in src:
                i = cell(line, col)
                if name == "shapes.txt":
                    if i in kept:
                        dst.write(line)
                    continue
                if i in other:
                    r = fields(line)
                    r[col] = other[i]
                    line = csv_line(r, line)
                dst.write(line)
    for name in ("shapes.txt", "trips.txt"):
        os.replace(os.path.join(folder, name + ".new"), os.path.join(folder, name))
    return len(points), len(kept)


def lines_without_numbers(z, names, regional=False):
    """The lines whose trips' own numbers nobody sees: the apps show one only for a train, or where the
    line has no name ("?" is none to them). 403 and 404 are suburban trains to MOTIS.
    regional: those of regional trains with a name too (--same-trips any-number)."""
    if "routes.txt" not in names:
        return set()
    lines = set()
    for r in read_rows(z, "routes.txt"):
        kind = (r.get("route_type") or "").strip()
        train = not kind.isdigit() or int(kind) in (2, 403, 404) or 100 <= int(kind) < 200
        unseen = not train or regional and kind.isdigit() and int(kind) in REGIONAL_TRAINS
        if unseen and (r.get("route_short_name") or "").strip() not in ("", "?"):
            lines.add(r.get("route_id"))
    return lines


def write_days(folder, lo, gone, service, new, block=None):
    """Writes an unpacked feed without the trips in `gone`, and with other days for those in `service` (trip → its service),
    of which `new` are new (service → a bit for each day from lo), and another block for those in `block`."""
    z, names = Folder(folder), set(os.listdir(folder))
    # (in new files first: whatever goes wrong until then, the feed is as it was)
    for name in ("trips.txt", "stop_times.txt"):
        with z.open(name) as src, open(os.path.join(folder, name + ".new"), "wb") as dst:
            first = src.readline()
            dst.write(first)
            head = header(first)
            col = head.index("trip_id")
            for line in src:
                if col == 0 and not line.startswith(b'"'):
                    tid = line.partition(b",")[0].decode("utf-8")
                else:
                    tid = cell(line, col)
                if tid in gone:
                    continue
                if name == "trips.txt" and tid in service:
                    r = fields(line)
                    r[head.index("service_id")] = service[tid]
                    if block and "block_id" in head and len(r) > head.index("block_id"):
                        r[head.index("block_id")] = block[tid]
                    line = csv_line(r, line)
                dst.write(line)
    dates = os.path.join(folder, "calendar_dates.txt")
    with open(dates + ".new", "wb") as dst:
        head, first = ["service_id", "date", "exception_type"], b""
        if "calendar_dates.txt" in names:
            with z.open("calendar_dates.txt") as src:
                first = src.readline()
                if set(head) <= set(header(first)):
                    head = header(first)
                    for line in (first, *src):
                        # (a last line without a line break)
                        dst.write(line if line.endswith(b"\n") else line + b"\n")
                else:
                    first = b""  # (an empty file)
        if not first:
            dst.write(",".join(head).encode() + b"\n")
        for k, bits in new.items():
            for i in range(bits.bit_length()):
                if bits >> i & 1:
                    row = {"service_id": k, "date": f"{lo + dt.timedelta(days=i):%Y%m%d}", "exception_type": "1"}
                    dst.write((",".join(row.get(c, "") for c in head) + "\n").encode())
    for name in ("calendar_dates.txt", "trips.txt", "stop_times.txt"):
        os.replace(os.path.join(folder, name + ".new"), os.path.join(folder, name))


def merge_days(folder, lo, hi, any_number=False):
    """Makes one trip of those that are the same on different days (9. above), in an unpacked feed.
    Its days are those in [lo, hi]. any_number: and lets a regional train run once a day. Returns how many trips it left out."""
    z, names = Folder(folder), set(os.listdir(folder))
    if not {"trips.txt", "stop_times.txt"} <= names:
        return 0
    # (a bit for each day)
    days = {k: sum(1 << (d - lo).days for d in v) for k, v in service_days(z, names, lo, hi).items()}
    named = named_trips(z, names)
    rows, on, looks, blocks, taken, until = collections.Counter(), {}, {}, {}, set(), {}
    last, unseen = last_days(z, names), lines_without_numbers(z, names)
    regional = lines_without_numbers(z, names, regional=True) - unseen if any_number else set()
    number, either = {}, unseen | regional
    for r in read_rows(z, "trips.txt"):
        trip, block = r.get("trip_id"), trim(r.get("block_id") or "")
        rows[trip] += 1
        if block:
            blocks.setdefault(block, []).append(trip)
        if trip and trip not in named and days.get(r.get("service_id")):
            on[trip] = days[r["service_id"]]
            until[trip] = last.get(r["service_id"], "")
            if r.get("route_id") in regional:
                number[trip] = r.get("trip_short_name", "")
            if r.get("route_id") in either:
                r["trip_short_name"] = ""
            looks[trip] = tuple(r.get(c, "") for c in SAME_TRIP)
    # A block with a trip that can't be compared stays as it is (MOTIS doesn't join any trip of a block
    # by its block_id when a stay-seated transfer names one of them), and so does a very big one
    for block, trips in blocks.items():
        if len(trips) > BLOCK_MAX_TRIPS or any(t not in on or rows[t] > 1 for t in trips):
            taken.update(trips)
    alike = collections.Counter(looks.values())
    in_chain = {t for trips in blocks.values() if len(trips) > 1 for t in trips} - taken
    # All calls of a trip as a number: its rows without the trip's id, one after the other (of 500,000
    # trips two different ones have the same number once in 100 million imports)
    calls = {t: 0 for t, look in looks.items() if rows[t] == 1 and t not in taken and (alike[look] > 1 or t in in_chain)}
    if not calls:
        return 0
    ends, odd = {}, set()
    stops = {r["stop_id"].encode() for r in read_rows(z, "stops.txt")} if in_chain and "stops.txt" in names else set()
    with z.open("stop_times.txt") as raw:
        head = header(raw.readline())
        col, (dep, stop, seq) = head.index("trip_id"), map(head.index, ("departure_time", "stop_id", "stop_sequence"))
        last = max(dep, stop, seq)
        for line in raw:
            tid, rest = id_and_rest(line, col)
            before = calls.get(tid)
            if before is None:
                continue
            calls[tid] = hash((before, rest))
            if tid in in_chain:
                c = line.rstrip(b"\r\n").split(b",", last + 1) if b'"' not in line else [x.encode() for x in fields(line)]
                at = int(c[seq])
                was = ends.get(tid)
                if was is None:
                    ends[tid] = [c[dep].strip().zfill(8), c[stop], c[stop], at]
                elif at > was[3]:
                    was[2:] = c[stop], at
                else:
                    odd.add(tid)  # (not in the order of its stops)
                # MOTIS leaves out a call at an unknown stop, takes the arrival for a departure that is
                # missing, and reads a time without seconds (which doesn't sort as text)
                if c[stop] not in stops or was is None and not re.fullmatch(rb"\d?\d:\d\d:\d\d", c[dep].strip()):
                    odd.add(tid)
    # what is merged as a whole: the trips on their own, and the chains whose trips all run on the same days
    single = [t for t in calls if t not in in_chain]
    whole = [[t] for t in single if calls[t]]
    for trips in blocks.values():
        if len(trips) > 1 and trips[0] in in_chain and all(calls.get(t) and t in ends and t not in odd for t in trips):
            whole += [c for c in chains(trips, ends, on) if len({on[t] for t in c}) == 1]
    order = {t: i for i, t in enumerate(on)}
    # (the first of these stays)
    whole.sort(key=lambda c: min(order[t] for t in c))
    whole.sort(key=lambda c: max(until[t] for t in c), reverse=True)
    same = {}
    for c in whole:
        c.sort(key=lambda t: (ends[t][0] if len(c) > 1 else b"", looks[t], calls[t]))
        same.setdefault(tuple((looks[t], calls[t]) for t in c), []).append(c)
    known = {}  # the days → a service that runs on them
    for k, v in days.items():
        known.setdefault(v, k)
    # The new days get a service of their own if there is none yet, and a chain a block of its own: on
    # its new days another chain of its old block may run
    gone, service, block, new = set(), {}, {}, {}
    for copies in same.values():
        numbers = {}
        for c in copies:
            numbers.setdefault(tuple(number.get(t) for t in c), []).append(c)
        there = 0  # the days it runs on under the numbers before
        for first, *more in numbers.values():
            gone.update(t for c in more for t in c)
            all_days = 0
            for c in (first, *more):
                all_days |= on[c[0]]
            all_days, there = all_days & ~there, there | all_days
            if not all_days:
                gone.update(first)
            elif all_days != on[first[0]]:
                if all_days not in known:
                    known[all_days] = f"same-trips-{len(new)}"
                    new[known[all_days]] = all_days
                name = f"same-trips-{len(service)}" if len(first) > 1 else ""
                for t in first:
                    service[t], block[t] = known[all_days], name
    if not gone and not service:
        return 0
    if new.keys() & days.keys() or {b for b in block.values() if b} & blocks.keys():
        raise ValueError("a service or a block is already called same-trips-…")
    write_days(folder, lo, gone, service, new, block)
    return len(gone)


def same_clock(z, names, lo, hi):
    """The days (a bit for each from lo) on which 25:54 is 1:54 of the next day: not those before the clocks change."""
    zones = {trim(r.get("agency_timezone") or "") for r in read_rows(z, "agency.txt")} if "agency.txt" in names else set()
    if len(zones) != 1:
        return 0
    zone = zoneinfo.ZoneInfo(zones.pop())
    # (GTFS counts a day's times from 12 hours before its noon)
    noon = [dt.datetime.combine(lo + dt.timedelta(days=i), dt.time(12), zone).utcoffset() for i in range((hi - lo).days + 2)]
    return sum(1 << i for i in range(len(noon) - 1) if noon[i] == noon[i + 1])


def calls_at(folder, hours, among, like=None):
    """The calls of the trips in `among` whose every call is at one of these hours: trip → (arrival, departure, stop, …)
    of each, in their order and with the times counted from the first of these hours' midnight. With `like` (trip → a
    set of such calls) only of the trips whose every call is in their set: Germany's would take gigabytes."""
    begins = {b"%02d" % h for h in hours} | {b"%d" % h for h in hours}
    midnight = min(hours) // 24 * 86400
    calls, among = {}, {t.encode() for t in among}
    with open(os.path.join(folder, "stop_times.txt"), "rb") as f:
        head = header(f.readline())
        trip, number, arrival, departure = map(head.index, ("trip_id", "stop_sequence", "arrival_time", "departure_time"))
        stop, others = head.index("stop_id"), [head.index(c) for c in ("pickup_type", "drop_off_type") if c in head]
        last = max(trip, number, arrival, departure, stop, *others) + 1
        for line in f:
            # (most lines are of trips that are out already: their id is enough, and Switzerland's are all quoted)
            if trip == 0:
                start, end = (1, line.find(b'",', 1)) if line[:1] == b'"' else (0, line.find(b","))
                if end >= 0 and (tid := line[start:end]) not in among and b'"' not in tid:
                    continue
            r = line.rstrip(b"\r\n").split(b",", last) if b'"' not in line else [x.encode() for x in fields(line)]
            if len(r) < last:
                r += [b""] * (last - len(r))
            tid = r[trip]
            if tid not in among:
                continue
            if r[stop] and all(r[c].strip().partition(b":")[0] in begins for c in (arrival, departure)):
                call = (seconds(r[arrival].decode()) - midnight, seconds(r[departure].decode()) - midnight,
                        r[stop], *(r[c] or b"0" for c in others))
                if like is None or call in like[tid.decode()]:
                    calls.setdefault(tid, []).append((int(r[number]), call))
                    continue
            among.discard(tid)
            calls.pop(tid, None)
    return {t.decode(): tuple(call for _, call in sorted(rows)) for t, rows in calls.items()}


def one_night(folder, lo, hi):
    """Lets a night's trip that the file has in two service days run once (12. above), in an unpacked feed. Returns
    (trips in the night with the most, that night, trips in all nights, None or the night with too many to leave any out and
    how many, their lines), or None."""
    z, names = Folder(folder), set(os.listdir(folder))
    if not {"trips.txt", "stop_times.txt"} <= names:
        return None
    days = {k: sum(1 << (d - lo).days for d in v) for k, v in service_days(z, names, lo, hi).items()}
    on, line, block, left, known, apart = {}, {}, {}, named_trips(z, names), {}, set()
    for r in read_rows(z, "trips.txt"):
        trip = r.get("trip_id")
        if trip in on:
            left.add(trip)
        # (MOTIS doesn't join a block's trips by its block_id when a stay-seated transfer names one of them)
        if trip in left:
            apart.add(trim(r.get("block_id") or ""))
        if trip and days.get(r.get("service_id")):
            way = r.get("route_id"), r.get("direction_id") or "", *(r.get(c) or "" for c in SAME_ACCESS)
            on[trip], line[trip] = days[r["service_id"]], known.setdefault(way, way)
            if r.get("block_id") and (b := trim(r["block_id"])):
                block[trip] = b
    late = calls_at(folder, range(24, 48), on.keys() - left)
    if not late:
        return None
    # (a trip with a call at another hour isn't one of them)
    hours = range(max(max(c[:2]) for calls in late.values() for c in calls) // 3600 + 1)
    lines, early = {}, {}
    for t, calls in late.items():
        lines.setdefault(line[t], set()).update(calls)
    like = {t: lines[line[t]] for t in on.keys() - left - late.keys() if line[t] in lines}
    for t, calls in calls_at(folder, hours, like.keys(), like).items():
        early.setdefault((line[t], calls), []).append(t)
    clock, away, pairs = same_clock(z, names, lo, hi), {}, {}
    # (first those of a vehicle with several, so that they can stand for another's whole run)
    several = collections.Counter(block[t] for t in late if t in block)
    for t, calls in sorted(late.items(), key=lambda c: -several[block.get(c[0])]):
        # one for one: two such trips in the night after are two buses, or one of them is
        free = (on[t] & clock) << 1
        for u in early.get((line[t], calls), ()):
            if both := free & on[u] & ~away.get(u, 0):
                free, away[u] = free & ~both, away.get(u, 0) | both
                pairs.setdefault(u, []).append((both, t))
    # People stay seated from one trip of a block to the next: all that run on that day go, or none. And they
    # only go when they are joined on the day before too: in one block that isn't apart
    chain, whole = {}, {}
    for t, b in block.items():
        chain.setdefault(b, []).append(t)
    for b in {block[t] for t in away if t in block}:
        go = -1
        for t in chain[b]:
            go &= away.get(t, 0) | ~on[t]
        for i in range(max(on[t].bit_length() for t in chain[b])):
            before = [block.get(t) for u in chain[b] for there, t in pairs.get(u, ()) if there >> i & 1]
            if len(before) > 1 and (len(set(before)) > 1 or before[0] is None or before[0] in apart):
                go &= ~(1 << i)
        whole[b] = go
    away = {t: there for t, v in away.items() if (there := v & whole[block[t]] if t in block else v)}
    if not away:
        return None
    nights = collections.Counter(i for v in away.values() for i in range(v.bit_length()) if v >> i & 1)
    too_many = {i: n for i, n in nights.items()
                if n > ONE_NIGHT_FEW and n > ONE_NIGHT_SHARE * sum(v >> i & 1 for v in on.values())}
    night, most = max(nights.items(), key=lambda n: (n[1], -n[0]))
    if not too_many:
        known, new, service = {v: k for k, v in reversed(days.items())}, {}, {}
        for t, nights_away in away.items():
            if there := on[t] & ~nights_away:
                if there not in known:
                    known[there] = f"one-night-{len(new)}"
                    new[known[there]] = there
                service[t] = known[there]
        if new.keys() & days.keys():
            raise ValueError("a service is already called one-night-…")
        write_days(folder, lo, away.keys() - service.keys(), service, new)
    over = next(((lo + dt.timedelta(days=i), n) for i, n in sorted(too_many.items())), None)
    return most, lo + dt.timedelta(days=night), sum(nights.values()), over, {line[t][0] for t in away}


def one_night_line(most, night, total, over, lines, folder):
    """What one_night() found, as one line for the import's log and report."""
    names = {r.get("route_id"): plain(r.get("route_short_name") or r.get("route_long_name"))
             for r in read_rows(Folder(folder), "routes.txt")}
    lines = sorted({names.get(i, "?") for i in lines})
    return (f"    {most} trips on {night} " + (f"NOT left out, {over[1]} on {over[0]} would be too many" if over else "left out")
            + f", {total} in all nights, that also run in the service day before: lines "
            + ", ".join(lines[:12]) + (" …" if len(lines) > 12 else ""))


def without_empty_lines(path):
    """Takes the empty lines out of a file: MOTIS stops reading at the first one (utl's line_range),
    but takes one that ends in CRLF for a row. Returns how many rows it would not have read."""
    if not os.path.getsize(path):
        return 0
    with open(path, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as text:
        if text[:1] not in b"\r\n" and text.find(b"\n\n") < 0 and text.find(b"\n\r") < 0:
            return 0
    stopped, unread = False, 0
    with open(path, "rb") as src, open(path + ".new", "wb") as dst:
        for line in src:
            if line.strip(b"\r\n"):
                dst.write(line)
                unread += stopped
            elif line == b"\n":
                stopped = True
    os.replace(path + ".new", path)
    return unread


def prepare(feed, out, first_day=None, days=None, drop_agencies=(), only_agencies=(), rail_class=None,
            rail_name=None, bus_class=None, headsign_mode=None, trip_transfers=None, drop_lines=(),
            filler=None, rail_lines=None, not_in=None, same_trips=None, not_in_m=None, bus_lines=None, not_in_bus_lines=()):
    part = out + ".part"
    shutil.rmtree(part, ignore_errors=True)
    os.makedirs(part)
    with zipfile.ZipFile(feed) as z:
        names = {i.filename for i in z.infolist() if not i.is_dir()}
        unrollable = unrollable_seated(z) if "transfers.txt" in names else set()
        # the stops that aren't only for buses, from the trips and stop times
        shorten = filler is not None and {
            "routes.txt", "trips.txt", "stops.txt", "stop_times.txt", "transfers.txt"} <= names
        not_by_bus, not_bus = trips_not_by_bus(z) if shorten else set(), set()
        keep = None
        dropped = (routes_left_out(z, drop_agencies, only_agencies, drop_lines)
                   if drop_agencies or only_agencies or drop_lines else set())
        others = {r["trip_id"] for r in read_rows(z, "trips.txt")
                  if "trip_id" in r and r.get("route_id") not in dropped} if dropped else None
        if dropped:
            of = f"other agencies than {', '.join(only_agencies)}" if only_agencies else ", ".join([*drop_agencies, *drop_lines])
            print(f"    {len(dropped)} routes of {of} left out: another feed has them")
        if first_day is not None and "trips.txt" in names:
            lo = first_day - dt.timedelta(days=MARGIN_DAYS)
            hi = first_day + dt.timedelta(days=days + MARGIN_DAYS)
            services = {k for k, v in service_days(z, names, lo, hi).items() if v}
            # (the same rows as filter_rows sees, see fields)
            trips, keep, seated = 0, set(), set()
            for r in read_rows(z, "trips.txt"):
                trips += bool(r)
                if r.get("service_id") in services and "trip_id" in r:
                    keep.add(r["trip_id"])
            if trips and not keep:
                # a feed that hasn't started or has ended, or one this script reads
                # differently than MOTIS does: either way MOTIS gets every trip of it
                print(f"    none of the {trips} trips runs in the imported days: all kept")
                keep = None
            elif "transfers.txt" in names:
                # A stay-seated transfer (type 4) joins two trips by their ids, whenever
                # they run, and a block with one such trip is no longer joined by its
                # block_id (nigiri load_timetable.cc). Without one of the two trips MOTIS
                # would join the rest of the block in another way: both stay.
                for r in read_rows(z, "transfers.txt"):
                    a, b = r.get("from_trip_id"), r.get("to_trip_id")
                    if is_seated(r.get("transfer_type", "")) and a and b and a not in unrollable:
                        seated |= {a, b}
                if seated - keep:
                    print(f"    {len(seated - keep)} trips outside the imported days kept:"
                          " stay-seated transfers name them")
                    keep |= seated
            if keep and not_in and os.path.exists(not_in):
                twice = None
                try:
                    with zipfile.ZipFile(not_in) as other:
                        twice = trips_in(z, other, keep - seated, lo, hi, not_in_m, not_in_bus_lines)
                except (zipfile.BadZipFile, zlib.error, OSError, EOFError, KeyError, ValueError, csv.Error) as e:
                    # (better twice than not at all)
                    print(f"    all trips kept, {os.path.basename(not_in)} can't be compared: {e!r}")
                if twice is not None:
                    print(f"    {len(twice)} trips left out: {os.path.basename(not_in)} has them")
                    keep -= twice
        if others is not None:
            keep = others if keep is None else keep & others
        stops = stops_of(z, keep) if only_agencies and keep is not None else None
        types, moved = None, None
        if rail_class in ("numbers", "hzpp"):
            types, moved = number_classes(z, keep, hzpp=rail_class == "hzpp")
        elif rail_class == "sncf":
            types, moved = sncf_classes(z, keep)
        numbers = rail_class == "sncf" and numbers_for_headsigns(z, keep)
        if rail_class == "sncf":
            print("    the headsigns are train numbers: trip_headsign named trip_short_name" if numbers
                  else "    not every headsign is a train number any more: trip_headsign stays")
        # (a column name MOTIS doesn't know: it then shows the last stop)
        headsigns = b"trip_short_name" if numbers or headsign_mode == "line" else b"trip_headsign_code" if headsign_mode else None
        renamed = {"trips.txt": [(b"trip_headsign", headsigns)]} if headsigns else {}
        if headsign_mode == "line":
            # GZM: the headsign is the line ("67"), the trip name a run number ("67:203").
            renamed["trips.txt"].insert(0, (b"trip_short_name", b"trip_code"))
        if headsign_mode:
            renamed["stop_times.txt"] = [(b"stop_headsign", b"stop_headsign_code")]
        for name in sorted(names):
            # (a feed's files are flat; anything in a subfolder isn't GTFS and MOTIS doesn't read it)
            if "/" in name or name.startswith("."):
                continue
            path = os.path.join(part, name)
            if name == "routes.txt":
                operators = {r.get("agency_id", ""): trim(r.get("agency_name", ""))
                             for r in read_rows(z, "agency.txt")} if "agency.txt" in names else {}
                with z.open(name) as raw, open(path, "wb") as dst:
                    changed = classify_routes(io.BufferedReader(raw, 1 << 20), dst, operators,
                                              None if types is not None else rail_class, types, rail_name,
                                              bus_class, rail_lines, rail_class == "numbers", bus_lines)
                if changed and types is not None:
                    print(f"    {len(changed)} routes classed by their trains, {len(moved)} trips"
                          " on a line of their own for it")
                elif changed:
                    lines = sorted(set(changed))
                    print(f"    {len(changed)} routes {'with another class or name' if rail_lines or bus_lines else 'classed as long-distance'}: "
                          f"{', '.join(lines[:20])}{' …' if len(lines) > 20 else ''}")
                if white := without_white(path):
                    print(f"    {white} white lines have no colour now")
            elif (keep is not None and name in ("trips.txt", "stop_times.txt", "frequencies.txt")
                  or name == "trips.txt"
                  or (not_by_bus or headsign_mode) and name == "stop_times.txt"):
                with z.open(name) as raw, open(path, "wb") as dst:
                    src = io.BufferedReader(raw, 1 << 20)
                    # SNCF's numbers are the trains' names: better as a headsign than nowhere
                    codes = [] if name == "trips.txt" and not headsigns and rail_class != "sncf" else None
                    line_names = {trim(r["route_id"]): r.get("route_short_name", "").strip()
                                  for r in read_rows(z, "routes.txt")} if codes is not None else None
                    rows, kept = filter_rows(
                        src, dst, lambda t: keep is None or t in keep,
                        moved if name == "trips.txt" else None, renamed.get(name),
                        not_by_bus if name == "stop_times.txt" else (), not_bus, codes,
                        # (both files, or the ids no longer match; of a frequencies row MOTIS trims it)
                        keep is not None and name != "frequencies.txt", line_names,
                        train_codes(z, names) if codes is not None else ())
                if keep is not None and (name != "frequencies.txt" or rows):
                    print(f"    {name}: {kept} of {rows} rows run in the imported days")
                if codes:
                    print(f"    {len(codes)} trips have a code as headsign ({', '.join(sorted(set(codes))[:5])}):"
                          " MOTIS shows their last stop")
            elif stops is not None and (name == "stops.txt" or name == "transfers.txt" and not unrollable):
                with z.open(name) as raw, open(path, "wb") as dst:
                    rows, kept = filter_stops(io.BufferedReader(raw, 1 << 20), dst, stops)
                print(f"    {name}: {kept} of {rows} rows are of stops with trips")
            elif name == "transfers.txt" and unrollable:
                with z.open(name) as raw, open(path, "wb") as dst:
                    left = filter_seated(io.BufferedReader(raw, 1 << 20), dst, unrollable)
                print(f"    {left} stay-seated transfers left out: their {len(unrollable)} trips"
                      f" chain in more than {SEATED_MAX_CHAINS:,} ways or in a circle (see 4.);"
                      f" {links_across_blocks(z, unrollable, keep)} of them are lost (the others link"
                      " trips of one block, which MOTIS joins itself)")
            else:
                with z.open(name) as src, open(path, "wb") as dst:
                    shutil.copyfileobj(src, dst, 1 << 20)
            if name == "transfers.txt" and trip_transfers == "drop":
                os.rename(path, path + ".all")
                with open(path + ".all", "rb") as src, open(path, "wb") as dst:
                    left, last = filter_trip_transfers(src, dst)
                os.remove(path + ".all")
                print(f"    {left} transfers between two trips left out: MOTIS would take them for all trips."
                      f" {last} between two stops come last")
        if shorten:
            n = shorten_fillers(os.path.join(part, "transfers.txt"), z, filler, not_bus)
            print(f"    {n} changes between buses take {BUS_CHANGE_S} s instead of the filler {filler}")
    for name in sorted(os.listdir(part)):
        if name.endswith(".txt") and (n := without_empty_lines(os.path.join(part, name))):
            print(f"    {name}: empty lines left out, MOTIS would not read the {n} rows after the first")
    # (whatever can't be read stays as it is)
    try:
        wrong, *numbers = leave_out_misplaced(part)
        if wrong:
            print(misplaced_line(wrong, *numbers, part))
    except (KeyError, ValueError, IndexError, OverflowError, csv.Error, MemoryError) as e:
        print(f"    no stop's position is checked: {e!r}")
    if keep and first_day:
        try:
            if twice := one_night(part, lo, hi):
                print(one_night_line(*twice, part))
        except (KeyError, ValueError, TypeError, IndexError, OverflowError, csv.Error, MemoryError) as e:
            print(f"    no night's trips are compared with the day before: {e!r}")
    if keep:
        # (only to make it smaller: whatever can't be read stays as it is)
        try:
            if shapes := slim_shapes(part):
                print(f"    shapes.txt: {shapes[1]} of {shapes[0]} shapes are used and no copies")
            if same_trips and first_day and (n := merge_days(part, lo, hi, same_trips == "any-number")):
                print(f"    {n} trips left out: another one is the same and runs on their days too now")
        except (KeyError, ValueError, IndexError, csv.Error, MemoryError) as e:
            print(f"    the shapes or trips that are the same stay as they are: {e!r}")
        for name in os.listdir(part):
            if name.endswith(".new"):
                os.remove(os.path.join(part, name))
    with open(__file__, "rb") as me:
        salt = zlib.crc32(me.read() + f"{first_day} {days} {drop_agencies} {only_agencies} {rail_class} {rail_name}"
                          f" {bus_class} {headsign_mode} {trip_transfers} {drop_lines} {filler} {rail_lines} {not_in and os.path.exists(not_in) and os.stat(not_in).st_mtime_ns} {same_trips} {not_in_m} {bus_lines} {not_in_bus_lines}".encode()) % 100_000
    t = os.stat(feed).st_mtime_ns + salt * 1_000_000_000
    for name in os.listdir(part):
        os.utime(os.path.join(part, name), ns=(t, t))
    shutil.rmtree(out, ignore_errors=True)
    os.rename(part, out)


def main(argv):
    args, first_day, days, drop, only, rail_class, rail_name = [], None, None, [], [], None, None
    bus_class, headsign_mode, trip_transfers, lines, filler, rail_lines, not_in = None, None, None, [], None, None, None
    same_trips = not_in_m = bus_lines = None
    not_in_bus_lines = []
    it = iter(argv)
    for a in it:
        if a == "--first-day":
            first_day = dt.date.fromisoformat(next(it))
        elif a == "--days":
            days = int(next(it))
        elif a == "--drop-agency":
            drop.append(next(it))
        elif a == "--drop-line":
            lines.append(next(it))
        elif a == "--only-agency":
            only.append(next(it))
        elif a == "--rail-class":
            rail_class = next(it)
        elif a == "--rail-name":
            rail_name = next(it)
        elif a == "--rail-lines":
            rail_lines = lines_of(next(it))
        elif a == "--bus-class":
            bus_class = next(it)
        elif a == "--bus-lines":
            # (tram, cable car, aerial lift, funicular, coach)
            bus_lines = lines_of(next(it), a, r"[0567]|200")
        elif a == "--headsigns":
            headsign_mode = next(it)
            if headsign_mode not in ("line", "none"):
                raise ValueError(f"--headsigns: {headsign_mode!r}")
        elif a == "--trip-transfers":
            trip_transfers = next(it)
        elif a == "--filler-transfer":
            filler = int(next(it))
        elif a == "--not-in":
            not_in = next(it)
        elif a == "--not-in-m":
            not_in_m = int(next(it))
        elif a == "--not-in-bus-line":
            not_in_bus_lines.append(next(it))
        elif a == "--same-trips":
            same_trips = next(it)
            if same_trips not in ("merge", "any-number"):
                raise ValueError(f"--same-trips: {same_trips!r}")
        else:
            args.append(a)
    if len(args) != 2 or (first_day is None) != (days is None):
        print(__doc__, file=sys.stderr)
        return 2
    try:
        prepare(args[0], args[1], first_day, days, drop, only, rail_class, rail_name, bus_class, headsign_mode,
                trip_transfers, lines, filler, rail_lines, not_in, same_trips, not_in_m, bus_lines, not_in_bus_lines)
    except (OSError, zipfile.BadZipFile, KeyError, ValueError, StopIteration, csv.Error) as e:
        print(f"    could not prepare {args[0]}: {e!r}", file=sys.stderr)
        shutil.rmtree(args[1] + ".part", ignore_errors=True)
        # (a full disk is not the feed's fault: import-transit.sh stops)
        return errno.ENOSPC if getattr(e, "errno", None) == errno.ENOSPC else 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
