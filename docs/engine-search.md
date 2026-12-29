# Search from static files

The search part of the engine ([ADR 0026](decisions/0026-engine-on-the-device.md)): the user's own device finds places and addresses, and loads only small parts of one static file.

| Where | What |
|---|---|
| `engine/crates/owm-search` | the ranking, the same code for the server and the device; `src/pack` reads the file |
| `engine/crates/owm-ffi`, feature `search` | the job `search` for WebAssembly: a request as the geocoder gets it (`/api?q=…`, `/reverse?…`), its answer |
| `engine/tools/search-pack` | builds the file from the geocoder's index (`build`), asks it (`ask`, `serve`) and measures it (`typing`) |

The device can't do everything the server does yet: chains (`/brand`), places along a route (`/along`) and what is inside a building (`/inside`) are the server's. Of the word for a kind of
place ("burg") it knows the areas around the map and the best known places, so it can miss one far away.

## In the web app

**It is off for everyone.** It is on in a browser that knows where the files are, for example with a development server that has them (below):

```js
localStorage["owm:searchFiles"] = '"/data/current.json"';
```

`current.json` names the release in service and that one its files ([hosting](hosting.md#the-engines-packs)). The app brings the module itself (`search.wasm`, from `engine/build.sh`).
A worker searches (`apps/web/src/engine/deviceSearch.worker.ts`); it, the module and the file's table of contents are loaded once the map is there. `src/search/geocoder.ts` decides who
answers: what the files can't answer or what fails, the server does. It is also asked when the device has no answer after 8 s, and after a failure it answers alone for a minute.
The search box that is there before the app is (`src/first/search.ts`) still asks the server. After a change of the setting, reload the page.

While someone types, only the oldest search goes on next to the newest one. Between them they would compute one after the other. A search that is given up stops at its next step.

For a development server: build a file, then publish it into the folder's `.engine` (that takes it away from where it is).

```bash
(cd engine/tools/search-pack && cargo run --release -- build --index <the geocoder's index> --out search.pack --bbox 5.7,49.4,6.6,50.2)
python3 -I scripts/data/publish-packs.py out/.engine publish europe search=engine/tools/search-pack/search.pack
OWM_TILES=$PWD/out pnpm dev:web
```
