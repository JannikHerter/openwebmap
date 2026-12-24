import {readFileSync} from "node:fs";
const {reverse}=JSON.parse(readFileSync("/home/herter/.cache/owm-pack-compare2/differ.json","utf8"));
const parse=(s)=>{const b=JSON.parse(s.slice(4));return b.features??b};
const round=(o)=>JSON.stringify(o,(k,v)=>typeof v==="number"&&!Number.isInteger(v)?undefined:v);
const near=(a,b)=>Math.abs(a.geometry.coordinates[0]-b.geometry.coordinates[0])<1.2e-5&&Math.abs(a.geometry.coordinates[1]-b.geometry.coordinates[1])<1.2e-5;
const id=(f)=>{const p={...f.properties};delete p.extent;return JSON.stringify(p)};
const m=(a,b)=>{const la=Math.cos(b[1]*Math.PI/180);return Math.hypot((a[0]-b[0])*111320*la,(a[1]-b[1])*111320)};
const by={}, ex={};
for(const r of reverse){const s=parse(r.serverFull),n=parse(r.newFull);const u=new URL("http://x"+r.path).searchParams,at=[+u.get("lon"),+u.get("lat")];
 let c;
 const same=(a,b)=>id(a)===id(b)&&near(a,b);
 if(s.length===n.length&&s.every((f,i)=>same(f,n[i])))c="only rounding";
 else if(s.length===n.length&&s.every(f=>n.some(g=>same(f,g))))c="other order";
 else { const miss=s.filter(f=>!n.some(g=>same(f,g))), more=n.filter(f=>!s.some(g=>same(f,g)));
  const idOnly=miss.every(f=>more.some(g=>near(f,g)&&f.properties.name===g.properties.name)); c=idOnly?"same place, other text":"other places";
  (ex[c]??=[]).push([r.kind,r.path,s.length,n.length,miss.map(f=>[f.properties.osm_type,f.properties.osm_id,f.properties.name??f.properties.street+" "+f.properties.housenumber,f.properties.osm_value,m(f.geometry.coordinates,at).toFixed(1)].join(" ")),more.map(f=>[f.properties.osm_type,f.properties.osm_id,f.properties.name??f.properties.street+" "+f.properties.housenumber,f.properties.osm_value,m(f.geometry.coordinates,at).toFixed(1)].join(" "))]);}
 ((by[r.kind]??={})[c]??=0);by[r.kind][c]++;}
console.table(by);for(const k in ex){console.log(k,ex[k].length);for(const e of ex[k].slice(0,18))console.log(JSON.stringify(e))}
let worst=0,n0=0;for(const r of reverse){const s=parse(r.serverFull),n=parse(r.newFull);if(s.length!==n.length)continue;const u=new URL("http://x"+r.path).searchParams,at=[+u.get("lon"),+u.get("lat")];if(!s.every(f=>n.some(g=>id(f)===id(g)&&near(f,g))))continue;s.forEach((f,i)=>{if(id(f)!==id(n[i])){n0++;worst=Math.max(worst,Math.abs(m(f.geometry.coordinates,at)-m(n[i].geometry.coordinates,at)))}})}
console.log("swapped",n0,"at most metres apart",worst);
