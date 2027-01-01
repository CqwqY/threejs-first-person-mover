// 除夕跨年晚会：节目单时间轴 + 舞台区 + 舞者（复用 student.glb 骨骼动画）+ 烟花倒计时。
//
// 时间轴按**真实墙钟**驱动（Date.now），节目单是「相对开场时刻的偏移表」：
//   开场时刻是全服统一的绝对时间（默认「今晚 20:00」，见 galaStartMs），所以同房所有玩家
//   看到的是同一幕 —— 节目进度不需要联机同步，烟花轮值也才能精确不重复。
//   时间轴循环：节目 210 秒 + 中场休息 60 秒，整晚任何时候进来都能看到节目。
//
// 舞者：createPlayerModel + student.glb 的骨骼动画，走位速度由 tickPlayerModels 按帧间位移自动驱动
//   （静止 = Idle，走位 = Walk/Run）。不进物理、不进玩家管理器，纯装饰体。
//
// 联机：烟花走 t:'toy' ev:'firework'（服务端白名单已含，不用改服务端）。
//   广播包 x/z = 发射点世界坐标，y = 编码（1+花色编号 | 100+数字），owner = 发射者。
//   每个放花点只由一人广播（按同房 id 排序轮值），其它人收到后本地复现；单人时不广播。
//
// 性能：不加任何光源（像素着色是本项目唯一瓶颈）；舞台灯条用 MeshBasicMaterial 自发光；
//   舞者 6 名；烟花单 Points（Fireworks.js，1020 粒子池，1 个 draw call）。
import * as THREE from 'three';
import { createPlayerModel } from '../player/PlayerModel.js';
import { createFireworks, DIGITS } from './Fireworks.js';

const DEG = Math.PI / 180;
const REPEAT_GAP = 60;        // 中场休息（秒）
const DANCER_N = 6;           // 舞者人数
export const STAGE_W = 12;    // 舞台半宽（米，沿 X）
export const STAGE_D = 7;     // 舞台半深（米，沿 Z）
const JOIN_R = 10;            // 玩家入场半径（米，到舞台中心）
const FW_GAP = 2.2;           // 烟花秀放花间隔（秒）

// 节目单：at = 相对开场的秒数，dur = 时长（秒）。首尾相接。
// kind：dance 舞蹈 | host 主持 | firework 烟花秀 | countdown 跨年倒数
export const GALA_PROGRAM = [
  { id: 'open', at: 0, dur: 20, kind: 'dance', title: '开场舞《新春乐》' },
  { id: 'host1', at: 20, dur: 16, kind: 'host', title: '主持人新春致辞' },
  { id: 'dance2', at: 36, dur: 24, kind: 'dance', title: '群舞《恭喜发财》' },
  { id: 'fw1', at: 60, dur: 24, kind: 'firework', title: '烟花秀（上）' },
  { id: 'dance3', at: 84, dur: 24, kind: 'dance', title: '灯笼舞' },
  { id: 'host2', at: 108, dur: 16, kind: 'host', title: '互动：大家新年好' },
  { id: 'fw2', at: 124, dur: 24, kind: 'firework', title: '烟花秀（下）' },
  { id: 'cd', at: 148, dur: 22, kind: 'countdown', title: '跨年倒计时 10·9·8…' },
  { id: 'finale', at: 170, dur: 40, kind: 'firework', title: '压轴烟花《春》' },
];
export const PROGRAM_LEN = 210;   // 最后一项结束的秒数（170 + 40）
const TOTAL = PROGRAM_LEN + REPEAT_GAP;

// 舞者队形：相对舞台中心的归一化偏移 [x, z]（分别乘 STAGE_W / STAGE_D），-Z 是台前。
const LINE_UP = [[-0.75, 0.55], [-0.45, 0.55], [-0.15, 0.55], [0.15, 0.55], [0.45, 0.55], [0.75, 0.55]];
const FORMATIONS = {
  lineup: LINE_UP,
  open: [[0, -0.25], [-0.6, 0.05], [0.6, 0.05], [-0.35, 0.4], [0.35, 0.4], [0, 0.7]],
  dance2: [[-0.7, 0], [0.7, 0], [-0.4, 0.45], [0.4, 0.45], [-0.15, -0.3], [0.15, -0.3]],
  dance3: [[-0.8, 0.3], [-0.4, -0.2], [0, 0.6], [0.4, -0.2], [0.8, 0.3], [0, 0]],
  host1: LINE_UP, host2: LINE_UP,
  fw1: LINE_UP, fw2: LINE_UP, cd: LINE_UP,
  finale: [[-0.6, 0.2], [0.6, 0.2], [-0.3, 0.5], [0.3, 0.5], [-0.1, -0.1], [0.1, -0.1]],
};

