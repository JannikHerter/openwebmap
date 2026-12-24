"""Second estimator: the kerb line's position is found for a whole edge at once (Viterbi), slopes are held to what streets have."""
from kerb import *
from scipy.special import ndtr
BLUR = 0.10  # width (sigma, m) over which a sharp step is smeared in this scan: measured per flight
D0 = np.arange(-0.5, 0.51, 0.05); SIG = 0.018; SLOPE = 0.03
def fits(d, s, z, side=1.0, gap=0.08):
    """For every possible kerb position at once: (cost, h, se, n_lo, n_hi, rmse, slope_lo, slope_hi)."""
    K = len(D0); out = np.full((K, 8), np.nan); out[:, 0] = 1e3
    m0 = np.abs(d) < side + 0.5
    if m0.sum() < 25: return out
    d, s, z = d[m0], s[m0], z[m0]; z = z - np.median(z)
    e = d[None] - D0[:, None]; hi = e > 0; far = np.abs(e) > 0.08
    good = ((far & hi).sum(1) >= 10) & ((far & ~hi).sum(1) >= 10)
    if not good.any(): return out
    e, hi, far = e[good], hi[good], far[good]
    H = ndtr(e/BLUR); S = np.broadcast_to(s, e.shape)
    A = np.stack([1-H, H, e*(1-H), e*H, S], -1)
    prior = SIG/SLOPE; RR = np.diag(np.square([1e-4, 1e-4, prior, prior, SIG/0.08]))
    w = np.ones_like(e); sg = np.array([-1.0, 1, 0, 0, 0])
    for _ in range(4):
        Aw = (A*w[..., None]).transpose(0, 2, 1); N = Aw @ A + RR
        x = np.linalg.solve(N, (Aw @ z)[..., None])[..., 0]
        r = z - (A @ x[..., None])[..., 0]; ar = np.abs(r)
        w = np.minimum(1, 2.0*SIG/np.maximum(ar, 1e-6))*(ar < 5*SIG)
    q = np.linalg.solve(N, np.broadcast_to(sg[:, None], (len(e), 5, 1)))[..., 0] @ sg
    k = ar < 5*SIG; rm = np.sqrt((r**2*k).sum(1)/np.maximum(1, k.sum(1)))
    cost = np.minimum((r/SIG)**2, 12).sum(1)/2/max(1, len(z)/40)
    out[good] = np.c_[cost, x[:, 1]-x[:, 0], np.maximum(rm, SIG)*np.sqrt(q), (far & ~hi).sum(1), (far & hi).sum(1), rm, x[:, 2], x[:, 3]]
    return out
def edge(tree, P, line, walk, step=0.5, half=0.75, around=None, reach=6.0):
    """Kerb profile of one edge: rows (at, x, y, h, se, d0, rmse, n, slope_road, slope_walk, margin)."""
    ats = np.arange(min(0.25, line.length/2), line.length, step)
    if around is not None: ats = ats[np.abs(ats-around) <= reach]
    F = []; XY = []
    for at in ats:
        p = profile(tree, P, line, walk, at, half)
        XY.append((line.interpolate(at).x, line.interpolate(at).y))
        F.append(fits(*p[:3]) if p else np.r_[[[1e3]+[np.nan]*7]].repeat(len(D0), 0))
    F = np.array(F); n = len(ats); K = len(D0)
    miss = (F[:, :, 0] > 999).all(1)
    cost = np.where(F[:, :, 0] > 999, 60, F[:, :, 0]); cost[miss] = 0
    cost = cost + 0.5*(D0/0.25)**2
    J = np.abs(np.arange(K)[:, None]-np.arange(K)); trans = np.minimum(1.0*J**1.0, 12)
    S = cost.copy(); back = np.zeros((n, K), int)
    for i in range(1, n):
        t = S[i-1][:, None] + trans; back[i] = t.argmin(0); S[i] += t.min(0)
    j = np.zeros(n, int); j[-1] = S[-1].argmin()
    for i in range(n-1, 0, -1): j[i-1] = back[i, j[i]]
    rows = []
    for i in range(n):
        c, h, se, a, b, rm, sl, sh = F[i, j[i]]
        # how much the height depends on the position chosen: spread of h over positions nearly as good
        near = (F[i, :, 0] < c + 2) & (np.abs(np.arange(K)-j[i]) <= 3)
        sp = np.nanstd(F[i, near, 1]) if near.any() and not miss[i] else np.nan
        rows.append((ats[i], *XY[i], h, se, D0[j[i]], rm, min(a, b) if not np.isnan(a) else 0, sl, sh, sp))
    return np.array(rows, float)
