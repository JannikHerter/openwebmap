import json,sys
A=json.load(open(sys.argv[1])); names=list(dict.fromkeys(k.split(" ")[0] for k in A)); keys=[k.split(" ")[1] for k in A if k.startswith(names[0]+" ")]
f=lambda p: 49.9<p["lat"]<59 and -5.4<p["lon"]<1.8 and not (p["lat"]<51.1 and p["lon"]>1.45)
def gb(k):
    a=next(A[f"{n} {k}"][3] for n in names if n.startswith("gb")); return isinstance(a,dict) and "from" in a and (f(a["from"]) or f(a["to"]))
q=lambda x,p: sorted(x)[min(len(x)-1,int(p*len(x)))]
trips=lambda n,k: [(i["startTime"],i["endTime"],i["transfers"]) for i in A[f"{n} {k}"][3].get("itineraries",[])]
for t,w in (("end in Britain",True),("no end in Britain",False)):
    ks=[k for k in keys if gb(k)==w]; b=sum(A[f"{names[0]} {k}"][1] for k in ks); print(f"{t}: {len(ks)} questions")
    for n in names:
        T=[A[f"{n} {k}"][0]*1000 for k in ks]; c=sum(A[f"{n} {k}"][1] for k in ks); print(f"  {n:8} time p50 {q(T,.5):5.0f} p90 {q(T,.9):5.0f} p95 {q(T,.95):5.0f} mean {sum(T)/len(T):5.0f} | CPU {c/b:.3f} of {names[0]} | other trips than {names[0]}: {sum(trips(n,k)!=trips(names[0],k) for k in ks)}")
