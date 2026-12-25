// routes.mjs ask <url> <set> <out.json> | same <a.json> <b.json>
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const [cmd, a, b, c] = process.argv.slice(2);
const LUX = [[49.6116,6.1319],[49.4958,5.9806],[50.0547,5.4677+0.6],[49.8153,6.1296],[49.6783,6.4419],[49.8683,6.1595],[49.7517,6.1062],[49.5244,5.8932]];
const EU = {lon:[51.5072,-0.1276],rom:[41.9028,12.4964],mad:[40.4168,-3.7038],ber:[52.52,13.405],par:[48.8566,2.3522],vie:[48.2082,16.3738],ham:[53.5511,9.9937],lis:[38.7223,-9.1393],hel:[60.1699,24.9384],waw:[52.2297,21.0122],sto:[59.3293,18.0686],bud:[47.4979,19.0402],ath:[37.9838,23.7275],mil:[45.4642,9.19],lyo:[45.764,4.8357],muc:[48.1351,11.582],ams:[52.3676,4.9041],buc:[44.4268,26.1025],osl:[59.9139,10.7522],dub:[53.3498,-6.2603],zag:[45.815,15.9819],pra:[50.0755,14.4378],bor:[44.8378,-0.5792],kra:[50.0647,19.945]};
const bikes = [{bicycle_type:"Hybrid"},{bicycle_type:"Hybrid",cycling_speed:22,use_hills:0.8},{bicycle_type:"Road",use_roads:0.6},{bicycle_type:"Mountain",avoid_bad_surfaces:0}];
function trips(set) {
  const list = [], pts = set === "lux" ? LUX : Object.values(EU);
  const km = (p,q)=>Math.hypot((p[0]-q[0])*111.2,(p[1]-q[1])*111.2*Math.cos((p[0]+q[0])/2*Math.PI/180));
  let n = 0;
  for (let i=0;i<pts.length;i++) for (let j=0;j<pts.length;j++) if (i!==j) {
    const d = km(pts[i],pts[j]);
    if (set === "lux" || (d > 400 && n % 5 === 0)) for (const costing of n%3===0?["auto","truck"]:["auto"]) list.push({locations:[pts[i],pts[j]],costing});
    if (set === "lux") bikes.forEach((o)=>list.push({locations:[pts[i],pts[j]],costing:"bicycle",o}));
    n++;
  }
  if (set !== "lux") { // rides of 150-400 km: from each city towards the others
    let k = 0;
    for (const p of pts) for (const q of pts) { const d = km(p,q); if (p!==q && d>200 && k++ % 7 === 0) { const f = Math.min(1,(150+k*13%250)/d); list.push({locations:[p,[p[0]+(q[0]-p[0])*f,p[1]+(q[1]-p[1])*f]],costing:"bicycle",o:bikes[k%4]}); } }
  }
  return list;
}
if (cmd === "ask") {
  const out = [];
  for (const t of trips(b)) {
    const body = {locations:t.locations.map(([lat,lon])=>({lat,lon})),costing:t.costing,costing_options:t.o?{bicycle:t.o}:{},directions_type:"none"};
    const s = performance.now(); const r = await fetch(`${a}/route`,{method:"POST",body:JSON.stringify(body)}); const text = await r.text(); const ms = performance.now()-s;
    let sum = text.slice(0,120), km = null;
    if (r.ok) { const x = JSON.parse(text).trip; km = x.summary.length; sum = [x.summary.length,x.summary.time,x.summary.cost,createHash("sha256").update(x.legs.map(l=>l.shape).join()).digest("hex").slice(0,16)].join(" "); }
    out.push({kind:t.costing,ok:r.ok,km,sum,ms});
  }
  writeFileSync(c, JSON.stringify(out));
  for (const kind of ["auto","truck","bicycle"]) { const v = out.filter(o=>o.kind===kind); const m = v.map(o=>o.ms).sort((x,y)=>x-y); const q=(p)=>m[Math.min(m.length-1,Math.floor(m.length*p))]?.toFixed(0); console.log(kind,v.length,"trips,",v.filter(o=>!o.ok).length,"refused, ms p50",q(.5),"p90",q(.9),"max",q(1),"sum",m.reduce((x,y)=>x+y,0).toFixed(0)); }
} else {
  const [x,y] = [a,b].map(f=>JSON.parse(readFileSync(f,"utf8"))); let other = 0;
  x.forEach((r,i)=>{ if (r.sum!==y[i].sum) { other++; if (other<6) console.log(i,r.kind,r.sum,"|",y[i].sum); } });
  console.log(`${x.length} trips, ${x.filter(r=>r.ok).length} with a route, ${other} different answers`); process.exitCode = other || !x.some(r=>r.ok) ? 1 : 0;
}
