"""The rule that turns a measured kerb into words. Fixed on Utrecht + the 'dev' half, then judged once on the 'test' half.
row = at,x,y,h,se,d0,rmse,n,slope_road,slope_walk,spread"""
import numpy as np
SYS=0.007; Z=1.64; LIM=0.03
def verdict(rows, at, guard=None, lim=LIM, z=Z, open_m=1.0):
    """'free' = at most lim, 'step' = surely more, 'unsure' = measured, too close; 'unknown' = not measured."""
    w=[r for r in rows if abs(r[0]-at)<=open_m/2+0.01]
    if len(w)<2 or any(not np.isfinite(r[3]) for r in w): return 'unknown',None
    w=np.array(w,float); se=np.sqrt(w[:,4]**2+SYS**2+np.nan_to_num(w[:,10],nan=.02)**2); up=(w[:,3]+z*se).max(); lo=np.median(np.abs(w[:,3])-z*se)
    good=(w[:,7]>=6).all() and (w[:,6]<=0.03).all()
    down=(-w[:,3]+z*se).max()      # a pavement lower than the road is a step as well
    if lo>lim: return 'step',float(np.median(w[:,3]))
    if good and up<=lim and down<=lim and (np.abs(w[:,5])<0.42).all() and (guard is None or guard<=lim): return 'free',float(np.median(w[:,3]))
    return 'unsure',float(np.median(w[:,3]))
