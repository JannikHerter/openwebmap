# Sun and shade on the streets

The map layer "Sun and shade" says for every ~10 m of street, and for each pavement, whether it is
in the sun, behind trees or in the shade of houses and hills, now and in the next 48 hours. The
browser works that out itself from two static files: the server sees which map tiles are loaded, as
for the map itself, but not for which time or street someone asks.

**All of it is off without the files.** `/tiles/sky.json` is asked for when someone opens the map
layers, looks at a place or plans a way on foot or by bike. The gateway answers 204 while it isn't there: then the layer isn't offered
and the place card and the routes have no line.

| File | Content |
|---|---|
| `/tiles/sky.json` | `version` (1), `levels` (16 heights above the horizon in degrees), `tiles` (the archive's file name), `solid` and `trees` (the kinds of sky: base64, 8 bytes per kind = 16 directions clockwise from north, a level of 4 bits each), `bounds`, `credit` (publishers and licences of all the heights in it), `credits` (optional, the same one by one: `text`, and `tiles`, the zoom 9 tiles "x/y" it has streets in, so a place, a route or a view names only the states with streets in its tiles, which are ~48 km wide; without the list the app shows the whole `credit`) |
| `/tiles/sky-<build>.pmtiles` | Zoom 14, layer `sky`: stretches of street with `c` (which kind of `solid`), `t` (which kind of `trees`), `s` (−1 left, 1 right pavement; none: the middle), `m` = 1 (a pavement here has its own line, so the middle is only drawn below zoom 16) |

Both belong to one build: the tiles only name kinds by number, so with another build's table they
would draw sun and shade at random. So every build's archive has a name of its own, from its table,
and browsers keep it for a day. To replace the data, add the new archive, then the new `sky.json`, and
delete the old archive last: a tab still open then has no lines instead of wrong ones.

## How it is made

For now with the research scripts of the "Street weather" project (branch
`t3/moonshot-street-weather`, `scripts/research/street-weather/state/`), which read:

- **Heights:** the surface (`dom1`) and the ground (`dgm1`) at 1 m, read a square kilometre at a time and not kept:

  | State | Publisher, credit | Licence |
  |---|---|---|
  | Lower Saxony (374 GB) | LGLN: "© GeoBasis-DE/LGLN 2026, changed", next to everything the app shows from it | CC BY 4.0 ([terms](https://www.lgln.niedersachsen.de/download/59483/Allgemeine_Geschaefts-_und_Nutzungsbedingungen_AGNB_.pdf), no. 7, read 2026-12-25) |
  | Bremen and Bremerhaven (3 GB, flown 2015 and 2017) | "Landesamt GeoInformation Bremen 2015/2017, changed": [surface](https://www.metaver.de/trefferanzeige?docuuid=5FDCE552-8111-46D3-9B13-A27A84EC1447), [ground](https://www.metaver.de/trefferanzeige?docuuid=2351ABA6-019D-4155-853F-76EEFC26CA52) | CC BY 4.0 (read 2026-12-25) |
  | North Rhine-Westphalia (164 GB, so far only Münster) | Geobasis NRW | Datenlizenz Deutschland – Zero – Version 2.0 ([terms](https://www.bezreg-koeln.nrw.de/system/files/media/document/file/lizenzbedingungen_geobasis_nrw.pdf), read 2026-12-24) |

- **Streets and houses:** OpenStreetMap (ODbL). What is more than 2 m high and no house in OSM counts as a tree.

For each point the scripts look 400 m far in 48 directions for what reaches highest, keep 16 of
them, and sort the results into 1,024 kinds for houses and hills and 1,024 for the same with trees.

Lower Saxony with Bremen and Bremerhaven (2026-12-25) is one archive of 467 MB: 48.7 million points, and 1 % more that are
unknown. Its tiles have 16 kB at the median, 99 % less than 95 kB, the largest 196 kB. Lower Saxony took ~12 hours on GitHub's
runners, two at a time. Bremen's server doesn't answer those, so its 45 blocks of 5 × 5 km were worked out on a computer of ours.
Where both states have heights, LGLN's count. On the kilometres along the border the two grounds are 4–6 cm apart.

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

### In six towns of Lower Saxony, Bremen and Bremerhaven

The map's kinds of sky (2026-12-25, `ni_photo.py`) against the newest aerial photo of LGLN (CC BY 4.0) at the centres of six towns, chosen before the
first result. The photo's time of day and what counts as dark are fitted on the west half of each photo, the numbers are from the
east half: 28,491 points in sun or shade. Points under a crown are left out, and those where the photo is green.
The kinds were learned again with Bremen's streets, so the numbers differ a little from the first map's (89.8 %).

| Town | Photo | Heights of | Sun: dark | Behind trees: dark | Shade: dark | Sun and shade right |
|---|---|---|---|---|---|---|
| Hannover | 6 March 2025 | 2016 | 12 % | 42 % | 87 % | 87.0 % |
| Göttingen | 4 March 2025 | 2016 | 11 % | 33 % | 84 % | 87.1 % |
| Osnabrück | 3 March 2025 | 2023 | 7 % | 42 % | 89 % | 91.4 % |
| Oldenburg | 18 March 2026 | 2021 | 17 % | 40 % | 91 % | 86.2 % |
| Braunschweig | 12 April 2025 | 2019 | 5 % | 39 % | 90 % | 94.0 % |
| Lüneburg | 18 March 2026 | 2025 | 7 % | 28 % | 92 % | 92.6 % |
| **All six** | | | 8 % | 38 % | 88 % | **90.1 %** |
| Bremen | 2023 | 2017 | 5 % | 35 % | 90 % | 93.5 % |
| Bremerhaven | 2023 | 2015 | 10 % | 43 % | 82 % | 88.3 % |

Bremen and Bremerhaven (`hb_photo.py`, 13,453 points in sun or shade) are measured against the aerial photos of the Landesamt
GeoInformation Bremen (CC BY). Those don't say the day, so the sun's direction and height are fitted on the west half too.
Villages and open country aren't measured.

### Behind trees, with and without leaves

Measured (2026-12-24, `leaf_photo.py`) on the same streets of Dortmund and Essen (4 km² each) in two aerial photos of
Geobasis NRW: one of spring, one of summer. Points under a crown are left out, as the photo shows the tree there.

| Photo | Sun: dark | Behind trees: dark | Shade: dark |
|---|---|---|---|
| Dortmund, 7 March 2025 | 7 % | 30 % | 90 % |
| Essen, 7 April 2025 | 7 % | 53 % | 93 % |
| Dortmund, 1 September 2024 | 15 % | 75 % | 84 % |
| Essen, 25 June 2024 | 8 % | 77 % | 92 % |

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
through trees", never "no sun": of the points behind trees, 46 % were dark in the February photo and
75–77 % in the summer ones (above). Towns and
places larger than 300 m have no line, and where no street with data is near, the card says nothing.

### The line on walking and cycling routes

"If it's clear: about 40 % in the sun, 20 % behind trees" is worked out in the browser for each
alternative: every 20 m the middle of the street that runs the same way within 12 m, with the sun of the
minute someone is there. There is no line where less than 80 % of the way is known, once the sun is down,
where the alternatives together need more than 16 tiles (~20 km), and on a slow connection.

Measured with the app's own code on 78 real walking routes in Münster at 12 times of the year (936 shares),
against every point's own sky: the share in the sun is 1.5 points off at the median and below 4.7 for 90 %,
the share behind trees 2.4 and 6.9. Where the app calls one alternative at least 10 points sunnier than another, it is
right in 270 of 270 cases. (The kinds were learned from the same part of the city. How well the skies
themselves fit reality is the table above.) A pavement can differ from the middle, so the app rounds to 10 %.

## What it doesn't know

- **Clouds.** It is the sun of a clear sky, and the layer says so.
- **Which tree has leaves when.** The app calls it "tree shade" from June to September, and "behind trees" in
  the other months. In May and October it depends on the tree and the year.
- **Changes since the flight** (Münster: January 2024, Lower Saxony: 2010 to 2025, 57 % of it 2017 or older, Bremen 2017,
  Bremerhaven 2015):
  new houses, felled trees.
- **Hills more than 400 m away**, which matter when the sun is low.
- **Streets without a line are unknown,** never "sunny": tunnels, roofed ways, squares, and the last
  400 m before the edge of the height data. Hamburg lies inside the bounds of Lower Saxony's archive but isn't in its
  heights. Where no street in view has a line, the layer says that there is no data yet.
- **Live traffic isn't drawn at the same time** (its lines and its reports, `apps/web/src/traffic/shown.ts`): its green and yellow
  look like "behind trees" and "sun". The layer says that it is hidden, and asking for the traffic ends sun and shade. A car route
  keeps the colours of its own busy stretches.
- It says nothing about ice. Shade is no ice warning, and sun is no all-clear.
