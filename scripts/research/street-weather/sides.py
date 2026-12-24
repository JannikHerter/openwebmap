"""Do the two sides of a street differ in the sun? Same points, 6 m to the left and to the right of the middle line."""
import json, numpy as np
from shade_photo import sun
A, B = np.load('side-l.npz'), np.load('side-r.npz'); streets = json.load(open('osm/ms.json'))['streets']; assert (A['along'] == B['along']).all()
kind = np.array([s['k'] for s in streets])[A['way']]; ok = ~A['inside'] & ~B['inside'] & np.isin(kind, ['residential', 'living_street', 'unclassified', 'tertiary', 'secondary', 'primary'])
def at(H, az): f = az/7.5; i = int(f) % 48; w = f-int(f); return (H[:, i]*(1-w)+H[:, (i+1) % 48]*w)*90/255
print(f'{ok.sum()} points with both sides clear of houses, of {np.isin(kind, ["residential", "living_street", "unclassified", "tertiary", "secondary", "primary"]).sum()}')
hs = [X['solid'][ok].astype(np.float32) for X in (A, B)]
for d in ('2026-12-21', '2027-03-20', '2027-06-21'):
    o = []; day = [np.zeros(ok.sum()), np.zeros(ok.sum())]
    for h in np.arange(4, 20.1, .5):
        az, el = sun(d, h, 51.96, 7.63)
        if el > 2: a, b = (at(H, az) < el for H in hs); o.append((a != b).mean()); day[0] += a/2; day[1] += b/2
    s = np.abs(day[0]-day[1]); print(f'{d}: one side in the sun, the other in house shade: {np.mean(o):.0%} of the time on average, {max(o):.0%} at the most; hours of sun apart: median {np.median(s):.1f}, a quarter of the streets over {np.percentile(s, 75):.1f}')
