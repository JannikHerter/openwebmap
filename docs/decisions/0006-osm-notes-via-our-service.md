# 0006 — "Report a problem" as OpenStreetMap notes, sent by our service

Status: accepted (2026-11-20)

## Context
Users find wrong or missing map data (closed shops, missing paths). OpenStreetMap is the
place to fix it, and OSM notes are how non-mappers report problems: a public text at a
position that local volunteers resolve. The OSM API accepts anonymous notes
(`POST /api/0.6/notes.json`). Linking to openstreetmap.org works, but most people won't
finish the flow on another site.

There are three ways to send a note:
1. **From the browser to api.openstreetmap.org.** Each user has their own IP for OSM's
   limits, but the user's IP and position go to a third party, against ADR 0004.
2. **Through our service.** Keeps ADR 0004. All users share our server's IP towards OSM.
   OSM's December 2025 limits for anonymous notes are cookie-based and apply to the website
   form; we found no documented API limit, but a shared IP is what a future limit would
   hit.
3. **With the user's OSM login (OAuth 2).** Notes get an author and can be followed. It
   needs an account, which most users don't have.

## Decision
Option 2: `POST /api/places/v1/notes` in `apps/places` creates an anonymous note.
- **Our own limits, to stay a good citizen:** 5 notes per client per hour, 300 per day in
  total. Clients are counted by a day-salted hash of the IP, held in memory only; no IPs
  are stored. Notes with a web link (other than to an OSM node, way or relation) also count
  against a lower limit, 2 per client per hour and 50 per day, since links are what spam is
  after (added with "Add the menu", which sends a link to the menu). A note the general
  limit refuses doesn't count against it. Like the 300 per day, the 50 are shared by
  everyone: two clients sending all day (2 an hour each) can use them up, which stops linked
  notes for the rest of the day but nothing else.
- **Validation:** 10–1000 characters, at most 5 web links, position inside our region. The text is prefixed
  with the place name and ends with `#OpenWebMap`, so mappers know where notes come from.
- **The UI says plainly** that the note is published anonymously on OSM, and asks people
  not to include personal data.
- `PLACES_OSM_API` is the OSM API notes go to. It defaults to the dev API
  (`https://master.apis.dev.openstreetmap.org`), in the places service and in
  `infra/docker-compose.yml`, so a note sent from a dev server, the local stack or a debug
  Android app against it never becomes a real, public one. Deployments get the live API
  (`https://api.openstreetmap.org`) from `infra/compose.images.yml`; a box that builds its
  own images sets it in `infra/.env`. e2e tests intercept the request and never create
  notes at all.

## "Add a missing place" (2026-12-15)
Users miss shops and doctors that exist (central Köln, December 2026: Overture Maps has
~9,900 confident places there without an OSM counterpart, next to OSM's ~7,850 named ones).
The long-term fix is getting them into OSM, so the apps ask for them where people notice:
"Can't find it? Add a missing place" at the end of the search results, "Add a place here" on
a dropped pin's card, and "Add a missing place here" in the map's menu (web). A short form asks
for the name, a kind from a list of common ones (shops, practices, food; "something else"
needs a word on what it is), and optional opening hours, website, phone and a note; the
pin is moved by tapping the map (or dragging it, web). It sends an ordinary note through the
same endpoint and limits, its text in the user's language plus the tags it suggests, one per
line, so a mapper can paste them into an editor:

```
Missing place: Physio Müller
Kind of place: Physiotherapist
Opening hours: Mo–Fr 8–18

Suggested tags:
name=Physio Müller
healthcare=physiotherapist
website=https://physio-mueller.de/
phone=0221 123456
```

Opening hours stay words (what people type isn't `opening_hours` syntax). A website counts
against the lower link limit. Afterwards the app says what happens next (a volunteer adds it,
then our next monthly data update shows it) and offers to keep the place among the saved
places with the note's link, as a reminder on the device (no new storage). Web:
`ui/missingPlace.ts`, `ui/AddPlacePanel.tsx`; Android: `core/text/MissingPlace.kt`,
`ui/AddPlaceUi.kt`. Follow-ups: adding the place directly with the user's OSM account
(option 3), and "Is this place still here?" questions from Overture data.

## Consequences
- If OSM starts rejecting or limiting our server, add option 3 (OAuth 2 PKCE, e.g.
  osm-auth) as "send with my OSM account", and keep anonymous notes for low volumes.
- Spam can reach OSM through us. Our limits and the region check reduce it; if abuse shows
  up, add a simple challenge (e.g. proof-of-work) before sending.
