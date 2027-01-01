// 探针：跨年晚会 GalaShow 的逻辑验证（Node 下跑，mock 浏览器全局 + three 的 DOM 依赖）。
// 验证点：
//   1. 节目单时间轴：programAt 在每个节目区间给出正确节目，休息区返回 null
//   2. galaStartMs：20:00 前进入 = 今晚 20:00；散场后 = 明晚 20:00
//   3. 烟花编码：花色/数字编号经服务端钳制（x/z ±1000, y -100~300, dx/dy/dz ±1）后仍可还原
//   4. 轮值：N 个玩家时每个放花点恰好一人负责，合起来完整一套
//   5. 串联：setStage → update 若干帧不抛错；倒数 10→0 共 11 朵；未开场时灯条不亮
// 用法：node tools/probe-gala.mjs
import { readFileSync } from 'node:fs';
import * as THREE from 'three';

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ok   ' + msg); }
  else { fail++; console.log('  FAIL ' + msg); }
}

// ---- mock 浏览器环境（PlayerModel / Fireworks 在构造时用到 document / window）----
const canvasStub = () => ({
  width: 0, height: 0, style: {},
  getContext: () => ({
    fillRect() {}, clearRect() {}, beginPath() {}, fill() {}, fillText() {},
    roundRect() {}, moveTo() {}, lineTo() {},
    createRadialGradient: () => ({ addColorStop() {} }),
    set fillStyle(v) {}, set font(v) {}, set textAlign(v) {}, set textBaseline(v) {}, set strokeStyle(v) {},
  }),
  addEventListener() {},
  querySelector: () => ({ style: {}, addEventListener() {}, textContent: '' }),
});
globalThis.document = { createElement: () => canvasStub(), body: { appendChild() {} } };
globalThis.window = { location: { search: '' }, addEventListener() {} };
globalThis.performance = globalThis.performance || { now: () => Date.now() };

// ---- 动态 import 被测模块 ----
const { GALA_PROGRAM, FLOWER_SCHEMES, programAt, galaStartMs } = await import('../src/world/GalaShow.js');
const { clampScheme } = await import('../src/world/Fireworks.js');

console.log('[1] 节目单时间轴');
ok(GALA_PROGRAM.length === 9, '节目单 9 项');
let lastEnd = 0, contiguous = true;
for (const p of GALA_PROGRAM) {
  if (p.at !== lastEnd) contiguous = false;
  lastEnd = p.at + p.dur;
}
ok(contiguous, '节目首尾相接无空洞（at == 上一项 at+dur）');
const LEN = lastEnd;
ok(programAt(0).prog.id === 'open', 't=0 → 开场舞');
ok(programAt(19.9).prog.id === 'open', 't=19.9 仍是开场舞');
ok(programAt(20).prog.id === 'host1', 't=20 切到主持');
ok(programAt(LEN - 0.01).prog.id === 'finale', '最后一秒是压轴');
ok(programAt(LEN + 1) === null, '散场后返回 null（休息区）');
{
  let covered = 0;
  for (const p of GALA_PROGRAM) covered += p.dur;
  ok(covered === LEN, '节目时长之和 == 总长 ' + LEN);
}
{
  const cd = GALA_PROGRAM.find((p) => p.id === 'cd');
  ok(cd.kind === 'countdown' && cd.dur >= 12, '倒数节目时长 >= 12s（10..0 共 11 朵 + 余量）');
}

console.log('[2] 开场时刻 galaStartMs');
{
  const d1 = new Date(2026, 1, 16, 10, 0, 0);     // 除夕当天上午
  const ms1 = galaStartMs(d1);
  const e1 = new Date(ms1);
  ok(e1.getHours() === 20 && e1.getMinutes() === 0 && e1.getDate() === 16, '上午进入 → 当天 20:00');
  const d2 = new Date(2026, 1, 16, 21, 30, 0);    // 当晚演出中
  const ms2 = galaStartMs(d2);
  ok(new Date(ms2).getDate() === 16 && new Date(ms2).getHours() === 20, '演出中进入 → 当天 20:00（时间轴循环，从中段开始）');
  const d4 = new Date(2026, 1, 17, 1, 0, 0);     // 跨午夜到次日凌晨
  const ms4 = galaStartMs(d4);
  ok(new Date(ms4).getDate() === 16 && new Date(ms4).getHours() === 20, '凌晨 1 点进入 → 昨天 20:00（跨年夜继续演）');
  const d3 = new Date(2026, 1, 17, 12, 0, 0);    // 第二天中午（完全散场）
  const ms3 = galaStartMs(d3);
  ok(new Date(ms3).getDate() === 17 && new Date(ms3).getHours() === 20, '次日中午进入 → 当天 20:00（下一场）');
}

