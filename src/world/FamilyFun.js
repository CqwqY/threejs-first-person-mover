// 合家欢交互物运行时：交互判定、状态机、多人同步、动效积分。
//
// 设计原则（每个玩法都要有）：技巧曲线 + 随机性 + 社交性。单纯「按一下开关」的东西不做。
//
// 同步策略（按类型分三档，避免高频包）：
//   · 占用类（秋千/跷跷板/木马/吊床/钓鱼/雪橇/跳舞机）：服务端仲裁「谁在用」，只同步占用者 id。
//     动效角度各端由同一状态机按 dt 积分，不传角度（0 额外包）。
//   · 开关类（喷泉/烟花/升降平台）：服务端存 on/off，广播一次，各端按时间戳算剩余。
//   · 计分类（投篮机/棋盘）：服务端记分，广播分数变化；表现本地。
// 全部走现有 t:'toy' 协议（服务端扩展 ev 白名单），不新增消息类型。
import * as THREE from 'three';
import { FAMILY_FUN_DEFS, getSwings, getSeesaws, getMerrys, getHammocks,
  getFountains, getFireworks, getPortals, getFishPonds, getArcades, getChess, getSleds,
  getDances, getLifts } from './familyFunModels.js';
import { Config } from '../config.js';

const REACH_PAD = 0.4;  // 交互距离额外余量（米）
const _wp = new THREE.Vector3();
const _v = new THREE.Vector3();

function listByKind(kind) {
  switch (kind) {
    case 'swing': return getSwings();
    case 'seesaw': return getSeesaws();
    case 'merry': return getMerrys();
    case 'hammock': return getHammocks();
    case 'fountain': return getFountains();
    case 'firework': return getFireworks();
    case 'portal': return getPortals();
    case 'fishpond': return getFishPonds();
    case 'arcade': return getArcades();
    case 'chess': return getChess();
    case 'sled': return getSleds();
    case 'dance': return getDances();
    case 'lift': return getLifts();
    default: return [];
  }
}

// 物件稳定 id：与 EditorBuildings 的 __toyId 规则一致（前缀 + 世界坐标取整）
function toyId(g) {
  if (g.userData.__toyId) return g.userData.__toyId;
  g.getWorldPosition(_wp);
  const s = 'f' + Math.round(_wp.x * 10) + '_' + Math.round(_wp.z * 10);
  g.userData.__toyId = s;
  return s;
}

const OCCUPY_KINDS = ['swing', 'seesaw', 'merry', 'hammock', 'fishpond', 'sled', 'dance', 'arcade', 'chess'];
const TOGGLE_KINDS = ['fountain', 'lift'];

