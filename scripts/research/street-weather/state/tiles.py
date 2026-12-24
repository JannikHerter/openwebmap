"""From the skies of sky.py to a small map. Every stretch of street gets one of 1,024 kinds of houses and hills around it, and one of
1,024 kinds of the same with trees. (One table for both together was right less often: 94.5 instead of 95.9 % of the time.)
tiles.py fit <sky folder> <sky.json>                      the tables: 1,024 kinds x 16 directions each
tiles.py lines <sky folder> <sky.json> <out.geojsonl> <index of tiles_index.py>
                                                          stretches with their kinds `c` (solid) and `t` (with trees), `s` = -1 / 1 for
                                                          the left / right pavement, `m` = 1: a pavement has its own line
Then: tippecanoe -Z14 -z14 into the file sky.json names under `tiles` (see street-sky-trial.yml). Which kinds are in the sun is a question of date, time and place: the app asks."""
import base64, hashlib, json, math, os, sys, time
from concurrent.futures import ProcessPoolExecutor
import numpy as np

LEVELS = [0, 2, 4, 6.5, 9, 12, 15, 18.5, 22, 26, 30, 35, 41, 48, 57, 72]
KINDS, KEEP, SLACK = int(os.environ.get('KINDS', 1024)), 1.25, float(os.environ.get('SLACK', .1))  # a stretch keeps its kind while that fits at most this much worse than the best one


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


def blocked():
    """[direction, level] -> the share of the year's sunlight (by its height) that a horizon this high takes away there. The measure
    for how alike two skies are: what stands in the north doesn't matter, the sun is never there."""
    B = np.zeros((16, 16))
    for d in np.arange('2027-01-01', '2027-12-31', 5, 'datetime64[D]'):
        for h in np.arange(2, 21, .2):
            az, el = sun(d, h, 51.5, 7.5)
            if el > 1:
                f = az / 22.5
                i, w = int(f) % 16, f % 1
                up = (np.array(LEVELS) >= el) * math.sin(math.radians(el)) ** .5
                B[i] += up * (1 - w)
                B[(i + 1) % 16] += up * w
    return (B / B[:, -1].sum()).astype(np.float32)


BLOCKED = blocked()


def light(X):
    """Skies (32 levels) -> 32 shares of the year's light, times 100."""
    i = X.astype(int).clip(0, 15)
    d = np.tile(np.arange(16), 2)
    return BLOCKED[d, i] * 100


def distance(X, C):
    return np.maximum((X ** 2).sum(1)[:, None] + (C ** 2).sum(1) - 2 * X @ C.T, 0)


def nearest(X, C):
    return np.concatenate([distance(X[i:i + 4000], C).argmin(1) for i in range(0, len(X), 4000)])


PARTS = {'solid': np.arange(16), 'trees': np.arange(16, 32)}


def learn(X, cols, rng):
    """The kinds for these directions: k-means on the light they take away, given back as levels."""
    A = light(X)[:, cols]
    mean = lambda V, l, n: np.stack([np.bincount(l, V[:, j], KINDS) for j in range(len(cols))], 1)[n > 0] / n[n > 0, None]
    C = A[rng.choice(len(A), KINDS, False)].copy()
    for _ in range(15):
        l = nearest(A, C)
        n = np.bincount(l, minlength=KINDS)
        C[n > 0] = mean(A, l, n)
        C[n == 0] = A[rng.choice(len(A), (n == 0).sum())]
    l = nearest(A, C)
    n = np.bincount(l, minlength=KINDS)
    levels = np.zeros((KINDS, len(cols)), np.uint8)
    levels[n > 0] = np.round(mean(X[:, cols], l, n))
    return levels


def kinds_of(X, tables):
    """Each sky's kinds, and the light those take away."""
    A, T = light(X), light(np.c_[tables['solid'], tables['trees']])
    return {p: nearest(A[:, c], T[:, c]) for p, c in PARTS.items()}, A, T


