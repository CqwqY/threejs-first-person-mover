// 内置（非 GLB）摆件的程序化构建：滑索 + 三维区域 + 篮球架。
//
// 为什么走 builtin: URL：编辑器与游戏端都通过 AssetLoader.instantiate(url) 取模型，
// 在这里加一个 builtin 分支，编辑器放置/存档/读档、游戏端重建**全部零改动**复用。
//
// 滑索的几何约定（局部空间）：近端高柱在原点、向 +Z 方向 15m 处一根矮柱，
// 钢索从 (0,9,0) 斜降到 (0,3.6,15)。端点存在 userData.__zipline 里（局部坐标），
// 运行时用 localToWorld 换算成世界坐标；玩家可在索上任意上下移动（见 Game._updateZipline）。
//
// 篮球架的几何约定（局部空间）：原点在地面；立柱沿 +Y，篮板在 (0,3.4,-0.55)，
// 篮筐在 (0,3.05,-0.9)；篮球初始点在 structure 局部 (0,0.13,-2.2)。
// 球场范围是世界矩形 {minX,maxX,minZ,maxZ}，存 placed 记录 court 字段 + userData.__hoop.court。
import * as THREE from 'three';
import { FAMILY_FUN_KINDS, clearFamilyFunInstances } from './familyFunModels.js';

export const ZIPLINE_URL = 'builtin:zipline';
export const HOOP_URL = 'builtin:hoop';
export const HYDRANT_URL = 'builtin:hydrant';
export const TRASHBIN_URL = 'builtin:trashbin';
export const TRAMPOLINE_URL = 'builtin:trampoline';
export const DESK_URL = 'builtin:desk';
export const VENDING_URL = 'builtin:vending';
export const CAMERA_URL = 'builtin:securitycam';
export const MONITOR_URL = 'builtin:monitor';

const ZIP_LEN = 15;    // 水平跨距（米）
const ZIP_HI = 9;      // 近端柱高
const ZIP_LO = 2.2;    // 远端柱高（刻意压低：站地上伸手就能抓到低端，再沿索爬上去）

// ---------------------------------------------------------------------------
// 共享材质（2026-12-26 高面数场景掉帧修复）
// 以前每个 builtin 实例都 new 一套材质：8 张课桌 = 8 份 wood + 8 份 metal，材质 uuid 各不相同。
// 而「跨物件同材质合并」（mergeSceneBatches）要靠材质外观指纹分组 —— 同参数的不同实例虽然
// 指纹一致、理论上能并，但 interactive builtin 整个被标成 __batchable=false，于是
// 线上 7 个垃圾桶 / 8 张课桌 / 4 个消火栓 / 4 个摄像头 各自 2~6 个 mesh 全部独立提交，
// 仅这几类就吃掉 ~100 次 draw call（占全场 600 次的 1/6）。
// 改成按「参数签名」缓存共享同一实例后：同种摆件共用材质 → 同一 holder 内合并一次即可，
// 也让后续的跨实例合批成为可能（见 EditorBuildings 的 __batchable 判定）。
// ⚠ 运行时会**逐实例改材质**的必须保持独立（售货机屏幕：买饮料时闪绿；垃圾桶盖：远程时改透明度
//   —— Toys.js 那边已经自己 clone 了）。其余摆件材质在运行期只读，共享是安全的。
// ---------------------------------------------------------------------------
const _sharedMats = new Map();
function sharedMat(key, make) {
  let m = _sharedMats.get(key);
  if (!m) { m = make(); _sharedMats.set(key, m); }
  return m;
}

