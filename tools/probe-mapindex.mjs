// 自我渗透：真实执行 MapIndex，验证楼房索引/可走性网格/开关，而不只是静态断言。
import * as THREE from 'three';
import fs from 'fs';

const src = fs.readFileSync('src/world/MapIndex.js','utf8');
let pass=0, fail=0;
const ok=(cond,name)=>{ if(cond){pass++;console.log('  OK  '+name);} else {fail++;console.error('  FAIL '+name);} };

// --- mock DOM (canvas + document) ---
const fakeCtx = new Proxy({}, { get:(t,k)=>{
  if(k==='canvas') return {};
  if(k==='measureText') return ()=>({width:0});
  return ()=>{};
}, set:()=>true });
globalThis.document = {
  createElement: () => ({ style:{}, getContext:()=>fakeCtx, width:0, height:0 }),
  body: { appendChild:()=>{} },
  head: { appendChild:()=>{} },
  createTextNode:()=>({}),
};
globalThis.window = { devicePixelRatio:1 };

const { createMapIndex } = await import('../src/world/MapIndex.js');

// --- mock scene: 2栋高楼(navBlock) + 1棵树(无标记矮) + shared-buildings里1栋高物件 ---
const scene = new THREE.Scene();
function building(x,z,h){
  const g=new THREE.Group(); g.position.set(x,0,z);
  g.userData.navBlock={kind:'building'};
  const m=new THREE.Mesh(new THREE.BoxGeometry(4,h,4), new THREE.MeshBasicMaterial());
  m.position.y=h/2; g.add(m); scene.add(g); return g;
}
building(-10,-10,8);
building(12,6,6);
// 矮灌木：无标记，不该被索引
const bush=new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshBasicMaterial());
bush.position.set(0,0.5,0); scene.add(bush);
// 游戏端真实建筑：直接挂 scene 的 holder，通过 getRoots 注入（不在 shared-buildings 组！）
const holder=new THREE.Group(); holder.position.set(4,0,-6); scene.add(holder);
const pl=new THREE.Mesh(new THREE.BoxGeometry(3,7,3), new THREE.MeshBasicMaterial());
pl.position.y=3.5; holder.add(pl);
const roots=[holder];

const idx = createMapIndex(scene, { getPlayer:()=>({x:0,y:1.6,z:0}), getCamera:()=>null, getRoots:()=>roots });

console.log('== MapIndex 渗透测试 ==');
const nodes = idx.getIndex();
ok(nodes.length===3, '索引出 3 栋非平地楼房（2标记+1editor高物件），矮灌木被排除 → 实际='+nodes.length);
ok(nodes.every(n=>n.h>=3), '所有节点高度>=3m');
ok(nodes.some(n=>n.kind==='placed'), '游戏端 holder root 的高楼被收进来');
ok(!nodes.some(n=>n.kind==='building'&&n.x===0), '原点矮灌木未被误索引');
const grid = idx.getNavGrid(2);
ok(grid.blocked.length===grid.cols*grid.rows, '网格尺寸自洽');
ok(grid.blocked.reduce((a,b)=>a+b,0)>0, '楼房占据格被标记 blocked=1');
// 玩家在原点(0,0)应可走：矮灌木是唯一占原点的东西但没被索引
const mid = Math.floor(grid.cols/2);
ok(grid.blocked[mid*grid.cols+mid]===0, '原点格可走（矮灌木不算障碍）');
// 楼房中心格应被阻挡
const bn=nodes.find(n=>n.kind==='building');
const bx=Math.floor((bn.x+grid.half)/grid.cell), bz=Math.floor((bn.z+grid.half)/grid.cell);
ok(grid.blocked[bz*grid.cols+bx]===1, '楼房中心格被阻挡');
// 开关
ok(idx.isOpen()===false,'初始关闭');
idx.toggle(); ok(idx.isOpen()===true,'I 键打开');
idx.toggle(); ok(idx.isOpen()===false,'再按关闭');
// getIndex 返回拷贝：改返回值不污染内部
const before=idx.getIndex().length;
const leaked=idx.getIndex(); leaked.length=0;
ok(idx.getIndex().length===before,'getIndex 返回拷贝，外部改动不污染内部');
// 护栏：状态字段初值
ok(/let open = false/.test(src)&&/let navNodes = \[\]/.test(src)&&/let dirty = true/.test(src),'状态字段构造时给初值');
// 无空catch
ok(!/\.catch\(\s*\(\)\s*=>\s*\{\s*\}/.test(src),'无空 catch');

console.log('\n结果: '+pass+' pass, '+fail+' fail');
if(fail) process.exit(1);
