'use strict';
// Self-contained worker for original, uncompressed Ricoh THETA Z1 Bayer DNG.
const RAW=7296, HEIGHT=3648, SIZE=RAW*HEIGHT, GRID=3360, PW=912, PH=456;
const clip=(x,l=0,h=1)=>Math.min(h,Math.max(l,x));
const smooth=x=>x*x*(3-2*x);
const tell=(stage,value)=>postMessage({type:'progress',stage,value});
function quantile(a,p=.5){
  if(!a.length) return 0;
  a.sort((x,y)=>x-y);
  return a[Math.floor(a.length*p)];
}
function parseDng(file,buf){
  const dv=new DataView(buf), little=dv.getUint16(0)===0x4949;
  const u16=i=>dv.getUint16(i,little), u32=i=>dv.getUint32(i,little);
  const bytes=(p,n)=>new Uint8Array(buf,p,n);
  const string=(p,n)=>new TextDecoder().decode(bytes(p,n)).replace(/\0+$/,'').trim();
  function require(ok,why){if(!ok) throw Error(file.name+' — '+why)}
  require(u16(2)===42 && !little,'Expected a camera-original, big-endian Z1 DNG.');
  function dir(at){
    const tags=new Map(), n=u16(at);
    require(n>0&&n<=512,'Invalid TIFF directory.');
    for(let i=0;i<n;i++){
      const p=at+2+12*i,t=u16(p+2),count=u32(p+4),width=[0,1,1,2,4,8,1,1,2,4,8][t];
      if(width) tags.set(u16(p),{t,count,at:width*count>4?u32(p+8):p+8});
    }
    function tag(k){require(tags.has(k),'Missing camera metadata ('+k+').');return tags.get(k)}
    function get(k){
      let {t,count,at}=tag(k);
      require(count<=256,'Unexpected TIFF field size.');
      if(t===2)return string(at,count);
      const a=[];
      for(let i=0;i<count;i++){
        const p=at+i*[0,1,1,2,4,8,1,1,2,4,8][t];
        a.push(t===3?u16(p):t===4?u32(p):t===5?u32(p)/u32(p+4):
          t===10?dv.getInt32(p,little)/dv.getInt32(p+4,little):dv.getUint8(p));
      }
      return a.length===1?a[0]:a;
    }
    return {get,tag};
  }
  const main=dir(u32(4)), root=main.get;
  require(root(272).includes('THETA Z1'),'This version supports the Ricoh THETA Z1.');
  const raw=dir(root(330)).get, exif=dir(root(34665));
  require(raw(256)===RAW && raw(257)===HEIGHT && raw(258)===12 && raw(259)===1 &&
    raw(262)===32803 && String(raw(33422))==='0,1,1,2','Use uncompressed 12-bit RGGB DNGs at 7296 × 3648.');
  const start=raw(273);
  require(Number.isInteger(start)&&raw(279)===SIZE*1.5&&file.size>=start+SIZE*1.5,'Invalid or incomplete RAW strip.');
  const maker=exif.tag(37500).at;
  require(string(maker,5)==='Ricoh','Missing Ricoh MakerNote.');
  const theta=dir(dir(maker+8).get(0x4001));
  const grids=[0x201,0x202].map(k=>{
    const {at,count}=theta.tag(k);
    require(u16(at+4)===211&&u16(at+6)===106&&count===178936,'Unknown lens calibration.');
    const g=new Float32Array(211*106*2);
    for(let i=0;i<g.length;i++){
      g[i]=u32(at+8+i*4)/256;
      require(g[i]<=3647,'Invalid lens coordinates.');
    }
    return g;
  });
  const t=exif.get(33434),iso=exif.get(34855),f=exif.get(33437),black=raw(50714),white=raw(50717);
  require(t>0&&iso>0&&f>0&&Number.isFinite(t*iso/f/f)&&black.length===4&&
    black.every(x=>x===black[0])&&white>black[0]&&white<=4095,'Unsupported exposure or sensor levels.');
  const neutral=root(50728),a=root(50721),d=root(50722);
  require(neutral.length===3&&a.length===9&&d.length===9&&neutral.every(x=>x>0),'Missing colour profile.');
  return {file,t,iso,f,nominal:t*iso/(f*f),start,black:black[0],range:white-black[0],grids,neutral,a,d};
}
function dot(m,v){return [0,3,6].map(i=>m[i]*v[0]+m[i+1]*v[1]+m[i+2]*v[2])}
function mult(a,b){return a.map((_,i)=>{const j=i%3,k=i-j;return a[k]*b[j]+a[k+1]*b[j+3]+a[k+2]*b[j+6]})}
function inv([a,b,c,d,e,f,g,h,i]){
  const m=[e*i-f*h,c*h-b*i,b*f-c*e,f*g-d*i,a*i-c*g,c*d-a*f,d*h-e*g,b*g-a*h,a*e-b*d];
  return m.map(v=>v/(a*m[0]+b*m[3]+c*m[6]));
}
function colour({neutral,a,d}){
  let frac=.65,xyz,inverse;
  for(let i=0;i<8;i++){
    inverse=inv(a.map((x,j)=>x+(d[j]-x)*frac));
    xyz=dot(inverse,neutral.map(x=>x/neutral[1]));
    const sum=xyz[0]+xyz[1]+xyz[2], n=(xyz[0]/sum-.332)/(.1858-xyz[1]/sum);
    const kelvin=clip(449*n**3+3525*n**2+6823.3*n+5520.33,2856,6504);
    frac=(1/kelvin-1/2856)/(1/6504-1/2856);
  }
  const br=[.8951,.2664,-.1614,-.7502,1.7135,.0367,.0389,-.0685,1.0296];
  const srgb=[3.2404542,-1.5371385,-.4985314,-.969266,1.8760108,.041556,.0556434,-.2040259,1.0572252];
  const source=dot(br,xyz),g=dot(br,[.95047,1,1.08883]).map((x,i)=>x/source[i]);
  const m=mult(mult(srgb,inv(br)),mult(br.map((x,i)=>x*g[Math.floor(i/3)]),inverse));
  if(!m.every(Number.isFinite))throw Error('The colour profile is invalid.');
  return m;
}
async function strip(f){
  return new Uint8Array(await f.file.slice(f.start,f.start+SIZE*1.5).arrayBuffer());
}
function meter(b,f){
  const data=new Float32Array(SIZE/4), patch=new Float32Array(PW*PH), peak=new Float32Array(PW*PH);
  for(let y=0,k=0;y<HEIGHT;y+=2){
    let p=y*10944, q=p+10944;
    for(let x=0;x<RAW;x+=2,p+=3,q+=3){
      const g1=((b[p+1]&15)<<8)|b[p+2],g2=(b[q]<<4)|(b[q+1]>>4);
      const v=((g1+g2)*.5-f.black)/f.range;
      data[k++]=v;
      const j=(y>>3)*PW+(x>>3);
      patch[j]+=v/16;
      if(v>peak[j])peak[j]=v;
    }
  }
  let score=0;
  for(const v of patch) if(v>.015&&v<.80)score++;
  return {data,patch,peak,score};
}
function blur(arr,w,r){
  const h=arr.length/w,out=new Float32Array(arr.length),tmp=new Float32Array(arr.length),n=r*2+1;
  for(let y=0;y<h;y++){
    let i=y*w,s=0;
    for(let x=-r;x<=r;x++)s+=arr[i+Math.max(0,x)];
    for(let x=0;x<w;x++){
      tmp[i+x]=s/n;
      s+=arr[i+Math.min(w-1,x+r+1)]-arr[i+Math.max(0,x-r)];
    }
  }
  for(let x=0;x<w;x++){
    let s=0;
    for(let y=-r;y<=r;y++)s+=tmp[x+Math.max(0,y)*w];
    for(let y=0;y<h;y++){
      out[y*w+x]=s/n;
      s+=tmp[x+Math.min(h-1,y+r+1)*w]-tmp[x+Math.max(0,y-r)*w];
    }
  }
  return out;
}
async function calibrate(frames){
  let best=-1,guide,anchor;
  const patches=[];
  for(let i=0;i<frames.length;i++){
    tell('Reading exposure '+(i+1)+' of '+frames.length,.11*i/frames.length);
    const f=frames[i],{data,patch,peak,score}=meter(await strip(f),f);
    if(score>best){guide=data;anchor=i;best=score}
    f.exposure=1;
    if(i){
      const prev=patches[i-1],ratios=[];
      for(let j=0;j<patch.length;j++){
        if(patch[j]>.048&&peak[j]<.87&&prev[j]>.006&&prev[j]<.82)ratios.push(patch[j]/prev[j]);
      }
      const nominal=f.nominal/frames[i-1].nominal,ratio=ratios.length>=128?quantile(ratios):nominal;
      f.exposure=frames[i-1].exposure*(ratio>.72*nominal&&ratio<1.36*nominal?ratio:nominal);
    }
    patches.push(patch);
  }
  const reference=patches[anchor],score=new Float32Array(reference.length);
  for(let i=0;i<frames.length;i++){
    if(i===anchor)continue;
    const gain=frames[i].exposure/frames[anchor].exposure;
    const noise=.00135*Math.max(1,frames[Math.min(i,anchor)].iso/80)**.68;
    for(let j=0;j<score.length;j++){
      const p=patches[i][j],r=reference[j],a=p/Math.max(1,gain),b=r*Math.min(1,gain);
      if(r<.91&&p<.92&&Math.max(a,b)>2*noise)
        score[j]=Math.max(score[j],clip(Math.abs(a-b)/(.13*(a+b)+noise)-1));
    }
  }
  const core=blur(score,PW,2),expanded=new Float32Array(score.length);
  for(let i=0;i<core.length;i++){
    if(core[i]<.24)continue;
    const v=clip((core[i]-.24)*3.4),x=i%PW;
    for(let y=-3;y<=3;y++)for(let dx=-3;dx<=3;dx++){
      if(x+dx<0||x+dx>=PW||y*y+dx*dx>11)continue;
      let j=i+y*PW+dx;
      if(expanded[j]<v)expanded[j]=v;
    }
  }
  return {guide,anchor,motion:blur(blur(expanded,PW,2),PW,1)};
}
// Bicubic lens grid expansion followed by continuous polar interpolation.
function cubic(a,b,c,d,t){
  return b+.5*t*((c-a)+t*((2*a-5*b+4*c-d)+t*(3*(b-c)+d-a)));
}
function lens(grid,index){
  const w=1681,tmp=new Float32Array(106*w*2),data=new Float32Array(841*w*2);
  for(let y=0;y<106;y++)for(let x=0;x<w;x++)for(let c=0;c<2;c++){
    const j=(x>>3),p=y*422+c;
    tmp[(y*w+x)*2+c]=cubic(grid[p+2*((j+209)%210)],grid[p+j*2],grid[p+2*((j+1)%210)],grid[p+2*((j+2)%210)],(x&7)/8);
  }
  for(let y=0;y<=840;y++)for(let x=0;x<2*w;x++){
    const k=y>>3, p=x+k*w*2, b=tmp[p],c=k===105?b:tmp[p+2*w];
    data[y*w*2+x]=cubic(k?tmp[p-2*w]:2*b-c,b,c,k<104?tmp[p+4*w]:2*c-b,(y&7)/8)+(x%2===0?3648*index:0);
  }
  return data;
}
function uv(map,x,y,result){
  x=(x+3360)%3360*.5;
  y=clip(y*.5,0,839.999);
  const ix=x|0,iy=y|0,u=x-ix,v=y-iy;
  let p=(iy*1681+ix)*2;
  for(let c=0;c<2;c++,p++)
    result[c]=((1-u)*map[p]+u*map[p+2])*(1-v)+v*((1-u)*map[p+3362]+u*map[p+3364]);
}
function sample(a,w,x,y){
  const i=x|0,j=y|0,p=j*w+i,u=x-i,v=y-j;
  return (a[p]*(1-u)+a[p+1]*u)*(1-v)+(a[p+w]*(1-u)+a[p+w+1]*u)*v;
}
function ring(a,sigma){
  const n=a.length,b=new Float32Array(n),r=Math.ceil(3*sigma),weights=[];
  let sum=0;
  for(let i=-r;i<=r;i++){const w=Math.exp(-.5*(i/sigma)**2);sum+=w;weights.push(w)}
  for(let i=0;i<n;i++){
    let s=0;
    for(let k=-r;k<=r;k++)s+=weights[k+r]*a[(i+k+n)%n];
    b[i]=s/sum;
  }
  return b;
}
function fade(y){return smooth(clip(1-Math.abs(y)/160))*.5}

