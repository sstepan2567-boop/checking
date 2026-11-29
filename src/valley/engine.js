// Valley renderer: physically-based sky, volumetric clouds, CDLOD terrain, GPU grass,
// instanced LOD vegetation, reflective water, cascaded shadows, SSAO, god rays, TAA, bloom, ACES.
// Ported from the reference walk demo and integrated with the Taisho game loop.
import * as THREE from 'three';
import { clamp, lerp, smooth, rng, snoise, fbm, ridged, erosion, terrainH, normalAt, forestAt, meadowAt, riverX, cityMask, eastMask, paddyMask, inCity } from './terrain-math.js';

export function createValley(opts = {}) {
const renderer=new THREE.WebGLRenderer({canvas:opts.canvas,antialias:false,powerPreference:'high-performance'});
renderer.autoClear=false;renderer.sortObjects=false;
renderer.setPixelRatio(1);renderer.setSize(innerWidth,innerHeight);
let camera=opts.camera||new THREE.PerspectiveCamera(68,innerWidth/innerHeight,0.12,4200);
camera.rotation.order='YXZ';
const V3=()=>({value:new THREE.Vector3()}), F=v=>({value:v});
const U={uTime:F(0),uNight:F(0),uVP:F(new THREE.Matrix4()),uCam:V3(),uSunDir:V3(),uMoonDir:V3(),uLightDir:V3(),uLightCol:V3(),
  uAmbSky:V3(),uAmbGnd:V3(),uSunCol:V3(),uPlayer:V3(),uNoise:F(null),uSkyLUT:F(null),uHeight:F(null),uLeaf:F(null),
  uShadow0:F(null),uShadow1:F(null),uSM0:F(new THREE.Matrix4()),uSM1:F(new THREE.Matrix4()),uShTex:F(1/2048),uFogDen:F(0.0011),
  uFwd:V3(),uRight:V3(),uUp:V3(),uTan:F(new THREE.Vector2(1,1)),uJitter:F(new THREE.Vector2()),uPix:F(0.001),uClip:F(0),
  uGround:V3(),uCloudCov:F(1),uCloudA:F(null),uCloudB:F(null),uCloudMix:F(0),uIrr:F(null),uMatA:F(null),uMatN:F(null),uWaterTex:F(null),uMilky:F(null),uStarAngle:F(0)};
function material(vs,fs,extra={},opts={}){
  return new THREE.RawShaderMaterial(Object.assign({glslVersion:THREE.GLSL3,vertexShader:vs,fragmentShader:fs,uniforms:Object.assign({},U,extra)},opts));
}
function noiseTexture(){
  const S=256,d=new Uint8Array(S*S*4),r=rng(99);
  for(let c=0;c<4;c++){
    const grids=[8,16,32,64].map(n=>{const g=new Float32Array(n*n);for(let i=0;i<n*n;i++)g[i]=r();return{n,g};});
    for(let y=0;y<S;y++)for(let x=0;x<S;x++){
      let s=0,a=0.53;
      for(const{n,g}of grids){const fx=x/S*n,fy=y/S*n,ix=fx|0,iy=fy|0;let tx=fx-ix,ty=fy-iy;tx=tx*tx*(3-2*tx);ty=ty*ty*(3-2*ty);
        const a0=g[iy*n+ix],a1=g[iy*n+(ix+1)%n],b0=g[((iy+1)%n)*n+ix],b1=g[((iy+1)%n)*n+(ix+1)%n];
        s+=a*lerp(lerp(a0,a1,tx),lerp(b0,b1,tx),ty);a*=0.5;}
      d[(y*S+x)*4+c]=clamp(((s-0.5)*1.35+0.5)*255,0,255);
    }
  }
  return dataTex(d,S,true);
}
function dataTex(d,S,repeat){
  const t=new THREE.DataTexture(d,S,S,THREE.RGBAFormat,THREE.UnsignedByteType);
  t.wrapS=t.wrapT=repeat?THREE.RepeatWrapping:THREE.ClampToEdgeWrapping;
  t.magFilter=THREE.LinearFilter;t.minFilter=THREE.LinearMipmapLinearFilter;t.generateMipmaps=true;t.anisotropy=4;t.needsUpdate=true;return t;
}
/* ---------- Тайловый шум для текстур ---------- */
const HT=new Float32Array(65536),HT2=new Float32Array(65536);{const r=rng(2024);for(let i=0;i<65536;i++){HT[i]=r();HT2[i]=r();}}
function tnoise(x,y,px,py){const ix=Math.floor(x),iy=Math.floor(y);let fx=x-ix,fy=y-iy;fx=fx*fx*(3-2*fx);fy=fy*fy*(3-2*fy);
  const x0=((ix%px)+px)%px,y0=((iy%py)+py)%py,x1=(x0+1)%px,y1=(y0+1)%py;
  return lerp(lerp(HT[y0*256+x0],HT[y0*256+x1],fx),lerp(HT[y1*256+x0],HT[y1*256+x1],fx),fy);}
function tfbm(u,v,p,oct){let s=0,a=0.5,n=0;for(let i=0;i<oct;i++){s+=a*tnoise(u*p+i*17,v*p+i*31,p,p);n+=a;a*=0.55;p*=2;}return s/n;}
const WO=[0,0,0];
function tworley(x,y,px,py){const ix=Math.floor(x),iy=Math.floor(y);let f1=9,f2=9,id=0;
  for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){const cx=ix+i,cy=iy+j,k=((((cy%py)+py)%py)*256+(((cx%px)+px)%px));
    const dx=cx+HT[k]-x,dy=cy+HT2[k]-y,d=dx*dx+dy*dy;if(d<f1){f2=f1;f1=d;id=k;}else if(d<f2)f2=d;}
  WO[0]=Math.sqrt(f1);WO[1]=Math.sqrt(f2);WO[2]=id;return WO;}

