// 守卫：角色死亡使用骨骼自带 Death 动作 + 死亡界面
//  ① student.glb 真有 Death clip
//  ② createAnimRig 识别 death、LoopOnce + clampWhenFinished
//  ③ setDead(true) 停行走混合、播 Death；setDead(false) 恢复 Idle
//  ④ Game 三处死亡入口接了 setModelDead + 死亡界面，_respawn 收界面
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createAnimRig } from '../src/player/PlayerModel.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('OK  ' + m); } else { fail++; console.log('FAIL ' + m); } };
globalThis.document = globalThis.document || { createElementNS: () => ({ getContext: () => null }), createElement: () => ({ getContext: () => null }) };
globalThis.self = globalThis;

// ① 真实资源含 Death clip
const buf = fs.readFileSync('public/assets/student.glb');
const len = buf.readUInt32LE(12);
const j = JSON.parse(buf.toString('utf8', 20, 20 + len));
const names = (j.animations || []).map((a) => a.name);
ok(names.includes('Death'), 'student.glb 自带 Death 动作（' + names.join('/') + '）');

// ② rig 识别 death + LoopOnce + clamp
const root = new THREE.Group();
const death = new THREE.AnimationClip('Death', 1, []);
const idle = new THREE.AnimationClip('Idle', 1, []);
const walk = new THREE.AnimationClip('Walk', 1, []);
const rig = createAnimRig(root, [idle, walk, death]);
ok(!!rig && !!rig.actions.death, 'createAnimRig 识别 Death clip');
ok(rig.actions.death.loop === THREE.LoopOnce, 'Death 只播一次');
ok(rig.actions.death.clampWhenFinished === true, 'Death 停在末帧（不弹回站立）');

// ③ setDead 切换
rig.setDead(true);
ok(rig.isDead() === true, 'setDead(true) 标记死亡');
ok(rig.actions.death.isRunning(), '死亡时 Death action 在跑');
ok(rig.actions.idle.getEffectiveWeight() === 0, '死亡时 Idle 权重归零');
rig.setDead(false);
ok(rig.isDead() === false && !rig.actions.death.isRunning(), '复活停 Death');
ok(rig.actions.idle.getEffectiveWeight() === 1, '复活恢复 Idle 权重');

// ④ Game 接线
const gsrc = fs.readFileSync('src/core/Game.js', 'utf8');
ok(/spinHeldBarrels, setModelDead \} from '..\/player\/PlayerModel.js'/.test(gsrc), 'Game 导入 setModelDead');
ok(/if \(me && me\.model\) setModelDead\(me\.model, true\)/.test(gsrc), '_die 播本机死亡动画');
ok(/this\._showDeathScreen\(\)/.test(gsrc), '_die 显示死亡界面');
ok(/_respawn\(\)[\s\S]{0,200}this\._hideDeathScreen\(\)/.test(gsrc), '_respawn 收死亡界面');
ok(/if \(rp && rp\.model\) setModelDead\(rp\.model, true\)/.test(gsrc), '远端死亡播动画');
ok(/_syncAliveFromSnapshot[\s\S]{0,700}setModelDead/.test(gsrc), '快照血量归零主路径也播动画');
ok(/function _showDeathScreen|  _showDeathScreen\(\)/.test(gsrc), '死亡界面 UI 方法存在');
ok(/你 已 阵 亡/.test(gsrc), '死亡界面含「你已阵亡」标题');
ok(/2200/.test(gsrc) && /spectating/.test(gsrc), '观战 2.2s 后自动淡出，不糊住观战视野');

console.log('结果: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
