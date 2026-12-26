"""Learns how fast cars drive on Dutch main roads in quiet hours, and writes a speed for every one with a limit above 50 km/h.

    python learn.py <work folder> <file>    writes learned-speeds.bin, which the routing build reads (../valhalla-build)

First it hides one province after the other and says how good it is where nothing was measured. The work folder has what run.sh puts there: stretches.tsv, roads.osm.pbf, provinces.osm.pbf.
"""
import json
import struct
import sys
from pathlib import Path

import lightgbm as lgb
import numpy as np
import osmium
import pandas as pd
import shapely

from roads import METRES_PER_DEGREE, RANK, Roads

# apps/truth grades us here: never learn from them
HELD_BACK = ("Zeeland", "Gelderland", "Groningen")
CAMERAS = "GRT03_MORO"
# In towns the wait at lights decides. Cars' positions miss most of it (cameras: 18 s more per light) and the router doesn't add it
TOWN_LIMIT = 50
FEATURES = (
    "loglimit point rank rank_max link length w_oneway w_roundabout w_stones w_unpaved w_numbered w_motorroad w_bridge lanes turn_km turns detour "
    "signal_n signal_km signal_end junction_km junction_n major_km end_major longest_run town "
    "small_300 small_1500 big_300 big_1500 junctions_300 junctions_1500 shops_300 shops_1500 drive_km calming_km width "
    "land_residential land_retail land_commercial land_industrial "
    "w_lit w_sidewalk yield_n yield_km yield_end ring_n limit_known signal_start"
).split()


def polyline(text):
    """An encoded line with six decimals: (latitude, longitude)."""
    out, value, shift, pair, last = [], 0, 0, [], [0, 0]
    for c in text:
        b = ord(c) - 63
        value |= (b & 31) << shift
        shift += 5
        if b < 32:
            pair.append(~(value >> 1) if value & 1 else value >> 1)
            value = shift = 0
            if len(pair) == 2:
                last = [last[0] + pair[0], last[1] + pair[1]]
                out.append(last)
                pair = []
    return np.array(out) * 1e-6


def provinces(pbf):
    shape = osmium.geom.WKBFactory()
    areas = osmium.FileProcessor(pbf).with_areas()
    return {o.tags["name"]: shapely.from_wkb(shape.create_multipolygon(o)) for o in areas if o.is_area() and o.tags.get("ISO3166-2", "").startswith("NL-") and "name" in o.tags}