/* ---------- PBR-материалы: 0 дёрн, 1 лесная почва, 2 скала, 3 песок и галька, 4 кора ---------- */
function materialTextures(){
  const S=512,L=5,A=new Uint8Array(S*S*4*L),N=new Uint8Array(S*S*4*L),r=rng(555);
  const cv=document.createElement('canvas');cv.width=cv.height=S;const g=cv.getContext('2d',{willReadFrequently:true});
  const wrap=(x,y,m,fn)=>{for(let ox=-1;ox<=1;ox++)for(let oy=-1;oy<=1;oy++){const X=x+ox*S,Y=y+oy*S;if(X>-m&&X<S+m&&Y>-m&&Y<S+m)fn(X,Y);}};
  const rgb=(a,k=1)=>`rgb(${clamp(a[0]*k,0,255)|0},${clamp(a[1]*k,0,255)|0},${clamp(a[2]*k,0,255)|0})`;
  const pick=a=>a[(r()*a.length)|0];
  const mottled=(c0,c1,p)=>{const im=g.createImageData(S,S);for(let y=0;y<S;y++)for(let x=0;x<S;x++){const n=smooth(0.3,0.7,tfbm(x/S,y/S,p,5)),k=(y*S+x)*4,gr=0.86+0.28*HT[(y&255)*256+(x&255)];for(let c=0;c<3;c++)im.data[k+c]=lerp(c0[c],c1[c],n)*gr;im.data[k+3]=255;}g.putImageData(im,0,0);};
  const albedo=[],height=[];
  const take=(layer,hfn)=>{const d=g.getImageData(0,0,S,S).data,h=new Float32Array(S*S);for(let i=0;i<S*S;i++){const l=(d[i*4]*.3+d[i*4+1]*.55+d[i*4+2]*.15)/255;h[i]=hfn?hfn(i,l):l;}albedo[layer]=d;height[layer]=h;};
  // 0: дёрн
  mottled([54,46,28],[92,78,46],7);g.lineCap='round';
  for(let i=0;i<11000;i++){const x=r()*S,y=r()*S,a=r()*6.283,len=7+r()*22,b=(r()-.5)*10,t=i/11000;
    const col=pick(r()<.14?[[176,155,92],[150,126,74]]:[[78,112,36],[98,132,44],[62,92,30],[118,142,52],[88,106,34]]);
    g.strokeStyle=rgb(col,0.6+0.65*t);g.lineWidth=1.2+r()*2.1;
    wrap(x,y,40,(X,Y)=>{g.beginPath();g.moveTo(X,Y);g.quadraticCurveTo(X+Math.cos(a)*len*.5-Math.sin(a)*b,Y+Math.sin(a)*len*.5+Math.cos(a)*b,X+Math.cos(a)*len,Y+Math.sin(a)*len);g.stroke();});}
  take(0);
  // 1: почва с камешками, листьями и веточками
  mottled([62,44,28],[112,84,54],6);
  const ell=(x,y,rx,ry,a,c)=>wrap(x,y,30,(X,Y)=>{g.fillStyle='rgba(20,12,6,.45)';g.beginPath();g.ellipse(X+2,Y+3,rx,ry,a,0,7);g.fill();const gr=g.createRadialGradient(X-rx*.35,Y-ry*.4,1,X,Y,Math.max(rx,ry));gr.addColorStop(0,rgb(c,1.25));gr.addColorStop(1,rgb(c,.72));g.fillStyle=gr;g.beginPath();g.ellipse(X,Y,rx,ry,a,0,7);g.fill();});
  for(let i=0;i<750;i++){const s=2+r()*r()*13;ell(r()*S,r()*S,s,s*(.55+r()*.4),r()*3,pick([[128,114,96],[100,90,78],[150,136,112]]));}
  for(let i=0;i<620;i++){const x=r()*S,y=r()*S,a=r()*6.283,l=7+r()*13,c=pick([[148,104,48],[122,82,38],[168,130,62],[96,70,40],[110,104,46]]);
    wrap(x,y,30,(X,Y)=>{g.save();g.translate(X,Y);g.rotate(a);g.fillStyle=rgb(c,.75+r()*.4);g.beginPath();g.moveTo(-l,0);g.quadraticCurveTo(0,-l*.62,l,0);g.quadraticCurveTo(0,l*.62,-l,0);g.fill();g.strokeStyle=rgb(c,.55);g.lineWidth=1;g.beginPath();g.moveTo(-l,0);g.lineTo(l,0);g.stroke();g.restore();});}
  for(let i=0;i<170;i++){const x=r()*S,y=r()*S,a=r()*6.283,l=15+r()*45;g.strokeStyle=rgb([96,70,46],.6+r()*.7);g.lineWidth=1+r()*2.4;wrap(x,y,70,(X,Y)=>{g.beginPath();g.moveTo(X,Y);g.lineTo(X+Math.cos(a)*l,Y+Math.sin(a)*l);g.stroke();});}
  take(1);
  // 2: скала  3: песок с галькой  4: кора
  for(const layer of[2,3,4]){const d=new Uint8Array(S*S*4),h=new Float32Array(S*S);
    for(let y=0;y<S;y++)for(let x=0;x<S;x++){const u=x/S,v=y/S,i=y*S+x,gr=HT[((y*3)&255)*256+((x*7)&255)];let c0,c1,c2,hh;
      if(layer===2){const wx=tfbm(u,v,4,4)-.5,wy=tfbm(u+.37,v+.71,4,4)-.5,big=tfbm(u+wx*.25,v+wy*.25,5,6);
        let w=tworley((u+wx*.12)*6,(v+wy*.12)*6,6,6);const cr=smooth(0,.085,w[1]-w[0]),blk=HT[w[2]];
        w=tworley((u+wy*.07)*19,(v+wx*.07)*19,19,19);const cr2=smooth(0,.12,w[1]-w[0]);
        const st=.5+.5*Math.sin((v+wx*.2+big*.12)*6.2831853*9);
        hh=clamp(big*.75+cr*.17+cr2*.07+blk*.13+st*.07-.12+gr*.025,0,1);
        const t=smooth(.32,.72,tfbm(u+wy*.3,v,7,5));c0=lerp(98,158,t);c1=lerp(94,141,t);c2=lerp(90,118,t);
        const k=(.78+.34*cr)*(.9+.14*cr2)*(.88+.2*blk)*(.93+.14*st)*(.9+.2*gr);c0*=k;c1*=k;c2*=k;
        const li=smooth(.6,.7,tfbm(u+.5,v+.2,11,5));c0=lerp(c0,150+30*gr,li*.65);c1=lerp(c1,154+30*gr,li*.65);c2=lerp(c2,108+20*gr,li*.65);
      }else if(layer===3){const n=tfbm(u,v,6,5),w=tworley(u*26,v*26,26,26),id=w[2],rad=.2+.34*HT2[(id*7)&65535],peb=HT[(id*13)&65535]<.4?smooth(rad,rad*.7,w[0]):0;
        const dome=peb*Math.sqrt(Math.max(0,1-(w[0]/rad)**2));
        hh=clamp(.25+n*.22+gr*.07+dome*.55,0,1);const k=.86+.28*gr;c0=lerp(150,192,n)*k;c1=lerp(128,166,n)*k;c2=lerp(96,128,n)*k;
        if(peb>0){const t=HT[(id*31)&65535],s=.75+.35*dome;c0=lerp(c0,lerp(90,170,t)*s,peb);c1=lerp(c1,lerp(86,156,t)*s,peb);c2=lerp(c2,lerp(82,138,t)*s,peb);}
      }else{const n=tfbm(u,v,8,4),w=tworley((u+(n-.5)*.09)*14,(v+(n-.5)*.05)*4,14,4),f=smooth(.02,.3,w[1]-w[0]),fine=tnoise(u*90,v*22,90,22);
        hh=clamp(f*.62+fine*.2+n*.2,0,1);const k=.48+.62*f+.25*(fine-.5);c0=150*k;c1=122*k;c2=98*k;}
      d[i*4]=clamp(c0,0,255);d[i*4+1]=clamp(c1,0,255);d[i*4+2]=clamp(c2,0,255);d[i*4+3]=255;h[i]=hh;}
    albedo[layer]=d;height[layer]=h;}
  const strength=[2.6,3.4,7.5,3.6,5.5],rough=[.82,.88,.74,.8,.9];
  const bl=new Float32Array(S*S),bl2=new Float32Array(S*S);
  for(let l=0;l<L;l++){const h=height[l],a=albedo[l],o=l*S*S*4;
    for(let pass=0;pass<2;pass++){const src=pass?bl:h,dst=pass?bl2:bl,step=pass?S:1;
      for(let q=0;q<S;q++){const at=i=>src[pass?((i&511)*S+q):(q*S+(i&511))];let sum=0;for(let i=-7;i<=7;i++)sum+=at(i);for(let i=0;i<S;i++){dst[pass?i*S+q:q*S+i]=sum/15;sum+=at(i+8)-at(i-7);}}}
    for(let y=0;y<S;y++)for(let x=0;x<S;x++){const i=y*S+x,k=o+i*4;
      const gx=(h[y*S+((x+1)&511)]-h[y*S+((x+511)&511)])*strength[l]*.5,gy=(h[((y+1)&511)*S+x]-h[((y+511)&511)*S+x])*strength[l]*.5,m=Math.hypot(gx,gy,1);
      A[k]=a[i*4];A[k+1]=a[i*4+1];A[k+2]=a[i*4+2];A[k+3]=h[i]*255;
      N[k]=(-gx/m*.5+.5)*255;N[k+1]=(-gy/m*.5+.5)*255;N[k+2]=rough[l]*255;N[k+3]=clamp(.82+(h[i]-bl2[i])*2.2,.3,1)*255;}}
  const mk=d=>{const t=new THREE.DataArrayTexture(d,S,S,L);t.format=THREE.RGBAFormat;t.type=THREE.UnsignedByteType;t.wrapS=t.wrapT=THREE.RepeatWrapping;t.magFilter=THREE.LinearFilter;t.minFilter=THREE.LinearMipmapLinearFilter;t.generateMipmaps=true;t.anisotropy=4;t.needsUpdate=true;return t;};
  return[mk(A),mk(N)];
}
/* ---------- Волны: сумма спектра (тайлится), B — ячеистый узор для каустики и пены ---------- */
function waterTexture(){
  const S=256,r=rng(808),W=[];for(let i=0;i<64;i++){const len=3+Math.pow(r(),1.4)*42,a=(r()-.5)*2.6+.6+(r()<.18?3.14:0);const kx=Math.round(Math.cos(a)*len),ky=Math.round(Math.sin(a)*len),l=Math.hypot(kx,ky)||1;W.push([kx,ky,Math.pow(l,-1.75)*(.5+r()),r()*6.283]);}
  const sx=new Float32Array(S*S),sy=new Float32Array(S*S),hh=new Float32Array(S*S);let rms=0;
  for(let y=0;y<S;y++)for(let x=0;x<S;x++){const i=y*S+x;let a=0,b=0,c=0;for(let w=0;w<64;w++){const q=W[w],ph=6.2831853*(q[0]*x+q[1]*y)/S+q[3],s=Math.sin(ph),co=Math.cos(ph),sharp=q[2]*(1+.35*co);a-=sharp*q[0]*s;b-=sharp*q[1]*s;c+=q[2]*co;}sx[i]=a;sy[i]=b;hh[i]=c;rms+=a*a+b*b;}
  const k=.27/Math.sqrt(rms/(2*S*S)),d=new Uint8Array(S*S*4);
  for(let y=0;y<S;y++)for(let x=0;x<S;x++){const i=y*S+x,u=x/S,v=y/S,wx=tfbm(u,v,5,3)-.5,w=tworley((u+wx*.16)*9,(v+(tfbm(u+.4,v,5,3)-.5)*.16)*9,9,9);
    d[i*4]=clamp((sx[i]*k*.5+.5)*255,0,255);d[i*4+1]=clamp((sy[i]*k*.5+.5)*255,0,255);d[i*4+2]=(1-smooth(0,.3,w[1]-w[0]))*255;d[i*4+3]=clamp((hh[i]*4+.5)*255,0,255);}
  return dataTex(d,S,true);
}
/* ---------- 3D-шум облаков (Перлин–Вёрли) ---------- */
function cloudNoise(){
  const S=64,d=new Uint8Array(S*S*S*4),r=rng(4242);
  const grid=p=>{const a=new Float32Array(p*p*p*3);for(let i=0;i<a.length;i++)a[i]=r();return{p,a};};
  const WG=[4,8,16,32].map(grid),VG=[4,8,16,32].map(grid);
  const worley=(x,y,z,G)=>{const p=G.p,a=G.a,X=x*p,Y=y*p,Z=z*p,ix=X|0,iy=Y|0,iz=Z|0;let best=9;
    for(let k=-1;k<=1;k++){const cz=iz+k,wz=(cz+p)%p;for(let j=-1;j<=1;j++){const cy=iy+j,wy=(cy+p)%p;for(let i=-1;i<=1;i++){const cx=ix+i,o=((wz*p+wy)*p+(cx+p)%p)*3,dx=cx+a[o]-X,dy=cy+a[o+1]-Y,dz=cz+a[o+2]-Z,q=dx*dx+dy*dy+dz*dz;if(q<best)best=q;}}}
    return 1-Math.min(1,Math.sqrt(best));};
  const value=(x,y,z,G)=>{const p=G.p,a=G.a,X=x*p,Y=y*p,Z=z*p,ix=X|0,iy=Y|0,iz=Z|0;let fx=X-ix,fy=Y-iy,fz=Z-iz;fx=fx*fx*(3-2*fx);fy=fy*fy*(3-2*fy);fz=fz*fz*(3-2*fz);
    const at=(i,j,k)=>a[((((iz+k)%p)*p+(iy+j)%p)*p+(ix+i)%p)*3];
    return lerp(lerp(lerp(at(0,0,0),at(1,0,0),fx),lerp(at(0,1,0),at(1,1,0),fx),fy),lerp(lerp(at(0,0,1),at(1,0,1),fx),lerp(at(0,1,1),at(1,1,1),fx),fy),fz);};
  for(let z=0;z<S;z++)for(let y=0;y<S;y++)for(let x=0;x<S;x++){const u=x/S,v=y/S,w=z/S,i=((z*S+y)*S+x)*4;
    const a=worley(u,v,w,WG[0]),b=worley(u,v,w,WG[1]),c=worley(u,v,w,WG[2]),e=worley(u,v,w,WG[3]);
    const per=clamp((value(u,v,w,VG[0])*.55+value(u,v,w,VG[1])*.28+value(u,v,w,VG[2])*.17-.5)*1.6+.5,0,1),wf=a*.625+b*.25+c*.125;
    d[i]=(wf+per*(1-wf))*255;d[i+1]=(b*.625+c*.25+e*.125)*255;d[i+2]=(c*.7+e*.3)*255;d[i+3]=per*255;}
  const t=new THREE.Data3DTexture(d,S,S,S);t.format=THREE.RGBAFormat;t.type=THREE.UnsignedByteType;t.wrapS=t.wrapT=t.wrapR=THREE.RepeatWrapping;t.magFilter=t.minFilter=THREE.LinearFilter;t.needsUpdate=true;return t;
}
/* ---------- Атлас листвы 2x2: 0 дуб, 1 ель, 2 мелколиственные, 3 папоротник ---------- */
function leafAtlas(){
  const S=2048,C=1024,cv=document.createElement('canvas');cv.width=cv.height=S;
  const g=cv.getContext('2d',{willReadFrequently:true}),r=rng(7);g.lineCap='round';
  const col=(c,k)=>`rgb(${clamp(c[0]*k,0,255)|0},${clamp(c[1]*k,0,255)|0},${clamp(c[2]*k,0,255)|0})`;
  const line=(x0,y0,x1,y1,w,c)=>{g.strokeStyle=c;g.lineWidth=w;g.beginPath();g.moveTo(x0,y0);g.lineTo(x1,y1);g.stroke();};
  const leaf=(x,y,a,l,w,k)=>{const q=r(),base=q<.07?[214,188,104]:q<.1?[176,130,88]:q<.45?[180,184,158]:[160,170,148];
    g.save();g.translate(x,y);g.rotate(a);
    const gr=g.createLinearGradient(0,-w,l*.5,w);gr.addColorStop(0,col(base,k*1.14));gr.addColorStop(.5,col(base,k));gr.addColorStop(1,col(base,k*.8));g.fillStyle=gr;
    g.beginPath();g.moveTo(0,0);g.bezierCurveTo(l*.15,-w*1.15,l*.65,-w*.9,l,0);g.bezierCurveTo(l*.65,w*.9,l*.15,w*1.15,0,0);g.fill();
    line(0,0,l*.9,0,2.2,col(base,k*1.32));g.lineWidth=1;for(let i=1;i<6;i++){const t=i/7*l;g.beginPath();g.moveTo(t,0);g.lineTo(t+l*.17,-w*.52*(1-i/8));g.moveTo(t,0);g.lineTo(t+l*.17,w*.52*(1-i/8));g.stroke();}
    g.restore();};
  const spray=(cx,cy,nT,nL,len,wid)=>{
    const tw=[];for(let i=0;i<nT;i++){const a=i/nT*6.283+r()*.6,R=270+r()*150,ex=cx+Math.cos(a)*R,ey=cy+Math.sin(a)*R,mx=cx+Math.cos(a+.35)*R*.5,my=cy+Math.sin(a+.35)*R*.5;
      g.strokeStyle=col([104,82,62],.7+r()*.3);g.lineWidth=7;g.beginPath();g.moveTo(cx,cy);g.quadraticCurveTo(mx,my,ex,ey);g.stroke();tw.push([cx,cy,mx,my,ex,ey]);}
    for(let i=0;i<nL;i++){const t=.2+.8*r(),q=tw[(r()*nT)|0],s=1-t,x=s*s*q[0]+2*s*t*q[2]+t*t*q[4],y=s*s*q[1]+2*s*t*q[3]+t*t*q[5];
      const dir=Math.atan2(q[5]-q[3],q[4]-q[2])+(r()<.5?-1:1)*(.45+r()*1.1),px=x+Math.cos(dir)*13,py=y+Math.sin(dir)*13,L=len*(.7+r()*.55);
      if(Math.hypot(px+Math.cos(dir)*L-cx,py+Math.sin(dir)*L-cy)>490)continue;
      line(x,y,px,py,2.4,col([120,112,80],.9));leaf(px,py,dir,L,wid*(.7+r()*.5),.62+.5*(i/nL)+r()*.14);}};
  spray(512,512,9,230,92,31);
  // ель
  g.save();g.translate(C,0);
  const needles=(x0,y0,x1,y1,n,L)=>{const a=Math.atan2(y1-y0,x1-x0);for(let i=0;i<n;i++){const t=i/n,x=lerp(x0,x1,t),y=lerp(y0,y1,t),side=i&1?1:-1,na=a+side*(.55+r()*.65),l=L*(.65+r()*.6)*(1-t*.35);line(x,y,x+Math.cos(na)*l,y+Math.sin(na)*l,4.2,col(r()<.06?[190,170,110]:[158,176,150],.6+r()*.6));}line(x0,y0,x1,y1,5,col([112,86,62],.8));};
  for(let b=0;b<13;b++){const t=b/13,y=930-t*800,len=430*(1-t*.78)*(.8+r()*.3);for(const s of[-1,1]){const ex=512+s*len,ey=y-len*.16+r()*40;needles(512,y,ex,ey,Math.round(len*.33),46);
    for(let k=1;k<4;k++){const q=k/4,bx=lerp(512,ex,q),by=lerp(y,ey,q),sl=len*.34*(1-q*.4);needles(bx,by,bx+s*sl*.75,by+(k&1?-1:1)*sl*.55,Math.round(sl*.3),32);}}}
  needles(512,990,512,40,170,52);g.restore();
  g.save();g.translate(0,C);spray(512,512,12,330,62,24);g.restore();
  // папоротник
  g.save();g.translate(C,C);line(512,1010,512,40,13,col([138,150,100],.9));
  for(let i=0;i<24;i++){const t=i/24,y=955-t*880,len=330*(1-t*.85)*(.45+.55*smooth(0,.22,t));
    for(const s of[-1,1]){const ex=512+s*len,ey=y-len*.2;line(512,y,ex,ey,4,col([150,164,112],.85));const n=Math.max(4,Math.round(len/22));
      for(let k=0;k<n;k++){const q=(k+.6)/n,x=lerp(512,ex,q),yy=lerp(y,ey,q),a=Math.atan2(ey-y,ex-512);for(const z of[-1,1])leaf(x,yy,a+z*.95,46*(1-q*.65),12*(1-q*.5),.75+r()*.35);}
      leaf(ex,ey,Math.atan2(ey-y,ex-512),30,7,1);}}
  g.restore();
  const img=g.getImageData(0,0,S,S).data;
  // ручные mip-уровни с сохранением покрытия альфы: крона не «редеет» вдали
  let cur=new Uint8Array(img.length);cur.set(img);
  const avg=[165,170,145];for(let i=0;i<cur.length;i+=4)if(cur[i+3]<140){cur[i]=avg[0];cur[i+1]=avg[1];cur[i+2]=avg[2];}
  const coverage=(d,w,cx,cy,hw,s)=>{let n=0;for(let y=0;y<hw;y++)for(let x=0;x<hw;x++)if(d[((cy*hw+y)*w+cx*hw+x)*4+3]*s>127)n++;return n/(hw*hw);};
  const base=[0,1,2,3].map(c=>coverage(cur,S,c&1,c>>1,C,1));
  const mips=[{data:cur,width:S,height:S}];
  for(let w=S>>1;w>=1;w>>=1){const nd=new Uint8Array(w*w*4),pw=w*2;
    for(let y=0;y<w;y++)for(let x=0;x<w;x++){let R=0,G=0,B=0,a=0,ws=0;for(let j=0;j<2;j++)for(let i=0;i<2;i++){const k=((y*2+j)*pw+x*2+i)*4,q=cur[k+3]+1;R+=cur[k]*q;G+=cur[k+1]*q;B+=cur[k+2]*q;ws+=q;a+=cur[k+3];}
      const k=(y*w+x)*4;nd[k]=R/ws;nd[k+1]=G/ws;nd[k+2]=B/ws;nd[k+3]=a/4;}
    cur=nd;const out=new Uint8Array(nd);
    if(w>=8){const hw=w>>1;for(let c=0;c<4;c++){let lo=.5,hi=5;for(let it=0;it<9;it++){const m=(lo+hi)/2;if(coverage(nd,w,c&1,c>>1,hw,m)>base[c])hi=m;else lo=m;}
      for(let y=0;y<hw;y++)for(let x=0;x<hw;x++){const k=(((c>>1)*hw+y)*w+(c&1)*hw+x)*4+3;out[k]=Math.min(255,nd[k]*lo);}}}
    mips.push({data:out,width:w,height:w});}
  const t=new THREE.DataTexture(mips[0].data,S,S,THREE.RGBAFormat,THREE.UnsignedByteType);
  t.mipmaps=mips;t.generateMipmaps=false;t.magFilter=THREE.LinearFilter;t.minFilter=THREE.LinearMipmapLinearFilter;t.anisotropy=4;t.needsUpdate=true;return t;
}
U.uNoise.value=noiseTexture();U.uLeaf.value=leafAtlas();U.uWaterTex.value=waterTexture();
[U.uMatA.value,U.uMatN.value]=materialTextures();
const cloud3D=cloudNoise();
const HN=256,HC=0.75;
const hData=new Float32Array(HN*HN*4);
const hTex=new THREE.DataTexture(hData,HN,HN,THREE.RGBAFormat,THREE.FloatType);
hTex.magFilter=hTex.minFilter=THREE.NearestFilter;hTex.needsUpdate=true;U.uHeight.value=hTex;
const tmpN=[0,1,0];
function hCell(i,j){
  const x=i*HC,z=j*HC,k=((j&255)*HN+(i&255))*4,h=terrainH(x,z);
  let dens=0;
  if(h>0.22&&h<75){const hx=terrainH(x+1,z),hz=terrainH(x,z+1),sl=Math.hypot(hx-h,hz-h);
    const m=meadowAt(x,z),f=forestAt(x,z);
    dens=smooth(0.22,0.75,h)*(1-smooth(0.55,0.95,sl))*(1-smooth(55,75,h))*clamp(0.92+m*0.3,0.35,1)*(1-0.45*smooth(0.25,0.7,f))*smooth(-1.25,-0.8,snoise(x*0.055,z*0.055))*(1-cityMask(x,z))*(1-eastMask(x,z)*0.9)*(1-paddyMask(x,z));}
  hData[k]=h;hData[k+1]=dens;hData[k+2]=meadowAt(x*0.6+70,z*0.6);hData[k+3]=1;
}
let hcx=0,hcz=0;
function fillHeightRow(r){for(let i=-128;i<128;i++)hCell(hcx+i,hcz+r-128);}
function updateHeightMap(px,pz){
  const tx=Math.round(px/HC),tz=Math.round(pz/HC);let n=0,dirty=false;
  while(hcx!==tx&&n<3){const s=Math.sign(tx-hcx),col=s>0?hcx+128:hcx-129;hcx+=s;for(let j=-128;j<128;j++)hCell(col,hcz+j);n++;dirty=true;}
  n=0;while(hcz!==tz&&n<3){const s=Math.sign(tz-hcz),row=s>0?hcz+128:hcz-129;hcz+=s;for(let i=-128;i<128;i++)hCell(hcx+i,row);n++;dirty=true;}
  if(dirty)hTex.needsUpdate=true;
}
const COMMON=`
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D; precision highp sampler2DArray;
uniform float uTime,uNight,uShTex,uFogDen,uPix,uClip,uCloudCov;
uniform mat4 uVP,uSM0,uSM1;
uniform vec3 uCam,uSunDir,uMoonDir,uLightDir,uLightCol,uAmbSky,uAmbGnd,uSunCol,uPlayer,uFwd,uRight,uUp,uGround;
uniform vec2 uTan,uJitter;
uniform sampler2D uNoise,uSkyLUT,uShadow0,uShadow1,uIrr,uWaterTex;
const float PI=3.14159265;
vec4 N4(vec2 p){return texture(uNoise,p);}
vec2 skyUV(vec3 d){float el=asin(clamp(d.y,-1.,1.));return vec2(atan(d.z,d.x)/6.2831853+.5,.5+.5*sign(el)*sqrt(abs(el)/1.5707963));}
vec3 skyColor(vec3 d){return textureLod(uSkyLUT,skyUV(d),0.).rgb;}
float ign(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
float h12(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
vec2 h22(vec2 p){vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));q+=dot(q,q.yzx+33.33);return fract((q.xx+q.yz)*q.zy);}
float cloudCoverage(vec2 xz){
  float w=textureLod(uNoise,xz*.000055+vec2(.13,.41),0.).r*.66+textureLod(uNoise,xz*.00019+vec2(.57,.09),0.).g*.34;
  return smoothstep(.49,.725,w)*uCloudCov;
}
float cloudShadow(vec3 p){vec2 q=p.xz+uLightDir.xz/max(uLightDir.y,.2)*(1150.-p.y)+uTime*vec2(7.,2.8);return 1.-.5*smoothstep(.25,.8,cloudCoverage(q));}
// диффузное освещение от всего небосвода (карта облучённости считается из неба)
vec3 ambientAt(vec3 n){return textureLod(uIrr,skyUV(n),0.).rgb*1.12+vec3(.017,.030,.058)*uNight*(.6+.4*n.y);}
vec3 specGGX(vec3 n,vec3 v,vec3 l,float rough,float f0){
  float nl=max(dot(n,l),0.);if(nl<=0.)return vec3(0);
  vec3 h=normalize(v+l);float nh=max(dot(n,h),0.),nv=max(dot(n,v),.02),a=rough*rough,a2=a*a,q=nh*nh*(a2-1.)+1.;
  float D=a2/(PI*q*q),k=a*.5,G=.25/((nv*(1.-k)+k)*(nl*(1.-k)+k)),F=f0+(1.-f0)*pow(1.-max(dot(v,h),0.),5.);
  return uLightCol*min(D*G*F*nl*PI,60.);
}
vec3 meadowColor(vec2 p){
  float a=N4(p*.011).r,b=N4(p*.047+.37).g,c=N4(p*.0041+.71).b,d=N4(p*.19+.11).a;
  vec3 col=mix(vec3(.030,.072,.012),vec3(.098,.150,.026),smoothstep(.3,.7,a));
  col=mix(col,vec3(.215,.180,.058),smoothstep(.5,.77,c)*.72);
  return col*(.76+.34*b+.14*d);
}
vec3 windAt(vec2 p){
  float gust=textureLod(uNoise,p*.014-uTime*vec2(.045,.018),0.).r;
  float wave=sin(dot(p,vec2(.21,.09))-uTime*1.9+gust*5.);
  float fl=sin(uTime*3.7+p.x*1.7+p.y*2.3);
  float s=smoothstep(.35,.75,gust);
  return vec3(.92,0.,.39)*(.07+.31*s+.065*wave+.022*fl);
}
// воздушная перспектива (вдали синее) + высотный туман, утренняя дымка над водой
vec3 applyFog(vec3 col,vec3 wp){
  vec3 v=wp-uCam;float d=length(v);vec3 dir=v/d;
  float k=.055*v.y;float hf=exp(-.055*max(uCam.y-1.,0.))*(abs(k)>.001?(1.-exp(-k))/k:1.);
  vec3 ext=exp(-max(d-30.,0.)*vec3(.00021,.00037,.00064));
  vec3 hz=skyColor(normalize(vec3(dir.x,.055,dir.z)));
  vec3 blue=skyColor(normalize(vec3(dir.x,.38,dir.z)));
  col=col*ext+mix(hz,blue*1.2,.6)*(1.-ext);
  float patchN=.55+.9*textureLod(uNoise,wp.xz*.0035+uTime*.003,0.).g;
  float f=1.-exp(-d*clamp(hf,0.,2.5)*uFogDen*patchN);
  float mu=max(dot(dir,uSunDir),0.);
  return mix(col,mix(hz,blue,.25)*.92+uSunCol*(pow(mu,8.)*.028),clamp(f,0.,.8));
}
`;
const SHADOWLIB=`
const vec2 PD[8]=vec2[8](vec2(-.61,.62),vec2(.17,-.04),vec2(-.29,-.66),vec2(.65,.47),vec2(.76,-.52),vec2(-.88,-.11),vec2(.05,.89),vec2(.18,-.94));
float pcf(sampler2D m,vec3 p,float bias,float rad){
  float a=ign(gl_FragCoord.xy+fract(uTime*7.31)*61.)*6.283;mat2 R=mat2(cos(a),sin(a),-sin(a),cos(a));float s=0.;
  for(int i=0;i<8;i++)s+=step(p.z-bias,textureLod(m,p.xy+R*PD[i]*rad*uShTex,0.).r);
  return s/8.;
}
float shadowAt(vec3 wp,vec3 n){
  vec3 q=wp+n*.07;
  vec3 a=(uSM0*vec4(q,1.)).xyz*.5+.5;
  float cs=cloudShadow(wp);
  if(all(greaterThan(a,vec3(.02)))&&all(lessThan(a,vec3(.98))))return pcf(uShadow0,a,.0006,2.3)*cs;
  vec3 b=(uSM1*vec4(wp+n*.35,1.)).xyz*.5+.5;
  if(all(greaterThan(b,vec3(.01)))&&all(lessThan(b,vec3(.99))))return mix(pcf(uShadow1,b,.0012,1.7),1.,smoothstep(.4,.49,max(abs(b.x-.5),abs(b.y-.5))))*cs;
  return cs;
}
`;
const HEIGHTGLSL=`
uniform sampler2D uHeight;
vec4 heightAt(vec2 p){
  vec2 g=p/${HC.toFixed(4)};ivec2 i=ivec2(floor(g));vec2 f=g-floor(g);
  vec4 a=texelFetch(uHeight,i&255,0),b=texelFetch(uHeight,(i+ivec2(1,0))&255,0),c=texelFetch(uHeight,(i+ivec2(0,1))&255,0),d=texelFetch(uHeight,(i+1)&255,0);
  return mix(mix(a,b,f.x),mix(c,d,f.x),f.y);
}
`;
const OUT=`out vec4 fragColor;`+SHADOWLIB;
const terrainVS=COMMON+`
in vec3 position; in vec3 normal; in vec4 aMorph; in float aRange;
out vec3 vP; out vec3 vN;
void main(){
  float k=smoothstep(aRange*.72,aRange,distance(position.xz,uCam.xz));
  vP=vec3(position.x,mix(position.y,aMorph.w,k),position.z);
  vN=mix(normal,aMorph.xyz,k);
  gl_Position=uVP*vec4(vP,1.);
}`;
const terrainFS=COMMON+OUT+`
uniform sampler2DArray uMatA,uMatN;
in vec3 vP; in vec3 vN;
vec3 gDx,gDy;
vec4 TA(vec2 uv,vec2 dx,vec2 dy,float l){return textureGrad(uMatA,vec3(uv,l),dx,dy);}
vec4 TN(vec2 uv,vec2 dx,vec2 dy,float l){return textureGrad(uMatN,vec3(uv,l),dx,dy);}
// плоская проекция в двух масштабах с поворотом — повторов не видно
void planar(float layer,float sc,float mx,out vec4 alb,out vec4 nr){
  mat2 R=mat2(.8,.6,-.6,.8);vec2 u1=vP.xz*sc,u2=R*vP.xz*sc*.237+.37;
  vec4 a1=TA(u1,gDx.xz*sc,gDy.xz*sc,layer),a2=TA(u2,R*gDx.xz*sc*.237,R*gDy.xz*sc*.237,layer);
  vec4 n1=TN(u1,gDx.xz*sc,gDy.xz*sc,layer),n2=TN(u2,R*gDx.xz*sc*.237,R*gDy.xz*sc*.237,layer);
  vec2 t2=transpose(R)*(n2.rg*2.-1.);
  alb=vec4(mix(a1.rgb*a1.rgb,a2.rgb*a2.rgb,mx),mix(a1.a,a2.a,mx));
  nr=vec4(mix(n1.rg*2.-1.,t2,mx),mix(n1.b,n2.b,mx),mix(n1.a,n2.a,mx));
}
// triplanar для скал: цвет и нормали
void triRock(float sc,vec3 w,vec3 n,out vec3 alb,out vec3 pert,out float ao){
  vec2 ux=vP.zy*sc,uy=vP.xz*sc,uz=vP.xy*sc;
  vec4 ax=TA(ux,gDx.zy*sc,gDy.zy*sc,2.),ay=TA(uy,gDx.xz*sc,gDy.xz*sc,2.),az=TA(uz,gDx.xy*sc,gDy.xy*sc,2.);
  vec4 nx=TN(ux,gDx.zy*sc,gDy.zy*sc,2.),ny=TN(uy,gDx.xz*sc,gDy.xz*sc,2.),nz=TN(uz,gDx.xy*sc,gDy.xy*sc,2.);
  alb=ax.rgb*ax.rgb*w.x+ay.rgb*ay.rgb*w.y+az.rgb*az.rgb*w.z;
  vec2 tx=nx.rg*2.-1.,ty=ny.rg*2.-1.,tz=nz.rg*2.-1.;
  pert=vec3(0.,tx.y,tx.x)*w.x+vec3(ty.x,0.,ty.y)*w.y+vec3(tz.x,tz.y,0.)*w.z;
  ao=nx.a*w.x+ny.a*w.y+nz.a*w.z;
}
void main(){
  if(uClip>.5&&vP.y<-.05)discard;
  gDx=dFdx(vP);gDy=dFdy(vP);
  vec3 gn=normalize(vN);float dist=distance(vP,uCam);vec3 V=normalize(uCam-vP);
  float n1=N4(vP.xz*.031).r,n2=N4(vP.xz*.23).g,n3=N4(vP.xz*1.7).b,mx=.28+.44*smoothstep(.35,.65,N4(vP.xz*.061+.3).a);
  mx=mix(mx,1.,smoothstep(25.,110.,dist));
  // дёрн
  vec4 ga,gnr;planar(0.,.43,mx,ga,gnr);
  float lum=dot(ga.rgb,vec3(.3,.55,.15));
  vec3 col=mix(meadowColor(vP.xz)*(.3+8.2*lum),ga.rgb*1.15,.22);
  col*=mix(.8,1.08,smoothstep(15.,70.,dist));
  vec2 tn=gnr.rg;float rough=gnr.b,cav=gnr.a;
  // почва и лесная подстилка (смешивание по высоте)
  float forestFloor=smoothstep(.56,.7,N4(vP.xz*.0095).g);
  float soil=max(smoothstep(.64,.82,N4(vP.xz*.017+.21).a+(n2-.5)*.12)*.8,forestFloor*.55);
  if(soil>.002){vec4 sa,sn;planar(1.,.38,mx*.8,sa,sn);
    float b=smoothstep(-.14,.14,(soil+sa.a*.55)-(1.-soil+ga.a*.55));
    col=mix(col,sa.rgb*vec3(.66,.70,.62),b);tn=mix(tn,sn.rg,b);rough=mix(rough,sn.b,b);cav=mix(cav,sn.a,b);}
  // дальний лесной покров
  float farForest=smoothstep(120.,320.,dist)*forestFloor;
  col=mix(col,vec3(.018,.045,.014)*(.45+1.1*n2),farForest*.75);
  // песок и галька у воды
  float sandW=1.-smoothstep(.16,.72,vP.y+(n2-.5)*.45+(n3-.5)*.1);
  if(sandW>.002){vec4 sa,sn;planar(3.,.52,mx*.7,sa,sn);
    float b=smoothstep(-.18,.18,sandW*1.7-.85+(sa.a-.5)*.5);
    col=mix(col,sa.rgb*.82,b);tn=mix(tn,sn.rg,b);rough=mix(rough,sn.b,b);cav=mix(cav,sn.a,b);}
  vec3 n=normalize(gn+vec3(tn.x,0.,tn.y)*(1.-smoothstep(60.,200.,dist)*.7));
  // скалы
  float slope=1.-gn.y+(n1-.5)*.15;
  float rockW=max(smoothstep(.15,.27,slope),smoothstep(60.,98.,vP.y+(n1-.5)*42.));
  vec3 w=pow(abs(gn),vec3(4.));w/=w.x+w.y+w.z;
  if(rockW>.002){
    vec3 a0,p0,a1,p1,a2,p2;float o0,o1,o2;
    triRock(.19,w,gn,a0,p0,o0);triRock(.037,w,gn,a1,p1,o1);triRock(.0085,w,gn,a2,p2,o2);
    float far=smoothstep(40.,260.,dist);
    vec3 rock=mix(a0,a1,.4+.45*far)*(.35+2.7*dot(a2,vec3(.33)))*.92;
    float band=textureLod(uNoise,vec2(vP.y*.0125+n1*.35+N4(vP.xz*.004).r*.5,.5),0.).g;
    rock*=mix(vec3(.72,.7,.72),vec3(1.2,1.07,.94),smoothstep(.32,.68,band));
    vec3 rn=normalize(gn+p0*1.25*(1.-far)+p1*1.35+p2*1.5);
    float moss=smoothstep(.52,.72,N4(vP.xz*.09+vP.y*.03).r)*smoothstep(.6,.86,rn.y)*(1.-smoothstep(55.,90.,vP.y));
    rock=mix(rock,meadowColor(vP.xz)*.8,moss);
    float hb=smoothstep(.15,.85,rockW+(o0-.75)*.5);
    col=mix(col,rock,hb);n=normalize(mix(n,rn,hb));cav=mix(cav,o0*mix(1.,o1,.7),hb);rough=mix(rough,.72,hb);
  }
  // снег
  float snow=smoothstep(86.,112.,vP.y+(N4(vP.xz*.009).r-.5)*70.+(n2-.5)*8.)*smoothstep(.5,.74,mix(gn.y,n.y,.55)+(n2-.5)*.16);
  col=mix(col,vec3(.72,.77,.84)*(.93+.14*n3),snow);n=normalize(mix(n,gn,snow*.7));rough=mix(rough,.55,snow);cav=mix(cav,1.,snow);
  // мокрая кромка берега
  float wet=(1.-smoothstep(.03,.24+n1*.16,vP.y))*(1.-rockW*.4);
  col*=mix(1.,.5,wet);rough=mix(rough,.16,wet*.9*smoothstep(-.02,.05,vP.y));
  float sh=shadowAt(vP,gn);
  float ndl=max(dot(n,uLightDir),0.);
  vec3 c=col*(uLightCol*ndl*sh+ambientAt(n)*cav);
  c+=specGGX(n,V,uLightDir,rough,.03)*sh*cav;
  c+=ambientAt(reflect(-V,n))*pow(1.-max(dot(n,V),0.),5.)*(1.-rough)*.35*wet;
  if(snow>.01)c+=uLightCol*step(.988,h12(floor(vP.xz*60.)))*snow*sh*.5*(1.-smoothstep(5.,30.,dist));
  if(vP.y<0.){
    float depth=-vP.y;
    c*=mix(vec3(1.),vec3(.62,.82,.78),min(depth,1.));
    float a=texture(uWaterTex,vP.xz*.17+uTime*vec2(.017,.011)).b,b=texture(uWaterTex,vP.xz.yx*.21-uTime*vec2(.013,.019)).b;
    c+=col*uLightCol*pow(min(a,b),2.)*sh*2.6*exp(-depth*1.1)*smoothstep(0.,.15,depth);
  }
  fragColor=vec4(applyFog(c,vP),1.);
}`;
const terrainMat=material(terrainVS,terrainFS,{uMatA:U.uMatA,uMatN:U.uMatN},{side:THREE.DoubleSide});
const terrainDepthMat=material(terrainVS,`precision highp float;out vec4 o;void main(){o=vec4(1.);}`,{}, {side:THREE.DoubleSide});

