import json,urllib.request,urllib.parse,sys,collections,time
def wfs(layer,box,out):
    F=[];s=0
    while True:
        q=dict(SERVICE='WFS',VERSION='2.0.0',REQUEST='GetFeature',TYPENAMES='strassenbefahrung:'+layer,COUNT=5000,STARTINDEX=s,OUTPUTFORMAT='application/json',SRSNAME='EPSG:25833',BBOX=','.join(map(str,box))+',urn:ogc:def:crs:EPSG::25833')
        d=json.load(urllib.request.urlopen(urllib.request.Request('https://gdi.berlin.de/services/wfs/strassenbefahrung?'+urllib.parse.urlencode(q),headers={'User-Agent':'curl'}),timeout=80))
        F+=d['features']; s+=5000
        if len(d['features'])<5000: break
        time.sleep(.5)
    json.dump(F,open(out,'w')); return F
b=(391000,5819000,392000,5820000)
