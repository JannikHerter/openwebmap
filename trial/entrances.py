"""Per feed: its entrances (location_type 2) by station. entrances.py OUT.json FEED.zip…"""
import csv,io,json,os,sys,zipfile,collections
from concurrent.futures import ProcessPoolExecutor
def one(p):
    try:
        z=zipfile.ZipFile(p); m=[i for i in z.infolist() if i.filename.split('/')[-1]=='stops.txt']
        if not m: return None
        e=collections.defaultdict(list); n=k0=par=0; nopar=0
        for r in csv.DictReader(io.TextIOWrapper(z.open(m[0]),'utf-8-sig',newline='')):
            k=(r.get('location_type') or '0').strip() or '0'; ps=(r.get('parent_station') or '').strip()
            if k=='0': k0+=1; par+=bool(ps)
            if k=='2':
                n+=1; nopar+=not ps
                try: e[ps].append([round(float(r['stop_lat']),6),round(float(r['stop_lon']),6),(r.get('wheelchair_boarding') or '')])
                except (ValueError,TypeError,KeyError): pass
        return {'feed':os.path.basename(p).split('.')[0],'stops':k0,'in a station':par,'entrances':n,'without station':nopar,'at':e}
    except Exception as x: return {'feed':os.path.basename(p),'error':repr(x)}
if __name__=='__main__':
    with ProcessPoolExecutor() as ex: o=[r for r in ex.map(one,sys.argv[2:]) if r]
    json.dump(o,open(sys.argv[1],'w'))
    print(len(o),'feeds',sum(r.get('entrances',0)>0 for r in o),'with entrances')
    for r in sorted(o,key=lambda r:-r.get('entrances',0)):
        if r.get('entrances') or 'error' in r: print({k:v for k,v in r.items() if k!='at'},'stations',len(r.get('at',())))
