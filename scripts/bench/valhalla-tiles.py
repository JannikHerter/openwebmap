#!/usr/bin/env python3
"""What a Valhalla routing graph (valhalla_tiles.tar) is made of, and how two builds differ.

    python3 -I scripts/bench/valhalla-tiles.py sections data/valhalla/valhalla_tiles.tar
    python3 -I scripts/bench/valhalla-tiles.py diff a/valhalla_tiles.tar b/valhalla_tiles.tar

sections: bytes per tile section and hierarchy level, from each tile's header (layout of
Valhalla 3.9's baldr/graphtileheader.h: a 272-byte header, then fixed-size records, then the
variable sections at the offsets the header lists). The edge info section is split further
into its records' parts (way id and flags, name references, encoded shape, encoded
elevation), found through the directed edges that point at them.

diff: compares the tiles of two builds byte for byte, except the header fields that name
the build rather than the graph (dataset_id: the highest OSM changeset id read; the build id
in checksum_'s high bits: a hash of the input file names; date_created). Lists the tiles
that differ and in which section. "identical" means every route, name, shape and attribute
read from the tiles is the same; GraphIds included, so the traffic service's match cache and
the app's offline regions would not notice the change. But two builds of Valhalla 3.9.3
with the same input and settings are not identical either: the complex restrictions of
levels 0 and 1 and a few flags differ from run to run (its stages shuffle their tiles with
std::random_device; docs/research/2026-12-routing-build-scale.md lists what to expect).
Compare a change against that noise, and its answers with valhalla-compare.py. Restriction
sections that hold the same records in another order are marked as such.

Only reads. Needs numpy (for the directed edges); the tar is read once, front to back.
"""

import struct
import sys
import tarfile
from collections import defaultdict

import numpy as np

HEADER = 272
# record sizes (static_asserts and bitfields in baldr/*.h of 3.9)
NODE, TRANSITION, EDGE, EDGE_EXT, ACCESS, SIGN, LANES, ADMIN = 32, 8, 48, 8, 16, 8, 8, 16
# header byte ranges that differ between builds of the same graph
VOLATILE = [(32, 40, "dataset_id"), (94, 96, "build id"), (112, 116, "date_created")]


def header(b):
    (word0,) = struct.unpack_from("<Q", b, 0)
    (counts,) = struct.unpack_from("<Q", b, 40)
    transitions, lanes = struct.unpack_from("<II", b, 48)
    (w64,) = struct.unpack_from("<Q", b, 64)
    (w72,) = struct.unpack_from("<Q", b, 72)
    crf, crr, ei, text = struct.unpack_from("<IIII", b, 96)
    lane_conn, predicted, size, circles = struct.unpack_from("<IIII", b, 216)
    # bin_offsets_: where each of the 5x5 bins of the spatial index ends (in GraphIds)
    bins = struct.unpack_from("<25I", b, 116)[-1]
    return {
        "has_elevation": (word0 >> 62) & 1,
        "has_ext": (word0 >> 63) & 1,
        "nodes": counts & 0x1FFFFF,
        "edges": (counts >> 21) & 0x1FFFFF,
        "predicted": (counts >> 42) & 0x1FFFFF,
        "transitions": transitions & 0x3FFFFF,
        "turnlanes": lanes & 0x1FFFFF,
        "signs": (w64 >> 24) & 0xFFFFFF,
        "access": w72 & 0xFFFFFF,
        "admins": (w72 >> 24) & 0xFFFF,
        "bins": bins,
        "offsets": {
            "complex restrictions fwd": crf,
            "complex restrictions rev": crr,
            "edge info": ei,
            "text (names)": text,
            "lane connectivity": lane_conn,
            "predicted speeds": predicted,
            "bounding circles": circles if circles != size else 0,
        },
        "size": size,
    }


