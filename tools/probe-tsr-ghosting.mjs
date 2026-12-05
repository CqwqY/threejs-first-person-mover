// 渗透测试：TSR 虚影修复 —— 纯 JS 复刻 shader 置信度计算，真实数值验证。
// 不验 GLSL 编译（要 GL 上下文），但验「虚影场景历史权重归零、静止收敛不变」的数学。
import fs from 'node:fs';
let pass=0,fail=0;
const ok=(c,n)=>{ if(c){pass++;console.log('  PASS  '+n);} else {fail++;console.log('  FAIL  '+n);} };
const src=fs.readFileSync('src/world/TemporalUpscale.js','utf8').replace(/\r\n/g,'\n');
const cfg=fs.readFileSync('src/config.js','utf8').replace(/\r\n/g,'\n');

// ---- shader 逻辑复刻（与 FRAG 一一对应）----
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const smoothstep=(e0,e1,x)=>{const t=clamp((x-e0)/(e1-e0),0,1);return t*t*(3-2*t);};
function mix3(a,b,t){return a.map((v,i)=>v+(b[i]-v)*t);}
const min3=(a,b)=>a.map((v,i)=>Math.min(v,b[i]));
const max3=(a,b)=>a.map((v,i)=>Math.max(v,b[i]));
const len3=(v)=>Math.hypot(v[0],v[1],v[2]);
const toYCoCg=(c)=>[.25*c[0]+.5*c[1]+.25*c[2], .5*(c[0]-c[2]), -.25*c[0]+.5*c[1]-.25*c[2]];
function confidence(hist, neighborhood, mu, sigma, linZ, linPrev, fb, isFar){
  const mnY=toYCoCg(neighborhood.mn).map(v=>v-0.02);
  const mxY=toYCoCg(neighborhood.mx).map(v=>v+0.02);
  const loY=mix3(mnY, max3(mnY, mu.map((v,i)=>v-1.5*sigma[i])), 0.35);
  const hiY=mix3(mxY, min3(mxY, mu.map((v,i)=>v+1.5*sigma[i])), 0.35);
  const hY=toYCoCg(hist);
  const cY=hY.map((v,i)=>clamp(v,loY[i],hiY[i]));
  const clipDist=len3(hY.map((v,i)=>v-cY[i]));
  const colorConf=1-smoothstep(0.12,0.28,clipDist);
  const depthDiff=Math.abs(linZ-linPrev)/Math.max(linZ,1);
  const depthConf=1-smoothstep(0.12,0.30,depthDiff);
  const bgFade=1-isFar;
  return { a: fb*colorConf*depthConf*bgFade, colorConf, depthConf, bgFade };
}

console.log('== 虚影场景：动态物体进入（历史是旧物体色）==');
// 邻域是当前帧背景（灰墙），历史是上一帧的蓝球（明显脱离邻域）
const wall=[0.4,0.4,0.4], ball=[0.1,0.3,0.9];
const nb={mn:[0.38,0.38,0.38],mx:[0.42,0.42,0.42]};
const mu=toYCoCg(wall), sigma=[0.002,0.001,0.001]; // shader 里 mu/sigma 本来就是 YCoCg
const ghost=confidence(ball,nb,mu,sigma,10,10,0.45,0);
ok(ghost.colorConf===0,'旧物体色完全脱离邻域 → colorConf=0（历史丢弃）');
ok(ghost.a===0,'动态物体处历史权重=0 → 虚影消失');

console.log('\n== 虚影场景：深度突变（新物体挡住背景）==');
const sameColor=[0.4,0.4,0.4];
const depthJump=confidence(sameColor,nb,mu,sigma,5,20,0.45,0);
ok(depthJump.depthConf===0,'深度差3倍 → depthConf=0（遮挡处历史丢弃）');
ok(depthJump.a===0,'遮挡处历史权重=0 → 不残留被挡物体');

console.log('\n== 虚影场景：天空/背景旋转 ==');
const sky=confidence(wall,nb,mu,sigma,500,500,0.92,1);
ok(sky.a===0,'背景 isFar=1 → 历史权重=0（转头无天空拖影）');

console.log('\n== 静止收敛：超分收益保持 ==');
// 静止：历史与邻域一致、深度一致、非背景
const still=confidence(wall,nb,mu,sigma,10,10,0.92,0);
ok(still.colorConf>0.95,'静止同色 colorConf≈1');
ok(still.depthConf===1,'静止同深度 depthConf=1');
ok(still.a>0.9,'静止历史权重>0.9 → 多帧累积收敛，超分收益不变');

console.log('\n== 细线/边缘：不误杀 ==');
// 细线静止：邻域方差大（有细节），但历史与当前一致 → 不该被降权
const edgeNb={mn:[0.1,0.1,0.1],mx:[0.9,0.9,0.9]};
const edgeMu=toYCoCg([0.5,0.5,0.5]), edgeSigma=[0.05,0.08,0.08];
const edge=confidence([0.5,0.5,0.5],edgeNb,edgeMu,edgeSigma,10,10,0.92,0);
ok(edge.a>0.9,'静止细线（方差大）仍保留历史 → 细节能收敛，不糊');

console.log('\n== 旧版行为对照（证明修复有效）==');
const oldA=(fb,cConf,dConf)=>fb*Math.max(cConf,0.35)*Math.max(dConf,0.4);
ok(oldA(0.92,0,0)>0.12,'旧版最坏情况仍有 >12% 历史（虚影根源，现已消除）');
ok(ghost.a < oldA(0.45,0,0),'新版虚影场景权重严格小于旧版');

console.log('\n== 静态护栏 ==');
ok(/vec3 loY = mix\(mnY/.test(src)&&/vec3 hiY = mix\(mxY/.test(src),'shader 用邻域AABB为主');
ok(!/max\(colorConf, 0\.35\)/.test(src)&&!/max\(depthConf, 0\.4\)/.test(src),'shader 置信度地板已移除');
ok(/float a = fb \* colorConf \* depthConf \* bgFade/.test(src),'三置信度相乘');
ok(/linPrev/.test(src)&&/h\.a \* h\.a/.test(src),'深度平方还原');
ok(/TSR_FEEDBACK_MIN: 0\.12/.test(cfg)&&/TSR_MOTION_FEEDBACK: 0\.45/.test(cfg),'JS反馈下调');
ok(!/\.catch\(\s*\(\)\s*=>\s*\{\s*\}/.test(src),'无空 catch');


console.log('\n== 闪烁根治：静止小抖动权重稳定 ==');
// 模拟静止时 jitter 引起的微小深度/颜色波动
const base=confidence(wall,nb,mu,sigma,10,10,0.92,0);
let vals=[];
for(const jitter of [0,0.02,0.05,0.08]){
  vals.push(confidence(wall,nb,mu,sigma,10+jitter,10,0.92,0).a);
}
ok(vals.every(v=>Math.abs(v-base.a)<1e-6),'深度小抖动(0~0.08m)权重恒定 → 不闪');
let cvals=[];
const nb2={mn:[0.38,0.38,0.38],mx:[0.42,0.42,0.42]};
for(const d of [0,0.02,0.05,0.1]){
  const h=wall.map((v,i)=>v+d);
  cvals.push(confidence(h,nb2,mu,sigma,10,10,0.92,0).a);
}
ok(cvals.every(v=>Math.abs(v-cvals[0])<1e-6),'颜色小抖动(clipDist<0.12)权重恒定 → 不闪');

console.log('\n结果: '+pass+' pass, '+fail+' fail');
if(fail) process.exit(1);
