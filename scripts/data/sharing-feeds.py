#!/usr/bin/env python3
"""The shared bikes, scooters and cars (GBFS): which systems the region has
(docs/data-sources/transit.md#bike-and-scooter-sharing-gbfs).

    sharing-feeds.py shell       "id|url|licence|credit" of each system, for transit-feeds.sh
    sharing-feeds.py json        the same for the transit service (gbfs-feeds.json), with who to
                                 credit
    sharing-feeds.py json-header  the systems that need a header (gbfs-header-feeds.json). Apart:
                                 a service from before the headers would ask them without
    sharing-feeds.py check FILE HEADER_FILE
                                 exit 1 when these two, made elsewhere, have an address that isn't on
                                 this list (refresh-transit.sh). The second may be missing

The list is sharing-feeds.jsonl, one system per line:
    id            the provider's id in the API's answers. Don't change one: apps may keep it
    country       ISO code. A system is used only where regions.sh serves its country
    name          the system, for whoever reads the list
    url           its gbfs.json. The other files must be on the same domain (gbfs/urls.ts)
    licence, licence_at    its licence, and the page or file where it was read
    credit, credit_url     who to name under a trip with one of its vehicles, and on the page of
                  all publishers. One name for all systems of an operator with one licence
    header        a request header its publisher asks for, by name. The service has the value from
                  its settings (TRANSIT_ENTUR_CLIENT_NAME) and leaves the system out without one
    docks         true: its stations' num_docks_available is right, so none takes a ride's return
                  at 0. Many systems say 0 always, or don't count bikes beside the docks: compare
                  some hundred stations' numbers with their capacity first
    every, every_at    seconds between two requests for its live files, where the publisher promises
                  another pace than the files' ttl, and the page that says so
    off           why it isn't used (empty, a copy of another one, cars that must go back …)
"""

import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
LIST = os.path.join(HERE, "sharing-feeds.jsonl")

# The licences a system may have, as the credits name them. The apps link each name to its text
# (packages/shared/src/licenses.ts).
LICENCES = {
    "CC0-1.0": "CC0",
    "CC-BY-4.0": "CC BY 4.0",
    "CDLA-Permissive-2.0": "CDLA-Permissive-2.0",
    "DL-DE-BY-2.0": "DL-DE-BY-2.0",
    "Licence-Ouverte-1.0": "Licence Ouverte 1.0",
    "Licence-Ouverte-2.0": "Licence Ouverte 2.0",
    "NLOD-2.0": "NLOD 2.0",
    # share-alike: only with the conditions of France's access point, see the docs
    "ODbL-1.0": "ODbL 1.0",
}


def systems():
    with open(LIST, encoding="utf-8") as f:
        found = [json.loads(line) for line in f if line.strip()]
    for s in found:
        # (the shell's lines are split at "|")
        if any("|" in str(v) or "\n" in str(v) for v in s.values()) or s["licence"] not in LICENCES:
            raise SystemExit(f"{LIST}: {s['id']!r}: a text or licence that can't be used")
    if len({s["id"] for s in found}) != len(found):
        raise SystemExit(f"{LIST}: an id twice")
    return found


def active():
    """The systems in use, in the list's order."""
    # (its own shell: regions.sh sets much more than the countries)
    countries = subprocess.run(
        ["bash", "-ec", 'source "$1"; echo "${COUNTRY_CODES[*]}"', "bash", os.path.join(HERE, "regions.sh")],
        check=True, stdout=subprocess.PIPE, text=True).stdout.split()
    return [s for s in systems() if s["country"] in countries and not s.get("off")]


def entry(s):
    """A system as the service reads it (apps/transit/src/gbfs/poller.ts, validateFeedList)."""
    credit = {"name": s["credit"], "licence": LICENCES[s["licence"]], "url": s["credit_url"]}
    return {"id": s["id"], "url": s["url"], "country": s["country"], "credit": credit,
            **{k: s[k] for k in ("docks", "every", "header") if s.get(k)}}


def write(needs_header):
    lines = [json.dumps(entry(s), ensure_ascii=False) for s in active() if bool(s.get("header")) == needs_header]
    print("[\n" + ",\n".join(lines) + "\n]")


def check(path, needs_header):
    """The uploader of an import decides about timetables, not about where the box connects to,
    how often and with which header."""
    name = os.path.basename(path)
    with open(path, encoding="utf-8") as f:
        feeds = json.load(f)
    if not isinstance(feeds, list):
        raise SystemExit(f"{name}: not a list")
    known = {s["id"]: s for s in active() if bool(s.get("header")) == needs_header}
    for f in feeds:
        s = known.get(f["id"]) if isinstance(f, dict) and isinstance(f.get("id"), str) else None
        # (an import from before the credits has only id and url)
        if (s is None or not set(f) <= {"id", "url", "country", "credit", "docks", "every", "header"}
                or any(f.get(k) != s.get(k) for k in ("url", "header"))
                or ("every" in f and f["every"] != s.get("every"))):
            raise SystemExit(f"{name}: {json.dumps(f)} is not a feed this box lists")
    if len({f["id"] for f in feeds}) != len(feeds):
        raise SystemExit(f"{name}: an id twice")


if __name__ == "__main__":
    command = sys.argv[1:2]
    if command == ["shell"]:
        for s in active():
            if not s.get("header"):  # (MOTIS, which reads these, has no such setting)
                print("|".join((s["id"], s["url"], s["licence"], s["credit"])))
    elif command == ["json"]:
        write(needs_header=False)
    elif command == ["json-header"]:
        write(needs_header=True)
    elif command == ["check"] and len(sys.argv) == 4:
        check(sys.argv[2], needs_header=False)
        if os.path.exists(sys.argv[3]):
            check(sys.argv[3], needs_header=True)
    else:
        raise SystemExit(__doc__)