console.log('[3] 烟花编码经服务端钳制后可还原');
{
  // 服务端 index.js 的钳制规则（原样复刻）
  const server = (msg) => {
    const n = (v, d, lo, hi) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
    return {
      x: n(msg.x, 0, -1000, 1000), y: n(msg.y, 0, -100, 300), z: n(msg.z, 0, -1000, 1000),
      dx: n(msg.dx, 0, -1, 1), dy: n(msg.dy, 0, -1, 1), dz: n(msg.dz, -1, -1, 1),
    };
  };
  // 花色编号 0..5 → y = 1..6
  let allOk = true;
  for (let i = 0; i < FLOWER_SCHEMES.length; i++) {
    const out = server({ x: 35.5, y: 1 + i, z: -60.25 });
    const idx = Math.max(0, Math.floor(out.y - 1));
    if (idx !== i) allOk = false;
  }
  ok(allOk, '6 种花色编号经钳制后全部正确还原（y=1..6）');
  // 数字 0..9 → y = 100..109
  let digitsOk = true;
  for (let d = 0; d <= 9; d++) {
    const out = server({ x: 0, y: 100 + d, z: 0 });
    const got = Math.max(0, Math.min(9, Math.floor(out.y - 100)));
    if (got !== d) digitsOk = false;
  }
  ok(digitsOk, '数字 0..9 经钳制后全部正确还原（y=100..109）');
  // 反例：若用 dx 传编号会被截断（证明编码选择是必要的）
  const bad = server({ dx: 4 }).dx;
  ok(bad === 1, '反例：编号放 dx 会被截成 1（所以必须走 y）');
}

console.log('[4] 联机轮值：每个放花点恰好一人广播');
{
  const players = ['p-a', 'p-b', 'p-c'];
  // 复刻 myTurn：ids 排序后 seed % len
  const myTurn = (seed, me) => {
    const ids = players.slice().sort();
    return ids[seed % ids.length] === me;
  };
  const seeds = [];
  for (let round = 0; round < 2; round++) for (let n = 0; n < 12; n++) seeds.push(round * 1000 + 100 + n);
  let total = 0;
  for (const s of seeds) {
    const n = players.filter((p) => myTurn(s, p)).length;
    if (n !== 1) { fail++; console.log('  FAIL seed ' + s + ' 有 ' + n + ' 人负责'); }
    else total++;
  }
  pass++;
  console.log('  ok   ' + seeds.length + ' 个放花点每个恰好 1 人负责');
  const mine = seeds.filter((s) => myTurn(s, 'p-a')).length;
  ok(mine > 0 && mine < seeds.length, '每人分到一部分（p-a 分到 ' + mine + '/' + seeds.length + '）');
}