/* ---------- Чанки: квадродерево (CDLOD), геоморфинг, генерация по частям ---------- */
const SEG=48,ROOT=512,MAXL=3,RANGE=1.4;
const scene=new THREE.Scene(), chunks=new Map(), pending=new Map(), shown=[];
let job=null,frameNo=0;
const terrainIndex=(()=>{const V=SEG+1,idx=[];
  for(let j=0;j<SEG;j++)for(let i=0;i<SEG;i++){const a=j*V+i,b=a+1,c=a+V,d=c+1;idx.push(a,c,b,b,c,d);}
  const ring=[];for(let i=0;i<SEG;i++)ring.push(i);for(let j=0;j<SEG;j++)ring.push(j*V+SEG);for(let i=SEG;i>0;i--)ring.push(SEG*V+i);for(let j=SEG;j>0;j--)ring.push(j*V);
  const base=V*V;for(let k=0;k<ring.length;k++){const a=ring[k],b=ring[(k+1)%ring.length],c=base+k,d=base+(k+1)%ring.length;idx.push(a,b,c,b,d,c);}
  return{ring,array:new Uint16Array(idx)};})();
const keyOf=(l,x,z)=>((l*100003+x+50000)*100003)+z+50000;
function*buildChunk(l,ix,iz){
  const size=ROOT/(1<<(MAXL-l)),st=size/SEG,W=SEG+5,x0=ix*size,z0=iz*size,H=new Float32Array(W*W);
  for(let j=0;j<W;j++){for(let i=0;i<W;i++)H[j*W+i]=terrainH(x0+(i-2)*st,z0+(j-2)*st);if(j%4===3)yield;}
  const h=(i,j)=>H[(j+2)*W+i+2];
  const V=SEG+1,count=V*V+terrainIndex.ring.length;
  const pos=new Float32Array(count*3),nor=new Float32Array(count*3),mor=new Float32Array(count*4),ran=new Float32Array(count);
  const range=l===MAXL?1e9:size*2*RANGE;
  const coarse=(i,j)=>{const a=i&1,b=j&1;return a&&b?(h(i+1,j-1)+h(i-1,j+1))/2:a?(h(i-1,j)+h(i+1,j))/2:b?(h(i,j-1)+h(i,j+1))/2:h(i,j);};
  const nrm=(i,j,e,o)=>{const a=Math.max(i-e,-2),b=Math.min(i+e,SEG+2),c=Math.max(j-e,-2),d=Math.min(j+e,SEG+2);
    const gx=(h(b,j)-h(a,j))/((b-a)*st),gz=(h(i,d)-h(i,c))/((d-c)*st),m=Math.hypot(gx,1,gz);o[0]=-gx/m;o[1]=1/m;o[2]=-gz/m;};
  const n0=[0,0,0],n1=[0,0,0];let minY=1e9,maxY=-1e9;
  for(let j=0;j<V;j++)for(let i=0;i<V;i++){const k=j*V+i,y=h(i,j);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
    pos[k*3]=x0+i*st;pos[k*3+1]=y;pos[k*3+2]=z0+j*st;nrm(i,j,1,n0);nrm(i,j,2,n1);nor.set(n0,k*3);mor.set(n1,k*4);mor[k*4+3]=coarse(i,j);ran[k]=range;}
  terrainIndex.ring.forEach((s,k)=>{const d=V*V+k,drop=size*0.03+0.5;pos.set(pos.subarray(s*3,s*3+3),d*3);pos[d*3+1]-=drop;nor.set(nor.subarray(s*3,s*3+3),d*3);mor.set(mor.subarray(s*4,s*4+4),d*4);mor[d*4+3]-=drop;ran[d]=range;});
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.BufferAttribute(pos,3));g.setAttribute('normal',new THREE.BufferAttribute(nor,3));
  g.setAttribute('aMorph',new THREE.BufferAttribute(mor,4));g.setAttribute('aRange',new THREE.BufferAttribute(ran,1));g.setIndex(new THREE.BufferAttribute(terrainIndex.array,1));
  const mesh=new THREE.Mesh(g,terrainMat);mesh.frustumCulled=false;mesh.visible=false;scene.add(mesh);
  const cy=(minY+maxY)/2;
  return{mesh,minY,used:frameNo,cx:x0+size/2,cy,cz:z0+size/2,rad:Math.hypot(size*0.71,(maxY-minY)/2+4),size};
}
function boxDist(l,ix,iz){const s=ROOT/(1<<(MAXL-l)),dx=Math.max(ix*s-camera.position.x,0,camera.position.x-(ix+1)*s),dz=Math.max(iz*s-camera.position.z,0,camera.position.z-(iz+1)*s);return Math.hypot(dx,dz);}
function ready(l,ix,iz){const k=keyOf(l,ix,iz),c=chunks.get(k);if(c){c.used=frameNo;return c;}
  let p=pending.get(k);if(!p){p={l,ix,iz,k,pr:0,seen:0};pending.set(k,p);}p.pr=boxDist(l,ix,iz)/(ROOT>>(MAXL-l))+(MAXL-l)*0.3;p.seen=frameNo;return null;}
function visit(l,ix,iz){
  const c=ready(l,ix,iz);
  if(l>0&&boxDist(l,ix,iz)<(ROOT>>(MAXL-l))*RANGE){
    const a=ready(l-1,ix*2,iz*2),b=ready(l-1,ix*2+1,iz*2),d=ready(l-1,ix*2,iz*2+1),e=ready(l-1,ix*2+1,iz*2+1);
    if(a&&b&&d&&e){visit(l-1,ix*2,iz*2);visit(l-1,ix*2+1,iz*2);visit(l-1,ix*2,iz*2+1);visit(l-1,ix*2+1,iz*2+1);return;}
  }
  if(c)shown.push(c);
}
function updateTerrain(budget){
  for(let i=0;i<shown.length;i++)shown[i].mesh.visible=false;
  shown.length=0;
  const rx=Math.floor(camera.position.x/ROOT),rz=Math.floor(camera.position.z/ROOT);
  for(let j=-3;j<=3;j++)for(let i=-3;i<=3;i++)visit(MAXL,rx+i,rz+j);
  const t0=performance.now();
  while(performance.now()-t0<budget){
    if(!job){let best=null;for(const p of pending.values()){if(p.seen<frameNo-2){pending.delete(p.k);continue;}if(!best||p.pr<best.pr)best=p;}
      if(!best)break;job={p:best,gen:buildChunk(best.l,best.ix,best.iz)};}
    const r=job.gen.next();
    if(r.done){chunks.set(job.p.k,r.value);pending.delete(job.p.k);job=null;}
  }
  if(frameNo%120===0&&chunks.size>420)for(const[k,c]of chunks)if(c.used<frameNo-600){scene.remove(c.mesh);c.mesh.geometry.dispose();chunks.delete(k);}
}
const planes=new Float32Array(24),vpTmp=new THREE.Matrix4();
function setFrustum(m){const e=m.elements;for(let i=0;i<6;i++){const r=i>>1,s=i&1?-1:1;const a=e[3]+s*e[r],b=e[7]+s*e[4+r],c=e[11]+s*e[8+r],d=e[15]+s*e[12+r],l=Math.hypot(a,b,c);planes[i*4]=a/l;planes[i*4+1]=b/l;planes[i*4+2]=c/l;planes[i*4+3]=d/l;}}
function inFrustum(x,y,z,r){for(let i=0;i<24;i+=4)if(planes[i]*x+planes[i+1]*y+planes[i+2]*z+planes[i+3]<-r)return false;return true;}
const grassVS=COMMON+HEIGHTGLSL+`
uniform float uTile,uIn0,uIn1,uOut0,uOut1,uWidth,uTall;
in vec3 position; in vec4 aI;
out vec3 vP; out vec3 vC; out vec3 vN; out float vT; out float vSh;
void main(){
  vec2 wp=aI.xy*uTile; wp+=floor((uCam.xz-wp)/uTile+.5)*uTile;
  float d=distance(wp,uCam.xz);
  float fade=smoothstep(uIn0,uIn1,d)*(1.-smoothstep(uOut0,uOut1,d));
  if(fade<=.001||(d>7.&&dot((wp-uCam.xz)/d,normalize(uFwd.xz+1e-5))<.36)){gl_Position=vec4(0,0,2,1);return;}
  // стебли собираются в пучки
  vec2 cell=floor(wp/.62),hh=h22(cell),cc=(cell+.15+.7*hh)*.62;
  float ck=h12(cell+17.3);
  wp=mix(wp,cc,.1+.34*ck);
  vec4 hd=heightAt(wp);
  if(hd.y<aI.z*.85+.05){gl_Position=vec4(0,0,2,1);return;}
  float t=position.y,side=position.x;
  float tall=N4(wp*.037).a;
  float H=(.13+.37*aI.w*aI.w+.58*smoothstep(.45,.76,tall))*(.55+.45*hd.y)*uTall*fade*(.72+.62*hh.y);
  float seed=step(.982,fract(aI.z*53.17))*step(.45,N4(wp*.016+.6).g);
  H*=1.+seed*.55;
  float ang=aI.z*43.98;
  vec2 face=normalize(wp-cc+vec2(cos(ang),sin(ang))*.17+1e-4),sideDir=vec2(-face.y,face.x);
  sideDir=normalize(sideDir+vec2(cos(ang*3.1),sin(ang*3.1))*.55);
  vec3 wind=windAt(wp);
  vec2 bend=face*(.14+.55*fract(aI.w*7.31))*(1.-seed*.75)+wind.xz*(1.1+seed*.5);
  vec2 away=wp-uPlayer.xz;float pd=length(away);float push=1.-smoothstep(.25,1.35,pd);
  bend=mix(bend,away/max(pd,.05)*1.25,push);
  float bl=min(length(bend),1.3);
  vec3 p=vec3(wp.x,hd.x-.035,wp.y);
  p.xz+=bend*t*t*H*.85;
  p.y+=H*t*(1.-.36*bl*bl*t*.6)*(1.-push*.55);
  float widthP=uWidth*(1.-t*t*.94)*(.65+.75*fract(aI.z*9.7));
  if(seed>.5)widthP=t>.7?uWidth*.85*sin((t-.7)/.3*3.1416)+.0012:uWidth*.16;
  p.xz+=sideDir*side*widthP*mix(.3,1.,fade);
  vec3 tang=normalize(vec3(bend.x*2.*t*.85,1.-.4*bl*bl*t,bend.y*2.*t*.85));
  vec3 nn=normalize(cross(vec3(sideDir.x,0,sideDir.y),tang));
  if(dot(nn,uCam-p)<0.)nn=-nn;
  vN=normalize(mix(nn+vec3(sideDir.x,0,sideDir.y)*side*.6,vec3(0,1,0),.38+.4*smoothstep(14.,60.,d)));
  vec3 base=meadowColor(wp)*(.84+.34*ck);
  vec3 tip=base*1.8+vec3(.035,.038,.0);
  float dry=step(.86,fract(aI.w*13.7+ck*.31));
  tip=mix(tip,vec3(.40,.31,.13),dry*.8);base=mix(base,vec3(.15,.115,.05),dry*.5);
  if(seed>.5)tip=mix(tip,vec3(.25,.21,.11),smoothstep(.55,.8,t));
  vC=mix(base*.72,tip,pow(t,1.15))*(.84+.32*fract(aI.z*17.));
  vP=p;vT=t;
  vec3 q=(uSM0*vec4(p+vec3(0,.12,0),1.)).xyz*.5+.5;float sh=cloudShadow(p);
  if(all(greaterThan(q,vec3(.02)))&&all(lessThan(q,vec3(.98))))sh*=step(q.z-.0012,textureLod(uShadow0,q.xy,0.).r);
  else{vec3 b=(uSM1*vec4(p+vec3(0,.5,0),1.)).xyz*.5+.5;if(all(greaterThan(b,vec3(.01)))&&all(lessThan(b,vec3(.99))))sh*=step(b.z-.002,textureLod(uShadow1,b.xy,0.).r);}
  vSh=sh;
  gl_Position=uVP*vec4(p,1.);
}`;
const grassFS=COMMON+OUT+`
in vec3 vP; in vec3 vC; in vec3 vN; in float vT; in float vSh;
void main(){
  vec3 n=normalize(vN),V=normalize(uCam-vP);
  float ao=mix(.24,1.,smoothstep(0.,.8,vT));
  float ndl=max(dot(n,uLightDir)*.72+.28,0.);
  vec3 c=vC*(uLightCol*ndl*vSh*mix(.45,1.,ao)+ambientAt(n)*ao);
  float back=pow(max(dot(-V,uLightDir),0.),3.);
  c+=vC*vec3(1.55,1.35,.38)*uLightCol*back*vT*(.12+.88*vSh)*1.15;
  c+=specGGX(n,V,uLightDir,.42,.028)*vT*vSh*.55;
  fragColor=vec4(applyFog(c,vP),1.);
}`;
function bladeGeo(seg,count,seed){
  const g=new THREE.InstancedBufferGeometry(),pos=[],idx=[];
  for(let i=0;i<=seg;i++){const t=i/seg;pos.push(-1,t,0,1,t,0);}
  for(let i=0;i<seg;i++){const a=i*2;idx.push(a,a+1,a+2,a+1,a+3,a+2);}
  const side=Math.ceil(Math.sqrt(count)),d=new Float32Array(count*4),r=rng(seed),order=new Uint32Array(side*side);
  for(let i=0;i<order.length;i++)order[i]=i;
  for(let i=order.length-1;i>0;i--){const j=(r()*(i+1))|0,t=order[i];order[i]=order[j];order[j]=t;}
  for(let i=0;i<count;i++){const c=order[i];d[i*4]=((c%side)+r()*1.1)/side;d[i*4+1]=(((c/side)|0)+r()*1.1)/side;d[i*4+2]=r();d[i*4+3]=r();}
  g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(pos),3));g.setAttribute('aI',new THREE.InstancedBufferAttribute(d,4));
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(idx),1));g.instanceCount=count;return g;
}
const grassLayers=[];
function grassLayer(seg,max,tile,in0,in1,o0,o1,width,tall,seed){
  const m=material(grassVS,grassFS,{uHeight:U.uHeight,uTile:F(tile),uIn0:F(in0),uIn1:F(in1),uOut0:F(o0),uOut1:F(o1),uWidth:F(width),uTall:F(tall)},{side:THREE.DoubleSide});
  const mesh=new THREE.Mesh(bladeGeo(seg,max,seed),m);mesh.frustumCulled=false;scene.add(mesh);grassLayers.push({mesh,max});
}
grassLayer(5,200000,35, -2,-1, 11.5,17.2, .0155,1.0,11);
grassLayer(3,210000,90, 9.5,16.5, 33,44, .036,1.05,12);
grassLayer(1,170000,160, 30,44, 62,79, .085,1.1,13);

const flowerVS=COMMON+HEIGHTGLSL+`
in vec3 position; in vec4 aI; in float aPart;
out vec3 vP; out vec3 vC; out float vPart;
void main(){
  float T=64.;vec2 wp=aI.xy*T;wp+=floor((uCam.xz-wp)/T+.5)*T;
  float d=distance(wp,uCam.xz);vec4 hd=heightAt(wp);
  float patchN=N4(wp*.021+.13).g,kind=N4(wp*.0083+.51).r+(aI.z-.5)*.08;
  float s=(1.-smoothstep(24.,31.,d))*step(.54+aI.w*.2,patchN)*step(.35,hd.y);
  if(s<=.001){gl_Position=vec4(0,0,2,1);return;}
  float H=.24+.31*aI.w;
  vec3 p=position;float a=aI.z*6.283;p.xz=mat2(cos(a),sin(a),-sin(a),cos(a))*p.xz;
  if(aPart<.5){p.y*=H;}else{p*=.45+.42*fract(aI.w*9.);p.y+=H;}
  vec3 w=windAt(wp);float hh=aPart<.5?position.y:1.;p.xz+=w.xz*hh*hh*.28;
  vec2 away=wp-uPlayer.xz;float pd=length(away);float push=1.-smoothstep(.2,1.1,pd);p.xz+=away/max(pd,.05)*push*hh*.28;p.y*=1.-push*.5;
  p=p*s+vec3(wp.x,hd.x,wp.y);
  vec3 col=kind<.4?vec3(.72,.71,.62):kind<.5?vec3(.78,.52,.025):kind<.56?vec3(.17,.17,.55):kind<.62?vec3(.55,.09,.14):vec3(.42,.2,.52);
  vC=aPart<.5?vec3(.05,.12,.02):aPart>1.5?vec3(.7,.42,.02):col;
  vP=p;vPart=aPart;gl_Position=uVP*vec4(p,1.);
}`;
const flowerFS=COMMON+OUT+`
in vec3 vP; in vec3 vC; in float vPart;
void main(){
  float sh=shadowAt(vP,vec3(0,1,0));
  vec3 c=vC*(uLightCol*.75*sh+ambientAt(vec3(0,1,0)));
  c+=vC*uLightCol*pow(max(dot(normalize(vP-uCam),uLightDir),0.),5.)*.6*sh;
  fragColor=vec4(applyFog(c,vP),1.);
}`;
const flowers=(()=>{
  const pos=[],part=[],idx=[];const v=(x,y,z,p)=>{pos.push(x,y,z);part.push(p);return part.length-1;};
  const q=(a,b,c,d)=>idx.push(a,b,c,a,c,d);
  q(v(-.006,0,0,0),v(.006,0,0,0),v(.004,1,0,0),v(-.004,1,0,0));
  for(let k=0;k<6;k++){const a=k/6*6.283,c=Math.cos(a),s=Math.sin(a);q(v(0,0,0,1),v(c*.035-s*.022,.016,s*.035+c*.022,1),v(c*.072,.028,s*.072,1),v(c*.035+s*.022,.016,s*.035-c*.022,1));}
  q(v(-.018,.022,0,2),v(0,.025,-.018,2),v(.018,.022,0,2),v(0,.025,.018,2));
  const N=9000,r=rng(5),d=new Float32Array(N*4);for(let i=0;i<N*4;i++)d[i]=r();
  const g=new THREE.InstancedBufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(pos),3));g.setAttribute('aPart',new THREE.BufferAttribute(new Float32Array(part),1));
  g.setAttribute('aI',new THREE.InstancedBufferAttribute(d,4));g.setIndex(new THREE.BufferAttribute(new Uint16Array(idx),1));g.instanceCount=N;
  const m=new THREE.Mesh(g,material(flowerVS,flowerFS,{uHeight:U.uHeight},{side:THREE.DoubleSide}));m.frustumCulled=false;scene.add(m);return m;
})();


