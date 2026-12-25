import {head,h,vi,json,cols,tree,a0,a1,ec,zlib} from './an.mjs';
const d=(b)=>zlib.deflateRawSync(b,{level:9,memLevel:9}).length;
const put=(a,v)=>{while(v>=128){a.push(v%128+128);v=Math.floor(v/128)}a.push(v)};
// entries of one letter nodes
const e=[];let last='';
const after=(prev)=>{const s=vi(h),l=vi(h);const b=Buffer.concat([Buffer.from(prev).subarray(0,s),h.b.subarray(h.p,h.p+l)]);h.p+=l;return b.toString()};
const e0=a1; const enocrc=[];
for(let i=0;i<ec;i++){const s=h.p;last=after(last);const kind=h.b[h.p++];const gap=vi(h),len=vi(h);const c=h.p;h.p+=4;const x=[vi(h),vi(h),vi(h)];enocrc.push(h.b.subarray(s,c),h.b.subarray(c+4,h.p));if(kind>1)throw 'x'}
const e1=h.p;
const pages=()=>{const n=vi(h);const out=[];let last='';for(let i=0;i<n;i++){last=after(last);const len=vi(h);h.p+=4;out.push([last,len])}return out};
const tp=pages(),t1=h.p,wp=pages(),w1=h.p; console.log('entries',ec,'pages',tp.length,wp.length,'end',w1,head.length,'json',json.length);
console.log('raw',a1-a0,e1-e0,t1-e1,w1-t1);
console.log('packed alone: json',d(json),'areas',d(head.subarray(a0,a1)),'nodes',d(head.subarray(e0,e1)),'pages',d(head.subarray(e1,t1)),d(head.subarray(t1,w1)));
console.log('whole now',d(head));
const col=(a)=>{const o=[];for(const v of a)put(o,v);return Buffer.from(o)};
// areas rows without crc
const rows=[];{let i=0;for(const c of tree){put(rows,c);if(!c){for(let k=0;k<9;k++)put(rows,cols[k][i]);i++}}}
const areaRows=Buffer.from(rows);
const areaCols=[col(tree),...cols.slice(0,9).map(col)];
console.log('areas no crc rows',d(areaRows),'columns',areaCols.reduce((a,c)=>a+d(c),0),areaCols.map(d).join(' '));
const L=(a,b)=>{let i=0;while(i<a.length&&i<b.length&&a[i]==b[i])i++;return i};
const keys=(p,trunc,colwise)=>{const A=[],B=[],C=[],D=[];let prev=Buffer.alloc(0),pk=Buffer.alloc(0);for(const [k0,len] of p){let k=Buffer.from(k0);if(trunc){const l=L(k,pk);let n=l+1;while(n<k.length&&(k[n]&0xc0)==0x80)n++;k=k.subarray(0,n)}pk=Buffer.from(k0);const s=L(k,prev);const a=[],t=colwise?[A,B,C,D]:[A,A,A,A];put(t[0],s);put(t[1],k.length-s);t[2].push(...k.subarray(s));put(t[3],len);prev=k}return colwise?[A,B,C,D].map(x=>Buffer.from(x)):[Buffer.from(A)]};
for(const [n,p] of [['tree',tp],['words',wp]])for(const t of [0,1])for(const c of [0,1]){const x=keys(p,t,c);console.log(n,'trunc',t,'cols',c,x.reduce((a,b)=>a+d(b),0),x.map(d).join(' '))}
const E=Buffer.concat(enocrc);console.log('nodes no crc',d(E));
console.log('v6 whole',d(Buffer.concat([head.subarray(0,a0),areaRows,E,...keys(tp,0,0),...keys(wp,0,0)])));
console.log(tp.slice(2000,2030).map(x=>JSON.stringify(x[0])+x[1]).join(' '));console.log(wp.slice(2000,2030).map(x=>JSON.stringify(x[0])+x[1]).join(' '));
console.log(json.toString().slice(0,1500)); const J=JSON.parse(json);for(const k in J)console.log(k,JSON.stringify(J[k]).length,d(Buffer.from(JSON.stringify(J[k]))));
