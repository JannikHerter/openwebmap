"""osm_cut.py <pbf> <w,s,e,n> <out.json>: streets and building outlines of a box, WGS84"""
import sys, json, osmium
w, s, e, n = map(float, sys.argv[2].split(','))
no = {'motorway', 'motorway_link', 'trunk', 'trunk_link', 'construction', 'proposed', 'corridor', 'platform', 'elevator', 'razed', 'abandoned'}
streets, houses = [], []
for o in osmium.FileProcessor(sys.argv[1], osmium.osm.NODE | osmium.osm.WAY).with_locations('flex_mem').with_filter(osmium.filter.EntityFilter(osmium.osm.WAY)).with_filter(osmium.filter.KeyFilter('highway', 'building')):
    f = o.nodes[0].location
    if not f.valid() or not (w-.01 < f.lon < e+.01 and s-.01 < f.lat < n+.01): continue
    g = [(round(k.lon, 7), round(k.lat, 7)) for k in o.nodes if k.location.valid()]
    t = o.tags
    if 'building' in t: houses.append(g)
    elif t['highway'] not in no and len(g) > 1:
        streets.append({'id': o.id, 'k': t['highway'], 'n': t.get('name'), 'tunnel': t.get('tunnel', 'no') != 'no' or t.get('covered', 'no') != 'no', 'bridge': t.get('bridge', 'no') != 'no', 'surface': t.get('surface'), 'g': g})
json.dump({'streets': streets, 'houses': houses}, open(sys.argv[3], 'w')); print(len(streets), 'streets', len(houses), 'houses')