// 已实例化的滑索（每个 Group 一个）。编辑器预览也会进这个表 —— 取出时顺手剪掉
// 已从场景摘掉的（预览小窗来回 hover 会产生大量短命实例）。
const _zips = [];
export function getZiplines() {
  for (let i = _zips.length - 1; i >= 0; i--) {
    if (!_zips[i] || !_zips[i].parent) _zips.splice(i, 1);
  }
  return _zips;
}
const _tramps = [], _desks = [], _vendings = [], _cameras = [], _monitors = [];
export function clearBuiltinInstances() {
  _zips.length = 0; _zones.length = 0; _hoops.length = 0; _hydrants.length = 0; _bins.length = 0;
  _tramps.length = 0; _desks.length = 0; _vendings.length = 0; _cameras.length = 0; _monitors.length = 0;
  clearFamilyFunInstances();
}
export function getTrampolines() { return _tramps; }
export function getDesks() { return _desks; }
export function getVendings() { return _vendings; }
export function getCameras() { return _cameras; }
export function getMonitors() { return _monitors; }

// 两条线段间最近点投影（纯函数，供运行时定位 + 探针单测）。
// 返回 { t: 0..1, x,y,z 投影点, dist: 玩家到线段距离 }
export function projectOnSegment(px, py, pz, ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const len2 = dx * dx + dy * dy + dz * dz;
  let t = len2 > 1e-9 ? ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / len2 : 0;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  const x = ax + dx * t, y = ay + dy * t, z = az + dz * t;
  return { t, x, y, z, dist: Math.hypot(px - x, py - y, pz - z) };
}

export function cableLength(ax, ay, az, bx, by, bz) {
  return Math.hypot(bx - ax, by - ay, bz - az);
}

// 沿任意两点生成一根圆柱（钢索/斜撑）
function cylBetween(a, b, r, mat, radial = 8) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(r, r, len, radial, 1, false);
  const m = new THREE.Mesh(geo, mat);
  m.position.copy(a).addScaledVector(dir, 0.5);
  // 默认圆柱沿 +Y：把它转到 a→b 方向
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  return m;
}

function buildZipline() {
  const g = new THREE.Group();
  g.name = '滑索';

  const steel = sharedMat('zip:steel', () => new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.55, metalness: 0.6 }));
  const dark = sharedMat('zip:dark', () => new THREE.MeshStandardMaterial({ color: 0x2b2f33, roughness: 0.8, metalness: 0.3 }));
  const handleMat = sharedMat('zip:handle', () => new THREE.MeshStandardMaterial({ color: 0xf0c040, roughness: 0.45, metalness: 0.2 }));

  const poleR = 0.13;
  // 近端高柱（局部原点）
  const p1 = new THREE.Mesh(new THREE.CylinderGeometry(poleR, poleR * 1.25, ZIP_HI, 10), steel);
  p1.position.set(0, ZIP_HI / 2, 0);
  g.add(p1);
  // 柱顶横臂（伸向索的方向）
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.16, 1.2), steel);
  arm.position.set(0, ZIP_HI - 0.08, 0.5);
  g.add(arm);
  // 远端矮柱
  const p2 = new THREE.Mesh(new THREE.CylinderGeometry(poleR, poleR * 1.25, ZIP_LO, 10), steel);
  p2.position.set(0, ZIP_LO / 2, ZIP_LEN);
  g.add(p2);

  const a = new THREE.Vector3(0, ZIP_HI, 0);
  const b = new THREE.Vector3(0, ZIP_LO, ZIP_LEN);

  // 钢索
  const cable = cylBetween(a, b, 0.05, dark, 6);
  g.add(cable);
  // 中点把手（看得出来是"能挂上去"的东西）
  const mid = a.clone().addScaledVector(new THREE.Vector3().subVectors(b, a), 0.5);
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.06, 6, 12), handleMat);
  handle.position.copy(mid);
  handle.rotation.y = Math.PI / 2;
  g.add(handle);

  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });

  // 端点（局部坐标）+ 长度，运行时用 localToWorld 换算
  const len = cableLength(a.x, a.y, a.z, b.x, b.y, b.z);
  g.userData.__zipline = { a: a.clone(), b: b.clone(), len };
  _zips.push(g);
  return g;
}

