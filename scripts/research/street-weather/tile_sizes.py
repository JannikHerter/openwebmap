"""How big are the tiles? Reads the PMTiles v3 directories only."""
import gzip, struct, sys, numpy as np
f = open(sys.argv[1], 'rb'); h = f.read(127); ro, rl, mo, ml, lo, ll, to, tl = struct.unpack('<8Q', h[8:72])
def var(b):
    out, v, s = [], 0, 0
    for c in b:
        v |= (c & 127) << s; s += 7
        if c < 128: out.append(v); v = s = 0
    return out
def entries(off, n):
    f.seek(off); v = var(gzip.decompress(f.read(n))); k = v[0]; r, l = v[1 + k:1 + 2 * k], v[1 + 2 * k:1 + 3 * k]; o = v[1 + 3 * k:1 + 4 * k]; ids = np.cumsum(v[1:1 + k])
    p = 0
    for i in range(k):
        q = o[i] - 1 if o[i] else p; p = q + l[i]
        if r[i]: yield int(ids[i]), l[i]
        else: yield from entries(lo + q, l[i])
s = np.array([l for _, l in entries(ro, rl)]) / 1000
print(len(s), 'tiles, sum', s.sum() / 1000, 'MB; kB median, 90 %, 99 %, largest:', *np.round(np.percentile(s, [50, 90, 99, 100]), 1))
