"""All turns of both runners together. all.py <folder with serve-threads-0/1> [<variant>, new [<set>]]"""
import json,re,sys,glob,os,math,random
NEW=sys.argv[2] if len(sys.argv)>2 else 'new'; SET=sys.argv[3] if len(sys.argv)>3 else "threads"
G=[("typing","typing"),("trips all","plan "),("trips city","plan in"),("trips 30-300","plan 30"),("trips 300-900","plan 300"),("departures","dep"),
("car<30 now","car < 30 km$"),("car<30 no time*","car < 30 km, no"),("car 30-150 now","car 30-150 km$"),("car 150-500 now","car 150-500 km$"),("car<500 now","car .*0 km$(?<!1000 km)"),("car<500 no time*",".*no time"),
("car 500-1000*","car 500-1000"),("car>1000","car over"),("always*","always"),("bike","bike"),("walk","walk"),("lanes/limits","(lanes|speed)"),("match","traffic"),("tile","map")]
def at(m,p):
    m=sorted(m); return m[max(1,math.ceil(len(m)*p/100))-1] if m else float('nan')
T={'main':[],NEW:[]}
for r in (0,1):
    fs={int(os.path.basename(f).split('-')[0]):f for f in glob.glob(f"{sys.argv[1]}/serve-threads-{r}/[0-9]-*")}
    for v in T:
        for n in sorted(fs):
            if fs[n].endswith('-'+v): T[v].append((r,n,[json.loads(x) for x in open(f"{fs[n]}/{SET}.raw") if x.strip()]))
phases=list(dict.fromkeys(a['phase'] for a in T['main'][0][2]))
rnd=random.Random(1)
for ph in phases:
    print('\n##',ph); print(f"{'':17}{'n':>6} {'p50 main new':>14} {'p95 main new':>14} {'ratio':>5} {'90% range':>12} {'p99 main new':>14}  each  p95 per pair (new/main)")
    for t,p in G:
        A,B=([[a for a in x[2] if a['phase']==ph and re.match(p,a['kind'])] for x in T[v]] for v in T)
        a=[x['ms'] for y in A for x in y]; b=[x['ms'] for y in B for x in y]
        if len(a)<10: continue
        pairs=[]
        for x,y in zip(A,B):
            y={(q['name'],q['at']):q['ms'] for q in y}
            pairs.append([(q['ms'],y[(q['name'],q['at'])]) for q in x if (q['name'],q['at']) in y])
        each=[n/o for z in pairs for o,n in z if o>0]
        bs=[]
        if t!='always*':
          for _ in range(400):  # requests drawn again, each with its answers in all turns
            keys=list(range(min(map(len,pairs)))); pick=rnd.choices(keys,k=len(keys))
            bs.append(at([z[k][1] for z in pairs for k in pick],95)/at([z[k][0] for z in pairs for k in pick],95))
        rng=f"{at(bs,5):.2f}-{at(bs,95):.2f}" if bs else ''
        pp=' '.join(f"{at([q['ms'] for q in y],95)/at([q['ms'] for q in x],95):.2f}" for x,y in zip(A,B))
        print(f"{t:17}{len(a):>6} {at(a,50):>6.0f} {at(b,50):>6.0f}  {at(a,95):>6.0f} {at(b,95):>6.0f}  {at(b,95)/at(a,95):>5.2f} {rng:>12} {at(a,99):>6.0f} {at(b,99):>6.0f}  {at(each,50) if each else 0:.2f}  {pp}")
