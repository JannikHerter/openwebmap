import sys
from collections import defaultdict
R={}
for n in sys.argv[1:]:
    k=defaultdict(list); H=[]
    for l in open(f"load-{n}.tsv"):
        p=l.rstrip("\n").split("\t")
        if p[0]=="all": continue
        k[p[0]].append(float(p[1])); H.append(p[2])
    R[n]=(k,H)
base=R[sys.argv[1]]
print("same answers:",{n:sum(a==b for a,b in zip(R[n][1],base[1])) for n in R},len(base[1]))
for x in base[0]:
    print(f"{x:18}{len(base[0][x]):4}"," | ".join(f"{n}: p50 {sorted(R[n][0][x])[len(R[n][0][x])//2]:.0f} p95 {sorted(R[n][0][x])[int(len(R[n][0][x])*.95)]:.0f} sum {sum(R[n][0][x])/1000:.1f}s" for n in R))
