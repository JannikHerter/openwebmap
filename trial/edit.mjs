// exact replacements, each must be there exactly once: node edit.mjs EDITS.mjs
import {readFileSync,writeFileSync} from "node:fs";
const {default:edits}=await import(process.argv[2]);
for(const [f,list] of Object.entries(edits)){let s=readFileSync(f,"utf8");for(const [a,b] of list){const n=s.split(a).length-1;if(n!==1)throw new Error(`${f}: ${n} times: ${a.slice(0,90)}`);s=s.replace(a,()=>b);}writeFileSync(f,s);console.log(f,list.length)}
