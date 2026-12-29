"""Where the heights of a German state are, and how to read any of them as one clean square kilometre at 1 m.
sources.py <out.json.gz> <state> [<state> ...]      the index of these states (all of one map zone, see ZONE)
sources.py <out.json.gz> <index.json.gz> [...]       such indexes of single states as one

Out: {"zone": 32, "credits": {"by": ...}, "tiles": [[state, layer, url, offset, bytes, member], ...], "files": {"<km east>_<km north>":
[[surface tile, ground tile], ...]}}. A tile is a file or, with an offset, the part of a zip on the server that holds one member; it can hold 4 km2.
A kilometre on a border has the files of both states: the later ones fill what the first leaves out.

Licences read 2026-12-28 (de/*/RESULT.md in the notes): nobody is in here whose terms weren't. Method and months of flight decide whether trees are
in a surface: laser points find them without leaves too, a surface matched from photos only with leaves."""
import http.client, gzip, html, io, json, re, socket, sqlite3, ssl, sys, tempfile, threading, time, urllib.parse, zipfile, zlib
from concurrent.futures import ThreadPoolExecutor

ZONE = {s: 32 for s in ('ni', 'sh', 'hh', 'nw', 'he', 'rp', 'sl', 'bw', 'by', 'th', 'st')} | {s: 33 for s in ('be', 'bb', 'sn', 'mv')}
CREDIT = {
    'ni': '© GeoBasis-DE/LGLN 2026, changed (CC BY 4.0)', 'nw': 'Geobasis NRW (dl-de/zero-2-0)', 'be': 'Geoportal Berlin (dl-de/zero-2-0)',
    'sh': '© GeoBasis-DE/LVermGeo SH, changed (CC BY 4.0)', 'mv': '© GeoBasis-DE/M-V 2026, changed (CC BY 4.0)',
    'hh': 'Freie und Hansestadt Hamburg, Landesbetrieb Geoinformation und Vermessung (LGV), changed (dl-de/by-2-0)',
    'bb': '© GeoBasis-DE/LGB, changed (dl-de/by-2-0)', 'st': '© GeoBasis-DE / LVermGeo ST, changed (dl-de/by-2-0)', 'sn': 'GeoSN, changed (dl-de/by-2-0)',
    'th': '© GDI-Th, changed (dl-de/by-2-0)', 'he': 'HVBG, changed', 'rp': '© GeoBasis-DE / LVermGeoRP 2026, changed (dl-de/by-2-0)',
    'sl': '© GeoBasis DE/LVGL-SL 2026, changed (dl-de/by-2-0)', 'bw': 'LGL, www.lgl-bw.de, changed (dl-de/by-2-0)',
    'hb': 'Landesamt GeoInformation Bremen 2015/2017, changed (CC BY 4.0)', 'by': 'Bayerische Vermessungsverwaltung – www.geodaten.bayern.de, changed (CC BY 4.0)',
}
# km2 of land: a listing that finds less is wrong (Hesse's was, twice)
AREA = {'bb': 29654, 'be': 891, 'bw': 35748, 'by': 70542, 'he': 21116, 'hh': 755, 'mv': 23295, 'ni': 47710, 'nw': 34112, 'rp': 19858, 'sh': 15804, 'sl': 2572, 'sn': 18450,
        'st': 20459, 'th': 16202}
HEAD = {'User-Agent': 'height-tiles/1.0', 'X-Requested-With': 'XMLHttpRequest'}  # (Saxony's public share only answers with the second one)

# Schleswig-Holstein's server has an IPv6 address where nobody answers: 90 s of waiting per file. GitHub's runners have no IPv6.
_look = socket.getaddrinfo
socket.getaddrinfo = lambda host, port, family=0, *a, **k: _look(host, port, socket.AF_INET, *a, **k)


_open = threading.local()


