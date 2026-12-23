// The interactive path never waits for a new worker bitmap on pan, zoom or EV.
// Keep only the two display pyramids required for a wipe plus one overlay.
let viewerReady=false,sampling=false,frameIndex=-1,overlay=null,screen=null;
const previews=new Map(),requested=new Set();
let settleTimer=0,sceneView=0;
const pixelRatio=()=>window.devicePixelRatio||1;
const ramp=new Uint32Array(32768),floatBits=new Uint32Array(32768);
for(let i=0;i<32768;i++)floatBits[i]=i<<16;
const radiance=new Float32Array(floatBits.buffer);
let lastGain=-1;
function makeRamp(value){
  if(lastGain===value)return;
  lastGain=value;
  for(let i=0;i<32768;i++){
    const x=radiance[i]*value;
    if(x>=7.25){ramp.fill(255,i);return}
    const t=x*(2.51*x+.03)/(x*(2.43*x+.59)+.14);
    ramp[i]=Math.round(255*(t<.0031308?12.92*t:1.055*t**(1/2.4)-.055));
  }
}
function releaseViewer(){
  previews.clear();requested.clear();overlay=null;screen=null;viewerReady=false;
  sceneView++;clearTimeout(settleTimer);
  frameIndex=-1;sampling=false;drag=null;
  $('frameList').replaceChildren();$('display').classList.remove('selecting');
  for(const id of ['sampling','selection','wipe','processing','frames'])$(id).hidden=true;
  toggle('sample',false);
}
function clearFiltered(){
  for(const key of previews.keys())if(key.startsWith('filtered/'))previews.delete(key);
}
function comparing(){
  return active('compare')&&frameIndex<0&&!sampling&&!(filtering&&$('comparison').value==='noise');
}
function sourceKeys(){
  const base=level==='off'?'raw/':'filtered/',motion=+$('correct').checked;
  if(!comparing())return [base+motion];
  return noiseView()?['raw/'+motion,base+motion]:[base+0,base+1];
}
function acceptPreview({key,levels}){
  requested.delete(key);
  if(levels[0].overlay)overlay=levels.map(l=>l.overlay);
  if(key.startsWith('filtered/')&&level==='off')return;
  previews.set(key,levels);
  const keys=sourceKeys();
  for(const existing of previews.keys()){
    if(previews.size<=2)break;
    if(!keys.includes(existing))previews.delete(existing);
  }
  refresh();
}
function loadPreview(key){
  if(!requested.has(key)&&!previews.has(key)){
    worker.postMessage({type:'preview',key,overlay:!overlay&&!requested.size});
    requested.add(key);
  }
  return previews.get(key);
}
function setupFrames(){
  const list=$('frameList');list.replaceChildren();
  scene.stats.forEach(([name,t,iso,f],index)=>{
    const button=document.createElement('button');
    button.title=name+' · '+shutter(t)+' · ISO '+iso+' · f/'+f;
    button.setAttribute('aria-label',button.title);
    button.textContent=index+1;
    button.onclick=()=>selectFrame(index);
    list.append(button);
  });
  sourceControls();
}
function shutter(t){return t<1?'1/'+(1/t).toFixed(1).replace(/\.0$/,'')+' s':t+' s'}
function sourceControls(){
  $('frames').hidden=!scene||busy;
  if(!scene||busy)return;
  const hdr=frameIndex<0;
  toggle('merged',hdr);
  for(const [i,b] of [...$('frameList').children].entries())b.setAttribute('aria-pressed',String(i===frameIndex));
  for(const id of ['seams','mask','compare'])$(id).disabled=!hdr||sampling;
  $('matchEV').disabled=hdr;
  if(hdr)$('frameInfo').textContent='Merged HDR · Full resolution';
  else{
    const [name,t,iso,f]=scene.stats[frameIndex];
    $('frameInfo').textContent=name+' · '+shutter(t)+' · ISO '+iso+' · f/'+f+' · '+scene.frames[frameIndex][0].w+' px preview';
  }
}
function selectFrame(i){
  if(!scene||busy)return;
  if(sampling)setSampling(false);
  frameIndex=clamp(i,-1,scene.stats.length-1);
  sourceControls();instructions();refresh();
  const button=$('frameList').children[frameIndex];
  if(button)button.scrollIntoView({block:'nearest',inline:'nearest'});
}
$('merged').onclick=()=>selectFrame(-1);
$('matchEV').onchange=refresh;
function bounds(){
  if(!scene)return;
  const rect=$('display').getBoundingClientRect(),r=pixelRatio();
  const w=Math.round(rect.width*r),h=Math.round(rect.height*r);
  if(w&&h&&(canvas.width!==w||canvas.height!==h)){canvas.width=w;canvas.height=h;screen=null}
  fitScale=Math.min(canvas.width/scene.w,canvas.height/scene.h);
}
function fit(){
  if(!scene)return;
  bounds();scale=fitScale;panX=panY=0;refresh();
}
function zoom(target,x=0,y=0){
  if(!scene||busy)return;
  const next=clamp(target,fitScale,12);
  panX=x+(panX-x)*next/scale;panY=y+(panY-y)*next/scale;scale=next;refresh();
}
function position(){
  const dx=(scene.w*scale-canvas.width)/2,dy=(scene.h*scale-canvas.height)/2;
  panX=clamp(panX,-Math.max(0,dx),Math.max(0,dx));
  panY=clamp(panY,-Math.max(0,dy),Math.max(0,dy));
  return {ox:panX-dx,oy:panY-dy};
}
function refresh(){
  if(!scene||busy)return;
  sceneView++;clearTimeout(settleTimer);
  if(!raf)raf=requestAnimationFrame(draw);
}
function draw(){
  raf=0;if(!scene||busy)return;
  const {ox,oy}=position(),width=canvas.width,height=canvas.height;
  const single=frameIndex>=0,compare=comparing();
  const [a,b]=single?[scene.frames[frameIndex]]:sourceKeys().map(loadPreview);
  $('zoom').textContent=Math.round(100*scale)+'%';
  $('wipe').hidden=!compare;
  if(compare){
    $('handle').style.left=(100*split)+'%';$('handle').setAttribute('aria-valuenow',Math.round(100*split));
  }
  if(!a||(compare&&!b))return;
  paintSelection();
  const viewGain=2**Number($('viewev').value);
  const multiplier=single?($('matchEV').checked?gain()/scene.exposures[frameIndex]:1):gain();
  makeRamp(multiplier*viewGain);
  let mip=0;
  while(mip+1<a.length&&scene.w*scale<a[mip].w*.7)mip++;
  const {w,h,data}=a[mip],right=b?.[mip].data,mask=!single&&active('mask'),seams=!single&&active('seams');
  const marks=(mask||seams)&&overlay?.[mip],ratio=w/(scene.w*scale);
  if(!screen||screen.width!==width||screen.height!==height){
    const rgba=ctx.createImageData(width,height);
    screen={width,height,rgba,packed:new Uint32Array(rgba.data.buffer),xs:new Int32Array(width)};
  }
  const {packed,rgba,xs}=screen;
  const left=Math.max(0,Math.round(ox)),end=Math.min(width,Math.round(ox+scene.w*scale));
  const top=Math.max(0,Math.round(oy)),bottom=Math.min(height,Math.round(oy+scene.h*scale));
  const boundary=compare?clamp(Math.round(width*split),left,end):end;
  if(left||top||end<width||bottom<height)packed.fill(0xff100c09);
  for(let x=left;x<end;x++)xs[x]=Math.min(w-1,((x+.5-ox)*ratio)|0);
  for(let y=top;y<bottom;y++){
    const row=w*Math.min(h-1,((y+.5-oy)*ratio)|0);
    for(let section=0;section<=(compare?1:0);section++){
      const src=section?right:data,limit=section?end:boundary;
      let x=section?boundary:left,p=y*width+x;
      for(;x<limit;x++,p++){
        const i=row+xs[x],j=i*3;
        let r=ramp[src[j]],g=ramp[src[j+1]],b=ramp[src[j+2]];
        if(marks){
          const m=marks[i];
          if(seams&&(m&128)){r=63;g=255;b=210}
          else if(mask&&(m&127)){
            const alpha=(m&127)*(.68/127);
            r+=(255-r)*alpha;g+=(96-g)*alpha;b+=(38-b)*alpha;
          }
        }
        packed[p]=0xff000000|(b<<16)|(g<<8)|r;
      }
    }
  }
  ctx.putImageData(rgba,0,0);
  // On fractional downscales ask for one high-quality area sample when the
  // gesture settles. The native and magnified paths already see source pixels.
  if(!single&&scale<.91&&!filtering&&!drag){
    const id=sceneView;
    settleTimer=setTimeout(()=>{
      if(id!==sceneView||!worker||busy)return;
      worker.postMessage({type:'view',id,x0:Math.max(0,-ox/scale),y0:Math.max(0,-oy/scale),
        width:end-left,height:bottom-top,scale,gain:multiplier*viewGain,correct:$('correct').checked,
        compare,noiseView:noiseView(),seams,mask});
    },150);
  }
}
function refine(msg){
  if(msg.id!==sceneView||busy||!scene)return;
  const {ox,oy}=position(),x=Math.max(0,Math.round(ox)),y=Math.max(0,Math.round(oy));
  const {width,height}=msg;
  ctx.putImageData(new ImageData(msg.left,width,height),x,y);
  if(msg.right){
    const c=clamp(Math.round(canvas.width*split)-x,0,width);
    if(c<width)ctx.putImageData(new ImageData(msg.right,width,height),x,y,c,0,width-c,height);
  }
}
function sampleInfo(reason){
  const sample=selected?.sample;
  const text=sample?'Sample · '+sample.rect.width+' × '+sample.rect.height+' px · '+(sample.relative*100).toFixed(2)+'% luma noise':
    'Auto · Select a flat patch to tune the estimate.';
  $('sampleInfo').textContent=reason||text+(sample&&$('noise').value==='off'?' · Choose a strength to apply.':'');
  $('sampleInfo').classList.toggle('warning',!!reason);
  $('noiseHelp').textContent={
    off:'Compares exposures to protect repeating detail. Start with Balanced and check at 1:1.',
    light:'Gentle reduction for fine textures and small text. Compare at 1:1.',
    balanced:'Reduces grain while protecting detail shared by exposures. Compare at 1:1.',
    strong:'Stronger smoothing in noisy areas. May soften fine textures. Check at 1:1.'
  }[$('noise').value];
}
function setSampling(on){
  if(on)frameIndex=-1;
  sampling=on;toggle('sample',on);$('sampling').hidden=!on;
  $('display').classList.toggle('selecting',on);
  if(drag?.box)drag=null;
  sourceControls();sampleInfo();instructions();refresh();
}
function paintSelection(){
  const el=$('selection'),rect=drag?.box||(sampling?selected?.sample?.rect:null);
  el.hidden=!rect;
  if(!rect)return;
  const {ox,oy}=position(),r=pixelRatio();
  Object.assign(el.style,{left:(ox+rect.x*scale)/r+'px',top:(oy+rect.y*scale)/r+'px',
    width:rect.width*scale/r+'px',height:rect.height*scale/r+'px'});
}
$('sample').onclick=()=>setSampling(!sampling);
$('resetSample').onclick=()=>{
  delete selected.sample;setSampling(false);controls();
  if($('noise').value!=='off')denoise();
};
function relative(e){
  const box=canvas.getBoundingClientRect(),r=pixelRatio();
  return [(e.clientX-box.x-box.width/2)*r,(e.clientY-box.y-box.height/2)*r];
}
function imagePoint(e){
  const [x,y]=relative(e),{ox,oy}=position();
  return {x:clamp(Math.round((x+canvas.width/2-ox)/scale),0,scene.w),
    y:clamp(Math.round((y+canvas.height/2-oy)/scale),0,scene.h)};
}
canvas.onwheel=e=>{
  e.preventDefault();if(drag?.box)return;
  const dy=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?500:1);
  zoom(scale*Math.exp(-clamp(dy*(e.ctrlKey ? .009 : .0022),-.65,.65)),...relative(e));
};
const display=$('display');
display.ondblclick=e=>{
  if(!sampling&&!e.target.closest('#comparison,#handle')){
    if(scale>fitScale*1.01)fit();else zoom(1,...relative(e));
  }
};
display.onpointerdown=e=>{
  if(e.button!==0||!e.isPrimary||e.target.closest('#comparison')||!scene)return;
  drag={divider:!!e.target.closest('#handle'),startX:e.clientX,startY:e.clientY,panX,panY};
  if(sampling){
    const p=imagePoint(e);
    drag.origin=p;drag.box={...p,width:0,height:0};
  }
  display.setPointerCapture(e.pointerId);
};
display.onpointermove=e=>{
  if(!drag||!e.isPrimary||!scene)return;
  if(drag.box){
    const a=drag.origin,b=imagePoint(e);
    drag.box={x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)};
    paintSelection();return;
  }
  if(drag.divider){
    const rect=canvas.getBoundingClientRect();split=clamp((e.clientX-rect.x)/rect.width,.02,.98);
  }else{
    panX=drag.panX+(e.clientX-drag.startX)*pixelRatio();
    panY=drag.panY+(e.clientY-drag.startY)*pixelRatio();
  }
  refresh();
};
display.onpointerup=e=>{
  if(!drag?.box||!e.isPrimary)return;
  display.onpointermove(e);
  const rect=drag.box;
  setSampling(false);worker.postMessage({type:'sample',rect});
};
display.onlostpointercapture=()=>{drag=null;refresh()};
$('handle').onkeydown=e=>{
  if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
    e.preventDefault();e.stopPropagation();
    split=clamp(split+(e.key==='ArrowRight' ? .03 : -.03),.02,.98);refresh();
  }
};
new ResizeObserver(()=>{
  if(!scene||busy)return;
  if(scale<=fitScale*1.001)fit();else{bounds();zoom(scale)}
}).observe(display);
$('plus').onclick=()=>zoom(scale*1.4);$('minus').onclick=()=>zoom(scale/1.4);
$('fit').onclick=fit;$('actual').onclick=()=>zoom(1);
for(const id of ['compare','seams','mask']){
  $(id).onclick=()=>{toggle(id,!active(id));instructions();refresh()};
}
$('size').onchange=()=>{
  for(const g of groups)delete g.sample;
  if(selected)start(selected);else controls();
};
$('noise').onchange=()=>{
  $('comparison').value='noise';sampleInfo();
  if(frameIndex>=0)selectFrame(-1);
  denoise();
};
$('comparison').onchange=()=>{instructions();refresh()};
$('correct').oninput=()=>{if(frameIndex>=0)selectFrame(-1);refresh()};
$('auto').oninput=refresh;
$('outev').oninput=()=>{$('outSlider').value=Number($('outev').value)||0;refresh()};
$('outev').onchange=()=>{$('outev').value=clamp(Number($('outev').value)||0,-12,12);$('outev').oninput()};
$('outSlider').oninput=()=>{$('outev').value=$('outSlider').value;refresh()};
$('viewev').oninput=()=>{$('evtext').textContent=Number($('viewev').value).toFixed(1);refresh()};
$('resetEV').onclick=()=>{$('viewev').value=0;$('viewev').oninput()};
$('help').onclick=()=>$('instructions').showModal();
$('close').onclick=$('done').onclick=()=>$('instructions').close();
window.onkeydown=e=>{
  if(e.ctrlKey||e.altKey||e.metaKey||!scene||busy||$('instructions').open)return;
  if(e.key==='Escape'){if(sampling)setSampling(false);else if(frameIndex>=0)selectFrame(-1);return}
  if(['INPUT','SELECT'].includes(e.target.tagName))return;
  if(['ArrowRight','ArrowLeft'].includes(e.key)){
    e.preventDefault();selectFrame(frameIndex+(e.key==='ArrowRight'?1:-1));return;
  }
  if(e.repeat)return;
  const k={c:'compare',f:'fit',s:'seams',m:'mask','1':'actual'}[e.key.toLowerCase()];
  if(k)$(k).click();
};
clear();
