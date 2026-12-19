// 钓鱼玩法运行时（春节版本）。只做钓鱼一个玩法，做透。
//
// 一局流程：走到池边 → F 抛竿（玩家锁定在池边，Input gate）→ 浮标落水涟漪 →
//   1.5~4s 随机咬钩 → 浮标下沉 + 水花 + 进度条收缩（0.85s，稀有鱼更短）→ F 拉竿 →
//   鱼弧线飞出 + 学币入账 → 继续 / F 收竿。
//
// 同步：占用由服务端仲裁（t:'toy' ev:'fish'），先到先得；咬钩/鱼种各端本地随机，不传。
// 视觉：鱼线（Line）、浮标（红白球）、涟漪（Ring）、水花（Points）、鱼飞出（椭球+尾）。
import * as THREE from 'three';
import { Config } from '../config.js';

const REACH = 2.6;          // 抛竿距离（米，池边到玩家）
const BITE_MIN = 1500;      // 咬钩最短等待
const BITE_MAX = 4000;      // 咬钩最长等待
const WATER_Y = 0.42;       // 水面局部高度（与 Blender 模型一致）
const WATER_R = 1.55;       // 水面半径

// 鱼种表：until = 累计概率上界、学币、拉竿窗口（ms）。越贵越难拉。
const FISH = [
  { until: 0.60, name: '小鱼', coins: 10, win: 850 },
  { until: 0.90, name: '鲤鱼', coins: 30, win: 750 },
  { until: 0.98, name: '金鱼', coins: 80, win: 600 },
  { until: 1.00, name: '锦鲤', coins: 300, win: 450 },
];

function pickFish() {
  const r = Math.random();
  for (const f of FISH) if (r < f.until) return f;
  return FISH[0];
}

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

