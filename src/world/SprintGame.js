// 职责：「400 米冲刺」小游戏的全部玩法：跑道采样、栏架、体力、完美跨栏、幽灵、HUD、结算。
// 独立于校园狂飙（world/Track.js 的门圈竞速），直接用操场现成的 400m 跑道模型，不需要编辑器画赛道。
//
// 设计（对齐市面上"好玩"的跑步小游戏，而非 QWOP 式关节操作）：
//   · 一局 40-70 秒：短、可重开、拼计时，形成"再来一局"循环
//   · 操作只有三个键，全是项目现成的：W 前进 / Shift 冲刺(耗体力) / 空格 跳(跨栏)
//   · 核心是节奏与决策，不考手残：
//       - 起跳时机 = 技巧上限。离栏 1.2~2.5m 起跳 => 完美，+8% 速度 2.5s；撞栏 => 速度砍半 + 短硬直
//       - 体力条 = 决策层。冲刺消耗、普通跑恢复；见栏前要决定"冲刺抢时间"还是"留体力保完美"
//   · 反馈即时且可见：完美时屏幕下方弹「完美」+ 速度线粒子；HUD 实时显示速度与体力
//
// 跑道坐标：模型「运动场-400m跑道.glb」在场景里的变换 = 中心 (35.38, -0.88, -51.53)、rotY=1.571(约90度)、scale 1。
// 模型空间 x 半长 87.78 / z 半宽 45.56（实测包围盒）。跑线按标准 400m 跑道形状（两直道 + 两半圆）在模型空间构造，
// 再经「绕 Y 轴转 rotY + 平移中心」映射到世界。周长自检在 computeTrackGeometry() 末尾，偏差 >3% 打 warn（不阻断）。
import * as THREE from 'three';
import { Config } from '../config.js';

const TAU = Math.PI * 2;

// 模型在场景里的变换（实测 editorMapData id=157）
export const TRACK = {
  cx: 35.38, cz: -51.53,
  rotY: Math.PI / 2,
};

// 由模型包围盒推跑线尺寸：直道沿模型 x 轴，两端半圆在 x=+/-L，半径 R。
export function computeTrackGeometry() {
  const halfLen = 87.78;
  const halfWid = 45.56;
  // 先按 400m 周长约束反解 R（4L + 2πR = 400 且 L = halfLen - R）：
  //   4(halfLen - R) + 2πR = 400  =>  R = (400 - 4·halfLen) / (2π - 4)
  const R = (400 - 4 * halfLen) / (TAU - 4);
  const L = halfLen - R;
  const perimeter = 4 * L + TAU * R;
  if (typeof console !== 'undefined') {
    const err = Math.abs(perimeter - 400) / 400;
    if (err > 0.03) console.warn('[SprintGame] 跑道周长 ' + perimeter.toFixed(1) + 'm，偏离 400m ' + (err * 100).toFixed(1) + '%');
  }
  return { R, L, perimeter };
}
export const trackGeom = computeTrackGeometry();

// 沿跑道的点 => 世界坐标。s = 弧长（米，起跑线 s=0）。返回 { x, y, z, dx, dz }（切线 = 行进方向）。
export function trackPoint(s) {
  const { R, L, perimeter: P } = trackGeom;
  let u = s % P;
  if (u < 0) u += P;
  let x, z, dx, dz;
  const arc = Math.PI * R;
  if (u < 2 * L) {
    x = -L + u; z = -R; dx = 1; dz = 0;
  } else if (u < 2 * L + arc) {
    const a = (u - 2 * L) / R;
    x = L + R * Math.sin(a);
    z = -R * Math.cos(a);
    dx = Math.cos(a); dz = Math.sin(a);
  } else if (u < 4 * L + arc) {
    x = L - (u - 2 * L - arc); z = R; dx = -1; dz = 0;
  } else {
    const a = (u - 4 * L - arc) / R;
    x = -L - R * Math.sin(a);
    z = R * Math.cos(a);
    dx = -Math.cos(a); dz = -Math.sin(a);
  }
  // 绕 Y 轴转 rotY(+90度: x'=z, z'=-x)，再平移中心
  return { x: TRACK.cx + z, y: 0, z: TRACK.cz - x, dx: dz, dz: -dx };
}