def sections(b):
    """{section: bytes} of one tile; the edge info section split into its parts. Order as in
    the tile; "bounding circles" (one per edge bin entry, 3.9's build_bounding_circles) come
    right after the bins."""
    h = header(b)
    fixed = [
        ("header", HEADER),
        ("nodes", h["nodes"] * NODE),
        ("node transitions", h["transitions"] * TRANSITION),
        ("directed edges", h["edges"] * EDGE),
        ("directed edges ext", h["edges"] * EDGE_EXT if h["has_ext"] else 0),
        ("access restrictions", h["access"] * ACCESS),
        ("signs", h["signs"] * SIGN),
        ("turn lanes", h["turnlanes"] * LANES),
        ("admins", h["admins"] * ADMIN),
        # the edges in each bin of the tile (loki's spatial index; level 2 only)
        ("edge bins (search index)", h["bins"] * 8),
    ]
    out = dict(fixed)
    pos = sum(n for _, n in fixed)
    offs = sorted((o, name) for name, o in h["offsets"].items() if o)
    if not offs or offs[0][0] != pos:
        # transit records or a layout this script doesn't know
        out["unaccounted fixed"] = (offs[0][0] if offs else h["size"]) - pos
    bounds = offs + [(h["size"], "end")]
    for (start, name), (end, _) in zip(bounds, bounds[1:]):
        out[name] = out.get(name, 0) + end - start
    if h["offsets"]["edge info"] and h["edges"]:
        out.update(edge_info_parts(b, h))
    return out, h


def edge_info_parts(b, h):
    ei, text = h["offsets"]["edge info"], h["offsets"]["text (names)"]
    start = HEADER + h["nodes"] * NODE + h["transitions"] * TRANSITION
    edges = np.frombuffer(b, dtype="<u8", count=h["edges"] * 6, offset=start).reshape(-1, 6)
    recs = np.unique((edges[:, 1] & ((1 << 25) - 1)).astype(np.int64))
    ends = np.append(recs[1:], text - ei)
    parts = defaultdict(int)
    for off, end in zip(recs.tolist(), ends.tolist()):
        p = ei + off
        # EdgeInfoInner: three 32-bit words, the third with the counts
        (w2,) = struct.unpack_from("<I", b, p + 8)
        names, shape, ext = w2 & 0xF, (w2 >> 4) & 0xFFFF, (w2 >> 28) & 0x3
        parts["  edge info: way id, flags"] += 12 + ext
        parts["  edge info: name refs"] += 4 * names
        parts["  edge info: shape"] += shape
        # the rest: encoded elevation (a varint count, then one byte per sample) and padding
        parts["  edge info: elevation + rest"] += (end - off) - 12 - ext - 4 * names - shape
    parts["  edge info records"] = len(recs)
    return parts


def tiles(path):
    with tarfile.open(path) as t:
        for m in t:
            if m.isfile() and m.name.endswith(".gph"):
                f = t.extractfile(m)
                assert f is not None
                yield m.name, f.read()


def cmd_sections(path):
    by_level = defaultdict(lambda: defaultdict(int))
    total = defaultdict(int)
    counts = defaultdict(int)
    for name, b in tiles(path):
        level = name.lstrip("./").split("/")[0]
        s, h = sections(b)
        for k, v in s.items():
            by_level[level][k] += v
            total[k] += v
        counts[level] += 1
        for k in ("nodes", "edges"):
            total["# " + k] += h[k]
    whole = sum(v for k, v in total.items() if not k.startswith(("  ", "#")))
    levels = sorted(by_level)
    print(f"{'section':32}" + "".join(f"{'level ' + lv:>12}" for lv in levels) + f"{'all MB':>12}{'share':>8}")
    for k in sorted(total, key=lambda k: (k.startswith("#"), k.startswith("  ") and k.endswith("records"), -total[k] if not k.startswith("  ") else 0)):
        if k.startswith("#"):
            continue
        rec = k.endswith("records")
        row = f"{k:32}" + "".join(f"{by_level[lv].get(k, 0) / (1 if rec else 1e6):>12.1f}" for lv in levels)
        row += f"{total[k] / (1 if rec else 1e6):>12.1f}" + ("" if rec else f"{total[k] / whole:>8.1%}")
        print(row)
    print(f"{'tiles':32}" + "".join(f"{counts[lv]:>12}" for lv in levels))
    print(f"total {whole / 1e6:.1f} MB in tiles; {total['# nodes']} nodes, {total['# edges']} directed edges")


