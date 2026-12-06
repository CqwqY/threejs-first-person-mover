// 回归探针：builtin 是 holder 的子节点（holder.position = placed 世界坐标）。
// 旧代码用 group.position（恒 0）做交互判定 → 只有站在原点才能交互。
// 本探针真造 holder 层级，验证 20m 外的物件仍可交互 + userData mesh 引用不被合并摘走。
import * as THREE from 'three';
import { createSceneToys } from '../src/world/Toys.js';
import { createBuiltin, clearBuiltinInstances, getDesks, getVendings, getTrampolines } from '../src/world/builtins.js';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('OK  ' + msg); } else { fail++; console.log('FAIL ' + msg); } }

clearBuiltinInstances();
const scene = new THREE.Scene();
// 模拟 EditorBuildings：holder 在世界坐标 (20,0,-15)，builtin 模型是它的子节点（position=0）
function place(kind, x, z) {
  const holder = new THREE.Group();
  holder.position.set(x, 0, z);
  const model = createBuiltin(kind);
  holder.add(model);
  if (/^builtin:(hydrant|trashbin|desk)$/.test(kind)) {
    const prefix = kind === 'builtin:hydrant' ? 'h' : kind === 'builtin:trashbin' ? 'b' : 'd';
    model.userData.__toyId = prefix + '_' + Math.round(x * 10) + '_' + Math.round(z * 10);
  }
  scene.add(holder);
  holder.updateMatrixWorld(true);
  return model;
}
place('trashbin', 20, -15);
place('hydrant', 30, -15);
place('desk', 20, -18);
place('vending', 22, -18);
place('trampoline', 20, -20);
place('securitycam', 25, -20);
place('monitor', 24, -18);

const player = { id: 'me', x: 20, y: 1.7, z: -15 };
const physics = { velocity: { x: 0, y: 0, z: 0 }, velocityHold: null };
const cam = new THREE.PerspectiveCamera();
const sent = [], toasts = [];
let coins = 100, hp = 30;
const toys = createSceneToys({
  scene, getPlayer: () => player, getPhysics: () => physics, getCamera: () => cam,
  onToast: (m) => toasts.push(m), isEnabled: () => true,
  sendToy: (ev, info) => sent.push({ ev, info }), getPlayerById: () => null,
  getNpcs: () => [], addCoins: (p, n) => { coins += n; return coins; },
  heal: (n) => { hp = Math.min(100, hp + n); }, getHealth: () => hp,
  getProfile: () => ({}), sendHurtNpc: () => {},
});

toys.update(0.016);
ok(toys.getHint().includes('垃圾桶'), '20m 外垃圾桶仍能识别（局部坐标=0 的 bug 已修）');
ok(toys.interact(), 'F 藏进远处垃圾桶');
ok(sent.some((s) => s.ev === 'bin' && s.info.x > 19), '上报的是世界坐标 x≈20');
ok(toys.interact(), 'F 出桶');

player.z = -18;
toys.update(0.016);
ok(toys.getHint().includes('售货机'), '远处售货机可识别');
const c0 = coins, h0 = hp;
toys.interact();
ok(coins < c0 && hp > h0, '远处售货机可购买');

getVendings()[0].parent.position.set(60, 0, 60); // 移走售货机，避免抢提示优先级
toys.update(0.016);
ok(toys.getHint().includes('课桌'), '远处课桌可识别');
ok(toys.interact() && getDesks()[0].userData.__desk.carried, '远处课桌可抱起');
ok(sent.some((s) => s.ev === 'desk' && s.info.id === 'd_200_-180'), '抱起上报的是稳定 id（非跟随后的位置）');

player.z = -20; player.y = 1.7;
physics.velocity.y = -6; physics.velocityHold = null;
toys.update(0.016);
ok(!!physics.velocityHold && physics.velocityHold.y >= 7, '20m 外弹跳垫可弹起');

// 源码断言：交互 builtin 跳过合并，保护 userData mesh 引用
const eb = readFileSync(new URL('../src/world/EditorBuildings.js', import.meta.url), 'utf8');
ok(/isInteractiveBuiltin/.test(eb) && /doMerge = !lightmaps && !isInteractiveBuiltin/.test(eb),
  '交互 builtin 跳过 mergeStaticMeshes（screen/lid/lens 引用不被摘走）');
const ty = readFileSync(new URL('../src/world/Toys.js', import.meta.url), 'utf8');
ok(/getWorldPosition/.test(ty) && /worldToLocal/.test(ty), 'Toys 用世界坐标读写');

console.log('结果: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