// 统一入口：kind ∈ {'zipline','zone','hoop'}
export function createBuiltin(kind) {
  if (kind === 'zipline') return buildZipline();
  if (kind === 'zone') return buildZone();
  if (kind === 'hoop') return buildHoop();
  if (kind === 'hydrant') return buildHydrant();
  if (kind === 'trashbin') return buildTrashBin();
  if (kind === 'trampoline') return buildTrampoline();
  if (kind === 'desk') return buildDesk();
  if (kind === 'vending') return buildVending();
  if (kind === 'securitycam') return buildSecurityCam();
  if (kind === 'monitor') return buildMonitor();
  const ff = FAMILY_FUN_KINDS[kind];
  if (ff) return ff();
  return new THREE.Group();
}

// ---------------------------------------------------------------------------
// 三维区域（builtin:zone）：一个 4x3x4 的半透明体积 + 描边，编辑器用 scale 调大小。
// 可挂「选项卡」（placed 记录的 tab 字段，EditorBuildings 负责画标签 sprite）：
// 玩家站进区域 → 出现交互按钮 → 点一下 = sceneFire(tab.event) → 配了同名事件的
// 运动器开始动作。事件匹配规则见 sceneEvents.js。
//
// 区域判定在 Game 端做：把玩家坐标用 holder.worldToLocal 转进局部系（天然支持
// rotY 旋转与 scale 缩放），再和下面的 UNIT 盒比大小 —— 所以这里固定 4x3x4，别处不再重复写尺寸。
// ---------------------------------------------------------------------------
export const ZONE_URL = 'builtin:zone';
// 局部盒半尺寸/高（米）：worldToLocal 之后的判定范围
export const ZONE_HALF = { x: 2, z: 2, yMin: 0, yMax: 3 };

const _zones = [];
export function getZones() {
  for (let i = _zones.length - 1; i >= 0; i--) {
    if (!_zones[i] || !_zones[i].parent) _zones.splice(i, 1);
  }
  return _zones;
}

function buildZone() {
  const g = new THREE.Group();
  g.name = '三维区域';

  const geo = new THREE.BoxGeometry(ZONE_HALF.x * 2, ZONE_HALF.yMax, ZONE_HALF.z * 2);
  // 半透明淡蓝体积：只是「看得见这是一块区域」，depthWrite 关掉避免透明排序问题
  const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    color: 0x59c2ff, transparent: true, opacity: 0.10, depthWrite: false,
  }));
  fill.position.y = ZONE_HALF.yMax / 2;
  const edge = new THREE.LineSegments(
    new THREE.EdgesGeometry(geo),
    new THREE.LineBasicMaterial({ color: 0x8fd8ff, transparent: true, opacity: 0.75 }),
  );
  edge.position.y = ZONE_HALF.yMax / 2;
  g.add(fill, edge);
  // 区域本体不做阴影/不做碰撞（纯逻辑体积；挂进场景后 EditorBuildings 不会再给它生成碰撞）

  g.userData.__zone = { w: ZONE_HALF.x * 2, h: ZONE_HALF.yMax, d: ZONE_HALF.z * 2 };
  _zones.push(g);
  return g;
}

// 点是否在 zone 的局部盒内（p 为 worldToLocal 之后的局部坐标；纯函数供探针单测）
export function pointInZoneLocal(px, py, pz) {
  return Math.abs(px) <= ZONE_HALF.x && Math.abs(pz) <= ZONE_HALF.z
    && py >= ZONE_HALF.yMin && py <= ZONE_HALF.yMax;
}

// ---------------------------------------------------------------------------
// 篮球架（builtin:hoop）：程序化立柱 + 篮板 + 篮筐 + 网。
// ⚠ 球场范围是**世界坐标矩形** {minX,maxX,minZ,maxZ}（跟「边界」一样俯瞰图 + 两点选出来），
//   存在 placed 记录的 court 字段；判定走 pointInCourtWorld，可视化由 Basketball.js 画。
//   两点可以圈出任意位置/大小的球场，篮球架本身不需要跟着缩放。
// 篮球实体、判定条、选区框、光柱都由 Basketball.js 负责，这里只管静态架体。
// ---------------------------------------------------------------------------
const HOOP_RIM_Y = 3.05;                // 篮筐高度（标准 3.05m）
const HOOP_RIM_Z = -0.9;                // 篮筐相对 structure 的 Z（朝 -Z 伸出）
const HOOP_BALL_Z = -2.2;               // 篮球起点相对 structure 的 Z（球场内）

