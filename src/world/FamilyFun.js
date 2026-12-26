// 钓鱼玩法运行时（春节版本 2.0）。
//
// 一局流程：
//   走到池边 → F 抛竿（锁移动）→ 浮标落水涟漪 → 等咬钩（1.5~4s，等级/鱼竿缩短）→
//   浮标下沉 + 水花 + 屏幕提示「拉竿！」→ F 拉竿 → **搏鱼**：
//     屏幕右侧竖向张力条。条上有个「鱼图标」上下游动（按鱼难度快慢 + 随机挣扎突变）。
//     玩家**按住 F 或鼠标左键**：张力上升；松开：下降。
//     张力落在鱼图标附近（有效区）→ 进度条涨；否则进度掉。
//     进度满 → 钓到（学币 + 经验 + 图鉴）；进度空 → 跑鱼。
//   → 自动回到「等咬钩」继续钓；非咬钩/非搏鱼时按 F → 收竿。
//
// 同步：占用由服务端仲裁（t:'toy' ev:'fish'），先到先得。搏鱼各端本地，不传。
// 成长/装备数据在 Fishing.js；UI（张力条/进度条/提示）由 Game 注入的 ui 对象画。
import * as THREE from 'three';
import { fightParams, pickFish, consumeBait } from './Fishing.js';

const REACH = 2.6;          // 抛竿距离（米，池边到玩家）
const BITE_MIN = 1500;      // 咬钩最短等待
const BITE_MAX = 4000;      // 咬钩最长等待
const BITE_WINDOW = 1300;   // 咬钩后可拉竿的窗口
const WATER_Y = 0.42;       // 水面局部高度（与 Blender 模型一致）
const WATER_R = 1.55;       // 水面半径
// 连点模式：每点一下张力 +TAP_GAIN，自然衰减 TAP_DECAY/s；张力 ≥ TAP_KEEP 视为「收线中」进度涨，否则掉。
// 鱼按难度周期性挣扎：挣扎瞬间张力 -JERK_CUT 并抖动画面提示。手机端点大按钮 = 同一次点击。
const TAP_GAIN = 0.22;      // 每点一下张力涨多少
const TAP_DECAY = 0.42;     // 张力自然衰减（条/s）
const TAP_KEEP = 0.45;      // 张力高于此值进度才涨
const TAP_WIN = 0.42;       // 收线中进度涨速（条/s，×线轮）
const TAP_LOSE = 0.30;      // 未收线进度掉速（条/s，×鱼难度）
const JERK_CUT = 0.30;      // 鱼挣扎一次砍掉的张力

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