/* ---------- Камыш и рогоз вдоль берега ---------- */
const reedVS=COMMON+HEIGHTGLSL+`
in vec3 position; in vec4 aI; in vec2 aPart;
out vec3 vP; out vec3 vC; out float vT;
void main(){
  float T=72.;vec2 wp=aI.xy*T;wp+=floor((uCam.xz-wp)/T+.5)*T;
  vec2 cell=floor(wp/1.7),hh=h22(cell+3.1);wp=mix(wp,(cell+hh)*1.7,.62);
  float d=distance(wp,uCam.xz);vec4 hd=heightAt(wp);
  float patchN=N4(wp*.029+.77).r;
  float s=(1.-smoothstep(29.,35.,d))*step(-.42,hd.x)*step(hd.x,.2)*step(.5+.1*aI.w,patchN);
  if(s<=.001){gl_Position=vec4(0,0,2,1);return;}
  float H=(.65+.75*aI.z)*(.8+.4*hh.x);
  vec3 p=position;float a=aI.w*6.283;mat2 R=mat2(cos(a),sin(a),-sin(a),cos(a));p.xz=R*p.xz;
  float t=aPart.y;p.y*=H;
  float cat=step(.78,fract(aI.z*31.7));
  if(aPart.x>1.5&&cat<.5){gl_Position=vec4(0,0,2,1);return;}
  vec3 w=windAt(wp);p.xz+=w.xz*t*t*H*.38+vec2(cos(a),sin(a))*t*t*H*.16*step(aPart.x,.5);
  p=p*s+vec3(wp.x,hd.x-.04,wp.y);
  vC=aPart.x>1.5?vec3(.085,.04,.015):mix(vec3(.04,.075,.016),mix(vec3(.16,.2,.045),vec3(.34,.25,.1),step(.6,aI.w)),t);
  vP=p;vT=t;gl_Position=uVP*vec4(p,1.);
}`;
const reedFS=COMMON+OUT+`
in vec3 vP; in vec3 vC; in float vT;
void main(){
  if(uClip>.5&&vP.y<-.03)discard;
  vec3 V=normalize(uCam-vP);float sh=shadowAt(vP,vec3(0,1,0));
  vec3 c=vC*(uLightCol*.7*sh+ambientAt(vec3(0,1,0))*(.45+.55*vT));
  c+=vC*vec3(1.5,1.3,.4)*uLightCol*pow(max(dot(-V,uLightDir),0.),3.)*vT*sh;
  fragColor=vec4(applyFog(c,vP),1.);
}`;
const reeds=(()=>{
  const pos=[],part=[],idx=[],r=rng(91);const v=(x,y,z,k,t)=>{pos.push(x,y,z);part.push(k,t);return pos.length/3-1;};
  for(let b=0;b<7;b++){const a=r()*6.283,rad=r()*.14,ox=Math.cos(a)*rad,oz=Math.sin(a)*rad,h=.55+r()*.5,la=r()*6.283,w=.011,dx=Math.cos(la),dz=Math.sin(la);let prev=null;
    for(let i=0;i<=4;i++){const t=i/4,lean=t*t*.2*r()+t*.04,ww=w*(1-t*t*.9),row=[v(ox+dx*lean-dz*ww,h*t,oz+dz*lean+dx*ww,0,t),v(ox+dx*lean+dz*ww,h*t,oz+dz*lean-dx*ww,0,t)];if(prev)idx.push(prev[0],prev[1],row[0],prev[1],row[1],row[0]);prev=row;}}
  const quadV=(x0,x1,y0,y1,k,ax)=>{const q=ax?[v(0,y0,x0,k,y0),v(0,y0,x1,k,y0),v(0,y1,x1,k,y1),v(0,y1,x0,k,y1)]:[v(x0,y0,0,k,y0),v(x1,y0,0,k,y0),v(x1,y1,0,k,y1),v(x0,y1,0,k,y1)];idx.push(q[0],q[1],q[2],q[0],q[2],q[3]);};
  for(const ax of[0,1]){quadV(-.004,.004,0,1.02,1,ax);quadV(-.017,.017,.84,.99,2,ax);}
  const N=7000,d=new Float32Array(N*4);for(let i=0;i<N*4;i++)d[i]=r();
  const g=new THREE.InstancedBufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(pos),3));g.setAttribute('aPart',new THREE.BufferAttribute(new Float32Array(part),2));
  g.setAttribute('aI',new THREE.InstancedBufferAttribute(d,4));g.setIndex(new THREE.BufferAttribute(new Uint16Array(idx),1));g.instanceCount=N;
  const m=new THREE.Mesh(g,material(reedVS,reedFS,{uHeight:U.uHeight},{side:THREE.DoubleSide}));m.frustumCulled=false;m.userData.reflect=true;scene.add(m);return m;
})();
function Builder(){const P=[],N=[],T=[],D=[],I=[];return{
  vert(p,n,u,v,type,wind,ao=1){P.push(p[0],p[1],p[2]);N.push(n[0],n[1],n[2]);T.push(u,v);D.push(type,wind,ao);return P.length/3-1;},I,
  data(){return{P:new Float32Array(P),N:new Float32Array(N),T:new Float32Array(T),D:new Float32Array(D),I:new Uint32Array(I)};}};}
const add=(a,b,s=1)=>[a[0]+b[0]*s,a[1]+b[1]*s,a[2]+b[2]*s];
const norm=a=>{const l=Math.hypot(...a)||1;return[a[0]/l,a[1]/l,a[2]/l];};
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
function limb(B,a,b,r0,r1,sides){
  const ax=norm(add(b,a,-1)),u=norm(cross(ax,Math.abs(ax[1])>.9?[1,0,0]:[0,1,0])),w=cross(ax,u),rows=[];
  for(let e=0;e<2;e++){const row=[];for(let s=0;s<=sides;s++){const an=s/sides*6.283,n=add([u[0]*Math.cos(an),u[1]*Math.cos(an),u[2]*Math.cos(an)],w,Math.sin(an)),p=add(e?b:a,n,e?r1:r0);
    row.push(B.vert(p,n,s/sides,p[1],0,Math.max(0,p[1])*.012));}rows.push(row);}
  for(let s=0;s<sides;s++)B.I.push(rows[0][s],rows[0][s+1],rows[1][s],rows[0][s+1],rows[1][s+1],rows[1][s]);
}
// карточка листвы: центр, полуоси, ячейка атласа, нормаль освещения
function card(B,c,ax,ay,cell,n,wind,ao=1){
  const cu=(cell%2)*.5,cv=((cell/2)|0)*.5,ids=[];
  for(const[sx,sy]of[[-1,-1],[1,-1],[1,1],[-1,1]])ids.push(B.vert(add(add(c,ax,sx),ay,sy),n,cu+.005+(sx*.5+.5)*.49,cv+.005+(.5-sy*.5)*.49,1,wind,ao));
  B.I.push(ids[0],ids[1],ids[2],ids[0],ids[2],ids[3]);
}
function crown(B,r,clusters,perCluster,size,cell){
  for(const[cx,cy,cz,rad]of clusters)for(let i=0;i<perCluster;i++){
    let x,y,z,q;do{x=r()*2-1;y=r()*2-1;z=r()*2-1;q=x*x+y*y+z*z;}while(q>1||q<.18);
    const p=[cx+x*rad,cy+y*rad*.78,cz+z*rad],n=norm([x,y+.35,z]);
    const ax=norm([r()*2-1,(r()-.5)*.8,r()*2-1]),ay=norm(cross(ax,norm(add(n,[r()-.5,r()-.5,r()-.5],.9)))),s=size*(.75+r()*.5);
    const ao=clamp(.3+.55*smooth(.4,1,Math.sqrt(q))+.3*y,.26,1);
    card(B,p,[ax[0]*s,ax[1]*s,ax[2]*s],[ay[0]*s,ay[1]*s,ay[2]*s],cell,n,.35+r()*.45,ao);
  }
}
function broadTree(lod,cell,seed){
  const B=Builder(),r=rng(seed),H=cell===2?3.2:3.8,sides=[9,5,3][lod];
  limb(B,[0,-.4,0],[0,.35,0],.52,.34,sides);limb(B,[0,.35,0],[.09,H*.62,.03],.34,.22,sides);limb(B,[.09,H*.62,.03],[-.1,H*1.4,0],.22,.07,sides);
  const cl=[[-.1,H*1.76,0,1.85]];
  for(let i=0;i<7;i++){const a=i*.9+r()*.8,rd=1.35+r()*1.2,y=H*(.98+r()*.62),y0=H*(.55+r()*.5),end=[Math.cos(a)*rd,y,Math.sin(a)*rd];
    const mid=[Math.cos(a+.25)*rd*.5,lerp(y0,y,.62),Math.sin(a+.25)*rd*.5];
    if(lod<2){limb(B,[0,y0,0],mid,.14,.08,Math.max(3,sides-3));limb(B,mid,end,.08,.025,Math.max(3,sides-4));}
    if(lod===0)for(let k=0;k<3;k++){const q=a+(r()-.5)*2.2,e2=[mid[0]+Math.cos(q)*(.6+r()),mid[1]+.35+r()*.9,mid[2]+Math.sin(q)*(.6+r())];limb(B,mid,e2,.045,.012,3);}
    cl.push([end[0],end[1]+.3,end[2],1.1+r()*.6]);}
  if(lod<2)for(let i=0;i<4;i++){const a=r()*6.283;cl.push([Math.cos(a)*(1+r()*1.6),H*(1.3+r()*.75),Math.sin(a)*(1+r()*1.6),.6+r()*.45]);}
  crown(B,r,cl,[135,22,6][lod],[.39,.84,1.55][lod],cell);return B.data();
}
function pineTree(lod,seed){
  const B=Builder(),r=rng(seed),H=11;
  limb(B,[0,-.4,0],[0,H,0],.28,.02,[7,4,3][lod]);
  const tiers=[30,12,5][lod],per=[9,6,4][lod];
  for(let t=0;t<tiers;t++){const f=t/tiers,y=1.7+f*(H-1.8),R=(1-f)*2.75+.35;
    for(let k=0;k<per;k++){const a=k/per*6.283+t*2.4+r()*.5,c=Math.cos(a),s=Math.sin(a),len=R*(.8+r()*.35),wid=len*.5*[.82,1.25,1.9][lod];
      card(B,[c*len*.5,y-len*.17+r()*.2,s*len*.5],[-s*wid,0,c*wid],[c*len*.56,-len*.28,s*len*.56],1,norm([c,.85,s]),.2+.5*(1-f),.42+.58*clamp(f*.8+r()*.45,0,1));}}
  for(let k=0;k<2;k++){const a=k*1.571,w=.45;card(B,[0,H-.15,0],[Math.cos(a)*w,0,Math.sin(a)*w],[0,.8,0],1,[0,1,0],.8);}
  return B.data();
}
function bushGeo(lod){const B=Builder(),r=rng(71);crown(B,r,[[0,.45,0,.75],[.55,.35,.2,.5],[-.45,.3,-.3,.5]],[46,11][lod],[.26,.5][lod],0);return B.data();}
function fernGeo(){const B=Builder(),r=rng(31);
  for(let k=0;k<8;k++){const a=k/8*6.283+r()*.5,c=Math.cos(a),s=Math.sin(a),L=.75+r()*.45,w=.2;let prev=null;
    for(let i=0;i<=4;i++){const t=i/4,p=[c*t*L,.05+Math.sin(t*2.35)*L*.62,s*t*L],row=[];
      for(const sd of[-1,1])row.push(B.vert([p[0]-s*w*sd,p[1],p[2]+c*w*sd],norm([c*.4,1,s*.4]),.505+(sd*.5+.5)*.49,.505+(1-t)*.49,1,t*.45,.6+.4*t));
      if(prev)B.I.push(prev[0],prev[1],row[0],prev[1],row[1],row[0]);prev=row;}}
  return B.data();}
function rockGeo(){const B=Builder(),W=20,Hh=14,rows=[];
  const f=(i,j)=>{const th=j/Hh*Math.PI,ph=(i%W)/W*6.2831853,x=Math.sin(th)*Math.cos(ph),y=Math.cos(th),z=Math.sin(th)*Math.sin(ph);
    const k=1+.34*fbm(x*1.6+y*.7+3,z*1.6-y*.9,3)+.12*snoise(x*4+y*3,z*4);return[x*k,y*k*.68+.12,z*k];};
  for(let j=0;j<=Hh;j++){const row=[];for(let i=0;i<=W;i++){const p=f(i,j);let n=norm(cross(add(f(i+1,j),f(i+W-1,j),-1),add(f(i,Math.min(Hh,j+1)),f(i,Math.max(0,j-1)),-1)));
    if(j===0)n=[0,1,0];if(j===Hh)n=[0,-1,0];if(n[0]*p[0]+n[1]*p[1]+n[2]*p[2]<0)n=[-n[0],-n[1],-n[2]];row.push(B.vert(p,n,i/W,j/Hh,2,0));}rows.push(row);}
  for(let j=0;j<Hh;j++)for(let i=0;i<W;i++)B.I.push(rows[j][i],rows[j][i+1],rows[j+1][i],rows[j][i+1],rows[j+1][i+1],rows[j+1][i]);
  return B.data();}

const vegVS=COMMON+`
uniform float uLodIn,uLodOut;
in vec3 position; in vec3 normal; in vec2 uv; in vec3 aData; in vec4 iPos; in vec2 iRot;
out vec3 vP; out vec3 vN; out vec2 vUv; out vec3 vL; flat out float vType; out float vAO; flat out float vTint; flat out vec2 vFade;
void main(){
  float c=cos(iRot.x),s=sin(iRot.x);mat2 R=mat2(c,s,-s,c);
  vec3 p=position,n=normal;p.xz=R*p.xz;n.xz=R*n.xz;vL=position*iPos.w;p*=iPos.w;
  vec3 w=windAt(iPos.xz);
  p.xz+=w.xz*aData.y*aData.y*.5*iPos.w+w.xz*position.y*position.y*.0035;
  if(aData.x>.5&&aData.x<1.5){float ph=dot(position,vec3(2.1,1.7,2.9))+iPos.x;p+=vec3(sin(uTime*3.1+ph),sin(uTime*2.3+ph*1.3)*.6,cos(uTime*2.7+ph))*(.018+.07*w.x)*aData.y;}
  p+=iPos.xyz;
  float d=distance(iPos.xz,uCam.xz);
  vFade=vec2(smoothstep(uLodIn-5.,uLodIn+5.,d),smoothstep(uLodOut-5.,uLodOut+5.,d));
  vP=p;vN=n;vUv=uv;vType=aData.x;vAO=aData.z;vTint=iRot.y;
  gl_Position=uVP*vec4(p,1.);
}`;
const vegFS=COMMON+OUT+`
uniform sampler2D uLeaf; uniform sampler2DArray uMatA,uMatN; uniform vec3 uColA,uColB,uBark; uniform float uBirch;
in vec3 vP; in vec3 vN; in vec2 vUv; in vec3 vL; in float vAO; flat in float vType; flat in float vTint; flat in vec2 vFade;
void main(){
  if(uClip>.5&&vP.y<-.05)discard;
  float dz=ign(gl_FragCoord.xy+17.+fract(uTime*3.7)*29.);
  if(dz>=vFade.x||dz<vFade.y)discard;
  vec3 n=normalize(vN),V=normalize(uCam-vP),col;float ao=1.,trans=0.,rough=.8,spec=1.;
  if(vType<.5){
    vec2 buv=vec2(vUv.x*2.,vUv.y*.42);
    vec4 a=texture(uMatA,vec3(buv,4.)),nm=texture(uMatN,vec3(buv,4.));
    col=a.rgb*a.rgb*uBark*7.5;
    if(uBirch>.5){float lent=smoothstep(.6,.68,N4(vec2(vUv.x*2.,vUv.y*1.15)).b);col=vec3(.5,.49,.45)*(.72+.45*a.a)*mix(1.,.12,lent);}
    vec3 T=normalize(cross(vec3(0,1,0),n)+1e-4),Bt=cross(n,T);vec2 tn=nm.rg*2.-1.;
    n=normalize(n+(T*tn.x+Bt*tn.y)*1.3);ao=.72*nm.a;rough=.86;
  }else if(vType<1.5){
    vec4 tx=texture(uLeaf,vUv);
    if(tx.a<.5)discard;
    col=mix(uColA,uColB,vTint)*tx.rgb*tx.rgb*2.65;
    float hv=N4(vL.xz*.31+vL.y*.17+vTint*5.).g;
    col*=.78+.46*hv;
    ao=vAO;trans=1.;rough=.55;spec=.35*vAO;
    vec3 fn=normalize(cross(dFdx(vP),dFdy(vP)));if(dot(fn,V)<0.)fn=-fn;
    n=normalize(n+fn*.42);
  }else{
    vec3 gn=n,w=pow(abs(n),vec3(4.));w/=w.x+w.y+w.z;
    vec3 q=vL*.55+vTint*7.;
    vec4 ax=texture(uMatA,vec3(q.zy,2.)),ay=texture(uMatA,vec3(q.xz,2.)),az=texture(uMatA,vec3(q.xy,2.));
    vec4 nx=texture(uMatN,vec3(q.zy,2.)),ny=texture(uMatN,vec3(q.xz,2.)),nz=texture(uMatN,vec3(q.xy,2.));
    col=(ax.rgb*ax.rgb*w.x+ay.rgb*ay.rgb*w.y+az.rgb*az.rgb*w.z)*.9;
    vec2 tx2=nx.rg*2.-1.,ty=ny.rg*2.-1.,tz=nz.rg*2.-1.;
    n=normalize(n+(vec3(0.,tx2.y,tx2.x)*w.x+vec3(ty.x,0.,ty.y)*w.y+vec3(tz.x,tz.y,0.)*w.z)*1.25);
    ao=(nx.a*w.x+ny.a*w.y+nz.a*w.z)*(.55+.45*smoothstep(-.2,.6,gn.y));rough=.74;
    float moss=smoothstep(.42,.82,n.y+(N4(q.xz*.7).r-.5)*1.5);
    col=mix(col,vec3(.045,.085,.014)*(.55+1.3*N4(q.xz*3.1).g),moss);
    float wet=1.-smoothstep(.02,.22,vP.y);col*=mix(1.,.48,wet);rough=mix(rough,.18,wet);
  }
  bool isLeaf=vType>.5&&vType<1.5;
  float sh=shadowAt(vP,isLeaf?uLightDir*3.:normalize(vN));
  float ndl=isLeaf?max(dot(n,uLightDir)*.62+.38,0.):max(dot(n,uLightDir),0.);
  vec3 c=col*(uLightCol*ndl*sh*mix(1.,.45+.55*ao,trans)+ambientAt(n)*ao);
  c+=specGGX(n,V,uLightDir,rough,.03)*sh*spec;
  if(isLeaf){float back=pow(max(dot(-V,uLightDir),0.),3.);c+=col*vec3(1.6,1.4,.45)*uLightCol*back*(.1+.9*sh)*(.3+.7*vAO)*.95;}
  fragColor=vec4(applyFog(c,vP),1.);
}`;
const vegDepthFS=`precision highp float;uniform sampler2D uLeaf;in vec2 vUv;flat in float vType;flat in vec2 vFade;out vec4 o;
void main(){if(vType>.5&&vType<1.5&&texture(uLeaf,vUv).a<.5)discard;o=vec4(1.);}`;

const species=[];
function makeSpecies(o){
  const sp={name:o.name,lods:[]};
  o.lods.forEach(([data,inD,outD,cap,cast])=>{
    const g=new THREE.InstancedBufferGeometry();
    g.setAttribute('position',new THREE.BufferAttribute(data.P,3));g.setAttribute('normal',new THREE.BufferAttribute(data.N,3));
    g.setAttribute('uv',new THREE.BufferAttribute(data.T,2));g.setAttribute('aData',new THREE.BufferAttribute(data.D,3));g.setIndex(new THREE.BufferAttribute(data.I,1));
    const ip=new THREE.InstancedBufferAttribute(new Float32Array(cap*4),4),ir=new THREE.InstancedBufferAttribute(new Float32Array(cap*2),2);
    ip.setUsage(THREE.DynamicDrawUsage);ir.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iPos',ip);g.setAttribute('iRot',ir);g.instanceCount=0;
    const ex={uLeaf:U.uLeaf,uColA:F(new THREE.Vector3(...o.a)),uColB:F(new THREE.Vector3(...o.b)),uBark:F(new THREE.Vector3(...(o.bark||[.14,.09,.055]))),uBirch:F(o.birch||0),uLodIn:F(inD),uLodOut:F(outD),uMatA:U.uMatA,uMatN:U.uMatN};
    const mat=material(vegVS,vegFS,ex,{side:THREE.DoubleSide});
    const depth=cast?material(vegVS,vegDepthFS,ex,{side:THREE.DoubleSide}):null;
    const mesh=new THREE.Mesh(g,mat);mesh.frustumCulled=false;mesh.userData.depth=depth;scene.add(mesh);
    mesh.userData.reflect=o.name!=='fern';sp.lods.push({mesh,ip,ir,inD,outD,baseOut:outD,baseIn:inD,cap,n:0,ex});
  });
  species.push(sp);return sp;
}
const treeLods=(f,s)=>[[f(0,s),-100,48,160,true],[f(1,s),48,170,1100,true],[f(2,s),170,620,4200,false]];
makeSpecies({name:'oak',a:[.048,.100,.018],b:[.125,.172,.028],lods:treeLods((l,s)=>broadTree(l,0,s),3)});
makeSpecies({name:'pine',a:[.017,.050,.025],b:[.050,.098,.030],bark:[.13,.075,.045],lods:treeLods(pineTree,8)});
makeSpecies({name:'sakura',a:[.40,.24,.25],b:[.56,.43,.40],bark:[.1,.065,.055],lods:treeLods((l,s)=>broadTree(l,2,s),19)});
makeSpecies({name:'birch',a:[.115,.175,.022],b:[.31,.23,.022],birch:1,lods:treeLods((l,s)=>broadTree(l,0,s),42)});
makeSpecies({name:'bush',a:[.034,.082,.017],b:[.110,.138,.022],lods:[[bushGeo(0),-100,34,420,true],[bushGeo(1),34,120,2200,false]]});
makeSpecies({name:'fern',a:[.045,.125,.020],b:[.115,.215,.030],lods:[[fernGeo(),-100,42,2600,false]]});
const rockData=rockGeo();
makeSpecies({name:'rock',a:[0,0,0],b:[0,0,0],lods:[[rockData,-100,260,2400,true]]});

