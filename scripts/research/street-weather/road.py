"""FMI's RoadSurf (MIT) from Python: run(hourly forcing) -> hourly road temperature and mm of water, ice, snow, frost."""
import ctypes as c, re, math
from pathlib import Path
import numpy as np
D = Path(__file__).parent/'roadsurf'; S = D/'RoadSurf'; lib = c.CDLL(str(D/'libroad.so')); DT = 30.0
text = lambda p: open(S/p, encoding='utf8', errors='replace').read()
def struct(name, inc):
    f = []
    for l in text(f'src/{inc}').splitlines():
        m = re.match(r'\s*(REAL\(C_DOUBLE\)|INTEGER\(C_INT\)|TYPE\(C_PTR\))(, dimension\((\d+)\))?\s*::\s*(\w+)', l, re.I)
        if m: t = {'R': c.c_double, 'I': c.c_int, 'T': c.c_void_p}[m[1][0].upper()]; f.append((m[4], t*int(m[3]) if m[3] else t))
    return type(name, (c.Structure,), {'_fields_': f})
Out, In, Set, Par, Loc = (struct(n, n+'.f90.inc') for n in ('OutputPointers', 'InputPointers', 'InputSettings', 'InputParameters', 'LocalParameters'))
defaults = {m[1]: eval(m[2].replace('M_PI', str(math.pi))) for m in re.finditer(r'double (\w+) = ([^;]+);', text('examples/example1/src/InputParameters.h'))}
def params(**over):
    p = dict(defaults); h = DT/3600; q = p['MaxPormms']
    p.update(MinPrecmm=.05*h, MinWatmms=.01*h, MinSnowmms=.1*h, MaxWatmms=q+p['MaxExtmms'], WDampLim=.1*q, WWetLim=.9*q, WWearLim=.1*q, MinDepmms=.01*h, MinIcemms=.05*h); p.update(over)
    return Par(**{n: p[n] for n, _ in Par._fields_})
def run(t0, tair, tdew, wind, prec, phase, sw, swdir, lw, lat, lon, lwnet=None, sky=1.0, horizon=None, obs=None, init_h=0, couple=False, **over):
    """t0: first hour (datetime64[h], UTC), the rest one value an hour. phase: 1 rain, 2 sleet, 3 snow. obs: road temperature until init_h."""
    n = len(tair); k = int(3600/DT); N = (n-1)*k+1; x = np.arange(N)/k; h = np.arange(n); f = lambda a: np.interp(x, h, a).astype(np.float64)
    step = lambda a: np.repeat(np.asarray(a), k)[:N]
    ta, td = f(tair), np.minimum(f(tdew), f(tair)); rh = np.clip(100*np.exp(17.62*td/(243.12+td)-17.62*ta/(243.12+ta)), 1, 100)
    s, sd, l = np.maximum(f(sw), 0), np.maximum(f(swdir), 0), f(lw); ln = f(lwnet) if lwnet is not None else l-.98*5.67e-8*(ta+273.15)**4
    ob = np.full(N, -9999.0)
    if obs is not None: m = init_h*k+1; ob[:m] = f(obs)[:m]
    t = t0+np.timedelta64(1, 's')*(np.arange(N)*int(DT)); day = t.astype('datetime64[D]'); mon = t.astype('datetime64[M]'); sec = (t-day).astype(int)
    I = lambda a: np.ascontiguousarray(a, dtype=np.int32); R = lambda a: np.array(a, dtype=np.float64)
    hz = R(horizon if horizon is not None else np.zeros(360)); keep = dict(c_tair=R(ta), c_tdew=R(td), c_VZ=R(f(wind)), c_Rhz=R(rh), c_prec=R(step(prec)), c_SW=R(s), c_LW=R(l), c_SW_dir=R(sd), c_LW_net=R(ln), c_TSurfObs=ob, c_PrecPhase=I(step(phase)), c_local_horizons=hz, c_Depth=R(np.full(N, -9999.9)), c_year=I(t.astype('datetime64[Y]').astype(int)+1970), c_month=I(mon.astype(int) % 12+1), c_day=I((day-mon.astype('datetime64[D]')).astype(int)+1), c_hour=I(sec//3600), c_minute=I(sec//60 % 60), c_second=I(sec % 60))
    p = In(inputLen=N, **{a: b.ctypes.data for a, b in keep.items()}); o = {a: np.full(N, np.nan) for a, _ in Out._fields_[1:]}; q = Out(outputLen=N, **{a: b.ctypes.data for a, b in o.items()})
    st = Set(SimLen=N, use_coupling=int(couple), use_relaxation=0, force_tsurf=0, DTSecs=DT, tsurfOutputDepth=-9999.9, NLayers=15, coupling_minutes=180, couplingEffectReduction=4*3600., outputStep=60)
    lo = Loc(tair_relax=-9999, VZ_relax=-9999, RH_relax=-9999, couplingIndexI=init_h*k+1 if couple else -1, couplingTsurf=float(ob[init_h*k]) if couple else -9999, lat=lat, lon=lon, sky_view=sky, InitLenI=init_h*k+1 if obs is not None else 1, nCouplingObs=0)
    pa = params(**over); lib.runsimulation(c.byref(q), c.byref(p), c.byref(st), c.byref(pa), c.byref(lo))
    return {a[2:-3].lower(): b[::k] for a, b in o.items()}
if __name__ == '__main__':
    import time; n = 24*20; h = np.arange(n); sun = np.maximum(0, 350*np.sin((h % 24-6)/12*np.pi)); t1 = time.time()
    r = run(np.datetime64('2026-01-01T00'), -2+4*np.sin((h % 24-9)/12*np.pi), np.full(n, -4.), np.full(n, 3.), np.where((h > 200) & (h < 206), 1., 0), np.full(n, 3), sun, sun*.6, np.full(n, 260.), 42., 0., TClimG=8)
    print(round(time.time()-t1, 2), 's for 20 days');
    for k in range(192, 240, 4): print(k, {a: round(float(b[k]), 2) for a, b in r.items()})
