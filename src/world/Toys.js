// 场景玩具运行时：消火栓（拉管喷水冲人）/ 垃圾桶（钻进去移动）。
// 设计约定：
//   · 模型由 builtins.js 程序化生成，编辑器摆放/存档/读档全复用（builtin:hydrant / builtin:trashbin）。
//   · 这里只管**本机可见的运行时状态**。喷水冲走用 physics.velocityHold（跟抓捕抛飞同一套），
//     玩家被冲走后照常上报 state，别人看到的就是他自己在动；垃圾桶藏身时本体跟随本机玩家，
//     本体位置变化是本机视觉（多人同步需要改 placed 记录，当前不做，避免动服务端静态场景数据）。
//   · F 交互由 Game._interactKey() 调 interact()，返回 true 表示已消费该次按键。
//   · 全部状态字段构造期给初值（静默失效 #2：累加字段未初始化 → NaN 恒 false）。
import * as THREE from 'three';
import { getHydrants, getTrashBins, getTrampolines, getDesks, getVendings, getCameras, getMonitors } from './builtins.js';
import { Config } from '../config.js';

const SPRAY_LEN = 14;       // 水柱长度（米）：视角喷水要够远
const SPRAY_RADIUS = 0.75;  // 水柱命中半径（米）
const FLOW_SPEED = 9;       // 冲走速度（米/秒）
const REACH = 3.2;          // 交互距离（米）
const HOSE_SEGS = 12;       // 消防水管分段数（每帧更新 transform，不重建几何）
const BIN_R = 0.9;          // 垃圾桶交互半径
const CAM_RANGE = 22;       // 监控摄像头射程（米）
const CAM_FOV_COS = 0.66;   // 视锥半角 cos ≈ 49°（70° 全角）

