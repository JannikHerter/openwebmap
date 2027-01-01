#!/usr/bin/env python3
"""The public transport feeds: which ones the region has, their download, and what the import
made of them (docs/data-sources/transit.md#feeds).

    transit-feeds.py shell              the feeds and realtime feeds for transit-feeds.sh
    transit-feeds.py publishers         who to credit, as JSON (scripts/data/transit-credits.ts)
    transit-feeds.py download [ID …]    downloads what changed (download-transit.sh)
    transit-feeds.py serve              our server: downloads the feeds with `fetch` and puts them where
                                        the transit service serves them from (see serve)
    transit-feeds.py broken ID WHY      the import failed on this feed's file: puts the file of
                                        the last import back, or sets the feed aside
    transit-feeds.py imported           the import worked: the files of the one before can go
    transit-feeds.py required           exit 1 when a required feed has no file at all: the
                                        import stops, or it would leave out a country
    transit-feeds.py trial FILE DIR     a trial import's download: only the feeds that aren't in FILE (see
                                        new) or have no stored file, unless the last daily import was
                                        refused (see trial). The others' stored files are only
                                        checked again. DIR is scripts/data of the branch before
    transit-feeds.py new FILE           a pull request's import: exit 1 when a feed that isn't in FILE
                                        (the "shell" output of the branch before), or has another
                                        address there, has no file, or when any feed's file loaded
                                        but couldn't be read or unpacked, or broke the import
    transit-feeds.py transfers DIR      the import: writes the transfers.txt of the feeds marked `share_transfers`
                                        with the times to change that we use, for our server to give out
    transit-feeds.py report [DIR]       the daily report; exit 1 when somebody should look.
                                        With DIR also for the box and the apps (see report)

The list is transit-feeds.jsonl, one feed per line:
    id            the MOTIS dataset (prefix of stop and trip ids) and the file's name. a-z, 0-9, -
    country       ISO code, or "eu" for coaches and trains across borders. The import takes the
                  feeds of TIMETABLES in regions.sh, where "eu" is an entry of its own
    url           the address, or one that a resolver turns into today's (see resolve)
    licence, licence_at    its licence, and the publisher's page where it was read
    credit, credit_url     who to name (/api/transit/v1/credits, the line under every result:
                  run transit-credits.ts after a change)
    notice        required text alongside the credit, also on servers that predate its translations
    credit_times  name when the tables were written and when we obtained this copy (Legnica)
    positions     who the stops' positions are from when it isn't the publisher: [{credit, credit_url,
                  licence}], named on the credits page too
    required      a country's main file. The import doesn't run without it, and is reported as failed
                  once its last confirmed copy is older than max_age_days. Of a trip that is in two
                  files its copy stays, unless the other one allows more
    max_age_days  (7). Without `required`: the import runs without the feed, but the report asks for a
                  look (see watched, which finds the big feeds by itself)
    drop_agencies operators left out of the import: another feed has them
    replaces      {feed id: operators}: left out of that feed while this one is used, because
                  this file has their trips too. Once this one is missing, hasn't begun,
                  ends within REPLACES_DAYS or loses most of its trips within days, the
                  other feed's are back
    replaces_lines {feed id: ["LINE@operator"]}: the same for one line of an operator. If it has
                  several with that number: "LINE LONG NAME@operator"
    only_agencies the only operators imported: a region's collection for the networks without a
                  feed of their own. A network it names otherwise one day is missing then
    rail_class    what its plain rail (route_type 2, regional for MOTIS) is instead: a GTFS
                  route_type for all of it ("101": high-speed), "sncf": by the product in
                  SNCF's stop ids, "hzpp": by Croatia's number ranges, or "numbers": by "RJX 662"
                  (transit-prepare-feed.py, 3.)
    rail_lines    the class of single lines, and a better name for one: "F4=102,rail=2 Irish Rail", or of
                  all that are a class and a train's number: "Ex #=102"
    rail_name     the line name of the trains rail_class classes, where the file has none that
                  people know
    bus_class     the same for its plain buses (route_type 3): "200" for coaches, which are
                  otherwise local transport
    bus_lines     the class of single lines that are plain buses in the file: "28E=0" (a tram), "53E=7"
                  (a funicular)
    headsigns     "none": they are codes, MOTIS shows the last stop instead. "line": they are the line numbers
    trip_transfers "drop": its transfers between two trips would change the time to change for
                  everybody (transit-prepare-feed.py, 6.)
    share_transfers    true: its publisher's portal asks for changed times to change again. The import writes them
                  (see share_transfers; docs/data-sources/transit-timetable.md#the-times-to-change-we-use-as-files)
    filler_transfer    the seconds it gives as the time to change whatever the stop; shorter between
                  bus poles next to each other (transit-prepare-feed.py, 8.)
    not_in        another feed of the same publisher, with the same stop ids: trips that are whole in
                  that one, for all their passengers, are left out here, while it's good enough to
                  replace them (see replaces)
    not_in_m      with not_in, when that feed is another publisher's, whose stops have other ids: a
                  station is the same one at most this many metres away. Only trains are compared by default
    not_in_bus_lines  with not_in_m, compare these local bus lines ("LINE@operator") with the other
                  file's buses and coaches instead
    same_trips    "any-number": it has regional trains twice on a day, under two numbers. Those that are the
                  same in all else run once (transit-prepare-feed.py, 9.). Not with realtime data, see rt_trips
    rt            its realtime feeds, fetched by apps/transit/src/realtime.ts
    rt_adapter    needs the relay (check against calls in the import, convert notices or add a header).
                  "renumbered": its trip ids are another export's, find the trips by number or time
    rt_credit     publisher of the realtime data where different from the timetable
    rt_licence, rt_licence_at    their licence, which can be another one than the timetable's,
                  and its page if that isn't licence_at. Without it they aren't used
    fetch         "server": the publisher's server doesn't answer GitHub's runners, which import the
                  timetables, but it answers ours. That one loads the file once a day and passes it
                  on (see serve). Only for a licence in PASSED_ON
    rt_trips      false: its realtime feeds never name a trip, only lines and stops (notices). Then
                  its trips can be merged (transit-prepare-feed.py, 9.). Every download looks whether
                  that is still so. Once a message names a trip, they aren't merged any more, and the
                  report asks somebody to look until this field is gone (also after UNREAD_DAYS on
                  which no message could be read). Take it out when a feed with
                  delays comes in: that finds a trip by its id
    off           why it isn't used (the licence, an overlap …)
    waits_for     the open question it waits for (QUESTIONS below): not used until that has a yes
                  A feed with neither is used

transit-hosts.json has what one server allows, where that differs from the defaults: `downloads`
at once (2), `retries` of a failed one (3) and `rt_gap_s`, the seconds between two realtime requests
(without it a minute shared among the server's feeds, see apps/transit/src/realtime.ts).

Environment:
    TRANSIT_COUNTRIES         countries instead of TIMETABLES in regions.sh ("de nl")
    TRANSIT_ONLY_FEEDS        exactly these feeds, also ones that are off (for trials)
    TRANSIT_FEEDS_FILE        another list
    TRANSIT_SERVED_FROM       where the feeds with `fetch` are asked for first, before the publisher
                              (the import's workflow: our server's /api/transit/v1/timetables)
    TRANSIT_CONNECT_SECONDS   how long a server may take for a connection (30)
    TRANSIT_DOWNLOAD_MINUTES  the whole download's time (60); what isn't done by then keeps its
                              older file
    TRANSIT_ASK_AGAIN         a trial asks also those who gave the last daily import no file
    FORCE=1                   downloads everything again and takes files that look too small

data/transit/feeds holds one zip per feed and state.json: where each file came from, when the
publisher last confirmed it, its trips per day, and what went wrong.
"""

import collections
import concurrent.futures
import csv
import datetime as dt
import hashlib
import io
import json
import math
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.parse
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
FEEDS = os.path.join(ROOT, "data/transit/feeds")
STATE = os.path.join(FEEDS, "state.json")
UA = "OpenWebMap-data-scripts"
ID = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")

# The licences a feed may have, as the credits name them, with their text. A feed under another
# one stays off until someone has read it (scripts/data/test/transit-feeds.test.ts).
LICENCES = {
    "CC-BY-4.0": ("CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/"),
    "CC-BY-1.0": ("CC BY 1.0", "https://creativecommons.org/licenses/by/1.0/"),
    "CC-BY-3.0": ("CC BY 3.0", "https://creativecommons.org/licenses/by/3.0/"),
    "CC-BY-3.0-IT": ("CC BY 3.0 IT", "https://creativecommons.org/licenses/by/3.0/it/"),
    "CC-BY-SA-3.0": ("CC BY-SA 3.0", "https://creativecommons.org/licenses/by-sa/3.0/"),
    "CC-BY-SA-4.0": ("CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/"),
    "CC0-1.0": ("CC0", "https://creativecommons.org/publicdomain/zero/1.0/"),
    "etalab-2.0": ("Licence Ouverte 2.0", "https://www.etalab.gouv.fr/licence-ouverte-open-licence/"),
    "OGL-UK-3.0": ("OGL 3.0", "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/"),
    "OGL-ROU-1.0": ("OGL-ROU-1.0", "https://data.gov.ro/base/images/logoinst/OGL-ROU-1.0.pdf"),
    "NLOD-2.0": ("NLOD 2.0", "https://data.norge.no/nlod/en/2.0"),
    "IODL-2.0": ("IODL 2.0", "https://www.dati.gov.it/content/italian-open-data-license-v20"),
    "HR-OD-1.0": ("Otvorena dozvola", "https://data.gov.hr/otvorena-dozvola"),
    "RS-SODL": ("SODL", "https://data.gov.rs/sr/terms/"),
    "Straeto-open-data": ("Strætó open data", "https://www.straeto.is/en/open-data"),
    "CRTM-open-data": ("CRTM open data", "https://www.crtm.es/licencia-de-uso"),
    "Koleje-Malopolskie-open-data": ("Koleje Małopolskie open data", "https://bip.malopolska.pl/malopolskiekoleje,p,YWN0aXZlOjI5MzQxNjc.html"),
    "MZK-Pabianice-open-data": ("MZK-Pabianice open data", "https://komunikacjapabianice.pl/dokumenty/otwarte-dane-rozkladowe-gtfs/"),
    "ZIM-Slupsk-open-data": ("ZIM Słupsk open data", "https://zimslupsk.pl/otwarte-dane.html"),
    "MZK-Zielona-Gora-open-data": ("MZK Zielona Góra open data", "https://www.mzk.zgora.pl/dla-deweloperow"),
    "AMB-open-data": ("AMB open data", "https://www.amb.cat/s/web/area-metropolitana/dades-obertes/condicions-d-us.html"),
    "Catalunya-open-data": ("Llicència oberta d'ús d'informació - Catalunya", "https://web.gencat.cat/ca/generalitat/dades-indicadors/dades-obertes/llicencies"),
    "POLREGIO-open-data": ("POLREGIO open data", "https://polregio.pl/pl/bip/rozklad-jazdy/"),
    # the city's transport authority allows every use, changes and showing it to others included
    "ZTM-Warszawa-open-data": ("ZTM open data", "https://www.ztm.waw.pl/pliki-do-pobrania/dane-rozkladowe/"),
    # "an open licence, for commercial use too, if the source is named", without a name of its own
    "Lodz-open-data": ("open data", "https://otwarte.miasto.lodz.pl/"),
    # the same, and the day of the file and that we processed it: both on the credits page
    "ZTM-Poznan-open-data": ("open data", "https://www.ztm.poznan.pl/otwarte-dane/dla-deweloperow/"),
    "opentransportdata.swiss": ("open data", "https://opentransportdata.swiss/en/terms-of-use/"),
    # the French transport authorities' own (Paris), share-alike too, and it says itself what that covers
    # (docs/data-sources/transit-timetable.md#what-the-licence-mobilités-asks)
    "Licence-Mobilites-2021": ("Licence Mobilités", "https://cloud.fabmob.io/s/CJCEzKosfqqNBEx"),
    # share-alike: only France's access point limits that to what our import does
    # (docs/data-sources/transit-timetable.md)
    "ODbL-1.0": ("ODbL 1.0", "https://opendatacommons.org/licenses/odbl/1-0/"),
}

# The licences under which our server may pass a publisher's file on (`fetch`), and how: "whole", as it
# came, or "prepared", only after transit-prepare-feed.py. One goes in here once someone has read in
# it that others may be given the file (docs/data-sources/transit.md#feeds). "prepared" runs without the
# feed's own options (rail_class …), which the import then gets too late: not for a feed that has some.
PASSED_ON = {
    # "umnožavanje (reproduciranje), distribuiranje, stavljanje na raspolaganje trećima te izmjene uz
    # obavezno navođenje izvora informacije" (Narodne novine 67/2017, article 4)
    "HR-OD-1.0": "whole",
    # "Copiați, publicați, distribuiți informația", "Să adaptați informația", with the source named and nothing
    # misrepresented (its summary, B and C)
    "OGL-ROU-1.0": "whole",
    # to "reproduce and Share the Licensed Material, in whole or in part" and "Adapted Material", with the
    # source, the licence and what was changed (sections 2a1 and 3a1)
    "CC-BY-4.0": "whole",
    # "udostępnianie przetworzonych danych innym podmiotom": processed data, so not the file itself
    "ZTM-Warszawa-open-data": "prepared",
}

