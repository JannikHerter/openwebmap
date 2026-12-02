# OpenWebMap

An open-source, web-first map built on OpenStreetMap, with live traffic from public open-data
feeds. A web app and an Android app share one server stack; the Android app also works
without a connection.

## Language

### Offline

**Offline region**:
The downloadable package of one area for the Android app: its map, its routing tiles and its
**Region search index**, all of one build.
_Avoid_: Offline map, offline area, map download

**Region search index**:
The part of an **Offline region** that lets the phone find places, addresses and categories
in that area without the server.
_Avoid_: Search file, offline index, search pack

**Offline search**:
A search the phone answers from a downloaded **Region search index** instead of the server.
_Avoid_: Local search, phone search
