"""The car roads of an OpenStreetMap extract, and what the map says about a stretch of them.

Metres everywhere: a point is (longitude, latitude) times metres per degree at the extract's middle.
"""
import math
import re
from array import array

import numpy as np
import osmium
import pandas as pd
import shapely
from scipy.spatial import cKDTree

CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "service"]
RANK = {c: i for i, c in enumerate(CLASSES)}
SIGNAL, YIELD, CALMING, RING = 1, 2, 4, 8  # what is at a node
EATING = ("restaurant", "cafe", "bar", "pub", "fast_food", "bank", "pharmacy", "bakery")
METRES_PER_DEGREE = 111320.0
CELL = 100.0
FAR = -1e9  # a node the extract doesn't have


def number(value):
    m = re.match(r"\s*(\d+(?:[.,]\d+)?)", value or "")
    return float(m[1].replace(",", ".")) if m else math.nan


def limit_of(value):
    """km/h of a maxspeed tag, NaN if there is none (or a word nobody knows)."""
    if not value:
        return math.nan
    if value == "none":
        return 140.0
    if value == "walk" or value.endswith("living_street"):
        return 10.0
    if value.endswith(":urban"):
        return 50.0
    if value.endswith(("zone30", "zone:30")):
        return 30.0
    return number(value) * (1.609344 if "mph" in value else 1)