console.log('[5] 串联：setStage → start → update（时钟按帧推进）');
{
  const scene = new THREE.Scene();
  const { createGalaShow } = await import('../src/world/GalaShow.js');
  const T0 = new Date(2026, 1, 16, 20, 0, 0).getTime();
  let clock = T0 - 3600_000;                   // 19:00：未开场
  let peers = [];
  const sent = [];
  const local = [];
  const fakeFw = () => ({
    launch(x, y, z, scheme, grid) { local.push({ x, y, z, scheme, grid }); },
    update() {}, setEnabled() {}, setPixelRatio() {}, dispose() {},
  });
  const g = createGalaShow({
    scene, getPlayer: () => ({ x: 30, z: -50 }),
    onToast: () => {}, sendToy: (ev, info) => sent.push({ ev, ...info }),
    getSelfId: () => 'me', getPeers: () => peers, now: () => clock, fireworks: fakeFw,
  });
  // 按 60fps 推进 secs 秒（时钟与 update 同步步进）
  const run = (secs) => { const n = Math.round(secs * 60); for (let i = 0; i < n; i++) { g.update(1 / 60); clock += 1000 / 60; } };
  let threw = null;
  try {
    g.setStage(30, -50, 0);
    ok(g.isActive() && !g.isOnAir(), '19:00 setStage 后已排期但未开场');
    ok(g.status().startsIn === 3600, 'status().startsIn = 3600（距开场 1 小时）：实际 ' + g.status().startsIn);
    ok(g.isNear(30, -50) && !g.isNear(30, -20), '入场半径判定：中心在内，30m 外不在');
    run(1);
    ok(sent.length === 0 && local.length === 0, '未开场 1s：不放花、不广播');
    // 跳到烟花秀中段（t = 61s）
    clock = T0 + 61000;
    local.length = 0;
    run(5);
    ok(local.length >= 2 && local.length <= 3, '单人时烟花秀 5s 内本地放 2~3 朵（间隔 2.2s）：实际 ' + local.length);
    ok(sent.length === 0, '单人时不发广播（省一次回包）');
    ok(g.status().onAir && g.status().title.indexOf('烟花') >= 0, 'status() 报告正在演烟花秀');
    // 时间轴跳变不风暴：从节目开头跳到结尾前 0.5s，只能放 1 朵
    clock = T0 + 83500; local.length = 0;      // fw1 = 60..84
    run(0.5);
    ok(local.length <= 1, '时间轴跳到节目末尾不追赶风暴（0.5s 内 <=1 朵）：实际 ' + local.length);
    // 拜年互动：有同伴 → 广播
    peers = ['p-b'];
    clock = T0 + 90000; local.length = 0; sent.length = 0;
    run(0.1);
    g.interact();
    ok(sent.length === 1 && sent[0].ev === 'firework' && sent[0].id === 'gala', '拜年：发出 1 条 firework 广播');
    ok(sent[0].y >= 1 && sent[0].y <= 6, '广播编码 y = 花色编号+1（服务端范围内）');
    ok(Math.hypot(sent[0].x - 30, sent[0].z + 50) > 8, '拜年烟花发射点在舞台台前外侧');
    // 远端回包
    local.length = 0;
    ok(g.onRemote({ ev: 'firework', id: 'gala', owner: 'p-b', x: 5, y: 3, z: 7 }) === true, 'onRemote 接收花色烟花回包');
    ok(g.onRemote({ ev: 'firework', id: 'gala', owner: 'p-b', x: 5, y: 104, z: 7 }) === true, 'onRemote 接收数字烟花回包');
    ok(local.length === 2 && !local[0].grid && local[1].grid, '远端两朵都已本地复现（第 2 朵带数字点阵）');
    local.length = 0;
    g.onRemote({ ev: 'firework', id: 'gala', owner: 'me', x: 1, y: 1, z: 1 });
    ok(local.length === 0, '自己发的回包跳过（不重复放）');
    ok(g.onRemote({ ev: 'fish', id: 'x' }) === false, '非晚会包交给其它处理器（返回 false）');
    ok(g.onRemote({ ev: 'firework', id: 'some-tube', owner: 'p-b' }) === false, '普通烟花筒的包不归晚会管（id 不是 gala）');
  } catch (e) {
    threw = e;
  }
  ok(threw === null, '串联过程不抛错' + (threw ? '：' + threw.message : ''));
  if (threw) console.log(threw.stack);
}