export function createSceneToys(opts = {}) {
  const { scene, getPlayer = () => null, getPhysics = () => null,
    getCamera = () => null, onToast = () => {}, isEnabled = () => true,
    sendToy = () => {}, getPlayerById = () => null,
    renderer = null, getNpcs = () => [], onWitness = () => {},
    addCoins = () => 0, heal = () => {}, getProfile = () => null,
    getHealth = () => 100, sendHurtNpc = () => {}, getInput = () => null } = opts;

  let activeHydrant = null;  // { group, mesh, dir:Vector3, origin:Vector3, t:Number }
  let spraySyncAt = 0;       // 本机握管方向同步节流时间戳（ms）
  let hiddenBin = null;      // 藏身中的垃圾桶 group
  let hintText = '';
  let carriedDesk = null;    // 抱起的课桌 group（跟随玩家）
  let monitorOpen = false;   // 监控面板是否打开
  let monitorCamIdx = 0;     // 当前监控路序号
  let monitorPrevLock = false; // 进入监控前的 controlLock，退出时还原
  let monitorPrevRight = false, monitorPrevLeft = false; // 左右键上一帧状态（边沿检测）
  const camSeen = new Map(); // camId:npcId -> 上次告警时刻（防每帧涨星）
  const sprayHits = new Set(); // 本次开阀已喷中的 NPC（防每帧重复扣血）
  const _camMatrix = new THREE.Matrix4();
  const _camQuat = new THREE.Quaternion();
  const _camPos = new THREE.Vector3();
  const _np = new THREE.Vector3();
  const _wp = new THREE.Vector3();

  // ⚠ builtin 模型是 holder 的子节点（holder.position 才是 placed 的世界坐标），
  //   直接用 group.position 全是 (0,0,0) → 交互判定只在原点附近生效。
  //   统一走这两个 helper：读世界坐标、写世界坐标（内部转回父级局部）。
  function wx(g) { g.getWorldPosition(_wp); return _wp; }
  function setWorldPos(g, x, y, z) {
    _wp.set(x, y, z);
    if (g.parent) { g.parent.worldToLocal(_wp); g.position.copy(_wp); }
    else g.position.copy(_wp);
  }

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

  // 消防水管：从消火栓出水口连到玩家手边的一串圆柱段，每帧按当前两端点更新 transform。
  // 视觉上"玩家握着管子"，几何只建一次（12 段共享圆柱），避免每帧重建 BufferGeometry。
  function makeHose() {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0xc0392b, roughness: 0.72, metalness: 0.05 });
    const segs = [];
    for (let i = 0; i < HOSE_SEGS; i++) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 1, 7), mat);
      g.add(m); segs.push(m);
    }
    scene.add(g);
    return { group: g, segs };
  }
  function updateHose(hose, from, to) {
    const sag = Math.min(1.0, from.distanceTo(to) * 0.07); // 自然下垂
    for (let i = 0; i < hose.segs.length; i++) {
      const t0 = i / hose.segs.length, t1 = (i + 1) / hose.segs.length;
      const p0 = from.clone().lerp(to, t0), p1 = from.clone().lerp(to, t1);
      const dip = Math.sin(t0 * Math.PI) * sag;
      p0.y -= dip; p1.y -= Math.sin(t1 * Math.PI) * sag;
      const seg = hose.segs[i];
      const d = p1.clone().sub(p0);
      const len = d.length();
      seg.position.copy(p0).add(p1).multiplyScalar(0.5);
      seg.scale.set(1, Math.max(0.01, len), 1);
      seg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    }
  }

  function nearestHydrant() {
    const p = getPlayer();
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return null;
    let best = null, bd = REACH;
    for (const g of getHydrants()) {
      const w = wx(g); const d = Math.hypot(w.x - p.x, w.z - p.z);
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
      const w = wx(g); const d = Math.hypot(w.x - p.x, w.z - p.z);
      if (d < bd) { bd = d; best = g; }
    }
    return best;
  }

  function nearestBy(list, dataKey, radius, skipOccupied) {
    const p = getPlayer();
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return null;
    let best = null, bd = radius;
    for (const g of list()) {
      const d = dataKey ? g.userData[dataKey] : null;
      if (skipOccupied && d && d.occupied) continue;
      const w = wx(g); const dist = Math.hypot(w.x - p.x, w.z - p.z);
      if (dist < bd) { bd = dist; best = g; }
    }
    return best;
  }
  function nearestTrampoline() { return nearestBy(getTrampolines, '__trampoline', REACH, false); }
  function nearestDesk() {
    if (carriedDesk) return null;
    return nearestBy(getDesks, '__desk', REACH + 0.4, false);
  }
  function nearestVending() { return nearestBy(getVendings, '__vending', REACH, false); }
  function nearestMonitor() { return nearestBy(getMonitors, '__monitor', REACH, false); }

  // 物件 id 用格子坐标哈希：两端对同一个 placed 物件算出的 id 必然一致（无需存服务端场景 id）。
  function toyId(group) {
    // ⚠ 必须在首次（物件还在初始 placed 位置）算一次并缓存：
    //   课桌/垃圾桶被抱起后会跟着玩家移动，重算 id 会让远端找不到同一个物件。
    if (group.userData.__toyId) return group.userData.__toyId;
    const wp = wx(group); const x = Math.round(wp.x * 10), z = Math.round(wp.z * 10);
    const prefix = group.userData.__hydrant ? 'h' : group.userData.__trashbin ? 'b'
      : group.userData.__desk ? 'd' : 'x';
    const id = prefix + '_' + x + '_' + z;
    group.userData.__toyId = id;
    return id;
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
    const outlet = (data.outlet || new THREE.Vector3(0, 0.72, -0.56)).clone();
    group.localToWorld(outlet);
    // 视角方向喷水：dir = 相机前向；起点 = 玩家手边（相机前 0.55m、下 0.35m）
    const cam = getCamera && getCamera();
    const p = getPlayer();
    const dir = cam ? cam.getWorldDirection(new THREE.Vector3()).normalize()
      : new THREE.Vector3(0, 0, -1);
    const origin = cam ? cam.position.clone().addScaledVector(dir, 0.55).add(new THREE.Vector3(0, -0.35, 0))
      : outlet.clone();
    startSprayWith(group, origin, dir, remote, outlet);
  }
  function stopSpray(remote) {
    if (!activeHydrant) return;
    const g = activeHydrant.group;
    if (activeHydrant.mesh && activeHydrant.mesh.group.parent) scene.remove(activeHydrant.mesh.group);
    if (activeHydrant.hose && activeHydrant.hose.group.parent) scene.remove(activeHydrant.hose.group);
    sprayHits.clear();
    const data = g && g.userData.__hydrant;
    if (data && data.active !== undefined) data.active = false;
    activeHydrant = null;
    if (!remote && g) sendToy('hydrant', { id: toyId(g), on: 0, owner: selfOwner(), x: wx(g).x, y: wx(g).y, z: wx(g).z });
  }

  function enterBin(group, remote) {
    if (hiddenBin) return;
    hiddenBin = group;
    const d = group.userData.__trashbin || {};
    d.occupied = true;
    if (d.lid) { d.lid.material = d.lid.material.clone(); d.lid.material.transparent = true; d.lid.material.opacity = 0.28; }
    if (!remote) {
      sendToy('bin', { id: toyId(group), on: 1, owner: selfOwner(), x: wx(group).x, y: wx(group).y, z: wx(group).z });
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
      sendToy('bin', { id: toyId(g), on: 0, owner: selfOwner(), x: wx(g).x, y: wx(g).y, z: wx(g).z });
      onToast('已从垃圾桶出来');
    }
  }

  // ---- 可搬课桌：抱起跟随玩家、放下固定、左键砸人 ----
  function carryDesk(group, remote) {
    if (carriedDesk) return;
    carriedDesk = group;
    const d = group.userData.__desk || {};
    d.carried = true;
    if (!remote) {
      sendToy('desk', { id: toyId(group), on: 1, owner: selfOwner(), x: wx(group).x, y: wx(group).y, z: wx(group).z });
      onToast('抱起课桌 · 左键砸人 / F 放下');
    }
  }
  function dropDesk(remote) {
    if (!carriedDesk) return;
    const g = carriedDesk;
    const d = g.userData.__desk || {};
    d.carried = false;
    carriedDesk = null;
    if (!remote) {
      sendToy('desk', { id: toyId(g), on: 0, owner: selfOwner(), x: wx(g).x, y: wx(g).y, z: wx(g).z });
      onToast('放下课桌');
    }
  }
  // 左键砸人：抱桌时消费该次点击，朝视线方向砸最近学生（3m 内）
  function smash() {
    if (!isEnabled() || !carriedDesk) return false;
    const p = getPlayer();
    const cam = getCamera();
    if (!p || !cam) return false;
    const dir = cam.getWorldDirection(new THREE.Vector3());
    dir.y = 0; dir.normalize();
    let best = null, bd = 3.4;
    for (const npc of getNpcs()) {
      const dx = npc.x - p.x, dz = npc.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > bd || d < 0.01) continue;
      if ((dx / d) * dir.x + (dz / d) * dir.z < 0.35) continue; // 视野前方 70°
      bd = d; best = npc;
    }
    if (!best) { onToast('课桌砸空了（朝学生砸）'); return true; }
    sendHurtNpc(best, 35);
    onToast('课桌砸中学生 · 违纪 +1');
    return true;
  }

  // ---- 自动售货机：本机扣学币、回血（服务端不模拟钱包，学币本来就是本地存档）----
  function buyFromVending(group) {
    const d = group.userData.__vending || {};
    const price = Number(d.price) || 30, healAmount = Number(d.heal) || 40;
    const before = addCoins(getProfile(), 0);
    if (before < price) { onToast('学币不足（还差 ' + (price - before) + '）'); return true; }
    if (Number(opts.getHealth && opts.getHealth()) >= 100) { onToast('血量已满，不用买饮料'); return true; }
    addCoins(getProfile(), -price);
    heal(healAmount);
    if (d.screen) {
      const old = d.screen.material.color.getHex();
      d.screen.material.color.setHex(0x5bff9a);
      setTimeout(() => { if (d.screen) d.screen.material.color.setHex(old); }, 450);
    }
    onToast('买下饮料 · 血量 +' + healAmount + '（-' + price + ' 学币）');
    return true;
  }

  // ---- 监控：摄像头看到违纪学生 → 涨星；终端 F 打开多路画面 ----
  function cameraSees(group, npc) {
    group.updateWorldMatrix(true, false);
    _camMatrix.copy(group.matrixWorld);
    _camPos.setFromMatrixPosition(_camMatrix);
    _camQuat.setFromRotationMatrix(_camMatrix);
    const lens = (group.userData.__securitycam || {}).lens;
    if (lens) _np.copy(lens).applyMatrix4(_camMatrix); else _np.copy(_camPos);
    const dx = npc.x - _np.x, dy = (npc.y || 1) - _np.y, dz = npc.z - _np.z;
    const d = Math.hypot(dx, dy, dz);
    if (d > CAM_RANGE || d < 0.01) return false;
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(_camQuat);
    return (dx * forward.x + dy * forward.y + dz * forward.z) / d > CAM_FOV_COS;
  }
  function updateCameras(now) {
    const cams = getCameras();
    if (!cams.length) return;
    const npcs = getNpcs() || [];
    for (const cam of cams) {
      const camId = toyId(cam);
      for (const npc of npcs) {
        if (!npc.viol) continue;
        if (!cameraSees(cam, npc)) continue;
        const key = camId + ':' + npc.id;
        const last = camSeen.get(key) || 0;
        if (now - last < 8000) continue; // 同一学生同一摄像头 8s 只报一次
        camSeen.set(key, now);
        onWitness(npc.id);
      }
    }
    if (camSeen.size > 128) { // 防无限增长：丢最早的一批
      const keys = [...camSeen.keys()].sort((a, b) => camSeen.get(a) - camSeen.get(b));
      for (let i = 0; i < 32; i++) camSeen.delete(keys[i]);
    }
  }

  // 监控：不再用 RenderTarget 拼图（弱机开销大、画质差）。直接把玩家相机挪到摄像头位置，
  // 看真实场景 —— 零额外渲染、最清晰。左右键切换路，F 退出恢复玩家相机。
  function openMonitor() {
    const cams = getCameras();
    if (!cams.length) { onToast('场景里没有监控摄像头'); return; }
    monitorOpen = true;
    monitorCamIdx = Math.min(monitorCamIdx, cams.length - 1);
    const ph = getPhysics && getPhysics();
    if (ph) { monitorPrevLock = !!ph.controlLock; ph.controlLock = true; }
    onToast('监控已接入 · ←/→ 切换路（共 ' + cams.length + ' 路）· F 退出');
  }
  function closeMonitor() {
    if (!monitorOpen) return;
    monitorOpen = false;
    const ph = getPhysics && getPhysics();
    if (ph) ph.controlLock = monitorPrevLock;
  }
  function cycleMonitor(dir) {
    if (!monitorOpen) return;
    const n = getCameras().length;
    if (!n) return;
    monitorCamIdx = (monitorCamIdx + (dir || 1) + n) % n;
    onToast('监控第 ' + (monitorCamIdx + 1) + '/' + n + ' 路');
  }
  // 每帧把相机放到当前摄像头的镜头位置、朝向摄像头前向。
  // 放在 update() 里 = 晚于 LocalPlayer.update，覆盖它的相机写入。
  function applyMonitorCamera() {
    if (!monitorOpen) return;
    const cams = getCameras();
    if (!cams.length) { closeMonitor(); return; }
    const cam = cams[monitorCamIdx % cams.length];
    const cur = getCamera && getCamera();
    if (!cam || !cur) return;
    cam.updateWorldMatrix(true, false);
    const lens = (cam.userData.__securitycam || {}).lens || new THREE.Vector3(0, 2.5, -0.7);
    cur.position.copy(lens).applyMatrix4(cam.matrixWorld);
    cur.quaternion.setFromRotationMatrix(cam.matrixWorld);
    cur.updateMatrixWorld();
  }

  // ←/→ 或 A/D 切路：主循环轮询 Input 边沿。
  // 不用 keydown 监听：Input 在 document 上监听，可能被其它 UI 的 stopPropagation 吞掉；
  // 轮询 isDown 并检测「上一帧未按下、这一帧按下」最可靠，且天然不会连发。
  function pollMonitorKeys() {
    if (!monitorOpen) return;
    const input = getInput && getInput();
    if (!input || !input.isDown) return;
    const right = input.isDown('ArrowRight') || input.isDown('KeyD');
    const left = input.isDown('ArrowLeft') || input.isDown('KeyA');
    if (right && !monitorPrevRight) cycleMonitor(1);
    else if (left && !monitorPrevLeft) cycleMonitor(-1);
    monitorPrevRight = right; monitorPrevLeft = left;
  }

  // F 交互：优先级 监控面板关闭 > 被冲水时退出 > 藏桶中退出 > 抱桌放下
  //         > 售货机 > 弹跳垫(无操作) > 消火栓 > 垃圾桶 > 课桌 > 终端
  function interact(ctx) {
    if (!isEnabled()) return false;
    if (monitorOpen) { closeMonitor(); return true; }
    if (activeHydrant) { stopSpray(); onToast('水龙头已关闭'); return true; }
    if (hiddenBin) { exitBin(); return true; }
    if (carriedDesk) { dropDesk(); return true; }
    const v = nearestVending();
    if (v) return buyFromVending(v);
    const m = nearestMonitor();
    if (m) { openMonitor(ctx); return true; }
    const h = nearestHydrant();
    if (h) { startSpray(h); return true; }
    const b = nearestBin();
    if (b) { enterBin(b); return true; }
    const d = nearestDesk();
    if (d) { carryDesk(d); return true; }
    return false;
  }

  function update(dt) {
    hintText = '';
    if (!isEnabled()) {
      if (activeHydrant) stopSpray(); if (hiddenBin) exitBin(); if (carriedDesk) dropDesk();
      if (monitorOpen) closeMonitor();
      return;
    }

    // 弹跳垫：脚底落在踏板范围内且在下落 → 按落速弹起（复用 PROP_TRAMP_* 常量）
    const p = getPlayer();
    const phys = getPhysics();
    if (p && phys && Number.isFinite(p.x) && Number.isFinite(p.z)) {
      const feet = (p.y || 0) - Config.PLAYER_HEIGHT;
      const vy = phys.velocity ? phys.velocity.y : 0;
      if (vy < -0.4) for (const pad of getTrampolines()) {
        const d = pad.userData.__trampoline || {};
        const pw = wx(pad); const top = (d.top || 0.41) + pw.y;
        const r = (d.radius || 1) * (pad.scale.x || 1);
        if (Math.abs(p.x - pw.x) > r + 0.3) continue;
        if (Math.abs(p.z - pw.z) > r + 0.3) continue;
        if (feet > top + 0.55 || feet < top - 0.9) continue;
        const boost = Math.min(Config.PROP_TRAMP_MAX,
          Math.max(Config.PROP_TRAMP_MIN, Math.abs(vy) * Config.PROP_TRAMP_BOOST));
        phys.velocityHold = { x: null, y: boost, z: null, t: 0.14 };
        hintText = '弹跳垫 · 起跳';
        break;
      }
    }

    // 课桌跟随玩家：抱起时放到身前 1.1m（保留玩家移动/物理，桌子是视觉）
    if (carriedDesk && p && Number.isFinite(p.x)) {
      const cam = getCamera();
      let dx = 0, dz = -1;
      if (cam) { const dir = cam.getWorldDirection(new THREE.Vector3()); dx = dir.x; dz = dir.z; }
      const len = Math.hypot(dx, dz) || 1;
      setWorldPos(carriedDesk, p.x + (dx / len) * 1.1, (p.y || 0) - Config.PLAYER_HEIGHT, p.z + (dz / len) * 1.1);
      if (carriedDesk.userData.__desk) carriedDesk.userData.__desk.carried = true;
      hintText = '抱着课桌 · 左键砸人 / F 放下';
    }

    // 别人抱起的课桌：跟随那个玩家
    for (const g of getDesks()) {
      const ownerId = g._remoteOwner;
      if (!ownerId || g === carriedDesk) continue;
      const rp = getPlayerById(ownerId);
      if (rp && Number.isFinite(rp.x) && Number.isFinite(rp.z)) {
        setWorldPos(g, rp.x - 1.1, (rp.y || 0) - Config.PLAYER_HEIGHT, rp.z);
      }
    }

    updateCameras(performance.now() / 1000);
    if (monitorOpen) pollMonitorKeys();

    if (activeHydrant) {
      const m = activeHydrant.mesh;
      activeHydrant.t += dt;
      // 本机握管：视角一动，水柱起点/方向跟着动（管子另一端连消火栓）
      const hoseCam = getCamera && getCamera();
      if (activeHydrant.hose && hoseCam && getPlayer()) {
        const cam = hoseCam;
        const dir = cam.getWorldDirection(new THREE.Vector3()).normalize();
        const origin = cam.position.clone().addScaledVector(dir, 0.55).add(new THREE.Vector3(0, -0.35, 0));
        activeHydrant.mesh.origin.copy(origin);
        activeHydrant.mesh.dir.copy(dir);
        // 联机同步：方向按节流发给同房其他人（90ms ≈ 11Hz），远端只更新水柱姿态不重建。
        // 旧版只在开阀瞬间发一次 → 别人看到的水柱永远停在开阀方向，等于没同步。
        const now = performance.now();
        if (now - spraySyncAt >= 90) {
          spraySyncAt = now;
          sendToy('hydrant', sprayInfo(activeHydrant.group, origin, dir));
        }
        const cyl = m.cyl;
        cyl.position.copy(origin).addScaledVector(dir, SPRAY_LEN / 2);
        cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        updateHose(activeHydrant.hose, activeHydrant.outlet, origin);
      }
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
        // 本机握管：水从自己手边出，自己不会被自己冲；只冲水柱里的学生
        if (activeHydrant.hose) {
          for (const npc of getNpcs()) {
            if (npc.id && sprayHits.has(npc.id)) continue;
            const rx = npc.x - m.origin.x, ry = (npc.y || 1) - m.origin.y, rz = npc.z - m.origin.z;
            const along = rx * m.dir.x + ry * m.dir.y + rz * m.dir.z;
            if (along < 0 || along > SPRAY_LEN) continue;
            const cx = m.origin.x + m.dir.x * along, cy = m.origin.y + m.dir.y * along, cz = m.origin.z + m.dir.z * along;
            if (Math.hypot(npc.x - cx, (npc.y || 1) - cy, npc.z - cz) > SPRAY_RADIUS + 0.5) continue;
            if (npc.id) sprayHits.add(npc.id);
            sendHurtNpc(npc, 20);
          }
          hintText = '水枪瞄准中 · 喷中学生冲走并涨违纪（F 关闭）';
        } else {
          // 远端水流（别人握管）：自己站进水柱才被冲
          const rx = p.x - m.origin.x, ry = (p.y || 0) - m.origin.y, rz = p.z - m.origin.z;
          const along = rx * m.dir.x + ry * m.dir.y + rz * m.dir.z;
          if (along > -0.5 && along < SPRAY_LEN) {
            const cx = m.origin.x + m.dir.x * along, cy = m.origin.y + m.dir.y * along, cz = m.origin.z + m.dir.z * along;
            if (Math.hypot(p.x - cx, (p.y || 0) - cy, p.z - cz) < SPRAY_RADIUS + 0.6) {
              phys.velocityHold = { x: m.dir.x * FLOW_SPEED, y: null, z: m.dir.z * FLOW_SPEED, t: 0.12 };
              hintText = '水流冲击中 · F 关闭水龙头';
            }
          }
        }
      }
    }

    if (hiddenBin) {
      const p = getPlayer();
      if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
        // 桶体跟随玩家（保留原点在脚底），相机降低由 Game 的 _cameraOffset 处理
        setWorldPos(hiddenBin, p.x, (p.y || 0) - Config.PLAYER_HEIGHT, p.z);
      }
      hintText = '藏在垃圾桶里 · F 出来';
    }

    // 别人藏进去的桶：跟随那个玩家。玩家断线/不存在时桶留在原地（服务端会发 on=0）。
    for (const g of getTrashBins()) {
      const ownerId = g._remoteOwner;
      if (!ownerId || g === hiddenBin) continue;
      const rp = getPlayerById(ownerId);
      if (rp && Number.isFinite(rp.x) && Number.isFinite(rp.z)) setWorldPos(g, rp.x, (rp.y || 0) - Config.PLAYER_HEIGHT, rp.z);
    }

    // 相机眼高修正：藏桶时压低视线（放在 update 末尾，确保晚于 LocalPlayer.update）
    if (hiddenBin && getCamera && getCamera()) {
      const cam = getCamera();
      cam.position.y = Math.min(cam.position.y, eyeHeight(cam.position.y));
    }

    if (!hintText) {
      if (nearestVending()) hintText = 'F 自动售货机（30 学币 · 回血 40）';
      else if (nearestMonitor()) hintText = 'F 查看监控画面';
      else if (nearestHydrant()) hintText = 'F 拉出水管喷水';
      else if (nearestBin()) hintText = 'F 藏进垃圾桶';
      else if (nearestDesk()) hintText = 'F 抱起课桌';
      else if (nearestTrampoline()) hintText = '踩上弹跳垫可弹飞';
    }
  }

  // 收到服务端转发的玩具状态（含自己发的回包）。on=1 激活、on=0 关闭。
  // 远端激活只做视觉（水流/盖子），不抢本机 F 交互状态：
  // 别人藏进的桶我们把它标记占用，避免本机也钻进去。
  function applyRemote(msg) {
    if (!msg || (msg.ev !== 'hydrant' && msg.ev !== 'bin' && msg.ev !== 'desk')) return;
    if (msg.ev === 'desk') {
      const list = getDesks();
      const group = list.find((g) => toyId(g) === msg.id) || list.find((g) =>
        Math.hypot(wx(g).x - msg.x, wx(g).z - msg.z) < 1.5);
      if (!group) return;
      const d = group.userData.__desk || {};
      if (msg.on) {
        if (carriedDesk === group) return;
        d.carried = true;
        if (msg.owner && selfOwner() !== msg.owner) group._remoteOwner = msg.owner;
      } else {
        d.carried = false;
        group._remoteOwner = null;
        if (Number.isFinite(msg.x) && Number.isFinite(msg.z)) setWorldPos(group, msg.x, msg.y || 0, msg.z);
      }
      return;
    }
    const list = msg.ev === 'hydrant' ? getHydrants() : getTrashBins();
    const group = list.find((g) => toyId(g) === msg.id) || list.find((g) =>
      Math.hypot(wx(g).x - msg.x, wx(g).z - msg.z) < 1.5);
    if (!group) return;
    if (msg.ev === 'hydrant') {
      // 忽略自己的回包（服务端广播含发送者）：本机每帧已按当前视角更新水柱，
      // 拿 90ms 前的旧方向回写会让水柱抖动。
      if (msg.owner && selfOwner() === msg.owner) return;
      if (msg.on) {
        const origin = new THREE.Vector3(msg.x, msg.y, msg.z);
        const dir = new THREE.Vector3(msg.dx || 0, msg.dy || 0, msg.dz || -1).normalize();
        if (activeHydrant && activeHydrant.group === group) {
          // 自己已开：远端持续发来的方向更新 → 只改水柱姿态，绝不重建（重建会闪、且每 90ms 一次太重）
          activeHydrant.mesh.origin.copy(origin);
          activeHydrant.mesh.dir.copy(dir);
          const cyl = activeHydrant.mesh.cyl;
          cyl.position.copy(origin).addScaledVector(dir, SPRAY_LEN / 2);
          cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
          return;
        }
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
  function startSprayWith(group, origin, dir, remote, outlet) {
    stopSpray(remote);
    activeHydrant = {
      group, mesh: makeSpray(origin, dir), t: 0,
      hose: (outlet && getPlayer && !remote) ? makeHose() : null,
      outlet: outlet ? outlet.clone() : origin.clone(),
    };
    if (activeHydrant.hose) updateHose(activeHydrant.hose, outlet, origin);
    sprayHits.clear();
    const data = group.userData.__hydrant || {};
    data.active = true;
    if (!remote) sendToy('hydrant', sprayInfo(group, origin, dir));
    if (!remote) onToast('水管已拉出 · 朝视角喷水（F 关闭）');
  }

  // 相机高度修正：藏桶时视线降到桶内（眼高 0.75m），否则看不到"藏进去"的效果
  // 藏桶时把相机压到桶口下（桶高 1.2m，眼 0.85m）：由 update() 每帧在 LocalPlayer 之后覆盖。
  // 只改渲染相机 y，不动 localState.y（物理/网络上报照常），所以联机位置不受影响。
  function eyeHeight(defaultHeight) {
    return hiddenBin ? Math.min(defaultHeight, 0.85) : defaultHeight;
  }

  function clear() {
    stopSpray(true); exitBin(true); dropDesk(true); closeMonitor();
    camSeen.clear();
  }
  function isActive() { return !!(activeHydrant || hiddenBin || carriedDesk || monitorOpen); }
  function getHint() { return hintText; }
  return { update, interact, smash, clear, isActive, getHint, eyeHeight, applyRemote,
    openMonitor, closeMonitor, cycleMonitor, applyMonitorCamera, isMonitorOpen: () => monitorOpen,
    monitorInfo: () => ({ idx: monitorCamIdx, total: getCameras().length, open: monitorOpen }) };
}