/* ---------- Расстановка по шуму: рощи, поляны, опушки ---------- */
const CELL=48,cellsBig=new Map(),cellsSmall=new Map();
function genCell(ci,cj,small){
  const r=rng((Math.imul(ci,73856093)^Math.imul(cj,19349663))+(small?7:0)),out=[];
  const step=small?2.4:6.8,n=Math.floor(CELL/step);
  for(let b=0;b<n;b++)for(let a=0;a<n;a++){
    const x=(ci+(a+r()*.95)/n)*CELL,z=(cj+(b+r()*.95)/n)*CELL,roll=r(),roll2=r(),sc=r(),rot=r()*6.283,tint=r();
    const f=forestAt(x,z);
    if(small){
      if(!(f>.18&&roll<.42)&&!(roll<.008))continue;
      const h=terrainH(x,z);if(h<.35||h>70)continue;
      out.push(roll2<.025?6:5,x,h-.04,z,roll2<.025?.15+sc*.35:.55+sc*.75,rot,tint);continue;
    }
    let type=-1,s=1;
    if(f>.3&&roll<.72){const z2=snoise(x*.006+8,z*.006-3);type=z2>.12?1:(z2<-.5?3:0);if(roll2<.035)type=2;s=.65+sc*.75;}
    else if(f>.02&&f<=.34&&roll<.38){type=4;s=.6+sc*.9;if(roll2<.1){type=3;s=.7+sc*.4;}}
    else if(roll<.012){type=roll2<.5?2:0;s=.9+sc*.55;}
    else if(roll<.055){type=6;s=.18+sc*sc*sc*1.9;}
    else if(roll<.068){type=4;s=.5+sc*.7;}
    const shore=roll>.9;if(type<0&&shore){type=6;s=.2+sc*.6;}
    if(type<0)continue;
    const h=terrainH(x,z);
    if(shore&&type===6&&roll2>.0&&(h<-.35||h>.7))continue;
    if(inCity(x,z))continue;
    if(h<(type===6?-.35:.85)||h>92)continue;
    normalAt(x,z,1.2,tmpN);if(tmpN[1]<(type===6?.6:.8))continue;
    if(h>45&&type!==6){type=1;s*=.8;}
    if(type!==6&&type!==4&&Math.hypot(x-36,z+24)<13)continue;
    if(type!==6&&Math.hypot(x+12,z+98)<95&&Math.abs(x-36-(z+24)*.3)<14&&z<-24&&z>-110)continue;
    out.push(type,x,h-(type===6?s*.18:.06),z,s,rot,tint);
  }
  if(!small){
    const x0=ci*CELL,z0=cj*CELL;
    const sak=(sx,sz,sc)=>{if(sx>=x0&&sx<x0+CELL&&sz>=z0&&sz<z0+CELL){const h=terrainH(sx,sz);if(h>0.3)out.push(2,sx,h-0.06,sz,sc,snoise(sx,sz)*3,0.5+0.5*snoise(sz,sx));}};
    for(let sx=-150;sx<=150;sx+=23)sak(sx,62,0.85+0.2*Math.abs(snoise(sx,7)));
    sak(14,-8,1.05);sak(-14,-8,1.0);
  }
  let minY=1e9,maxY=-1e9;for(let i=0;i<out.length;i+=7){minY=Math.min(minY,out[i+2]);maxY=Math.max(maxY,out[i+2]);}
  if(!out.length){minY=maxY=0;}
  return{d:new Float32Array(out),x:(ci+.5)*CELL,y:(minY+maxY)/2+5,z:(cj+.5)*CELL,r:Math.hypot(CELL*.71,(maxY-minY)/2+14),used:0};
}
const cellKey=(i,j)=>(i+50000)*100003+j+50000;
let treeDist=520,smallDist=1,vegDirty=true;
function genCells(budget){
  const px=camera.position.x,pz=camera.position.z,t0=performance.now();
  for(const small of[false,true]){
    const map=small?cellsSmall:cellsBig,R=small?66:treeDist+30,ci=Math.floor(px/CELL),cj=Math.floor(pz/CELL),m=Math.ceil(R/CELL);
    for(let ring=0;ring<=m;ring++)for(let j=-ring;j<=ring;j++)for(let i=-ring;i<=ring;i++){
      if(Math.max(Math.abs(i),Math.abs(j))!==ring)continue;
      const k=cellKey(ci+i,cj+j);if(map.has(k))continue;
      if(Math.hypot((ci+i+.5)*CELL-px,(cj+j+.5)*CELL-pz)>R+CELL)continue;
      map.set(k,genCell(ci+i,cj+j,small));vegDirty=true;
      if(performance.now()-t0>budget)return false;
    }
  }
  return true;
}
let vx=1e9,vz=1e9,vyaw=1e9,vpitch=0;
function updateVegetation(){
  const p=camera.position;
  if(!(Math.hypot(p.x-vx,p.z-vz)>2.5||Math.abs(camera.rotation.y-vyaw)>.12||Math.abs(camera.rotation.x-vpitch)>.12||(vegDirty&&frameNo%12===0)))return;
  vx=p.x;vz=p.z;vyaw=camera.rotation.y;vpitch=camera.rotation.x;vegDirty=false;
  for(const s of species)for(const l of s.lods)l.n=0;
  for(const small of[false,true]){
    const map=small?cellsSmall:cellsBig,R=small?66:treeDist+30,ci=Math.floor(p.x/CELL),cj=Math.floor(p.z/CELL),m=Math.ceil(R/CELL);
    for(let j=-m;j<=m;j++)for(let i=-m;i<=m;i++){
      const c=map.get(cellKey(ci+i,cj+j));if(!c)continue;c.used=frameNo;
      const cd=Math.hypot(c.x-p.x,c.z-p.z);if(cd>R+CELL)continue;
      const near=cd<95; // ближние ячейки не отсекаем: они отбрасывают тени
      if(!near&&!inFrustum(c.x,c.y,c.z,c.r+12))continue;
      const d=c.d;
      for(let k=0;k<d.length;k+=7){
        const type=d[k]|0,dist=Math.hypot(d[k+1]-p.x,d[k+3]-p.z);
        if(type<4&&dist>treeDist+6)continue;
        if(near&&dist>40&&!inFrustum(d[k+1],d[k+2]+4,d[k+3],10))continue;
        const lods=species[type].lods;
        for(let q=0;q<lods.length;q++){const l=lods[q];
          if(dist<l.inD-9||dist>l.outD+9||l.n>=l.cap)continue;
          const n=l.n++,a=l.ip.array,b=l.ir.array;
          a[n*4]=d[k+1];a[n*4+1]=d[k+2];a[n*4+2]=d[k+3];a[n*4+3]=d[k+4];b[n*2]=d[k+5];b[n*2+1]=d[k+6];
        }
      }
    }
    if(frameNo%7===0&&map.size>(small?120:900))for(const[k,c]of map)if(c.used<frameNo-900)map.delete(k);
  }
  for(const s of species)for(const l of s.lods){l.mesh.geometry.instanceCount=l.n;l.mesh.visible=l.n>0;l.ip.needsUpdate=true;l.ir.needsUpdate=true;}
}
const FSVS=`precision highp float;in vec3 position;out vec2 vUv;void main(){vUv=position.xy*.5+.5;gl_Position=vec4(position.xy,0.,1.);}`;
const skyLutFS=COMMON+`
in vec2 vUv; out vec4 fragColor;
const float RE=6371e3,RA=6471e3,HR=8000.,HM=1200.;const vec3 BR=vec3(5.8e-6,13.5e-6,33.1e-6)*vec3(1.,1.,.78);const float BM=18e-6;const vec3 BO=vec3(.65e-6,1.881e-6,.085e-6);
float exitDist(vec3 o,vec3 d,float R){float b=dot(o,d),c=dot(o,o)-R*R;return -b+sqrt(max(b*b-c,0.));}
vec3 dens(float h){return vec3(exp(-h/HR),exp(-h/HM),max(0.,1.-abs(h-25e3)/15e3));}
void main(){
  float u=(vUv.x-.5)*6.2831853,t=vUv.y*2.-1.;float el=sign(t)*t*t*1.5707963;
  vec3 view=vec3(cos(el)*cos(u),sin(el),cos(el)*sin(u));
  vec3 d=normalize(vec3(view.x,max(view.y,.004),view.z)),o=vec3(0,RE+300.,0);
  float L=exitDist(o,d,RA),prev=0.;vec3 od=vec3(0),sumR=vec3(0),sumM=vec3(0),sumMS=vec3(0);
  for(int i=0;i<24;i++){
    float k=float(i+1)/24.;float s=L*k*k,ds=s-prev;vec3 p=o+d*(prev+ds*.5);prev=s;
    float h=max(length(p)-RE,0.);vec3 dn=dens(h)*ds;od+=dn;
    vec3 viewT=exp(-(BR*od.x+BM*1.1*od.y+BO*od.z));
    // грубое многократное рассеяние
    float sunUp=dot(normalize(p),uSunDir);sumMS+=viewT*dn.x*smoothstep(-.18,.25,sunUp);
    float b=dot(p,uSunDir),disc=b*b-(dot(p,p)-RE*RE);
    if(b<0.&&disc>0.)continue;
    float sl=exitDist(p,uSunDir,RA),lp=0.;vec3 lo=vec3(0);
    for(int j=0;j<8;j++){float kk=float(j+1)/8.,ss=sl*kk*kk,dd=ss-lp;float hh=max(length(p+uSunDir*(lp+dd*.5))-RE,0.);lo+=dens(hh)*dd;lp=ss;}
    vec3 att=viewT*exp(-(BR*lo.x+BM*1.1*lo.y+BO*lo.z));sumR+=att*dn.x;sumM+=att*dn.y;
  }
  float mu=dot(d,uSunDir),g=.77;
  float pr=.0596831*(1.+mu*mu),pm=.1193662*((1.-g*g)*(1.+mu*mu))/((2.+g*g)*pow(1.+g*g-2.*g*mu,1.5));
  vec3 col=11.*(sumR*BR*pr+sumM*BM*pm*.58);
  col+=11.*sumMS*BR*.021;
  col+=mix(vec3(.0042,.0072,.0150),vec3(.0012,.0022,.0062),clamp(d.y*1.8,0.,1.))*uNight;
  col+=vec3(.012,.019,.036)*pow(max(dot(d,uMoonDir),0.),12.)*uNight;
  if(view.y<0.)col*=mix(1.,.55,clamp(-view.y*3.,0.,1.));
  fragColor=vec4(col,1.);
}`;
// карта облучённости: косинусная свёртка неба и отражённого от земли света
const irrFS=COMMON+`
in vec2 vUv; out vec4 fragColor;
void main(){
  float u=(vUv.x-.5)*6.2831853,t=vUv.y*2.-1.;float el=sign(t)*t*t*1.5707963;
  vec3 n=vec3(cos(el)*cos(u),sin(el),cos(el)*sin(u));
  vec3 T=normalize(cross(n,abs(n.y)>.95?vec3(1,0,0):vec3(0,1,0))),B=cross(n,T),sum=vec3(0);
  for(int i=0;i<96;i++){
    float r=sqrt((float(i)+.5)/96.),a=float(i)*2.39996;
    vec3 d=T*cos(a)*r+B*sin(a)*r+n*sqrt(max(1.-r*r,0.));
    vec3 s=skyColor(normalize(vec3(d.x,max(d.y,.03),d.z)));
    sum+=mix(uGround,s,smoothstep(-.18,.1,d.y));
  }
  fragColor=vec4(sum/96.,1.);
}`;
/* ---------- Объёмные облака: панорама, обновляется по полосам ---------- */
const cloudFS=COMMON+`
uniform sampler3D uCloud3D; uniform float uCloudT,uSteps;
in vec2 vUv; out vec4 fragColor;
const float RP=52000.,H0=820.,H1=1880.;
float hitShell(float dy,float h){float b=RP*dy;return -b+sqrt(b*b+2.*RP*h+h*h);}
float density(vec3 p,bool detail){
  float alt=length(p+vec3(0,RP,0))-RP,hf=(alt-H0)/(H1-H0);
  if(hf<0.||hf>1.)return 0.;
  vec2 xz=p.xz+uCloudT*vec2(7.,2.8);
  float cov=cloudCoverage(xz);if(cov<.012)return 0.;
  vec3 q=vec3(xz.x,alt,xz.y);
  float base=textureLod(uCloud3D,q*.00047,0.).r;
  float prof=smoothstep(0.,.09,hf)*(1.-smoothstep(.2+.7*cov,1.,hf));
  float d=clamp((base*prof-(1.-cov*.7))*3.1,0.,1.);
  if(d>0.&&detail){
    vec4 e=textureLod(uCloud3D,q*.0023+vec3(0.,uCloudT*.0022,0.),0.),f=textureLod(uCloud3D,q*.0071,0.);
    float er=(1.-(e.g*.68+f.b*.32))*.78;
    d=clamp((d-er*(1.-d*.55))/(1.-er*.55),0.,1.);
  }
  return d*smoothstep(0.,.18,hf);
}
float HG(float mu,float g){return (1.-g*g)/pow(1.+g*g-2.*g*mu,1.5);}
void main(){
  float az=(vUv.x-.5)*6.2831853,el=vUv.y*vUv.y*1.5707963+.0008;
  vec3 dir=vec3(cos(el)*cos(az),sin(el),cos(el)*sin(az));
  float mu=dot(dir,uLightDir);
  vec3 S=vec3(0);float T=1.;
  vec3 hz=skyColor(normalize(vec3(dir.x,max(dir.y,.04),dir.z)));
  // перистые облака высоко
  float tc=hitShell(dir.y,4600.);vec2 cu=(dir.xz*tc+uCloudT*vec2(11.,3.))*.000021;
  vec2 st=vec2(cu.x*.8+cu.y*.6,(cu.y*.8-cu.x*.6)*4.2);
  float wa=textureLod(uNoise,cu*1.9,0.).g;
  float ci=textureLod(uNoise,st*vec2(.55,1.)+wa*.22,0.).r*.62+textureLod(uNoise,st*vec2(1.7,3.3)+wa*.3,0.).b*.38;
  ci=smoothstep(.5,.83,ci)*smoothstep(.38,.68,textureLod(uNoise,cu*.63+.31,0.).a)*.62*mix(.55,1.,uCloudCov);
  float t0=hitShell(dir.y,H0),t1=min(hitShell(dir.y,H1),t0+5800.);
  float jit=.22+.56*h12(gl_FragCoord.xy);
  float ds=(t1-t0)/uSteps,t=t0+ds*jit;
  float phase=mix(HG(mu,.72),HG(mu,-.18),.38)*.62+.12;
  vec3 ambTop=uAmbSky*1.18+vec3(.004,.008,.017)*uNight,ambBot=uAmbSky*.52+uGround*.5+vec3(.002,.004,.009)*uNight;
  float wsum=0.,tsum=0.;
  for(int i=0;i<80;i++){
    if(float(i)>=uSteps||T<.015||t>t1)break;
    vec3 p=dir*t;float d=density(p,true);
    if(d>.001){
      float od=0.,lt=0.;
      for(int j=0;j<6;j++){float seg=28.*pow(1.75,float(j));od+=density(p+uLightDir*(lt+seg*.5),j<3)*seg;lt+=seg;}
      float tau=od*.021;
      float beer=exp(-tau)+.34*exp(-tau*.22)+.09*exp(-tau*.05);
      float powder=mix(1.-exp(-d*9.),1.,clamp(mu*.6+.5,0.,1.));
      float hf=clamp((length(p+vec3(0,RP,0))-RP-H0)/(H1-H0),0.,1.);
      vec3 lum=uLightCol*beer*phase*powder*.94+mix(ambBot,ambTop,hf)*.8;
      float a=1.-exp(-d*.026*ds);
      S+=T*a*lum;tsum+=T*a*t;wsum+=T*a;T*=1.-a;
    }
    t+=ds;
  }
  float dist=wsum>0.?tsum/wsum:t0;
  float fade=1.-exp(-dist*.000078);
  S=mix(S,hz*(1.-T),fade);
  vec3 ciCol=uAmbSky*.85+uLightCol*(.22+.55*pow(max(mu,0.),5.));
  ciCol=mix(ciCol,hz,1.-smoothstep(.03,.28,dir.y));
  S+=T*ci*ciCol;T*=1.-ci;
  float low=smoothstep(.004,.07,dir.y);
  fragColor=vec4(S*low,mix(1.,T,low));
}`;
const sliceVS=`precision highp float;in vec3 position;uniform vec2 uSlice;out vec2 vUv;void main(){vUv=vec2(mix(uSlice.x,uSlice.y,position.x),position.y);gl_Position=vec4(vUv*2.-1.,0.,1.);}`;
const CLOUDS=`
uniform sampler2D uCloudA,uCloudB; uniform float uCloudMix;
vec4 clouds(vec3 d){
  if(d.y<=0.)return vec4(0,0,0,1);
  vec2 uv=vec2(atan(d.z,d.x)/6.2831853+.5,sqrt(asin(clamp(d.y,0.,1.))/1.5707963));
  vec2 px=.72/vec2(textureSize(uCloudA,0));vec4 s=vec4(0);
  for(int i=0;i<4;i++){vec2 o=vec2(i<2?-1.:1.,(i&1)==0?-1.:1.)*px;if(i==1||i==2)o*=.55;s+=mix(textureLod(uCloudA,uv+o,0.),textureLod(uCloudB,uv+o,0.),uCloudMix);}
  return s*.25;
}`;
/* ---------- Млечный Путь: запекается один раз в равнопромежуточную карту ---------- */
const milkyFS=`precision highp float;in vec2 vUv;out vec4 o;uniform vec3 uGC,uGN;
float h31(vec3 p){p=fract(p*.3183099+vec3(.1,.37,.71));p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(mix(h31(i),h31(i+vec3(1,0,0)),f.x),mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x),mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y),f.z);}
float fb(vec3 p){float s=0.,a=.5;for(int i=0;i<6;i++){s+=a*vn(p);p=p*2.03+vec3(1.7,9.2,3.1);a*=.5;}return s*1.016;}
void main(){
  float az=(vUv.x-.5)*6.2831853,el=(vUv.y-.5)*3.14159265;
  vec3 d=vec3(cos(el)*cos(az),sin(el),cos(el)*sin(az));
  vec3 Y=cross(uGN,uGC);
  float lat=asin(clamp(dot(d,uGN),-1.,1.)),lon=atan(dot(d,Y),dot(d,uGC));
  vec3 warp=vec3(fb(d*3.4),fb(d*3.4+7.3),fb(d*3.4+13.9))-.5;
  vec3 wp=d+warp*.2;
  float bent=lat+warp.x*.1;
  float width=.13+.085*exp(-lon*lon/.7);
  float band=exp(-bent*bent/(width*width));
  float wide=exp(-bent*bent/.19);
  float core=exp(-lon*lon/.42-bent*bent/.030);
  float cl=fb(wp*8.5),fine=fb(wp*27.),grain=fb(wp*74.);
  float star=pow(clamp(cl*1.5-.17,0.,1.),2.4)*(.45+1.1*fine)*(.65+.7*grain);
  // тёмные пылевые туманности и «великая расщелина»
  float dn=fb(wp*7.2+11.),df=fb(wp*18.+warp*2.4);
  float lane=bent+.028*sin(lon*3.1)+(fb(d*5.1+4.)-.5)*.13;
  float rift=exp(-pow(lane/.036,2.))*smoothstep(.34,.62,df);
  float dust=clamp(smoothstep(.44,.66,dn*.55+df*.45)*exp(-bent*bent/.017)*1.15+rift*1.1,0.,1.);
  float fil=smoothstep(.54,.72,fb(wp*31.+warp*5.))*exp(-bent*bent/.012);
  dust=clamp(dust+fil*.55,0.,1.);
  vec3 outer=vec3(.46,.58,.92),warm=vec3(1.,.74,.47);
  vec3 c=mix(outer,warm,clamp(core*1.5+exp(-lon*lon/1.6)*.25,0.,1.))*(band*(.045+.80*star)+core*(.17+.95*star));
  c+=vec3(.22,.27,.45)*wide*.022;
  c*=mix(vec3(1),vec3(.15,.095,.068),dust);
  // эмиссионные (розовые) и отражательные (голубые) туманности
  float ne=pow(clamp((vn(wp*15.+3.)*.65+vn(wp*37.)*.35-.62)*3.6,0.,1.),2.)*band*(.5+fine);
  float nb=pow(clamp((vn(wp*19.+31.)*.7+vn(wp*43.)*.3-.66)*3.6,0.,1.),2.)*band;
  c+=vec3(1.,.24,.40)*ne*.46+vec3(.22,.5,1.)*nb*.24;
  // неразрешённые звёзды
  vec3 g=d*620.;float h=h31(floor(g));
  float thr=.992-band*.055*(1.-dust*.8);
  c+=mix(vec3(1.,.82,.64),vec3(.72,.82,1.),h31(floor(g)+5.))*step(thr,h)*smoothstep(.55,.1,length(fract(g)-.5))*(.10+.65*pow(h31(floor(g)+9.),4.));
  // далёкая галактика
  vec3 ac=normalize(uGN*.62+Y*.55-uGC*.2),ax=normalize(cross(ac,uGN)),ay=cross(ac,ax);
  vec2 q=vec2(dot(d,ax)*.82+dot(d,ay)*.57,-dot(d,ax)*.57+dot(d,ay)*.82);
  if(dot(d,ac)>0.)c+=vec3(.75,.72,.82)*(exp(-length(q*vec2(26.,85.)))*.30+exp(-length(q*vec2(150.,330.)))*.55);
  o=vec4(c,1.);
}`;
const skyFS=COMMON+CLOUDS+`
uniform sampler2D uMilky; uniform float uStarAngle;
in vec2 vUv; out vec4 fragColor;
float h31(vec3 p){p=fract(p*.1031);p+=dot(p,p.zyx+31.32);return fract((p.x+p.y)*p.z);}
vec3 starLayer(vec3 d,float N,float thresh,float gain){
  vec3 g=d*N,id=floor(g);float h=h31(id);
  if(h<thresh)return vec3(0);
  vec3 rn=vec3(h31(id+1.7),h31(id+5.3),h31(id+9.1));
  vec3 sp=normalize(id+.25+.5*rn)*N;
  float r=length(g-sp)/N/max(uPix,.0004);
  float m=h31(id+3.3),flux=(.08+pow(m,7.)*2.4)*gain;
  float tp=h31(id+13.7);
  vec3 col=tp<.16?vec3(1.,.66,.42):tp<.4?vec3(1.,.87,.68):tp<.78?vec3(1.,.97,.95):vec3(.66,.78,1.);
  float tw=1.+.35*sin(uTime*(2.+rn.x*5.)+rn.y*40.)*(1.-smoothstep(.05,.55,d.y));
  float s=exp(-r*r*2.1)+step(.97,m)*.055*exp(-r*.6);
  return col*s*flux*tw;
}
vec3 rotAxis(vec3 v,vec3 a,float t){return v*cos(t)+cross(a,v)*sin(t)+a*dot(a,v)*(1.-cos(t));}
void main(){
  vec2 nd=vUv*2.-1.-uJitter;vec3 d=normalize(uFwd+uRight*nd.x*uTan.x+uUp*nd.y*uTan.y);
  vec3 c=skyColor(d);
  vec4 cl=clouds(d);
  float mu=dot(d,uSunDir);
  // солнце с потемнением к краю и ореолом
  float sr=acos(clamp(mu,-1.,1.))/.0105;
  if(sr<1.&&d.y>-.01)c+=uSunCol*(14.*(.45+.55*sqrt(1.-sr*sr)))*smoothstep(1.,.86,sr);
  c+=uSunCol*(pow(max(mu,0.),2200.)*.42+pow(max(mu,0.),240.)*.035+pow(max(mu,0.),24.)*.007);
  if(uNight>.01){
    float ext=smoothstep(.012,.24,d.y);
    vec3 sd=rotAxis(d,normalize(vec3(.12,.83,-.55)),-uStarAngle);
    vec2 muv=vec2(atan(sd.z,sd.x)/6.2831853+.5,asin(clamp(sd.y,-1.,1.))/3.14159265+.5);
    vec3 milky=textureLod(uMilky,muv,0.).rgb;
    float ml=dot(milky,vec3(.33));
    vec3 stars=starLayer(sd,95.,.982,1.5)+starLayer(sd,235.,.987-ml*.012,.62)+starLayer(sd,520.,.990-min(ml*.09,.04),.28);
    c+=(milky*.33+stars*.85)*uNight*ext*mix(vec3(1.,.82,.64),vec3(1),smoothstep(.02,.4,d.y));
    // метеоры
    float per=8.5,mid=floor(uTime/per),lt=mod(uTime,per);
    if(lt<1.1){
      vec3 a=normalize(vec3(h31(vec3(mid,1,2))*1.6-.8,.35+.5*h31(vec3(mid,3,4)),-.7));
      vec3 v=normalize(vec3(h31(vec3(mid,5,6))-.5,-.35-.3*h31(vec3(mid,7,8)),.25*(h31(vec3(mid,9,1))-.5)));
      vec3 hd=normalize(a+v*lt*.36),tl=normalize(a+v*max(lt-.3,0.)*.36),ab=hd-tl;
      float k=clamp(dot(d-tl,ab)/max(dot(ab,ab),1e-6),0.,1.),dd=length(d-tl-ab*k)/uPix;
      c+=vec3(.75,.88,1.)*exp(-dd*dd*.55)*k*k*1.6*sin(lt/1.1*3.14159)*uNight*ext;
    }
    // луна: фаза, моря, кратеры
    vec3 mx=normalize(cross(uMoonDir,vec3(0,1,0))),my=cross(mx,uMoonDir);vec2 m=vec2(dot(d,mx),dot(d,my))/.025;float r=length(m);
    if(dot(d,uMoonDir)>0.&&r<1.02){
      vec3 nm=vec3(m,sqrt(max(1.-r*r,0.)));
      float lit=smoothstep(-.06,.3,dot(nm,normalize(vec3(-.62,.28,.72))));
      vec2 muv2=nm.xy/(nm.z+1.4);
      float maria=smoothstep(.43,.63,N4(muv2*.43+.23).r*.7+N4(muv2*1.3+.61).g*.3);
      float cr=N4(muv2*2.9+.11).b*.6+N4(muv2*7.7).a*.4;
      vec3 alb=vec3(1.,.98,.93)*(mix(.92,.46,maria))*(.72+.56*cr);
      vec3 moon=alb*(lit*(.55+.45*sqrt(nm.z))*.27+.006);
      c=mix(c,moon,smoothstep(1.015,.975,r)*uNight);
    }
    float mm=max(dot(d,uMoonDir),0.);c+=vec3(.11,.14,.21)*(pow(mm,2600.)*.35+pow(mm,180.)*.045)*uNight;
  }
  c=c*cl.a+cl.rgb;
  fragColor=vec4(c,1.);
}`;
const skyVS=`precision highp float;in vec3 position;out vec2 vUv;void main(){vUv=position.xy*.5+.5;gl_Position=vec4(position.xy,1.,1.);}`;
function fsTriangle(){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(new Float32Array([-1,-1,0,3,-1,0,-1,3,0]),3));return g;}
const skyU={uCloudA:U.uCloudA,uCloudB:U.uCloudB,uCloudMix:U.uCloudMix,uMilky:U.uMilky,uStarAngle:U.uStarAngle};
const skyScene=new THREE.Scene();{const m=new THREE.Mesh(fsTriangle(),material(skyVS,skyFS,skyU,{depthWrite:false}));m.frustumCulled=false;skyScene.add(m);}
const linGLSL=`float linZ(float d){return ${(2*0.12*4200).toFixed(2)}/(${(4200.12).toFixed(2)}-(d*2.-1.)*${(4199.88).toFixed(2)});}`;
const waterVS=COMMON+`
in vec3 position; out vec3 vP; out vec3 vGN;
void main(){
  vec3 p=vec3(position.x+uCam.x,0.,position.z+uCam.z);
  vec2 xz=p.xz;float att=1.-smoothstep(25.,130.,length(position.xz));vec3 n=vec3(0,1,0);
  vec4 W[4]=vec4[4](vec4(.8,.6,7.3,.014),vec4(-.35,.94,4.1,.007),vec4(.97,-.22,2.6,.004),vec4(.1,-1.,11.,.017));
  for(int i=0;i<4;i++){float k=6.2831853/W[i].z,c=sqrt(9.8/k),f=k*(dot(W[i].xy,xz)-c*uTime*.55),a=W[i].w*att;
    p.x+=W[i].x*a*.6*cos(f);p.z+=W[i].y*a*.6*cos(f);p.y+=a*sin(f);n.x-=W[i].x*k*a*cos(f);n.z-=W[i].y*k*a*cos(f);}
  vP=p;vGN=n;gl_Position=uVP*vec4(p,1.);
}`;
const waterFS=COMMON+OUT+CLOUDS+linGLSL+`
uniform sampler2D uSceneC,uSceneD,uRefl; uniform vec2 uRes; uniform float uHasRefl;
in vec3 vP; in vec3 vGN;
vec2 slopes(vec2 uv){return texture(uWaterTex,uv).rg*2.-1.;}
void main(){
  vec3 toC=uCam-vP;float dist=length(toC);vec3 V=toC/dist;
  vec2 p=vP.xz;mat2 R1=mat2(.8,.6,-.6,.8),R2=mat2(.28,-.96,.96,.28);
  // участки ряби и зеркальной глади
  float gust=N4(p*.0062+uTime*vec2(.0042,.0017)).r*.7+N4(p*.019-uTime*vec2(.006,.002)).g*.3;
  float ripple=.06+.94*smoothstep(.45,.7,gust);
  vec2 s=slopes(p*.093+uTime*vec2(.0130,.0082))*.55
        +transpose(R1)*slopes(R1*p*.041-uTime*vec2(.0064,-.0075))*.50
        +transpose(R2)*slopes(R2*p*.29+uTime*vec2(-.027,.031))*.40*ripple
        +slopes(p*.0137+uTime*vec2(.0023,.0031))*.30;
  s*=(.038+.135*ripple);
  vec3 N=normalize(vec3(vGN.x-s.x,1.,vGN.z-s.y));
  vec2 uv=gl_FragCoord.xy/uRes;float wz=linZ(gl_FragCoord.z);
  float sz=linZ(textureLod(uSceneD,uv,0.).r);
  float thick=max(sz-wz,0.)*dist/wz,depth=thick*max(V.y,.03);
  vec2 ruv=uv+N.xz*.035*clamp(depth,0.,1.);
  float rz=linZ(textureLod(uSceneD,ruv,0.).r);
  if(rz<wz){ruv=uv;rz=sz;}
  float rt=max(rz-wz,0.)*dist/wz+max(-(uCam.y-(uCam.y-vP.y)*rz/wz),0.)*.5;
  vec3 refr=textureLod(uSceneC,ruv,0.).rgb;
  vec3 trans=exp(-rt*vec3(.46,.155,.135));
  vec3 inscatter=vec3(.010,.050,.044)*(uAmbSky*1.7+uLightCol*max(uLightDir.y,0.)*.55+.002);
  refr=refr*trans+inscatter*(1.-exp(-rt*.28));
  // рассеяние света в гребнях волн
  float crest=pow(max(dot(-V.xz,normalize(uLightDir.xz+1e-4)),0.),4.)*clamp(length(s)*3.2,0.,1.);
  refr+=vec3(.012,.085,.060)*uLightCol*crest*.22*smoothstep(.1,1.2,depth);
  // отражение
  float alpha=.022+.060*smoothstep(12.,240.,dist)*ripple;
  vec3 Rf=reflect(-V,N),R0=reflect(-V,vec3(0,1,0)),dR=Rf-R0;
  vec3 refl;
  if(uHasRefl>.5){
    vec3 m=vec3(dR.x,-dR.y,dR.z);
    vec2 off=vec2(dot(m,uRight)/uTan.x,dot(m,uUp)/uTan.y)*.5*mix(.55,.2,smoothstep(5.,140.,dist));
    vec2 ru=uv+off;float spread=alpha*.34+.0008;
    refl=vec3(0);
    float wt=0.;
    for(int i=-3;i<=3;i++){float w=1.-abs(float(i))*.22;refl+=w*textureLod(uRefl,clamp(ru+vec2(0.,float(i)*spread*(.7+.6*ign(gl_FragCoord.xy+float(i)))),vec2(.002),vec2(.998)),0.).rgb;wt+=w;}
    refl/=wt;
  }else{
    Rf.y=abs(Rf.y)+.004;Rf=normalize(Rf);vec4 cl=clouds(Rf);refl=skyColor(Rf)*cl.a+cl.rgb;
  }
  float nv=clamp(dot(N,V),0.,1.);
  float fres=.021+.979*pow(1.-nv,5.);
  fres=min(fres,mix(1.,.72,smoothstep(.02,.09,alpha)));
  vec3 col=mix(refr,refl,fres);
  // солнечная/лунная дорожка
  float sh=shadowAt(vP,vec3(0,1,0));
  vec3 ns=normalize(vec3(N.x*1.25,N.y,N.z*1.25));
  col+=specGGX(ns,V,uLightDir,sqrt(alpha*1.15),.021)*sh*(1.+uNight*.8);
  float spark=pow(max(dot(reflect(-V,normalize(vec3(-s.x*2.1,1.,-s.y*2.1))),uLightDir),0.),1400.);
  col+=uLightCol*spark*sh*2.4*ripple*(1.-smoothstep(60.,220.,dist));
  // кружевная пена у самой кромки
  float f1=texture(uWaterTex,p*.31+uTime*vec2(.011,.006)).b,f2=texture(uWaterTex,p.yx*.47-uTime*vec2(.008,.012)).b;
  float lap=.5+.5*sin(depth*34.-uTime*1.5+N4(p*.21).r*9.);
  float foam=(1.-smoothstep(.015,.2,depth))*smoothstep(.16,.62,f1*f2+lap*.2*f1+(1.-smoothstep(0.,.045,depth))*.2);
  col=mix(col,(ambientAt(vec3(0,1,0))+uLightCol*sh*max(uLightDir.y,.12))*.62,foam*.72);
  col=applyFog(col,vP);
  col=mix(textureLod(uSceneC,uv,0.).rgb,col,smoothstep(0.,.055,depth));
  fragColor=vec4(col,1.);
}`;
const rtOpt={type:THREE.HalfFloatType,minFilter:THREE.LinearFilter,magFilter:THREE.LinearFilter,depthBuffer:false};
function makeRT(w,h,depth,extra){const o=Object.assign({},rtOpt,extra||{});if(depth){o.depthBuffer=true;o.depthTexture=new THREE.DepthTexture(w,h);}return new THREE.WebGLRenderTarget(w,h,o);}
const rtOpaque=makeRT(4,4,true),rtMain=makeRT(4,4,true),rtLDR=makeRT(4,4,false,{type:THREE.UnsignedByteType});
const rtRefl=makeRT(4,4,false,{depthBuffer:true});
const bloomRT=[0,1,2,3,4,5].map(()=>makeRT(4,4,false)),rtRays=makeRT(4,4,false);
const rtSky=makeRT(384,192,false);rtSky.texture.wrapS=THREE.RepeatWrapping;U.uSkyLUT.value=rtSky.texture;
const rtIrr=makeRT(48,24,false);rtIrr.texture.wrapS=THREE.RepeatWrapping;U.uIrr.value=rtIrr.texture;