def ask(url, method='GET', body=None, **head):
    """(status, headers, content). One connection per thread and server, kept for the next request: Hesse's refuses new ones after some hundred."""
    kept = _open.__dict__.setdefault('kept', {})
    for _ in range(6):
        u = urllib.parse.urlsplit(url)
        new = u.netloc not in kept
        if new: kept[u.netloc] = {'https': http.client.HTTPSConnection, 'http': http.client.HTTPConnection}[u.scheme](u.netloc, timeout=90)
        c = kept[u.netloc]
        try:
            c.request(method, (u.path or '/') + (f'?{u.query}' if u.query else ''), body, HEAD | head)
            r = c.getresponse()
            data = r.read()
        except (OSError, http.client.HTTPException) as e:
            c.close()
            del kept[u.netloc]
            # the server may have closed a connection that waited: that is no failure
            if not new and isinstance(e, (ConnectionError, http.client.RemoteDisconnected, http.client.CannotSendRequest, ssl.SSLError)): continue
            raise
        if r.status not in (301, 302, 303, 307, 308): return r.status, r.headers, data
        url = urllib.parse.urljoin(url, r.headers['Location'])
    raise OSError(f'{url}: sent on and on')


def get(url, start=None, size=None, tries=6):
    """A file, or a part of it. Some servers end early and call it a success: a known length is checked, and an unknown one by the reader."""
    return _get(url, start, size, tries)[2]


def _get(url, start=None, size=None, tries=6):
    for t in range(tries):
        try:
            status, head, data = ask(url, **({'Range': f'bytes={start}-{start + size - 1}'} if start is not None else {}))
            if status not in (200, 206): raise OSError(f'HTTP {status}')
            if start is not None and (status != 206 or len(data) != size): raise OSError('not that part of the file')
            return status, head, data
        except (OSError, http.client.HTTPException) as e:
            if t == tries - 1 or re.search(r'HTTP 4(03|04|10)', str(e)): raise OSError(f'{url}: {e!r}') from e
            time.sleep(5 * 2 ** t)  # 2.5 minutes in all


class Remote(io.RawIOBase):
    """A file on a server that answers range requests, so that zipfile reads only a zip's directory."""

    def __init__(self, url):
        # (not HEAD: Hesse's server doesn't allow it; and to Saarland's the first byte alone, 0-0, means the whole gigabyte)
        self.url, self.size, self.at = url, int(_get(url, 0, 100)[1]['Content-Range'].split('/')[1]), 0

    def seekable(self): return True
    def readable(self): return True
    def tell(self): return self.at

    def seek(self, o, w=0):
        self.at = (0, self.at, self.size)[w] + o
        return self.at

    def readinto(self, b):
        n = min(len(b), self.size - self.at)
        if n <= 0: return 0
        b[:n] = get(self.url, self.at, n)
        self.at += n
        return n


def members(url):
    """The zip's files as (name, offset, bytes): 400 bytes more than the packed data, for the header in front of it, whose length only it knows."""
    r = Remote(url)
    for i in zipfile.ZipFile(io.BufferedReader(r, 1 << 20)).infolist():
        if not i.is_dir(): yield i.filename, i.header_offset, min(i.compress_size + 400, r.size - i.header_offset)


def text(url): return get(url).decode('utf-8', 'replace')


# Every state: yields (layer 0 surface / 1 ground, km east, km north, size in km, date or year, url, offset, bytes, member)
def whole(layer, x, y, km, when, url, member=''): return layer, int(x), int(y), km, str(when), url, None, 0, member


def ni():
    for layer, kind in enumerate(('dom1', 'dgm1')):
        url = f'https://{kind[:3]}.stac.lgln.niedersachsen.de/collections/{kind}/items?limit=1000'
        while url:
            page = json.loads(get(url))
            for i in page['features']:
                _, _, x, y, _, _, year, *_ = i['id'].split('.')[0].split('_')
                yield whole(layer, x, y, 1, year, i['assets'][f'{kind}-tif']['href'])
            url = next((l['href'] for l in page['links'] if l['rel'] == 'next'), None)


def nw():  # doesn't answer GitHub's runners (2026-12-24)
    for layer, kind in enumerate(('dom1', 'dgm1')):
        base = f'https://www.opengeodata.nrw.de/produkte/geobasis/hm/{kind}_tiff/{kind}_tiff'
        for f in json.loads(get(f'{base}/index.json'))['datasets'][0]['files']:
            _, _, x, y, _, _, year, *_ = f['name'].split('.')[0].split('_')
            yield whole(layer, x, y, 1, year, f"{base}/{f['name']}")


