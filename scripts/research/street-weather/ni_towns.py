import json, urllib.request
from pyproj import Transformer
T = Transformer.from_crs(4326, 25832, always_xy=True)
# town centres (town hall or market), chosen before looking at any result
TOWNS = {'Hannover': (9.7385, 52.3744), 'Göttingen': (9.9355, 51.5328), 'Osnabrück': (8.0420, 52.2776), 'Oldenburg': (8.2146, 53.1390), 'Braunschweig': (10.5236, 52.2640), 'Lüneburg': (10.4060, 53.2490)}
out = {}
for n, (lon, lat) in TOWNS.items():
    x, y = (int(v // 1000) for v in T.transform(lon, lat)); u = f'https://dop.stac.lgln.niedersachsen.de/collections/DOP/items?limit=50&bbox={lon-.0001},{lat-.0001},{lon+.0001},{lat+.0001}'
    it = json.load(urllib.request.urlopen(u, timeout=60))['features']; out[n] = [x, y, lat, lon, [[i['id'], i['properties'].get('datetime') or i['properties'].get('start_datetime'), {k: a['href'] for k, a in i['assets'].items()}] for i in it]]
    print(n, x, y, f'block {x//5}_{y//5}'); [print('   ', i['id'], i['properties'], list(i['assets'])) for i in it[-3:]]
json.dump(out, open('towns.json', 'w'))