const waterU={uSceneC:F(rtOpaque.texture),uSceneD:F(rtOpaque.depthTexture),uRefl:F(rtRefl.texture),uRes:F(new THREE.Vector2()),uHasRefl:F(1),uCloudA:U.uCloudA,uCloudB:U.uCloudB,uCloudMix:U.uCloudMix};
const waterScene=new THREE.Scene();{
  const R=160,S=220,pos=[0,0,0],idx=[];
  for(let i=1;i<=R;i++){const r=(Math.exp(i/R*6.2)-1)/(Math.exp(6.2)-1)*2800;for(let s=0;s<S;s++){const a=s/S*6.2831853;pos.push(Math.cos(a)*r,0,Math.sin(a)*r);}}
  for(let s=0;s<S;s++)idx.push(0,1+(s+1)%S,1+s);
  for(let i=0;i<R-1;i++)for(let s=0;s<S;s++){const a=1+i*S+s,b=1+i*S+(s+1)%S,c=a+S,d=b+S;idx.push(a,b,c,b,d,c);}
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(pos),3));g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx),1));
  const m=new THREE.Mesh(g,material(waterVS,waterFS,waterU,{side:THREE.DoubleSide}));m.frustumCulled=false;waterScene.add(m);
}
const fxScene=new THREE.Scene();
function sprites(count,pos,idx,vs,fs,opts,seed){
  const g=new THREE.InstancedBufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(pos),3));g.setIndex(new THREE.BufferAttribute(new Uint16Array(idx),1));
  const r=rng(seed),d=new Float32Array(count*4);for(let i=0;i<d.length;i++)d[i]=r();g.setAttribute('aI',new THREE.InstancedBufferAttribute(d,4));g.instanceCount=count;
  const m=new THREE.Mesh(g,material(vs,fs,{uHeight:U.uHeight},opts));m.frustumCulled=false;fxScene.add(m);return m;
}
const quad=[-1,-1,0,1,-1,0,1,1,0,-1,1,0],quadI=[0,1,2,0,2,3];
const motes=sprites(900,quad,quadI,COMMON+HEIGHTGLSL+`
in vec3 position; in vec4 aI; out vec2 vQ; out vec3 vC;
void main(){
  float T=44.;float night=step(.5,uNight);
  vec2 base=aI.xy*T+vec2(sin(uTime*.21+aI.w*30.),cos(uTime*.17+aI.z*40.))*1.8+vec2(uTime*.35,uTime*.12)*(1.-night);
  vec2 wp=base+floor((uCam.xz-base)/T+.5)*T;vec4 hd=heightAt(wp);
  float y=max(hd.x,0.)+.25+aI.z*mix(4.2,1.9,night)+sin(uTime*(.5+aI.w)+aI.x*50.)*.3;
  vec3 c=vec3(wp.x,y,wp.y);float d=distance(c,uCam);
  float fade=(1.-smoothstep(14.,21.,d))*smoothstep(.4,1.6,d);
  float blink=pow(max(sin(uTime*(1.1+aI.w*1.4)+aI.z*60.),0.),3.);
  float size=mix(.011+.012*aI.w,.042,night);fade*=mix(1.,smoothstep(1.5,5.,d),night);
  float glint=.18+1.2*pow(max(dot(normalize(c-uCam),uSunDir),0.),6.);
  vC=mix(uSunCol*vec3(.2,.17,.09)*glint,vec3(1.6,2.4,.35)*blink*2.2*step(aI.w,.55),abs(uNight*2.-1.)<1.?uNight:night)*fade;
  vQ=position.xy;gl_Position=uVP*vec4(c+(uRight*position.x+uUp*position.y)*size,1.);
}`,`precision highp float;in vec2 vQ;in vec3 vC;out vec4 o;void main(){float r=length(vQ);float a=exp(-r*r*14.)+.22*max(1.-r,0.);o=vec4(vC*a,1.);}`,
{transparent:true,depthWrite:false,blending:THREE.AdditiveBlending},21);

const butterflies=sprites(26,[0,0,-.5,1,0,-.85,.95,0,.55,0,0,.35, 0,0,-.5,-1,0,-.85,-.95,0,.55,0,0,.35],[0,1,2,0,2,3,4,5,6,4,6,7],COMMON+HEIGHTGLSL+`
in vec3 position; in vec4 aI; out vec2 vQ; out vec3 vC; out vec3 vP;
void main(){
  float T=38.,t=uTime*(.35+.25*aI.w)+aI.z*50.;
  vec2 base=aI.xy*T+vec2(sin(t)*2.6+sin(t*2.3),cos(t*.8)*2.6+cos(t*1.9));
  vec2 wp=base+floor((uCam.xz-base)/T+.5)*T;vec4 hd=heightAt(wp);
  vec2 vel=vec2(cos(t)*2.6+2.3*cos(t*2.3),-2.1*sin(t*.8)-1.9*sin(t*1.9));vec2 f=normalize(vel+1e-4),r=vec2(-f.y,f.x);
  float flap=sin(uTime*(13.+aI.w*6.)+aI.z*20.)*1.15;
  vec3 l=position*.085;float ax=abs(l.x);l=vec3(sign(l.x)*ax*cos(flap),ax*sin(flap),l.z);
  vec3 c=vec3(wp.x,max(hd.x,0.)+.65+aI.w*.9+sin(t*3.1)*.28,wp.y);
  vec3 p=c+vec3(r.x*l.x-f.x*l.z,l.y,r.y*l.x-f.y*l.z);
  vQ=position.xz;vP=p;vC=aI.w<.35?vec3(1.,.45,.04):aI.w<.7?vec3(.2,.5,1.):vec3(1.,.9,.55);
  gl_Position=uNight>.5?vec4(0,0,2,1):uVP*vec4(p,1.);
}`,COMMON+`out vec4 fragColor;in vec2 vQ;in vec3 vC;in vec3 vP;
void main(){vec2 q=vec2(abs(vQ.x),vQ.y);if(length((q-vec2(.5,-.36))/vec2(.54,.46))>1.&&length((q-vec2(.42,.2))/vec2(.45,.38))>1.)discard;
  float edge=smoothstep(.62,.95,length(q*vec2(1.,1.15)));vec3 c=mix(vC,vec3(.04,.02,.01),edge)*(uLightCol*.65+uAmbSky);fragColor=vec4(applyFog(c,vP),1.);}`,{side:THREE.DoubleSide},33);

const birds=sprites(15,[0,0,-.45, 0,0,.25, 1.5,0,.18, 0,0,-.45, -1.5,0,.18, 0,0,.25],[0,1,2,3,4,5],COMMON+`
in vec3 position; in vec4 aI;
void main(){
  float a=uTime*.075;float i=float(gl_InstanceID);float row=floor((i+1.)/2.),sd=mod(i,2.)*2.-1.;
  vec3 center=vec3(sin(a)*170.,46.+sin(a*2.3)*9.,cos(a)*170.-90.)+vec3(floor(uCam.x/600.+.5),0.,floor(uCam.z/600.+.5))*600.;
  vec2 f=normalize(vec2(cos(a),-sin(a))),r=vec2(-f.y,f.x);
  vec3 off=vec3(r.x*row*sd*3.1-f.x*row*2.6,aI.x*1.6,r.y*row*sd*3.1-f.y*row*2.6);
  vec3 l=position;float flap=sin(uTime*(5.2+aI.y)+aI.z*6.283)*(.35+.65*step(-.2,sin(uTime*.6+aI.w*6.)));l.y+=abs(l.x)*flap*.5;
  vec3 p=center+off+vec3(r.x*l.x-f.x*l.z,l.y,r.y*l.x-f.y*l.z);
  gl_Position=uNight>.5?vec4(0,0,2,1):uVP*vec4(p,1.);
}`,`precision highp float;out vec4 o;uniform vec3 uAmbSky;void main(){o=vec4(uAmbSky*.07+.004,1.);}`,{side:THREE.DoubleSide},44);
function shadowRT(s){const rt=new THREE.WebGLRenderTarget(s,s,{depthBuffer:true,depthTexture:new THREE.DepthTexture(s,s),minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter});rt.depthTexture.minFilter=rt.depthTexture.magFilter=THREE.NearestFilter;return rt;}
const shadowRTs=[shadowRT(2048),shadowRT(2048)];
const dummyDepth=new THREE.DataTexture(new Uint8Array([255,255,255,255]),1,1,THREE.RGBAFormat,THREE.UnsignedByteType);dummyDepth.needsUpdate=true;
const sR=new THREE.Vector3(),sU=new THREE.Vector3(),sC=new THREE.Vector3(),sL=new THREE.Vector3(),UP=new THREE.Vector3(0,1,0),fwdFlat=new THREE.Vector3(),savedVP=new THREE.Matrix4();
const casterState=[];
function renderShadow(idx,half){
  const rt=shadowRTs[idx],mat=idx?U.uSM1.value:U.uSM0.value;
  sL.copy(U.uLightDir.value);sR.crossVectors(UP,sL).normalize();sU.crossVectors(sL,sR);
  sC.copy(camera.position).addScaledVector(fwdFlat,half*0.62);
  const tx=2*half/rt.width,cr=Math.round(sC.dot(sR)/tx)*tx,cu=Math.round(sC.dot(sU)/tx)*tx,cl=sC.dot(sL),D=420;
  mat.set(sR.x/half,sR.y/half,sR.z/half,-cr/half, sU.x/half,sU.y/half,sU.z/half,-cu/half, -sL.x/D,-sL.y/D,-sL.z/D,cl/D, 0,0,0,1);
  U.uVP.value.copy(mat);
  const kids=scene.children;
  for(let i=0;i<kids.length;i++){const m=kids[i];casterState[i]=m.visible;
    if(m.material===terrainMat){casterState[i]=m.visible;m.userData.old=m.material;m.material=terrainDepthMat;}
    else if(m.userData.depth){m.userData.old=m.material;m.material=m.userData.depth;}
    else if(!m.isGroup&&!gameMeshSet.has(m))m.visible=false;}
  for(const g of gameMeshes){g.sv=g.mesh.visible;
    if(g.cast){g.mesh.userData.old=g.mesh.material;g.mesh.material=g.depth;g.mesh.visible=true;}
    else g.mesh.visible=false;}
  for(let i=0;i<shown.length;i++){const c=shown[i];c.mesh.visible=Math.hypot(c.cx-sC.x,c.cz-sC.z)<c.size*0.72+half*1.7;}
  renderer.setRenderTarget(rt);renderer.clear();renderer.render(scene,camera);
  for(let i=0;i<kids.length;i++){const m=kids[i];if(m.userData.old){m.material=m.userData.old;m.userData.old=null;}m.visible=casterState[i];}
  for(const g of gameMeshes){if(g.mesh.userData.old){g.mesh.material=g.mesh.userData.old;g.mesh.userData.old=null;}g.mesh.visible=g.sv;}
  U.uVP.value.copy(savedVP);
}
const quadScene=new THREE.Scene(),quadCam=new THREE.OrthographicCamera(-1,1,1,-1,0,1),quadMesh=new THREE.Mesh(fsTriangle(),null);quadMesh.frustumCulled=false;quadScene.add(quadMesh);
const stripGeo=(()=>{const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(new Float32Array([0,0,0,1,0,0,1,1,0,0,1,0]),3));g.setIndex(new THREE.BufferAttribute(new Uint16Array([0,1,2,0,2,3]),1));return g;})();
const stripScene=new THREE.Scene(),stripMesh=new THREE.Mesh(stripGeo,null);stripMesh.frustumCulled=false;stripScene.add(stripMesh);
const P=`precision highp float;precision highp sampler2D;in vec2 vUv;out vec4 o;float ig(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}`;
const noDepth={depthTest:false,depthWrite:false};
const pm=(fs,u,opts=noDepth)=>new THREE.RawShaderMaterial({glslVersion:THREE.GLSL3,vertexShader:FSVS,fragmentShader:P+fs,uniforms:u,...opts});
function pass(mat,target,clear){quadMesh.material=mat;renderer.setRenderTarget(target);if(clear)renderer.clear();renderer.render(quadScene,quadCam);}

