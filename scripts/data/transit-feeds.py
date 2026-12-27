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
    transit-feeds.py trial FILE         a trial import's download: only the feeds that aren't in FILE (see
                                        new) or have no stored file. The others' stored files are only
                                        checked again
    transit-feeds.py new FILE           a pull request's import: exit 1 when a feed that isn't in FILE
                                        (the "shell" output of the branch before), or has another
                                        address there, has no file, or when any feed's file loaded
                                        but couldn't be read or unpacked, or broke the import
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
    positions     who the stops' positions are from when it isn't the publisher: [{credit, credit_url,
                  licence}], named on the credits page too
    required      a country's main file. The import doesn't run without it, and is reported as failed
                  once its last confirmed copy is older than max_age_days. Of a trip that is in two
                  files its copy stays, unless the other one allows more
    max_age_days  (7). Without `required`: the import runs without the feed, and only reports it
    drop_agencies operators left out of the import: another feed has them
    replaces      {feed id: operators}: left out of that feed while this one is used, because
                  this file has their trips too. Once this one is missing, hasn't begun,
                  ends within REPLACES_DAYS or loses most of its trips within days, the
                  other feed's are back
    replaces_lines {feed id: ["LINE@operator"]}: the same for one line of an operator
    only_agencies the only operators imported: a region's collection for the networks without a
                  feed of their own. A network it names otherwise one day is missing then
    rail_class    what its plain rail (route_type 2, regional for MOTIS) is instead: a GTFS
                  route_type for all of it ("101": high-speed), "sncf": by the product in
                  SNCF's stop ids, or "numbers": by the trains' numbers, "RJX 662"
                  (transit-prepare-feed.py, 3.)
    rail_lines    the class of single lines, and a better name for one: "F4=102,rail=2 Irish Rail", or of
                  all that are a class and a train's number: "Ex #=102"
    rail_name     the line name of the trains rail_class classes, where the file has none that
                  people know
    bus_class     the same for its plain buses (route_type 3): "200" for coaches, which are
                  otherwise local transport
    bus_lines     the class of single lines that are plain buses in the file: "28E=0" (a tram), "53E=7"
                  (a funicular)
    headsigns     "none": they are codes, MOTIS shows the last stop instead
    trip_transfers "drop": its transfers between two trips would change the time to change for
                  everybody (transit-prepare-feed.py, 6.)
    filler_transfer    the seconds it gives as the time to change whatever the stop; shorter between
                  bus poles next to each other (transit-prepare-feed.py, 8.)
    not_in        another feed of the same publisher, with the same stop ids: trips that are whole in
                  that one, for all their passengers, are left out here, while it's good enough to
                  replace them (see replaces)
    not_in_m      with not_in, when that feed is another publisher's, whose stops have other ids: a
                  station is the same one at most this many metres away. Only its trains are compared
    rt            its realtime feeds (GTFS-RT), fetched by apps/transit/src/realtime.ts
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
at once (2) and `rt_gap_s`, the seconds between two realtime requests (without it a minute
shared among the server's feeds, see apps/transit/src/realtime.ts).

Environment:
    TRANSIT_COUNTRIES         countries instead of TIMETABLES in regions.sh ("de nl")
    TRANSIT_ONLY_FEEDS        exactly these feeds, also ones that are off (for trials)
    TRANSIT_FEEDS_FILE        another list
    TRANSIT_SERVED_FROM       where the feeds with `fetch` are asked for first, before the publisher
                              (the import's workflow: our server's /api/transit/v1/timetables)
    TRANSIT_DOWNLOAD_MINUTES  the whole download's time (60); what isn't done by then keeps its
                              older file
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
    "HR-OD-1.0": ("Otvorena dozvola", "https://data.gov.hr/otvorena-dozvola"),
    "RS-SODL": ("SODL", "https://data.gov.rs/sr/terms/"),
    "Straeto-open-data": ("Strætó open data", "https://www.straeto.is/en/open-data"),
    "CRTM-open-data": ("CRTM open data", "https://www.crtm.es/licencia-de-uso"),
    # the city's transport authority allows every use, changes and showing it to others included
    "ZTM-Warszawa-open-data": ("ZTM open data", "https://www.ztm.waw.pl/pliki-do-pobrania/dane-rozkladowe/"),
    # "an open licence, for commercial use too, if the source is named", without a name of its own
    "Lodz-open-data": ("open data", "https://otwarte.miasto.lodz.pl/"),
    # the same, and the day of the file and that we processed it: both on the credits page
    "ZTM-Poznan-open-data": ("open data", "https://www.ztm.poznan.pl/otwarte-dane/dla-deweloperow/"),
    "opentransportdata.swiss": ("open data", "https://opentransportdata.swiss/en/terms-of-use/"),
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
    # its conditions for the ODbL want published again? Waiting: the ODbL files with a
    # transfers.txt of their own (docs/data-sources/transit-timetable.md#files-that-wait-for-an-answer)
    "transfer-times": False,
}

