import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
const path=name=>new URL(name,import.meta.url);
const read=name=>readFileSync(path(name),'utf8');
let html=read('index.html');
for(const [marker,src] of Object.entries({STYLE:'style.css',APP:'app.js',WORKER:'worker.js'})){
  const content=read(src)+(marker==='WORKER'?'\n'+read('denoise.js')+'\n'+read('preview.js'):
    marker==='APP'?'\n'+read('viewer.js'):'');
  html=html.replace('/*INCLUDE_'+marker+'*/',()=>content);
}
mkdirSync(path('dist/'),{recursive:true});
writeFileSync(path('dist/index.html'),html);
writeFileSync(path('../Z1 HDRI.html'),html);
console.log('Portable file built',Buffer.byteLength(html),'bytes');
