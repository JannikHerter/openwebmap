"""The sky over every ~10 m of street, block by block, with the height model streamed: a square kilometre is downloaded when the
first block needs it and deleted after the last one, so a whole state never lies on the disk.
sky.py <streets folder> <out folder> <part>/<parts> [x0,y0,x1,y1 in km, UTM32]   needs horizon.so next to it

Out: <x>_<y>.npz per block of 5 x 5 km. `way`, `kind`, `flags`, `side` (0 middle, -1 left, 1 right) and `n` points per line,
`line` its corners (cm), `at` where they start; per point `known` and `sky`: 16 directions for solid things, then 16 for solid things
and trees, 4 bits each (LEVELS). A point is known only if there is height data all around it: at the state's border the sun would
seem to shine through the hills and houses that are not in the data."""
import ctypes, json, os, pickle, sys, threading, time, urllib.request
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, ThreadPoolExecutor, wait
import numpy as np, rasterio
from numpy.ctypeslib import ndpointer
from rasterio.features import rasterize

BASE = 'https://www.opengeodata.nrw.de/produkte/geobasis/hm'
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


def block(x, y, files, streets, out):
    t0 = time.time()
    size, ox, oy = (KM + 2) * 1000, (x * KM - 1) * 1000, (y * KM + KM + 1) * 1000
    dom, dgm = np.full((size, size), np.nan, np.float32), np.full((size, size), np.nan, np.float32)
    for (kx, ky), pair in files.items():
        r, c = oy - (ky + 1) * 1000, kx * 1000 - ox
        for a, f in zip((dom, dgm), pair):
            with rasterio.open(f) as t:
                v = t.read(1)
                a[r:r + 1000, c:c + 1000] = np.where(v == t.nodata, np.nan, v) if t.nodata is not None else v
    houses, lines = [], []
    with open(f'{streets}/{x}_{y}.pkl', 'rb') as f:
        while True:
            try:
                for o in pickle.load(f):
                    if o[0] == 'h': houses.append({'type': 'Polygon', 'coordinates': [r.tolist() for r in o[1]]})
                    elif not o[3] & ROOFED and np.ptp(o[4][0], axis=0).max() > .5: lines.append(o)
            except EOFError:
                break
    house = np.zeros((size, size), np.uint8)
    if houses:
        rasterize(houses, out=house, transform=rasterio.transform.from_origin(ox, oy, 1, 1), all_touched=True)
    # not a house and well above the ground: a plant (or a mast, a bridge, a house OSM doesn't know)
    solid = np.where((dom - dgm > 2) & (house == 0), dgm, dom)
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
    tree = nibbles(ht)
    tree[(top - ground > 2) & ~bridge[k] & (house[row[k], col[k]] == 0)] = 0xFF  # below a crown: the tree is overhead
    used = np.unique([r[5] for r in rows])
    corners = [np.round(lines[i][4][0] * 100).astype(np.int64) for i in used]
    start = np.r_[0, np.cumsum([len(c) for c in corners])]
    way, kind, flags, sides, n, line = zip(*rows)
    tmp = f'{out}/{x}_{y}.part.npz'
    np.savez_compressed(tmp, way=np.array(way), kind=np.array(kind), flags=np.array(flags, np.uint8), side=np.array(sides, np.int8), n=np.array(n, np.int32),
                        line=np.concatenate(corners), at=start[np.searchsorted(used, line)], known=known, sky=np.c_[nibbles(hs), tree])
    os.rename(tmp, f'{out}/{x}_{y}.npz')
    return x, y, len(k), int((inside & ~known).sum()), time.time() - t0