# Questions that feeds wait for (`waits_for`): True once the answer is yes, and all of them are used.
QUESTIONS = {
    # Asked at France's access point, transport.data.gouv.fr: MOTIS computes all transfer times anew,
    # also those a file gives itself. Is that the "ajustement des temps de correspondance" which
    # its conditions for the ODbL want published again? For the ODbL files with a transfers.txt of
    # their own (docs/data-sources/transit-timetable.md#files-with-times-to-change-of-their-own)
    "transfer-times": True,
}

# a zip must at least have these
TABLES = {"stops.txt", "routes.txt", "trips.txt", "stop_times.txt"}
# days of trips kept per file, from the day it was checked
HORIZON = 120
# the days on which a new file is compared with the one before
COMPARE_DAYS = 14
# a new file with less than a tenth of the older one's trips on this many of them has lost those days: on
# 1 January 2027 two files of a city had no working days any more, and as many trips as before on Sundays
LOST_DAYS = 3
# and it waits for a better one at most this long: perhaps the publisher means it (school holidays)
LOST_WAIT_DAYS = 7
# a file that broke the import is tried again after this long (MOTIS may have been updated)
RETRY_BROKEN_DAYS = 7
# another feed's trips are left out only while the file with the same ones goes on for this long
REPLACES_DAYS = 14
# The report asks for a look when realtime we have to look into couldn't be read for this many days
UNREAD_DAYS = 3
# The report names files that end within this many days
ENDS_SOON_DAYS = 7
# and those that go on but have no trips at all for this long. Shorter ones are holidays and weekends:
# ten files had none from 30 December 2026 to 3 January 2027
EMPTY_DAYS = 7
# and asks for a look at a watched one this many days before (nearly) nothing departs any more: time to
# find out why there is no new file. Many publishers renew theirs late, so not earlier.
ENDS_NOW_DAYS = 3
# A feed with this many trips on its busiest day is a whole city's or region's, and watched
WATCHED_TRIPS = 3000


class Bad(Exception):
    """Why a feed has no new file today."""


class Refused(Bad):
    """The server gave a file, but it can't be used."""


class Lost(Refused):
    """A new file without the trips of several days: the older one is used for LOST_WAIT_DAYS at most."""


class Waits(Bad):
    """A new file that starts only later (its check's result): the older one is used until then."""

    def __init__(self, stats, why):
        super().__init__(why)
        self.stats = stats


class NoTime(Bad):
    """The whole download's time is over (says nothing about the server)."""


class Away(Bad):
    """The server gave no file (not: the file was no good)."""


def today():
    return dt.date.fromisoformat(os.environ["OWM_TODAY"]) if os.environ.get("OWM_TODAY") else dt.datetime.now(dt.timezone.utc).date()


# --- the list -----------------------------------------------------------------------------


def region_countries():
    if os.environ.get("TRANSIT_COUNTRIES"):
        return os.environ["TRANSIT_COUNTRIES"].split()
    # (its own shell: regions.sh sets much more than the countries)
    return subprocess.run(
        ["bash", "-ec", 'source "$1"; echo "$TRANSIT_COUNTRIES"', "bash", os.path.join(HERE, "regions.sh")],
        check=True, stdout=subprocess.PIPE, text=True).stdout.split()


def listed():
    """All feeds, in the list's order, also those that aren't used."""
    path = os.environ.get("TRANSIT_FEEDS_FILE") or os.path.join(HERE, "transit-feeds.jsonl")
    with open(path, encoding="utf-8") as f:
        feeds = [json.loads(line) for line in f if line.strip()]
    for f in feeds:
        # (ids become file names and shell words, the shell's lines are split at "|")
        if not ID.fullmatch(f["id"]) or any("|" in str(v) or "\n" in str(v) for v in f.values()):
            raise SystemExit(f"{path}: {f['id']!r}: an id or text that can't be used")
        if f.get("waits_for") and f["waits_for"] not in QUESTIONS:
            raise SystemExit(f"{path}: {f['id']!r} waits for an unknown question")
        if f.get("fetch", "server") != "server" or f.get("fetch") and f.get("licence") not in PASSED_ON:
            raise SystemExit(f"{path}: {f['id']!r}: our server may not pass on a file under {f.get('licence')}")
    if len({f["id"] for f in feeds}) != len(feeds):
        raise SystemExit(f"{path}: an id twice")
    return feeds


def active():
    """The feeds in use, in the list's order."""
    feeds = listed()
    if os.environ.get("TRANSIT_ONLY_FEEDS"):
        only = set(os.environ["TRANSIT_ONLY_FEEDS"].split())
        if only - {f["id"] for f in feeds}:
            raise SystemExit(f"not on the list: {' '.join(sorted(only - {f['id'] for f in feeds}))}")
        return [f for f in feeds if f["id"] in only]
    countries = region_countries()
    return [f for f in feeds
            if f["country"] in countries and not f.get("off") and QUESTIONS.get(f.get("waits_for"), True)]


def realtime(f):
    """A feed's realtime addresses, if their licence was read."""
    return f.get("rt", []) if f.get("rt_licence") in LICENCES else []


NOTED_RT = ("rt_names_trips", "rt_unread")
# What transit-prepare-feed.py finds in a file and leaves out: a file with many more of it than the day before needs a look.
# (what is counted, what its new file has then, the report's heading for all of them)
FOUND = {
    "misplaced": ("calls at stops in a wrong place", "wrong positions or times", "Stops in a wrong place"),
    "one-night": ("trips of one night in two service days", "a night's trips twice, or wrong days", "Night trips in two service days"),
}


def noted(st):
    """What stays noted of a feed whatever becomes of its file (look_for_trips, imported)."""
    return {k: st[k] for k in (*NOTED_RT, *FOUND) if k in st}


def names_trips(f, state):
    """Whether a message of its realtime named a trip although the list says none does (rt_trips)."""
    return f.get("rt_trips") is False and bool(state.get(f["id"], {}).get("rt_names_trips"))


def unread(f, state):
    """Whether nobody could read its realtime for days although its trips are merged as if it named none
    (rt_trips): then nobody would notice if it did."""
    since = state.get(f["id"], {}).get("rt_unread")
    return (f.get("rt_trips") is False and not names_trips(f, state) and since is not None
            and (today() - dt.date.fromisoformat(since)).days >= UNREAD_DAYS)


def hosts():
    with open(os.path.join(HERE, "transit-hosts.json"), encoding="utf-8") as f:
        return json.load(f)


def replaces(f, state):
    """Whether this feed can stand for another one's trips: not without a file, or with one that
    hasn't begun, ends soon or loses most of its trips soon."""
    if not state:  # (nothing was downloaded here: the list alone counts)
        return True
    st, day = state.get(f["id"], {}), today()
    end = (day + dt.timedelta(days=REPLACES_DAYS)).isoformat()
    return (os.path.exists(zip_of(f["id"])) and st.get("last_day", "9999") >= end
            and st.get("first_day", "") <= day.isoformat() and not runs_out(st, day))


def shell():
    """Lines for transit-feeds.sh: "feed id|url|licence|credit", "rt id|url|gap",
    "prepare id|option|value" (of transit-prepare-feed.py) and "keep id"."""
    known = hosts()
    feeds, state = active(), load_state()
    stands = [f for f in feeds if (f.get("replaces") or f.get("replaces_lines")) and replaces(f, state)]
    for f in feeds:
        print("feed", "|".join((f["id"], f["url"], f.get("licence", ""), f.get("credit", ""))))
    for f in feeds:
        for i, url in enumerate(realtime(f)):
            gap = known.get(urllib.parse.urlparse(url).netloc, {}).get("rt_gap_s", "")
            adapter = f.get("rt_adapter")
            if isinstance(adapter, list):
                adapter = adapter[i]
            print("rt", f"{f['id']}|{url}|{gap}" + (f"|{adapter}" if adapter else ""))
    for f in feeds:
        others = [name for g in stands for name in g.get("replaces", {}).get(f["id"], [])]
        for name in f.get("drop_agencies", []) + others:
            print("prepare", f"{f['id']}|--drop-agency|{name}")
        for line in [line for g in stands for line in g.get("replaces_lines", {}).get(f["id"], [])]:
            print("prepare", f"{f['id']}|--drop-line|{line}")
        for name in f.get("only_agencies", []):
            print("prepare", f"{f['id']}|--only-agency|{name}")
        if f.get("rail_class"):
            print("prepare", f"{f['id']}|--rail-class|{f['rail_class']}")
        if f.get("rail_name"):
            print("prepare", f"{f['id']}|--rail-name|{f['rail_name']}")
        if f.get("rail_lines"):
            print("prepare", f"{f['id']}|--rail-lines|{f['rail_lines']}")
        if f.get("bus_class"):
            print("prepare", f"{f['id']}|--bus-class|{f['bus_class']}")
        if f.get("bus_lines"):
            print("prepare", f"{f['id']}|--bus-lines|{f['bus_lines']}")
        if f.get("headsigns"):
            print("prepare", f"{f['id']}|--headsigns|{f['headsigns']}")
        if f.get("trip_transfers"):
            print("prepare", f"{f['id']}|--trip-transfers|{f['trip_transfers']}")
        if f.get("filler_transfer"):
            print("prepare", f"{f['id']}|--filler-transfer|{f['filler_transfer']}")
        other = next((g for g in feeds if g["id"] == f.get("not_in")), None)
        if other and replaces(other, state):
            print("prepare", f"{f['id']}|--not-in|{zip_of(other['id'])}")
            if f.get("not_in_m"):
                print("prepare", f"{f['id']}|--not-in-m|{f['not_in_m']}")
            for line in f.get("not_in_bus_lines", []):
                print("prepare", f"{f['id']}|--not-in-bus-line|{line}")
        # Keep trip ids that realtime can name. Föli gets its ids from the already merged timetable.
        if (not f.get("rt") or f.get("rt_adapter") in ("pid", "avl", "alerts", ["foli-alerts", "foli"])
                or f.get("rt_trips") is False and not names_trips(f, state)):
            print("prepare", f"{f['id']}|--same-trips|{f.get('same_trips', 'merge')}")
    for f in feeds:
        if f.get("required"):
            print("keep", f["id"])


def publishers():
    """{"timetables", "realtime", "positions"}: [{"name", "licence", "url"}], each publisher once per
    licence, in the list's order."""
    timetables, live, positions = {}, {}, {}
    for f in active():
        name, _ = LICENCES[f["licence"]]
        timetables.setdefault((f["credit"], name), {"name": f["credit"], "licence": name, "url": f.get("credit_url") or f["licence_at"]})
        for p in f.get("positions", []):
            name, _ = LICENCES[p["licence"]]
            positions.setdefault((p["credit"], name), {"name": p["credit"], "licence": name, "url": p["credit_url"]})
        if realtime(f):
            name, _ = LICENCES[f["rt_licence"]]
            credit = f.get("rt_credit") or f["credit"]
            live.setdefault((credit, name), {"name": credit, "licence": name, "url": f.get("rt_licence_at") or f["licence_at"]})
    print(json.dumps({"timetables": list(timetables.values()), "realtime": list(live.values()),
                      "positions": list(positions.values())}, ensure_ascii=False))


# --- state --------------------------------------------------------------------------------


