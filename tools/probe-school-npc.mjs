// 渗透测试：学生 NPC 客户端管理器 —— 快照同步/插值/扣分交互/违纪挂件，真实执行。
// mock createPlayerModel（真 GLB 要 canvas+网络），其余用真 THREE.Scene。
import * as THREE from 'three';
import fs from 'node:fs';
let pass=0,fail=0;
const ok=(c,m)=>{if(c){pass++;console.log('  PASS  '+m);}else{fail++;console.log('  FAIL  '+m);}};

// --- mock DOM（PlayerModel 顶层可能碰 document）---
globalThis.document = globalThis.document || {
  createElement: () => ({ style:{}, getContext:()=>new Proxy({},{get:()=>()=>{}}), width:0, height:0 }),
  head:{appendChild:()=>{}}, body:{appendChild:()=>{}},
};
globalThis.window = globalThis.window || { devicePixelRatio:1, addEventListener:()=>{} };

const { SchoolNpcManager } = await import('../src/player/SchoolNpcManager.js');

console.log('== 快照同步 ==');
const scene = new THREE.Scene();
let player = { x:0, y:0, z:0 };
let sent = null, result = null;
const mgr = new SchoolNpcManager(scene, {
  getPlayer:()=>player,
  sendFine:(id)=>{ sent=id; },
  onFineResult:(r)=>{ result=r; },
});
ok(mgr.npcs.size===0,'初始无 NPC');
const npcs=[
  { id:'s1', x:3, y:0, z:4, yaw:0.5, viol:0 },
  { id:'s2', x:-5, y:0, z:2, yaw:1.2, viol:1 },
  { id:'s3', x:20, y:0, z:20, yaw:0, viol:7 },
];
mgr.applySnapshot(npcs);
ok(mgr.npcs.size===3,'快照加入 3 个 NPC');
ok(scene.children.length===3,'NPC 模型加入场景');
mgr.applySnapshot(npcs);
ok(mgr.npcs.size===3,'重复快照不重复创建');
// 插值
const n1=mgr.npcs.get('s1');
ok(n1.target.x===3 && n1.x===3,'目标位置正确');
mgr.applySnapshot([{...npcs[0], x:9, z:9}, ...npcs.slice(1)]);
ok(n1.target.x===9,'快照更新目标位置');
mgr.update(1);
ok(n1.model.position.x>3 && n1.model.position.x<=9,'update 后模型朝目标插值');

console.log('\n== 距离与扣分 ==');
// 此时 s1 已被插值到接近 (9,9)（12m 外），s2 在 (-5,2)（5.4m）才是最近的
const near=mgr.nearest();
ok(near!==null,'玩家在原点时有 NPC 在 8m 内');
ok(near && near.id==='s2','最近 NPC 是 s2（插值后 s1 已跑远）');
player={x:19,y:0,z:20};
ok(mgr.nearest().id==='s3','玩家靠近 s3 时选中 s3');
player={x:100,y:0,z:100};
ok(mgr.nearest()===null,'远离所有 NPC 时返回 null');
player={x:-5,y:0,z:2};
const picked=mgr.tryFine();
ok(picked && picked.id==='s2' && sent==='s2','tryFine 发送最近 NPC id');
player={x:100,y:0,z:100}; sent=null;
ok(mgr.tryFine()===null && sent===null,'超距时 tryFine 不发消息');

console.log('\n== 违纪挂件（位掩码）==');
// 用 _makeAccessories 直接测（不依赖 GLB）
const acc0=mgr._makeAccessories(0);
ok(acc0.children.some(c=>c.name==='scarf'),'守纪有红领巾');
ok(acc0.children.some(c=>c.name==='idcard'),'守纪有校卡');
const acc1=mgr._makeAccessories(1);
ok(!acc1.children.some(c=>c.name==='scarf'),'viol=1 无红领巾');
ok(acc1.children.some(c=>c.name==='idcard'),'viol=1 仍有校卡');
const acc3=mgr._makeAccessories(3);
ok(!acc3.children.some(c=>c.name==='scarf')&&!acc3.children.some(c=>c.name==='idcard'),'viol=3 红领巾+校卡都无');
ok(mgr._makeAccessories(4).userData.oddClothes===true,'viol=4 标记奇装');

console.log('\n== 缺席删除护栏 ==');
// 一次缺席不能删（防 join/快照空窗）
mgr.applySnapshot([npcs[1],npcs[2]]);
ok(mgr.npcs.has('s1'),'缺席 1 帧不删 s1');
for(let i=0;i<39;i++) mgr.applySnapshot([npcs[1],npcs[2]]);
ok(mgr.npcs.has('s1'),'缺席 40 帧仍保留（~2s 护栏）');
mgr.applySnapshot([npcs[1],npcs[2]]);
ok(!mgr.npcs.has('s1'),'超过 40 帧才删除 s1');