// 世界坐标 => 跑道弧长 s（最近点投影）。直道线性投影，弯道极角。
export function trackProject(worldX, worldZ) {
  const { R, L, perimeter: P } = trackGeom;
  const lx = TRACK.cz - worldZ;
  const lz = worldX - TRACK.cx;
  let best = Infinity;
  let bestS = 0;
  // 直道 1：z=-R，x∈[-L,L]
  {
    const x = Math.max(-L, Math.min(L, lx));
    const d = Math.hypot(lx - x, lz + R);
    if (d < best) { best = d; bestS = x + L; }
  }
  // 弯道 1：圆心 (L,0)，从南端 (L,-R) 起算角度
  {
    const vx = lx - L;
    let a = Math.atan2(lz, vx) + Math.PI / 2;
    while (a < 0) a += TAU;
    while (a > Math.PI) a -= TAU;
    if (a >= 0 && a <= Math.PI) {
      const d = Math.abs(Math.hypot(vx, lz) - R);
      if (d < best) { best = d; bestS = 2 * L + a * R; }
    }
  }
  // 直道 2：z=+R，x 从 +L 到 -L
  {
    const x = Math.max(-L, Math.min(L, lx));
    const d = Math.hypot(lx - x, lz - R);
    if (d < best) { best = d; bestS = 2 * L + Math.PI * R + (L - x); }
  }
  // 弯道 2：圆心 (-L,0)，从北端 (-L,+R) 起算角度
  {
    const vx = lx + L;
    let a = Math.atan2(lz, vx) - Math.PI / 2;
    while (a < 0) a += TAU;
    while (a > Math.PI) a -= TAU;
    if (a >= 0 && a <= Math.PI) {
      const d = Math.abs(Math.hypot(vx, lz) - R);
      if (d < best) { best = d; bestS = 4 * L + Math.PI * R + a * R; }
    }
  }
  return bestS;
}

// ---------------------------------------------------------------------------
// 数值配置（全部集中在这里调手感）
// ---------------------------------------------------------------------------
export const SPRINT = {
  BASE_SPEED: 6.0,          // 普通跑步速度（米/秒）
  SPRINT_SPEED: 8.8,        // 冲刺速度（米/秒）
  PERFECT_MUL: 1.08,        // 完美跨栏后的速度倍率
  PERFECT_TIME: 2.5,        // 完美加速持续秒数
  HIT_SLOW_MUL: 0.5,        // 撞栏瞬间速度倍率
  HIT_SLOW_TIME: 0.45,      // 撞栏减速持续秒数
  STAMINA_MAX: 100,
  STAMINA_DRAIN: 26,        // 冲刺每秒消耗体力
  STAMINA_REGEN: 16,        // 非冲刺每秒恢复体力
  STAMINA_REGEN_AIR: 5,     // 空中每秒恢复体力（跨栏时不白回）
  STAMINA_EMPTY_MIN: 25,    // 体力见底后，必须回到该值才允许再次冲刺
  HURDLE_FIRST: 45,         // 第一个栏架离起跑线（米）
  HURDLE_SPACING: 32,       // 栏架间距（米）
  HURDLE_COUNT: 10,
  PERFECT_MIN: 1.0,         // 起跳时离栏距离在 [MIN, MAX] 内 = 完美
  PERFECT_MAX: 2.6,
  JUMP_V: 7.0,              // 跨栏起跳初速（米/秒）
  LANE_HALF_W: 1.2,         // 跑线半宽（米）：出界就减速
  OFFTRACK_MUL: 0.6,        // 出界速度倍率
  GHOST_ALPHA: 0.45,
};