export function createFamilyFun(opts = {}) {
  const { scene, getPlayer = () => null, getCamera = () => null,
    onToast = () => {}, isEnabled = () => true, sendToy = () => {},
    selfId = () => '', addCoins = () => 0, getProfile = () => null,
    onProgress = () => {},     // (ratio 0~1 | null) 「拉竿！」窗口提示
    onLockInput = () => {},    // (locked:bool) 锁玩家移动
    getFishPonds = () => [],   // 返回钓鱼池 holder 数组
    ui = null,                 // { fight(opts), update(f), hide() } 搏鱼 UI
    fish = null,               // Fishing 模块注入：{ loadState, saveState, addXp, dexAdd }
  } = opts;

  const state = new Map();   // toyId -> { owner, ... }
  let active = null;         // { holder } 钓鱼中的池
  let hint = '';
  let locked = false;
  let phase = 'idle';        // idle | wait | bite | fight
  let tension = 0;           // 0~1 张力（连点涨、自然衰减）
  let jerkAt = 0;            // 下次挣扎时间（performance.now）
  let jerkFlash = 0;         // 挣扎闪烁计时（秒）
  let prog = 0.5;            // 0~1 进度（0 跑鱼，1 钓到）
  let curFish = null;        // 当前搏的鱼
  let fp = null;             // fightParams 缓存
  let biteAt = 0;
  let biteWin = 0;
  let _stCache = null;       // 成长状态缓存（按账号）
  let _stAcc = null;         // _stCache 对应的账号键；换账号即重载（否则 A 的等级/鱼饵串到 B）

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
  const ripples = [];
  for (let i = 0; i < 6; i++) {
    const r = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 32),
      new THREE.MeshBasicMaterial({ color: 0xcfe9f3, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
    r.rotation.x = -Math.PI / 2; r.visible = false; r.userData.t = 0; r.userData.big = false; scene.add(r); ripples.push(r);
  }
  let rippleIdx = 0;
  const splashN = 40;
  const splashPos = new Float32Array(splashN * 3);
  const splashVel = new Float32Array(splashN * 3);
  const splashGeo = new THREE.BufferGeometry();
  splashGeo.setAttribute('position', new THREE.BufferAttribute(splashPos, 3));
  const splash = new THREE.Points(splashGeo, new THREE.PointsMaterial({ color: 0xdff1fa, size: 0.06, transparent: true, opacity: 0, depthWrite: false }));
  splash.visible = false; splash.frustumCulled = false; scene.add(splash);
  let splashT = 0;
  const fly = new THREE.Group();
  const flyBody = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), new THREE.MeshStandardMaterial({ color: 0xe86a2a, roughness: 0.4 }));
  flyBody.scale.set(1, 1.8, 0.6);
  const flyTail = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.16, 8), flyBody.material);
  flyTail.position.y = -0.28; flyTail.rotation.x = Math.PI;
  fly.add(flyBody, flyTail); fly.visible = false; scene.add(fly);
  let flyT = 0; const flyFrom = new THREE.Vector3(), flyTo = new THREE.Vector3();

  function ponds() { return getFishPonds(); }
  function toyId(h) { return h.userData.__toyId; }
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
  function account() {
    const p = getProfile();
    return p ? (p.username || p.nickname || 'guest') : 'guest';
  }
  // 成长状态：唯一一份对象，Game 的钓鱼 HUD / 渔具店通过 getFishState() 读的就是它。
  // ⚠ 别让 Game 自己再 loadState 一份：两边各持一个 JSON 对象时，钓到鱼加的 xp 和商店读的旧对象
  //   对不上（表现为「经验不加到商店里」），商店买的鱼竿/鱼饵本局也不生效。
  function fishState() {
    const acc = account();
    if (!_stCache || _stAcc !== acc) {
      _stAcc = acc;
      _stCache = fish ? fish.loadState(acc) : null;
    }
    return _stCache || { level: 1, xp: 0, rod: 0, reel: 0, baitLeft: 0, baitMul: 1, total: 0, dex: {} };
  }
  // 连点：每次「按下」调一次（Game 的 keydown / mousedown 转发）。返回是否处于搏鱼中。
  function tap() { if (phase === 'fight') { tension = Math.min(1, tension + TAP_GAIN); return true; } return false; }
  function waitMs() {
    const f = fightParams(fishState(), null);
    return (BITE_MIN + Math.random() * (BITE_MAX - BITE_MIN)) * f.biteMul;
  }
  function scheduleBite() {
    const s = stOf(active.holder, {});
    s.biteAt = performance.now() + waitMs();
    s.biting = false;
  }

  // ---- 入口（F 按下）----
  function interact() {
    if (!isEnabled()) return false;
    if (active) {
      if (phase === 'bite') startFight();
      else if (phase === 'wait') stopFishing('收竿');
      return true;   // fight 阶段的点击走 tap()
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
    s.lx = (Math.random() - 0.5) * 0.8; s.lz = (Math.random() - 0.5) * 0.8;
    active = { holder: h };
    phase = 'wait';
    sendToy('fish', { id: toyId(h), on: 1, owner: selfId() });
    locked = true; onLockInput(true);
    line.visible = true; bob.visible = true;
    spawnRipple(h, s.lx, s.lz, false);
    scheduleBite();
    onToast('抛竿！浮标下沉时按 F 拉竿');
  }

  function stopFishing(msg) {
    if (!active) return;
    const h = active.holder;
    const s = stOf(h, {});
    s.owner = ''; s.biting = false; s.biteAt = 0;
    sendToy('fish', { id: toyId(h), on: 0, owner: selfId() });
    active = null; phase = 'idle';
    locked = false; onLockInput(false); onProgress(null);
    if (ui) ui.hide();
    line.visible = false; bob.visible = false;
    if (msg) onToast(msg);
  }

  // 咬钩 → 搏鱼
  function startFight() {
    if (!active) return;
    const st = fishState();
    curFish = pickFish(st);
    consumeBait(st);
    if (fish) fish.saveState(account(), st);
    fp = fightParams(st, curFish);
    const s = stOf(active.holder, {});
    s.biting = false;
    phase = 'fight';
    tension = 0; jerkAt = performance.now() + 900 + Math.random() * 700; jerkFlash = 0; prog = 0.35;
    onProgress(null);
    spawnSplash(active.holder, s.lx, s.lz);
    spawnRipple(active.holder, s.lx, s.lz, true);
    if (ui) ui.fight({ fish: curFish, zoneW: fp.zoneW });
    onToast('连点 F / 鼠标左键收线，鱼挣扎时张力会掉');
  }

  function endFight(win) {
    const h = active ? active.holder : null;
    const st = fishState();
    if (ui) ui.hide();
    if (win) {
      const s = stOf(h, {});
      addCoins(getProfile(), curFish.coins);
      const lv = fish ? fish.addXp(st, curFish.xp) : { leveled: false };
      if (fish) fish.dexAdd(st, curFish.name);
      st.total = (st.total || 0) + 1;
      if (fish) fish.saveState(account(), st);
      onToast('钓到 ' + curFish.name + ' · 学币 +' + curFish.coins + ' · 经验 +' + curFish.xp + (lv.leveled ? ' · 升级 Lv.' + lv.to : ''));
      spawnSplash(h, s.lx, s.lz);
      spawnRipple(h, s.lx, s.lz, true);
      waterWorld(h, s.lx, s.lz, flyFrom);
      const cam = getCamera();
      if (cam) { cam.getWorldDirection(_v2); flyTo.copy(cam.position).addScaledVector(_v2, 1.2); flyTo.y -= 0.2; }
      else flyTo.copy(flyFrom).add(_v.set(0, 1, 0));
      fly.position.copy(flyFrom); fly.visible = true; flyT = 0;
    } else {
      onToast(curFish.name + '挣脱了…');
    }
    curFish = null; fp = null;
    phase = 'wait';
    scheduleBite();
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

    // 涟漪
    for (const r of ripples) {
      if (!r.visible) continue;
      r.userData.t += dt;
      const k = r.userData.t / (r.userData.big ? 1.4 : 0.9);
      if (k >= 1) { r.visible = false; continue; }
      r.scale.setScalar((r.userData.big ? 0.3 : 0.15) + k * (r.userData.big ? 0.8 : 0.4));
      r.material.opacity = 0.7 * (1 - k);
    }
    // 水花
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
    // 鱼飞出
    if (fly.visible) {
      flyT += dt;
      const k = Math.min(1, flyT / 0.7);
      fly.position.lerpVectors(flyFrom, flyTo, k);
      fly.position.y += Math.sin(k * Math.PI) * 0.8;
      fly.rotation.z += dt * 8; fly.rotation.x += dt * 5;
      if (k >= 1) fly.visible = false;
    }

    if (active) {
      const h = active.holder;
      const s = stOf(h, {});
      const p = getPlayer();
      const cam = getCamera();
      const biting = phase === 'bite';

      // 浮标 / 鱼线
      waterWorld(h, s.lx, s.lz, _v);
      bob.position.copy(_v);
      bob.position.y += biting ? -0.15 : Math.sin(now * 0.003) * 0.02;
      if (cam) {
        const pts = lineGeo.attributes.position.array;
        cam.getWorldDirection(_v2);
        _v2.multiplyScalar(0.6).add(cam.position); _v2.y -= 0.35;
        pts[0] = _v2.x; pts[1] = _v2.y; pts[2] = _v2.z;
        pts[3] = bob.position.x; pts[4] = bob.position.y; pts[5] = bob.position.z;
        lineGeo.attributes.position.needsUpdate = true;
      }

      // 状态机
      if (phase === 'wait' && now >= s.biteAt) {
        phase = 'bite';
        biteWin = now + BITE_WINDOW;
        spawnRipple(h, s.lx, s.lz, true);
        spawnSplash(h, s.lx, s.lz);
        onProgress(1);
      }
      if (phase === 'bite') {
        const left = biteWin - now;
        onProgress(Math.max(0, left / BITE_WINDOW));
        hint = '拉竿！';
        if (now > biteWin) { phase = 'wait'; onProgress(null); onToast('鱼跑了…'); scheduleBite(); }
      } else if (phase === 'fight') {
        stepFight(dt);
      } else {
        onProgress(null);
        hint = '等鱼上钩 · F 收竿';
      }

      // 离池太远自动收竿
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

  // 搏鱼：连点收线
  function stepFight(dt) {
    const d = Math.min(dt, 0.05);
    const now = performance.now();
    // 张力自然衰减
    tension = Math.max(0, tension - TAP_DECAY * d);
    // 鱼挣扎：按难度周期性砍张力
    if (now >= jerkAt) {
      jerkAt = now + 1100 - fp.jerk * 450 + Math.random() * 500;
      tension = Math.max(0, tension - JERK_CUT);
      jerkFlash = 0.35;
      if (ui && ui.jerk) ui.jerk();
    }
    if (jerkFlash > 0) jerkFlash -= d;
    // 判定：张力够高 = 收线中
    const reeling = tension >= TAP_KEEP;
    prog += (reeling ? TAP_WIN * fp.reelMul : -TAP_LOSE * fp.decayMul) * d;
    const st = { tension, prog, reeling, jerk: jerkFlash > 0 };
    if (prog <= 0) { prog = 0; if (ui) ui.update(st); endFight(false); return; }
    if (prog >= 1) { prog = 1; if (ui) ui.update(st); endFight(true); return; }
    if (ui) ui.update(st);
    hint = '连点收线';
  }

  function getHint() { return hint ? 'F ' + hint : ''; }
  function isActive() { return !!active; }
  function isLocked() { return locked; }
  function activeKind() { return active ? 'fish' : ''; }
  function clear() { state.clear(); if (active) stopFishing(''); }

  return { update, interact, applyRemote, getHint, isActive, isLocked, activeKind, clear, tap, getFishState: () => fishState() };
}
