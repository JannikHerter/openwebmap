"""How far are the place card's times (kinds of sky, 5-minute steps) from those of every point's own sky? Two blocks of Münster."""
import base64, json, sys
import numpy as np
from datetime import datetime, timezone
L = np.array([0, 2, 4, 6.5, 9, 12, 15, 18.5, 22, 26, 30, 35, 41, 48, 57, 72], np.float32)
def un(b): b = np.asarray(b); a = np.empty((len(b), 16), np.float32); a[:, ::2], a[:, 1::2] = L[b >> 4], L[b & 15]; return a
def sun(t, lon, lat):
    r = np.pi / 180; d = t / 86400 - 10957.5; g = (357.529 + .98560028 * d) * r; q = 280.459 + .98564736 * d
    l = (q + 1.915 * np.sin(g) + .02 * np.sin(2 * g)) * r; e = 23.439 * r; ra = np.arctan2(np.cos(e) * np.sin(l), np.cos(l)); de = np.arcsin(np.sin(e) * np.sin(l))
    H = ((18.697374558 + 24.06570982441908 * d) * 15 + lon) * r - ra; p = lat * r
    h = np.arcsin(np.sin(p) * np.sin(de) + np.cos(p) * np.cos(de) * np.cos(H)); a = np.arctan2(-np.sin(H), np.tan(de) * np.cos(p) - np.sin(p) * np.cos(H))
    return a / r % 360, h / r

def main():
    j = json.load(open('state/sky.json')); T = {k: un(np.frombuffer(base64.b64decode(j[k]), np.uint8).reshape(-1, 8)) for k in ('solid', 'trees')}
    S = np.concatenate([np.load(f'state/sky/{b}.npz')['sky'] for b in ('80_1151', '81_1151')])
    S = S[np.random.default_rng(1).choice(len(S), 4000, replace=False)]
    t = un(S[:, 8:])  # what the card needs: neither houses nor trees in the way
    sys.path.insert(0, 'state'); import tiles
    near = tiles.kinds_of(tiles.unpack(S), tiles.tables_of('state/sky.json'))[0]['trees']
    tab = T['trees'][near]
    for day in ('2027-03-20', '2027-06-21', '2027-12-21'):
        s = datetime.fromisoformat(day).replace(tzinfo=timezone.utc).timestamp(); ts = s + np.arange(0, 86400, 300)
        az, h = sun(ts, 7.63, 51.96); up = h > 0; az, h = az[up] / 22.5, h[up]; f = np.floor(az).astype(int); w = az - f
        lit = lambda k: ~((k[:, f % 16] * (1 - w) + k[:, (f + 1) % 16] * w) >= h)
        A, B = lit(t), lit(tab)
        def longest(a):  # length and start of the longest stay in the sun
            best = np.zeros((len(a), 2), int)
            run = np.zeros(len(a), int)
            for i in range(a.shape[1]):
                run = np.where(a[:, i], run + 1, 0); m = run > best[:, 0]; best[m] = np.c_[run[m], i - run[m] + 1]
            return best
        a, b = longest(A), longest(B); some = (a[:, 0] > 1) & (b[:, 0] > 1)
        st, en = np.abs(a[some, 1] - b[some, 1]) * 5, np.abs(a[some].sum(1) - b[some].sum(1)) * 5
        d = np.r_[st, en]
        print(day, f'same answer {(A == B).mean():.3f}; both say sun {some.mean():.2f}, only one {((a[:,0]>1)!=(b[:,0]>1)).mean():.3f}; begin/end off by: median {np.median(d):.0f} min, within 15 min {(d<=15).mean():.2f}, within 30 min {(d<=30).mean():.2f}')


if __name__ == '__main__': main()
