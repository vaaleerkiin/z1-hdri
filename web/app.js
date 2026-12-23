'use strict';
const $=id=>document.getElementById(id);
const clamp=(x,a,b)=>Math.max(a,Math.min(x,b));
const icons={
  sample:'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5 M9 12h6 M12 9v6',
  lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 5 2.2Q12 12 12 14 M12 17v.2',
  folder:'M2 6a2 2 0 0 1 2-2h6l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z M3 10h18',
  save:'M5 3h12l4 4v13H3V3Z M7 3v6h9V3 M7 20v-7h10v7',
  seam:'M8 5H3v14h5 M16 5h5v14h-5 M12 3v3m0 4v4m0 4v3',
  mask:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18 M4 10l6-6 M4 16 16 4 M7 19 19 7 M12 21l9-9 M18 19l1-1',
  split:'M9 5H3v14h6 M15 5h6v14h-6 M12 2v20 M5.5 9v6 M18 9v6',
  close:'M6 6l12 12 M18 6 6 18',add:'M12 5v14 M5 12h14',minus:'M5 12h14',
  reset:'M4 5v6h6 M5 10a8 8 0 1 1 .8 7'
};
function icon(k){
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+icons[k]+'"/></svg>';
}
for(const i of document.querySelectorAll('i[data-icon]'))i.innerHTML=icon(i.dataset.icon);
function optics(){
  let svg='<defs><radialGradient id="disk"><stop stop-color="#21383e"/><stop offset="1" stop-color="#10191f"/></radialGradient></defs>';
  for(const [x,color,tilt] of [[154,'#80e8c8',-24],[326,'#a7c7ff',24]]){
    svg+='<g transform="translate('+x+' 100) rotate('+tilt+')" fill="none" stroke="'+color+'"><circle r="91" stroke-dasharray="1 5" opacity=".55"/><circle r="82" fill="url(#disk)" stroke-width="1.6"/>';
    for(let i=1;i<6;i++)svg+='<ellipse rx="'+(82*Math.sin(i*Math.PI/12))+'" ry="82" opacity=".32"/>';
    for(let i=-4;i<=4;i++){
      const y=82*Math.sin(i*Math.PI/10),span=82*Math.cos(i*Math.PI/10);
      svg+='<path d="M'+(-span)+' '+y+' Q0 '+(y+span*.43)+' '+span+' '+y+'" opacity=".42"/>';
    }
    svg+='<path d="M-89 0h178M0 -89V89" opacity=".6" stroke-dasharray="2 5"/><circle r="5" fill="#121d21"/></g>';
  }
  $('art').innerHTML=svg+'<path d="M4 100h54m364 0h54M240 31v138" stroke="#799798" stroke-dasharray="3 5"/>';
}
optics();
const groups=[],url=URL.createObjectURL(new Blob([$('workerSource').textContent],{type:'text/javascript'}));
let selected=null,worker=null,scene=null,busy=false,batch=null,started=0,mode='empty',filtering=false,filterId=0,level='off';
const canvas=$('canvas'),ctx=canvas.getContext('2d',{alpha:false});
let panX=0,panY=0,scale=1,fitScale=1,split=.5,drag=null,raf=0;
function active(id){return $(id).getAttribute('aria-pressed')==='true'}
function toggle(id,on){$(id).setAttribute('aria-pressed',String(on))}
function hint(text){$('hint').textContent=text}
function status(text){$('status').textContent=text}
function nameFor(group){
  return group.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/\.+$/,'').slice(0,125)||'THETA_Z1';
}
function bytes(){return Math.ceil(Number($('size').value)**2*6/1e6)+' MB'}
function gain(){
  const ev=clamp(Number($('outev').value)||0,-12,12);
  return ($('auto').checked?scene.auto:scene.fixed)*2**ev;
}
function stage(id){
  mode=id;
  for(const k of ['empty','busy','problem','display'])$(k).hidden=k!==id;
}
function controls(){
  const live=!!scene&&!busy;
  for(const el of document.querySelectorAll('.inspect button,.tools button,.tools input'))el.disabled=!live;
  for(const el of document.querySelectorAll('[data-pick],.settings input,.settings select,#correct,#noise'))el.disabled=busy;
  $('clear').disabled=busy||!groups.length;
  $('save').disabled=!live||filtering;
  $('sample').disabled=!live;
  $('resetSample').disabled=!live||!selected?.sample;
  $('dimensions').textContent=$('size').value+' × '+Number($('size').value)/2;
  $('batchRow').hidden=groups.length<2;
  $('target').disabled=busy;
  $('target').options[1].disabled=!window.showDirectoryPicker;
  $('batch').disabled=busy||filtering;
  $('bytes').textContent=bytes();
  $('total').textContent=groups.length;
  $('motioninfo').hidden=!scene;
  $('motioninfo').textContent=scene?scene.anchor+' · '+(scene.changed*100).toFixed(1)+'% inside the mask':'';
  sampleInfo();
  sourceControls();
  const list=$('series');list.replaceChildren();
  if(!groups.length){
    const p=document.createElement('p');p.className='placeholder';p.textContent='Drop folders anywhere to add series.';list.append(p);
  }
  for(const g of groups){
    const item=document.createElement('div');item.className='seriesitem'+(g===selected?' active':'');
    const pick=document.createElement('button');pick.className='pick';pick.title=g.path||g.name;
    const title=document.createElement('strong');title.textContent=g.name;
    const note=document.createElement('small');note.textContent=g.files.length+' DNGs'+(g.state?'   ·   '+g.state:'');
    note.dataset.count=g.files.length+' DNGs';
    pick.title+='   ·   '+g.state;
    pick.append(title,note);pick.disabled=busy;
    pick.onclick=()=>{if(g!==selected||!scene)start(g)};
    const close=document.createElement('button');close.className='quiet';close.innerHTML=icon('close');
    close.title='Remove from list';close.ariaLabel='Remove '+g.name+' from the list';close.disabled=busy;
    close.onclick=()=>{const index=groups.indexOf(g);groups.splice(index,1);if(g===selected){if(groups.length)start(groups[Math.min(index,groups.length-1)]);else clear()}else controls()};
    item.append(pick,close);list.append(item);
  }
  const activeItem=list.querySelector('.active');
  if(activeItem&&activeItem.offsetTop+activeItem.offsetHeight>list.offsetTop+list.clientHeight){
    list.scrollTop=activeItem.offsetTop-list.offsetTop+activeItem.offsetHeight-list.clientHeight;
  }
}
function release(){
  if(worker){worker.terminate();worker=null}
  scene=null;filterId++;filtering=false;level='off';releaseViewer();
  canvas.width=1;canvas.height=1;
}
function clear(){
  release();selected=null;groups.length=0;batch=null;busy=false;
  stage('empty');$('filename').textContent='Panorama';$('fileinfo').textContent='360° equirectangular';
  $('zoom').textContent='Fit';status('Ready for original DNG files');hint('All processing stays in this tab.');
  for(const key of ['compare','seams','mask'])toggle(key,false);
  controls();
}
function problem(message,title='Could not process this series'){
  release();batch=null;busy=false;
  if(selected)selected.state='Stopped';
  $('errorTitle').textContent=title;$('error').textContent=message;
  $('retry').hidden=!selected;
  stage('problem');status('Check the input files');hint('Original DNGs are unchanged.');controls();
}
function progress(text,value){
  $('step').textContent=text;
  $('progressLabel').textContent=(batch?'Series '+(batch.done+1)+' of '+groups.length+'   ·   ':'')+Math.round(value*100)+'%';
  $('busy').querySelector('progress').value=value;
}
function start(group){
  release();selected=group;busy=true;group.state='Working';
  stage('busy');progress('Preparing the bracket',0);controls();
  $('filename').textContent=group.name;$('filename').title=group.name;
  $('fileinfo').textContent=group.files.length+' DNGs    ·    RICOH THETA Z1';
  status('Processing in a Web Worker');hint('You can cancel at any time.');
  started=performance.now();
  try{
    const w=worker=new Worker(url);
    w.onmessage=event=>{if(worker===w)receive(event.data)};
    w.onerror=e=>{if(worker===w)problem(e.message||'The browser could not process the images. Try a smaller resolution.')};
    w.postMessage({type:'build',files:group.files,width:Number($('size').value)});
  }catch(e){problem(e.message)}
}
function receive(msg){
  switch(msg.type){
    case 'progress':progress(msg.stage,msg.value);break;
    case 'error':problem(msg.message);break;
    case 'ready':{
      scene=msg.info;scene.frames=msg.previews;
      const elapsed=((performance.now()-started)/1000).toFixed(1);
      const span=Math.log2(scene.exposures.at(-1)).toFixed(1);
      $('fileinfo').textContent=scene.w+' × '+scene.h+'   ·   '+scene.exposures.length+' DNGs   ·   '+span+' EV bracket';
      $('fileinfo').title=scene.stats.map(([name,t,iso,f])=>name+'   '+(t<1?'1/'+(1/t).toFixed(1):t)+' s  ·  ISO '+iso+'  ·  f/'+f).join('\n');
      $('viewev').value=0;$('evtext').textContent='0.0';split=.5;
      status('Ready in '+elapsed+' s'+(scene.clipped?'   ·   '+(scene.clipped*100).toFixed(4)+'% clipped':''));
      if(!batch)ready();
      if($('noise').value!=='off')denoise();
      else if(batch)ready();
      break;
    }
    case 'preview':acceptPreview(msg);break;
    case 'view':refine(msg);break;
    case 'sample':
      if(msg.reason){sampleInfo(msg.reason);break}
      selected.sample=msg.sample;
      controls();paintSelection();
      if($('noise').value!=='off')denoise();
      break;
    case 'filterProgress':
      if(msg.id!==filterId)return;
      if(batch)progress('Matching image patches',msg.value);
      else{
        $('processingText').textContent='Denoising · '+Math.round(msg.value*100)+'%';
        $('processing').querySelector('progress').value=msg.value;
      }
      break;
    case 'filtered':
      if(msg.id!==filterId)return;
      level=msg.level;filtering=false;
      $('processing').hidden=true;
      status(level==='off'?'Denoise off':'Denoise ready   ·   '+level);
      ready();break;
    case 'file':finishExport(msg.blob);break;
  }
}
function ready(){
  selected.state='Ready';busy=false;
  if(batch){save();return}
  stage('display');controls();instructions();
  if(!viewerReady){setupFrames();fit();viewerReady=true}else{bounds();refresh()}
}
function denoise(){
  if(!scene)return;
  const next=$('noise').value;
  filtering=true;level='off';clearFiltered();
  if(!batch){
    $('processing').hidden=next==='off';
    $('processingText').textContent='Estimating noise';
    $('processing').querySelector('progress').value=0;
    status('Previewing original while processing');
    controls();instructions();refresh();
  }
  worker.postMessage({type:'filter',level:next,rect:selected.sample?.rect||null,id:++filterId});
}
function noiseView(){return level!=='off'&&$('comparison').value==='noise'}
function instructions(){
  $('comparison').hidden=level==='off';
  $('before').textContent=noiseView()?'Unfiltered':'Standard';
  $('after').textContent=noiseView()?$('noise').selectedOptions[0].textContent:'Deghost';
  hint(frameIndex>=0?'Source preview only · Export always uses the HDR merge':
    sampling?'Drag on a plain wall to estimate noise.':
    comparing()?(noiseView()?'Drag the divider to compare noise reduction.':'Drag the divider. Export follows the Deghost switch.'):
    active('mask')?'Orange marks areas eligible for deghosting.':
    active('seams')?'Mint lines mark the stitch. Scroll to inspect.':'Scroll to zoom   ·   Drag to pan   ·   Double-click for 1:1');
}
function save(){
  if(!scene||busy||filtering)return;
  busy=true;controls();stage('busy');progress('Writing OpenEXR',.98);status('Exporting '+nameFor(selected));
  worker.postMessage({type:'export',correct:$('correct').checked,gain:gain()});
}
async function writeUnique(dir,base,blob){
  for(let i=1;i<10000;i++){
    const name=base+(i===1?'':'_'+String(i).padStart(2,'0'))+'.exr';
    try{await dir.getFileHandle(name);continue}catch(err){if(err.name!=='NotFoundError')throw err}
    const file=await dir.getFileHandle(name,{create:true}),out=await file.createWritable();
    await blob.stream().pipeTo(out);
    return name;
  }
  throw Error('No available file name in this folder.');
}
function download(blob,name){
  const link=document.createElement('a'),object=URL.createObjectURL(blob);
  link.href=object;link.download=name;document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(object),60000);
}
// Store each EXR as a separate uncompressed member. CRC is accumulated from
// a stream, so the complete archive never needs to live in a JS ArrayBuffer.
async function zipAdd(job,base,blob){
  let name=base+'.exr',index=2;
  while(job.names.has(name.toLowerCase()))name=base+'_'+(index++)+'.exr';
  job.names.add(name.toLowerCase());
  const filename=new TextEncoder().encode(name);
  const table=Uint32Array.from({length:256},(_,i)=>{
    for(let b=0;b<8;b++)i=i&1?(i>>>1)^0xedb88320:i>>>1;
    return i;
  });
  let crc=-1;
  const reader=blob.stream().getReader();
  for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    for(let i=0;i<value.length;i++)crc=(crc>>>8)^table[(crc^value[i])&255];
  }
  const u16=v=>[v&255,v>>>8&255],u32=v=>[...u16(v),...u16(v>>>16)];
  const date=new Date(),time=(date.getHours()<<11)+(date.getMinutes()<<5)+(date.getSeconds()>>1);
  const day=((date.getFullYear()-1980)<<9)+((date.getMonth()+1)<<5)+date.getDate();
  const common=[...u16(20),...u16(2048),0,0,...u16(time),...u16(day),...u32(~crc),
    ...u32(blob.size),...u32(blob.size),...u16(filename.length),0,0];
  const local=new Uint8Array([...u32(0x04034b50),...common,...filename]);
  const entry=new Uint8Array([...u32(0x02014b50),...u16(20),...common,0,0,0,0,0,0,0,0,0,0,...u32(job.offset),...filename]);
  job.directory.push(entry);job.parts.push(local,blob);job.offset+=local.length+blob.size;
  if(!job.queue.length){
    const count=job.directory.length,length=job.directory.reduce((a,b)=>a+b.length,0);
    const end=new Uint8Array([...u32(0x06054b50),0,0,0,0,...u16(count),...u16(count),...u32(length),...u32(job.offset),0,0]);
    download(new Blob([...job.parts,...job.directory,end],{type:'application/zip'}),'Z1 HDRI.zip');
  }
}
async function finishExport(blob){
  const job=worker,base=nameFor(selected);
  try{
    if(batch){
      const current=batch;
      $('cancel').disabled=true;
      try{
        if(current.dir)await writeUnique(current.dir,base,blob);
        else await zipAdd(current,base,blob);
      }finally{$('cancel').disabled=false}
      if(worker!==job)return;
      selected.state='Saved';current.done++;
      if(current.queue.length){start(current.queue.shift());return}
      status(current.dir?'Saved '+current.done+' EXR files to '+current.dir.name:'ZIP prepared with '+current.done+' EXR files');batch=null;
    }else{
      download(blob,base+'.exr');
      status('Export prepared   ·   '+(blob.size/1e6).toFixed(1)+' MB');selected.state='Exported';
    }
    busy=false;ready();selected.state='Saved';
  }catch(e){
    batch=null;busy=false;ready();status('Could not save the file. '+e.message);
  }
}
$('batch').onclick=async()=>{
  const asZip=$('target').value==='zip';
  if(asZip&&groups.length*(6*Number($('size').value)**2+150000)>3900000000){
    status('This ZIP would exceed 3.9 GB. Choose Folder or export fewer series.');return;
  }
  try{
    const dir=asZip?null:await window.showDirectoryPicker({mode:'readwrite'});
    batch={dir,queue:groups.filter(g=>g!==selected),done:0,parts:[],directory:[],offset:0,names:new Set()};
    if(scene)save();else start(selected||groups[0]);
  }catch(e){if(e.name!=='AbortError')status('Folder access unavailable. Choose ZIP file instead.')}
};
$('save').onclick=save;$('clear').onclick=clear;
$('retry').onclick=()=>start(selected);
$('cancel').onclick=()=>problem('Your source files and completed exports have been kept.','Processing stopped');
function add(entries){
  if(batch)return;
  const sets=new Map();
  for(const {file,path} of entries){
    if(!/\.dng$/i.test(file.name))continue;
    const key=path.includes('/')?path.slice(0,path.lastIndexOf('/')):'';
    if(!sets.has(key))sets.set(key,[]);
    sets.get(key).push(file);
  }
  if(!sets.size){
    if(scene||busy)status('No DNGs found. Choose original .DNG files.');else problem('No DNG files found. Choose original Ricoh THETA Z1 RAW files.','Choose a DNG bracket');
    return;
  }
  let first=null;
  for(const [path,files] of [...sets].sort(([a],[b])=>a.localeCompare(b))){
    files.sort((a,b)=>a.name.localeCompare(b.name));
    let name=path.split('/').pop()||files[0].name.replace(/[_-]?\d*\.dng$/i,'')||'Z1';
    if(!path)name+=' '+String(groups.length+1).padStart(2,'0');
    const g={name,path,files,state:'Queued'};
    groups.push(g);
    if(!first)first=g;
  }
  if(busy){controls();status('Added '+sets.size+' series to the queue.');return}
  start(first);
}
for(const id of ['folder','files']){
  $(id).onchange=e=>{
    const files=Array.from(e.target.files,file=>({file,path:file.webkitRelativePath||file.name}));
    e.target.value='';if(files.length)add(files);
  };
}
for(const b of document.querySelectorAll('[data-pick]'))b.onclick=()=>$(b.dataset.pick).click();
async function walk(entry,path,items){
  if(entry.isFile){
    if(/\.dng$/i.test(entry.name))items.push({file:await new Promise((ok,fail)=>entry.file(ok,fail)),path:path+entry.name});
  }else if(entry.isDirectory){
    const reader=entry.createReader();
    for(;;){
      const children=await new Promise((ok,fail)=>reader.readEntries(ok,fail));
      if(!children.length)return;
      for(const child of children)await walk(child,path+entry.name+'/',items);
    }
  }
}
async function walkHandle(entry,path,items){
  if(entry.kind==='file'){
    if(/\.dng$/i.test(entry.name))items.push({file:await entry.getFile(),path:path+entry.name});
    return;
  }
  for await(const child of entry.values())await walkHandle(child,path+entry.name+'/',items);
}
let scanning=false;
function dragFiles(e){return Array.from(e.dataTransfer?.types||[]).includes('Files')}
window.addEventListener('dragover',e=>{
  if(!dragFiles(e))return;
  e.preventDefault();e.dataTransfer.dropEffect=batch?'none':'copy';
  if(batch||scanning)return;
  $('dropText').textContent=busy?'Drop to add to the queue':'Drop a folder or DNG files';
  $('drop').hidden=false;
});
window.addEventListener('dragleave',e=>{if(!e.relatedTarget&&!scanning)$('drop').hidden=true});
window.addEventListener('dragend',()=>{if(!scanning)$('drop').hidden=true});
window.addEventListener('drop',async e=>{
  e.preventDefault();
  if(batch||scanning)return;
  // Read every entry synchronously while the drag data store is accessible.
  const entries=[...e.dataTransfer.items].filter(item=>item.kind==='file');
  const handles=entries.map(item=>item.getAsFileSystemHandle?.()?.catch(()=>null));
  const roots=entries.map(item=>item.webkitGetAsEntry?.());
  const items=[],files=[...e.dataTransfer.files];
  scanning=true;$('dropText').textContent='Looking for DNG files…';$('drop').hidden=false;
  try{
    for(let i=0;i<Math.max(roots.length,files.length);i++){
      const handle=await handles[i],file=files[i];
      if(handle){
        const found=[];
        try{await walkHandle(handle,'',found)}
        catch(err){if(!roots[i])throw err;await walk(roots[i],'',items);continue}
        for(const entry of found)items.push(entry);
      }else if(roots[i])await walk(roots[i],'',items);
      else if(file)items.push({path:file.webkitRelativePath||file.name,file});
    }
    add(items);
  }catch(e){status('Unable to read the drop. Use Open folder instead.')}
  finally{scanning=false;$('drop').hidden=true}
});
function settingsTab(output){
  toggle('adjustTab',!output);toggle('outputTab',output);
  $('adjust').hidden=output;$('output').hidden=!output;
  document.querySelector('.panels').scrollTop=0;
}
$('adjustTab').onclick=()=>settingsTab(false);
$('outputTab').onclick=()=>settingsTab(true);
