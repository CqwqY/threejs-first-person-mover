// 合家欢交互物的程序化模型（builtin:swing / seesaw / merry / hammock / fountain / door / lightswitch / firework / portal / fishpond / arcade / chess / seesaw…）。
//
// 与 builtins.js 同一套约定：原点在地面、尺寸按米、userData.__<kind> 存运行时参数。
// 运行时逻辑（交互/同步/状态机）在 FamilyFun.js；本文件只管「长什么样」。
import * as THREE from 'three';

const M = {
  steel: () => new THREE.MeshStandardMaterial({ color: 0x8f98a3, roughness: 0.5, metalness: 0.65 }),
  wood: () => new THREE.MeshStandardMaterial({ color: 0xa9743f, roughness: 0.8 }),
  woodDark: () => new THREE.MeshStandardMaterial({ color: 0x7a5028, roughness: 0.85 }),
  plastic: (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.55 }),
  glass: () => new THREE.MeshStandardMaterial({ color: 0xa8d8ff, transparent: true, opacity: 0.3, roughness: 0.1 }),
  glow: (c) => new THREE.MeshBasicMaterial({ color: c }),
};

function shadow(g) { g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } }); }
function box(g, w, h, d, mat, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z); g.add(m); return m;
}
function cyl(g, rt, rb, h, mat, x, y, z, seg = 12) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
  m.position.set(x, y, z); g.add(m); return m;
}

// ---- 秋千（builtin:swing）----
// 局部：门架横梁 y=2.6、跨度 2.4m（沿 X）；座椅挂在原点下方，摆动沿 Z 轴。
// 运行时：座板 group（userData.__swing.seat）绕横梁 pivot 旋转，角度由 FamilyFun 积分。
export const SWING_URL = 'builtin:swing';
const _swings = [];
export function getSwings() { return _swings; }
function buildSwing() {
  const g = new THREE.Group(); g.name = '秋千';
  const st = M.steel();
  for (const x of [-1.2, 1.2]) {
    cyl(g, 0.06, 0.08, 2.6, st, x, 1.3, 0.55);
    cyl(g, 0.06, 0.08, 2.6, st, x, 1.3, -0.55);
    const brace = cyl(g, 0.04, 0.04, 1.1, st, x, 1.9, 0);
    brace.rotation.x = Math.PI / 2;
  }
  const beam = cyl(g, 0.07, 0.07, 2.6, st, 0, 2.6, 0);
  beam.rotation.z = Math.PI / 2;
  // 座椅组件：pivot 在横梁 (0,2.6,0)，两根链条 + 一块板
  const pivot = new THREE.Group(); pivot.position.set(0, 2.6, 0); g.add(pivot);
  for (const x of [-0.42, 0.42]) cyl(pivot, 0.018, 0.018, 1.85, M.steel(), x, -0.925, 0, 6);
  box(pivot, 0.95, 0.06, 0.38, M.wood(), 0, -1.85, 0);
  g.userData.__swing = { pivot, len: 1.85 };
  shadow(g); _swings.push(g); return g;
}

// ---- 跷跷板（builtin:seesaw）----
// 局部：支点在原点、板沿 X 方向 3.4m；两端座位在 ±1.4m。运行时整块板绕 Z 轴倾斜。
export const SEESAW_URL = 'builtin:seesaw';
const _seesaws = [];
export function getSeesaws() { return _seesaws; }
function buildSeesaw() {
  const g = new THREE.Group(); g.name = '跷跷板';
  const st = M.steel();
  for (const z of [-0.3, 0.3]) {
    const leg = cyl(g, 0.05, 0.07, 0.7, st, 0, 0.35, z);
    leg.rotation.x = z > 0 ? 0.35 : -0.35;
  }
  const axle = cyl(g, 0.05, 0.05, 0.7, st, 0, 0.68, 0); axle.rotation.x = Math.PI / 2;
  const board = new THREE.Group(); board.position.set(0, 0.7, 0); g.add(board);
  box(board, 3.4, 0.08, 0.42, M.wood(), 0, 0, 0);
  for (const x of [-1.4, 1.4]) {
    box(board, 0.4, 0.04, 0.4, M.plastic(0xe0553a), x, 0.07, 0);
    const handle = cyl(board, 0.025, 0.025, 0.5, st, x, 0.3, 0.2); handle.rotation.x = Math.PI / 2;
  }
  g.userData.__seesaw = { board };
  shadow(g); _seesaws.push(g); return g;
}