def rp():
    for layer, kind in enumerate(('dom1', 'dgm1')):
        for x, y, year in set(re.findall(rf'<file name="{kind}_32_(\d+)_(\d+)_1_rp_(\d+)\.tif"', text(f'https://geobasis-rlp.de/data/{kind}/current/meta4/{kind}_tif_07.meta4'))):
            yield whole(layer, x, y, 1, year, f'https://geobasis-rlp.de/data/{kind}/current/tif/{kind}_32_{x}_{y}_1_rp_{year}.tif')


def by():
    root = 'https://geodaten.bayern.de/odd/a'
    for x, y in set(re.findall(r'<file name="(\d+)_(\d+)\.tif"', text(f'{root}/dgm/dgm1/meta/metalink/09.meta4'))):
        yield whole(1, x, y, 1, 0, f'https://download1.bayernwolke.de/a/dgm/dgm1/{x}_{y}.tif')
    lists = sorted(set(re.findall(r'https?://[^\s"<>\]]+/metalink/\d+\.meta4', text(f'{root}/dom20/meta/DOM/kml/kreis.kml'))))
    with ThreadPoolExecutor(4) as pool:
        for t in pool.map(text, lists):
            for x, y in re.findall(r'<file name="32(\d+)_(\d+)_20_DOM\.tif"', t): yield whole(0, x, y, 1, 0, f'https://download1.bayernwolke.de/a/dom20/DOM/32{x}_{y}_20_DOM.tif')


def bw():
    """The laser's surface. (The other one, nDOM1 from photos of August, is newer: see BW_PHOTOS in the notes.)"""
    cells = set()
    for x in (66, 67):
        for y in (43, 44):
            t = get(f'https://opengeodata.lgl-bw.de/tiles/vts/2x2Gitter/7/{x}/{y}.pbf')
            t = gzip.decompress(t) if t[:2] == b'\x1f\x8b' else t
            cells |= set(re.findall(rb'dom1_32_(\d+)_(\d+)_2_bw\.zip', t))
    for x, y in cells:
        x, y = int(x), int(y)
        for layer, path in enumerate(('dom1/dom1', 'dgm/dgm1')): yield whole(layer, x, y, 2, 0, f'https://opengeodata.lgl-bw.de/data/{path}_32_{x}_{y}_2_bw.zip', r'_32_{x}_{y}_1_bw')


def in_zips(layer, urls, pattern, km):
    with ThreadPoolExecutor(3) as pool:
        for url, m in zip(urls, pool.map(lambda u: list(members(u)), urls)):
            for name, at, size in m:
                if f := re.search(pattern, name): yield layer, int(f[1]), int(f[2]), km, f[3] if len(f.groups()) > 2 else '0', url, at, size, name


def he():
    shop = 'https://gds.hessen.de/INTERSHOP/rest/WFS/HLBG-Geodaten-Site/-/downloadcenter'
    for layer, (kind, folder) in enumerate((('DOM1', 'Digitales Oberflächenmodell (DOM1)'), ('DGM1', 'Digitales Geländemodell (DGM1)'))):
        top = json.loads(get(f'{shop}?path={urllib.parse.quote_plus("3D-Daten/" + folder)}&navigation=all'))
        found = set()

        def district(uri):
            page, out = 1, set()  # (page 0 is the first one too)
            url = urllib.parse.urljoin(shop, urllib.parse.quote(html.unescape(uri), safe=':/?&=%+-_.~()'))
            while True:
                r = json.loads(get(f'{url}{"&" if "?" in url else "?"}page={page}'))['searchresult']
                out |= {d['downloadLink']['uri'] for d in r['downloads']}
                page += 1
                if not r['downloads'] or len(out) >= r['paging']['total']: return out

        with ThreadPoolExecutor(3) as pool:
            for l in pool.map(district, [n['uri'] for n in top['navigation'] if n['level'] == 3]): found |= {u for u in l if u.lower().endswith('.zip')}
        urls = sorted('https://gds.hessen.de' + urllib.parse.quote(u, safe='/()') for u in found)
        print('he', kind, len(urls), 'zips', flush=True)
        yield from in_zips(layer, urls, rf'(?i){kind}_32_(\d+)_(\d+)_1_he\.tif$', 1)


def dav(share, folder=''):
    t = b''
    status, _, t = ask(f'{share}/{folder}', 'PROPFIND', Depth='1')
    if status != 207: raise OSError(f'{share}: HTTP {status}')
    t = t.decode()
    return [urllib.parse.unquote(h.rsplit('/', 1)[1]) for h in re.findall(r'<d:href>([^<]+)</d:href>', t) if not h.endswith('/')]