console.log('[6] 跨年倒数 10→0 共 11 朵数字烟花，顺序严格');
{
  const scene = new THREE.Scene();
  const { createGalaShow } = await import('../src/world/GalaShow.js');
  const { DIGITS } = await import('../src/world/Fireworks.js');
  let clock = 0;
  const launches = [];
  const fakeFw = () => ({
    launch(x, y, z, scheme, grid) { launches.push({ x, y, z, scheme, grid }); },
    update() {}, setEnabled() {}, setPixelRatio() {}, dispose() {},
  });
  const g = createGalaShow({
    scene, getPlayer: () => null, now: () => clock, fireworks: fakeFw,
    sendToy: () => {}, getSelfId: () => 'me', getPeers: () => [],
  });
  g.setStage(0, 0, 0);
  g.start(0);
  const cd = GALA_PROGRAM.find((p) => p.id === 'cd');
  const run = (secs) => { const n = Math.round(secs * 60); for (let i = 0; i < n; i++) { g.update(1 / 60); clock += 1000 / 60; } };
  let throws = null;
  try {
    clock = (cd.at - 1) * 1000; launches.length = 0;
    run(cd.dur + 1);
  } catch (e) { throws = e; }
  ok(throws === null, '倒数节目全程 update 不抛错' + (throws ? '：' + throws.message : ''));
  const digits = launches.filter((l) => l.grid);
  // 11 拍：「10」= 两朵并排（1、0），之后 9..0 各一朵 → 共 12 次 launch
  ok(digits.length === 12, '倒数共 12 次 launch（「10」两朵 + 9..0 各一朵）：实际 ' + digits.length);
  const seq = digits.map((l) => DIGITS.indexOf(l.grid));
  ok(seq.join(',') === '1,0,9,8,7,6,5,4,3,2,1,0', '数字顺序严格为 [1,0]=10,9,8,…,1,0：实际 ' + seq.join(','));
  ok(digits.every((l) => Number.isFinite(l.x) && Number.isFinite(l.z)), '每朵数字烟花坐标有限');
  ok(digits.every((l) => l.z < -7), '数字烟花从舞台正前方升空（z < -STAGE_D）');
  ok(digits[0].x < digits[1].x - 4, '「10」的两朵左右并排（1 在左、0 在右，间距 > 4m）');
  // 中途进入倒数节目：从当前拍开始，不补放
  clock = (cd.at + 5.5) * 1000; launches.length = 0; g.stop(); g.start(0);
  run(2);
  const d2 = launches.filter((l) => l.grid).map((l) => DIGITS.indexOf(l.grid));
  // 第 5.5 秒进入：beat = floor(5.5-1) = 4 → 立即放当前拍数字 6（不补放已错过的 10..7），随后 5、4
  ok(d2.join(',') === '6,5,4', '中途进入倒数（第 5.5 秒）：从当前拍数字 6 开始数，不补放 10..7：实际 ' + d2.join(','));
  // 数完之后不再重复放
  clock = (cd.at + 14) * 1000; launches.length = 0;
  run(8);
  ok(launches.filter((l) => l.grid).length === 0, '倒数数完（11 拍后）不再重复放');
}

console.log('[7] 花色表与 clampScheme 兼容');
{
  let allValid = true;
  for (const s of FLOWER_SCHEMES) {
    const c = clampScheme(s);
    if (c.n !== s.n || c.h !== s.h || c.r !== s.r || c.shape !== s.shape) allValid = false;
  }
  ok(allValid, '花色表 6 项全部在 clampScheme 范围内（不会被改值）');
  const shapes = new Set(FLOWER_SCHEMES.map((s) => s.shape));
  ok(shapes.size === 5, '花色表覆盖 5 种形状（sphere/ring/heart/star/chun）');
}

console.log('[8] 源码静态断言（防静默失效）');
{
  const src = readFileSync(new URL('../src/world/GalaShow.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  ok(!/catch\s*\([^)]*\)\s*\{\s*\}/.test(src), '无空 catch');
  ok(!/dx:\s*idx|dy:\s*1,\s*dz/.test(src), '编号不再走 dx/dy（已被钳制问题修正）');
  ok(src.includes("now = opts.now || (() => Date.now())"), '时间基准是 Date.now（跨客户端一致）');
  ok(src.includes('Date.now') || src.includes('new Date'), '有真实墙钟依赖');
}

console.log('\nRESULT: ' + (fail === 0 ? 'ALL OK' : 'FAILED') + ' (' + pass + ' passed, ' + fail + ' failed)');
process.exit(fail === 0 ? 0 : 1);