export function createFamilyFun(opts = {}) {
  const { scene, getPlayer = () => null, getCamera = () => null,
    onToast = () => {}, isEnabled = () => true, sendToy = () => {},
    selfId = () => '', addCoins = () => 0, getProfile = () => null,
    onProgress = () => {},     // (ratio 0~1 | null) 拉竿进度条
    onLockInput = () => {},    // (locked:bool) 锁玩家移动
    getFishPonds = () => [],   // 返回钓鱼池 holder 数组（userData.__fishpond）
    dex = null,                // { add(name) } 图鉴
  } = opts;

  const state = new Map();   // toyId -> { owner, ... }
  let active = null;         // { holder }
  let hint = '';
  let locked = false;

  // ---- 可视化节点（全局复用一套）----
  const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
  const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xf0f0e0, transparent: true, opacity: 0.8 }));
  line.visible = false; line.frustumCulled = false; scene.add(line);
  const bob = new THREE.Group();
  const bobTop = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), new THREE.MeshStandardMaterial({ color: 0xe03a2a, roughness: 0.5 }));
  bobTop.position.y = 0.03;
  const bobBot = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), new THREE.MeshStandardMaterial({ color: 0xf4f4f0, roughness: 0.5 }));
  bobBot.position.y = -0.03;
  bob.add(bobTop, bobBot); bob.visible = false; scene.add(bob);
  // 涟漪：最多 6 个环复用
  const ripples = [];
  for (let i = 0; i < 6; i++) {
    const r = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 32),
      new THREE.MeshBasicMaterial({ color: 0xcfe9f3, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
    r.rotation.x = -Math.PI / 2; r.visible = false; r.userData.t = 0; r.userData.big = false; scene.add(r); ripples.push(r);
  }
  let rippleIdx = 0;
  // 水花：Points 一次 40 粒
  const splashN = 40;
  const splashPos = new Float32Array(splashN * 3);
  const splashVel = new Float32Array(splashN * 3);
  const splashGeo = new THREE.BufferGeometry();
  splashGeo.setAttribute('position', new THREE.BufferAttribute(splashPos, 3));
  const splash = new THREE.Points(splashGeo, new THREE.PointsMaterial({ color: 0xdff1fa, size: 0.06, transparent: true, opacity: 0, depthWrite: false }));
  splash.visible = false; splash.frustumCulled = false; scene.add(splash);
  let splashT = 0;
  // 飞出的鱼
  const fish = new THREE.Group();
  const fishBody = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), new THREE.MeshStandardMaterial({ color: 0xe86a2a, roughness: 0.4 }));
  fishBody.scale.set(1, 1.8, 0.6);
  const fishTail = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.16, 8), fishBody.material);
  fishTail.position.y = -0.28; fishTail.rotation.x = Math.PI;
  fish.add(fishBody, fishTail); fish.visible = false; scene.add(fish);
  let fishT = 0; const fishFrom = new THREE.Vector3(), fishTo = new THREE.Vector3();

  function ponds() { return getFishPonds(); }
  function toyId(h) { return h.userData.__toyId; }

  function nearestPond() {
    const p = getPlayer();
    if (!p || !Number.isFinite(p.x)) return null;
    let best = null, bd = REACH;
    for (const h of ponds()) {
      h.getWorldPosition(_v);
      const d = Math.hypot(p.x - _v.x, p.z - _v.z) - WATER_R;
      if (d < bd) { bd = d; best = h; }
    }
    return best;
  }

  function stOf(h, init) {
    const k = toyId(h);
    let s = state.get(k);
    if (!s) { s = init; state.set(k, s); }
    return s;
  }

  function waterWorld(h, lx, lz, out) {
    out.set(lx, WATER_Y, lz);
    return h.localToWorld(out);
  }

  function spawnRipple(h, lx, lz, big) {
    const r = ripples[rippleIdx++ % ripples.length];
    waterWorld(h, lx, lz, r.position);
    r.position.y += 0.005;
    r.scale.setScalar(big ? 0.3 : 0.15);
    r.material.opacity = 0.7;
    r.userData.t = 0; r.userData.big = big;
    r.visible = true;
  }

  function spawnSplash(h, lx, lz) {
    for (let i = 0; i < splashN; i++) {
      const a = Math.random() * Math.PI * 2, sp = 0.6 + Math.random() * 1.2;
      waterWorld(h, lx, lz, _v2);
      splashPos[i * 3] = _v2.x; splashPos[i * 3 + 1] = _v2.y; splashPos[i * 3 + 2] = _v2.z;
      splashVel[i * 3] = Math.cos(a) * sp * 0.4; splashVel[i * 3 + 1] = 1.2 + Math.random() * 1.4; splashVel[i * 3 + 2] = Math.sin(a) * sp * 0.4;
    }
    splashGeo.attributes.position.needsUpdate = true;
    splash.material.opacity = 1; splash.visible = true; splashT = 0;
  }

  // ---- 入口 ----
  function interact() {
    if (!isEnabled()) return false;
    if (active) {
      const s = stOf(active.holder, {});
      if (s.biting) pullRod();
      else stopFishing('收竿');
      return true;
    }
    const h = nearestPond();
    if (!h) return false;
    const s = stOf(h, { owner: '' });
    if (s.owner && s.owner !== selfId()) { onToast('有人在钓，等一下'); return true; }
    startFishing(h);
    return true;
  }

  function startFishing(h) {
    const s = stOf(h, { owner: '' });
    s.owner = selfId();
    s.biteAt = 0; s.biting = false; s.biteWin = 0; s.fish = null;
    // 浮标落点：池心稍偏（避开荷叶）
    s.lx = (Math.random() - 0.5) * 0.8; s.lz = (Math.random() - 0.5) * 0.8;
    active = { holder: h };
    sendToy('fish', { id: toyId(h), on: 1, owner: selfId() });
    locked = true; onLockInput(true);
    line.visible = true; bob.visible = true;
    spawnRipple(h, s.lx, s.lz, false);
    onToast('抛竿！浮标下沉时按 F 拉竿');
  }

  function stopFishing(msg) {
    if (!active) return;
    const h = active.holder;
    const s = stOf(h, {});
    s.owner = ''; s.biting = false; s.biteAt = 0;
    sendToy('fish', { id: toyId(h), on: 0, owner: selfId() });
    active = null;
    locked = false; onLockInput(false); onProgress(null);
    line.visible = false; bob.visible = false;
    if (msg) onToast(msg);
  }

  function pullRod() {
    if (!active) return;
    const h = active.holder;
    const s = stOf(h, {});
    const now = performance.now();
    if (!s.biting || now > s.biteWin) { onToast('太晚了，鱼跑了'); s.biting = false; s.biteAt = now + BITE_MIN; return; }
    const f = s.fish;
    addCoins(getProfile(), f.coins);
    if (dex) dex.add(f.name);
    onToast('钓到 ' + f.name + ' · 学币 +' + f.coins);
    s.biting = false; s.biteAt = now + BITE_MIN + Math.random() * (BITE_MAX - BITE_MIN);
    spawnSplash(h, s.lx, s.lz);
    spawnRipple(h, s.lx, s.lz, true);
    waterWorld(h, s.lx, s.lz, fishFrom);
    const cam = getCamera();
    if (cam) { cam.getWorldDirection(_v2); fishTo.copy(cam.position).addScaledVector(_v2, 1.2); fishTo.y -= 0.2; }
    else fishTo.copy(fishFrom).add(_v.set(0, 1, 0));
    fish.position.copy(fishFrom); fish.visible = true; fishT = 0;
    onProgress(null);
  }

  // ---- 远端回包 ----
  function applyRemote(ev, info) {
    if (ev !== 'fish') return false;
    const h = ponds().find((o) => toyId(o) === info.id);
    if (!h) return false;
    const s = stOf(h, { owner: '' });
    if (info.denied) {
      if (active && active.holder === h) stopFishing('手慢了，被别人占了');
      return true;
    }
    s.owner = info.on ? info.owner : '';
    if (!info.on && active && active.holder === h) stopFishing('');
    return true;
  }

  // ---- 每帧 ----
  function update(dt, now) {
    hint = '';
    if (!isEnabled()) { if (active) stopFishing(''); return; }

    for (const r of ripples) {
      if (!r.visible) continue;
      r.userData.t += dt;
      const k = r.userData.t / (r.userData.big ? 1.4 : 0.9);
      if (k >= 1) { r.visible = false; continue; }
      r.scale.setScalar((r.userData.big ? 0.3 : 0.15) + k * (r.userData.big ? 0.8 : 0.4));
      r.material.opacity = 0.7 * (1 - k);
    }
    if (splash.visible) {
      splashT += dt;
      if (splashT > 1.0) { splash.visible = false; }
      else {
        for (let i = 0; i < splashN; i++) {
          splashVel[i * 3 + 1] -= 6 * dt;
          splashPos[i * 3] += splashVel[i * 3] * dt;
          splashPos[i * 3 + 1] += splashVel[i * 3 + 1] * dt;
          splashPos[i * 3 + 2] += splashVel[i * 3 + 2] * dt;
        }
        splashGeo.attributes.position.needsUpdate = true;
        splash.material.opacity = 1 - splashT;
      }
    }
    if (fish.visible) {
      fishT += dt;
      const k = Math.min(1, fishT / 0.7);
      fish.position.lerpVectors(fishFrom, fishTo, k);
      fish.position.y += Math.sin(k * Math.PI) * 0.8;
      fish.rotation.z += dt * 8; fish.rotation.x += dt * 5;
      if (k >= 1) fish.visible = false;
    }

    if (active) {
      const h = active.holder;
      const s = stOf(h, {});
      const p = getPlayer();
      const cam = getCamera();
      waterWorld(h, s.lx, s.lz, _v);
      bob.position.copy(_v);
      bob.position.y += s.biting ? -0.15 : Math.sin(now * 0.003) * 0.02;
      if (cam) {
        const pts = lineGeo.attributes.position.array;
        cam.getWorldDirection(_v2);
        _v2.multiplyScalar(0.6).add(cam.position); _v2.y -= 0.35;
        pts[0] = _v2.x; pts[1] = _v2.y; pts[2] = _v2.z;
        pts[3] = bob.position.x; pts[4] = bob.position.y; pts[5] = bob.position.z;
        lineGeo.attributes.position.needsUpdate = true;
      }
      if (!s.biteAt) s.biteAt = now + BITE_MIN + Math.random() * (BITE_MAX - BITE_MIN);
      if (!s.biting && now >= s.biteAt) {
        s.biting = true;
        s.fish = pickFish();
        s.biteWin = now + s.fish.win;
        spawnRipple(h, s.lx, s.lz, true);
        spawnSplash(h, s.lx, s.lz);
      }
      if (s.biting) {
        const left = s.biteWin - now;
        onProgress(Math.max(0, left / s.fish.win));
        hint = '拉竿！按 F';
        if (now > s.biteWin) { s.biting = false; s.biteAt = now + BITE_MIN; onProgress(null); onToast('鱼跑了…'); }
      } else {
        onProgress(null);
        hint = '等鱼上钩… · F 收竿';
      }
      if (p && Number.isFinite(p.x)) {
        h.getWorldPosition(_v2);
        if (Math.hypot(p.x - _v2.x, p.z - _v2.z) > REACH + WATER_R + 1.5) stopFishing('');
      }
    } else {
      const h = nearestPond();
      if (h) {
        const s = stOf(h, { owner: '' });
        hint = (s.owner && s.owner !== selfId()) ? '有人在钓' : '抛竿';
      }
    }
  }

  function getHint() { return hint ? 'F ' + hint : ''; }
  function isActive() { return !!active; }
  function isLocked() { return locked; }
  function activeKind() { return active ? 'fish' : ''; }
  function clear() { state.clear(); if (active) stopFishing(''); }

  return { update, interact, applyRemote, getHint, isActive, isLocked, activeKind, clear };
}
