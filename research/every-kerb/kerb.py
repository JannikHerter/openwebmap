"""Kerb height along known pavement/road edges, from a laser scan's ground points."""
import json, glob, numpy as np, shapely
from shapely.geometry import shape, LineString
from shapely.strtree import STRtree
from laspy import CopcReader, Bounds
from scipy.spatial import cKDTree
WALK = {"voetpad", "voetgangersgebied"}
ROAD = {"rijbaan lokale weg", "rijbaan regionale weg", "fietspad", "parkeervlak", "OV-baan", "inrit", "ruiterpad", "woonerf"}
def points(laz, box, classes=(2,), pad=5):
    r = CopcReader.open(laz)
    p = r.query(bounds=Bounds(mins=np.array([box[0]-pad, box[1]-pad]), maxs=np.array([box[2]+pad, box[3]+pad])))
    m = np.isin(np.asarray(p.classification), classes)
    return np.c_[np.asarray(p.x)[m], np.asarray(p.y)[m], np.asarray(p.z)[m], np.asarray(p.point_source_id)[m], np.asarray(p.intensity)[m]]
def polys(path, box):
    b = shapely.box(*box); out = []
    for f in json.load(open(path)):
        q = f["properties"]
        if q.get("relatieve_hoogteligging") not in (0, None): continue
        g = shape(f["geometry"])
        if g.intersects(b): out.append((g, q))
    return out
def edges(ways, box):
    """Shared borders of a pavement and a road: (LineString, walk props, road props)."""
    w = [(g, q) for g, q in ways if q["functie"] in WALK]; r = [(g, q) for g, q in ways if q["functie"] in ROAD]
    t = STRtree([g for g, _ in r]); out = []
    for g, q in w:
        for i in t.query(g, predicate="intersects"):
            s = g.boundary.intersection(r[i][0].boundary.buffer(0.02))
            s = shapely.line_merge(s) if s.geom_type.startswith("Multi") else s
            for l in getattr(s, "geoms", [s]):
                if l.geom_type == "LineString" and l.length > 0.5: out.append((l, g, q, r[i][1]))
    return out
def fit(d, s, z, side=1.2, d0s=np.arange(-0.4, 0.41, 0.05)):
    """Step at d0: own cross slope each side, shared long slope. d>0 = pavement. Returns best (h, se, d0, rmse, n-, n+)."""
    best = None
    for d0 in d0s:
        e = d - d0
        lo = (e < -0.10) & (e > -side); hi = (e > 0.10) & (e < side)
        if lo.sum() < 8 or hi.sum() < 8: continue
        m = lo | hi; H = hi[m].astype(float)
        A = np.c_[1-H, H, e[m]*(1-H), e[m]*H, s[m]]
        x, *_ = np.linalg.lstsq(A, z[m], rcond=None); r = z[m] - A @ x
        k = np.abs(r) < max(0.05, 2.5*np.median(np.abs(r))*1.48)
        if k.sum() < 15: continue
        A2 = A[k]
        try: C = np.linalg.inv(A2.T @ A2)
        except np.linalg.LinAlgError: continue
        x = C @ (A2.T @ z[m][k]); r = z[m][k] - A2 @ x
        rm = np.sqrt((r**2).sum()/(k.sum()-5)); c = np.array([-1, 1, 0, 0, 0])
        # nearly vertical points between belong to the face; score = rmse of what a sharp step explains
        res = (x[1]-x[0], rm*np.sqrt(c @ C @ c), d0, rm, int(lo.sum()), int(hi.sum()), x[2], x[3], x[4])
        # score over all points incl. the gap, so the step can't hide in it
        full = np.where(e > 0, x[1]+x[3]*e, x[0]+x[2]*e) + x[4]*s
        w = np.abs(e) < side; sc = np.mean(np.minimum(np.abs(z[w]-full[w]), 0.1))
        if best is None or sc < best[0]: best = (sc, res)
    return None if best is None else best[1]
def profile(tree, P, line, walk, at, half=1.0):
    p = line.interpolate(at); a = line.interpolate(max(0, at-0.5)); b = line.interpolate(min(line.length, at+0.5))
    t = np.array([b.x-a.x, b.y-a.y]); L = np.hypot(*t)
    if L < 0.2: return None
    t /= L; n = np.array([-t[1], t[0]])
    if not walk.buffer(0.01).contains(shapely.Point(p.x+n[0]*0.3, p.y+n[1]*0.3)): n = -n
    i = tree.query_ball_point([p.x, p.y], 2.2)
    if len(i) < 20: return None
    q = P[i]; v = q[:, :2] - [p.x, p.y]; s = v @ t; d = v @ n
    m = (np.abs(s) < half) & (np.abs(d) < 1.8)
    return d[m], s[m], q[m, 2], q[m, 3], q[m, 4], (p.x, p.y), n
