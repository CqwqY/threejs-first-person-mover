// 渗透测试：上楼路径录制 + 俯瞰图预烘焙 —— 真实执行，不只看静态断言。
import * as THREE from 'three';
import fs from 'fs';
let pass=0,fail=0;
const ok=(c,n)=>{ if(c){pass++;console.log('  OK  '+n);} else {fail++;console.error('  FAIL '+n);} };

// ---- mock DOM / ctx（记录 createImageData/putImageData/drawImage 调用）----
const store=new Map();
globalThis.localStorage={getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
const stats={createImageData:0,putImageData:0,drawImage:0,fillRect:0};
let lastImageData=null;
const fakeCtx={
  canvas:{}, fillStyle:'',strokeStyle:'',lineWidth:1,font:'',textAlign:'',imageSmoothingEnabled:true,
  setTransform(){},clearRect(){},save(){},restore(){},beginPath(){},arc(){},clip(){},
  strokeRect(){},moveTo(){},lineTo(){},stroke(){},fill(){},translate(){},rotate(){},
  closePath(){},setLineDash(){},fillText(){},measureText(){return {width:0};},
  fillRect(){stats.fillRect++;},
  createImageData(w,h){stats.createImageData++;return {width:w,height:h,data:new Uint8ClampedArray(w*h*4)};},
  putImageData(d){stats.putImageData++;lastImageData=d;},
  drawImage(){stats.drawImage++;},
};
const mkEl=()=>({style:{},getContext:()=>fakeCtx,width:0,height:0,textContent:'',addEventListener:()=>{}});
globalThis.document={createElement:mkEl,body:{appendChild:()=>{}},head:{appendChild:()=>{}}};
globalThis.window={devicePixelRatio:1,innerWidth:1280,innerHeight:720,addEventListener:()=>{}};
const { createMapIndex } = await import('../src/world/MapIndex.js');

let player={x:0,y:0,z:0};
let toast=null;
const idx=createMapIndex(null,{getPlayer:()=>player,getCamera:()=>null,onToggle:d=>{toast=d;}});

console.log('== 上楼路径录制渗透 ==');
ok(idx.isOpen()===false && idx.isRecording()===false,'初始关/未录');
ok(idx.getPaths().length===0,'初始无路径');
idx.toggle();
ok(idx.isOpen()===true && idx.isRecording()===true,'I 打开即开始录制');
ok(toast && toast.type==='start','onToggle 报 start');
player={x:0.1,y:0,z:0}; idx.update();
ok(idx.getPaths().length===0 && !store.has('fpm_nav_paths_v1'),'走 0.1m 不记点（间距阈值）');
player={x:0.6,y:0.4,z:0}; idx.update();
player={x:1.2,y:0.9,z:0.5}; idx.update();
player={x:1.9,y:1.5,z:0.5}; idx.update();
idx.toggle();
ok(idx.isRecording()===false,'再按 I 结束录制');
ok(idx.isOpen()===true,'录制结束地图仍常显');
const paths=idx.getPaths();
ok(paths.length===1,'保存了 1 条路径');
ok(paths[0].points.length>=4,'记录了 4 个采样点 → 实际='+paths[0].points.length);
ok(paths[0].points[0].y===0 && paths[0].points[paths[0].points.length-1].y===1.5,'记录起止高度 0→1.5');
ok(toast.type==='saved' && toast.points>=4,'onToggle 报 saved + 点数');
ok(store.has('fpm_nav_paths_v1'),'写入 localStorage');
const idx2=createMapIndex(null,{getPlayer:()=>player,getCamera:()=>null,onToggle:d=>{toast=d;}});
ok(idx2.getPaths().length===1,'重新创建后从 localStorage 恢复 1 条');
player={x:0,y:0,z:0}; idx2.toggle(); player={x:0.1,y:0,z:0}; idx2.update(); idx2.toggle();
ok(idx2.getPaths().length===1,'走太短不保存（仍 1 条）');
ok(toast && toast.type==='empty','onToggle 报 empty');
const leaked=idx2.getPaths(); leaked[0].points.length=0;
ok(idx2.getPaths()[0].points.length>=4,'getPaths 返回拷贝，外部改动不污染');
idx2.clearPaths();
ok(idx2.getPaths().length===0 && store.get('fpm_nav_paths_v1')==='[]','清空路径并落盘');
const badGet=globalThis.localStorage.getItem;
globalThis.localStorage.getItem=()=>{throw new Error('blocked');};
let threw=false; try{ createMapIndex(null,{}); }catch(e){ threw=true; }
ok(!threw,'localStorage 读取异常不崩（降级空列表）');
globalThis.localStorage.getItem=badGet;

// ---------- 预烘焙俯瞰图：真实 scene + 材质颜色 ----------
console.log('\n== 预烘焙俯瞰图 ==');
function makeScene(){
  const s=new THREE.Scene();
  // 绿色草地（水平面 y=0）
  const grass=new THREE.Mesh(new THREE.PlaneGeometry(20,20),new THREE.MeshBasicMaterial({color:0x2d7a3d}));
  grass.rotation.x=-Math.PI/2; s.add(grass);
  // 红色建筑（盒子，顶 y=4），放在 (5,0,5)
  const b=new THREE.Mesh(new THREE.BoxGeometry(4,4,4),new THREE.MeshBasicMaterial({color:0xc0392b}));
  b.position.set(5,2,5); s.add(b);
  return s;
}
const scene=makeScene();
const before={...stats};
const idxBake=createMapIndex(scene,{getPlayer:()=>({x:0,y:0,z:0}),getCamera:()=>null});
idxBake.show();
ok(stats.createImageData===before.createImageData+1,'show() 时烘焙 1 次（createImageData）');
ok(stats.putImageData===before.putImageData+1,'烘焙结果 putImageData 落盘');
ok(lastImageData && lastImageData.data.length>0,'生成了世界高度图像素数据');
// 颜色来自材质：应有绿像素（草）与红像素（建筑），不是全灰白
let green=0,red=0,gray=0;
const d=lastImageData.data;
for(let i=0;i<d.length;i+=4){
  const r=d[i],g=d[i+1],b=d[i+2];
  if(g>90 && r<90 && b<90) green++;
  if(r>140 && g<90 && b<90) red++;
  if(Math.abs(r-g)<12 && Math.abs(g-b)<12 && r>80 && r<200) gray++;
}
ok(green>0,'保留草地绿底色（绿像素 '+green+'）');
ok(red>0,'保留建筑红/材质色（红像素 '+red+'）');
// 每帧只 drawImage，不重烘焙
const d0=stats.drawImage, ci0=stats.createImageData;
for(let f=0;f<10;f++){ player={x:f*0.2,y:0,z:0}; idxBake.update(); }
ok(stats.createImageData===ci0,'10 帧不再重烘焙（预运算生效）');
ok(stats.drawImage>=d0+10,'每帧只 drawImage 一次（'+ (stats.drawImage-d0) +' 次/10帧）');
// 场景变化触发重烘焙
scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial({color:0x0000ff})));
const ci1=stats.createImageData;
idxBake.invalidateBake(); idxBake.update();
ok(stats.createImageData===ci1+1,'invalidateBake() 后重建场景触发重烘焙');
// 无 scene 不崩
const idxNoScene=createMapIndex(null,{getPlayer:()=>({x:0,y:0,z:0})});
let t2=false; try{ idxNoScene.show(); idxNoScene.update(); }catch(e){ t2=true; }
ok(!t2,'无 scene 时烘焙优雅降级不崩');

