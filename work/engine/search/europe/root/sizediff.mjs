import {readFileSync} from "node:fs";
const rd=f=>{const m=new Map();for(const l of readFileSync(f,"utf8").split("\n")){const x=/^\s+(\d+) (\S.*)$/.exec(l);if(!x)continue;const k=x[2].replace(/Cs[0-9A-Za-z]{8,13}_/g,"").replace(/_(\d|1[0-5])owm/g,"owm").replace(/B[0-9a-zA-Z]{1,2}_/g,"B_").replace(/Csdb\w+$/,"");m.set(k,(m.get(k)??0)+ +x[1])}return m};
const a=rd(process.argv[2]),b=rd(process.argv[3]);const d=[];for(const k of new Set([...a.keys(),...b.keys()])){const v=(b.get(k)??0)-(a.get(k)??0);if(v)d.push([v,k,a.get(k)??0])}
d.sort((x,y)=>Math.abs(y[0])-Math.abs(x[0]));console.log(d.reduce((s,x)=>s+x[0],0));for(const x of d.slice(0,75))console.log(String(x[0]).padStart(7),x[2],x[1].slice(0,170));
