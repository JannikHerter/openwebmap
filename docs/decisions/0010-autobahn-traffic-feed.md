# 0010: The Autobahn GmbH feed without a formal licence

Status: accepted (2026-11-25)

## Context

OpenWebMap uses open data only and checks each source's licence (AGENTS.md). For German
motorways the only source we can use without a registration is the JSON behind
verkehr.autobahn.de (`/o/autobahn/{road}/services/…`), run by Die Autobahn GmbH des Bundes,
the federal motorway company. It states no licence. Reviews flagged that, rightly: the
Flemish Verkehrscentrum feed, with the same gap, is off by default.

The feed has two kinds of content:

- Closures and roadworks the Autobahn GmbH publishes itself: a federal authority telling the
  public where roads are closed. They are what makes routing avoid closed motorways.
- Traffic warnings marked `source: "inrix"`: jam reports bought from INRIX, a commercial
  provider, and passed on. Their redistribution terms are unclear.

The same data, with a licence, is on Mobilithek (DATEX II) after a registration with a client
certificate, which needs the project owner.

## Decision

- Closures and roadworks stay on by default: public safety information from the authority,
  shown with its attribution ("© Die Autobahn GmbH des Bundes") and used for routing.
- INRIX warnings are left out by default (`TRAFFIC_AUTOBAHN_INRIX=1` turns them on for a
  deployment that has clarified the terms).
- The source can be switched off entirely: `TRAFFIC_SOURCES` with the other sources only,
  e.g. `ndw-speed,ndw-traveltime,ndw-closures,cita,gipod`.
- As soon as the Mobilithek registration exists, the source moves to the licensed DATEX II
  feed and this ADR is superseded.

## Consequences

- German motorway closures are avoided by routing; German motorway jam warnings (a handful at
  rush hour) are not shown by default.
- A public deployment carries the remaining risk for the closures until Mobilithek; the
  README and docs/data-sources/traffic.md say so.