// ---- 旋转木马（builtin:merry）----
// 局部：圆盘半径 1.8m、高 0.3m，中心柱 2.4m，4 个坐骑。运行时圆盘 group 绕 Y 旋转。
export const MERRY_URL = 'builtin:merry';
const _merrys = [];
export function getMerrys() { return _merrys; }
function buildMerry() {
  const g = new THREE.Group(); g.name = '旋转木马';
  const st = M.steel();
  cyl(g, 1.8, 1.9, 0.3, M.plastic(0xe9c46a), 0, 0.15, 0, 24);
  const disk = new THREE.Group(); disk.position.set(0, 0.3, 0); g.add(disk);
  cyl(disk, 0.18, 0.22, 2.4, st, 0, 1.2, 0);
  const top = cyl(disk, 1.75, 1.75, 0.08, M.plastic(0xf4a261), 0, 2.4, 0, 24);
  const colors = [0xe76f51, 0x2a9d8f, 0xe9c46a, 0x457b9d];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const x = Math.cos(a) * 1.25, z = Math.sin(a) * 1.25;
    cyl(disk, 0.025, 0.025, 2.1, st, x, 1.05, z, 6);
    const horse = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.4, 0.9), M.plastic(colors[i]));
    horse.position.set(x, 0.85, z); horse.rotation.y = -a; disk.add(horse);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.3, 0.3), M.plastic(colors[i]));
    head.position.set(x - Math.sin(a) * 0.0, 1.2, z - Math.cos(a) * 0.5); disk.add(head);
  }
  g.userData.__merry = { disk };
  shadow(g); _merrys.push(g); return g;
}

// ---- 吊床（builtin:hammock）----
// 局部：两端立柱相距 3m（沿 X），吊床布面在 y=0.9。运行时躺上去布面轻微下陷。
export const HAMMOCK_URL = 'builtin:hammock';
const _hammocks = [];
export function getHammocks() { return _hammocks; }
function buildHammock() {
  const g = new THREE.Group(); g.name = '吊床';
  const st = M.steel();
  for (const x of [-1.5, 1.5]) {
    cyl(g, 0.05, 0.07, 2.1, st, x, 1.05, 0);
    const foot = box(g, 0.7, 0.06, 0.3, st, x, 0.03, 0);
  }
  const cloth = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 2.9, 10, 1, true, Math.PI * 0.15, Math.PI * 0.7),
    new THREE.MeshStandardMaterial({ color: 0xf2e8cf, roughness: 0.9, side: THREE.DoubleSide }));
  cloth.rotation.z = Math.PI / 2; cloth.position.y = 1.0; g.add(cloth);
  g.userData.__hammock = { cloth };
  shadow(g); _hammocks.push(g); return g;
}

// ---- 饮水机（builtin:watercooler）----
export const WATER_URL = 'builtin:watercooler';
const _coolers = [];
export function getCoolers() { return _coolers; }
function buildWaterCooler() {
  const g = new THREE.Group(); g.name = '饮水机';
  box(g, 0.42, 1.0, 0.42, M.plastic(0xf1f1f1), 0, 0.5, 0);
  const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.2, 0.5, 14), M.glass());
  bottle.position.y = 1.28; g.add(bottle);
  box(g, 0.12, 0.05, 0.06, M.steel(), 0.08, 0.78, -0.22);
  box(g, 0.12, 0.05, 0.06, M.steel(), -0.08, 0.78, -0.22);
  g.userData.__watercooler = { cooldown: 0 };
  shadow(g); _coolers.push(g); return g;
}

