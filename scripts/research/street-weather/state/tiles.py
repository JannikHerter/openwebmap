"""From the skies of sky.py to a small map. Every stretch of street gets one of 1,024 kinds of houses and hills around it, and one of
1,024 kinds of the same with trees. (One table for both together was right less often: 94.5 instead of 95.9 % of the time.)
tiles.py fit <sky.json> <folders>                         the tables: 1,024 kinds x 16 directions each
tiles.py lines <sky.json> <out.geojsonl> <part>/<parts> <folders>
                                                          stretches with their kinds `c` (solid) and `t` (with trees), `s` = -1 / 1 for
                                                          the left / right pavement, `m` = 1: a pavement has its own line. And next to it
                                                          <out.geojsonl>.json: the bounds, and which state's heights are in which z9 tile
tiles.py join <sky.json> <those .json files>              writes bounds and credits into sky.json
A folder of sky.py is given as <folder>:<index of sources.py>[:<far.npy>]; with the last one the hills more than 400 m away are added (for the
first maps, which don't have them). Where two folders have the same block, the one that knows more points of it counts: at a state's border
that is the one with the neighbour's heights.
Then: tippecanoe -Z14 -z14 into the file sky.json names under `tiles` (see street-sky-trial.yml). Which kinds are in the sun is a question of date, time and place: the app asks."""
import base64, ctypes, glob, gzip, hashlib, json, math, os, sys, time
from concurrent.futures import ProcessPoolExecutor
from multiprocessing import get_context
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


def blocks(folders):
    """[file, map zone, far terrain or None], sorted, each block once."""
    best = {}
    for arg in folders:
        folder, index, far = (arg + ':').split(':')[:3]
        with gzip.open(index, 'rt') as f: zone = json.load(f)['zone']
        for f in glob.glob(f'{folder}/**/*_*.npz', recursive=True):
            best.setdefault((zone, *map(int, os.path.basename(f)[:-4].split('_'))), []).append((f, zone, far or None))
    knows = lambda b: int(np.load(b[0])['known'].sum())
    return [max(b, key=knows) if len(b) > 1 else b[0] for _, b in sorted(best.items())]


HERE = os.path.dirname(os.path.abspath(__file__))