const _hoops = [];
export function getHoops() {
  for (let i = _hoops.length - 1; i >= 0; i--) {
    if (!_hoops[i] || !_hoops[i].parent) _hoops.splice(i, 1);
  }
  return _hoops;
}

function buildHoop() {
  const g = new THREE.Group();
  g.name = '篮球架';

  // 架体独立成子组：缩放选区时给它做反向 scale，篮球架本身永远不变形。
  const structure = new THREE.Group();
  structure.name = '篮球架体';
  g.add(structure);

  const steel = sharedMat('hoop:steel', () => new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.5, metalness: 0.6 }));
  const boardMat = sharedMat('hoop:board', () => new THREE.MeshStandardMaterial({ color: 0xeef2f6, roughness: 0.5, metalness: 0.05,
    transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
  const rimMat = sharedMat('hoop:rim', () => new THREE.MeshStandardMaterial({ color: 0xe0632a, roughness: 0.4, metalness: 0.5 }));
  const netMat = sharedMat('hoop:net', () => new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8 }));

  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.65, 0.18, 12), steel);
  base.position.y = 0.09;
  structure.add(base);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, HOOP_RIM_Y + 0.5, 10), steel);
  pole.position.y = (HOOP_RIM_Y + 0.5) / 2;
  structure.add(pole);
  // 横臂：只从立柱伸到篮板背面（篮板 z=-0.55），不再多凸一截出来
  const armZ0 = -0.05, armZ1 = -0.55, armLen = Math.abs(armZ1 - armZ0);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, armLen), steel);
  arm.position.set(0, HOOP_RIM_Y + 0.42, (armZ0 + armZ1) / 2);
  structure.add(arm);
  const board = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.05, 0.06), boardMat);
  board.position.set(0, HOOP_RIM_Y + 0.4, -0.55);
  structure.add(board);
  const inner = [
    -0.5, HOOP_RIM_Y + 0.7, -0.585, 0.5, HOOP_RIM_Y + 0.7, -0.585,
    -0.5, HOOP_RIM_Y + 0.7, -0.585, -0.5, HOOP_RIM_Y + 0.05, -0.585,
    0.5, HOOP_RIM_Y + 0.7, -0.585, 0.5, HOOP_RIM_Y + 0.05, -0.585,
    -0.5, HOOP_RIM_Y + 0.05, -0.585, 0.5, HOOP_RIM_Y + 0.05, -0.585,
  ];
  const ig = new THREE.BufferGeometry();
  ig.setAttribute('position', new THREE.Float32BufferAttribute(inner, 3));
  structure.add(new THREE.LineSegments(ig, new THREE.LineBasicMaterial({ color: 0xe0632a })));
  // 篮筐口径放大到直径 ~0.92m（半径 0.46），与放大后的篮球（半径 0.25）相称
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.03, 6, 24), rimMat);
  rim.position.set(0, HOOP_RIM_Y, HOOP_RIM_Z);
  rim.rotation.x = Math.PI / 2;
  structure.add(rim);
  const netPts = [];
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * Math.PI * 2;
    const x = Math.cos(a) * 0.455, z = Math.sin(a) * 0.455;
    netPts.push(x, HOOP_RIM_Y, HOOP_RIM_Z + z, x * 0.55, HOOP_RIM_Y - 0.38, HOOP_RIM_Z + z * 0.55);
  }
  const ng = new THREE.BufferGeometry();
  ng.setAttribute('position', new THREE.Float32BufferAttribute(netPts, 3));
  structure.add(new THREE.LineSegments(ng, netMat));

  structure.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });

  // rim / ballStart 存在 structure 局部坐标（structure 恒 1 缩放，不随任何东西变）
  g.userData.__hoop = {
    structure,
    rim: new THREE.Vector3(0, HOOP_RIM_Y, HOOP_RIM_Z),
    ballStart: new THREE.Vector3(0, 0.13, HOOP_BALL_Z),
    court: null,   // 世界矩形 {minX,maxX,minZ,maxZ}，由 EditorBuildings 从 placed 记录写入
  };
  _hoops.push(g);
  return g;
}