def sl():
    page = text('https://www.shop.lvgl.saarland.de/cloud/freiegeobasisdaten')
    token = m[1] if (m := re.search(r'/s/([A-Za-z0-9]{10,})', page)) else 'NK8ndP55qAqGEZD'
    share = f'https://www.shop.lvgl.saarland.de/cloud/public.php/dav/files/{token}'
    for layer, kind in enumerate(('DOM1', 'DGM1')):
        folder = f'OD_{kind}_2025_tif_LK'
        yield from in_zips(layer, [f'{share}/{folder}/{n}' for n in dav(share, folder) if n.endswith('.zip')], rf'(?i){kind}_32_(\d+)_(\d+)_1_SL_(\d+)\.tif$', 1)


def sn():
    for layer, (kind, token) in enumerate((('dom1', 'S6wwnFwX7882sZm'), ('dgm1', 'JCcXyifaNdLDnxZ'))):
        share = f'https://geocloud.landesvermessung.sachsen.de/public.php/dav/files/{token}'
        for n in dav(share):
            if m := re.match(rf'{kind}_33(\d+)_(\d+)_2_sn_tiff\.zip$', n): yield whole(layer, m[1], m[2], 2, 0, f'{share}/{n}', r'\.tif$')


def st():
    root = 'https://www.geodatenportal.sachsen-anhalt.de/gfds_webshare/download/LVermGeo/Geodatenportal/Online-Bereitstellung-LVermGeo'
    days = text('https://geodatenportal.sachsen-anhalt.de/ows_lvermgeo_wfs_st_geobasis?service=WFS&version=2.0.0&request=GetFeature&typeNames=atkis_geobasis_bestand:bdom_aktualitaet_zyklus')
    # photos of days without leaves: half of the trees are missing, so there is no surface (the notes, "Rule for photo surfaces")
    bare = {f for f, day in re.findall(r'Dateiname>(dom1_\w+)</.*?Aktualitae>([\d-]+)<', days) if day in ('2025-04-03', '2025-04-16')}
    if len(bare) < 400: sys.exit(f'Saxony-Anhalt: {len(bare)} tiles without leaves, 435 expected')
    for layer, kind in enumerate(('DOM', 'DGM')):
        for t in in_zips(layer, [f'{root}/{kind}/{kind}1_{i}.zip' for i in (1, 2, 3, 4)], rf'{kind.lower()}1_32_(\d+)_(\d+)_2_st_(\d+)\.tif$', 2):
            if t[-1].rsplit('/', 1)[-1][:-4] not in bare: yield t


def hh():
    """The surface of 2022: the newer one is matched from photos without leaves and has no trees (hh_crowns.py)."""
    root = 'https://archiv.transparenz.hamburg.de/hmbtgarchive/HMDK'
    yield from in_zips(0, [f'{root}/dom1_hh_2022-11-21_183540_snap_1.zip'], r'dom1_32_(\d+)_(\d+)_1_hh_(\d+)\.tif$', 1)
    yield from in_zips(1, [f'{root}/dgm1_2x2km_xyz_hh_2021_04_01_107300_snap_1.ASCII'], r'dgm1_32_(\d+)_(\d+)_1_hh\w*\.xyz$', 1)


def sh():
    root = 'https://geodaten.schleswig-holstein.de/gaialight-sh/_apps/dladownload/single.php?id=4&file='
    for layer, f in enumerate(('bDOM_SH_Massendownload.geojson', 'DGM1_SH__Massendownload.geojson')):
        for t in json.loads(get(root + f))['features']:
            p = t['properties']
            if m := re.search(r'_32_(\d+)_(\d+)_1_sh', p['link_data']): yield whole(layer, m[1], m[2], 1, p.get('datum'), p['link_data'])


