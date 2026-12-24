"""Iowa, winter 2025/26: road model on the forecast known a day before -> ice-model.npz"""
import sys, json, csv, math, numpy as np, time
from road import run
S = sys.argv[1]
fc = json.load(open(f'iem/{S.lower()}-fc.json')); geo = {f['id']: f['geometry']['coordinates'] for f in json.load(open(f'iem/{S}.geojson'))['features']}; out = {}; t = time.time()
F = lambda a: np.array([np.nan if v is None else v for v in a], float)
def fill(a): i = np.arange(len(a)); k = np.isfinite(a); return np.interp(i, i[k], a[k])
for s, d in fc.items():
    T, Td, W, P, SN, SW, SD, C = (fill(F(d[k])) for k in ('temperature_2m', 'dew_point_2m', 'wind_speed_10m', 'precipitation', 'snowfall', 'shortwave_radiation', 'direct_radiation', 'cloud_cover'))
    e = 6.112*np.exp(17.62*Td/(243.12+Td)); K = T+273.15; lw = np.minimum(1.24*(e/K)**(1/7)*(1+.22*(C/100)**2.75), 1)*5.67e-8*K**4   # Brutsaert, clouds after Crawford and Duchon
    ph = np.where(SN*10/7 > P*.6, 3, np.where((T < 0) & (SN == 0), 5, np.where(SN > 0, 2, 1)))
    lon, lat = geo[s]; r = run(np.datetime64(d['time'][0], 'h'), T, Td, W, P, ph, SW, SD, lw, lat, lon, TClimG=10., NightOn=1., NightOff=11.)
    out[s] = np.stack([r[k] for k in ('tsurf', 'water', 'ice', 'snow', 'deposit', 'ice2')]+[T, Td, P, SN])
np.savez_compressed(f'ice-model-{S}.npz', **out); print(len(out), 'stations', round(time.time()-t), 's', 'nan', np.mean([np.isnan(v[0]).mean() for v in out.values()]))
