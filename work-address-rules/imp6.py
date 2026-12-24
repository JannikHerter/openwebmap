import collections
o=collections.defaultdict(dict)
for l in open('out/imp.tags'):
    k,i,v=l.rstrip('\n').split('\t')[:3]; o[i][k]=v
by=collections.defaultdict(list)
for i,t in o.items():
    if 'wikidata' in t: by[t['wikidata']].append((i,t))
c=collections.Counter()
for q,x in by.items():
    kinds={next((k+'='+t[k] for k in('shop','office','amenity','tourism','historic','railway','highway','place','leisure','natural','waterway') if k in t),'-') for i,t in x}
    if len(x)>3:
        for k in kinds: c[k.split('=')[0]+('='+k.split('=')[1] if k.startswith('amenity') else '')]+=len(x)
print(c.most_common(25))
sh=[t for t in o.values() if 'shop' in t and 'wikidata' in t]; print('shops with wikidata',len(sh), 'unique', sum(len(by[t['wikidata']])==1 for t in sh))
