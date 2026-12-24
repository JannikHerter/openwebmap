"""From the skies of sky.py to a small map: every stretch of street gets one of 1,024 kinds of sky.
tiles.py fit <sky folder> <sky.json>                      the table: 1,024 kinds, 16 directions x 2 (solid, with trees)
tiles.py lines <sky folder> <sky.json> <out.geojsonl>     stretches with the kind `c`, `s` = -1 / 1 for the left / right pavement, `m` = 1: has pavements
Then: tippecanoe -Z14 -z14 (see street-sky-trial.yml). Which kinds are in the sun is a question of date, time and place: the app asks."""
import base64, json, math, os, sys, time
from concurrent.futures import ProcessPoolExecutor
import numpy as np

LEVELS = [0, 2, 4, 6.5, 9, 12, 15, 18.5, 22, 26, 30, 35, 41, 48, 57, 72]
CREDIT = 'Geobasis NRW (dl-de/zero-2-0)'
KINDS, KEEP = 1024, 1.25  # a stretch keeps its kind while that fits at most this much worse than the best one


def unpack(sky):
    a = np.empty((len(sky), 32), np.float32)
    a[:, ::2], a[:, 1::2] = sky >> 4, sky & 15
    return a


def sun(day, h, lat, lon):
    """Azimuth (from north, clockwise) and height of the sun, degrees; h in UTC (NOAA's short formulas)."""
    jd = (np.datetime64(day) - np.datetime64('2000-01-01')).astype(int) - .5 + h / 24
    g, q = math.radians((357.529 + .98560028 * jd) % 360), (280.459 + .98564736 * jd) % 360
    L, e = math.radians(q + 1.915 * math.sin(g) + .02 * math.sin(2 * g)), math.radians(23.439)
    ra, dec = math.atan2(math.cos(e) * math.sin(L), math.cos(L)), math.asin(math.sin(e) * math.sin(L))
    ha, la = math.radians(((18.697374558 + 24.06570982441908 * jd) * 15 + lon) % 360) - ra, math.radians(lat)
    el = math.asin(math.sin(la) * math.sin(dec) + math.cos(la) * math.cos(dec) * math.cos(ha))
    return math.degrees(math.atan2(-math.sin(ha), math.tan(dec) * math.cos(la) - math.sin(la) * math.cos(ha))) % 360, math.degrees(el)


MOMENTS = [p for d in ('2026-12-21', '2027-02-05', '2027-03-20', '2027-05-05', '2027-06-21') for h in np.arange(3, 21, .5) for p in [sun(d, h, 51.5, 7.5)] if p[1] > 2]


def state(X):
    """0 sun, 1 behind a tree, 2 behind something solid, at all moments."""
    H = np.interp(X, np.arange(16), LEVELS).astype(np.float32)
    def at(h, az):
        f = az / 22.5
        i, w = int(f) % 16, f % 1
        return h[:, i] * (1 - w) + h[:, (i + 1) % 16] * w
    return np.stack([np.where(at(H[:, :16], a) >= e, 2, np.where(at(H[:, 16:], a) >= e, 1, 0)) for a, e in MOMENTS], 1)


def distance(X, C):
    return np.maximum((X ** 2).sum(1)[:, None] + (C ** 2).sum(1) - 2 * X @ C.T, 0)


def nearest(X, C):
    return np.concatenate([distance(X[i:i + 4000], C).argmin(1) for i in range(0, len(X), 4000)])


