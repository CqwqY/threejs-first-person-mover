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
import { describeAppearance, gasAppearance, isColoredGas } from './chem/appearance.js';
import { computeStoich, formulaMw, kindDoseMass } from './chem/stoich.js';
import {
  AIR_COMPOSITION, AIR_MW, AIR_DENSITY, MOLAR_VOLUME_L, T_K, P_KPA,
  gasDensity, densityRatio, gasLayer, gasVolumeL,
  airMolesOf, airMassOf, airCompositionMoles, collectMethod, airCompositionText,
} from './chem/atmosphere.js';
import { predictReaction } from './chem/predict.js';
import { flameColorFor } from './chem/flame.js';
import { analyzeCombustion, combustionProducts } from './chem/combustion.js';
import { analyze } from './chem/index.js';
import {
  T_AMBIENT, specificHeat, heatCapacity, phaseName, stepThermal, coolingPower, contentPhase,
  stepDissolution, stepCrystallization, THERMO_PROPS,
} from './chem/phase.js';
import { REAGENTS } from './chem/reagents.js';
import { initKinetics, stepKinetics, estimateDuration } from './chem/kinetics.js';
import { CIRCUIT_META, isCircuitItem, solveLabCircuit } from './physics/circuitLab.js';
import { FluidSolver, LIQUID_VISCOSITY } from './physics/fluid.js';
import { GasNetwork, airMolesForVolumeL } from './physics/gas.js';
import { ReagentPourSystem } from './LabPour.js';
import { LabFloatText } from './LabFloatText.js';
import { playLabGasIgnite, playLabExplosion, playLabMatchStrike, playLabStopperPop } from '../audio/Sfx.js';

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
  { name: 'beaker_500', label: '烧杯 500mL', category: 'glassware', glb: 'glassware' },
  { name: 'flask_conical', label: '锥形瓶', category: 'glassware', glb: 'glassware' },
  { name: 'flask_round', label: '圆底烧瓶', category: 'glassware', glb: 'glassware' },
  { name: 'volumetric_flask', label: '容量瓶', category: 'glassware', glb: 'glassware' },
  { name: 'test_tube', label: '试管', category: 'glassware', glb: 'glassware' },
  { name: 'graduated_cylinder', label: '量筒', category: 'glassware', glb: 'glassware' },
  { name: 'gas_jar', label: '集气瓶', category: 'glassware', glb: 'glassware' },
  { name: 'funnel_glass', label: '漏斗', category: 'glassware', glb: 'glassware' },
  { name: 'separatory_funnel', label: '分液漏斗', category: 'glassware', glb: 'glassware' },
  { name: 'condenser', label: '直形冷凝管', category: 'glassware', glb: 'glassware' },
  { name: 'delivery_tube', label: '导气管', category: 'glassware', glb: 'glassware' },
  { name: 'thermometer', label: '温度计', category: 'glassware', glb: 'glassware' },
  { name: 'dropper', label: '胶头滴管', category: 'glassware', glb: 'glassware' },
  { name: 'glass_rod', label: '玻璃棒', category: 'glassware', glb: 'glassware' },
  { name: 'watch_glass', label: '表面皿', category: 'glassware', glb: 'glassware' },
  { name: 'burette', label: '酸式滴定管', category: 'glassware', glb: 'glassware' },
  { name: 'pipette', label: '移液管', category: 'glassware', glb: 'glassware' },
  { name: 'iron_stand', label: '铁架台', category: 'equipment', glb: 'equipment' },
  { name: 'iron_ring', label: '铁圈', category: 'equipment', glb: 'equipment' },
  { name: 'iron_clamp', label: '铁夹', category: 'equipment', glb: 'equipment' },
  { name: 'alcohol_burner', label: '酒精灯', category: 'equipment', glb: 'equipment' },
  { name: 'test_tube rack', label: '试管架', category: 'equipment', glb: 'equipment' },
  { name: 'bunsen_burner', label: '本生灯', category: 'equipment', glb: 'equipment' },
  { name: 'tripod', label: '三脚架', category: 'equipment', glb: 'equipment' },
  { name: 'wire_gauze', label: '石棉网', category: 'equipment', glb: 'equipment' },
  { name: 'water_trough', label: '水槽', category: 'equipment', glb: 'equipment' },
  { name: 'evaporating_dish', label: '蒸发皿', category: 'equipment', glb: 'equipment' },
  { name: 'crucible', label: '坩埚', category: 'equipment', glb: 'equipment' },
  { name: 'combustion_spoon', label: '燃烧匙', category: 'equipment', glb: 'equipment' },
  { name: 'spatula', label: '药匙', category: 'equipment', glb: 'equipment' },
  // 程序化模型（没有 glb 节点，由 PROC_ITEMS 现场拼几何）
  { name: 'tweezers', label: '镊子', category: 'equipment', glb: 'equipment' },
  { name: 'wash_bottle', label: '洗瓶', category: 'equipment', glb: 'equipment' },
  { name: 'rubber_stopper', label: '橡胶塞', category: 'gas', glb: 'equipment' },
  { name: 'rubber_stopper_hole', label: '带孔橡胶塞', category: 'gas', glb: 'equipment' },
  { name: 'gas_bag', label: '气囊 2L', category: 'gas', glb: 'equipment' },
  { name: 'gas_valve', label: '玻璃活塞阀', category: 'gas', glb: 'equipment' },
  // 橡胶软管：不直接摆放（hidden），由「手持导气管对准另一根导气管按 F」生成 —— 胶塞 → 导气管 → 胶管 → 导气管 → 收集容器
  { name: 'rubber_hose', label: '橡胶软管', category: 'gas', glb: 'equipment', hidden: true },
  { name: 'matchbox', label: '火柴盒', category: 'heat', glb: 'equipment' },
  { name: 'match', label: '火柴', category: 'heat', glb: 'equipment' },
  { name: 'test_tube_holder', label: '试管夹', category: 'equipment', glb: 'equipment' },
  { name: 'platinum_wire', label: '铂丝（焰色反应）', category: 'equipment', glb: 'equipment' },
  { name: 'cobalt_glass', label: '蓝色钴玻璃', category: 'equipment', glb: 'equipment' },
  { name: 'filter_paper', label: '滤纸', category: 'equipment', glb: 'equipment' },
  // 电学元件（电路实物实验，模型在 lab-physics.glb；尺寸/接线柱与 physics/circuitLab.js 对应）
  { name: 'battery_box', label: '电池盒 3V', category: 'circuit', glb: 'physics' },
  { name: 'bulb_holder', label: '小灯泡 2.5V', category: 'circuit', glb: 'physics' },
  { name: 'switch_single', label: '单刀开关', category: 'circuit', glb: 'physics' },
  { name: 'resistor_10', label: '定值电阻 10Ω', category: 'circuit', glb: 'physics' },
  // 电解器材（模型在 lab-electro.glb，由 blender/build_lab_electro.py 无头生成）：电解槽本体带两根碳棒 + 两个接线柱；
  // 碳棒电极可单独插进烧杯做简易电解。接线柱坐标见 physics/circuitLab.js 的 CIRCUIT_META。
  { name: 'electrolysis_cell', label: '电解槽（碳棒电极）', category: 'circuit', glb: 'electro' },
  { name: 'electrode_carbon', label: '碳棒电极', category: 'circuit', glb: 'electro' },
];
const LABELS_HINT = new Map(LAB_ITEMS.map((i) => [i.name, i.label]));

// 整个实验室（房间 + 桌面 + 仪器 + 试剂瓶）统一放大倍率。
// 所有 LabScene 内部坐标、碰撞烘焙前的局部坐标仍按「真实仪器尺寸」书写，
// 只在 root 上做一次缩放；对外 API（出生点 / 边界 / 包围盒）负责与玩家世界坐标换算。
// 这样学生相对实验室与仪器明显变小，仪器在画面里放大，而不必逐处改房间和模型尺寸。
export const LAB_WORLD_SCALE = 1.8;
const ROOM = { w: 12, d: 9, h: 3.2 };
const TABLE_H = 0.85;      // 沿墙实验桌高度
const ISLAND_H = 0.90;     // 中央岛台高度
const ISLAND = { w: 3.0, d: 1.2 };
const FUME_HOOD = { x: -4.2, z: -ROOM.d / 2 + 0.34, w: 1.5, d: 0.62, h: 0.85 }; // 通风橱（南墙左段）
// 排风能抽走的有毒 / 刺激性气体（橱内做这类实验应开排风）
const FUME_EXHAUST = new Set([
  'Cl2', 'F2', 'NO2', 'Br2', 'I2', 'O3', 'H2S', 'SO2', 'HF', 'HCl', 'CO', 'NH3', 'PH3', 'AsH3',
]);

// 桌面定义：{ x, z, w, d, h, rotY }。放置仪器时按点到矩形的最短距离选最近桌面。
const TABLES = [
  { x: 0, z: 0, w: ISLAND.w, d: ISLAND.d, h: ISLAND_H, rotY: 0, island: true },
  { x: 0.3, z: -ROOM.d / 2 + 1.05, w: 2.0, d: 0.7, h: 0.9, rotY: 0 },   // 讲台演示桌（黑板前）
  { x: -ROOM.w / 2 + 0.5, z: -2.6, w: 0.8, d: 2.4, h: TABLE_H, rotY: 0 },
  { x: -ROOM.w / 2 + 0.5, z: 1.4, w: 0.8, d: 2.4, h: TABLE_H, rotY: 0 },
  { x: ROOM.w / 2 - 0.5, z: 0, w: 0.8, d: 2.4, h: TABLE_H, rotY: 0 },
  { x: FUME_HOOD.x, z: FUME_HOOD.z, w: FUME_HOOD.w, d: FUME_HOOD.d, h: FUME_HOOD.h, rotY: 0, fume: true },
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

// 可以装药品的容器（F 对准打开实验面板）。玻璃棒 / 漏斗 / 温度计等不算容器。
export const CONTAINERS = new Set([
  'beaker_250', 'beaker_100', 'beaker_500', 'flask_conical', 'flask_round', 'volumetric_flask',
  'test_tube', 'graduated_cylinder', 'gas_jar', 'evaporating_dish', 'crucible', 'watch_glass',
  'gas_bag', 'burette', 'pipette', 'electrolysis_cell',
]);
// 带活塞、能把液体向下排放到接收容器的仪器（阀门开度 = 流量）：分液漏斗分层放液、滴定管/移液管逐滴
const LIQUID_DISPENSERS = new Set(['separatory_funnel', 'burette', 'pipette']);
// 分液时判断上下层用的密度（g/cm³）：重相在下、先从活塞放出。未列出的按水处理
const LIQUID_DENSITY = Object.freeze({ CCl4: 1.59, CHCl3: 1.48, CH2Cl2: 1.33, CS2: 1.26, C6H6: 0.88, C6H5CH3: 0.87, CH3CH2OH: 0.79, C4H10O: 0.71, C2H5OC2H5: 0.71 });
// 带体积读数的量器与量程（mL）：超出量程时读数标红
const VOLUME_LABEL = Object.freeze({ graduated_cylinder: { max: 100 }, volumetric_flask: { max: 250 }, pipette: { max: 25 }, burette: { max: 50 } });
function liquidDensity(c) {
  const f = c && c.formula;
  if (f && LIQUID_DENSITY[f]) return LIQUID_DENSITY[f];
  if (f && /^(Br2|CHBr3)$/.test(f)) return 2.9;
  if (c && c.density > 0) return c.density;
  return 1.0;
}

// 温度计几何常量（米，实验室局部单位）：总高≈0.255，底部玻璃泡接地；液柱顶端与刻度板 0~100℃ 一一对应
const THERMO_GEO = Object.freeze({
  bulbR: 0.0062, bulbY: 0.008,
  stemR: 0.0040, stemH: 0.236, yBase: 0.013,
  colR: 0.0019, colBaseY: 0.013, colMin: 0.004,
  y0c: 0.030, span: 0.203, plateW: 0.026,
});
// 温度计刻度背板贴图：0~100℃ 刻度线（每 1℃ 短线 / 5℃ 中线 / 10℃ 长线带数字），底部 0℃ 顶部 100℃
function makeThermoScaleTexture() {
  const W = 110, H = 864;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const c = cv.getContext('2d');
  c.fillStyle = '#f7f3e8'; c.fillRect(0, 0, W, H);
  c.strokeStyle = '#cfc7b2'; c.lineWidth = 2; c.strokeRect(1, 1, W - 2, H - 2);
  c.fillStyle = '#2a2f36'; c.strokeStyle = '#2a2f36';
  c.textBaseline = 'middle';
  const xr = W - 6;
  for (let t = 0; t <= 100; t++) {
    const y = H - 4 - (t / 100) * (H - 8);
    if (t % 10 === 0) {
      c.lineWidth = 2.4;
      c.beginPath(); c.moveTo(xr, y); c.lineTo(xr - 32, y); c.stroke();
      c.font = 'bold 25px system-ui, sans-serif';
      c.textAlign = 'right';
      c.fillText(String(t), xr - 38, y + 1);
    } else if (t % 5 === 0) {
      c.lineWidth = 1.8;
      c.beginPath(); c.moveTo(xr, y); c.lineTo(xr - 22, y); c.stroke();
    } else {
      c.lineWidth = 1;
      c.beginPath(); c.moveTo(xr, y); c.lineTo(xr - 12, y); c.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  return tex;
}
// 程序化模型强制优先于 glb 同名节点的清单（温度计 glb 是横躺的，改用直立程序化模型）
const PROC_FORCE = new Set(['thermometer']);

// 程序化仪器模型（没有 glb 节点）：每个函数现建几何/材质，原点在底部中心，单位米。
// removeItem 时对有 proc 标记的仪器走 _disposeTree 释放（glb 克隆体共享原型资源，不能 dispose）。
const PROC_ITEMS = {
  // 镊子：两片不锈钢扁条并排平放，尾端焊接在一起
  tweezers() {
    const g = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: 0xc6ced6, roughness: 0.32, metalness: 0.72 });
    const b1 = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.003, 0.115), steel);
    b1.position.set(-0.0045, 0.0025, 0);
    b1.rotation.y = 0.03;
    const b2 = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.003, 0.115), steel);
    b2.position.set(0.0045, 0.0025, 0);
    b2.rotation.y = -0.03;
    const joint = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.005, 0.016), steel);
    joint.position.set(0, 0.003, -0.050);
    for (const m of [b1, b2, joint]) { m.castShadow = true; m.receiveShadow = true; }
    g.add(b1, b2, joint);
    return g;
  },
  // 洗瓶：半透明塑料瓶 + 瓶盖 + 斜向上的弯嘴，瓶内约半瓶水
  wash_bottle() {
    const g = new THREE.Group();
    const plastic = new THREE.MeshStandardMaterial({ color: 0xe6eef2, roughness: 0.35, metalness: 0, transparent: true, opacity: 0.6, depthWrite: false });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.030, 0.032, 0.105, 16), plastic);
    body.position.y = 0.0525;
    body.renderOrder = 10;
    const water = new THREE.Mesh(
      new THREE.CylinderGeometry(0.026, 0.028, 0.05, 14),
      new THREE.MeshStandardMaterial({ color: 0xbfe0f2, roughness: 0.2, transparent: true, opacity: 0.55, depthWrite: false }),
    );
    water.position.y = 0.028;
    water.renderOrder = 11;
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.016, 0.020, 0.022, 14),
      new THREE.MeshStandardMaterial({ color: 0x3f72a8, roughness: 0.55 }),
    );
    cap.position.y = 0.116;
    cap.castShadow = true; cap.receiveShadow = true;
    const spout = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0035, 0.0055, 0.085, 10),
      new THREE.MeshStandardMaterial({ color: 0xd9e4ea, roughness: 0.3, transparent: true, opacity: 0.8 }),
    );
    spout.position.set(0.032, 0.150, 0);
    spout.rotation.z = -0.95;
    spout.renderOrder = 10;
    g.add(body, water, cap, spout);
    return g;
  },
  // 橡胶塞：实心锥形塞，可塞入试管 / 烧瓶 / 集气瓶口
  rubber_stopper() {
    const g = new THREE.Group();
    const rubber = std(0x4a3327, { roughness: 0.9 });
    const plug = new THREE.Mesh(new THREE.CylinderGeometry(0.0125, 0.0095, 0.018, 18), rubber);
    plug.position.y = 0.009;
    const lip = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.013, 0.004, 18), rubber);
    lip.position.y = 0.019;
    for (const m of [plug, lip]) { m.castShadow = true; m.receiveShadow = true; }
    g.add(plug, lip);
    return g;
  },
  // 带孔橡胶塞：中间贯穿导气孔，供导气管穿过
  rubber_stopper_hole() {
    const g = new THREE.Group();
    const rubber = std(0x4a3327, { roughness: 0.9 });
    const hole = std(0x161210, { roughness: 1 });
    const plug = new THREE.Mesh(new THREE.CylinderGeometry(0.0125, 0.0095, 0.018, 18), rubber);
    plug.position.y = 0.009;
    const lip = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.013, 0.004, 18), rubber);
    lip.position.y = 0.019;
    const bore = new THREE.Mesh(new THREE.CylinderGeometry(0.0032, 0.0032, 0.024, 12), hole);
    bore.position.y = 0.011;
    for (const m of [plug, lip]) { m.castShadow = true; m.receiveShadow = true; }
    g.add(plug, lip, bore);
    return g;
  },
  // 气囊 2L：柔性乳胶囊体 + 进气嘴 + 绑带；囊体随充气量鼓胀并按气体显色
  gas_bag() {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xd9e2e8, roughness: 0.55, metalness: 0, transparent: true, opacity: 0.72, depthWrite: false,
    });
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.065, 20, 14), mat);
    body.scale.set(1, 1.25, 0.7);
    body.position.y = 0.082;
    body.renderOrder = 10;
    const nozzle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.009, 0.011, 0.026, 12),
      std(0x3b4852, { roughness: 0.6 }),
    );
    nozzle.position.y = 0.168;
    nozzle.castShadow = true;
    const band = new THREE.Mesh(
      new THREE.TorusGeometry(0.011, 0.002, 8, 16),
      std(0x24507a, { roughness: 0.5 }),
    );
    band.rotation.x = Math.PI / 2;
    band.position.y = 0.158;
    g.add(body, nozzle, band);
    g.userData.bagBody = body;
    g.userData.bagMat = mat;
    return g;
  },
  // 橡胶软管：黑色柔性管，两端加粗套口，用来把两根导气管实物连通
  rubber_hose() {
    const g = new THREE.Group();
    const rubber = std(0x24282d, { roughness: 0.88 });
    const collar = std(0x3b4249, { roughness: 0.72 });
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.09, 0.028, 0),
      new THREE.Vector3(-0.04, 0.034, 0),
      new THREE.Vector3(0.04, 0.034, 0),
      new THREE.Vector3(0.09, 0.028, 0),
    ]);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 20, 0.0065, 10, false), rubber);
    tube.castShadow = true;
    g.add(tube);
    for (const x of [-0.09, 0.09]) {
      const c = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0085, 0.016, 12), collar);
      c.rotation.z = Math.PI / 2;
      c.position.set(x, 0.028, 0);
      c.castShadow = true;
      g.add(c);
    }
    g.userData.hosePortA = new THREE.Vector3(-0.098, 0.028, 0);
    g.userData.hosePortB = new THREE.Vector3(0.098, 0.028, 0);
    return g;
  },
  // 温度计：0~100℃ 实验室玻璃温度计，竖直立放（底部玻璃泡 + 红色液柱 + 刻度板 + 顶部读数标签）。
  // glb 里那根是横躺的（长轴沿 X），既立不起来也没有示数，所以整根改程序化直立建模（PROC_FORCE 强制优先）。
  // 刻度板正面朝局部 +Z；userData.thermo 里的动态部件（液柱 / 读数标签）由 _updateThermometers 驱动。
  thermometer() {
    const g = new THREE.Group();
    const L = THERMO_GEO;
    const glass = new THREE.MeshStandardMaterial({
      color: 0xdfeef5, roughness: 0.06, metalness: 0.04, transparent: true, opacity: 0.34, depthWrite: false,
    });
    const red = new THREE.MeshStandardMaterial({
      color: 0xd3242a, roughness: 0.32, metalness: 0.04, emissive: 0x3a070b, emissiveIntensity: 0.55,
    });
    const plateMat = std(0xf6f2e6, { roughness: 0.82 });
    // 玻璃泡（外玻璃 + 内感温红液）+ 玻璃套管 + 顶部圆头
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(L.bulbR + 0.0018, 16, 12), glass);
    bulb.position.y = L.bulbY; bulb.renderOrder = 11;
    const innerBulb = new THREE.Mesh(new THREE.SphereGeometry(L.bulbR, 14, 10), red);
    innerBulb.position.y = L.bulbY;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(L.stemR, L.stemR, L.stemH, 14, 1, true), glass);
    stem.position.y = L.yBase + L.stemH / 2; stem.renderOrder = 11;
    const cap = new THREE.Mesh(new THREE.SphereGeometry(L.stemR, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), glass);
    cap.position.y = L.yBase + L.stemH; cap.renderOrder = 11;
    g.add(bulb, innerBulb, stem, cap);
    // 红色液柱：单位高几何底部对齐原点，靠 scale.y 升降（不重建几何）
    const colGeo = new THREE.CylinderGeometry(L.colR, L.colR, 1, 8, 1);
    colGeo.translate(0, 0.5, 0);
    const column = new THREE.Mesh(colGeo, red);
    column.position.y = L.colBaseY;
    column.scale.y = L.colMin;
    g.add(column);
    // 刻度背板：贴在玻璃管后方，正面（+Z 面）贴 canvas 刻度贴图
    const scaleTex = makeThermoScaleTexture();
    const faceMat = new THREE.MeshStandardMaterial({ map: scaleTex, roughness: 0.78, metalness: 0 });
    const plateGeo = new THREE.BoxGeometry(L.plateW, L.span, 0.0012);
    const plate = new THREE.Mesh(plateGeo, [plateMat, plateMat, plateMat, plateMat, faceMat, plateMat]);
    plate.position.set(0, L.y0c + L.span / 2, -L.stemR - 0.0012);
    plate.castShadow = false; plate.receiveShadow = true;
    g.add(plate);
    // 读数标签（Sprite 始终面向相机，凑近/远都看得清）：显示当前示数 ℃
    const readCanvas = document.createElement('canvas');
    readCanvas.width = 220; readCanvas.height = 84;
    const readCtx = readCanvas.getContext('2d');
    const readTex = new THREE.CanvasTexture(readCanvas);
    readTex.colorSpace = THREE.SRGBColorSpace;
    const readMat = new THREE.SpriteMaterial({ map: readTex, transparent: true, depthTest: false, depthWrite: false });
    const readSprite = new THREE.Sprite(readMat);
    readSprite.scale.set(0.094, 0.036, 1);
    readSprite.position.set(0, L.yBase + L.stemH + 0.026, 0);
    readSprite.renderOrder = 60;
    g.add(readSprite);
    g.userData.thermo = {
      column, readCanvas, readCtx, readTex, readSprite, scaleTex, lastC: null,
    };
    return g;
  },
  // 火柴盒：纸盒 + 侧面红磷摩擦条 + 露出的一根火柴
  matchbox() {
    const g = new THREE.Group();
    const paper = std(0xb94a3c, { roughness: 0.92 });
    const inner = std(0xe8d6b5, { roughness: 0.95 });
    const strip = std(0x7a322b, { roughness: 0.98 });
    const wood = std(0xd9b98a, { roughness: 0.9 });
    const head = std(0xc92b2b, { roughness: 0.55 });
    g.add(box(0.062, 0.018, 0.038, paper, 0, 0.009, 0));
    g.add(box(0.056, 0.003, 0.032, inner, 0, 0.018, 0));
    g.add(box(0.062, 0.011, 0.003, strip, 0, 0.009, 0.0195));
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.0012, 0.0012, 0.052, 8), wood);
    stick.rotation.z = Math.PI / 2;
    stick.position.set(0.004, 0.021, 0);
    g.add(stick);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.0032, 10, 8), head);
    tip.position.set(0.030, 0.021, 0);
    g.add(tip);
    g.userData.strikerPos = new THREE.Vector3(0, 0.009, 0.021);
    return g;
  },
  // 火柴：木梗 + 红磷火柴头；点燃后由 _setMatchLit 挂火苗
  match() {
    const g = new THREE.Group();
    const wood = std(0xe0c396, { roughness: 0.9 });
    const head = std(0xc82a24, { roughness: 0.5 });
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.0012, 0.0012, 0.062, 8), wood);
    stick.position.y = 0.031;
    stick.castShadow = true;
    g.add(stick);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.0034, 10, 8), head);
    tip.position.y = 0.063;
    g.add(tip);
    g.userData.matchTip = new THREE.Vector3(0, 0.063, 0);
    return g;
  },
  // 玻璃活塞阀：三通管 + 旋钮手柄（开=蓝色沿管，关=红色横管）
  gas_valve() {
    const g = new THREE.Group();
    const glass = new THREE.MeshStandardMaterial({
      color: 0xdff2f8, roughness: 0.18, metalness: 0, transparent: true, opacity: 0.55, depthWrite: false,
    });
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.085, 12), glass);
    tube.rotation.z = Math.PI / 2;
    tube.position.y = 0.028;
    tube.renderOrder = 10;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.008, 0.030, 12), glass);
    stem.position.y = 0.043;
    stem.renderOrder = 10;
    const knob = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.006, 0.010), std(0x2f80ed, { roughness: 0.4 }));
    knob.position.y = 0.060;
    knob.castShadow = true;
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.018, 0.006, 12), std(0x8a949c, { roughness: 0.5 }));
    base.position.y = 0.003;
    g.add(tube, stem, knob, base);
    g.userData.valveHandle = knob;
    return g;
  },
  // 试管夹：木夹 + 金属弹簧环
  test_tube_holder() {
    const g = new THREE.Group();
    const wood = std(0xb8894c, { roughness: 0.85 });
    const a = new THREE.Mesh(new THREE.BoxGeometry(0.010, 0.008, 0.115), wood);
    a.position.set(-0.006, 0.004, 0);
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.010, 0.008, 0.115), wood);
    b.position.set(0.006, 0.004, 0);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.014, 0.002, 8, 16), std(0x9aa4ac, { metalness: 0.6, roughness: 0.35 }));
    ring.rotation.y = Math.PI / 2;
    ring.position.set(0, 0.004, -0.048);
    for (const m of [a, b, ring]) { m.castShadow = true; m.receiveShadow = true; }
    g.add(a, b, ring);
    return g;
  },
  // 铂丝（焰色反应）：细镍铬/铂丝 + 顶端小环 + 玻璃手柄
  platinum_wire() {
    const g = new THREE.Group();
    const handle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.005, 0.005, 0.070, 10),
      std(0x9aa6b0, { roughness: 0.5, metalness: 0.2 }),
    );
    handle.position.y = 0.035;
    const wire = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0009, 0.0009, 0.075, 8),
      std(0xd8dee4, { metalness: 0.85, roughness: 0.25 }),
    );
    wire.position.y = 0.108;
    const loop = new THREE.Mesh(
      new THREE.TorusGeometry(0.005, 0.0009, 6, 14),
      std(0xd8dee4, { metalness: 0.85, roughness: 0.25 }),
    );
    loop.position.y = 0.148;
    handle.castShadow = true;
    g.add(handle, wire, loop);
    return g;
  },
  // 蓝色钴玻璃：观察钾焰色时滤去钠黄
  cobalt_glass() {
    const g = new THREE.Group();
    const glass = new THREE.MeshStandardMaterial({
      color: 0x1d4ed8, roughness: 0.15, metalness: 0, transparent: true, opacity: 0.62, depthWrite: false,
    });
    const pane = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.055, 0.002), glass);
    pane.position.y = 0.030;
    pane.renderOrder = 12;
    const edgeMat = std(0x303840, { roughness: 0.6 });
    const top = new THREE.Mesh(new THREE.BoxGeometry(0.081, 0.004, 0.005), edgeMat);
    top.position.set(0, 0.060, 0);
    const bot = new THREE.Mesh(new THREE.BoxGeometry(0.081, 0.004, 0.005), edgeMat);
    bot.position.set(0, 0.000, 0);
    const left = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.064, 0.005), edgeMat);
    left.position.set(-0.0385, 0.030, 0);
    const right = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.064, 0.005), edgeMat);
    right.position.set(0.0385, 0.030, 0);
    g.add(pane, top, bot, left, right);
    return g;
  },
  // 滤纸：圆锥形，放在漏斗中做过滤
  filter_paper() {
    const g = new THREE.Group();
    const paper = new THREE.Mesh(
      new THREE.ConeGeometry(0.030, 0.045, 20, 1, true),
      std(0xf4f1e8, { roughness: 0.95, side: THREE.DoubleSide }),
    );
    paper.rotation.x = Math.PI;
    paper.position.y = 0.0225;
    paper.castShadow = true;
    g.add(paper);
    return g;
  },
  // 酸式滴定管：细长刻度管 + 玻璃活塞 + 尖嘴（中和滴定）
  burette() {
    const g = new THREE.Group();
    const glass = new THREE.MeshStandardMaterial({
      color: 0xdff2f8, roughness: 0.18, transparent: true, opacity: 0.5, depthWrite: false,
    });
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.28, 12), glass);
    tube.position.y = 0.19;
    tube.renderOrder = 10;
    const stopcock = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.014, 10), std(0x3f72a8, { roughness: 0.5 }));
    stopcock.rotation.z = Math.PI / 2;
    stopcock.position.y = 0.045;
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.0015, 0.004, 0.038, 10), glass);
    tip.position.y = 0.020;
    tip.renderOrder = 10;
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.006, 12), std(0x8a949c));
    cap.position.y = 0.333;
    g.add(tube, stopcock, tip, cap);
    return g;
  },
  // 移液管：细管 + 中段球泡
  pipette() {
    const g = new THREE.Group();
    const glass = new THREE.MeshStandardMaterial({
      color: 0xdff2f8, roughness: 0.18, transparent: true, opacity: 0.5, depthWrite: false,
    });
    const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.0028, 0.0028, 0.095, 10), glass);
    upper.position.y = 0.16;
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.009, 12, 10), glass);
    bulb.scale.set(1, 1.45, 1);
    bulb.position.y = 0.105;
    const lower = new THREE.Mesh(new THREE.CylinderGeometry(0.0016, 0.0028, 0.095, 10), glass);
    lower.position.y = 0.048;
    for (const m of [upper, bulb, lower]) m.renderOrder = 10;
    g.add(upper, bulb, lower);
    return g;
  },
};

// 组装规则：child -> 有序 [{ role, hosts }]（先匹配排在前面的 host）
// role: onTop 放上去（host 倒置时即倒扣）/ under 垫下面 / clamp 夹在杆侧 / rack 试管架 / inside 插入容器内部
// 支持任意姿态组装：倾斜或倒置的试管可插进烧杯，烧杯也可倒扣在试管 / 集气瓶上。
const STOPPER_HOSTS = [
  'test_tube', 'flask_conical', 'flask_round', 'gas_jar', 'volumetric_flask',
  'graduated_cylinder', 'beaker_250', 'beaker_500', 'beaker_100',
];
const ASSEMBLY = {
  wire_gauze: [{ role: 'onTop', hosts: ['tripod', 'iron_ring'] }],
  beaker_100: [
    { role: 'onTop', hosts: ['wire_gauze', 'tripod', 'iron_ring'] },
    { role: 'onTop', hosts: ['test_tube', 'gas_jar'] },
  ],
  beaker_250: [
    { role: 'onTop', hosts: ['wire_gauze', 'tripod', 'iron_ring'] },
    { role: 'onTop', hosts: ['test_tube', 'gas_jar'] },
  ],
  beaker_500: [
    { role: 'onTop', hosts: ['wire_gauze', 'tripod', 'iron_ring'] },
    { role: 'onTop', hosts: ['test_tube', 'gas_jar'] },
  ],
  flask_conical: [{ role: 'onTop', hosts: ['wire_gauze', 'tripod', 'iron_ring'] }],
  evaporating_dish: [
    { role: 'onTop', hosts: ['wire_gauze', 'tripod', 'iron_ring'] },
    { role: 'above_flame', hosts: ['alcohol_burner', 'bunsen_burner'] },
  ],
  crucible: [
    { role: 'onTop', hosts: ['wire_gauze', 'tripod', 'iron_ring'] },
    { role: 'above_flame', hosts: ['alcohol_burner', 'bunsen_burner'] },
  ],
  funnel_glass: [
    { role: 'onTop', hosts: ['flask_conical', 'flask_round'] },
    { role: 'clamp', hosts: ['iron_stand'] },
    { role: 'onTop', hosts: ['iron_ring'] },
  ],
  filter_paper: [{ role: 'inside', hosts: ['funnel_glass'] }],
  // 酒精灯 / 本生灯：可放三脚架下方，也可直接放在铁架台底座上给夹持仪器加热
  alcohol_burner: [
    { role: 'standBase', hosts: ['iron_stand'] },
    { role: 'under', hosts: ['tripod'] },
  ],
  bunsen_burner: [
    { role: 'standBase', hosts: ['iron_stand'] },
    { role: 'under', hosts: ['tripod'] },
  ],
  test_tube: [
    { role: 'rack', hosts: ['test_tube rack'] },
    { role: 'clamp', hosts: ['iron_stand'] },
    { role: 'inHolder', hosts: ['test_tube_holder'] },
    { role: 'above_flame', hosts: ['alcohol_burner', 'bunsen_burner'] },
    { role: 'inside', hosts: ['beaker_250', 'beaker_500', 'beaker_100', 'gas_jar', 'flask_conical', 'flask_round'] },
  ],
  flask_round: [{ role: 'clamp', hosts: ['iron_stand'] }],
  condenser: [{ role: 'clamp', hosts: ['iron_stand'] }],
  separatory_funnel: [{ role: 'clamp', hosts: ['iron_stand'] }],
  burette: [{ role: 'clamp', hosts: ['iron_stand'] }],
  pipette: [{ role: 'clamp', hosts: ['iron_stand'] }],
  thermometer: [
    { role: 'clamp', hosts: ['iron_stand'] },
    { role: 'inside', hosts: ['beaker_250', 'beaker_500', 'beaker_100', 'flask_conical', 'flask_round', 'test_tube'] },
  ],
  // 碳棒电极：插进盛液容器（两根插在同一容器 = 一个电解池），也可夹在铁架台上
  electrode_carbon: [
    { role: 'inside', hosts: ['beaker_250', 'beaker_500', 'beaker_100', 'electrolysis_cell', 'gas_jar'] },
    { role: 'clamp', hosts: ['iron_stand'] },
  ],
  dropper: [
    { role: 'clamp', hosts: ['iron_stand'] },
    { role: 'inside', hosts: ['test_tube', 'beaker_250', 'flask_conical', 'gas_jar'] },
  ],
  combustion_spoon: [
    { role: 'clamp', hosts: ['iron_stand'] },
    { role: 'above_flame', hosts: ['alcohol_burner', 'bunsen_burner'] },
  ],
  platinum_wire: [
    { role: 'clamp', hosts: ['iron_stand'] },
    { role: 'above_flame', hosts: ['alcohol_burner', 'bunsen_burner'] },
  ],
  iron_clamp: [{ role: 'clamp', hosts: ['iron_stand'] }],
  test_tube_holder: [{ role: 'clamp', hosts: ['iron_stand'] }],
  // 玻璃棒：斜插进盛液容器（搅拌 / 溶解时加快溶解；过滤时引流由漏斗附近的棒判定）
  glass_rod: [
    { role: 'inside', hosts: ['beaker_250', 'beaker_500', 'beaker_100', 'flask_conical', 'flask_round', 'test_tube', 'evaporating_dish'] },
  ],
  cobalt_glass: [{ role: 'onTop', hosts: ['iron_ring', 'iron_stand'] }],
  // 橡胶塞：塞入容器口，带孔塞可再穿导气管 / 装阀门
  rubber_stopper: [{ role: 'stopper', hosts: STOPPER_HOSTS }],
  // 排水法：倒置的集气瓶扣进水槽（必须先倒置，正放的瓶子不能「扣」）
  gas_jar: [{ role: 'inTrough', hosts: ['water_trough'], invertedOnly: true }],
  rubber_stopper_hole: [{ role: 'stopper', hosts: STOPPER_HOSTS }],
  gas_valve: [
    { role: 'onTop', hosts: ['gas_bag', 'rubber_stopper_hole', 'gas_jar', 'flask_conical', 'flask_round', 'test_tube'] },
  ],
  gas_bag: [
    { role: 'onTop', hosts: ['gas_valve', 'delivery_tube'] },
    { role: 'clamp', hosts: ['iron_stand'] },
  ],
  delivery_tube: [
    { role: 'through_stopper', hosts: ['rubber_stopper_hole'] },
    { role: 'hose_end', hosts: ['rubber_hose'] },
    { role: 'onTop', hosts: ['flask_conical', 'flask_round', 'gas_jar', 'beaker_250', 'test_tube'] },
    { role: 'clamp', hosts: ['iron_stand'] },
    // 手持导气管对准另一根导气管的出气臂按 F：两者之间自动生成一段橡胶软管把管口套住（真实操作：导管→胶管→导管）
    { role: 'hoseJoin', hosts: ['delivery_tube'], heldOnly: true },
    // 手持导气管对准冷凝管按 F：管子尖端（tubeIn）插到冷凝管进气口，胶管跟着拉过来 —— 蒸馏的接管操作
    { role: 'toCondenser', hosts: ['condenser'], heldOnly: true },
  ],
  rubber_hose: [
    { role: 'hose', hosts: ['delivery_tube'] },
  ],
  // 点燃的火柴可置于试管 / 集气瓶口（上方点燃逸出的可燃气体），也可丢进容器
  match: [
    { role: 'onTop', hosts: ['test_tube', 'gas_jar', 'flask_conical', 'flask_round', 'beaker_250', 'beaker_100'] },
  ],
};
// 铁架台夹持件高度 ≈ 模型高度（局部米）；夹点位于件高 60%~72% 处，保证夹住而非悬空
const CLAMP_ITEM_HEIGHT = Object.freeze({
  test_tube: 0.15, thermometer: 0.253, dropper: 0.14, funnel_glass: 0.10,
  flask_round: 0.16, condenser: 0.22, separatory_funnel: 0.18,
  combustion_spoon: 0.16, platinum_wire: 0.15, iron_clamp: 0.05,
  test_tube_holder: 0.02, delivery_tube: 0.10, burette: 0.33, pipette: 0.21, gas_bag: 0.18,
  rubber_hose: 0.04, rubber_stopper_hole: 0.02, gas_valve: 0.06,
});
const CLAMP_GRIP_FRAC = 0.62;   // 夹点相对被夹仪器高度的位置（试管夹在中上部）
const STAND_ARM = 0.055;        // 铁架台杆中心 → 夹持臂末端（局部米）
const STAND_BASE_OFFSET = 0.062; // 酒精灯放在铁架台底座上时相对杆中心的横向偏移
const FLAME_HEIGHT = 0.08;      // 火苗高度（与 LabInteract._setFlame 一致）
const FLAME_GAP = 0.045;        // 被加热仪器底部距火苗顶的安全间距
// 火柴（局部米）：模型原点在木梗底端，火柴头尖端在 y = MATCH_TIP_Y。
// 倒置在容器口时火柴头朝下，matchGap = 火柴头到容器口的竖直距离（可调高度）。
const MATCH_TIP_Y = 0.063;
const MATCH_TOP_GAP = 0.010;    // 默认距口高度
const MATCH_GAP_MIN = 0.002;    // 最低：贴近口部
const MATCH_GAP_MAX = 0.05;     // 最高：距口 5 cm
const MATCH_GAP_STEP = 0.008;   // 每次调高一档 8 mm
const MATCH_IGNITE_MAX_GAP = 0.03; // 火焰够得到瓶口的最大距离（再高就点不着逸出气体）
const STOPPER_POP_ATM = 1.35;      // 封闭容器受热膨胀：瓶内压强超过约 1.35 atm（137 kPa）把橡胶塞顶飞
const THERMO_TIME_SCALE = 6;       // 热学时钟倍率（见 _updateThermal）：只放大热量的时间积分，不改沸点 / 潜热 / 散热规律
const GAS_GEN_RATE = 0.02;         // 反应产气释放进物理气腔的速率（mol/s）：快反应的产气也陆续冒出，不在一帧内塞满瓶子
const TUBE_AIM_TARGETS = new Set(['rubber_hose', 'delivery_tube', 'gas_jar', 'water_trough', 'gas_bag', 'gas_valve']);
// 导气管可拉长（参考 NB 实验室）：长端默认 0.068 m，按住 G 上下拖动可延长，排空气法要伸到瓶底
const TUBE_BASE_LEN = 0.068;       // 模型长端长度（米）
export const TUBE_STRETCH_MAX = 0.45; // 最多再延长 45 cm（总长 ≈ 52 cm，够到桌上 25 cm 高的集气瓶底）
const TUBE_STRETCH_STEP = 0.03;    // 只按一下 G（不拖动）每档 3 cm
const HOSE_BASE_SPAN = 0.196;      // 橡胶软管模型两端端口间距（米）
const HOSE_PORT_Y = 0.028;         // 软管端口在模型局部的高度
const HOSE_REACH_MAX = 1.2;        // 软管最多能拉到多远（米）
// 反向索引：host -> [{ child, role }]，host 后放时把附近散落的子件吸过来
const HOST_CHILDREN = {};
for (const [child, rules] of Object.entries(ASSEMBLY)) {
  for (const rule of rules) {
    for (const hn of rule.hosts) {
      if (!HOST_CHILDREN[hn]) HOST_CHILDREN[hn] = [];
      HOST_CHILDREN[hn].push({ child, role: rule.role });
    }
  }
}
const ASSEMBLE_RANGE = 0.3;       // 水平距离阈值（米）：超过就不算「放到它附近」
const ASSEMBLE_SNAP_RANGE = 0.42; // 预览吸附阈值：比实际吸附略大，预览先吸上去，落点自然就在阈值内
const CLAMP_SLOTS = [0.64, 0.44, 0.28]; // 铁架台夹持位高度比例（最多 3 个，避免互相重叠）
const RACK_ORDER = [0, -1, 1, -2, 2];     // 试管架孔位顺序：先中间再向两侧（5 个孔，间距 28mm）
const RACK_PITCH = 0.028;                 // 试管架孔距（米），与 lab-equipment.glb 的孔位坐标一致

// 溶液里不溶（保持固体/沉淀外观）的产物：难溶盐 / 难溶碱 / 金属 / 金属氧化物
const INSOLUBLE_PRODUCTS = new Set([
  'AgCl', 'BaSO4', 'CaSO4', 'CaCO3', 'BaCO3', 'Cu(OH)2', 'Fe(OH)3', 'Mg(OH)2', 'Al(OH)3',
  'CuO', 'Fe2O3', 'Fe3O4', 'ZnO', 'MgO', 'CaO', 'Na2O', 'Cu', 'Ag', 'Fe', 'Zn', 'Mg', 'Na', 'K',
]);

// 可接收气体（导气管另一端插入的容器）的仪器
const LINK_RECEIVERS = new Set([
  'gas_jar', 'test_tube', 'beaker_250', 'beaker_100', 'beaker_500', 'flask_conical', 'flask_round',
  'volumetric_flask', 'graduated_cylinder', 'water_trough',
  'gas_bag', 'gas_valve', 'rubber_stopper_hole', 'rubber_stopper', 'delivery_tube', 'rubber_hose', 'burette',
]);
// 参与物理气体网络的器件（有真实气腔或导通通道）
export const GAS_COMPONENT_TYPES = new Set([...CONTAINERS, 'delivery_tube', 'rubber_hose', 'gas_valve', 'rubber_stopper_hole', 'rubber_stopper', 'condenser']);
const LINK_RANGE = 1.1;           // 两台仪器可连接的最大水平距离（米）
const LINK_MAX_GAS = 3;           // 同一接收容器里同一种气体最多收集几份

// 液体模拟参数：液面晃动阻尼弹簧（偏角 tx/tz，角速度 vx/vz）
const LIQ_K = 38;          // 弹簧刚度（回正速度）
const LIQ_C = 5.2;         // 阻尼（越大晃两下就停）
const LIQ_MAX_TILT = 0.5;  // 最大表面倾角（弧度）

// 无色溶液的中性渲染色（近白、不偏蓝）：水 / 稀盐酸 / NaOH 溶液等「无色」液体不应染成浅蓝
const COLORLESS_RGB = [0.93, 0.955, 0.97];
function isColorlessLiquidContent(c) {
  if (!c || c.kind !== 'liquid') return false;
  if (c.colorless === true) return true;
  if (c.colorless === false) return false;
  // 旧存档 / 产物未带标记：按外观表备注「无色」判定
  try { return describeAppearance(c.formula).colorless === true; } catch (e) { return false; }
}

// 受热分解的起始温度（℃）：酒精灯 / 喷灯能达到的才写成可分解。未列出的按 110 ℃（略高于沸水，排除水溶液）。
// 真实值：KMnO₄ ~200、Cu(OH)₂ ~80、NaHCO₄ 50+、CaCO₃ 825（酒精灯达不到 → 825）、CuSO₄·5H₂O 100+（失去结晶水）
const DECOMP_T_C = Object.freeze({
  KMnO4: 110, 'Cu(OH)2': 80, 'Cu2(OH)2CO3': 110, NaHCO3: 100, 'NH4HCO3': 36, 'CuSO4·5H2O': 100,
  KClO3: 150, 'K2MnO4': 300, CaCO3: 825, MgCO3: 350, 'Na2CO3': 851, CuCO3: 200, 'Fe(OH)3': 120, 'Mg(OH)2': 200,
  KNO3: 400, NaNO3: 380, 'Cu(NO3)2': 170, AgNO3: 210, NH4NO3: 210, NH4Cl: 200,
});
// 有色溶质的「染色力」：颜色权重不低于 溶剂质量 × 该值。真实稀溶液只要少量就有明显颜色，
// 高锰酸钾 / 重铬酸钾这类强色度盐给大值；颜色浅的（硫酸亚铁浅绿）给小值。
const DYE_POWER = Object.freeze({
  KMnO4: 3.0, K2Cr2O7: 1.2, K2CrO4: 0.8, CuSO4: 0.5, 'CuSO4·5H2O': 0.5, CuCl2: 0.5, 'Cu(NO3)2': 0.5,
  FeCl3: 0.4, 'Fe2(SO4)3': 0.4, NiSO4: 0.5, CoCl2: 0.6,
  I2: 0.8, Br2: 0.8, litmus: 1.5, phenolphthalein: 1.5, methylOrange: 1.5, starch: 0.05,
});
// 液体颜色混合：多份液体按 RGB 取平均（有色 + 无色 → 被稀释变浅），不再只挑最深的那瓶
function mixLiquidRgb(liquids) {
  if (!liquids || !liquids.length) return COLORLESS_RGB.slice();
  const solventG = liquids.reduce((s, c) => s + (isColorlessLiquidContent(c) && Number(c.mass) > 0 ? Number(c.mass) : 0), 0);
  let r = 0, g = 0, b = 0, w = 0;
  for (const c of liquids) {
    // 按质量加权（相对分子质量换算出来的物质的量 / 质量越多，颜色越占主导）。
    // 有色条目另有「染色力」下限（染色力表 / 默认 30% 溶剂质量）：1 g 高锰酸钾就能把一杯水染成紫红，
    // 按质量平均会被 20 g 水冲到几乎无色
    let wt;
    if (isColorlessLiquidContent(c)) wt = Number(c.mass) > 0 ? Math.max(0.05, Number(c.mass)) : 10;
    else wt = Math.max(Number(c.mass) > 0 ? Number(c.mass) : 10, solventG * (DYE_POWER[c.formula] != null ? DYE_POWER[c.formula] : 0.3));
    let col;
    if (isColorlessLiquidContent(c)) {
      col = { r: COLORLESS_RGB[0], g: COLORLESS_RGB[1], b: COLORLESS_RGB[2] };
    } else {
      const tc = new THREE.Color(c.color || '#cfe8ff');
      col = { r: tc.r, g: tc.g, b: tc.b };
    }
    r += col.r * wt; g += col.g * wt; b += col.b * wt; w += wt;
  }
  if (w <= 0) return COLORLESS_RGB.slice();
  return [r / w, g / w, b / w];
}

// 液体运动黏度：按主成分查表并按温度 Arrhenius 降黏（升温变稀，沸腾时更明显）
function liquidViscosityAt(liquids, temperatureK) {
  let mu = 0, w = 0;
  for (const c of (liquids || [])) {
    const f = String(c && c.formula || '');
    let base = LIQUID_VISCOSITY.default;
    if (LIQUID_VISCOSITY[f] != null) base = LIQUID_VISCOSITY[f];
    else if (f === 'H2O' || f === 'NaOH' || f === 'HCl' || f === 'NaCl') base = LIQUID_VISCOSITY.water;
    else if (f === 'C2H5OH' || f === 'CH3CH2OH') base = LIQUID_VISCOSITY.ethanol;
    else if (f === 'H2SO4') base = LIQUID_VISCOSITY.sulfuric_acid;
    const wt = Number(c.mass) > 0 ? Number(c.mass) : 10;
    mu += base * wt; w += wt;
  }
  const mu0 = w > 0 ? mu / w : LIQUID_VISCOSITY.water;
  const T = Number(temperatureK) > 0 ? Number(temperatureK) : T_AMBIENT;
  return Math.max(0.005, Math.min(0.9, mu0 * Math.exp(1800 * (1 / T - 1 / T_AMBIENT))));
}

// 液体体积 → 液面高度比例：水溶液 ≈ 1 g/mL，液面 = 实际液体体积 / 容器有效容积（数值上 1 g ≈ 1 mL）。
// 外观与「满没满 / 会不会溢出」用同一把尺子：只有真正超过容器容积（level > 1）才会溢出，
// 不再用固定 0.62 上限把外观卡在半满（那会导致「看着没满实际已溢」）。
function liquidLevelOf(liquids, capacityL) {
  if (!liquids || !liquids.length) return 0;
  let volML = 0;
  for (const c of liquids) volML += Number(c.mass) > 0 ? Number(c.mass) : 10;
  const capML = Math.max(1, (Number(capacityL) > 0 ? Number(capacityL) : 0.1) * 1000);
  return Math.max(0.03, Math.min(0.96, volML / capML));
}

// 固体外观形态：条/片/钉（细长金属）、块/粒/晶（多面体）、其余按粉末晶粒（与取用工具判定一致）
function solidFormOf(s) {
  const n = (s && s.name || '') + ' ' + (s && s.formula || '');
  if (/条|片|钉|针/.test(n)) return 'strip';
  if (/块|粒|晶|大理石|石灰石|锌|钠|钾|钙/.test(n)) return 'lump';
  return 'powder';
}

// 固体产物量 → 沉淀铺底程度（0.12..1）：按生成质量（mol × M）算，2 g 及以上铺满
function precipAmountOf(solidMass) {
  return Math.max(0.12, Math.min(1, (Number(solidMass) || 0) / 2));
}

// 气体物质的量 → 「份」数（1 份 = 0.002 mol ≈ 0.05 L @25°C 1 atm）：导气管按份逐份送进物理气路
const GAS_UNIT_MOL = 0.002;
function gasUnitsOf(mol) {
  return Math.max(1, Math.min(10, Math.round((Number(mol) || 0) / GAS_UNIT_MOL)));
}

// 仪器姿态档位（度）：pitch 绕局部 X 轴（180° = 倒置），yaw 绕世界 Y 轴（朝向）
const PITCH_STEPS = [0, 15, 30, 45, 60, 75, 90, 135, 180];
const CLAMP_PITCH_STEPS = [0, 15, 30, 45, 90, 180];
const YAW_STEPS = [0, 45, 90, 135, 180, 225, 270, 315];
// 可调整姿态的仪器；铁架台 / 三脚架 / 石棉网 / 酒精灯 / 试剂架 / 通风橱本体固定不动
export const POSEABLE = new Set([
  ...CONTAINERS,
  'funnel_glass', 'dropper', 'thermometer', 'combustion_spoon',
  'delivery_tube', 'iron_clamp', 'glass_rod', 'tweezers',
  'rubber_stopper', 'rubber_stopper_hole', 'gas_valve', 'rubber_hose', 'cobalt_glass',
  'platinum_wire', 'test_tube_holder', 'filter_paper',
]);


export class LabScene {
  constructor({ scene, assetBaseUrl = '/modes/', colliders = null, onCollidersChanged = null, onToast = null } = {}) {
    this.scene = scene;
    this.scale = LAB_WORLD_SCALE; // 房间/仪器统一放大倍率（root.scale）
    this.onToast = typeof onToast === 'function' ? onToast : null;
    this.assetBaseUrl = assetBaseUrl;
    this.root = null;              // 本场景所有物件的父节点（dispose 时整棵摘掉）
    this.prototypes = { glassware: null, equipment: null, physics: null };   // glb 原型（按节点名索引）
    this.placed = [];              // [{ id, name, object, preset, x, y, z, rotY, contents, phenomena, collider, assembled }]
    this.fixtures = [];            // 房间固定可交互装置（如试剂架）：参与准星射线，但不可移动/拆除/打包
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
    this._bursts = [];             // 瞬态现象特效（爆炸/强光/烟/放热/火星/泡沫/沸腾），update(dt) 推进、到期释放
    this.paused = false;           // 暂停反应：冻结反应推进与现象，但仍可摆放/取用/倾倒仪器
    this._floatText = null;        // 反应容器上方飘字（首次有反应时创建）
    this._footprints = {};         // 仪器名 → 占位尺寸缓存 { w, d, h, r }
    // 物理气路：由真实器件端口（胶塞孔 / 导气管 / 橡胶管 / 阀门 / 气囊）重建拓扑
    this.links = [];               // [{ id, aId, bId, kind: 'gas', mechanism }]（只读拓扑投影，面板展示用）
    this._nextLinkId = 1;
    this.gasNetwork = new GasNetwork(); // 有限体积物理气体网络（压强/浮力/重力流/扩散）
    this._gasSyncT = 0;            // 气体投影到 contents 的节流计时
    this._simT = 0;                // 场景模拟累计秒（音效/提示冷却用）
    this._capSpillToastT = 0;      // 容器加满溢出提示节流
    this._flowArrowT = 0;          // 3D 流向提示节流
    this._heatScanT = 0;           // 加热自动触发扫描计时（每 0.4s 扫一次）
    this._pour = null;             // 加药动效系统（首次使用时创建，见 pourReagent）
    // 环境空气：实验室里不是真空，空气有真实成分与密度（气体分层/排空气的参照介质）
    this.atmosphere = {
      composition: AIR_COMPOSITION, mw: AIR_MW, density: AIR_DENSITY,
      molarVolumeL: MOLAR_VOLUME_L, temperatureK: T_K, pressureKPa: P_KPA,
      text: airCompositionText(),
    };
    this._gasEscapeToastT = 0;     // 轻气体逸出提示节流（避免导气管逐份报送刷屏）
    this._valveToastT = 0;         // 阀门阻断提示节流
    this._flameToastT = 0;         // 焰色反应提示节流
    this.experimentLog = [];       // 已完成实验流水（实验手册判定用）
    this._exhaustT = 0;            // 通风橱排风节流计时
    this._fumeToastT = 0;          // 通风橱排风提示节流
    this._fumeHood = null;         // 通风橱固定装置（build 时填）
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
    this.root.scale.setScalar(this.scale);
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
    const [g, e, p, el] = await Promise.all([
      load('lab-glassware.glb').catch((err) => { console.warn('[LabScene] 玻璃仪器模型加载失败:', err); return null; }),
      load('lab-equipment.glb').catch((err) => { console.warn('[LabScene] 设备模型加载失败:', err); return null; }),
      load('lab-physics.glb').catch((err) => { console.warn('[LabScene] 电学元件模型加载失败:', err); return null; }),
      load('lab-electro.glb').catch((err) => { console.warn('[LabScene] 电解器材模型加载失败:', err); return null; }),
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
      // THREE 的 GLTFLoader 会把节点名里的空格替换成下划线（'test_tube rack' → 'test_tube_rack'），
      // 这里按 LAB_ITEMS 的登记名补一条别名，否则带空格的仪器永远查不到原型只能退回占位盒。
      for (const meta of LAB_ITEMS) {
        if (!meta.name || !/\s/.test(meta.name)) continue;
        const alt = meta.name.replace(/\s+/g, '_');
        if (!bucket[meta.name] && bucket[alt]) bucket[meta.name] = bucket[alt];
      }
      return Object.keys(bucket).length;
    };
    const ng = collect(g, this.prototypes.glassware = {});
    const ne = collect(e, this.prototypes.equipment = {});
    const np = collect(p, this.prototypes.physics = {});
    const nel = collect(el, this.prototypes.electro = {});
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

    // ---------- 通风橱（南墙左段）：可推拉视窗 / 开关排风 / 橱内摆放仪器 ----------
    const fhX = FUME_HOOD.x, fhZ = FUME_HOOD.z;
    const hood = new THREE.Group();
    hood.name = 'fume_hood';
    hood.userData.labId = 'fume_hood';
    R.add(hood);
    hood.add(box(1.5, 0.8, 0.62, woodLightMat, fhX, 0.4, fhZ));                  // 下柜
    hood.add(box(0.42, 0.03, 0.02, steelMat, fhX - 0.36, 0.66, fhZ + 0.32));     // 柜门拉手
    hood.add(box(0.42, 0.03, 0.02, steelMat, fhX + 0.36, 0.66, fhZ + 0.32));
    const fumeTop = box(1.58, 0.05, 0.68, darkMat, fhX, 0.825, fhZ);             // 台面
    hood.add(fumeTop);
    this._fumeTop = fumeTop;
    hood.add(box(1.42, 1.18, 0.02, std(0x1d2328, { roughness: 0.8 }), fhX, 1.44, -hd + 0.12)); // 内胆背板
    hood.add(box(0.05, 1.26, 0.62, whitePanelMat, fhX - 0.725, 1.48, fhZ));      // 侧板
    hood.add(box(0.05, 1.26, 0.62, whitePanelMat, fhX + 0.725, 1.48, fhZ));
    hood.add(box(1.5, 0.14, 0.68, whitePanelMat, fhX, 2.18, fhZ));               // 顶罩
    const sash = box(1.42, 0.74, 0.015, glassSashMat, fhX, 1.62, fhZ + 0.3);     // 玻璃视窗
    sash.castShadow = false;
    hood.add(sash);
    const sashHandle = box(1.42, 0.04, 0.03, steelMat, fhX, 1.25, fhZ + 0.3);    // 视窗拉手
    hood.add(sashHandle);
    const fanLamp = new THREE.Mesh(
      new THREE.SphereGeometry(0.03, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0x663333 }),
    );
    fanLamp.position.set(fhX + 0.62, 2.12, fhZ + 0.32);
    hood.add(fanLamp);
    const duct = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.92, 20), whitePanelMat);
    duct.position.set(fhX, 2.71, fhZ - 0.06);
    duct.castShadow = true;
    hood.add(duct);
    hood.add(new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.05, 20), steelMat)
      .translateX(fhX).translateY(2.33).translateZ(fhZ - 0.06));
    this._fumeHood = {
      id: 'fume_hood', name: 'fume_hood', object: hood,
      sash, sashHandle, fanLamp, x: fhX, y: FUME_HOOD.h, z: fhZ,
      sashOpen: false, fanOn: false,
    };
    this.fixtures.push(this._fumeHood);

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
    // 试剂架交互代理：不渲染，但参与准星射线（对准货架即可选瓶 / 手输化学式配制新试剂瓶）
    const shelfProxy = new THREE.Group();
    shelfProxy.name = 'lab-reagent-shelf';
    shelfProxy.userData.labId = 'lab-shelf';
    shelfProxy.position.set(shelfX - 0.02, 1.72, shelfZc);
    const shelfHit = new THREE.Mesh(
      new THREE.BoxGeometry(0.44, 1.05, shelfLen),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    shelfHit.userData.noHighlight = true;
    shelfProxy.add(shelfHit);
    R.add(shelfProxy);
    this.fixtures.push({
      id: 'lab-shelf', name: 'reagent_shelf', label: '试剂架', fixed: true,
      object: shelfProxy, x: shelfX - 0.02, y: 1.72, z: shelfZc, rotY: 0, contents: [],
    });

    // ---------- 仪器架（北墙左侧，与东墙试剂架相对）：三层金属搁板 + 代表性仪器 ----------
    const irX = -2.0, irZ = -hd + 0.22, irW = 1.7, irD = 0.36;
    for (const y of [1.20, 1.62, 2.04]) R.add(box(irW, 0.035, irD, steelMat, irX, y, irZ));
    for (const x of [irX - irW / 2 + 0.04, irX + irW / 2 - 0.04]) {
      R.add(box(0.045, 0.96, 0.045, steelMat, x, 1.62, irZ));
    }
    const irParts = [];
    for (let level = 0; level < 3; level++) {
      const y0 = [1.2175, 1.6375, 2.0575][level];
      for (let k = 0; k < 5; k++) {
        const x = irX - 0.62 + k * 0.31;
        const col = [0xdff2f8, 0xcfe2e8, 0xbfc8d0, 0x4a3327, 0x9aa4ac][(k + level) % 5];
        if (level === 0) {
          // 烧杯 / 锥形瓶 / 量筒
          irParts.push({ geo: new THREE.CylinderGeometry(0.042, 0.038, 0.115, 12), color: col, matrix: m4(x, y0 + 0.058, irZ) });
        } else if (level === 1) {
          // 试管 / 酒精灯 / 滴管
          irParts.push({ geo: new THREE.CylinderGeometry(0.014, 0.014, 0.125, 10), color: col, matrix: m4(x, y0 + 0.063, irZ) });
          irParts.push({ geo: new THREE.CylinderGeometry(0.018, 0.024, 0.02, 10), color: 0x3b4852, matrix: m4(x, y0 + 0.13, irZ) });
        } else {
          // 烧瓶 / 集气瓶 / 橡胶塞
          irParts.push({ geo: new THREE.SphereGeometry(0.045, 12, 8), color: col, matrix: m4(x, y0 + 0.055, irZ) });
          irParts.push({ geo: new THREE.CylinderGeometry(0.016, 0.016, 0.055, 10), color: col, matrix: m4(x, y0 + 0.12, irZ) });
        }
      }
    }
    const irModels = mergedColored(irParts, 'lab-instrument-rack-models');
    if (irModels) R.add(irModels);
    // 顶部标签牌
    R.add(box(irW * 0.75, 0.11, 0.02, std(0x245f58, { roughness: 0.55 }), irX, 2.24, irZ));
    const irProxy = new THREE.Group();
    irProxy.name = 'lab-instrument-rack';
    irProxy.userData.labId = 'instrument_rack';
    irProxy.position.set(irX, 1.62, irZ);
    const irHit = new THREE.Mesh(
      new THREE.BoxGeometry(irW, 1.05, irD + 0.14),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    irHit.userData.noHighlight = true;
    irProxy.add(irHit);
    R.add(irProxy);
    this.fixtures.push({
      id: 'instrument_rack', name: 'instrument_rack', label: '仪器架', fixed: true,
      object: irProxy, x: irX, y: 1.62, z: irZ, rotY: 0, contents: [],
    });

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
      if (t.fume) {
        if (this._fumeTop) {
          this._fumeTop.userData.labSurfaceY = t.h;
          this._surfaces.push(this._fumeTop);
        }
        continue; // 通风橱自带下柜和台面，不另加桌腿
      }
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
    // shadow.camera 不继承父节点缩放，按实验室倍率同步放大视锥与距离，否则放大后阴影被裁掉
    const S = this.scale;
    sun.shadow.camera.left = -8 * S;
    sun.shadow.camera.right = 8 * S;
    sun.shadow.camera.top = 8 * S;
    sun.shadow.camera.bottom = -8 * S;
    sun.shadow.camera.near = 0.5 * S;
    sun.shadow.camera.far = 20 * S;
    sun.shadow.bias = -0.0008;
    sun.name = 'lab-sun';
    R.add(sun);

    // 两盏天花板点光：补足房间两侧，不投影
    for (const x of [-3, 3]) {
      const p = new THREE.PointLight(0xffffff, 0.35, 14 * S, 2);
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
    const proc = (!proto || PROC_FORCE.has(name)) && PROC_ITEMS[name];
    if (proc) {
      try {
        const sub = proc();
        g.add(sub);
        // 程序化模型把动态部件引用（气囊囊体、阀柄）挂在自己的 userData 上，合并到 item.object
        if (sub.userData) Object.assign(g.userData, sub.userData);
        g.userData.proc = true;
        g.userData.lods = [sub];
        return g;
      } catch (e) {
        console.warn('[LabScene] 程序化仪器几何创建失败，用占位盒代替:', name, e);
      }
    }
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
    // 程序化仪器（镊子/洗瓶）只有一份模型，不参与 LOD 切换（否则会被全部隐藏）
    if (!lods.some((l) => l.userData && l.userData.labLod)) return;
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
      ['gas_jar', 0.62, -0.05], // 集气瓶：用导气管连到产气容器即可收集气体
      // 试管架 + 两支插在架上的试管、洗瓶、镊子（演示取用试剂的常用器具）
      ['test_tube rack', 1.0, 0.32], ['test_tube', 1.0, 0.32], ['test_tube', 1.03, 0.33],
      ['wash_bottle', 0.68, 0.44], ['tweezers', 1.30, 0.30],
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

  /** 玩家出生点（世界坐标）：门内一步（北墙门洞在局部 x=3.2），y 是玩家顶部/眼位高度 */
  getSpawnPoint() {
    // x/z 随实验室一起放大；y = 玩家身高（1.0 体型 1.70 m），脚底正好落地（物理会再对齐）
    return { x: 3.2 * this.scale, y: 1.7, z: 3.4 * this.scale };
  }

  /** 可活动边界（空气墙，世界坐标），房间内缩 0.4m。Game 把它交给 _applyBoundary 即可。 */
  getBounds() {
    const pad = 0.4 * this.scale;
    return {
      minX: -ROOM.w / 2 * this.scale + pad,
      maxX: ROOM.w / 2 * this.scale - pad,
      minZ: -ROOM.d / 2 * this.scale + pad,
      maxZ: ROOM.d / 2 * this.scale - pad,
    };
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
    // opts.y：按指定高度放置（还原组合仪器时子件要悬在原来的相对高度上）；opts.skipAssemble：不自动吸附
    const y = Number.isFinite(Number(opts.y)) ? Number(opts.y) : this.getTopSurfaceY(px, pz);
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
      pose: { pitch: 0, yaw: r, roll: 0 }, // 统一刚体姿态：pitch 绕局部 X 轴（度，0..180，180=倒置），yaw 绕世界 Y 轴，roll 绕自身竖轴（度）
      inverted: false,   // 兼容派生量：pose.pitch >= 165（瓶口向下，用向下排空气法收集比空气轻的气体）
      tiltDeg: 0,        // 兼容派生量：pose.pitch
      _poseBaseY: y,     // 未旋转时的支撑高度（桌面高度或夹点基准）
      _poseBaseX: px,
      _poseBaseZ: pz,
      _restBox: null,    // 未旋转相对 object 原点的局部包围盒（缓存）
      _clampPivot: null, // 仅 role=clamp 子件：{ x, y, z } 铁夹夹点，调朝向时绕它旋转
      air: null,         // 敞口容器内的环境空气（成分/体积/被气体排出的比例）
      valveOpen: true,   // 玻璃活塞阀：open/closed；手柄颜色与朝向同步
      valveFlow: 1,      // 阀门开度 0..1
      bagGas: null,      // 气囊储气 { formula: massG }，容量 2 L
      _flameSample: null,// 铂丝蘸取的试剂化学式（用于焰色反应）
      flameColor: null,  // 当前焰色显色结果
      temperatureK: T_AMBIENT, // 体系温度（K），比热容与六相变共用
      panelHeat: false,  // 实验面板加热开关
      _reactionHeatJ: 0, // 本次反应剩余待注入热量（J）
    };
    object.userData.labId = item.id;
    this.placed.push(item);
    // 敞口容器自放置起就装有环境空气（成分与密度同实验室大气）
    if (CONTAINERS.has(name)) {
      try { this._syncContents(item); } catch (e) { console.warn('[LabScene] 环境空气初始化失败:', e); }
    }
    // 组装吸附：放到三脚架 / 石棉网 / 铁架台附近时吸附上去（在烘碰撞之前，烘的就是吸附后的位置）
    if (!opts.skipAssemble) {
      try { this._tryAssemble(item); } catch (e) { console.warn('[LabScene] 组装吸附失败:', e); }
    }
    this.recomputeGasTopology(); // 按真实端口重建物理气路
    this._bakeItemCollider(item);
    this._initCircuitVisuals(item);   // 电学元件：接线柱红黑小帽 / 灯泡发光体 / 开关刀闸
    if (isCircuitItem(name)) this._refreshCircuit();
    this._syncValveVisual(item);
    this._syncBagVisual(item);
    // 温度计落地即显示当前示数（室温起步；插进热容器后由 _updateThermometers 逐步趋近）
    if (name === 'thermometer') this._syncThermometerVisual(item, item.temperatureK);
    return item;
  }

  removeItem(id) {
    const i = this.placed.findIndex((p) => p.id === id);
    if (i < 0) return false;
    const [item] = this.placed.splice(i, 1);
    // 有别的仪器组装在它上面 → 先拆下来放回桌面（否则悬空/碰撞留在原地）
    this._detachChildren(item);
    // 与它相连的导气管 / 连接关系一起拆掉（否则连接管悬空指着已不存在的仪器）
    this._unlinkItem(item);
    this._removeCollider(item.collider);
    item.collider = null;
    this._disposeFx(item);
    // 这件仪器正在加药（瓶子/滴管动画进行中）→ 取消，别把药倒进空气里
    if (this._pour) this._pour.cancelFor(item);
    // 连着这件仪器的导线一起拆掉（否则导线的另一端悬空、求解器里全是废边）
    let hadWire = false;
    for (const w of this.wires.filter((x) => x.a.id === id || x.b.id === id)) {
      hadWire = this.removeWire(w.id, true) || hadWire;
    }
    this._disposeCircuitVisuals(item);
    if (item.object.userData && item.object.userData.proc) {
      // 程序化仪器（镊子/洗瓶）：几何与材质是现建的，移除时释放
      (this._itemRoot || this.root).remove(item.object);
      this._disposeTree(item.object);
    } else {
      (this._itemRoot || this.root).remove(item.object);
    }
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
    for (let t = 0; t < m.terminals.length; t++) {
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

  /** 单件仪器烘一份 trimesh（只含当前可见的 LOD 变体；排除液体/火焰/气泡等特效子树） */
  _bakeItemCollider(item) {
    if (!this._colliders || !item || !item.object || !this.root) return;
    this.root.updateMatrixWorld(true);
    // 烘焙时临时隐藏特效组与火焰：否则液面网格/火苗会被当玻璃碰撞体烘进去
    // （液面连动、火苗抖动，且会把容器转过去之后的碰撞变成一堆乱七八糟的斜面）
    const fx = item._fx || null;
    const bubble = item._bubbles || null;
    const flame = item.flame || null;
    const fxVis = fx ? fx.visible : null;
    const bubVis = bubble ? bubble.visible : null;
    const flameVis = flame ? flame.visible : null;
    if (fx) fx.visible = false;
    if (bubble) bubble.visible = false;
    if (flame) flame.visible = false;
    let c = null;
    try {
      c = bakeTriMesh(item.object, { force: true });
    } catch (e) {
      console.warn('[LabScene] 仪器 trimesh 烘焙失败:', item.name, e);
    } finally {
      if (fx) fx.visible = fxVis;
      if (bubble) bubble.visible = bubVis;
      if (flame) flame.visible = flameVis;
    }
    if (!c || c.triCount === 0) return;
    // 玻璃仪器/器具不是可站立平台：characterSolver 对 noClimb 碰撞体只做水平推出、
    // 禁止竖直吸附与抬脚翻越 —— 否则容器一倾斜，斜面法线朝上就会把玩家直接顶起来
    c.noClimb = true;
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
  // 仪器占位 / 组装（三脚架 / 铁圈 / 石棉网 / 容器 / 酒精灯 / 铁架台 之间的吸附）
  // =========================================================================
  /** 把 Box3.setFromObject 得到的世界包围盒换回实验室局部坐标（root 有统一缩放） */
  _toLocalBox(box) {
    if (!box || box.isEmpty()) return box;
    if (this.scale !== 1) {
      box.min.divideScalar(this.scale);
      box.max.divideScalar(this.scale);
    }
    return box;
  }

  /** 计算仪器几何包围盒，排除火焰 / 液体 / 气泡等特效子树（否则点灯后灯芯高度会被火焰撑高） */
  _boxWithoutFx(obj) {
    this.root.updateMatrixWorld(true);
    const b = new THREE.Box3();
    const tmp = new THREE.Box3();
    obj.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      let p = o.parent;
      while (p && p !== obj) {
        if (!p.visible || p.name === 'lab-flame' || p.name === 'lab-fx') return;
        p = p.parent;
      }
      if (!o.geometry) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      if (!o.geometry.boundingBox) return;
      tmp.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
      b.union(tmp);
    });
    return b;
  }

  _itemBox(obj) {
    if (!obj || !this.root) return null;
    const b = this._toLocalBox(this._boxWithoutFx(obj));
    return b.isEmpty() ? null : b;
  }

  /** 仪器在桌面上的占位尺寸（按模型包围盒缓存；供智能放置 / 重叠检测 / 相机取景用） */
  _footprint(name) {
    if (Object.prototype.hasOwnProperty.call(this._footprints, name)) return this._footprints[name];
    let fp = { w: 0.12, d: 0.12, h: 0.12, r: 0.07 };
    try {
      const obj = this._instantiate(name);
      obj.updateMatrixWorld(true);
      const box = new THREE.Box3();
      const lods = obj.userData && obj.userData.lods;
      if (Array.isArray(lods) && lods.length) {
        for (const v of lods) if (v && v.visible) box.union(new THREE.Box3().setFromObject(v));
      }
      if (box.isEmpty()) box.setFromObject(obj);
      if (!box.isEmpty()) {
        const sz = box.getSize(new THREE.Vector3());
        fp = { w: Math.max(0.02, sz.x), d: Math.max(0.02, sz.z), h: Math.max(0.01, sz.y), r: Math.max(sz.x, sz.z) * 0.5 };
      }
      // 克隆体与原型共享几何/材质：这里只丢弃引用，绝不 dispose
    } catch (e) {
      console.warn('[LabScene] 计算占位尺寸失败:', name, e && e.message ? e.message : e);
    }
    this._footprints[name] = fp;
    return fp;
  }

  /** 仪器旋转 rotY（度）后在桌面上的半宽 / 半深 */
  _halfExtents(name, rotY) {
    const fp = this._footprint(name);
    const a = (Number(rotY) || 0) * DEG;
    const c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
    return { hw: (fp.w * c + fp.d * s) * 0.5, hd: (fp.w * s + fp.d * c) * 0.5 };
  }

  /** 对外：取一件仪器的世界包围盒（只算当前可见的模型，不含液体/气泡等特效） */
  itemBounds(item) {
    return this._containerBox(item);
  }

  /** 吸附位姿：host 上子件应放的位置（onTop 顶面 / under 同底 / clamp 杆侧夹持槽） */
  _attachPose(host, childName, role, childObj) {
    const hb = this._itemBox(host.object);
    if (!hb) return null;
    const hp = host.object.position;
    const child = childObj || this.placed.find((p) => (typeof childName === 'object' ? childName.name : childName) === p.name);
    if (role === 'rack') {
      // 试管架：孔位沿架子长边（局部 X 轴）分布，world 坐标跟着架子的朝向转
      const yaw = host.object.rotation.y || 0;
      let n = 0;
      for (const c of this.placed) {
        if (c.assembled && c.assembled.hostId === host.id && c.assembled.role === 'rack') n++;
      }
      const slot = RACK_ORDER[Math.min(n, RACK_ORDER.length - 1)];
      const lx = slot * RACK_PITCH;
      return {
        x: hp.x + lx * Math.cos(yaw),
        y: hb.min.y + 0.008,
        z: hp.z - lx * Math.sin(yaw),
        role,
      };
    }
    // 挂点按 host 当前姿态旋转：host 倒置时 onTop 自动变成「扣在它原底部上方」，
    // inside 则跟着插进倾斜/倒置 host 的内部。
    const qh = host.object.quaternion || new THREE.Quaternion();
    const local = new THREE.Vector3();
    const rest = this._restBox(host);
    const name = typeof childName === 'object' ? childName.name : childName;
    const ch = CLAMP_ITEM_HEIGHT[name] || 0.12;
    if (role === 'clamp') {
      const hgt = Math.max(0.05, hb.max.y - hb.min.y);
      let n = 0;
      for (const c of this.placed) {
        if (c.assembled && c.assembled.hostId === host.id && c.assembled.role === 'clamp') n++;
      }
      const frac = CLAMP_SLOTS[Math.min(n, CLAMP_SLOTS.length - 1)];
      // 铁架台杆在底座中心，夹持臂从杆沿局部 +X 伸出 STAND_ARM；
      // 夹点落在被夹仪器高度的 CLAMP_GRIP_FRAC 处，仪器原点在夹点下方，避免试管悬空 / 与杆错位。
      const rodX = (hb.min.x + hb.max.x) * 0.5 - hp.x;
      const rodZ = (hb.min.z + hb.max.z) * 0.5 - hp.z;
      // 铁架台底座上已经放了酒精灯 / 本生灯：夹持的仪器要降到火苗上方（加热位），而不是停在默认的高位 ——
      // 否则试管夹在半米高，导气管够不到桌上的收集容器，气路接不上
      const lamp = this.placed.find((p) => p.assembled && p.assembled.hostId === host.id && p.assembled.role === 'standBase' && (p.name === 'alcohol_burner' || p.name === 'bunsen_burner'));
      let gripY = (hb.min.y - hp.y) + hgt * frac;
      if (lamp) {
        const lb = this._itemBox(lamp.object);
        if (lb) gripY = (lb.max.y - hp.y) + FLAME_HEIGHT + FLAME_GAP + ch * CLAMP_GRIP_FRAC;
      }
      const arm = new THREE.Vector3(rodX + STAND_ARM, gripY, rodZ).applyQuaternion(qh);
      const pivot = { x: hp.x + arm.x, y: hp.y + arm.y, z: hp.z + arm.z };
      const down = new THREE.Vector3(0, -ch * CLAMP_GRIP_FRAC, 0).applyQuaternion(qh);
      return { x: pivot.x + down.x, y: pivot.y + down.y, z: pivot.z + down.z, role, pivot };
    }
    if (role === 'standBase') {
      // 酒精灯 / 本生灯放在铁架台底座上、杆侧 +X，灯芯正对上方夹持仪器
      const off = new THREE.Vector3(STAND_BASE_OFFSET, hb.min.y - hp.y, 0).applyQuaternion(qh);
      return { x: hp.x + off.x, y: hp.y + off.y, z: hp.z + off.z, role };
    }
    if (role === 'above_flame') {
      // 被加热仪器底部悬在火苗顶 + FLAME_GAP（火苗不计入仪器包围盒），X/Z 与灯芯对齐
      const off = new THREE.Vector3(0, (hb.max.y - hp.y) + FLAME_HEIGHT + FLAME_GAP, 0).applyQuaternion(qh);
      return { x: hp.x + off.x, y: hp.y + off.y, z: hp.z + off.z, role };
    }
    if (role === 'stopper') {
      // 橡胶塞塞进容器口（下半部插入口内）：口心取 rest 盒顶面中心再按 host 姿态旋转（倾斜/倒置时也贴在口上）
      const off = rest
        ? new THREE.Vector3((rest.min.x + rest.max.x) * 0.5, rest.max.y - 0.008, (rest.min.z + rest.max.z) * 0.5).applyQuaternion(qh)
        : new THREE.Vector3(0, (hb.max.y - hp.y) - 0.008, 0).applyQuaternion(qh);
      return { x: hp.x + off.x, y: hp.y + off.y, z: hp.z + off.z, role };
    }
    if (role === 'through_stopper') {
      // 导气管长端捅进带孔胶塞的孔，并伸入容器内部。
      // 导管模型是 L 形弯管：挂接时绕 Z 转 +90°（见 _attachTo 的 _mountRoll），
      // 长端变成竖直朝下、杆轴在局部 x=-0.005、末端在局部 y=-0.070；短端（出气臂）水平留在塞顶上方。
      // 挂点 = 塞孔中心 + 局部 (0.005, 0.020)：杆轴对准孔心，管口伸到塞顶下方 5cm（容器内）。
      if (name === 'delivery_tube') {
        const off = new THREE.Vector3(0.005, 0.020, 0).applyQuaternion(qh);
        return { x: hp.x + off.x, y: hp.y + off.y, z: hp.z + off.z, role };
      }
      const off = new THREE.Vector3(0, (hb.max.y - hp.y) - 0.004, 0).applyQuaternion(qh);
      return { x: hp.x + off.x, y: hp.y + off.y, z: hp.z + off.z, role };
    }
    if (role === 'hose' || role === 'hose_end') {
      // 橡胶管套住导气管自由端（或第二根导气管插进橡胶管另一端）
      const hostPorts = this.portsOf(host);
      const p = hostPorts.find((x) => x.type === (role === 'hose' ? 'tubeOut' : 'hoseB')) || hostPorts[0];
      const hostBox = this._itemBox(host.object);
      const chb = hostBox ? hostBox : null;
      const tip = p ? p.pos : new THREE.Vector3((chb.min.x + chb.max.x) * 0.5, chb.max.y, (chb.min.z + chb.max.z) * 0.5);
      if (role === 'hose_end' && name === 'delivery_tube') {
        // 第二根导气管接软管末端：也竖直立起（长端朝下），出气臂端头正好套住软管口（局部偏移 = 反向短端）
        const off = new THREE.Vector3(0.068, -0.025, 0).applyQuaternion(qh);
        return { x: tip.x + off.x, y: tip.y + off.y, z: tip.z + off.z, role };
      }
      const ud = (child && child.object && child.object.userData) || {};
      const anchor = role === 'hose' ? ud.hosePortA : null;
      if (anchor && child) {
        const hsA = Number(child.hoseScale) > 0 ? Number(child.hoseScale) : 1;
        const anchorLab = new THREE.Vector3(anchor.x * hsA, anchor.y, anchor.z).applyQuaternion(child.object.quaternion).add(child.object.position);
        const delta = tip.clone().sub(anchorLab);
        return { x: child.object.position.x + delta.x, y: child.object.position.y + delta.y, z: child.object.position.z + delta.z, role };
      }
      return { x: tip.x, y: tip.y, z: tip.z, role };
    }
    if (role === 'inHolder') {
      // 试管夹夹住试管上端（距管口约 1/4 处）：试管悬在夹口下方、管底朝下略倾斜 —— 手持在火焰上加热的姿势。
      // 模型原点在试管底端，所以试管原点 = 夹口（夹子顶面中心）向下 3/4 管长
      const cb = (child && this._restBox(child)) || (child && this._itemBox(child.object));
      const tubeH = cb ? (cb.max.y - cb.min.y) : 0.15;
      const off = new THREE.Vector3(0, (hb.max.y - hp.y) - tubeH * 0.75, 0).applyQuaternion(qh);
      return { x: hp.x + off.x, y: hp.y + off.y, z: hp.z + off.z, role };
    }
    if (role === 'inTrough') {
      // 倒置集气瓶扣在水槽里：瓶口朝下，离槽底留 1.2 cm 让导气管伸进瓶口，瓶身没入水中
      const cb = child && this._itemBox(child.object);
      const hChild = cb ? (cb.max.y - cb.min.y) : 0.12;
      const off = new THREE.Vector3(0, (hb.min.y - hp.y) + 0.012 + hChild, 0).applyQuaternion(qh);
      return { x: hp.x + off.x, y: hp.y + off.y, z: hp.z + off.z, role };
    }
    // 插进容器：一般器具（滴管尖、试管底）插到 35% 高度；温度计玻璃泡要浸到液面下，落到 10% 高度贴底
    if (role === 'inside') {
      const frac = name === 'thermometer' ? 0.10 : 0.35;
      local.set(0, rest ? (rest.min.y + (rest.max.y - rest.min.y) * frac)
        : ((hb.min.y - hp.y) + (hb.max.y - hb.min.y) * frac), 0).applyQuaternion(qh);
      // 玻璃棒：斜插在容器里，下端抵瓶底、偏离中心（像真的搭在烧杯里），上端靠在瓶口边
      if (name === 'glass_rod') {
        const w = rest ? (rest.max.x - rest.min.x) : 0.03;
        local.set(-w * 0.18, rest ? 0.004 : ((hb.min.y - hp.y) + 0.004), w * 0.1).applyQuaternion(qh).add(hp);
        return { x: local.x, y: local.y, z: local.z, role };
      }
      // 两根碳棒电极插在同一容器时左右分开（各偏 2.2 cm），不重叠
      if (name === 'electrode_carbon') {
        let n = 0;
        for (const c of this.placed) {
          if (c !== child && c.assembled && c.assembled.hostId === host.id && c.assembled.role === 'inside' && c.name === name) n++;
        }
        const off = new THREE.Vector3(n % 2 === 0 ? -0.022 : 0.022, 0, 0).applyQuaternion(qh);
        local.add(off);
      }
    }
    else if (role === 'onTop') {
      local.set(0, rest ? rest.max.y : (hb.max.y - hp.y), 0).applyQuaternion(qh);
      if (name === 'match') {
        // 倒置火柴：火柴头在瓶口上方 gap 处，木梗朝上（挂点 = 木梗底端 = 口部 + gap + 梗长）
        const gap = child && Number.isFinite(child.matchGap) ? child.matchGap : MATCH_TOP_GAP;
        return { x: hp.x + local.x, y: hp.y + local.y + gap + MATCH_TIP_Y, z: hp.z + local.z, role };
      }
    }
    else local.set(0, rest ? rest.min.y : (hb.min.y - hp.y), 0).applyQuaternion(qh); // under
    return { x: hp.x + local.x, y: hp.y + local.y, z: hp.z + local.z, role };
  }

  /** 把 child 吸附到 host 上，host 上原有的子件一起跟着平移（保留 child 自身姿态） */
  _attachTo(host, child, role) {
    // 装配姿态修正（只对特定器件）：
    // 1) 导气管捅进带孔胶塞：模型是 L 形弯管，绕 Z 转 +90° 后长端才竖直朝下捅进瓶里，短端水平朝外当出气臂。
    // 2) 橡胶软管套住导气管出气端：软管轴要顺着出气臂方向（不能横着杵回去），先定朝向再算锚点。
    child._mountRoll = 0;
    child._keepBase = false;
    if (role === 'through_stopper' && child.name === 'delivery_tube') {
      child._mountRoll = Math.PI / 2;
      child._keepBase = true;
      // L 形导气管的短臂（出气口）默认朝 -x；若桌上有待接的软管 / 第二根导气管 / 集气瓶 / 水槽，
      // 让短臂自动朝向最近的那个 —— 否则玩家没法旋转管子，气路永远接不到收集容器上
      if (!child.pose) child.pose = { pitch: 0, yaw: 0 };
      let best = null, bestD = Infinity;
      for (const p of this.placed) {
        if (p === child || p === host || p.assembled) continue;
        if (!TUBE_AIM_TARGETS.has(p.name)) continue;
        const d = Math.hypot(p.object.position.x - host.object.position.x, p.object.position.z - host.object.position.z);
        if (d < 0.02 || d >= bestD) continue;
        best = p; bestD = d;
      }
      if (best) {
        const yaw = Math.atan2(best.z - host.z, -(best.x - host.x)) / DEG;
        child.pose.yaw = ((yaw % 360) + 360) % 360;
      } else child.pose.yaw = 0;
    } else if (role === 'onTop' && child.name === 'match') {
      // 火柴置于容器口：倒置（pitch 180°，火柴头朝下对准瓶口），位置由挂点决定，不做桌面支撑补偿
      child._keepBase = true;
      if (!child.pose) child.pose = { pitch: 0, yaw: 0 };
      child.pose.pitch = 180;
      if (!Number.isFinite(child.pose.yaw)) child.pose.yaw = 0;
      if (!Number.isFinite(child.matchGap)) child.matchGap = MATCH_TOP_GAP;
    } else if (role === 'hose' && child.name === 'rubber_hose') {
      const out = this.portsOf(host).find((p) => p.type === 'tubeOut')
        || this.portsOf(host).find((p) => p.type === 'deviceIn') || null;
      // 软管局部 +X 轴经 yaw 旋转后为 (cos yaw, 0, -sin yaw)：令它对齐出气口朝外的水平方向
      const d = out && out.dir ? out.dir.clone() : new THREE.Vector3(1, 0, 0);
      if (Math.abs(d.y) > 0.9) d.set(1, 0, 0); // 竖直方向的端口：软管水平摆开
      d.y = 0;
      if (d.lengthSq() < 1e-6) d.set(1, 0, 0);
      d.normalize();
      const yaw = Math.atan2(-d.z, d.x);
      if (!child.pose) child.pose = { pitch: 0, yaw: 0 };
      child.pose.pitch = 0;
      child.pose.yaw = ((yaw / DEG) % 360 + 360) % 360;
      child.object.quaternion.setFromEuler(new THREE.Euler(0, yaw, 0));
      child.object.updateMatrixWorld(true);
      child._keepBase = true;
    } else if (role === 'hose_end' && child.name === 'delivery_tube') {
      // 第二根导气管也竖直（长端朝下、短端出气臂套住软管口）：绕 Z +90° 且朝向跟软管一致
      child._mountRoll = Math.PI / 2;
      child._keepBase = true; // 位置由软管端口决定，不做桌面支撑补偿
      if (!child.pose) child.pose = { pitch: 0, yaw: 0 };
      child.pose.pitch = 0;
      child.pose.yaw = ((Number(host.pose && host.pose.yaw) || 0) % 360 + 360) % 360;
    } else if (role === 'inside' && child.name === 'glass_rod') {
      // 玻璃棒模型横放（沿局部 X）：绕 Z 抬 70° 斜立在容器里
      child._mountRoll = 70 * DEG;
      child._keepBase = true;
      if (!child.pose) child.pose = { pitch: 0, yaw: 0 };
      child.pose.pitch = 0;
    } else if (role === 'inHolder' && child.name === 'test_tube') {
      // 被试管夹夹住：试管倾斜约 15°（管口略高），位置由夹口决定，不做桌面支撑补偿
      child._mountRoll = 0;
      child._keepBase = true;
      if (!child.pose) child.pose = { pitch: 0, yaw: 0 };
      child.pose.pitch = 15;
      child.pose.roll = 0;
    }
    const pose = this._attachPose(host, child.name, role, child);
    if (!pose) { child._mountRoll = 0; child._keepBase = false; return false; }
    const ox = child.object.position.x, oy = child.object.position.y, oz = child.object.position.z;
    child.x = pose.x; child.y = pose.y; child.z = pose.z;
    child.object.position.set(pose.x, pose.y, pose.z);
    child._poseBaseX = pose.x; child._poseBaseY = pose.y; child._poseBaseZ = pose.z;
    child._clampPivot = role === 'clamp' && pose.pivot ? { ...pose.pivot } : null;
    child.object.updateMatrixWorld(true);
    if (role === 'inTrough') {
      // 用真实包围盒校正：瓶口（倒置后是包围盒底面）离槽底 1.2 cm
      const tb = this._itemBox(host.object), cb = this._itemBox(child.object);
      if (tb && cb) {
        child.y += (tb.min.y + 0.012) - cb.min.y;
        child.object.position.y = child.y;
        child._poseBaseY = child.y;
        child.object.updateMatrixWorld(true);
      }
      this._sinkJarIntoWater(host, child);
    }
    if (role === 'inTrough') {
      // 排水法：水槽（连同扣着的瓶子）挪到最近导气管出气口正下方，管口伸进瓶口 —— 气路靠端口重合建立
      let tip = null, best = 0.5;
      for (const p of this.placed) {
        if (p === child || p.name !== 'delivery_tube') continue;
        const t = this.portsOf(p).find((q) => q.type === 'tubeOut');
        if (!t) continue;
        const d = Math.hypot(t.pos.x - child.x, t.pos.z - child.z);
        if (d >= best) continue;
        tip = t; best = d;
      }
      if (tip) {
        const mp = this.portsOf(child).find((q) => q.type === 'mouth');
        if (mp) {
          const ox = tip.pos.x - mp.pos.x, oz = tip.pos.z - mp.pos.z;
          host.x += ox; host.z += oz;
          host.object.position.x += ox; host.object.position.z += oz;
          host.object.updateMatrixWorld(true);
          this._shiftChildren(host, ox, 0, oz);
          this.rebakeItem(host); this.rebakeItem(child);
        }
      }
    }
    child.assembled = { hostId: host.id, role };
    if (child._mountRoll || child._keepBase || (child.pose && (child.pose.pitch || child.pose.yaw || child.pose.roll))) this._applyPose(child);
    const dx = child.object.position.x - ox;
    const dy = child.object.position.y - oy;
    const dz = child.object.position.z - oz;
    if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) > 1e-6) this._shiftChildren(child, dx, dy, dz);
    if (role === 'inTrough') {
      // 此时 assembled 已登记：按「水下」重建气腔后把瓶内气体清空（瓶里原本全是水）
      const jc = this._syncCompartmentGeometry(child);
      if (jc) for (const c of jc.cells) c.n = {};
    }
    // 第二根导气管插到软管末端后，长端要伸进收集容器：把附近最近的空容器挪到管口正下方
    // （玩家先摆好集气瓶再接管子时，瓶子不会自己“走”到管口下面，气路就接不上）
    if (role === 'hose_end' && child.name === 'delivery_tube') {
      const tip = this.portsOf(child).find((p) => p.type === 'tubeIn');
      let jar = null, best = 0.35;
      if (tip) {
        for (const p of this.placed) {
          if (p === child || p === host || p.assembled || !CONTAINERS.has(p.name)) continue;
          const d = Math.hypot(p.x - tip.pos.x, p.z - tip.pos.z);
          if (d < 0.012 || d >= best) continue;
          jar = p; best = d;
        }
      }
      if (jar) {
        const mp = this.portsOf(jar).find((p) => p.type === 'mouth');
        const ox = mp ? tip.pos.x - mp.pos.x : 0, oz = mp ? tip.pos.z - mp.pos.z : 0;
        jar.x += ox; jar.z += oz;
        jar.object.position.x += ox; jar.object.position.z += oz;
        jar.object.updateMatrixWorld(true);
        this._shiftChildren(jar, ox, 0, oz);
        this.rebakeItem(jar);
        if (this.onToast) this.onToast('「' + (LAB_ITEMS.find((i) => i.name === jar.name) || {}).label + '」已对准导气管口');
      }
    }
    if (role === 'hose_end' && child.name === 'delivery_tube') {
      // 排水法：玩家先把瓶子扣进水槽、后接管子时，把水槽（连同瓶子）挪到管口下方
      const tip = this.portsOf(child).find((p) => p.type === 'tubeIn');
      if (tip) {
        let best = null, bestD = 0.6;
        for (const p of this.placed) {
          if (!(p.assembled && p.assembled.role === 'inTrough')) continue;
          const d = Math.hypot(p.x - tip.pos.x, p.z - tip.pos.z);
          if (d < 0.012 || d >= bestD) continue;
          best = p; bestD = d;
        }
        if (best) {
          const trough = this.placed.find((q) => q.id === best.assembled.hostId);
          const mp = this.portsOf(best).find((q) => q.type === 'mouth');
          if (trough && mp) {
            const sx = tip.pos.x - mp.pos.x, sz = tip.pos.z - mp.pos.z;
            trough.x += sx; trough.z += sz;
            trough.object.position.x += sx; trough.object.position.z += sz;
            trough.object.updateMatrixWorld(true);
            this._shiftChildren(trough, sx, 0, sz);
            this.rebakeItem(trough); this.rebakeItem(best);
            if (this.onToast) this.onToast('水槽已移到导气管口下方');
          }
        }
      }
    }
    if (role === 'standBase') {
      // 灯放到铁架台底座上后，已经夹着的仪器要降到火苗上方（加热位）
      for (const p of this.placed.slice()) {
        if (p.assembled && p.assembled.hostId === host.id && p.assembled.role === 'clamp') this._attachTo(host, p, 'clamp');
      }
    }
    return true;
  }

  /**
   * 倒置集气瓶扣进水槽：瓶内原本全是水（气腔清空），记下瓶内水体积，后续进气按体积把水排回水槽。
   * 水槽没水时视为玩家已把水槽装满水（放水槽默认盛水，这里补记 1500 g）。
   */
  _sinkJarIntoWater(trough, jar) {
    const cs = Array.isArray(trough.contents) ? trough.contents : [];
    const water = cs.find((c) => c && c.formula === 'H2O');
    if (!water) this._addTroughWater(trough, 1500);
    const comp = this._syncCompartmentGeometry(jar);
    jar._troughWaterL = comp ? comp.volumeL : 0.25;
    if (this.onToast) this.onToast('集气瓶已倒扣进水槽，瓶内充满水');
  }

  /** 排水法每帧：瓶内气体体积 = 排出的水体积，水从瓶里回到水槽；气体超过一瓶后从瓶口冒走 */
  _updateDisplacement() {
    const net = this.gasNetwork;
    for (const jar of this.placed) {
      if (!jar.assembled || jar.assembled.role !== 'inTrough') continue;
      const trough = this.placed.find((p) => p.id === jar.assembled.hostId);
      const comp = net.get(jar.id);
      if (!trough || !comp) continue;
      const T = comp.cells[0] ? comp.cells[0].T : T_AMBIENT;
      const perL = airMolesForVolumeL(1, T);
      let n = 0;
      for (const c of comp.cells) n += c.totalMol();
      const cap = perL * comp.volumeL;
      if (n > cap && n > 0) {
        const k = cap / n;
        for (const c of comp.cells) for (const g in c.n) c.n[g] *= k;
        n = cap;
      }
      const waterL = Math.max(0, comp.volumeL - n / perL);
      const movedL = (jar._troughWaterL || 0) - waterL;
      if (movedL > 1e-6) {
        jar._troughWaterL = waterL;
        const water = (trough.contents || []).find((c) => c.formula === 'H2O');
        if (water) water.mass = (Number(water.mass) || 0) + movedL * 1000;
        else this._addTroughWater(trough, movedL * 1000);
      }
    }
  }

  _addTroughWater(trough, grams) {
    this.contentsAdd(trough, { id: 'h2o', formula: 'H2O', name: '水', kind: 'liquid', molarMass: 18, color: '#9fc7e8', density: 1 }, grams);
  }

  /** 把 host 的子孙件整体平移（递归：烧杯在石棉网上、石棉网在三脚架上，三脚架一挪全都跟着走） */
  _shiftChildren(host, dx, dy, dz, visited) {
    const seen = visited || new Set([host.id]);
    for (const c of this.placed) {
      if (!c.assembled || c.assembled.hostId !== host.id || seen.has(c.id)) continue;
      seen.add(c.id);
      c.x += dx; c.z += dz;
      c.object.position.x += dx;
      c.object.position.y += dy;
      c.object.position.z += dz;
      c.y = c.object.position.y;
      c.object.updateMatrixWorld(true);
      this._shiftChildren(c, dx, dy, dz, seen);
      this.rebakeItem(c);
    }
  }

  /** 放到兼容仪器附近就吸附上去（按 ASSEMBLY 的 host 优先级找；自己是 host 时把附近子件吸过来） */
  _tryAssemble(item) {
    const rules = ASSEMBLY[item.name];
    if (rules) {
      // 按「离哪个 host 更近」择优，而不是死板按规则顺序：
      // 酒精灯已放在铁架台底座上时，试管拖向灯芯 → above_flame，拖向杆侧 → clamp。
      const cands = [];
      rules.forEach((rule, ri) => {
        for (const hname of rule.hosts) {
          for (const p of this.placed) {
            if (p === item || p.name !== hname) continue;
            const d = this._distBetween(p, item);
            if (d > ASSEMBLE_RANGE) continue;
            cands.push({ host: p, role: rule.role, d, ri });
          }
        }
      });
      cands.sort((a, b) => (a.d - b.d) || (a.ri - b.ri));
      for (const c of cands) {
        if (this._attachTo(c.host, item, c.role)) { this.rebakeItem(c.host); return; }
      }
    }
    const kids = HOST_CHILDREN[item.name];
    if (kids) {
      for (const { child: cname, role } of kids) {
        for (const p of this.placed.slice()) {
          if (p === item || p.name !== cname || p.assembled) continue;
          const d = this._distBetween(p, item);
          if (d > ASSEMBLE_RANGE) continue;
          if (this._attachTo(item, p, role)) this.rebakeItem(p);
        }
      }
    }
  }

  /** host 被移除时把挂在它上面的子件拆回桌面（连同子件的子件一起落到桌面） */
  _detachChildren(host) {
    for (const p of this.placed.slice()) {
      if (!p.assembled || p.assembled.hostId !== host.id) continue;
      const oldX = p.object.position.x, oldY = p.object.position.y, oldZ = p.object.position.z;
      // 装配姿态修正（插塞的导气管要竖直、套管的软管要顺向）只在装配态成立，拆下就恢复原姿态
      const wasMounted = !!p._mountRoll || !!p._keepBase;
      p._mountRoll = 0;
      p._keepBase = false;
      p.assembled = null;
      if (p.name === 'match') {
        // 火柴脱离容器：恢复直立、复位高度档位
        p.matchGap = undefined;
        p.pose = { pitch: 0, yaw: 0 };
        p.inverted = false;
      }
      const newY = this.getTopSurfaceY(p.x, p.z);
      p.y = newY;
      if (wasMounted) {
        p._poseBaseX = p.x; p._poseBaseY = newY; p._poseBaseZ = p.z;
        this._applyPose(p, { keepContents: true });
      } else {
        p.object.position.y = newY;
        p.object.updateMatrixWorld(true);
        this.rebakeItem(p);
      }
      const dx = p.object.position.x - oldX, dy = p.object.position.y - oldY, dz = p.object.position.z - oldZ;
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) > 1e-6) this._shiftChildren(p, dx, dy, dz);
    }
  }

  // =========================================================================
  // 智能放置：吸附 host / 夹在桌面内 / 重叠自动找最近空位
  // =========================================================================
  /**
   * 计算一件仪器在当前光标位置的最终落点（不修改场景）。
   * @returns {{ x, y, z, rotY, valid, host?, role?, snapped?, moved?, reason? } | null}
   */
  resolvePlacement(name, x, z, rotY = 0, opts = {}) {
    if (!LAB_ITEMS.some((i) => i.name === name)) return null;
    const r = Number.isFinite(Number(rotY)) ? Number(rotY) : 0;
    const excludeId = opts.excludeId;
    const ox = Number(x) || 0, oz = Number(z) || 0;

    // 1) 兼容 host 吸附：按离光标最近的可吸附 host 择优（与 _tryAssemble 一致）
    const rules = ASSEMBLY[name] || [];
    const cands = [];
    rules.forEach((rule, ri) => {
      for (const hname of rule.hosts) {
        for (const p of this.placed) {
          if (p.id === excludeId || p.name !== hname) continue;
          const d = Math.hypot(p.x - ox, p.z - oz);
          if (d <= ASSEMBLE_SNAP_RANGE) cands.push({ host: p, role: rule.role, d, ri });
        }
      }
    });
    cands.sort((a, b) => (a.d - b.d) || (a.ri - b.ri));
    for (const c of cands) {
      const pose = this._attachPose(c.host, name, c.role);
      if (!pose) continue;
      return { x: pose.x, y: pose.y, z: pose.z, rotY: r, valid: true, host: c.host, role: c.role, snapped: true, moved: false };
    }

    // 2) 桌面：夹在桌面边界内 + 不与其它仪器重叠
    const half = this._halfExtents(name, r);
    const margin = 0.02;
    const clampToTable = (px, pz) => {
      let t = this._tableAt(px, pz);
      if (!t) {
        let bestT = null, bestD = Infinity;
        for (const tb of TABLES) {
          const ddx = Math.max(Math.abs(px - tb.x) - tb.w / 2, 0);
          const ddz = Math.max(Math.abs(pz - tb.z) - tb.d / 2, 0);
          const d = Math.hypot(ddx, ddz);
          if (d < bestD) { bestD = d; bestT = tb; }
        }
        if (!bestT || bestD > 0.9) return null;
        t = { y: bestT.h, table: bestT };
      }
      const tb = t.table;
      const hw = Math.max(0, tb.w / 2 - half.hw - margin);
      const hd = Math.max(0, tb.d / 2 - half.hd - margin);
      const cx = Math.max(tb.x - hw, Math.min(tb.x + hw, px));
      const cz = Math.max(tb.z - hd, Math.min(tb.z + hd, pz));
      return { x: cx, y: t.y, z: cz };
    };
    const overlapAt = (px, pz) => {
      for (const p of this.placed) {
        if (p.id === excludeId) continue;
        const h = this._halfExtents(p.name, p.rotY);
        const oxx = (half.hw + h.hw) * 0.86 - Math.abs(px - p.x);
        const ozz = (half.hd + h.hd) * 0.86 - Math.abs(pz - p.z);
        if (oxx > 0 && ozz > 0) return p;
      }
      return null;
    };
    const first = clampToTable(ox, oz);
    if (!first) return { x: ox, y: this.getTopSurfaceY(ox, oz), z: oz, rotY: r, valid: false, reason: '不在桌面上', moved: false };
    if (!overlapAt(first.x, first.z)) {
      return { x: first.x, y: first.y, z: first.z, rotY: r, valid: true, moved: Math.abs(first.x - ox) + Math.abs(first.z - oz) > 1e-4 };
    }
    // 重叠：在最近的一圈里找空位（螺旋向外找，优先离光标近的）
    let bestSpot = null, bestCost = Infinity;
    for (let rad = 0.05; rad <= 0.45 + 1e-6; rad += 0.05) {
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const c = clampToTable(ox + Math.cos(a) * rad, oz + Math.sin(a) * rad);
        if (!c) continue;
        if (overlapAt(c.x, c.z)) continue;
        const cost = Math.hypot(c.x - ox, c.z - oz);
        if (cost < bestCost) { bestCost = cost; bestSpot = c; }
      }
      if (bestSpot) break;
    }
    if (bestSpot) return { x: bestSpot.x, y: bestSpot.y, z: bestSpot.z, rotY: r, valid: true, moved: true };
    return { x: first.x, y: first.y, z: first.z, rotY: r, valid: false, reason: '这里太挤了', moved: false };
  }

  // =========================================================================
  // 仪器互联（参考 NB 实验室）：导气管把发生装置与接收容器连起来，气体产物沿连接转移
  // =========================================================================
  /** 可连接距离（米，仅作提示） */
  linkRange() { return LINK_RANGE; }

  /** 两台仪器之间是否已有物理气路连接 */
  linkBetween(a, b) {
    if (!a || !b) return null;
    return this.links.find((l) => (l.aId === a.id && l.bId === b.id) || (l.aId === b.id && l.bId === a.id)) || null;
  }

  /** 与某件仪器相连的物理气路边 */
  linksOf(item) {
    return item ? this.links.filter((l) => l.aId === item.id || l.bId === item.id) : [];
  }

  /** 面板不再创建悬空连接：改用实物装配（胶塞孔 / 导气管 / 橡胶管） */
  linkCandidates() { return []; }
  canLink() { return { ok: false, reason: '请手持导气管捅进带孔胶塞，再用橡胶管连接两根导气管' }; }
  linkItems() { return { ok: false, reason: '请实物装配气路，不支持面板凭空连线' }; }

  /**
   * 器件的物理端口（lab 局部坐标，随姿态实时计算）。
   * 返回 [{ id, pos:Vector3, dir:Vector3, type }]，用于几何对准与气路拓扑重建。
   */
  portsOf(item) {
    if (!item || !item.object) return [];
    const box = this._itemBox(item.object);
    if (!box) return [];
    const cx = (box.min.x + box.max.x) * 0.5, cz = (box.min.z + box.max.z) * 0.5;
    const q = item.object.quaternion || new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q).normalize();
    const down = up.clone().negate();
    const pitch = item.pose ? item.pose.pitch : 0;
    const mouthY = pitch >= 165 ? box.min.y : box.max.y;
    const mouthDirVec = pitch >= 165 ? down : up;
    const base = item.object.position;
    if (CONTAINERS.has(item.name)) {
      return [{ id: 'mouth', type: 'mouth', pos: new THREE.Vector3(cx, mouthY, cz), dir: mouthDirVec }];
    }
    const flip = pitch >= 90;
    if (item.name === 'rubber_stopper' || item.name === 'rubber_stopper_hole') {
      return [
        { id: 'lower', type: 'stopperLower', pos: new THREE.Vector3(base.x, flip ? box.max.y : box.min.y, base.z), dir: flip ? up : down },
        { id: 'hole', type: 'stopperHole', pos: new THREE.Vector3(base.x, flip ? box.min.y : box.max.y, base.z), dir: flip ? down : up },
      ];
    }
    if (item.name === 'delivery_tube') {
      // 导气管是 L 形弯管（模型局部：长端自由端 (-0.068, 0.005)，短端出气口 (0.025, 0.068)）。
      // 端口必须取真实管口，不能用包围盒上下沿 —— 竖起来插进胶塞后包围盒顶/底是弯头与另端，取错会把气路建歪。
      const toLab = (x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(q).add(base);
      // 拉长（NB 实验室式）：长端沿局部 -X 向外延长 item.tubeLen 米（0 ~ TUBE_STRETCH_MAX），管口随之移动
      const ext = Math.max(0, Math.min(TUBE_STRETCH_MAX, Number(item.tubeLen) || 0));
      return [
        { id: 'in', type: 'tubeIn', pos: toLab(-0.068 - ext, 0.005, 0), dir: new THREE.Vector3(0, -1, 0).applyQuaternion(q).normalize() },
        { id: 'out', type: 'tubeOut', pos: toLab(0.025, 0.068, 0), dir: new THREE.Vector3(0, 1, 0).applyQuaternion(q).normalize() },
      ];
    }
    if (item.name === 'rubber_hose') {
      const ud = item.object.userData || {};
      // userData 端口是仪器局部坐标；root 有统一缩放，直接用 quaternion + object.position 换算到 lab 局部，
      // 不能乘 matrixWorld（含 root 缩放，会把端口甩到另一个高度）
      // 软管可拉伸（item.hoseScale = 沿局部 X 的长度倍率，1 = 模型原长 19.6 cm）：端口随长度外移
      const hs = Number(item.hoseScale) > 0 ? Number(item.hoseScale) : 1;
      const toLab = (v) => (v ? new THREE.Vector3(v.x * hs, v.y, v.z).applyQuaternion(q).add(base) : new THREE.Vector3(cx, box.max.y, cz));
      return [
        { id: 'a', type: 'hoseA', pos: toLab(ud.hosePortA), dir: new THREE.Vector3(-1, 0, 0).applyQuaternion(q) },
        { id: 'b', type: 'hoseB', pos: toLab(ud.hosePortB), dir: new THREE.Vector3(1, 0, 0).applyQuaternion(q) },
      ];
    }
    if (item.name === 'gas_valve' || item.name === 'gas_bag') {
      return [
        { id: 'in', type: 'deviceIn', pos: new THREE.Vector3(base.x, box.max.y, base.z), dir: up },
        { id: 'out', type: 'deviceOut', pos: new THREE.Vector3(cx, box.min.y, cz), dir: down },
      ];
    }
    if (item.name === 'condenser') {
      // 直形冷凝管：沿局部 X 横放，蒸气从一端进（vaporIn，接导气管 / 烧瓶支管），冷凝液从另一端（dripOut）滴出。
      // 夹在铁架台上时模型倾斜，端口取包围盒两端中点；drip 在出气端正下方 1.5 cm 处
      const half = Math.max(0.02, (box.max.x - box.min.x) * 0.5 - 0.012);
      const midY = (box.min.y + box.max.y) * 0.5;
      return [
        { id: 'in', type: 'vaporIn', pos: new THREE.Vector3(box.min.x + 0.012, midY, cz), dir: new THREE.Vector3(-1, 0, 0).applyQuaternion(q) },
        { id: 'out', type: 'dripOut', pos: new THREE.Vector3(box.max.x - 0.012, midY, cz), dir: new THREE.Vector3(1, 0, 0).applyQuaternion(q) },
      ];
    }
    return [];
  }

  /** 与气路相关的端口可视化锚点（LabInteract 高亮可插部位） */
  interactivePortsOf(item) {
    return this.portsOf(item).filter((p) => p.type !== 'stopperLower' && p.type !== 'deviceOut');
  }

  /**
   * 同步一件器件的物理气腔几何（保留已有气体摩尔数，不因姿态/拓扑重建而丢气）。
   */
  _syncCompartmentGeometry(item) {
    if (!GAS_COMPONENT_TYPES.has(item.name) || !item.object) return null;
    const box = this._itemBox(item.object);
    if (!box) return null;
    const size = box.getSize(new THREE.Vector3());
    let volumeL, heightM, layers, mouthAreaM2 = 0;
    if (CONTAINERS.has(item.name)) {
      const r = Math.max(0.004, Math.min(size.x, size.z) * 0.5);
      // 异形容器：按侧壁轮廓积分估容积、按瓶颈/瓶口半径估开放口面积（烧杯广口、烧瓶细颈、试管小口）
      const prof = this._shapeProfile(item);
      const profVol = this._profileVolumeL(prof);
      volumeL = profVol > 0.004
        ? Math.max(0.02, Math.min(0.6, profVol))
        : this._containerVolumeL(r * 0.62, Math.max(0.004, size.y));
      if (prof) {
        const hProf = prof.yMax - prof.yMin;
        const rMouth = Math.max(0.004, this._profileRadius(prof, prof.yMax - Math.max(0.003, hProf * 0.04), 0.9) || 0.01);
        mouthAreaM2 = Math.max(0.00008, Math.PI * rMouth * rMouth);
      }
      heightM = Math.max(0.004, size.y);
      layers = 6;
    } else if (item.name === 'gas_bag') {
      volumeL = 2.0; heightM = 0.14; layers = 2;
    } else if (item.name === 'rubber_hose') {
      // 导管 / 软管 / 胶塞是 2~3 cm 的管路，不分层：分成多层后气路边只接其中一层（不到 2 mL），
      // 每个子步只能搬运这一小层的气体，管路成了瓶颈 —— 发生装置憋到十几倍大气压，气体却到不了收集容器
      volumeL = 0.006; heightM = 0.03; layers = 1;
    } else if (item.name === 'gas_valve') {
      volumeL = 0.003; heightM = 0.03; layers = 1;
    } else if (item.name === 'condenser') {
      // 直形冷凝管：细长管腔 ≈ 8 mL；出液端通大气（接收瓶是敞口的），所以不密封 ——
      // 否则蒸气 / 膨胀空气进了冷凝管无处可去，前面的烧瓶会被憋到顶飞胶塞
      volumeL = 0.008; heightM = Math.max(0.02, size.y); layers = 1; mouthAreaM2 = 2e-4;
    } else {
      volumeL = 0.008; heightM = Math.max(0.02, size.y); layers = 1;
    }
    const pitch = item.pose ? item.pose.pitch : 0;
    const mouthDir = item.name === 'condenser' ? 'side' : (pitch >= 165 ? 'down' : pitch >= 75 ? 'side' : 'up');
    // 导管 / 软管 / 胶塞 / 阀门是封闭管壁，开口端由拓扑边（或目标容器）表达；
    // 只有容器（瓶口）才跟外界空气做开放边界交换，否则气体会在半路导管里凭空漏光。
    const sealed = (!CONTAINERS.has(item.name) && item.name !== 'condenser')
      || !!this.placed.some((p) => p.assembled && p.assembled.hostId === item.id && p.assembled.role === 'stopper');
    const underwater = !!(item.assembled && item.assembled.role === 'inTrough');
    const old = this.gasNetwork.get(item.id);
    const mouthDiff = mouthAreaM2 > 0 && old ? Math.abs((old.mouthAreaM2 || 0) - mouthAreaM2) : 0;
    if (old && Math.abs(old.volumeL - volumeL) < 1e-4 && Math.abs(old.heightM - heightM) < 1e-4
      && Math.abs(old.zBottom - box.min.y) < 1e-4 && old.sealed === sealed && old.mouthDir === mouthDir
      && !!old.underwater === underwater
      && mouthDiff < 1e-5) {
      old.setTemperature(item.temperatureK != null ? item.temperatureK : T_AMBIENT);
      return old;
    }
    const preserved = old ? old.composition() : null;
    const comp = this.gasNetwork.addCompartment({
      id: item.id, kind: CONTAINERS.has(item.name) ? 'vessel' : item.name,
      volumeL, heightM, zBottom: box.min.y, layers, T: item.temperatureK != null ? item.temperatureK : T_AMBIENT,
      sealed, mouthDir, air: !preserved && !underwater, underwater,
      mouthAreaM2: mouthAreaM2 > 0 ? mouthAreaM2 : undefined,
    });
    if (preserved) {
      // 旧气体按各组分总量重新分布到新单元（体积变化只改压强，不改物质的量）
      const total = Object.values(preserved).reduce((s, v) => s + v, 0);
      if (total > 0) {
        for (const c of comp.cells) {
          for (const k in preserved) c.n[k] = preserved[k] * (c.volL / comp.volumeL);
        }
      } else {
        for (const c of comp.cells) {
          for (const k in preserved) c.n[k] = 0;
        }
      }
    }
    // 若重建了气腔，刷新所有引用旧 GasCell 的边，避免边继续指向已废弃单元
    for (const e of this.gasNetwork.edges) {
      if (e.aComp === item.id) e.aCell = comp.cellAtZ(e.aCell ? e.aCell.zLo : comp.portZ);
      if (e.bComp === item.id) e.bCell = comp.cellAtZ(e.bCell ? e.bCell.zLo : comp.portZ);
    }
    return comp;
  }

  /** 根据真实装配关系与端口几何重合，重建整个物理气路拓扑 */
  recomputeGasTopology() {
    const net = this.gasNetwork;
    const alive = new Set(this.placed.map((p) => p.id));
    for (const id of Array.from(net.comps.keys())) {
      if (!alive.has(id)) net.removeCompartment(id);
    }
    for (const item of this.placed) this._syncCompartmentGeometry(item);
    net.clearEdges();
    const added = new Set();
    const connect = (itemA, itemB, aZ, bZ, conductance = 0.8) => {
      if (!itemA || !itemB || itemA === itemB) return;
      if (!net.get(itemA.id) || !net.get(itemB.id)) return;
      const key = [itemA.id, itemB.id].sort().join('|');
      if (added.has(key)) return;
      added.add(key);
      const valve = itemA.name === 'gas_valve' ? itemA : (itemB.name === 'gas_valve' ? itemB : null);
      net.addEdge({
        a: itemA.id, b: itemB.id, aZ, bZ, conductance,
        valveOpen: valve ? valve.valveOpen !== false : true,
        valveFlow: valve ? (Number(valve.valveFlow) || 0) : 1,
      });
    };

    // 1) 装配关系：胶塞塞入容器、导管捅进塞孔、橡胶管套住导管、第二根导管插进橡胶管
    for (const item of this.placed) {
      const asm = item.assembled;
      if (!asm) continue;
      const host = this.placed.find((p) => p.id === asm.hostId);
      if (!host) continue;
      if (asm.role === 'stopper' && CONTAINERS.has(host.name)) {
        // 实心胶塞完全密封，不建气路边；只有带孔胶塞才形成通路
        const comp = net.get(host.id);
        if (comp) comp.sealed = true;
        if (item.name === 'rubber_stopper_hole') {
          const hp = this.portsOf(host)[0];
          const sp = this.portsOf(item).find((p) => p.type === 'stopperLower');
          connect(host, item, hp ? hp.pos.y : host.object.position.y + 0.1,
            sp ? sp.pos.y : item.object.position.y, 1.6);
        }
      } else if (asm.role === 'through_stopper' || asm.role === 'hose' || asm.role === 'hose_end'
        || (asm.role === 'onTop' && GAS_COMPONENT_TYPES.has(item.name) && GAS_COMPONENT_TYPES.has(host.name))) {
        const wantH = asm.role === 'through_stopper' ? 'stopperHole'
          : asm.role === 'hose' ? 'tubeOut'
            : asm.role === 'hose_end' ? 'hoseB'
              : asm.role === 'stopper' ? 'stopperLower' : 'mouth';
        const wantI = asm.role === 'through_stopper' ? 'tubeIn'
          : asm.role === 'hose' ? 'hoseA'
            : asm.role === 'hose_end' ? 'tubeIn'
              : 'tubeIn';
        const hp = this.portsOf(host).find((p) => p.type === wantH) || this.portsOf(host)[0];
        const ip = this.portsOf(item).find((p) => p.type === wantI) || this.portsOf(item)[0];
        // 导气管伸进容器的那一端：气路接到容器封闭端（瓶底 / 倒置瓶顶），不能接在瓶口高度 ——
        // 接到瓶口单元的话，进来的气体会立刻被当成「瓶口超压」排到空气里，永远收集不到
        let hz = hp ? hp.pos.y : host.object.position.y;
        if (CONTAINERS.has(host.name) && item.name === 'delivery_tube') {
          const hb = this._itemBox(host.object);
          if (hb) hz = (host.pose && host.pose.pitch >= 165) ? hb.max.y : hb.min.y;
        }
        connect(host, item, hz,
          ip ? ip.pos.y : item.object.position.y, 1.4);
      }
    }
    // 2) 端口几何重合：真正「捅进去 / 套住」的两个端口距离 < 0.035 m 即连通。
    //    导管插进容器时，管口伸到容器封闭端（正放瓶底 / 倒置瓶顶）——这是排空气集气的真实几何，
    //    不按气体密度特判：轻气在倒置瓶封闭端聚集，重气在正放瓶底聚集，反之都会从瓶口逸出。
    const CONTAINER_PLUGS = new Set(['delivery_tube', 'rubber_stopper_hole', 'gas_valve']);
    const closedEndZ = (item) => {
      const b = this._itemBox(item.object);
      if (!b) return item.object.position.y;
      return (item.pose && item.pose.pitch >= 165) ? b.max.y : b.min.y;
    };
    const ports = this.placed.filter((p) => GAS_COMPONENT_TYPES.has(p.name)).map((p) => ({ item: p, ports: this.portsOf(p) }));
    for (let i = 0; i < ports.length; i++) {
      for (let j = i + 1; j < ports.length; j++) {
        for (const pa of ports[i].ports) {
          for (const pb of ports[j].ports) {
            let d = pa.pos.distanceTo(pb.pos);
            const A0 = ports[i].item, B0 = ports[j].item;
            // 导气管必须真的伸进容器才算插入（NB 实验室式）：管口在容器口正上方（水平偏差 < 1.2 cm）且
            // 位于口与封闭端之间。管子悬在瓶口上方够不到 → 不连通，需要按住 G 把导气管拉长（见 setTubeStretch）。
            const tubeInto = (tube, box0, port) => {
              const tip = tube.ports.find((p) => p.type === 'tubeIn');
              if (!tip) return false;
              const h = Math.hypot(tip.pos.x - port.pos.x, tip.pos.z - port.pos.z);
              if (h >= 0.012) return false;
              const closed = closedEndZ(box0), mouth = port.pos.y;
              return Math.abs(closed - mouth) < 1e-4 ? tip.pos.y < mouth + 0.005
                : (closed > mouth ? tip.pos.y > mouth - 0.005 && tip.pos.y < closed + 0.01
                                  : tip.pos.y < mouth + 0.005 && tip.pos.y > closed - 0.01);
            };
            const aboveMouth = ((CONTAINER_PLUGS.has(A0.name) && pb.type === 'mouth' && A0.name === 'delivery_tube' && tubeInto(ports[i], B0, pb))
              || (CONTAINER_PLUGS.has(B0.name) && pa.type === 'mouth' && B0.name === 'delivery_tube' && tubeInto(ports[j], A0, pa)));
            if (!aboveMouth && d > 0.035) continue;
            d = Math.min(d, 0.03);
            const A = ports[i].item, B = ports[j].item;
            if (A.name === 'rubber_stopper' || B.name === 'rubber_stopper') continue; // 实心塞不导气
            // 软管不能凭空插进容器口，只有导气管 / 带孔塞 / 阀门 / 容器叠放能形成开口物理连通
            if (CONTAINERS.has(A.name) && !CONTAINER_PLUGS.has(B.name) && !CONTAINERS.has(B.name)) continue;
            if (CONTAINERS.has(B.name) && !CONTAINER_PLUGS.has(A.name) && !CONTAINERS.has(A.name)) continue;
            let za = pa.pos.y, zb = pb.pos.y;
            if (A.name === 'delivery_tube' && CONTAINERS.has(B.name) && (pb.type === 'mouth' || pa.type === 'tubeOut')) {
              zb = closedEndZ(B);
            } else if (B.name === 'delivery_tube' && CONTAINERS.has(A.name) && (pa.type === 'mouth' || pb.type === 'tubeOut')) {
              za = closedEndZ(A);
            }
            connect(A, B, za, zb, 1.1);
          }
        }
      }
    }
    // 3) 投影为只读拓扑，供实验面板「气路状态」展示（不再生成悬空橡胶管）
    this.links = net.edges.map((e, idx) => ({
      id: this._nextLinkId + idx, aId: e.aComp, bId: e.bComp, kind: 'gas', mechanism: '物理端口连通', mesh: null,
    }));
  }

  /** 物理气路没有「凭空连线」：拆连接即取下对应的橡胶管/导管/胶塞 */
  unlink(id) {
    const l = this.links.find((x) => x.id === id);
    if (!l) return false;
    const a = this.placed.find((p) => p.id === l.aId);
    const b = this.placed.find((p) => p.id === l.bId);
    const removable = [a, b].find((p) => p && (p.name === 'rubber_hose' || p.name === 'delivery_tube'));
    if (removable) this.removeItem(removable.id);
    else this.recomputeGasTopology();
    return true;
  }

  _unlinkItem(item) {
    if (!item) return 0;
    const before = this.gasNetwork.edges.length;
    this.gasNetwork.removeCompartment(item.id);
    this.recomputeGasTopology();
    return Math.max(0, before - this.gasNetwork.edges.length);
  }

  _disposeLinkMesh() {}

  /** 仪器位置/姿态/装配变化后重建物理气路拓扑 */
  _refreshLinks() {
    this.recomputeGasTopology();
  }

  /**
   * 容器是否接着导气管路（沿气网边能到达其它有容积的气腔 / 敞口容器）。
   * 接着导管的发生装置，产出的气体沿管流走，不该按「密闭受热膨胀」顶飞橡胶塞。
   */
  _hasGasOutlet(item) {
    const net = this.gasNetwork;
    const seen = new Set([item.id]);
    const queue = [item.id];
    while (queue.length) {
      const id = queue.shift();
      for (const e of net.edges) {
        let nxt = null;
        if (e.aComp === id) nxt = e.bComp;
        else if (e.bComp === id) nxt = e.aComp;
        if (nxt == null || seen.has(nxt)) continue;
        const c = net.get(nxt);
        if (!c) continue;
        if (!c.sealed || c.volumeL >= 0.05) return true;
        seen.add(nxt);
        queue.push(nxt);
      }
    }
    return false;
  }

  /** 反应产气：按真实摩尔数注入物理气体网络，由压强/浮力/重力流自行迁移 */
  _routeGasMol(source, formula, mol) {
    if (!source || !formula || !(mol > 0)) return false;
    // 快反应一帧就能算出全部产气；一次全塞进小瓶会得到几倍大气压的虚假高压。
    // 先记入待释放量，由 _releasePendingGas 按产气速率逐帧注入（模拟气体从溶液里陆续冒出）
    const pend = source._pendingGas || (source._pendingGas = {});
    pend[formula] = (pend[formula] || 0) + Number(mol);
    this._releasePendingGas(source, 0);
    return true;
  }

  /** 把待释放的反应产气按速率注入气腔（每帧调用） */
  _releasePendingGas(item, dt) {
    const pend = item && item._pendingGas;
    if (!pend) return;
    const comp = this.gasNetwork.get(item.id);
    if (!comp) { item._pendingGas = null; return; }
    const box = this._containerBox(item);
    // 气体是从液体里冒出的气泡在液面处释放的：注入到液面上方，而不是瓶底 ——
    // 注到瓶底的重气（CO₂）会被重力分层一直压在底层，瓶口接着导管却只抽得到上层的空气
    let injectZ = 0.9;
    if (box) {
      const h = box.max.y - box.min.y;
      const S = item._liqState;
      const lvl = S && S.has ? Math.max(0, Math.min(0.95, S.level)) : 0;
      injectZ = box.min.y + h * Math.min(0.95, lvl + 0.08);
    }
    for (const formula in pend) {
      let left = pend[formula];
      if (!(left > 1e-9)) { delete pend[formula]; continue; }
      // 首帧先放一份让冒泡/导气立刻可见；之后按 GAS_GEN_RATE 逐帧释放。
      // 小试管的气腔只有 ~30 mL：固定速率一帧就能灌进 1.5 atm，导管来不及导走就把塞子顶飞 ——
      // 产气速率按气腔容积缩放（< 100 mL 的容器线性降低）
      const rate = GAS_GEN_RATE * Math.max(0.15, Math.min(1, comp.volumeL / 0.1));
      let budget = Math.min(left, dt > 0 ? rate * dt : GAS_UNIT_MOL);
      let ok = false;
      while (budget > 1e-9) {
        const amount = Math.min(GAS_UNIT_MOL, budget);
        if (!this.gasNetwork.inject(item.id, formula, amount, injectZ)) break;
        ok = true;
        budget -= amount;
        left -= amount;
      }
      pend[formula] = left;
      if (ok) { item._lastGasT = (item._lastGasT || 0) + 1; item._mixT = 1.5; }
      if (left <= 1e-9) delete pend[formula];
    }
    if (!Object.keys(pend).length) item._pendingGas = null;
  }

  /** 反应消耗气相反应物：从物理气腔抽取真实摩尔数并重新投影回 contents */
  _consumeGasMol(item, formula, mol) {
    if (!item || !formula || !(mol > 0)) return 0;
    const got = this.gasNetwork.extract(item.id, formula, mol);
    if (got > 0) this._projectGas(item);
    return got;
  }

  /** 兼容旧调用：按份注入一组气体 */
  _routeGas(source, gases) {
    if (!gases || !gases.length) return false;
    let ok = false;
    for (const f of gases) {
      if (!formulaMw(f)) continue;
      if (this._routeGasMol(source, f, GAS_UNIT_MOL)) ok = true;
    }
    return ok;
  }

  /** 阀门开 / 关（同步物理气路流导与手柄颜色） */
  toggleValve(item) {
    if (!item || item.name !== 'gas_valve') return null;
    item.valveOpen = item.valveOpen === false;
    this._syncValveVisual(item);
    this._syncValveEdges(item);
    if (this.onToast) this.onToast(item.valveOpen ? '阀门已打开，气路连通' : '阀门已关闭，气流阻断');
    return item.valveOpen;
  }

  /** 阀门开度 0..1 */
  setValveFlow(item, flow) {
    if (!item) return false;
    // 带活塞的液体仪器（分液漏斗 / 滴定管 / 移液管）：阀门控制液体向下排放，见 _updateDispense
    if (LIQUID_DISPENSERS.has(item.name)) {
      const v = Math.max(0, Math.min(1, Number(flow) || 0));
      item.valveFlow = v;
      item.valveOpen = v > 0;
      return true;
    }
    if (item.name !== 'gas_valve') return false;
    const v = Math.max(0, Math.min(1, Number(flow) || 0));
    item.valveFlow = v;
    item.valveOpen = v > 0;
    this._syncValveVisual(item);
    this._syncValveEdges(item);
    return true;
  }

  /**
   * 液体仪器活塞排放：分液漏斗 / 滴定管 / 移液管在阀门打开时，把液体按流量转移到正下方的接收容器。
   * 分液漏斗按「互不相溶分层」规则先放下层、后放上层（用 contents 顺序近似：后加入的在下层视为重相）。
   * 滴定管 / 移液管按比例放出（逐滴）。无接收容器时排到桌面（丢弃）。
   */
  _updateDispense(item, dt) {
    if (!LIQUID_DISPENSERS.has(item.name)) return;
    if (!(item.valveOpen && (Number(item.valveFlow) || 0) > 0)) return;
    const liquids = (item.contents || []).filter((c) => c.kind === 'liquid' && Number(c.mass) > 1e-4);
    if (!liquids.length) return;
    const S = item._liqState;
    if (S && S.level <= 0.002) { item.valveOpen = false; item.valveFlow = 0; return; }
    // 找正下方的接收容器
    const box = this._containerBox(item);
    if (!box) return;
    const cx = (box.min.x + box.max.x) * 0.5, cz = (box.min.z + box.max.z) * 0.5;
    let recv = null, bestY = -Infinity;
    for (const p of this.placed) {
      if (p === item || !CONTAINERS.has(p.name) || !p._liqState && p.name !== 'beaker_100' && p.name !== 'beaker_250' && p.name !== 'beaker_500' && p.name !== 'flask_conical' && p.name !== 'evaporating_dish' && p.name !== 'test_tube') continue;
      if (p.name === 'gas_bag' || p.name === 'burette' || p.name === 'pipette' || p.name === 'separatory_funnel') continue;
      const pb = this._containerBox(p);
      if (!pb) continue;
      const px = (pb.min.x + pb.max.x) * 0.5, pz = (pb.min.z + pb.max.z) * 0.5;
      if (Math.hypot(px - cx, pz - cz) > Math.max(0.06, (box.max.x - box.min.x) * 0.6)) continue;
      if (pb.max.y > box.min.y + 0.02) continue;   // 必须在出口下方
      if (box.min.y - pb.max.y > 0.35) continue;     // 太远接不到
      if (pb.max.y > bestY) { bestY = pb.max.y; recv = p; }
    }
    const total = liquids.reduce((s, c) => s + c.mass, 0);
    // 流量：满开约 6 g/s（滴定管 2 g/s），乘阀门开度
    const rate = (item.name === 'separatory_funnel' ? 6 : 2) * (Number(item.valveFlow) || 0);
    let take = Math.min(total, rate * dt);
    if (recv) {
      // 接收容器容量上限：最多放到容量
      const cap = this._liquidCapacityL(recv);
      const cur = (recv.contents || []).filter((c) => c.kind === 'liquid').reduce((s, c) => s + c.mass, 0);
      take = Math.min(take, Math.max(0, cap * 1000 - cur));
    }
    if (take <= 1e-6) return;
    let moved = 0;
    if (item.name === 'separatory_funnel') {
      // 先放下层：按密度从大到小（重相在下）。密度见 LIQUID_DENSITY，未列出的按水处理
      const order = liquids.slice().sort((a, b) => liquidDensity(b) - liquidDensity(a));
      for (const c of order) {
        const d = Math.min(c.mass, take - moved);
        if (d <= 0) break;
        c.mass -= d; c.mol = c.mw ? c.mass / c.mw : null;
        if (recv) this.contentsAdd(recv, { ...c, mass: undefined }, d);
        moved += d;
      }
    } else {
      // 滴定管 / 移液管：按比例放出
      for (const c of liquids) {
        const d = Math.min(c.mass, take * (c.mass / total));
        if (d <= 0) continue;
        c.mass -= d; c.mol = c.mw ? c.mass / c.mw : null;
        if (recv) this.contentsAdd(recv, { ...c, mass: undefined }, d);
        moved += d;
      }
    }
    item.contents = item.contents.filter((c) => c.kind !== 'liquid' || c.mass > 1e-4);
    if (S) S.levelTarget = Math.max(0, S.levelTarget * (1 - moved / Math.max(total, 1e-6)));
    this._syncContents(item);
    this._dispenseToastT = Math.max(0, (this._dispenseToastT || 0) - dt);
    if (recv && moved > 0) {
      try { this.autoReact(recv); } catch (e) { /* 判定异常忽略 */ }
      if (this._dispenseToastT <= 0 && this.onToast) {
        this._dispenseToastT = 1.2;
        this.onToast((LABELS_HINT.get(item.name) || item.name) + ' 放出液体 → ' + (LABELS_HINT.get(recv.name) || recv.name));
      }
    }
  }

  _syncValveEdges(item) {
    if (!item) return;
    for (const e of this.gasNetwork.edges) {
      if (e.aComp === item.id || e.bComp === item.id) {
        e.valveOpen = item.valveOpen !== false;
        e.valveFlow = Number(item.valveFlow) || 0;
      }
    }
  }

  _syncValveVisual(item) {
    const knob = item && item.object && item.object.userData && item.object.userData.valveHandle;
    if (!knob) return;
    const open = item.valveOpen !== false && (Number(item.valveFlow) || 0) > 0;
    knob.rotation.y = open ? 0 : Math.PI / 2;
    if (knob.material && knob.material.color) knob.material.color.setHex(open ? 0x2f80ed : 0xd93025);
  }

  /** 气囊放气：挤压气囊（升温增压）让气体沿物理气路自然外流；无连接则排入空气 */
  releaseBag(item, opts = {}) {
    if (!item || item.name !== 'gas_bag') return null;
    const comp = this.gasNetwork.get(item.id);
    if (!comp) return null;
    const mass = comp.massByFormula();
    const names = Object.keys(mass).filter((f) => !AIR_COMPOSITION.some((a) => a.formula === f) && mass[f] > 0.001);
    if (!names.length) {
      if (this.onToast && !opts.silent) this.onToast('气囊是空的');
      return null;
    }
    const parts = names.map((f) => describeAppearance(f).known ? describeAppearance(f).name : f);
    const connected = this.gasNetwork.edges.some((e) => e.aComp === item.id || e.bComp === item.id);
    if (connected) {
      // 物理方式：挤压气囊（等效升温增压），气体按真实压差流向下游
      item._bagReleaseT = 1.6;
      if (this.onToast && !opts.silent) this.onToast('挤压气囊：' + parts.join('、') + ' 正沿导管排出');
      return { routed: true, formulas: names, squeezing: true };
    }
    for (const f of names) {
      const mol = (mass[f] || 0) / Math.max(1, formulaMw(f));
      this.gasNetwork.extract(item.id, f, mol);
      this.gasNetwork._recordFlow(item.id, 'air', f, mol, '气囊排空');
    }
    this._syncBagVisual(item);
    if (this.onToast && !opts.silent) this.onToast('气囊放气：' + parts.join('、') + ' 排入环境空气');
    return { routed: false, formulas: names };
  }

  /** 气囊鼓胀与气体显色（直接读物理气腔的真实储气量） */
  _syncBagVisual(item) {
    const ud = item && item.object && item.object.userData;
    if (!ud || !ud.bagBody || !ud.bagMat) return;
    const comp = this.gasNetwork.get(item.id);
    const bag = comp ? comp.massByFormula() : {};
    const entries = Object.entries(bag).filter(([f, m]) => Number(m) > 0 && !AIR_COMPOSITION.some((a) => a.formula === f));
    let mol = 0;
    for (const [f, m] of entries) mol += Number(m) / Math.max(1, formulaMw(f));
    const fill = Math.max(0, Math.min(1, mol / (2 / MOLAR_VOLUME_L)));
    const s = 0.35 + 0.65 * fill;
    ud.bagBody.scale.set(s, 1.25 * s, 0.7 * s);
    ud.bagBody.position.y = 0.082 * s;
    let best = null, bestM = 0;
    for (const [f, m] of entries) {
      if (Number(m) > bestM && gasAppearance(f).isColored) { bestM = Number(m); best = f; }
    }
    ud.bagMat.color.setHex(best ? gasAppearance(best).color : 0xd9e2e8);
    ud.bagMat.opacity = 0.55 + 0.25 * fill;
  }

  // =========================================================================
  // 容器内容物（药品 / 反应产物）与现象表现
  // =========================================================================
  /** 容器的视觉包围盒：只算可见的 LOD 变体（不含液体/气泡等特效子节点） */
  _containerBox(item) {
    const obj = item && item.object;
    if (!obj || !this.root) return null;
    const lods = obj.userData && obj.userData.lods;
    const active = Array.isArray(lods) && lods.length ? lods.filter((v) => v && v.visible) : [obj];
    const box = new THREE.Box3();
    for (const v of active) box.union(this._boxWithoutFx(v));
    return box.isEmpty() ? null : this._toLocalBox(box);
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
      if (o.isInstancedMesh && o.dispose) o.dispose();
      if (o.geometry) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        // 程序化模型自建的 canvas 贴图（如温度计刻度/读数）随材质一起释放，避免拆装几次就泄漏
        if (m.map && m.map.isTexture) m.map.dispose();
        if (m.dispose) m.dispose();
      }
    });
  }

  _clearFx(item) {
    item._bubbles = null;
    item._liquid = null;
    item._rxPrecip = null;
    item._grains = null;
    item._meniscus = null;
    const g = item._fx;
    if (!g) return;
    for (const c of g.children.slice()) { this._disposeTree(c); g.remove(c); }
  }

  _disposeFx(item) {
    if (!item) return;
    item.reaction = null;
    this._clearFx(item);
    const g = item._fx;
    if (!g) return;
    if (g.parent) g.parent.remove(g);
    item._fx = null;
  }

  /** 液体模拟状态（存 item 上，跨 _syncContents 重绘保留：液面高度 / 颜色 / 晃动角速度） */
  _initLiqState(item) {
    if (!item._liqState) {
      item._liqState = {
        has: false,                 // 是否曾经有过液体（首次加水液面直接到位）
        level: 0, levelTarget: 0,   // 液面高度占容器内容高的比例 0..0.96（= 液体体积 / 容器有效容积）
        rgb: COLORLESS_RGB.slice(), rgbTarget: COLORLESS_RGB.slice(),
        tx: 0, tz: 0, vx: 0, vz: 0, // 表面偏角 / 角速度（弹簧阻尼）
        phase: Math.random() * 6.28,
        lastX: item.x || 0, lastZ: item.z || 0,
      };
    }
    return item._liqState;
  }

  /** 按世界水平面斜切液柱侧壁与液面（局部空间：容器旋转后液面仍保持世界水平） */
  _writeLiquidGeometry(L, hc, nLocal, phase, amp) {
      const seg = L.seg, r = L.radius, bot = L.bottom + 0.001;
      const topMax = L.bottom + L.height * 0.98;
      const center = Math.max(bot, Math.min(topMax, hc));
      const ny = Math.max(0.08, nLocal.y);
      const bp = L.body.geometry.attributes.position.array;
      const sp = L.surf.geometry.attributes.position.array;
      // 异形容器（锥形瓶/容量瓶/圆底烧瓶/分液漏斗…）：按侧壁轮廓取每个高度的半径，液柱贴内壁不穿模
      const prof = L.profile || null;
      const capR = L.maxR || r * 1.25;
      const radAt = (y) => {
        if (!prof) return r;
        const v = this._profileRadius(prof, y);
        if (!(v > 0)) return r;
        return Math.max(0.002, Math.min(capR, v));
      };
      const NL = L.layers || 1;
      const cs = new Array(seg + 1), sn = new Array(seg + 1);
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        cs[i] = Math.cos(a); sn[i] = Math.sin(a);
      }
      // 各层高度（从底到液面），底部密一些（圆底烧瓶的球面需要更多层）
      const layerY = new Array(NL), layerR = new Array(NL);
      const rC = radAt(center);
      for (let j = 0; j < NL; j++) {
        const tt = Math.pow(j / NL, 0.8);
        const y = bot + (center - bot) * tt;
        layerY[j] = y;
        layerR[j] = radAt(y);
      }
      // 液面环：逐顶点起伏（倾斜法线 + 波纹）
      const topY = new Array(seg + 1), topR = new Array(seg + 1);
      for (let i = 0; i <= seg; i++) {
        const rim = center - (nLocal.x * cs[i] + nLocal.z * sn[i]) * rC / ny;
        const y = Math.max(bot, Math.min(topMax, rim + Math.sin(phase + (i / seg) * Math.PI * 4) * amp));
        topY[i] = y; topR[i] = radAt(y);
      }
      // 侧壁：每相邻两层之间一个三角带（最后一层接到液面环）
      let b = 0;
      for (let j = 0; j < NL; j++) {
        const y0 = layerY[j], r0 = layerR[j];
        const last = j === NL - 1;
        const y1 = last ? 0 : layerY[j + 1];
        const r1 = last ? 0 : layerR[j + 1];
        for (let i = 0; i < seg; i++) {
          const ya = last ? topY[i] : y1, yb = last ? topY[i + 1] : y1;
          const ra = last ? topR[i] : r1, rb = last ? topR[i + 1] : r1;
          const x0b = r0 * cs[i], z0b = r0 * sn[i], x1b = r0 * cs[i + 1], z1b = r0 * sn[i + 1];
          const x0t = ra * cs[i], z0t = ra * sn[i];
          const x1t = rb * cs[i + 1], z1t = rb * sn[i + 1];
          bp[b++] = x0b; bp[b++] = y0; bp[b++] = z0b;
          bp[b++] = x1b; bp[b++] = y0; bp[b++] = z1b;
          bp[b++] = x1t; bp[b++] = yb; bp[b++] = z1t;
          bp[b++] = x0b; bp[b++] = y0; bp[b++] = z0b;
          bp[b++] = x1t; bp[b++] = yb; bp[b++] = z1t;
          bp[b++] = x0t; bp[b++] = ya; bp[b++] = z0t;
        }
      }
      for (; b < bp.length; b += 3) { bp[b] = 0; bp[b + 1] = bot; bp[b + 2] = 0; }
      for (let i = 0; i < seg; i++) {
        const s0 = i * 9;
        sp[s0 + 0] = 0; sp[s0 + 1] = center + Math.sin(phase * 1.3) * amp * 0.35; sp[s0 + 2] = 0;
        sp[s0 + 3] = topR[i + 1] * cs[i + 1]; sp[s0 + 4] = topY[i + 1]; sp[s0 + 5] = topR[i + 1] * sn[i + 1];
        sp[s0 + 6] = topR[i] * cs[i]; sp[s0 + 7] = topY[i]; sp[s0 + 8] = topR[i] * sn[i];
      }
      L.body.geometry.attributes.position.needsUpdate = true;
      L.surf.geometry.attributes.position.needsUpdate = true;
      L.body.geometry.computeVertexNormals();
      L.surf.geometry.computeVertexNormals();
    }

  /** 每帧液体模拟：PBF 粒子流体求解物理，粒子场拟合连续液面网格（不画颗粒球） */
  _updateLiquid(item, dt) {
    const S = item._liqState;
    if (!S) return;
    dt = Math.min(0.05, Math.max(0.0001, dt || 0));
    if (item._fluid && item._liquid) {
      const F = item._fluid;
      const ck = 1 - Math.exp(-dt * 2.4);
      for (let i = 0; i < 3; i++) S.rgb[i] += (S.rgbTarget[i] - S.rgb[i]) * ck;
      const prev = S.level;
      S.level += (S.levelTarget - S.level) * (1 - Math.exp(-dt * 3.8));
      if (Math.abs(S.levelTarget - S.level) < 0.0006) S.level = S.levelTarget;
      const dLevel = (S.level - prev) / dt;
      const ix = item.x || 0, iz = item.z || 0;
      const dx = ix - S.lastX, dz = iz - S.lastZ;
      let impulse = null;
      if (Math.abs(dx) + Math.abs(dz) > 1e-5) {
        impulse = { x: -dx * 4, y: 0, z: -dz * 4 };
        S.lastX = ix; S.lastZ = iz;
      } else if (Math.abs(dLevel) > 0.02) {
        impulse = { x: (Math.random() - 0.5) * dLevel * 0.8, y: 0, z: (Math.random() - 0.5) * dLevel * 0.8 };
      } else if (item._bubbles) {
        impulse = { x: (Math.random() - 0.5) * 0.06, y: 0.08, z: (Math.random() - 0.5) * 0.06 };
      }
      const qInv = (item.object.quaternion || new THREE.Quaternion()).clone().invert();
      const gLocal = new THREE.Vector3(0, -F.gravity, 0).applyQuaternion(qInv);
      F.step(dt, gLocal, impulse);
      if (F.spillMass > 0) {
        let left = F.spillMass;
        for (const c of item.contents || []) {
          if (c.kind !== 'liquid' || !(Number(c.mass) > 0)) continue;
          const take = Math.min(c.mass, left);
          c.mass -= take;
          c.mol = c.mw ? c.mass / c.mw : null;
          left -= take;
          if (left <= 0) break;
        }
        if (left <= 0) {
          item.contents = (item.contents || []).filter((c) => c.kind !== 'liquid' || c.mass > 0.001);
        }
        if (this.onToast && (this._spillToastT || 0) <= 0) {
          this._spillToastT = 3;
          this.onToast('液体溢出：约 ' + F.spillMass.toFixed(1) + ' g（倾斜超过临界角或从杯沿流出）');
        }
        // 同步粒子目标数，避免下一帧又补回已溢出的液体
        const volL = Math.max(0.001, this._containerVolumeL(
          Math.max(0.004, item._liquid.radius), Math.max(0.004, item._liquid.height),
        ));
        const massG = (item.contents || []).filter((c) => c.kind === 'liquid').reduce((s, c) => s + (c.mass || 0), 0);
        const ratio = massG + F.spillMass > 0 ? Math.max(0, Math.min(1, massG / (massG + F.spillMass))) : 0;
        S.levelTarget *= ratio;
        F.setVolume(volL * S.levelTarget, volL, massG);
      }
      this._spillToastT = (this._spillToastT || 0) - dt;
      // 由 PBF 粒子场拟合连续液面：表层粒子定液面高度，粒子速度定波纹幅度。
      // 视觉是一整块液体（侧壁 + 液面 + 弯月面），没有颗粒球。
      const L = item._liquid;
      const up = gLocal.clone().normalize().negate();
      const ny = Math.max(0.08, up.y);
      const wobble = new THREE.Vector3(up.x + S.tx * 0.35, ny, up.z + S.tz * 0.35).normalize();
      const visible = up.y > 0.08 && S.level > 0.001 && (F.n >= 2 || S.level > 0.01);
      L.body.visible = !!visible;
      L.surf.visible = !!visible;
      if (item._meniscus) item._meniscus.visible = !!visible;
      if (visible) {
        let hc = L.bottom + Math.max(0.0008, S.level * L.height);
        let amp = item._bubbles ? 0.003 : 0.0006;
        if (F.n >= 4) {
          // 表层 35% 粒子的沿「世界向上」投影均值 = 液面平面常数 c
          const proj = new Float32Array(F.n);
          for (let i = 0; i < F.n; i++) {
            const k = i * 3;
            proj[i] = F.pos[k] * up.x + F.pos[k + 1] * up.y + F.pos[k + 2] * up.z;
          }
          const sorted = Array.from(proj).sort((a, b) => a - b);
          const from = Math.floor(sorted.length * 0.65);
          let sum = 0;
          for (let i = from; i < sorted.length; i++) sum += sorted[i];
          const c = sum / (sorted.length - from);
          const fit = c / Math.max(0.08, up.y);
          // 粒子场与体积目标平滑融合，避免低粒子数时液面抖动
          const blend = Math.min(0.85, F.n / 60);
          const baseH = L.bottom + Math.max(0.0008, S.level * L.height);
          // 粒子数有限（≤140），拟合出的液面偏低；限幅到体积目标 ±8% 容器高，只保留晃动不改变「满没满」
          const lo = baseH - L.height * 0.08 - amp * 2;
          const hi = baseH + L.height * 0.05 + amp * 2;
          hc = baseH * (1 - blend * 0.5) + THREE.MathUtils.clamp(fit, lo, hi) * (blend * 0.5);
          let vy2 = 0;
          for (let i = 0; i < F.n; i++) vy2 += F.vel[i * 3 + 1] ** 2;
          amp += Math.min(0.0035, Math.sqrt(vy2 / F.n) * 0.0025);
        }
        S.phase += dt * (item._bubbles ? 5.5 : 1.8);
        this._writeLiquidGeometry(L, hc, wobble, S.phase, amp);
        if (item._meniscus) {
          item._meniscus.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), wobble);
          item._meniscus.position.set(0, hc, 0);
          const rSurf = L.profile ? Math.max(0.002, Math.min(L.maxR || L.radius, this._profileRadius(L.profile, hc) || L.radius)) : L.radius;
          item._meniscus.scale.setScalar(Math.max(0.08, Math.min(1.3, rSurf / Math.max(0.002, L.radius))));
        }
      }
      L.mat.color.setRGB(S.rgb[0], S.rgb[1], S.rgb[2]);
      if (!item.reaction) {
        for (let i = 0; i < 3; i++) if (Math.abs(S.rgbTarget[i] - S.rgb[i]) < 0.002) S.rgb[i] = S.rgbTarget[i];
      }
      return;
    }
    // ---- 降级路径：解析斜切几何 ----
    dt = Math.min(0.05, Math.max(0.0001, dt || 0));
    // 液面平滑推移（加药 / 反应生成水 / 清空 / 倾斜溢出）
    const prev = S.level;
    S.level += (S.levelTarget - S.level) * (1 - Math.exp(-dt * 3.8));
    if (Math.abs(S.levelTarget - S.level) < 0.0006) S.level = S.levelTarget;
    const dLevel = (S.level - prev) / dt;
    // 容器被挪动 → 惯性给晃动静止一个冲量
    const ix = item.x || 0, iz = item.z || 0;
    const dx = ix - S.lastX, dz = iz - S.lastZ;
    if (Math.abs(dx) + Math.abs(dz) > 1e-5) {
      S.vx -= dx * 26; S.vz -= dz * 26;
      S.lastX = ix; S.lastZ = iz;
    }
    // 液面突变（倒入 / 生成液体）也给冲量
    if (Math.abs(dLevel) > 0.02) S.vx += (Math.random() - 0.5) * dLevel * 2.6;
    // 阻尼弹簧回正
    S.vx += (-LIQ_K * S.tx - LIQ_C * S.vx) * dt;
    S.vz += (-LIQ_K * S.tz - LIQ_C * S.vz) * dt;
    S.tx = Math.max(-LIQ_MAX_TILT, Math.min(LIQ_MAX_TILT, S.tx + S.vx * dt));
    S.tz = Math.max(-LIQ_MAX_TILT, Math.min(LIQ_MAX_TILT, S.tz + S.vz * dt));
    // 颜色渐变（混合 / 反应变色）
    const ck = 1 - Math.exp(-dt * 2.4);
    for (let i = 0; i < 3; i++) S.rgb[i] += (S.rgbTarget[i] - S.rgb[i]) * ck;
    // 应用给网格：把世界上方向变换到容器局部空间，液面按它斜切
    const L = item._liquid;
    if (!L) return;
    const qInv = (item.object.quaternion || new THREE.Quaternion()).clone().invert();
    const nLocal = new THREE.Vector3(0, 1, 0).applyQuaternion(qInv);
    const visible = nLocal.y > 0.08 && S.level > 0.001 && L.body.geometry.attributes.position;
    L.body.visible = !!visible;
    L.surf.visible = !!visible;
    if (item._meniscus) item._meniscus.visible = !!visible;
    if (visible) {
      // 晃动与沸腾扰动并入局部法线
      const amp = item._bubbles ? 0.03 : 0.011;
      const wobble = new THREE.Vector3(
        nLocal.x + S.tx * 0.35,
        nLocal.y,
        nLocal.z + S.tz * 0.35,
      ).normalize();
      const hc = L.bottom + Math.max(0.0008, S.level * L.height);
      S.phase += dt * (item._bubbles ? 5.5 : 1.8);
      this._writeLiquidGeometry(L, hc, wobble, S.phase, amp);
      if (item._meniscus) {
        item._meniscus.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), wobble);
        item._meniscus.position.set(0, hc, 0);
      }
    }
    L.mat.color.setRGB(S.rgb[0], S.rgb[1], S.rgb[2]);
    if (!item.reaction) {
      for (let i = 0; i < 3; i++) if (Math.abs(S.rgbTarget[i] - S.rgb[i]) < 0.002) S.rgb[i] = S.rgbTarget[i];
    }
  }

  /** 重画容器里的液体 / 固体 / 沉淀（按 contents 与 phenomena） */
  /** 指示剂变色（初中核心检验）：石蕊 / 酚酞 / 甲基橙 / 淀粉遇碘，直接改液体显色并飘字 */
  _indicatorTint(item) {
    const fs = new Set((item.contents || []).map((c) => c.formula).filter(Boolean));
    if (!fs.size) return null;
    const ACIDS = ['HCl', 'H2SO4', 'HNO3', 'CH3COOH', 'H2CO3', 'H2SO3', 'H3PO4', 'HF', 'HBr', 'HClO'];
    const BASES = ['NaOH', 'KOH', 'Ca(OH)2', 'Ba(OH)2', 'NH3·H2O', 'Mg(OH)2'];
    const acid = ACIDS.some((f) => fs.has(f));
    const base = BASES.some((f) => fs.has(f));
    let res = null;
    if (fs.has('litmus') && acid) res = { rgb: [0.85, 0.13, 0.16], name: '紫色石蕊遇酸变红' };
    else if (fs.has('litmus') && base) res = { rgb: [0.12, 0.28, 0.88], name: '紫色石蕊遇碱变蓝' };
    else if (fs.has('phenolphthalein') && base) res = { rgb: [0.94, 0.16, 0.52], name: '无色酚酞遇碱变红' };
    else if (fs.has('methylOrange') && acid) res = { rgb: [0.93, 0.2, 0.14], name: '甲基橙遇酸变红' };
    else if (fs.has('methylOrange') && base) res = { rgb: [0.96, 0.78, 0.12], name: '甲基橙遇碱变黄' };
    else if (fs.has('starch') && fs.has('I2')) res = { rgb: [0.14, 0.18, 0.62], name: '淀粉遇碘变蓝' };
    if (res) {
      const key = item.id + ':' + res.name;
      if (item._indicatorKey !== key) {
        item._indicatorKey = key;
        this._logExperiment({ kind: 'indicator', title: res.name });
        if ((item.phenomena || []).indexOf('indicator') < 0) item.phenomena = (item.phenomena || []).concat('indicator');
        if (this._floatText) this._floatText.flash(item, '指示剂变色', res.name, this);
        if (this.onToast) this.onToast(res.name);
      }
    } else if (item._indicatorKey) {
      item._indicatorKey = null;
    }
    return res;
  }

  _syncContents(item) {
    if (!item || !item.object) return;
    this._clearFx(item);
    const g = this._ensureFx(item);
    // 用未旋转局部盒做内容物基准：倾斜/倒置后液面仍按真实重力斜切，不会跟包围盒错位
    const rest = this._restBox(item);
    const box = rest || this._containerBox(item);
    if (!box) return;
    const size = box.getSize(new THREE.Vector3());
    const bottom = rest ? rest.min.y : box.min.y - item.object.position.y;
    const height = Math.max(0.004, size.y);
    const radius = Math.max(0.004, Math.min(size.x, size.z) * 0.5);
    const liquid = item.contents.filter((c) => c.kind === 'liquid');
    const solid = item.contents.filter((c) => c.kind === 'solid');
    const gas = item.contents.filter((c) => c.kind === 'gas');
    const precip = (item.phenomena || []).indexOf('precipitate') >= 0;

    // ---- 液体（PBF 粒子流体引擎；_fluid 初始化失败时降级为解析斜切几何）----
    const S = this._initLiqState(item);
    const tint = this._indicatorTint(item);
    if (liquid.length) {
      const targetLevel = liquidLevelOf(liquid, this._liquidCapacityL(item));
      S.levelTarget = targetLevel;
      S.rgbTarget = tint ? tint.rgb : mixLiquidRgb(liquid);
      if (!S.has) { S.has = true; S.level = targetLevel; S.rgb = S.rgbTarget.slice(); }
      const seg = 28;
      const pr = radius * 0.62;
      // 无色溶液：更透明、近中性白（水就是透亮的）；有色溶液保持原不透明度
      const liqOpacity = precip ? 0.88 : (liquid.some((c) => !isColorlessLiquidContent(c)) ? 0.62 : 0.36);
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(S.rgb[0], S.rgb[1], S.rgb[2]), transparent: true, opacity: liqOpacity,
        roughness: 0.15, metalness: 0.0, depthWrite: false, side: THREE.DoubleSide,
      });
        // 多层环几何：按容器轮廓分 LAYERS 层，每层半径由 _shapeProfile 决定，
        // 锥形瓶 / 圆底烧瓶 / 分液漏斗等变截面容器里的液体才能贴着内壁，不再是穿模的圆柱。
        const LAYERS = 10;
        const bodyGeo = new THREE.BufferGeometry();
        bodyGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(seg * LAYERS * 6 * 3), 3));
        const surfGeo = new THREE.BufferGeometry();
        surfGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(seg * 3 * 3), 3));
      const body = new THREE.Mesh(bodyGeo, mat);
      body.renderOrder = 12;
      body.castShadow = false;
      body.receiveShadow = false;
      body.name = 'lab-liquid';
      body.visible = false;
      g.add(body);
      const surf = new THREE.Mesh(surfGeo, mat);
      surf.renderOrder = 12;
      surf.castShadow = false;
      surf.receiveShadow = false;
      surf.name = 'lab-surface';
      surf.visible = false;
      g.add(surf);
      const men = new THREE.Mesh(
        new THREE.TorusGeometry(pr * 0.985, 0.0011, 6, 24),
        mat,
      );
      men.renderOrder = 12;
      men.castShadow = false;
      men.name = 'lab-meniscus';
      men.visible = false;
      g.add(men);
      item._meniscus = men;
        item._liquid = {
          body, surf, mat, bottom, height, radius: pr, seg, layers: LAYERS,
          profile: this._shapeProfile(item), maxR: Math.max(0.004, radius * 0.95),
        };

      // PBF 求解器只算物理（重力/压力/黏性/溢出），视觉由粒子场拟合连续液面网格，不渲染颗粒球
      const volL = this._containerVolumeL(Math.max(0.004, pr), Math.max(0.004, height));
      const massG = liquid.reduce((sum, c) => sum + (Number(c.mass) > 0 ? Number(c.mass) : 0), 0);
      try {
        if (!item._fluid) {
          const h = Math.max(0.005, Math.min(0.014, pr * 0.4));
          item._fluid = new FluidSolver({
            maxParticles: 140, h,
            viscosity: LIQUID_VISCOSITY.water,
          });
        }
        const F = item._fluid;
        F.setBounds({ radius: pr * 0.95, bottom: bottom + 0.001, top: bottom + height * 0.98 });
        F.viscosity = liquidViscosityAt(liquid, item.temperatureK);
        F.setVolume(volL * targetLevel, Math.max(0.001, volL), massG);
        item._fluidMesh = null;
        body.visible = true;
        surf.visible = true;
        men.visible = true;
        this._updateLiquid(item, 0);
      } catch (e) {
        item._fluid = null;
        item._fluidMesh = null;
        body.visible = true;
        surf.visible = true;
        men.visible = true;
        this._updateLiquid(item, 0);
      }
    } else if (S.has) {
      S.levelTarget = 0; // 液体被倒空：液面平滑降到 0
      if (item._fluid) {
        item._fluid.setVolume(0, 1, 0);
        if (item._fluidMesh) item._fluidMesh.count = 0;
      }
    }
    // ---- 固体：真实颗粒 / 块状 / 条状堆积（InstancedMesh，一类形态一次 draw）----
    const groups = [];
    for (const s of solid.slice(0, 6)) {
      const form = solidFormOf(s);
      const color = s.color || '#c8ccd4';
      let grp = groups.find((x) => x.form === form && x.color === color);
      if (!grp) { grp = { form, color, n: 0 }; groups.push(grp); }
      grp.n++;
    }
    const grains = [];
    for (const grp of groups) {
      const n = Math.min(26, grp.form === 'powder' ? 16 * grp.n : grp.form === 'strip' ? 5 * grp.n : 7 * grp.n);
      const geo = grp.form === 'powder' ? new THREE.IcosahedronGeometry(1, 0)
        : grp.form === 'strip' ? new THREE.BoxGeometry(1, 0.24, 0.24)
        : new THREE.DodecahedronGeometry(1, 0);
      const mat = new THREE.MeshStandardMaterial({
        color: grp.color, roughness: grp.form === 'powder' ? 0.92 : 0.42,
        metalness: grp.form === 'powder' ? 0.02 : 0.55,
      });
      const im = new THREE.InstancedMesh(geo, mat, n);
      im.name = 'lab-solid';
      im.castShadow = false;
      im.receiveShadow = false;
      const base = grp.form === 'powder' ? 0.0014 : grp.form === 'strip' ? 0.0045 : 0.0038;
      const data = [];
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const rr = Math.sqrt(Math.random()) * radius * 0.58;
        const sz = base * (0.7 + Math.random() * 0.6);
        const y = bottom + sz + (grp.form === 'powder' ? (i / n) * 0.004 : (i / n) * 0.008);
        data.push({
          x: Math.cos(a) * rr, y, z: Math.sin(a) * rr, sz,
          rot: new THREE.Euler(Math.random() * 3, Math.random() * 6, Math.random() * 3),
          vy: 0,
        });
      }
      im.userData = { form: grp.form, data, bottom, radius };
      g.add(im);
      grains.push(im);
    }
    // 沉淀：细絮状颗粒悬浮在液体中，逐帧缓缓下沉、随反应进度析出
    if (precip) {
      const n = 22;
      const im = new THREE.InstancedMesh(
        new THREE.IcosahedronGeometry(1, 0),
        new THREE.MeshStandardMaterial({ color: (solid[0] && solid[0].color) || '#f0f0e8', roughness: 0.95 }),
        n,
      );
      im.name = 'lab-precip';
      const liqTop = bottom + Math.max(0.008, S.level * height);
      const data = [];
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const rr = Math.sqrt(Math.random()) * radius * 0.62;
        data.push({
          x: Math.cos(a) * rr,
          y: bottom + 0.003 + Math.random() * Math.max(0.004, liqTop - bottom),
          z: Math.sin(a) * rr, sz: 0.0012 + Math.random() * 0.0015,
          rot: new THREE.Euler(Math.random() * 3, Math.random() * 6, 0),
          vy: -0.004 - Math.random() * 0.006,
        });
      }
      im.userData = { form: 'precip', data, bottom, radius };
      g.add(im);
      grains.push(im);
    }
    item._grains = grains;
    this._updateGrains(item, 0);
    // ---- 环境空气与气体密度分层 ----
    // 敞口容器里本就有空气（N2/O2/Ar/CO2，M=28.97、ρ=1.185 g/L）；
    // 通入气体后按体积排出空气，重的沉底、轻的上浮，视觉层位与真实密度一致。
    const volumeL = this._containerVolumeL(radius, height);
    const gasProj = this.gasNetwork.project(item.id);
    const airFraction = gasProj ? Math.max(0.02, Math.min(1, gasProj.airFraction))
      : Math.max(0.03, Math.min(1, 1 - gas.reduce((s, c) => s + gasVolumeL(c.formula, c.mass), 0) / volumeL));
    item.air = {
      composition: AIR_COMPOSITION, volumeL, fraction: airFraction,
      mw: AIR_MW, density: AIR_DENSITY,
      moles: airMolesOf(volumeL * airFraction),
      massG: airMassOf(volumeL * airFraction),
      parts: airCompositionMoles(volumeL * airFraction),
      pressureKPa: gasProj ? gasProj.pressureKPa : P_KPA,
    };
    // 气体分层雾直接按物理气腔各 cell 的摩尔浓度绘制：轻气浮在上、重气沉在下，
    // 倒置容器里真实分层由 GasNetwork 算出，不做脚本层位特判。
    const gases = gas.filter((c) => Number(c.mass) > 0);
    if (gases.length) {
      const qInvG = (item.object.quaternion || new THREE.Quaternion()).clone().invert();
      const nLocalG = new THREE.Vector3(0, 1, 0).applyQuaternion(qInvG);
      for (const c of gases) {
        const ga = gasAppearance(c.formula);
        const layer = gasLayer(c.formula);
        const ratio = densityRatio(c.formula) || 1;
        const rho = gasDensity(c.formula);
        const cells = c.cells && c.cells.length ? c.cells : null;
        // 物理单元：用 cell 高度与摩尔浓度直接画；无 cell 时退回按体积份额估算
        const slices = cells
          ? cells.map((s, idx) => {
            const zLo = s.zLo - item.object.position.y;
            const zHi = s.zHi - item.object.position.y;
            const vol = gasProj && gasProj.cells[idx] ? gasProj.cells[idx].volL : 0.02;
            return { yLo: zLo, yHi: zHi, conc: s.mol / Math.max(1e-5, vol) };
          })
          : [{ yLo: bottom, yHi: bottom + height, conc: c.mol / Math.max(0.01, volumeL) }];
        const profG = this._shapeProfile(item);
        const gRad = (yy) => {
          if (!profG) return radius * 0.92;
          const v = this._profileRadius(profG, yy, 0.8);
          return Math.max(0.004, Math.min(radius * 0.95, Number.isFinite(v) && v > 0 ? v : radius * 0.92));
        };
        for (const sl of slices) {
          if (!(sl.conc > 0.0002)) continue;
          const gh = Math.max(0.004, Math.min(height + 0.002, sl.yHi - sl.yLo));
          const gy = Math.max(bottom + gh * 0.5, Math.min(bottom + height - gh * 0.5, (sl.yLo + sl.yHi) * 0.5));
          const concFrac = Math.min(1, sl.conc / (airMolesOf(1) || 0.041));
          const op = ga.colored
            ? (0.12 + 0.65 * concFrac)
            : (0.015 + 0.035 * concFrac);
          const color = ga.colored ? ga.color : (c.color || ga.color);
          const mat = new THREE.MeshBasicMaterial({
            color, transparent: true, opacity: op, depthWrite: false, side: THREE.DoubleSide,
          });
          const rGTop = gRad(gy + gh * 0.5);
          const rGBot = gRad(gy - gh * 0.5);
          const m = new THREE.Mesh(
            new THREE.CylinderGeometry(rGTop, rGBot, gh, 16, 1, true), mat,
          );
          m.position.set(0, gy, 0);
          m.renderOrder = 12;
          m.castShadow = false;
          m.receiveShadow = false;
          m.name = 'lab-gas';
          m.userData = {
            formula: c.formula, layer, ratio, density: rho, share: concFrac, airFraction,
            colored: ga.colored, color, label: ga.label, opacity: op,
          };
          g.add(m);
          if (ga.colored && concFrac > 0.15) {
            const cap = new THREE.Mesh(new THREE.CircleGeometry(rGTop, 16), mat);
            cap.rotation.x = -Math.PI / 2;
            cap.position.set(0, gy + gh * 0.5, 0);
            cap.renderOrder = 12;
            cap.castShadow = false;
            cap.name = 'lab-gas-cap';
            cap.userData = m.userData;
            g.add(cap);
          }
        }
        void nLocalG;
      }
    }
    // 液面水平由 _updateLiquid 按 nLocal 斜切几何实现，这里不再旋转 mesh
  }

  /** 容器容积（升）：由可见玻璃模型的半径与高度按圆柱近似 */
  _containerVolumeL(radius, height) {
    return Math.max(0.02, Math.min(0.6, Math.PI * radius * radius * height * 1000));
  }

  /** 液体/气体共用的容器有效容积（升）：内半径按可视液柱 0.62× 玻璃半径、高度取未旋转局部盒高 */
  _liquidCapacityL(item) {
    const rest = this._restBox(item);
    if (!rest) return 0.1;
    const size = rest.getSize(new THREE.Vector3());
    const radius = Math.max(0.004, Math.min(size.x, size.z) * 0.5 * 0.62);
    const height = Math.max(0.004, size.y);
    return this._containerVolumeL(radius, height);
  }

  /** 液体超过容器有效容积的部分按比例溢出（外观此时已灌到 0.96 满刻度，与「看似没满却溢了」说再见） */
  _enforceLiquidCapacity(item) {
    if (!item || !Array.isArray(item.contents)) return 0;
    const liquids = item.contents.filter((c) => c.kind === 'liquid' && Number(c.mass) > 0);
    if (!liquids.length) return 0;
    const capML = this._liquidCapacityL(item) * 1000;
    if (!(capML > 0)) return 0;
    let total = 0;
    for (const c of liquids) total += Number(c.mass) || 0;
    if (total <= capML + 1e-6) return 0;
    const excess = total - capML;
    const keep = capML / total;
    for (const c of liquids) {
      c.mass = Math.round(c.mass * keep * 1000) / 1000;
      if (c.mw) c.mol = c.mass / c.mw;
    }
    item.contents = item.contents.filter((c) => c.kind !== 'liquid' || Number(c.mass) > 0.001);
    if ((this._capSpillToastT || 0) <= 0) {
      this._capSpillToastT = 1.6;
      if (this.onToast) this.onToast('容器已满：溢出约 ' + excess.toFixed(1) + ' g 液体');
    }
    return excess;
  }

  /** 固体颗粒沉降 + 反应中逐渐溶解 / 沉淀析出（每帧，每类一次矩阵更新） */
  _updateGrains(item, dt) {
    if (!item._grains || !item._grains.length) return;
    const r = item.reaction;
    const p = r ? r.progress : 0;
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), V = new THREE.Vector3(), S = new THREE.Vector3();
    // 重力方向变换到容器局部空间：倾斜时颗粒沿低侧滑移堆积
    const qInv = (item.object.quaternion || new THREE.Quaternion()).clone().invert();
    const gLocal = new THREE.Vector3(0, -1, 0).applyQuaternion(qInv);
    const sliding = dt > 0 && (Math.abs(gLocal.x) + Math.abs(gLocal.z) > 0.01);
    for (const im of item._grains) {
      const ud = im.userData;
      if (!ud || !ud.data) continue;
      const isPrecip = ud.form === 'precip';
      const shrink = isPrecip ? (0.25 + 0.75 * p) : (r ? Math.max(0.18, 1 - p * 0.75) : 1);
      for (let i = 0; i < ud.data.length; i++) {
        const d = ud.data[i];
        if (dt > 0) {
          const target = ud.bottom + d.sz;
          if (isPrecip) d.y = Math.max(target, d.y + d.vy * dt);
          else if (d.y > target) d.y = Math.max(target, d.y - 0.012 * dt);
          if (sliding && !isPrecip) {
            d.vx = (d.vx || 0) + gLocal.x * 0.06 * dt;
            d.vz = (d.vz || 0) + gLocal.z * 0.06 * dt;
            d.x += d.vx * dt;
            d.z += d.vz * dt;
            const lim = (ud.radius || 0.02) * 0.58;
            const rr = Math.hypot(d.x, d.z);
            if (rr > lim) {
              d.x = d.x / rr * lim;
              d.z = d.z / rr * lim;
              d.vx *= 0.3;
              d.vz *= 0.3;
            }
          }
        }
        const s = d.sz * shrink;
        if (ud.form === 'strip') S.set(s * 1.6, s, s);
        else S.setScalar(s);
        Q.setFromEuler(d.rot);
        V.set(d.x, d.y, d.z);
        M.compose(V, Q, S);
        im.setMatrixAt(i, M);
      }
      im.instanceMatrix.needsUpdate = true;
    }
  }

  /**
   * 倾斜溢出：按容器几何算临界角 tan(pitch) > (H - h) / R。
   * 细长试管可倾到 ~80° 才洒，粗烧杯约 45° 即洒；超过临界角后液体按重力连续流出，
   * 倾角 > 60° 时固体颗粒向低侧滑出。倒置（>=165°）由 _applyPose 一次性清空。
   */
  _updateSpill(item, dt) {
    if (!(dt > 0) || !Array.isArray(item.contents)) return;
    const pitch = item.pose ? item.pose.pitch : (item.tiltDeg || 0);
    if (pitch < 20 || pitch >= 165) return;
    const rest = this._restBox(item);
    if (!rest) return;
    const H = Math.max(0.01, rest.max.y - rest.min.y);
    const R = Math.max(0.004, Math.min(rest.max.x - rest.min.x, rest.max.z - rest.min.z) * 0.5 * 0.62);
    const S = this._initLiqState(item);
    const liquids = item.contents.filter((c) => c.kind === 'liquid' && Number(c.mass) > 0);
    const solids = item.contents.filter((c) => c.kind === 'solid' && Number(c.mass) > 0);
    let changed = false;
    if (liquids.length && S.level > 0.001) {
      const h = S.level * H;
      const over = Math.tan(pitch * DEG) - (H - h) / R;
      if (over > 0) {
        const drain = Math.min(0.55, over * 1.1 * dt);
        for (const c of liquids) c.mass *= (1 - drain);
        const total = liquids.reduce((s, c) => s + c.mass, 0);
        if (total < 0.0005) {
          item.contents = item.contents.filter((c) => c.kind !== 'liquid');
          S.levelTarget = 0;
        } else {
          S.levelTarget = Math.max(0, S.levelTarget * (1 - drain));
        }
        changed = true;
        this._spillToastT = Math.max(0, (this._spillToastT || 0) - dt);
        if (this._spillToastT <= 0) {
          this._spillToastT = 1.5;
          if (this.onToast) this.onToast('倾斜溢出：液体从瓶口流出（倾角 ' + Math.round(pitch) + '°）');
        }
      }
    }
    if (solids.length && pitch > 60) {
      const rate = Math.min(0.6, (pitch - 60) * 0.012 * dt);
      for (const c of solids) c.mass *= (1 - rate);
      const total = solids.reduce((s, c) => s + c.mass, 0);
      if (total < 0.0005) item.contents = item.contents.filter((c) => c.kind !== 'solid');
      changed = true;
      this._solidSpillToastT = Math.max(0, (this._solidSpillToastT || 0) - dt);
      if (this._solidSpillToastT <= 0 && pitch > 75) {
        this._solidSpillToastT = 1.5;
        if (this.onToast) this.onToast('固体颗粒沿低侧滑出容器');
      }
    }
    this._solidSpillToastT = Math.max(0, (this._solidSpillToastT || 0) - dt);
    if (changed) {
      item._spillSyncT = (item._spillSyncT || 0) + dt;
      if (item._spillSyncT >= 0.25 || !item.contents.some((c) => c.kind === 'liquid' || c.kind === 'solid')) {
        item._spillSyncT = 0;
        this._syncContents(item);
      }
    }
  }

  /** 气体密度演化：比空气轻的气体从正放容器上口逸出，敞口容器中的重气体缓慢与空气交换 */
  /**
   * 把物理气腔的真实分层摩尔数投影回 item.contents（气体展示/反应/飘字唯一读取口）。
   * 只投影非空气组分；空气留在 GasNetwork 里作为背景与浮力参照。
   */
  _projectGas(item) {
    const proj = this.gasNetwork.project(item.id);
    if (!proj) return false;
    const airRatio = {};
    for (const a of AIR_COMPOSITION) airRatio[a.formula] = a.ratio;
    const prev = (item.contents || []).filter((c) => c.kind === 'gas');
    const n = proj.mol || {};
    let totalMol = 0;
    for (const k in n) totalMol += n[k] || 0;
    // 空气自身成分（N2/O2/Ar/CO2）默认算背景空气；只有「明显富集」（用不参与反应的 Ar 做示踪扣掉
    // 空气本底）才作为收集/生成的气体计入 contents —— 否则集气瓶里的 CO2、O2 永远不可见，
    // 也没法和石灰水/氢氧化钠溶液反应。
    const airMol = airRatio.Ar > 0 ? (n.Ar || 0) / airRatio.Ar : 0;
    let maxDiff = 0;
    const next = [];
    for (const [formula, mass] of Object.entries(proj.mass)) {
      if (!(mass > 0.0004)) continue;
      let molUse = n[formula] || 0;
      if (Object.prototype.hasOwnProperty.call(airRatio, formula)) {
        const excess = (n[formula] || 0) - airMol * airRatio[formula];
        const frac = totalMol > 0 ? excess / totalMol : 0;
        const need = formula === 'O2' ? 0.06 : formula === 'CO2' ? 0.02 : 0.5;
        if (!(excess > 1e-4 && frac > need)) continue;
        molUse = excess;
      }
      const ga = gasAppearance(formula);
      const mw = formulaMw(formula) || 1;
      const shownMass = molUse > 0 ? molUse * mw : mass;
      const cells = proj.cells.map((c) => ({
        zLo: c.zLo, zHi: c.zHi, mol: c.n[formula] || 0,
      }));
      const old = prev.find((c) => c.formula === formula);
      maxDiff = Math.max(maxDiff, Math.abs(shownMass - (old ? old.mass : 0)));
      next.push({
        id: 'gas_' + formula, name: ga.known ? ga.name : formula, formula,
        kind: 'gas', color: ga.color, mass: shownMass, mw, mol: molUse,
        density: gasDensity(formula), ratio: densityRatio(formula), layer: gasLayer(formula),
        cells,
      });
    }
    for (const o of prev) maxDiff = Math.max(maxDiff, o.mass);
    item.air = { fraction: proj.airFraction, pressureKPa: proj.pressureKPa, volumeL: proj.volumeL };
    const solids = (item.contents || []).filter((c) => c.kind !== 'gas');
    item.contents = solids.concat(next);
    return maxDiff > 0.0005;
  }

  /** 比热容加热 + 六相变：热量来自火焰/面板/反应焓，散热按牛顿冷却 */
  _updateThermal(item, dt) {
    if (!GAS_COMPONENT_TYPES.has(item.name) || !(dt > 0)) return;
    if (item.name === 'gas_bag') {
      const comp = this.gasNetwork.get(item.id);
      if (item._bagReleaseT > 0) {
        item._bagReleaseT = Math.max(0, item._bagReleaseT - dt);
        if (comp) comp.setTemperature(340); // 挤压气囊 → 等效升温增压，气体按真实压差外流
      } else if (comp) {
        comp.setTemperature(item.temperatureK != null ? item.temperatureK : T_AMBIENT);
      }
      return;
    }
    if (!CONTAINERS.has(item.name)) return;
    // 性能：没火源、已是室温、没有待释放的反应热 → 这一帧什么都不用算（桌上大多数容器属于这种）
    const atAmbient = Math.abs((Number(item.temperatureK) || T_AMBIENT) - T_AMBIENT) < 0.05;
    if (atAmbient && !item.panelHeat && !item._reactionHeatJ && !this._anyFlame) return;
    let powerW = 0;
    if (this._anyFlame) {
      for (const p of this._flames) {
        const dx = p.object.position.x - item.object.position.x, dz = p.object.position.z - item.object.position.z;
        if (dx * dx + dz * dz <= 0.18 * 0.18) powerW += p.name === 'alcohol_burner' ? 42 : 140; // 酒精灯 120 W × 0.35 / 本生灯 350 W × 0.40
      }
    }
    if (item.panelHeat) powerW += 42;
    const areaCm2 = item.name === 'test_tube' ? 26 : 60;
    const lossW = coolingPower(item.temperatureK, areaCm2);
    // 热学时间加速：真实酒精灯把 100 mL 水烧开要十几分钟，游戏里用 6 倍热学时钟（≈ 3 min 烧开、关火 ≈ 1 min 明显变凉）。
    // 功率、热容、潜热全部按真实值算，只是 dt 放大 —— 沸点、汽化量、散热趋势都不变。
    const hdt = dt * THERMO_TIME_SCALE;
    let Q = (powerW - lossW) * hdt;
    // 敞口容器里热水的水面蒸发带走潜热（真实烧杯凉得快的主因）：
    // 蒸发通量按相对湿度差估算（~ 2.5e-8 kg/(m²·s·Pa) × 水汽压差），100 ℃ 时约 0.03 g/s
    const liq = (item.contents || []).filter((c) => c.kind === 'liquid' && Number(c.mass) > 0);
    const comp0 = this.gasNetwork.get(item.id);
    if (liq.length && comp0 && !comp0.sealed) {
      const pSat = 610.78 * Math.exp(17.27 * (item.temperatureK - 273.15) / (item.temperatureK - 35.85)); // Pa，Magnus 公式
      const mRate = Math.max(0, 2.5e-8 * pSat * (areaCm2 * 0.35 * 1e-4)) * hdt; // kg
      if (mRate > 0) {
        const evap = this._evaporateLiquids(item, mRate * 1000, item.temperatureK);
        if (evap > 0) Q -= evap * 2257; // 汽化潜热 2257 J/g
      }
    }
    if (item._reactionHeatJ) {
      const d = Math.min(Math.abs(item._reactionHeatJ), Math.abs(Q) + 200 * hdt);
      const sign = Math.sign(item._reactionHeatJ);
      Q += sign * d;
      item._reactionHeatJ -= sign * d;
      if (Math.abs(item._reactionHeatJ) < 0.1) item._reactionHeatJ = 0;
    }
    const res = stepThermal(item, Q, hdt, { extraC: 25, maxT: 900 });
    if (item._fluid) {
      item._fluid.viscosity = liquidViscosityAt(item.contents.filter((c) => c.kind === 'liquid'), item.temperatureK);
    }
    this._releasePendingGas(item, dt);
    const comp = this.gasNetwork.get(item.id);
    if (comp) {
      comp.setTemperature(item.temperatureK);
      // 冒泡 / 正在产气的容器：气相被气泡搅动，气网按混合处理（不做浮力分层）
      item._mixT = Math.max(0, (item._mixT || 0) - dt);
      comp.mixing = item._mixT > 0 || !!item._bubbles || !!(item.reaction && item.reaction.gases && item.reaction.gases.length && item.reaction.progress < 1);
      // 受热膨胀：封闭容器 P=nRT/V 随温度上升，超过阈值把橡胶塞顶飞（压强按真实摩尔数与温度算）。
      // 接着导管 / 其它容器时不顶塞：气体有去处，会沿管路流走（发生装置的正常工作方式）
      if (comp.sealed && comp.pressure() > STOPPER_POP_ATM && !this._hasGasOutlet(item)) {
        const stoppers = this.placed.filter((p) => p.assembled && p.assembled.hostId === item.id && p.assembled.role === 'stopper');
        if (stoppers.length) this._popStopper(item, comp, stoppers, comp.pressure());
      }
    }
    const box = this._containerBox(item);
    const mouthZ = box ? box.max.y : item.y + 0.1;
    for (const ev of res.events) {
      const mw = formulaMw(ev.formula) || 1;
      const mol = ev.mass / mw;
      if (ev.type === '汽化' || ev.type === '升华') {
        this.gasNetwork.inject(item.id, ev.formula, mol, mouthZ);
      } else if ((ev.type === '液化' || ev.type === '凝华') && comp) {
        const got = this.gasNetwork.extract(item.id, ev.formula, mol);
        this.gasNetwork._recordFlow(item.id, item.id, ev.formula, got, ev.type);
      }
      const name = ev.name || describeAppearance(ev.formula).name || ev.formula;
      const txt = name + ' · ' + ev.type + '（' + ev.T.toFixed(1) + ' K）';
      if (this._floatText) this._floatText.flash(item, txt, '相变 · ' + ev.type.toUpperCase(), this);
      if (this.onToast) this.onToast(txt);
      this._logExperiment({ kind: 'phase', title: ev.type + ' ' + ev.formula, phaseKind: ev.type, formula: ev.formula, T: ev.T, mass: ev.mass });
    }
    if (res.events.length) this._syncContents(item);
  }

  /**
   * 封闭容器受热膨胀顶飞橡胶塞：脱离装配、挪到旁边桌面，气腔变回敞口让膨胀气体冲出。
   * 压强由理想气体 P = nRT/V 得到（comp.pressure() 返回 atm）。
   */
  _popStopper(host, comp, stoppers, P) {
    const T = Number(host && host.temperatureK) > 0 ? host.temperatureK : T_AMBIENT;
    let popped = 0;
    for (const s of (stoppers || [])) {
      if (!s || !s.assembled) continue;
      const ok = this._detachToTable(s);
      if (!ok) {
        // 桌面找不到空位也要脱离，避免塞子继续封着口
        s.assembled = null;
        s._mountRoll = 0;
        s._keepBase = false;
        s._clampPivot = null;
        this.rebakeItem(s);
      }
      popped++;
    }
    if (comp) comp.sealed = false;
    this.recomputeGasTopology();
    const kpa = Math.max(0, Math.round((P || 0) * 101.325));
    if (popped) {
      if (this._floatText) this._floatText.flash(host, '顶飞橡胶塞', '瓶内 ' + kpa + ' kPa', this);
      if (this.onToast) this.onToast('气体受热膨胀：瓶内压强 ' + kpa + ' kPa（' + T.toFixed(0) + ' K），顶飞橡胶塞、气体冲出');
      playLabStopperPop();
      this._logExperiment({ kind: 'thermal', title: '受热膨胀顶塞', formula: 'P', T, pressureKPa: kpa });
    }
    return popped;
  }

  /** 敞口容器水面蒸发：只抽走水（溶剂），溶质留在溶液里浓缩；返回实际蒸发的克数 */
  _evaporateLiquids(item, massG, T) {
    const water = (item.contents || []).filter((c) => c.kind === 'liquid' && c.formula === 'H2O' && Number(c.mass) > 1e-6);
    if (!water.length || !(massG > 0)) return 0;
    let took = 0;
    for (const c of water) {
      const d = Math.min(Number(c.mass), massG * Number(c.mass) / water.reduce((s, x) => s + Number(x.mass), 0));
      if (!(d > 0)) continue;
      c.mass -= d; c.mol = c.mw ? c.mass / c.mw : null;
      took += d;
    }
    if (took > 0) {
      item.contents = item.contents.filter((c) => !(c.kind === 'liquid' && c.formula === 'H2O') || c.mass > 1e-6);
      const box = this._containerBox(item);
      this.gasNetwork.inject(item.id, 'H2O', took / 18, box ? box.max.y - 0.005 : item.y);
    }
    return took;
  }

  /**
   * 温度计示数：插在容器里的读容器体系温度（T_AMBIENT 起步，玻璃泡热惯性一阶趋近，τ≈0.4 s）；
   * 没插进任何容器（放桌上 / 夹在铁架台上空着）读室温。示数同步驱动红色液柱高度与顶部读数标签。
   */
  _updateThermometers(dt) {
    if (!Array.isArray(this.placed)) return;
    const k = Math.min(1, Math.max(0, dt) * 2.5);
    for (const item of this.placed) {
      if (!item || item.name !== 'thermometer') continue;
      const host = item.assembled && item.assembled.role === 'inside'
        ? this.placed.find((p) => p.id === item.assembled.hostId && p !== item) : null;
      const target = host && Number.isFinite(host.temperatureK) ? host.temperatureK : T_AMBIENT;
      const cur = Number.isFinite(item.temperatureK) ? item.temperatureK : T_AMBIENT;
      const next = cur + (target - cur) * k;
      item.temperatureK = next;
      this._syncThermometerVisual(item, next);
    }
  }

  /**
   * 量器读数：量筒 / 容量瓶 / 移液管 / 滴定管里液体的体积（mL）。
   * 按内容物质量 ÷ 密度估算（水溶液 ≈ 1 g/mL，乙醇 0.79、CCl₄ 1.59 等按 LIQUID_DENSITY）。
   */
  volumeReadingOf(item) {
    if (!item || !Array.isArray(item.contents)) return null;
    let mL = 0;
    for (const c of item.contents) {
      if (!c || c.kind !== 'liquid' || !(Number(c.mass) > 0)) continue;
      mL += Number(c.mass) / (LIQUID_DENSITY[c.formula] || 1);
    }
    return mL;
  }

  /** 量筒 / 容量瓶顶部读数标签：体积变化 ≥ 0.5 mL 才重绘 canvas（性能） */
  _syncVolumeLabels() {
    for (const item of this.placed) {
      const cap = VOLUME_LABEL[item.name];
      if (!cap) continue;
      const mL = this.volumeReadingOf(item);
      if (mL == null) continue;
      let tag = item._volTag;
      if (!tag) {
        const cv = document.createElement('canvas');
        cv.width = 160; cv.height = 60;
        const tex = new THREE.CanvasTexture(cv);
        tex.colorSpace = THREE.SRGBColorSpace;
        const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
        const sp = new THREE.Sprite(mat);
        sp.scale.set(0.07, 0.026, 1);
        sp.renderOrder = 60;
        item.object.add(sp);
        tag = item._volTag = { cv, ctx: cv.getContext('2d'), tex, sp, last: null };
      }
      const shown = Math.round(mL * 2) / 2;
      const box = this._itemBox(item.object);
      if (box) {
        const top = item.object.worldToLocal(new THREE.Vector3((box.min.x + box.max.x) * 0.5, box.max.y, (box.min.z + box.max.z) * 0.5));
        tag.sp.position.set(top.x, top.y + 0.018, top.z);
      }
      tag.sp.visible = mL > 0.2;
      if (shown === tag.last) continue;
      tag.last = shown;
      const ctx = tag.ctx, W = tag.cv.width, H = tag.cv.height;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(16, 22, 28, 0.86)';
      ctx.beginPath(); ctx.roundRect(4, 4, W - 8, H - 8, 14); ctx.fill();
      ctx.lineWidth = 3; ctx.strokeStyle = '#4fd1c5'; ctx.stroke();
      ctx.fillStyle = '#eaf6f4';
      ctx.font = 'bold 30px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const over = cap.max && mL > cap.max;
      ctx.fillStyle = over ? '#ff9d7a' : '#eaf6f4';
      ctx.fillText(shown.toFixed(1) + ' mL' + (over ? ' ⚠超出量程' : ''), W / 2, H / 2 + 1);
      tag.tex.needsUpdate = true;
    }
  }

  /** 温度计外观：红色液柱按 0~100℃ 线性升降；顶部标签按 0.05℃ 阈值重绘，避免每帧重画 canvas */
  _syncThermometerVisual(item, T) {
    const th = item && item.object && item.object.userData && item.object.userData.thermo;
    if (!th || !(Number.isFinite(T))) return;
    const G = THERMO_GEO;
    const c = T - 273.15;
    const frac = Math.max(-0.06, Math.min(1, c / 100));
    const h = Math.max(G.colMin, 0.017 + frac * G.span);
    if (th.column && Math.abs(th.column.scale.y - h) > 1e-4) th.column.scale.y = h;
    const shown = Math.round(c * 20) / 20; // 0.05℃ 粒度
    if (shown === th.lastC) return;
    th.lastC = shown;
    const ctx = th.readCtx, cv = th.readCanvas;
    if (!ctx || !cv) return;
    const W = cv.width, H = cv.height;
    const txt = c.toFixed(1) + ' ℃';
    ctx.clearRect(0, 0, W, H);
    // 圆角底
    const r = 18;
    ctx.beginPath();
    ctx.moveTo(r + 4, 4); ctx.lineTo(W - r - 4, 4); ctx.arcTo(W - 4, 4, W - 4, r + 4, r);
    ctx.lineTo(W - 4, H - r - 4); ctx.arcTo(W - 4, H - 4, W - r - 4, H - 4, r);
    ctx.lineTo(r + 4, H - 4); ctx.arcTo(4, H - 4, 4, H - r - 4, r);
    ctx.lineTo(4, r + 4); ctx.arcTo(4, 4, r + 4, 4, r);
    ctx.closePath();
    ctx.fillStyle = 'rgba(16, 22, 28, 0.86)'; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = '#4fd1c5'; ctx.stroke();
    ctx.fillStyle = c > 60 ? '#ff9d7a' : '#eaf6f4';
    ctx.font = 'bold 46px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(txt, W / 2, H / 2 + 2);
    if (th.readTex) th.readTex.needsUpdate = true;
  }

  /** 查看温度计：返回当前示数与测量来源（插在哪个容器里 / 空置测室温） */
  readThermometer(item) {
    if (!item || item.name !== 'thermometer') return null;
    const T = Number.isFinite(item.temperatureK) ? item.temperatureK : T_AMBIENT;
    const host = item.assembled && item.assembled.role === 'inside'
      ? this.placed.find((p) => p.id === item.assembled.hostId && p !== item) : null;
    let source = '室温（未插入容器）';
    let inLiquid = false;
    if (host) {
      inLiquid = (host.contents || []).some((c) => c.kind === 'liquid');
      source = '插入' + (LABELS_HINT.get(host.name) || host.name) + (inLiquid ? ' 的液体中' : ' 中（容器内暂无液体，测的是容器内气氛）');
    } else if (item.assembled && item.assembled.role === 'clamp') {
      source = '夹在铁架台上（未接触待测物，读室温）';
    }
    const c = T - 273.15;
    if (c > 100) source += '；已超出量程 0~100 ℃（液柱满格）';
    else if (c < 0) source += '；低于 0 ℃（液柱落底）';
    return { kelvin: T, celsius: c, source, inLiquid, hostName: host ? host.name : null };
  }

  /** 3D 流向提示：跨器件显著流动时在容器上方闪现流向，节流避免刷屏 */
  _updateFlowArrows(dt) {
    const evs = this.gasNetwork.drainFlowEvents(); // 节流期间也必须清空，否则事件数组无限增长
    this._flowArrowT = Math.max(0, this._flowArrowT - dt);
    if (this._flowArrowT > 0) return;
    const strong = evs.filter((e) => e.mol > 0.0004 && e.mechanism === '压差输运' && e.from !== e.to);
    if (!strong.length || !this._floatText) return;
    const labelOf = (id) => {
      const p = this.placed.find((x) => x.id === id);
      if (p) return LABELS_HINT.get(p.name) || p.name;
      return id === 'air' ? '空气' : '外界';
    };
    const e = strong[strong.length - 1];
    const target = this.placed.find((p) => p.id === e.to);
    if (target) {
      const app = describeAppearance(e.formula);
      this._floatText.flash(target,
        (app.known ? app.name : e.formula) + ' 流入',
        labelOf(e.from) + ' → ' + labelOf(e.to), this);
    }
    this._flowArrowT = 1.2;
  }

  // =========================================================================
  // 火柴：划燃 / 置于试管口点燃逸出气体 / 丢入容器引燃
  // =========================================================================
  /** 点燃或熄灭一根火柴（火苗挂在 lab-flame 组下，不计入仪器包围盒） */
  _setMatchLit(item, on) {
    if (!item || item.name !== 'match') return false;
    if (!on) {
      if (item.flame && item.object) item.object.remove(item.flame);
      item.flame = null;
      item.lit = false;
      return true;
    }
    if (item.flame) { item.lit = true; return true; }
    const g = new THREE.Group();
    g.name = 'lab-flame';
    const outer = new THREE.Mesh(
      new THREE.ConeGeometry(0.006, 0.022, 10, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffa63a, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }),
    );
    outer.position.y = 0.011;
    const core = new THREE.Mesh(
      new THREE.ConeGeometry(0.003, 0.012, 8, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x9fdcff, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide }),
    );
    core.position.y = 0.006;
    g.add(outer, core);
    g.position.set(0, MATCH_TIP_Y, 0);
    // 倒置时（火柴头朝下）反向旋转火苗，让火苗仍朝上燃烧
    if (item.object && item.object.quaternion) g.quaternion.copy(item.object.quaternion).invert();
    item.object.add(g);
    item.flame = g;
    item.lit = true;
    return true;
  }

  /** 火柴距容器口的高度（米）；不是火柴返回 null */
  matchGapOf(item) {
    if (!item || item.name !== 'match') return null;
    return Number.isFinite(item.matchGap) ? item.matchGap : MATCH_TOP_GAP;
  }

  /** 导气管当前拉长量（米，0 = 模型原长） */
  tubeStretchOf(item) {
    if (!item || item.name !== 'delivery_tube') return null;
    const v = Number(item.tubeLen);
    return Number.isFinite(v) ? Math.max(0, Math.min(TUBE_STRETCH_MAX, v)) : 0;
  }

  /**
   * 拉长 / 缩短导气管（NB 实验室式）：长端沿局部 -X 延长 len 米，管口（tubeIn）随之移动。
   * 视觉上在长端末尾接一段同材质玻璃细管（lab-tube-ext），原弯管网格不缩放变形。
   * 返回 { ok, len }。
   */
  setTubeStretch(item, len) {
    if (!item || item.name !== 'delivery_tube' || !item.object) return { ok: false };
    const v = Math.max(0, Math.min(TUBE_STRETCH_MAX, Number(len) || 0));
    item.tubeLen = v;
    let ext = item.object.getObjectByName('lab-tube-ext');
    if (v > 1e-4) {
      if (!ext) {
        let srcMat = null;
        item.object.traverse((o) => { if (!srcMat && o.isMesh && o.material && o.material.isMeshStandardMaterial) srcMat = o.material; });
        const geo = new THREE.CylinderGeometry(0.004, 0.004, 1, 10, 1, true);
        geo.rotateZ(Math.PI / 2); // 轴向 → 局部 X
        const mat = srcMat ? srcMat.clone() : new THREE.MeshStandardMaterial({
          color: 0xdfeef2, roughness: 0.08, metalness: 0, transparent: true, opacity: 0.45, depthWrite: false,
        });
        ext = new THREE.Mesh(geo, mat);
        ext.name = 'lab-tube-ext';
        ext.userData.proc = true;
        ext.renderOrder = 11;
        item.object.add(ext);
      }
      ext.visible = true;
      ext.scale.set(v, 1, 1);
      ext.position.set(-TUBE_BASE_LEN - v * 0.5, 0.005, 0);
    } else if (ext) {
      ext.visible = false;
    }
    item.object.updateMatrixWorld(true);
    this.rebakeItem(item);
    this.recomputeGasTopology();
    return { ok: true, len: v };
  }

  /** 导气管尖端到某容器封闭端（正放瓶底 / 倒置瓶顶）还差多少米；不在容器口正上方返回 null */
  tubeReachGap(item, jar) {
    if (!item || item.name !== 'delivery_tube' || !jar) return null;
    const tip = this.portsOf(item).find((p) => p.type === 'tubeIn');
    const mp = this.portsOf(jar).find((p) => p.type === 'mouth');
    if (!tip || !mp) return null;
    return Math.hypot(tip.pos.x - mp.pos.x, tip.pos.z - mp.pos.z) < 0.012 ? tip.pos.y - mp.pos.y : null; // >0：管口悬在瓶口上方，差这么多才伸进瓶
  }

  /**
   * 设置倒置在容器口的火柴高度（米，连续值）：供鼠标平滑拖动与档位步进共用。
   * 返回 { ok, gap, changed, clamped } 或 { ok:false, reason }。
   */
  setMatchGap(item, gap) {
    if (!item || item.name !== 'match' || !item.assembled || item.assembled.role !== 'onTop') {
      return { ok: false, reason: '只有倒置在容器口的火柴才能调高度' };
    }
    const host = this.placed.find((p) => p.id === item.assembled.hostId);
    if (!host) return { ok: false, reason: '容器已不在' };
    const cur = this.matchGapOf(item);
    const g = Number(gap);
    if (!Number.isFinite(g)) return { ok: true, gap: cur, changed: false, clamped: false };
    const next = Math.max(MATCH_GAP_MIN, Math.min(MATCH_GAP_MAX, Math.round(g * 1e4) / 1e4));
    const atEdge = next <= MATCH_GAP_MIN + 1e-6 || next >= MATCH_GAP_MAX - 1e-6;
    if (Math.abs(next - cur) < 1e-6) {
      return { ok: true, gap: cur, changed: false, clamped: atEdge };
    }
    item.matchGap = next;
    const pose = this._attachPose(host, 'match', 'onTop', item);
    if (!pose) {
      item.matchGap = cur;
      return { ok: false, reason: '无法重新定位火柴' };
    }
    item._keepBase = true;
    item._poseBaseX = pose.x; item._poseBaseY = pose.y; item._poseBaseZ = pose.z;
    if (!item.pose) item.pose = { pitch: 180, yaw: 0 };
    item.pose.pitch = 180;
    this._applyPose(item, { keepContents: true });
    return { ok: true, gap: next, changed: true, clamped: atEdge };
  }

  /**
   * 调倒置在容器口的火柴高度：dir > 0 抬高，dir < 0 降低，一档 MATCH_GAP_STEP。
   * 返回 { ok, gap, changed, clamped } 或 { ok:false, reason }。
   */
  stepMatchHeight(item, dir) {
    if (!item || item.name !== 'match' || !item.assembled || item.assembled.role !== 'onTop') {
      return { ok: false, reason: '只有倒置在容器口的火柴才能调高度' };
    }
    const cur = this.matchGapOf(item);
    return this.setMatchGap(item, cur + (dir >= 0 ? 1 : -1) * MATCH_GAP_STEP);
  }

  /** 划燃火柴（对准火柴盒摩擦条 / 空手按 E） */
  strikeMatch(item) {
    if (!item || item.name !== 'match') return false;
    this._setMatchLit(item, true);
    playLabMatchStrike();
    if (this.onToast) this.onToast('火柴已划燃：可移到酒精灯点火、置于试管口，或丢入容器');
    return true;
  }

  /**
   * 点燃容器口 / 容器内的可燃气体：
   * - 火焰颜色随气体种类（H2 淡蓝 / CH4 淡蓝 / CO 蓝 / C2H2 橙白 / NH3 淡绿…）
   * - 气体不纯（混有空气）且在爆炸极限内 → 爆鸣/爆炸（boom + 颜色闪光 + 声音）
   * - 过浓（超出爆炸上限，如纯 H2 在瓶口）→ 安静燃烧（颜色火苗 + 呼的一声）
   * - 过稀（低于爆炸下限）→ 点不着
   * 按真实摩尔数消耗燃料与氧气、生成氧化产物。不做按容器名特判。
   */
  igniteContainer(item, opts = {}) {
    if (!item || !this.gasNetwork || !this.gasNetwork.get(item.id)) return null;
    const comp = this.gasNetwork.get(item.id);
    // 瓶口塞着橡胶塞：外面瓶口/塞子上的火柴火焰接触不到容器内气体，不能点燃里面（先取下塞子）
    const hasStopper = this.placed.some((p) => p.assembled && p.assembled.hostId === item.id && p.assembled.role === 'stopper');
    if (hasStopper || comp.sealed) {
      if (!item._sealedToastAt || this._simT - item._sealedToastAt > 3) {
        item._sealedToastAt = this._simT;
        if (this.onToast) this.onToast('瓶口塞着橡胶塞，火柴点不到容器里的气体（先取下塞子）');
      }
      return { quenched: true, blocked: true, sealed: true };
    }
    const analysis = analyzeCombustion(comp.composition());
    if (!analysis) return null;
    // 自动点火（置于瓶口的火柴每 0.4 s 扫描）加冷却：一次点燃/爆鸣后 1.2 s 内不重复触发，
    // 避免同一团气体先播爆炸声、紧接着又被判成安静燃烧（文案与音效打架）
    if (opts.source === 'matchMouth' && this._simT < (item._igniteCooldownUntil || -1)) return null;
    if (analysis.tooLean) {
      // 低于爆炸下限：点不着。0.4s 扫描会反复调用，这里做 3s 提示节流
      if (!item._leanToastAt || this._simT - item._leanToastAt > 3) {
        item._leanToastAt = this._simT;
        const names = analysis.names.join(' + ');
        if (this.onToast) this.onToast(names + ' 浓度太低（低于爆炸下限），点不着');
        this._ensureFloatText();
        if (this._floatText) this._floatText.flash(item, '点不着', '浓度低于爆炸下限', this);
      }
      return { quenched: true, tooLean: true };
    }
    const { o2Need, heatJ, products } = combustionProducts(analysis.fuels);
    this._ensureFloatText();
    const labels = analysis.fuels.map((f) => f.info.name).join('、');
    const names = analysis.names.join(' + ');
    const flame = analysis.flame;
    if (analysis.explosive) {
      // 爆炸强度按放热量分档：小试管微爆只是「噗」一声，大瓶混气是重爆
      item._igniteCooldownUntil = this._simT + 1.2;
      const strength = Math.max(0.35, Math.min(1.6, 0.35 + Math.sqrt(heatJ) / 40));
      // 试管里的小爆也是爆：烟环/爆炸光/点光齐出，强度与尺度随放热量缩放（strength 已做下限 0.4）
      const fx = ['boom', 'flash'];
      // 真实消耗：抽掉全部可燃气体 + 按化学计量抽氧气 + 生成氧化产物
      for (const f of analysis.fuels) {
        this.gasNetwork.extract(item.id, f.formula, f.mol);
        this.gasNetwork._recordFlow(item.id, item.id, f.formula, f.mol, '爆鸣氧化');
      }
      const o2Avail = comp.composition().O2 || 0;
      const o2Used = this.gasNetwork.extract(item.id, 'O2', Math.min(o2Avail, o2Need));
      if (o2Used > 1e-7) this.gasNetwork._recordFlow(item.id, item.id, 'O2', o2Used, '助燃消耗');
      for (const p of products) {
        if (p.mol > 1e-8) this.gasNetwork.inject(item.id, p.formula, p.mol, comp.portZ);
      }
      item._reactionHeatJ = (item._reactionHeatJ || 0) + heatJ;
      this._spawnPhenomenaFx(item, fx, { color: flame.color, inner: flame.inner, strength });
      if (flame.smoke) this._spawnSmoke(item);
      playLabExplosion(strength);
      const why = analysis.impure ? '气体不纯（混有空气） · ' : '';
      if (this._floatText) this._floatText.flash(item, names + ' 爆鸣', why + flame.name, this);
      if (this.onToast) this.onToast((analysis.impure ? '气体不纯（混有空气）：' : '') + labels + ' 在爆炸极限内爆鸣！' + flame.name);
      this._logExperiment({
        kind: 'ignition', formulas: analysis.names, mol: analysis.fuelMol,
        violent: true, explosive: true, impure: analysis.impure, flame: flame.name, heatJ,
      });
      return {
        fuelMol: analysis.fuelMol, burned: analysis.fuels.map((f) => ({ formula: f.formula, mol: f.mol })),
        violent: true, explosive: true, impure: analysis.impure, flame, fx, strength, heatJ,
      };
    }
    // 非爆炸：瓶口安静燃烧（纯气体超出爆炸上限，或没有足够助燃气）
    item._igniteCooldownUntil = this._simT + 0.9;
    for (const f of analysis.fuels) {
      this.gasNetwork.extract(item.id, f.formula, f.mol);
      this.gasNetwork._recordFlow(item.id, item.id, f.formula, f.mol, '燃烧氧化');
    }
    const o2Avail = comp.composition().O2 || 0;
    const o2Used = this.gasNetwork.extract(item.id, 'O2', Math.min(o2Avail, o2Need));
    if (o2Used > 1e-7) this.gasNetwork._recordFlow(item.id, item.id, 'O2', o2Used, '助燃消耗');
    for (const p of products) {
      if (p.mol > 1e-8) this.gasNetwork.inject(item.id, p.formula, p.mol, comp.portZ);
    }
    item._reactionHeatJ = (item._reactionHeatJ || 0) + heatJ;
    const dur = Math.max(1.4, Math.min(3.2, 1.2 + analysis.fuelMol * 600));
    this._spawnGasFlame(item, flame, { duration: dur });
    if (flame.smoke) this._spawnSmoke(item);
    playLabGasIgnite({ duration: Math.max(0.25, Math.min(0.55, 0.25 + analysis.fuelMol * 120)) });
    if (this._floatText) this._floatText.flash(item, names + ' 安静燃烧', flame.name, this);
    if (this.onToast) {
      const extra = analysis.overRich ? '（气体过浓，超出爆炸上限，在瓶口燃烧）'
        : (analysis.richO2 ? '（在纯氧中燃烧）' : '（在瓶口与空气接触燃烧）');
      this.onToast(labels + ' 安静燃烧：' + flame.name + extra);
    }
    this._logExperiment({
      kind: 'ignition', formulas: analysis.names, mol: analysis.fuelMol,
      violent: false, explosive: false, impure: analysis.impure, flame: flame.name, heatJ,
    });
    return {
      fuelMol: analysis.fuelMol, burned: analysis.fuels.map((f) => ({ formula: f.formula, mol: f.mol })),
      violent: false, explosive: false, impure: analysis.impure, flame, fx: ['gasflame'], heatJ,
      overRich: analysis.overRich,
    };
  }

  /** 把点燃的火柴丢入容器：引燃可燃气体 / 点燃可燃固体 / 只留火星 */
  dropMatchInto(matchItem, container) {
    if (!container || !CONTAINERS.has(container.name)) return null;
    if (matchItem && matchItem.name === 'match' && !matchItem.lit) this._setMatchLit(matchItem, true);
    const res = this.igniteContainer(container, { source: 'match' });
    const solids = (container.contents || []).filter((c) => c.kind === 'solid');
    const flammableSolid = solids.find((c) => /^(P4|S|Na|K|Mg|Zn|C|Fe)$/.test(c.formula || ''));
    if (flammableSolid) {
      container._reactionHeatJ = (container._reactionHeatJ || 0) + 12000;
      this._spawnPhenomenaFx(container, ['sparks']);
      if (this.onToast) this.onToast('火柴引燃了 ' + (flammableSolid.name || flammableSolid.formula));
    }
    const txt = res && !res.quenched
      ? ('火柴丢入容器：' + (res.explosive ? (res.impure ? '不纯气体爆鸣' : '混合气爆鸣') : '可燃气体燃烧'))
      : flammableSolid ? '火柴引燃了容器内固体' : '火柴熄灭于容器内';
    if (this._floatText) this._floatText.flash(container, txt, '火柴', this);
    return { ignition: res, flammableSolid: !!flammableSolid };
  }

  /** 每 0.4 s 扫描：置于容器口的燃着火柴点燃逸出的可燃气体 */
  _scanMatchIgnition() {
    for (const m of this.placed) {
      if (m.name !== 'match' || !m.lit) continue;
      const host = m.assembled && this.placed.find((p) => p.id === m.assembled.hostId);
      if (!host || !CONTAINERS.has(host.name)) continue;
      if (m.assembled.role === 'onTop' && this.matchGapOf(m) <= MATCH_IGNITE_MAX_GAP + 1e-6) {
        this.igniteContainer(host, { source: 'matchMouth' });
      }
    }
  }

  /**
   * 冷凝管（每 0.4 s 一次）：进入冷凝管气腔的蒸气在这里液化 —— 沸点高于冷凝管温度（≈ 室温）的组分
   * （水蒸气、乙醇、乙酸…）全部冷凝成液体，从出液端滴进正下方的接收容器；不凝的气体（空气、CO₂）留在气腔里慢慢放空。
   * 这就是蒸馏 / 分馏 / 石油分馏的「蒸气 → 冷凝 → 馏出液」一步。没有接收容器时馏出液滴到桌上（丢失）。
   */
  _scanCondensers() {
    for (const c of this.placed) {
      if (c.name !== 'condenser') continue;
      const comp = this.gasNetwork.get(c.id);
      if (!comp) continue;
      let total = 0;
      const take = {};
      for (const cell of comp.cells) for (const k in cell.n) if (cell.n[k] > 1e-9) { take[k] = (take[k] || 0) + cell.n[k]; total += cell.n[k]; }
      if (total <= 1e-9) continue;
      const Tb = (f) => { const p = THERMO_PROPS[f]; return p && p.Tb ? p.Tb : null; };
      const Tc = Number(c.temperatureK) || T_AMBIENT;
      let cond = null;
      for (const k in take) {
        const tb = Tb(k);
        if (tb == null || tb <= Tc + 5) continue; // 永久气体 / 低沸点：不凝
        const mw = formulaMw(k) || 0;
        if (!(mw > 0)) continue;
        const got = this.gasNetwork.extract(c.id, k, take[k]);
        if (!(got > 1e-12)) continue;
        cond = cond || {};
        cond[k] = (cond[k] || 0) + got * mw; // g
      }
      if (!cond) continue;
      const drop = this.portsOf(c).find((p) => p.type === 'dripOut');
      // 出液端正下方最近的一个敞口容器当接收瓶
      let jar = null, best = 0.12;
      if (drop) {
        for (const p of this.placed) {
          if (p === c || !CONTAINERS.has(p.name)) continue;
          const dd = Math.hypot(p.x - drop.pos.x, p.z - drop.pos.z);
          if (dd < best) { jar = p; best = dd; }
        }
      }
      let gotG = 0;
      for (const k in cond) {
        gotG += cond[k];
        if (jar) this.contentsAdd(jar, { id: 'distill_' + k, name: k, formula: k, kind: 'liquid', color: '#eef4f8', category: 'liquid' }, cond[k]);
      }
      if (gotG > 1e-6) {
        c._distilled = (c._distilled || 0) + gotG;
        if (!c._distillLogged && c._distilled > 0.01) {
          c._distillLogged = true;
          this._logExperiment({ kind: 'distillation', title: '蒸馏（蒸气经冷凝管液化）', equation: '' });
          if (this.onToast) this.onToast(jar ? '冷凝管：蒸气已液化，馏出液滴入「' + ((LAB_ITEMS.find((i) => i.name === jar.name) || {}).label || jar.name) + '」' : '冷凝管：蒸气已液化，但出液口下方没有接收容器');
        }
      }
    }
  }

  /**
   * 固体溶解（每 0.4 s 一次）：容器里有水 + 可溶固体 → 按溶解度逐渐进入溶液（带颜色），
   * 伴随溶解热（NaOH 放热、NH₄NO₃ 吸热）。不溶固体（金属 / 氧化物 / 沉淀 / SiO₂…）留在容器底。
   * 玻璃棒插在容器里时溶解速度 ×4（搅拌）。核心算法在 chem/phase.stepDissolution（纯函数）。
   */
  _scanDissolution() {
    for (const item of this.placed) {
      if (!CONTAINERS.has(item.name) || !Array.isArray(item.contents)) continue;
      if (item.reaction) continue; // 反应进行中由反应引擎接管内容物
      // 性能短路：只有「有固体」或「有溶液且温度在变 / 水很少」的容器才需要算（桌上纯水、空瓶直接跳过）
      let hasSolid = false, hasSolute = false, waterG = 0;
      for (const c of item.contents) {
        if (!c) continue;
        if (c.kind === 'solid' && Number(c.mass) > 1e-6) hasSolid = true;
        else if (c.kind === 'liquid') { if (c.formula === 'H2O') waterG += Number(c.mass) || 0; else hasSolute = true; }
      }
      const T0 = Number(item.temperatureK) || T_AMBIENT;
      if (!hasSolid && !(hasSolute && (waterG < 30 || Math.abs(T0 - (item._dissolveT0 || T_AMBIENT)) > 0.5))) { item._dissolveT0 = T0; continue; }
      item._dissolveT0 = T0;
      const stirred = this.placed.some((p) => p.name === 'glass_rod' && p.assembled && p.assembled.hostId === item.id);
      let last = item._dissolveT || 0;
      const dt = 0.4;
      const r = stepDissolution(item.contents, stirred ? dt * 4 : dt, {
        T: Number(item.temperatureK) || T_AMBIENT,
        colorOf: (f) => { try { const a = describeAppearance(f); return a.color || '#cfe8ff'; } catch (e) { return '#cfe8ff'; } },
        mwOf: (f) => { try { return formulaMw(f) || 100; } catch (e) { return 100; } },
      });
      // 结晶（溶解的逆过程）：只针对「溶解态」溶质（dissolved=true，由 stepDissolution 产生）——
      // 反应产物里的固体不是从溶液里结晶出来的，不能报「析出晶体」
      if (!r.dissolvedG && item.contents.some((c) => c && c.kind === 'liquid' && c.dissolved === true)) {
        const cr = stepCrystallization(item.contents, {
          T: Number(item.temperatureK) || T_AMBIENT,
          colorOf: (f) => { try { const a = describeAppearance(f); return a.color || '#f0f0e8'; } catch (e) { return '#f0f0e8'; } },
          mwOf: (f) => { try { return formulaMw(f) || 100; } catch (e) { return 100; } },
        });
        if (cr.precipG > 0) {
          this._syncContents(item);
          if (this.onContentsChanged) this.onContentsChanged(item);
          // 提示按累计量：温度波动造成的 0.01 g 级微析出不逐次刷屏，累计 ≥ 0.05 g 才提示一次
          item._crystalAcc = (item._crystalAcc || 0) + cr.precipG;
          if (this.onToast && item._crystalAcc >= 0.05) {
            this.onToast('析出晶体：' + cr.products.map((f) => { const rg = REAGENTS.find((x) => x.formula === f); return rg ? rg.name : f; }).join('、') + '（' + item._crystalAcc.toFixed(2) + ' g）');
            item._crystalAcc = 0;
          }
          continue;
        }
      }
      if (r.dissolvedG > 0) {
        if (r.heatJ) item._reactionHeatJ = (item._reactionHeatJ || 0) + r.heatJ;
        item._dissolveT = (item._dissolveT || 0) + 0.4;
        // 性能：溶解过程中只改液面颜色（_syncContents 会重建液体网格，不能每 0.4 s 做一次）；
        // 全部溶完 / 饱和停住时才重建一次网格
        const S = item._liqState;
        if (S && S.has) S.rgbTarget = mixLiquidRgb(item.contents.filter((c) => c && c.kind === 'liquid'));
        const stillSolid = item.contents.some((c) => c && c.kind === 'solid' && Number(c.mass) > 1e-6);
        const done = !stillSolid || (r.sat.length && r.dissolvedG < 1e-6);
        if (item._dissolveT >= 2 || done) {
          item._dissolveT = 0;
          const left = item.contents.filter((c) => c && c.kind === 'solid' && Number(c.mass) > 1e-6).map((c) => c.formula);
          if (r.sat.length) this.onToast && this.onToast('溶液已饱和：' + r.sat.map((f) => { const rg = REAGENTS.find((x) => x.formula === f); return rg ? rg.name : f; }).join('、') + ' 不再溶解' + (left.length ? '（' + left.length + ' 种固体留在瓶底）' : ''));
          else if (done) this.onToast && this.onToast('已完全溶解' + (stirred ? '（玻璃棒搅拌）' : ''));
        }
        if (done) { this._syncContents(item); if (this.onContentsChanged) this.onContentsChanged(item); }
      }
    }
  }

  /**
   * 燃烧匙 / 铂丝伸进盛气体的容器：把「匙内固体 + 瓶内气体」合在一起判定反应（铁丝 / 木炭 / 红磷在氧气中燃烧）。
   * 可燃固体需要先引燃：燃烧匙在酒精灯火苗上方被加热过（above_flame 且被加热）视为已引燃，离开火焰后 30 s 内有效。
   * 反应现象与产物落在容器上（气体、火星、白烟都在瓶内出现）。
   */
  _scanSpoonInGas() {
    for (const spoon of this.placed) {
      if (spoon.name !== 'combustion_spoon') continue;
      if (this.isHeated(spoon)) spoon._ignitedUntil = this._simT + 30;
      if (!(this._simT < (spoon._ignitedUntil || -1))) continue;
      const asm = spoon.assembled;
      if (!asm || asm.role !== 'inside') continue;
      const host = this.placed.find((p) => p.id === asm.hostId);
      if (!host || !CONTAINERS.has(host.name) || host.reaction) continue;
      const solids = (Array.isArray(spoon.contents) ? spoon.contents : []).filter((c) => c && c.kind === 'solid' && c.mass > 1e-6).map((c) => c.formula);
      const gases = (Array.isArray(host.contents) ? host.contents : []).filter((c) => c && c.kind === 'gas' && c.mass > 1e-6).map((c) => c.formula);
      if (!solids.length || !gases.length) continue;
      const sig = solids.join('+') + '|' + gases.join('+');
      if (host._spoonSig === sig) continue;
      host._spoonSig = sig;
      const comp = this.gasNetwork.get(host.id);
      const gasMol = comp ? comp.composition() : null;
      const gasNames = gasMol ? Object.keys(gasMol).filter((k) => gasMol[k] > 1e-6) : [];
      const formulas = solids.concat(gases, gasNames);
      let hit = null;
      try { hit = predictReaction(formulas, { T: Number(host.temperatureK) || T_AMBIENT, forceFast: true, heat: true, ignited: true, catalysts: formulas }); }
      catch (e) { console.warn('[LabScene] 燃烧匙判定失败:', e); }
      if (!hit || !hit.result || !hit.result.ok) continue;
      const v = hit.result.verdict;
      if (v !== 'feasible' && v !== 'equilibrium') continue;
      // 把匙内的固体转移进容器内容物，反应计量与产物才落在瓶里
      const moved = (spoon.contents || []).filter((c) => c && c.kind === 'solid');
      for (const c of moved) host.contents.push(c);
      spoon.contents = (spoon.contents || []).filter((c) => !(c && c.kind === 'solid'));
      spoon._ignitedUntil = -1;
      this.startReaction(host, hit);
    }
  }

  /** 物理气体网络每帧推进 + 投影 + NO 氧化 */
  _updateGas(dt) {
    if (!(dt > 0)) return;
    this._simT += dt;
    // 热学用的火源短列表：每帧只扫一遍全部器材，避免每个容器各自再遍历一次（容器数 × 器材数）
    if (!this._flames) this._flames = [];
    this._flames.length = 0;
    for (const p of this.placed) if (p.lit && (p.name === 'alcohol_burner' || p.name === 'bunsen_burner')) this._flames.push(p);
    this._anyFlame = this._flames.length > 0;
    this._capSpillToastT = Math.max(0, (this._capSpillToastT || 0) - dt);
    this._gasEscapeToastT = Math.max(0, this._gasEscapeToastT - dt);
    this._valveToastT = Math.max(0, this._valveToastT - dt);
    this._flameToastT = Math.max(0, this._flameToastT - dt);
    for (const item of this.placed) this._updateThermal(item, dt);
    this._updateThermometers(dt);
    this.gasNetwork.step(dt);
    // 2NO + O2 → 2NO2：按真实摩尔数在气腔里转化，颜色由 NO2 的 3D 分层雾呈现
    for (const item of this.placed) {
      const comp = this.gasNetwork.get(item.id);
      if (!comp) continue;
      let noMol = 0;
      for (const c of comp.cells) noMol += c.n.NO || 0;
      if (noMol <= 1e-8 || (item.air && item.air.fraction > 0.75)) continue;
      const conv = noMol * Math.min(1, dt * 1.2);
      if (conv > 1e-8) {
        const got = this.gasNetwork.extract(item.id, 'NO', conv);
        const box = this._containerBox(item);
        this.gasNetwork.inject(item.id, 'NO2', got, box ? box.min.y + (box.max.y - box.min.y) * 0.5 : item.y);
        this.gasNetwork._recordFlow(item.id, item.id, 'NO', got, '氧化为 NO2');
      }
    }
    this._gasSyncT += dt;
    const sync = this._gasSyncT >= 0.2;
    if (sync) this._gasSyncT = 0;
    for (const item of this.placed) {
      if (!this.gasNetwork.get(item.id)) continue;
      const changed = this._projectGas(item);
      if (item.name === 'gas_bag') this._syncBagVisual(item);
      if (sync && (changed || item._gasDirty)) { item._gasDirty = false; this._syncContents(item); }
    }
    this._updateFlowArrows(dt);
  }

  /**
   * 容器侧壁半径轮廓（按容器名缓存，实验局部米）：沿高度分 14 层采样几何顶点，
   * 每层取径向距离 85% 分位（避开倒水嘴/底沿离群点）。异形瓶（锥形瓶/容量瓶/圆底烧瓶/
   * 分液漏斗…）的液体与气体按它贴合内壁，瓶口面积与气腔容积也由它估。
   */
  _shapeProfile(item) {
    const name = item && item.name;
    if (!name) return null;
    if (!this._shapeProfiles) this._shapeProfiles = new Map();
    if (this._shapeProfiles.has(name)) return this._shapeProfiles.get(name);
    let prof = null;
    try { prof = this._sampleShapeProfile(item); } catch (e) { prof = null; }
    this._shapeProfiles.set(name, prof);
    return prof;
  }

  _sampleShapeProfile(item) {
    const obj = item && item.object;
    if (!obj) return null;
    const rest = this._restBox(item);
    if (!rest) return null;
    const yMin = rest.min.y, yMax = rest.max.y, H = yMax - yMin;
    if (!(H > 0.004)) return null;
    const N = 14;
    const buckets = Array.from({ length: N }, () => []);
    obj.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
    const m = new THREE.Matrix4();
    const v = new THREE.Vector3();
    obj.traverse((o) => {
      if (!o.isMesh || !o.visible || !o.geometry || !o.geometry.attributes || !o.geometry.attributes.position) return;
      let p = o.parent;
      while (p && p !== obj) {
        if (!p.visible || p.name === 'lab-fx' || p.name === 'lab-flame') return;
        p = p.parent;
      }
      m.multiplyMatrices(inv, o.matrixWorld);
      const pos = o.geometry.attributes.position;
      const step = Math.max(1, Math.floor(pos.count / 900));
      for (let i = 0; i < pos.count; i += step) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m);
        const fy = (v.y - yMin) / H;
        if (fy < 0 || fy > 1) continue;
        const r = Math.hypot(v.x, v.z);
        if (!(r > 0)) continue;
        buckets[Math.min(N - 1, Math.floor(fy * N))].push(r);
      }
    });
    const rs = new Float32Array(N);
    let any = false;
    for (let i = 0; i < N; i++) {
      const arr = buckets[i];
      if (!arr.length) { rs[i] = NaN; continue; }
      arr.sort((a, b) => a - b);
      rs[i] = arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.85))];
      any = true;
    }
    if (!any) return null;
    for (let i = 0; i < N; i++) {
      if (Number.isFinite(rs[i])) continue;
      let a = i - 1, b = i + 1;
      while (a >= 0 && !Number.isFinite(rs[a])) a--;
      while (b < N && !Number.isFinite(rs[b])) b++;
      rs[i] = a >= 0 ? rs[a] : (b < N ? rs[b] : 0.01);
    }
    const sm = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = rs[Math.max(0, i - 1)], b = rs[i], c = rs[Math.min(N - 1, i + 1)];
      sm[i] = (a + 2 * b + c) / 4;
    }
    let rMax = 0;
    for (let i = 0; i < N; i++) if (sm[i] > rMax) rMax = sm[i];
    return { yMin, yMax, n: N, rs: sm, rMax };
  }

  /** profile 在局部高度 y 处的半径（默认缩 0.84 贴玻璃内壁） */
  _profileRadius(prof, y, shrink) {
    if (!prof) return null;
    const k = shrink == null ? 0.84 : shrink;
    const t = (y - prof.yMin) / Math.max(1e-6, prof.yMax - prof.yMin);
    const f = Math.max(0, Math.min(1, t)) * (prof.n - 1);
    const i0 = Math.floor(f), i1 = Math.min(prof.n - 1, i0 + 1);
    const g = f - i0;
    return (prof.rs[i0] * (1 - g) + prof.rs[i1] * g) * k;
  }

  /** 由轮廓积分估算容器容积（升，内壁按 0.86 收缩） */
  _profileVolumeL(prof) {
    if (!prof) return 0;
    const dy = (prof.yMax - prof.yMin) / (prof.n - 1);
    let sum = 0;
    for (let i = 0; i < prof.n - 1; i++) {
      const r0 = prof.rs[i] * 0.86, r1 = prof.rs[i + 1] * 0.86;
      sum += Math.PI * ((r0 * r0 + r0 * r1 + r1 * r1) / 3) * dy;
    }
    return sum * 1000;
  }

  /** 未旋转时相对 object 原点的局部包围盒（缓存；用于姿态旋转后的支撑补偿） */
  _restBox(item) {
    if (item._restBox) return item._restBox;
    const obj = item.object;
    const q = obj.quaternion.clone(), p = obj.position.clone();
    const rx = obj.rotation.x, ry = obj.rotation.y, rz = obj.rotation.z;
    obj.quaternion.identity();
    obj.position.set(0, 0, 0);
    obj.updateMatrixWorld(true);
    const b = this._containerBox(item);
    obj.quaternion.copy(q);
    obj.position.copy(p);
    obj.rotation.set(rx, ry, rz);
    obj.updateMatrixWorld(true);
    if (!b) return null;
    item._restBox = b.clone();
    return item._restBox;
  }

  /**
   * 统一刚体姿态：pitch 绕局部 X 轴（0..180°，180°=倒置），yaw 绕世界 Y 轴（0..360°）。
   * 夹在铁架台上的仪器绕铁夹夹点摆动（夹点不动）；桌面仪器旋转后最低点贴合桌面。
   * 液面与内容物按世界重力重算；倒置瞬间液体/固体洒出，气体按密度留存。
   */
  _applyPose(item, opts) {
    if (!item || !item.object) return false;
    if (!item.pose) item.pose = { pitch: 0, yaw: item.rotY || 0, roll: 0 };
    const live = !!(opts && opts.live); // 拖动预览：只更新变换，跳过内容物重建/碰撞烘焙/气路拓扑（松手后 commitPose 一次性补全）
    // 上次真正应用过的姿态（不能用 item.pose：setPose/adjustPose 会先把 item.pose 改成新值再调进来，
    // 拿 item.pose 当旧值会让 dp/dyaw 恒为 0 → 装在容器上的胶塞/导管等子件永远不跟着转）
    const prevPitch = Number.isFinite(item._appliedPitch) ? item._appliedPitch : (Number(item.tiltDeg) || 0);
    const prevYaw = Number.isFinite(item._appliedYaw) ? item._appliedYaw : (Number(item.rotY) || 0);
    const prevRoll = Number.isFinite(item._appliedRoll) ? item._appliedRoll : 0;
    const pitch = Math.max(0, Math.min(180, Number(item.pose.pitch) || 0));
    const yaw = ((Number(item.pose.yaw) || 0) % 360 + 360) % 360;
    const roll = ((((Number(item.pose.roll) || 0) + 180) % 360) + 360) % 360 - 180;
    item.pose.pitch = pitch;
    item.pose.yaw = yaw;
    item.pose.roll = roll;
    // 清掉旧 setInverted 直接改 LOD 顶点的遗留，姿态全部由 object.quaternion 表达
    const lods = (item.object.userData && Array.isArray(item.object.userData.lods))
      ? item.object.userData.lods : item.object.children;
    for (const v of lods) {
      if (v && v.userData && v.userData._flipOrig) {
        const o = v.userData._flipOrig;
        v.rotation.x = o.rx;
        v.position.y = o.y;
        delete v.userData._flipOrig;
      }
    }
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch * DEG, yaw * DEG, roll * DEG, 'YXZ'));
    // 装配基准滚转（如插进胶塞的导气管要绕自身 Z 转 +90° 才竖直）：作为内禀姿态乘在最里层
    if (item._mountRoll) {
      q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), item._mountRoll));
    }
    const rest = this._restBox(item);
    const obj = item.object;
    if (item._clampPivot && rest) {
      // 夹点不动：仪器绕夹点摆动，夹点位置与 _attachPose 的 CLAMP_GRIP_FRAC 保持一致
      const H = Math.max(0.02, rest.max.y - rest.min.y);
      const v = new THREE.Vector3(0, H * CLAMP_GRIP_FRAC, 0).applyQuaternion(q);
      obj.position.set(item._clampPivot.x - v.x, item._clampPivot.y - v.y, item._clampPivot.z - v.z);
      item._poseBaseX = obj.position.x; item._poseBaseY = obj.position.y; item._poseBaseZ = obj.position.z;
    } else if (rest && !item._mountRoll && !item._keepBase) {
      // 桌面支撑补偿：旋转后包围盒最低点刚好落在原支撑面
      let minY = Infinity;
      for (const cx of [rest.min.x, rest.max.x]) {
        for (const cy of [rest.min.y, rest.max.y]) {
          for (const cz of [rest.min.z, rest.max.z]) {
            const y = new THREE.Vector3(cx, cy, cz).applyQuaternion(q).y;
            if (y < minY) minY = y;
          }
        }
      }
      obj.position.set(item._poseBaseX, item._poseBaseY - (Number.isFinite(minY) ? minY : 0), item._poseBaseZ);
    } else {
      // 装配件（导气管插塞 / 软管套出气端等）：位置完全由挂点决定，不再叠加桌面支撑补偿
      obj.position.set(item._poseBaseX, item._poseBaseY, item._poseBaseZ);
    }
    obj.quaternion.copy(q);
    obj.updateMatrixWorld(true);
    // 倒置火柴：火苗挂在火柴头（局部 +Y），反向旋转让火焰始终朝世界正上方
    if (item.name === 'match' && item.flame) item.flame.quaternion.copy(q).invert();
    const wasInverted = !!item.inverted;
    item.tiltDeg = pitch;
    item.inverted = pitch >= 165;
    item.rotY = yaw;
    item._appliedPitch = pitch;
    item._appliedYaw = yaw;
    item._appliedRoll = roll;
    item.x = obj.position.x; item.y = obj.position.y; item.z = obj.position.z;
    // 倒置瞬间：敞口容器液体与固体按重力洒出，气体留下按密度判定
    // （拖动预览阶段不洒，记下标记，松手 commitPose 时一次性结算）
    const spillBlocked = !!(opts && opts.keepContents) || !Array.isArray(item.contents);
    if (live) {
      if (item.inverted && !wasInverted && !spillBlocked) item._pendingInvertSpill = true;
    } else if (item.inverted && (item._pendingInvertSpill || !wasInverted) && !spillBlocked) {
      item._pendingInvertSpill = false;
      const liquid = item.contents.filter((c) => c.kind === 'liquid');
      const solid = item.contents.filter((c) => c.kind === 'solid');
      if (liquid.length || solid.length) {
        item.contents = item.contents.filter((c) => c.kind === 'gas');
        if (this.onToast) {
          this.onToast('容器倒置：' + (liquid.length ? '液体' : '') +
            (liquid.length && solid.length ? '与' : '') + (solid.length ? '固体' : '') + '洒出，气体按密度留存');
        }
      }
    } else if (!item.inverted) {
      item._pendingInvertSpill = false;
    }
    if (!live) {
      this._syncContents(item);
      if (!opts || !opts.skipBake) this.rebakeItem(item);
    }
    // 组装在它上面的子件随姿态联动：挂点按新姿态重算，非夹持子件（如插在烧杯里的试管）同步转动
    if (!(opts && opts.fromHost)) {
      const dp = pitch - prevPitch, dyaw = yaw - prevYaw, droll = roll - prevRoll;
      if (Math.abs(dp) > 0.01 || Math.abs(dyaw) > 0.01 || Math.abs(droll) > 0.01) {
        for (const c of this.placed) {
          if (!c.assembled || c.assembled.hostId !== item.id) continue;
          const role = c.assembled.role;
          const attach = this._attachPose(item, c.name, role, c);
          if (!attach) continue;
          const ox = c.object.position.x, oy = c.object.position.y, oz = c.object.position.z;
          c._poseBaseX = attach.x; c._poseBaseY = attach.y; c._poseBaseZ = attach.z;
          if (role === 'clamp' && attach.pivot) c._clampPivot = { ...attach.pivot };
          if (role !== 'clamp' && c.name !== 'match' && c.pose) {
            c.pose.pitch = Math.max(0, Math.min(180, c.pose.pitch + dp));
            c.pose.yaw = ((c.pose.yaw + dyaw) % 360 + 360) % 360;
            c.pose.roll = ((((Number(c.pose.roll) || 0) + droll + 180) % 360) + 360) % 360 - 180;
          }
          this._applyPose(c, { keepContents: true, fromHost: true, live });
          const dx = c.object.position.x - ox, dy = c.object.position.y - oy, dz = c.object.position.z - oz;
          if (!live && Math.abs(dx) + Math.abs(dy) + Math.abs(dz) > 1e-6) this._shiftChildren(c, dx, dy, dz);
        }
      }
    }
    if (this._rotGizmo && this._rotGizmo.visible && this._rotGizmoItem === item) this._placeRotGizmo(item);
    if (!live) this.recomputeGasTopology();
    return true;
  }

  /** 设置任意可调仪器的姿态（度）：pitch 倾角 / yaw 朝向 / roll 绕自身竖轴滚转；opts.live 拖动预览 */
  setPose(item, { pitch, yaw, roll } = {}, opts) {
    if (!item || !POSEABLE.has(item.name)) return false;
    if (!item.pose) item.pose = { pitch: Number(item.tiltDeg) || 0, yaw: Number(item.rotY) || 0, roll: 0 };
    if (Number.isFinite(Number(pitch))) item.pose.pitch = Number(pitch);
    if (Number.isFinite(Number(yaw))) item.pose.yaw = Number(yaw);
    if (Number.isFinite(Number(roll))) item.pose.roll = Number(roll);
    return this._applyPose(item, opts);
  }

  /**
   * 姿态连续增量（度）：三轴 dp（绕 X 倾角）、dyaw（绕 Y 朝向）、droll（绕 Z 滚转）。
   * 供鼠标/触屏平滑拖动使用（不吸附档位）；opts.live=true 时只更新变换（拖动中用），松手再 commitPose。
   * 返回新姿态 { pitch, yaw, roll } 或 null。
   */
  adjustPose(item, dp, dyaw, droll, opts) {
    if (!item || !POSEABLE.has(item.name)) return null;
    const curP = item.pose ? (Number(item.pose.pitch) || 0) : (Number(item.tiltDeg) || 0);
    const curY = item.pose ? (Number(item.pose.yaw) || 0) : (Number(item.rotY) || 0);
    const curR = item.pose ? (Number(item.pose.roll) || 0) : 0;
    const pitch = Math.max(0, Math.min(180, curP + (Number(dp) || 0)));
    const yaw = (((curY + (Number(dyaw) || 0)) % 360) + 360) % 360;
    const roll = ((((curR + (Number(droll) || 0) + 180) % 360) + 360) % 360) - 180;
    const ok = this.setPose(item, { pitch, yaw, roll }, opts);
    return ok ? { pitch: item.pose.pitch, yaw: item.pose.yaw, roll: item.pose.roll } : null;
  }

  /** 拖动松手：一次性把预览姿态补全（液面/内容物重建、碰撞烘焙、气路拓扑） */
  commitPose(item) {
    if (!item || !item.object) return false;
    this._applyPose(item);
    for (const c of this.placed) {
      if (c !== item && c.assembled && c.assembled.hostId === item.id) {
        this._syncContents(c);
        this.rebakeItem(c);
      }
    }
    if (this._rotGizmo && this._rotGizmo.visible && this._rotGizmoItem === item) this._placeRotGizmo(item);
    return true;
  }

  /** 三轴旋转手柄：三色坐标轴（X 红 / Y 绿 / Z 蓝），按住 G 时显示在目标仪器上 */
  _ensureRotGizmo() {
    if (this._rotGizmo || !this.root) return this._rotGizmo;
    const g = new THREE.Group();
    g.name = 'lab-rot-gizmo';
    g.visible = false;
    g.renderOrder = 30;
    const mkAxis = (key, dir, hex) => {
      const mat = new THREE.MeshBasicMaterial({
        color: hex, depthTest: false, transparent: true, opacity: 0.95, fog: false,
      });
      const axis = new THREE.Group();
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.08, 6), mat);
      shaft.position.y = 0.04;
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.011, 0.03, 10), mat);
      head.position.y = 0.095;
      axis.add(shaft, head);
      if (dir === 'x') axis.rotation.z = -Math.PI / 2;
      else if (dir === 'z') axis.rotation.x = Math.PI / 2;
      axis.renderOrder = 30;
      shaft.renderOrder = 30;
      head.renderOrder = 30;
      axis.userData.axis = key;
      axis.userData.baseHex = hex;
      axis.userData.mat = mat;
      g.add(axis);
      return axis;
    };
    const originMat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9, fog: false });
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.009, 10, 8), originMat);
    ball.renderOrder = 30;
    g.add(ball);
    g.userData.axes = {
      x: mkAxis('x', 'x', 0xff5a5a),
      y: mkAxis('y', 'y', 0x5ce07a),
      z: mkAxis('z', 'z', 0x5a9dff),
    };
    g.userData.ball = ball;
    this.root.add(g);
    this._rotGizmo = g;
    return g;
  }

  /** 显示三轴手柄（active: 'pitch' | 'yaw' | 'roll' | 'pitch+roll' 等，用于高亮当前操作轴） */
  showRotationGizmo(item, active) {
    if (!item || !item.object) return;
    const g = this._ensureRotGizmo();
    if (!g) return;
    this._rotGizmoItem = item;
    g.visible = true;
    this._placeRotGizmo(item);
    this._highlightRotGizmo(active);
  }

  hideRotationGizmo() {
    if (this._rotGizmo) this._rotGizmo.visible = false;
    this._rotGizmoItem = null;
  }

  _highlightRotGizmo(active) {
    const g = this._rotGizmo;
    if (!g || !g.userData || !g.userData.axes) return;
    const a = String(active || '');
    const set = (key, on) => {
      const axis = g.userData.axes[key];
      if (!axis || !axis.userData || !axis.userData.mat) return;
      axis.userData.mat.opacity = on ? 1 : 0.28;
      axis.scale.setScalar(on ? 1.18 : 1);
    };
    set('x', a.indexOf('pitch') >= 0);
    set('y', a.indexOf('yaw') >= 0);
    set('z', a.indexOf('roll') >= 0);
  }

  _placeRotGizmo(item) {
    const g = this._rotGizmo;
    if (!g || !item || !item.object) return;
    const rest = this._restBox(item);
    const c = rest ? rest.getCenter(new THREE.Vector3()) : new THREE.Vector3(0, 0.08, 0);
    const size = rest ? rest.getSize(new THREE.Vector3()) : new THREE.Vector3(0.1, 0.1, 0.1);
    const maxDim = Math.max(size.x, size.y, size.z, 0.04);
    const s = Math.max(0.06, maxDim * 0.5) / 0.1;
    const q = item.object.quaternion;
    const p = c.clone().applyQuaternion(q).add(item.object.position);
    g.position.copy(p);
    g.quaternion.copy(q);
    g.scale.setScalar(s);
  }

  /** 铁架台夹持仪器倾角连续增量（度，0..180）：夹点不动，只摆仪器 */
  adjustClampPose(stand, dp) {
    if (!stand || stand.name !== 'iron_stand') return null;
    const kids = this.placed.filter((p) => p.assembled && p.assembled.hostId === stand.id &&
      p.assembled.role === 'clamp' && POSEABLE.has(p.name));
    if (!kids.length) return null;
    const cur = kids[0].pose ? (Number(kids[0].pose.pitch) || 0) : (Number(kids[0].tiltDeg) || 0);
    const pitch = Math.max(0, Math.min(180, cur + (Number(dp) || 0)));
    for (const c of kids) this.setPose(c, { pitch });
    return pitch;
  }

  /** 集气瓶正放 / 倒置（兼容旧接口）：倒置后瓶口向下，用向下排空气法收集比空气轻的气体 */
  setJarInverted(item, on) {
    if (!item || item.name !== 'gas_jar') return false;
    return this.setInverted(item, on);
  }

  /** 正放 / 倒置（兼容旧接口）：倒置即 pitch=180° */
  setInverted(item, on) {
    if (!item || !POSEABLE.has(item.name)) return false;
    const next = !!on;
    if (!!item.inverted === next) return next;
    return this.setPose(item, { pitch: next ? 180 : 0 });
  }

  /** 切换容器倒置状态，返回新状态 */
  toggleInverted(item) {
    return this.setInverted(item, !item.inverted);
  }

  /** 倾角循环（0 → 15 → 30 → 45 → 60 → 75 → 90 → 135 → 180 → 0），返回新角度 */
  cyclePitch(item) {
    if (!item || !POSEABLE.has(item.name)) return 0;
    const cur = item.pose ? item.pose.pitch : (item.tiltDeg || 0);
    const i = PITCH_STEPS.findIndex((s) => Math.abs(s - cur) < 1);
    const next = PITCH_STEPS[(i + 1) % PITCH_STEPS.length];
    this.setPose(item, { pitch: next });
    return next;
  }

  /** 朝向循环（每档 45°），返回新方位角 */
  cycleYaw(item) {
    if (!item || !POSEABLE.has(item.name)) return 0;
    const cur = item.pose ? item.pose.yaw : (item.rotY || 0);
    const i = YAW_STEPS.findIndex((s) => Math.abs(s - ((cur % 360) + 360) % 360) < 1);
    const next = YAW_STEPS[(i + 1) % YAW_STEPS.length];
    this.setPose(item, { yaw: next });
    return next;
  }

  /**
   * 铁架台调夹持朝向：铁架台本体纹丝不动，只循环夹在其上的仪器倾角
   * （0 → 15 → 30 → 45 → 90 → 180 → 0），夹点不动、仪器绕铁夹摆动。
   */
  cycleClampPose(stand) {
    if (!stand || stand.name !== 'iron_stand') return 0;
    const kids = this.placed.filter((p) => p.assembled && p.assembled.hostId === stand.id &&
      p.assembled.role === 'clamp' && POSEABLE.has(p.name));
    if (!kids.length) return -1;
    const cur = kids[0].pose ? kids[0].pose.pitch : (kids[0].tiltDeg || 0);
    const i = CLAMP_PITCH_STEPS.findIndex((s) => Math.abs(s - cur) < 1);
    const next = CLAMP_PITCH_STEPS[(i + 1) % CLAMP_PITCH_STEPS.length];
    for (const c of kids) this.setPose(c, { pitch: next });
    return next;
  }

  /** 兼容旧接口 setTilt(item, deg)：铁架台本体不再倾斜，改为调夹持仪器；其余仪器设 pitch */
  setTilt(item, deg) {
    if (!item) return 0;
    const v = Number(deg);
    const next = Number.isFinite(v) ? Math.max(0, Math.min(180, v)) : 0;
    if (item.name === 'iron_stand') {
      const kids = this.placed.filter((p) => p.assembled && p.assembled.hostId === item.id &&
        p.assembled.role === 'clamp' && POSEABLE.has(p.name));
      for (const c of kids) this.setPose(c, { pitch: next });
      return next;
    }
    if (!POSEABLE.has(item.name)) return 0;
    this.setPose(item, { pitch: next });
    return next;
  }

  /** 兼容旧接口 cycleTilt(item)：铁架台 → 调夹持朝向；可调仪器 → 调自身倾角 */
  cycleTilt(item) {
    if (!item) return 0;
    if (item.name === 'iron_stand') return this.cycleClampPose(item);
    return this.cyclePitch(item);
  }

  /** 通风橱：推拉玻璃视窗（打开时自动启排风，关窗时停排风） */
  toggleFumeSash() {
    const h = this._fumeHood;
    if (!h) return false;
    h.sashOpen = !h.sashOpen;
    h.fanOn = h.sashOpen;
    this._syncFume();
    if (this.onToast) {
      this.onToast(h.sashOpen
        ? '通风橱视窗已打开，排风启动：橱内做产有毒气体实验时请把仪器放在橱内台面'
        : '通风橱视窗已关闭，排风停止');
    }
    return h.sashOpen;
  }

  /** 通风橱：单独开关排风（视窗关闭时也可先预抽风） */
  toggleFumeFan() {
    const h = this._fumeHood;
    if (!h) return false;
    h.fanOn = !h.fanOn;
    this._syncFume();
    if (this.onToast) this.onToast(h.fanOn ? '通风橱排风已开启' : '通风橱排风已关闭');
    return h.fanOn;
  }

  _syncFume() {
    const h = this._fumeHood;
    if (!h) return;
    const lift = h.sashOpen ? 0.52 : 0;
    h.sash.position.y = 1.62 + lift;
    h.sashHandle.position.y = 1.25 + lift;
    h.fanLamp.material.color.setHex(h.fanOn ? 0x4fd1c5 : 0x663333);
  }

  /** 排风开启时，抽走橱内敞口容器中的有毒 / 刺激性气体 */
  _exhaustFumes(dt) {
    const h = this._fumeHood;
    if (!h || !h.fanOn || !Array.isArray(this.placed)) return;
    this._fumeToastT = Math.max(0, (this._fumeToastT || 0) - (Number(dt) || 0));
    this._exhaustT += (Number(dt) || 0);
    if (this._exhaustT < 0.25) return;
    const step = this._exhaustT;
    this._exhaustT = 0;
    let removed = 0;
    for (const item of this.placed) {
      if (!Array.isArray(item.contents) || !item.contents.length) continue;
      if (Math.abs(item.x - h.x) > FUME_HOOD.w / 2 || Math.abs(item.z - h.z) > FUME_HOOD.d / 2) continue;
      const gas = item.contents.filter((c) => c.kind === 'gas' && FUME_EXHAUST.has(c.formula));
      if (!gas.length) continue;
      item.contents = item.contents.filter((c) => !(c.kind === 'gas' && FUME_EXHAUST.has(c.formula)));
      removed += gas.length;
      this._syncContents(item);
      if (this.onContentsChanged) this.onContentsChanged(item);
    }
    if (removed && this.onToast && (this._fumeToastT || 0) <= 0) {
      this.onToast('通风橱排风已抽走 ' + removed + ' 种有毒气体');
      this._fumeToastT = 2.5;
    }
  }

  /**
   * 加一份药品（真实取用流程）：先在容器旁摆出对应的试剂瓶（可复用），
   * 液体倾倒 / 试管与容量瓶用胶头滴管 / 粉末用药匙 / 块状颗粒用镊子，动效到达容器时才 contentsAdd。
   * 返回 Promise<boolean>（成功进容器为 true；容器中途被移除则为 false）。
   */
  pourReagent(item, reagent, opts) {
    if (!this._pour) this._pour = new ReagentPourSystem({ lab: this });
    return this._pour.pour(item, reagent, opts);
  }

  // =========================================================================
  // 过滤操作：漏斗（内放滤纸）架在接收容器上方，混合液沿滤纸过滤
  //   不溶固体被滤纸截留（留在滤纸上，可视化滤渣），液体与可溶物作为滤液进入下方容器。
  // =========================================================================

  /** 漏斗内的滤纸（role === 'inside' 且 host 为该漏斗） */
  _filterPaperOf(funnel) {
    if (!funnel || funnel.name !== 'funnel_glass') return null;
    return this.placed.find((p) => p && p.name === 'filter_paper' && p.assembled && p.assembled.hostId === funnel.id) || null;
  }

  /** 漏斗下方的滤液接收容器：优先组装在漏斗下方的 host 容器，其次几何上位于漏斗正下方的敞口容器 */
  _findFiltrateReceiver(funnel) {
    if (!funnel || funnel.name !== 'funnel_glass') return null;
    if (funnel.assembled && funnel.assembled.role === 'onTop') {
      const host = this.placed.find((p) => p.id === funnel.assembled.hostId);
      if (host && CONTAINERS.has(host.name) && host.name !== 'gas_bag' && host.name !== 'burette' && host.name !== 'pipette') return host;
    }
    const fb = this._containerBox(funnel);
    if (!fb) return null;
    const fc = fb.getCenter(new THREE.Vector3());
    let best = null, bestD = 1e9;
    for (const p of this.placed) {
      if (!p || p === funnel || p.name === 'funnel_glass') continue;
      if (!CONTAINERS.has(p.name) || p.name === 'gas_bag' || p.name === 'burette' || p.name === 'pipette') continue;
      const b = this._containerBox(p);
      if (!b) continue;
      const c = b.getCenter(new THREE.Vector3());
      const hd = Math.hypot(c.x - fc.x, c.z - fc.z);
      if (hd > 0.075) continue;
      if (b.max.y > fb.min.y + 0.03) continue;      // 必须整体在漏斗下面
      if (fb.min.y - b.max.y > 0.12) continue;      // 太远也接不到
      if (hd < bestD) { bestD = hd; best = p; }
    }
    return best;
  }

  /** 过滤时是否能通过滤纸（可溶固体随滤液通过；不溶固体 / 未知按截留处理） */
  _isFilterSoluble(content) {
    const f = content && content.formula;
    if (!f) return false;
    try {
      const app = describeAppearance(f);
      if (app.soluble === true) return true;
      if (app.soluble === false) return false;
      // 外观表把可溶盐按「溶液」登记（kind=liquid、soluble=null）：固体药品是它的晶体形态，
      // 有液体时同样随滤液通过。只有外观表明确判不溶的才留滤纸。
      if (app.known && app.kind === 'liquid') return true;
      return false;
    } catch (e) { return false; }
  }

  /** 往滤纸上累积滤渣并重画滤渣模型 */
  _addFilterResidue(paper, solid, mass) {
    if (!paper || !solid) return;
    const m = Number(mass) > 0 ? Number(mass) : kindDoseMass('solid');
    if (!Array.isArray(paper._residue)) paper._residue = [];
    const exist = paper._residue.find((r) => r.formula === solid.formula);
    if (exist) exist.mass += m;
    else paper._residue.push({
      formula: solid.formula, name: solid.name || solid.formula,
      color: solid.color || '#d8d2c4', mass: m,
    });
    this._syncFilterResidue(paper);
  }

  /** 滤纸上的滤渣可视化（锥形薄层，颜色按滤渣质量加权混合，质量越多越厚） */
  _syncFilterResidue(paper) {
    if (!paper || !paper.object) return;
    const old = paper._residueMesh;
    if (old) {
      if (old.parent) old.parent.remove(old);
      if (old.geometry) old.geometry.dispose();
      if (old.material) old.material.dispose();
      paper._residueMesh = null;
    }
    const list = Array.isArray(paper._residue) ? paper._residue : [];
    const total = list.reduce((s, r) => s + (Number(r.mass) || 0), 0);
    if (!(total > 0.0005)) return;
    let rr = 0, gg = 0, bb = 0, w = 0;
    for (const it of list) {
      const c = new THREE.Color(it.color || '#d8d2c4');
      const m = Math.max(0.01, Number(it.mass) || 0);
      rr += c.r * m; gg += c.g * m; bb += c.b * m; w += m;
    }
    const col = new THREE.Color(w > 0 ? rr / w : 0.8, w > 0 ? gg / w : 0.75, w > 0 ? bb / w : 0.65);
    const fill = Math.max(0.22, Math.min(1, total / 3));
    const geo = new THREE.ConeGeometry(0.0225, 0.028 * fill, 18, 1, false);
    const mat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.96, metalness: 0.02 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'lab-filter-residue';
    mesh.rotation.x = Math.PI;
    mesh.position.y = Math.max(0.014, 0.041 - 0.014 * fill);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    paper.object.add(mesh);
    paper._residueMesh = mesh;
  }

  /** 过滤前检查：返回阻碍原因（空串 = 可过滤） */
  filterBlockReason(funnel) {
    if (!funnel || funnel.name !== 'funnel_glass') return '这里不是漏斗';
    if (!this._filterPaperOf(funnel)) return '漏斗里还没放滤纸：取一张滤纸放进漏斗（对准漏斗按 F 组装）';
    if (!this._findFiltrateReceiver(funnel)) return '漏斗下方没有容器接滤液：把漏斗架在锥形瓶/烧杯口上再过滤';
    return '';
  }

  filterReady(funnel) { return !this.filterBlockReason(funnel); }

  /**
   * 手持试剂瓶向漏斗倾倒（过滤）：液体作为滤液进入下方容器，固体按溶解性决定通过/留在滤纸。
   * 由 ReagentPourSystem._apply 在动效把试剂送到漏斗口时调用。
   */
  filterApply(funnel, reagent, mass) {
    const paper = this._filterPaperOf(funnel);
    if (!paper) {
      if (this.onToast) this.onToast('过滤前先在漏斗里放一张滤纸');
      return { ok: false, reason: 'no_filter_paper' };
    }
    const recv = this._findFiltrateReceiver(funnel);
    if (!recv) {
      if (this.onToast) this.onToast('漏斗下方没有容器接滤液：把漏斗架在锥形瓶/烧杯口上');
      return { ok: false, reason: 'no_receiver' };
    }
    if (!reagent || !reagent.formula) return { ok: false, reason: 'no_reagent' };
    const kind = reagent.kind === 'liquid' ? 'liquid' : reagent.kind === 'gas' ? 'gas' : 'solid';
    const m = Number(mass) > 0 ? Number(mass) : kindDoseMass(kind);
    const recvLabel = LABELS_HINT.get(recv.name) || recv.name;
    if (kind === 'gas') {
      this.contentsAdd(recv, reagent, m);
      if (this.onToast) this.onToast('气体不经过滤纸：' + (reagent.name || reagent.formula) + ' 直接通入「' + recvLabel + '」');
      return { ok: true, gas: true, receiver: recv, paper };
    }
    if (kind === 'solid') {
      const recvLiq = (recv.contents || []).some((c) => c.kind === 'liquid' && Number(c.mass) > 0);
      if (this._isFilterSoluble(reagent) && recvLiq) {
        this.contentsAdd(recv, { ...reagent, kind: 'liquid' }, m);
        if (this.onToast) this.onToast('过滤：可溶的 ' + (reagent.name || reagent.formula) + ' 溶解随滤液进入「' + recvLabel + '」，滤纸无滤渣');
        return { ok: true, filtrate: m, receiver: recv, paper };
      }
      this._addFilterResidue(paper, reagent, m);
      if (this.onToast) this.onToast('过滤：不溶固体 ' + (reagent.name || reagent.formula) + ' ' + m.toFixed(1) + ' g 被滤纸截留（滤渣留在滤纸上）');
      return { ok: true, residue: m, paper, receiver: recv };
    }
    this.contentsAdd(recv, reagent, m);
    if (this.onToast) this.onToast('过滤：滤液 ' + (reagent.name || reagent.formula) + ' ' + m.toFixed(1) + ' g 经滤纸流入「' + recvLabel + '」');
    return { ok: true, filtrate: m, receiver: recv, paper };
  }

  /**
   * 把一只容器里的混合液倒入漏斗过滤（整份或指定量）：
   * 液体与可溶固体 → 滤液进入下方接收容器；不溶固体 → 滤渣留在滤纸上。
   * 返回 { ok, filtrateMass, residueMass, receiver, paper } 或 { ok:false, reason }。
   */
  filterTransferContents(funnel, contents) {
    const paper = this._filterPaperOf(funnel);
    if (!paper) {
      if (this.onToast) this.onToast('过滤前先在漏斗里放一张滤纸');
      return { ok: false, reason: 'no_filter_paper' };
    }
    const recv = this._findFiltrateReceiver(funnel);
    if (!recv) {
      if (this.onToast) this.onToast('漏斗下方没有容器接滤液：把漏斗架在锥形瓶/烧杯口上');
      return { ok: false, reason: 'no_receiver' };
    }
    const list = Array.isArray(contents) ? contents.filter((c) => c && c.formula && (Number(c.mass) || 0) > 1e-6) : [];
    if (!list.length) {
      if (this.onToast) this.onToast('容器里没有可倾倒的液体或固体');
      return { ok: false, reason: 'empty' };
    }
    const liquids = list.filter((c) => c.kind === 'liquid');
    const solids = list.filter((c) => c.kind === 'solid');
    const liquidMass = liquids.reduce((s, c) => s + (Number(c.mass) || 0), 0);
    let filtrateMass = 0, residueMass = 0;
    for (const c of liquids) {
      this.contentsAdd(recv, { ...c, kind: 'liquid' }, Number(c.mass));
      filtrateMass += Number(c.mass) || 0;
    }
    for (const c of solids) {
      const m = Number(c.mass) || 0;
      // 有液体时：可溶固体溶解随滤液通过；无液体或不可溶 → 留在滤纸上
      if (liquidMass > 0 && this._isFilterSoluble(c)) {
        this.contentsAdd(recv, { ...c, kind: 'liquid' }, m);
        filtrateMass += m;
      } else {
        this._addFilterResidue(paper, c, m);
        residueMass += m;
      }
    }
    // 滤液若有可反应物：照常触发自动反应（与普通倾倒一致）
    try { this.autoReact(recv); } catch (e) { /* 忽略判定异常 */ }
    const recvLabel = LABELS_HINT.get(recv.name) || recv.name;
    if (this.onToast) {
      this.onToast('过滤完成：滤液 ' + filtrateMass.toFixed(1) + ' g 流入「' + recvLabel + '」' +
        (residueMass > 0.001 ? '，不溶滤渣 ' + residueMass.toFixed(1) + ' g 留在滤纸上' : '，滤纸无滤渣'));
    }
    return { ok: true, filtrateMass, residueMass, receiver: recv, paper };
  }

  /** 从桌上取回一个已摆出的试剂瓶：移除桌上瓶并返回药品对象 */
  takeBottle(b) {
    if (!this._pour || !b || !b.userData || !b.userData.reagent) return null;
    const r = b.userData.reagent;
    this._pour._removeBottle(b);
    return r;
  }

  /** 把手里的试剂瓶放到桌面上（与试剂架取用互为补充，可再次取回） */
  placeBottle(reagent, x, z) {
    if (!this._pour) this._pour = new ReagentPourSystem({ lab: this });
    return this._pour.placeBottle(reagent, x, z);
  }

  /** 手持试剂瓶的模型（给 LabInteract 画面右下角显示，不占桌上瓶位） */
  buildHeldBottle(reagent) {
    if (!this._pour) this._pour = new ReagentPourSystem({ lab: this });
    const g = this._pour.makeBottleModel(reagent);
    if (!g) return null;
    const holder = new THREE.Group();
    holder.name = 'lab-held-holder';
    holder.scale.setScalar(this.scale); // 手持试剂瓶与放大后的实验室同比例
    const s = 1.55; // 手持近景放大一点，瓶身与标签看得清
    g.scale.setScalar(s);
    holder.add(g);
    holder.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = false;
      o.receiveShadow = false;
      o.frustumCulled = false;
    });
    return holder;
  }

  /**
   * 加药后自动判定并启动反应（化学变化直接开始，不要求点面板按钮）。
   * 返回 reaction 对象或 null；面板进度条与 toast 都读它。
   */
  autoReact(item) {
    if (this.paused || !item || item.reaction) return null;
    const formulas = (item.contents || []).map((c) => c.formula).filter(Boolean);
    if (!formulas.length) return null;
    const heat = this.isHeated(item);
    const T = Number(item.temperatureK) > 0 ? item.temperatureK : T_AMBIENT;
    let hit = null;
    try {
      hit = predictReaction(formulas, heat
        ? { T, forceFast: true, heat: true, catalysts: formulas, solid: this._decomposableFormulas(item) }
        : { T, catalysts: formulas });
    } catch (e) { hit = null; }
    if (!hit || !hit.result || !hit.result.ok) return null;
    const v = hit.result.verdict;
    if (v !== 'feasible' && v !== 'equilibrium') return null;
    return this.startReaction(item, hit);
  }

  /** 往容器里加一份药品（记 contents + 质量/摩尔质量/物质的量 + 重画视觉；是否反应由上层判断） */
  contentsAdd(item, reagent, mass) {
    if (!item || !reagent) return;
    // 铂丝蘸取试剂：不进液体/固体模拟，记录样本供焰色反应读取
    if (item.name === 'platinum_wire') {
      item._flameSample = reagent.formula || reagent.name;
      if (this.onToast) this.onToast('铂丝已蘸取 ' + (reagent.name || reagent.formula) + '，移到酒精灯火焰上方观察焰色');
      return;
    }
    if (!Array.isArray(item.contents)) item.contents = [];
    const kind = reagent.kind === 'liquid' ? 'liquid' : reagent.kind === 'gas' ? 'gas' : 'solid';
    const m = Number(mass) > 0 ? Number(mass) : kindDoseMass(kind);
    const mw = formulaMw(reagent.formula);
    // 气体不直接 push 进 contents：把真实摩尔数注入物理气腔，由浮力/重力流/压强决定去向
    if (kind === 'gas') {
      const comp = this._syncCompartmentGeometry(item) || this.gasNetwork.get(item.id);
      if (!comp) return;
      const box = this._containerBox(item);
      const z = box ? box.min.y + (box.max.y - box.min.y) * 0.12 : (item.y || 0.9);
      this.gasNetwork.inject(item.id, reagent.formula, mw > 0 ? m / mw : 0, z);
      this._projectGas(item);
      this._syncContents(item);
      return;
    }
    item.contents.push({
      id: reagent.id || reagent.formula || reagent.name,
      name: reagent.name || reagent.formula || reagent.id,
      formula: reagent.formula,
      kind,
      color: reagent.color || '#cfe8ff',
      colorless: kind === 'liquid' ? (reagent.colorless === true || describeAppearance(reagent.formula).colorless === true) : false,
      mass: m,                       // 质量（克）
      mw: mw || null,                // 相对分子质量（g/mol）
      mol: mw ? m / mw : null,       // 物质的量（mol）= m / M
      phase: kind,
    });
    // 液体溢出：先按容器有效容积削掉超出部分，再重画（视觉液面与溢出判定同一刻度）
    if (kind === 'liquid') this._enforceLiquidCapacity(item);
    this._syncContents(item);
  }

  /** 清空容器（内容物与现象一起清，正在进行的反应取消） */
  contentsClear(item) {
    if (!item) return;
    this._cancelReaction(item);
    item.contents = [];
    item.phenomena = [];
    const comp = this.gasNetwork.get(item.id);
    if (comp) {
      // 清空非空气组分（空气留到开放边界自行交换）
      for (const c of comp.cells) {
        for (const k of Object.keys(c.n)) {
          if (!AIR_COMPOSITION.some((a) => a.formula === k)) c.n[k] = 0;
        }
      }
    }
    this._syncContents(item);
  }

  /** 恢复内容物（拾取后放下还原） */
  restoreContents(item, contents) {
    if (!item || !Array.isArray(contents)) return;
    this._cancelReaction(item);
    item.contents = contents.map((c) => ({ ...c }));
    const comp = this._syncCompartmentGeometry(item) || this.gasNetwork.get(item.id);
    if (comp) {
      for (const c of comp.cells) {
        for (const k of Object.keys(c.n)) {
          if (!AIR_COMPOSITION.some((a) => a.formula === k)) c.n[k] = 0;
        }
      }
      const box = this._containerBox(item);
      const z = box ? box.min.y + (box.max.y - box.min.y) * 0.12 : item.y;
      for (const c of item.contents) {
        if (c.kind === 'gas' && c.mass > 0 && formulaMw(c.formula)) {
          this.gasNetwork.inject(item.id, c.formula, c.mass / formulaMw(c.formula), z);
        }
      }
    }
    this._syncContents(item);
  }

  // =========================================================================
  // 手持组合仪器：Q 取整组（最多一件，显示在画面里），F 组装/放下
  // =========================================================================
  /**
   * 把准星指向的仪器连同组装在它上面的整组部件打包成一个「组合仪器」。
   * 指向子件时从最顶层 host 取整组；返回 { name, rotY, x, y, z, parts:[{ id, name, rotY, lit, contents, dx, dy, dz, host, role }] }，
   * parts[0] 是根（host），其余件偏移量都是相对根的世界坐标差。找不到返回 null。
   */
  collectAssembly(item) {
    if (!item || this.placed.indexOf(item) < 0) return null;
    let root = item;
    const seen = new Set();
    while (root.assembled && !seen.has(root.id)) {
      // 挂在胶管末端的第二根导气管：Q 只取这一根（胶管留在发生装置上变成一端悬空，玩家把管子放回去时再套上）
      if (root.assembled.role === 'hose_end') break;
      seen.add(root.id);
      const h = this.placed.find((p) => p.id === root.assembled.hostId);
      if (!h) break;
      root = h;
    }
    const members = [root];
    const addKids = (host) => {
      for (const p of this.placed) {
        if (!p.assembled || p.assembled.hostId !== host.id || members.indexOf(p) >= 0) continue;
        members.push(p);
        addKids(p);
      }
    };
    addKids(root);
    const parts = members.map((p, idx) => ({
      id: p.id, name: p.name, rotY: p.rotY,
      pitch: p.pose ? p.pose.pitch : (p.tiltDeg || 0),
      yaw: p.pose ? p.pose.yaw : (p.rotY || 0),
      clampPivot: p._clampPivot ? { ...p._clampPivot } : null,
      lit: !!p.lit, inverted: !!p.inverted, tiltDeg: p.tiltDeg || 0,
      gap: p.name === 'match' && Number.isFinite(p.matchGap) ? p.matchGap : undefined,
      tubeLen: p.name === 'delivery_tube' ? (Number(p.tubeLen) || 0) : undefined,
      contents: Array.isArray(p.contents) ? p.contents.map((c) => ({ ...c })) : [],
      dx: p.x - root.x,
      dy: p.object.position.y - root.object.position.y,
      dz: p.z - root.z,
      host: idx === 0 ? -1 : members.findIndex((m) => p.assembled && m.id === p.assembled.hostId),
      role: idx === 0 ? null : (p.assembled ? p.assembled.role : null),
    }));
    return {
      name: root.name, rotY: root.rotY, x: root.x, y: root.y, z: root.z,
      lit: !!root.lit, parts,
    };
  }

  /** 还原一件部件的点燃标记、内容物与姿态（火焰由本方法 / LabInteract 补建） */
  _restorePartState(item, part) {
    if (!item || !part) return;
    if (part.contents && part.contents.length) this.restoreContents(item, part.contents);
    if (part.lit) {
      // 火柴的火焰是独立子树（lab-flame），必须走 _setMatchLit 才会重新建出来
      if (item.name === 'match') this._setMatchLit(item, true);
      else item.lit = true;
    }
    if (part.clampPivot) item._clampPivot = { ...part.clampPivot };
    if (item.name === 'delivery_tube' && Number(part.tubeLen) > 0) this.setTubeStretch(item, part.tubeLen);
    const pitch = part.pitch != null ? part.pitch : (part.tiltDeg || 0);
    const yaw = part.yaw != null ? part.yaw : (part.rotY || 0);
    if (item.name === 'match' && item.assembled && item.assembled.role === 'onTop') {
      // 倒置在容器口的火柴：保持倒置姿态，高度取存档值（不按桌面支撑补偿）
      item._keepBase = true;
      if (Number.isFinite(part.gap)) item.matchGap = part.gap;
      item.pose = { pitch: 180, yaw: Number.isFinite(Number(yaw)) ? Number(yaw) : 0 };
      this._applyPose(item, { keepContents: true });
      return;
    }
    if (pitch || yaw || part.inverted) {
      item.pose = { pitch: part.inverted && pitch === 0 ? 180 : pitch, yaw };
      this._applyPose(item, { keepContents: true });
    }
  }

  /** 只尝试把 root 自己装到附近兼容的 host 上（不把周围散件也吸过来） */
  _attachRootOnly(item) {
    const rules = ASSEMBLY[item.name];
    if (!rules) return false;
    for (const rule of rules) {
      for (const hname of rule.hosts) {
        let best = null, bestD = Infinity;
        for (const p of this.placed) {
          if (p === item || p.name !== hname) continue;
          const d = this._distBetween(p, item);
          if (d > ASSEMBLE_RANGE || d >= bestD) continue;
          best = p; bestD = d;
        }
        if (best && this._attachTo(best, item, rule.role)) return true;
      }
    }
    return false;
  }

  /**
   * 手持组合仪器放到 (x, z)；opts.attachTo={ host, role } 时直接组装到指定仪器上。
   * 按根仪器走智能放置，再按相对偏移还原其余部件与各自姿态（含倒置/倾斜）。
   * 返回 { ok, items } 或 { ok:false, reason }。
   */
  restoreCombo(combo, x, z, rotY = 0, opts = {}) {
    if (!combo || !Array.isArray(combo.parts) || !combo.parts.length) return { ok: false, reason: '没有可放置的仪器' };
    const rootPart = combo.parts[0];
    const attach = opts && opts.attachTo;
    const multi = combo.parts.length > 1;
    let root;
    if (attach && attach.role === 'hoseJoin') {
      // 手持导气管对准另一根导气管按 F：两者之间生成软管（见 joinTubesWithHose）
      const jr = this.joinTubesWithHose(attach.host, null, x, z);
      if (!jr.ok) return { ok: false, reason: jr.reason };
      this._restorePartState(jr.tube, rootPart);
      return { ok: true, items: [jr.tube, jr.hose] };
    }
    if (attach && attach.role === 'toCondenser' && attach.host && attach.host.name === 'condenser') {
      // 手持导气管对准冷凝管按 F：管子尖端（tubeIn）插到冷凝管进气口，管身立在进气口外侧、出气臂朝外；
      // 附近一端悬空的胶管会自动拉过来套住出气臂（见 _relinkOpenHose）
      const vin = this.portsOf(attach.host).find((p) => p.type === 'vaporIn');
      if (!vin) return { ok: false, reason: '冷凝管没有进气口' };
      // 导气管模型长端在局部 -X、尖端在 (-0.068, 0.005)；绕 Z 转 +90° 后尖端在 (0.005, -0.068)（长端竖直朝下）。
      // 让尖端正好落在进气口：物体位置 = 进气口 + R(yaw)·(0.005, 0.068)，出气臂朝背离冷凝管的方向
      const away = vin.dir && Math.hypot(vin.dir.x, vin.dir.z) > 0.2 ? Math.atan2(-vin.dir.z, vin.dir.x) : 0;
      const yawDeg = ((away / DEG) % 360 + 360) % 360;
      const off = new THREE.Vector3(0.005, 0.068, 0).applyQuaternion(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), away));
      const root2 = this.placeItem('delivery_tube', vin.pos.x + off.x, vin.pos.z + off.z, 0, { skipAssemble: true, y: vin.pos.y + off.y });
      if (!root2) return { ok: false, reason: '导气管放置失败' };
      root2._mountRoll = Math.PI / 2;
      root2._keepBase = true;
      root2.pose = { pitch: 0, yaw: yawDeg };
      this._restorePartState(root2, rootPart);
      root2._mountRoll = Math.PI / 2;
      root2._keepBase = true;
      root2.pose = { pitch: 0, yaw: yawDeg };
      this._applyPose(root2, { keepContents: true });
      this.rebakeItem(root2);
      const tip = this.portsOf(root2).find((p) => p.type === 'tubeIn');
      if (tip && tip.pos.distanceTo(vin.pos) > 0.02) { this.removeItem(root2.id); return { ok: false, reason: '导气管够不到冷凝管进气口' }; }
      const relinked = this._relinkOpenHose(root2);
      this.recomputeGasTopology();
      return { ok: true, items: [root2], relinked };
    }
    if (attach && attach.host && this.placed.indexOf(attach.host) >= 0) {
      root = this.placeItem(rootPart.name, attach.host.x, attach.host.z, rotY, { skipAssemble: true });
      if (!root) return { ok: false, reason: '放置失败' };
      if (rootPart.name === 'match' && Number.isFinite(rootPart.gap)) root.matchGap = rootPart.gap;
      if (!this._attachTo(attach.host, root, attach.role || 'onTop')) {
        this.removeItem(root.id);
        return { ok: false, reason: '无法组装到这里' };
      }
      this.rebakeItem(root);
    } else {
      const pos = this.resolvePlacement(rootPart.name, x, z, rotY, {});
      if (!pos || !pos.valid) return { ok: false, reason: (pos && pos.reason) || '这里放不下' };
      root = this.placeItem(rootPart.name, pos.x, pos.z, rotY, { skipAssemble: multi });
      if (!root) return { ok: false, reason: '放置失败' };
      if (multi && this._attachRootOnly(root)) this.rebakeItem(root);
    }
    this._restorePartState(root, rootPart);
    const items = [root];
    const rootQ = root.object.quaternion || new THREE.Quaternion();
    for (let i = 1; i < combo.parts.length; i++) {
      const part = combo.parts[i];
      const hostItem = items[part.host >= 0 ? part.host : 0] || root;
      const rel = new THREE.Vector3(part.dx || 0, part.dy || 0, part.dz || 0).applyQuaternion(rootQ);
      const cx = root.x + rel.x;
      const cz = root.z + rel.z;
      const cy = root.object.position.y + rel.y;
      const child = this.placeItem(part.name, cx, cz, part.rotY, { skipAssemble: true, y: cy });
      if (!child) continue;
      child.assembled = { hostId: hostItem.id, role: part.role || 'onTop' };
      child._poseBaseX = cx; child._poseBaseY = cy; child._poseBaseZ = cz;
      child.x = cx; child.z = cz; child.y = cy;
      child.object.position.set(cx, cy, cz);
      child.object.updateMatrixWorld(true);
      this._restorePartState(child, part);
      this.rebakeItem(child);
      items.push(child);
    }
    this.recomputeGasTopology();
    // 放回去的导气管若靠近一端悬空的胶管 → 胶管拉伸过来套住它（Q 取起导气管 B → 移到收集容器 → F）
    let relinked = false;
    if (root.name === 'delivery_tube') relinked = this._relinkOpenHose(root);
    return { ok: true, items, relinked };
  }

  /**
   * 把软管另一端套到导气管 childB 的出气臂上（childB 位置不动）：软管一端留在发生装置侧导气管的出气口，
   * 另一端拉到 childB 处 —— 软管是橡胶的，长度 / 朝向随之改变（见 fitHose）。返回 { ok, reason? }。
   */
  relinkHoseTo(hose, childB) {
    if (!hose || !childB || hose.name !== 'rubber_hose' || childB.name !== 'delivery_tube') return { ok: false, reason: '不是导气管' };
    if (!(hose.assembled && hose.assembled.role === 'hose')) return { ok: false, reason: '软管没有套在导气管上' };
    const hostA = this.placed.find((p) => p.id === hose.assembled.hostId);
    if (!hostA) return { ok: false, reason: '软管另一端没有导气管' };
    const pa = this.portsOf(hostA).find((p) => p.type === 'tubeOut');
    const pb = this.portsOf(childB).find((p) => p.type === 'tubeOut');
    if (!pa || !pb) return { ok: false, reason: '找不到管口' };
    if (pa.pos.distanceTo(pb.pos) > HOSE_REACH_MAX) return { ok: false, reason: '导气管离胶管太远，套不上' };
    const prev = childB.assembled ? { ...childB.assembled } : null;
    childB.assembled = { hostId: hose.id, role: 'hose_end' };
    childB._mountRoll = Math.PI / 2;
    childB._keepBase = true;
    if (!childB.pose) childB.pose = { pitch: 0, yaw: 0 };
    childB.pose.pitch = 0;
    if (!this.fitHose(hose, childB, pa.pos, pb.pos)) {
      childB.assembled = prev;
      return { ok: false, reason: '软管无法拉到这里' };
    }
    this.recomputeGasTopology();
    return { ok: true };
  }

  /**
   * 软管形状：A 口钉在 pa（发生装置侧导气管出气口），B 口拉到 pb（第二根导气管出气臂）。
   * 软管模型是沿局部 X 的管 + 两端套口，端口在 ±0.098 m —— 沿 X 缩放 hoseScale 倍即可任意拉伸，
   * 朝向取 pa→pb 方向；导气管 B 的 yaw 跟随软管的水平方向。
   */
  fitHose(hose, childB, pa, pb) {
    const dir = pb.clone().sub(pa);
    const L = dir.length();
    if (!(L > 0.03)) return false;
    dir.divideScalar(L);
    const s = Math.max(0.25, Math.min(12, L / HOSE_BASE_SPAN));
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
    hose.object.quaternion.copy(q);
    hose.object.scale.set(s, 1, 1);
    hose.hoseScale = s;
    const off = new THREE.Vector3(0, HOSE_PORT_Y, 0).applyQuaternion(q);
    hose.object.position.copy(pa).add(pb).multiplyScalar(0.5).sub(off);
    hose.x = hose.object.position.x; hose.z = hose.object.position.z; hose.y = hose.object.position.y;
    if (!hose.pose) hose.pose = { pitch: 0, yaw: 0 };
    hose.pose.pitch = 0;
    if (Math.hypot(dir.x, dir.z) > 0.25) hose.pose.yaw = ((Math.atan2(-dir.z, dir.x) / DEG) % 360 + 360) % 360;
    hose._keepBase = true;
    hose.object.updateMatrixWorld(true);
    if (childB) {
      childB.pose.yaw = hose.pose.yaw;
      childB.object.updateMatrixWorld(true);
      this.rebakeItem(childB);
    }
    this.rebakeItem(hose);
    return true;
  }

  /**
   * 导气管 tube 放下后：附近若有一端悬空的软管（已套在发生装置的导气管上、另一端没有导气管），
   * 就把软管另一端拉到这根管子上。返回 true 表示已套上。
   */
  _relinkOpenHose(tube) {
    if (!tube || tube.name !== 'delivery_tube' || this._tubeOutBusy(tube)) return false;
    const pb = this.portsOf(tube).find((p) => p.type === 'tubeOut');
    if (!pb) return false;
    let best = null, bestD = Infinity;
    for (const h of this.placed) {
      if (h.name !== 'rubber_hose' || !(h.assembled && h.assembled.role === 'hose')) continue;
      if (this.placed.some((c) => c !== tube && c.assembled && c.assembled.hostId === h.id && c.assembled.role === 'hose_end')) continue;
      const d = h.object.position.distanceTo(pb.pos);
      if (d < bestD) { best = h; bestD = d; }
    }
    if (!best) return false;
    const r = this.relinkHoseTo(best, tube);
    if (r.ok && this.onToast) this.onToast('导气管已套到胶管末端，胶管已拉伸');
    return !!r.ok;
  }

  /** 手持仪器的画面模型（挂在相机前显示）：按组合件的相对位置与姿态拼出来，最长边不超过 0.24m */
  buildHeldModel(combo) {
    if (!combo || !Array.isArray(combo.parts) || !combo.parts.length) return null;
    const g = new THREE.Group();
    g.name = 'lab-held-model';
    for (const part of combo.parts) {
      const obj = this._instantiate(part.name);
      const pitch = part.pitch != null ? part.pitch : (part.tiltDeg || 0);
      const yaw = part.yaw != null ? part.yaw : (part.rotY || 0);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch * DEG, yaw * DEG, 0, 'YXZ'));
      obj.quaternion.copy(q);
      obj.position.set(part.dx || 0, part.dy || 0, part.dz || 0);
      // 倾斜 / 倒置时补偿最低点，避免手持模型穿过组合中的 host
      const b = new THREE.Box3().setFromObject(obj);
      if (!b.isEmpty()) obj.position.y -= b.min.y - (part.dy || 0);
      g.add(obj);
      if (part.lit && part.name === 'match') {
        const flame = new THREE.Mesh(
          new THREE.ConeGeometry(0.006, 0.022, 10, 1, true),
          new THREE.MeshBasicMaterial({ color: 0xffa63a, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }),
        );
        flame.position.set(obj.position.x, obj.position.y + 0.074, obj.position.z);
        flame.name = 'lab-flame';
        g.add(flame);
      }
    }
    g.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(g);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.03);
    const scale = box.isEmpty() ? 1 : Math.min(1, 0.24 / maxDim);
    const holder = new THREE.Group();
    holder.name = 'lab-held-holder';
    holder.scale.setScalar(this.scale); // 手持仪器与放大后的实验室仪器同比例
    g.scale.setScalar(scale);
    if (!box.isEmpty()) {
      const c = box.getCenter(new THREE.Vector3());
      g.position.set(-c.x * scale, -c.y * scale, -c.z * scale);
    }
    holder.add(g);
    holder.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = false;
      o.receiveShadow = false;
      o.frustumCulled = false;
    });
    return holder;
  }

  /**
   * 手持组合仪器时，判断能否把其中某件组装到准星所指的 hover 上。
   * 返回 { mode: 'attachToHover', role, host, childName } 或 null。
   */
  findAssemblyForHeld(combo, hover) {
    if (!combo || !Array.isArray(combo.parts) || !combo.parts.length || !hover || !hover.name) return null;
    if (hover.isBottle || hover.name === 'reagent_shelf' || hover.name === 'fume_hood') return null;
    // 接胶管：手里只有一根导气管、准星指着另一根「出气臂还空着」的导气管 → 在两者之间生成软管
    if (combo.parts.length === 1 && combo.parts[0].name === 'delivery_tube' && hover.name === 'delivery_tube'
      && !this._tubeOutBusy(hover)) {
      return { mode: 'attachToHover', role: 'hoseJoin', host: hover, childName: 'delivery_tube' };
    }
    // 接冷凝管：手里只有一根导气管、准星指着冷凝管 → 管子尖端插到冷凝管进气口
    if (combo.parts.length === 1 && combo.parts[0].name === 'delivery_tube' && hover.name === 'condenser'
      && !this._tubeOutBusy(hover)) {
      return { mode: 'attachToHover', role: 'toCondenser', host: hover, childName: 'delivery_tube' };
    }
    for (const part of combo.parts) {
      const rules = ASSEMBLY[part.name];
      if (!rules) continue;
      for (const rule of rules) {
        if (rule.heldOnly) continue; // heldOnly 规则只走上面的专门判定
        if (rule.hosts.indexOf(hover.name) >= 0) {
          return { mode: 'attachToHover', role: rule.role, host: hover, childName: part.name };
        }
      }
    }
    return null;
  }

  /** 导气管的出气臂是否已经被软管 / 别的导气管占用（占用后就不能再接胶管） */
  _tubeOutBusy(tube) {
    return this.placed.some((p) => p !== tube && p.assembled && p.assembled.hostId === tube.id
      && (p.assembled.role === 'hose' || p.assembled.role === 'hose_end'));
  }

  /**
   * 手持导气管 newTube 对准 hostTube 按 F：在两者之间生成橡胶软管。
   * 软管套住 hostTube 的出气臂（role=hose），新导气管再套到软管另一端（role=hose_end），
   * 新导气管落在软管出气方向、距 hostTube 0.22 m 处（桌面高度），之后玩家可 Q 取起它移到收集容器口。
   * 返回 { ok, hose, tube } 或 { ok:false, reason }。
   */
  joinTubesWithHose(hostTube, newTube, x, z) {
    if (!hostTube) return { ok: false, reason: '没有可连接的导气管' };
    if (this._tubeOutBusy(hostTube)) return { ok: false, reason: '这根导气管的出气口已经接了软管' };
    const hose = this.placeItem('rubber_hose', hostTube.x, hostTube.z, 0, { skipAssemble: true });
    if (!hose) return { ok: false, reason: '软管放置失败' };
    if (!this._attachTo(hostTube, hose, 'hose')) { this.removeItem(hose.id); return { ok: false, reason: '无法套住出气口' }; }
    this.rebakeItem(hose);
    // 新导气管落在软管另一端的出气方向上；玩家给了目标点就用它（限 0.12 ~ 1.4 m）
    // 新导气管的位置由 _attachTo(hose, tube, 'hose_end') 按软管 hoseB 口精确定位，这里只需放到附近（玩家给的目标点方向）
    const pb = this.portsOf(hose).find((p) => p.type === 'hoseB');
    let dir = pb && pb.dir ? pb.dir.clone() : new THREE.Vector3(1, 0, 0);
    dir.y = 0;
    if (dir.lengthSq() < 1e-6) dir.set(1, 0, 0);
    dir.normalize();
    const anchor = pb ? pb.pos : hose.object.position;
    const tube = this.placeItem('delivery_tube', anchor.x + dir.x * 0.02, anchor.z + dir.z * 0.02, 0, { skipAssemble: true });
    if (!tube) { this.removeItem(hose.id); return { ok: false, reason: '导气管放置失败' }; }
    if (!this._attachTo(hose, tube, 'hose_end')) {
      this.removeItem(tube.id); this.removeItem(hose.id);
      return { ok: false, reason: '导气管无法套到软管上' };
    }
    this.rebakeItem(tube);
    this.recomputeGasTopology();
    return { ok: true, hose, tube };
  }

  /**
   * 空手按 F「组装」：把准星指的仪器和附近散落的兼容仪器按 ASSEMBLY 规则就近装起来
   * （自己装到附近 host 上；附近散件吸到自己身上；再往下一层同理）。返回描述数组。
   */
  assembleNearby(item, depth = 0) {
    if (!item || this.placed.indexOf(item) < 0) return [];
    const out = [];
    const labelOf = (n) => {
      const m = LAB_ITEMS.find((i) => i.name === n);
      return m ? m.label : n;
    };
    const attach = (host, child, role) => {
      if (!this._attachTo(host, child, role)) return false;
      this.rebakeItem(host);
      this.rebakeItem(child);
      out.push(labelOf(host.name) + ' + ' + labelOf(child.name));
      return true;
    };
    const pullKids = (host, depth) => {
      if (depth > 2) return;
      const kids = HOST_CHILDREN[host.name];
      if (!kids) return;
      for (const { child: cname, role } of kids) {
        for (const p of this.placed.slice()) {
          if (p === host || p.name !== cname) continue;
          // 已搭在容器口上的导气管，软管装好后要改插到软管末端（hose_end）——
          // 否则玩家先放第二根导管再套软管时，导管永远不会接到软管上
          const reaim = role === 'hose_end' && p.assembled && p.assembled.role === 'onTop';
          if (p.assembled && !reaim) continue;
          // 橡胶软管是软的、可以任意长：软管已套住一端后，另一端去吸附桌上任意位置的第二根导气管（不受 0.3 m 装配半径限制），
          // 否则玩家把第二根管子放在水槽旁边（离软管远一点）就永远接不上
          const reach = host.name === 'rubber_hose' && cname === 'delivery_tube' && role === 'hose_end' ? 1.5 : (reaim ? 0.5 : ASSEMBLE_RANGE);
          const hx = host.object ? host.object.position.x : host.x, hz = host.object ? host.object.position.z : host.z;
          if (Math.hypot(p.x - hx, p.z - hz) > reach) continue;
          if (attach(host, p, role)) pullKids(p, depth + 1);
        }
      }
    };
    if (!item.assembled) {
      const rules = ASSEMBLY[item.name];
      if (rules) {
        for (const rule of rules) {
          let best = null, bestD = Infinity;
          for (const hname of rule.hosts) {
            for (const p of this.placed) {
              if (p === item || p.name !== hname) continue;
              if (rule.invertedOnly && !item.inverted) continue;
              // 已经挂在自己身上的子件不能再当自己的 host（软管套住某根导气管后，那根管子又把软管当 host → 互相成环，另一端永远接不上）
              if (p.assembled && p.assembled.hostId === item.id) continue;
              // 软管优先套在「已经插在胶塞上」的导气管出气口：另一端留给散放的第二根管子（hose_end），
              // 否则软管先套住散管、散管又把软管当 host，发生装置那一侧就断开了
              // 距离按真实摆放位置算：被夹持 / 插在塞子上的器件 item.x 可能还是放桌面时的旧值
              const px = p.object ? p.object.position.x : p.x, pz = p.object ? p.object.position.z : p.z;
              const ix = item.object ? item.object.position.x : item.x, iz = item.object ? item.object.position.z : item.z;
              const d = Math.hypot(px - ix, pz - iz) - (item.name === 'rubber_hose' && p.assembled ? 0.05 : 0);
              if (d > ASSEMBLE_RANGE || d >= bestD) continue;
              best = p; bestD = d;
            }
          }
          if (best && attach(best, item, rule.role)) break;
        }
      }
    }
    pullKids(item, 0);
    if (item.assembled) {
      const host = this.placed.find((p) => p.id === item.assembled.hostId);
      if (host) pullKids(host, 0);
      // 导气管先插到软管末端（hose_end）时，软管另一端还没套住别的导气管：让软管自己也去做一次规则组装，
      // 把附近的散管吸到另一端 —— 否则玩家后放的那根管子永远接不上，气路断在软管这一节
      if (depth < 2 && item.assembled.role === 'hose_end' && host && host.name === 'rubber_hose' && !host.assembled) {
        out.push(...this.assembleNearby(host, depth + 1));
      }
    }
    this.recomputeGasTopology();
    return out;
  }

  // =========================================================================
  // 拆解：把组装在一起的部件拆下来放回桌面（与 F 组装互为逆操作）
  // =========================================================================
  /** 是否可拆：自身是某台仪器上的子件，或身上挂着子件 */
  canDisassemble(item) {
    if (!item || this.placed.indexOf(item) < 0) return false;
    if (item.assembled) return true;
    return this.placed.some((p) => p.assembled && p.assembled.hostId === item.id);
  }

  /**
   * 拆解：对准子件 → 只拆下它（连同挂在它自己上的子件一起搬走）；
   * 对准主机 → 拆下挂在它上面的全部直接子件。拆下的部件落到旁边桌面空位，恢复独立摆放。
   * 返回 { ok, detached: [标签...] }。
   */
  disassemble(item) {
    if (!this.canDisassemble(item)) return { ok: false, detached: [] };
    const labelOf = (n) => { const m = LAB_ITEMS.find((i) => i.name === n); return m ? m.label : n; };
    const targets = item.assembled
      ? [item]
      : this.placed.filter((p) => p.assembled && p.assembled.hostId === item.id);
    const detached = [];
    // 先拆最外层的（子件先于其内部件），拆完一件后后面的还能正常找 host
    for (const t of targets.slice().sort((a, b) => this._assemblyDepth(b) - this._assemblyDepth(a))) {
      if (this._detachToTable(t)) detached.push(labelOf(t.name));
    }
    if (detached.length) this.recomputeGasTopology();
    return { ok: detached.length > 0, detached };
  }

  /** 组装层级深度（独立件 0，夹在铁架台上的 1，挂在它上面的 2 …） */
  _assemblyDepth(item) {
    let d = 0, cur = item;
    const seen = new Set();
    while (cur && cur.assembled && !seen.has(cur.id)) {
      seen.add(cur.id);
      const h = this.placed.find((p) => p.id === cur.assembled.hostId);
      if (!h) break;
      d++;
      cur = h;
    }
    return d;
  }

  /** 把一件子件（连同挂在它上面的子树）从 host 上拆下，挪到附近桌面空位并恢复独立姿态 */
  _detachToTable(p) {
    if (!p || !p.assembled) return false;
    const host = this.placed.find((q) => q.id === p.assembled.hostId) || null;
    // 先收集要一起搬走的子树（p 的子孙）
    const members = [p];
    const collect = (h) => {
      for (const c of this.placed) {
        if (c === p || members.indexOf(c) >= 0) continue;
        if (c.assembled && c.assembled.hostId === h.id) { members.push(c); collect(c); }
      }
    };
    collect(p);
    // 先找桌面空位（找位时还不能脱离/改坐标，否则失败后会留下半拆状态）
    const spot = this._findDetachSpot(p, members, host);
    if (!spot) return false;

    // 脱离 host：清掉装配姿态修正与夹点（它们只在装配态成立）
    const wasMounted = !!p._mountRoll || !!p._keepBase;
    p.assembled = null;
    p._mountRoll = 0;
    p._keepBase = false;
    p._clampPivot = null;
    if (p.name === 'match') {
      // 火柴放回桌面：恢复直立，高度档位复位
      p.matchGap = undefined;
      p.pose = { pitch: 0, yaw: 0 };
      p.inverted = false;
    }

    const oldX = p.object.position.x, oldY = p.object.position.y, oldZ = p.object.position.z;
    p.x = spot.x; p.z = spot.z;
    p._poseBaseX = spot.x; p._poseBaseZ = spot.z;
    p._poseBaseY = spot.y;
    p.y = spot.y;
    if (wasMounted || (p.pose && (p.pose.pitch || p.pose.yaw))) {
      // 保留倾角/朝向，但按桌面支撑补偿重新落地（清掉的 _mountRoll 不再介入）
      this._applyPose(p, { keepContents: true });
    } else {
      p.object.position.set(spot.x, spot.y, spot.z);
      p.object.updateMatrixWorld(true);
      this.rebakeItem(p);
    }
    const dxw = p.object.position.x - oldX;
    const dyw = p.object.position.y - oldY;
    const dzw = p.object.position.z - oldZ;
    if (Math.abs(dxw) + Math.abs(dyw) + Math.abs(dzw) > 1e-6) {
      for (const c of members) {
        if (c === p) continue;
        c.x += dxw; c.z += dzw;
        c.object.position.x += dxw; c.object.position.y += dyw; c.object.position.z += dzw;
        c.y = c.object.position.y;
        c._poseBaseX = (c._poseBaseX || 0) + dxw;
        c._poseBaseY = (c._poseBaseY || 0) + dyw;
        c._poseBaseZ = (c._poseBaseZ || 0) + dzw;
        if (c._clampPivot) { c._clampPivot.x += dxw; c._clampPivot.y += dyw; c._clampPivot.z += dzw; }
        c.object.updateMatrixWorld(true);
        this.rebakeItem(c);
      }
    }
    return true;
  }

  /** 为拆下的整组部件在 host 附近找一块不压其它仪器的桌面空位（找不到返回 null） */
  _findDetachSpot(p, members, host) {
    // 用真实包围盒判断重叠（比 footprint 的 0.86 折扣严格，细长试管贴到酒精灯边上也算冲突）
    const mkEx = [];
    for (const m of members) {
      const box = this._containerBox(m);
      if (box) mkEx.push({ m, box });
    }
    if (!mkEx.length) return null;
    const memberIds = new Set(members.map((m) => m.id));
    const oth = [];
    for (const q of this.placed) {
      if (memberIds.has(q.id)) continue;
      const box = this._containerBox(q);
      if (box) oth.push({ q, box });
    }
    const okAt = (x, z) => {
      const dx = x - p.x, dz = z - p.z;
      for (const e of mkEx) {
        const b = e.box;
        const cx = (b.min.x + b.max.x) * 0.5 + dx, cz = (b.min.z + b.max.z) * 0.5 + dz;
        if (!this._tableAt(cx, cz)) return false;
        for (const o of oth) {
          const ob = o.box;
          const ox = Math.min(b.max.x + dx, ob.max.x) - Math.max(b.min.x + dx, ob.min.x);
          const oz = Math.min(b.max.z + dz, ob.max.z) - Math.max(b.min.z + dz, ob.min.z);
          if (ox > 0 && oz > 0) return false;
        }
      }
      return true;
    };
    const cx = host ? host.x : p.x, cz = host ? host.z : p.z;
    // 从离 host 最近的一圈向外找；12 个方向里优先背离 host 的一侧
    const away = Math.atan2(p.z - cz, p.x - cx);
    const dirs = [];
    for (let k = 0; k < 12; k++) {
      const a = away + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 6);
      dirs.push({ x: Math.cos(a), z: Math.sin(a) });
    }
    for (let rad = 0.06; rad <= 1.2 + 1e-6; rad += 0.06) {
      for (const d of dirs) {
        const x = p.x + d.x * rad, z = p.z + d.z * rad;
        if (!okAt(x, z)) continue;
        return { x, y: this.getTopSurfaceY(x, z), z };
      }
    }
    return null;
  }

  /**
   * 把一次成功反应的结果落到容器上。反应不是瞬间完成的：按现象类型持续一段时间（duration 秒），
   * 液面颜色 / 沉淀 / 气泡 / 导气逐帧推进（见 _updateReaction），结束后才换成最终产物。
   * opts.instant = true 时跳过过程立即完成（兜底 / 自动化测试用）。
   */
  applyReaction(item, hit, opts) {
    return this.startReaction(item, hit, opts);
  }

  /** 记录已完成的实验现象（供「实验手册」判定完成度） */
  _logExperiment(rec) {
    if (!Array.isArray(this.experimentLog)) this.experimentLog = [];
    const key = rec.kind + ':' + (rec.equation || rec.title || '');
    if (this.experimentLog.some((e) => e.key === key)) return;
    this.experimentLog.push({ ...rec, key });
    if (this.experimentLog.length > 200) this.experimentLog.shift();
  }

  startReaction(item, hit, opts) {
    if (!item || !hit || !hit.result || !hit.result.ok) return null;
    this._logExperiment({
      kind: 'reaction',
      equation: hit.result.equation || '',
      title: (hit.rule && hit.rule.title) || hit.result.equation || '',
      formulas: (item.contents || []).map((c) => c.formula).filter(Boolean),
    });
    // 先收尾上一段反应，再基于最新 contents 做化学计量与动力学规划
    if (item.reaction) this._finishReaction(item);
    const instant = !!(opts && opts.instant);
    const plan = this._planReaction(item, hit);
    const comp = this.gasNetwork.get(item.id);
    const heated = this.isHeated(item);
    const kin = initKinetics(item, hit, plan.stoich, {
      sealed: !!(comp && comp.sealed),
      ignited: heated || (Array.isArray(hit.rule && hit.rule.fx) && hit.rule.fx.indexOf('boom') >= 0),
    });
    const eta = kin ? estimateDuration(kin, item.temperatureK) : 0;
    if (instant || !kin || !(Number.isFinite(eta) && eta > 0.05)) {
      // 单一注气入口：瞬时反应按真实摩尔数注入全部气态产物与总反应热
      if (kin) {
        for (const p of kin.products) {
          if (p.activity === 'gas') this._routeGasMol(item, p.formula, p.coeff * kin.extentMax);
        }
        if (Number.isFinite(kin.dH)) {
          item._reactionHeatJ = (item._reactionHeatJ || 0) - kin.dH * 1000 * kin.extentMax;
        }
      } else if (plan.gases && plan.gases.length) {
        this._routeGas(item, plan.gases);
      }
      if (plan.gasReactants && plan.gasReactants.length) {
        for (const g of plan.gasReactants) this._consumeGasMol(item, g.formula, g.coeff * plan.extent);
      }
      this._applyFinal(item, plan, true);
      return { duration: 0, instant: true, progress: 1, extent: plan.extent };
    }
    const S = this._initLiqState(item);
    const baseRgb = S.has ? S.rgb.slice() : mixLiquidRgb((item.contents || []).filter((c) => c.kind === 'liquid'));
    const finalLiquids = plan.finalContents.filter((c) => c.kind === 'liquid');
    const prodRgb = finalLiquids.length ? mixLiquidRgb(finalLiquids) : baseRgb;
    const gasPhen = plan.finalPhen.indexOf('gas') >= 0 || plan.gases.length > 0;
    const reaction = {
      hit, kin, t: 0, duration: Math.max(0.1, Math.round(eta * 10) / 10), progress: 0,
      finalContents: plan.finalContents, finalPhen: plan.finalPhen,
      gases: plan.gases, gasLeft: plan.gases.slice(),
      gasCarry: 0, bubbleTimer: 0,
      baseRgb, prodRgb,
      extent: plan.extent, limiting: plan.limiting, totalMass: plan.totalMass, productMass: plan.productMass,
      gasReact: plan.gasReactants || [], gasUsed: {},
      dH: hit && hit.result && hit.result.thermo ? hit.result.thermo.dH : NaN,
      solidAmount: precipAmountOf(plan.solidMass),
      boomAt: plan.fx.indexOf('boom') >= 0 ? 0.32 : -1,
      boomDone: false,
      fxSpawned: false,
      precipColor: (plan.finalContents.find((c) => c.kind === 'solid') || {}).color || '#f0f0e8',
      label: (hit.rule && hit.rule.title) || hit.result.equation || '',
    };
    item.reaction = reaction;
    this._ensureFloatText();
    if (this._floatText) this._floatText.update(0, [item], this.paused, this);
    // 立刻有反馈：产气先冒泡；放热 / 烟等在开始时先出一波（爆炸等进度到 0.3 再炸）
    if (gasPhen) this._startBubbles(item);
    if (reaction.boomAt < 0 && plan.fx.length) {
      this._spawnPhenomenaFx(item, plan.fx);
      reaction.fxSpawned = true;
    }
    return reaction;
  }

  /**
   * 解析产物 + 按相对分子质量算变化量（不改场景）：
   *   m/M → n（mol）；限量反应物定 ξ；产物质量 = 系数 × ξ × M；未反应完的过量反应物保留。
   */
  _planReaction(item, hit) {
    const eq = hit.result.equation;
    const phen = Array.isArray(hit.result.phenomena) ? hit.result.phenomena.slice() : [];
    const ruleFx = hit.rule && Array.isArray(hit.rule.fx) ? hit.rule.fx.slice() : [];
    for (const f of ruleFx) if (phen.indexOf(f) < 0) phen.push(f);
    const hadLiquid = Array.isArray(item.contents) && item.contents.some((c) => c && c.kind === 'liquid');
    const contents = Array.isArray(item.contents) ? item.contents : [];

    // 1) 每条内容物按 M 换算物质的量；算不出 M（指示剂代号等）的当旁观者
    const reactants = [];
    for (const c of contents) {
      if (!c || !c.formula) continue;
      const mass = Number(c.mass) > 0 ? Number(c.mass) : kindDoseMass(c.kind);
      reactants.push({ formula: c.formula, mass });
    }
    const stoich = computeStoich(reactants, eq);
    const eqFormulas = new Set(stoich.reactants.map((r) => r.formula));
    const leftoverBy = {};
    for (const row of stoich.reactants) {
      leftoverBy[row.formula] = { mol: row.leftover, mass: row.mw ? row.leftover * row.mw : 0, mw: row.mw, coeff: row.coeff, mol0: row.mol };
    }
    // 气相反应物（contents 里的气体条目是气腔投影）：反应推进时要按 ξ 同步从气腔真实抽取
    const comp = this.gasNetwork.get(item.id);
    const gasSet = new Set(contents.filter((c) => c && c.kind === 'gas' && c.formula).map((c) => c.formula));
    const gasReactants = (stoich.reactants || [])
      .filter((r) => comp && gasSet.has(r.formula) && r.consumed > 0)
      .map((r) => ({ formula: r.formula, coeff: r.coeff, mol0: r.mol }));

    // 2) 最终内容物：先放「剩余反应物 + 旁观者」（过量未反应的按剩余 mol × M 折算回质量）
    const finalContents = [];
    const seenLeft = new Set();
    for (const c of contents) {
      if (!c || !c.formula) continue;
      // 气体由气腔唯一管理（剩余/旁观气体下一帧 _projectGas 会重新投影），不写进 contents 静态表
      if (c.kind === 'gas' && comp) continue;
      if (!eqFormulas.has(c.formula)) { finalContents.push({ ...c }); continue; }
      const info = leftoverBy[c.formula];
      if (!info || !info.mw) { finalContents.push({ ...c }); continue; } // M 未知：原样保留
      if (!(info.mass > 0.0004)) continue;                               // 已消耗完
      if (seenLeft.has(c.formula)) continue;                             // 同种多份合并成一条剩余
      seenLeft.add(c.formula);
      finalContents.push({
        id: c.id, name: c.name, formula: c.formula, kind: c.kind, color: c.color,
        mass: Math.round(info.mass * 1000) / 1000, mw: info.mw, mol: info.mol,
      });
    }

    // 3) 产物：质量 = n × M；气体按份数（每份约 0.04 mol）
    const gases = [];
    let solidMass = 0;
    for (const p of stoich.products) {
      const f = p.formula;
      const app = describeAppearance(f);
      const d = Object.prototype.hasOwnProperty.call(SPECIES_DATA, f) ? SPECIES_DATA[f] : null;
      const state = d && d.state ? d.state : app.state;
      if (state === 'g' || app.kind === 'gas') {
        const units = gasUnitsOf(p.mol);
        for (let i = 0; i < units; i++) gases.push(f);
        continue;
      }
      let kind = 'liquid';
      if (app.kind === 'solid') {
        const inAq = Object.prototype.hasOwnProperty.call(SPECIES_DATA_AQ, f);
        const soluble = app.soluble === true || inAq || (hadLiquid && !INSOLUBLE_PRODUCTS.has(f) && app.soluble !== false);
        kind = soluble ? 'liquid' : 'solid';
      }
      if (kind === 'solid') solidMass += p.mass;
      const mw = p.mw || formulaMw(f);
      finalContents.push({
        id: f, name: app.known ? app.name : f, formula: f, kind,
        color: app.color || '#dfe9f4',
        colorless: kind === 'liquid' && app.colorless === true,
        mass: Math.round(p.mass * 1000) / 1000, mw: mw || null, mol: p.mol,
      });
    }
    return {
      finalContents, finalPhen: phen, gases, fx: ruleFx,
      dH: hit && hit.result && hit.result.thermo ? hit.result.thermo.dH : NaN,
      stoich, gasReactants, extent: stoich.extent || 0, limiting: stoich.limiting,
      totalMass: stoich.totalMass, productMass: stoich.productMass, solidMass,
    };
  }

  /** 反应推进（每帧，LabScene.update 里调用）：Arrhenius + 质量作用定律积分 → 颜色/沉淀/冒泡/导气/反应热 */
  _updateReaction(item, dt) {
    const r = item.reaction;
    if (!r) return;
    r.t += dt;
    const step = stepKinetics(r.kin, dt, { T: item.temperatureK });
    const p = step.progress;
    r.progress = p;
    // 反应焓逐子步释放，喂给热学模块升温，形成「升温 → k(T) 增大 → 加速」闭环
    if (step.heatJ) item._reactionHeatJ = (item._reactionHeatJ || 0) + step.heatJ;
    // 气态产物按真实摩尔速率注入物理气腔（不按动画秒数匀速发牌）
    for (const f in step.gasDelta) {
      if (step.gasDelta[f] > 0) this._routeGasMol(item, f, step.gasDelta[f]);
    }
    // 气相反应物按已反应进度 ξ 同步从气腔抽取（气体被溶液吸收/反应掉）
    if (r.gasReact && r.gasReact.length) {
      for (const g of r.gasReact) {
        const target = g.coeff * step.extent;
        const used = r.gasUsed[g.formula] || 0;
        if (target > used + 1e-12) {
          this._consumeGasMol(item, g.formula, target - used);
          r.gasUsed[g.formula] = target;
        }
      }
    }
    // 液体颜色沿进度渐变（不是瞬间跳色）
    const S = item._liqState;
    if (S && (S.has || r.finalContents.some((c) => c.kind === 'liquid'))) {
      const k = p * p * (3 - 2 * p);
      S.rgbTarget = [
        r.baseRgb[0] + (r.prodRgb[0] - r.baseRgb[0]) * k,
        r.baseRgb[1] + (r.prodRgb[1] - r.baseRgb[1]) * k,
        r.baseRgb[2] + (r.prodRgb[2] - r.baseRgb[2]) * k,
      ];
      // 液面涨幅跟着「生成/剩余液体的质量」走（不是按种数）
      const liqFinal = r.finalContents.filter((c) => c.kind === 'liquid');
      if (liqFinal.length) S.levelTarget = liquidLevelOf(liqFinal, this._liquidCapacityL(item));
    }
    // 沉淀逐渐析出
    if (r.finalContents.some((c) => c.kind === 'solid')) this._growPrecip(item, r, p);
    // 气泡持续产生（气泡特效寿命 4s，产气反应没结束就续上）
    if (r.gases.length) {
      r.bubbleTimer -= dt;
      if (!item._bubbles && r.bubbleTimer <= 0) { this._startBubbles(item); r.bubbleTimer = 1.5; }
    }
    // 爆炸：进度到 0.3 左右才炸（先有剧烈反应，再轰）
    if (r.boomAt >= 0 && !r.boomDone && p >= r.boomAt) {
      r.boomDone = true;
      const boomFx = (r.hit && r.hit.rule && Array.isArray(r.hit.rule.fx) && r.hit.rule.fx.length)
        ? r.hit.rule.fx : ['boom'];
      this._spawnPhenomenaFx(item, boomFx);
      r.fxSpawned = true;
    }
    if (step.done) this._finishReaction(item);
  }

  /** 反应中沉淀缓慢铺满杯底（scale 从 0.15 → 1） */
  _growPrecip(item, r, p) {
    let m = item._rxPrecip;
    if (!m || !m.parent) {
      const g = this._ensureFx(item);
      const box = this._containerBox(item);
      if (!box) return;
      const size = box.getSize(new THREE.Vector3());
      const bottom = box.min.y - item.object.position.y;
      const rad = Math.max(0.004, Math.min(size.x, size.z) * 0.5);
      const mat = new THREE.MeshStandardMaterial({ color: r.precipColor || '#f0f0e8', roughness: 0.92, transparent: true, opacity: 0.86 });
      m = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.58, rad * 0.6, 0.005, 16), mat);
      m.position.set(0, bottom + 0.0025, 0);
      m.castShadow = false;
      m.receiveShadow = false;
      m.name = 'lab-precip-rx';
      g.add(m);
      item._rxPrecip = m;
    }
    const s = Math.max(0.05, (r.solidAmount || 0.5) * (0.15 + 0.85 * p));
    m.scale.set(s, 1, s);
  }

  /** 反应收尾：补齐剩余动力学进度（气体 / 反应热），换成最终内容物并重画 */
  _finishReaction(item) {
    const r = item && item.reaction;
    if (!r) return;
    if (r.kin) {
      // 有动力学状态时只按未完成的 ξ 补齐，绝不走旧 gasLeft 兜底（否则重复注气）
      if (!r.kin.done) {
        const left = Math.max(0, r.kin.extentMax - r.kin.extent);
        if (left > 1e-9) {
          for (const p of r.kin.products) {
            if (p.activity === 'gas') this._routeGasMol(item, p.formula, p.coeff * left);
          }
          if (Number.isFinite(r.kin.dH)) {
            item._reactionHeatJ = (item._reactionHeatJ || 0) - r.kin.dH * 1000 * left;
          }
          r.kin.extent = r.kin.extentMax;
          r.kin.done = true;
          r.progress = 1;
          if (r.gasReact && r.gasReact.length) {
            for (const g of r.gasReact) {
              const target = g.coeff * r.kin.extentMax;
              const used = r.gasUsed[g.formula] || 0;
              if (target > used + 1e-12) {
                this._consumeGasMol(item, g.formula, target - used);
                r.gasUsed[g.formula] = target;
              }
            }
          }
        }
      }
    } else if (r.gasLeft && r.gasLeft.length) {
      this._routeGas(item, r.gasLeft.slice());
      r.gasLeft.length = 0;
    }
    item.reaction = null;
    this._applyFinal(item, r, !r.fxSpawned);
    // 反应收尾后记下当前气体指纹，避免同一组成被气液扫描反复重开（新气体通入会改变指纹再触发）
    item._gasDoneSig = this._gasSigOf(item);
  }

  _applyFinal(item, plan, spawnFx) {
    item.contents = (plan.finalContents || []).map((c) => ({ ...c }));
    item.phenomena = (plan.finalPhen || []).slice();
    this._enforceLiquidCapacity(item);
    const S = item._liqState;
    if (S) {
      const liq = item.contents.filter((c) => c.kind === 'liquid');
      if (liq.length) {
        S.levelTarget = liquidLevelOf(liq, this._liquidCapacityL(item));
        S.rgbTarget = mixLiquidRgb(liq);
      }
    }
    // 气体与反应焓由动力学逐子步注入（startReaction / _updateReaction / _finishReaction），此处不重复。
    // 无动力学状态（兜底调用）时才一次性注入反应热。
    if (!plan.kin && Number.isFinite(plan.dH) && Number.isFinite(plan.extent)) {
      item._reactionHeatJ = (item._reactionHeatJ || 0) - plan.dH * 1000 * plan.extent;
    }
    // 气腔里未反应完/旁观的气体重新投影回 contents（contents 里的气体只是投影副本）
    this._projectGas(item);
    this._syncContents(item);
    if (item.phenomena.indexOf('gas') >= 0) this._startBubbles(item);
    if (spawnFx && item.phenomena.length) this._spawnPhenomenaFx(item, item.phenomena);
    // 反应结束（含瞬时反应）也在容器上方留一条结果飘字
    const fxList = plan.fx || [];
    if (plan.label && (spawnFx || fxList.length)) {
      this._ensureFloatText();
      if (this._floatText) this._floatText.showBrief(item, plan.label, fxList.slice(0, 2).join(' · '), this);
    }
  }

  /** 取消正在进行的反应（清空 / 还原 / 移除容器） */
  _cancelReaction(item) {
    if (!item || !item.reaction) return;
    item.reaction = null;
  }

  /** 扫描受热容器：满足反应条件（可反应 / 达平衡）就自动开始反应（不需要点面板按钮） */
  /**
   * 容器里可以「受热分解」的化学式集合：只含固体 / 纯液体形态的物质。
   * 规则：① 试剂库的 liquid 试剂几乎都是水溶液，只有少数是纯液体；② 容器里还有水时沸点封顶 100 ℃，
   * 任何盐都不会分解（要先把水蒸干）；③ 按物质的分解温度判定（DECOMP_T）：酒精灯加热固体可到 400~600 ℃，
   * 需要更高温度的（CaCO₃ 825 ℃）在实验室里做不到，不能一加热就分解。
   */
  _decomposableFormulas(item) {
    if (!item || !Array.isArray(item.contents)) return new Set();
    const T = Number(item.temperatureK) || T_AMBIENT;
    const hasWater = item.contents.some((c) => c && c.kind === 'liquid' && c.formula === 'H2O' && Number(c.mass) > 0.05);
    if (hasWater) return new Set();
    const PURE_LIQUID = /^(C2H5OH|CH3CH2OH|CH3OH|CH3COOH|H2O2|Br2|C6H6)$/;
    const out = new Set();
    for (const c of item.contents) {
      if (!c || !c.formula) continue;
      const isSolid = c.kind === 'solid' || (c.kind === 'liquid' && PURE_LIQUID.test(c.formula));
      if (!isSolid) continue;
      if (T >= 273.15 + (DECOMP_T_C[c.formula] != null ? DECOMP_T_C[c.formula] : 110)) out.add(c.formula);
    }
    return out;
  }

  _scanHeatedReactions() {
    for (const item of this.placed) {
      if (item.reaction || !this.isHeated(item)) continue;
      if (!Array.isArray(item.contents) || !item.contents.length) continue;
      const formulas = item.contents.map((c) => c.formula).filter(Boolean);
      if (!formulas.length) continue;
      let hit = null;
      const T = Number(item.temperatureK) > 0 ? item.temperatureK : T_AMBIENT;
      try { hit = predictReaction(formulas, { T, forceFast: true, heat: true, catalysts: formulas, solid: this._decomposableFormulas(item) }); }
      catch (e) { hit = null; }
      if (!hit || !hit.result || !hit.result.ok) continue;
      const v = hit.result.verdict;
      if (v === 'feasible' || v === 'equilibrium') this.startReaction(item, hit);
    }
  }

  /** 气液反应扫描的去重指纹：当前容器内各气体组分的摩尔数（四舍五入到 1e-4 mol） */
  _gasSigOf(item) {
    const cs = Array.isArray(item && item.contents) ? item.contents : [];
    const parts = [];
    for (const c of cs) {
      if (c && c.formula && c.kind === 'gas') parts.push(c.formula + ':' + ((Number(c.mol) || 0).toFixed(4)));
    }
    parts.sort();
    return parts.join('|');
  }

  /** 扫描「气液接触」：容器内有液体且气腔里有富集气体（如 CO2 通入石灰水/NaOH 溶液）时自动触发反应 */
  _scanGasLiquidReactions() {
    for (const item of this.placed) {
      const cs = item.contents;
      if (!Array.isArray(cs) || !cs.length) continue;
      if (!cs.some((c) => c && c.kind === 'liquid') || !cs.some((c) => c && c.kind === 'gas')) continue;
      const sig = this._gasSigOf(item);
      if (!sig) continue;
      // 正在进行的气液反应已到平衡 / 近乎完成，又通入了新的气体：先收尾旧反应（换成最终内容物），
      // 再让新气体触发新一轮 —— 否则反应永远卡在「进行中」，后续通入的 CO₂ 一点也不被吸收
      if (item.reaction) {
        const r = item.reaction;
        const stalled = r.progress > 0.99 && sig !== item._gasReactSig;
        if (!stalled) continue;
        this._finishReaction(item);
      }
      if (item._gasDoneSig === sig) continue;
      item._gasReactSig = sig;
      let rx = null;
      try { rx = this.autoReact(item); } catch (e) { console.warn('[LabScene] 气液反应判定失败:', e); }
      if (!rx) item._gasDoneSig = sig;
    }
  }

  /** 实验桌上是否摆有蓝色钴玻璃（用于滤去钠黄、观察钾紫） */
  hasCobaltGlass() {
    return this.placed.some((p) => p.name === 'cobalt_glass');
  }

  /**
   * 电解（法拉第定律）：每 0.4 s 汇总一次各电解池的电流，Q = I·t，产物的物质的量 = Q / (z·F)。
   *  - 电解槽（electrolysis_cell）：本体就是液体容器，两根碳棒固定在槽里。
   *  - 碳棒电极（electrode_carbon）：必须插在同一个盛液容器里，经「溶液节点」与另一根导通。
   * 溶液决定产物与电阻：
   *  - 含 CuSO4：阴极析铜（红色固体）、阳极放 O2（2CuSO4 + 2H2O → 2Cu + O2 + 2H2SO4）
   *  - 含 NaCl：阴极 H2、阳极 Cl2，溶液生成 NaOH（2NaCl + 2H2O → H2 + Cl2 + 2NaOH）
   *  - 其它（水 / 稀硫酸 / 稀 NaOH）：2H2O → 2H2 + O2
   * 气体经 _routeGasMol 注入容器的物理气腔，再由导管 / 排水法收集。
   */
  _scanElectrolysis() {
    const F = 96485;
    const dt = 0.4;
    const st = this.circuitState;
    let dirty = false;
    for (const item of this.placed) {
      const m = CIRCUIT_META[item.name];
      if (!m || (m.type !== 'cell' && m.type !== 'electrode')) continue;
      // ---- 判定这根电极浸在哪个容器里 ----
      let box = item;
      if (m.type === 'electrode') {
        box = item.assembled ? this.placed.find((p) => p.id === item.assembled.hostId) : null;
      }
      const liquid = box && Array.isArray(box.contents) ? box.contents.filter((c) => c && c.kind === 'liquid' && Number(c.mass) > 0) : [];
      const host = liquid.length ? box : null;
      const hostId = host ? host.id : 0;
      // 电阻：无液体断路；纯水很大；含电解质明显变小
      let R = 1e9;
      if (host) {
        const f = liquid.map((c) => c.formula);
        const strong = f.some((x) => /^(NaCl|KCl|CuSO4|H2SO4|NaOH|KOH|KNO3|Na2SO4|HCl|Na2CO3|BaCl2|ZnSO4)$/.test(x || ''));
        R = strong ? 6 : 2000;
      }
      // 两根电极共用一份溶液：每根各承担一半电阻
      const cellR = m.type === 'electrode' ? R / 2 : R;
      if (item.cellHost !== hostId || item.cellR !== cellR) {
        item.cellHost = hostId; item.cellR = cellR; dirty = true;
      }
      // ---- 电量 → 产物 ----
      const r = st && st.perItem ? st.perItem[item.id] : null;
      const I = r ? Math.abs(r.current) : 0;
      if (!host || !(I > 1e-5)) continue;
      item._cellQ = (item._cellQ || 0) + I * dt;
      const q = item._cellQ;
      const FQ = q / F;            // Q/F：单位「mol 电子」
      item._cellQ = 0;
      const f = liquid.map((c) => c.formula);
      const gases = {};            // formula -> mol
      let solid = null, prod = null;
      if (f.includes('CuSO4')) {
        gases.O2 = FQ / 4;
        solid = { formula: 'Cu', name: '铜', mass: FQ / 2 * 63.5 };
      } else if (f.includes('NaCl')) {
        gases.H2 = FQ / 2; gases.Cl2 = FQ / 2;
        prod = { id: 'naoh', name: '氢氧化钠', formula: 'NaOH', kind: 'liquid', color: '#cfe8ff', colorless: true };
      } else {
        gases.H2 = FQ / 2; gases.O2 = FQ / 4;
      }
      // 消耗水 / CuSO4 / NaCl（按摩尔计量）；返回 false = 反应物已耗尽
      const use = (formula, mol) => {
        const c = liquid.find((x) => x.formula === formula && Number(x.mol) > 0);
        if (!c) return false;
        const take = Math.min(Number(c.mol), mol);
        c.mol = Number(c.mol) - take;
        c.mass = c.mw ? c.mol * c.mw : c.mass;
        return take > 0;
      };
      // 盐溶液（NaCl / CuSO4 试剂）里的溶剂水不单独记在 contents 里，视为足量；只有纯水时才真的扣水
      let ok;
      if (f.includes('CuSO4')) {
        ok = use('CuSO4', FQ / 2);
      } else if (f.includes('NaCl')) {
        ok = use('NaCl', FQ);
      } else {
        ok = use('H2O', FQ / 2);
      }
      if (!ok) continue;
      if (!host._bubbles) this._startBubbles(host);
      for (const g in gases) {
        if (!(gases[g] > 1e-9)) continue;
        // 累计产量（敞口电解槽里 H2 很快逸出，气腔存量不代表产量）
        item._cellProduced = item._cellProduced || {};
        item._cellProduced[g] = (item._cellProduced[g] || 0) + gases[g];
        this._routeGasMol(host, g, gases[g]);
      }
      this._electroToastT = Math.max(0, (this._electroToastT || 0) - dt);
      if (this.onToast && this._electroToastT <= 0) {
        this._electroToastT = 8;
        const what = f.includes('CuSO4') ? '阴极析出红色铜，阳极放出氧气' : f.includes('NaCl') ? '阴极放出氢气，阳极放出氯气，溶液生成氢氧化钠' : '阴极放出氢气，阳极放出氧气（体积比约 2:1）';
        this.onToast('电解进行中：' + what + '（' + (I * 1000).toFixed(0) + ' mA）');
      }
      // 固体 / 溶液产物攒够 0.2 mmol 才真正加入 contents（避免每 0.4 s 塞一条）
      host._elecAcc = host._elecAcc || {};
      if (solid) {
        host._elecAcc.Cu = (host._elecAcc.Cu || 0) + solid.mass;
        if (host._elecAcc.Cu >= 63.5 * 2e-4) { this.contentsAdd(host, { id: 'cu', name: '铜', formula: 'Cu', kind: 'solid', color: '#b8603a' }, host._elecAcc.Cu); host._elecAcc.Cu = 0; }
      }
      if (prod) {
        host._elecAcc.NaOH = (host._elecAcc.NaOH || 0) + FQ;
        if (host._elecAcc.NaOH >= 2e-4) { this.contentsAdd(host, prod, host._elecAcc.NaOH * 40); host._elecAcc.NaOH = 0; }
      }
    }
    if (dirty) this._refreshCircuit();
  }

  /**
   * 焰色反应（NB 实验室风格）：点着的酒精灯 / 本生灯上方有铂丝、燃烧匙或盛盐容器时，
   * 火焰按金属离子真实显色，仪器上方飘字并给出观察说明。
   */
  _scanFlameTests() {
    const glass = this.hasCobaltGlass();
    for (const burner of this.placed) {
      if (!burner.lit || !burner.flame || (burner.name !== 'alcohol_burner' && burner.name !== 'bunsen_burner')) continue;
      const bbox = this._containerBox(burner);
      if (!bbox) continue;
      const bx = (bbox.min.x + bbox.max.x) * 0.5, bz = (bbox.min.z + bbox.max.z) * 0.5;
      const flameTop = bbox.max.y + FLAME_HEIGHT;
      let sample = null, holder = null;
      for (const it of this.placed) {
        if (it === burner) continue;
        const ib = this._containerBox(it);
        if (!ib) continue;
        const ix = (ib.min.x + ib.max.x) * 0.5, iz = (ib.min.z + ib.max.z) * 0.5;
        const dy = ib.min.y - flameTop;
        if (Math.hypot(ix - bx, iz - bz) > 0.06 || dy < -0.03 || dy > 0.14) continue;
        const f = it._flameSample
          || (it.contents || []).map((c) => c.formula).find((x) => x && flameColorFor(x, { cobaltGlass: glass }));
        if (f && flameColorFor(f, { cobaltGlass: glass })) { sample = f; holder = it; break; }
      }
      const col = sample ? flameColorFor(sample, { cobaltGlass: glass }) : null;
      const outer = burner.flame.children[0];
      if (col && outer && outer.material && outer.material.color) {
        outer.material.color.setHex(col.hex);
        const key = burner.id + ':' + sample + ':' + glass;
        if (burner._flameKey !== key && holder) {
          burner._flameKey = key;
          holder.flameColor = col;
          this._logExperiment({ kind: 'flame', title: '焰色反应 · ' + col.ion + ' ' + col.name, formula: sample });
          if ((holder.phenomena || []).indexOf('flame') < 0) holder.phenomena = (holder.phenomena || []).concat('flame');
          if (this._floatText) this._floatText.flash(holder, '焰色反应 · ' + col.name, col.ion + ' 特征焰色', this);
          if (this.onToast && this._flameToastT <= 0) {
            this._flameToastT = 3;
            this.onToast('焰色反应 · ' + col.ion + ' ' + col.name + '：' + col.note);
          }
        }
      } else if (outer && outer.material && outer.material.color && burner._flameKey) {
        outer.material.color.setHex(0xffa23a);
        burner._flameKey = null;
      }
    }
  }

  /** 对外：某容器的反应进度（面板进度条用）；没有反应返回 null */
  getReactionProgress(item) {
    const r = item && item.reaction;
    if (!r) return null;
    return {
      progress: r.progress,
      duration: r.duration,
      remaining: Math.max(0, (r.duration || 0) * (1 - r.progress)),
      label: r.label,
      extent: r.extent || 0,
      limiting: r.limiting || null,
      totalMass: r.totalMass || 0,
      productMass: r.productMass || 0,
      solidAmount: r.solidAmount || 0,
      gasUnits: r.gases ? r.gases.length : 0,
    };
  }

  /** 两件器材的水平距离（lab 局部坐标）。已装配到别的器材上的器件 item.x / item.z 可能还是放桌面时的旧值，
   *  距离判断一律用这个，不要直接读 item.x / item.z（否则夹在铁架台上的试管、三脚架上的坩埚会「找不到」）。
   *  只算水平距离：被铁架台抬高的器件不应因为高度差而被判为「太远」 */
  _distBetween(a, b) {
    if (!a || !b) return Infinity;
    const pa = a.object ? a.object.position : a, pb = b.object ? b.object.position : b;
    return Math.hypot(pa.x - pb.x, pa.z - pb.z);
  }

  /** 容器下方有没有点着的酒精灯/本生灯（同轴近距离） */
  hasHeatUnder(item) {
    if (!item || !item.object) return false;
    // 用真实摆放位置（object.position）：装到三脚架 / 铁圈 / 铁架台上的器件 item.x 可能还是放桌面时的旧值
    const ix = item.object.position.x, iz = item.object.position.z;
    for (const p of this.placed) {
      if (p === item || !p.lit) continue;
      if (p.name !== 'alcohol_burner' && p.name !== 'bunsen_burner') continue;
      const dx = p.object.position.x - ix, dz = p.object.position.z - iz;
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

  _spawnBoom(item, color = 0xffc36b, strength = 1) {
    const p = this._containerFxAnchor(item);
    const grp = new THREE.Group();
    grp.name = 'lab-fx-boom';
    grp.position.copy(p);
    const k = Math.max(0.4, Math.min(1.6, Number(strength) || 1));
    const light = new THREE.PointLight(color, 1.8 * k, 3.2 + k, 2);
    light.position.set(0, 0.06, 0);
    grp.add(light);
    const ringGeo = new THREE.RingGeometry(0.03, 0.055, 28);
    const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.01;
    grp.add(ring);
    const ballGeo = new THREE.SphereGeometry(0.04, 14, 10);
    const ballMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending });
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
    this._bursts.push({ kind: 'boom', group: grp, t: 0, life: 1.0, light, light0: 1.8 * k, ring, ringMat, ball, ballMat, smokeMat, puffs, item, strength: k });
  }

  _spawnFlash(item, color = 0xfff6d8, strength = 1) {
    const p = this._containerFxAnchor(item);
    const grp = new THREE.Group();
    grp.name = 'lab-fx-flash';
    grp.position.copy(p);
    const k = Math.max(0.4, Math.min(1.6, Number(strength) || 1));
    const light = new THREE.PointLight(color, 2.4 * k, 4, 2);
    light.position.set(0, 0.05, 0);
    grp.add(light);
    const geo = new THREE.SphereGeometry(0.045, 12, 10);
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending });
    const ball = new THREE.Mesh(geo, mat);
    ball.position.y = 0.05;
    grp.add(ball);
    this.root.add(grp);
    this._bursts.push({ kind: 'flash', group: grp, t: 0, life: 0.7, light, light0: 2.4 * k, ball, ballMat: mat, strength: k });
  }

  /** 可燃气体安静燃烧：容器口持续数秒的彩色火苗（颜色随气体种类，H2 淡蓝 / C2H2 橙白 / NH3 淡绿…） */
  _spawnGasFlame(item, flame, opts = {}) {
    if (!item || !flame || !this.root) return null;
    const p = this._containerFxAnchor(item);
    const grp = new THREE.Group();
    grp.name = 'lab-fx-gasflame';
    grp.position.copy(p);
    const outerCol = new THREE.Color(flame.color != null ? flame.color : 0x9fd8ff);
    const innerCol = new THREE.Color(flame.inner != null ? flame.inner : 0xffffff);
    // 用普通透明混合而不是加色：桌面偏亮，加色会糊成白色看不出颜色区别
    const mkCone = (r, h, col, opacity, y, order) => {
      const mat = new THREE.MeshBasicMaterial({
        color: col, transparent: true, opacity, depthWrite: false,
        side: THREE.DoubleSide,
      });
      const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 12, 1, true), mat);
      m.position.y = y;
      m.renderOrder = order;
      m.castShadow = false;
      m.receiveShadow = false;
      return m;
    };
    // 外焰（气体本色） + 中焰（偏亮） + 焰心（最亮）
    const outer = mkCone(0.019, 0.085, outerCol, 0.85, 0.042, 22);
    const mid = mkCone(0.012, 0.06, outerCol.clone().lerp(new THREE.Color(0xffffff), 0.35), 0.8, 0.030, 23);
    const core = mkCone(0.006, 0.034, innerCol, 0.9, 0.017, 24);
    grp.add(outer, mid, core);
    this.root.add(grp);
    const burst = {
      kind: 'gasflame', group: grp, t: 0, life: Math.max(1.2, Number(opts.duration) || 2),
      cones: [outer, mid, core], mats: [outer.material, mid.material, core.material],
      baseOpacity: [0.85, 0.8, 0.9], phase: Math.random() * 6.28,
    };
    this._bursts.push(burst);
    return burst;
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

  /** 放热：温度升高引起的微弱热对流（无光；只有燃烧/爆炸/强光/火星才发光） */
  _spawnHeat(item) {
    const p = this._containerFxAnchor(item);
    const grp = new THREE.Group();
    grp.name = 'lab-fx-heat';
    grp.position.copy(p);
    const geo = new THREE.SphereGeometry(0.012, 8, 6);
    const mat = new THREE.MeshBasicMaterial({ color: 0xdfe7ee, transparent: true, opacity: 0.22, depthWrite: false });
    const puffs = [];
    for (let i = 0; i < 5; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.position.set((Math.random() - 0.5) * 0.03, 0.005 + i * 0.01, (Math.random() - 0.5) * 0.03);
      m.userData.v = new THREE.Vector3((Math.random() - 0.5) * 0.05, 0.12 + Math.random() * 0.1, (Math.random() - 0.5) * 0.05);
      grp.add(m);
      puffs.push(m);
    }
    this.root.add(grp);
    this._bursts.push({ kind: 'heat', group: grp, t: 0, life: 1.4, mat, puffs });
  }

  /** 火星四射：铁丝在氧气中燃烧 / 钠钾遇水等 */
  _spawnSparks(item) {
    const p = this._containerFxAnchor(item);
    const grp = new THREE.Group();
    grp.name = 'lab-fx-sparks';
    grp.position.copy(p);
    const geo = new THREE.SphereGeometry(0.0028, 6, 4);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffc25a, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending });
    const sparks = [];
    for (let i = 0; i < 36; i++) {
      const m = new THREE.Mesh(geo, mat);
      const a = Math.random() * Math.PI * 2;
      const sp = 0.35 + Math.random() * 0.75;
      m.userData.v = new THREE.Vector3(Math.cos(a) * sp, 0.45 + Math.random() * 0.95, Math.sin(a) * sp);
      grp.add(m);
      sparks.push(m);
    }
    this.root.add(grp);
    this._bursts.push({ kind: 'sparks', group: grp, t: 0, life: 1.5, mat, sparks });
  }

  /** 大象牙膏：H2O2 催化分解产生大量泡沫，从容器口喷出并溢出到桌面 */
  _spawnFoam(item) {
    const p = this._containerFxAnchor(item);
    const grp = new THREE.Group();
    grp.name = 'lab-fx-foam';
    grp.position.copy(p);
    const geo = new THREE.SphereGeometry(0.018, 10, 8);
    const mat = new THREE.MeshStandardMaterial({ color: 0xfff4dc, roughness: 0.85, transparent: true, opacity: 0.92 });
    const tableRelY = (item.y || 0.9) - p.y + 0.018;
    const puffs = [];
    // 12 团向上喷出成泡沫柱
    for (let i = 0; i < 12; i++) {
      const m = new THREE.Mesh(geo, mat);
      const a = (i / 12) * Math.PI * 2;
      const rr = 0.012 + Math.random() * 0.014;
      m.position.set(Math.cos(a) * rr, i * 0.024 + 0.01, Math.sin(a) * rr);
      m.userData = { grow: 0.7 + Math.random() * 0.9, delay: i * 0.045, rise: 0.025 + Math.random() * 0.03 };
      grp.add(m);
      puffs.push(m);
    }
    // 18 团沿容器外壁溢出、堆到桌面
    for (let i = 0; i < 18; i++) {
      const m = new THREE.Mesh(geo, mat);
      const a = (i / 18) * Math.PI * 2 + Math.random() * 0.3;
      const d = 0.045 + (i % 3) * 0.028;
      m.position.set(Math.cos(a) * d, 0.01, Math.sin(a) * d);
      m.userData = { grow: 0.9 + Math.random() * 0.8, delay: 0.12 + (i % 5) * 0.06, fall: tableRelY };
      grp.add(m);
      puffs.push(m);
    }
    this.root.add(grp);
    this._bursts.push({ kind: 'foam', group: grp, t: 0, life: 4.2, mat, puffs });
  }

  /** 剧烈放热沸腾：白蒸汽上涌 + 沸腾气泡（沸腾是汽化，不发光） */
  _spawnBoil(item) {
    const p = this._containerFxAnchor(item);
    const grp = new THREE.Group();
    grp.name = 'lab-fx-boil';
    grp.position.copy(p);
    const geo = new THREE.SphereGeometry(0.022, 8, 6);
    const mat = new THREE.MeshBasicMaterial({ color: 0xf2f4f6, transparent: true, opacity: 0.55, depthWrite: false });
    const puffs = [];
    for (let i = 0; i < 10; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.position.set((Math.random() - 0.5) * 0.04, 0.01 + i * 0.008, (Math.random() - 0.5) * 0.04);
      m.userData.v = new THREE.Vector3((Math.random() - 0.5) * 0.12, 0.22 + Math.random() * 0.2, (Math.random() - 0.5) * 0.12);
      grp.add(m);
      puffs.push(m);
    }
    this.root.add(grp);
    this._bursts.push({ kind: 'boil', group: grp, t: 0, life: 2.6, mat, puffs });
  }

  _spawnPhenomenaFx(item, phen, opts = {}) {
    if (!item || !phen || !phen.length || !this.root) return;
    if (phen.indexOf('boom') >= 0) this._spawnBoom(item, opts.color != null ? opts.color : 0xffc36b, opts.strength || 1);
    if (phen.indexOf('flash') >= 0) this._spawnFlash(item, opts.color != null ? opts.color : 0xfff6d8, opts.strength || 1);
    if (phen.indexOf('smoke') >= 0) this._spawnSmoke(item);
    if (phen.indexOf('heat') >= 0) this._spawnHeat(item);
    if (phen.indexOf('sparks') >= 0) this._spawnSparks(item);
    if (phen.indexOf('foam') >= 0) this._spawnFoam(item);
    if (phen.indexOf('boil') >= 0) {
      this._spawnBoil(item);
      this._startBubbles(item);
    }
  }

  _updateBursts(dt) {
    if (!this._bursts || !this._bursts.length) return;
    for (let i = this._bursts.length - 1; i >= 0; i--) {
      const b = this._bursts[i];
      b.t += dt;
      const k = Math.min(1, b.t / b.life);
      if (b.kind === 'boom') {
        b.ring.scale.setScalar(1 + k * 16 * (b.strength || 1));
        b.ringMat.opacity = Math.max(0, 0.95 * (1 - k));
        b.ball.scale.setScalar(1 + k * 2.6 * (b.strength || 1));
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
        b.mat.opacity = Math.max(0, 0.22 * Math.sin(Math.PI * k));
        for (const m of b.puffs) {
          m.position.addScaledVector(m.userData.v, dt);
          m.scale.setScalar(1 + k * 1.2);
        }
      } else if (b.kind === 'sparks') {
        b.mat.opacity = Math.max(0, 1 - k * k);
        for (const m of b.sparks) {
          m.userData.v.y -= 2.2 * dt;
          m.position.addScaledVector(m.userData.v, dt);
          m.scale.setScalar(Math.max(0.1, 1 - k * 0.7));
        }
      } else if (b.kind === 'gasflame') {
        // 彩色气体火焰：火苗抖动 + 首尾淡入淡出
        const fadeIn = Math.min(1, b.t / 0.12);
        const fadeOut = k > 0.7 ? Math.max(0, (1 - k) / 0.3) : 1;
        const amp = 1 + 0.1 * Math.sin(b.t * 26 + b.phase) + 0.05 * Math.sin(b.t * 41 + b.phase * 2);
        b.group.scale.set(1, amp, 1);
        for (let ci = 0; ci < b.cones.length; ci++) {
          b.cones[ci].rotation.y = b.t * (2.2 + ci * 0.9);
          const mat = b.mats[ci];
          if (mat) mat.opacity = b.baseOpacity[ci] * fadeIn * fadeOut;
        }
      } else if (b.kind === 'foam') {
        b.mat.opacity = k < 0.75 ? 0.92 : Math.max(0, 0.92 * (1 - (k - 0.75) / 0.25));
        for (let pi = 0; pi < b.puffs.length; pi++) {
          const m = b.puffs[pi];
          const kk = Math.max(0, Math.min(1, (b.t - (m.userData.delay || 0)) / 0.55));
          const s = 0.18 + kk * (m.userData.grow || 1);
          m.scale.setScalar(s);
          if (m.userData.fall !== undefined) m.position.y = m.userData.fall * kk;
          else m.position.y += (m.userData.rise || 0) * dt;
        }
      } else if (b.kind === 'boil') {
        b.mat.opacity = Math.max(0, 0.55 * (1 - k));
        for (const m of b.puffs) {
          m.position.addScaledVector(m.userData.v, dt);
          m.scale.setScalar(1 + k * 1.8);
        }
      }
      if (k >= 1) {
        if (b.kind === 'boom' && b.item && b.item.object) b.item.object.scale.setScalar(1);
        this._disposeTree(b.group);
        if (b.group.parent) b.group.parent.remove(b.group);
        this._bursts.splice(i, 1);
      }
    }
  }

  _ensureFloatText() {
    if (this._floatText || !this.root) return;
    try { this._floatText = new LabFloatText(this.root); }
    catch (e) { console.warn('[LabScene] 飘字初始化失败:', e); }
  }

  /** 暂停 / 恢复反应：暂停期间只冻结化学反应与现象，取放仪器、倾倒等一切操作照常可用 */
  setPaused(on) {
    const next = !!on;
    if (this.paused === next) return this.paused;
    this.paused = next;
    if (!next) {
      // 恢复后把暂停期间加进容器的药品自动启动反应
      for (const item of this.placed.slice()) {
        try { this.autoReact(item); } catch (e) { console.warn('[LabScene] 恢复反应失败:', e); }
      }
    }
    return this.paused;
  }

  /** 每帧：反应推进 + 加热自动触发 + 液体模拟 + 冒泡动画 + 瞬态现象特效（Game 主循环在实验室里调用） */
  update(dt) {
    if (!this.root) return;
    // 加药动效属于「操作」，暂停时仍可完成投放
    if (this._pour) this._pour.update(dt);
    this._ensureFloatText();
    if (this.paused) {
      if (this._floatText) this._floatText.update(dt, this.placed, true, this);
      return;
    }
    // 化学变化是直接开始的：酒精灯/本生灯点着（或面板加热）的容器，满足受热反应条件就自动启动
    this._heatScanT += dt;
    if (this._heatScanT >= 0.4) {
      this._heatScanT = 0;
      this._scanHeatedReactions();
      this._scanGasLiquidReactions();
      this._scanMatchIgnition();
      this._scanSpoonInGas();
      this._scanFlameTests();
      this._scanElectrolysis();
      this._scanDissolution();
      this._scanCondensers();
      this._syncVolumeLabels();
    }
      this._updateDisplacement();
      for (const item of this.placed) {
        if (item.reaction) this._updateReaction(item, dt);
        this._updateSpill(item, dt);
        this._updateLiquid(item, dt);
        this._updateDispense(item, dt);
        this._updateGrains(item, dt);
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
    this._updateGas(dt);
    this._exhaustFumes(dt);
    this._updateBursts(dt);
    if (this._floatText) this._floatText.update(dt, this.placed, false, this);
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
    for (const l of this.links) this._disposeLinkMesh(l);
    this.links.length = 0;
    for (const item of this.placed) this._disposeFx(item);
    for (const b of this._bursts) {
      this._disposeTree(b.group);
      if (b.group.parent) b.group.parent.remove(b.group);
    }
    this._bursts.length = 0;
    if (this._floatText) { this._floatText.dispose(); this._floatText = null; }
    if (this._pour) { this._pour.dispose(); this._pour = null; }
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
    this.fixtures.length = 0;
    this._surfaces.length = 0;
    // 电路：导线网格在 root 里会随 traverse 一起释放；这里只清引用（避免下次进实验室拿到脏状态）
    this.wires.length = 0;
    this._wireMats = null;
    this._termMats = null;
    this.circuitState = null;
    this.prototypes = { glassware: null, equipment: null, physics: null };
    this._footprints = {};
    this.root = null;
    this._itemRoot = null;
    this._loaded = false;
    this._buildPromise = null;
  }
}

export default { LabScene, LAB_ITEMS };