// ---- 自动门（builtin:autodoor）----
// 局部：门洞宽 2.4m（沿 X），两扇门板沿 X 各 1.2m；运行时左右滑开 1.1m。
export const DOOR_URL = 'builtin:autodoor';
const _doors = [];
export function getDoors() { return _doors; }
function buildAutoDoor() {
  const g = new THREE.Group(); g.name = '自动门';
  const st = M.steel(), gl = M.glass();
  for (const x of [-1.3, 1.3]) box(g, 0.2, 2.6, 0.16, st, x, 1.3, 0);
  box(g, 2.8, 0.2, 0.16, st, 0, 2.7, 0);
  const L = new THREE.Group(), R = new THREE.Group(); g.add(L, R);
  box(L, 1.2, 2.5, 0.05, gl, -0.6, 1.3, 0);
  box(R, 1.2, 2.5, 0.05, gl, 0.6, 1.3, 0);
  for (const side of [L, R]) box(side, 0.06, 2.5, 0.07, st, side === L ? -1.17 : 1.17, 1.3, 0);
  g.userData.__autodoor = { L, R, open: 0 };
  shadow(g); _doors.push(g); return g;
}

// ---- 灯开关（builtin:lightswitch）----
export const LIGHTSW_URL = 'builtin:lightswitch';
const _switches = [];
export function getSwitches() { return _switches; }
function buildLightSwitch() {
  const g = new THREE.Group(); g.name = '灯开关';
  box(g, 0.22, 0.3, 0.06, M.plastic(0xfafafa), 0, 1.2, 0);
  const rocker = box(g, 0.1, 0.14, 0.03, M.plastic(0xdddddd), 0, 1.2, -0.035);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.5, 14, 10), new THREE.MeshBasicMaterial({ color: 0xfff2b0, transparent: true, opacity: 0.85 }));
  lamp.position.set(0, 3.0, 0); lamp.visible = false; g.add(lamp);
  g.userData.__lightswitch = { rocker, lamp, on: false };
  shadow(g); _switches.push(g); return g;
}

// ---- 喷泉（builtin:fountain）----
export const FOUNTAIN_URL = 'builtin:fountain';
const _fountains = [];
export function getFountains() { return _fountains; }
function buildFountain() {
  const g = new THREE.Group(); g.name = '喷泉';
  const stone = new THREE.MeshStandardMaterial({ color: 0x9a9a92, roughness: 0.9 });
  cyl(g, 1.6, 1.7, 0.45, stone, 0, 0.225, 0, 20);
  cyl(g, 1.35, 1.35, 0.05, new THREE.MeshStandardMaterial({ color: 0x5aa9d6, roughness: 0.2, metalness: 0.3, transparent: true, opacity: 0.75 }), 0, 0.44, 0, 20);
  cyl(g, 0.18, 0.25, 1.1, stone, 0, 0.95, 0, 10);
  const jet = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.12, 1.6, 8, 1, true), new THREE.MeshBasicMaterial({ color: 0xbfe6ff, transparent: true, opacity: 0.55 }));
  jet.position.y = 2.3; jet.visible = false; g.add(jet);
  g.userData.__fountain = { jet, until: 0 };
  shadow(g); _fountains.push(g); return g;
}

// ---- 烟花筒（builtin:firework）----
export const FIREWORK_URL = 'builtin:firework';
const _fireworks = [];
export function getFireworks() { return _fireworks; }
function buildFirework() {
  const g = new THREE.Group(); g.name = '烟花筒';
  cyl(g, 0.14, 0.16, 0.9, M.plastic(0xc0392b), 0, 0.45, 0, 10);
  cyl(g, 0.1, 0.1, 0.06, M.steel(), 0, 0.93, 0, 10);
  const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.18, 4), M.plastic(0x333333));
  fuse.position.set(0.06, 1.0, 0); fuse.rotation.z = -0.6; g.add(fuse);
  g.userData.__firework = { until: 0 };
  shadow(g); _fireworks.push(g); return g;
}

