import struct,bisect
from collections import Counter,defaultdict
import os
T="files/valhalla_tiles.tar"; f=open(T,"rb"); f.seek(0); h=f.read(512); assert h[:9]==b"index.bin",h[:20]; n=int(h[124:135],8); idx=f.read(n)
tiles=sorted(struct.unpack_from("<QII",idx,i) for i in range(0,n,16)); starts=[t[0] for t in tiles]
hdr={}
def parts(i):
    if i in hdr: return hdr[i]
    f.seek(tiles[i][0]); b=f.read(272); hdr[i]=b; return b
for k in range(3):
    P=[int(x) for x in open(f"pages/g{k}")]
    print(k,"pages",len(P)," ".join(f"w{w}:{len(set(p//w for p in P))}x{len(P)/len(set(p//w for p in P))/w:.0%}" for w in (2,4,8,16,32,64,128)))
    lv=Counter(); pos=defaultdict(Counter); tl=set(); size=0
    for p in P:
        i=bisect.bisect_right(starts,p*4096+4095)-1; t=tiles[i]; l=t[1]&7; lv[l]+=1; tl.add(i); pos[l][min(9,max(0,(p*4096-t[0]))*10//t[2])]+=1
    print("  per level",dict(lv),"tiles",len(tl),"of",sum(tiles[i][2] for i in tl)>>20,"MB; tiles per level",Counter(tiles[i][1]&7 for i in tl)," place in the tile, tenths:",{l:[pos[l][i] for i in range(10)] for l in sorted(pos)})
