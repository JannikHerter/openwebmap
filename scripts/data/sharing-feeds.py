#!/usr/bin/env python3
"""The shared bikes, scooters and cars (GBFS): which systems the region has
(docs/data-sources/transit.md#bike-and-scooter-sharing-gbfs).

    sharing-feeds.py shell       "id|url|licence|credit" of each system, for transit-feeds.sh
    sharing-feeds.py json        the same for the transit service (gbfs-feeds.json), with who to
                                 credit
    sharing-feeds.py json-header  the systems that need a header (gbfs-header-feeds.json). Apart:
                                 a service from before the headers would ask them without

The list is sharing-feeds.jsonl, one system per line:
    id            the provider's id in the API's answers. Don't change one: apps may keep it
    country       ISO code. A system is used only where regions.sh serves its country
    name          the system, for whoever reads the list
    url           its gbfs.json. The other files must be on the same domain (gbfs/urls.ts)
    licence, licence_at    its licence, and the page or file where it was read
    credit, credit_url     who to name under a trip with one of its vehicles, and on the page of
                  all publishers. One name for all systems of an operator with one licence
    header        a request header its publisher asks for, by name. The service has the value from
                  its settings (gbfsHeaders in apps/transit/src/config.ts) and leaves the system out without one
    docks         true: its stations' num_docks_available is right, so none takes a ride's return
                  at 0. Many systems say 0 always, or don't count bikes beside the docks: compare
                  some hundred stations' numbers with their capacity first
    every, every_at    seconds between two requests for its live files, where the publisher promises
                  another pace than the files' ttl, and the page that says so
    ownName       true: the apps show the list's name. For a feed that calls itself by its town only
                  ("Basel"), so that nobody could tell which operator's app opens the bike.
                  The API's systemName and providerGroupId both have it
    systemId      check this GBFS system_id and use the list's name, require current reports
                  on individual stations and only take docked bikes from station status
    freeBikes     also read free-standing bikes (MEVO)
    dublinRacks   public racks inside the operator's parking zones take returns
    opensAt, closesAt, timeZone  daily service hours spanning midnight (local)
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
    # opendata.swiss: "Open use. Must provide the source."
    "Opendata-BY": "Opendata BY",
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
            **({"name": s["name"]} if s.get("systemId") or s.get("ownName") else {}),
            **{k: s[k] for k in ("docks", "every", "header", "ownName", "systemId", "freeBikes",
                                "dublinRacks", "opensAt", "closesAt", "timeZone") if k in s}}


def write(needs_header):
    lines = [json.dumps(entry(s), ensure_ascii=False) for s in active() if bool(s.get("header")) == needs_header]
    print("[\n" + ",\n".join(lines) + "\n]")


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
    else:
        raise SystemExit(__doc__)
