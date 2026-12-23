// The interactive viewer reads its own compact radiance pyramid. Only display
// data is rounded to bfloat16. No preview buffer feeds a merge or an export.
function previewLevels(rgb,w,h,mask,seam){
  const levels=[];
  while(true){
    const bits=new Uint32Array(rgb.buffer,rgb.byteOffset,rgb.length);
    const data=new Uint16Array(rgb.length);
    for(let i=0;i<bits.length;i++)data[i]=(bits[i]+32768)>>>16;
    let overlay;
    if(mask){
      overlay=new Uint8Array(mask.length);
      for(let i=0;i<mask.length;i++)overlay[i]=(mask[i]>>1)|(seam[i]&128);
    }
    levels.push({data,w,h,overlay});
    if(w<1024||w%2||h%2)break;
    const small=new Float32Array(w*h*3/4);
    const m=mask&&new Uint8Array(w*h/4),s=seam&&new Uint8Array(w*h/4);
    for(let y=0,k=0;y<h;y+=2)for(let x=0;x<w;x+=2,k++){
      const i=y*w+x;
      if(mask){
        m[k]=(mask[i]+mask[i+1]+mask[i+w]+mask[i+w+1]+2)>>2;
        s[k]=seam[i]|seam[i+1]|seam[i+w]|seam[i+w+1];
      }
      for(let c=0;c<3;c++){
        const j=3*i+c,r=j+3*w;
        small[3*k+c]=(rgb[j]+rgb[j+3]+rgb[r]+rgb[r+3])*.25;
      }
    }
    w/=2;h/=2;rgb=small;mask=m;seam=s;
  }
  return levels;
}
function sendPreview(scene,req){
  const [type,motion]=req.key.split('/');
  const source=type==='raw'?scene:scene.filter;
  if(!source)return;
  const data=type==='raw'?(+motion?source.alt:source.image):(+motion?source.corrected:source.standard);
  const levels=previewLevels(data,scene.w,scene.h,req.overlay?scene.mask:null,req.overlay?scene.seam:null);
  const buffers=levels.flatMap(level=>level.overlay?[level.data.buffer,level.overlay.buffer]:[level.data.buffer]);
  postMessage({type:'preview',key:req.key,levels},buffers);
}

// A stitched contact sheet for checking the actual bracket. Keep the previews
// under 2 MP each, averaging in linear camera space before applying colour.
function exposurePreview(sensor,w,f,m,count){
  const step=w>=6720?4:2;
  const stride=count>12?step*2:step, width=w/stride,height=width/2;
  const pixels=new Float32Array(3*width*height);
  const norm=1/(f.range*stride*stride);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    let r=0,g=0,b=0;
    for(let v=0;v<stride;v++){
      let i=3*((y*stride+v)*w+x*stride);
      for(let k=0;k<stride;k++,i+=3){r+=sensor[i];g+=sensor[i+1];b+=sensor[i+2]}
    }
    for(let j=0;j<3;j++)
      pixels[3*(y*width+x)+j]=Math.max(0,(m[3*j]*r+m[3*j+1]*g+m[3*j+2]*b)*norm);
  }
  return previewLevels(pixels,width,height);
}