// ---- 传送门（builtin:portal）----
// 局部：门环在 x=0、面朝 -Z、高 2.2m。paired 时 placed 记录 pair 字段 = 目标 portal 的 id。
export const PORTAL_URL = 'builtin:portal';
const _portals = [];
export function getPortals() { return _portals; }
function buildPortal() {
  const g = new THREE.Group(); g.name = '传送门';
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.0, 0.09, 8, 28), M.steel());
  ring.position.y = 1.2; g.add(ring);
  const core = new THREE.Mesh(new THREE.CircleGeometry(0.92, 24), new THREE.MeshBasicMaterial({ color: 0x8a5cf6, transparent: true, opacity: 0.45, side: THREE.DoubleSide }));
  core.position.y = 1.2; core.rotation.y = Math.PI; g.add(core);
  g.userData.__portal = { core, ring };
  shadow(g); _portals.push(g); return g;
}

// ---- 钓鱼池（builtin:fishpond）----
export const FISHPOND_URL = 'builtin:fishpond';
const _ponds = [];
export function getFishPonds() { return _ponds; }
function buildFishPond() {
  const g = new THREE.Group(); g.name = '钓鱼池';
  const stone = new THREE.MeshStandardMaterial({ color: 0x8b8b83, roughness: 0.9 });
  cyl(g, 2.0, 2.1, 0.35, stone, 0, 0.175, 0, 24);
  const water = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 1.8, 0.06, 24), new THREE.MeshStandardMaterial({ color: 0x3f8fcf, roughness: 0.15, metalness: 0.2, transparent: true, opacity: 0.72 }));
  water.position.y = 0.36; g.add(water);
  const bob = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), M.plastic(0xff5555));
  bob.position.set(0, 0.5, 0); bob.visible = false; g.add(bob);
  g.userData.__fishpond = { bob };
  shadow(g); _ponds.push(g); return g;
}

// ---- 投篮机（builtin:arcade）----
export const ARCADE_URL = 'builtin:arcade';
const _arcades = [];
export function getArcades() { return _arcades; }
function buildArcade() {
  const g = new THREE.Group(); g.name = '投篮机';
  const st = M.steel();
  box(g, 1.2, 0.9, 1.4, M.plastic(0x2a4d7f), 0, 0.45, 0.2);
  for (const x of [-0.55, 0.55]) box(g, 0.1, 1.8, 0.1, st, x, 0.9, -0.4);
  box(g, 1.2, 0.1, 0.5, st, 0, 2.55, -0.4);
  const board = box(g, 1.1, 0.7, 0.06, M.plastic(0xffffff), 0, 2.35, -0.65);
  const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.03, 6, 16), M.glow(0xff6a2a));
  hoop.position.set(0, 2.3, -0.45); hoop.rotation.x = Math.PI / 2; g.add(hoop);
  const score = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.22), M.glow(0x35ff7a));
  score.position.set(0, 2.75, -0.44); g.add(score);
  for (const x of [-0.55, 0.55]) box(g, 0.1, 0.7, 0.1, st, x, 2.2, -0.4);  // 立柱加高段
  g.userData.__arcade = { score, hoop };
  shadow(g); _arcades.push(g); return g;
}

// ---- 棋盘桌（builtin:chess）----
export const CHESS_URL = 'builtin:chess';
const _chess = [];
export function getChess() { return _chess; }
function buildChess() {
  const g = new THREE.Group(); g.name = '棋盘桌';
  const wood = M.woodDark();
  box(g, 1.2, 0.08, 1.2, wood, 0, 0.78, 0);
  for (const x of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) cyl(g, 0.05, 0.05, 0.74, wood, x, 0.37, z, 8);
  const board = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9), new THREE.MeshStandardMaterial({ color: 0xe8d9b5, roughness: 0.7 }));
  board.rotation.x = -Math.PI / 2; board.position.y = 0.825; g.add(board);
  // 9x9 线（五子棋盘）
  const lineMat = new THREE.MeshBasicMaterial({ color: 0x3a2a16 });
  for (let i = 0; i < 9; i++) {
    const p = -0.4 + i * 0.1;
    box(g, 0.8, 0.005, 0.006, lineMat, 0, 0.828, p);
    box(g, 0.006, 0.005, 0.8, lineMat, p, 0.828, 0);
  }
  g.userData.__chess = { stones: new Map() };
  shadow(g); _chess.push(g); return g;
}