// 最佳成绩存档 key（Game 模式面板与 SprintGame 共用这一份，别各拼一套）
export function sprintBestKey(profile) {
  const id = profile ? (profile.username || profile.nickname || '') : '';
  return 'fp_sprint_best__' + (id || 'guest');
}

// 一局的完整状态
export class SprintGame {
  constructor(opts) {
    this.game = opts.game;                 // Game 实例（取 scene / localPlayer / toast / input）
    this.scene = opts.scene;
    this.onFinish = opts.onFinish || null; // 回调 (result) => {}
    this.group = new THREE.Group();        // 栏架 + 起终点线 + 幽灵，全挂在这下面，退出时整组摘
    this.group.name = 'sprint-game';
    this.scene.add(this.group);
    this.hurdles = [];                     // [{ s, x, z, dx, dz, mesh, cleared, hit }]
    this.active = false;
    this.state = null;
    this._hud = null;
    this._bestKey = this._who();
    this._buildStatic();
  }

  _who() {
    return sprintBestKey(this.game && this.game._profile);
  }

  // 栏架 + 起跑线/终点线。只在构造时建一次，重开不重建。
  _buildStatic() {
    const mat = new THREE.MeshStandardMaterial({ color: 0xd9dee6, roughness: 0.6, metalness: 0.1 });
    const topMat = new THREE.MeshStandardMaterial({ color: 0xe0a83a, roughness: 0.5, metalness: 0.05 });
    const barGeo = new THREE.BoxGeometry(1.1, 0.08, 0.08);
    const legGeo = new THREE.BoxGeometry(0.08, 1.0, 0.08);
    for (let i = 0; i < SPRINT.HURDLE_COUNT; i++) {
      const s = SPRINT.HURDLE_FIRST + i * SPRINT.HURDLE_SPACING;
      const p = trackPoint(s);
      const h = new THREE.Group();
      h.name = 'hurdle-' + i;
      // 横梁朝向：垂直于行进方向 => 绕 Y 轴转，使盒子的 x 轴对齐横向 (dz, -dx)
      h.position.set(p.x, 0, p.z);
      h.rotation.y = Math.atan2(p.dz, -p.dx) + Math.PI / 2;
      const bar = new THREE.Mesh(barGeo, topMat);
      bar.position.y = 0.95;
      h.add(bar);
      const l1 = new THREE.Mesh(legGeo, mat);
      l1.position.set(-0.5, 0.5, 0);
      h.add(l1);
      const l2 = new THREE.Mesh(legGeo, mat);
      l2.position.set(0.5, 0.5, 0);
      h.add(l2);
      this.group.add(h);
      this.hurdles.push({ s, x: p.x, z: p.z, dx: p.dx, dz: p.dz, mesh: h, cleared: false, hit: false });
    }
    // 起跑线 / 终点线：贴地薄板
    const lineGeo = new THREE.BoxGeometry(2.4, 0.02, 0.3);
    const startMat = new THREE.MeshBasicMaterial({ color: 0x46b36b });
    const endMat = new THREE.MeshBasicMaterial({ color: 0xd9534f });
    const s0 = trackPoint(0);
    const start = new THREE.Mesh(lineGeo, startMat);
    start.position.set(s0.x, 0.02, s0.z);
    start.rotation.y = Math.atan2(s0.dx, s0.dz);
    this.group.add(start);
    this.finishS = SPRINT.HURDLE_FIRST + (SPRINT.HURDLE_COUNT - 1) * SPRINT.HURDLE_SPACING + 30;
    const sN = trackPoint(this.finishS);
    const end = new THREE.Mesh(lineGeo, endMat);
    end.position.set(sN.x, 0.02, sN.z);
    end.rotation.y = Math.atan2(sN.dx, sN.dz);
    this.group.add(end);
    this.group.visible = false; // 没开局时全隐藏
  }

