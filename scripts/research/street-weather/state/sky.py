"""The sky over every ~10 m of street, block by block, with the height model streamed: a file is downloaded when the first block needs
it and deleted after the last one, so a whole state never lies on the disk.
sky.py <index of sources.py> <streets folder> <far.npy of far.py> <out folder> <part>/<parts> <state,state,...> [x0,y0,x1,y1 in km]
The streets folder has a folder per extract (streets.py). Only blocks with kilometres of the named states are computed; the other states of the
index are there for the borders. Needs horizon.so next to it.

Out: <x>_<y>.npz per block of 5 x 5 km. `way`, `kind`, `flags`, `side` (0 middle, -1 left, 1 right) and `n` points per line,
`line` its corners (cm), `at` where they start; per point `known` and `sky`: 16 directions for solid things, then 16 for solid things
and trees, 4 bits each (LEVELS). `trees`: per kilometre how many of OSM's single trees there are and how many of them stand 3 m high in the
surface, which shows whether it has trees at all; `states`: the kilometres' states. A point is known only if there is height data all
around it: at a border without the neighbour's the sun would seem to shine through the hills and houses that are not in the data."""
import ctypes, glob, gzip, json, os, pickle, sys, threading, time
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, ThreadPoolExecutor, wait
import numpy as np, rasterio
from numpy.ctypeslib import ndpointer
from rasterio.features import rasterize
import sources

KM, REACH, AZ, STEP, EYE = 5, 400, 48, 10, .3
LEVELS = np.array([0, 2, 4, 6.5, 9, 12, 15, 18.5, 22, 26, 30, 35, 41, 48, 57, 72], np.float32)  # degrees, finer near the horizon
ROOFED, BRIDGE = 1, 2
# How far the pavement is from the middle (m). Paths have no two sides.
SIDE = {'primary': 8, 'secondary': 7, 'tertiary': 6, 'unclassified': 5, 'residential': 5, 'living_street': 3.5}
HERE = os.path.dirname(os.path.abspath(__file__))


def points(line, shift, n=None):
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(line, axis=0).T))]
    n = n or max(1, round(d[-1] / STEP))
    q = (np.arange(n) + .5) * d[-1] / n
    j = np.searchsorted(d, q).clip(1, len(d) - 1)
    along = (line[j] - line[j - 1]) / np.maximum(d[j] - d[j - 1], 1e-6)[:, None]
    return np.c_[np.interp(q, d, line[:, 0]), np.interp(q, d, line[:, 1])] + shift * np.c_[along[:, 1], -along[:, 0]]


def nibbles(rise):
    deg = np.degrees(np.arctan(rise))
    deg = ((np.roll(deg, 1, 1) + deg + np.roll(deg, -1, 1)) / 3)[:, ::3]
    a = np.abs(deg[:, :, None] - LEVELS).argmin(2).astype(np.uint8)
    return a[:, ::2] << 4 | a[:, 1::2]


def heights(f):
    v = np.load(f)
    return np.where(v == 65535, np.nan, v * np.float32(.05) - 200).astype(np.float32)


