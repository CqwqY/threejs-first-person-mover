// 实验沙盒 · 实验室场景（程序化生成，不依赖服务器 glb）
// ---------------------------------------------------------------------------
// 职责：建房间、实验桌、中央岛台、光照，并把仪器模型（lab-glassware.glb / lab-equipment.glb）
//       按名字实例化到指定位置。仪器原点在底部中心，所以放置时 y = 桌面高度即可。
//
// 为什么程序化建房间：lab 地图在服务器 data/scenes/lab.json 里 placed 是空的，
// 没有 glb 可加载。房间尺寸固定，桌面高度固定，搭建工具靠 getTopSurfaceY() 对齐。
//
// 性能约束（本机 GPU 是 GT 640，像素着色是唯一瓶颈，见项目记忆）：
//   - 阴影只给一盏主方向光，shadow map 2048（全场唯一一盏投影灯）
//   - 墙面/地面/桌面全部不透明标准材质
//   - 玻璃仪器：KHR_materials_transmission 在加载时一次性降级为普通 transparent（省掉透射离屏 pass），
//     并设 renderOrder=10，避免透明排序把桌面盖住
//
// 单位约定：rotY 全项目单位是「度」（AGENTS.md 静默失效第 9 条），写进 rotation.y 前乘 DEG。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  floorTexture, dadoTexture, wallTexture, skyTexture, boardTexture,
  posterTexture, periodicTexture, plaqueTexture, exitTexture, scheduleTexture,
} from './labTextures.js';
import { bakeTriMesh } from '../world/collision/trimesh.js';
import { SPECIES_DATA, SPECIES_DATA_AQ } from './chem/data.js';
import { parseProducts, SPECIES_COLOR } from './chem/predict.js';
import { CIRCUIT_META, isCircuitItem, solveLabCircuit } from './physics/circuitLab.js';

const DEG = Math.PI / 180; // rotY 全项目单位是「度」（AGENTS.md 静默失效第 9 条），写进 rotation.y 前必须乘 DEG
const SHADOW_MAP = 2048;   // 主方向光 shadow map 尺寸（全场唯一一盏投影灯）
const PREVIEW_COLOR = 0x4fd1c5; // 搭建预览的青色（LabBuildTool 也从这里取，保持一处定义）

// 带平移的变换矩阵（只绕 Y 转，足够摆瓶子和凳子）
function m4(x, y, z, ry = 0) {
  return new THREE.Matrix4().makeRotationY(ry).setPosition(x, y, z);
}
// 把一批「几何 + 顶点色 + 变换」压成一个网格（1 个 draw call）。
// 瓶子/凳子/灯具这类重复小件必须合并：GT 640 上逐件提交几何虽不致命，但几百个小 mesh 会拖慢 CPU 提交。
function mergedColored(parts, name) {
  const geos = [];
  for (const p of parts) {
    const src = p.geo;
    const g = src.index ? src.toNonIndexed() : src.clone();
    src.dispose();
    if (p.matrix) g.applyMatrix4(p.matrix);
    const c = new THREE.Color(p.color);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    geos.push(g);
  }
  if (!geos.length) return null;
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  if (!merged) {
    console.warn('[LabScene] mergedColored: 合并几何失败，跳过:', name);
    return null;
  }
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.05 });
  const mesh = new THREE.Mesh(merged, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// 仪器节点名 → 所属 glb 与中文名。名字必须与 glb 里的节点名逐字一致（含 'test_tube rack' 的空格）。
export const LAB_ITEMS = [
  { name: 'beaker_250', label: '烧杯 250mL', category: 'glassware', glb: 'glassware' },
  { name: 'beaker_100', label: '烧杯 100mL', category: 'glassware', glb: 'glassware' },
  { name: 'flask_conical', label: '锥形瓶', category: 'glassware', glb: 'glassware' },
  { name: 'flask_round', label: '圆底烧瓶', category: 'glassware', glb: 'glassware' },
  { name: 'test_tube', label: '试管', category: 'glassware', glb: 'glassware' },
  { name: 'graduated_cylinder', label: '量筒', category: 'glassware', glb: 'glassware' },
  { name: 'glass_rod', label: '玻璃棒', category: 'glassware', glb: 'glassware' },
  { name: 'watch_glass', label: '表面皿', category: 'glassware', glb: 'glassware' },
  { name: 'iron_stand', label: '铁架台', category: 'equipment', glb: 'equipment' },
  { name: 'alcohol_burner', label: '酒精灯', category: 'equipment', glb: 'equipment' },
  { name: 'test_tube rack', label: '试管架', category: 'equipment', glb: 'equipment' },
  { name: 'bunsen_burner', label: '本生灯', category: 'equipment', glb: 'equipment' },
  { name: 'tripod', label: '三脚架', category: 'equipment', glb: 'equipment' },
  { name: 'wire_gauze', label: '石棉网', category: 'equipment', glb: 'equipment' },
  // 电学元件（电路实物实验，模型在 lab-physics.glb；尺寸/接线柱与 physics/circuitLab.js 对应）
  { name: 'battery_box', label: '电池盒 3V', category: 'circuit', glb: 'physics' },
  { name: 'bulb_holder', label: '小灯泡 2.5V', category: 'circuit', glb: 'physics' },
  { name: 'switch_single', label: '单刀开关', category: 'circuit', glb: 'physics' },
  { name: 'resistor_10', label: '定值电阻 10Ω', category: 'circuit', glb: 'physics' },
];

const ROOM = { w: 12, d: 9, h: 3.2 };
const TABLE_H = 0.85;      // 沿墙实验桌高度
const ISLAND_H = 0.90;     // 中央岛台高度
const ISLAND = { w: 3.0, d: 1.2 };

// 桌面定义：{ x, z, w, d, h, rotY }。放置仪器时按点到矩形的最短距离选最近桌面。
const TABLES = [
  { x: 0, z: 0, w: ISLAND.w, d: ISLAND.d, h: ISLAND_H, rotY: 0, island: true },
  { x: 0.3, z: -ROOM.d / 2 + 1.05, w: 2.0, d: 0.7, h: 0.9, rotY: 0 },   // 讲台演示桌（黑板前）
  { x: -ROOM.w / 2 + 0.5, z: -2.6, w: 0.8, d: 2.4, h: TABLE_H, rotY: 0 },
  { x: -ROOM.w / 2 + 0.5, z: 1.4, w: 0.8, d: 2.4, h: TABLE_H, rotY: 0 },
  { x: ROOM.w / 2 - 0.5, z: 0, w: 0.8, d: 2.4, h: TABLE_H, rotY: 0 },
];

function std(color, opts = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.0, ...opts });
}