// 世界坐标矩形判定（纯函数供探针单测）：玩家 (px,pz) 是否在球场选区内。
export function pointInCourtWorld(px, pz, court) {
  if (!court) return false;
  return px >= court.minX && px <= court.maxX && pz >= court.minZ && pz <= court.maxZ;
}

// 把两点（对角）规整成矩形并钳制最小边长（米）。
export function courtFromPoints(x1, z1, x2, z2, minSide = 4) {
  let minX = Math.min(x1, x2), maxX = Math.max(x1, x2);
  let minZ = Math.min(z1, z2), maxZ = Math.max(z1, z2);
  if (maxX - minX < minSide) { const c = (minX + maxX) / 2; minX = c - minSide / 2; maxX = c + minSide / 2; }
  if (maxZ - minZ < minSide) { const c = (minZ + maxZ) / 2; minZ = c - minSide / 2; maxZ = c + minSide / 2; }
  return { minX, maxX, minZ, maxZ };
}

// ---------------------------------------------------------------------------
// 消火栓 / 垃圾桶（builtin:hydrant / builtin:trashbin）：场景玩具。
// 消火栓：柱子 + 出水口，运行时由 Game 拉出一根水管持续喷水（水流/冲走逻辑在 Game）。
//   局部约定：原点在地面，出水口朝 -Z，口径半径 0.16m，出水点 (0,1.05,-0.42)。
// 垃圾桶：圆筒 + 盖，玩家 F 钻进去后本体跟随玩家移动（Game 驱动），盖在藏身时半透明。
//   局部约定：原点在地面，桶高 1.2m，内部中心 (0,0.6,0)。
// ---------------------------------------------------------------------------
const _hydrants = [];
const _bins = [];
// ⚠ 不能像 zipline 那样"没 parent 就剪掉"：createBuiltin 返回后、调用方 add 到场景前，
//   实例本来就没有 parent —— 那一瞬 getHydrants() 会把它永久剪掉（编辑器预览 hover 常触发）。
//   这两个表由 clearBuiltinInstances() 在场景重建时统一清空。
export function getHydrants() { return _hydrants; }
export function getTrashBins() { return _bins; }

function buildHydrant() {
  const g = new THREE.Group();
  g.name = '消火栓';
  const red = sharedMat('hydrant:red', () => new THREE.MeshStandardMaterial({ color: 0xd62828, roughness: 0.45, metalness: 0.35 }));
  const dark = sharedMat('hydrant:dark', () => new THREE.MeshStandardMaterial({ color: 0x8a1c1c, roughness: 0.6, metalness: 0.3 }));
  const steel = sharedMat('hydrant:steel', () => new THREE.MeshStandardMaterial({ color: 0xb8bec6, roughness: 0.4, metalness: 0.6 }));

  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.4, 0.12, 12), dark);
  base.position.y = 0.06;
  g.add(base);
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.3, 0.95, 14), red);
  body.position.y = 0.6;
  g.add(body);
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.28, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), red);
  cap.position.y = 1.07;
  g.add(cap);
  // 两侧出水口（只 -Z 那个接水管，另一个是装饰）
  for (const z of [-0.42, 0.42]) {
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.28, 10), steel);
    nozzle.rotation.x = Math.PI / 2;
    nozzle.position.set(0, 0.72, z);
    g.add(nozzle);
  }
  // 顶部阀门（十字）
  const valve = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.035, 6, 14), steel);
  valve.position.y = 1.32; valve.rotation.x = Math.PI / 2;
  g.add(valve);

  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.userData.__hydrant = {
    outlet: new THREE.Vector3(0, 0.72, -0.56), // 出水点（局部）
    active: false,
  };
  _hydrants.push(g);
  return g;
}

