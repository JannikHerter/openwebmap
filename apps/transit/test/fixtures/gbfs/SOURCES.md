# GBFS fixtures

Real responses fetched once on 2026-11-27, trimmed to a few stations, vehicles and zones
(original order of entries kept: zone order matters for geofencing).

| Directory       | Feed                                                              | Version | Publisher / licence               |
| --------------- | ----------------------------------------------------------------- | ------- | --------------------------------- |
| `callabike`     | https://api.mobidata-bw.de/sharing/gbfs/v3/callabike/gbfs        | 3.0     | MobiData BW, DL-DE-BY-2.0         |
| `dottstuttgart` | https://api.mobidata-bw.de/sharing/gbfs/v3/dott_stuttgart/gbfs   | 3.0     | MobiData BW, DL-DE-BY-2.0         |
| `nextbikele`    | https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_le/gbfs.json     | 2.3     | nextbike, CC0-1.0                 |
| `donkeykiel2`   | https://stables.donkey.bike/api/public/gbfs/2/donkey_kiel/gbfs.json | 2.3  | Donkey Republic, CC0-1.0          |
| `esel`          | https://di.esel.ac/gbfs/gbfs.json                                 | 3.2-RC  | esel.ac Bikesharing e. V., CC BY 4.0 |

Licence texts: [DL-DE-BY-2.0](https://www.govdata.de/dl-de/by-2-0),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),
[CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/).

What each one covers: station-based with a known `any_station` constraint and zones that
forbid ride start (Call a Bike); free floating `hybrid` scooters with per-type zones, virtual
stations (Dott); 2.x `ride_allowed` zones with holes, `station_area`, bikes parked at stations,
unknown return constraints (nextbike); 2.x per-type counts including zeros (Donkey); a zone
without rules plus `global_rules` (esel.ac).