def bb():
    """The list of the state's own surface-minus-ground, with the days of the photos. (The folders' own pages need minutes for 31,000 files, or never come.)"""
    with tempfile.NamedTemporaryFile(suffix='.gpkg') as f:
        f.write(get('https://data.geobasis-bb.de/geobasis/daten/ndom/NDOM_meta-gds.gpkg'))
        f.flush()
        rows = sqlite3.connect(f.name).execute('select "Kachel", "DOM=BF-Datum" from "NDOM_meta-gds"').fetchall()
    for name, day in rows:
        x, y = re.search(r'33(\d{3})\D?(\d{4})', name).groups()
        for layer, kind in enumerate(('bdom', 'dgm')):
            yield whole(layer, x, y, 1, day, f'https://data.geobasis-bb.de/geobasis/daten/{kind}/tif/{kind}_33{x}-{y}.zip', r'\.tif$')


def be():
    for layer, kind in enumerate(('dom', 'dgm1')):
        base = f'https://gdi.berlin.de/data/{kind}/atom/'
        for u, x, y in set(re.findall(r'href="([^"]*?_(\d+)_(\d+)\.zip)"', text(f'{base}0.atom'))): yield whole(layer, x, y, 2, 0, urllib.parse.urljoin(base, u), r'\.(xyz|txt)$')


def mv():
    for layer, (kind, id_) in enumerate((('dom', 'us214578-a1n5-4v12-v31c-5tg2az3a2164'), ('dgm', 'ca268792-s2q1-4a39-b34c-9ec5bf9a4469'))):
        t = html.unescape(text(f'https://www.geodaten-mv.de/dienste/{kind}_atom?type=dataset&id={id_}'))
        for u, x, y in set(re.findall(rf'href="([^"]+file={kind}1_33_(\d+)_(\d+)_2_gtiff\.tif)"', t)): yield whole(layer, x, y, 2, 0, u)


def th():
    """Not seen working yet: its server had an outage on 2026-12-28."""
    for layer, kind in enumerate(('dom', 'dgm')):
        feed = f'https://geoportal.geoportal-th.de/dienste/atom_th_hoehendaten_{kind}'
        for d in sorted(set(re.findall(r'href="([^"]*type=dataset[^"]*)"', html.unescape(text(feed))))):
            for u, x, y, when in set(re.findall(rf'href="([^"]*/{kind}1_(?:32_)?(\d+)_(\d+)_1_th_([\d-]+)\.zip)"', html.unescape(text(d)))): yield whole(layer, x, y, 1, when, u, r'\.(tif|xyz)$')


# --- Reading ------------------------------------------------------------------------------------


def packed(data):
    """The one file in a part of a zip that starts with its header."""
    n = 30 + int.from_bytes(data[26:28], 'little') + int.from_bytes(data[28:30], 'little')
    if data[:4] != b'PK\3\4': raise OSError('not a zip any more')
    if not int.from_bytes(data[8:10], 'little'): return data[n:n + int.from_bytes(data[18:22], 'little')]
    d = zlib.decompressobj(-15)
    out = d.decompress(data[n:])
    if not d.eof: raise OSError('cut off')
    return out


def member(data, want):
    with zipfile.ZipFile(io.BytesIO(data)) as z: return z.read(next(i for i in z.namelist() if re.search(want, i) and i.lower().endswith(('.tif', '.xyz', '.txt'))))


def address(tile, x, y):
    """Where to ask today. Hesse's addresses have the day in them, and after some days nobody answers. Bavaria's lists name two servers for each file."""
    url = re.sub(r'/downloadcenter/\d{8}/', time.strftime('/downloadcenter/%Y%m%d/'), tile[2])
    return url.replace('//download1.bayernwolke', '//download2.bayernwolke') if (x + y) % 2 else url