function buildTrashBin() {
  const g = new THREE.Group();
  g.name = '垃圾桶';
  const green = sharedMat('bin:green', () => new THREE.MeshStandardMaterial({ color: 0x2e7d55, roughness: 0.75, metalness: 0.1, side: THREE.DoubleSide }));
  const rimMat = sharedMat('bin:rim', () => new THREE.MeshStandardMaterial({ color: 0x1f5c3d, roughness: 0.65, metalness: 0.2 }));

  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.38, 1.05, 16, 1, true), green);
  body.position.y = 0.53;
  g.add(body);
  const bottom = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.06, 16), rimMat);
  bottom.position.y = 0.03;
  g.add(bottom);
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.47, 0.47, 0.08, 16), rimMat);
  lid.position.y = 1.09;
  g.add(lid);

  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.userData.__trashbin = { lid, occupied: false };
  _bins.push(g);
  return g;
}

// ---------------------------------------------------------------------------
// 弹跳垫 / 可搬课桌 / 自动售货机 / 监控摄像头 / 监控终端
// 约定同上：原点在地面，朝向 -Z，所有运行时字段挂 userData。
//   弹跳垫：踏板中心 y=0.35、半宽 1.0m；踩上去按落速弹起（Game 端判定）。
//   课桌：桌面 y=0.76，占地 1.1×0.62m；可抱起跟随玩家（toy 同步 owner）。
//   售货机：柜体 1.0×2.0×0.7m，屏幕朝 -Z；F 买回血/道具（学币本机扣）。
//   摄像头：挂在柱顶 y=2.6，镜头朝 -Z，视锥 70°、射程 22m；看到违纪学生涨星。
//   监控终端：屏幕中心 y=1.5、朝 -Z；F 打开多路监控画面（RenderTarget）。
// ---------------------------------------------------------------------------
function buildTrampoline() {
  const g = new THREE.Group();
  g.name = '弹跳垫';
  const frame = sharedMat('tramp:frame', () => new THREE.MeshStandardMaterial({ color: 0x33404a, roughness: 0.5, metalness: 0.6 }));
  const cloth = sharedMat('tramp:cloth', () => new THREE.MeshStandardMaterial({ color: 0x2f6b5f, roughness: 0.62, metalness: 0.05,
    emissive: 0x14332e, emissiveIntensity: 0.35 }));
  const pad = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.0, 0.12, 20), cloth);
  pad.position.y = 0.35;
  g.add(pad);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.34, 6), frame);
    leg.position.set(Math.cos(a) * 0.78, 0.17, Math.sin(a) * 0.78);
    leg.rotation.z = Math.cos(a) * 0.18;
    leg.rotation.x = -Math.sin(a) * 0.18;
    g.add(leg);
  }
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.0, 0.045, 6, 24), frame);
  ring.position.y = 0.35; ring.rotation.x = Math.PI / 2;
  g.add(ring);
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.userData.__trampoline = { top: 0.41, radius: 1.0 };
  _tramps.push(g);
  return g;
}

function buildDesk() {
  const g = new THREE.Group();
  g.name = '课桌';
  const wood = sharedMat('desk:wood', () => new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 0.82 }));
  const metal = sharedMat('desk:metal', () => new THREE.MeshStandardMaterial({ color: 0x55606a, roughness: 0.6, metalness: 0.4 }));
  const top = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.07, 0.62), wood);
  top.position.y = 0.74;
  g.add(top);
  for (const x of [-0.48, 0.48]) for (const z of [-0.25, 0.25]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.71, 6), metal);
    leg.position.set(x, 0.355, z);
    g.add(leg);
  }
  const shelf = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.03, 0.5), wood);
  shelf.position.y = 0.3;
  g.add(shelf);
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.userData.__desk = { carried: false };
  _desks.push(g);
  return g;
}