class Roads:
    def __init__(self, pbf):
        self._read(pbf)
        self._junctions()
        self._surroundings()

    def _read(self, pbf):
        node_id, node_lat, node_lon = array("q"), array("d"), array("d")
        flags, shops, land, refs, start, rows = {}, [], [], array("q"), [0], []
        for o in osmium.FileProcessor(pbf):
            t = o.tags
            if o.is_node():
                node_id.append(o.id), node_lat.append(o.location.lat), node_lon.append(o.location.lon)
                if not t:
                    continue
                h = t.get("highway")
                flag = SIGNAL if h == "traffic_signals" or (h == "crossing" and t.get("crossing") == "traffic_signals") else 0
                flag |= YIELD if h in ("give_way", "stop") else RING if h == "mini_roundabout" else 0
                flag |= CALMING if "traffic_calming" in t else 0
                if flag:
                    flags[o.id] = flag
                if "shop" in t or t.get("amenity") in EATING:
                    shops.append((o.location.lat, o.location.lon))
            elif o.is_way():
                h = t.get("highway")
                if h is None:
                    if "landuse" in t:
                        land.append((t["landuse"], [n.ref for n in o.nodes]))
                    continue
                rank = RANK.get(h.removesuffix("_link"))
                if rank is None:
                    continue
                round_ = t.get("junction")
                rows.append((
                    o.id, rank, h.endswith("_link"), limit_of(t.get("maxspeed")), number(t.get("lanes")), number(t.get("width")),
                    t.get("oneway") in ("yes", "1", "true", "-1") or round_ == "roundabout" or rank == 0, t.get("oneway") == "-1",
                    round_ in ("roundabout", "circular"),
                    t.get("surface") in ("paving_stones", "sett", "cobblestone", "unhewn_cobblestone", "concrete:plates"),
                    t.get("surface") in ("unpaved", "gravel", "compacted", "dirt", "ground", "fine_gravel"),
                    "ref" in t, t.get("motorroad") == "yes", "bridge" in t or "tunnel" in t,
                    t.get("lit") in ("yes", "24/7"), t.get("sidewalk") in ("both", "left", "right", "yes", "separate"),
                ))
                refs.extend(n.ref for n in o.nodes)
                start.append(len(refs))
        node_id = np.frombuffer(node_id, np.int64)
        order = np.argsort(node_id, kind="stable")
        node_id, where = node_id[order], np.c_[np.frombuffer(node_lat), np.frombuffer(node_lon)][order]

        def place(ids):
            ids = np.asarray(ids, np.int64)
            k = np.minimum(np.searchsorted(node_id, ids), len(node_id) - 1)
            return np.where((node_id[k] == ids)[:, None], where[k], np.nan)

        used, self.nodes = np.unique(np.frombuffer(refs, np.int64), return_inverse=True)
        self.start = np.array(start)
        at = place(used)
        self.kx = METRES_PER_DEGREE * math.cos(math.radians(float(np.nanmean(at[:, 0]))))
        self.xy = np.nan_to_num(self.metres(at[:, 0], at[:, 1]), nan=FAR)
        self.flag = np.array([flags.get(i, 0) for i in used], np.uint8)
        table = pd.DataFrame(rows, columns=["id", "rank", "link", "limit", "lanes", "width", "oneway", "back", "roundabout", "stones", "unpaved", "numbered", "motorroad", "bridge", "lit", "sidewalk"])
        self.way = {c: table[c].to_numpy() for c in table.columns}
        shops = np.array(shops)
        self._shops = self.metres(shops[:, 0], shops[:, 1])
        self._land = []
        for kind, ids in land:
            p = place(ids)
            p = p[~np.isnan(p[:, 0])]
            if len(p) > 3:
                self._land.append((kind, shapely.Polygon(self.metres(p[:, 0], p[:, 1]))))

    def metres(self, lat, lon):
        return np.c_[np.asarray(lon) * self.kx, np.asarray(lat) * METRES_PER_DEGREE]

    def line(self, way):
        return self.nodes[self.start[way] : self.start[way + 1]]

    def _junctions(self):
        """How many arms of roads meet at a node: a way has two at an inner node, one at its ends."""
        owner = np.repeat(np.arange(len(self.start) - 1), np.diff(self.start))
        arms = np.full(len(self.nodes), 2, np.int8)
        arms[self.start[:-1]] = arms[self.start[1:] - 1] = 1
        rank = self.way["rank"][owner]
        count = lambda which: np.bincount(self.nodes, arms * which, len(self.xy))
        self.arms, self.arms_major, self.arms_service = count(rank < RANK["service"]), count(rank <= RANK["tertiary"]), count(rank == RANK["service"])
        order = np.argsort(self.nodes, kind="stable")
        self._ways, self._first = owner[order], np.searchsorted(self.nodes[order], np.arange(len(self.xy) + 1))
        self.tree = cKDTree(self.xy)

    def ways_at(self, node):
        return self._ways[self._first[node] : self._first[node + 1]]

    def _surroundings(self):
        """Streets, junctions and shops in squares of 100 m, summed up so that any rectangle is four reads."""
        owner = np.repeat(np.arange(len(self.start) - 1), np.diff(self.start))
        a, b, inside = self.nodes[:-1], self.nodes[1:], owner[:-1] == owner[1:]
        a, b, rank = a[inside], b[inside], self.way["rank"][owner[:-1][inside]]
        length, middle = np.hypot(*(self.xy[a] - self.xy[b]).T), (self.xy[a] + self.xy[b]) / 2
        ok = (length < 5000) & (self.xy[a, 0] > FAR / 10) & (self.xy[b, 0] > FAR / 10)
        self._corner = middle[ok].min(0) - 2000
        self._size = ((middle[ok].max(0) + 2000 - self._corner) / CELL).astype(int) + 1

        def grid(p, value):
            c = ((p - self._corner) / CELL).astype(int)
            g = np.bincount(c[:, 0] * self._size[1] + c[:, 1], value, self._size[0] * self._size[1]).reshape(self._size)
            return np.pad(g.cumsum(0).cumsum(1), ((1, 0), (1, 0)))

        small, big = ok & np.isin(rank, (RANK["residential"], RANK["living_street"])), ok & (rank <= RANK["tertiary"])
        junction = (self.arms >= 3) & (self.xy[:, 0] > FAR / 10)
        shops = self._shops[((self._shops > self._corner) & (self._shops < self._corner + (self._size - 1) * CELL)).all(1)]
        self._around = {
            "small": grid(middle[small], length[small]),
            "big": grid(middle[big], length[big]),
            "junctions": grid(self.xy[junction], np.ones(junction.sum())),
            "shops": grid(shops, np.ones(len(shops))),
        }
        self._land_kind, self._land_tree = np.array([k for k, _ in self._land]), shapely.STRtree([p for _, p in self._land])

    def around(self, what, point, reach):
        g, half = self._around[what], int(reach / CELL)
        c = ((point - self._corner) / CELL).astype(int)
        lo, hi = np.clip(c - half, 0, self._size), np.clip(c + half + 1, 0, self._size)
        return g[hi[0], hi[1]] - g[lo[0], hi[1]] - g[hi[0], lo[1]] + g[lo[0], lo[1]]

    def ways_of(self, line):
        """The ways a line follows with the metres on each, and its nodes (-1: none). Its points are the map's nodes, except perhaps at the ends."""
        d, n = self.tree.query(line, distance_upper_bound=2.0)
        ok, length = np.isfinite(d), np.hypot(*np.diff(line, axis=0).T)
        got, last, waiting = {}, None, 0.0
        for i in range(len(line) - 1):
            way = last
            if ok[i] and ok[i + 1] and n[i] != n[i + 1]:
                both = np.intersect1d(self.ways_at(n[i]), self.ways_at(n[i + 1]))
                if len(both) and last not in both:
                    way = both[np.argmin(self.way["rank"][both])]
            if way is None:
                waiting += length[i]
                continue
            got[way] = got.get(way, 0) + length[i] + waiting
            waiting, last = 0.0, way
        if not got:  # a short piece in the middle of one way
            ends = [x for x in (n[0], n[-1]) if x < len(self.xy)]
            here = self.ways_at(ends[0]) if ends else []
            if not len(here):
                return None
            got = {here[np.argmin(self.way["rank"][here])]: 1.0}
        return got, np.where(ok, n, -1)

    def features(self, line, used, nodes):
        """line: points in metres; used: metres on each way; nodes: the map's nodes of the line, -1 for none."""
        step = np.hypot(*np.diff(line, axis=0).T)
        at = np.r_[0, np.cumsum(step)]
        total = at[-1]
        if total <= 0:
            return None
        ways, share = np.array(list(used)), np.array(list(used.values()), float)
        share = share / share.sum()
        mean = lambda x: float((x * share).sum())
        rank, limit = self.way["rank"][ways], self.way["limit"][ways]
        known = ~np.isnan(limit)
        r = {"length": total, "limit": mean(np.where(known, limit, 0)) / share[known].sum() if known.any() else math.nan, "limit_known": share[known].sum()}
        r |= {"cls": CLASSES[int(np.bincount(rank, share).argmax())], "rank": mean(rank), "rank_max": rank.max(), "link": mean(self.way["link"][ways])}
        for c in ("oneway", "roundabout", "stones", "unpaved", "numbered", "motorroad", "bridge", "lit", "sidewalk"):
            r["w_" + c] = mean(self.way[c][ways])
        for c in ("lanes", "width"):
            v = self.way[c][ways]
            if c == "lanes":
                v = np.where(self.way["oneway"][ways], v, v / 2)
            k = ~np.isnan(v)
            r[c] = (v[k] * share[k]).sum() / share[k].sum() if k.any() else math.nan
        s = np.diff(line, axis=0)[step > 1]
        heading = np.arctan2(s[:, 1], s[:, 0])
        turn = np.abs((np.diff(heading) + np.pi) % (2 * np.pi) - np.pi)
        r |= {"turn_km": turn.sum() / total * 1000, "turns": (turn > 0.8).sum(), "detour": total / max(np.hypot(*(line[-1] - line[0])), 1)}

        ok = nodes >= 0
        n, p = nodes[ok], at[ok]
        flag, inner = self.flag[n], (p > 1) & (p < total - 1)

        def events(which, apart=30):
            q = p[which]
            return q[np.r_[True, np.diff(q) > apart]] if len(q) else q

        event = {
            "signal": events((flag & SIGNAL) > 0, 60),
            "junction": events((self.arms[n] >= 3) & inner, 10),
            "major": events((self.arms_major[n] >= 3) & inner),
            "drive": events((self.arms_service[n] >= 1) & inner, 10),
            "calming": events((flag & CALMING) > 0),
            "yield": events((flag & YIELD) > 0),
            "ring": events((flag & RING) > 0),
        }
        for k, e in event.items():
            r |= {k + "_n": len(e), k + "_km": len(e) / total * 1000}
        r["signal_end"], r["signal_start"] = float((event["signal"] > total - 70).any()), float((event["signal"] < 30).any())
        r["yield_end"] = float((event["yield"] > total - 40).any())
        r["end_major"] = float(self.arms_major[n[-1]] >= 3) if len(p) and p[-1] > total - 2 else 0.0
        r["longest_run"] = np.diff(np.sort(np.r_[0, event["signal"], event["yield"], total])).max()

        middle = np.array([np.interp(total / 2, at, line[:, 0]), np.interp(total / 2, at, line[:, 1])])
        for what in self._around:
            for reach in (300, 1500):
                r[f"{what}_{reach}"] = self.around(what, middle, reach)
        kinds = set(self._land_kind[self._land_tree.query(shapely.Point(middle).buffer(40), predicate="intersects")])
        for kind in ("residential", "commercial", "retail", "industrial"):
            r["land_" + kind] = float(kind in kinds)
        return r

    def _walk(self, node, before, way, need, against):
        """On from `node`, away from `before`, as straight as possible on the same kind of road, for `need` metres. against: against the traffic."""
        nodes, used, seen = [], {}, {way}
        rank = self.way["rank"]
        while need > 0:
            ahead = self.xy[node] - self.xy[before]
            ahead = ahead / max(np.hypot(*ahead), 1e-9)
            best = None
            for w in self.ways_at(node):
                if w in seen or abs(int(rank[w]) - int(rank[way])) > 1 or rank[w] >= RANK["service"]:
                    continue
                line = self.line(w)
                oneway = self.way["oneway"][w] or self.way["roundabout"][w]
                directions = (1, -1) if not oneway else (-1,) if self.way["back"][w] != against else (1,)
                for i in np.flatnonzero(line == node)[:2]:
                    for s in directions:
                        if not 0 <= i + s < len(line):
                            continue
                        on = self.xy[line[i + s]] - self.xy[node]
                        straight = (ahead @ on) / max(np.hypot(*on), 1e-9) - 0.15 * (rank[w] != rank[way])
                        if straight > 0.55 and (best is None or straight > best[0]):
                            best = (straight, w, line[i + s :] if s > 0 else line[:i][::-1])
            if best is None:
                break
            _, w, rest = best
            seen.add(w)
            metres = 0.0
            for q in rest:
                step = np.hypot(*(self.xy[q] - self.xy[node]))
                before, node = node, q
                nodes.append(q)
                metres, need = metres + step, need - step
                if need <= 0:
                    break
            if metres > 1e6:  # a node outside the extract
                return [], {}
            used[w] = metres
        return nodes, used

    def stretch(self, way, forward, length=800.0):
        """A way in one direction, continued at both ends to a stretch like the measured ones: its nodes and the metres on each way."""
        line = self.line(way)[:: 1 if forward else -1]
        xy = self.xy[line]
        own = np.hypot(*np.diff(xy, axis=0).T).sum()
        if (xy[:, 0] < FAR / 10).any() or len(line) < 2 or own < 1:
            return None
        used = {way: own}
        before, after = ([], {}), ([], {})
        if own < length:
            after = self._walk(line[-1], line[-2], way, (length - own) / 2, against=False)
            before = self._walk(line[0], line[1], way, (length - own) / 2, against=True)
        for _, more in (before, after):
            for w, m in more.items():
                used[w] = used.get(w, 0) + m
        return np.r_[np.array(before[0][::-1], int), line, np.array(after[0], int)].astype(np.int64), used