// Establish one common warp for the entire bracket. Ignore moving subjects
// when matching lens detail and bound all displacements to the overlap.
function match(a,b,unstable){
  const n=GRID, dx=new Float32Array(n),dy=new Float32Array(n),wt=new Float32Array(n);
  const win=[];
  for(let y=-32;y<=32;y+=4)for(let x=-42;x<=42;x+=4)win.push((120+y)*n+x);
  for(let x=0;x<n;x+=16){
    if(unstable[x]>.2)continue;
    const offsets=[],av=[];
    let s=0,s2=0;
    for(const k of win){
      let j=k+x;
      if(x<45||x>=n-45){const row=Math.round(k/n)*n;j=row+(k-row+x+n)%n;}
      const v=a[j];
      offsets.push(j);av.push(v);s+=v;s2+=v*v;
    }
    const l=av.length,den=s2-s*s/l;
    if(den<.0009*l)continue;
    function score(u,v){
      let sb=0,bb=0,ab=0;
      const d=v*n+u;
      for(let j=0;j<l;j++){
        const val=b[offsets[j]+d];
        sb+=val;bb+=val*val;ab+=av[j]*val;
      }
      return (ab-s*sb/l)/Math.sqrt(Math.max(1e-8,den*(bb-sb*sb/l)));
    }
    let peak=-2,ix=0,iy=0;
    function seek(x1,x2,y1,y2,step){
      for(let j=y1;j<=y2;j+=step)for(let k=x1;k<=x2;k+=step){
        const c=score(k,j);
        if(c>peak){peak=c;ix=k;iy=j}
      }
    }
    seek(-18,18,-64,43,4);
    seek(ix-3,ix+3,iy-3,iy+3,1);
    if(peak<.66||Math.abs(ix)>=18||iy<=-64||iy>=43)continue;
    function delta(lo,hi){return .5*(hi-lo)/Math.max(1e-6,2*peak-lo-hi)}
    const w=(peak-.6)**2*Math.min(1,Math.sqrt(den/l)*6);
    dx[x]=(ix+delta(score(ix-1,iy),score(ix+1,iy)))*w;
    dy[x]=(iy+delta(score(ix,iy-1),score(ix,iy+1)))*w;
    wt[x]=w;
  }
  const u=ring(dx,32),v=ring(dy,32),weights=ring(wt,32);
  for(let x=0;x<n;x++){
    const phi=x*Math.PI*2/n,prior=.00016,t=Math.exp(-Math.pow((phi-1.5*Math.PI)/.33,4));
    u[x]=(u[x]+prior*4*Math.cos(phi))/(weights[x]+prior);
    v[x]=(v[x]-prior*12)/(weights[x]+prior)*(1-t)+62*t;
  }
  return [ring(u,10),ring(v,18)];
}
function alignment(lenses,guide,motion){
  const n=GRID, p=[0,0], sampleSet=[];
  for(let i=0;i<guide.length;i+=257)sampleSet.push(guide[i]);
  const level=Math.max(.0008,.05*quantile(sampleSet));
  for(let i=0;i<guide.length;i++)guide[i]=Math.log1p(Math.max(guide[i],0)/level);
  const gray=blur(guide,3648,1),unstable=new Float32Array(n);
  const at=(index,x,y)=>{
    uv(lenses[index],x,y+840,p);
    return sample(gray,3648,clip(p[0]/2-.25,0,3646.99),clip(p[1]/2-.25,0,1822.99));
  };
  const bands=[0,1].map(side=>{
    const a=new Float32Array(n*241);
    for(let i=0,y=-120;y<=120;y++)for(let x=0;x<n;x++){
      a[i++]=at(side,x,y);
      if(Math.abs(y)<=45)unstable[x]+=sample(motion,PW,clip((p[0]+.5)/8-.5,0,PW-1.01),
        clip((p[1]+.5)/8-.5,0,PH-1.01))/91;
    }
    return a;
  });
  const [dx,dy]=match(bands[0],bands[1],ring(unstable,20));
  const h=81,diff=new Float32Array(n*h),edge=new Float32Array(n*h);
  for(let y=-40;y<=40;y++){
    const f=fade(y);
    let la=0,lb=0;
    for(let x=0;x<n;x++){
      const i=(y+40)*n+x;
      const a=at(0,x-dx[x]*f,y-dy[x]*f),b=at(1,x+dx[x]*f,y+dy[x]*f);
      diff[i]=Math.abs(a-b);
      edge[i]=x?Math.abs(a-la)+Math.abs(b-lb):0;
      if(y>-40)edge[i]+=Math.abs(a-bands[0][x])+Math.abs(b-bands[1][x]);
      bands[0][x]=la=a;bands[1][x]=lb=b;
    }
  }
  const energy=blur(edge,n,4),cost=blur(diff,n,4),path=new Int16Array(n*h);
  let prev=new Float32Array(h).fill(1e5),next=new Float32Array(h),origin=0,lowest=Infinity;
  for(let x=0;x<n;x++){
    const c=energy[40*n+x]+cost[40*n+x];
    if(c<lowest){lowest=c;origin=x}
  }
  prev[40]=0;
  for(let k=0;k<n;k++){
    const x=(k+origin)%n;
    for(let j=0;j<h;j++){
      const i=j*n+x;
      let from=j,score=prev[j];
      if(j&&prev[j-1]+.02<score){from=j-1;score=prev[from]+.02}
      if(j<h-1&&prev[j+1]+.02<score){from=j+1;score=prev[from]+.02}
      next[j]=score+cost[i]+.16*energy[i]+.065*((j-40)/40)**2;
      path[i]=from;
    }
    [prev,next]=[next,prev];
  }
  let seam=new Float32Array(n),feather=new Float32Array(n);
  for(let k=n-1,j=40;k>=0;k--){
    const x=(k+origin)%n;
    seam[x]=j-40;
    feather[x]=5+36*Math.exp(-energy[j*n+x]*6);
    j=path[j*n+x];
  }
  return [dx,dy,ring(seam,5),ring(feather,6)];
}
function project(lenses,shift,motion,w){
  const h=w/2,n=w*h,xy=new Float32Array(n*2);
  const seam=new Uint8Array(n),mask=new Uint8Array(n),aux=[];
  const sin=new Float64Array(w),cos=new Float64Array(w),v=[0,0];
  for(let x=0;x<w;x++){
    const lon=((x+.5)/w-.5)*Math.PI*2;
    sin[x]=Math.sin(lon);cos[x]=Math.cos(lon);
  }
  let j=0,block;
  for(let row=0,i=0;row<h;row++){
    const lat=(.5-(row+.5)/h)*Math.PI,sl=Math.sin(lat),cl=Math.cos(lat);
    for(let x=0;x<w;x++,i++){
      const az=(Math.atan2(sl,-sin[x]*cl)*1680/Math.PI+3360)%3360;
      const y=Math.asin(clip(cos[x]*cl,-1,1))*1680/Math.PI;
      let side=+(y>=0),dx=0,dy=0,mix=0;
      if(Math.abs(y)<160){
        const k=az|0,k2=(k+1)%3360,u=az-k,f=fade(y);
        dx=(shift[0][k]*(1-u)+shift[0][k2]*u)*f;
        dy=(shift[1][k]*(1-u)+shift[1][k2]*u)*f;
        const d=y-shift[2][k]*(1-u)-shift[2][k2]*u;
        const t=shift[3][k]*(1-u)+shift[3][k2]*u;
        side=+(d>=0);
        mix=smooth(clip(.5-Math.abs(d)/t));
        if(Math.abs(d)<4100/w)seam[i]=255;
      }
      const sign=2*side-1;
      uv(lenses[side],az+sign*dx,840+y+sign*dy,v);
      xy[2*i]=clip(v[0],1,RAW-2.01);xy[2*i+1]=clip(v[1],1,HEIGHT-2.01);
      mask[i]=Math.round(255*sample(motion,PW,clip((v[0]+.5)/8-.5,0,PW-1.01),clip((v[1]+.5)/8-.5,0,PH-1.01)));
      if(mix>.00001){
        uv(lenses[1-side],az-sign*dx,840+y-sign*dy,v);
        if(j%65536===0){
          block={idx:new Uint32Array(65536),uv:new Float32Array(65536*3),len:0};aux.push(block);
        }
        let k=block.len++;
        block.idx[k]=i;block.uv[k*3]=clip(v[0],1,RAW-2.01);block.uv[k*3+1]=clip(v[1],1,HEIGHT-2.01);block.uv[k*3+2]=mix;
        j++;
      }
    }
  }
  return {xy,mask,seam,aux};
}