def block(x, y, files, streets, far, out):
    t0 = time.time()
    size, ox, oy = (KM + 2) * 1000, (x * KM - 1) * 1000, (y * KM + KM + 1) * 1000
    dom, dgm = np.full((size, size), np.nan, np.float32), np.full((size, size), np.nan, np.float32)
    for (kx, ky), pair in files.items():
        r, c = oy - (ky + 1) * 1000, kx * 1000 - ox
        # surface, ground; on a border the neighbour's surface and ground too, for what the first leaves out
        for i, f in enumerate(f for p in pair for f in p):
            was = (dom, dgm)[i % 2][r:r + 1000, c:c + 1000]
            if i < 2: was[:] = heights(f)
            elif np.isnan(was).any(): was[:] = np.where(np.isnan(was), heights(f), was)
    houses, lines = [], []
    trees, seen = [], set()
    for path in sorted(glob.glob(f'{streets}/*/{x}_{y}.pkl')):  # a way over a state's border is in both extracts
        new = set()
        with open(path, 'rb') as f:
            while True:
                try: part = pickle.load(f)
                except EOFError: break
                for o in part:
                    if o[0] == 'h': houses.append({'type': 'Polygon', 'coordinates': [r.tolist() for r in o[1]]})
                    elif o[0] == 't': trees.append(o[1])
                    elif o[1] not in seen:
                        new.add(o[1])
                        if not o[3] & ROOFED and np.ptp(o[4][0], axis=0).max() > .5: lines.append(o)
        seen |= new
    house = np.zeros((size, size), np.uint8)
    if houses:
        rasterize(houses, out=house, transform=rasterio.transform.from_origin(ox, oy, 1, 1), all_touched=True)
    # not a house and well above the ground: a plant (or a mast, a bridge, a house OSM doesn't know)
    solid = np.where((dom - dgm > 2) & (house == 0), dgm, dom)
    stand = []
    if trees:
        t = np.unique(np.concatenate(trees), axis=0)
        t = t[((t >= [x * KM * 1000, y * KM * 1000]) & (t < [(x + 1) * KM * 1000, (y + 1) * KM * 1000])).all(1)]
        c, r = (t[:, 0] - ox).astype(int), (oy - t[:, 1]).astype(int)
        top = np.max([dom[r + i, c + j] - dgm[r, c] for i in (-1, 0, 1) for j in (-1, 0, 1)], 0) if len(t) else np.zeros(0)
        ok = ~np.isnan(top)
        for k in np.unique(t[ok] // 1000, axis=0).astype(int):
            m = ok & (t // 1000 == k).all(1)
            stand.append((*k, int(m.sum()), int((top[m] > 3).sum())))
    rows, P, part = [], [], []
    for i, o in enumerate(lines):
        w = SIDE.get(o[2])
        for side in (0, -1, 1) if w else (0,):
            p = points(o[4][0], side * (w or 0))
            rows.append((o[1], o[2], o[3], side, len(p), i))
            P.append(p)
            part.append(np.full(len(p), o[3] & BRIDGE))
    if not rows:
        return x, y, 0, 0, time.time() - t0
    P, bridge = np.concatenate(P), np.concatenate(part) > 0
    mid = lambda v, lo: (v >= lo) & (v < lo + KM * 1000)
    inside = mid(P[:, 0], x * KM * 1000) & mid(P[:, 1], y * KM * 1000)
    col, row = (P[:, 0] - ox).astype(np.int64), (oy - P[:, 1]).astype(np.int64)
    known = inside.copy()
    for a in np.arange(9) * np.pi / 4:
        c, r = (col + (REACH - 1) * np.sin(a) * (a < 6.2)).astype(np.int64), (row - (REACH - 1) * np.cos(a) * (a < 6.2)).astype(np.int64)
        ok = (c >= 0) & (r >= 0) & (c < size) & (r < size)
        known &= ok
        known[ok] &= ~np.isnan(dom[r[ok], c[ok]]) & ~np.isnan(dgm[r[ok], c[ok]])
    k = np.flatnonzero(known)
    # a pavement point that lies in a house is no pavement: the middle of the street speaks for it
    top, ground = dom[row[k], col[k]], dgm[row[k], col[k]]
    side = np.repeat([r[3] for r in rows], [r[4] for r in rows])[k]
    drop = (side != 0) & (house[row[k], col[k]] > 0)
    known[k[drop]] = False
    k, top, ground = k[~drop], top[~drop], ground[~drop]
    z = np.where(bridge[k], top, ground) + EYE
    hs, ht = np.zeros((len(k), AZ), np.float32), np.zeros((len(k), AZ), np.float32)
    lib, F = ctypes.CDLL(f'{HERE}/horizon.so'), ndpointer(np.float32, flags='C')
    lib.horizon.argtypes = [F, F, ctypes.c_int, ctypes.c_int, F, F, F, ctypes.c_long, ctypes.c_int, ctypes.c_int, F, F]
    lib.horizon(dom, solid, size, size, (P[k, 0] - ox).astype(np.float32), (oy - P[k, 1]).astype(np.float32), z.astype(np.float32), len(k), AZ, REACH, hs, ht)
    # hills and mountains beyond that, from a coarse terrain, once for all points of the same 50 m
    with open(f'{far}.json') as f: cell, (fx, fy) = json.load(f).values()
    q, first, of = np.unique((P[k] // 50).astype(np.int64), axis=0, return_index=True, return_inverse=True)
    if len(q):
        g, hf = np.load(far, mmap_mode='r'), np.zeros((len(q), AZ), np.float32)
        lib.far.argtypes = [F, ctypes.c_int, ctypes.c_int, ctypes.c_float, F, F, F, ctypes.c_long, ctypes.c_int, ctypes.c_float, ctypes.c_float, F]
        p = P[k[first]]
        lib.far(g, g.shape[1], g.shape[0], cell, ((p[:, 0] - fx) / cell).astype(np.float32), ((fy - p[:, 1]) / cell).astype(np.float32), ground[first].astype(np.float32) + EYE,
                len(q), AZ, REACH, 40_000, hf)
        hs = np.maximum(hs, hf[of.ravel()])
        ht = np.maximum(ht, hs)
    tree = nibbles(ht)
    tree[(top - ground > 2) & ~bridge[k] & (house[row[k], col[k]] == 0)] = 0xFF  # below a crown: the tree is overhead
    used = np.unique([r[5] for r in rows])
    corners = [np.round(lines[i][4][0] * 100).astype(np.int64) for i in used]
    start = np.r_[0, np.cumsum([len(c) for c in corners])]
    way, kind, flags, sides, n, line = zip(*rows)
    tmp = f'{out}/{x}_{y}.part.npz'
    np.savez_compressed(tmp, way=np.array(way), kind=np.array(kind), flags=np.array(flags, np.uint8), side=np.array(sides, np.int8), n=np.array(n, np.int32),
                        line=np.concatenate(corners), at=start[np.searchsorted(used, line)], known=known, sky=np.c_[nibbles(hs), tree],
                        trees=np.array(stand, np.int32).reshape(-1, 4))
    os.rename(tmp, f'{out}/{x}_{y}.npz')
    return x, y, len(k), int((inside & ~known).sum()), time.time() - t0


def main():
    index, streets, far, out, part, want = sys.argv[1:7]
    part, parts = map(int, part.split('/'))
    box = tuple(map(int, sys.argv[7].split(','))) if len(sys.argv) > 7 else (0, 0, 10**6, 10**6)
    os.makedirs(out, exist_ok=True)
    os.makedirs('lidar', exist_ok=True)
    with gzip.open(index, 'rt') as f: d = json.load(f)
    tiles, have = d['tiles'], {tuple(map(int, k.split('_'))): v for k, v in d['files'].items()}
    want = want.split(',')
    of = {}  # block -> the first of the named states that has a kilometre in it
    for k, v in have.items():
        for p in v:
            if (state := tiles[p[0]][0]) in want:
                b = k[0] // KM, k[1] // KM
                if b not in of or want.index(state) < want.index(of[b]): of[b] = state
    there = {b for b in of if box[0] <= b[0] * KM < box[2] and box[1] <= b[1] * KM < box[3] and glob.glob(f'{streets}/*/{b[0]}_{b[1]}.pkl')}
    # a queue per state, as each has its own server; in it column by column, so neighbours share their files
    queues = {}
    for state in want:
        q = sorted(b for b in there if of[b] == state)
        q = [b for b in q[len(q) * part // parts:len(q) * (part + 1) // parts] if not os.path.exists(f'{out}/{b[0]}_{b[1]}.npz')]
        if q: queues[state] = q
        print(state, len(q), 'blocks', flush=True)
    todo = [b for q in queues.values() for b in q]
    around = {b: [k for k in ((b[0] * KM + i, b[1] * KM + j) for i in range(-1, KM + 1) for j in range(-1, KM + 1)) if k in have] for b in todo}
    needs = {b: {t for k in ks for p in have[k] for t in p} for b, ks in around.items()}
    left = {}
    for ts in needs.values():
        for t in ts: left[t] = left.get(t, 0) + 1
    spent = {'files': 0, 'seconds': 0}

    def fetch(t):
        t0 = time.time()
        for tries in range(4):
            try:
                got = sources.cells(tiles[t][:6], *tiles[t][6:9])
                break
            except Exception as e:  # (a file that ends early is only found when it is read)
                if 'HTTP 404' in str(e):  # listed, but not there: that kilometre is unknown
                    print('not there:', tiles[t][2][-90:], flush=True)
                    missing.append(t)
                    got = {}
                    break
                if tries == 3: raise
                print('again:', tiles[t][2].rsplit('/', 1)[-1][-80:], repr(e)[:200], flush=True)
                time.sleep(10 * 3 ** tries)
        for (x, y), a in got.items(): np.save(f'lidar/{t}_{x}_{y}.npy', np.where(np.isnan(a), 65535, np.round((a + 200) * 20).clip(0, 65534)).astype(np.uint16))
        spent['files'] += 1
        spent['seconds'] += time.time() - t0
        return set(got)

    t0, cores = time.time(), int(os.environ.get('CORES', len(os.sched_getaffinity(0))))
    done = total = unknown = 0
    failed, missing = [], []
    print(len(todo), 'blocks,', len(left), 'files', flush=True)
    # at most 4 downloads at a time from each server: they are public ones
    nets, stop = {}, float(os.environ.get('HOURS', 1000)) * 3600
    with ProcessPoolExecutor(cores, max_tasks_per_child=20) as cpu:
        loading, running, got = [], {}, {}

        def ask(t):
            host = sources.address(tiles[t][:6], *tiles[t][6:8]).split('/')[2]
            if host not in nets: nets[host] = ThreadPoolExecutor(4)
            return nets[host].submit(fetch, t)

        def finish(b):
            for t in needs[b]:
                left[t] -= 1
                if not left[t]:
                    f = got.pop(t)
                    if not f.exception():
                        for x, y in f.result(): os.remove(f'lidar/{t}_{x}_{y}.npy')

        while any(queues.values()) or loading or running:
            if time.time() - t0 > stop and any(queues.values()):
                print('time is up:', sum(map(len, queues.values())), 'blocks left', flush=True)
                queues = {}
            for state, q in queues.items():
                while q and sum(of[b] == state for b in loading) < 2 * cores:
                    b = q.pop(0)
                    for t in sorted(needs[b]):
                        if t not in got: got[t] = ask(t)
                    loading.append(b)
            for b in list(loading):
                if len(running) < cores and all(got[t].done() for t in needs[b]):
                    loading.remove(b)
                    if bad := [t for t in needs[b] if got[t].exception()]:
                        failed.append(b)
                        done += 1
                        print('FAILED', b, tiles[bad[0]][2][-90:], repr(got[bad[0]].exception())[:200], flush=True)
                        if len(failed) == done == 20: sys.exit('nothing works, stopping')
                        finish(b)
                        continue
                    files = {k: [[f'lidar/{t}_{k[0]}_{k[1]}.npy' for t in p] for p in have[k] if all(k in got[t].result() for t in p)] for k in around[b]}
                    running[cpu.submit(block, *b, {k: v for k, v in files.items() if v}, streets, far, out)] = b
            if not running:
                time.sleep(.2)
                continue
            for f in wait(running, timeout=1, return_when=FIRST_COMPLETED).done:
                b = running.pop(f)
                try:
                    x, y, n, u, s = f.result()
                    total, unknown = total + n, unknown + u
                    spent['block'] = spent.get('block', 0) + s
                except Exception as e:  # one bad block must not lose the others
                    failed.append(b)
                    print('FAILED', b, repr(e), flush=True)
                    if len(failed) == done + 1 == 20: sys.exit('nothing works, stopping')
                done += 1
                finish(b)
                if done % 10 == 0 or done == len(todo) or len(todo) < 10:
                    t = time.time() - t0
                    print(f"{done}/{len(todo)} blocks, {total} points, {unknown} unknown, {t:.0f} s; per block {spent.get('block', 0) / done:.0f} s of a core, "
                          f"per file {spent['seconds'] / max(1, spent['files']):.1f} s", flush=True)
    if len(missing) > max(5, .02 * spent['files']): sys.exit(f"{len(missing)} of {spent['files']} files not there: another address?")
    if failed: sys.exit(f'{len(failed)} blocks failed: {failed}')


if __name__ == '__main__':
    main()
