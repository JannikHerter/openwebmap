"""Do the shadows computed from the lidar surface lie where the aerial photo shows them?
shade_photo.py <kmE_kmN> <flight day>"""
import sys, glob, json, math, time
import numpy as np, rasterio
from rasterio.enums import Resampling
from rasterio.features import rasterize
from pyproj import Transformer
def sun(day, h, lat, lon):
    """azimuth (deg from north, clockwise), elevation; NOAA's low-precision formulas (~0.01 deg)"""
    jd = (np.datetime64(day) - np.datetime64('2000-01-01')).astype(int) - 0.5 + h/24; g = np.radians((357.529 + .98560028*jd) % 360)
    q = (280.459 + .98564736*jd) % 360; L = np.radians(q + 1.915*np.sin(g) + .02*np.sin(2*g)); e = math.radians(23.439)
    ra = np.arctan2(math.cos(e)*np.sin(L), np.cos(L)); dec = np.arcsin(math.sin(e)*np.sin(L))
    ha = np.radians(((18.697374558 + 24.06570982441908*jd)*15 + lon) % 360) - ra; la = math.radians(lat)
    el = np.arcsin(math.sin(la)*np.sin(dec) + math.cos(la)*np.cos(dec)*np.cos(ha))
    az = np.arctan2(-np.sin(ha), np.tan(dec)*math.cos(la) - math.sin(la)*np.cos(ha))
    return math.degrees(az) % 360, math.degrees(el)
def mosaic(kind, x, y, r=1):
    a = np.full(((2*r+1)*1000,)*2, np.nan, np.float32)
    for i in range(-r, r+1):
        for j in range(-r, r+1):
            f = glob.glob(f'nrw/{kind}/{kind}_32_{x+i}_{y+j}_1_*.tif')
            if f: a[(r-j)*1000:(r-j+1)*1000, (i+r)*1000:(i+r+1)*1000] = rasterio.open(f[0]).read(1)
    return a
def shade(dom, z, at, az, el, reach=250):
    """at: rows and columns in the middle tile. True where something towards the sun is higher than the ray."""
    dx, dy = math.sin(math.radians(az)), -math.cos(math.radians(az)); t = math.tan(math.radians(el)); R, C = at; g = z[R, C]; s = np.zeros(len(R), bool)
    n = z.shape[0]
    d = 1.5
    while d < reach and d*t < 90:
        r, c = round(d*dy), round(d*dx); s |= dom[R+n+r, C+n+c] > g + d*t + .3; d += 1
    return s
if __name__ == '__main__':
    t0 = time.time(); tile, day = sys.argv[1:3]; x, y = map(int, tile.split('_'))
    dom, dgm = mosaic('dom1', x, y), mosaic('dgm1', x, y); z = dgm[1000:2000, 1000:2000]; top = dom[1000:2000, 1000:2000]
    with rasterio.open(glob.glob(f'nrw/dop/dop10rgbi_32_{tile}_1_*.jp2')[0]) as f:
        p = f.read(out_shape=(4, 1000, 1000), resampling=Resampling.average).astype(np.float32)
    lum = p[:3].mean(0); ndvi = (p[3]-p[0])/(p[3]+p[0]+1)
    T = Transformer.from_crs(4326, 25832, always_xy=True); W = {}
    for e in json.load(open('nrw/ms-streets.json'))['elements']:
        if e['tags'].get('tunnel') or e['tags'].get('covered'): continue
        xx, yy = T.transform([q['lon'] for q in e['geometry']], [q['lat'] for q in e['geometry']])
        W.setdefault(1, []).append({'type': 'LineString', 'coordinates': list(zip(xx, yy))})
    road = rasterize(W[1], out_shape=(1000, 1000), transform=rasterio.transform.from_origin(x*1000, (y+1)*1000, 1, 1), all_touched=True).astype(bool)
    # open street pixels: nothing above them (the photo would show the tree, not the road), no plants
    m = road & (top - z < .5) & (ndvi < .12) & np.isfinite(z)
    at = np.nonzero(m); half = at[1] < 500; L = lum[m]
    lon, lat = T.transform(x*1000+500, y*1000+500, direction='INVERSE'); best = []
    for h in np.arange(8, 15.5, .25):
        az, el = sun(day, h, lat, lon)
        if el < 5: continue
        s = shade(dom, z, at, az, el); a = s[half]; b = L[half]
        best.append((np.corrcoef(a, -b)[0, 1], h, az, el))
    best.sort(reverse=True); r, h0, az, el = best[0]
    fine = []
    for h in np.arange(h0-.2, h0+.21, .05):
        az, el = sun(day, h, lat, lon); s = shade(dom, z, at, az, el); fine.append((np.corrcoef(s[half], -L[half])[0,1], h, az, el))
    r, h0, az, el = max(fine); s = shade(dom, z, at, az, el)
    # Otsu's threshold on the fitted half's brightness; scored on the other half
    v = L[half]; hi, ed = np.histogram(v, 128); c = np.cumsum(hi); mu = np.cumsum(hi*ed[:-1]); w = c/c[-1]
    thr = ed[1+np.nanargmax((mu[-1]/c[-1]*w - mu/c[-1])[:-1]**2/(w*(1-w)+1e-9)[:-1])]
    k = ~half; dark = L[k] < thr; ps = s[k]
    hit = (dark & ps).sum()/dark.sum(); fa = (ps & ~dark).sum()/ps.sum(); acc = (dark == ps).mean(); e = dark.mean()*ps.mean()+(1-dark.mean())*(1-ps.mean())
    print(f'{tile} {day} photo at {int(h0)}:{int(h0%1*60):02d} UTC (sun {az:.0f}/{el:.0f}), corr {r:.2f}, 2 h off {[round(float(q[0]),2) for q in best if abs(abs(q[1]-h0)-2)<.2]} | other half: {k.sum()} px, dark {dark.mean():.2f} pred {ps.mean():.2f} | found {hit:.2f} false {fa:.2f} acc {acc:.2f} kappa {(acc-e)/(1-e):.2f} | {time.time()-t0:.0f} s', flush=True)
    np.savez_compressed(f'nrw/res_{tile}.npz', s=s, lum=lum.astype(np.uint8), m=m, thr=thr)