// ---- 雪橇（builtin:sled）----
export const SLED_URL = 'builtin:sled';
const _sleds = [];
export function getSleds() { return _sleds; }
function buildSled() {
  const g = new THREE.Group(); g.name = '雪橇';
  const red = M.plastic(0xd62828);
  box(g, 0.6, 0.08, 1.4, red, 0, 0.25, 0);
  for (const x of [-0.28, 0.28]) {
    const runner = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.03, 6, 12, Math.PI), M.steel());
    runner.position.set(x, 0.3, 0.7); runner.rotation.y = Math.PI / 2; g.add(runner);
    box(g, 0.04, 0.2, 1.3, M.steel(), x, 0.14, 0);
  }
  g.userData.__sled = {};
  shadow(g); _sleds.push(g); return g;
}

// ---- 音乐盒/音响（builtin:stereo）----
export const STEREO_URL = 'builtin:stereo';
const _stereos = [];
export function getStereos() { return _stereos; }
function buildStereo() {
  const g = new THREE.Group(); g.name = '音响';
  box(g, 0.9, 1.1, 0.6, M.plastic(0x2b2b2b), 0, 0.55, 0);
  for (const x of [-0.22, 0.22]) {
    const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.03, 14), M.plastic(0x555555));
    cone.rotation.x = Math.PI / 2; cone.position.set(x, 0.72, -0.31); g.add(cone);
  }
  const led = box(g, 0.5, 0.04, 0.02, M.glow(0x35ff7a), 0, 1.0, -0.31);
  g.userData.__stereo = { led, on: false };
  shadow(g); _stereos.push(g); return g;
}

// ---- 跳舞机（builtin:dance）----
export const DANCE_URL = 'builtin:dance';
const _dances = [];
export function getDances() { return _dances; }
function buildDance() {
  const g = new THREE.Group(); g.name = '跳舞机';
  const pad = new THREE.Group(); g.add(pad);
  box(pad, 1.0, 0.08, 1.0, M.steel(), 0, 0.04, 0);
  const arrows = [[0, -0.28, 0xff4d4d], [0, 0.28, 0x4dff88], [-0.28, 0, 0x4da6ff], [0.28, 0, 0xffd24d]];
  for (const [x, z, c] of arrows) {
    const a = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22), M.glow(c));
    a.rotation.x = -Math.PI / 2; a.position.set(x, 0.085, z); pad.add(a);
  }
  const bar = box(g, 1.2, 1.4, 0.15, M.plastic(0x2a2a2a), 0, 1.6, 0.55);
  const screen = box(g, 0.9, 0.6, 0.02, M.glow(0x2233ff), 0, 1.75, 0.47);
  g.userData.__dance = { pad };
  shadow(g); _dances.push(g); return g;
}

// ---- 升降平台（builtin:lift）----
export const LIFT_URL = 'builtin:lift';
const _lifts = [];
export function getLifts() { return _lifts; }
function buildLift() {
  const g = new THREE.Group(); g.name = '升降平台';
  const st = M.steel();
  for (const x of [-1.0, 1.0]) for (const z of [-1.0, 1.0]) cyl(g, 0.06, 0.06, 3.2, st, x, 1.6, z, 8);
  const plat = new THREE.Group(); plat.position.y = 0.1; g.add(plat);
  box(plat, 2.2, 0.12, 2.2, M.plastic(0x3a6ea5), 0, 0, 0);
  g.userData.__lift = { plat, h: 0 };
  shadow(g); _lifts.push(g); return g;
}

// ---------------------------------------------------------------------------
// 新春装饰（纯装饰，无交互逻辑）。原点同样在地面，方便编辑器按地面摆放。
// 竖联/横批/告示牌用 CanvasTexture + MeshBasicMaterial：Basic 不受光照影响，
// 夜晚场景没有路灯时文字也能看清；Canvas 只在 build 时画一次，避免每帧重建纹理。
// ---------------------------------------------------------------------------