// 烟花发射点（舞台局部坐标 [x, z]）：普通烟花秀在舞台两侧外放，压轴从舞台后方升空。
const FW_SPOTS_SIDE = [[-STAGE_W - 6, -STAGE_D - 4], [STAGE_W + 6, -STAGE_D - 4],
  [-STAGE_W - 10, -STAGE_D + 4], [STAGE_W + 10, -STAGE_D + 4]];
const FW_SPOTS_BACK = [[-8, STAGE_D + 8], [8, STAGE_D + 8], [0, STAGE_D + 14]];

// 花色表（纯数据）：idx 与广播编码 y-1 对应，各端按同一张表复现。
export const FLOWER_SCHEMES = [
  { h: 20, r: 4.2, n: 140, c1: '#ff4a3c', c2: '#ffd24a', shape: 'sphere', life: 2.4 },
  { h: 24, r: 3.4, n: 120, c1: '#ff7a2a', c2: '#fff0a0', shape: 'ring', life: 2.2 },
  { h: 18, r: 3.6, n: 130, c1: '#ff3d7f', c2: '#ffe6f0', shape: 'heart', life: 2.6 },
  { h: 26, r: 3.8, n: 140, c1: '#ffd24a', c2: '#ff9a3c', shape: 'star', life: 2.3 },
  { h: 22, r: 4.6, n: 150, c1: '#ff5533', c2: '#ffd24a', shape: 'chun', life: 2.8 },
  { h: 16, r: 3.0, n: 110, c1: '#ff2a2a', c2: '#ffffff', shape: 'sphere', life: 2.0 },
];
// 数字烟花（跨年倒数）：白金色、不二段爆、低重力，形状由 DIGITS[d] 点阵给出
const DIGIT_SCHEME = { h: 22, r: 5, n: 150, c1: '#ffffff', c2: '#ffd24a', shape: 'sphere', trail: false, second: false, g: 0.12, life: 2.6 };

// 把时间轴秒数转成「节目序号 + 节目内偏移」；不在任何节目内返回 null
export function programAt(t) {
  for (let i = 0; i < GALA_PROGRAM.length; i++) {
    const p = GALA_PROGRAM[i];
    if (t >= p.at && t < p.at + p.dur) return { idx: i, prog: p, local: t - p.at };
  }
  return null;
}

// 跨年晚会开场时刻（绝对时间，Date.now 基准）：默认「最近的 20:00」。
//   时间轴循环，所以整晚任何时候进来都能看到节目：
//     · 20:00 之后（含跨午夜到次日清晨）→ 当天 20:00（凌晨 0~6 点 = 昨天 20:00）
//     · 20:00 之前 → 当天 20:00（倒计时等待开场）
export function galaStartMs(date = new Date()) {
  const d = new Date(date.getTime());
  d.setHours(20, 0, 0, 0);
  if (date.getHours() < 6) d.setDate(d.getDate() - 1);
  return d.getTime();
}

