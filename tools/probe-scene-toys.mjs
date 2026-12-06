// 场景玩具：消火栓喷水冲人 / 垃圾桶藏身移动 —— 真实执行模块逻辑（mock THREE 场景）。
import fs from 'node:fs';
import * as THREE from 'three';
import { createSceneToys } from '../src/world/Toys.js';
import { createBuiltin, getHydrants, getTrashBins, clearBuiltinInstances } from '../src/world/builtins.js';
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? '  PASS  ' : '  FAIL  ') + m); };
const src = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

console.log('== builtin 模型 ==');
clearBuiltinInstances();
const h = createBuiltin('hydrant');
const b = createBuiltin('trashbin');
ok(h.userData.__hydrant && h.userData.__hydrant.outlet, '消火栓有出水点');
ok(b.userData.__trashbin && b.userData.__trashbin.lid, '垃圾桶有盖子');
ok(getHydrants().length === 1 && getTrashBins().length === 1, '两个模型都进实例表');
ok(src('../src/editor/EditorApp.js').includes("{ label: '消火栓'") && src('../src/editor/EditorApp.js').includes("{ label: '垃圾桶'"), '编辑器素材库已登记');

console.log('\n== 消火栓喷水冲人 ==');
const scene = new THREE.Scene();
scene.add(h); scene.add(b);
h.position.set(0, 0, 0);
const player = { x: 0, y: 1.7, z: -4 }; // 站在出水口前方（-Z）4m
const physics = {};
const toasts = [];
const toys = createSceneToys({ scene, getPlayer: () => player, getPhysics: () => physics, onToast: (m) => toasts.push(m) });
// 站在消火栓旁（3m 内）才能真正交互
player.x = 0; player.z = -2.5;
toys.update(0.016);
ok(toys.getHint() === 'F 拉出水管喷水', '靠近消火栓显示提示');
ok(toys.interact() === true, 'F 开启喷水');
ok(h.userData.__hydrant.active === true, '消火栓被告知激活');
ok(scene.children.some((o) => o.type === 'Group' && o !== h && o !== b), '场景里出现水柱 group');
// 玩家走到水柱轴线上 → 被冲走（velocityHold 写入）
player.z = -4;
toys.update(0.016);
ok(physics.velocityHold && physics.velocityHold.z < -5, '喷到玩家 → velocityHold 沿喷水方向冲走（z 负）');
ok(toys.getHint().includes('水流冲击中'), '显示被冲提示');
ok(toys.interact() === true && h.userData.__hydrant.active === false, 'F 关水');
ok(!scene.children.some((o) => o.type === 'Group' && o !== h && o !== b), '水柱视觉已移除');
ok(!physics.velocityHold || physics.velocityHold.t <= 0.12, '关水后不再续写冲走速度');

console.log('\n== 垃圾桶藏身移动 ==');
clearBuiltinInstances();
const b2 = createBuiltin('trashbin');
scene.add(b2);
b2.position.set(10, 0, 10);
const toys2 = createSceneToys({ scene, getPlayer: () => player, getPhysics: () => ({}) });
player.x = 10; player.z = 10.5; player.y = 1.7;
toys2.update(0.016);
ok(toys2.getHint() === 'F 藏进垃圾桶', '靠近垃圾桶显示提示');
ok(toys2.interact() === true, 'F 藏进桶');
ok(b2.userData.__trashbin.occupied === true, '桶标记占用');
ok(toys2.eyeHeight(1.7) < 1, '藏身时眼高降低（局部视图）');
// 玩家移动 → 桶跟随
player.x = 20; player.z = 30;
toys2.update(0.016);
ok(b2.position.x === 20 && b2.position.z === 30, '垃圾桶跟随玩家移动');
ok(toys2.interact() === true && !b2.userData.__trashbin.occupied, 'F 出来');
ok(toys2.eyeHeight(1.7) === 1.7, '出来恢复眼高');

console.log('\n== Game 接线 ==');
const g = src('../src/core/Game.js');
ok(/createSceneToys\(/.test(g), 'Game 创建 toys');
ok(/this\.toys\.interact\(this\._monitorCtx\)/.test(g), 'F 键分派调用 toys（含监控画面 ctx）');
ok(/this\.toys\.update\(dt\)/.test(g), '主循环每帧推进 toys');
ok(/退出玩具|关闭监控/.test(g) && /this\.toys\.getHint\(\)/.test(g) && /this\.toys\.interact\(this\._monitorCtx\)/.test(g), '标准互动按钮接入（动态提示）');

console.log('\n结果: ' + pass + ' pass, ' + fail + ' fail');
if (fail) process.exit(1);