def masked(b):
    m = bytearray(b[:HEADER])
    for s, e, _ in VOLATILE:
        m[s:e] = bytes(e - s)
    return bytes(m) + b[HEADER:]


def restrictions(b, start, end):
    """The complex restriction records of one section, sorted (24 bytes + 8 per via edge)."""
    recs, p = [], start
    while p < end:
        (w2,) = struct.unpack_from("<Q", b, p + 16)
        n = 24 + 8 * ((w2 >> 16) & 0x1F)
        recs.append(b[p : p + n])
        p += n
    return sorted(recs)


def where(a, b):
    """The sections of tile a in which b differs (build-specific header fields aside)."""
    a, b = masked(a), masked(b)
    _, h = sections(a)
    s, _ = sections(a)
    _, hb = sections(b)
    if (h["nodes"], h["edges"], h["size"]) != (hb["nodes"], hb["edges"], hb["size"]):
        return [f"layout ({h['nodes']}/{hb['nodes']} nodes, {h['edges']}/{hb['edges']} edges, {h['size']}/{hb['size']} bytes)"]
    out, pos = [], 0
    for name, n in s.items():
        if name.startswith("  ") or not n:
            continue
        x, y = a[pos : pos + n], b[pos : pos + n]
        if name == "header":
            # the low 48 bits of checksum_: a hash of the tile's data, so it follows any change
            if x[88:94] != y[88:94]:
                out.append("header: tile hash")
            if x[:88] + x[94:] != y[:88] + y[94:]:
                out.append("header")
        elif x != y:
            if name.startswith("complex restrictions") and restrictions(a, pos, pos + n) == restrictions(b, pos, pos + n):
                name += " (same records, other order)"
            out.append(name)
        pos += n
    return out


def cmd_diff(pa, pb):
    a = dict(tiles(pa))
    vol = defaultdict(int)
    only_b, differ, same = [], [], 0
    for name, tb in tiles(pb):
        ta = a.pop(name, None)
        if ta is None:
            only_b.append(name)
            continue
        for s, e, what in VOLATILE:
            if ta[s:e] != tb[s:e]:
                vol[what] += 1
        if masked(ta) == masked(tb):
            same += 1
        else:
            differ.append((name, where(ta, tb)))
    print(f"identical tiles (build-specific header fields aside): {same}")
    print("build-specific header fields that differ: " + (", ".join(f"{k} in {v} tiles" for k, v in vol.items()) or "none"))
    print(f"only in {pa}: {len(a)}  only in {pb}: {len(only_b)}  differing: {len(differ)}")
    by_section = defaultdict(int)
    for _, secs in differ:
        for s in secs:
            by_section[s] += 1
    for s, n in sorted(by_section.items(), key=lambda x: -x[1]):
        print(f"  {n:6} tiles differ in {s}")
    for name, secs in differ[:20]:
        print(f"  {name}: {', '.join(secs)}")
    for name in list(a)[:10] + only_b[:10]:
        print(f"  only in one: {name}")
    return 0 if not (a or only_b or differ) else 1


def main():
    if len(sys.argv) == 3 and sys.argv[1] == "sections":
        cmd_sections(sys.argv[2])
    elif len(sys.argv) == 4 and sys.argv[1] == "diff":
        sys.exit(cmd_diff(sys.argv[2], sys.argv[3]))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