// 字符串 → 稳定的 32 位哈希（调试用：查看轮值分布）
export function hash32(s) {
  let h = 2166136261 >>> 0;
  const str = String(s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function createGalaShow(opts = {}) {
  const scene = opts.scene;
  const getPlayer = opts.getPlayer || (() => null);
  const onToast = opts.onToast || (() => {});
  const sendToy = opts.sendToy || (() => {});
  const getSelfId = opts.getSelfId || (() => '');
  const getPeers = opts.getPeers || (() => []);       // 同房其他玩家 id（不含自己）
  // 时间基准：用 Date.now()（真实墙钟）。开场时刻要跨客户端一致（全服同一场晚会），
  //   只有墙钟在所有机器上指向同一刻；performance.now() 各机基准不同，不能用。
  const now = opts.now || (() => Date.now());
  // opts.fireworks：可注入的烟花工厂（探针用它数 launch 调用）；默认走 Fireworks.js
  const fireworksFactory = opts.fireworks || createFireworks;

  const group = new THREE.Group();
  group.name = 'gala';
  group.visible = false;
  scene.add(group);

  // 舞台灯条：台前一条横向 + 两侧竖柱。MeshBasicMaterial 自发光，不占光照预算。
  const barMat = new THREE.MeshBasicMaterial({ color: 0xffd9a0 });
  const bars = [];
  function addBar(w, h, x, y, z) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.14), barMat);
    m.position.set(x, y, z);
    group.add(m);
    bars.push(m);
    return m;
  }
  addBar(STAGE_W * 2 - 0.6, 0.12, 0, 0.1, -STAGE_D);
  addBar(0.14, 4.4, -STAGE_W + 0.1, 2.2, -STAGE_D + 0.1);
  addBar(0.14, 4.4, STAGE_W - 0.1, 2.2, -STAGE_D + 0.1);
  // 舞台台面：0.3m 高的矮台，观众能看出「台」和「场地」的分界
  const deck = new THREE.Mesh(
    new THREE.BoxGeometry(STAGE_W * 2, 0.3, STAGE_D * 2),
    new THREE.MeshStandardMaterial({ color: 0x8c1d1d, roughness: 0.75 }),
  );
  deck.position.y = 0.15;
  deck.receiveShadow = true;
  group.add(deck);

  // ---- 状态 ----
  let stage = null;            // { x, z, rotY } 舞台中心（世界坐标）与朝向（度）
  let fw = null;               // 烟花系统（延迟到 setStage 才建）
  let t0 = 0;                  // 本轮开场时刻（毫秒，Date.now 基准）
  let started = false;
  let curIdx = -1;             // 当前节目序号；-2 = 未开场列队，-1 = 中场休息列队
  let curLocal = 0;
  let nextFw = -1;             // 烟花秀下一次放花的**时间轴秒数**
  let cdBeat = -1;             // 跨年倒数已放到的拍号（-1 = 本节目还没放）
  const dancers = [];
  let host = null;
  let hint = '';
  const _v = new THREE.Vector3();

  // 时间轴秒数。开场前为负（= 距开场还有几秒）；开场后循环（节目 + 休息）。
  function clock() {
    if (!started) return 0;
    return (now() - t0) / 1000;
  }
  // 开场后的时间轴位置（循环内），未开场返回 -1
  function showTime() {
    const t = clock();
    return started && t >= 0 ? t % TOTAL : -1;
  }

  function setStage(x, z, rotYDeg) {
    stage = { x: x || 0, z: z || 0, rotY: Number.isFinite(rotYDeg) ? rotYDeg : 0 };
    group.position.set(stage.x, 0, stage.z);
    group.rotation.y = stage.rotY * DEG;
    if (!fw) {
      fw = fireworksFactory(scene, opts.sfx ? { sfx: opts.sfx } : undefined);
      if (opts.renderer && opts.renderer.getPixelRatio && fw.setPixelRatio) {
        fw.setPixelRatio(opts.renderer.getPixelRatio());
      }
    }
    if (!host) {
      host = createPlayerModel('晚会主持', 'girl', '#ffffff');
      host.position.set(0, 0.3, STAGE_D - 1.6);      // 台上后排居中
      host.rotation.y = Math.PI;                       // 面朝观众（-Z）
      group.add(host);
    }
    if (dancers.length === 0) {
      for (let i = 0; i < DANCER_N; i++) {
        const m = createPlayerModel('', 'boy', '#ffd166');
        m.position.set((i - (DANCER_N - 1) / 2) * 1.6, 0.3, STAGE_D - 1.6);
        group.add(m);
        dancers.push({ model: m, tx: m.position.x, tz: m.position.z });
      }
    }
    group.visible = true;
    // 一进有告示牌的地图就排期「今晚 20:00」开场（全服同一绝对时刻 ⇒ 时间轴一致）。
    // 调试参数 ?gala=now 立即开演；?gala=<秒> 把时间轴拨到第 N 秒。
    if (!started) {
      let q = '';
      try { q = String(new URLSearchParams(window.location.search).get('gala') || ''); } catch (e) { /* 无 URL 环境 */ }
      if (q === 'now') start();
      else if (q && Number.isFinite(+q)) start(now() - (+q) * 1000);
      else start(galaStartMs(new Date(now())));
    }
  }

  // 该地图不办晚会：停演并整组隐藏（舞者/主持人的模型保留在内存里，下次有告示牌的地图直接复用）
  function clearStage() {
    stop();
    stage = null;
    group.visible = false;
    hint = '';
  }

  // 开场。atMs = **绝对开场时刻**（Date.now 基准的毫秒）：全服同一场晚会时所有客户端传同一个值；
  //   不传 = 以「现在」开场（单人预览 / 手动开演）。
  function start(atMs) {
    t0 = Number.isFinite(atMs) ? atMs : now();
    started = true;
    curIdx = -1;
    nextFw = -1;
    cdBeat = -1;
  }
  function stop() {
    started = false;
    curIdx = -1;
    hint = '';
    // 关-开一次 = 清掉在空的烟花（setEnabled(false) 会把粒子池全部归零）
    if (fw) { fw.setEnabled(false); fw.setEnabled(true); }
  }

  // 换队形：舞者目标点 = 队形偏移 × 舞台尺寸（group 局部坐标，y 在台面上）
  function applyFormation(id) {
    const f = FORMATIONS[id] || LINE_UP;
    for (let i = 0; i < dancers.length; i++) {
      const o = f[i % f.length];
      dancers[i].tx = o[0] * STAGE_W;
      dancers[i].tz = o[1] * STAGE_D;
    }
  }

  // 舞台局部坐标 → 世界坐标（舞台只做 0/90/180/270 度摆放；rotY 为度）
  function toWorld(lx, lz, out) {
    const c = Math.cos(stage.rotY * DEG), s = Math.sin(stage.rotY * DEG);
    out.set(stage.x + lx * c + lz * s, 0, stage.z - lx * s + lz * c);
    return out;
  }

  // 发一朵普通花色烟花。
  // ⚠ 广播包字段范围受服务端钳制：dx/dy/dz 只允许 [-1, 1]，x/z 允许 ±1000，y 允许 [-100, 300]。
  //   花色/数字编号**必须走 y**（放 dx/dy/dz 会被截成 -1/0/1，远端全放成同一朵花）。
  //   编码：y = 1 + 花色编号（1~6）| y = 100 + 数字（100~109，数字烟花）。
  function fireFlower(lx, lz, idx, broadcast) {
    if (!stage) return;
    toWorld(lx, lz, _v);
    const i = ((idx % FLOWER_SCHEMES.length) + FLOWER_SCHEMES.length) % FLOWER_SCHEMES.length;
    if (fw) fw.launch(_v.x, 0, _v.z, FLOWER_SCHEMES[i]);
    if (broadcast && sendToy && getPeers().length > 0) {
      sendToy('firework', { id: 'gala', on: 1, owner: getSelfId(), x: _v.x, y: 1 + i, z: _v.z });
    }
  }

  // 远端烟花广播：别人放的，本地复现（自己发的服务端也会回一份，跳过）
  function onRemote(msg) {
    if (!msg || msg.ev !== 'firework' || msg.id !== 'gala') return false;
    if (msg.owner && msg.owner === getSelfId()) return true;
    if (!fw) return true;
    const x = Number(msg.x), z = Number(msg.z), code = Number(msg.y);
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(code)) return true;
    if (code >= 100) {
      const d = Math.max(0, Math.min(9, Math.floor(code - 100)));
      fw.launch(x, 0, z, DIGIT_SCHEME, DIGITS[d]);
    } else {
      const idx = Math.max(0, Math.floor(code - 1));
      fw.launch(x, 0, z, FLOWER_SCHEMES[idx % FLOWER_SCHEMES.length]);
    }
    return true;
  }

  // 本时间轴放花点是否由我负责：按「放花序号」在同房玩家间轮值，联机时每人各放一部分，合起来正好一套。
  //   序号由「轮数 + 节目 + 节内第几朵」决定，全服时间轴一致 ⇒ 两端算出的序号相同。
  function myTurn(seed) {
    const ids = getPeers().concat([getSelfId()]).filter((s) => !!s).sort();
    if (ids.length <= 1) return true;
    return ids[seed % ids.length] === getSelfId();
  }

  // ---- 每帧 ----
  function update(dt) {
    hint = '';
    if (!stage) return;
    if (fw) fw.update(dt);
    const t = showTime();
    const onAir = t >= 0;                  // 已开场（含中场休息）
    const cur = onAir ? programAt(t) : null;
    const inProgram = !!cur;
    if (!onAir) {
      // 未开场：灯条熄灭，舞者在两侧列队待机
      for (let i = 0; i < bars.length; i++) bars[i].visible = false;
      if (curIdx !== -2) { curIdx = -2; applyFormation('lineup'); }
    } else if (cur && cur.idx !== curIdx) {
      curIdx = cur.idx;
      applyFormation(cur.prog.id);
      if (cur.prog.kind === 'firework') nextFw = -1;
      if (cur.prog.kind === 'countdown') cdBeat = -1;
    } else if (!cur && curIdx !== -1) {
      curIdx = -1;                          // 中场休息：回列队位
      applyFormation('lineup');
    }
    const prog = cur ? cur.prog : null;
    curLocal = cur ? cur.local : 0;

    // 灯条只在节目内亮；休息时间熄灭
    for (let i = 0; i < bars.length; i++) bars[i].visible = inProgram;

    // 舞者走位：朝目标点匀速插值。速度由 tickPlayerModels 按帧间位移算，自动切 Walk/Run。
    // 舞蹈类节目叠加一个绕自身目标的轻微摆动（视觉上像在跳），走位时不叠加。
    const k = Math.min(1, dt * 2.4);
    const dancing = !!prog && prog.kind === 'dance' && curLocal < prog.dur - 1.5;
    for (let i = 0; i < dancers.length; i++) {
      const d = dancers[i];
      const m = d.model;
      const px = m.position.x, pz = m.position.z;
      m.position.x += (d.tx - px) * k;
      m.position.z += (d.tz - pz) * k;
      if (dancing && Math.abs(d.tx - px) < 0.12) {
        m.position.x = d.tx + Math.sin(t * 6.2 + i * 1.1) * 0.12;
        m.position.z = d.tz + Math.cos(t * 4.6 + i * 1.7) * 0.08;
      }
      // 面朝观众（group 局部 -Z）；走位时朝移动方向
      const mdx = d.tx - px, mdz = d.tz - pz;
      const moving = Math.hypot(mdx, mdz) > 0.25;
      const wantYaw = moving ? Math.atan2(mdx, mdz) : Math.PI;
      let dy = wantYaw - m.rotation.y;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      m.rotation.y += dy * Math.min(1, dt * 5);
    }
    if (host) {
      // 主持节目：主持人走到台前中央；其它节目退回后排
      const hostFront = !!prog && prog.kind === 'host';
      const hz = hostFront ? -STAGE_D + 1.6 : STAGE_D - 1.6;
      host.position.z += (hz - host.position.z) * k;
    }
    if (!onAir) return;

    // 烟花秀：节目内每 FW_GAP 秒一朵，发射点轮流；联机时按放花点轮值广播。
    //   进入节目 / 时间轴跳变（切图、切后台回来）时放花点对齐到「当前时刻之后」的第一个节拍，
    //   绝不能从节目开头逐帧追赶（会一瞬间连放十几朵）。
    if (prog && prog.kind === 'firework') {
      const base = cur.prog.at + 1.2;
      if (nextFw < 0 || nextFw <= t - FW_GAP) {
        nextFw = base + Math.max(0, Math.ceil((t - base) / FW_GAP + 1e-6)) * FW_GAP;
      }
      if (t >= nextFw) {
        const n = Math.max(0, Math.round((nextFw - base) / FW_GAP));
        const spots = cur.prog.id === 'finale' ? FW_SPOTS_BACK : FW_SPOTS_SIDE;
        const sp = spots[n % spots.length];
        const idx = cur.prog.id === 'finale' ? 4 : (n + cur.idx) % FLOWER_SCHEMES.length;
        const round = Math.floor(clock() / TOTAL);
        fireFlower(sp[0], sp[1], idx, myTurn(round * 1000 + cur.idx * 100 + n));
        nextFw += FW_GAP;
      }
    }
    // 跨年倒数：节目开始后每 1 秒一拍，共 11 拍：10,9,8,…,1,0（「0」= 新年到）。
    //   当前拍号直接由时间 t 推导（无累加状态）：中途进来 / 切图回来都自然对齐，不会补放或重复。
    //   「10」用两朵并排的数字烟花（1 和 0）拼出来；其余数字一朵。
    if (prog && prog.kind === 'countdown') {
      const base = cur.prog.at + 1;                      // 第 0 拍（数字 10）的时刻
      const beat = Math.floor((t - base) + 1e-6);        // 当前应是第几拍（0..10），<0 还没开始
      if (beat >= 0 && beat <= 10 && beat !== cdBeat) {
        cdBeat = beat;
        const d = 10 - beat;                             // 本拍要显示的数字
        const round = Math.floor(clock() / TOTAL);
        if (fw && myTurn(round * 1000 + 500 + beat)) {
          // 数字烟花在舞台正前上空（台前 = 局部 -Z），沿台前方向左右并排
          const parts = d === 10 ? [[1, -2.6], [0, 2.6]] : [[d, 0]];   // [数字, 横向偏移]
          for (const [dig, off] of parts) {
            toWorld(off, -STAGE_D - 10, _v);
            fw.launch(_v.x, 0, _v.z, DIGIT_SCHEME, DIGITS[dig]);
            if (sendToy && getPeers().length > 0) {
              // 编码 y = 100 + 数字（见 fireFlower 的字段范围说明）；x/z 已含并排偏移
              sendToy('firework', { id: 'gala', on: 1, owner: getSelfId(), x: _v.x, y: 100 + dig, z: _v.z });
            }
          }
        }
      }
    }
  }

  function isNear(x, z) {
    if (!stage) return false;
    const px = Number.isFinite(x) ? x : (getPlayer() && getPlayer().x);
    const pz = Number.isFinite(z) ? z : (getPlayer() && getPlayer().z);
    if (!Number.isFinite(px) || !Number.isFinite(pz)) return false;
    return Math.hypot(px - stage.x, pz - stage.z) <= JOIN_R;
  }
  // 场内互动：演出中 → 拜年（放一朵烟花）
  function interact() {
    if (!stage) return false;
    if (!started) { start(); onToast('跨年晚会开始了 · 开场舞《新春乐》'); return true; }
    if (fw) fireFlower((Math.random() - 0.5) * STAGE_W * 1.4, -STAGE_D - 4, 1, true);
    onToast('新年快乐 · 恭喜发财');
    return true;
  }
  function getHint() {
    if (hint) return hint;
    if (!stage || !isNear()) return '';
    if (!started) return 'F 开场';
    return showTime() >= 0 ? 'F 拜年（放一朵烟花）' : '';
  }
  function isActive() { return started; }
  function isOnAir() { return started && showTime() >= 0; }
  // 节目单（给 HUD 用）：当前节目 / 距开场秒数 / 节目进度
  function status() {
    const t = showTime();
    const cur = t >= 0 ? programAt(t) : null;
    const raw = clock();
    return {
      scheduled: started,
      onAir: t >= 0,
      startsIn: started && raw < 0 ? Math.ceil(-raw) : 0,
      title: cur ? cur.prog.title : (started ? (raw < 0 ? '开场倒计时' : '中场休息，马上回来') : '未开场'),
      local: cur ? cur.local : 0, dur: cur ? cur.prog.dur : 0,
    };
  }

  function dispose() {
    for (const d of dancers) group.remove(d.model);
    dancers.length = 0;
    if (host) { group.remove(host); host = null; }
    if (fw) { fw.dispose(); fw = null; }
    for (const b of bars) { group.remove(b); b.geometry.dispose(); }
    bars.length = 0;
    group.remove(deck); deck.geometry.dispose(); deck.material.dispose();
    barMat.dispose();
    scene.remove(group);
    stage = null;
    started = false;
  }

  return { setStage, clearStage, start, stop, update, isNear, interact, getHint, isActive, isOnAir, onRemote, status, dispose, clock };
}
