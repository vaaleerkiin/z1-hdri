// Run with node web/test.mjs after building. No external files or libraries.
import {readFileSync, readdirSync} from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const html=readFileSync(new URL('../Z1 HDRI.html',import.meta.url),'utf8');
const pagesDir=new URL('./dist/',import.meta.url);
assert.deepEqual(readdirSync(pagesDir),['index.html']);
assert.equal(readFileSync(new URL('index.html',pagesDir),'utf8'),html);
assert(!/<(?:script|img|iframe)\b[^>]*\bsrc\s*=/i.test(html));
new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
assert(html.includes("connect-src 'none'"));
assert(!html.includes("/*INCLUDE_"));
const script=html.match(/<script type="text\/plain" id="workerSource">([\s\S]*?)<\/script>/)[1];
const context={self:{}, TextEncoder, TextDecoder, Blob};
vm.runInNewContext(script,context);
const {filterHDR, exr, viewport, colour}=context;
const w=320,h=160,n=w*h,image=new Float32Array(3*n),mask=new Uint8Array(n);
let seed=413;
const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
for(let i=0;i<n;i++){
  const y=(i%w<w/2 ? .17 : .38)+(random()-.5)*.02;
  for(let k=0;k<3;k++)image[3*i+k]=y+(random()-.5)*.008;
  if(i%w>60&&i%w<90)mask[i]=255;
}
const highlight=30*w+280;
image[highlight*3]=1536;
const alt=image.map((v,i)=>mask[Math.floor(i/3)]?v*.8:v);
const scene={w,h,image,alt,mask,auto:1,exposures:[1,8],anchor:"test.DNG",clipped:0};
const f=filterHDR(scene,'balanced',()=>{});
assert.equal(f.standard[highlight*3],1536);
let raw=0,clean=0;
for(let i=0;i<n;i++){
  const x=i%w;
  if(!mask[i])for(let c=0;c<3;c++)assert.equal(f.corrected[i*3+c],f.standard[i*3+c]);
  if(x>=10&&x<140){
    raw+=(image[3*i]-.17)**2;
    clean+=(f.standard[3*i]-.17)**2;
  }
  if(x===w/2)assert(f.standard[3*i]-f.standard[3*i-3]>.16);
}
assert(clean<raw*.5);
const m=colour({a:[1,0,0,0,1,0,0,0,1],d:[1,0,0,0,1,0,0,0,1],neutral:[.95047,1,1.08883]});
assert(m.every(Number.isFinite));
scene.filter=f;
const view=viewport(scene,{scale:1,x0:0,y0:0,width:w,height:h,gain:1,compare:true,noiseView:true,correct:true});
assert(view.left.some((v,i)=>v!==view.right[i]));
const blob=exr(scene,true,1);
const binary=new DataView(await blob.arrayBuffer());
assert.equal(binary.getUint32(0,true),20000630);
const bytes=blob.size-(12*w+8)*h;
assert.equal(binary.getFloat32(bytes+(12*w+8)*30+8+(2*w+280)*4,true),1536);
console.log("Pass: edge contrast, noise reduction, motion isolation, HDR highlights, preview and EXR.");

// Adjacent brackets have the same repeating detail at twice the exposure.
// Motion, clipping and contrasts of opposite signs must not count as matches.
const sensor=new Uint16Array(n*3),peak=new Uint16Array(n);
const buf={sensor,peak,previous:new Float32Array(n/4),detail:new Uint8Array(n/4)};
const site=20*w+20,index=10*(w/2)+10;
for(const exposure of [1,2]){
  sensor.fill(250*exposure);peak.fill(250*exposure);
  for(const x of [0,12,24,48])sensor[(site+x)*3+1]=300*exposure;
  if(exposure===2){peak[site+12]=4095;sensor[(site+24)*3+1]=400}
  context.measureDetail(buf,{exposure,range:4095,iso:80},mask,w);
}
assert.equal(buf.detail[index],255);
for(const offset of [6,12,24])assert.equal(buf.detail[index+offset],0);
const sample=context.sampleNoise(scene,{x:10,y:15,width:40,height:48});
assert(sample.relative>0&&sample.relative<.1);
assert.throws(()=>context.sampleNoise(scene,{x:65,y:10,width:24,height:50}),/Motion/);
assert.throws(()=>context.sampleNoise(scene,{x:5,y:5,width:9,height:20}),/larger/);
assert.throws(()=>context.sampleNoise(scene,{x:140,y:5,width:40,height:50}),/contrast/);
assert.notEqual(context.adjustedProfile(scene,sample)[18][0],scene.profile[18][0]);
const protectedDetail=filterHDR({...scene,detail:new Uint8Array(n/4).fill(255)},'balanced',()=>{});
let oldChange=0,newChange=0;
for(let i=10*w;i<60*w;i++){
  if(mask[i])continue;
  oldChange+=Math.abs(image[3*i]-f.standard[3*i]);
  newChange+=Math.abs(image[3*i]-protectedDetail.standard[3*i]);
}
assert(newChange<oldChange*.8);
const flat=new Float32Array(1024*12).fill(.25);
const mip=context.previewLevels(flat,1024,4);
assert.equal(mip.length,2);
assert.equal(mip[1].data[0],0x3e80);
assert.equal(mip[1].w,512);
assert.equal(flat[0],.25);
console.log("Pass: bracket detail, motion and saturation guards, noise sampling, texture protection and viewer cache.");