def load_state():
    try:
        with open(STATE, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def save_state(state):
    with open(STATE + ".part", "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=0, sort_keys=True)
    os.replace(STATE + ".part", STATE)


def zip_of(fid):
    return os.path.join(FEEDS, f"{fid}.gtfs.zip")


# --- addresses ----------------------------------------------------------------------------


def timetable_year(day):
    """The European timetable year that runs on `day`: from the day after the second Saturday
    of December to the second Saturday of the next December."""
    first = dt.date(day.year, 12, 1)
    second_saturday = first + dt.timedelta(days=(5 - first.weekday()) % 7 + 7)
    return day.year + 1 if day > second_saturday else day.year


def time_left(end):
    """The seconds until `end` (time.monotonic), for a subprocess. One slow portal mustn't take the others' time."""
    if (seconds := end - time.monotonic()) < 1:
        raise NoTime("download: no time left")
    return seconds


# Of a server that is away each file costs 2.5 minutes, and France's have hundreds
SILENT_FILES = 2
silent, silent_lock = collections.Counter(), threading.Lock()


def connects(url, wait):
    """Whether one of the server's addresses takes a connection now, and speaks TLS if it should (a refusal
    is an answer too). Each of them gets `wait` seconds for either step, all at the same time."""
    to = urllib.parse.urlparse(url)
    tls = to.scheme == "https"

    def answers(found):
        try:
            with socket.socket(found[0], socket.SOCK_STREAM) as s:
                s.settimeout(wait)
                s.connect(found[4])
                if tls:
                    ssl.create_default_context().wrap_socket(s, server_hostname=to.hostname).close()
        except (ConnectionRefusedError, ConnectionResetError, ssl.SSLError):
            return True
        except OSError:
            return False
        return True

    try:
        found = socket.getaddrinfo(to.hostname, to.port or (443 if tls else 80), type=socket.SOCK_STREAM)
    except OSError:
        return False
    with concurrent.futures.ThreadPoolExecutor(len(found)) as pool:
        return any(list(pool.map(answers, found)))


def curl(url, *args, end=math.inf):
    """What curl prints for `url`, or raises Away. A server isn't asked again in this run once two files in a
    row timed out on it and it took no connection right after either: one that is slow, or refuses a file, is.
    (curl itself doesn't say it: its times are those of the last try, and 0 for a connection it used again.)"""
    host = urllib.parse.urlparse(url).netloc
    if silent[host] >= SILENT_FILES:
        raise Away(f"not tried, {host} doesn't answer today")
    wait = int(os.environ.get("TRANSIT_CONNECT_SECONDS") or 30)
    retries = hosts().get(host, {}).get("retries", 3)
    try:
        r = subprocess.run(["curl", "-fsSL", "--proto", "=http,https", "--retry", str(retries), "--retry-delay",
                            str(min(wait, 10)), "--connect-timeout", str(wait), "-A", UA, *args, url],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=None if end == math.inf else time_left(end))
    except subprocess.TimeoutExpired:
        raise NoTime("download: no time left") from None
    away = r.returncode == 28 and host and not connects(url, wait)  # (28: a timeout)
    with silent_lock:
        # (a file that was still loading may show that the server is back: then the others are tried again)
        silent[host] = silent[host] + 1 if away else 0
        if silent[host] == SILENT_FILES:
            print(f"    {host} doesn't answer: its other files aren't tried", flush=True)
    if r.returncode:
        said = " ".join(r.stderr.decode(errors="replace").split())
        # (its last own line: others can stand before it, like the system's about a library)
        raise Away(said[max(said.rfind("curl: ("), 0):][-200:] or f"curl {r.returncode}")
    return r.stdout


def get(url, accept="*/*", end=math.inf):
    try:
        return curl(url, "--max-time", "60", "-H", f"Accept: {accept}", end=end)
    except Away as e:
        raise Away(f"address: {e}") from e


def server(url):
    """The server a feed is downloaded from (for the limit per server)."""
    return urllib.parse.urlparse(re.sub(r"^(index|page|since|days|ckan|udata|saved|dcat|ro-xml):", "", url)).netloc


def addresses(feed):
    """Where a feed's file is loaded from, in this order: our server, if that loads it, and the publisher
    (our server may have no file: its timer is off, or the publisher didn't answer it either)."""
    base = os.environ.get("TRANSIT_SERVED_FROM")
    return [*([f"{base}/{feed['id']}.zip"] if base and feed.get("fetch") else []), feed["url"]]


def is_day(s):
    try:
        return bool(dt.datetime.strptime(s, "%Y%m%d"))
    except ValueError:
        return False


def resolve(url, end=math.inf):
    """Today's address of a feed's file.

    {timetable_year}                    in an address: the timetable year that runs today
    ckan:https://PORTAL#DATASET         the newest zip of a dataset on a CKAN portal
    udata:https://PORTAL#DATASET        the same on a udata portal (Luxembourg's, Serbia's)
    index:https://…/{year}/{month}/#RE  the last name matching RE in a web server's directory of
                                        this month, else of the month before
    dcat:https://…/sparql#DATASET       the zip of a dataset by its address in a catalogue that answers
                                        SPARQL (Slovakia's: each upload has another address)
    ro-xml:https://PORTAL#DATASET,…     Romania's railway timetables: this timetable year's XML file of
                                        each dataset and when it was changed, "missing:DATASET" without
                                        one (only the first has to be there; romania makes GTFS of them)
    page:https://PAGE#RE#ADDRESS        ADDRESS with the last (…) of RE in a web page, in the order of the
                                        alphabet, at its {}: for files with a date in the address
    since:https://PAGE#RE#ADDRESS       (DDMMYYYY) and (file number) in each match. The latest start
                                        no later than today, highest number for a tie (Wrocław)
    days:https://PAGE#RE#ADDRESS        the same for files with their first and last day in the name, each a
                                        (YYYYMMDD) of RE: the last to start of those with today in them. For a
                                        publisher who puts the next file there days before it begins: then
                                        "ADDRESS#DAY-DAY ADDRESS#DAY-DAY…", all that count on some day from
                                        today on (transit-join-days.py makes one file of them)
    saved:https://…/api/datasets/DATASET#ID  the last copy France's access point saved of its
                                        resource ID (it looks for a new file four times a day):
                                        for a publisher whose server doesn't answer GitHub's
    """
    # (the timetable year changes at midnight in Switzerland)
    now = today() if os.environ.get("OWM_TODAY") else (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=1)).date()
    try:
        if url.startswith("udata:"):
            base, dataset = url[6:].split("#", 1)
            files = json.loads(get(f"{base}/api/1/datasets/{dataset}/", end=end))["resources"]
        elif url.startswith("ckan:"):
            base, dataset = url[5:].split("#", 1)
            files = json.loads(get(f"{base}/api/3/action/package_show?id={dataset}", end=end))["result"]["resources"]
            # (not the zip of all files that CKAN's extension "downloadall" adds, always the newest)
            files = [r for r in files if r.get("url") and not r.get("downloadall_metadata_modified")]
        elif url.startswith("dcat:"):
            base, dataset = url[5:].split("#", 1)
            query = ("PREFIX dcat: <http://www.w3.org/ns/dcat#> PREFIX dct: <http://purl.org/dc/terms/> SELECT DISTINCT ?url WHERE "
                     f"{{ <{dataset}> dcat:distribution ?d . ?d dcat:downloadURL ?url ; dct:format ?f . FILTER(STRENDS(STR(?f), '/ZIP')) }}")
            answer = json.loads(get(f"{base}?{urllib.parse.urlencode({'query': query})}", "application/sparql-results+json", end))
            files = [b["url"]["value"] for b in answer["results"]["bindings"]]
            if len(files) != 1:  # (nothing there says which one is newer)
                raise Bad(f"address: {len(files)} zips in {dataset}, not one")
            return files[0]
        elif url.startswith("ro-xml:"):
            base, datasets = url[7:].split("#", 1)
            years, found = f"{timetable_year(now) - 1}-{timetable_year(now)}", []
            for dataset in datasets.split(","):
                try:
                    files = json.loads(get(f"{base}/api/3/action/package_show?id={dataset}", end=end))["result"]["resources"]
                    file = max((r for r in files if r["format"].lower().endswith("xml") and years in r["name"]),
                               key=lambda r: r["created"])
                    found.append(f"{file['url']}#{file.get('last_modified') or file['created']}")
                except (Bad, ValueError, KeyError, TypeError):
                    if not found:
                        raise
                    found.append(f"missing:{dataset}")
            return " ".join(found)
        elif url.startswith("saved:"):
            dataset, rid = url[6:].split("#", 1)
            copies = [c["payload"] for c in json.loads(get(dataset, end=end))["history"] if str(c["resource_id"]) == rid]
            return max(copies, key=lambda p: p["download_datetime"])["permanent_url"]
        elif url.startswith("page:"):
            page, version, address = url[5:].split("#", 2)
            versions = re.findall(version, get(page, end=end).decode(errors="replace"))
            if not versions:
                raise Bad(f"address: nothing like {version} in {page}")
            return address.replace("{}", max(versions))
        elif url.startswith("since:"):
            page, pattern, address = url[6:].split("#", 2)
            matches = re.findall(pattern, get(page, end=end).decode(errors="replace"))
            dated = [(d[4:] + d[2:4] + d[:2], int(number)) for d, number in matches]
            _, number = max((d, n) for d, n in dated if d <= today().strftime("%Y%m%d") and is_day(d))
            return address.replace("{}", str(number))
        elif url.startswith("days:"):
            page, name, address = url[5:].split("#", 2)
            files = {f[0]: (f[1], f[2], f[0]) for f in re.finditer(name, get(page, end=end).decode(errors="replace"))}.values()
            days = [f"{today() + dt.timedelta(days=i):%Y%m%d}" for i in range(HORIZON)]
            # (a later file whose name says a day that there isn't is left out: joining needs real days)
            real = [f for f in files if is_day(f[0]) and is_day(f[1])]
            of_day = [max((f for f in (real if n else files) if f[0] <= day <= f[1]), default=None) for n, day in enumerate(days)]
            if not of_day[0]:
                raise Bad(f"address: none of the {len(files)} files in {page} has {today()} in it")
            used = list(dict.fromkeys(f for f in of_day if f))
            if len(used) == 1:
                return address.replace("{}", used[0][2])
            return " ".join(f"{address.replace('{}', file)}#{first}-{last}" for first, last, file in used)
        elif url.startswith("index:"):
            base, name = url[6:].split("#", 1)
            why = None
            for day in (now, now.replace(day=1) - dt.timedelta(days=1)):
                folder = base.replace("{year}", f"{day:%Y}").replace("{month}", f"{day:%m}")
                try:
                    names = re.findall(rf'href="({name})"', get(folder, end=end).decode(errors="replace"))
                except Away as e:  # (no folder yet on the first of the month)
                    names, why = [], e
                if names:
                    return folder + max(names)
            raise (Away if why else Bad)(f"address: nothing named {name} in {base}{f' ({why})' if why else ''}")
        else:
            return url.replace("{timetable_year}", str(timetable_year(now)))
        files = [r for r in files if (r.get("format") or "").lower() in ("zip", "gtfs") or r["url"].endswith(".zip")]
        return max(files, key=lambda r: r.get("last_modified") or r.get("created_at") or r.get("created") or "")["url"]
    except (ValueError, KeyError, TypeError) as e:
        raise Bad(f"address: no file in the answer for {url} ({e!r})") from e


# --- checking a file ----------------------------------------------------------------------


def rows(z, name):
    """A table's rows as dicts (a row is a line, as MOTIS reads it; no empty lines)."""
    with z.open(name) as raw:
        lines = io.TextIOWrapper(io.BufferedReader(raw, 1 << 20), encoding="utf-8-sig", errors="replace")
        head = [h.strip() for h in next(csv.reader([next(lines, "")]), [])]
        for line in lines:
            if values := next(csv.reader([line]), []):
                yield dict(zip(head, values))


def gtfs_date(s):
    s = s.strip()
    return dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))