def main():
    streets, out, part = sys.argv[1:4]
    part, parts = map(int, part.split('/'))
    box = tuple(map(int, sys.argv[4].split(','))) if len(sys.argv) > 4 else (0, 0, 10**6, 10**6)
    os.makedirs(out, exist_ok=True)
    os.makedirs('lidar', exist_ok=True)
    have = {}
    for i, kind in enumerate(('dom1', 'dgm1')):
        for f in json.load(urllib.request.urlopen(f'{BASE}/{kind}_tiff/{kind}_tiff/index.json', timeout=120))['datasets'][0]['files']:
            _, _, kx, ky, *_ = f['name'].split('_')
            have.setdefault((int(kx), int(ky)), [None, None])[i] = f['name']
    have = {k: v for k, v in have.items() if None not in v}
    todo = []
    for f in sorted(os.listdir(streets)):
        x, y = map(int, f[:-4].split('_'))
        if box[0] <= x * KM < box[2] and box[1] <= y * KM < box[3] and any((x * KM + i, y * KM + j) in have for i in range(KM) for j in range(KM)):
            todo.append((x, y))
    todo.sort()  # column by column, so neighbours share their kilometres
    todo = [b for b in todo[len(todo) * part // parts:len(todo) * (part + 1) // parts] if not os.path.exists(f'{out}/{b[0]}_{b[1]}.npz')]
    around = {b: [k for k in ((b[0] * KM + i, b[1] * KM + j) for i in range(-1, KM + 1) for j in range(-1, KM + 1)) if k in have] for b in todo}
    left = {}
    for ks in around.values():
        for k in ks: left[k] = left.get(k, 0) + 1
    lock, got, bytes_ = threading.Lock(), {}, [0]

    def fetch(k):
        names = []
        for name in have[k]:
            for tries in range(6):
                try:
                    kind = name[:4]
                    with urllib.request.urlopen(f'{BASE}/{kind}_tiff/{kind}_tiff/{name}', timeout=60) as r: data = r.read()
                    if len(data) != int(r.headers['Content-Length']): raise OSError('cut off')
                    break
                except OSError as e:
                    if tries == 5: raise
                    print(name, e, flush=True)
                    time.sleep(5 * 2 ** tries)
            with open(f'lidar/{name}', 'wb') as f: f.write(data)
            names.append(f'lidar/{name}')
            with lock: bytes_[0] += len(data)
        return names

    t0, cores = time.time(), len(os.sched_getaffinity(0))
    done = total = unknown = 0
    failed = []
    print(len(todo), 'blocks,', len(left), 'km2', flush=True)
    # 4 downloads at a time: it is a public server
    with ThreadPoolExecutor(4) as net, ProcessPoolExecutor(cores, max_tasks_per_child=20) as cpu:
        queue, loading, running = list(todo), [], {}
        while queue or loading or running:
            while queue and len(loading) + len(running) < 2 * cores:
                b = queue.pop(0)
                for k in around[b]:
                    if k not in got: got[k] = net.submit(fetch, k)
                loading.append(b)
            for b in list(loading):
                if len(running) < cores and all(got[k].done() for k in around[b]):
                    loading.remove(b)
                    running[cpu.submit(block, *b, {k: got[k].result() for k in around[b]}, streets, out)] = b
            if not running:
                time.sleep(.2)
                continue
            for f in wait(running, timeout=1, return_when=FIRST_COMPLETED).done:
                b = running.pop(f)
                try:
                    x, y, n, u, s = f.result()
                    total, unknown = total + n, unknown + u
                except Exception as e:  # one bad block must not lose the others
                    failed.append(b)
                    print('FAILED', b, repr(e), flush=True)
                done += 1
                for k in around[b]:
                    left[k] -= 1
                    if not left[k]:
                        for name in got.pop(k).result(): os.remove(name)
                if done % 10 == 0 or done == len(todo) or len(todo) < 10:
                    t = time.time() - t0
                    print(f'{done}/{len(todo)} blocks, {total} points, {unknown} unknown, {bytes_[0] / 1e9:.1f} GB at {bytes_[0] / 1e6 / t:.0f} MB/s, {t:.0f} s', flush=True)
    if failed: sys.exit(f'{len(failed)} blocks failed: {failed}')


if __name__ == '__main__':
    main()
