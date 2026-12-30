import json,sys,statistics as st
D=sys.argv[1]; G=json.load(open(D+"/work.json")); A=json.load(open(D+"/answers.json")); c=lambda k,n: st.median(G[k][n]["cpu"])
f=lambda p: 49.9<p["lat"]<59 and -5.4<p["lon"]<1.8 and not (p["lat"]<51.1 and p["lon"]>1.45)
ks=[k for k in G if not k.startswith("later") and "from" in (A.get(f"gb-x {k}") or {}) and not (f(A[f"gb-x {k}"]["from"]) or f(A[f"gb-x {k}"]["to"]))]
a,b="now-x","gb-0m60"; ks.sort(key=lambda k:c(k,a)-c(k,b)); big=ks[:12]
s=lambda k,n,x: G[k][n]["stats"].get(x,0)
num=[x for x in G[big[0]][a]["stats"] if isinstance(G[big[0]][a]["stats"][x],(int,float))]
print("dearest 12:",", ".join(f"{k} {c(k,a):.0f}->{c(k,b):.0f}" for k in big))
d=[c(k,b)-c(k,a) for k in ks]; print("sum of extra",round(sum(d)),"ms over",len(ks),"; top 12:",round(sum(d[:12])),"; top 30:",round(sum(d[:30])),"; cheaper questions:",sum(x<0 for x in d),"dearer by >50 ms:",sum(x>50 for x in d))
for x in num:
    u,v=sum(s(k,a,x) for k in big),sum(s(k,b,x) for k in big); w,z=sum(s(k,a,x) for k in ks),sum(s(k,b,x) for k in ks)
    if u: print(f"  {x:42} top12 {u:14.0f} -> {v/u:6.3f}   all {z/w if w else 0:6.3f}")
import collections
over=collections.Counter((k.split('-')[0]) for k in ks if c(k,b)-c(k,a)>50); print(over)