export function createFamilyFun(opts = {}) {
  const { scene, getPlayer = () => null, getPhysics = () => null, getCamera = () => null,
    onToast = () => {}, isEnabled = () => true, sendToy = () => {}, getPlayerById = () => null,
    heal = () => {}, selfId = () => '', addCoins = () => 0, getProfile = () => null,
    onLockControl = () => {} } = opts;

  const state = new Map();       // 'kind:id' -> 状态对象
  let active = null;             // 本机正在占用的 { kind, id, group, key }
  let hintText = '';
  let portalCd = 0;              // 传送门冷却戳（防来回跳）

  function keyOf(kind, g) { return kind + ':' + toyId(g); }
  function st(kind, g, init) {
    const k = keyOf(kind, g);
    let s = state.get(k);
    if (!s) { s = init ? init() : {}; state.set(k, s); }
    return s;
  }

  // ---- 最近物件查找 ----
  function nearest(kind) {
    const p = getPlayer();
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return null;
    const def = FAMILY_FUN_DEFS[kind];
    if (!def || !def.reach) return null;
    let best = null, bd = def.reach + REACH_PAD;
    for (const g of listByKind(kind)) {
      g.getWorldPosition(_wp);
      const d = Math.hypot(p.x - _wp.x, p.z - _wp.z);
      if (d < bd) { bd = d; best = g; }
    }
    return best;
  }

  // ---- 占用请求：本地先预占（隐藏延迟），服务端仲裁冲突时回滚 ----
  function requestOccupy(kind, g) {
    if (active) return false;
    const k = keyOf(kind, g);
    const s = st(kind, g, () => ({}));
    if (s.owner && s.owner !== selfId()) { onToast('有人在用，等一下'); return false; }
    s.owner = selfId();
    active = { kind, id: toyId(g), group: g, key: k };
    sendToy(FAMILY_FUN_DEFS[kind].ev, { id: toyId(g), on: 1, owner: selfId() });
    return true;
  }
  function releaseActive() {
    if (!active) return false;
    const s = state.get(active.key);
    if (s) { s.owner = ''; }
    sendToy(FAMILY_FUN_DEFS[active.kind].ev, { id: active.id, on: 0, owner: selfId() });
    onExit(active.kind);
    active = null;
    return true;
  }
  // 离开各类玩法时的收尾（秋千飞出、雪橇放下等）
  function onExit(kind) {
    if (kind === 'swing') {
      const s = activeSwingState();
      if (s && Math.abs(s.angle) > 0.45) {
        // 摆到高处跳出 → 沿摆动方向飞出（技巧：时机决定飞多远）
        const phys = getPhysics();
        if (phys) {
          const dir = Math.sign(s.angle) || 1;
          phys.velocityHold = { x: null, y: 6.5, z: dir * 5.5, t: 0.25 };
          onToast('漂亮的一跳！');
        }
      }
    }
  }
  function activeSwingState() {
    if (!active || active.kind !== 'swing') return null;
    return state.get(active.key);
  }

  // ---- 开关类：本地切 + 发一次 ----
  function toggle(kind, g) {
    const s = st(kind, g, () => ({ on: false }));
    s.on = !s.on;
    s.since = performance.now();
    sendToy(FAMILY_FUN_DEFS[kind].ev, { id: toyId(g), on: s.on ? 1 : 0, owner: selfId() });
    return s.on;
  }

  // ---- 交互入口（F 键）----
  function interact() {
    if (!isEnabled()) return false;
    // 钓鱼/投篮进行中：F 是「拉竿/确认」，不是退出（退出用长按或离开范围）
    if (active && active.kind === 'fishpond') { fishPull(); return true; }
    if (active && active.kind === 'arcade') return true;
    if (active && active.kind === 'chess') {
      // 已入座：F = 落子。棋局结束后锁定，走远离座即作废，重新坐下开新局
      openChess(active.group);
      return true;
    }
    if (active) { releaseActive(); return true; }
    // 开关类
    for (const kind of TOGGLE_KINDS) {
      const g = nearest(kind);
      if (g) {
        if (kind === 'lift') { rideLift(g); return true; }
        const on = toggle(kind, g);
        onToast(FAMILY_FUN_DEFS[kind].label + (on ? ' · 开' : ' · 关'));
        return true;
      }
    }
    // 烟花：点燃（带节奏小游戏）
    const fw = nearest('firework');
    if (fw) { igniteFirework(fw); return true; }
    // 占用类
    for (const kind of OCCUPY_KINDS) {
      const g = nearest(kind);
      if (g) {
        if (kind === 'arcade') { startArcade(g); return true; }
        if (kind === 'chess') { openChess(g); return true; }
        const ok = requestOccupy(kind, g);
        if (ok) onToast(FAMILY_FUN_DEFS[kind].label + ' · 再按 F 退出');
        return true;
      }
    }
    return false;
  }

  function rideLift(g) {
    const s = st('lift', g, () => ({ moving: 0 }));
    if (s.moving) return;
    s.moving = performance.now();
    sendToy('lift', { id: toyId(g), on: 1, owner: selfId() });
    onToast('升降平台启动');
  }

  // 烟花节奏小游戏：点燃后 2 秒发射，空中爆 3 次；每次爆炸前 0.6 秒屏幕提示，
  // 在提示窗口内按 F 算「击中」→ 下一朵更大。错过则保持原样。最多 3 连击。
  function igniteFirework(g) {
    const s = st('firework', g, () => ({ until: 0 }));
    const now = performance.now();
    if (now < s.until) { onToast('烟花还在燃放'); return; }
    s.until = now + 6000;
    s.litAt = now;
    s.combo = 0;
    s.hits = 0;
    sendToy('firework', { id: toyId(g), on: 1, owner: selfId() });
    onToast('烟花点燃！看到「按 F」时按下可以让它更华丽');
  }

  // 投篮机：30 秒限时，篮筐左右移动，连击加倍
  function startArcade(g) {
    const s = st('arcade', g, () => ({ score: 0, until: 0, combo: 0 }));
    const now = performance.now();
    if (now < s.until) { onToast('本轮还有 ' + Math.ceil((s.until - now) / 1000) + ' 秒'); return; }
    if (!requestOccupy('arcade', g)) return;
    s.until = now + 30000;
    s.score = 0; s.combo = 0;
    onToast('投篮开始！30 秒 · 篮筐会移动 · 连击翻倍');
  }

  // 五子棋：第一个坐下的执黑(1)，第二个执白(2)；对准棋盘格按 F 落子，服务端转发 mv
  function openChess(g) {
    const s = st('chess', g, () => ({ board: null, turn: 0, players: [] }));
    if (!s.board) { s.board = new Array(81).fill(0); s.turn = 0; s.players = []; s.ver = 0; s.win = 0; }
    if (s.win) { onToast('棋局已结束，等下一局'); return; }
    const me = selfId();
    const idx = s.players.indexOf(me);
    if (idx < 0) {
      if (s.players.length >= 2) { onToast('棋桌满员，观战中'); return; }
      if (active) releaseActive();
      // 坐下：座位包不参与服务端占用仲裁（两人都要能坐），各端按广播顺序定执色
      s.players.push(me);
      active = { kind: 'chess', id: toyId(g), group: g, key: keyOf('chess', g) };
      sendToy('chess', { id: toyId(g), on: 1, owner: me });
      onToast(s.players.length === 1 ? '已坐下，你执黑 · 等对手…' : '对手坐下！你执白');
      return;
    }
    if (s.players.length < 2) { onToast('等对手坐下…'); return; }
    if (s.turn !== idx) { onToast('还没轮到你'); return; }
    const cell = pickChessCell(g);
    if (cell < 0) { onToast('对准棋盘交叉点再按 F'); return; }
    if (s.board[cell]) { onToast('这里已经有子了'); return; }
    sendToy('chess', { id: toyId(g), on: 1, owner: me, mv: cell });
    return;
  }
  // 准星射线打在棋盘平面 → 换算成 9x9 格号（打不中返回 -1）
  function pickChessCell(g) {
    const cam = getCamera && getCamera();
    if (!cam) return -1;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(0, 0), cam);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hit = new THREE.Vector3();
    // 棋盘面在世界坐标 y = g.y + 0.83 附近；平面方程 y = h → n·p + c = 0
    g.getWorldPosition(_wp);
    plane.constant = -(_wp.y + 0.83);
    if (!ray.ray.intersectPlane(plane, hit)) return -1;
    g.worldToLocal(hit);
    const col = Math.round((hit.x + 0.4) / 0.1);
    const row = Math.round((hit.z + 0.4) / 0.1);
    if (row < 0 || row > 8 || col < 0 || col > 8) return -1;
    // 必须靠近交叉点（3cm 内），否则视为没对准
    if (Math.abs(hit.x - (-0.4 + col * 0.1)) > 0.03 || Math.abs(hit.z - (-0.4 + row * 0.1)) > 0.03) return -1;
    return row * 9 + col;
  }
  // 落子（本地 + 远端回包共用）：判胜负、换手
  function chessMove(g, s, cell, who) {
    if (!s.board || cell < 0 || cell > 80 || s.board[cell]) return;
    s.board[cell] = who;
    s.ver++;
    if (checkFive(s.board, cell)) {
      s.win = who;
      onToast((who === 1 ? '黑' : '白') + '棋五连胜！再按 F 开新局');
    } else {
      s.turn = 1 - s.turn;
    }
  }
  function checkFive(b, cell) {
    const v = b[cell], r = Math.floor(cell / 9), c = cell % 9;
    for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
      let n = 1;
      for (const sg of [1, -1]) {
        let rr = r + dr * sg, cc = c + dc * sg;
        while (rr >= 0 && rr < 9 && cc >= 0 && cc < 9 && b[rr * 9 + cc] === v) { n++; rr += dr * sg; cc += dc * sg; }
      }
      if (n >= 5) return true;
    }
    return false;
  }

  // 棋类远端回包：服务端按收到顺序广播，各端按 owner 首次出现顺序定执色 → 两端一致
  function applyChessRemote(g, s, info) {
    if (!s.board) { s.board = new Array(81).fill(0); s.turn = 0; s.players = []; s.ver = 0; s.win = 0; }
    const who = info.owner;
    if (!who) return true;
    if (info.on && !s.players.includes(who)) {
      if (s.players.length >= 2) return true;   // 第三个以后的人：观战，不入座
      s.players.push(who);
      s.owner = s.players[0];
      if (s.players.length === 2 && who === selfId()) onToast('对手坐下！你执白');
    }
    if (!info.on) {
      // 有人离座 → 棋局作废
      s.board = new Array(81).fill(0); s.ver++; s.turn = 0; s.players = []; s.win = 0; s.owner = '';
      if (active && active.key === keyOf('chess', g)) active = null;
      return true;
    }
    if (info.denied) {
      if (active && active.key === keyOf('chess', g)) active = null;
      return true;
    }
    if (info.mv >= 0) {
      const idx = s.players.indexOf(who);
      if (idx >= 0 && !s.win) chessMove(g, s, info.mv, idx + 1);
    }
    return true;
  }

  // ---- 远端同步入口（服务端回包）----
  function applyRemote(ev, info) {
    const kind = Object.keys(FAMILY_FUN_DEFS).find((k) => FAMILY_FUN_DEFS[k].ev === ev);
    if (!kind) return false;
    const g = listByKind(kind).find((o) => toyId(o) === info.id);
    if (!g) return false;
    const s = st(kind, g, () => ({}));
    if (OCCUPY_KINDS.includes(kind)) {
      if (kind === 'chess') return applyChessRemote(g, s, info);
      if (info.on) {
        if (s.owner && s.owner !== info.owner && active && active.key === keyOf(kind, g)) {
          active = null;
          onToast('手慢了，被别人占了');
        }
        s.owner = info.owner;
      } else {
        s.owner = '';
        if (active && active.key === keyOf(kind, g)) active = null;
      }
      return true;
    }
    if (ev === 'firework') { s.until = performance.now() + 6000; s.litAt = performance.now(); return true; }
    if (ev === 'lift') { s.moving = info.on ? performance.now() : 0; return true; }
    s.on = !!info.on; s.since = performance.now();
    return true;
  }

  // ---- 烟花爆炸粒子 ----
  function burst(origin, scale) {
    const colors = [0xff5555, 0xffd24d, 0x35ff7a, 0x8a5cf6, 0x35c8ff];
    const group = new THREE.Group();
    const parts = [];
    const n = 30 + Math.round(scale * 20);
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.12, 6, 5),
        new THREE.MeshBasicMaterial({ color: colors[i % colors.length] }));
      const th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1);
      m.userData.v = new THREE.Vector3(Math.sin(ph) * Math.cos(th), Math.cos(ph), Math.sin(ph) * Math.sin(th))
        .multiplyScalar(5 + scale * 2.5);
      group.add(m); parts.push(m);
    }
    group.position.copy(origin);
    scene.add(group);
    const t0 = performance.now();
    const tick = () => {
      const e = (performance.now() - t0) / 1000;
      for (const m of parts) { m.position.addScaledVector(m.userData.v, 0.016); m.userData.v.y -= 9.8 * 0.016; }
      if (e < 2.2) requestAnimationFrame(tick);
      else { scene.remove(group); parts.forEach((m) => { m.geometry.dispose(); m.material.dispose(); }); }
    };
    requestAnimationFrame(tick);
  }

  // ---- 每帧：动效积分 + 小游戏判定 ----
  function update(dt, now) {
    hintText = '';
    if (!isEnabled()) { if (active) releaseActive(); return; }
    const p = getPlayer();
    const phys = getPhysics();

    // 秋千：占用者自动摆动；F 退出时若在高位 → 飞出
    for (const g of getSwings()) {
      const s = st('swing', g, () => ({ angle: 0, amp: 0, phase: 0 }));
      const sw = g.userData.__swing;
      if (!sw) continue;
      if (s.owner) {
        s.amp = Math.min(1.0, s.amp + dt * 0.35);
        s.phase += dt * (1.8 + s.amp * 0.8);
        s.angle = Math.sin(s.phase) * 0.78 * s.amp;
      } else {
        s.amp = 0;
        s.angle *= Math.max(0, 1 - dt * 1.2);
      }
      sw.pivot.rotation.x = s.angle;
    }
    // 跷跷板：占用者相对物件的局部 x 决定压哪端
    for (const g of getSeesaws()) {
      const s = st('seesaw', g, () => ({ angle: 0 }));
      const ss = g.userData.__seesaw;
      if (!ss) continue;
      if (s.owner) {
        const rp = s.owner === selfId() ? p : getPlayerById(s.owner);
        if (rp && Number.isFinite(rp.x)) {
          const local = g.worldToLocal(new THREE.Vector3(rp.x, rp.y || 0, rp.z));
          const side = local.x >= 0 ? 1 : -1;
          s.angle += (side * 0.34 - s.angle) * Math.min(1, dt * 5);
        }
      } else s.angle *= Math.max(0, 1 - dt * 2.5);
      ss.board.rotation.z = s.angle;
    }
    // 旋转木马
    for (const g of getMerrys()) {
      const s = st('merry', g, () => ({ angle: 0, rate: 0 }));
      const mm = g.userData.__merry;
      if (!mm) continue;
      if (s.owner) s.rate = Math.min(1.6, s.rate + dt * 0.35);
      else s.rate = Math.max(0, s.rate - dt * 0.8);
      s.angle += s.rate * dt;
      mm.disk.rotation.y = s.angle;
      if (s.owner === selfId() && p && s.rate > 0.05) {
        g.getWorldPosition(_wp);
        const a = s.angle + Math.PI / 2;
        p.x = _wp.x + Math.cos(a) * 1.25;
        p.z = _wp.z + Math.sin(a) * 1.25;
        p.y = _wp.y + Config.PLAYER_HEIGHT;
      }
    }
    // 吊床：占用时回血 2/秒
    for (const g of getHammocks()) {
      const s = st('hammock', g, () => ({}));
      const hm = g.userData.__hammock;
      if (hm) hm.cloth.position.y += ((s.owner ? 0.82 : 1.0) - hm.cloth.position.y) * Math.min(1, dt * 4);
      if (s.owner === selfId()) {
        s.healT = (s.healT || 0) + dt;
        if (s.healT >= 1) { s.healT -= 1; heal(2); }
      }
    }
    // 喷泉
    for (const g of getFountains()) {
      const s = st('fountain', g);
      const f = g.userData.__fountain;
      if (!f) continue;
      const on = !!s.on;
      if (f.jet.visible !== on) f.jet.visible = on;
      if (on) f.jet.scale.y = 1 + Math.sin(now * 0.006) * 0.12;
    }
    // 升降平台：升 3s → 停 3s → 降 3s
    for (const g of getLifts()) {
      const s = st('lift', g, () => ({ moving: 0 }));
      const L = g.userData.__lift;
      if (!L || !s.moving) continue;
      const e = (now - s.moving) / 1000;
      let h;
      if (e < 3) h = e / 3;
      else if (e < 6) h = 1;
      else if (e < 9) h = 1 - (e - 6) / 3;
      else { h = 0; s.moving = 0; }
      L.plat.position.y = 0.1 + h * 2.6;
    }
    // 烟花：点燃后每 1.2s 一朵共 3 朵；每朵前 0.6s 提示按 F（节奏点）
    for (const g of getFireworks()) {
      const s = st('firework', g, () => ({ until: 0 }));
      if (!s.litAt) continue;
      const e = (now - s.litAt) / 1000;
      if (e > 6) { s.litAt = 0; s.nextBurst = 0; continue; }
      if (!s.nextBurst) s.nextBurst = 2.0;
      if (e >= s.nextBurst && s.nextBurst < 5.5) {
        g.getWorldPosition(_wp);
        _wp.y += 11 + Math.random() * 3;
        _wp.x += (Math.random() - 0.5) * 4;
        _wp.z += (Math.random() - 0.5) * 4;
        burst(_wp, s.combo);
        s.combo = Math.max(0, s.combo - 1);
        s.nextBurst += 1.2;
      }
      if (s.owner === selfId()) {
        const win = s.nextBurst - e;
        if (win > 0 && win < 0.6) hintText = '按 F！';
      }
    }
    // 投篮机：30s 限时，篮筐左右移动；扣篮判定 = 起跳后手够到篮筐高度且水平贴近（时机技巧）
    for (const g of getArcades()) {
      const s = st('arcade', g, () => ({ score: 0, until: 0, combo: 0 }));
      const a = g.userData.__arcade;
      if (!a) continue;
      const playing = now < s.until;
      a.hoop.position.x = playing ? Math.sin(now * 0.0025) * 0.38 : 0;
      if (s.owner === selfId() && playing) {
        hintText = '投篮中 · ' + Math.ceil((s.until - now) / 1000) + ' 秒 · 得分 ' + s.score;
        if (p && Number.isFinite(p.x)) {
          // 扣篮：必须离地（onGround=false）且眼高够到篮筐高度、水平贴近；冷却 0.6s 防一跳连算
          a.hoop.getWorldPosition(_v);
          const dx = p.x - _v.x, dz = p.z - _v.z;
          if (!p.onGround && p.y >= _v.y - 0.1 && Math.hypot(dx, dz) < 0.8 && now >= (s.cd || 0)) {
            s.cd = now + 600;
            s.combo++;
            s.score += s.combo;
            s.comboEnd = now + 4000;   // 4s 内没再命中 → 连击清零
            onToast('命中！+' + s.combo + ' · 连击 x' + s.combo);
          }
          if (s.combo > 0 && now >= (s.comboEnd || 0)) s.combo = 0;
        }
      } else if (s.owner === selfId() && s.until && now >= s.until) {
        releaseActive();
        const c = 30 + s.score * 3;
        addCoins(getProfile(), c);
        onToast('投篮结束 · 得分 ' + s.score + ' · 学币 +' + c);
        s.until = 0;
      }
    }
    // 钓鱼：浮标下沉后 0.8s 内按 F 钓到；鱼按稀有度随机
    for (const g of getFishPonds()) {
      const s = st('fishpond', g, () => ({ biteAt: 0 }));
      const f = g.userData.__fishpond;
      if (!f) continue;
      f.bob.visible = !!s.owner;
      if (s.owner === selfId()) {
        if (!s.biteAt) s.biteAt = now + 1600 + Math.random() * 2400;
        if (!s.biting && now >= s.biteAt) {
          s.biting = true;
          s.biteWin = now + 800;
          f.bob.position.y = 0.42;
        }
        if (s.biting && now > s.biteWin) {
          s.biting = false;
          s.biteAt = now + 1600 + Math.random() * 2400;
          f.bob.position.y = 0.5;
          hintText = '鱼跑了…';
        } else if (s.biting) hintText = '拉竿！按 F';
        else hintText = '等鱼上钩…';
      }
    }
    // 跳舞机：出方向键 0.6s 内按对 → 连击 +1；超时清零
    for (const g of getDances()) {
      const s = st('dance', g, () => ({ combo: 0, next: 0 }));
      if (s.owner === selfId()) {
        if (!s.next) s.next = now + 1000;
        if (now >= s.next) {
          s.next = now + 700;
          s.arrow = Math.floor(Math.random() * 4);
          s.win = now + 600;
        }
        if (s.win && now > s.win) { s.combo = 0; s.win = 0; }
        if (s.win) hintText = '按 ' + ['W', 'S', 'A', 'D'][s.arrow] + '！连击 ' + s.combo;
      } else s.combo = 0;
    }
    // 雪橇：跟随占用者（视觉）
    for (const g of getSleds()) {
      const s = st('sled', g, () => ({}));
      const owner = s.owner === selfId() ? p : getPlayerById(s.owner);
      if (owner && Number.isFinite(owner.x)) {
        _v.set(owner.x, (owner.y || 0) - Config.PLAYER_HEIGHT, owner.z);
        if (g.parent) { g.parent.worldToLocal(_v); g.position.copy(_v); }
      }
    }
    // 棋盘：局面版本变化时重画棋子
    for (const g of getChess()) {
      const s = st('chess', g, () => ({ board: null, turn: 0, players: [], ver: 0, win: 0 }));
      const c = g.userData.__chess;
      if (!c || !s.board) continue;
      if (c._ver !== s.ver) { c._ver = s.ver; rebuildStones(g, s); }
      // 入座后走远（>2.5m）→ 自动离座，服务端作废棋局
      if (active && active.kind === 'chess' && active.group === g && p && Number.isFinite(p.x)) {
        g.getWorldPosition(_wp);
        if (Math.hypot(p.x - _wp.x, p.z - _wp.z) > 2.5) releaseActive();
      }
    }
    // 传送门：走进即传送到配对门，3s 冷却
    for (const g of getPortals()) {
      const pt = g.userData.__portal;
      if (!pt) continue;
      pt.core.material.opacity = 0.4 + Math.sin(now * 0.004) * 0.12;
      if (p && Number.isFinite(p.x) && now > portalCd) {
        g.getWorldPosition(_wp);
        if (Math.hypot(p.x - _wp.x, p.z - _wp.z) < 0.9) {
          const target = findPortalPair(g);
          if (target) {
            const tp = new THREE.Vector3();
            target.getWorldPosition(tp);
            portalCd = now + 3000;
            p.x = tp.x;
            p.z = tp.z;
            p.y = tp.y + Config.PLAYER_HEIGHT;
            onToast('传送！');
          }
        }
      }
    }
    // 通用提示：靠近可交互物显示 F 文案
    if (!active && !hintText) {
      for (const kind of [...OCCUPY_KINDS, 'firework', ...TOGGLE_KINDS]) {
        const g = nearest(kind);
        if (g) { hintText = FAMILY_FUN_DEFS[kind].label; break; }
      }
    }
  }

  function rebuildStones(g, s) {
    const c = g.userData.__chess;
    for (const m of c.stones.values()) { g.remove(m); m.geometry.dispose(); m.material.dispose(); }
    c.stones.clear();
    const black = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.4 });
    const white = new THREE.MeshStandardMaterial({ color: 0xf5f5f5, roughness: 0.4 });
    for (let i = 0; i < 81; i++) {
      const v = s.board[i];
      if (!v) continue;
      const r = Math.floor(i / 9);
      const col = i % 9;
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 6), v === 1 ? black : white);
      m.position.set(-0.4 + col * 0.1, 0.86, -0.4 + r * 0.1);
      g.add(m);
      c.stones.set(i, m);
    }
  }

  function findPortalPair(g) {
    const pid = g.userData.__portalPair;
    if (!pid) return null;
    return getPortals().find((o) => o !== g && toyId(o) === pid);
  }

  // 跳舞机按键：由 Game 在方向键按下时调用（0=W 1=S 2=A 3=D）
  function danceInput(dir) {
    if (!active || active.kind !== 'dance') return false;
    const s = state.get(active.key);
    if (!s || !s.win) return false;
    if (performance.now() <= s.win && dir === s.arrow) {
      s.combo++;
      s.win = 0;
      onToast('连击 ' + s.combo);
      return true;
    }
    return false;
  }

  // 钓鱼拉竿：F 键在钓鱼时调用
  function fishPull() {
    if (!active || active.kind !== 'fishpond') return false;
    const s = state.get(active.key);
    if (!s) return false;
    if (s.biting && performance.now() <= s.biteWin) {
      const r = Math.random();
      const fish = r < 0.6 ? '小鱼' : r < 0.9 ? '鲤鱼' : r < 0.98 ? '金鱼' : '传说中的锦鲤';
      const coins = r < 0.6 ? 10 : r < 0.9 ? 30 : r < 0.98 ? 80 : 300;
      addCoins(getProfile(), coins);
      onToast('钓到 ' + fish + ' · 学币 +' + coins);
      s.biting = false;
      s.biteAt = performance.now() + 1500 + Math.random() * 2500;
      return true;
    }
    return false;
  }

  function isActive() { return !!active; }
  function getHint() { return hintText ? 'F ' + hintText : ''; }
  function clear() { state.clear(); active = null; }
  function activeKind() { return active ? active.kind : ''; }

  return { update, interact, applyRemote, isActive, getHint, clear, activeKind,
    danceInput, fishPull };
}
