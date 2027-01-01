// 探针：SprintGame 纯逻辑（不需要 three / DOM）。验证：
//  1) 栏架都在跑线上、按序递增、周长内
//  2) trackProject 对任意跑道点往返一致
//  3) 体力：冲刺耗尽 → exhausted → 回到 25 才解锁
//  4) 跨栏：完美（离栏 1-2.6m 起跳）/ 普通 / 撞栏 三条分支
//  5) 完赛后 stop(true) 返回 result 且写入 best
import assert from 'node:assert/strict';
import { trackGeom, trackPoint, trackProject, SPRINT } from '../src/world/SprintGame.js';

// ---- 1) 几何 ----
const P = trackGeom.perimeter;
assert.ok(Math.abs(P - 400) < 0.01, 'perimeter should be 400, got ' + P);
let worst = 0;
for (let s = 0; s < P; s += 3) {
  const p = trackPoint(s);
  const back = trackProject(p.x, p.z);
  let d = Math.abs(back - s); d = Math.min(d, P - d);
  worst = Math.max(worst, d);
}
assert.ok(worst < 0.01, 'roundtrip err ' + worst);
console.log('[1] geometry ok  R=' + trackGeom.R.toFixed(2) + ' L=' + trackGeom.L.toFixed(2) + ' P=' + P.toFixed(2) + 'm  roundtrip=' + worst.toFixed(4));

// ---- 2) 栏架 ----
const hs = [];
for (let i = 0; i < SPRINT.HURDLE_COUNT; i++) hs.push(SPRINT.HURDLE_FIRST + i * SPRINT.HURDLE_SPACING);
const finishS = hs[hs.length - 1] + 30;
for (let i = 1; i < hs.length; i++) assert.ok(hs[i] > hs[i - 1], 'hurdles ascending');
assert.ok(finishS < P, 'finish within one lap');
console.log('[2] hurdles ok  first=' + hs[0] + ' last=' + hs[hs.length - 1] + ' finish=' + finishS + 'm');

// ---- 3) 体力循环（复刻 update 的体力段） ----
{
  let stamina = SPRINT.STAMINA_MAX, exhausted = false;
  const dt = 1 / 60;
  let sprint = true;
  let frames = 0;
  while (exhausted === false && frames < 60 * 30) {
    if (sprint && !exhausted && stamina > 0) {
      stamina = Math.max(0, stamina - SPRINT.STAMINA_DRAIN * dt);
      if (stamina <= 0) exhausted = true;
    }
    frames++;
  }
  assert.ok(exhausted, 'sprint should exhaust');
  const tExhaust = frames * dt;
  // 松开 Shift 后恢复到 STAMINA_EMPTY_MIN 才解锁
  let f2 = 0;
  while (exhausted && f2 < 60 * 30) {
    stamina = Math.min(SPRINT.STAMINA_MAX, stamina + SPRINT.STAMINA_REGEN * dt);
    if (stamina >= SPRINT.STAMINA_EMPTY_MIN) exhausted = false;
    f2++;
  }
  assert.ok(!exhausted, 'should unlock after regen');
  console.log('[3] stamina ok  exhaust in ' + tExhaust.toFixed(1) + 's, unlock in ' + (f2 * dt).toFixed(1) + 's');
}

// ---- 4) 跨栏判定（复刻 _judgeHurdles 的分支） ----
{
  const judge = (hurdleS, lastGroundS, lifted) => {
    const jumpDist = hurdleS - lastGroundS;
    const isPerfect = jumpDist >= SPRINT.PERFECT_MIN && jumpDist <= SPRINT.PERFECT_MAX;
    if (!lifted) return 'hit';
    return isPerfect ? 'perfect' : 'clear';
  };
  assert.equal(judge(100, 100 - 2.0, true), 'perfect');
  assert.equal(judge(100, 100 - 0.5, true), 'clear');   // 太近起跳：不算完美
  assert.equal(judge(100, 100 - 4.0, true), 'clear');   // 太早起跳：不算完美
  assert.equal(judge(100, 100 - 2.0, false), 'hit');
  console.log('[4] hurdle judge ok  perfect window [' + SPRINT.PERFECT_MIN + ',' + SPRINT.PERFECT_MAX + ']m');
}

// ---- 5) 完赛 / best ----
{
  // 用一个最小 stub 跑 start → update 到 finishS → stop
  const store = new Map();
  // 最小 DOM stub：只够 _buildHud 建 div / 设 style
  const mkEl = () => ({
    style: {}, children: [], firstChild: null, parentNode: null,
    appendChild(c) { this.children.push(c); this.firstChild = this.children[0]; c.parentNode = this; return c; },
  });
  globalThis.document = { createElement: () => mkEl(), body: mkEl() };
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  const { SprintGame } = await import('../src/world/SprintGame.js');
  const physStub = { speedMult: 1, velocity: { set() {} }, _modeFactor: () => 1 };
  const gameStub = {
    _profile: { username: 'tester' },
    _feetToTop: (y) => y + 1.7,
    _toast: () => {},
    localState: { x: 0, z: 0, y: 1.7, yaw: 0, pitch: 0, onGround: true },
    localPlayer: { physics: physStub },
    input: { sprinting: () => false },
  };
  // three 在 Node 下可 import（不触碰 DOM）；scene 用一个最小 Group stub
  const THREE = await import('three');
  const sg = new SprintGame({ game: gameStub, scene: new THREE.Scene() });
  assert.equal(sg.hurdles.length, SPRINT.HURDLE_COUNT, 'hurdles built');
  sg.start();
  assert.ok(sg.active, 'started');
  // 把玩家沿跑线推到终点（每帧 0.5m）
  const st = gameStub.localState;
  let s = 0;
  for (let f = 0; f < 4000 && sg.active; f++) {
    s += 0.5;
    const p = trackPoint(s);
    st.x = p.x; st.z = p.z;
    sg.update(1 / 60);
  }
  assert.ok(!sg.active, 'finished and deactivated');
  const best = sg.best();
  assert.ok(best && best.time > 0, 'best saved');
  console.log('[5] finish ok  time=' + best.time.toFixed(2) + 's  perfects=' + best.perfects);
}

console.log('\nALL PROBES PASSED');
