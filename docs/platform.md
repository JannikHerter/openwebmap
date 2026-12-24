# OpenWebMap for other websites

How a website, an app or a program of yours can use our map, search and routing. Decided in
[ADR 0027](decisions/0027-open-platform.md).

> **Not open yet.** This describes what the code does. No public server offers it: `openwebmap.org` answers only
> its own apps. You can run it on a server of your own today ([below](#your-own-server)). `api.maps.example.org`
> stands for that server.

## A site that uses the Google Maps JavaScript API today

Change the address of the script, nothing else:

```html
<!-- before -->
<script src="https://maps.googleapis.com/maps/api/js?key=…&libraries=places&callback=initMap" async></script>
<!-- after -->
<script src="https://api.maps.example.org/compat/v1/maps.js?libraries=places&callback=initMap" async></script>
```

`callback`, `language` and `region` mean the same as before. `key`, `v` and `libraries` may stay: everything is
always there, without a key. Loaders that build the address themselves need it changed in their code.
A site with a `Content-Security-Policy` has to allow the new host in `script-src`, `worker-src` (`blob:` too),
`connect-src` and `img-src`.

**There:** maps with styles (JSON), markers (old and advanced), info windows, lines, areas, circles, own overlays and tile
layers, GeoJSON (`Data`), heat maps, drawing tools, KML, clusterers and other plugins, geocoder, directions,
distance matrix, place search and autocomplete (the classes from before 2025).

**Different or missing:**
- Details, search and routes only in our [countries](../README.md). Elsewhere: a coarse map of the world.
- No aerial images: `satellite` and `hybrid` show the road map. No Street View, no 3D globe.
- Places have no ratings, photos and prices. Place ids are ours: ids you stored from elsewhere aren't found.
- Newer parts that are there: `Place`, `AutocompleteSuggestion`, `gmp-place-autocomplete` (without opening hours, photos, ratings), `gmp-map` and `gmp-advanced-marker`.
- Not yet: the new `routes.*` classes and the other web components (`gmp-place-details` …).
- The page's console says it once when a page asks for something we don't have.

When you move, take your own data with you, not Google's: addresses it geocoded for you may not be kept.
Geocode your own address list again. Whether both maps may be shown side by side depends on your contract with Google.

OpenWebMap is compatible with the Google Maps JavaScript API. It is not affiliated with, endorsed by or
sponsored by Google. Google Maps is a trademark of Google LLC.

## The interfaces

All are `GET`, answer JSON, need no key and allow every site (CORS). `lat`, `lon` in degrees.

| Address | Points | Question | Answer |
|---|---|---|---|
| `/v1/search` | 1 | `q`, and `lat`, `lon`, `zoom` (what is near counts more), `lang`, `limit` up to 50, `bbox`, `osm_tag`, `layer` | GeoJSON, [Photon's](https://github.com/komoot/photon#api) form |
| `/v1/reverse` | 1 | `lat`, `lon`, `radius` up to 50 km, `lang`, `limit` | the same |
| `/v1/route` | 5, and 5 more for every 300 km | `json`: [Valhalla's](https://valhalla.github.io/valhalla/api/turn-by-turn/api-reference/) question with up to 10 `locations`, `costing`, `costing_options`, `alternates` up to 2, `units`, `language`, `date_time` | Valhalla's |
| `/v1/route/optimized` | the same | the same: the order of the stops between is ours to choose | Valhalla's |
| `/v1/matrix` | 5 for every 10 pairs | `json`: `sources`, `targets`, `costing`, up to 100 pairs | Valhalla's |
| `/v1/isochrone` | 10 | `json`: one place, `costing`, `contours` up to 60 min or km | GeoJSON |
| `/v1/transit/plan` | 25 | `fromPlace`, `toPlace` (`lat,lon`), `time`, `arriveBy`, `numItineraries` up to 6, `transitModes`, `maxTransfers` | [MOTIS's](https://github.com/motis-project/motis) v6 |
| `/v1/status` | 0 | | what this server offers, its area, how busy it is |

Longest route: 1,500 km by car, 150 km by bike, 50 km on foot.

**Show the credits.** Each answer has `attribution`: name, licence and address of who made the data. Show them next to it.
The map shows its own.

**Errors** are `{"error": {"code", "message"}}`: 400 `bad_request` or `too_far`, 404 `not_offered`, 429 `visitor`, `site` or `all` (with
`Retry-After`), 503 `busy`. `RateLimit-Limit` and `RateLimit-Remaining` say what your site has left today.

## Limits

| | A site, each day (UTC) | All sites |
|---|---|---|
| first map views (a visitor's later views aren't counted) | 20,000 | 500,000 |
| points | 5,000 | 500,000 |

And a visitor may use 60 points at once, gets 2 back each second, and has 2,000 a day. No downloading of whole areas, no collecting
of all addresses of a town. For more: your own server.

## What you can count on

It is a hobby project on one server. **There is no guaranteed availability.** What we promise:
- Within a version (`/v1/`, `/compat/v1/`) things are added, never changed or taken away.
- A new version runs beside the old one, and we announce an end 12 months ahead, if we can run the server that long.
- Everything is open source and the data is open: if we stop, you can go on.

## Privacy, for your page

Text for your privacy notice. It isn't legal advice, please check it:

> This page shows a map from OpenWebMap ([operator, address]). To load it, your browser contacts the
> operator's server in [country], which receives your IP address, as every web server does. It uses it to send the map
> and to limit excessive use, and doesn't store it. It learns that a visitor of this website asked, not which page. It sets no cookies, stores nothing in
> your browser beyond its normal cache, and doesn't pass data to others. Legal basis: [our legitimate interest in showing our location].

We are responsible for our server ourselves and don't work on your behalf, so there is no processing contract. Whether your page needs consent is
for you to decide. It needs less thought if the map loads only after a click.

## Your own server

The same code as on `openwebmap.org`: set it up as in [hosting.md](hosting.md), then add the compose file for
other sites:

```bash
OWM_PLATFORM_SITE=api.maps.example.org OWM_PLATFORM_OFFERS=search,route OWM_PLATFORM_COMPAT=1 \
  docker compose -f infra/docker-compose.yml … -f infra/compose.platform.yml … up -d
```

- `OWM_PLATFORM_OFFERS`: `search`, `route`, `transit`. Empty: only the map. `OWM_PLATFORM_COMPAT=1`: the layer too.
- `OWM_PLATFORM_SITE_POINTS`, `_ALL_POINTS`, `_SITE_MAPS`, `_ALL_MAPS`: the limits above.
- `OWM_PLATFORM_SITES`: a file with other amounts for single sites, 0 blocks:
  `{"example.org": {"points": 100000, "maps": 200000}, "spam.example": {"points": 0, "maps": 0}}`.
- `docker compose exec platform node -e 'fetch("http://localhost:8097/health").then(r=>r.text()).then(console.log)'` shows what the sites used today.
- To close it again: the same command without that file, and `--remove-orphans`.
