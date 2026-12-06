// 场景玩具运行时：消火栓（拉管喷水冲人）/ 垃圾桶（钻进去移动）。
// 设计约定：
//   · 模型由 builtins.js 程序化生成，编辑器摆放/存档/读档全复用（builtin:hydrant / builtin:trashbin）。
//   · 这里只管**本机可见的运行时状态**。喷水冲走用 physics.velocityHold（跟抓捕抛飞同一套），
//     玩家被冲走后照常上报 state，别人看到的就是他自己在动；垃圾桶藏身时本体跟随本机玩家，
//     本体位置变化是本机视觉（多人同步需要改 placed 记录，当前不做，避免动服务端静态场景数据）。
//   · F 交互由 Game._interactKey() 调 interact()，返回 true 表示已消费该次按键。
//   · 全部状态字段构造期给初值（静默失效 #2：累加字段未初始化 → NaN 恒 false）。
import * as THREE from 'three';
import { getHydrants, getTrashBins } from './builtins.js';

const SPRAY_LEN = 9;        // 水柱长度（米）
const SPRAY_RADIUS = 0.75;  // 水柱命中半径（米）
const FLOW_SPEED = 9;       // 冲走速度（米/秒）
const REACH = 3.2;          // 交互距离（米）
const BIN_R = 0.9;          // 垃圾桶交互半径

