import sys
from collections import Counter
for k in range(3):
    L=open(f"pages/p{k}").read().split("\n"); at=list(map(int,L[0].split()))+[10**12]; P=[int(x) for x in L[1:] if x]
    for t,name in enumerate(["nodes","first","arcs","turns"]):
        Q=[p for p in P if at[t]<=p<at[t+1]]; size=min(at[t+1],238410)-at[t]
        print(k,name,"of",size,"touched",len(Q)," ".join(f"w{w}:{len(set(p//w for p in Q))}x{len(Q)/len(set(p//w for p in Q))/w:.0%}" for w in (2,4,8,16,32,64,128)))
        if name=="arcs": print("   by tenth of the table:",[Counter((p-at[t])*10//size for p in Q)[i] for i in range(10)])
