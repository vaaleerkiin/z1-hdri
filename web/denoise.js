// Profile the noise in this particular bracket in half-stop luminance bands.
// Estimate luma and two colour residuals separately with robust statistics.
function noiseProfile(image,w,h,scale,mask){
  const bins=Array.from({length:32},()=>[[],[],[]]);
  const luma=(i)=>.2126*image[i]+.7152*image[i+1]+.0722*image[i+2];
  const stride=3*w;
  for(let y=3;y<h-3;y+=7)for(let x=3+(y%5);x<w-3;x+=7){
    if(mask?.[y*w+x])continue;
    const i=3*(y*w+x),lum=luma(i);
    const k=clip(Math.floor(2*Math.log2(lum*scale+1e-8)+24),0,31);
    const up=i-3*stride,down=i+3*stride;
    const dy=lum-(luma(i-9)+luma(i+9)+luma(up)+luma(down))*.25;
    bins[k][0].push(Math.abs(dy));
    for(let c=0;c<=2;c+=2){
      const diff=image[i+c]-(image[i+c-9]+image[i+c+9]+image[up+c]+image[down+c])*.25;
      bins[k][1+c/2].push(Math.abs(diff-dy));
    }
  }
  const profile=bins.map((b,k)=>{
    const y=2**((k-23.5)/2)/scale;
    return b.map((values,c)=>{
      const estimate=values.length>=48?quantile(values,.46)/.69:y*.018;
      // Texture in sparsely represented bands must not inflate the estimate.
      return clip(estimate,.002*y+.00004/scale,(c ? .15 : .085)*y+.00065/scale);
    });
  });
  return profile.map((p,k)=>p.map((v,c)=>.5*v+.25*(profile[Math.max(k-1,0)][c]+profile[Math.min(k+1,31)][c])));
}

// Estimate the residual from low-gradient stationary pixels only. Reject
// samples with strong structure rather than mistaking texture for noise.
function sampleNoise(s,rect){
  const {image,w,h,mask,auto}=s,{x,y,width,height}=rect;
  if(![x,y,width,height].every(Number.isInteger)||x<0||y<0||x+width>w||y+height>h||
    width<24||height<24)throw Error('Drag a larger rectangle, at least 24 × 24 image pixels.');
  const luma=i=>.2126*image[i]+.7152*image[i+1]+.0722*image[i+2];
  const signal=[],residual=[[],[],[]],step=Math.max(1,Math.ceil(Math.sqrt(width*height/40000)));
  let total=0,moving=0;
  for(let py=y+3;py<y+height-3;py+=step)for(let px=x+3;px<x+width-3;px+=step){
    const i=(py*w+px)*3;
    total++;
    if(mask[i/3]){moving++;continue}
    const lum=luma(i);
    if(lum*auto<.0005||lum*auto>2)continue;
    const left=luma(i-9),right=luma(i+9),top=luma(i-w*9),bottom=luma(i+w*9);
    if(Math.max(left,right,top,bottom)-Math.min(left,right,top,bottom)>.17*lum+.0009/auto)continue;
    const dy=lum-(left+right+top+bottom)*.25;
    signal.push(lum);
    residual[0].push(Math.abs(dy));
    for(let c=0;c<=2;c+=2){
      const j=i+c;
      residual[1+c/2].push(Math.abs(image[j]-(image[j-9]+image[j+9]+image[j-w*9]+image[j+w*9])*.25-dy));
    }
  }
  if(moving>total*.15)throw Error('Motion detected. Choose a still patch outside the orange mask.');
  if(signal.length<Math.max(100,total*.63))
    throw Error('Try a flat, evenly lit area away from edges and bright lights.');
  const mid=quantile(signal);
  if(signal[Math.floor(signal.length*.9)]-signal[Math.floor(signal.length*.1)]>.32*mid+.001/auto)
    throw Error('Too much contrast. Select a smaller area with even brightness.');
  const sigma=residual.map(values=>quantile(values,.46)/.69);
  if(!sigma[0])throw Error('No measurable noise. Choose a different patch.');
  return {rect,sigma,mid,relative:sigma[0]/mid};
}
function adjustedProfile(s,sample){
  const base=s.profile??=noiseProfile(s.image,s.w,s.h,s.auto,s.mask);
  if(!sample)return base;
  const center=clip(2*Math.log2(sample.mid*s.auto)+23.5,0,31);
  const row=base[Math.round(center)];
  // A wall in shadow should have little effect on midtones or the sky.
  return base.map((p,k)=>p.map((sigma,c)=>{
    const influence=.85*Math.exp(-.5*((k-center)/3)**2);
    return sigma*(1+influence*(clip(sample.sigma[c]/row[c],.45,1.8)-1));
  }));
}