def fit(folder, out):
    rng, train, test = np.random.default_rng(1), [], []
    files = sorted(os.listdir(folder))
    each = max(200, 90_000 // len(files))
    for i, f in enumerate(files):
        s = np.load(f'{folder}/{f}')['sky']
        s = unpack(s[rng.permutation(len(s))[:each]])
        (test if i % 4 == 0 else train).append(s)  # whole blocks are left out, not points
    train, test = np.concatenate(train), np.concatenate(test)[:20_000]
    C = train[rng.choice(len(train), KINDS, False)].copy()
    for _ in range(15):
        l = nearest(train, C)
        n = np.bincount(l, minlength=KINDS)
        s = np.stack([np.bincount(l, train[:, j], KINDS) for j in range(32)], 1)
        C[n > 0] = s[n > 0] / n[n > 0, None]
        C[n == 0] = train[rng.choice(len(train), (n == 0).sum())]
    C = np.round(C)
    a, b = state(test), state(C)[nearest(test, C)]
    print(f'{len(files)} blocks, {len(train)} skies learned, {len(test)} of other blocks tested: same answer {(a == b).mean():.3f}, sun or not {((a == 0) == (b == 0)).mean():.3f}; '
          f'sun {(a == 0).mean():.2f}, tree {(a == 1).mean():.2f}, solid {(a == 2).mean():.2f}')
    c = C.astype(np.uint8)
    json.dump({'version': 1, 'levels': LEVELS, 'kinds': base64.b64encode((c[:, ::2] << 4 | c[:, 1::2]).tobytes()).decode()}, open(out, 'w'))


def table(file):
    return unpack(np.frombuffer(base64.b64decode(json.load(open(file))['kinds']), np.uint8).reshape(-1, 16))


def lines(args):
    from pyproj import Transformer
    f, C = args
    d = np.load(f)
    X, known, n, line, at = unpack(d['sky']), d['known'], d['n'], d['line'] / 100, d['at']
    sides = d['side']
    kind = np.full(len(known), -1)
    kind[known] = nearest(X, C) if len(X) else []
    order = np.full(len(known), -1)
    order[known] = np.arange(len(X))
    corner = np.r_[np.unique(at), len(line)]
    geo = np.c_[Transformer.from_crs(25832, 4326, always_xy=True).transform(line[:, 0], line[:, 1])]
    out, p = [], 0
    for i in range(len(n)):
        m, a = n[i], at[i]
        ks = kind[p:p + m]
        if (ks >= 0).any():
            b = corner[np.searchsorted(corner, a) + 1]
            xy, g = line[a:b], geo[a:b]
            dist = np.r_[0, np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]
            runs, now = [], None
            for j in range(m):
                k = ks[j]
                if k >= 0 and now is not None and now >= 0 and k != now:
                    x = X[order[p + j]]
                    if ((x - C[now]) ** 2).sum() <= KEEP * ((x - C[k]) ** 2).sum() + 8: k = now
                if k != now: runs.append([k, j, j + 1])
                else: runs[-1][2] = j + 1
                now = k
            # the middle of a street that has pavements of its own: drawn only from far away
            two = sides[i] == 0 and i + 1 < len(n) and sides[i + 1] == -1
            extra = ',"m":1' if two else f',"s":{sides[i]}' if sides[i] else ''
            for k, j0, j1 in runs:
                if k < 0: continue
                q0, q1 = j0 * dist[-1] / m, j1 * dist[-1] / m
                inner = np.flatnonzero((dist > q0 + .3) & (dist < q1 - .3))
                pts = [[np.interp(q, dist, g[:, 0]), np.interp(q, dist, g[:, 1])] for q in (q0, q1)]
                pts[1:1] = g[inner].tolist()
                c = ','.join(f'[{x:.6f},{y:.6f}]' for x, y in pts)
                out.append(f'{{"type":"Feature","properties":{{"c":{k}{extra}}},"geometry":{{"type":"LineString","coordinates":[{c}]}}}}\n')
        p += m
    box = [*geo.min(0), *geo.max(0)] if len(X) else [180, 90, -180, -90]
    return ''.join(out), len(X), len(out), box


if __name__ == '__main__':
    what, folder, js = sys.argv[1:4]
    if what == 'fit':
        fit(folder, js)
    else:
        t0, C, P, R, box = time.time(), table(js), 0, 0, [180, 90, -180, -90]
        with ProcessPoolExecutor() as pool, open(sys.argv[4], 'w') as o:
            for text, points, runs, b in pool.map(lines, [(f'{folder}/{f}', C) for f in sorted(os.listdir(folder)) if f.endswith('.npz')]):
                o.write(text)
                P, R = P + points, R + runs
                box = [*map(min, box[:2], b[:2]), *map(max, box[2:], b[2:])]
        d = json.load(open(js))
        d |= {'bounds': [round(float(v), 4) for v in box], 'credit': CREDIT}
        json.dump(d, open(js, 'w'))
        print(f'{P} points, {R} stretches, {time.time() - t0:.0f} s')