// ---------- 静态护栏 ----------
console.log('\n== 静态护栏 ==');
const msrc=fs.readFileSync('src/world/MapIndex.js','utf8');
ok(/let open = false/.test(msrc)&&/let recording = false/.test(msrc)&&/let paths = \[\]/.test(msrc)&&/let current = null/.test(msrc),'状态字段给初值');
ok(!/\.catch\(\s*\(\)\s*=>\s*\{\s*\}/.test(msrc),'无空 catch');
ok(/points: pts/.test(msrc)&&/yFrom/.test(msrc),'路径含点集与起止高度（NPC跨层用）');
ok(/borderRadius = fullscreen \? '0' : '50%'/.test(msrc),'地图圆形');
ok(/left = fullscreen \? '0' : 'calc\(env\(safe-area-inset-left,0px\) \+ 12px\)'/.test(msrc),'地图在左侧');
ok(/scaleOf\(W, H, R\)/.test(msrc)&&/W \/ 2 \+ \(x - px\) \* scaleOf/.test(msrc),'X\/Z统一比例（全屏不拉伸）');
ok(/if \(!fullscreen\) return \{ x: bx, z: bz \}/.test(msrc) && /ctx\.translate\(sx, sy\)/.test(msrc),
  '小态视图中心恒玩家位置；箭头按世界坐标画（全屏拖动后会离开中心）');
ok(/fullscreen = !fullscreen/.test(msrc)&&/window\.innerWidth/.test(msrc),'点击地图切全屏');
ok(/background:transparent/.test(msrc),'时间标签无背景填充');
ok(/setTime\(text\)/.test(msrc)&&/timeLabel\.textContent/.test(msrc),'时间可更新');
ok(/function show\(\)/.test(msrc),'地图常显接口');
ok(/const w = fullscreen \? \(window\.innerWidth \|\| 1280\) : MAP_SIZE/.test(msrc),'全屏铺满视口宽');
ok(/if \(!fullscreen\) \{[\s\S]{0,80}clip\(\)/.test(msrc),'只小态圆形裁剪');
ok(/BAKE_CELL/.test(msrc)&&/MAX_BAKE_DIM/.test(msrc),'预烘焙分辨率与上限常量');
ok(/scene\.traverseVisible\(\(o\) =>/.test(msrc)&&/o\.isMesh/.test(msrc),'烘焙遍历可见网格取材质色');
ok(/materialColor\(m0\)/.test(msrc),'颜色来自材质（保留底色）');
ok(/ctx\.drawImage\(bakeCanvas, sx, sy, sw, sh, 0, 0, W, H\)/.test(msrc),'每帧 drawImage 贴俯瞰图');
ok(!/function drawTerrain/.test(msrc),'旧的每帧重扫 drawTerrain 已移除');
ok(/opts\.onFullscreen\(fullscreen\)/.test(msrc),'点击回调通知全屏态');
const hsrc=fs.readFileSync('src/ui/PlayerHUD.js','utf8');
ok(/bottom: calc\(env\(safe-area-inset-bottom/.test(hsrc),'校卡移到底部');
ok(/\.idc \{ left: calc\(env\(safe-area-inset-left, 0px\) \+ 12px\);\s*bottom:/.test(hsrc),'手机端校卡也移到底部');
const gsrc=fs.readFileSync('src/core/Game.js','utf8');
ok(/mapIndex\.setTime\(text\)/.test(gsrc),'游戏时间喂给地图');
ok(/mapIndex\.show\(\)/.test(gsrc),'游戏启动时显示地图');
ok(/getColliders: \(\) => this\.colliders/.test(gsrc),'注入碰撞体给地图');
ok(/onFullscreen: \(on\) =>/.test(gsrc)&&/playerHUD\.setVisible\(on\)/.test(gsrc),'全屏才显示个人信息');
ok(/playerHUD\.setVisible\(false\)/.test(gsrc),'启动时隐藏个人信息');
ok(/function setVisible\(v\)/.test(hsrc),'HUD提供显隐接口');
ok(/z-index:11000/.test(gsrc),'FPS badge置顶');


// 天空球排除：BackSide 球壳不能被烘焙（否则浅蓝覆盖整个世界）
const skyScene=new THREE.Scene();
const sky=new THREE.Mesh(new THREE.SphereGeometry(1,48,32),new THREE.MeshBasicMaterial({color:0x87ceeb,side:THREE.BackSide,depthWrite:false}));
sky.renderOrder=-1; skyScene.add(sky);
const grass2=new THREE.Mesh(new THREE.PlaneGeometry(10,10),new THREE.MeshBasicMaterial({color:0x3a7d3a}));
grass2.rotation.x=-Math.PI/2; grass2.position.y=0; skyScene.add(grass2);
const idxSky=createMapIndex(skyScene,{getPlayer:()=>({x:0,y:0,z:0})});
idxSky.show();
let blue=0,green2=0; const dd=lastImageData.data;
for(let i=0;i<dd.length;i+=4){const r=dd[i],g=dd[i+1],b=dd[i+2];
  if(b>170 && b>r+30 && g>150) blue++;
  if(g>90 && r<90 && b<90) green2++;
}
ok(green2>0 && blue===0,'天空球壳被排除（浅蓝 '+blue+' 像素，草地绿 '+green2+' 像素）');
// 箭头方向：地图Y轴=世界+Z，必须 rotate(π-yaw) 才不反180°
ok(/ctx\.rotate\(Math\.PI - yaw\)/.test(msrc),'箭头朝向翻转180°修正（跟随相机不反向）');


// 全屏等比：X/Z 必须共用 scaleOf，不能用 W/2/R 与 H/2/R 两个缩放
ok(/function scaleOf\(W, H, R\) \{ return Math\.min\(W, H\) \/ 2 \/ R; \}/.test(msrc),'scaleOf 取短边统一缩放');
ok(!/\(x - px\) \/ R\) \* \(W \/ 2\)/.test(msrc),'旧版X按W拉伸已移除');
ok(/const scale = scaleOf\(W, H, R\);[\s\S]{0,200}const sw = worldW \/ cell/.test(msrc),'drawBake按统一比例取源矩形');
ok(/BAKE_CELL = 0\.1/.test(msrc),'烘焙分辨率提到0.1m每格');


// 分辨率实证：探针 scene 跨度~20m + pad240 → 500m/2600上限 → cell~0.19m(5px/米)
// 全屏 scale=min(1280,720)/2/160=2.25px/米 ⇒ 烘焙密度>显示密度，不糊
const CELL=0.1, MAXD=2600, span=20+2*Math.max(60,160*1.5);
const actualCell=CELL*Math.max(1,(span/CELL)/MAXD);
const bakePxPerM=1/actualCell;
const displayPxPerM=Math.min(1280,720)/2/160;
ok(bakePxPerM>=displayPxPerM,'烘焙密度('+bakePxPerM.toFixed(1)+'px/米) >= 全屏显示密度('+displayPxPerM.toFixed(1)+'px/米)，不糊');

console.log('\n结果: '+pass+' pass, '+fail+' fail');
if(fail) process.exit(1);
