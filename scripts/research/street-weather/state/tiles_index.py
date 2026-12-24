"""Which file holds which square kilometre: tiles_index.py <nw|ni> <out.json>
Out: {"credit": ..., "files": {"<km east>_<km north>": [surface url, ground url]}} for the kilometres that have both.
Read the licence before adding a state."""
import json, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor

NW = 'https://www.opengeodata.nrw.de/produkte/geobasis/hm'  # doesn't answer GitHub's runners (2026-12-24)


def get(url):
    for tries in range(6):
        try:
            with urllib.request.urlopen(url, timeout=60) as r: return json.load(r)
        except OSError as e:
            if tries == 5: raise
            print(url, e, flush=True)
            time.sleep(5 * 2 ** tries)


def nw(kind):
    base = f'{NW}/{kind}_tiff/{kind}_tiff'
    for f in get(f'{base}/index.json')['datasets'][0]['files']:
        yield f['name'], f"{base}/{f['name']}"


def ni(kind):
    url = f'https://{kind[:3]}.stac.lgln.niedersachsen.de/collections/{kind}/items?limit=1000'
    while url:
        page = get(url)
        for item in page['features']: yield item['id'], item['assets'][f'{kind}-tif']['href']
        url = next((l['href'] for l in page['links'] if l['rel'] == 'next'), None)


STATES = {
    'nw': (nw, 'Geobasis NRW (dl-de/zero-2-0)'),
    'ni': (ni, '© GeoBasis-DE/LGLN 2026, changed (CC BY 4.0)'),
}


def newest(files):
    """A kilometre flown twice is there twice: dom1_32_<km>_<km>_1_<state>_<year>."""
    best = {}
    for name, url in files:
        _, _, x, y, _, _, year, *_ = name.split('.')[0].split('_')
        if (x, y) not in best or best[x, y][0] < year: best[x, y] = year, url
    return best


if __name__ == '__main__':
    read, credit = STATES[sys.argv[1]]
    with ThreadPoolExecutor(2) as pool: dom, dgm = pool.map(lambda kind: newest(read(kind)), ('dom1', 'dgm1'))
    files = {f'{x}_{y}': [dom[x, y][1], dgm[x, y][1]] for x, y in sorted(dom.keys() & dgm.keys())}
    same = sum(dom[k][0] == dgm[k][0] for k in dom.keys() & dgm.keys())
    print(f'{len(dom)} km2 with a surface, {len(dgm)} with ground, {len(files)} with both, {same} of them from the same year')
    json.dump({'credit': credit, 'files': files}, open(sys.argv[2], 'w'))