def with_hills(sky, P, far):
    """The skies with what stands more than 400 m away, from the coarse terrain (see far.py)."""
    from numpy.ctypeslib import ndpointer
    from sky import AZ, EYE, REACH, nibbles
    if not len(sky): return sky
    lib, F = ctypes.CDLL(f'{HERE}/horizon.so'), ndpointer(np.float32, flags='C')
    lib.far.argtypes = [F, ctypes.c_int, ctypes.c_int, ctypes.c_float, F, F, F, ctypes.c_long, ctypes.c_int, ctypes.c_float, ctypes.c_float, F]
    with open(f'{far}.json') as f: cell, (fx, fy) = json.load(f).values()
    g = np.load(far, mmap_mode='r')
    q, of = np.unique((P // cell).astype(np.int64), axis=0, return_inverse=True)
    c, r = (((q[:, 0] + .5) * cell - fx) / cell).astype(np.float32), ((fy - (q[:, 1] + .5) * cell) / cell).astype(np.float32)
    out = np.zeros((len(q), AZ), np.float32)
    lib.far(g, g.shape[1], g.shape[0], cell, c, r, g[r.astype(int), c.astype(int)] + np.float32(EYE), len(q), AZ, REACH, 40_000, out)
    more = np.tile(nibbles(out), 2)[of.ravel()]
    return np.maximum(sky & 0xF0, more & 0xF0) | np.maximum(sky & 15, more & 15)


def fit(out, folders):
    rng, train, test = np.random.default_rng(1), [], []
    files = [f for f, _, _ in blocks(folders)]
    each = max(200, 90_000 // len(files))
    for i, f in enumerate(files):
        s = np.load(f)['sky']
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
    from sky import SIDE, points as along
    (f, zone, far), tables = args
    d = np.load(f)
    known, n, line, at, sides = d['known'], d['n'], d['line'] / 100, d['at'], d['side']
    corner = np.r_[np.unique(at), len(line)]
    P = np.concatenate([along(line[a:corner[np.searchsorted(corner, a) + 1]], s * SIDE.get(k, 0), m) for a, s, k, m in zip(at, sides, d['kind'], n)])[known] if len(n) else np.zeros((0, 2))
    X = unpack(with_hills(d['sky'], P, far) if far else d['sky'])
    kind, tree = np.full(len(known), -1), np.full(len(known), -1)
    if len(X):
        k, A, T = kinds_of(X, tables)
        kind[known], tree[known] = k['solid'], k['trees']
    order = np.full(len(known), -1)
    order[known] = np.arange(len(X))
    geo = np.c_[Transformer.from_crs(25800 + zone, 4326, always_xy=True).transform(line[:, 0], line[:, 1])]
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
    # whose heights: of every known point's kilometre and those around it, and the z9 tile it is in
    where = {}
    if len(X):
        lon, lat = Transformer.from_crs(25800 + zone, 4326, always_xy=True).transform(P[:, 0], P[:, 1])
        tx, ty = (lon + 180) / 360 * 512, (1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * 512
        for *k, x, y in np.unique(np.c_[P // 1000, tx, ty].astype(np.int64), axis=0).tolist():
            for i in (-1, 0, 1):
                for j in (-1, 0, 1):
                    for s in STATES[zone].get(f'{k[0] + i}_{k[1] + j}', ()): where.setdefault(s, set()).add(f'{x}/{y}')
    return ''.join(out), len(X), len(out), [lon.min(), lat.min(), lon.max(), lat.max()] if len(X) else [180, 90, -180, -90], where


STATES = {}  # map zone -> kilometre -> the states with heights of it


def states_of(folders):
    for arg in folders:
        with gzip.open(arg.split(':')[1], 'rt') as f: d = json.load(f)
        km = STATES.setdefault(d['zone'], {})
        for k, pairs in d['files'].items(): km.setdefault(k, set()).update(d['tiles'][p[0]][0] for p in pairs)


def main():
    what, js, *rest = sys.argv[1:]
    if what == 'fit': return fit(js, rest)
    if what == 'join':
        from sources import CREDIT
        parts = [json.load(open(f)) for f in rest]
        where = {s: sorted({t for p in parts for t in p['where'].get(s, ())}) for s in CREDIT}
        credits = [{'text': CREDIT[s], 'tiles': t} for s, t in where.items() if t]
        low, high = ([f(p['bounds'][i] for p in parts) for i in r] for f, r in ((min, (0, 1)), (max, (2, 3))))
        d = json.load(open(js)) | {'bounds': [round(v, 4) for v in low + high], 'credit': '; '.join(c['text'] for c in credits), 'credits': credits}
        json.dump(d, open(js, 'w'), ensure_ascii=False)
        return print(f"{sum(p['points'] for p in parts)} points, {len(credits)} states, {d['bounds']}")
    out, (part, parts), folders = rest[0], map(int, rest[1].split('/')), rest[2:]
    states_of(folders)
    todo, tables = blocks(folders), tables_of(js)
    todo = todo[len(todo) * part // parts:len(todo) * (part + 1) // parts]
    t0, P, R, box, where = time.time(), 0, 0, [180, 90, -180, -90], {}
    with ProcessPoolExecutor(mp_context=get_context('fork')) as pool, open(out, 'w') as o:  # (fork: they need STATES)
        for text, points, runs, b, w in pool.map(lines, [(f, tables) for f in todo]):
            o.write(text)
            P, R = P + points, R + runs
            box = [*map(min, box[:2], b[:2]), *map(max, box[2:], b[2:])]
            for s, t in w.items(): where.setdefault(s, set()).update(t)
    with open(f'{out}.json', 'w') as f: json.dump({'points': P, 'bounds': [float(v) for v in box], 'where': {s: sorted(t) for s, t in where.items()}}, f)
    print(f'{len(todo)} blocks, {P} points, {R} stretches, {time.time() - t0:.0f} s')


if __name__ == '__main__':
    main()