/** 取一个 box mesh，位置设到几何中心（box 的原点在自身中心） */
function box(w, h, d, mat, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// 容器可以叠在谁上面（放上去就自动吸附到对方顶部中心）
const ON_TOP_HOSTS = {
  wire_gauze: ['tripod'],
  beaker_100: ['wire_gauze', 'tripod'],
  beaker_250: ['wire_gauze', 'tripod'],
  flask_conical: ['wire_gauze', 'tripod'],
  alcohol_burner: ['tripod'],
  bunsen_burner: ['tripod'],
};
// 铁架台夹持（放到旁边就吸附到杆侧夹持位）
const CLAMP_HOSTS = {
  test_tube: ['iron_stand'],
  flask_round: ['iron_stand'],
};
const ASSEMBLE_RANGE = 0.3; // 水平距离阈值（米）：超过就不算「放到它附近」

// 溶液里不溶（保持固体/沉淀外观）的产物：难溶盐 / 难溶碱 / 金属 / 金属氧化物
const INSOLUBLE_PRODUCTS = new Set([
  'AgCl', 'BaSO4', 'CaSO4', 'CaCO3', 'BaCO3', 'Cu(OH)2', 'Fe(OH)3', 'Mg(OH)2', 'Al(OH)3',
  'CuO', 'Fe2O3', 'Fe3O4', 'ZnO', 'MgO', 'CaO', 'Na2O', 'Cu', 'Ag', 'Fe', 'Zn', 'Mg', 'Na', 'K',
]);

// 液体颜色取最深的那个（淡色溶液盖不过有色溶液）
function pickLiquidColor(liquids) {
  let best = null;
  let bestLum = 1;
  for (const c of liquids) {
    const col = new THREE.Color(c.color || '#cfe8ff');
    const lum = 0.299 * col.r + 0.587 * col.g + 0.114 * col.b;
    if (lum < bestLum) { bestLum = lum; best = c.color || '#cfe8ff'; }
  }
  return best || '#cfe8ff';
}

export class LabScene {
  constructor({ scene, assetBaseUrl = '/modes/', colliders = null, onCollidersChanged = null } = {}) {
    this.scene = scene;
    this.assetBaseUrl = assetBaseUrl;
    this.root = null;              // 本场景所有物件的父节点（dispose 时整棵摘掉）
    this.prototypes = { glassware: null, equipment: null, physics: null };   // glb 原型（按节点名索引）
    this.placed = [];              // [{ id, name, object, preset, x, y, z, rotY, contents, phenomena, collider, assembled }]
    this._nextId = 1;
    this._lodMode = 'high';
    this._loaded = false;
    this._surfaces = [];           // 可放置仪器的桌面网格（射线检测用，build 时填）
    this._itemRoot = null;         // 仪器专用父节点（与房间几何分开，搭建工具删仪器时不误伤房间）
    this._buildPromise = null;     // build() 幂等：重复调用返回同一个 Promise
    // 复杂碰撞（trimesh）：Game 的 colliders 数组直接传进来，房间 + 每件仪器各烘一份 push 进去。
    // 不传就退化为无碰撞（单独用 LabScene 画预览图时不需要物理）。
    this._colliders = Array.isArray(colliders) ? colliders : null;
    this._onCollidersChanged = typeof onCollidersChanged === 'function' ? onCollidersChanged : null;
    this._roomCollider = null;
    // 电路实物实验：导线（两端子之间）+ 最近一次求解结果；接线柱/导线/灯泡/开关刀闸都在这里管
    this.wires = [];               // [{ id, a:{id,t}, b:{id,t}, mesh }]
    this._nextWireId = 1;
    this._wireMat = null;          // 导线共用材质（dispose 时释放）
    this.circuitState = null;      // solveLabCircuit 的返回（CircuitExpPanel 读它）
    this._bursts = [];             // 瞬态现象特效（爆炸/强光/烟/放热），update(dt) 推进、到期释放
  }

  /** build() 幂等入口：重复调用不会重复建房间 */
  build() {
    if (!this._buildPromise) {
      this._buildPromise = this._build().catch((e) => {
        this._buildPromise = null; // 失败允许重试，否则一次网络抖动后实验室永远进不去
        throw e;
      });
    }
    return this._buildPromise;
  }

  async _build() {
    if (this.root) return this; // 防御：已建过
    this.root = new THREE.Group();
    this.root.name = 'lab-root';
    this.scene.add(this.root);
    this._buildRoom();
    this._buildLights();

    const counts = await this._loadPrototypes();
    this._placePresets();
    // 房间静态几何烘成一份 trimesh 碰撞体（仪器在 _itemRoot 里，烘焙时临时隐藏、单独烘）
    this._bakeRoomCollider();
    console.log('[LabScene] 实验室已建成，仪器原型', counts);
    return this;
  }

  // 加载两个 glb 并把每个顶层节点存成原型。失败必须出声，不能静默返回空场景。
  async _loadPrototypes() {
    const loader = new GLTFLoader();
    const load = (file) => new Promise((resolve, reject) => {
      loader.load(this.assetBaseUrl + file, resolve, undefined, reject);
    });
    const [g, e, p] = await Promise.all([
      load('lab-glassware.glb').catch((err) => { console.warn('[LabScene] 玻璃仪器模型加载失败:', err); return null; }),
      load('lab-equipment.glb').catch((err) => { console.warn('[LabScene] 设备模型加载失败:', err); return null; }),
      load('lab-physics.glb').catch((err) => { console.warn('[LabScene] 电学元件模型加载失败:', err); return null; }),
    ]);
    const collect = (gltf, bucket) => {
      if (!gltf || !gltf.scene) return 0;
      // 用 traverse 而不是只看 children：节点挂在哪一层都能取到，不依赖导出时的层级。
      // 多 primitive 的 mesh 会被 GLTFLoader 拆成「同名 Group + 多个同名子 Mesh」，first-wins 即可，
      // 遇到 Group 时优先保留 Group（它才带完整几何）。
      gltf.scene.traverse((o) => {
        if (o === gltf.scene || !o.name) return;
        const prev = bucket[o.name];
        if (!prev || (prev.isMesh && !o.isMesh)) bucket[o.name] = o;
      });
      // 玻璃：KHR_materials_transmission 会被 GLTFLoader 读成 MeshPhysicalMaterial.transmission，
      // 渲染时要额外跑一整趟透射离屏 pass —— GT 640 级 GPU 跑不动。这里在原型上一次性降级：
      // transmission=0 + 普通 transparent，视觉上仍是半透明玻璃，但只剩一趟普通渲染。
      // 注意：必须在克隆之前做：clone() 共享材质引用，但这里改的是材质本体，所有克隆一起受益。
      gltf.scene.traverse((o) => {
        if (!o.isMesh) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m) continue;
          if (typeof m.transmission === 'number' && m.transmission > 0) {
            m.transmission = 0;
            m.transparent = true;
            m.opacity = Math.min(typeof m.opacity === 'number' ? m.opacity : 1, 0.45);
            m.depthWrite = false;
            m.needsUpdate = true;
          }
        }
      });
      return Object.keys(bucket).length;
    };
    const ng = collect(g, this.prototypes.glassware = {});
    const ne = collect(e, this.prototypes.equipment = {});
    const np = collect(p, this.prototypes.physics = {});
    this._loaded = true;
    if (ng === 0 && ne === 0 && np === 0) {
      throw new Error('三个仪器模型都没加载到（lab-glassware.glb / lab-equipment.glb / lab-physics.glb）');
    }
    return { glassware: ng, equipment: ne, physics: np };
  }

  _buildRoom() {
    const R = this.root;
    const hw = ROOM.w / 2, hd = ROOM.d / 2;
    const wallT = 0.15;
    const DADO_H = 1.14; // 墙裙高度（瓷砖到 1.14m，上面刷漆）

    // ---------- 材质 ----------
    const floorMat = new THREE.MeshStandardMaterial({ map: floorTexture(ROOM.w / 2, ROOM.d / 2), roughness: 0.34, metalness: 0.03 });
    const wallMat = new THREE.MeshStandardMaterial({ map: wallTexture(3, 1), color: 0xfbf8f1, roughness: 0.94 });
    const trimMat = std(0x2b6a64, { roughness: 0.45, metalness: 0.15 });
    const skirtMat = std(0x3c464c, { roughness: 0.6 });
    const frameMat = std(0x33383d, { metalness: 0.45, roughness: 0.5 });
    const doorMat = std(0x7c5632, { roughness: 0.62 });
    // ⚠ 金属度不要拉太高：实验室没有环境贴图，metalness 高 + 无 env → 整根管子渲成死黑
    const steelMat = std(0xb6bec6, { metalness: 0.35, roughness: 0.3 });
    const darkMat = std(0x252b31, { roughness: 0.7 });
    const woodLightMat = std(0xc9a878, { roughness: 0.58 });
    const whitePanelMat = std(0xe6ebee, { roughness: 0.5, metalness: 0.05 });
    const paneMat = new THREE.MeshBasicMaterial({ map: skyTexture() });
    const glassSashMat = new THREE.MeshStandardMaterial({ color: 0xa9d8e2, transparent: true, opacity: 0.26, roughness: 0.08, metalness: 0.1, depthWrite: false });

    // ---------- 地面 / 天花板 ----------
    const floor = box(ROOM.w, 0.1, ROOM.d, floorMat, 0, -0.05, 0);
    floor.name = 'lab-floor';
    floor.castShadow = false;
    R.add(floor);

    // 天花板受不到主方向光直射，只靠环境光会发灰 → 给一点自发光让它读起来是白色吊顶
    const ceil = box(ROOM.w, 0.12, ROOM.d, std(0xf4f6f7, { roughness: 0.95, emissive: 0x242424 }), 0, ROOM.h + 0.06, 0);
    ceil.castShadow = false;
    R.add(ceil);

    // ---------- 四面墙 ----------
    const door = { x: 3.2, w: 1.0, h: 2.1 }; // 门洞：北墙（+z）右侧，1.0m x 2.1m
    R.add(box(ROOM.w, ROOM.h, wallT, wallMat, 0, ROOM.h / 2, -hd - wallT / 2));
    const leftW = door.x - door.w / 2 + hw;
    const rightW = hw - (door.x + door.w / 2);
    R.add(box(leftW, ROOM.h, wallT, wallMat, -hw + leftW / 2, ROOM.h / 2, hd + wallT / 2));
    R.add(box(rightW, ROOM.h, wallT, wallMat, door.x + door.w / 2 + rightW / 2, ROOM.h / 2, hd + wallT / 2));
    R.add(box(door.w, ROOM.h - door.h, wallT, wallMat, door.x, door.h + (ROOM.h - door.h) / 2, hd + wallT / 2));
    R.add(box(wallT, ROOM.h, ROOM.d + wallT * 2, wallMat, -hw - wallT / 2, ROOM.h / 2, 0));
    R.add(box(wallT, ROOM.h, ROOM.d + wallT * 2, wallMat, hw + wallT / 2, ROOM.h / 2, 0));

    // ---------- 墙裙（1.14m 瓷砖）+ 腰线 + 踢脚线 ----------
    const dadoMat = (rx) => new THREE.MeshStandardMaterial({ map: dadoTexture(rx, DADO_H / 0.6), roughness: 0.2, metalness: 0.02 });
    const addDado = (mat, w, x, z, ry) => {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(w, DADO_H), mat);
      p.position.set(x, DADO_H / 2, z);
      p.rotation.y = ry;
      p.receiveShadow = true;
      R.add(p);
    };
    addDado(dadoMat(ROOM.w / 0.6), ROOM.w, 0, -hd + 0.005, 0);
    addDado(dadoMat(leftW / 0.6), leftW, -hw + leftW / 2, hd - 0.005, Math.PI);
    addDado(dadoMat(rightW / 0.6), rightW, door.x + door.w / 2 + rightW / 2, hd - 0.005, Math.PI);
    addDado(dadoMat(ROOM.d / 0.6), ROOM.d, -hw + 0.005, 0, Math.PI / 2);
    addDado(dadoMat(ROOM.d / 0.6), ROOM.d, hw - 0.005, 0, -Math.PI / 2);

    const trimY = DADO_H + 0.015;
    R.add(box(ROOM.w, 0.05, 0.03, trimMat, 0, trimY, -hd + 0.015));
    R.add(box(leftW, 0.05, 0.03, trimMat, -hw + leftW / 2, trimY, hd - 0.015));
    R.add(box(rightW, 0.05, 0.03, trimMat, door.x + door.w / 2 + rightW / 2, trimY, hd - 0.015));
    R.add(box(0.03, 0.05, ROOM.d, trimMat, -hw + 0.015, trimY, 0));
    R.add(box(0.03, 0.05, ROOM.d, trimMat, hw - 0.015, trimY, 0));
    // 踢脚线
    R.add(box(ROOM.w, 0.09, 0.025, skirtMat, 0, 0.045, -hd + 0.013));
    R.add(box(leftW, 0.09, 0.025, skirtMat, -hw + leftW / 2, 0.045, hd - 0.013));
    R.add(box(rightW, 0.09, 0.025, skirtMat, door.x + door.w / 2 + rightW / 2, 0.045, hd - 0.013));
    R.add(box(0.025, 0.09, ROOM.d, skirtMat, -hw + 0.013, 0.045, 0));
    R.add(box(0.025, 0.09, ROOM.d, skirtMat, hw - 0.013, 0.045, 0));

    // ---------- 门：门框 + 门板 + 观察窗 + 把手 + 门牌 + 安全出口灯箱 ----------
    const fz = hd + wallT / 2;
    R.add(box(0.08, door.h + 0.08, wallT + 0.06, frameMat, door.x - door.w / 2 - 0.04, (door.h + 0.08) / 2, fz));
    R.add(box(0.08, door.h + 0.08, wallT + 0.06, frameMat, door.x + door.w / 2 + 0.04, (door.h + 0.08) / 2, fz));
    R.add(box(door.w + 0.16, 0.08, wallT + 0.06, frameMat, door.x, door.h + 0.04, fz));
    const doorPanel = box(door.w - 0.04, door.h - 0.02, 0.04, doorMat, door.x, door.h / 2, fz);
    doorPanel.name = 'lab-door';
    R.add(doorPanel);
    // 观察窗（黑框 + 玻璃）
    R.add(box(0.34, 0.46, 0.055, frameMat, door.x, 1.52, fz));
    const dGlass = box(0.28, 0.4, 0.062, paneMat, door.x, 1.52, fz);
    dGlass.castShadow = false;
    R.add(dGlass);
    // 把手
    R.add(box(0.16, 0.035, 0.035, steelMat, door.x - 0.34, 1.02, fz - 0.06));
    R.add(box(0.04, 0.08, 0.05, steelMat, door.x - 0.43, 1.02, fz - 0.035));
    // 门牌（内侧）
    const plaque = new THREE.Mesh(
      new THREE.PlaneGeometry(0.86, 0.215),
      new THREE.MeshStandardMaterial({ map: plaqueTexture(), roughness: 0.55, metalness: 0.1 })
    );
    plaque.position.set(door.x, 2.46, hd - 0.006);
    plaque.rotation.y = Math.PI;
    R.add(plaque);
    // 安全出口灯箱
    const exitBox = box(0.52, 0.17, 0.06, new THREE.MeshBasicMaterial({ map: exitTexture() }), door.x, 2.82, hd - 0.035);
    exitBox.castShadow = false;
    R.add(exitBox);

    // ---------- 窗：天空贴图 + 窗框 + 窗台 ----------
    const addWindow = (x, y, z, rotY) => {
      const g = new THREE.Group();
      g.position.set(x, y, z);
      g.rotation.y = rotY;
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 1.3), paneMat);
      g.add(pane);
      const fr = 0.06, frD = 0.05;
      const bars = [
        [1.8 + fr * 2, fr, 0, 1.3 / 2 + fr / 2],
        [1.8 + fr * 2, fr, 0, -1.3 / 2 - fr / 2],
        [fr, 1.3, -1.8 / 2 - fr / 2, 0],
        [fr, 1.3, 1.8 / 2 + fr / 2, 0],
        [0.04, 1.3, 0, 0],
        [1.8, 0.04, 0, 0],
      ];
      for (const [w, h, ox, oy] of bars) {
        const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, frD), frameMat);
        b.position.set(ox, oy, 0.01);
        g.add(b);
      }
      const sill = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.04, 0.14), std(0xe9e4d8, { roughness: 0.6 }));
      sill.position.set(0, -0.67, 0.07);
      sill.receiveShadow = true;
      g.add(sill);
      R.add(g);
    };
    addWindow(-2.2, 1.7, -hd + 0.012, 0);          // 南墙
    addWindow(-2.2, 1.7, hd - 0.012, Math.PI);     // 北墙（门在右侧，窗放左侧）
    addWindow(-hw + 0.012, 1.7, -1.5, Math.PI / 2); // 西墙
    addWindow(hw - 0.012, 1.7, -1.5, -Math.PI / 2); // 东墙

    // ---------- 天花板：8 盏嵌入式平板灯（自发光，不额外增加光源数） ----------
    const lampMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1.35, roughness: 0.6 });
    const lampTrim = std(0xb9bfc4, { metalness: 0.3, roughness: 0.5 });
    for (const lx of [-4.2, -1.4, 1.4, 4.2]) {
      for (const lz of [-2.0, 2.0]) {
        const t = box(1.34, 0.03, 0.5, lampTrim, lx, ROOM.h - 0.02, lz);
        t.castShadow = false;
        R.add(t);
        const p = box(1.26, 0.02, 0.42, lampMat, lx, ROOM.h - 0.04, lz);
        p.castShadow = false;
        R.add(p);
      }
    }

    // ---------- 黑板（南墙）：木框 + 反应方程式 + 粉笔槽 ----------
    const bb = { x: 0.3, y: 1.64, w: 2.5, h: 1.2, z: -hd + 0.03 };
    const boardFace = new THREE.Mesh(
      new THREE.PlaneGeometry(bb.w - 0.1, bb.h - 0.1),
      new THREE.MeshStandardMaterial({ map: boardTexture(), roughness: 0.86 })
    );
    boardFace.position.set(bb.x, bb.y, bb.z);
    boardFace.receiveShadow = true;
    R.add(boardFace);
    const bbFrame = std(0x8a5a30, { roughness: 0.55 });
    R.add(box(bb.w, 0.06, 0.05, bbFrame, bb.x, bb.y + bb.h / 2, bb.z + 0.006));
    R.add(box(bb.w, 0.06, 0.05, bbFrame, bb.x, bb.y - bb.h / 2, bb.z + 0.006));
    R.add(box(0.06, bb.h, 0.05, bbFrame, bb.x - bb.w / 2, bb.y, bb.z + 0.006));
    R.add(box(0.06, bb.h, 0.05, bbFrame, bb.x + bb.w / 2, bb.y, bb.z + 0.006));
    // 粉笔槽 + 粉笔 + 板擦
    R.add(box(bb.w * 0.88, 0.03, 0.09, bbFrame, bb.x, bb.y - bb.h / 2 - 0.045, bb.z + 0.05));
    R.add(box(0.07, 0.012, 0.012, std(0xf3f1e8), bb.x - 0.6, bb.y - bb.h / 2 - 0.024, bb.z + 0.055));
    R.add(box(0.05, 0.012, 0.012, std(0xf0d878), bb.x - 0.5, bb.y - bb.h / 2 - 0.024, bb.z + 0.055));
    R.add(box(0.12, 0.04, 0.05, std(0x2a2f33), bb.x + 0.72, bb.y - bb.h / 2 - 0.02, bb.z + 0.055));

    // ---------- 挂墙图表：元素周期表（南墙）、安全守则（北墙）、实验安排（北墙左） ----------
    const addPoster = (tex, w, h, x, y, z, ry) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8 }));
      m.position.set(x, y, z);
      m.rotation.y = ry;
      R.add(m);
    };
    addPoster(periodicTexture(), 1.56, 0.975, 3.3, 1.78, -hd + 0.012, 0);
    addPoster(posterTexture(), 0.78, 1.0, 0.6, 1.78, hd - 0.012, Math.PI);
    addPoster(scheduleTexture(), 0.9, 0.675, -4.45, 1.78, hd - 0.012, Math.PI);

    // ---------- 通风橱（南墙左段） ----------
    const fhX = -4.2, fhZ = -hd + 0.34;
    R.add(box(1.5, 0.8, 0.62, woodLightMat, fhX, 0.4, fhZ));                  // 下柜
    R.add(box(0.42, 0.03, 0.02, steelMat, fhX - 0.36, 0.66, fhZ + 0.32));     // 柜门拉手
    R.add(box(0.42, 0.03, 0.02, steelMat, fhX + 0.36, 0.66, fhZ + 0.32));
    R.add(box(1.58, 0.05, 0.68, darkMat, fhX, 0.825, fhZ));                   // 台面
    R.add(box(1.42, 1.18, 0.02, std(0x1d2328, { roughness: 0.8 }), fhX, 1.44, -hd + 0.12)); // 内胆背板
    R.add(box(0.05, 1.26, 0.62, whitePanelMat, fhX - 0.725, 1.48, fhZ));      // 侧板
    R.add(box(0.05, 1.26, 0.62, whitePanelMat, fhX + 0.725, 1.48, fhZ));
    R.add(box(1.5, 0.14, 0.68, whitePanelMat, fhX, 2.18, fhZ));               // 顶罩
    const sash = box(1.42, 0.74, 0.015, glassSashMat, fhX, 1.62, fhZ + 0.3);  // 玻璃视窗
    sash.castShadow = false;
    R.add(sash);
    R.add(box(1.42, 0.04, 0.03, steelMat, fhX, 1.25, fhZ + 0.3));             // 视窗拉手
    const duct = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.92, 20), whitePanelMat);
    duct.position.set(fhX, 2.71, fhZ - 0.06);
    duct.castShadow = true;
    R.add(duct);
    const flange = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.05, 20), steelMat);
    flange.position.set(fhX, 2.33, fhZ - 0.06);
    R.add(flange);

    // ---------- 水槽柜（西墙两张桌子之间） ----------
    const skX = -hw + 0.3, skZ = -0.6;
    R.add(box(0.56, 0.8, 1.16, woodLightMat, skX, 0.4, skZ));
    R.add(box(0.62, 0.05, 1.24, std(0x7f8d93, { roughness: 0.35, metalness: 0.1 }), skX, 0.825, skZ));
    R.add(box(0.4, 0.02, 0.52, std(0x2e363b, { roughness: 0.5 }), skX + 0.02, 0.855, skZ)); // 水盆
    const pipe = (r, len, x, y, z, alongX) => {
      const g = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 14), steelMat);
      if (alongX) g.rotation.z = Math.PI / 2;
      g.position.set(x, y, z);
      g.castShadow = true;
      R.add(g);
      return g;
    };
    pipe(0.018, 0.3, skX - 0.18, 1.0, skZ, false);
    pipe(0.015, 0.2, skX - 0.08, 1.15, skZ, true);
    pipe(0.015, 0.12, skX + 0.02, 1.09, skZ, false);
    R.add(box(0.05, 0.03, 0.14, steelMat, skX - 0.18, 0.9, skZ)); // 龙头底座
    // 柜门缝
    R.add(box(0.012, 0.72, 0.012, darkMat, skX + 0.285, 0.4, skZ));

    // ---------- 试剂架（东墙）：三层木搁板 + 立柱 + 一排试剂瓶（合并成 1 个 mesh） ----------
    const shelfX = hw - 0.19;
    const shelfZ0 = 0.25, shelfZ1 = 3.65, shelfLen = shelfZ1 - shelfZ0, shelfZc = (shelfZ0 + shelfZ1) / 2;
    for (const y of [1.32, 1.72, 2.12]) R.add(box(0.34, 0.035, shelfLen, woodLightMat, shelfX, y, shelfZc));
    for (const z of [shelfZ0 + 0.04, shelfZc, shelfZ1 - 0.04]) {
      R.add(box(0.05, 1.04, 0.05, steelMat, shelfX + 0.05, 1.68, z));
    }
    const bottleColors = [0x8a5322, 0x5d3a1c, 0xcfe2e8, 0x4f8a6a, 0xcfe2e8, 0x9db8c4, 0x7a4a22, 0xb8ccd6];
    const bottleParts = [];
    const shelfTops = [1.32 + 0.0175, 1.72 + 0.0175, 2.12 + 0.0175];
    let bi = 0;
    for (let si = 0; si < shelfTops.length; si++) {
      const y0 = shelfTops[si];
      for (let z = shelfZ0 + 0.16; z < shelfZ1 - 0.12; z += 0.2) {
        if (bi % 9 === 5) { bi++; continue; } // 留空位，不要排成货架
        const col = bottleColors[bi % bottleColors.length];
        const sc = (bi % 5 === 1) ? 1.25 : 1;
        const x = shelfX + (bi % 2 ? 0.045 : -0.045);
        bottleParts.push({ geo: new THREE.CylinderGeometry(0.036 * sc, 0.036 * sc, 0.135 * sc, 12), color: col, matrix: m4(x, y0 + 0.0675 * sc, z) });
        bottleParts.push({ geo: new THREE.CylinderGeometry(0.017 * sc, 0.026 * sc, 0.05 * sc, 10), color: col, matrix: m4(x, y0 + 0.16 * sc, z) });
        bottleParts.push({ geo: new THREE.CylinderGeometry(0.021 * sc, 0.021 * sc, 0.02 * sc, 10), color: (bi % 4 === 0) ? 0xd8d2c4 : 0x2b2f33, matrix: m4(x, y0 + 0.195 * sc, z) });
        bi++;
      }
    }
    const shelfBottles = mergedColored(bottleParts, 'lab-shelf-bottles');
    if (shelfBottles) R.add(shelfBottles);

    // ---------- 实验凳（岛台两侧各三张，合并成 1 个 mesh） ----------
    const stoolParts = [];
    const stoolPos = [[-1.1, -1.0], [0, -1.0], [1.1, -1.0], [-1.1, 1.0], [0, 1.0], [1.1, 1.0]];
    for (const [sx, sz] of stoolPos) {
      stoolParts.push({ geo: new THREE.CylinderGeometry(0.17, 0.17, 0.045, 20), color: 0xb98a58, matrix: m4(sx, 0.55, sz) });
      stoolParts.push({ geo: new THREE.CylinderGeometry(0.026, 0.026, 0.5, 12), color: 0x9aa1a8, matrix: m4(sx, 0.28, sz) });
      stoolParts.push({ geo: new THREE.CylinderGeometry(0.15, 0.17, 0.03, 16), color: 0x6f767d, matrix: m4(sx, 0.02, sz) });
      stoolParts.push({ geo: new THREE.TorusGeometry(0.12, 0.011, 6, 18), color: 0x8b9299, matrix: new THREE.Matrix4().makeRotationX(Math.PI / 2).setPosition(sx, 0.22, sz) });
    }
    const stools = mergedColored(stoolParts, 'lab-stools');
    if (stools) R.add(stools);

    // ---------- 岛台两端的洗涤槽 + 水龙头 + 气体考克 ----------
    for (const sx of [-1.14, 1.14]) {
      R.add(box(0.36, 0.012, 0.26, std(0x39434a, { roughness: 0.45, metalness: 0.2 }), sx, 0.906, 0));
      const a = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.3, 12), steelMat);
      a.position.set(sx, 1.05, -0.34);
      R.add(a);
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.16, 12), steelMat);
      b.rotation.x = Math.PI / 2;
      b.position.set(sx, 1.2, -0.26);
      R.add(b);
      R.add(box(0.05, 0.05, 0.05, std(0xd9a520, { roughness: 0.5, metalness: 0.4 }), sx, 0.93, 0.38)); // 气体考克
    }

    // ---------- 灭火器（门边） ----------
    const ex = 5.15, ez = 4.15;
    const ext = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.44, 16), std(0xc0392b, { roughness: 0.45, metalness: 0.15 }));
    ext.position.set(ex, 0.22, ez);
    ext.castShadow = true;
    R.add(ext);
    const extTop = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.08, 12), std(0x222528, { roughness: 0.5 }));
    extTop.position.set(ex, 0.48, ez);
    R.add(extTop);
    R.add(box(0.03, 0.24, 0.03, steelMat, ex + 0.09, 0.4, ez));

    // ---------- 实验桌（岛台 / 讲台演示桌 / 沿墙桌） ----------
    this._surfaces.length = 0;
    for (const t of TABLES) {
      const top = box(t.w, 0.06, t.d, woodLightMat, t.x, t.h - 0.03, t.z);
      top.name = t.island ? 'lab-island-top' : 'lab-table-top';
      top.userData.labSurfaceY = t.h;
      R.add(top);
      this._surfaces.push(top); // 搭建工具做射线只打这一组，不用每帧遍历整棵树
      // 桌腿：四角各一根
      const legMat = std(0x5c6168, { metalness: 0.3, roughness: 0.45 });
      const dx = t.w / 2 - 0.08, dz = t.d / 2 - 0.08;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const leg = box(0.05, t.h - 0.06, 0.05, legMat, t.x + sx * dx, (t.h - 0.06) / 2, t.z + sz * dz);
          leg.castShadow = false;
          R.add(leg);
        }
      }
    }

    // 仪器专用父节点：与房间几何分开，搭建工具删仪器 / 清空时只动这一棵
    this._itemRoot = new THREE.Group();
    this._itemRoot.name = 'lab-items';
    R.add(this._itemRoot);
  }

  _buildLights() {
    const R = this.root;
    // 环境光：室内基础亮度
    const amb = new THREE.AmbientLight(0xffffff, 0.55);
    amb.name = 'lab-ambient';
    R.add(amb);

    // 主方向光：唯一投影光源（本机 GPU 弱，只开这一盏阴影）
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.1);
    sun.position.set(4, 6, 3);
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
    sun.shadow.camera.left = -8;
    sun.shadow.camera.right = 8;
    sun.shadow.camera.top = 8;
    sun.shadow.camera.bottom = -8;
    sun.shadow.camera.near = 0.5;
    sun.shadow.camera.far = 20;
    sun.shadow.bias = -0.0008;
    sun.name = 'lab-sun';
    R.add(sun);

    // 两盏天花板点光：补足房间两侧，不投影
    for (const x of [-3, 3]) {
      const p = new THREE.PointLight(0xffffff, 0.35, 14, 2);
      p.position.set(x, ROOM.h - 0.4, 0);
      p.name = 'lab-point';
      R.add(p);
    }
  }

  /**
   * 按节点名从原型表克隆一件仪器，三级 LOD 全带上，按当前模式设可见性。
   * 模型缺失时不抛异常，而是退化为半透明占位盒（返回 group.userData.placeholder = true），
   * 否则一件模型缺失会让整个 build() / 放置流程挂掉。
   */
  _instantiate(name) {
    const meta = LAB_ITEMS.find((i) => i.name === name);
    const bucket = meta ? this.prototypes[meta.glb] : null;
    const proto = bucket && bucket[name];
    const g = new THREE.Group();
    g.name = 'lab-item-' + name;
    if (!proto) {
      console.warn('[LabScene] 仪器模型缺少节点，用占位盒代替:', name);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.08), std(0x9fb3c8, { roughness: 0.4, transparent: true, opacity: 0.6 }));
      m.position.y = 0.05;
      g.add(m);
      g.userData.placeholder = true;
      g.userData.lods = [m];
      return g;
    }
    const isGlass = meta.glb === 'glassware';
    // 每级 LOD：没有 lod2 就用 lod1，再没有就用 lod0（_applyLod 里做回退，这里只负责收集）
    const lods = [
      { node: proto, mode: 'high' },
      { node: bucket[name + '_lod1'], mode: 'mid' },
      { node: bucket[name + '_lod2'], mode: 'low' },
    ];
    const variants = [];
    for (const v of lods) {
      if (!v.node) continue;
      const clone = v.node.clone(true);
      // 玻璃仪器：透明 + 提高渲染顺序，避免和桌面/其他透明体排序错乱；不投影（透明物投影会整块发黑）
      if (isGlass) {
        clone.traverse((o) => {
          if (!o.isMesh) return;
          o.renderOrder = 10;
          o.castShadow = false;
          o.receiveShadow = false;
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) {
            if (!m) continue;
            m.transparent = true;
            m.depthWrite = false;
          }
        });
      } else {
        clone.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      }
      clone.visible = v.mode === this._lodMode;
      clone.userData.labLod = v.mode;
      g.add(clone);
      variants.push(clone);
    }
    g.userData.lods = variants;
    return g;
  }

  /** 切一个 group 的 LOD（带回退：没有该级就退到更低精度） */
  _applyLod(object, mode) {
    const lods = object.userData.lods;
    if (!lods || !lods.length) return;
    // 候选顺序：先找目标级，再往更低精度找
    const order = mode === 'low' ? ['low', 'mid', 'high'] : mode === 'mid' ? ['mid', 'low', 'high'] : ['high', 'mid', 'low'];
    let want = order.find((m) => lods.some((l) => l.userData.labLod === m)) || null;
    for (const l of lods) l.visible = !!want && l.userData.labLod === want;
  }

  /** 桌面上预置几件仪器，让空房间不至于太寡淡 */
  _placePresets() {
    const presets = [
      // 中央岛台（避开两端 x≈±1.14 的洗涤槽与 z≈-0.34 的水龙头）
      ['beaker_250', 0, -0.32], ['flask_conical', 0.42, 0.15], ['test_tube', -0.55, 0.3],
      ['iron_stand', -0.78, -0.05], ['alcohol_burner', -0.45, -0.32], ['graduated_cylinder', 0.85, -0.28],
      // 讲台演示桌（黑板前）
      ['flask_round', -0.45, -3.45], ['bunsen_burner', 0.45, -3.45], ['tripod', 0.45, -3.45], ['beaker_100', 0.85, -3.38],
      // 沿墙实验桌
      ['beaker_100', -ROOM.w / 2 + 0.5, -3.2], ['graduated_cylinder', -ROOM.w / 2 + 0.5, -1.8],
      ['tripod', ROOM.w / 2 - 0.5, 0.6], ['wire_gauze', ROOM.w / 2 - 0.5, -0.4], ['watch_glass', ROOM.w / 2 - 0.5, 1.1],
    ];
    for (const [name, x, z] of presets) {
      try {
        this.placeItem(name, x, z, 0, { preset: true });
      } catch (e) {
        console.warn('[LabScene] 预置仪器失败（跳过）:', name, e && e.message ? e.message : e);
      }
    }
  }

  /** 找点 (x,z) 落在哪张桌面上，返回 { y, table } 或 null */
  _tableAt(x, z) {
    let best = null;
    for (const t of TABLES) {
      const inX = Math.abs(x - t.x) <= t.w / 2;
      const inZ = Math.abs(z - t.z) <= t.d / 2;
      if (inX && inZ) {
        if (!best || t.h > best.h) best = t;
      }
    }
    return best ? { y: best.h, table: best } : null;
  }

  /**
   * 桌面高度（世界坐标），放置仪器用。
   * 不传参数 → 中央岛台高度（主操作区，也是搭建工具的默认吸附高度）；
   * 传 (x, z) → 该点所在桌面的高度；点不在任何桌面上时回退岛台高度（而不是落到地面）。
   */
  getTopSurfaceY(x, z) {
    if (x == null || z == null) return ISLAND_H;
    const hit = this._tableAt(x, z);
    return hit ? hit.y : ISLAND_H;
  }

  /** 玩家出生点：门内一步（北墙门洞在 x=3.2），y 是眼睛高度（PLAYER_HEIGHT） */
  getSpawnPoint() {
    return { x: 3.2, y: 1.7, z: 3.4 };
  }

  /** 可活动边界（空气墙），房间内缩 0.4m。Game 把它交给 _applyBoundary 即可。 */
  getBounds() {
    return { minX: -ROOM.w / 2 + 0.4, maxX: ROOM.w / 2 - 0.4, minZ: -ROOM.d / 2 + 0.4, maxZ: ROOM.d / 2 - 0.4 };
  }

  /** 可放置仪器的桌面网格（搭建工具做射线用，避免每帧遍历整棵树） */
  getSurfaceMeshes() {
    return this._surfaces.slice();
  }

  /**
   * 放一件仪器。y 固定取该点桌面高度（点不在桌面上时取岛台高度，绝不落到地面）；
   * rotY 单位是「度」。返回 { id, name, object, preset, x, y, z, rotY }，name 未登记时返回 null。
   */
  placeItem(name, x, z, rotY = 0, opts = {}) {
    const meta = LAB_ITEMS.find((i) => i.name === name);
    if (!meta) {
      console.warn('[LabScene] placeItem: 未登记的仪器名，已忽略:', name);
      return null;
    }
    const px = Number(x), pz = Number(z);
    if (!Number.isFinite(px) || !Number.isFinite(pz)) {
      console.warn('[LabScene] placeItem: 坐标不是有限数，已忽略:', name, x, z);
      return null;
    }
    const object = this._instantiate(name);
    const y = this.getTopSurfaceY(px, pz);
    const r = Number.isFinite(Number(rotY)) ? Number(rotY) : 0;
    object.position.set(px, y, pz);
    object.rotation.y = r * DEG; // 度 → 弧度（全项目 rotY 单位是度）
    (this._itemRoot || this.root).add(object);
    const item = {
      id: this._nextId++, name, object, preset: !!opts.preset, x: px, y, z: pz, rotY: r,
      contents: [],      // 容器里的药品：[{ id, name, formula, kind: 'liquid'|'solid', color }]
      phenomena: [],     // 最近一次反应的现象（gas / precipitate / exothermic …）
      collider: null,    // 这件仪器的 trimesh 碰撞体（push 在 colliders 里）
      assembled: null,   // 组装关系：{ hostId, role: 'onTop' | 'under' | 'clamp' }
      heated: false,
      closed: false,     // 电学开关：闭合 true / 断开 false（其他元件不用）
    };
    object.userData.labId = item.id;
    this.placed.push(item);
    // 组装吸附：放到三脚架 / 石棉网 / 铁架台附近时吸附上去（在烘碰撞之前，烘的就是吸附后的位置）
    try { this._tryAssemble(item); } catch (e) { console.warn('[LabScene] 组装吸附失败:', e); }
    this._bakeItemCollider(item);
    this._initCircuitVisuals(item);   // 电学元件：接线柱红黑小帽 / 灯泡发光体 / 开关刀闸
    if (isCircuitItem(name)) this._refreshCircuit();
    return item;
  }

  removeItem(id) {
    const i = this.placed.findIndex((p) => p.id === id);
    if (i < 0) return false;
    const [item] = this.placed.splice(i, 1);
    // 有别的仪器组装在它上面 → 先拆下来放回桌面（否则悬空/碰撞留在原地）
    this._detachChildren(item);
    this._removeCollider(item.collider);
    item.collider = null;
    this._disposeFx(item);
    // 连着这件仪器的导线一起拆掉（否则导线的另一端悬空、求解器里全是废边）
    let hadWire = false;
    for (const w of this.wires.filter((x) => x.a.id === id || x.b.id === id)) {
      hadWire = this.removeWire(w.id, true) || hadWire;
    }
    this._disposeCircuitVisuals(item);
    (this._itemRoot || this.root).remove(item.object);
    // 注意：不能 dispose 克隆体的 geometry / material：它们与 glb 原型共享，dispose 一次全体仪器都消失。
    // 资源统一在 LabScene.dispose() 里释放一次。
    if (hadWire || isCircuitItem(item.name)) this._refreshCircuit();
    return true;
  }

  // =========================================================================
  // 电路实物实验：接线柱 / 导线 / 开关刀闸 / 灯泡发光 / 求解
  // =========================================================================
  /** 端子局部坐标 → 世界坐标（item.rotY 单位是度，绕 Y 轴转） */
  terminalWorld(item, t) {
    const m = item ? CIRCUIT_META[item.name] : null;
    if (!m) return null;
    const p = m.terminals[t];
    if (!p) return null;
    const a = (item.rotY || 0) * DEG;
    const c = Math.cos(a), s = Math.sin(a);
    return new THREE.Vector3(
      item.x + p[0] * c + p[2] * s,
      item.y + p[1],
      item.z - p[0] * s + p[2] * c,
    );
  }

  _ensureTermMats() {
    if (this._termMats) return this._termMats;
    this._termMats = {
      red: new THREE.MeshStandardMaterial({ color: 0xc0392b, roughness: 0.45, emissive: 0x3a0d08, emissiveIntensity: 0.4 }),
      black: new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.5 }),
      gold: new THREE.MeshStandardMaterial({ color: 0xc9a34a, roughness: 0.3, metalness: 0.45 }),
    };
    return this._termMats;
  }

  _ensureWireMats() {
    if (this._wireMats) return this._wireMats;
    this._wireMats = {
      red: new THREE.MeshStandardMaterial({ color: 0xb83232, roughness: 0.55, metalness: 0.05 }),
      black: new THREE.MeshStandardMaterial({ color: 0x24282f, roughness: 0.6, metalness: 0.05 }),
    };
    return this._wireMats;
  }

  /** 电学元件摆放后的可视化附件：接线柱色帽（电池 红=正/黑=负）、灯泡发光体+点光、开关刀闸 */
  _initCircuitVisuals(item) {
    if (!item || !isCircuitItem(item.name)) return;
    const m = CIRCUIT_META[item.name];
    const g = item.object;
    const tm = this._ensureTermMats();
    const extraGeos = [];
    const extraMats = [];
    // 接线柱色帽（罩住模型里的小圆帽，>= 模型 4.6mm 半径才能看见）
    const capGeo = new THREE.SphereGeometry(0.0052, 10, 8);
    extraGeos.push(capGeo);
    for (let t = 0; t < 2; t++) {
      const p = m.terminals[t];
      let mat = tm.gold;
      if (m.type === 'battery') mat = t === 0 ? tm.red : tm.black;
      else if (m.type === 'switch') mat = tm.gold;
      else mat = tm.gold;
      const cap = new THREE.Mesh(capGeo, mat);
      cap.position.set(p[0], p[1], p[2]);
      cap.castShadow = false;
      cap.receiveShadow = false;
      cap.name = 'lab-terminal';
      g.add(cap);
    }
    const vis = { extraGeos, extraMats, glow: null, glowMat: null, light: null, bladePivot: null };

    if (m.type === 'bulb') {
      const bc = m.bulbCenter;
      const glowGeo = new THREE.SphereGeometry(0.0125, 12, 10);
      const glowMat = new THREE.MeshStandardMaterial({
        color: 0xfff1c0, emissive: 0xffc056, emissiveIntensity: 0,
        transparent: true, opacity: 0, roughness: 0.3, depthWrite: false,
      });
      const glow = new THREE.Mesh(glowGeo, glowMat);
      glow.position.set(bc[0], bc[1], bc[2]);
      glow.name = 'lab-bulb-glow';
      glow.visible = false;
      glow.castShadow = false;
      glow.receiveShadow = false;
      g.add(glow);
      const light = new THREE.PointLight(0xffc56b, 0, 2.4, 2);
      light.position.set(bc[0], bc[1], bc[2]);
      g.add(light);
      extraGeos.push(glowGeo);
      extraMats.push(glowMat);
      vis.glow = glow;
      vis.glowMat = glowMat;
      vis.light = light;
    } else if (m.type === 'switch') {
      // 刀闸：铰在左柱顶，闭合平放搭到右柱，断开时绕 Z 抬起（+Z 旋转把 +X 端抬起）
      const h = m.hinge;
      const L = m.bladeLen;
      const pivot = new THREE.Group();
      pivot.position.set(h[0], h[1], h[2]);
      pivot.name = 'lab-switch-blade';
      const bGeo = new THREE.BoxGeometry(L, 0.004, 0.010);
      bGeo.translate(L / 2, 0.002, 0);
      const bMat = new THREE.MeshStandardMaterial({ color: 0xc9a34a, roughness: 0.3, metalness: 0.5 });
      const blade = new THREE.Mesh(bGeo, bMat);
      blade.castShadow = true;
      pivot.add(blade);
      const kGeo = new THREE.SphereGeometry(0.0065, 10, 8);
      const kMat = new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.5 });
      const knobM = new THREE.Mesh(kGeo, kMat);
      knobM.position.set(L + 0.004, 0.004, 0);
      pivot.add(knobM);
      pivot.rotation.z = 0.62; // 默认断开（与 item.closed=false 一致）
      g.add(pivot);
      extraGeos.push(bGeo, kGeo);
      extraMats.push(bMat, kMat);
      vis.bladePivot = pivot;
    }
    item._cvis = vis;
  }

  _disposeCircuitVisuals(item) {
    const v = item && item._cvis;
    if (!v) return;
    if (v.light && v.light.parent) v.light.parent.remove(v.light);
    if (v.glow && v.glow.parent) v.glow.parent.remove(v.glow);
    for (const gg of v.extraGeos || []) gg.dispose();
    for (const mm of v.extraMats || []) mm.dispose();
    item._cvis = null;
  }

  /** 端子是否已经接了一根导线（每个接线柱只接一根） */
  _terminalBusy(ref) {
    return this.wires.some((w) =>
      (w.a.id === ref.id && w.a.t === ref.t) || (w.b.id === ref.id && w.b.t === ref.t));
  }

  _buildWireMesh(w) {
    const a = this.placed.find((p) => p.id === w.a.id);
    const b = this.placed.find((p) => p.id === w.b.id);
    if (!a || !b) return;
    const pa = this.terminalWorld(a, w.a.t);
    const pb = this.terminalWorld(b, w.b.t);
    if (!pa || !pb) return;
    const dist = pa.distanceTo(pb);
    const mid = pa.clone().add(pb).multiplyScalar(0.5);
    mid.y += 0.028 + Math.min(0.10, dist * 0.16);
    const curve = new THREE.QuadraticBezierCurve3(pa, mid, pb);
    const segs = Math.max(10, Math.min(30, Math.round(dist * 46)));
    const geo = new THREE.TubeGeometry(curve, segs, 0.0024, 6, false);
    const ma = CIRCUIT_META[a.name], mb = CIRCUIT_META[b.name];
    const onPositive = (ma.type === 'battery' && w.a.t === 0) || (mb.type === 'battery' && w.b.t === 0);
    const mat = this._ensureWireMats()[onPositive ? 'red' : 'black'];
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'lab-wire';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    (this._itemRoot || this.root).add(mesh);
    w.mesh = mesh;
  }

  /** 连一根导线（两个接线柱之间）。返回 { ok, id?, error? } */
  addWire(a, b) {
    const fail = (error) => ({ ok: false, error });
    if (!a || !b) return fail('导线两端不完整');
    const ia = this.placed.find((p) => p.id === a.id);
    const ib = this.placed.find((p) => p.id === b.id);
    if (!ia || !ib) return fail('元件已经不在桌上了');
    if (!isCircuitItem(ia.name) || !isCircuitItem(ib.name)) return fail('只能连接电学元件的接线柱');
    if (a.id === b.id && a.t === b.t) return fail('同一个接线柱不能连两次');
    if (this._terminalBusy(a) || this._terminalBusy(b)) return fail('这个接线柱已经接了一根导线');
    const w = { id: this._nextWireId++, a: { id: a.id, t: a.t }, b: { id: b.id, t: b.t }, mesh: null };
    this.wires.push(w);
    this._buildWireMesh(w);
    this._refreshCircuit();
    return { ok: true, id: w.id };
  }

  /** 拆导线；silent=true 时不重算（removeItem 里批量拆完自己重算一次） */
  removeWire(id, silent = false) {
    const i = this.wires.findIndex((w) => w.id === id);
    if (i < 0) return false;
    const [w] = this.wires.splice(i, 1);
    if (w.mesh) {
      if (w.mesh.parent) w.mesh.parent.remove(w.mesh);
      if (w.mesh.geometry) w.mesh.geometry.dispose();
      w.mesh = null;
    }
    if (!silent) this._refreshCircuit();
    return true;
  }

  /** 拨动单刀开关，返回新的闭合状态 */
  toggleSwitch(item) {
    if (!item || !isCircuitItem(item.name) || CIRCUIT_META[item.name].type !== 'switch') return false;
    item.closed = !item.closed;
    this._refreshCircuit();
    return item.closed;
  }

  /** 重算电路并刷新视觉（灯泡亮度 / 开关刀闸角度）；返回 solveLabCircuit 的结果 */
  _refreshCircuit() {
    const st = solveLabCircuit(this.placed, this.wires);
    this.circuitState = st;
    for (const it of this.placed) {
      const m = CIRCUIT_META[it.name];
      const v = it._cvis;
      if (!m || !v) continue;
      const r = st.perItem[it.id];
      if (m.type === 'bulb' && v.glow && v.light) {
        const b = r ? Math.max(0, r.brightness || 0) : 0;
        v.glow.visible = b > 0.02;
        v.glowMat.emissiveIntensity = 0.4 + Math.min(b, 1.5) * 3.2;
        v.glowMat.opacity = Math.min(0.95, 0.3 + Math.min(b, 1.5) * 0.5);
        v.light.intensity = Math.min(2.2, b * 1.6);
      } else if (m.type === 'switch' && v.bladePivot) {
        v.bladePivot.rotation.z = it.closed ? 0 : 0.62;
      }
    }
    return st;
  }

  // =========================================================================
  // 复杂碰撞（trimesh）：房间烘一份、每件仪器各烘一份，都 push 进 Game.colliders
  // =========================================================================
  _notifyColliders() {
    if (this._onCollidersChanged) this._onCollidersChanged();
  }

  _addCollider(c) {
    if (!this._colliders || !c) return;
    if (this._colliders.indexOf(c) >= 0) return;
    this._colliders.push(c);
    this._notifyColliders();
  }

  _removeCollider(c) {
    if (!this._colliders || !c) return;
    const i = this._colliders.indexOf(c);
    if (i >= 0) { this._colliders.splice(i, 1); this._notifyColliders(); }
  }

  /** 房间静态几何烘成一份 trimesh（临时隐藏仪器子树，只烘房间） */
  _bakeRoomCollider() {
    if (!this._colliders || !this.root || this._roomCollider) return;
    const prev = this._itemRoot ? this._itemRoot.visible : true;
    if (this._itemRoot) this._itemRoot.visible = false;
    this.root.updateMatrixWorld(true);
    let c = null;
    try {
      c = bakeTriMesh(this.root, { force: true });
    } catch (e) {
      console.warn('[LabScene] 房间 trimesh 烘焙失败:', e);
    }
    if (this._itemRoot) this._itemRoot.visible = prev;
    if (c && c.triCount > 0) {
      this._roomCollider = c;
      this._addCollider(c);
    } else {
      console.warn('[LabScene] 房间 trimesh 烘焙结果为空，实验室将没有静态碰撞');
    }
  }

  /** 单件仪器烘一份 trimesh（只含当前可见的 LOD 变体） */
  _bakeItemCollider(item) {
    if (!this._colliders || !item || !item.object || !this.root) return;
    this.root.updateMatrixWorld(true);
    let c = null;
    try {
      c = bakeTriMesh(item.object, { force: true });
    } catch (e) {
      console.warn('[LabScene] 仪器 trimesh 烘焙失败:', item.name, e);
      return;
    }
    if (!c || c.triCount === 0) return;
    item.collider = c;
    this._addCollider(c);
  }

  /** 仪器移动/组装后重烘它的碰撞体（旧的撤掉换新的） */
  rebakeItem(item) {
    if (!this._colliders || !item || !item.object) return;
    this._removeCollider(item.collider);
    item.collider = null;
    this._bakeItemCollider(item);
  }

  // =========================================================================
  // 仪器组装（三脚架 / 石棉网 / 容器 / 酒精灯 / 铁架台 之间的吸附）
  // =========================================================================
  _itemBox(obj) {
    if (!obj || !this.root) return null;
    this.root.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(obj);
    return b.isEmpty() ? null : b;
  }

  /** 把 child 吸附到 host 上（role: onTop / under / clamp），host 上原有的子件一起跟着平移 */
  _attachTo(host, child, role) {
    const hb = this._itemBox(host.object);
    if (!hb) return false;
    const hp = host.object.position;
    const ox = child.object.position.x, oy = child.object.position.y, oz = child.object.position.z;
    if (role === 'onTop') {
      child.x = hp.x; child.z = hp.z;
      child.object.position.set(hp.x, hb.max.y, hp.z);
    } else if (role === 'under') {
      child.x = hp.x; child.z = hp.z;
      child.object.position.set(hp.x, hp.y, hp.z);
    } else { // clamp：夹在铁架台立杆一侧（留 7.5cm 让开杆子）
      const hgt = Math.max(0.05, hb.max.y - hb.min.y);
      child.x = hp.x + 0.075; child.z = hp.z;
      child.object.position.set(hp.x + 0.075, hb.min.y + hgt * 0.42, hp.z);
    }
    child.y = child.object.position.y;
    child.assembled = { hostId: host.id, role };
    child.object.updateMatrixWorld(true);
    // 被移动的是 child：挂在 child 上已有的子件（例如三脚架被吸到别处时它底下的酒精灯）一起跟着挪
    const dx = child.object.position.x - ox, dy = child.object.position.y - oy, dz = child.object.position.z - oz;
    if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) > 1e-6) this._shiftChildren(child, dx, dy, dz);
    return true;
  }

  _shiftChildren(host, dx, dy, dz) {
    for (const c of this.placed) {
      if (!c.assembled || c.assembled.hostId !== host.id) continue;
      c.x += dx; c.z += dz;
      c.object.position.x += dx;
      c.object.position.y += dy;
      c.object.position.z += dz;
      c.y = c.object.position.y;
      c.object.updateMatrixWorld(true);
      this.rebakeItem(c);
    }
  }

  /** 放到兼容仪器附近就吸附上去（三脚架/石棉网/烧瓶/试管/酒精灯/本生灯/铁架台） */
  _tryAssemble(item) {
    const name = item.name;
    // 1) 自己是子件：按 hosts 的先后优先级找兼容的 host（先找「更专门」的，如烧杯优先放石棉网上）
    const hosts = ON_TOP_HOSTS[name] || CLAMP_HOSTS[name] || null;
    if (hosts) {
      for (const hname of hosts) {
        let best = null, bestD = Infinity;
        for (const p of this.placed) {
          if (p === item || p.name !== hname) continue;
          const d = Math.hypot(p.x - item.x, p.z - item.z);
          if (d > ASSEMBLE_RANGE || d >= bestD) continue;
          best = p; bestD = d;
        }
        if (!best) continue;
        const role = CLAMP_HOSTS[name] ? 'clamp'
          : (name === 'alcohol_burner' || name === 'bunsen_burner') ? 'under' : 'onTop';
        if (this._attachTo(best, item, role)) { this.rebakeItem(best); return; }
      }
    }
    // 2) 自己是 host（三脚架 / 铁架台）：把附近已放的子件吸过来
    if (name === 'tripod' || name === 'iron_stand') {
      const map = name === 'tripod' ? ON_TOP_HOSTS : CLAMP_HOSTS;
      for (const p of this.placed) {
        if (p === item || p.assembled) continue;
        const want = map[p.name];
        if (!want || !want.includes(name)) continue;
        const d = Math.hypot(p.x - item.x, p.z - item.z);
        if (d > ASSEMBLE_RANGE) continue;
        const role = name === 'iron_stand' ? 'clamp'
          : (p.name === 'alcohol_burner' || p.name === 'bunsen_burner') ? 'under' : 'onTop';
        if (this._attachTo(item, p, role)) this.rebakeItem(p);
      }
    }
  }

  /** host 被移除时把挂在它上面的子件拆回桌面 */
  _detachChildren(host) {
    for (const p of this.placed.slice()) {
      if (!p.assembled || p.assembled.hostId !== host.id) continue;
      p.assembled = null;
      p.object.position.y = this.getTopSurfaceY(p.x, p.z);
      p.y = p.object.position.y;
      p.object.updateMatrixWorld(true);
      this.rebakeItem(p);
    }
  }

  // =========================================================================
  // 容器内容物（药品 / 反应产物）与现象表现
  // =========================================================================
  /** 容器的视觉包围盒：只算可见的 LOD 变体（不含液体/气泡等特效子节点） */
  _containerBox(item) {
    const obj = item && item.object;
    if (!obj || !this.root) return null;
    this.root.updateMatrixWorld(true);
    const lods = obj.userData && obj.userData.lods;
    const box = new THREE.Box3();
    let any = false;
    if (Array.isArray(lods)) {
      for (const v of lods) {
        if (!v || !v.visible) continue;
        box.union(new THREE.Box3().setFromObject(v));
        any = true;
      }
    }
    if (!any) box.setFromObject(obj);
    return box.isEmpty() ? null : box;
  }

  _ensureFx(item) {
    if (item._fx) return item._fx;
    const g = new THREE.Group();
    g.name = 'lab-fx';
    item.object.add(g);
    item._fx = g;
    return g;
  }

  _disposeTree(root) {
    root.traverse((o) => {
      if (!o.isMesh) return;
      if (o.geometry) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) { if (m && m.dispose) m.dispose(); }
    });
  }

  _clearFx(item) {
    item._bubbles = null;
    const g = item._fx;
    if (!g) return;
    for (const c of g.children.slice()) { this._disposeTree(c); g.remove(c); }
  }

  _disposeFx(item) {
    if (!item) return;
    this._clearFx(item);
    const g = item._fx;
    if (!g) return;
    if (g.parent) g.parent.remove(g);
    item._fx = null;
  }

  /** 重画容器里的液体 / 固体 / 沉淀（按 contents 与 phenomena） */
  _syncContents(item) {
    if (!item || !item.object) return;
    this._clearFx(item);
    const g = this._ensureFx(item);
    const box = this._containerBox(item);
    if (!box) return;
    const size = box.getSize(new THREE.Vector3());
    const bottom = box.min.y - item.object.position.y; // 容器内底（局部 y）
    const height = Math.max(0.004, size.y);
    const radius = Math.max(0.004, Math.min(size.x, size.z) * 0.5);
    const liquid = item.contents.filter((c) => c.kind === 'liquid');
    const solid = item.contents.filter((c) => c.kind === 'solid');
    const precip = (item.phenomena || []).indexOf('precipitate') >= 0;

    if (liquid.length) {
      const h = Math.min(height * 0.62, Math.max(height * 0.1, liquid.length * height * 0.12));
      const mat = new THREE.MeshStandardMaterial({
        color: pickLiquidColor(liquid), transparent: true, opacity: precip ? 0.88 : 0.62,
        roughness: 0.15, metalness: 0.0, depthWrite: false,
      });
      const m = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.62, radius * 0.62, h, 16), mat);
      m.position.set(0, bottom + h / 2 + 0.001, 0);
      m.renderOrder = 12;
      m.castShadow = false;
      m.receiveShadow = false;
      m.name = 'lab-liquid';
      g.add(m);
    }
    let sy = bottom + 0.002;
    for (const s of solid.slice(0, 6)) {
      const mat = new THREE.MeshStandardMaterial({ color: s.color || '#c8ccd4', roughness: 0.78, metalness: 0.05 });
      const m = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.5, radius * 0.52, 0.006, 14), mat);
      m.position.set(0, sy + 0.003, 0);
      m.castShadow = false;
      m.receiveShadow = false;
      m.name = 'lab-solid';
      g.add(m);
      sy += 0.006;
    }
    if (precip) {
      const mat = new THREE.MeshStandardMaterial({ color: (solid[0] && solid[0].color) || '#f0f0e8', roughness: 0.92 });
      const m = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.58, radius * 0.6, 0.005, 16), mat);
      m.position.set(0, bottom + 0.0025, 0);
      m.castShadow = false;
      m.receiveShadow = false;
      m.name = 'lab-precip';
      g.add(m);
    }
  }

  /** 往容器里加一份药品（只记 contents + 重画视觉；是否反应由上层判断） */
  contentsAdd(item, reagent) {
    if (!item || !reagent) return;
    if (!Array.isArray(item.contents)) item.contents = [];
    item.contents.push({
      id: reagent.id || reagent.formula || reagent.name,
      name: reagent.name || reagent.formula || reagent.id,
      formula: reagent.formula,
      kind: reagent.kind === 'liquid' ? 'liquid' : 'solid',
      color: reagent.color || '#cfe8ff',
    });
    this._syncContents(item);
  }

  /** 清空容器（内容物与现象一起清） */
  contentsClear(item) {
    if (!item) return;
    item.contents = [];
    item.phenomena = [];
    this._syncContents(item);
  }

  /** 恢复内容物（拾取后放下还原） */
  restoreContents(item, contents) {
    if (!item || !Array.isArray(contents)) return;
    item.contents = contents.map((c) => ({ ...c }));
    this._syncContents(item);
  }

  /**
   * 把一次成功反应的结果落到容器上：contents 换成产物（气体逸出不留），
   * 记录 phenomena 并重画视觉；有气体就冒气泡。
   */
  applyReaction(item, hit) {
    if (!item || !hit || !hit.result || !hit.result.ok) return;
    const prods = parseProducts(hit.result.equation);
    const phen = Array.isArray(hit.result.phenomena) ? hit.result.phenomena.slice() : [];
    // 预设实验的视觉现象码（爆炸/强光/烟/放热…）并进 phenomena，场景与面板共用一份
    const ruleFx = hit.rule && Array.isArray(hit.rule.fx) ? hit.rule.fx : [];
    for (const f of ruleFx) if (phen.indexOf(f) < 0) phen.push(f);
    // 溶液反应里生成的盐按「溶解」画（数据表里盐类默认记固态、AQ 表只收了 10 条，
    // 不能只看 AQ 表：否则 ZnSO4 这种可溶盐会被画成固体沉底）。难溶物才留固体。
    const hadLiquid = Array.isArray(item.contents) && item.contents.some((c) => c && c.kind === 'liquid');
    const next = [];
    for (const f of prods) {
      const d = Object.prototype.hasOwnProperty.call(SPECIES_DATA, f) ? SPECIES_DATA[f] : null;
      const state = d && d.state ? d.state : 'aq';
      if (state === 'g') continue; // 气体产物逸出，不在容器里留液体/固体
      let kind = 'liquid';
      if (state === 's') {
        const inAq = Object.prototype.hasOwnProperty.call(SPECIES_DATA_AQ, f);
        kind = (inAq || (hadLiquid && !INSOLUBLE_PRODUCTS.has(f))) ? 'liquid' : 'solid';
      }
      next.push({
        id: f, name: f, formula: f,
        kind,
        color: SPECIES_COLOR[f] || '#dfe9f4',
      });
    }
    item.contents = next;
    item.phenomena = phen;
    this._syncContents(item);
    if (phen.indexOf('gas') >= 0) this._startBubbles(item);
    this._spawnPhenomenaFx(item, phen);
  }

  /** 容器下方有没有点着的酒精灯/本生灯（同轴近距离） */
  hasHeatUnder(item) {
    if (!item) return false;
    for (const p of this.placed) {
      if (p === item || !p.lit) continue;
      if (p.name !== 'alcohol_burner' && p.name !== 'bunsen_burner') continue;
      const dx = p.x - item.x, dz = p.z - item.z;
      if (dx * dx + dz * dz <= 0.18 * 0.18) return true;
    }
    return false;
  }

  isHeated(item) {
    return !!(item && (item.heated || this.hasHeatUnder(item)));
  }

  // ---- 气泡（产气现象：4 秒内从容器底部冒到液面）----
  _startBubbles(item) {
    if (!item || !item.object) return;
    this._disposeBubbles(item);
    const g = this._ensureFx(item);
    const box = this._containerBox(item);
    if (!box) return;
    const size = box.getSize(new THREE.Vector3());
    const bottom = box.min.y - item.object.position.y;
    const h = Math.max(0.02, size.y * 0.5);
    const radius = Math.max(0.004, Math.min(size.x, size.z) * 0.5);
    const grp = new THREE.Group();
    grp.name = 'lab-bubbles';
    const geo = new THREE.SphereGeometry(Math.max(0.0025, radius * 0.12), 6, 4);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false });
    for (let i = 0; i < 9; i++) {
      const m = new THREE.Mesh(geo, mat);
      const a = Math.random() * Math.PI * 2;
      const rr = radius * (0.15 + Math.random() * 0.4);
      m.position.set(Math.cos(a) * rr, bottom + Math.random() * h, Math.sin(a) * rr);
      m.userData.v = 0.06 + Math.random() * 0.08;
      m.userData.ph = Math.random() * 6.28;
      m.renderOrder = 13;
      m.castShadow = false;
      grp.add(m);
    }
    grp.userData = { t: 4.0, bottom: bottom + 0.004, top: bottom + h, radius };
    this._ensureFx(item).add(grp);
    item._bubbles = grp;
  }

  _disposeBubbles(item) {
    const bg = item && item._bubbles;
    if (!bg) return;
    this._disposeTree(bg);
    if (bg.parent) bg.parent.remove(bg);
    item._bubbles = null;
  }

  // ---- 瞬态现象特效（爆炸 / 强光 / 烟 / 放热）：全部由 update(dt) 推进，到期自清 ----
  _containerFxAnchor(item) {
    const box = this._containerBox ? this._containerBox(item) : null;
    if (box && !box.isEmpty()) {
      const p = box.getCenter(new THREE.Vector3());
      p.y = box.max.y;
      return p;
    }
    return new THREE.Vector3(item.x, item.y + 0.1, item.z);
  }

  _spawnBoom(item) {
    const p = this._containerFxAnchor(item);
    const grp = new THREE.Group();
    grp.name = 'lab-fx-boom';
    grp.position.copy(p);
    const light = new THREE.PointLight(0xffb347, 1.8, 3.2, 2);
    light.position.set(0, 0.06, 0);
    grp.add(light);
    const ringGeo = new THREE.RingGeometry(0.03, 0.055, 28);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffc36b, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.01;
    grp.add(ring);
    const ballGeo = new THREE.SphereGeometry(0.04, 14, 10);
    const ballMat = new THREE.MeshBasicMaterial({ color: 0xfff0b0, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending });
    const ball = new THREE.Mesh(ballGeo, ballMat);
    ball.position.y = 0.07;
    grp.add(ball);
    const smokeGeo = new THREE.SphereGeometry(0.03, 8, 6);
    const smokeMat = new THREE.MeshBasicMaterial({ color: 0x55585e, transparent: true, opacity: 0.7, depthWrite: false });
    const puffs = [];
    for (let i = 0; i < 10; i++) {
      const m = new THREE.Mesh(smokeGeo, smokeMat);
      const a = (i / 10) * Math.PI * 2 + Math.random() * 0.6;
      m.position.set(Math.cos(a) * 0.03, 0.03 + Math.random() * 0.03, Math.sin(a) * 0.03);
      m.userData.v = new THREE.Vector3(Math.cos(a) * (0.3 + Math.random() * 0.4), 0.45 + Math.random() * 0.5, Math.sin(a) * (0.3 + Math.random() * 0.4));
      grp.add(m);
      puffs.push(m);
    }
    this.root.add(grp);
    this._bursts.push({ kind: 'boom', group: grp, t: 0, life: 1.0, light, light0: 1.8, ring, ringMat, ball, ballMat, smokeMat, puffs, item });
  }

  _spawnFlash(item) {
    const p = this._containerFxAnchor(item);
    const grp = new THREE.Group();
    grp.name = 'lab-fx-flash';
    grp.position.copy(p);
    const light = new THREE.PointLight(0xfff6d8, 2.4, 4, 2);
    light.position.set(0, 0.05, 0);
    grp.add(light);
    const geo = new THREE.SphereGeometry(0.045, 12, 10);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending });
    const ball = new THREE.Mesh(geo, mat);
    ball.position.y = 0.05;
    grp.add(ball);
    this.root.add(grp);
    this._bursts.push({ kind: 'flash', group: grp, t: 0, life: 0.7, light, light0: 2.4, ball, ballMat: mat });
  }

  _spawnSmoke(item) {
    const p = this._containerFxAnchor(item);
    const grp = new THREE.Group();
    grp.name = 'lab-fx-smoke';
    grp.position.copy(p);
    const geo = new THREE.SphereGeometry(0.024, 8, 6);
    const mat = new THREE.MeshBasicMaterial({ color: 0xb9bcc2, transparent: true, opacity: 0.6, depthWrite: false });
    const puffs = [];
    for (let i = 0; i < 7; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.position.set((Math.random() - 0.5) * 0.04, 0.01, (Math.random() - 0.5) * 0.04);
      m.userData.v = new THREE.Vector3((Math.random() - 0.5) * 0.08, 0.18 + Math.random() * 0.16, (Math.random() - 0.5) * 0.08);
      grp.add(m);
      puffs.push(m);
    }
    this.root.add(grp);
    this._bursts.push({ kind: 'smoke', group: grp, t: 0, life: 1.8, smokeMat: mat, puffs });
  }

  _spawnHeat(item) {
    const p = this._containerFxAnchor(item);
    const grp = new THREE.Group();
    grp.name = 'lab-fx-heat';
    grp.position.copy(p);
    const light = new THREE.PointLight(0xff9a4d, 2.2, 1.8, 2);
    light.position.set(0, 0.04, 0);
    grp.add(light);
    this.root.add(grp);
    this._bursts.push({ kind: 'heat', group: grp, t: 0, life: 1.6, light, light0: 2.2 });
  }

  _spawnPhenomenaFx(item, phen) {
    if (!item || !phen || !phen.length || !this.root) return;
    if (phen.indexOf('boom') >= 0) this._spawnBoom(item);
    if (phen.indexOf('flash') >= 0) this._spawnFlash(item);
    if (phen.indexOf('smoke') >= 0) this._spawnSmoke(item);
    if (phen.indexOf('heat') >= 0) this._spawnHeat(item);
  }

  _updateBursts(dt) {
    if (!this._bursts || !this._bursts.length) return;
    for (let i = this._bursts.length - 1; i >= 0; i--) {
      const b = this._bursts[i];
      b.t += dt;
      const k = Math.min(1, b.t / b.life);
      if (b.kind === 'boom') {
        b.ring.scale.setScalar(1 + k * 16);
        b.ringMat.opacity = Math.max(0, 0.95 * (1 - k));
        b.ball.scale.setScalar(1 + k * 2.6);
        b.ballMat.opacity = Math.max(0, 1 - k * 2.0);
        b.smokeMat.opacity = Math.max(0, 0.7 * (1 - k));
        b.light.intensity = Math.max(0, b.light0 * (1 - k * 2.2));
        for (const m of b.puffs) m.position.addScaledVector(m.userData.v, dt);
        if (b.item && b.item.object) b.item.object.scale.setScalar(1 + 0.09 * Math.sin(Math.PI * Math.min(1, k * 2.2)));
      } else if (b.kind === 'flash') {
        b.ball.scale.setScalar(1 + k * 2.2);
        b.ballMat.opacity = Math.max(0, 1 - k);
        b.light.intensity = Math.max(0, b.light0 * (1 - k));
      } else if (b.kind === 'smoke') {
        b.smokeMat.opacity = Math.max(0, 0.6 * (1 - k));
        for (const m of b.puffs) {
          m.position.addScaledVector(m.userData.v, dt);
          m.scale.setScalar(1 + k * 1.6);
        }
      } else if (b.kind === 'heat') {
        b.light.intensity = Math.max(0, b.light0 * Math.sin(Math.PI * k));
      }
      if (k >= 1) {
        if (b.kind === 'boom' && b.item && b.item.object) b.item.object.scale.setScalar(1);
        this._disposeTree(b.group);
        if (b.group.parent) b.group.parent.remove(b.group);
        this._bursts.splice(i, 1);
      }
    }
  }

  /** 每帧：冒泡动画 + 瞬态现象特效（Game 主循环在实验室里调用） */
  update(dt) {
    if (!this.root) return;
    for (const item of this.placed) {
      const bg = item._bubbles;
      if (!bg) continue;
      const ud = bg.userData;
      ud.t -= dt;
      if (ud.t <= 0) { this._disposeBubbles(item); continue; }
      for (const m of bg.children) {
        m.position.y += m.userData.v * dt;
        if (m.position.y > ud.top) m.position.y = ud.bottom;
        const rr = ud.radius * 0.35;
        m.position.x = Math.cos(m.userData.ph + ud.t * 3) * rr;
      }
    }
    this._updateBursts(dt);
  }

  listItems() {
    return this.placed.map((p) => ({ id: p.id, name: p.name, preset: p.preset, x: p.x, y: p.y, z: p.z, rotY: p.rotY }));
  }

  /** 清空玩家摆放的仪器，预置的保留。返回清掉的件数。 */
  clearPlaced() {
    const doomed = this.placed.filter((p) => !p.preset);
    for (const p of doomed.slice()) this.removeItem(p.id);
    return doomed.length;
  }

  /** 切换 LOD：'high' | 'mid' | 'low'（非法值回落 high） */
  setLodMode(mode) {
    const m = mode === 'low' || mode === 'mid' ? mode : 'high';
    this._lodMode = m;
    for (const item of this.placed) this._applyLod(item.object, m);
    return m;
  }

  getLodMode() { return this._lodMode; }

  dispose() {
    if (!this.root) return;
    // 先把 push 进 Game.colliders 的 trimesh 全部撤掉（切回主地图不能留下实验室碰撞）
    if (this._colliders) {
      for (const item of this.placed) this._removeCollider(item.collider);
      this._removeCollider(this._roomCollider);
    }
    this._roomCollider = null;
    for (const item of this.placed) this._disposeFx(item);
    for (const b of this._bursts) {
      this._disposeTree(b.group);
      if (b.group.parent) b.group.parent.remove(b.group);
    }
    this._bursts.length = 0;
    this.scene.remove(this.root);
    // 自建的房间几何 / 材质：按 mesh 逐个释放（克隆体与原型共享资源，单独处理）
    const seenGeo = new Set();
    const seenMat = new Set();
    const release = (o) => {
      if (o.geometry && !seenGeo.has(o.geometry)) { seenGeo.add(o.geometry); o.geometry.dispose(); }
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m || seenMat.has(m)) continue;
        seenMat.add(m);
        for (const k of Object.keys(m)) {
          const v = m[k];
          if (v && v.isTexture) v.dispose();
        }
        m.dispose();
      }
    };
    this.root.traverse((o) => { if (o.isMesh) release(o); });
    // 原型（没挂进 root 的 glb 场景）也要释放一次
    for (const bucket of Object.values(this.prototypes)) {
      if (!bucket) continue;
      for (const node of Object.values(bucket)) {
        if (node && node.traverse) node.traverse((o) => { if (o.isMesh) release(o); });
      }
    }
    this.placed.length = 0;
    this._surfaces.length = 0;
    // 电路：导线网格在 root 里会随 traverse 一起释放；这里只清引用（避免下次进实验室拿到脏状态）
    this.wires.length = 0;
    this._wireMats = null;
    this._termMats = null;
    this.circuitState = null;
    this.prototypes = { glassware: null, equipment: null, physics: null };
    this.root = null;
    this._itemRoot = null;
    this._loaded = false;
    this._buildPromise = null;
  }
}

export default { LabScene, LAB_ITEMS };
