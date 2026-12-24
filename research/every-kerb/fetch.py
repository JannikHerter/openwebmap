"""Reads the few metres around each sampled kerb from the open Dutch laser scan (AHN6, CC0) and the pavement map (BGT, CC0)."""
import json,sys,time,pathlib,urllib.request,urllib.parse,collections,numpy as np
from concurrent.futures import ProcessPoolExecutor
from laspy import CopcReader,Bounds
R=7.0; dst=pathlib.Path('nodes'); dst.mkdir(exist_ok=True)
CRS="http://www.opengis.net/def/crs/EPSG/0/28992"
def bgt(x,y):
    q=urllib.parse.urlencode({'f':'json','limit':200,'crs':CRS,'bbox':f'{x-R},{y-R},{x+R},{y+R}','bbox-crs':CRS})
    d=json.load(urllib.request.urlopen(urllib.request.Request('https://api.pdok.nl/lv/bgt/ogc/v1/collections/wegdeel/items?'+q,headers={'User-Agent':'curl'}),timeout=30))
    return [f for f in d['features'] if f['properties'].get('eind_registratie') is None and f['properties'].get('termination_date') is None]
def tile(a):
    (x0,y0,j),es=a; ok=0; err=''
    for t in range(4):
        try:
            r=CopcReader.open(f'https://fsn1.your-objectstorage.com/hwh-ahn/AHN6/01_LAZ/AHN6_{j}_C_{x0:06d}_{y0:06d}.COPC.LAZ')
            for e in es:
                f=dst/f"{e['id']}.npz"
                if f.exists(): continue
                x,y=e['xy']; p=r.query(bounds=Bounds(mins=np.array([x-R,y-R]),maxs=np.array([x+R,y+R]))); w=bgt(x,y); m=np.isin(np.asarray(p.classification),(1,2))
                np.savez_compressed(f,x=np.asarray(p.x)[m]-x,y=np.asarray(p.y)[m]-y,z=np.asarray(p.z)[m].astype('f4'),c=np.asarray(p.classification)[m],s=np.asarray(p.point_source_id)[m],i=np.asarray(p.intensity)[m],t=np.asarray(p.gps_time)[m][:1],ways=json.dumps(w))
            return len(es),''
        except Exception as ex:
            err=f'{x0} {y0} {j} {type(ex).__name__} {str(ex)[:60]}'
            if '403' in err: return 0,'noscan'
            time.sleep(3*(t+1))
    return 0,err
if __name__=='__main__':
    by=collections.defaultdict(list)
    for s in sys.argv[1:]:
        for e in json.load(open(s)): by[(int(e['xy'][0]//1000)*1000,int(e['xy'][1]//1000)*1000,e['jaar'])].append(e)
    t0=time.time(); n=0; bad=collections.Counter()
    with ProcessPoolExecutor(4) as ex:
        for k,(a,b) in enumerate(ex.map(tile,sorted(by.items()))):
            n+=a; bad[b]+=bool(b)
            if k%100==0: print(k,'of',len(by),'tiles',n,'kerbs',round(time.time()-t0),'s',flush=True)
    print('done',n,bad.most_common(8))
