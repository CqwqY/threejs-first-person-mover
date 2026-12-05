// 渗透测试：上楼路径录制器 —— 采样/存储/导出/边界，真实执行。
import * as THREE from 'three';
import fs from 'fs';
let pass=0,fail=0;
const ok=(c,n)=>{ if(c){pass++;console.log('  OK  '+n);} else {fail++;console.error('  FAIL '+n);} };

// mock DOM + localStorage
const store=new Map();
globalThis.localStorage={getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
const fakeCtx=new Proxy({},{get:(t,k)=>k==='canvas'?{}:(()=>{}),set:()=>true});
globalThis.document={createElement:()=>({style:{},getContext:()=>fakeCtx,width:0,height:0}),body:{appendChild:()=>{}},head:{appendChild:()=>{}}};
globalThis.window={devicePixelRatio:1};
const { createMapIndex } = await import('../src/world/MapIndex.js');

let player={x:0,y:0,z:0};
let toast=null;
const idx=createMapIndex(null,{getPlayer:()=>player,getCamera:()=>null,onToggle:d=>{toast=d;}});

console.log('== 上楼路径录制渗透 ==');
ok(idx.isOpen()===false && idx.isRecording()===false,'初始关/未录');
ok(idx.getPaths().length===0,'初始无路径');

// 开始录制
idx.toggle();
ok(idx.isOpen()===true && idx.isRecording()===true,'I 打开即开始录制');
ok(toast && toast.type==='start','onToggle 报 start');
// 采样：走 0.1m 不记，走 0.5m 记，高度变 0.3m 记
player={x:0.1,y:0,z:0}; idx.update();
ok(idx.getPaths().length===0 && !store.has('fpm_nav_paths_v1'),'走 0.1m 不记点（间距阈值）');
player={x:0.6,y:0.4,z:0}; idx.update();
player={x:1.2,y:0.9,z:0.5}; idx.update();
player={x:1.9,y:1.5,z:0.5}; idx.update();
// 结束
idx.toggle();
ok(idx.isOpen()===false && idx.isRecording()===false,'再按 I 结束');
const paths=idx.getPaths();
ok(paths.length===1,'保存了 1 条路径');
ok(paths[0].points.length>=4,'记录了 4 个采样点 → 实际='+paths[0].points.length);
ok(paths[0].points[0].y===0 && paths[0].points[paths[0].points.length-1].y===1.5,'记录起止高度 0→1.5');
ok(toast.type==='saved' && toast.points>=4,'onToggle 报 saved + 点数');
ok(store.has('fpm_nav_paths_v1'),'写入 localStorage');

// 重载恢复
const idx2=createMapIndex(null,{getPlayer:()=>player,getCamera:()=>null,onToggle:d=>{toast=d;}});
ok(idx2.getPaths().length===1,'重新创建后从 localStorage 恢复 1 条');

// 太短不保存
player={x:0,y:0,z:0}; idx2.toggle(); player={x:0.1,y:0,z:0}; idx2.update(); idx2.toggle();
ok(idx2.getPaths().length===1,'走太短不保存（仍 1 条）');
ok(toast && toast.type==='empty','onToggle 报 empty');

// 拷贝隔离
const leaked=idx2.getPaths(); leaked[0].points.length=0;
ok(idx2.getPaths()[0].points.length>=4,'getPaths 返回拷贝，外部改动不污染');

// 清空
idx2.clearPaths();
ok(idx2.getPaths().length===0 && store.get('fpm_nav_paths_v1')==='[]','清空路径并落盘');

// localStorage 异常降级
const badGet=globalThis.localStorage.getItem;
globalThis.localStorage.getItem=()=>{throw new Error('blocked');};
let threw=false; try{ createMapIndex(null,{}); }catch(e){ threw=true; }
ok(!threw,'localStorage 读取异常不崩（降级空列表）');
globalThis.localStorage.getItem=badGet;

// 护栏
const src=fs.readFileSync('src/world/MapIndex.js','utf8');
ok(/let open = false/.test(src)&&/let recording = false/.test(src)&&/let paths = \[\]/.test(src)&&/let current = null/.test(src),'状态字段给初值');
ok(!/\.catch\(\s*\(\)\s*=>\s*\{\s*\}/.test(src),'无空 catch');
ok(/points: pts/.test(src)&&/yFrom/.test(src),'路径含点集与起止高度（NPC跨层用）');

console.log('\n结果: '+pass+' pass, '+fail+' fail');
if(fail) process.exit(1);
