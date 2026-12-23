# Our Valhalla for building routing graphs

`scripts/data/build-routing.sh` builds graphs with an image of its own:
`scripts/data/build-routing-valhalla.sh` compiles `valhalla_build_tiles` from Valhalla 3.9.3
with `build.patch` and puts it into the upstream image. The graphs are the same as upstream's. The
service has an image of its own with another patch (`infra/valhalla`, lower bounds for long
routes, [ADR 0023](../../../docs/decisions/0023-lower-bounds-for-long-routes.md)): it reads the
finished graph and doesn't touch how one is built. `VALHALLA_BUILD_IMAGE=upstream` builds without the patch.

## The problem

The build writes what it parsed into temporary files several times the size of the graph
(`ways.bin`, `way_nodes.bin`, `nodes.bin`, `edges.bin`, `edge_shapes.bin`) and reads them through
`mmap`. `nodes.bin` is sorted by place, tile after tile. The files it points into are in the
order of the OSM way ids, so by age: neighbouring streets lie gigabytes apart. While the files
fit into memory nobody notices. Once they don't, nearly every edge of every tile costs a
disk read, and the kernel reads some more around each.

## What the patch does

1. **Ways in map order** (`pbfgraphparser.cc`, `OrderWaysSpatially`). After the nodes are
   parsed, the ways are renumbered by the tile of their first node and, within it, along a
   Hilbert curve. Edges and shapes are made way by way, so they come out in map order too, and a
   tile's data is in one place in each file.
2. **The same edges in the same order** (`node_expander.h`). Valhalla orders equal edges of a
   node by their position in the file, which now differs. The patch compares the OSM way id
   first, which was that position's order. It sits in four bytes that were padding.
3. **Tiles in order** (`graphenhancer.cc`, `elevationbuilder.cc`, `restrictionbuilder.cc`,
   `graphvalidator.cc`). These stages shuffled their queue of tiles, so every tile's neighbours
   had to be read again.
4. **Less disk** (`sequence.h`, `graphbuilder.cc`, `util.cc`). Sorting a file gives its blocks
   back while they are merged into the sorted one, and the large temporary files are deleted
   after the last step that reads them.
5. Two switches, off by default: `VALHALLA_EXTRACT_MOVE=1` deletes each loose tile once it is in
   the archive (build-routing.sh sets it), `VALHALLA_RELEASE_INPUT=1` empties the OSM file once it
   is parsed (`VALHALLA_BUILD_RELEASE_OSM=1`, for disposable machines).

## Limits

build-routing.sh is not affected by these: it merges the extracts into one file, sorted by id, and
starts every build in an empty directory.

- **No resuming.** Files are freed while they are read. After a crash or a full disk start over
  from the OSM file; a `parsenodes` that was killed must not be run again on what it left, it
  wouldn't notice the holes.
- **One OSM file.** With several, or with `pedestrian_areas` on, the edges of a node can come
  out in another order than upstream's. That is a different numbering, not a wrong graph.
- Two different ways that both start and end at the same node and tie in every property
  Valhalla sorts by can come out in another order. Not seen in Belgium.
- Way ids above 2^32 stop the build (OSM is at 1.4 billion).
- Valhalla's own tests don't compile with the patch (`ParseNodes` has one more parameter).

## A new Valhalla version

`infra/valhalla/Dockerfile` and `VERSION` / `COMMIT` in build-routing-valhalla.sh have to name the
same version, the script refuses otherwise. To move the patch:

```bash
git clone --recurse-submodules --branch <version> https://github.com/valhalla/valhalla.git && cd valhalla
git apply --3way <this folder>/build.patch     # fix conflicts, then:
git diff HEAD >…/scripts/data/valhalla-build/build.patch
```

Then check that the graph is still upstream's: build a country with each
(`scripts/bench/valhalla-build/run.sh`, `IMAGE=` selects the image) and compare the tiles
(`scripts/bench/valhalla-tiles.py diff`) and the answers (`scripts/bench/valhalla-compare.py`).
Two upstream builds differ in a few tiles as well
(docs/research/2026-12-routing-build-scale.md): that is the measure.