# a zip must at least have these
TABLES = {"stops.txt", "routes.txt", "trips.txt", "stop_times.txt"}
# days of trips kept per file, from the day it was checked
HORIZON = 120
# the days on which a new file is compared with the one before
COMPARE_DAYS = 14
# a file that broke the import is tried again after this long (MOTIS may have been updated)
RETRY_BROKEN_DAYS = 7
# another feed's trips are left out only while the file with the same ones goes on for this long
REPLACES_DAYS = 14
# The report asks for a look when realtime we have to look into couldn't be read for this many days
UNREAD_DAYS = 3
# The report names files that end within this many days
ENDS_SOON_DAYS = 7


class Bad(Exception):
    """Why a feed has no new file today."""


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


def noted(st):
    """What stays noted of a feed whatever becomes of its file (look_for_trips)."""
    return {k: st[k] for k in ("rt_names_trips", "rt_unread") if k in st}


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
        for url in realtime(f):
            gap = known.get(urllib.parse.urlparse(url).netloc, {}).get("rt_gap_s", "")
            print("rt", f"{f['id']}|{url}|{gap}")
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
        # (realtime data names a trip by its id: all of them stay, whether we use that data or not)
        if not f.get("rt") or f.get("rt_trips") is False and not names_trips(f, state):
            print("prepare", f"{f['id']}|--same-trips|merge")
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
            live.setdefault((f["credit"], name), {"name": f["credit"], "licence": name, "url": f.get("rt_licence_at") or f["licence_at"]})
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
        raise Bad("download: no time left")
    return seconds


def get(url, accept="*/*", end=math.inf):
    try:
        r = subprocess.run(["curl", "-fsSL", "--retry", "3", "--connect-timeout", "30", "--max-time", "60", "-A", UA, "-H", f"Accept: {accept}", url],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=None if end == math.inf else time_left(end))
    except subprocess.TimeoutExpired:
        raise Bad("download: no time left") from None
    if r.returncode:
        raise Bad(f"address: {r.stderr.decode(errors='replace').strip()[-200:]}")
    return r.stdout


def server(url):
    """The server a feed is downloaded from (for the limit per server)."""
    return urllib.parse.urlparse(re.sub(r"^(index|page|days|ckan|udata|saved|dcat|ro-xml):", "", url)).netloc