// Bayer-domain processing. Camera gains are applied only after merging.
function develop(packed,f,buf){
  const {raw,green,rgb}=buf;
  const black=f.black,w=RAW;
  for(let i=0,k=0;i<SIZE;i+=2,k+=3){
    raw[i]=Math.max(0,((packed[k]<<4)|(packed[k+1]>>4))-black);
    raw[i+1]=Math.max(0,(((packed[k+1]&15)<<8)|packed[k+2])-black);
  }
  green.set(raw);
  for(let y=2;y<HEIGHT-2;y++){
    for(let i=y*w+2+(y&1),end=y*w+w-2;i<end;i+=2){
      const x=raw[i-1]+raw[i+1], v=raw[i-w]+raw[i+w];
      const ddx=2*raw[i]-raw[i-2]-raw[i+2],ddy=2*raw[i]-raw[i-w*2]-raw[i+w*2];
      const gx=Math.abs(raw[i-1]-raw[i+1])+Math.abs(ddx)+6;
      const gy=Math.abs(raw[i-w]-raw[i+w])+Math.abs(ddy)+6;
      // Directional interpolation with a bounded second derivative term.
      const est=((x+ddx*.5)*gy+(v+ddy*.5)*gx)/((gx+gy)*2);
      green[i]=clip(Math.round(est),0,f.range);
    }
  }
  for(let y=1;y<HEIGHT-1;y++){
    const even=(y&1)===0;
    for(let x=1,i=y*w+1;x<w-1;x++,i++){
      const g=green[i],j=i*3;
      let r,b;
      if(((x+y)&1)===0){
        const c=g+(raw[i-w-1]+raw[i-w+1]+raw[i+w-1]+raw[i+w+1]-
          green[i-w-1]-green[i-w+1]-green[i+w-1]-green[i+w+1])*.25;
        r=even?raw[i]:c;b=even?c:raw[i];
      }else{
        const h=g+(raw[i-1]+raw[i+1]-green[i-1]-green[i+1])*.5;
        const v=g+(raw[i-w]+raw[i+w]-green[i-w]-green[i+w])*.5;
        r=even?h:v;b=even?v:h;
      }
      rgb[j]=clip(Math.round(r),0,f.range);rgb[j+1]=g;rgb[j+2]=clip(Math.round(b),0,f.range);
    }
  }
}
function interpolate(rgb,x,y,dst,j,mix){
  const i=x|0,k=y|0,u=x-i,v=y-k,a=(1-u)*(1-v),b=u*(1-v),c=(1-u)*v,d=u*v;
  let p=(i+k*RAW)*3;
  for(let t=0;t<3;t++,p++,j++){
    const q=rgb[p]*a+rgb[p+3]*b+rgb[p+21888]*c+rgb[p+21891]*d;
    dst[j]=Math.round(q*mix+dst[j]*(1-mix));
  }
}
function stitch(rgb,{xy,aux},dst){
  for(let i=0,j=0;i<xy.length;i+=2,j+=3)interpolate(rgb,xy[i],xy[i+1],dst,j,1);
  for(const block of aux){
    for(let t=0;t<block.len;t++){
      const k=t*3;
      interpolate(rgb,block.uv[k],block.uv[k+1],dst,block.idx[t]*3,block.uv[k+2]);
    }
  }
}
function merge(buf,map,f,w,first,anchor){
  const {image,weight,sensor,peak,ref}=buf,n=weight.length;
  const gain=Math.max(f.iso/80,1),strength=f.exposure/gain**1.08,noise=.018*gain**.45;
  const norm=1/(f.range*f.exposure);
  for(let i=0,j=0;i<n;i++,j+=3)peak[i]=Math.max(sensor[j],sensor[j+1],sensor[j+2]);
  let clipped=0;
  for(let i=0,j=0;i<n;i++,j+=3){
    const l=i%w===0?i+w-1:i-1,r=i%w===w-1?i-w+1:i+1;
    const top=i>=w?-w:0,bot=i<n-w?w:0;
    const max=Math.max(peak[l],peak[i],peak[r],peak[l+top],peak[i+top],peak[r+top],
      peak[l+bot],peak[i+bot],peak[r+bot]);
    const usable=smooth(clip((.94-max/f.range)/.22));
    if(first&&peak[i]>=f.range-2)clipped++;
    const signal=(sensor[j+1]*4+sensor[l*3+1]+sensor[r*3+1]+sensor[(i+top)*3+1]+sensor[(i+bot)*3+1])/(f.range*8);
    let add=strength*usable*(signal+.0002)/(signal+noise);
    if(first)add=Math.max(add,1e-10);
    const total=weight[i]+add,amt=add/total;
    weight[i]=total;
    for(let c=0;c<3;c++){
      const k=j+c;
      image[k]+=(sensor[k]*norm-image[k])*amt;
    }
    if(anchor&&map.mask[i]){
      map.mask[i]=Math.round(map.mask[i]*usable);
      ref[j]=sensor[j];ref[j+1]=sensor[j+1];ref[j+2]=sensor[j+2];
    }
  }
  return clipped/n;
}
// Compare signed fine detail at the same lens coordinates in successive
// exposures. Stable contrast survives normalisation, random noise seldom does.
// One measurement per 2 x 2 cell, with no second set of full-size RGB frames.
function measureDetail(buf,f,mask,w){
  const {sensor,peak,previous,detail}=buf;
  const h=w/2,offset=3*w*3,gain=Math.max(1,f.iso/80);
  const minSignal=f.range*.005*gain**.4,limit=.84*f.range;
  const norm=1/(f.range*f.exposure),noise2=16*gain**1.25;
  for(let y=4;y<h-4;y+=2)for(let x=4,i=y*w+4;x<w-4;x+=2,i+=2){
    const k=(y>>1)*(w>>1)+(x>>1),j=i*3+1;
    const prev=previous[k],g=sensor[j];
    previous[k]=0;
    if(mask[i]||g<minSignal||peak[i]>=limit||peak[i-3]>=limit||peak[i+3]>=limit||
       peak[i-3*w]>=limit||peak[i+3*w]>=limit)continue;
    const diff=g-.25*(sensor[j-9]+sensor[j+9]+sensor[j-offset]+sensor[j+offset]);
    if(diff*diff<1.6*(noise2+.19*g*gain))continue;
    const now=diff*norm;
    previous[k]=now;
    if(prev*now<=0)continue;
    const match=1-Math.abs(prev-now)/(Math.abs(prev)+Math.abs(now));
    detail[k]=Math.max(detail[k],Math.round(255*clip((match-.44)/.5)));
  }
}
async function stack(frames,guide,anchor,motion,w,m){
  const n=w*w/2;
  tell('Matching the lenses',.12);
  const lenses=frames[0].grids.map(lens);
  const shifts=alignment(lenses,guide,motion);
  tell('Building the spherical map',.17);
  const map=project(lenses,shifts,motion,w);
  const image=new Float32Array(3*n),ref=new Uint16Array(n*3);
  const previews=[];
  const buf={raw:new Uint16Array(SIZE),green:new Uint16Array(SIZE),rgb:new Uint16Array(3*SIZE),
    previous:new Float32Array(n/4),detail:new Uint8Array(n/4),
    sensor:new Uint16Array(3*n),peak:new Uint16Array(n),image,weight:new Float32Array(n),ref};
  let clipped=0;
  for(let i=0;i<frames.length;i++){
    const f=frames[i];
    tell('Developing RAW '+(i+1)+' of '+frames.length,.25+.62*i/frames.length);
    develop(await strip(f),f,buf);
    tell('Stitching exposure '+(i+1)+' of '+frames.length,.25+.62*(i+.48)/frames.length);
    stitch(buf.rgb,map,buf.sensor);
    const sat=merge(buf,map,f,w,i===0,i===anchor);
    measureDetail(buf,f,map.mask,w);
    previews.push(exposurePreview(buf.sensor,w,f,m,frames.length));
    if(!i)clipped=sat;
  }
  return {image,ref,clipped,seam:map.seam,mask:map.mask,previews,detail:buf.detail};
}
function developColour(raw,output,m,w,norm,mask=null){
  // Low-pass normalized chroma only. Retain the centre pixel's intensity.
  const h=w/2,chroma=new Float32Array(w*3*3),light=new Float32Array(w*3);
  const line=(y,t)=>{
    for(let x=0,j=y*w*3,k=t*w*3;x<w;x++,j+=3,k+=3){
      const v=.5*raw[j]+raw[j+1]+.5*raw[j+2];
      light[t*w+x]=v;
      const s=1/Math.max(1e-18,v);
      chroma[k]=raw[j]*s;chroma[k+1]=raw[j+1]*s;chroma[k+2]=raw[j+2]*s;
    }
  };
  line(0,0);line(0,2);
  const c=[0,0,0];
  for(let y=0;y<h;y++){
    const cur=y%3,above=(y+2)%3,below=(y+1)%3;
    if(y+1<h)line(y+1,below);
    else chroma.copyWithin(below*w*3,cur*w*3,(cur+1)*w*3);
    for(let x=0,i=y*w;x<w;x++,i++){
      if(mask&&!mask[i])continue;
      const j=i*3,t=light[cur*w+x]*norm;
      const l=x? -3:(w-1)*3,r=x===w-1?-(w-1)*3:3;
      for(let k=0;k<3;k++){
        const a=(above*w+x)*3+k,b=(cur*w+x)*3+k,d=(below*w+x)*3+k;
        c[k]=(chroma[a+l]+chroma[a+r]+chroma[d+l]+chroma[d+r]+
          1.5*(chroma[b+l]+chroma[b+r]+chroma[a]+chroma[d])+2*chroma[b])/12;
      }
      const f=t/Math.max(1e-6,c[0]*.5+c[1]+c[2]*.5);
      const amount=mask?mask[i]/255:1;
      for(let k=0;k<3;k++){
        const p=3*k;
        const value=Math.max(0,f*(m[p]*c[0]+m[p+1]*c[1]+m[p+2]*c[2]));
        output[j+k]=mask?output[j+k]*(1-amount)+value*amount:value;
      }
    }
  }
}
async function build(files,w){
  if(files.length<2||files.length>32)throw Error('Choose a folder with 2 to 32 bracketed Z1 files.');
  if(![2048,4096,6720,8192].includes(w))throw Error('Unsupported output resolution.');
  const frames=[];
  for(const file of files){
    try{frames.push(parseDng(file,await file.slice(0,1048576).arrayBuffer()))}
    catch(e){if(e instanceof RangeError)throw Error(file.name+' — truncated or unsupported camera metadata.');throw e}
  }
  frames.sort((a,b)=>a.nominal-b.nominal);
  if(frames.at(-1).nominal<frames[0].nominal*1.15)throw Error('Choose different exposures of the same scene.');
  for(const f of frames.slice(1))for(let i=0;i<2;i++){
    if(f.grids[i].some((v,j)=>v!==frames[0].grids[i][j]))throw Error('Different lens calibrations found. Use one camera per bracket.');
  }
  const {guide,anchor,motion}=await calibrate(frames);
  const m=colour(frames[frames.length>>1]);
  const {image,ref,clipped,seam,mask,detail,previews}=await stack(frames,guide,anchor,motion,w,m);
  tell('Applying the camera colour profile',.89);
  developColour(image,image,m,w,1);
  const alt=image.slice();
  developColour(ref,alt,m,w,1/(frames[anchor].range*frames[anchor].exposure),mask);
  tell('Preparing the comparison',.96);
  const levels=[];
  let changed=0,peak=0;
  for(let i=0;i<mask.length;i++){
    if(mask[i])changed++;
    peak=Math.max(peak,image[i*3],image[i*3+1],image[i*3+2]);
    if((i%w)%8===0&&((i/w|0)%8)===0)levels.push(.2126*image[3*i]+.7152*image[3*i+1]+.0722*image[3*i+2]);
  }
  if(!Number.isFinite(peak)||peak<=0)throw Error('No usable signal in the bracket.');
  const fixed=(80/8/3.5**2)/frames[0].nominal;
  const mid=quantile(levels),auto=mid>1e-6/frames.at(-1).exposure ? .18/mid : fixed;
  return {image,alt,mask,seam,detail,previews,w,h:w/2,peak,auto,fixed,clipped,changed:changed/mask.length,
    anchor:frames[anchor].file.name,exposures:frames.map(f=>f.exposure),stats:frames.map(f=>[f.file.name,f.t,f.iso,f.f])};
}

