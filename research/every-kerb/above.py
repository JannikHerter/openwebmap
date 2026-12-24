"""What stands above the ground within 2.5 m of each kerb measured by berlin4.py (cars, bushes, people): above_<tile>.npz"""
import sys,json,numpy as np,laspy
from scipy.spatial import cKDTree
name=f'{sys.argv[1]}_{sys.argv[2]}'; O=np.array([float(sys.argv[1])*1000,float(sys.argv[2])*1000]); R=json.load(open(f'berlin4_{name}.json')); G=np.load(f'pts/berlin_{name}.npy')[:,:3]
M=np.array([r['xy'] for r in R])-O; T=cKDTree(M); g=cKDTree(G[:,:2]); base=np.array([np.median(G[i,2]) if len(i) else np.nan for i in g.query_ball_point(M,1.2)]); I=[];X=[]
with laspy.open(f'berlin/{name}.las') as r:
    for c in r.chunk_iterator(1_500_000):
        m=np.asarray(c.classification)!=2; q=np.c_[np.asarray(c.x)[m]-O[0],np.asarray(c.y)[m]-O[1],np.asarray(c.z)[m]]
        d,i=T.query(q[:,:2],distance_upper_bound=2.5); k=np.isfinite(d); h=q[k,2]-base[i[k]]; j=(h>.2)&(h<3.5); I.append(i[k][j]); X.append(np.c_[q[k][j,:2]-M[i[k][j]],h[j]])
np.savez(f'above_{name}.npz',i=np.concatenate(I),x=np.vstack(X)); print(name,len(R),'kerbs,',len(np.concatenate(I)),'points above ground')