// 把文字按行画到 canvas 上并生成纹理。lineH 为行高（像素），居中排版。
function textTexture(w, h, bg, lines, fontPx, lineH, color = '#ffd24a') {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = color; ctx.font = 'bold ' + fontPx + 'px serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const total = lineH * lines.length;
  lines.forEach((s, i) => ctx.fillText(s, w / 2, (h - total) / 2 + lineH * (i + 0.5)));
  const tex = new THREE.CanvasTexture(cv);
  tex.needsUpdate = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---- 红灯笼（builtin:lantern）----
// 主体用 MeshBasicMaterial（M.glow）而非 Standard：Basic 不参与光照，夜里自发光。
// 挂钩在最顶部，整组以挂钩为基准向下排布，方便灯笼串直接复用并缩放。
export const LANTERN_URL = 'builtin:lantern';
const _lanterns = [];
export function getLanterns() { return _lanterns; }
function buildLantern() {
  const g = new THREE.Group(); g.name = '红灯笼';
  const gold = M.plastic(0xf0c040);
  // 挂钩：细圆柱，顶端在 y=0，便于整组贴着横线悬挂
  cyl(g, 0.012, 0.012, 0.12, M.steel(), 0, -0.06, 0, 6);
  // 上下端盖略大于主体半径，形成灯笼的收口轮廓
  cyl(g, 0.11, 0.13, 0.05, gold, 0, -0.145, 0, 14);
  cyl(g, 0.13, 0.11, 0.05, gold, 0, -0.475, 0, 14);
  // 主体：圆柱形（r0.22 h0.32），用 MeshBasicMaterial 不参与光照，夜里像自发光
  cyl(g, 0.22, 0.22, 0.32, M.glow(0xff5a3c), 0, -0.31, 0, 18);
  // 底部金色流苏：3 根细圆柱下垂 0.18
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    cyl(g, 0.012, 0.012, 0.18, gold, Math.cos(a) * 0.06, -0.59, Math.sin(a) * 0.06, 6);
  }
  g.userData.__lantern = { r: 0.22, glow: true };
  shadow(g); _lanterns.push(g); return g;
}

// ---- 灯笼串（builtin:lanternstring）----
// 原点在横线中心（y=0 是线的高度），5 个小灯笼直接复用 buildLantern 再整体缩放 0.55。
export const LANTERNSTRING_URL = 'builtin:lanternstring';
const _lanternStrings = [];
export function getLanternStrings() { return _lanternStrings; }
function buildLanternString() {
  const g = new THREE.Group(); g.name = '灯笼串';
  // 横线：CylinderGeometry 默认沿 Y，绕 Z 转 90 度后沿 X 横放，跨度 6m
  const wire = cyl(g, 0.015, 0.015, 6, M.plastic(0x111111), 0, 0, 0, 6);
  wire.rotation.z = Math.PI / 2;
  const s = 0.55;
  for (let i = 0; i < 5; i++) {
    const x = (i - 2) * 1.2;
    // 复用单个灯笼的构造（含挂钩/流苏），不再重复写几何
    const small = buildLantern();
    small.scale.setScalar(s);
    small.position.set(x, -0.35, 0);
    g.add(small);
  }
  g.userData.__lanternstring = { count: 5 };
  shadow(g); _lanternStrings.push(g); return g;
}

// ---- 春联门（builtin:springgate）----
// 两根红立柱 + 顶梁 + 两侧竖联 + 横批。竖联文字用 canvas 竖排（逐字换行）。
export const SPRINGGATE_URL = 'builtin:springgate';
const _springGates = [];
export function getSpringGates() { return _springGates; }
function buildSpringGate() {
  const g = new THREE.Group(); g.name = '春联门';
  const red = M.plastic(0xc81e1e);
  const gold = M.plastic(0xf0c040);
  // 立柱：0.18 见方、高 2.6m，间距 2.2m（沿 X）
  for (const x of [-1.1, 1.1]) box(g, 0.18, 2.6, 0.18, red, x, 1.3, 0);
  // 顶梁：比立柱间距略长，两端各出 0.2m 做出挑檐感
  box(g, 2.6, 0.22, 0.2, red, 0, 2.71, 0);
  // 柱顶小金帽：与灯笼的金色统一，白天看也有年味
  for (const x of [-1.1, 1.1]) box(g, 0.24, 0.06, 0.24, gold, x, 2.85, 0);
  // 竖联：贴在立柱正面（-Z），0.34×1.5，红底金字竖排
  for (const [x, txt] of [[-1.1, '辞旧岁'], [1.1, '迎新春']]) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 1.5), new THREE.MeshBasicMaterial({ map: textTexture(128, 512, '#c81e1e', txt.split(''), 96, 150) }));
    p.position.set(x, 1.55, -0.095); g.add(p);
  }
  // 横批：挂在顶梁正面，1.2×0.34
  const top = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.34), new THREE.MeshBasicMaterial({ map: textTexture(512, 128, '#c81e1e', ['新春快乐'], 80, 128) }));
  top.position.set(0, 2.71, -0.105); g.add(top);
  g.userData.__springgate = {};
  shadow(g); _springGates.push(g); return g;
}

