# Sun and shade on the streets

The map layer "Sun and shade" says for every ~10 m of street, and for each pavement, whether it is
in the sun, behind trees or in the shade of houses and hills, now and in the next 48 hours. The
browser works that out itself from two static files: the server sees which map tiles are loaded, as
for the map itself, but not for which time or street someone asks.

**All of it is off without the files.** `/tiles/sky.json` is asked for when someone opens the map
layers or looks at a place. The gateway answers 204 while it isn't there: then the layer isn't offered
and the place card has no line.

| File | Content |
|---|---|
| `/tiles/sky.json` | `version` (1), `levels` (16 heights above the horizon in degrees), `tiles` (the archive's file name), `solid` and `trees` (the kinds of sky: base64, 8 bytes per kind = 16 directions clockwise from north, a level of 4 bits each), `bounds`, `credit` (publisher and licence of the heights) |
| `/tiles/sky-<build>.pmtiles` | Zoom 14, layer `sky`: stretches of street with `c` (which kind of `solid`), `t` (which kind of `trees`), `s` (−1 left, 1 right pavement; none: the middle), `m` = 1 (a pavement here has its own line, so the middle is only drawn below zoom 16) |

Both belong to one build: the tiles only name kinds by number, so with another build's table they
would draw sun and shade at random. So every build's archive has a name of its own, from its table,
and browsers keep it for a day. To replace the data, add the new archive, then the new `sky.json`, and
delete the old archive last: a tab still open then has no lines instead of wrong ones.

## How it is made

For now with the research scripts of the "Street weather" project (branch
`t3/moonshot-street-weather`, `scripts/research/street-weather/state/`), which read:

- **Heights:** the surface (`dom1`) and the ground (`dgm1`) at 1 m from Geobasis NRW, 164 GB for the state,
  read a square kilometre at a time and not kept. Licence: Datenlizenz Deutschland – Zero – Version 2.0
  ([terms](https://www.bezreg-koeln.nrw.de/system/files/media/document/file/lizenzbedingungen_geobasis_nrw.pdf), read 2026-12-24).
- **Streets and houses:** OpenStreetMap (ODbL). What is more than 2 m high and no house in OSM counts as a tree.

For each point the scripts look 400 m far in 48 directions for what reaches highest, keep 16 of
them, and sort the results into 1,024 kinds for houses and hills and 1,024 for the same with trees.

## How right it is

Measured in Münster (2026-12-24) against the aerial photo of 27 February 2026, whose shadows show the
sun of about 11:40 UTC, at 17,490 points of street:

| Drawn as | Really dark in the photo |
|---|---|
| Sun | 9 % |
| Behind trees (bare in February) | 46 % |
| Shade | 91 % |

Sun and shade together are right at 91.0 % of the points. With every point's own sky instead of
the kinds it would be 93.2 %.

### The line on the place card

"Sun outside if it's clear: about 14:00 – 17:30" is for the nearest street with data, at most 40 m
away, and for the pavement on the place's side if there is one. The browser reads the tile the place is in
and tries every five minutes until the next sunset. With the kinds instead of the point's own sky (4,000
points of Münster), the longest stay in the sun begins or lasts this much differently:

| Day | Median | At most 30 minutes | Only one of the two finds sun at all |
|---|---|---|---|
| 20 March | 15 min | 73 % | 4 % |
| 21 June | 20 min | 72 % | 0.1 % |
| 21 December | 20 min | 65 % | 7 % |

So the card says "about", and rounds to half hours. Where only trees are in the way it says "only
through trees", never "no sun": of the points behind trees, only 46 % were dark in the photo. Towns and
places larger than 300 m have no line, and where no street with data is near, the card says nothing.

## What it doesn't know

- **Clouds.** It is the sun of a clear sky, and the layer says so.
- **Leaves.** "Behind trees" is one state all year. How dark it is there in summer isn't measured yet.
- **Changes since the flight** (Münster: January 2024): new houses, felled trees.
- **Hills more than 400 m away**, which matter when the sun is low.
- **Streets without a line are unknown,** never "sunny": tunnels, roofed ways, squares, and the last
  400 m before the edge of the height data.
- It says nothing about ice. Shade is no ice warning, and sun is no all-clear.