def addresses(feed):
    """Where a feed's file is loaded from, in this order: our server, if that loads it, and the publisher
    (our server may have no file: its timer is off, or the publisher didn't answer it either)."""
    base = os.environ.get("TRANSIT_SERVED_FROM")
    return [*([f"{base}/{feed['id']}.zip"] if base and feed.get("fetch") else []), feed["url"]]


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
    days:https://PAGE#RE#ADDRESS        the same for files with their first and last day in the name, each a
                                        (YYYYMMDD) of RE: the last to start of those with today in them. For a
                                        publisher who puts the next file there days before it begins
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
        elif url.startswith("days:"):
            page, name, address = url[5:].split("#", 2)
            files, day = {f[0]: f for f in re.finditer(name, get(page, end=end).decode(errors="replace"))}.values(), f"{today():%Y%m%d}"
            now_in = [f for f in files if f[1] <= day <= f[2]]
            if not now_in:
                raise Bad(f"address: none of the {len(files)} files in {page} has {today()} in it")
            return address.replace("{}", max(now_in, key=lambda f: (f[1], f[2]))[0])
        elif url.startswith("index:"):
            base, name = url[6:].split("#", 1)
            for day in (now, now.replace(day=1) - dt.timedelta(days=1)):
                folder = base.replace("{year}", f"{day:%Y}").replace("{month}", f"{day:%m}")
                try:
                    names = re.findall(rf'href="({name})"', get(folder, end=end).decode(errors="replace"))
                except Bad:  # (no folder yet on the first of the month)
                    names = []
                if names:
                    return folder + max(names)
            raise Bad(f"address: nothing named {name} in {base}")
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
    """Whether most trips end within days although the file goes on: Prague's has metro, trams and
    buses for 14 days and trains for a year. Then the publisher stopped renewing it."""
    week = [day + dt.timedelta(days=i) for i in range(3, 10)]
    if "trips" not in stats or stats["last_day"] <= week[-1].isoformat():
        return False  # (the whole file ends: a timetable year, whose next file comes on its first day)
    until = (week[-1] - dt.date.fromisoformat(stats["from"])).days
    if until >= len(stats["trips"]):
        return False  # (counted too long ago to say)
    # (not the days after: a file of the holidays has more once they are over)
    busiest = max(stats["trips"][:until + 1])
    return busiest >= 20 and max(trips_on(stats, d) for d in week) < busiest / 2


def refuse(new, old, day):
    """Why a new file (its check's result) mustn't replace the old one, or None."""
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
    # (a handful of trips halves easily)
    if was >= 20 and now < was / 2:
        return f"collapsed: {now} trips on its busiest day of the next {COMPARE_DAYS}, {was} before"
    return None


# --- downloading --------------------------------------------------------------------------


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def packed_on(path):
    """The day the newest table of a zip was written, by the zip itself. None if it doesn't say (some tools
    write 1980 or nothing)."""
    with zipfile.ZipFile(path) as z:
        day = max((i.date_time[:3] for i in z.infolist()), default=(0, 0, 0))
    try:
        return dt.date(*day) if day[0] > 2000 else None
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
        raise Bad("download: no time left") from None
    finally:
        shutil.rmtree(folder, ignore_errors=True)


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
            if i + 1 == len(tries) or end - time.monotonic() < 5:
                raise
            print(f"    {feed['id']}: not from our server ({e}), asking the publisher", flush=True)