def check(path, first):
    """{"from", "trips": trips on each of the next HORIZON days, "first_day", "last_day"} of a GTFS zip.
    Reads every byte (a zip's checksums find a damaged file here, not in the import)."""
    with zipfile.ZipFile(path) as z:
        names = {i.filename for i in z.infolist()}
        missing = TABLES - names
        if missing or not names & {"calendar.txt", "calendar_dates.txt"}:
            raise Bad(f"no complete timetable: {', '.join(sorted(missing)) or 'calendar.txt'} missing")
        # each service's days: bit i is the day `first` + i
        masks, last, start = collections.defaultdict(int), {}, {}
        if "calendar.txt" in names:
            for r in rows(z, "calendar.txt"):
                if not r.get("service_id"):
                    continue
                a, b = gtfs_date(r["start_date"]), gtfs_date(r["end_date"])
                on = [r.get(d, "0").strip() == "1" for d in
                      ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")]
                if a <= b and any(on):
                    last[r["service_id"]], start[r["service_id"]] = b, a
                for i in range(max(0, (a - first).days), min(HORIZON, (b - first).days + 1)):
                    if on[(first + dt.timedelta(days=i)).weekday()]:
                        masks[r["service_id"]] |= 1 << i
        if "calendar_dates.txt" in names:
            dates = {}
            for r in rows(z, "calendar_dates.txt"):
                if not r.get("service_id"):
                    continue
                d = dates.get(r["date"]) or dates.setdefault(r["date"], gtfs_date(r["date"]))
                i = (d - first).days
                if r["exception_type"].strip() == "1":
                    last[r["service_id"]] = max(d, last.get(r["service_id"], d))
                    start[r["service_id"]] = min(d, start.get(r["service_id"], d))
                    if 0 <= i < HORIZON:
                        masks[r["service_id"]] |= 1 << i
                elif 0 <= i < HORIZON:
                    masks[r["service_id"]] &= ~(1 << i)
        trips = collections.Counter(r.get("service_id") for r in rows(z, "trips.txt"))
        if not trips:
            raise Bad("no trips")
        for name in names - {"calendar.txt", "calendar_dates.txt", "trips.txt"}:
            size = 0
            with z.open(name) as f:
                while block := f.read(1 << 20):
                    size += len(block)
            if name in TABLES and size < 20:
                raise Bad(f"{name} is empty")
    days = [0] * HORIZON
    for service, n in trips.items():
        mask = masks.get(service, 0)
        for i in range(HORIZON):
            if mask >> i & 1:
                days[i] += n
    end = max((last[s] for s in trips if s in last), default=None)
    if end is None:
        raise Bad("none of its trips has a day")
    return {"from": first.isoformat(), "trips": days, "first_day": min(start[s] for s in trips if s in start).isoformat(),
            "last_day": end.isoformat()}


def trips_on(stats, day):
    i = (day - dt.date.fromisoformat(stats["from"])).days
    return stats["trips"][i] if 0 <= i < len(stats["trips"]) else 0


def runs_out(stats, day):
    """The first day without most trips, if that is within ENDS_NOW_DAYS, or None. They end with the file or
    before it: Prague's has metro, trams and buses for 14 days and trains for a year. Then the publisher
    stopped renewing it."""
    week = [day + dt.timedelta(days=ENDS_NOW_DAYS + i) for i in range(7)]
    if "trips" not in stats:
        return None
    until = (week[-1] - dt.date.fromisoformat(stats["from"])).days
    if until >= len(stats["trips"]):
        return None  # (counted too long ago to say)
    # (not the days after: a file of the holidays has more once they are over)
    busiest = max(stats["trips"][:until + 1])
    if busiest < 20 or max(trips_on(stats, d) for d in week) >= busiest / 2:
        return None
    # (that can be days ago)
    i = until - 6
    while i > 0 and stats["trips"][i - 1] < busiest / 2:
        i -= 1
    return dt.date.fromisoformat(stats["from"]) + dt.timedelta(days=i)


def empty_days(stats, day):
    """Of a file that goes on after ENDS_SOON_DAYS but has no trips for EMPTY_DAYS (or more) that begin
    before: the first day without any and the next one with some (of the next file too, if it is known), None when
    none was counted. Bastia's file ran until the summer, with departures only until 1 January 2027."""
    if "trips" not in stats or stats.get("last_day", "") < (day + dt.timedelta(days=ENDS_SOON_DAYS)).isoformat():
        return None
    first, known = dt.date.fromisoformat(stats["from"]), stats.get("next", {})
    if day < first:
        return None
    counted = len(stats["trips"]) - (day - first).days
    for i in range(min(ENDS_SOON_DAYS, counted - EMPTY_DAYS + 1)):
        since = day + dt.timedelta(days=i)
        if not any(trips_on(stats, since + dt.timedelta(days=n)) for n in range(EMPTY_DAYS)):
            again = next((day + dt.timedelta(days=n) for n in range(i + EMPTY_DAYS, counted)
                          if trips_on(stats, day + dt.timedelta(days=n))), None)
            # From its first day on the next file is used, and it can have its first trips later. (On that day it
            # was to be taken: if it wasn't, it doesn't help)
            if known.get("departs") and known["starts"] > day.isoformat() and not (again and again.isoformat() < known["starts"]):
                again = dt.date.fromisoformat(known["departs"])
                if (again - since).days < EMPTY_DAYS:
                    return None
            return since, again
    return None


def departs(stats):
    """The first day a file has trips on, of those counted, or None: a calendar can begin days before."""
    return next(((dt.date.fromisoformat(stats["from"]) + dt.timedelta(days=i)).isoformat() for i, n in enumerate(stats["trips"]) if n), None)


def starts_fully(new, old):
    """The first day on which a new file (its check's result) has at least half of the older one's trips
    (of its busiest day), or None. A few trains can start days before the buses."""
    for i, n in enumerate(new["trips"]):
        if n and n >= busiest(old) / 2:
            return (dt.date.fromisoformat(new["from"]) + dt.timedelta(days=i)).isoformat()
    return None


def next_starts(feed, st, day):
    """The first day of the next file and its first one with most trips, if it's known already: the
    publisher has it, but it had to wait (refuse), or the address changes with the timetable year."""
    if "next" in st and st["next"]["full"]:
        return dt.date.fromisoformat(st["next"]["starts"]), dt.date.fromisoformat(st["next"]["full"])
    end = dt.date.fromisoformat(st["last_day"])
    if "{timetable_year}" in feed["url"] and 0 <= (end - day).days <= ENDS_SOON_DAYS:
        after = end + dt.timedelta(days=1)
        if timetable_year(after) != timetable_year(day):
            return after, after
    return None


def follows(feed, st, day):
    """Whether the next file is known and leaves no gap, so the end of this one is no reason to look."""
    known = next_starts(feed, st, day) if "last_day" in st else None
    if not known:
        return False
    starts, full = known
    end = dt.date.fromisoformat(st["last_day"])
    # (on its day it was to be taken: if it wasn't, something is wrong)
    if starts <= day or (starts - end).days > 1:
        return False
    # Around the change a weekend or holidays can have few trips, 1 to 3 January 2027 are both. More days
    # are a gap. It begins with the next file at the latest: that is taken on its first day.
    thin = min(starts, runs_out(st, day) or starts)
    return (full - thin).days <= 3


def lost_until(said):
    """The day until which an older file is used because the new one has lost days, from what was said then
    (refuse), or None: of something else that was said, or of nothing."""
    found = re.match(r"file: lost \d+ trips .*? until (\d{4}-\d\d-\d\d)", said or "")
    try:
        return found and dt.date.fromisoformat(found[1])
    except ValueError:
        return None


def lost(st):
    """What was said of a feed whose older file is used because its new one has lost days, or None. It stays when
    the publisher is away for a day."""
    until = lost_until(st.get("lost"))
    return st["lost"] if until and today() < until else None


def halved(was, now):
    # (a handful of trips halves easily)
    return was >= 20 and now < was / 2


def lost_days(new, old, day):
    """The days on which a new file (its check's result) has hardly any of the old one's trips, if they are
    LOST_DAYS or more. Only those before a day that has them again: a file that (nearly) ends earlier isn't
    wrong, its publisher renews it earlier (some have a few trips for a year, and the city's for some weeks)."""
    gone = [d for d in (day + dt.timedelta(days=i) for i in range(COMPARE_DAYS))
            if trips_on(old, d) >= 20 and trips_on(new, d) < trips_on(old, d) / 10]
    # (at least half of that day's, and more than such a rest)
    rest = max((trips_on(old, d) for d in gone), default=0) / 10
    again = max((d for d in (day + dt.timedelta(days=i) for i in range(HORIZON))
                 if trips_on(old, d) >= 20 and trips_on(new, d) >= max(rest, trips_on(old, d) / 2)), default=day)
    gone = [d for d in gone if d < again]
    return gone if len(gone) >= LOST_DAYS else []


def refuse(new, old, day, until=None):
    """Why a new file (its check's result) mustn't replace the old one, or None. `until`: how long at most one waits
    that has lost days, when the feed's wait has begun already."""
    if new["last_day"] < day.isoformat():
        return f"expired on {new['last_day']}"
    if not old or old["last_day"] < day.isoformat() or os.environ.get("FORCE") == "1":
        return None
    # (a day without trips inside its time is the publisher's word: no service on 25 December)
    for d in (day, day + dt.timedelta(days=1)):
        if trips_on(old, d) and new["first_day"] > d.isoformat():
            return f"starts on {new['first_day']}, the older file has {trips_on(old, d)} trips on {d}"
    span = [day + dt.timedelta(days=i) for i in range(COMPARE_DAYS)]
    was, now = (max(trips_on(s, d) for d in span) for s in (old, new))
    if halved(was, now):
        return f"collapsed: {now} trips on its busiest day of the next {COMPARE_DAYS}, {was} before"
    until = min(until or dt.date.max, day + dt.timedelta(days=LOST_WAIT_DAYS))
    gone = lost_days(new, old, day)
    if gone and day < until:
        fewer = sum(trips_on(old, d) - trips_on(new, d) for d in gone)
        return (f"lost {fewer} trips on {len(gone)} of the next {COMPARE_DAYS} days, the older file is used until {until} at the latest: "
                + ", ".join(d.isoformat() for d in gone))
    return None


# --- downloading --------------------------------------------------------------------------


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def packed_at(path):
    """When the newest table of a zip was written, by the zip itself. None if it doesn't say (some tools
    write 1980 or nothing)."""
    with zipfile.ZipFile(path) as z:
        stamp = max((i.date_time for i in z.infolist()), default=(0,))
    try:
        return dt.datetime(*stamp) if stamp[0] > 2000 else None
    except ValueError:
        return None


def romania(url, part, head, same, end):
    """Romania's XML files (the addresses resolve found) as GTFS in `part`; nothing when they are the same.
    What the converter prints is in the result's stdout; a line with "LOOK:" needs somebody."""
    open(head, "w").close()
    if same:
        return subprocess.CompletedProcess([], 0, b"", b"")
    folder = part + ".xml"
    shutil.rmtree(folder, ignore_errors=True)
    os.makedirs(folder)
    try:
        files = []
        for n, address in enumerate(url.split(" ")):
            address = address.split("#")[0]
            files.append(os.path.join(folder, f"{n}-{re.sub(r'[^a-z0-9.-]+', '-', address.lower())[-60:]}"))
            if address.startswith("missing:"):
                continue  # (the converter says that it can't open it)
            try:
                with open(files[-1] + ".part", "wb") as f:
                    f.write(get(address, end=end))
                os.replace(files[-1] + ".part", files[-1])
            except (Bad, OSError):
                if n == 0:
                    raise
        return subprocess.run([sys.executable, "-I", os.path.join(HERE, "transit-ro-gtfs.py"), part, *files],
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=time_left(end))
    except subprocess.TimeoutExpired:
        raise NoTime("download: no time left") from None
    finally:
        shutil.rmtree(folder, ignore_errors=True)


# a later file of a `days:` address mustn't be larger (Poznań's have up to 15 MB)
NEXT_FILE_MB = 300


def join_days(url, part, alone, checks, end):
    """The file in `part` (the first of the addresses that resolve found, `alone` is its check's result) and the
    later ones as one GTFS file. Returns its path in the folder `part`.days, its check's result and a line for the
    log; raises Bad."""
    folder = part + ".days"
    shutil.rmtree(folder, ignore_errors=True)
    os.makedirs(folder)
    files = []
    for n, address in enumerate(url.split(" ")):
        address, days = address.rsplit("#", 1)
        path = os.path.join(folder, f"{n}.zip") if n else part
        if n:
            curl(address, "--max-time", "120", "--max-filesize", str(NEXT_FILE_MB << 20), "-o", path, end=end)
            if os.path.getsize(path) > NEXT_FILE_MB << 20:  # (older versions of curl only know it beforehand)
                raise Bad(f"over {NEXT_FILE_MB} MB")
        files.append(f"{path}:{days.replace('-', ':')}")
    out = os.path.join(folder, "joined.zip")
    try:
        with checks:
            r = subprocess.run([sys.executable, "-I", os.path.join(HERE, "transit-join-days.py"), out, *files],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=min(300, time_left(end)))
    except subprocess.TimeoutExpired:
        raise Bad("joining them took too long") from None
    if r.returncode:
        raise Bad((r.stderr.strip().splitlines() or ["they can't be joined"])[-1][:200])
    # (nobody would see it if a later file took the trips of a day away)
    stats = checked(out, checks)
    for d in (today() + dt.timedelta(days=i) for i in range(HORIZON)):
        was, now = trips_on(alone, d), trips_on(stats, d)
        if halved(was, now) or was and not now:
            raise Bad(f"{now} trips on {d}, today's file has {was}")
    return out, stats, f"\n        {r.stdout.strip()}"


# The stored zip is already filtered. Bump when changing a filter so even an unchanged
# source is downloaded again, including in the trial import.
PASSENGER_FILTERS = {
    "lv-riga": 1, "es-generalitat-valenciana": 1, "pl-polregio": 1, "it-sta": 1,
    "fr-hdf-aisne": 1, "fr-hdf-nord-1": 1, "fr-hdf-nord-2": 1, "fr-hdf-nord-3a": 1,
    "fr-hdf-nord-4": 1, "pt-metro-transportes-do-sul": 1,
    "es-amb": 1, "es-catalonia-intercity-bus": 1,
}


def polregio_trips(z, files):
    """Only stations with known platforms (including BUS), even before a trip gets its
    platform. The German stations of border services in DELFI have none. Some unrelated
    stations share a fallback position, others are hundreds of kilometres away."""
    stops, names, platforms = {}, collections.defaultdict(set), set()
    for r in rows(z, files["stops.txt"]):
        pos = float(r["stop_lat"]), float(r["stop_lon"])
        names[pos].add(r["stop_name"].strip())
        if r["platform_code"].strip():
            platforms.add(pos)
        if 48 < pos[0] < 56 and 13 < pos[1] < 25:
            stops[r["stop_id"]] = pos
    stops = {k: pos for k, pos in stops.items() if pos in platforms and len(names[pos]) == 1}

    return plausible_trips(z, files, stops)


def sta_trips(z, files):
    """STA lists all operators as one agency. Keep local rail (3), leaving the
    other trains to ÖBB and Trenord. Trentino has B140, Switzerland 273 and 811."""
    routes = {r["route_id"]: r for r in rows(z, files["routes.txt"])}
    # ÖBB's through trains on 124 and 400 have different stops or times, and
    # sometimes other numbers (e.g. STA's 16225 is ÖBB's 1883). See transit.md.
    through = {"1826", "1827", "1828", "1829", "1840", "1856", "1863", "1864",
               "1876", "1880", "1887", "16225", "16308", "16719"}
    limits = {}
    for r in rows(z, files["trips.txt"]):
        route = r["route_id"]
        kind = routes[route]["route_type"]
        if kind == "2":
            if not route.startswith("3-"):
                continue
            if route.startswith(("3-124-", "3-400-")) and r["trip_short_name"] in through:
                continue
        elif routes[route]["route_short_name"] in ("140", "273", "811", "B400", "SEV223"):
            continue
        limits[r["trip_id"]] = 120 if kind == "3" else 200
    stops, parents = {}, {}
    for r in rows(z, files["stops.txt"]):
        stops[r["stop_id"]] = float(r["stop_lat"]), float(r["stop_lon"])
        if r.get("parent_station"):
            parents[r["stop_id"]] = r["parent_station"]
    trips, used = plausible_trips(z, files, stops, limits)
    return trips, used | {parents[s] for s in used if s in parents}


def plausible_trips(z, files, stops, limits=None):
    """Only complete trips between known stops, allowing one minute for rounded times."""
    def seconds(s):
        h, m, sec = map(int, s.split(":"))
        return h * 3600 + m * 60 + sec

    trips = collections.defaultdict(list)
    for r in rows(z, files["stop_times.txt"]):
        if limits is not None and r["trip_id"] not in limits:
            continue
        trips[r["trip_id"]].append((int(r["stop_sequence"]), r["stop_id"],
                                    seconds(r["arrival_time"]), seconds(r["departure_time"])))

    def usable(calls, kmh):
        if len(calls) < 2:
            return False
        previous = None
        for seq, stop, arrival, departure in sorted(calls):
            if stop not in stops or departure < arrival:
                return False
            lat, lon = stops[stop]
            if previous:
                y, x, left, last = previous
                km = 111 * math.hypot(lat - y, (lon - x) * math.cos(math.radians(lat)))
                if seq == last or arrival < left or km > (arrival - left + 60) * kmh / 3600:
                    return False
            previous = lat, lon, departure, seq
        return True

    keep = {t for t, calls in trips.items() if usable(calls, 200 if limits is None else limits[t])}
    return keep, {stop for t in keep for _, stop, _, _ in trips[t]}


def passenger_trips(z, files, fid):
    """Trips we can show as scheduled public transport, and optionally only their stops."""
    if fid in ("es-amb", "es-catalonia-intercity-bus"):
        # A booking can apply to just one stop. Don't suggest the trip as a walk-up service.
        # AMB also lists some trips with no calls.
        calls, omit = collections.Counter(), set()
        for r in rows(z, files["stop_times.txt"]):
            calls[r["trip_id"]] += 1
            if r.get("pickup_type") in ("2", "3") or r.get("drop_off_type") in ("2", "3"):
                omit.add(r["trip_id"])
        demand = set()
        if fid == "es-catalonia-intercity-bus":
            # Some trips look regular even though the separate notes require a reservation,
            # or restrict the days in ways the calendar doesn't express.
            # Unlike the GTFS tables, a quoted note can span several lines.
            with z.open(files["nota.txt"]) as raw:
                omit.update(r["trip_id"] for r in csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig")))
            demand = {r["route_id"] for r in rows(z, files["routes.txt"])
                      if re.search(r"\bTAD\b|demanda|clic\.cat", r["route_long_name"], re.I)}
        return {r["trip_id"] for r in rows(z, files["trips.txt"])
                if calls[r["trip_id"]] >= 2 and r["trip_id"] not in omit and r["route_id"] not in demand}, None
    if fid.startswith("fr-hdf-"):
        # Nord publishes the school circuits (901S etc.) alongside public lines (904, 904E).
        # Aisne has reservation-only variants even though all their calls allow boarding.
        pattern = r"5[0-9]{2}" if fid == "fr-hdf-aisne" else r"[89][0-9]{2}E?"
        regular = {r["route_id"] for r in rows(z, files["routes.txt"])
                   if re.fullmatch(pattern, r["route_short_name"].strip())}
        return {r["trip_id"] for r in rows(z, files["trips.txt"]) if r["route_id"] in regular}, None
    if fid == "pl-polregio":
        return polregio_trips(z, files)
    if fid == "it-sta":
        return sta_trips(z, files)
    if fid == "lv-riga":
        # Depot trips can allow boarding at every stop even though they are marked non-revenue.
        return {r["trip_id"] for r in rows(z, files["trips.txt"]) if r["non_revenue_trip"] == "0"}, None
    # Generalitat Valenciana marks on-demand services in line and stop names, not pickup_type.
    # Some lines have optional detours. Only fall back to the line name when none
    # of its calls are marked. A scheduled trip must still have at least two calls.
    demand = {r["route_id"] for r in rows(z, files["routes.txt"]) if "demanda" in r["route_long_name"].lower()}
    scheduled = {r["stop_id"]: "demanda" not in r["stop_name"].lower() for r in rows(z, files["stops.txt"])}
    routes = {r["trip_id"]: r["route_id"] for r in rows(z, files["trips.txt"])}
    calls = collections.Counter()
    for r in rows(z, files["stop_times.txt"]):
        trip = r["trip_id"]
        if scheduled[r["stop_id"]]:
            calls[trip] += 1
        else:
            demand.discard(routes[trip])
    keep = {t for t, route in routes.items() if route not in demand and calls[t] >= 2}
    return keep, {stop for stop, regular in scheduled.items() if regular}


def calendar_rows(lines, header, name, fid, validity):
    """Keep the published days of service for MTS and AMB."""
    if fid == "pt-metro-transportes-do-sul":
        # MTS misspells its winter service in the exceptions for moveable holidays.
        # Otherwise both Sunday and weekday trams would run on Good Friday.
        service = header.index("service_id")
        for row in lines:
            if row and row[service] == "DS_inveno":
                row[service] = "DS_inverno"
            yield row
    elif name == "calendar_dates.txt":
        date = header.index("date")
        yield from (r for r in lines if r and validity[0] <= r[date] <= validity[1])
    else:
        start, end = header.index("start_date"), header.index("end_date")
        for row in lines:
            if row and row[start] <= validity[1] and row[end] >= validity[0]:
                row[start], row[end] = max(row[start], validity[0]), min(row[end], validity[1])
                yield row


def filter_passengers(path, fid):
    """Filter before checking and storing the file so the counts, MOTIS and the fallback import
    straight from the zip agree. Rīga puts its tables in a single folder whose name changes."""
    flat = path + ".flat"
    try:
        with zipfile.ZipFile(path) as src, zipfile.ZipFile(flat, "w") as dst:
            mts = fid == "pt-metro-transportes-do-sul"
            files, folders = {}, set()
            for info in src.infolist():
                if info.is_dir() or (mts and info.filename.startswith("__MACOSX/._")):
                    continue
                folder, _, name = info.filename.rpartition("/")
                folders.add(folder)
                if (len(folders) != 1 or name in files or "/" in folder or info.filename.startswith("/")
                        or "\\" in info.filename or ".." in (folder, name)):
                    raise Refused("file: expected one set of GTFS tables")
                files[name] = info
            validity = None
            if fid == "es-amb":
                # AMB only confirms a few days of a multi-year calendar. Limit exceptions too.
                info = next(rows(src, files["feed_info.txt"]))
                validity = info["feed_start_date"], info["feed_end_date"]
            trips, stops = (None, None) if mts else passenger_trips(src, files, fid)
            for name, info in files.items():
                out = zipfile.ZipInfo(name, info.date_time)
                out.compress_type = zipfile.ZIP_DEFLATED
                with src.open(info) as raw, dst.open(out, "w") as target:
                    if (mts and name == "calendar_dates.txt") or (validity and name in ("calendar.txt", "calendar_dates.txt")):
                        key = None
                    elif trips is not None and name in ("trips.txt", "stop_times.txt", "frequencies.txt"):
                        key, keep = "trip_id", trips
                    elif name == "stops.txt" and stops is not None:
                        key, keep = "stop_id", stops
                    else:
                        shutil.copyfileobj(raw, target)
                        continue
                    lines = csv.reader(io.TextIOWrapper(raw, encoding="utf-8-sig"))
                    with io.TextIOWrapper(target, encoding="utf-8") as text:
                        writer = csv.writer(text)
                        header = next(lines)
                        writer.writerow(header)
                        if key is None:
                            writer.writerows(calendar_rows(lines, header, name, fid, validity))
                            continue
                        col = header.index(key)
                        stop = header.index("stop_id") if stops is not None and name == "stop_times.txt" else None
                        writer.writerows(r for r in lines if r and r[col] in keep and (stop is None or r[stop] in stops))
        shutil.copystat(path, flat)
        os.replace(flat, path)
    finally:
        if os.path.exists(flat):
            os.remove(flat)


def handed_on(headers):
    """The notes in our server's answer (x-notes): short texts, or nothing."""
    try:
        notes = json.loads(urllib.parse.unquote(re.findall(r"^x-notes:\s*(\S+)\s*$", headers, re.I | re.M)[0]))
        if isinstance(notes, list) and all(isinstance(note, str) for note in notes):
            "".join(notes).encode()  # (half a character can't be saved: a ValueError)
            return [note[:300] for note in notes[:10]]
    except (IndexError, ValueError, RecursionError):
        pass
    return []


def fetch(feed, old, seconds, checks):
    """Downloads one feed. Returns (its new state, a line for the log); raises Bad."""
    end, tries = time.monotonic() + seconds, addresses(feed)
    for i, address in enumerate(tries):
        try:
            return fetch_from(address, feed, old, end - time.monotonic(), checks)
        except Away as e:
            if i + 1 == len(tries):
                raise
            if end - time.monotonic() < 5:  # (the publisher wasn't asked: nothing to note of it)
                raise NoTime(f"{e}, then no time left for the publisher") from e
            print(f"    {feed['id']}: not from our server ({e}), asking the publisher", flush=True)


def checked(part, checks):
    with checks:
        c = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "check", part, today().isoformat()],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if c.returncode:
        raise Refused(f"file: {c.stderr.strip().splitlines()[-1][:200] if c.stderr.strip() else 'check failed'}")
    return json.loads(c.stdout)


def not_again(mark, digest):
    """Raises Refused for a file that broke the import (`mark`) some days ago."""
    if mark and mark["sha256"] == digest and os.environ.get("FORCE") != "1":
        if (today() - dt.date.fromisoformat(mark["on"])).days < RETRY_BROKEN_DAYS:
            raise Refused(f"still the file that broke the import on {mark['on']}: {mark['why']}")


def alone(st):
    """A feed's state as if its file hadn't been joined with later ones."""
    return {**st, **st.get("single", {})}


def about(part, digest, stats, where, headers):
    """What the state says of a file that was accepted."""
    date = dt.datetime.fromtimestamp(os.path.getmtime(part), dt.timezone.utc).date()
    if "acquired" in where:
        # The ZIP's local time can predate Last-Modified by weeks. Keep both it and
        # the download time with this copy, even across a 304 or a failed refresh.
        if stamp := packed_at(part):
            where["written"] = stamp.isoformat(" ")
            date = stamp.date()
    elif not re.search(r"^last-modified:", headers, re.I | re.M):  # (then that is only the day we loaded it)
        if stamp := packed_at(part):
            date = min(date, stamp.date())
    return {**stats, **where, "sha256": digest, "bytes": os.path.getsize(part), "date": date.isoformat()}


def put(part, path, old, good, new, said):
    """Puts a loaded file in its place. Returns the feed's new state (`new` with the file before) and a line for the log."""
    # the file of the last import stays until the next one has worked (broken, imported)
    # (a file without a state is one from before state.json)
    if os.path.exists(path) and (old.get("imported") or not old):
        os.replace(path, path + ".prev")
        new["prev"] = {k: v for k, v in good.items() if k not in ("prev", "alone", "broken", "unjoined", *noted(good))}
        if "lost" in old:  # (if the new one breaks the import: it has waited)
            new["prev"]["lost"] = old["lost"]
    elif "prev" in old:
        new["prev"] = old["prev"]
    os.replace(part, path)
    if os.path.exists(path + ".alone"):
        os.remove(path + ".alone")
    return new, f"new, {new['bytes'] / 1e6:.1f} MB, until {new['last_day']}{said}"


def fetch_from(address, feed, old, seconds, checks):
    path = zip_of(feed["id"])
    end = time.monotonic() + seconds
    url = files = resolve(address, end)
    xml, said, notes = address.startswith("ro-xml:"), "", {}
    later = address.startswith("days:") and " " in url
    if xml:  # (a better converter or a position more makes a new file too)
        made = [sha256(os.path.join(HERE, name))[:12] for name in ("transit-ro-gtfs.py", "transit-ro-stations.csv")]
        url += " " + "-".join(made)
    part, head = path + ".part", path + ".head"
    force = os.environ.get("FORCE") == "1"
    # Whether to ask only for a newer file: only at the address the file came from. A new one
    # (the next timetable year, a newer resource) is a new file, whatever its date: on
    # 10 December 2026, the first Swiss file of 2027 was older than 2026's last.
    version = PASSENGER_FILTERS.get(feed["id"])
    # (of several files that are joined each may have changed)
    same = os.path.exists(path) and old.get("source") == url and old.get("filtered") == version and not force and not later
    # (a server that stops sending fails the feed after 2 min, so its older file is used)
    args = ["--speed-limit", "1000", "--speed-time", "120",
            "--max-time", str(int(seconds)), "--retry-max-time", str(int(seconds)),
            "-o", part, "-D", head, "--remote-time", "-w", "%{http_code}"]
    served = address != feed["url"]
    if same:
        # (our server says the publisher's day, not the time: only the ETag tells two files of a day apart)
        args += [] if served else ["-z", path]
        if old.get("etag"):
            args += ["-H", f"If-None-Match: {old['etag']}"]
    try:
        if xml:
            r, status = romania(files, part, head, same, end), "?"
            if r.returncode:
                raise Bad(f"download: {r.stderr.decode(errors='replace').strip()[-200:] or f'the converter ended with {r.returncode}'}")
            if not same:
                lines = r.stdout.decode(errors="replace").splitlines()
                said = "".join(f"\n        {line[:600]}" for line in lines)
                notes = {"notes": [line[6:300] for line in lines if line.startswith("LOOK: ")]}
        else:
            try:
                status = curl(url.split("#")[0] if later else url, *args).decode()
            except Away as e:
                raise Away(f"download: {e}") from e
        with open(head, encoding="latin-1") as f:
            # (the last answer's headers: those before it are redirects')
            headers = re.split(r"\r?\n\r?\n", f.read().strip())[-1]
        if served and re.findall(r"^x-source:\s*(\S+)\s*$", headers, re.I | re.M) != [feed["url"]]:
            raise Away("download: a file of another address than the list's")
        now = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
        # our server may have asked the publisher some days ago
        confirmed = re.findall(r"^x-confirmed:\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00)\s*$", headers, re.I | re.M)
        if served and confirmed:
            now = min(now, confirmed[0])
        if served:  # (what our server saw when it made the file: Romania's converter)
            said_there = handed_on(headers)
            notes = {"notes": [note for note in said_there if not lost_until(note)]}
            # (its new file waits there)
            if waits := next(filter(lost_until, said_there), None):
                notes["lost"] = waits
        if notes:
            missing = [note for note in notes["notes"] if note.startswith("left out ")]
            if missing and os.path.exists(part) and os.path.getsize(part):
                # a company fewer: the older file is better while it lasts. Tried again tomorrow
                if os.path.exists(path) and not old.get("incomplete") and old.get("last_day", "") >= today().isoformat() and not force:
                    raise Refused(f"incomplete: {'; '.join(missing)}")
            if xml and missing:
                url += " incomplete"
            notes["incomplete"] = bool(missing)
        good = {k: v for k, v in old.items() if k not in ("error", "next", "away", "lost")}
        if not os.path.exists(part) or not os.path.getsize(part):
            if not same:
                raise Away(f"download: HTTP {status} without a file")
            return {**good, "checked": now, **notes}, "not modified"
        etags = re.findall(r"^etag:\s*(.*?)\s*$", headers, re.I | re.M)
        where = {"source": url, "etag": etags[0] if etags else None, "checked": now, **notes}
        if version:
            try:
                filter_passengers(part, feed["id"])
            except (zipfile.BadZipFile, KeyError, ValueError, IndexError, StopIteration, csv.Error) as e:
                raise Refused(f"file: unreadable: {e!r}") from e
            where["filtered"] = version
        digest = sha256(part)
        if os.path.exists(path) and digest == old.get("sha256") and not later:
            return {**good, **where}, "the same file again" + said
        if feed.get("credit_times"):
            where["acquired"] = now
        # Today's file is judged as if there were no later ones, and what is known of it stays as long as it does
        before, stays = alone(old), {k: old[k] for k in ("unjoined",) if k in old}
        if os.path.exists(path) and digest == before.get("sha256"):
            stats, stays = checked(part, checks), {**stays, **{k: old[k] for k in ("broken",) if k in old}}
        else:
            not_again(old.get("broken"), digest)
            stats = checked(part, checks)
            # (a file that stays the same for months was counted then, and only HORIZON days from there)
            if "trips" in before and "single" not in old and os.path.exists(path) \
                    and (today() - dt.date.fromisoformat(before["from"])).days > HORIZON - 3 * COMPARE_DAYS:
                try:
                    before = {**before, **checked(path, checks)}
                except Refused as e:  # (then there is nothing to keep)
                    before, said = {}, f"{said}\n        the older one isn't good any more: {e}"
            # (our server has compared it with the one before, and let it wait there)
            until = today() if served else lost_until(old.get("lost"))
            why = refuse(stats, before if os.path.exists(path) and old.get("trips") else None, today(), until)
            if why:
                raise Waits(stats, f"file: {why}") if why.startswith("starts on") else (
                    Lost if why.startswith("lost ") else Refused)(f"file: {why}")
        if later:
            # They are an extra: whatever is wrong with them or with the joined file, today's comes in alone
            where["source"] = url.split(" ")[0].rsplit("#", 1)[0]
            try:
                joined, all_days, line = join_days(url, part, stats, checks, end)
                not_again(old.get("unjoined"), whole := sha256(joined))
                both = {**where, **stays, "source": url, "single": {**stats, "sha256": digest}}
                if os.path.exists(path) and whole == old.get("sha256"):
                    new, line = {**{k: v for k, v in good.items() if k != "broken"}, **both}, "the same file again" + line
                else:
                    # (the publisher's word on its age is about one of them: the zip has the newest table's)
                    new, line = put(joined, path, old, good, about(joined, whole, all_days, both, ""), line)
                # (in case the joined one breaks the import)
                new["alone"] = {**about(part, digest, stats, where, headers), **stays}
                os.replace(part, path + ".alone")
                return new, line
            except (Bad, OSError) as e:
                said = f"\n        without the next file: {e}"
            if os.path.exists(path) and digest == old.get("sha256"):
                return {**good, **where, **stays}, "the same file again" + said
        return put(part, path, old, good, {**about(part, digest, stats, where, headers), **stays}, said)
    finally:
        shutil.rmtree(part + ".days", ignore_errors=True)
        for f in (part, head):
            if os.path.exists(f):
                os.remove(f)


def download(only):
    feeds = [f for f in active() if not only or f["id"] in only]
    if only - {f["id"] for f in feeds}:
        raise SystemExit(f"not a feed of this region: {' '.join(sorted(only - {f['id'] for f in feeds}))}")
    download_feeds(feeds)


def download_feeds(feeds):
    """Downloads what changed. Returns the ids of the feeds that failed."""
    os.makedirs(FEEDS, exist_ok=True)
    state, lock, known = load_state(), threading.Lock(), hosts()
    end = time.monotonic() + 60 * float(os.environ.get("TRANSIT_DOWNLOAD_MINUTES") or 60)
    # one queue per server with a few workers each, and 8 downloads at once over all of them:
    # a server with hundreds of feeds doesn't hold up the others
    queues = collections.defaultdict(list)
    # (the required and the big ones first: they matter and take longest)
    for f in sorted(feeds, key=lambda f: (not f.get("required"), -state.get(f["id"], {}).get("bytes", 0))):
        queues[server(addresses(f)[0])].append(f)
    slots, checks = threading.BoundedSemaphore(8), threading.BoundedSemaphore(os.cpu_count() or 2)

    def work(queue):
        while True:
            with lock:
                if not queue:
                    return
                feed = queue.pop(0)
                old = state.get(feed["id"], {})
            started = time.monotonic()
            try:
                with slots:
                    left = end - time.monotonic()
                    if left < 5:
                        raise NoTime("download: no time left")
                    new, line = fetch(feed, old, left, checks)
                    new["listed"] = feed["url"]
            except Exception as e:  # noqa: BLE001 (one feed's surprise mustn't end the others)
                new, line = {**old, "error": str(e) if isinstance(e, Bad) else repr(e)}, None
                if not isinstance(e, NoTime):
                    new.pop("away", None)
                if isinstance(e, Away):  # (for the trials of the next day)
                    new["away"] = {"url": feed["url"], "at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), "why": new["error"]}
                # (kept while the publisher is away, not when it has another file now: see follows)
                if isinstance(e, Refused):
                    new.pop("next", None)
                if isinstance(e, Lost):
                    new["lost"] = new["error"]
                if isinstance(e, Waits):
                    new["next"] = {"starts": e.stats["first_day"], "departs": departs(e.stats), "full": starts_fully(e.stats, alone(old)),
                                   "seen": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")}
            with lock:
                state[feed["id"]] = {**noted(old), **new}
                save_state(state)
                print(f"    {feed['id']}: {line or 'FAILED: ' + new['error']} ({time.monotonic() - started:.0f} s)", flush=True)

    threads = [threading.Thread(target=work, args=(queue,))
               for name, queue in queues.items()
               for _ in range(min(len(queue), known.get(name, {}).get("downloads", 2)))]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    look_for_trips(feeds, state)
    failed = [f["id"] for f in feeds if state[f["id"]].get("error")]
    print(f"==> {len(feeds)} feeds: {len(feeds) - len(failed)} up to date, {len(failed)} failed")
    return failed


# --- the files our server passes on ---------------------------------------------------------


def pack(src, out, date):
    """A feed's file after transit-prepare-feed.py, as a zip that is the same for the same input.
    Returns the names of the tables that this changed."""
    folder = out + ".d"
    try:
        subprocess.run([sys.executable, "-I", os.path.join(HERE, "transit-prepare-feed.py"), src, folder], check=True)
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
            for name in sorted(os.listdir(folder)):
                info = zipfile.ZipInfo(name, (*map(int, date.split("-")), 0, 0, 0))
                info.compress_type, info.external_attr = zipfile.ZIP_DEFLATED, 0o644 << 16
                with open(os.path.join(folder, name), "rb") as f, z.open(info, "w", force_zip64=True) as to:
                    shutil.copyfileobj(f, to, 1 << 20)
        with zipfile.ZipFile(src) as a, zipfile.ZipFile(out) as b:
            was = {i.filename: i.CRC for i in a.infolist()}
            return [i.filename for i in b.infolist() if was.get(i.filename) != i.CRC]
    finally:
        shutil.rmtree(folder, ignore_errors=True)
        shutil.rmtree(folder + ".part", ignore_errors=True)


def serve():
    """On our server, daily before the import (owm-transit-fetch.timer): loads the feeds marked `fetch`
    from their publishers, with the same checks as the import's download, into data/transit/served.
    What the transit service gives out is in its folder public: files.json, the list of the files with
    their source and licence, and <id>.<hash>.zip. A file that couldn't be loaded today stays as it is
    with the day it was last confirmed; the service stops giving it out after a few days
    (apps/transit/src/timetables.ts). Also feeds that are off: the pull request that turns one on is
    tested with its file. Exit 1 when one failed."""
    global FEEDS, STATE
    os.environ.pop("TRANSIT_SERVED_FROM", None)
    FEEDS = os.path.join(ROOT, "data/transit/served")
    STATE = os.path.join(FEEDS, "state.json")
    public = os.path.join(FEEDS, "public")
    os.makedirs(public, exist_ok=True)
    # (those that only need a copy first: preparing the others takes longer)
    feeds = sorted((f for f in listed() if f.get("fetch")), key=lambda f: PASSED_ON[f["licence"]] != "whole")
    failed = download_feeds(feeds)
    marked = {f["id"]: PASSED_ON[f["licence"]] for f in feeds}
    try:
        with open(os.path.join(public, "files.json"), encoding="utf-8") as f:
            # (only what was made the way the licence is read today)
            entries = {e["id"]: e for e in json.load(f)
                       if e["id"] in marked and "sha256" in e and e.get("how") == marked[e["id"]]}
    except (FileNotFoundError, ValueError, TypeError, KeyError):
        entries = {}

    def write_list():
        with open(os.path.join(public, "files.json.part"), "w", encoding="utf-8") as f:
            json.dump(list(entries.values()), f, ensure_ascii=False, indent=1)
        os.replace(os.path.join(public, "files.json.part"), os.path.join(public, "files.json"))

    def file_of(e):
        return f"{e['id']}.{e['sha256']}.zip"

    write_list()
    state = load_state()
    for f in feeds:
        fid, st, how = f["id"], state.get(f["id"], {}), PASSED_ON[f["licence"]]
        # (what was lost also when the publisher is away since, or the wait is over: the import may ask the publisher)
        seen = [*filter(None, [st.get("lost")]), *st.get("notes", [])]
        src, part = zip_of(fid), os.path.join(public, f"{fid}.part")
        if not os.path.exists(src) or "sha256" not in st:
            continue
        old = entries.get(fid)
        # (what the public file was made from: a new file, or a new way of preparing it)
        made = st["sha256"] if how == "whole" else f"{st['sha256']} {sha256(os.path.join(HERE, 'transit-prepare-feed.py'))}"
        changes = "none"
        if f["url"].startswith("ro-xml:"):
            by = "; ".join(f"{p['credit']} ({LICENCES[p['licence']][0]})" for p in f.get("positions", []))
            changes = ("converted from the publisher's XML to GTFS by OpenWebMap (scripts/data/transit-ro-gtfs.py), some trains "
                       f"left out; the stations' positions are by {by}, some of them corrected by OpenWebMap")
        try:
            if old and old.get("made") == made and os.path.exists(os.path.join(public, file_of(old))):
                about = {**{k: old[k] for k in ("sha256", "bytes", "changes")}, **({"changes": changes} if how == "whole" else {})}
            else:
                if how == "whole":
                    shutil.copyfile(src, part)
                else:
                    changed = pack(src, part, st["date"])
                    if not changed:
                        raise Bad("nothing in it was processed, and its licence is only for processed data")
                    changes = f"processed by OpenWebMap (scripts/data/transit-prepare-feed.py), changed: {', '.join(changed)}"
                about = {"sha256": sha256(part), "bytes": os.path.getsize(part), "changes": changes}
                os.replace(part, os.path.join(public, file_of({"id": fid, **about})))
            name, text = LICENCES[f["licence"]]
            entries[fid] = {
                "id": fid, "how": how, "made": made, **about,
                "publisher": f["credit"], "source": st.get("listed") or f["url"], "sourcePage": f.get("credit_url") or f["licence_at"],
                "licence": name, "licenceUrl": text, "licenceReadAt": f["licence_at"],
                "fileOf": st["date"], "confirmed": st["checked"],
                # (the import's report names them: nobody reads this server's log)
                # (short: they go into a header. A company that is missing first: the import keeps its older file then)
                **({"notes": [n[:300 if lost_until(n) else 150] for n in sorted(seen, key=lambda n: not n.startswith("left out "))[:5]]}
                   if seen else {}),
            }
            # (after each feed: one that takes all the time or memory doesn't stop the others')
            write_list()
        except (Bad, OSError, subprocess.CalledProcessError, zipfile.BadZipFile) as e:
            print(f"    {fid}: FAILED: {e}", flush=True)
            failed.append(fid)
    # what is on the list, and the publishers' files of the marked feeds. Nothing else stays
    write_list()  # (if that isn't possible, the files of the older list must stay: it ends here)
    keep = {"files.json", *map(file_of, entries.values())}
    for name in os.listdir(public):
        if name not in keep and os.path.isfile(os.path.join(public, name)):
            os.remove(os.path.join(public, name))
    for name in os.listdir(FEEDS):
        if ".gtfs.zip" in name and name.split(".")[0] not in marked:
            os.remove(os.path.join(FEEDS, name))
    print(f"==> {len(entries)} files to pass on")
    return 1 if failed else 0


def share_transfers(out):
    """After an import: for each feed in use that is marked `share_transfers`, its transfers.txt with the times
    to change that this timetable has (transit-transfer-times.py), and files.json with their source and licence.
    The folder goes to the server with the timetable, and the transit service gives them out like the files of
    `serve` (apps/transit/src/timetables.ts). One that can't be written is left out: an import doesn't
    fail for it, and no older one stays, whose times would be others."""
    shutil.rmtree(out, ignore_errors=True)
    state, entries = load_state(), []
    for f in active():
        if not f.get("share_transfers") or not os.path.exists(zip_of(f["id"])):
            continue
        fid, st, part = f"{f['id']}-transfers", state.get(f["id"], {}), os.path.join(out, "part")
        os.makedirs(out, exist_ok=True)
        try:
            subprocess.run([sys.executable, "-I", os.path.join(HERE, "transit-transfer-times.py"), zip_of(f["id"]), part], check=True)
            name, text = LICENCES[f["licence"]]
            entry = {
                "id": fid, "sha256": sha256(part), "bytes": os.path.getsize(part),
                "changes": "OpenWebMap: times to change (min_transfer_time) rounded up to whole minutes, longer where a stop or the walk "
                           "needs more (scripts/data/transit-transfer-times.py)",
                "publisher": f["credit"], "source": st.get("listed") or f["url"], "sourcePage": f.get("credit_url") or f["licence_at"],
                "licence": name, "licenceUrl": text, "licenceReadAt": f["licence_at"],
                "fileOf": st["date"], "confirmed": st["checked"],
            }
            os.replace(part, os.path.join(out, f"{fid}.{entry['sha256']}.txt"))
            entries.append(entry)
        except (OSError, subprocess.CalledProcessError, KeyError) as e:
            print(f"    {f['id']}: its times to change could not be written: {e!r}", flush=True)
            if os.environ.get("GITHUB_ACTIONS"):
                print(f"::warning::the times to change of {f['id']} could not be written")
            if os.path.exists(part):
                os.remove(part)
    if entries:
        with open(os.path.join(out, "files.json"), "w", encoding="utf-8") as f:
            json.dump(entries, f, ensure_ascii=False, indent=1)


def message_fields(b):
    """(number, value) of a protobuf message's fields: bytes, or a number."""
    i = 0

    def number():
        nonlocal i
        n = shift = 0
        while True:
            c = b[i]
            i += 1
            n |= (c & 127) << shift
            shift += 7
            if c < 128:
                return n
    while i < len(b):
        key = number()
        kind = key & 7
        if kind == 0:
            yield key >> 3, number()
        elif kind == 2:
            size = number()
            if i + size > len(b):
                raise ValueError("cut off")
            yield key >> 3, b[i:i + size]
            i += size
        elif kind in (1, 5):
            i += 8 if kind == 1 else 4
        else:
            raise ValueError("not a protobuf message")


def first_trip(message):
    """The first entity of a GTFS-RT message that is about a trip, or None: a trip's delays, a vehicle
    on a trip, or a notice for one. Raises ValueError or IndexError if it isn't such a message."""
    header = False
    for n, entity in message_fields(message):
        header |= n == 1
        for kind, part in message_fields(entity) if n == 2 else ():
            if (kind == 3 or kind == 4 and any(k == 1 for k, _ in message_fields(part))
                    or kind == 5 and any(k == 5 and any(j == 4 for j, _ in message_fields(about))
                                         for k, about in message_fields(part))):
                # (the publisher's own text, for our log and report)
                return re.sub(r"[^\w.:-]", "_", dict(message_fields(entity)).get(1, b"").decode(errors="replace"))[:80] or "?"
    if not header:
        raise ValueError("no GTFS-RT message")
    return None


def look_for_trips(feeds, state):
    """Reads the realtime of the feeds that are merged although they have some (rt_trips), and notes it
    if a message names a trip, until the list no longer says so. An answer that can't be read changes
    nothing, but the first day of that is noted too: see unread."""
    for f in feeds:
        st = state.setdefault(f["id"], {})
        if f.get("rt_trips") is not False and any(k in st for k in NOTED_RT):
            for k in NOTED_RT:
                st.pop(k, None)
            save_state(state)
        failed = False
        for url in realtime(f) if f.get("rt_trips") is False and not names_trips(f, state) else ():
            try:
                entity = first_trip(get(url))
            except (Bad, ValueError, IndexError, AttributeError, TypeError) as e:
                print(f"    {f['id']}: couldn't look for trips in its realtime: {e}")
                failed = True
                continue
            if entity:
                st["rt_names_trips"] = f"{today()}: {entity} in {url}"
                save_state(state)
                print(f"    {f['id']}: ITS REALTIME NAMES A TRIP ({entity}), its trips aren't merged any more")
                break
        if failed and "rt_unread" not in st:
            st["rt_unread"] = today().isoformat()
            save_state(state)
        elif not failed and st.pop("rt_unread", None):
            save_state(state)


# --- after the import ---------------------------------------------------------------------


def broken(fid, why):
    feed = next(f for f in active() if f["id"] == fid)
    state = load_state()
    st, path = state.get(fid, {}), zip_of(fid)
    mark = {"sha256": st.get("sha256") or sha256(path), "on": today().isoformat(), "why": why[:300]}
    stays = {**noted(st), **{k: st[k] for k in ("away", "unjoined") if k in st}}
    if "alone" in st and os.path.exists(path + ".alone"):  # (joined with the next one: today's may work)
        os.replace(path + ".alone", path)
        state[fid] = {**stays, **st["alone"], **({"prev": st["prev"]} if "prev" in st else {}), "unjoined": mark,
                      "error": f"import: with the next file: {mark['why']}"}
        print(f"==> {fid}: joined with the next file it breaks the import ({mark['why']}): only today's file")
    elif "prev" in st and os.path.exists(path + ".prev"):
        os.replace(path + ".prev", path)
        state[fid] = {**stays, **st["prev"], "broken": mark, "error": f"import: {mark['why']}"}
        print(f"==> {fid}: the new file breaks the import ({mark['why']}): back to the file before")
    elif feed.get("required"):
        print(f"==> {fid} breaks the import ({mark['why']}), and there is no older file of it. It is required: import stopped",
              file=sys.stderr)
        return 1
    else:
        os.remove(path)
        # (its size stays, see watched)
        state[fid] = {**stays, "busiest": busiest(st), "broken": mark, "error": f"import: {mark['why']}"}
        print(f"==> {fid} breaks the import ({mark['why']}): left out")
    save_state(state)
    return 0


def found(what):
    """What the import found of this (FOUND): feed → (how many, its line for the report). Written by import-transit.sh
    from what transit-prepare-feed.py (11., 12.) says."""
    try:
        with open(os.path.join(ROOT, f"data/transit/build/{what}.md"), encoding="utf-8", errors="replace") as f:
            return {m[1]: (int(m[2]), m[0]) for m in re.finditer(r"^- \*\*(\S+)\*\*: (\d+) .*$", f.read(), re.M)}
    except FileNotFoundError:
        return {}


def imported():
    state, now = load_state(), {what: found(what) for what in FOUND}
    for f in active():
        if os.path.exists(zip_of(f["id"])):
            st = state.setdefault(f["id"], {})
            st["imported"] = True
            for what, those in now.items():
                # [day, how many, how many there were in the last import before that day]
                day, was, before = st.get(what, (None, None, None))
                st[what] = [today().isoformat(), those.get(f["id"], (0,))[0], before if day == today().isoformat() else was]
            for kept in ("prev", "alone"):
                st.pop(kept, None)
                if os.path.exists(f"{zip_of(f['id'])}.{kept}"):
                    os.remove(f"{zip_of(f['id'])}.{kept}")
    save_state(state)


def required():
    missing = [f["id"] for f in active() if f.get("required") and not os.path.exists(zip_of(f["id"]))]
    if missing:
        print(f"no file of a required feed: {' '.join(missing)} (TRANSIT_COUNTRIES or TRANSIT_ONLY_FEEDS imports fewer)",
              file=sys.stderr)
    return 1 if missing else 0


def listed_in(before):
    """The feeds and addresses of another branch's list ("shell")."""
    with open(before, encoding="utf-8") as f:
        old = {tuple(line[5:].split("|")[:2]) for line in f if line.startswith("feed ")}
    if not old:
        raise SystemExit(f"{before}: no feeds")
    return old


def from_there(feed, st):
    """Whether a stored file came from the address the list has now."""
    if st.get("filtered") != PASSENGER_FILTERS.get(feed["id"]):
        return False
    if "listed" in st:
        return st["listed"] == feed["url"]
    # (stored before that was noted, 2026-12-26: `source` is the address after resolve, or our server's)
    resolved = feed.get("fetch") or "{" in feed["url"] or re.match(r"(index|page|days|ckan|udata|saved|dcat|ro-xml):", feed["url"])
    return bool(resolved) or st.get("source") in (None, feed["url"])


def store_format(folder):
    with open(os.path.join(folder, "transit-store.py"), encoding="utf-8") as f:
        found = re.search(r"^FORMAT\b.*", f.read(), re.M)
    number = found and re.match(r"FORMAT\s*=\s*(\d+)\s*(#|$)", found[0])
    if found and not number:
        raise SystemExit(f"{folder}/transit-store.py: {found[0]!r} isn't FORMAT = a number")
    return int(number[1]) if number else 1


def trial(before, base):
    """The download of a trial import (a pull request's, a branch's). It starts from the files of the last
    daily import (transit-store.py) and asks no publisher about them: on 2026-12-26 some ten trials
    loaded all 473 feeds anew, and Serbia's portal answered 403 in the end. Our own check runs over
    every stored file all the same, as a change of it can refuse files that were good before.
    A publisher who gave the daily import no file isn't asked for a day either: every push would knock
    again at a door that was just closed. It is, also for a feed with a stored file, when the branch changes
    the feed's line in the list (that may be the repair), or with TRANSIT_ASK_AGAIN."""
    # (the files were restored with the script of `base`, main's: see transit-import.yml)
    theirs, ours = store_format(base), store_format(HERE)
    if theirs != ours:
        raise SystemExit(f"this branch's scripts need format {ours} of the stored files, but a trial restores them with main's "
                         f"transit-store.py, which makes format {theirs}. " + (
                             "Merge main into this branch" if theirs > ours else
                             "Bring the change of transit-store.py into main first, in a pull request of its own that can read both"))
    old, state = listed_in(before), load_state()
    if not state:
        raise SystemExit("the files of the last daily import aren't here, and a trial doesn't load every feed anew. Was the "
                         "daily import storing them just now? Then run the job again. A pull request of a fork "
                         "can't read them: start this workflow on a branch of the repository instead")
    with open(os.path.join(base, "transit-feeds.jsonl"), encoding="utf-8") as f:
        lines = {feed["id"]: feed for feed in map(json.loads, filter(str.strip, f))}
    kept, load, refused = [], set(), {}
    for f in active():
        fid, st, there = f["id"], state.get(f["id"], {}), os.path.exists(zip_of(f["id"]))
        mains = (fid, f["url"]) in old
        # (who gave the last daily import no file: download_feeds)
        away = st.get("away") if mains and st.get("away", {}).get("url") == f["url"] else None
        why = None
        if away and dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(away["at"]) < dt.timedelta(days=1):
            why = f"noted by the import at {away['at'][:16].replace('T', ' ')} UTC: {away['why']}"
        if away and (f != lines.get(fid) or os.environ.get("TRANSIT_ASK_AGAIN")):
            load.add(fid)
        # (the stored file can be older than main's address)
        elif why or mains and there and from_there(f, st):
            if there:
                kept.append(fid)
            if why:
                refused[fid] = f"not asked, {why}"
        else:
            load.add(fid)

    # (so nobody takes a green trial as proof that a publisher answers, or for its newest file. Before
    # anything can fail)
    days = {fid: (state.get(fid, {}).get("checked") or "?")[:10] for fid in kept}
    newest = max(days.values(), default="?")
    older = [f"{fid} ({day})" for fid, day in days.items() if day != newest]
    said = (f"This trial asks only for these feeds: {', '.join(f['id'] for f in active() if f['id'] in load) or 'none'}. "
            f"The other {len(kept)} are stored files of the daily import, last confirmed on {newest}"
            + (f", but {', '.join(older)}" if older else "") + ".\n"
            + "".join(f"\n{fid}: {why}\n" for fid, why in refused.items()))
    print(f"==> {said}", flush=True)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(said + "\n")

    was = {fid: state.get(fid, {}).get("sha256") for fid in load}
    if load:  # (none would mean all)
        download(load)
        state = load_state()
    # (one that was asked for can still have its stored file)
    same = [fid for fid in load if os.path.exists(zip_of(fid)) and state[fid].get("sha256") == was[fid]]

    def again(fid):
        c = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "check", zip_of(fid), today().isoformat()],
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        return ((c.stderr.strip().splitlines() or ["check failed"])[-1][:200]) if c.returncode else None

    with concurrent.futures.ThreadPoolExecutor(os.cpu_count() or 2) as pool:
        for fid, why in zip(kept + same, pool.map(again, kept + same)):
            st = state.setdefault(fid, {})
            if fid not in load:  # (what went wrong in the daily import isn't this branch's fault)
                st.pop("error", None)
            if why:
                st["error"] = f"import: the stored file doesn't pass our check any more: {why}"
                print(f"    {fid}: {st['error']}")
    for fid in refused.keys() - set(kept):  # (for the report)
        state[fid]["error"] = refused[fid]
    save_state(state)


def new(before):
    """A feed that main already has comes from its last good file when a publisher is away for a day.
    A new one is left out, and the apps promise a timetable that isn't there: on 2026-12-26 GitHub's
    runners couldn't load Warsaw's file at all, from anywhere else it came."""
    old = listed_in(before)
    state, added = load_state(), [f["id"] for f in active() if (f["id"], f["url"]) not in old]
    # A file that loaded, but that our scripts or MOTIS couldn't take: the import goes on without the
    # feed, or from its zip as it is, with only a warning in the log. On 2026-12-26 a change of
    # transit-prepare-feed.py did that to Belgrade's two feeds, and every check was green.
    with open(os.path.join(ROOT, "data/transit/build/config.yml"), encoding="utf-8") as f:
        paths = re.findall(r"^ +path: /transit/(?:(feeds)|build/feeds)/(\S+?)(?:\.gtfs\.zip)?$", f.read(), re.M)
    if not paths:
        raise SystemExit("the import's config.yml names no feeds")
    bad = {fid: "could not be unpacked, imported from its zip" for as_zip, fid in paths if as_zip}
    for f in active():
        # (no zip at all is mostly a page of the publisher's instead of the file)
        why = re.match(r"import: (.*)|file: (unreadable: (?!BadZipFile).*)", state.get(f["id"], {}).get("error", ""), re.S)
        if why:
            bad[f["id"]] = why[1] or why[2]
    # (an error although there is a file: the one of its address before)
    missing = [fid for fid in added if fid not in bad
               and (not os.path.exists(zip_of(fid)) or state.get(fid, {}).get("error"))]
    for fid in missing:
        print(f"{fid} is new or has a new address, and didn't load: {state.get(fid, {}).get('error', 'not downloaded')}", file=sys.stderr)
    print(f"{len(added) - len(missing)} of {len(added)} new feeds loaded")
    if missing:
        print("Was a publisher only away for a moment? Then run the job again.")
    for fid, why in sorted(bad.items()):
        print(f"{fid} loaded, but the import had trouble with it: {why}", file=sys.stderr)
    if bad:
        print("Did main's last import have a problem with it too (its summary and log)? Then it is the publisher's file, not this pull request.")
    return 1 if missing or bad else 0


def busiest(st):
    """A feed's trips on the busiest day of its file, or of the last one when it has none now."""
    return max(st.get("trips") or [st.get("busiest", 0)])


def watched(feed, feeds, st):
    """Whether somebody should look when this feed is missing or runs out: a country's main file, one
    whose max_age_days says so, a big one, or the only one of its country. Otherwise the apps would go
    on saying that they have a city's departures, and nobody would notice that there are none."""
    # (a publisher that is away or late isn't the fault of a trial import. What that breaks itself: see new)
    if feed.get("required") or os.environ.get("TRANSIT_TRIAL") == "1":
        return bool(feed.get("required"))
    return ("max_age_days" in feed or busiest(st) >= WATCHED_TRIPS
            or sum(f["country"] == feed["country"] for f in feeds) == 1)


def report(out):
    """Prints the report (Markdown). Exit 1 when somebody should look: a feed that is watched
    is missing, was made with something to look at (romania), has ended or is about to, or its last confirmed copy is too old, or more
    than 5 % of the feeds (at least 4) failed, or one is merged although its realtime names trips or couldn't be read for days, or
    one suddenly has many stops in a wrong place, or a new file has lost several days' trips. With `out` also writes, next to the import's data:
        .stale-feeds   the ids to look at, for the box's monitor (none: no file)
        feeds.json     the feeds imported and their realtime, for the credits page (apps/transit/src/credits.ts)
        report.md      this report, which the box's log repeats
    """
    day, state = today(), load_state()
    feeds, look, failed, credits, live, table, named, blind = active(), [], [], [], [], [], [], []
    for f in feeds:
        fid = f["id"]
        st, there = state.get(fid, {}), os.path.exists(zip_of(fid))
        confirmed = (st.get("checked") or "")[:10] or (
            dt.date.fromtimestamp(os.path.getmtime(zip_of(fid))).isoformat() if there else "")
        last = st.get("last_day", "9999") if there else "9999"
        ended = last < day.isoformat()
        renewed = follows(f, st, day)
        # (files for a few days by plan: Poznań's next one often comes on the evening of the last day, so
        # only one that has ended is a reason to look)
        quiet = renewed or f["url"].startswith(("days:", "since:"))
        ending = not ended and not quiet and last < (day + dt.timedelta(days=ENDS_NOW_DAYS)).isoformat()
        notes = st.get("notes", []) if there else []
        fading = there and not ended and not quiet and runs_out(st, day) is not None
        look_at, waits = watched(f, feeds, st), lost(st) if there else None
        # (a next file that came lately says as much as this one confirmed again)
        heard = max(confirmed, st["next"]["seen"][:10]) if renewed and "next" in st else confirmed
        if look_at and (not there or ended or ending or fading or notes
                        or (day - dt.date.fromisoformat(heard)).days > f.get("max_age_days", 7)):
            look.append(fid)
        # (whatever its size: a trip to work that isn't there any more, and the older file stays only some days)
        elif waits and os.environ.get("TRANSIT_TRIAL") != "1":
            look.append(fid)
        if names_trips(f, state):
            named.append(fid)
        if unread(f, state):
            blind.append(fid)
        # (a next file that waits for its day is no failure: on 31 December dozens can do)
        if st.get("error") and not (renewed and st["error"].startswith("file: starts on")):
            failed.append(fid)
        # (our server hands its last file on for some days: for the import that is no failed download.
        # A trial import has yesterday's files, and asked nobody)
        silent = f.get("fetch") and there and not st.get("error") and st.get("checked") and os.environ.get("TRANSIT_TRIAL") != "1" and (
            dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(st["checked"]) > dt.timedelta(days=1))
        if st.get("error") or silent or not there or ended or (ending or fading) and look_at or notes or waits:
            uses = "left out" if not there else f"file of {st.get('date') or confirmed}, last confirmed {confirmed}"
            why = [st.get("error"), waits if waits != st.get("error") else None,
                   f"the publisher hasn't confirmed it to our server since {st['checked'][:16].replace('T', ' ')} UTC (its last day: {last})" if silent else None,
                   f"ended on {last}" if ended else f"ends on {last}" if ending else "most trips end within days" if fading else None, *notes]
            why = "; ".join(w for w in why if w) or "not downloaded"
            table.append(f"| {fid} | {uses} | {why.replace('|', '/')} |")
        if there:
            name, licence_url = LICENCES.get(f.get("licence"), (f.get("licence"), f.get("licence_at")))
            # Tomorrow's timetable may go live before the transit service is updated. An older
            # credits page only knows "credit", newer ones show a translated notice separately.
            credit = f.get("credit") or fid
            if f.get("notice"):
                credit += " — " + f["notice"]
            if f.get("credit_times") and st.get("acquired"):
                if st.get("written"):
                    credit += f" — ZIP: {st['written']}"
                credit += f" — pobrano: {st['acquired']}"
            credits.append({"id": fid, "country": f["country"], "credit": credit, "url": f.get("credit_url"),
                            "licence": name, "licenceUrl": licence_url, "updated": st.get("date") or confirmed})
        for p in f.get("positions", []) if there else []:
            name, licence_url = LICENCES[p["licence"]]
            live.append({"id": fid, "country": f["country"], "credit": p["credit"], "url": p["credit_url"], "licence": name,
                         "licenceUrl": licence_url, "positions": True})
        if there and realtime(f):
            name, licence_url = LICENCES[f["rt_licence"]]
            live.append({"id": fid, "country": f["country"], "credit": f.get("rt_credit") or f.get("credit") or fid,
                         "url": f.get("rt_licence_at") or f.get("licence_at"), "licence": name, "licenceUrl": licence_url,
                         "realtime": True})
    # (not a fault: many publishers renew their files days before the end)
    soon = sorted((state[f["id"]]["last_day"], f["id"]) for f in feeds if os.path.exists(zip_of(f["id"]))
                  and day.isoformat() <= state.get(f["id"], {}).get("last_day", "")
                  < (day + dt.timedelta(days=ENDS_SOON_DAYS)).isoformat())
    # (nor is this: Dinan's buses have no trips in their file for the two weeks after the holidays)
    empty = []
    for f in feeds:
        st = state.get(f["id"], {})
        gap = os.path.exists(zip_of(f["id"])) and empty_days(st, day)
        if gap:
            since, again = gap
            empty.append((since, f"{f['id']} ({'none now' if since == day else f'from {since}'}"
                                 f"{f', again from {again}' if again else ''})"))
    many = len(failed) > max(3, math.floor(len(feeds) * 0.05))
    if many:
        look = sorted({*look, *failed})
    lines = {what: {fid: line for fid, (_, line) in found(what).items() if os.path.exists(zip_of(fid))} for what in FOUND}
    jumped = []
    for what, those in lines.items():
        for f in feeds:
            _, many_now, was = state.get(f["id"], {}).get(what, (None, 0, None))
            if f["id"] in those and was is not None and many_now > max(100, 2 * was):
                jumped.append((f["id"], what, many_now, was))
    look += [fid for fid in named + blind if fid not in look]
    if os.environ.get("TRANSIT_TRIAL") != "1":  # (not a pull request's fault)
        look += [fid for fid in dict.fromkeys(j[0] for j in jumped) if fid not in look]
    text = f"Timetables of {day}: {len(credits)} of {len(feeds)} feeds imported, {len(failed)} failed today.\n"
    if look:
        text += f"\n**Look at:** {' '.join(look)}" + (" (many failed at once)\n" if many else " (required or watched, or a new file that has lost days)\n")
    for fid in named:
        text += (f"\n**{fid}: its realtime names a trip**, against `rt_trips` in transit-feeds.jsonl. Its trips aren't merged any more, "
                 f"which takes more memory. Take that field out ({state[fid]['rt_names_trips']}).\n")
    for fid in blind:
        text += (f"\n**{fid}: its realtime couldn't be read since {state[fid]['rt_unread']}**, so nobody would notice if it names trips now. "
                 "Then they mustn't be merged: look, and take `rt_trips` out of transit-feeds.jsonl if it does.\n")
    for fid, what, many_now, was in jumped:
        text += (f"\n**{fid}: {many_now} {FOUND[what][0]}, {was} in the import before.** Its new file has {FOUND[what][1]}: "
                 "look at its line below.\n")
    if soon:
        text += (f"\n**Files that end within {ENDS_SOON_DAYS} days**, with no departures after that unless the publisher has a new one: "
                 + ", ".join(f"{fid} ({last})" for last, fid in soon) + "\n")
    if empty:
        text += (f"\n**Files that go on but have no trips for {EMPTY_DAYS} days or more**, so no departures then: "
                 + ", ".join(line for _, line in sorted(empty)) + "\n")
    if table:
        text += "\n| Feed | In the import | Problem |\n|---|---|---|\n" + "\n".join(table) + "\n"
    for what, those in lines.items():
        if those:
            text += f"\n**{FOUND[what][2]}**, for their publishers:\n\n" + "\n".join(those.values()) + "\n"
    print(text, end="")
    if out:
        stale = os.path.join(out, ".stale-feeds")
        if look:
            with open(stale, "w", encoding="utf-8") as f:
                f.write("\n".join(look) + "\n")
        elif os.path.exists(stale):
            os.remove(stale)
        with open(os.path.join(out, "feeds.json"), "w", encoding="utf-8") as f:
            json.dump(credits + live, f, ensure_ascii=False, indent=0)
        with open(os.path.join(out, "report.md"), "w", encoding="utf-8") as f:
            f.write(text)
    return 1 if look else 0


def main(argv):
    command, args = (argv[0] if argv else ""), argv[1:]
    if command == "shell":
        shell()
    elif command == "publishers":
        publishers()
    elif command == "download":
        download(set(args))
    elif command == "broken" and len(args) == 2:
        return broken(*args)
    elif command == "serve" and not args:
        return serve()
    elif command == "imported":
        imported()
    elif command == "required":
        return required()
    elif command == "trial" and len(args) == 2:
        trial(*args)
    elif command == "new" and len(args) == 1:
        return new(args[0])
    elif command == "transfers" and len(args) == 1:
        share_transfers(args[0])
    elif command == "report" and len(args) <= 1:
        return report(args[0] if args else None)
    elif command == "check" and len(args) == 2:  # (its own process per file: see fetch)
        try:
            print(json.dumps(check(args[0], dt.date.fromisoformat(args[1]))))
        except (Bad, OSError, EOFError, ValueError, KeyError, csv.Error, zipfile.BadZipFile, NotImplementedError, RuntimeError) as e:
            print(e if isinstance(e, Bad) else f"unreadable: {e!r}", file=sys.stderr)
            return 1
        except Exception as e:  # noqa: BLE001 (zlib.error and whatever a damaged zip brings)
            print(f"unreadable: {e!r}", file=sys.stderr)
            return 1
    else:
        print(__doc__, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
