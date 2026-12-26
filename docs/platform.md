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
<script src="https://api.maps.example.org/compat/v0/maps.js?libraries=places&callback=initMap" referrerpolicy="no-referrer" async></script>
```

`callback`, `language` and `region` mean the same as before. `v` and `libraries` may stay: everything is
always there. Take your `key` out: nobody needs it here, and it would be sent to a server that isn't Google's. Loaders that build the address themselves need it changed in their code.
A site with a `Content-Security-Policy` has to allow the new host in `script-src`, `worker-src` (`blob:` too),
`connect-src` and `img-src`.

**There:** maps with styles (JSON), markers (old and advanced), info windows, lines, areas, circles, own overlays and tile
layers, GeoJSON (`Data`), heat maps, drawing tools, KML, clusterers and other plugins, geocoder, directions,
distance matrix, place search and autocomplete (the classes from before 2025).

**Different or missing:**
- Details, search and routes only in our [countries](../README.md). Elsewhere: a coarse map of the world.
- No aerial images: `satellite` and `hybrid` show the road map. No Street View, no 3D globe.
- Places have no ratings, photos, prices and no "open now". Place ids are ours: ids you stored from elsewhere aren't found. Ours are found
  again later, as long as the place is on the map: store them as they are.
- **What we can't answer is refused** with `REQUEST_DENIED`, not answered with something else: public transport (`TRANSIT`), a search by
  "open now", price, rating or phone number, and kinds of place we don't know. The same goes for all searches and routes where a server offers only the map.
- If you show search results without a map, show the credits: `html_attributions` (`attributions` of a `Place`), as before. Our own
  suggestion lists show them themselves.
- Our script asks Google for nothing. Your page may: web fonts, pictures an old clusterer names, tiles of your own. Look at the network panel of your browser.
- Newer parts that are there: `Place`, `AutocompleteSuggestion`, `gmp-place-autocomplete` (without opening hours, photos, ratings), `gmp-map` and `gmp-advanced-marker`.
- Names and addresses never contain `<`, `>`, quotes or `\`, but characters that look like them (`‹ › ” ’ /`): anybody can write on
  OpenStreetMap, and many pages show `place.name` as HTML. A `website` is always `http(s)`.
- A route has at most eight stops between its start and end.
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
| `/v0/search` | 1 | `q`, and `lat`, `lon`, `zoom` (what is near counts more), `lang`, `limit` up to 50, `bbox`, `osm_tag` and `layer` (up to 10 each) | GeoJSON, [Photon's](https://github.com/komoot/photon#api) form |
| `/v0/reverse` | 1 | `lat`, `lon`, `radius` up to 50 km, `lang`, `limit`, `osm_tag`, `layer` | the same |
| `/v0/route` | 5, and more for a long one: 25 for 300 km by car, 19 for 100 km by bike, 15 for 50 km on foot | `json`: [Valhalla's](https://valhalla.github.io/valhalla/api/turn-by-turn/api-reference/) question with up to 10 `locations`, `costing`, `costing_options`, `alternates` up to 2, `units`, `language`, `directions_type`, `directions_options`, `date_time` | Valhalla's |
| `/v0/route/optimized` | the same, and a matrix of all stops | the same: the order of the stops between is ours to choose | Valhalla's |
| `/v0/matrix` | 10 for every 25 pairs, more over long distances | `json`: `sources`, `targets`, `costing`, up to 100 pairs | Valhalla's |
| `/v0/isochrone` | 10 for every 15 minutes | `json`: one place, `costing`, `contours` up to 2, each `time` up to 60 (minutes) or `distance` up to 25 (km), `polygons` | GeoJSON |
| `/v0/status` | 0 | | what this server offers, its area, how busy it is |

The prices are those of our own apps ([ADR 0030](decisions/0030-limits-per-client.md)). Public transport isn't offered.

Longest route: 1,500 km by car, 300 km by scooter, 150 km by bike, 50 km on foot. In a matrix and for
`route/optimized`, two places may be 400 km apart by car, 200 by scooter, and as far as a route by bike and on foot.

**Show the credits.** Each answer has `attribution`: name, licence and address of who made the data. Show them next to it.
The map shows its own.

**Errors** are `{"error": {"code", "message"}}`. Go by the code, the message may change:

| | |
|---|---|
| 400 | `bad_request`, `too_far`, `no_route` (there is no way, or no street near a place) |
| 403 | `blocked`: this site can't use this server |
| 404 | `not_offered`, `not_found` |
| 429 | `visitor`, `site` or `all`: whose amount is used up. `Retry-After` says when to ask again |
| 502, 504 | `unavailable`, `too_large`, `timeout` |
| 503 | `busy`: ask again in a few seconds. It cost no points |

`RateLimit-Limit` and `RateLimit-Remaining` say what your site has left today.

## Limits

| | One visitor | Your site, a day (UTC) | All sites, a day |
|---|---|---|---|
| the map: a first view is about 1 MB, later ones less | 200 MB at once, then 1 MB a second, 3 GB a day | 20 GB | 500 GB |
| questions, in points | 100 at once, then 2 a second, 2,000 a day | 5,000 | 500,000 |

A visitor's amounts come back little by little, not at midnight. Your site's amount is for fairness, not a guarantee: we know a site only by the
name that browsers send, each subdomain counts for itself, and a program can pretend to be your site and use it up.
The map comes in pieces of at most 4 MB. No downloading of whole areas, no collecting of all addresses of a town.
For more: your own server.

## What you can count on

It is a trial on one server of a hobby project. **There is no guaranteed availability, and `v0` may still change.** What we plan for `v1`, after a few
sites have tried it:
- Within a version things are added, never changed or taken away.
- A new version runs beside the old one, and we announce an end 12 months ahead, if we can run the server that long.

Everything is open source and the data is open: if we stop, you can go on.

## Privacy, for your page

Text for your privacy notice. It isn't legal advice, please check it:

> This page shows a map from OpenWebMap ([operator, address]). To load it, your browser contacts the
> operator's server in [country], which receives your IP address, as every web server does. It uses it to send the map
> and to limit excessive use: for that it keeps a salted hash of it in memory, for a minute to a day,
> depending on how much was asked. It doesn't store the address. It learns that a visitor of this website asked, not which page. It sets no cookies, stores nothing in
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

- `OWM_PLATFORM_OFFERS`: `search`, `route`. Empty: only the map, which is the best way to begin. `OWM_PLATFORM_COMPAT=1`: the layer too.
- `OWM_PLATFORM_SITE_POINTS`, `_ALL_POINTS`, `_SITE_GB`, `_ALL_GB`: the limits above. For sites of your own alone, raise the site's to that of all.
- `OWM_PLATFORM_VISITOR_BURST`, `_VISITOR_PER_SECOND`, `_VISITOR_PER_DAY`: a visitor's points.
- `OWM_PLATFORM_DOWNLOADS`: pieces of the map and files of the script on their way at the same time, 128.
- `OWM_PLATFORM_BLOCKED`: host names that get nothing, with their subdomains: `"spam.example bad.example"`.
- `/legal-notice.html` there is your server's: put your address and your data's sources into it (`apps/web/public`). The answers' `attribution` names it.
- `docker compose exec platform node -e 'fetch("http://localhost:8098/health").then(r=>r.text()).then(console.log)'` shows what the sites used today.
- To close it again: the same command without that file, and `--remove-orphans`.