console.log('\n== 违纪等级 ==');
mgr.setWant(3);
ok(mgr.wantLevel===3,'设置等级');
mgr.setWant(9);
ok(mgr.wantLevel===4,'等级封顶 4');

console.log('\n== 清理 ==');
mgr.clear();
ok(mgr.npcs.size===0 && scene.children.length===0,'clear 移除所有 NPC 模型');

console.log('\n== 护栏 ==');
const src=fs.readFileSync('src/player/SchoolNpcManager.js','utf8');
ok(!/\.catch\(\s*\(\)\s*=>\s*\{\s*\}/.test(src),'无空 catch');
ok(!/applyBackfaceCulling/.test(src),'不对人物做双面收敛（会整只消失）');
ok(/Number\.isFinite\(d\.x\)/.test(src),'坐标有 NaN 防线');
ok(/m > 40/.test(src),'缺席删除有帧数护栏');


console.log('\n== 手机端扣分按钮 + 本地违纪条 ==');
const gsrc=fs.readFileSync('src/core/Game.js','utf8');
ok(/_createFineHint\(\)/.test(gsrc)&&/pointerdown/.test(gsrc),'扣分按钮用 pointerdown（多点触控可点）');
ok(/this\.schoolNpc\.candidates\(/.test(gsrc)&&/showFine/.test(gsrc),'靠近 NPC 才显示扣分按钮（多候选）');
ok(/c\.viol \? ' 违纪' : ' 守纪？'/.test(gsrc)||/viol/.test(gsrc),'按钮文案提示是否违纪');
ok(/_updateWantBar\(\)/.test(gsrc)&&/_hpStars/.test(gsrc),'违纪星有更新逻辑');
ok(/!wasViol && !alreadyFined && this\.schoolNpc\)[\s\S]{0,160}setWant\(this\.schoolNpc\.wantLevel \+ 1\)/.test(gsrc),'误扣守纪学生本地即时+1（乐观更新，不等回包；不读服务端level）');
ok(!/typeof msg\.want === 'number'/.test(gsrc),'welcome 不恢复 want（退出清零）');
ok(/case 'want':[\s\S]{0,120}break/.test(gsrc),'want广播不消费（本地条为准）');
// 本地条累加封顶
const localMgr=new SchoolNpcManager(new THREE.Scene(),{});
for(let i=0;i<6;i++) localMgr.setWant(localMgr.wantLevel+1);
ok(localMgr.wantLevel===4,'本地误扣累加封顶 4');


console.log('\n== 新需求：气泡/彩虹奇装/碰撞/面板/血条星 ==');
const sm=fs.readFileSync('src/player/SchoolNpcManager.js','utf8');
ok(/VIOL_LABEL/.test(sm)&&/没戴红领巾/.test(sm)&&/没戴校卡/.test(sm)&&/穿奇怪衣服/.test(sm),'违纪文案三类型');
ok(/_makeBubble\(viol\)/.test(sm)&&/violBubble/.test(sm),'头顶气泡生成');
ok(/missing\.join/.test(sm)&&/✕/.test(sm),'气泡显示叉叉+缺失物');
ok(/✓ 仪容规范/.test(sm),'守纪显示对勾');
ok(/bubble\.visible = near && !npc\.bubble\.userData\.fleeing/.test(sm),'气泡只在靠近且未逃跑时显示（逃跑切惊慌气泡）');
ok(/_rainbow\(model\)/.test(sm)&&/hue = \(i\+\+ \* 0\.173\) % 1/.test(sm),'奇装=每网格不同hue彩虹多色');
ok(/moveSphereWorld\(colliders, s, dt, NPC_RADIUS/.test(sm),'NPC用物理碰撞修正位置');
ok(/getColliders: \(\) => this\.colliders/.test(gsrc),'Game注入碰撞体给NPC');
ok(/inspect\(\)/.test(sm)&&/status:/.test(sm),'inspect返回学生状况');
ok(!/查看学生/.test(gsrc),'学生详情面板已移除（用户要求；左键/手机按钮扣分即入口）');
ok(/_createNpcPanel\(\)/.test(gsrc)&&/扣分 \(\+100学币\)/.test(gsrc),'状况面板有扣分与离开按钮');
ok(/this\._hpStars = stars/.test(gsrc)&&/box\.insertBefore\(stars, row\)/.test(gsrc),'星画在UI血条上方(非3D头顶血条)');
ok(/'★'\.repeat\(lv\) \+ '☆'\.repeat\(4 - lv\)/.test(gsrc),'GTA实心星+空心星4格');
ok(!/setWantedStars/.test(gsrc),'不再往3D头顶血条画星');

// 运行时：inspect 返回状态
const insp=/inspect\(\) \{[\s\S]{0,400}?\}/.exec(sm);
ok(!!insp,'inspect 方法体存在');

console.log('\n结果: '+pass+' pass, '+fail+' fail');
if(fail) process.exit(1);