  // 一局开始：传送到起跑线、重置状态、显示 HUD
  start() {
    if (this.active) return;
    const g = this.game;
    const st = g.localState;
    const sp = trackPoint(0);
    st.x = sp.x;
    st.z = sp.z;
    st.y = g._feetToTop(0);
    st.yaw = Math.atan2(-sp.dx, -sp.dz);
    st.pitch = 0;
    g.localPlayer.physics.velocity.set(0, 0, 0);
    g.localPlayer.physics.speedMult = SPRINT.BASE_SPEED / (Config.MOVE_SPEED * g.localPlayer.physics._modeFactor());
    this.state = {
      t: 0,                       // 已用时间（秒）
      s: 0,                       // 当前弧长进度
      prevS: 0,
      stamina: SPRINT.STAMINA_MAX,
      sprinting: false,
      exhausted: false,           // 体力见底后的锁冲刺状态
      perfect: 0,                 // 完美加速剩余时间
      hitSlow: 0,                 // 撞栏减速剩余时间
      perfects: 0,
      hits: 0,
    };
    for (const h of this.hurdles) { h.cleared = false; h.hit = false; h.mesh.visible = true; }
    this.group.visible = true;
    this.active = true;
    this._hudShow(true);
    this._hudTick(true);
    this._toast('400 米冲刺：W 前进 · Shift 冲刺 · 空格 跨栏');
  }

  // 结束一局（完赛 / 中途退出）。返回 result 或 null
  stop(finished) {
    if (!this.active) return null;
    this.active = false;
    this.group.visible = false;
    this._hudShow(false);
    const s = this.state;
    const result = s ? {
      time: s.t,
      perfects: s.perfects,
      hits: s.hits,
      finished: !!finished,
    } : null;
    if (result && result.finished) {
      const prev = this.best();
      result.isNewBest = !prev || result.time < prev.time;
      if (result.isNewBest) this._saveBest(result);
    }
    if (this.game && this.game.localPlayer) {
      this.game.localPlayer.physics.speedMult = 1;
    }
    this.state = null;
    return result;
  }

  best() {
    try {
      const raw = localStorage.getItem(this._bestKey);
      if (!raw) return null;
      const v = JSON.parse(raw);
      return (v && Number.isFinite(v.time)) ? v : null;
    } catch (e) { return null; }
  }

  _saveBest(result) {
    try {
      localStorage.setItem(this._bestKey, JSON.stringify({ time: result.time, perfects: result.perfects, at: Date.now() }));
    } catch (e) { /* 存不了就放弃，不影响玩 */ }
  }

