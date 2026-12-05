// 渗透测试：多层导航索引 —— 从碰撞体三角汤提取可行走层/上楼区/网格，真实执行。
import * as THREE from 'three';
import fs from 'fs';
let pass=0,fail=0;
const ok=(c,n)=>{ if(c){pass++;console.log('  OK  '+n);} else {fail++;console.error('  FAIL '+n);} };

const fakeCtx = new Proxy({}, { get:(t,k)=> k==='canvas'?{}:(()=>{}), set:()=>true });
globalThis.document = { createElement:()=>({style:{},getContext:()=>fakeCtx,width:0,height:0}), body:{appendChild:()=>{}}, head:{appendChild:()=>{}} };
globalThis.window = { devicePixelRatio:1 };
const { createMapIndex } = await import('../src/world/MapIndex.js');

// 构造碰撞体三角汤：地面(y=0) / 二楼(y=4) / 三楼(y=8) + 一段楼梯斜面(0→4)
function tri(c, ny, ax,ay,az, bx,by,bz, cx,cy,cz){
  c.positions.push(ax,ay,az,bx,by,bz,cx,cy,cz);
  c.normals.push(0,ny,0);
}
const c={type:'trimesh',positions:[],normals:[],triCount:0};
// 地面：y=0，x/z 0..10
tri(c,1, 0,0,0, 10,0,0, 10,0,10); tri(c,1, 0,0,0, 10,0,10, 0,0,10);
// 二楼：y=4，x/z 0..6
tri(c,1, 0,4,0, 6,4,0, 6,4,6); tri(c,1, 0,4,0, 6,4,6, 0,4,6);
// 三楼：y=8，x/z 0..4
tri(c,1, 0,8,0, 4,8,0, 4,8,4);
// 楼梯斜面：ny=0.6，从 y=0 到 y=4（x 1..3），三角形要够大
tri(c,0.6, 1,0,1, 5,4,1, 5,4,5);
tri(c,0.6, 1,0,1, 5,4,5, 1,0,5);
// 假斜面：普通模型的小碎面（ny=0.5，高度0→0.2，面积极小）→ 必须被过滤
for(let i=0;i<20;i++) tri(c,0.5, i*0.1,0,0, i*0.1+0.05,0.2,0, i*0.1+0.05,0.2,0.05);
c.triCount = c.normals.length/3;
c.positions = new Float32Array(c.positions); c.normals = new Float32Array(c.normals);

const idx = createMapIndex(null, { getPlayer:()=>({x:1,y:0,z:1}), getColliders:()=>[c] });
console.log('== 多层导航索引渗透 ==');
const data = idx.getIndex();
ok(data.levels.length===3, '提取出 3 个可行走层（地面/二楼/三楼）→ 实际='+data.levels.length);
ok(data.levels[0].y===0 && Math.abs(data.levels[1].y-4)<1e-4 && Math.abs(data.levels[2].y-8)<1e-4, '层高正确 0/4/8');
ok(data.levels[1].tris===2 && data.levels[2].tris===1, '各层三角形数正确');
ok(data.ramps.length===1, '提取出 1 处上楼区（斜面）');
ok(data.ramps[0] && Math.abs(data.ramps[0].yLow-0)<1e-4 && Math.abs(data.ramps[0].yHigh-4)<1e-4, '上楼区连接高度 0→4（小碎面被过滤）');
ok(data.ramps[0].fromLevel===0 && data.ramps[0].toLevel===1, '上楼区层索引 L0→L1');
// 网格：地面层可走格应在范围内，二楼范围小
const g0=idx.getNavGrid({cell:1,level:0});
const g1=idx.getNavGrid({cell:1,level:1});
ok(g0.blocked.length===g0.cols*g0.rows,'地面网格尺寸自洽');
ok(g0.cols>g1.cols,'地面层范围比二楼大（'+g0.cols+' > '+g1.cols+'）');
ok(g0.blocked.includes(0) && g0.blocked.includes(1),'地面网格有可走(0)与不可走(1)');
ok(g1.y===4 && g1.level===1,'网格正确指向二楼');
// 非 trimesh collider 跳过、NaN 防线
const bad={type:'box',positions:new Float32Array([NaN]),normals:new Float32Array([0,1,0]),triCount:1};
const idx2=createMapIndex(null,{getColliders:()=>[bad,c]});
ok(idx2.getIndex().levels.length===3,'非 trimesh 被跳过，NaN 不污染索引');
// 开关/复制隔离
ok(idx.isOpen()===false,'初始关闭');
idx.toggle(); ok(idx.isOpen()===true,'I 打开');
idx.toggle(); ok(idx.isOpen()===false,'I 关闭');
const before=idx.getIndex().levels.length;
const leaked=idx.getIndex(); leaked.levels.length=0;
ok(idx.getIndex().levels.length===before,'getIndex 返回拷贝');
// 护栏
const src=fs.readFileSync('src/world/MapIndex.js','utf8');
ok(/let open = false/.test(src)&&/let levels = \[\]/.test(src)&&/let dirty = true/.test(src),'状态字段给初值');
ok(!/\.catch\(\s*\(\)\s*=>\s*\{\s*\}/.test(src),'无空 catch');


// 只扫 complex：convex 盒碰撞必须被忽略（否则每个盒子顶变成假楼层）
const convex={type:'convex',vertices:[0,0,20, 6,0,20, 6,4,26, 0,4,20, 0,0,26, 6,0,26, 6,4,26, 0,4,26],maxY:4};
const idx3=createMapIndex(null,{getColliders:()=>[convex]});
ok(idx3.getIndex().levels.length===0,'convex 盒碰撞被忽略（只扫 complex trimesh）');
// 颜色：可行走面灰、上楼区绿
const msrc=src;
ok(/fillStyle = 'rgba\(150,160,170,\.42\)'/.test(msrc),'可行走面=灰色');
ok(/strokeStyle = '#5ce68a'/.test(msrc),'上楼区=绿色');

console.log('\n结果: '+pass+' pass, '+fail+' fail');
if(fail) process.exit(1);