// Non-local means. Compare 5 x 5 patches instead of blurring the neighbourhood.
// A running window makes each of the 24 candidate comparisons linear in pixels.
// The halo wraps horizontally. Each stripe uses original data at both edges.
function* filterSteps(s,level,sample){
  const {w,h,auto,mask}=s,mode={light:.72,balanced:1,strong:1.32}[level];
  if(!mode)throw Error('Choose a denoise level.');
  const profile=adjustedProfile(s,sample);
  const halo=8,block=56,pitch=w+2*halo,length=(block+2*halo)*pitch;
  const [Y,U,V,invY,invU,invV,cost,col,sY,sU,sV,sw,range]=
    Array.from({length:13},()=>new Float32Array(length));
  const result=new Float32Array(s.image.length),deghost=new Float32Array(s.alt.length);
  const nx=[-1,0,1,-1,1,-1,0,1,-3,0,3,-3,3,-3,0,3,-6,0,6,-6,6,-6,0,6];
  const ny=[-1,-1,-1,0,0,1,1,1,-3,-3,-3,0,0,3,3,3,-6,-6,-6,0,0,6,6,6];
  const lut=Float32Array.from({length:1025},(_,i)=>Math.exp(-Math.max(0,i/128-.67)*2.1));
  const threshold=128/(25*mode*mode);
  // Fill the signal-dependent noise table once. Filter in scene-linear units.
  const table=new Float32Array(4096*3);
  for(let j=0;j<4096;j++){
    const slot=clip(2*Math.log2((j/2048)**2+1e-9)+23.5,0,30.999),k=slot|0,t=slot-k;
    for(let c=0;c<3;c++){
      const sigma=profile[k][c]*(1-t)+profile[k+1][c]*t;
      table[3*j+c]=.5/(sigma*sigma);
    }
  }
  const stripe=(src,dest,x0,x1,y0,y1,local)=>{
    const width=x1-x0,height=y1-y0,p=width+2*halo;
    const end=height+halo;
    const count=p*(height+2*halo);
    sw.fill(0,0,count);sY.fill(0,0,count);sU.fill(0,0,count);sV.fill(0,0,count);
    for(let y=y0-halo,q=0;y<y1+halo;y++){
      const at=clip(y,0,h-1)*w;
      for(let x=x0-halo;x<x1+halo;x++,q++){
        const i=(at+(x<0?x+w:x>=w?x-w:x))*3;
        const l=.2126*src[i]+.7152*src[i+1]+.0722*src[i+2];
        Y[q]=l;U[q]=src[i]-l;V[q]=src[i+2]-l;
        const t=Math.min(4095,Math.sqrt(l*auto)*2048|0)*3;
        invY[q]=table[t];invU[q]=table[t+1];invV[q]=table[t+2];
      }
    }
    for(let neighbor=0;neighbor<24;neighbor++){
      const d=nx[neighbor]+ny[neighbor]*p;
      const spatial=neighbor<8 ? 1 : neighbor<16 ? .85 : .64;
      for(let y=halo-2;y<end+2;y++){
        const from=y*p+halo;
        for(let i=from-2;i<from+width+2;i++){
          const j=i+d,dy=Y[i]-Y[j],du=U[i]-U[j],dv=V[i]-V[j];
          const disagreement=.66*dy*dy*invY[i]+.17*(du*du*invU[i]+dv*dv*invV[i]);
          cost[i]=Math.min(24,disagreement);
          range[i]=Math.min(1,5.5*mode*mode/(.001+disagreement));
        }
        let sum=cost[from-2]+cost[from-1]+cost[from]+cost[from+1]+cost[from+2];
        col[from]=sum;
        for(let i=from+1;i<from+width;i++){
          sum+=cost[i+2]-cost[i-3];
          col[i]=sum;
        }
      }
      for(let y=halo;y<end;y++)for(let i=y*p+halo,limit=i+width;i<limit;i++){
        const patch=col[i-p-p]+col[i-p]+col[i]+col[i+p]+col[i+p+p];
        if(patch*threshold>=1024)continue;
        const weight=spatial*range[i]*lut[Math.max(0,patch*threshold|0)];
        sw[i]+=weight;
        sY[i]+=weight*Y[i+d];sU[i]+=weight*U[i+d];sV[i]+=weight*V[i+d];
      }
    }
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=(y0+y)*w+x0+x,j=(y+halo)*p+x+halo,k=i*3;
      if(local&&!mask[i])continue;
      const wsum=sw[j];
      if(wsum<.04||Y[j]*auto>4){
        dest[k]=src[k];dest[k+1]=src[k+1];dest[k+2]=src[k+2];continue;
      }
      // Give luminance detail a stronger centre weight than chroma.
      // Repeated, exposure-normalized fine detail gets a higher centre weight.
      // A local average avoids projecting the two-pixel sampling grid onto RGB.
      let protect=0;
      if(s.detail&&!mask[i]&&x+x0>=4&&y+y0>=4&&x+x0<w-4&&y+y0<h-4){
        const q=((y+y0)>>1)*(w>>1)+((x+x0)>>1),r=w>>1,d=s.detail;
        const score=(4*d[q]+2*(d[q-1]+d[q+1]+d[q-r]+d[q+r])+
          d[q-r-1]+d[q-r+1]+d[q+r-1]+d[q+r+1])/(16*255);
        protect=clip((score-.08)*2.1);
      }
      const retain=(3.1+20*protect)/mode,colour=(1.1+4*protect)/mode;
      const l=(sY[j]+retain*Y[j])/(wsum+retain);
      const u=(sU[j]+colour*U[j])/(wsum+colour),v=(sV[j]+colour*V[j])/(wsum+colour);
      dest[k]=Math.max(0,l+u);
      dest[k+1]=Math.max(0,l-(.2126*u+.0722*v)/.7152);
      dest[k+2]=Math.max(0,l+v);
    }
  };
  for(let y=0;y<h;y+=block){
    const y1=Math.min(h,y+block);
    stripe(s.image,result,0,w,y,y1,false);
    deghost.set(result.subarray(y*w*3,y1*w*3),y*w*3);
    // Keep an identical result outside the mask in both motion modes.
    for(let x=0;x<w;x+=192){
      const x1=Math.min(w,x+192);
      let changed=false;
      for(let row=y;row<y1&&!changed;row++){
        for(let i=row*w+x,last=row*w+x1;i<last;i++)if(mask[i]){changed=true;break}
      }
      if(changed)stripe(s.alt,deghost,x,x1,y,y1,true);
    }
    yield y1/h;
  }
  return {standard:result,corrected:deghost,level,sample};
}
function filterHDR(s,level,progress,sample=null){
  const it=filterSteps(s,level,sample);
  for(;;){
    const item=it.next();
    if(item.done)return item.value;
    progress('Matching image patches',item.value);
  }
}