def fetch_from(address, feed, old, seconds, checks):
    path = zip_of(feed["id"])
    end = time.monotonic() + seconds
    url = files = resolve(address, end)
    xml, said, notes = address.startswith("ro-xml:"), "", {}
    if xml:  # (a better converter or a position more makes a new file too)
        made = [sha256(os.path.join(HERE, name))[:12] for name in ("transit-ro-gtfs.py", "transit-ro-stations.csv")]
        url += " " + "-".join(made)
    part, head = path + ".part", path + ".head"
    force = os.environ.get("FORCE") == "1"
    # Whether to ask only for a newer file: only at the address the file came from. A new one
    # (the next timetable year, a newer resource) is a new file, whatever its date: on
    # 10 December 2026, the first Swiss file of 2027 was older than 2026's last.
    same = os.path.exists(path) and old.get("source") == url and not force
    # (a server that stops sending fails the feed after 2 min, so its older file is used)
    args = ["curl", "-fsSL", "--proto", "=http,https", "--retry", "3", "--retry-delay", "10",
            "--connect-timeout", "30", "--speed-limit", "1000", "--speed-time", "120",
            "--max-time", str(int(seconds)), "--retry-max-time", str(int(seconds)),
            "-A", UA, "-o", part, "-D", head, "--remote-time", "-w", "%{http_code}"]
    served = address != feed["url"]
    if same:
        # (our server says the publisher's day, not the time: only the ETag tells two files of a day apart)
        args += [] if served else ["-z", path]
        if old.get("etag"):
            args += ["-H", f"If-None-Match: {old['etag']}"]
    try:
        r = romania(files, part, head, same, end) if xml else subprocess.run([*args, url], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if xml and not r.returncode and not same:
            lines = r.stdout.decode(errors="replace").splitlines()
            said = "".join(f"\n        {line[:600]}" for line in lines)
            notes = {"notes": [line[6:300] for line in lines if line.startswith("LOOK: ")]}
        if r.returncode:
            raise Away(f"download: {r.stderr.decode(errors='replace').strip()[-200:] or f'curl {r.returncode}'}")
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
            notes = {"notes": handed_on(headers)}
        if notes:
            missing = [note for note in notes["notes"] if note.startswith("left out ")]
            if missing and os.path.exists(part) and os.path.getsize(part):
                # a company fewer: the older file is better while it lasts. Tried again tomorrow
                if os.path.exists(path) and not old.get("incomplete") and old.get("last_day", "") >= today().isoformat() and not force:
                    raise Bad(f"incomplete: {'; '.join(missing)}")
            if xml and missing:
                url += " incomplete"
            notes["incomplete"] = bool(missing)
        good = {k: v for k, v in old.items() if k != "error"}
        if not os.path.exists(part) or not os.path.getsize(part):
            if not same:
                raise Away(f"download: HTTP {r.stdout.decode()} without a file")
            return {**good, "checked": now, **notes}, "not modified"
        etags = re.findall(r"^etag:\s*(.*?)\s*$", headers, re.I | re.M)
        where = {"source": url, "etag": etags[0] if etags else None, "checked": now, **notes}
        digest = sha256(part)
        if os.path.exists(path) and digest == old.get("sha256"):
            return {**good, **where}, "the same file again" + said
        broken = old.get("broken")
        if broken and broken["sha256"] == digest and not force:
            if (today() - dt.date.fromisoformat(broken["on"])).days < RETRY_BROKEN_DAYS:
                raise Bad(f"still the file that broke the import on {broken['on']}: {broken['why']}")
        with checks:
            c = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "check", part, today().isoformat()],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if c.returncode:
            raise Bad(f"file: {c.stderr.strip().splitlines()[-1][:200] if c.stderr.strip() else 'check failed'}")
        stats = json.loads(c.stdout)
        why = refuse(stats, old if os.path.exists(path) and old.get("trips") else None, today())
        if why:
            raise Bad(f"file: {why}")
        size = os.path.getsize(part)
        date = dt.datetime.fromtimestamp(os.path.getmtime(part), dt.timezone.utc).date()
        if not re.search(r"^last-modified:", headers, re.I | re.M):  # (then that is only the day we loaded it)
            date = min(date, packed_on(part) or date)
        new = {**stats, **where, "sha256": digest, "bytes": size, "date": date.isoformat()}
        # the file of the last import stays until the next one has worked (broken, imported)
        # (a file without a state is one from before state.json)
        if os.path.exists(path) and (old.get("imported") or not old):
            os.replace(path, path + ".prev")
            new["prev"] = {k: v for k, v in good.items() if k not in ("prev", "broken", *noted(good))}
        elif "prev" in old:
            new["prev"] = old["prev"]
        os.replace(part, path)
        return new, f"new, {size / 1e6:.1f} MB, until {stats['last_day']}{said}"
    finally:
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
                        raise Bad("download: no time left")
                    new, line = fetch(feed, old, left, checks)
                    new["listed"] = feed["url"]
            except Exception as e:  # noqa: BLE001 (one feed's surprise mustn't end the others)
                new, line = {**old, "error": str(e) if isinstance(e, Bad) else repr(e)}, None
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
                **({"notes": [n[:150] for n in sorted(st["notes"], key=lambda n: not n.startswith("left out "))[:5]]}
                   if st.get("notes") else {}),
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
        if f.get("rt_trips") is not False and noted(st):
            for k in noted(st):
                del st[k]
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
    if "prev" in st and os.path.exists(path + ".prev"):
        os.replace(path + ".prev", path)
        state[fid] = {**noted(st), **st["prev"], "broken": mark, "error": f"import: {mark['why']}"}
        print(f"==> {fid}: the new file breaks the import ({mark['why']}): back to the file before")
    elif feed.get("required"):
        print(f"==> {fid} breaks the import ({mark['why']}), and there is no older file of it. It is required: import stopped",
              file=sys.stderr)
        return 1
    else:
        os.remove(path)
        state[fid] = {**noted(st), "broken": mark, "error": f"import: {mark['why']}"}
        print(f"==> {fid} breaks the import ({mark['why']}): left out")
    save_state(state)
    return 0