const rtAO=makeRT(4,4,false),rtAOb=makeRT(4,4,false),rtVol=makeRT(4,4,false),rtVolB=makeRT(4,4,false);
const hist=[makeRT(4,4,false),makeRT(4,4,false)],adapt=[makeRT(1,1,false),makeRT(1,1,false)];
const aoMat=pm(linGLSL+`uniform sampler2D tD;uniform vec2 uTan,uPx;uniform float uN,uFrame;
vec3 vp(vec2 uv){float z=linZ(textureLod(tD,uv,0.).r);return vec3((uv*2.-1.)*uTan*z,-z);}
void main(){float d=textureLod(tD,vUv,0.).r;vec3 p=vp(vUv);float z=-p.z;
 if(d>.99999||z>110.){o=vec4(1.,1.,1.,z);return;}
 vec3 a=vp(vUv+vec2(uPx.x,0))-p,b=p-vp(vUv-vec2(uPx.x,0)),c=vp(vUv+vec2(0,uPx.y))-p,e=p-vp(vUv-vec2(0,uPx.y));
 vec3 n=normalize(cross(abs(a.z)<abs(b.z)?a:b,abs(c.z)<abs(e.z)?c:e));
 float R=.55+z*.012,rs=min(R/(z*uTan.y)*.5,.09);float ang=(ig(gl_FragCoord.xy)+fract(uFrame*.618))*6.2832,occ=0.;
 for(float i=0.;i<24.;i++){if(i>=uN)break;float r=(i+.6)/uN,an=ang+i*2.39996;
  vec3 v=vp(vUv+vec2(cos(an)*uTan.y/uTan.x,sin(an))*rs*r)-p;float vv=dot(v,v);
  occ+=max(dot(v,n)-.004*z-.012,0.)/(vv+.06)*max(1.-vv/(R*R*2.5),0.);}
 float ao=clamp(1.-occ*R*2.3/uN,0.,1.);ao=mix(ao,1.,smoothstep(55.,110.,z));
 o=vec4(ao,ao,ao,z);}`,{tD:F(rtOpaque.depthTexture),uTan:U.uTan,uPx:F(new THREE.Vector2()),uN:F(12),uFrame:F(0)});
const blurMat=pm(`uniform sampler2D tC;uniform vec2 uPx;
void main(){vec4 c=texture(tC,vUv);float z=c.a,ws=0.;vec3 s=vec3(0);
 for(int j=-2;j<2;j++)for(int i=-2;i<2;i++){vec4 q=texture(tC,vUv+(vec2(i,j)+.5)*uPx);float w=max(.001,1.-abs(q.a-z)/(.06*z+.15));s+=q.rgb*w;ws+=w;}
 o=vec4(s/ws,z);}`,{tC:F(null),uPx:F(new THREE.Vector2())});
const volFS=COMMON+linGLSL+`
uniform sampler2D tD; uniform float uSteps,uFrame,uMist;
in vec2 vUv; out vec4 fragColor;
float lit(vec3 p){
  vec3 a=(uSM0*vec4(p,1.)).xyz*.5+.5;
  if(all(greaterThan(a,vec3(.02)))&&all(lessThan(a,vec3(.98))))return step(a.z-.0012,textureLod(uShadow0,a.xy,0.).r);
  vec3 b=(uSM1*vec4(p,1.)).xyz*.5+.5;
  if(all(greaterThan(b,vec3(.01)))&&all(lessThan(b,vec3(.99))))return step(b.z-.002,textureLod(uShadow1,b.xy,0.).r);
  return 1.;
}
void main(){
  float z=linZ(textureLod(tD,vUv,0.).r);
  vec2 nd=vUv*2.-1.-uJitter;vec3 ray=uFwd+uRight*nd.x*uTan.x+uUp*nd.y*uTan.y;
  float rl=length(ray);vec3 dir=ray/rl;float len=min(z*rl,90.);
  float j=fract(ign(gl_FragCoord.xy)+uFrame*.618),ds=len/uSteps,acc=0.;
  for(float i=0.;i<40.;i++){
    if(i>=uSteps)break;
    float t=(i+j)*ds;vec3 p=uCam+dir*t;
    float mist=uMist*exp(-max(p.y,0.)*.55)*smoothstep(.35,.75,textureLod(uNoise,p.xz*.018+uTime*vec2(.006,.002),0.).r)*4.;
    float dn=exp(-max(p.y-1.,0.)*.085)+mist;
    acc+=lit(p)*cloudShadow(p)*dn*exp(-t*.012)*ds;
  }
  float mu=dot(dir,uLightDir),g=.66;
  float ph=(1.-g*g)/pow(1.+g*g-2.*g*mu,1.5)*.16+.05;
  fragColor=vec4(uLightCol*acc*ph*.0030,z);
}`;
const volMat=material(FSVS,volFS,{tD:F(rtOpaque.depthTexture),uSteps:F(20),uFrame:F(0),uMist:F(0)},noDepth);
const volAddMat=pm(`uniform sampler2D tC;void main(){o=vec4(texture(tC,vUv).rgb,1.);}`,{tC:F(rtVolB.texture)},{...noDepth,transparent:true,blending:THREE.AdditiveBlending});
const copyMat=pm(`uniform sampler2D tC,tD,tAO;uniform float uAO;void main(){float d=texture(tD,vUv).r;float ao=uAO>0.?mix(1.,texture(tAO,vUv).r,uAO):1.;o=vec4(texture(tC,vUv).rgb*ao,1.);gl_FragDepth=d;}`,
  {tC:F(rtOpaque.texture),tD:F(rtOpaque.depthTexture),tAO:F(rtAOb.texture),uAO:F(1)},{depthTest:true,depthWrite:true,depthFunc:THREE.AlwaysDepth});
const skyLutMat=material(FSVS,skyLutFS,{uSkyLUT:F(null),uIrr:F(null)},noDepth);
const irrMat=material(FSVS,irrFS,{uIrr:F(null)},noDepth);
const cloudMat=material(sliceVS,cloudFS,{uCloud3D:F(cloud3D),uCloudT:F(0),uSteps:F(48),uSlice:F(new THREE.Vector2(0,1))},noDepth);
const milkyMat=new THREE.RawShaderMaterial({glslVersion:THREE.GLSL3,vertexShader:sliceVS,fragmentShader:milkyFS,
  uniforms:{uSlice:F(new THREE.Vector2(0,1)),uGC:F(new THREE.Vector3()),uGN:F(new THREE.Vector3())},...noDepth});
{ // центр галактики — над горами впереди, полоса уходит вверх наискосок
  const c=new THREE.Vector3(-.27,.25,-.93).normalize(),t=new THREE.Vector3(.56,.82,.06);t.addScaledVector(c,-t.dot(c)).normalize();
  milkyMat.uniforms.uGC.value.copy(c);milkyMat.uniforms.uGN.value.crossVectors(c,t).normalize();}
function stripPass(mat,target,x0,x1){mat.uniforms.uSlice.value.set(x0,x1);stripMesh.material=mat;renderer.setRenderTarget(target);renderer.render(stripScene,quadCam);}

const taaMat=pm(linGLSL+`uniform sampler2D tCur,tHist,tD;uniform vec2 uPx,uTan,uJitter;uniform vec3 uCam,uFwd,uRight,uUp;uniform mat4 uPrevVP;uniform float uReset;
vec3 tm(vec3 c){return c/(1.+max(c.r,max(c.g,c.b)));}
vec3 itm(vec3 c){return c/max(1.-max(c.r,max(c.g,c.b)),.001);}
vec3 catmull(sampler2D t,vec2 uv){vec2 p=uv/uPx,c=floor(p-.5)+.5,f=p-c;
 vec2 w0=f*(-.5+f*(1.-.5*f)),w1=1.+f*f*(-2.5+1.5*f),w2=f*(.5+f*(2.-1.5*f)),w3=f*f*(-.5+.5*f),w12=w1+w2;
 vec2 a=(c-1.)*uPx,b=(c+2.)*uPx,m=(c+w2/w12)*uPx;
 vec4 s=vec4(textureLod(t,vec2(m.x,a.y),0.).rgb,1.)*(w12.x*w0.y)+vec4(textureLod(t,vec2(a.x,m.y),0.).rgb,1.)*(w0.x*w12.y)+vec4(textureLod(t,m,0.).rgb,1.)*(w12.x*w12.y)
  +vec4(textureLod(t,vec2(b.x,m.y),0.).rgb,1.)*(w3.x*w12.y)+vec4(textureLod(t,vec2(m.x,b.y),0.).rgb,1.)*(w12.x*w3.y);
 return max(s.rgb/s.a,0.);}
void main(){
 vec3 cur=vec3(0),m1=vec3(0),m2=vec3(0);float zmin=1.;
 for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){vec2 q=vUv+vec2(i,j)*uPx;vec3 s=tm(max(textureLod(tCur,q,0.).rgb,0.));m1+=s;m2+=s*s;if(i==0&&j==0)cur=s;zmin=min(zmin,textureLod(tD,q,0.).r);}
 m1/=9.;vec3 sd=sqrt(max(m2/9.-m1*m1,0.));
 float z=linZ(zmin);vec2 nd=vUv*2.-1.-uJitter;
 vec3 world=uCam+(uFwd+uRight*nd.x*uTan.x+uUp*nd.y*uTan.y)*z;
 vec4 pc=uPrevVP*vec4(world,1.);vec2 puv=pc.xy/pc.w*.5+.5,vel=puv-(nd*.5+.5),huv=vUv+vel;
 float blend=.12+clamp(length(vel/uPx)/40.,0.,.16);
 if(uReset>.5||pc.w<=0.||any(lessThan(huv,vec2(0)))||any(greaterThan(huv,vec2(1))))blend=1.;
 vec3 h=tm(catmull(tHist,huv));
 vec3 lo=m1-sd*1.3,hi=m1+sd*1.3,ctr=(lo+hi)*.5,ext=(hi-lo)*.5+1e-4,v=h-ctr,a=abs(v/ext);float mx=max(a.x,max(a.y,a.z));if(mx>1.)h=ctr+v/mx;
 o=vec4(itm(mix(h,cur,blend)),1.);}`,{tCur:F(rtMain.texture),tHist:F(null),tD:F(rtMain.depthTexture),uPx:F(new THREE.Vector2()),uTan:U.uTan,uJitter:U.uJitter,uCam:U.uCam,uFwd:U.uFwd,uRight:U.uRight,uUp:U.uUp,uPrevVP:F(new THREE.Matrix4()),uReset:F(1)});
const adaptMat=pm(`uniform sampler2D tC,tPrev;uniform float uK;
void main(){float s=0.,ws=0.;for(int j=0;j<8;j++)for(int i=0;i<10;i++){vec2 uv=(vec2(i,j)+.5)/vec2(10,8);float w=1.-.7*length(uv-vec2(.5,.42));vec3 c=texture(tC,uv).rgb;s+=log(min(dot(c,vec3(.2126,.7152,.0722)),4.)+.004)*w;ws+=w;}
 float avg=exp(s/ws),t=clamp(pow(.26/avg,.42),.74,1.45);float p=texture(tPrev,vec2(.5)).r;
 o=vec4(mix(p<=0.?t:p,t,uK),0,0,1);}`,{tC:F(null),tPrev:F(null),uK:F(1)});
const downMat=pm(`uniform sampler2D tC;uniform vec2 uPx;uniform float uTh;
void main(){vec3 c=texture(tC,vUv).rgb*4.;c+=texture(tC,vUv+uPx).rgb+texture(tC,vUv-uPx).rgb+texture(tC,vUv+vec2(uPx.x,-uPx.y)).rgb+texture(tC,vUv-vec2(uPx.x,-uPx.y)).rgb;c/=8.;
if(uTh>0.){float l=max(c.r,max(c.g,c.b));c*=mix(.045,1.,smoothstep(uTh*.5,uTh*2.2,l));c=min(c,vec3(14.));}o=vec4(c,1.);}`,{tC:F(null),uPx:F(new THREE.Vector2()),uTh:F(0)});
const upMat=pm(`uniform sampler2D tC;uniform vec2 uPx;
void main(){vec3 c=texture(tC,vUv).rgb*4.;c+=(texture(tC,vUv+vec2(uPx.x,0)).rgb+texture(tC,vUv-vec2(uPx.x,0)).rgb+texture(tC,vUv+vec2(0,uPx.y)).rgb+texture(tC,vUv-vec2(0,uPx.y)).rgb)*2.;
c+=texture(tC,vUv+uPx).rgb+texture(tC,vUv-uPx).rgb+texture(tC,vUv+vec2(uPx.x,-uPx.y)).rgb+texture(tC,vUv-vec2(uPx.x,-uPx.y)).rgb;o=vec4(c/16.*.72,1.);}`,{tC:F(null),uPx:F(new THREE.Vector2())},{...noDepth,transparent:true,blending:THREE.AdditiveBlending});
const raysMat=pm(`uniform sampler2D tC,tD;uniform vec2 uSun;uniform float uAsp,uN;
void main(){vec2 d=(uSun-vUv)/uN*.92;vec2 uv=vUv+d*ig(gl_FragCoord.xy);float w=1.,tot=0.;vec3 s=vec3(0);
for(float i=0.;i<64.;i++){if(i>=uN)break;
 vec2 c=clamp(uv,0.,1.);float sky=step(.999995,textureLod(tD,c,0.).r);float r=length((uv-uSun)*vec2(uAsp,1.));
 s+=min(textureLod(tC,c,0.).rgb,vec3(3.))*sky*exp(-r*r*18.)*w;tot+=w;w*=pow(.25,1./uN);uv+=d;}
o=vec4(s/tot,1.);}`,{tC:F(rtOpaque.texture),tD:F(rtOpaque.depthTexture),uSun:F(new THREE.Vector2()),uAsp:F(1),uN:F(48)});
const compMat=pm(`uniform sampler2D tC,tB,tR,tA,tD;uniform float uRay,uExp,uNightP,uFlare,uAsp,uDamage,uSlow,uFlash;uniform vec2 uSun;
vec3 aces(vec3 v){
 v=mat3(.59719,.07600,.02840,.35458,.90834,.13383,.04823,.01566,.83777)*v;
 v=(v*(v+.0245786)-.000090537)/(v*(.983729*v+.4329510)+.238081);
 return clamp(mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602)*v,0.,1.);}
void main(){
 vec2 q=vUv-.5;vec2 ca=q*dot(q,q)*.0045;
 vec3 c=vec3(texture(tC,vUv-ca).r,texture(tC,vUv).g,texture(tC,vUv+ca).b);
 c=mix(c,texture(tB,vUv).rgb*.34,.075);c+=texture(tR,vUv).rgb*uRay;
 // блики объектива
 if(uFlare>.001){
  float vis=0.;for(int i=0;i<8;i++){float a=float(i)*.785;vis+=step(.999995,texture(tD,clamp(uSun+vec2(cos(a)/uAsp,sin(a))*.007,0.,1.)).r);}
  vis*=.125*uFlare;vec2 asp=vec2(uAsp,1.),ax=vec2(.5)-uSun;vec3 fl=vec3(0);
  for(int i=0;i<5;i++){float k=i==0?.55:i==1?.95:i==2?1.3:i==3?1.62:1.95;float rad=i==1?.025:i==3?.085:.045;float d=length((vUv-uSun-ax*k)*asp);
   fl+=(i==0?vec3(1.,.65,.35):i==1?vec3(.5,.9,.7):i==2?vec3(.45,.6,1.):i==3?vec3(.8,.6,1.):vec3(1.,.8,.5))*smoothstep(rad,rad*.72,d)*(.35+.65*smoothstep(0.,rad,d))*.0075;}
  vec2 dp=(vUv-uSun)*asp;fl+=vec3(1.,.82,.6)*exp(-abs(dp.y)*150.)*exp(-abs(dp.x)*4.2)*.035;
  c+=fl*vis;}
 c*=uExp*texture(tA,vec2(.5)).r*1.32;
 c+=vec3(.9,.92,1.)*uFlash;
 c=mix(c,vec3(.6,.05,.08),uDamage*(.5-dot(q,q))*1.2);
 c=mix(c,c*vec3(.85,.95,1.15),uSlow*.5);
 // ночное зрение: тени синеют и теряют насыщенность
 float L=dot(c,vec3(.2126,.7152,.0722));
 c=mix(c,vec3(L)*vec3(.78,.93,1.24),uNightP*.42*(1.-smoothstep(.03,.32,L)));
 c=aces(c);c=pow(c,vec3(1./2.2));
 float l=dot(c,vec3(.2126,.7152,.0722));
 c=mix(vec3(l),c,1.07);
 c*=mix(mix(vec3(.965,.995,1.045),vec3(1.032,1.006,.958),smoothstep(.18,.78,l)),vec3(1),uNightP);
 c=mix(c,c*c*(3.-2.*c),.13*(1.-uNightP*.6));
 c*=1.-.27*smoothstep(.3,.85,length(q*vec2(1.,.9)));
 o=vec4(clamp(c,0.,1.),1.);}`,{tC:F(null),tB:F(bloomRT[0].texture),tR:F(rtRays.texture),tA:F(null),tD:F(rtOpaque.depthTexture),uRay:F(0),uExp:F(1),uNightP:F(0),uFlare:F(0),uAsp:F(1),uDamage:F(0),uSlow:F(0),uFlash:F(0),uSun:raysMat.uniforms.uSun});
const finalMat=pm(`uniform sampler2D tC;uniform vec2 uPx;uniform float uT,uFade;
void main(){
 vec3 m=texture(tC,vUv).rgb,a=texture(tC,vUv+vec2(uPx.x,0)).rgb,b=texture(tC,vUv-vec2(uPx.x,0)).rgb,d=texture(tC,vUv+vec2(0,uPx.y)).rgb,e=texture(tC,vUv-vec2(0,uPx.y)).rgb;
 vec3 mn=min(m,min(min(a,b),min(d,e))),mx=max(m,max(max(a,b),max(d,e)));
 vec3 c=clamp(m+(m*4.-a-b-d-e)*.16,mn,mx);
 float g=fract(sin(dot(gl_FragCoord.xy+fract(uT)*91.7,vec2(12.9898,78.233)))*43758.5453)-.5;
 c+=g*.021*(1.-.6*dot(c,vec3(.33)));
 o=vec4(c*uFade,1.);}`,{tC:F(rtLDR.texture),uPx:F(new THREE.Vector2()),uT:F(0),uFade:F(0)});
const PRESETS=[
  {name:'Low',   pr:.66,grass:.32,sh:1024,refl:0,  cw:768, ch:256,csteps:26,slices:24,ao:0, vol:0, rays:14,trees:300,lod:.62,flowers:.3, motes:.4},
  {name:'Medium',pr:.8, grass:.58,sh:1536,refl:.38,cw:1024,ch:320,csteps:36,slices:24,ao:8, vol:12,rays:22,trees:400,lod:.8, flowers:.6, motes:.7},
  {name:'High',  pr:1,  grass:.85,sh:2048,refl:.5, cw:1280,ch:448,csteps:48,slices:32,ao:12,vol:20,rays:34,trees:500,lod:1,  flowers:.85,motes:1},
  {name:'Ultra', pr:1.35,grass:1, sh:3072,refl:.66,cw:1792,ch:640,csteps:72,slices:40,ao:18,vol:32,rays:52,trees:620,lod:1.22,flowers:1, motes:1}];