export function createSceneToys(opts = {}) {
  const { scene, getPlayer = () => null, getPhysics = () => null,
    getCamera = () => null, onToast = () => {}, isEnabled = () => true,
    sendToy = () => {}, getPlayerById = () => null } = opts;

  let activeHydrant = null;  // { group, mesh, dir:Vector3, origin:Vector3, t:Number }
  let hiddenBin = null;      // 藏身中的垃圾桶 group
  let hintText = '';

  // 水柱视觉：一根半透明圆柱 + 若干水滴粒子（点精灵），都挂在场景上，关水时移除
  function makeSpray(origin, dir) {
    const g = new THREE.Group();
    const mid = origin.clone().addScaledVector(dir, SPRAY_LEN / 2);
    const mat = new THREE.MeshBasicMaterial({ color: 0x8fd8ff, transparent: true, opacity: 0.42,
      depthWrite: false, side: THREE.DoubleSide });
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(SPRAY_RADIUS * 0.55, SPRAY_RADIUS, SPRAY_LEN, 10, 1, true), mat);
    cyl.position.copy(mid);
    cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    g.add(cyl);
    // 水滴：沿水柱随机分布，update 里循环推进（视觉上"一直在流"）
    const N = 28;
    const pos = new Float32Array(N * 3);
    const seed = new Float32Array(N);
    for (let i = 0; i < N; i++) seed[i] = Math.random();
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(pg, new THREE.PointsMaterial({ color: 0xd8f4ff, size: 0.16, transparent: true, opacity: 0.9, depthWrite: false }));
    g.add(pts);
    scene.add(g);
    return { group: g, cyl, pts, seed, N, origin: origin.clone(), dir: dir.clone() };
  }

  function nearestHydrant() {
    const p = getPlayer();
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return null;
    let best = null, bd = REACH;
    for (const g of getHydrants()) {
      const d = Math.hypot(g.position.x - p.x, g.position.z - p.z);
      if (d < bd) { bd = d; best = g; }
    }
    return best;
  }
  function nearestBin() {
    const p = getPlayer();
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return null;
    let best = null, bd = BIN_R + 1.4;
    for (const g of getTrashBins()) {
      if (g.userData.__trashbin && g.userData.__trashbin.occupied) continue;
      const d = Math.hypot(g.position.x - p.x, g.position.z - p.z);
      if (d < bd) { bd = d; best = g; }
    }
    return best;
  }

  // 物件 id 用格子坐标哈希：两端对同一个 placed 物件算出的 id 必然一致（无需存服务端场景 id）。
  function toyId(group) {
    const x = Math.round(group.position.x * 10), z = Math.round(group.position.z * 10);
    return (group.userData.__hydrant ? 'h' : 'b') + '_' + x + '_' + z;
  }
  function selfOwner() {
    const p = getPlayer();
    return p && p.id ? String(p.id).slice(0, 24) : '';
  }
  function sprayInfo(group, origin, dir) {
    return { id: toyId(group), on: 1, owner: selfOwner(), x: origin.x, y: origin.y, z: origin.z,
      dx: dir.x, dy: dir.y, dz: dir.z };
  }

  function startSpray(group, remote) {
    stopSpray(remote);
    const data = group.userData.__hydrant || {};
    const origin = (data.outlet || new THREE.Vector3(0, 0.72, -0.56)).clone();
    group.localToWorld(origin);
    // 喷水方向：本体的 -Z（出水口朝向），略向下让水柱落在地上
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(group.getWorldQuaternion(new THREE.Quaternion()));
    dir.y = -0.04; dir.normalize(); // 近乎水平：水柱要能喷到站立玩家（y≈1.7）
    startSprayWith(group, origin, dir, remote);
  }
  function stopSpray(remote) {
    if (!activeHydrant) return;
    const g = activeHydrant.group;
    if (activeHydrant.mesh && activeHydrant.mesh.group.parent) scene.remove(activeHydrant.mesh.group);
    const data = g && g.userData.__hydrant;
    if (data && data.active !== undefined) data.active = false;
    activeHydrant = null;
    if (!remote && g) sendToy('hydrant', { id: toyId(g), on: 0, owner: selfOwner(), x: g.position.x, y: g.position.y, z: g.position.z });
  }

  function enterBin(group, remote) {
    if (hiddenBin) return;
    hiddenBin = group;
    const d = group.userData.__trashbin || {};
    d.occupied = true;
    if (d.lid) { d.lid.material = d.lid.material.clone(); d.lid.material.transparent = true; d.lid.material.opacity = 0.28; }
    if (!remote) {
      sendToy('bin', { id: toyId(group), on: 1, owner: selfOwner(), x: group.position.x, y: group.position.y, z: group.position.z });
      onToast('已藏进垃圾桶 · 移动照常，F 出来');
    }
  }
  function exitBin(remote) {
    if (!hiddenBin) return;
    const g = hiddenBin;
    const d = g.userData.__trashbin || {};
    d.occupied = false;
    if (d.lid) { d.lid.material.dispose(); d.lid.material = new THREE.MeshStandardMaterial({ color: 0x1f5c3d, roughness: 0.65, metalness: 0.2 }); }
    hiddenBin = null;
    if (!remote) {
      sendToy('bin', { id: toyId(g), on: 0, owner: selfOwner(), x: g.position.x, y: g.position.y, z: g.position.z });
      onToast('已从垃圾桶出来');
    }
  }

  // F 交互：优先级 被冲水时退出 > 藏桶中退出 > 消火栓开/关 > 垃圾桶钻入
  function interact() {
    if (!isEnabled()) return false;
    if (activeHydrant) { stopSpray(); onToast('水龙头已关闭'); return true; }
    if (hiddenBin) { exitBin(); return true; }
    const h = nearestHydrant();
    if (h) { startSpray(h); return true; }
    const b = nearestBin();
    if (b) { enterBin(b); return true; }
    return false;
  }

  function update(dt) {
    hintText = '';
    if (!isEnabled()) { if (activeHydrant) stopSpray(); if (hiddenBin) exitBin(); return; }

    if (activeHydrant) {
      const m = activeHydrant.mesh;
      activeHydrant.t += dt;
      // 水滴沿轴向循环，模拟持续水流
      const arr = m.pts.geometry.attributes.position.array;
      for (let i = 0; i < m.N; i++) {
        const u = (m.seed[i] + activeHydrant.t * 0.75) % 1;
        const spread = 0.55 * u;
        const jitter = Math.sin(i * 7.13 + activeHydrant.t * 5) * spread;
        arr[i * 3] = m.origin.x + m.dir.x * u * SPRAY_LEN + jitter;
        arr[i * 3 + 1] = m.origin.y + m.dir.y * u * SPRAY_LEN + Math.cos(i * 3.7) * spread;
        arr[i * 3 + 2] = m.origin.z + m.dir.z * u * SPRAY_LEN + Math.cos(i * 5.1) * spread;
      }
      m.pts.geometry.attributes.position.needsUpdate = true;

      // 冲走判定：玩家到水柱轴线距离 < 半径（带一点纵向容差）
      const p = getPlayer();
      const phys = getPhysics();
      if (p && phys && Number.isFinite(p.x) && Number.isFinite(p.z)) {
        const rx = p.x - m.origin.x, ry = (p.y || 0) - m.origin.y, rz = p.z - m.origin.z;
        const along = rx * m.dir.x + ry * m.dir.y + rz * m.dir.z;
        if (along > -0.5 && along < SPRAY_LEN) {
          const cx = m.origin.x + m.dir.x * along, cy = m.origin.y + m.dir.y * along, cz = m.origin.z + m.dir.z * along;
          if (Math.hypot(p.x - cx, (p.y || 0) - cy, p.z - cz) < SPRAY_RADIUS + 0.6) {
            // 每帧刷新 velocityHold：冲走期间覆盖玩家输入，水停即恢复（t 短，防止卡死）
            phys.velocityHold = { x: m.dir.x * FLOW_SPEED, y: null, z: m.dir.z * FLOW_SPEED, t: 0.12 };
            hintText = '水流冲击中 · F 关闭水龙头';
          }
        }
      }
    }

    if (hiddenBin) {
      const p = getPlayer();
      if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
        // 桶体跟随玩家（保留原点在脚底），相机降低由 Game 的 _cameraOffset 处理
        hiddenBin.position.set(p.x, p.y || 0, p.z);
      }
      hintText = '藏在垃圾桶里 · F 出来';
    }

    // 别人藏进去的桶：跟随那个玩家。玩家断线/不存在时桶留在原地（服务端会发 on=0）。
    for (const g of getTrashBins()) {
      const ownerId = g._remoteOwner;
      if (!ownerId || g === hiddenBin) continue;
      const rp = getPlayerById(ownerId);
      if (rp && Number.isFinite(rp.x) && Number.isFinite(rp.z)) g.position.set(rp.x, rp.y || 0, rp.z);
    }

    if (!hintText) {
      if (nearestHydrant()) hintText = 'F 拉出水管喷水';
      else if (nearestBin()) hintText = 'F 藏进垃圾桶';
    }
  }

  // 收到服务端转发的玩具状态（含自己发的回包）。on=1 激活、on=0 关闭。
  // 远端激活只做视觉（水流/盖子），不抢本机 F 交互状态：
  // 别人藏进的桶我们把它标记占用，避免本机也钻进去。
  function applyRemote(msg) {
    if (!msg || (msg.ev !== 'hydrant' && msg.ev !== 'bin')) return;
    const list = msg.ev === 'hydrant' ? getHydrants() : getTrashBins();
    const group = list.find((g) => toyId(g) === msg.id) || list.find((g) =>
      Math.hypot(g.position.x - msg.x, g.position.z - msg.z) < 1.5);
    if (!group) return;
    if (msg.ev === 'hydrant') {
      if (msg.on) {
        if (activeHydrant && activeHydrant.group === group) return; // 自己已开，幂等
        const origin = new THREE.Vector3(msg.x, msg.y, msg.z);
        const dir = new THREE.Vector3(msg.dx || 0, msg.dy || 0, msg.dz || -1).normalize();
        startSprayWith(group, origin, dir, true);
      } else if (activeHydrant && activeHydrant.group === group) stopSpray(true);
    } else if (msg.ev === 'bin') {
      if (msg.on) {
        const d = group.userData.__trashbin || {};
        d.occupied = true;
        if (d.lid && !group._remoteLid) { d.lid.material = d.lid.material.clone(); d.lid.material.transparent = true; d.lid.material.opacity = 0.42; group._remoteLid = true; }
        // 别人藏进去的桶：桶体跟随那个玩家（从 Game 注入的玩家位置取）而非本机
        if (msg.owner && selfOwner() !== msg.owner) group._remoteOwner = msg.owner;
      } else {
        const d = group.userData.__trashbin || {};
        d.occupied = false;
        group._remoteOwner = null;
        if (group._remoteLid && d.lid) { d.lid.material.dispose(); d.lid.material = new THREE.MeshStandardMaterial({ color: 0x1f5c3d, roughness: 0.65, metalness: 0.2 }); group._remoteLid = false; }
      }
    }
  }

  // 远端水流复现：用服务端给的 origin/dir，不重新 localToWorld（两端对同一物件的朝向可能不同步）
  function startSprayWith(group, origin, dir, remote) {
    stopSpray(remote);
    activeHydrant = { group, mesh: makeSpray(origin, dir), t: 0 };
    const data = group.userData.__hydrant || {};
    data.active = true;
    if (!remote) sendToy('hydrant', sprayInfo(group, origin, dir));
    if (!remote) onToast('水管已拉出 · 喷水冲刺（F 关闭）');
  }

  // 相机高度修正：藏桶时视线降到桶内（眼高 0.75m），否则看不到"藏进去"的效果
  function eyeHeight(defaultHeight) {
    return hiddenBin ? Math.min(defaultHeight, 0.78) : defaultHeight;
  }

  function clear() { stopSpray(true); exitBin(true); }
  function isActive() { return !!(activeHydrant || hiddenBin); }
  function getHint() { return hintText; }
  return { update, interact, clear, isActive, getHint, eyeHeight, applyRemote };
}