// ---- 红旗（builtin:redflag）----
// 旗面用 Standard + DoubleSide：正反两面都要有颜色，且要接受光照投影。
export const REDFLAG_URL = 'builtin:redflag';
const _redFlags = [];
export function getRedFlags() { return _redFlags; }
function buildRedFlag() {
  const g = new THREE.Group(); g.name = '红旗';
  // 旗杆：半径 0.04、高 6m，银灰
  cyl(g, 0.04, 0.05, 6, M.steel(), 0, 3, 0, 10);
  // 顶球：金色小球
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 10), M.plastic(0xf0c040));
  ball.position.y = 6.08; g.add(ball);
  // 旗面：1.5×1.0，红色，双面；绕 Y 略转、绕 Z 略倾斜，模拟被风吹起
  const cloth = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.0), new THREE.MeshStandardMaterial({ color: 0xde2910, side: THREE.DoubleSide, roughness: 0.8 }));
  cloth.position.set(0.79, 5.4, 0); cloth.rotation.y = -0.15; cloth.rotation.z = 0.06; g.add(cloth);
  g.userData.__redflag = {};
  shadow(g); _redFlags.push(g); return g;
}

// ---- 新年告示牌（builtin:galaboard）----
// 面板用 Basic 材质：夜里没有光源也能读到节目时间。
export const GALABOARD_URL = 'builtin:galaboard';
const _galaBoards = [];
export function getGalaBoards() { return _galaBoards; }
function buildGalaBoard() {
  const g = new THREE.Group(); g.name = '新年告示牌';
  const wood = M.woodDark();
  // 木牌：1.6×1.0×0.08，中心离地 1.35m
  box(g, 1.6, 1.0, 0.08, wood, 0, 1.35, 0);
  // 两条腿：略微外八，降低被撞倒的视觉重心
  for (const x of [-0.6, 0.6]) {
    const leg = cyl(g, 0.05, 0.05, 1.0, wood, x, 0.5, 0, 8);
    leg.rotation.z = x > 0 ? -0.12 : 0.12;
  }
  // 面板：1.5×0.9，深红底金字，贴在木牌正面（-Z）
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.9), new THREE.MeshBasicMaterial({ map: textTexture(512, 320, '#7a1010', ['跨年晚会', '除夕 20:00'], 92, 150) }));
  panel.position.set(0, 1.35, -0.045); g.add(panel);
  g.userData.__galaboard = {};
  shadow(g); _galaBoards.push(g); return g;
}

// ---- 金色话筒架（builtin:micstand）----
// 斜臂与话筒头在 +X 侧，方便与舞台朝向对齐；底部配重盘保证站立稳定。
export const MICSTAND_URL = 'builtin:micstand';
const _micStands = [];
export function getMicStands() { return _micStands; }
function buildMicStand() {
  const g = new THREE.Group(); g.name = '金色话筒架';
  const dark = M.plastic(0x222222);
  const gold = M.plastic(0xf0c040);
  // 底座：圆柱 r0.22 h0.04
  cyl(g, 0.22, 0.22, 0.04, dark, 0, 0.02, 0, 16);
  // 立杆：r0.02 h1.2
  cyl(g, 0.02, 0.02, 1.2, M.steel(), 0, 0.64, 0, 8);
  // 斜臂：长 0.35，绕 Z 转 -0.5 rad 向 +X 上方翘起
  const arm = cyl(g, 0.015, 0.015, 0.35, M.steel(), 0.075, 1.29, 0, 6);
  arm.rotation.z = -0.5;
  // 话筒夹：金色小环，套在斜臂末端
  const clip = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.012, 8, 16), gold);
  clip.position.set(0.15, 1.37, 0); clip.rotation.y = Math.PI / 2; g.add(clip);
  // 话筒头：球体 r0.07，深灰
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 10), dark);
  head.position.set(0.15, 1.44, 0); g.add(head);
  g.userData.__micstand = {};
  shadow(g); _micStands.push(g); return g;
}

