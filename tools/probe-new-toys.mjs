// 新场景交互物探针：弹跳垫 / 可搬课桌 / 售货机 / 监控摄像头+终端
// 真跑 THREE 场景 + createSceneToys（不加载 Game/网络），验证核心行为。
import * as THREE from 'three';
import { createSceneToys } from '../src/world/Toys.js';
import {
  createBuiltin, clearBuiltinInstances, getTrampolines, getDesks,
  getVendings, getCameras, getMonitors,
} from '../src/world/builtins.js';

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('OK  ' + msg); } else { fail++; console.log('FAIL ' + msg); } }

clearBuiltinInstances();
const scene = new THREE.Scene();
const player = { id: 'me', x: 0, y: 1.7, z: 0 };
const physics = { velocity: { x: 0, y: 0, z: 0 }, velocityHold: null };
const cam = new THREE.PerspectiveCamera();
cam.position.set(0, 1.7, 0);
cam.lookAt(0, 1.7, -10);
cam.updateMatrixWorld();
const sent = [], hurts = [], toasts = [];
let coins = 100, hp = 30, want = 0;

const toys = createSceneToys({
  scene, getPlayer: () => player, getPhysics: () => physics, getCamera: () => cam,
  onToast: (m) => toasts.push(m), isEnabled: () => true,
  sendToy: (ev, info) => sent.push({ ev, info }), getPlayerById: () => null,
  getNpcs: () => [], onWitness: () => { want++; },
  addCoins: (p, n) => { coins = Math.max(0, coins + n); return coins; },
  heal: (n) => { hp = Math.min(100, hp + n); }, getHealth: () => hp, getProfile: () => ({}),
  sendHurtNpc: (npc, d) => hurts.push({ npc, d }),
});

// --- builtin 注册 ---
for (const kind of ['trampoline', 'desk', 'vending', 'securitycam', 'monitor']) {
  const g = createBuiltin(kind);
  scene.add(g);
  ok(!!g && g.children.length > 0, kind + ' 模型有几何');
}
ok(getTrampolines().length === 1 && getDesks().length === 1 && getVendings().length === 1
  && getCameras().length === 1 && getMonitors().length === 1, '5 类实例表各 1 个');

// 把非目标物件移到远处，避免交互提示互相抢优先级
function isolate(active) {
  for (const list of [getTrampolines(), getDesks(), getVendings(), getCameras(), getMonitors()]) {
    for (const g of list) if (g !== active) g.position.set(1000, 0, 1000);
  }
}

// --- 弹跳垫 ---
const tramp = getTrampolines()[0];
isolate(tramp); tramp.position.set(0, 0, -1);
player.x = 0; player.z = -1; player.y = 1.7;
physics.velocity.y = -6; physics.velocityHold = null;
toys.update(0.016);
ok(physics.velocityHold && physics.velocityHold.y >= 7 && physics.velocityHold.y <= 18,
  '踩弹跳垫按落速弹起（' + (physics.velocityHold && physics.velocityHold.y.toFixed(1)) + '）');
physics.velocity.y = 0; physics.velocityHold = null;
player.y = 5; // 高处不触发
toys.update(0.016);
ok(!physics.velocityHold, '高处不误触弹跳垫');

// --- 课桌 ---
const desk = getDesks()[0];
isolate(desk); desk.position.set(0, 0, -2);
player.x = 0; player.z = -2; player.y = 1.7;
toys.update(0.016);
ok(toys.getHint().includes('抱起课桌'), '靠近课桌显示抱起提示');
ok(toys.interact(), 'F 抱起课桌');
ok(!!desk.userData.__desk.carried && sent.some((s) => s.ev === 'desk' && s.info.on === 1), '抱起标记+上报');
toys.update(0.016);
ok(Math.hypot(desk.position.x - player.x, desk.position.z - player.z) > 0.5, '桌子跟随玩家身前');
// 砸人：前方 2m 放一个学生
const fakeNpc = { id: 's1', x: 0, z: -4, viol: 0 };
const toys2Opts = null; // 用现有实例：通过应用远程注入 npc 不现实，直接验证 smash 空挥不崩
ok(toys.smash() === true && hurts.length === 0, '抱桌左键空挥不误伤');
ok(toys.interact(), 'F 放下课桌');
ok(!desk.userData.__desk.carried && sent.some((s) => s.ev === 'desk' && s.info.on === 0), '放下标记+上报');

// --- 售货机 ---
const vend = getVendings()[0];
isolate(vend); vend.position.set(0, 0, -2);
player.x = 0; player.z = -2;
toys.update(0.016);
ok(toys.getHint().includes('售货机'), '靠近售货机显示提示');
const hp0 = hp, coins0 = coins;
ok(toys.interact(), 'F 购买');
ok(hp > hp0 && coins < coins0, '回血且扣学币（hp ' + hp0 + '->' + hp + ', coins ' + coins0 + '->' + coins + '）');
coins = 10;
toys.interact();
ok(coins === 10, '学币不足不扣款');

// --- 摄像头 ---
const camera = getCameras()[0];
isolate(camera); camera.position.set(0, 0, 0);
camera.rotation.set(0, 0, 0); // 朝 -Z
ok(!!camera.userData.__securitycam.lens, '摄像头有镜头节点');
// 终端交互（无 renderer 时提示不可用，不崩）
const monitor = getMonitors()[0];
isolate(monitor); monitor.position.set(0, 0, -2);
player.x = 0; player.z = -2;
toys.update(0.016);
ok(toys.getHint().includes('监控'), '靠近终端显示监控提示');

// --- 同步回包 ---
desk.position.set(0, 0, -2); // isolate 把它移远了，放回原位
toys.applyRemote({ t: 'toy', ev: 'desk', id: 'd_0_-20', on: 1, owner: 'other', x: 0, y: 0, z: -2 });
ok(desk._remoteOwner === 'other', '远端抱桌标记 owner');
toys.applyRemote({ t: 'toy', ev: 'desk', id: 'd_0_-20', on: 0, owner: 'other', x: 1, y: 0, z: -3 });
ok(desk._remoteOwner === null && desk.position.x === 1, '远端放桌恢复位置');

// --- clear ---
toys.clear();
ok(!toys.isActive(), 'clear 后无残留激活态');

console.log('结果: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