// OpenEXR v2, single-part scanline, uncompressed B/G/R FLOAT channels.
function exr(s,correct,gain){
  const out=[],enc=new TextEncoder(),str=t=>[...enc.encode(t),0];
  const int=x=>[x&255,(x>>>8)&255,(x>>>16)&255,(x>>>24)&255];
  const floats=(...xs)=>[...new Uint8Array(new Float32Array(xs).buffer)];
  const attr=(name,type,data)=>out.push(...str(name),...str(type),...int(data.length),...data);
  const w=s.w,h=s.h;
  out.push(...int(20000630),...int(2));
  attr('channels','chlist',[...['B','G','R'].flatMap(c=>[...str(c),...int(2),...int(0),...int(1),...int(1)]),0]);
  attr('compression','compression',[0]);
  for(const name of ['dataWindow','displayWindow'])attr(name,'box2i',[...int(0),...int(0),...int(w-1),...int(h-1)]);
  attr('lineOrder','lineOrder',[0]);
  attr('pixelAspectRatio','float',floats(1));
  attr('screenWindowCenter','v2f',floats(0,0));
  attr('screenWindowWidth','float',floats(1));
  attr('chromaticities','chromaticities',floats(.64,.33,.30,.60,.15,.06,.3127,.329));
  attr('envmap','envmap',[0]);
  attr('comments','string',enc.encode('THETA Z1 / linear sRGB D65 / relative radiance'));
  attr('z1Deghost','int',int(+correct));
  attr('z1Denoise','string',enc.encode(s.filter?.level||'off'));
  if(s.filter?.sample)attr('z1NoiseSample','string',enc.encode(JSON.stringify(s.filter.sample.rect)));
  attr('z1Frames','int',int(s.exposures.length));
  attr('z1Multiplier','float',floats(gain));
  attr('z1ClippedFraction','float',floats(s.clipped));
  attr('z1ReferenceFrame','string',enc.encode(s.anchor));
  attr('z1ExposureRatios','string',enc.encode(s.exposures.join(',')));
  out.push(0);
  const table=new Uint32Array(2*h),rowBytes=12*w+8;
  for(let i=0;i<h;i++)table[i*2]=out.length+table.byteLength+rowBytes*i;
  const pieces=[new Uint8Array(out),table],data=pixels(s,correct);
  for(let row=0;row<h;row+=64){
    const count=Math.min(h-row,64),block=new ArrayBuffer(count*rowBytes);
    const u=new Uint32Array(block),f=new Float32Array(block);
    for(let i=0,p=0;i<count;i++){
      const y=row+i;
      u[p++]=y;u[p++]=w*12;
      for(let c=2;c>=0;c--)for(let j=y*w*3+c,x=0;x<w;x++,j+=3)f[p++]=data[j]*gain;
    }
    pieces.push(block);
  }
  return new Blob(pieces,{type:'image/x-exr'});
}
const tone=new Uint8ClampedArray(65536);
for(let i=0;i<tone.length;i++){
  const x=8*(i/65535)**2,t=clip(x*(2.51*x+.03)/(x*(2.43*x+.59)+.14));
  tone[i]=255*(t<.0031308?12.92*t:1.055*t**(1/2.4)-.055);
}
function display(v){return tone[Math.min(65535,Math.sqrt(v*.125)*65535)|0]}
function pixels(s,correct){
  if(s.filter)return correct?s.filter.corrected:s.filter.standard;
  return correct?s.alt:s.image;
}
function viewport(s,req){
  const {x0,y0,scale,width,height,mask,seams,compare,correct,gain}=req;
  const left=new Uint8ClampedArray(width*height*4),right=compare?new Uint8ClampedArray(left.length):null;
  const taps=clip(Math.floor(1/scale),1,5),area=taps*taps;
  const isNoise=compare&&req.noiseView&&s.filter;
  const a=isNoise?(correct?s.alt:s.image):pixels(s,compare?false:correct);
  const b=pixels(s,isNoise?correct:true);
  for(let y=0,k=0;y<height;y++)for(let x=0;x<width;x++,k+=4){
    let r=0,g=0,bl=0,r2=0,g2=0,b2=0,m=0,line=0;
    for(let yy=0;yy<taps;yy++){
      const iy=clip(Math.floor(y0+(y+(yy+.5)/taps)/scale),0,s.h-1);
      for(let xx=0;xx<taps;xx++){
        const ix=clip(Math.floor(x0+(x+(xx+.5)/taps)/scale),0,s.w-1);
        const j=iy*s.w+ix,i=j*3;
        r+=a[i];g+=a[i+1];bl+=a[i+2];
        if(compare){r2+=b[i];g2+=b[i+1];b2+=b[i+2]}
        if(mask)m+=s.mask[j];
        if(seams)line|=s.seam[j];
      }
    }
    const alpha=m*.68/(255*area),f=gain/area;
    left[k]=line?63:display(r*f)*(1-alpha)+255*alpha;
    left[k+1]=line?255:display(g*f)*(1-alpha)+96*alpha;
    left[k+2]=line?210:display(bl*f)*(1-alpha)+38*alpha;
    left[k+3]=255;
    if(compare){
      right[k]=line?63:display(r2*f)*(1-alpha)+255*alpha;
      right[k+1]=line?255:display(g2*f)*(1-alpha)+96*alpha;
      right[k+2]=line?210:display(b2*f)*(1-alpha)+38*alpha;
      right[k+3]=255;
    }
  }
  return {left,right};
}
let scene=null,generation=0;
async function updateFilter(req){
  const task=++generation;
  const sample=req.rect?sampleNoise(scene,req.rect):null;
  const key=JSON.stringify([req.level,req.rect]);
  // Switching Off is instant. Keep the last result for A/B toggling.
  if(req.level==='off'){
    scene.cached=scene.filter||scene.cached;
    scene.filter=null;
  }else if(scene.cached?.key===key){
    scene.filter=scene.cached;
    scene.cached=null;
  }else if(scene.filter?.key!==key){
    scene.filter=null;
    scene.cached=null;
    const it=filterSteps(scene,req.level,sample);
    for(;;){
      if(task!==generation)return;
      const step=it.next();
      if(step.done){scene.filter=step.value;scene.filter.key=key;break}
      postMessage({type:'filterProgress',value:step.value,id:req.id});
      // The worker can service inspections or cancel between groups of rows.
      if(self.scheduler?.yield)await self.scheduler.yield();
      else await new Promise(resolve=>setTimeout(resolve,0));
    }
  }
  postMessage({type:'filtered',level:req.level,id:req.id});
}
self.onmessage=async({data:req})=>{
  try{
    if(req.type==='build'){
      scene=null;
      scene=await build(req.files,req.width);
      const {image,alt,mask,seam,detail,previews,...info}=scene;
      delete scene.previews;
      postMessage({type:'ready',info,previews},previews.flatMap(levels=>levels.map(l=>l.data.buffer)));
    }else if(req.type==='filter'&&scene){
      await updateFilter(req);
    }else if(req.type==='preview'&&scene){
      sendPreview(scene,req);
    }else if(req.type==='sample'&&scene){
      try{
        const sample=sampleNoise(scene,req.rect);
        postMessage({type:'sample',sample});
      }catch(e){postMessage({type:'sample',reason:e.message})}
    }else if(req.type==='view'&&scene){
      const {left,right}=viewport(scene,req);
      postMessage({type:'view',id:req.id,width:req.width,height:req.height,left,right},right?[left.buffer,right.buffer]:[left.buffer]);
    }else if(req.type==='export'&&scene){
      if(!Number.isFinite(req.gain)||req.gain<=0)throw Error('Invalid exposure.');
      const blob=exr(scene,req.correct,req.gain);
      postMessage({type:'file',blob});
    }
  }catch(e){postMessage({type:'error',message:e.message||String(e)})}
};