export function clearFamilyFunInstances() {
  _swings.length = 0; _seesaws.length = 0; _merrys.length = 0; _hammocks.length = 0; _coolers.length = 0;
  _doors.length = 0; _switches.length = 0; _fountains.length = 0; _fireworks.length = 0; _portals.length = 0;
  _ponds.length = 0; _arcades.length = 0; _chess.length = 0; _sleds.length = 0; _stereos.length = 0;
  _dances.length = 0; _lifts.length = 0;
  _lanterns.length = 0; _lanternStrings.length = 0; _springGates.length = 0; _redFlags.length = 0;
  _galaBoards.length = 0; _micStands.length = 0;
}

export const FAMILY_FUN_KINDS = {
  swing: buildSwing, seesaw: buildSeesaw, merry: buildMerry, hammock: buildHammock,
  watercooler: buildWaterCooler, autodoor: buildAutoDoor, lightswitch: buildLightSwitch,
  fountain: buildFountain, firework: buildFirework, portal: buildPortal, fishpond: buildFishPond,
  arcade: buildArcade, chess: buildChess, sled: buildSled, stereo: buildStereo, dance: buildDance, lift: buildLift,
  lantern: buildLantern, lanternstring: buildLanternString, springgate: buildSpringGate,
  redflag: buildRedFlag, galaboard: buildGalaBoard, micstand: buildMicStand,
};

// 各物件的交互距离（米）与 F 提示文案；运行时按 kind 查表。
export const FAMILY_FUN_DEFS = {
  swing: { reach: 2.2, label: '荡秋千', ev: 'swing' },
  seesaw: { reach: 2.2, label: '玩跷跷板', ev: 'seesaw' },
  merry: { reach: 2.4, label: '骑旋转木马', ev: 'merry' },
  hammock: { reach: 2.2, label: '躺吊床', ev: 'hammock' },
  watercooler: { reach: 1.8, label: '喝水', ev: 'water' },
  autodoor: { reach: 0, label: '', ev: 'door' },
  lightswitch: { reach: 1.8, label: '开灯', ev: 'light' },
  fountain: { reach: 2.2, label: '开喷泉', ev: 'fountain' },
  firework: { reach: 1.8, label: '点燃烟花', ev: 'firework' },
  portal: { reach: 0, label: '', ev: 'portal' },
  fishpond: { reach: 2.4, label: '抛竿钓鱼', ev: 'fish' },
  arcade: { reach: 2.0, label: '开始投篮', ev: 'arcade' },
  chess: { reach: 1.8, label: '下五子棋', ev: 'chess' },
  sled: { reach: 1.8, label: '坐雪橇', ev: 'sled' },
  stereo: { reach: 1.8, label: '开音响', ev: 'stereo' },
  dance: { reach: 1.6, label: '跳舞', ev: 'dance' },
  lift: { reach: 1.8, label: '升降平台', ev: 'lift' },
  // 新春装饰：不交互，reach 0 / label '' 与 portal 同套路，运行时不会出 F 提示
  lantern: { reach: 0, label: '', ev: 'lantern' },
  lanternstring: { reach: 0, label: '', ev: 'lanternstring' },
  springgate: { reach: 0, label: '', ev: 'springgate' },
  redflag: { reach: 0, label: '', ev: 'redflag' },
  galaboard: { reach: 0, label: '', ev: 'galaboard' },
  micstand: { reach: 0, label: '', ev: 'micstand' },
};