def fit(folder, out):
    rng, train, test = np.random.default_rng(1), [], []
    files = sorted(f for f in os.listdir(folder) if f.endswith('.npz'))
    each = max(200, 90_000 // len(files))
    for i, f in enumerate(files):
        s = np.load(f'{folder}/{f}')['sky']
        s = unpack(s[rng.permutation(len(s))[:each]])
        (test if i % 4 == 0 else train).append(s)  # whole blocks are left out, not points
    train, test = np.concatenate(train), np.concatenate(test)
    test = test[rng.permutation(len(test))[:20_000]]
    tables = {p: learn(train, c, rng) for p, c in PARTS.items()}
    k, _, _ = kinds_of(test, tables)
    a, b = state(test), state(np.c_[tables['solid'][k['solid']], tables['trees'][k['trees']]].astype(np.float32))
    print(f'{len(files)} blocks, {len(train)} skies learned, {len(test)} of other blocks tested: same answer {(a == b).mean():.3f}, sun or not {((a == 0) == (b == 0)).mean():.3f}; '
          f'sun {(a == 0).mean():.2f}, tree {(a == 1).mean():.2f}, solid {(a == 2).mean():.2f}')
    pack = lambda c: base64.b64encode((c[:, ::2] << 4 | c[:, 1::2]).tobytes()).decode()
    packed = {p: pack(c) for p, c in tables.items()}
    # the tiles name kinds by number only: another build's table must never meet them, so the archive is named after its table
    name = f"sky-{hashlib.sha256(json.dumps(packed).encode()).hexdigest()[:10]}.pmtiles"
    json.dump({'version': 1, 'levels': LEVELS, 'tiles': name, **packed}, open(out, 'w'))


def tables_of(file):
    d = json.load(open(file))
    raw = {p: np.frombuffer(base64.b64decode(d[p]), np.uint8).reshape(-1, 8) for p in PARTS}
    return {p: np.stack([a >> 4, a & 15], 2).reshape(len(a), 16) for p, a in raw.items()}


def lines(args):
    from pyproj import Transformer
    f, tables = args
    d = np.load(f)
    X, known, n, line, at = unpack(d['sky']), d['known'], d['n'], d['line'] / 100, d['at']
    sides = d['side']
    kind, tree = np.full(len(known), -1), np.full(len(known), -1)
    if len(X):
        k, A, T = kinds_of(X, tables)
        kind[known], tree[known] = k['solid'], k['trees']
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
            # where a pavement has a line of its own, the middle is drawn only from far away; in a narrow lane, where the
            # pavements' points lie in the houses, it stays
            own = np.zeros(m, bool)
            if sides[i] == 0 and i + 2 < len(n) and sides[i + 1] == -1: own = (kind[p + m:p + 2 * m] >= 0) | (kind[p + 2 * m:p + 3 * m] >= 0)
            runs, now, was = [], None, None
            for j in range(m):
                k = (kind[p + j], tree[p + j])
                if k[0] >= 0 and now is not None and now[0] >= 0:
                    a, k = A[order[p + j]], list(k)
                    for i2, c in enumerate(PARTS.values()):
                        if ((a[c] - T[now[i2], c]) ** 2).sum() <= KEEP * ((a[c] - T[k[i2], c]) ** 2).sum() + SLACK: k[i2] = now[i2]
                    k = tuple(k)
                if k != now or own[j] != was: runs.append([k, j, j + 1, own[j]])
                else: runs[-1][2] = j + 1
                now, was = k, own[j]
            for k, j0, j1, m1 in runs:
                if k[0] < 0: continue
                extra = ',"m":1' if m1 else f',"s":{sides[i]}' if sides[i] else ''
                q0, q1 = j0 * dist[-1] / m, j1 * dist[-1] / m
                inner = np.flatnonzero((dist > q0 + .3) & (dist < q1 - .3))
                pts = [[np.interp(q, dist, g[:, 0]), np.interp(q, dist, g[:, 1])] for q in (q0, q1)]
                pts[1:1] = g[inner].tolist()
                c = ','.join(f'[{x:.6f},{y:.6f}]' for x, y in pts)
                out.append(f'{{"type":"Feature","properties":{{"c":{k[0]},"t":{k[1]}{extra}}},"geometry":{{"type":"LineString","coordinates":[{c}]}}}}\n')
        p += m
    box = [*geo.min(0), *geo.max(0)] if len(X) else [180, 90, -180, -90]
    return ''.join(out), len(X), len(out), box


if __name__ == '__main__':
    what, folder, js = sys.argv[1:4]
    if what == 'fit':
        fit(folder, js)
    else:
        t0, C, P, R, box = time.time(), tables_of(js), 0, 0, [180, 90, -180, -90]
        with ProcessPoolExecutor() as pool, open(sys.argv[4], 'w') as o:
            for text, points, runs, b in pool.map(lines, [(f'{folder}/{f}', C) for f in sorted(os.listdir(folder)) if f.endswith('.npz')]):
                o.write(text)
                P, R = P + points, R + runs
                box = [*map(min, box[:2], b[:2]), *map(max, box[2:], b[2:])]
        d = json.load(open(js))
        with open(sys.argv[5]) as f: credit = json.load(f)['credit']
        d |= {'bounds': [round(float(v), 4) for v in box], 'credit': credit}
        json.dump(d, open(js, 'w'))
        print(f'{P} points, {R} stretches, {time.time() - t0:.0f} s')