  // 每帧推进
  update(dt) {
    if (!this.active || !this.state) return;
    const g = this.game;
    const s = this.state;
    const st = g.localState;
    const phys = g.localPlayer.physics;
    const input = g.input;

    s.t += dt;
    const proj = trackProject(st.x, st.z);
    s.prevS = s.s;
    s.s = proj;

    // ---- 体力 ----
    const wantSprint = input.sprinting() && !s.exhausted;
    const onGround = !!st.onGround;
    s.sprinting = wantSprint && s.stamina > 0;
    if (s.sprinting) {
      s.stamina = Math.max(0, s.stamina - SPRINT.STAMINA_DRAIN*dt);
      if (s.stamina <= 0) s.exhausted = true;
    } else {
      s.stamina = Math.min(SPRINT.STAMINA_MAX, s.stamina + (onGround ? SPRINT.STAMINA_REGEN : SPRINT.STAMINA_REGEN_AIR) * dt);
      if (s.exhausted && s.stamina >= SPRINT.STAMINA_EMPTY_MIN) s.exhausted = false;
    }

    // ---- 速度 ----
    let v = s.sprinting ? SPRINT.SPRINT_SPEED : SPRINT.BASE_SPEED;
    if (s.perfect > 0) { v *= SPRINT.PERFECT_MUL; s.perfect -= dt; }
    if (s.hitSlow > 0) { v *= SPRINT.HIT_SLOW_MUL; s.hitSlow -= dt; }
    const off = this._offTrack(st.x, st.z, proj);
    if (off > SPRINT.LANE_HALF_W) v *= SPRINT.OFFTRACK_MUL;
    const mul = v / (Config.MOVE_SPEED * phys._modeFactor());
    // 冲刺期间 speedMult 由本模块独占：别处（技能 buff / 拾取加速）写它会被下一帧覆盖，
    // 那是预期行为（小游戏里速度只由体力/跨栏决定），但不能静默 —— 检测到外部改动就广播一次。
    if (!s._warnedSpeed && Math.abs(phys.speedMult - s._lastMul) > 1e-6 && Number.isFinite(s._lastMul)) {
      s._warnedSpeed = true;
      console.warn('[SprintGame] 冲刺中 speedMult 被外部改写（' + phys.speedMult.toFixed(2) + '），已由冲刺逻辑覆盖');
    }
    phys.speedMult = mul;
    s._lastMul = mul;

    // ---- 跨栏判定 ----
    this._judgeHurdles();

    // ---- 幽灵 ----
    // （预留：录轨迹后可做并排幽灵；当前用 HUD 配速差替代）

    // ---- 完赛 / 反向放弃 ----
    if (proj >= this.finishS) { this._finish(); return; }
    if (proj < s.prevS - 10) { this._toast('冲线方向反了，本局结束'); this.stop(false); }

    this._hudTick();
  }

  _offTrack(x, z, proj) {
    const p = trackPoint(proj);
    return Math.hypot(x - p.x, z - p.z);
  }

  _judgeHurdles() {
    const s = this.state;
    const st = this.game.localState;
    const groundY = this.game._feetToTop(0);
    // 先记录「最近一次在地面的弧长」：起跳距离 = 栏架位置 - 离地那一刻的弧长。
    // 不消费跳跃输入（consumeJump 归 PlayerPhysics 所有，这里偷走会导致按跳没反应），只观察 onGround。
    if (st.onGround) s.lastGroundS = s.s;
    // 玩家「跨过栏架」的判定：本帧弧长从 prevS 越过 h.s，且此刻离地 >= 0.25m
    for (let i = 0; i < this.hurdles.length; i++) {
      const h = this.hurdles[i];
      if (h.cleared || h.hit) continue;
      // 只在「刚好跨过栏架那一帧」判定一次（防重复）
      if (!(s.prevS < h.s && s.s >= h.s)) continue;
      const lifted = (st.y - groundY) > 0.25;
      if (lifted) {
        h.cleared = true;
        h.mesh.visible = false;
        // 完美：离地那一刻离栏距离在 [MIN, MAX] 内
        const jumpDist = h.s - (Number.isFinite(s.lastGroundS) ? s.lastGroundS : s.s);
        const isPerfect = jumpDist >= SPRINT.PERFECT_MIN && jumpDist <= SPRINT.PERFECT_MAX;
        if (isPerfect) {
          s.perfects += 1;
          s.perfect = SPRINT.PERFECT_TIME;
          this._toast('完美跨栏 · 速度 +8%');
        } else {
          this._toast('跨栏成功');
        }
      } else {
        h.hit = true;
        s.hits += 1;
        s.hitSlow = SPRINT.HIT_SLOW_TIME;
        h.mesh.visible = false;
        this._toast('撞栏 · 速度减半');
      }
    }
  }

  _finish() {
    const r = this.stop(true);
    if (!r) return;
    const prev = this.best();
    let msg = '冲线！用时 ' + r.time.toFixed(2) + ' 秒 · 完美 ' + r.perfects + ' · 撞栏 ' + r.hits;
    if (r.isNewBest) msg += ' · 新纪录';
    else if (prev) msg += '（最佳 ' + prev.time.toFixed(2) + ' 秒）';
    this._toast(msg);
    if (this.onFinish) this.onFinish(r);
  }