def cells(tile, x, y, km):
    """The tile's square kilometres: {(km east, km north): 1000 x 1000 heights in metres from north to south, nan where there are none}."""
    import numpy as np
    from rasterio.io import MemoryFile
    state, layer, url, at, size, want = tile
    url = address(tile, x, y)
    data = get(url) if at is None else get(url, at, size)

    def grid(raw, x, y, km):
        n = km * 1000
        if raw[:2] in (b'II', b'MM'):
            with MemoryFile(raw) as f, f.open() as t:
                a, no, res, west, north = t.read(1).astype(np.float32), t.nodata, t.res[0], t.bounds.left % 1e6, t.bounds.top
            if no is not None: a[a == np.float32(no)] = np.nan
            a[~(np.abs(a) < 5000)] = np.nan
            k = round(1 / res)
            if a.shape != (n * k, n * k):  # cut off at the state's border, where nothing is known
                c, r = round((west - x * 1000) * k), round(((y + km) * 1000 - north) * k)
                if min(c, r) < 0 or max(r + a.shape[0], c + a.shape[1]) > n * k + 1: raise ValueError(f'{url}: {a.shape} from {west}, {north}')
                full, a = np.full((n * k, n * k), np.nan, np.float32), a[:n * k - r, :n * k - c]  # (some have one row and column more)
                full[r:r + a.shape[0], c:c + a.shape[1]] = a
                a = full
            # 20 cm: the highest of 25, as a laser's surface is made of the highest points
            return a if k == 1 else np.fmax.reduce(np.fmax.reduce(a.reshape(n, k, n, k), 3), 1)
        if b';' in raw[:200] or b',' in raw[:200]: raise ValueError(f'{url}: another kind of text')
        # (not split(): 12 million small strings for one tile of Berlin need a gigabyte)
        p = np.fromstring(raw, np.float64, sep=' ').reshape(-1, 3)
        c, r = np.floor(p[:, 0] % 1e6 - x * 1000 + 1e-6).astype(int), n - 1 - np.floor(p[:, 1] - y * 1000 + 1e-6).astype(int)
        ok = (c >= 0) & (c < n) & (r >= 0) & (r < n) & (np.abs(p[:, 2]) < 5000)
        a = np.full((n, n), np.nan, np.float32)
        a[r[ok], c[ok]] = p[ok, 2]
        return a

    out = {}
    if km > 1 and '{x}' in want:  # a zip with a file per kilometre
        for i in range(km):
            for j in range(km):
                try: out[x + i, y + j] = grid(member(data, want.replace('{x}', str(x + i)).replace('{y}', str(y + j))), x + i, y + j, 1)
                except StopIteration: pass  # (some zips on the border hold only the texts about the files)
        return out
    a = grid(packed(data) if at is not None else member(data, want) if want else data, x, y, km)
    for i in range(km):
        for j in range(km):
            r = (km - 1 - j) * 1000
            out[x + i, y + j] = a[r:r + 1000, i * 1000:i * 1000 + 1000]
    return out


def index(states):
    zones = {ZONE[s] for s in states}
    if len(zones) != 1: sys.exit('one map zone at a time')
    tiles, files = [], {}
    for s in states:
        t0, best = time.time(), ({}, {})
        for layer, x, y, km, when, url, at, size, want in globals()[s]():
            # flown twice, there twice: the newest
            if (x, y) not in best[layer] or best[layer][x, y][0] < when: best[layer][x, y] = when, km, url, at, size, want
        of = [{}, {}]
        for layer in (0, 1):
            for (x, y), (_, km, url, at, size, want) in sorted(best[layer].items()):
                tiles.append([s, layer, url, at, size, want, x, y, km])
                for i in range(km):
                    for j in range(km): of[layer][x + i, y + j] = len(tiles) - 1
        both = of[0].keys() & of[1].keys()
        for k in sorted(both): files.setdefault(f'{k[0]}_{k[1]}', []).append([of[0][k], of[1][k]])
        print(f'{s}: {len(of[0])} km2 with a surface, {len(of[1])} with ground, {len(both)} with both, {time.time() - t0:.0f} s', flush=True)
        if len(both) < (.88 if s == 'st' else .95) * AREA[s]: sys.exit(f'{s}: {AREA[s]} km2 expected')
    return {'zone': zones.pop(), 'credits': {s: CREDIT[s] for s in states}, 'tiles': tiles, 'files': files}


def merge(paths):
    """Indexes of single states as one."""
    out = {'zone': None, 'credits': {}, 'tiles': [], 'files': {}}
    for p in paths:
        with gzip.open(p, 'rt') as f: d = json.load(f)
        if out['zone'] not in (None, d['zone']): sys.exit('one map zone at a time')
        n = len(out['tiles'])
        out['zone'] = d['zone']
        out['credits'] |= d['credits']
        out['tiles'] += d['tiles']
        for k, pairs in d['files'].items(): out['files'].setdefault(k, []).extend([a + n, b + n] for a, b in pairs)
    return out


if __name__ == '__main__':
    d = merge(sys.argv[2:]) if sys.argv[2].endswith('.gz') else index(sys.argv[2:])
    with gzip.open(sys.argv[1], 'wt') as f: json.dump(d, f)
