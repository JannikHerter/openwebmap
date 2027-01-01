# Check walking access along a GPX track

When calculated directions leave a track, look for a general access restriction
where the sign might apply only to vehicles. Keep the GPX local. In
[Overpass Turbo](https://overpass-turbo.eu/), zoom to a small area around the
detour, run this query and export the **raw OSM data** as JSON.

```overpass
[out:json][timeout:35];
way["highway"]["access"~"^(agricultural|forestry|agricultural;forestry|forestry;agricultural)$"]({{bbox}})->.ways;
.ways out geom;
rel(bw.ways)["route"~"^(hiking|foot)$"];
out body;
```

```sh
node scripts/research/gpx-access.ts ways.json walk.gpx another.gpx
```

The command reads local files and prints JSON. For each way it reports the
longest approximate overlap in metres, any traffic sign tags on the way and
direct membership of walking routes. It samples every 10 m along the way and
looks for at least 40 m within 8 m of one original GPX segment, with progress
along the segment in either direction. It skips areas, explicit foot rules and
qualified access tags. Short links and offset tracks may be missed. Nearby
parallel paths and sparse GPX points can produce false matches.

A match is a reason to check the location. A route may be outdated or based
on the same OSM data. Check both ends, supplementary plates, gates, other
restrictions and current local evidence before considering an edit.
[OSM access](https://wiki.openstreetmap.org/wiki/Key:access) applies to walkers
too unless a more specific tag overrides it. In Germany,
[signs 250 and 260](https://www.gesetze-im-internet.de/stvo_2013/anlage_2.html)
restrict vehicles and motor vehicles respectively. If the restriction with an
agricultural exception is genuinely limited to those modes, check whether
`vehicle=agricultural` or `motor_vehicle=agricultural` describes it.
The report makes no edits and does not change routing. Credit
[OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
when sharing results.