def imported():
    state = load_state()
    for f in active():
        if os.path.exists(zip_of(f["id"])):
            st = state.setdefault(f["id"], {})
            st["imported"] = True
            st.pop("prev", None)
            if os.path.exists(zip_of(f["id"]) + ".prev"):
                os.remove(zip_of(f["id"]) + ".prev")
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
    if "listed" in st:
        return st["listed"] == feed["url"]
    # (stored before that was noted, 2026-12-26: `source` is the address after resolve, or our server's)
    resolved = feed.get("fetch") or "{" in feed["url"] or re.match(r"(index|page|days|ckan|udata|saved):", feed["url"])
    return bool(resolved) or st.get("source") in (None, feed["url"])


def trial(before):
    """The download of a trial import (a pull request's, a branch's). It starts from the files of the last
    daily import (transit-store.py) and asks no publisher about them: on 2026-12-26 some ten trials
    loaded all 473 feeds anew, and Serbia's portal answered 403 in the end. Our own check runs over
    every stored file all the same, as a change of it can refuse files that were good before."""
    old, state = listed_in(before), load_state()
    if not state:
        raise SystemExit("the files of the last daily import aren't here, and a trial doesn't load every feed anew. Was the "
                         "daily import storing them just now? Then run the job again. A pull request of a fork "
                         "can't read them: start this workflow on a branch of the repository instead")
    kept, load = [], set()
    for f in active():
        # (the stored file can be older than main's address)
        if (f["id"], f["url"]) in old and from_there(f, state.get(f["id"], {})) and os.path.exists(zip_of(f["id"])):
            kept.append(f["id"])
        else:
            load.add(f["id"])

    # (so nobody takes a green trial as proof that a publisher answers, or for its newest file. Before
    # anything can fail)
    days = {fid: (state.get(fid, {}).get("checked") or "?")[:10] for fid in kept}
    newest = max(days.values(), default="?")
    older = [f"{fid} ({day})" for fid, day in days.items() if day != newest]
    said = (f"This trial asks only for these feeds: {', '.join(f['id'] for f in active() if f['id'] in load) or 'none'}. "
            f"The other {len(kept)} are stored files of the daily import, last confirmed on {newest}"
            + (f", but {', '.join(older)}" if older else "") + ".\n")
    print(f"==> {said}", flush=True)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(said + "\n")

    def again(fid):
        c = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "check", zip_of(fid), today().isoformat()],
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        return ((c.stderr.strip().splitlines() or ["check failed"])[-1][:200]) if c.returncode else None

    with concurrent.futures.ThreadPoolExecutor(os.cpu_count() or 2) as pool:
        for fid, why in zip(kept, pool.map(again, kept)):
            # (what went wrong in the daily import isn't this branch's fault)
            st = state.setdefault(fid, {})
            st.pop("error", None)
            if why:
                st["error"] = f"import: the stored file doesn't pass our check any more: {why}"
                print(f"    {fid}: {st['error']}")
    save_state(state)
    if load:  # (none would mean all)
        download(load)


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


