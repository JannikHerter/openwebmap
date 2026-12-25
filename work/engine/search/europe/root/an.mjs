import fs from 'node:fs'; import zlib from 'node:zlib';
const t=fs.readFileSync(new URL('tail.bin',import.meta.url));
const m=t.lastIndexOf('OWMPACK2'); const root=Number(t.readBigUInt64LE(m+8)), table=Number(t.readBigUInt64LE(m+16));
const end=m+32; console.log('root',root,'table',table);
const total=13364560650; const b=t.subarray(end-(total-root),end);
let r=b.subarray(table-root,b.length-32),p=0;
const vi=(o)=>{let v=0,s=1;for(;;){const x=o.b[o.p++];v+=(x&127)*s;s*=128;if(x<128)return v}};
const o={b:r,p:0}; const n=vi(o); let head;
for(let i=0;i<n;i++){const l=vi(o);const name=o.b.toString('utf8',o.p,o.p+l);o.p+=l;const ver=o.b.readUInt16LE(o.p);const codec=o.b[o.p+2],kind=o.b[o.p+3];o.p+=4;const count=vi(o),start=vi(o),ml=vi(o);const meta=o.b.subarray(o.p,o.p+ml);o.p+=ml;const ps=kind==0||kind==1?Math.ceil(count/128):0;for(let k=0;k<ps;k++){vi(o);o.p+=4}
 console.log(name,ver,codec,kind,count,start,ml); if(name=='search')head=zlib.inflateRawSync(meta); if(kind==1)break}
fs.writeFileSync(new URL('head.bin',import.meta.url),head);
const h={b:head,p:0}; const jl=vi(h); const json=head.subarray(h.p,h.p+jl); h.p+=jl; const str=()=>{const l=vi(h);const s=h.b.toString('utf8',h.p,h.p+l);h.p+=l;return s};
for(let k=0;k<2;k++){const c=vi(h);for(let i=0;i<c;i++)str()} vi(h);
const a0=h.p; // areas
const zz=()=>vi(h); for(let i=0;i<4;i++)zz(); const cnt=vi(h); let open=1; const cols=Array.from({length:12},()=>[]); const crcs=[];const tree=[];
if(cnt)while(open){const c=vi(h);tree.push(c);if(c){open++;continue}open--; 
 cols[0].push(vi(h));cols[1].push(vi(h));for(let i=0;i<4;i++)cols[2+i].push(vi(h));cols[6].push(vi(h));h.p+=4;cols[7].push(vi(h));h.p+=4;cols[8].push(vi(h));}
const a1=h.p; console.log('areas',cols[0].length,'bytes',a1-a0,'count',cnt);
// one letter nodes
vi(h); const ec=vi(h); let nodes=0; const ent=[];let last='';
const n0=h.p;
fs.writeFileSync(new URL('rest.txt',import.meta.url),`${a0} ${a1}`);
export {head,h,vi,json,cols,tree,a0,a1,ec,zlib,n0};