let quality=clamp(opts.quality??1,0,3)|0,autoQ=opts.autoQuality??false,extraScale=1,taaReset=1,cloudsReady=false;
const cloudRT=[0,1,2].map(()=>{const r=makeRT(4,4,false);r.texture.wrapS=THREE.RepeatWrapping;return r;});
function resize(){
  const q=PRESETS[quality];
  let pr=Math.min(Math.max(devicePixelRatio||1,1),q.pr)*extraScale;
  pr=Math.min(pr,Math.sqrt((quality===3?4.6e6:2.2e6)/(innerWidth*innerHeight)));
  const w=Math.max(2,Math.round(innerWidth*pr)),h=Math.max(2,Math.round(innerHeight*pr)),hw=Math.max(1,w>>1),hh=Math.max(1,h>>1);
  renderer.setSize(w,h,false);
  renderer.domElement.style.width='100%';renderer.domElement.style.height='100%';
  for(const t of[rtOpaque,rtMain,rtLDR,hist[0],hist[1]])t.setSize(w,h);
  for(const t of[rtAO,rtAOb,rtVol,rtVolB])t.setSize(hw,hh);
  const rs=q.refl||.25;rtRefl.setSize(Math.max(1,Math.round(w*rs)),Math.max(1,Math.round(h*rs)));
  bloomRT.forEach((r,i)=>r.setSize(Math.max(1,w>>(i+1)),Math.max(1,h>>(i+1))));
  rtRays.setSize(Math.max(1,w>>2),Math.max(1,h>>2));
  waterU.uRes.value.set(w,h);finalMat.uniforms.uPx.value.set(1/w,1/h);taaMat.uniforms.uPx.value.set(1/w,1/h);aoMat.uniforms.uPx.value.set(1/w,1/h);
  camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();taaReset=1;
}
function setQuality(i){
  quality=i;const q=PRESETS[i];
  for(const g of grassLayers){g.mesh.geometry.instanceCount=Math.floor(g.max*q.grass);const u=g.mesh.material.uniforms.uWidth;if(g.base===undefined)g.base=u.value;u.value=g.base/Math.pow(q.grass,0.45);}
  flowers.geometry.instanceCount=Math.floor(9000*q.flowers);motes.geometry.instanceCount=Math.floor(900*q.motes);reeds.geometry.instanceCount=Math.floor(7000*Math.max(.4,q.flowers));
  for(const s of shadowRTs)s.setSize(q.sh,q.sh);U.uShTex.value=1/q.sh;
  waterU.uHasRefl.value=q.refl>0?1:0;raysMat.uniforms.uN.value=q.rays;treeDist=q.trees;
  aoMat.uniforms.uN.value=q.ao;copyMat.uniforms.uAO.value=q.ao?.88:0;volMat.uniforms.uSteps.value=q.vol;cloudMat.uniforms.uSteps.value=q.csteps;
  for(const r of cloudRT)r.setSize(q.cw,q.ch);cloudsReady=false;
  for(const s of species){const n=s.lods.length;s.lods.forEach((l,k)=>{
    const sc=v=>v<0?v:v*q.lod;
    l.inD=sc(l.baseIn);l.outD=(n===3&&k===2)?q.trees:l.baseOut*q.lod;l.ex.uLodIn.value=l.inD;l.ex.uLodOut.value=l.outD;});}
  vx=1e9;vegDirty=true;resize();
}
let tod=opts.hour??17.12;
const E=new THREE.Vector3(.45,0,.89).normalize(),South=new THREE.Vector3(.89,0,-.45).normalize();
function transmit(y){
  const RE=6371e3,RA=6471e3,oy=RE+300,dy=Math.max(y,.005),dx=Math.sqrt(1-dy*dy),b=oy*dy,L=-b+Math.sqrt(b*b-(oy*oy-RA*RA));
  let r=0,m=0,oz=0,prev=0;for(let i=1;i<=32;i++){const s=L*(i/32)**2,ds=s-prev,mid=(s+prev)/2;prev=s;const h=Math.max(Math.hypot(dx*mid,oy+dy*mid)-RE,0);r+=Math.exp(-h/8000)*ds;m+=Math.exp(-h/1200)*ds;oz+=Math.max(0,1-Math.abs(h-25e3)/15e3)*ds;}
  return[Math.exp(-(5.8e-6*r+19.8e-6*m+.65e-6*oz)),Math.exp(-(13.5e-6*r+19.8e-6*m+1.881e-6*oz)),Math.exp(-(25.8e-6*r+19.8e-6*m+.085e-6*oz))];
}
const AMB=[[-.3,[.03,.048,.1],[.01,.015,.025]],[-.08,[.07,.085,.17],[.025,.024,.035]],[.02,[.2,.2,.34],[.09,.065,.06]],[.2,[.34,.45,.7],[.16,.135,.08]],[.8,[.46,.66,1.0],[.21,.19,.11]]];
let lastSun=99;
function updateSky(){
  const a=(tod-6)/12*Math.PI,sun=U.uSunDir.value;
  sun.set(0,0,0).addScaledVector(E,Math.cos(a)).addScaledVector(South,.32*Math.abs(Math.sin(a)));sun.y=Math.sin(a)*.74;sun.normalize();
  const y=sun.y,night=1-smooth(-.16,.06,y);U.uNight.value=night;
  const hr=((tod-23+36)%24)-12,ma=clamp(hr,-7,7)*.07,mc=Math.cos(ma),ms=Math.sin(ma);
  U.uMoonDir.value.set(.74*mc+.46*ms,.43-.012*Math.abs(hr),-.46*mc+.74*ms).normalize();
  U.uStarAngle.value=hr*.075;U.uCloudCov.value=lerp(1,.38,night);
  if(Math.abs(y-lastSun)>.0015){lastSun=y;const T=transmit(y),k=4.3*smooth(-.05,.08,y);U.uSunCol.value.set(T[0]*k,T[1]*k,T[2]*k);}
  const L=U.uLightDir.value;
  if(y>-.045){L.copy(sun);L.y=Math.max(L.y,.07);L.normalize();U.uLightCol.value.copy(U.uSunCol.value).multiplyScalar(1.12*smooth(-.045,.05,y));}
  else{L.copy(U.uMoonDir.value);const k=smooth(-.045,-.16,y);U.uLightCol.value.set(.085*k,.128*k,.225*k);}
  let i=0;while(i<AMB.length-2&&y>AMB[i+1][0])i++;const A=AMB[i],B=AMB[i+1],t=clamp((y-A[0])/(B[0]-A[0]),0,1);
  U.uAmbSky.value.set(lerp(A[1][0],B[1][0],t),lerp(A[1][1],B[1][1],t),lerp(A[1][2],B[1][2],t));
  U.uAmbGnd.value.set(lerp(A[2][0],B[2][0],t),lerp(A[2][1],B[2][1],t),lerp(A[2][2],B[2][2],t));
  U.uFogDen.value=.00042+.0015*Math.exp(-(((tod-6.4)/1.3)**2))+.00028*Math.exp(-(((tod-17.8)/1.1)**2));
  volMat.uniforms.uMist.value=Math.exp(-(((tod-6.4)/1.4)**2))+.16*Math.exp(-(((tod-18.5)/1.1)**2));
  const LC=U.uLightCol.value,A_=U.uAmbSky.value,up=Math.max(L.y,0);
  U.uGround.value.set((LC.x*up+A_.x)*.085,(LC.y*up+A_.y)*.095,(LC.z*up+A_.z)*.055);
  compMat.uniforms.uExp.value=lerp(.84,2.35,night);compMat.uniforms.uNightP.value=night;
  U.uCloudCov.value=lerp(U.uCloudCov.value,2.6,weatherRain);
  U.uFogDen.value+=weatherFog*0.004+weatherRain*0.0016;
  volMat.uniforms.uMist.value+=weatherFog*0.6;
}
/* ================= GAME INTEGRATION ================= */
// Registered game meshes (Toon/Basic materials) participate in cascade shadows and water
// reflections; three.js lights driven by the physical sun light them consistently.
const gameMeshes = [], gameMeshSet = new Set();
let weatherRain = 0, weatherFog = 0;
const gameDepthVS = `precision highp float;in vec3 position;uniform mat4 uVP,modelMatrix;void main(){gl_Position=uVP*modelMatrix*vec4(position,1.);}`;
const gameDepthInstVS = `precision highp float;in vec3 position;in mat4 instanceMatrix;uniform mat4 uVP,modelMatrix;void main(){gl_Position=uVP*modelMatrix*instanceMatrix*vec4(position,1.);}`;
const gameDepthFS = `precision highp float;out vec4 o;void main(){o=vec4(1.);}`;
const gameDepthMat = material(gameDepthVS, gameDepthFS);
const gameDepthInstMat = material(gameDepthInstVS, gameDepthFS);
function register(root) {
  root.traverse(o => {
    if ((o.isMesh || o.isPoints || o.isLine) && o.material && !o.material.isRawShaderMaterial && !gameMeshSet.has(o)) {
      gameMeshSet.add(o);
      const cast = !!o.castShadow && o.isMesh;
      const reflect = o.isMesh && !o.material.transparent && o.userData.reflect !== false;
      gameMeshes.push({ mesh: o, cast, reflect, depth: o.isInstancedMesh ? gameDepthInstMat : gameDepthMat, sv: true, sm: THREE.FrontSide });
    }
  });
}

// Lights for the game's Toon materials, synced to the physical sun/moon each frame.
const sunLight = new THREE.DirectionalLight(0xffffff, 2);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(1024, 1024);
sunLight.shadow.camera.near = 10; sunLight.shadow.camera.far = 340;
const SH = 74;
sunLight.shadow.camera.left = -SH; sunLight.shadow.camera.right = SH;
sunLight.shadow.camera.top = SH; sunLight.shadow.camera.bottom = -SH;
sunLight.shadow.bias = -0.0016; sunLight.shadow.normalBias = 0.03;
scene.add(sunLight); scene.add(sunLight.target);
const hemi = new THREE.HemisphereLight(0xbdd4ff, 0x3a3228, 0.8); scene.add(hemi);
const amb = new THREE.AmbientLight(0x404060, 0.25); scene.add(amb);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
scene.fog = new THREE.FogExp2(0x9ab5cf, 0.002);
function syncLights(flash) {
  const L = U.uLightDir.value, LC = U.uLightCol.value, AS = U.uAmbSky.value, AG = U.uAmbGnd.value, f = U.uPlayer.value;
  sunLight.position.set(f.x + L.x * 150, f.y + Math.max(L.y, 0.06) * 150, f.z + L.z * 150);
  sunLight.target.position.copy(f);
  const ll = Math.max(1e-3, LC.length());
  sunLight.color.setRGB(LC.x / ll, LC.y / ll, LC.z / ll);
  sunLight.intensity = clamp(ll * 0.55, 0.07, 2.6) * (1 - weatherRain * 0.55) + flash * 1.6;
  hemi.color.setRGB(AS.x, AS.y, AS.z); hemi.groundColor.setRGB(AG.x, AG.y, AG.z);
  hemi.intensity = 1.15 * (1 - weatherRain * 0.3) + flash * 0.8;
  amb.intensity = 0.16 + U.uNight.value * 0.07 + flash * 0.4;
  const fc = scene.fog.color;
  fc.setRGB(AS.x * 0.9 + LC.x * 0.06 + 0.02, AS.y * 0.9 + LC.y * 0.06 + 0.02, AS.z * 0.95 + LC.z * 0.07 + 0.035);
  scene.fog.density = U.uFogDen.value * 1.15 + 0.0006;
}

/* ================= FRAME STATE ================= */
const sunProj = new THREE.Vector4(), camF = new THREE.Vector3(), camR = new THREE.Vector3(), camU = new THREE.Vector3();
const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
const JIT = Array.from({ length: 16 }, (_, i) => [halton(i + 1, 2) - .5, halton(i + 1, 3) - .5]);
const curVP = new THREE.Matrix4(), reflVP = new THREE.Matrix4(), mirrorM = new THREE.Matrix4().set(1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
let histIdx = 0, adaptIdx = 0, adaptReset = true, cA = 0, cB = 1, cBack = 2, cSlice = 0, cClock = 40, cBackT = 40, lutSun = 99, cInit = 0;
const rtMilky = makeRT(quality === 0 ? 1024 : 2048, quality === 0 ? 512 : 1024, false);
rtMilky.texture.wrapS = THREE.RepeatWrapping; U.uMilky.value = rtMilky.texture;
const MS = 16;
let fpsT = 0, fpsN = 0, fps = 60, slowQ = 0, age = 0, fade = 0;
const fadeT0 = performance.now();
let hmRow = 0, skyMade = false, milkyStrip = 0, loadSteps = 0, loadDone = false;
const focusPos = new THREE.Vector3(0, 3, -120);
const vis = [];
const mirrorCam = new THREE.PerspectiveCamera();

function cloudSlice(buf, i, n, t) { cloudMat.uniforms.uCloudT.value = t; stripPass(cloudMat, cloudRT[buf], i / n, (i + 1) / n); }
function bindClouds(mix) { U.uCloudA.value = cloudRT[cA].texture; U.uCloudB.value = cloudRT[cB].texture; U.uCloudMix.value = mix; }
function renderSkyMaps() { pass(skyLutMat, rtSky, false); pass(irrMat, rtIrr, false); lutSun = U.uSunDir.value.y; }
function initClouds(count) {
  const N = 12; while (count-- > 0 && cInit < N * 2) { cloudSlice(cInit < N ? cA : cB, cInit % N, N, cClock); cInit++; }
  if (cInit >= N * 2) { cInit = 0; cSlice = 0; cBackT = cClock; cloudsReady = true; bindClouds(0); return true; } return false;
}
function updateClouds(dt) {
  cClock += dt;
  if (!cloudsReady) { while (!initClouds(24)); return; }
  const n = PRESETS[quality].slices;
  cloudSlice(cBack, cSlice, n, cBackT); cSlice++;
  if (cSlice >= n) { const o = cA; cA = cB; cB = cBack; cBack = o; cSlice = 0; cBackT = cClock; }
  bindClouds(cSlice / n);
}

function renderReflection() {
  reflVP.multiplyMatrices(U.uVP.value, mirrorM);
  mirrorCam.copy(camera);
  mirrorCam.position.set(camera.position.x, -camera.position.y, camera.position.z);
  const q = camera.quaternion;
  mirrorCam.quaternion.set(q.x, -q.y, q.z, -q.w);
  mirrorCam.updateMatrixWorld();
  const kids = scene.children;
  for (let i = 0; i < kids.length; i++) { const m = kids[i]; vis[i] = m.visible; if (m.material !== terrainMat && !m.userData.reflect && !m.isGroup && !gameMeshSet.has(m)) m.visible = false; }
  for (const g of gameMeshes) {
    g.sv = g.mesh.visible; g.mesh.visible = g.reflect;
    if (g.reflect && g.mesh.material) { g.sm = g.mesh.material.side; g.mesh.material.side = THREE.DoubleSide; }
  }
  setFrustum(reflVP); for (let i = 0; i < shown.length; i++) { const c = shown[i]; c.mesh.visible = inFrustum(c.cx, c.cy, c.cz, c.rad); }
  U.uVP.value.copy(reflVP); U.uCam.value.y = -camera.position.y;
  U.uFwd.value.set(camF.x, -camF.y, camF.z); U.uRight.value.set(camR.x, -camR.y, camR.z); U.uUp.value.set(camU.x, -camU.y, camU.z); U.uClip.value = 1;
  renderer.setRenderTarget(rtRefl); renderer.clear(); renderer.render(scene, mirrorCam); renderer.render(skyScene, mirrorCam);
  for (let i = 0; i < kids.length; i++) kids[i].visible = vis[i];
  for (const g of gameMeshes) { g.mesh.visible = g.sv; if (g.reflect && g.mesh.material) g.mesh.material.side = g.sm; }
  U.uVP.value.copy(savedVP); U.uCam.value.copy(camera.position); U.uFwd.value.copy(camF); U.uRight.value.copy(camR); U.uUp.value.copy(camU); U.uClip.value = 0;
}

/* ================= PUBLIC API ================= */
function setHour(h) { tod = ((h % 24) + 24) % 24; updateSky(); }
function setWeather(rain, fog) { weatherRain = rain; weatherFog = fog; }
function setFocus(v) { focusPos.copy(v); }
function setCamera(c) { camera = c; camera.near = 0.12; camera.far = 4200; camera.updateProjectionMatrix(); taaReset = 1; }
function setQualityIndex(i) { setQuality(clamp(i, 0, 3) | 0); }

// Staged world generation (no frame stalls); returns {done, progress, label}.
function loadStep(budgetMs = 14) {
  if (loadDone) return { done: true, progress: 1, label: 'Мир пробудился' };
  if (!skyMade) { updateSky(); U.uCloudA.value = cloudRT[0].texture; U.uCloudB.value = cloudRT[1].texture; renderSkyMaps(); skyMade = true; return { done: false, progress: 0.04, label: 'Небо и атмосфера…' }; }
  if (milkyStrip < MS) { stripPass(milkyMat, rtMilky, milkyStrip / MS, (milkyStrip + 1) / MS); milkyStrip++; return { done: false, progress: 0.04 + milkyStrip / MS * 0.12, label: 'Зажигаем звёзды…' }; }
  if (!cloudsReady) { initClouds(2); return { done: false, progress: 0.16 + Math.min(1, cInit / 24) * 0.2, label: 'Собираем облака…' }; }
  const t0 = performance.now(); while (hmRow < HN && performance.now() - t0 < budgetMs) fillHeightRow(hmRow++);
  if (hmRow >= HN) {
    hTex.needsUpdate = true; camera.updateMatrixWorld(); updateTerrain(14); const done = genCells(14); loadSteps++;
    if (done && !job && pending.size === 0) { loadDone = true; vx = 1e9; return { done: true, progress: 1, label: 'Мир пробудился' }; }
    return { done: false, progress: Math.min(0.97, 0.62 + (loadSteps >> 1) * 0.02), label: 'Растим лес…' };
  }
  return { done: false, progress: 0.36 + hmRow / HN * 0.26, label: 'Лепим рельеф…' };
}

// Per-frame world update: terrain LOD, vegetation, height map, clouds, lights.
function update(dt) {
  frameNo++; U.uTime.value += dt;
  U.uPlayer.value.copy(focusPos);
  camera.updateMatrixWorld();
  const proj = camera.projectionMatrix.elements, W = rtMain.width, H = rtMain.height, j = JIT[frameNo % 16];
  proj[8] = 0; proj[9] = 0; curVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  setFrustum(curVP);
  proj[8] = -j[0] * 2 / W; proj[9] = -j[1] * 2 / H; U.uJitter.value.set(j[0] * 2 / W, j[1] * 2 / H);
  U.uVP.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); savedVP.copy(U.uVP.value);
  U.uCam.value.copy(camera.position);
  const me = camera.matrixWorld.elements; camR.set(me[0], me[1], me[2]); camU.set(me[4], me[5], me[6]); camF.set(-me[8], -me[9], -me[10]);
  U.uRight.value.copy(camR); U.uUp.value.copy(camU); U.uFwd.value.copy(camF);
  const th = Math.tan(camera.fov * Math.PI / 360); U.uTan.value.set(th * camera.aspect, th); U.uPix.value = 2 * th / H;
  fwdFlat.set(camF.x, 0, camF.z).normalize();
  updateTerrain(3); genCells(2); updateHeightMap(focusPos.x, focusPos.z); updateVegetation();
  if (Math.abs(U.uSunDir.value.y - lutSun) > .0025 || frameNo % 90 === 0) renderSkyMaps();
  updateClouds(dt);
}

// Full HDR pipeline: cascaded shadows -> reflection -> opaque -> AO/volumetrics -> water ->
// particles -> TAA -> eye adaptation -> god rays -> bloom -> ACES composite -> sharpen/grain.
function render(dt, fx = {}) {
  const q = PRESETS[quality];
  const flash = fx.flash || 0;
  compMat.uniforms.uDamage.value = fx.damage || 0;
  compMat.uniforms.uSlow.value = fx.slow || 0;
  compMat.uniforms.uFlash.value = flash;
  syncLights(flash);
  fade = clamp((performance.now() - fadeT0) / 2200, 0, 1); // wall-clock fade-in, robust to slow frames
  for (let i = 0; i < shown.length; i++) shown[i].mesh.visible = true;
  U.uShadow0.value = dummyDepth; U.uShadow1.value = dummyDepth;
  renderShadow(0, 24); if (frameNo % 4 === 0 || age === 0) renderShadow(1, 115);
  U.uShadow0.value = shadowRTs[0].depthTexture; U.uShadow1.value = shadowRTs[1].depthTexture;
  let hasWater = false; for (let i = 0; i < shown.length; i++) { const c = shown[i]; if (c.minY < 0 && inFrustum(c.cx, c.cy, c.cz, c.rad)) { hasWater = true; break; } }
  if (q.refl > 0 && hasWater && camera.position.y > 0) renderReflection();
  setFrustum(curVP); for (let i = 0; i < shown.length; i++) { const c = shown[i]; c.mesh.visible = inFrustum(c.cx, c.cy, c.cz, c.rad); }
  renderer.shadowMap.needsUpdate = true;
  renderer.setRenderTarget(rtOpaque); renderer.clear(); renderer.render(scene, camera); renderer.render(skyScene, camera);
  if (q.ao) { aoMat.uniforms.uFrame.value = frameNo % 16; pass(aoMat, rtAO, true); blurMat.uniforms.tC.value = rtAO.texture; blurMat.uniforms.uPx.value.set(1 / rtAO.width, 1 / rtAO.height); pass(blurMat, rtAOb, true); }
  if (q.vol) { volMat.uniforms.uFrame.value = frameNo % 16; pass(volMat, rtVol, true); blurMat.uniforms.tC.value = rtVol.texture; blurMat.uniforms.uPx.value.set(1 / rtVol.width, 1 / rtVol.height); pass(blurMat, rtVolB, true); }
  pass(copyMat, rtMain, true);
  renderer.render(waterScene, camera); renderer.render(fxScene, camera);
  if (q.vol) pass(volAddMat, rtMain, false);
  taaMat.uniforms.tHist.value = hist[histIdx].texture; taaMat.uniforms.uReset.value = taaReset; pass(taaMat, hist[1 - histIdx], false); histIdx = 1 - histIdx; taaReset = 0;
  const out = hist[histIdx];
  taaMat.uniforms.uPrevVP.value.copy(curVP);
  adaptMat.uniforms.tC.value = out.texture; adaptMat.uniforms.tPrev.value = adapt[adaptIdx].texture; adaptMat.uniforms.uK.value = adaptReset ? 1 : 1 - Math.exp(-dt * 1.3);
  pass(adaptMat, adapt[1 - adaptIdx], false); adaptIdx = 1 - adaptIdx; adaptReset = false; compMat.uniforms.tA.value = adapt[adaptIdx].texture; compMat.uniforms.tC.value = out.texture;
  const sd = U.uSunDir.value, facing = sd.dot(camF);
  let ray = 0, flare = 0;
  if (facing > .15) {
    sunProj.set(camera.position.x + sd.x * 1000, camera.position.y + sd.y * 1000, camera.position.z + sd.z * 1000, 1).applyMatrix4(curVP);
    const sx = sunProj.x / sunProj.w * .5 + .5, sy = sunProj.y / sunProj.w * .5 + .5;
    raysMat.uniforms.uSun.value.set(sx, sy); raysMat.uniforms.uAsp.value = camera.aspect; compMat.uniforms.uAsp.value = camera.aspect;
    ray = smooth(.15, .6, facing) * smooth(-.05, .05, sd.y) * .2; pass(raysMat, rtRays, true);
    flare = smooth(.5, .75, facing) * smooth(0, .05, sd.y) * smooth(-.05, .05, sx) * smooth(1.05, .95, sx) * smooth(-.05, .05, sy) * smooth(1.05, .95, sy);
  }
  compMat.uniforms.uRay.value = ray; compMat.uniforms.uFlare.value = flare;
  let src = out;
  for (let i = 0; i < bloomRT.length; i++) { downMat.uniforms.tC.value = src.texture; downMat.uniforms.uPx.value.set(1 / src.width, 1 / src.height); downMat.uniforms.uTh.value = i ? 0 : 1.15; pass(downMat, bloomRT[i], true); src = bloomRT[i]; }
  for (let i = bloomRT.length - 1; i > 0; i--) { upMat.uniforms.tC.value = bloomRT[i].texture; upMat.uniforms.uPx.value.set(1 / bloomRT[i].width, 1 / bloomRT[i].height); pass(upMat, bloomRT[i - 1], false); }
  pass(compMat, rtLDR, true);
  finalMat.uniforms.uT.value = U.uTime.value; finalMat.uniforms.uFade.value = fade * fade * (3 - 2 * fade);
  pass(finalMat, null, true);
}

function tickStats(raw) {
  age += raw; fpsT += raw; fpsN++;
  if (fpsT >= .5) {
    fps = fpsN / fpsT; fpsT = 0; fpsN = 0;
    if (autoQ && age > 8) {
      slowQ = fps < 46 ? slowQ + 1 : 0;
      if (slowQ >= 6) { slowQ = 0; if (quality > 0) setQuality(quality - 1); else if (extraScale > .6) { extraScale -= .12; resize(); } }
    }
  }
  return fps;
}

setQuality(quality);
for (let i = 0; i < 4; i++) updateSky();
hcx = Math.round(focusPos.x / HC); hcz = Math.round(focusPos.z / HC);

return {
  renderer, scene, U, register, setHour, setWeather, setFocus, setCamera,
  setQuality: setQualityIndex, resize, loadStep, update, render, tickStats,
  terrainH,
  get camera() { return camera; },
  get fps() { return fps; },
  get night() { return U.uNight.value; },
  get quality() { return quality; },
  get qualityName() { return PRESETS[quality].name; },
  get loaded() { return loadDone; }
};

}
