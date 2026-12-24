import sys,math,collections,json
def ll(x,y): n=2**32; return x/n*360-180, math.degrees(math.atan(math.sinh(math.pi*(1-2*y/n))))
def m(a,b): return math.hypot((a[0]-b[0])*111320*math.cos(math.radians(49.7)),(a[1]-b[1])*110574)
ours={f[1].replace('L-',''):ll(int(f[2]),int(f[3])) for f in (l.rstrip('\n').split('\t') for l in open(sys.argv[1])) if f[0]=='lu'}
reg=collections.defaultdict(list)
for l in open(sys.argv[2]):
    f=l.rstrip('\n').split('\t'); reg[f[6].replace(' ','')].append((float(f[0]),float(f[1])))
mean={k:(sum(a for a,_ in v)/len(v),sum(b for _,b in v)/len(v)) for k,v in reg.items()}
dump={}
for l in sys.stdin:
    if '"osm_value":"postcode"' in l:
        c=json.loads(l)['content']; c=c[0] if isinstance(c,list) else c
        if c['country_code']=='lu': dump[c['name']['name']]=c['centroid']
for n,x in(('ours',ours),('dump',dump)):
    d=sorted(m(x[k],mean[k]) for k in x if k in mean); print(n,len(x),'in register',len(d),'missing',len(set(mean)-set(x)),'unknown',len(set(x)-set(mean)),'metres to the middle of the register: median %.0f, 90%% %.0f, 99%% %.0f'%(d[len(d)//2],d[int(len(d)*.9)],d[int(len(d)*.99)]))