def report(out):
    """Prints the report (Markdown). Exit 1 when somebody should look: a feed that is required or has
    max_age_days is missing, was made with something to look at (romania), has ended or is about to, or its last confirmed copy is too old, or more
    than 5 % of the feeds (at least 4) failed, or one is merged although its realtime names trips or couldn't be read for days. With `out` also writes, next to the import's data:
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
        ended = there and st.get("last_day", "9999") < day.isoformat()
        fading = there and not ended and runs_out(st, day)
        watched = f.get("required") or "max_age_days" in f
        notes = st.get("notes", []) if there else []
        if watched and (not there or ended or fading or notes
                        or (day - dt.date.fromisoformat(confirmed)).days > f.get("max_age_days", 7)):
            look.append(fid)
        if names_trips(f, state):
            named.append(fid)
        if unread(f, state):
            blind.append(fid)
        if st.get("error"):
            failed.append(fid)
        if st.get("error") or not there or ended or fading and watched or notes:
            uses = "left out" if not there else f"file of {st.get('date') or confirmed}, last confirmed {confirmed}"
            why = st.get("error") or ("most trips end within days" if fading else "" if notes else "not downloaded")
            table.append(f"| {fid} | {uses}{', ended ' + st['last_day'] if ended else ''} | "
                         f"{'; '.join(filter(None, [why, *notes])).replace('|', '/')} |")
        if there:
            name, licence_url = LICENCES.get(f.get("licence"), (f.get("licence"), f.get("licence_at")))
            credits.append({"id": fid, "country": f["country"], "credit": f.get("credit") or fid, "url": f.get("credit_url"),
                            "licence": name, "licenceUrl": licence_url, "updated": st.get("date") or confirmed})
        for p in f.get("positions", []) if there else []:
            name, licence_url = LICENCES[p["licence"]]
            live.append({"id": fid, "country": f["country"], "credit": p["credit"], "url": p["credit_url"], "licence": name,
                         "licenceUrl": licence_url, "positions": True})
        if there and realtime(f):
            name, licence_url = LICENCES[f["rt_licence"]]
            live.append({"id": fid, "country": f["country"], "credit": f.get("credit") or fid,
                         "url": f.get("rt_licence_at") or f.get("licence_at"), "licence": name, "licenceUrl": licence_url,
                         "realtime": True})
    # (not a fault: many publishers renew their files days before the end)
    soon = sorted((state[f["id"]]["last_day"], f["id"]) for f in feeds if os.path.exists(zip_of(f["id"]))
                  and day.isoformat() <= state.get(f["id"], {}).get("last_day", "")
                  < (day + dt.timedelta(days=ENDS_SOON_DAYS)).isoformat())
    many = len(failed) > max(3, math.floor(len(feeds) * 0.05))
    if many:
        look = sorted({*look, *failed})
    look += [fid for fid in named + blind if fid not in look]
    text = f"Timetables of {day}: {len(credits)} of {len(feeds)} feeds imported, {len(failed)} failed today.\n"
    if look:
        text += f"\n**Look at:** {' '.join(look)}" + (" (many failed at once)\n" if many else " (required or watched)\n")
    for fid in named:
        text += (f"\n**{fid}: its realtime names a trip**, against `rt_trips` in transit-feeds.jsonl. Its trips aren't merged any more, "
                 f"which takes more memory. Take that field out ({state[fid]['rt_names_trips']}).\n")
    for fid in blind:
        text += (f"\n**{fid}: its realtime couldn't be read since {state[fid]['rt_unread']}**, so nobody would notice if it names trips now. "
                 "Then they mustn't be merged: look, and take `rt_trips` out of transit-feeds.jsonl if it does.\n")
    if soon:
        text += (f"\n**Files that end within {ENDS_SOON_DAYS} days**, with no departures after that unless the publisher has a new one: "
                 + ", ".join(f"{fid} ({last})" for last, fid in soon) + "\n")
    if table:
        text += "\n| Feed | In the import | Problem |\n|---|---|---|\n" + "\n".join(table) + "\n"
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
    elif command == "trial" and len(args) == 1:
        trial(args[0])
    elif command == "new" and len(args) == 1:
        return new(args[0])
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
