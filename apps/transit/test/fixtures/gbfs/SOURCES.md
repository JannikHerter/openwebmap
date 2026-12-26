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

Fetched once on 2026-12-25, trimmed the same way, for `gbfs-families.test.ts`:

| Directory          | Feed                                                                          | Version | Publisher / licence                     |
| ------------------ | ----------------------------------------------------------------------------- | ------- | --------------------------------------- |
| `nextbikevienna`   | https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_wr/gbfs.json                  | 2.3     | nextbike, CC0-1.0                       |
| `donkeycopenhagen` | https://stables.donkey.bike/api/public/gbfs/3.0/donkey_copenhagen/gbfs.json   | 3.0     | Donkey Republic, CC0-1.0                |
| `berylleeds`       | https://beryl-gbfs-production.web.app/v2_2/Leeds/gbfs.json                    | 2.2     | Beryl, CDLA-Permissive-2.0              |
| `jcdecauxlyon`     | https://api.cyclocity.fr/contracts/lyon/gbfs/v3/gbfs.json                     | 3.0     | JCDecaux, Licence Ouverte 1.0           |
| `ecovelonimes`     | https://api.gbfs.ecovelo.mobi/nemovelo/gbfs.json                              | 3.0     | Ecovelo, Licence Ouverte 2.0            |
| `citizrennes`      | https://backend.citiz.fr/public/provider/19/gbfs/v3.1/gbfs.json               | 3.1     | Citiz, CC0-1.0                          |
| `oslobysykkel`     | https://gbfs.urbansharing.com/oslobysykkel.no/gbfs.json                       | 2.3     | Oslo Bysykkel, NLOD 2.0                 |
| `calais`           | https://stce.transdev-hdf.fr/gbfs/                                            | 1.0     | SITAC Calais, Licence Ouverte 2.0       |

Licence texts: [DL-DE-BY-2.0](https://www.govdata.de/dl-de/by-2-0),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),
[CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/),
[CDLA-Permissive-2.0](https://cdla.dev/permissive-2-0/),
[Licence Ouverte 1.0](https://www.etalab.gouv.fr/wp-content/uploads/2014/05/Licence_Ouverte.pdf),
[Licence Ouverte 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf),
[NLOD 2.0](https://data.norge.no/nlod/en/2.0).

What each one covers: station-based with a known `any_station` constraint and zones that
forbid ride start (Call a Bike); free floating `hybrid` scooters with per-type zones, virtual
stations (Dott); 2.x `ride_allowed` zones with holes, `station_area`, bikes parked at stations,
unknown return constraints (nextbike); 2.x per-type counts including zeros (Donkey); a zone
without rules plus `global_rules` (esel.ac).