def measured(work, roads, area):
    """One row per measured stretch: what the map says about it, and its quiet speed. A calm day's 75th percentile: some rounds had a jam."""
    held_back, rows, lost = shapely.union_all([area[name] for name in HELD_BACK]), [], 0
    shapely.prepare([held_back, *area.values()])
    # one border for both: we skip a stretch that touches it, apps/truth takes one that is wholly inside
    (work / "held-back.geojson").write_text(shapely.to_geojson(held_back))
    for text in open(work / "stretches.tsv"):
        id_, pieces, speeds = text.rstrip("\n").split("\t")
        pieces, kph = json.loads(pieces), np.repeat(*np.array([s.split(":") for s in speeds.split(",")], int).T)
        if len(pieces) != 1 or CAMERAS in id_ or len(kph) < 6 or np.median(kph) <= 0:
            continue
        at = polyline(pieces[0][1])
        middle = shapely.Point(at[len(at) // 2][::-1])
        province = next((name for name, a in area.items() if a.contains(middle)), "")
        if not province or held_back.intersects(shapely.LineString(at[:, ::-1])):
            continue
        line = roads.metres(at[:, 0], at[:, 1])
        on = roads.ways_of(line)
        f = on and roads.features(line, *on)
        if not f:
            lost += 1
            continue
        # loops in the road see no waiting at lights, positions of cars a part of it
        loop = id_.startswith("ndw-speed") or ":RWS01" in id_
        rows.append({"id": id_, "province": province, "point": float(loop), "kph": np.percentile(kph, 75), "ways": list(on[0]), "on": list(on[0].values())} | f)
    print(f"{len(rows)} stretches, {lost} follow no road")
    d = pd.DataFrame(rows)
    return ready(d[(d.kph >= 5) & (d.cls != "service")])


def every_road(roads, area):
    """One row per way and direction the file has, motorway to tertiary: what the map says about the 800 m it lies in."""
    rows, blocks, country = [], [], shapely.union_all(list(area.values()))
    shapely.prepare(country)
    for way in np.flatnonzero(roads.way["rank"] <= RANK["tertiary"]):
        line = roads.line(way)
        lon, lat = roads.xy[line[len(line) // 2]] / (roads.kx, METRES_PER_DEGREE)
        if roads.way["limit"][way] <= TOWN_LIMIT or not shapely.contains_xy(country, lon, lat):
            continue
        oneway, back = roads.way["oneway"][way] or roads.way["roundabout"][way], roads.way["back"][way]
        for forward in (True, False) if not oneway else (not back,):
            got = roads.stretch(way, forward)
            f = got and roads.features(roads.xy[got[0]], got[1], got[0])
            if f:
                rows.append({"way": way, "id": roads.way["id"][way], "forward": forward, "own_limit": roads.way["limit"][way], "point": 0.0} | f)
        if len(rows) > 20000:
            blocks.append(pd.DataFrame(rows))
            rows = []
    d = ready(pd.concat([*blocks, pd.DataFrame(rows)], ignore_index=True))
    # in a town a road without a limit has 50, whatever the roads around it have
    own = d.own_limit.where(d.own_limit.notna() | (d.town == 0), TOWN_LIMIT)
    return d[own.fillna(np.exp(d.loglimit)) > TOWN_LIMIT + 0.5].reset_index(drop=True)


def ready(d):
    d = d.copy()
    town = (d.small_300 > 1500) | (d.land_residential + d.land_commercial + d.land_retail > 0)
    usual = np.where(d.cls == "motorway", 100, np.where(town, 50, 80))
    limit = d.limit.where(d.limit_known > 0.5, usual).clip(10, 130)
    return d.assign(town=town.astype(float), loglimit=np.log(limit), limit10=(limit / 10).round() * 10)


def weight(d):
    return np.sqrt(d.length.clip(50, 500))


def average(learned, asked):
    """The plain way, and what the model corrects: the median share of the limit per kind of measurement, class and limit."""
    share, w, out = np.log(learned.kph) - learned.loglimit, weight(learned), np.full(len(asked), np.nan)

    def median(i):
        x, o = share[i].to_numpy(), np.argsort(share[i].to_numpy())
        c = np.cumsum(w[i].to_numpy()[o])
        return x[o][np.searchsorted(c, c[-1] / 2)]

    for keys in (["point", "cls", "limit10"], ["point", "cls"], ["cls"], ["point"]):  # fewer keys where there is little
        known = {k: median(rows.index) for k, rows in learned.groupby(keys) if len(rows) >= 25}
        v = np.array([known.get(k, np.nan) for k in map(tuple, asked[keys].to_numpy())])
        out = np.where(np.isnan(out), v, out)
    return out + asked.loglimit.to_numpy()


def learn(d):
    options = dict(objective="l1", learning_rate=0.06, num_leaves=63, min_data_in_leaf=100, feature_fraction=0.6, bagging_fraction=0.6, bagging_freq=1, lambda_l2=5, seed=1, num_threads=2, verbose=-1)
    trees = lgb.train(options, lgb.Dataset(d[FEATURES], label=np.log(d.kph) - average(d, d), weight=weight(d)), 400)
    return lambda asked: np.exp(average(d, asked) + trees.predict(asked[FEATURES]))


def speeds(d, ways):
    """What the router gets for these rows of every_road(): learned from d, and nobody is planned faster than the limit."""
    return np.minimum(learn(d)(ways), ways.own_limit.fillna(130).clip(upper=130)).clip(8, 130).round()


def check(d, every):
    """Every province hidden in turn, stretches with all their ways in the file. Their time is the sum of the ways' times, each with the mean of its two directions (the router takes the one driven)."""
    out, random = [], np.random.default_rng(1)
    for province in sorted(d.province.unique()):
        hidden, rest = d[(d.province == province) & (d.point == 0)], d[d.province != province]
        hidden = hidden.iloc[random.permutation(len(hidden))[:2500]]
        ask = every[every.way.isin({w for ways in hidden.ways for w in ways})]
        kph = speeds(rest, ask).groupby(ask.way).mean()
        ours = [sum(m / kph.get(w, np.nan) for w, m in zip(*x)) / sum(x[1]) for x in zip(hidden.ways, hidden.on)]
        out.append(pd.DataFrame({"cls": hidden.cls, "metres": hidden.length, "true": 1 / hidden.kph, "average": 1 / np.exp(average(rest, hidden)), "learned": ours}))
    out = pd.concat(out).dropna()
    fast = out.cls.isin(["motorway", "trunk"])
    print("\nsum of the errors in time / time, one province hidden at a time\n" + f"{'':18}{'stretches':>9}{'average':>9}{'learned':>9}")
    for name, x in (("all", out), ("motorway, trunk", out[fast]), ("others", out[~fast])):
        off = lambda c: ((x[c] - x.true).abs() * x.metres).sum() / (x.true * x.metres).sum()
        print(f"{name:18}{len(x):9}{off('average'):9.1%}{off('learned'):9.1%}")


def write(d, every, path):
    """The format is described in learned_speeds.h (../valhalla-build/learned-speeds.patch)."""
    kph = speeds(d, every)
    ways = np.unique(every.id)
    speed = {f: np.zeros(len(ways), np.uint8) for f in (True, False)}
    for f in speed:
        speed[f][np.searchsorted(ways, every.id[every.forward == f])] = kph[every.forward == f]
    assert ways.max() < 2**32
    Path(path).write_bytes(b"OWMSPD1\0" + struct.pack("<I", len(ways)) + ways.astype("<u4").tobytes() + speed[True].tobytes() + speed[False].tobytes())
    print(f"{len(ways)} ways in {path}")


if __name__ == "__main__":
    work = Path(sys.argv[1])
    roads, area = Roads(str(work / "roads.osm.pbf")), provinces(str(work / "provinces.osm.pbf"))
    d, every = measured(work, roads, area), every_road(roads, area)
    check(d, every)
    write(d, every, sys.argv[2])
