import numpy as np, base64, json
from pyproj import Transformer
S = np.load('ms-sky.npz'); P = S['P']; T = Transformer.from_crs(4326, 25832, always_xy=True); cx, cy = T.transform(7.6262, 51.9622); w, h = 700, 560
k = (abs(P[:, 0]-cx) < w) & (abs(P[:, 1]-cy) < h); f = np.float32
n4 = lambda a: np.clip(np.round(a.astype(f)*90/255/3), 0, 15).astype(np.uint8)[:, ::3]
s, t = n4(S['solid'][k]), n4(S['top'][k]); t[S['under'][k]] = 15   # below a crown: the tree is overhead
pk = lambda a: (a[:, ::2] << 4 | a[:, 1::2])
xy = np.round((P[k]-[cx-w, cy-h])*10).astype('<u2'); way = S['way'][k]; brk = np.r_[1, (np.diff(way) != 0) | (np.hypot(*np.diff(P[k], axis=0).T) > 25)].astype(np.uint8)
e = lambda a: base64.b64encode(np.ascontiguousarray(a).tobytes()).decode()
html = open('demo.tpl.html').read()
for a, b in (('@XY', e(xy)), ('@S', e(pk(s))), ('@T', e(pk(t))), ('@B', e(brk)), ('@W', str(2*w)), ('@H', str(2*h))): html = html.replace(a+'@', b)
open('demo.html', 'w').write(html); print(k.sum(), 'points', len(html), 'bytes')
