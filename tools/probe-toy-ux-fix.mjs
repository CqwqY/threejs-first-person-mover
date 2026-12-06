// 回归：① 垃圾桶位置在脚底+相机压低 ② 消火栓视角喷水+管子+喷中学生 ③ 监控 autoClear 修复
import * as THREE from 'three';
import { createSceneToys } from '../src/world/Toys.js';
import { createBuiltin, clearBuiltinInstances, getHydrants, getTrashBins, getCameras } from '../src/world/builtins.js';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('OK  ' + msg); } else { fail++; console.log('FAIL ' + msg); } }

clearBuiltinInstances();
const scene = new THREE.Scene();
function place(kind, x, z) {
  const h = new THREE.Group(); h.position.set(x, 0, z);
  const m = createBuiltin(kind); h.add(m); scene.add(h); h.updateMatrixWorld(true); return m;
}
const bin = place('trashbin', 0, -3);
const hyd = place('hydrant', 20, 20); // 挪远，避免抢垃圾桶的 F 优先级
place('securitycam', 5, 5);
place('securitycam', -5, 8);

const player = { id: 'me', x: 0, y: 1.7, z: -3 };
const physics = { velocity: { x: 0, y: 0, z: 0 } };
const cam = new THREE.PerspectiveCamera();
cam.position.set(0, 1.7, -3); cam.lookAt(0, 1.7, -10); cam.updateMatrixWorld();
const hurts = [], sent = [];
const input = { _k: new Set(), isDown(c) { return this._k.has(c); } };
let npcs = [];
const toys = createSceneToys({
  scene, getPlayer: () => player, getPhysics: () => physics, getCamera: () => cam,
  onToast: () => {}, isEnabled: () => true, sendToy: (e, i) => sent.push({ e, i }),
  getNpcs: () => npcs, sendHurtNpc: (n, d) => hurts.push({ n, d }),
  getPlayerById: () => null, addCoins: () => 100, heal: () => {}, getHealth: () => 50,
  getProfile: () => ({}), getInput: () => input,
});

// ① 藏桶：桶底在脚底（0），相机压到 0.85
ok(toys.interact(), 'F 藏桶');
toys.update(0.016);
const bw = bin.getWorldPosition(new THREE.Vector3());
ok(Math.abs(bw.y - 0) < 0.01, '桶底在脚底 y=0（不是头顶 1.7）');
ok(cam.position.y <= 0.86, '相机压进桶内（y=' + cam.position.y.toFixed(2) + '）');
toys.interact(); // 出桶

// ② 视角喷水：面朝 -Z，前方 3m 放一个学生
player.z = 20; player.x = 20; hyd.position.set(0,0,0); // 测试喷水时用消火栓
// 直接把消火栓 holder 移回玩家旁
const hydHolder = hyd.parent; hydHolder.position.set(20, 0, 18); hydHolder.updateMatrixWorld(true);
cam.position.set(20, 1.7, 20); cam.lookAt(20, 1.7, 10); cam.updateMatrixWorld();
npcs = [{ id: 's1', x: 20, y: 1, z: 17, viol: 1 }];
ok(toys.interact(), 'F 拉出水管');
toys.update(0.016); toys.update(0.016);
ok(hurts.length === 1 && hurts[0].n.id === 's1', '视角喷水打中学生（只扣一次）');
ok(sent.some((s) => s.e === 'hydrant'), '喷水状态上报同步');
const src = readFileSync(new URL('../src/world/Toys.js', import.meta.url), 'utf8');
ok(/makeHose/.test(src) && /updateHose/.test(src) && /HOSE_SEGS/.test(src), '管子几何存在且逐帧更新');
ok(/cam\.getWorldDirection/.test(src), '喷水方向取相机视角');
toys.interact(); // 关水

// ③ 监控：相机挪到摄像头 + 左右切换
player.z = 20; player.x = 20;
toys.openMonitor();
toys.update(0.016); toys.applyMonitorCamera();
const info0 = toys.monitorInfo();
ok(info0.open && info0.total === 2 && info0.idx === 0, '监控打开，2 路');
const lens0 = new THREE.Vector3(0, 2.5, -0.7).applyMatrix4(getCameras()[0].matrixWorld);
ok(cam.position.distanceTo(lens0) < 0.01, '相机挪到第 1 路摄像头镜头位置');
ok(physics.controlLock === true, '监控中锁住玩家移动');
input._k.add('ArrowRight'); // 模拟按 →
toys.update(0.016); toys.applyMonitorCamera();
ok(toys.monitorInfo().idx === 1, '→ 键切到第 2 路（轮询边沿）');
const lens1 = new THREE.Vector3(0, 2.5, -0.7).applyMatrix4(getCameras()[1].matrixWorld);
ok(cam.position.distanceTo(lens1) < 0.01, '相机挪到第 2 路位置');
input._k.delete('ArrowRight'); toys.update(0.016); // 松手
input._k.add('KeyD'); toys.update(0.016); toys.applyMonitorCamera();
ok(toys.monitorInfo().idx === 0, 'D 键切回第 1 路');
input._k.delete('KeyD'); toys.update(0.016);
toys.closeMonitor();
ok(physics.controlLock === false, '退出监控恢复操控');
const gs = readFileSync(new URL('../src/core/Game.js', import.meta.url), 'utf8');
ok(/_sanitizeLocalState\(\);[^}]*applyMonitorCamera\(\)/s.test(gs), 'Game 在玩家更新之后接管相机');

console.log('结果: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