function buildVending() {
  const g = new THREE.Group();
  g.name = '自动售货机';
  const shell = sharedMat('vend:shell', () => new THREE.MeshStandardMaterial({ color: 0x1b4a7a, roughness: 0.45, metalness: 0.35 }));
  const dark = sharedMat('vend:dark', () => new THREE.MeshStandardMaterial({ color: 0x122c47, roughness: 0.7 }));
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.0, 2.0, 0.7), shell);
  body.position.y = 1.0;
  g.add(body);
  // 屏幕朝 -Z，发光青蓝；运行时可换色表示"可购买/学币不足"
  // ⚠ 屏幕材质必须**每实例独立**：Toys.buyFromVending 买饮料时会把这一台的颜色闪成绿色再还原，
  //   共享的话全场售货机一起闪。
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.74, 0.52), new THREE.MeshBasicMaterial({ color: 0x35c8ff }));
  screen.position.set(0, 1.55, -0.356);
  g.add(screen);
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.78, 0.92), sharedMat('vend:glass', () => new THREE.MeshStandardMaterial({
    color: 0x9fd8ff, transparent: true, opacity: 0.28, roughness: 0.15, metalness: 0.1,
  })));
  glass.position.set(0, 0.78, -0.356);
  g.add(glass);
  // 货物格子（纯装饰）
  const goodsMat = sharedMat('vend:goods', () => new THREE.MeshStandardMaterial({ color: 0xff7b5b, roughness: 0.55 }));
  const drinkMat = sharedMat('vend:drink', () => new THREE.MeshStandardMaterial({ color: 0xffd05b, roughness: 0.4 }));
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const item = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.22, 0.06), (r + c) % 2 ? goodsMat : drinkMat);
    item.position.set(-0.26 + c * 0.26, 1.05 - r * 0.27, -0.3);
    g.add(item);
  }
  const slot = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.12, 0.04), dark);
  slot.position.set(0, 0.22, -0.36);
  g.add(slot);
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.userData.__vending = { screen, price: 30, heal: 40 };
  _vendings.push(g);
  return g;
}

function buildSecurityCam() {
  const g = new THREE.Group();
  g.name = '监控摄像头';
  const poleMat = sharedMat('cam:pole', () => new THREE.MeshStandardMaterial({ color: 0x66727e, roughness: 0.55, metalness: 0.55 }));
  const camMat = sharedMat('cam:body', () => new THREE.MeshStandardMaterial({ color: 0xd8dde3, roughness: 0.5 }));
  const lensMat = sharedMat('cam:lens', () => new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.25, metalness: 0.7,
    emissive: 0x220000, emissiveIntensity: 0.4 }));
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 2.6, 8), poleMat);
  pole.position.y = 1.3;
  g.add(pole);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 0.5), poleMat);
  arm.position.set(0, 2.55, -0.22);
  g.add(arm);
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.2, 0.42), camMat);
  head.position.set(0, 2.5, -0.48);
  g.add(head);
  const lens = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 8), lensMat);
  lens.position.set(0, 2.5, -0.7);
  g.add(lens);
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.userData.__securitycam = { lens: new THREE.Vector3(0, 2.5, -0.7), range: 22, fov: 70 };
  _cameras.push(g);
  return g;
}

function buildMonitor() {
  const g = new THREE.Group();
  g.name = '监控终端';
  const bodyMat = sharedMat('mon:body', () => new THREE.MeshStandardMaterial({ color: 0x2a333d, roughness: 0.6, metalness: 0.25 }));
  const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.1, 12), bodyMat);
  stand.position.y = 0.05;
  g.add(stand);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.7, 8), bodyMat);
  neck.position.y = 0.42;
  g.add(neck);
  const frame = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.94, 0.12), bodyMat);
  frame.position.y = 1.15;
  g.add(frame);
  // 屏幕：运行时贴 WebGLRenderTarget 的画面（初始为暗蓝）
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(1.32, 0.81), new THREE.MeshBasicMaterial({ color: 0x0b2233 }));
  screen.position.set(0, 1.15, -0.065);
  g.add(screen);
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.userData.__monitor = { screen };
  _monitors.push(g);
  return g;
}

