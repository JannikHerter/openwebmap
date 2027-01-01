"""The same trips in two MOTIS servers: without (A) and with (B) the ways inside stations. trips2.py PORT_A PORT_B OUT.json"""
import json,random,sys,time,urllib.parse,urllib.request,collections,statistics as st
from concurrent.futures import ThreadPoolExecutor
A,B,out=sys.argv[1:4]
C={'Wien':(48.205,16.365),'Stockholm':(59.325,18.06),'Praha':(50.083,14.425),'Milano':(45.466,9.19),'Roma':(41.9,12.5),'Lisboa':(38.73,-9.145),'Bruxelles':(50.848,4.36),'Oslo':(59.917,10.75),'Lille':(50.632,3.065),'Lyon':(45.76,4.85),'Toulouse':(43.604,1.445),'Helsinki':(60.17,24.94),'Sofia':(42.697,23.32),'Hamburg':(53.553,9.995),'Berlin':(52.517,13.4),'Budapest':(47.5,19.05)}
import datetime as dt
day=dt.date.today()+dt.timedelta(days=(1-dt.date.today().weekday())%7+7)   # a Tuesday
def get(p,u):
    t=time.time()
    with urllib.request.urlopen(f'http://127.0.0.1:{p}{u}',timeout=60) as r: return json.load(r),time.time()-t
rnd=random.Random(3); Q=[]
for c,(la,lo) in C.items():
    s=[]
    for i in range(16):
        a,b=la-.06+.03*(i%4),lo-.09+.045*(i//4)
        s+=[x for x in get(A,f'/api/v1/map/stops?min={a:.4f},{b+.045:.4f}&max={a+.03:.4f},{b:.4f}')[0] if x.get('modes')]
    s.sort(key=lambda x:x['stopId']); print(c,len(s),'stops')
    for _ in range(60):
        x,y=rnd.sample(s,2); Q.append((c,x['stopId'],y['stopId'],f'{rnd.randint(6,21):02}:{rnd.randint(0,59):02}'))
def ask(p,q,foot='true'):
    u='/api/v6/plan?'+urllib.parse.urlencode({'fromPlace':q[1],'toPlace':q[2],'time':f'{day}T{q[3]}:00Z','useRoutedTransfers':foot,'numItineraries':5})
    j,t=get(p,u); r=[]
    for i in j['itineraries']:
        r.append(dict(start=i['startTime'],end=i['endTime'],tr=i['transfers'],legs=[(l['mode'],l['from']['name'],l['to']['name'],l['duration'],l['from'].get('stopId'),l['to'].get('stopId'),l.get('tripId'),l['from']['lat'],l['from']['lon'],l['to']['lat'],l['to']['lon']) for l in i['legs']]))
    return r,t
def both(q): return q,*[ask(p,q) for p in (A,B)],
with ThreadPoolExecutor(3) as ex: R=list(ex.map(both,Q))
json.dump([dict(q=q,a=a[0],b=b[0]) for q,a,b in R],open(out,'w'),ensure_ascii=False)
T=lambda s:dt.datetime.fromisoformat(s.replace('Z','+00:00')).timestamp()/60
print(f"time per question, ms: median {st.median(a[1] for _,a,_ in R)*1e3:.0f} / {st.median(b[1] for *_,b in R)*1e3:.0f}, mean {st.mean(a[1] for _,a,_ in R)*1e3:.0f} / {st.mean(b[1] for *_,b in R)*1e3:.0f}")
for c in C:
    l=[(a[0],b[0]) for q,a,b in R if q[0]==c]; f=[(min(T(i['end']) for i in a),min(T(i['end']) for i in b)) for a,b in l if a and b]
    d=[y-x for x,y in f]; later=sorted(x for x in d if x>0)
    print(f"{c}: {len(f)} trips, first arrival later in {len(later)} {later}, earlier in {sum(x<0 for x in d)}; only without {sum(bool(a) and not b for a,b in l)}, only with {sum(bool(b) and not a for a,b in l)}; lists that differ {sum(a!=b for a,b in l)}")