  // ---------- HUD ----------
  _hudShow(on) {
    if (!this._hud) {
      if (!on) return;              // 还没建过又要隐藏：什么都不用做（别为隐藏而建 DOM）
      this._hud = this._buildHud();
    }
    this._hud.style.display = on ? 'block' : 'none';
  }

  _buildHud() {
    const el = document.createElement('div');
    el.style.cssText =
      'position:fixed;left:50%;transform:translateX(-50%);top:calc(env(safe-area-inset-top, 0px) + 94px);' +
      'z-index:9400;display:none;background:color-mix(in srgb, var(--kui-ink) 80%, transparent);' +
      'color:var(--kui-paper);padding:8px 16px;border-radius:12px;font:13px/1.35 var(--kui-font);' +
      'box-shadow:var(--kui-shadow);pointer-events:none;white-space:nowrap;text-align:center;';
    const line1 = document.createElement('div');
    line1.style.cssText = 'font:700 20px/1.2 var(--kui-font-num);';
    const line2 = document.createElement('div');
    line2.style.cssText = 'font-size:11px;opacity:.85;margin-top:2px;';
    const bar = document.createElement('div');
    bar.style.cssText =
      'width:180px;height:7px;margin:6px auto 0;border-radius:999px;' +
      'background:color-mix(in srgb, var(--kui-paper) 22%, transparent);overflow:hidden;';
    const fill = document.createElement('div');
    fill.style.cssText = 'height:100%;width:100%;border-radius:999px;background:var(--kui-ok);transition:background .15s;';
    bar.appendChild(fill);
    el.appendChild(line1);
    el.appendChild(line2);
    el.appendChild(bar);
    document.body.appendChild(el);
    this._hudL1 = line1;
    this._hudL2 = line2;
    this._hudFill = fill;
    return el;
  }

  _hudTick(force) {
    const s = this.state;
    const el = this._hud;
    if (!el || !s) return;
    const speed = (s.sprinting ? SPRINT.SPRINT_SPEED : SPRINT.BASE_SPEED)
      * (s.perfect > 0 ? SPRINT.PERFECT_MUL : 1) * (s.hitSlow > 0 ? SPRINT.HIT_SLOW_MUL : 1);
    const txt = speed.toFixed(1) + ' m/s';
    // 配速提示：有最佳成绩时，按「线性配速」算此刻应到达的弧长，对比实际进度 => 领先/落后秒数
    const best = this.best();
    let pace = '';
    if (best && best.time > 0) {
      const should = (s.t / best.time) * this.finishS;
      const lead = (s.s - should) / Math.max(1, speed); // 米 → 秒（按当前速度折算）
      pace = lead >= 0 ? ' · 领先 ' + lead.toFixed(1) + 's' : ' · 落后 ' + (-lead).toFixed(1) + 's';
    }
    const sub = '体力 ' + Math.round(s.stamina) + ' · 距终点 ' + Math.max(0, this.finishS - s.s).toFixed(0) + 'm'
      + ' · 完美 ' + s.perfects + ' · 撞栏 ' + s.hits + pace;
    if (force || this._hudL1.textContent !== txt) this._hudL1.textContent = txt;
    if (force || this._hudL2.textContent !== sub) this._hudL2.textContent = sub;
    this._hudFill.style.width = (s.stamina / SPRINT.STAMINA_MAX * 100).toFixed(1) + '%';
    this._hudFill.style.background = s.exhausted ? 'var(--kui-danger)' : (s.sprinting ? 'var(--kui-warn)' : 'var(--kui-ok)');
  }

  // ---------- 提示条 ----------
  _toast(text) {
    if (this.game && this.game._toast) this.game._toast(text);
  }
}

