import sys
from collections import defaultdict
for n in sys.argv[1:]:
    k=defaultdict(lambda:[0,0,0,0,[]])
    for l in open(f"load-{n}.tsv"):
        p=l.rstrip("\n").split("\t")
        if p[0]=="all": continue
        w=p[3].split(); a=k[p[0]]; a[0]+=1; g=b=0
        for i,x in enumerate(w):
            if x.endswith(".tar"): g=int(w[i+2])
            if x.endswith(".bounds"): b+=int(w[i+2])
        a[1]+=g; a[2]+=b; a[4].append(round(g/1e6,1))
    print(n)
    for x,a in sorted(k.items(),key=lambda y:-y[1][1]): print(f"  {x:18} {a[0]:4} graph {a[1]/1e6:7.1f} MB, each {a[1]/a[0]/1e6:6.1f}, bounds {a[2]/1e6:6.1f}   {sorted(a[4])[-6:]}")
