// 落失校园 · 怪物与武器模型
// 主路径：加载 Blender 建模导出的骨骼 GLB（public/assets/lost_*.glb）。
//   怪物 GLB：骨架节点（Bone，静止姿态与 three 世界轴对齐）→ 子网格（EyeL/FlapL/Leg0/Mouth/Glow/Ring1...）。
//   武器 GLB：GunRig 骨架 + Equip / Fire / Reload 三段骨骼动画（AnimationClip）。
// 回退路径：GLB 尚未就绪或加载失败时，使用原有程序化低模，保证任何情况下都能出怪。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const GLB_TYPES = ['wisp', 'paper', 'desk', 'boss', 'gun'];
const PROTO = {}; // type -> { scene, clips }
let _preload = null;

// 预载全部 GLB（幂等）。调用方在加载界面 await 一次即可；失败不 reject，逐项回退低模。
export function preloadLostAssets() {
  if (_preload) return _preload;
  const loader = new GLTFLoader();
  _preload = Promise.all(GLB_TYPES.map((t) => new Promise((resolve) => {
    let url = './assets/lost_' + t + '.glb';
    try { url = new URL('assets/lost_' + t + '.glb', document.baseURI).href; } catch (e) { /* 保留相对路径 */ }
    loader.load(url, (gltf) => {
      gltf.scene.traverse((o) => {
        if (o.isMesh) { o.frustumCulled = false; o.castShadow = false; o.receiveShadow = false; }
      });
      PROTO[t] = { scene: gltf.scene, clips: gltf.animations || [] };
      resolve(true);
    }, undefined, (err) => {
      console.warn('[lost] GLB 模型加载失败，回退程序化低模:', t, err && err.message ? err.message : err);
      resolve(false);
    });
  })));
  return _preload;
}

// ---------------------------------------------------------------------------
// 程序化低模回退（原版几何，共享几何/材质）
// ---------------------------------------------------------------------------
let G = null;
let M = null;

function initShared() {
  if (G) return;
  const std = (color, o = {}) => new THREE.MeshStandardMaterial({
    color, roughness: o.rough ?? 0.85, metalness: o.metal ?? 0.05,
    emissive: o.emissive ?? 0x000000, emissiveIntensity: o.ei ?? 1,
  });
  const glow = (color) => new THREE.MeshBasicMaterial({ color });
  G = {
    ico: new THREE.IcosahedronGeometry(0.46, 1),
    sphere: new THREE.SphereGeometry(1, 10, 8),
    eye: new THREE.SphereGeometry(1, 8, 6),
    paper: new THREE.BoxGeometry(0.86, 1.12, 0.045),
    flap: new THREE.BoxGeometry(0.46, 0.72, 0.035),
    ink: new THREE.BoxGeometry(0.5, 0.06, 0.02),
    deskTop: new THREE.BoxGeometry(1.65, 0.16, 0.95),
    deskLeg: new THREE.BoxGeometry(0.13, 0.95, 0.13),
    deskDrawer: new THREE.BoxGeometry(1.05, 0.32, 0.08),
    tooth: new THREE.BoxGeometry(0.1, 0.12, 0.06),
    bell: new THREE.CylinderGeometry(0.5, 1.8, 2.6, 18, 1, true),
    disc: new THREE.CircleGeometry(1.6, 24),
    bossEye: new THREE.SphereGeometry(0.55, 16, 12),
    iris: new THREE.SphereGeometry(0.24, 12, 10),
    ring: new THREE.TorusGeometry(2.9, 0.085, 8, 44),
    miniHorn: new THREE.CylinderGeometry(0.18, 0.55, 0.9, 12, 1, true),
    spike: new THREE.ConeGeometry(0.24, 1.1, 8),
    blob: new THREE.CircleGeometry(1, 20),
    // 新怪种（扫帚 / 橡皮 / 废纸篓）程序化低模几何
    broomHandle: new THREE.CylinderGeometry(0.045, 0.06, 1.72, 8),
    broomHead: new THREE.CylinderGeometry(0.13, 0.4, 0.56, 9),
    broomTie: new THREE.CylinderGeometry(0.15, 0.15, 0.09, 9),
    eraserBody: new THREE.BoxGeometry(0.92, 0.52, 0.36),
    eraserSleeve: new THREE.BoxGeometry(0.95, 0.18, 0.39),
    bucketBody: new THREE.CylinderGeometry(0.54, 0.4, 1.02, 12, 1, true),
    bucketBase: new THREE.CylinderGeometry(0.4, 0.4, 0.05, 12),
    bucketRim: new THREE.TorusGeometry(0.54, 0.045, 6, 14),
    wad: new THREE.IcosahedronGeometry(0.17, 0),
    // 重做模型共用几何
    cone: new THREE.ConeGeometry(1, 1, 10),
    cyl: new THREE.CylinderGeometry(1, 1, 1, 12),
    cylT: new THREE.CylinderGeometry(0.6, 1, 1, 12),
    torus: new THREE.TorusGeometry(1, 0.08, 8, 24),
    box: new THREE.BoxGeometry(1, 1, 1),
    oct: new THREE.OctahedronGeometry(1, 0),
    hex: new THREE.CylinderGeometry(1, 1, 1, 6),
    wing: new THREE.ConeGeometry(0.5, 1, 4),
    // 抄作业怪：作业本 + 笔
    bookCover: new THREE.BoxGeometry(0.95, 1.15, 0.08),
    bookPage: new THREE.BoxGeometry(0.86, 1.05, 0.05),
    pencil: new THREE.CylinderGeometry(0.045, 0.045, 1.3, 8),
    pencilTip: new THREE.ConeGeometry(0.045, 0.16, 8),
    // 爆竹粉笔
    cracker: new THREE.CylinderGeometry(0.2, 0.2, 0.75, 12),
    fuse: new THREE.CylinderGeometry(0.025, 0.025, 0.4, 6),
    spark: new THREE.SphereGeometry(0.09, 8, 6),
    // 监考老师：讲台夹板 + 眼镜 + 红笔
    clipboard: new THREE.BoxGeometry(0.7, 1.0, 0.07),
    clip: new THREE.BoxGeometry(0.3, 0.12, 0.1),
    glassRing: new THREE.TorusGeometry(0.2, 0.035, 8, 18),
    redpen: new THREE.CylinderGeometry(0.035, 0.035, 1.1, 8),
  };
  M = {
    wispBody: std(0x151a24, { rough: 1 }),
    wispLump: std(0x1e2432, { rough: 1 }),
    cyan: glow(0x7df9ff),
    paper: std(0xc8d2ce, { rough: 0.9 }),
    paperDark: std(0x7f8a88, { rough: 1 }),
    ink: glow(0x1a2340),
    red: glow(0xff5a5a),
    wood: std(0x5a3a28, { rough: 0.9 }),
    woodDark: std(0x332018, { rough: 1 }),
    dark: std(0x090c11, { rough: 1 }),
    teeth: std(0xdfe6d2, { rough: 0.6 }),
    lime: glow(0xd4ff5c),
    bell: std(0x1c2332, { rough: 0.45, metal: 0.65 }),
    bellInner: std(0x0a0d14, { rough: 1 }),
    magenta: glow(0xe45cff),
    magentaDim: std(0x3a1648, { rough: 0.5, metal: 0.3, emissive: 0x5a1d72, ei: 1.2 }),
    shadow: new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.4, depthWrite: false }),
    broomWood: std(0x8a5a34, { rough: 0.8 }),
    bristle: std(0xb9963f, { rough: 0.96 }),
    eraserPink: std(0xd27a9a, { rough: 0.86 }),
    eraserBlue: std(0x3d6fa8, { rough: 0.86 }),
    bucketBlue: std(0x2c5a86, { rough: 0.55, metal: 0.35 }),
    bucketRim: std(0x1b3652, { rough: 0.5, metal: 0.5 }),
    paperWad: std(0xe4e7e2, { rough: 0.95 }),
    eyeWarn: glow(0xff6a7a),
    eyeCyan: glow(0x7df9ff),
    eyeAmber: glow(0xffc24a),
    // 重做材质
    steel: std(0x9aa6b2, { rough: 0.35, metal: 0.75 }),
    steelDark: std(0x4a5560, { rough: 0.4, metal: 0.7 }),
    chalkWhite: std(0xf2f4f0, { rough: 0.95 }),
    paperCream: std(0xf3ecd8, { rough: 0.92 }),
    paperLine: glow(0x6a86a8),
    notebookBlue: std(0x2a4a8a, { rough: 0.8 }),
    pencilYellow: std(0xe9c23a, { rough: 0.6 }),
    pencilLead: std(0x1a1a1a, { rough: 0.5 }),
    red: std(0xc83a3a, { rough: 0.6 }),
    redGlow: glow(0xff3a3a),
    orangeGlow: glow(0xff8c2a),
    sparkGlow: glow(0xfff0a0),
    wardenCoat: std(0x3a3f4a, { rough: 0.85 }),
    wardenSkin: std(0xd9b89a, { rough: 0.9 }),
    glass: new THREE.MeshBasicMaterial({ color: 0xcfe8ff, transparent: true, opacity: 0.35 }),
    shieldRed: new THREE.MeshBasicMaterial({ color: 0xff6b6b, transparent: true, opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false }),
  };
}

function addMesh(parent, geo, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

function shadowRadius(type) {
  return type === 'boss' ? 2.5 : type === 'desk' ? 0.95 : type === 'bucket' ? 0.88 : type === 'warden' ? 0.7 : type === 'eraser' ? 0.68 : type === 'summoner' ? 0.62 : 0.55;
}

function blobShadow(root, radius) {
  const s = new THREE.Mesh(G.blob, M.shadow);
  s.rotation.x = -Math.PI / 2;
  s.position.y = 0.035;
  s.scale.setScalar(radius);
  root.add(s);
  return s;
}

function buildFallbackWisp() {
  const body = new THREE.Group();
  addMesh(body, G.ico, M.wispBody);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const lump = addMesh(body, G.sphere, M.wispLump, Math.cos(a) * 0.36, (i - 1) * 0.18, Math.sin(a) * 0.36);
    lump.scale.setScalar(0.27);
  }
  const eL = addMesh(body, G.eye, M.cyan, -0.14, 0.08, -0.38);
  const eR = addMesh(body, G.eye, M.cyan, 0.14, 0.08, -0.38);
  eL.scale.setScalar(0.075); eR.scale.setScalar(0.075);
  return { body, refs: { eL, eR } };
}

function buildFallbackPaper() {
  const body = new THREE.Group();
  const sheet = addMesh(body, G.paper, M.paper);
  sheet.rotation.z = 0.06;
  for (let i = 0; i < 3; i++) addMesh(body, G.ink, M.ink, -0.02, 0.26 - i * 0.22, -0.035);
  const redL = addMesh(body, G.eye, M.red, -0.13, 0.42, -0.04);
  const redR = addMesh(body, G.eye, M.red, 0.13, 0.42, -0.04);
  redL.scale.setScalar(0.06); redR.scale.setScalar(0.06);
  const flapL = addMesh(body, G.flap, M.paperDark, -0.6, 0.02, 0);
  flapL.rotation.z = 0.5;
  const flapR = addMesh(body, G.flap, M.paperDark, 0.6, 0.02, 0);
  flapR.rotation.z = -0.5;
  return { body, refs: { flapL, flapR, sheet } };
}

function buildFallbackDesk() {
  const body = new THREE.Group();
  const top = addMesh(body, G.deskTop, M.wood, 0, 1.16, 0);
  const legs = [];
  for (const [x, z] of [[-0.68, -0.34], [0.68, -0.34], [-0.68, 0.34], [0.68, 0.34]]) {
    legs.push(addMesh(body, G.deskLeg, M.woodDark, x, 0.52, z));
  }
  addMesh(body, G.deskDrawer, M.woodDark, 0, 0.78, -0.46);
  const mouth = addMesh(body, G.deskDrawer, M.dark, 0, 0.78, -0.515);
  mouth.scale.set(0.86, 0.72, 0.4);
  for (let i = -2; i <= 2; i++) addMesh(body, G.tooth, M.teeth, i * 0.19, 0.82, -0.545);
  const eyeL = addMesh(body, G.eye, M.lime, -0.46, 1.32, -0.49);
  const eyeR = addMesh(body, G.eye, M.lime, 0.46, 1.32, -0.49);
  eyeL.scale.setScalar(0.085); eyeR.scale.setScalar(0.085);
  return { body, refs: { top, legs, mouth } };
}

function buildFallbackBoss() {
  const body = new THREE.Group();
  const horn = addMesh(body, G.bell, M.bell);
  horn.rotation.x = Math.PI / 2;
  horn.position.z = -0.4;
  const mouth = addMesh(body, G.disc, M.bellInner, 0, 0, -1.72);
  mouth.rotation.y = Math.PI;
  const glow = addMesh(body, G.disc, M.magenta, 0, 0, -1.745);
  glow.rotation.y = Math.PI;
  glow.scale.setScalar(0.74);
  const innerDisc = addMesh(body, G.disc, M.bellInner, 0, 0, -1.76);
  innerDisc.rotation.y = Math.PI;
  innerDisc.scale.setScalar(0.43);
  const core = addMesh(body, G.bossEye, M.bell, 0, 0, -0.2);
  const iris = addMesh(body, G.iris, M.magenta, 0, 0, -1.78);
  const minors = [];
  for (let i = 0; i < 4; i++) {
    const a = Math.PI * 0.25 + i * Math.PI * 0.5;
    const h = addMesh(body, G.miniHorn, M.bell, Math.cos(a) * 1.75, Math.sin(a) * 1.75, 0.1);
    h.rotation.z = a - Math.PI / 2;
    h.rotation.x = Math.PI / 2;
    minors.push(h);
  }
  const ring1 = addMesh(body, G.ring, M.magentaDim);
  ring1.rotation.x = Math.PI / 2;
  const ring2 = addMesh(body, G.ring, M.magentaDim);
  ring2.rotation.y = Math.PI / 2.6;
  ring2.scale.setScalar(0.88);
  const spike = addMesh(body, G.spike, M.magentaDim, 0, 3.5, 0.2);
  spike.rotation.x = -0.2;
  return { body, refs: { glow, iris, ring1, ring2, minors, core } };
}

// ---------------------------------------------------------------------------
// GLB 克隆：取骨架节点作为动画句柄（Bone 与其子 Mesh 同名，先遍历到的是 Bone）
// ---------------------------------------------------------------------------
function buildGLBMonster(type) {
  const proto = PROTO[type];
  if (!proto) return null;
  const body = proto.scene.clone(true);
  const byName = (n) => body.getObjectByName(n);
  let refs;
  if (type === 'wisp') {
    refs = { eL: byName('EyeL'), eR: byName('EyeR'), core: byName('Core') };
  } else if (type === 'paper') {
    refs = { flapL: byName('FlapL'), flapR: byName('FlapR'), sheet: byName('Sheet') };
  } else if (type === 'desk') {
    refs = { top: byName('Top'), legs: [byName('Leg0'), byName('Leg1'), byName('Leg2'), byName('Leg3')], mouth: byName('Mouth') };
  } else {
    refs = { glow: byName('Glow'), iris: byName('Iris'), ring1: byName('Ring1'), ring2: byName('Ring2'), minors: [], core: byName('Core') };
  }
  return { body, refs };
}

// ---- 扫帚怪：骑在扫帚上的"飞行扫把"，帚头朝前，金属箍 + 红眼，冲刺时整体前倾 ----
function buildFallbackBroom() {
  const body = new THREE.Group();
  // 主杆（稍粗、带锥度，倾斜像骑乘姿态）
  const handle = addMesh(body, G.cylT, M.wood, 0, 1.1, 0.1);
  handle.scale.set(0.07, 1.9, 0.07);
  handle.rotation.x = 0.22;
  // 尾端穗（几根细枝散开）
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const tw = addMesh(body, G.cyl, M.bristle, Math.cos(a) * 0.12, 2.0, 0.3 + Math.sin(a) * 0.1);
    tw.scale.set(0.02, 0.5, 0.02);
    tw.rotation.set(0.4 + Math.sin(a) * 0.3, 0, Math.cos(a) * 0.35);
  }
  // 前端帚头：金属箍 + 层层刷毛
  const collar = addMesh(body, G.torus, M.steel, 0, 0.34, -0.1);
  collar.rotation.x = Math.PI / 2;
  collar.scale.setScalar(0.17);
  const head = new THREE.Group();
  head.position.set(0, 0.22, -0.18);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    const br = addMesh(head, G.cone, M.bristle, Math.cos(a) * 0.17, -0.05, Math.sin(a) * 0.17);
    br.scale.set(0.07, 0.62, 0.07);
    br.rotation.set(Math.PI + Math.sin(a) * 0.35, 0, -Math.cos(a) * 0.35);
  }
  body.add(head);
  // 红眼（在箍上方，朝前）
  const eyeL = addMesh(body, G.eye, M.eyeWarn, -0.1, 0.5, -0.22);
  const eyeR = addMesh(body, G.eye, M.eyeWarn, 0.1, 0.5, -0.22);
  eyeL.scale.setScalar(0.065); eyeR.scale.setScalar(0.065);
  return { body, refs: { handle, head, collar, eyeL, eyeR } };
}

// ---- 橡皮怪：带包装纸套的粉橡皮，套上有品牌条纹，双眼 + 小嘴，悬浮时轻微摇晃 ----
function buildFallbackEraser() {
  const body = new THREE.Group();
  const core = addMesh(body, G.box, M.eraserPink, 0, 1.15, 0);
  core.scale.set(0.92, 0.5, 0.4);
  core.rotation.z = 0.1;
  // 纸套（斜套在中间，带两道深色条纹）
  const sleeve = new THREE.Group();
  sleeve.position.set(0, 1.18, 0);
  sleeve.rotation.z = 0.1;
  const sv = addMesh(sleeve, G.box, M.eraserBlue, 0, 0, 0);
  sv.scale.set(0.96, 0.22, 0.43);
  for (const y of [-0.06, 0.06]) {
    const st = addMesh(sleeve, G.box, M.paperLine, 0, y, 0);
    st.scale.set(0.97, 0.015, 0.44);
  }
  body.add(sleeve);
  // 两只青眼（靠前），中间一张小嘴
  const eyeL = addMesh(body, G.eye, M.eyeCyan, -0.2, 1.1, -0.21);
  const eyeR = addMesh(body, G.eye, M.eyeCyan, 0.2, 1.1, -0.21);
  eyeL.scale.setScalar(0.075); eyeR.scale.setScalar(0.075);
  const mouth = addMesh(body, G.box, M.pencilLead, 0, 0.98, -0.215);
  mouth.scale.set(0.14, 0.035, 0.02);
  return { body, refs: { core, sleeve, eyeL, eyeR, mouth } };
}

// ---- 废纸篓怪：铁皮网眼废纸篓，口沿翻边，内部废纸团随移动弹跳；死亡分裂 ----
function buildFallbackBucket() {
  const body = new THREE.Group();
  // 外壳（铁皮，带竖向棱线）
  const shell = addMesh(body, G.cylT, M.bucketBlue, 0, 0.55, 0);
  shell.scale.set(0.55, 1.05, 0.55);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const rib = addMesh(body, G.box, M.bucketRim, Math.cos(a) * 0.5, 0.55, Math.sin(a) * 0.5);
    rib.scale.set(0.03, 1.0, 0.03);
    rib.rotation.y = -a;
  }
  // 口沿翻边 + 底座
  const rim = addMesh(body, G.torus, M.bucketRim, 0, 1.08, 0);
  rim.rotation.x = Math.PI / 2;
  rim.scale.setScalar(0.56);
  const base = addMesh(body, G.cyl, M.steelDark, 0, 0.04, 0);
  base.scale.set(0.42, 0.06, 0.42);
  // 内部废纸团
  const wads = [], wadY = [];
  for (const [x, y, z] of [[-0.16, 1.0, -0.1], [0.2, 1.06, 0.08], [0.02, 1.12, 0.18], [-0.05, 0.98, 0.2], [0.12, 1.1, -0.18]]) {
    const w = addMesh(body, G.wad, M.paperWad, x, y, z);
    w.rotation.set(x * 3, y * 5, z * 4);
    wads.push(w); wadY.push(y);
  }
  // 琥珀眼（贴外壳前方）
  const eyeL = addMesh(body, G.eye, M.eyeAmber, -0.17, 0.74, -0.5);
  const eyeR = addMesh(body, G.eye, M.eyeAmber, 0.17, 0.74, -0.5);
  eyeL.scale.setScalar(0.09); eyeR.scale.setScalar(0.09);
  return { body, refs: { shell, base, rim, wads, wadY, eyeL, eyeR } };
}

// ---- 抄作业怪：一本翻开的作业本，中间插着铅笔，周围漂浮小纸片 ----
function buildFallbackSummoner() {
  const body = new THREE.Group();
  // 封面 + 内页（两本叠成 V 形）
  const coverL = addMesh(body, G.bookCover, M.notebookBlue, -0.22, 1.3, 0);
  coverL.rotation.z = 0.42; coverL.rotation.y = 0.15;
  const coverR = addMesh(body, G.bookCover, M.notebookBlue, 0.22, 1.3, 0);
  coverR.rotation.z = -0.42; coverR.rotation.y = -0.15;
  const pageL = addMesh(body, G.bookPage, M.paperCream, -0.2, 1.33, -0.03);
  pageL.rotation.z = 0.42; pageL.rotation.y = 0.15;
  const pageR = addMesh(body, G.bookPage, M.paperCream, 0.2, 1.33, -0.03);
  pageR.rotation.z = -0.42; pageR.rotation.y = -0.15;
  // 页面条纹
  for (let i = -2; i <= 2; i++) {
    const l1 = addMesh(body, G.box, M.paperLine, -0.2 + i * 0.01, 1.33 + i * 0.14, -0.06);
    l1.scale.set(0.6, 0.012, 0.01); l1.rotation.z = 0.42; l1.rotation.y = 0.15;
    const l2 = addMesh(body, G.box, M.paperLine, 0.2 - i * 0.01, 1.33 + i * 0.14, -0.06);
    l2.scale.set(0.6, 0.012, 0.01); l2.rotation.z = -0.42; l2.rotation.y = -0.15;
  }
  // 插在中间的铅笔（斜插）
  const pencil = addMesh(body, G.pencil, M.pencilYellow, 0, 1.55, 0);
  pencil.rotation.z = 0.3;
  const tip = addMesh(body, G.pencilTip, M.paperCream, -0.18, 2.16, 0);
  tip.rotation.z = 0.3;
  const lead = addMesh(body, G.pencilTip, M.pencilLead, -0.2, 2.2, 0);
  lead.scale.setScalar(0.35); lead.rotation.z = 0.3;
  // 漂浮的小纸片（环绕）
  const pages = [];
  for (let i = 0; i < 4; i++) {
    const pg = addMesh(body, G.box, M.paperCream, 0, 1.3, 0);
    pg.scale.set(0.22, 0.3, 0.01);
    pages.push(pg);
  }
  // 紫色单眼（在书脊上方）
  const eye = addMesh(body, G.eye, M.magenta, 0, 1.05, -0.12);
  eye.scale.setScalar(0.1);
  return { body, refs: { coverL, coverR, pageL, pageR, pencil, pages, eye } };
}

// ---- 爆竹粉笔：一支立着的大号爆竹粉笔，顶部引信 + 火花，点燃后火花变大 ----
function buildFallbackBomber() {
  const body = new THREE.Group();
  const shell = addMesh(body, G.cracker, M.red, 0, 0.9, 0);
  // 上下两道金箍
  for (const y of [0.6, 1.2]) {
    const band = addMesh(body, G.torus, M.pencilYellow, 0, y, 0);
    band.rotation.x = Math.PI / 2;
    band.scale.setScalar(0.2);
  }
  // 白色粉笔段（下端）
  const chalk = addMesh(body, G.cyl, M.chalkWhite, 0, 0.46, 0);
  chalk.scale.set(0.2, 0.2, 0.2);
  // 引信 + 火花
  const fuse = addMesh(body, G.fuse, M.pencilLead, 0.05, 1.45, 0);
  fuse.rotation.z = -0.4;
  const spark = addMesh(body, G.spark, M.sparkGlow, 0.13, 1.62, 0);
  // 愤怒眼
  const eyeL = addMesh(body, G.eye, M.eyeWarn, -0.09, 1.0, -0.19);
  const eyeR = addMesh(body, G.eye, M.eyeWarn, 0.09, 1.0, -0.19);
  eyeL.scale.setScalar(0.055); eyeR.scale.setScalar(0.055);
  const browL = addMesh(body, G.box, M.pencilLead, -0.09, 1.08, -0.2);
  browL.scale.set(0.1, 0.02, 0.02); browL.rotation.z = -0.5;
  const browR = addMesh(body, G.box, M.pencilLead, 0.09, 1.08, -0.2);
  browR.scale.set(0.1, 0.02, 0.02); browR.rotation.z = 0.5;
  return { body, refs: { shell, chalk, fuse, spark, eyeL, eyeR, browL, browR } };
}

// ---- 监考老师：夹着讲台的严肃老师，眼镜反光，手里红笔；带红色护盾 ----
function buildFallbackWarden() {
  const body = new THREE.Group();
  // 身体（长外套）
  const coat = addMesh(body, G.cylT, M.wardenCoat, 0, 0.95, 0);
  coat.scale.set(0.42, 1.3, 0.36);
  // 头
  const headM = addMesh(body, G.sphere, M.wardenSkin, 0, 1.85, 0);
  headM.scale.setScalar(0.3);
  // 眼镜（两个圆环 + 桥）
  const glL = addMesh(body, G.glassRing, M.steelDark, -0.12, 1.88, -0.26);
  const glR = addMesh(body, G.glassRing, M.steelDark, 0.12, 1.88, -0.26);
  const lensL = addMesh(body, G.eye, M.glass, -0.12, 1.88, -0.27);
  lensL.scale.setScalar(0.17);
  const lensR = addMesh(body, G.eye, M.glass, 0.12, 1.88, -0.27);
  lensR.scale.setScalar(0.17);
  const bridge = addMesh(body, G.box, M.steelDark, 0, 1.88, -0.27);
  bridge.scale.set(0.1, 0.025, 0.02);
  // 严厉眼神（眼镜后发光）
  const eyeL = addMesh(body, G.eye, M.redGlow, -0.12, 1.88, -0.28);
  const eyeR = addMesh(body, G.eye, M.redGlow, 0.12, 1.88, -0.28);
  eyeL.scale.setScalar(0.06); eyeR.scale.setScalar(0.06);
  // 嘴（一条直线）
  const mouth = addMesh(body, G.box, M.pencilLead, 0, 1.74, -0.28);
  mouth.scale.set(0.12, 0.02, 0.02);
  // 左手夹板
  const board = addMesh(body, G.clipboard, M.wood, -0.5, 1.15, -0.15);
  board.rotation.z = 0.25; board.rotation.y = 0.3;
  const clip = addMesh(body, G.clip, M.steel, -0.5, 1.68, -0.15);
  clip.rotation.z = 0.25; clip.rotation.y = 0.3;
  // 右手红笔
  const pen = addMesh(body, G.redpen, M.red, 0.5, 1.1, -0.15);
  pen.rotation.z = -0.9; pen.rotation.x = 0.4;
  // 头顶三角帽（监考帽）
  const cap = addMesh(body, G.cone, M.wardenCoat, 0, 2.22, 0);
  cap.scale.set(0.3, 0.35, 0.3);
  return { body, refs: { coat, headM, glL, glR, lensL, lensR, eyeL, eyeR, board, pen, cap, mouth } };
}

// 生成一只怪：root 的位置/朝向由主循环控制；body 为悬空/动画子组
export function createMonster(type) {
  initShared();
  const root = new THREE.Group();
  root.name = 'monster_' + type;
  const glb = buildGLBMonster(type);
  const built = glb || (type === 'wisp' ? buildFallbackWisp()
    : type === 'paper' ? buildFallbackPaper()
      : type === 'desk' ? buildFallbackDesk()
        : type === 'broom' ? buildFallbackBroom()
          : type === 'eraser' ? buildFallbackEraser()
            : type === 'bucket' ? buildFallbackBucket()
              : type === 'summoner' ? buildFallbackSummoner()
                : type === 'bomber' ? buildFallbackBomber()
                  : type === 'warden' ? buildFallbackWarden()
                    : buildFallbackBoss());
  root.add(built.body);
  const shadow = blobShadow(root, shadowRadius(type));
  const shadowMat = type === 'boss' ? M.shadow.clone() : M.shadow;
  shadow.material = shadowMat;
  return { root, body: built.body, refs: built.refs, type, shadow, shadowMat, glb: !!glb };
}

// 每帧动画：t 为全局时间，dt 为帧间隔，charge 为课桌怪冲撞状态(0/1)
export function animateMonster(mon, t, dt, moving, charge) {
  const { type, body, refs } = mon;
  const ph = mon.phase || 0;
  if (type === 'wisp') {
    body.position.y = 1.15 + Math.sin(t * 3.2 + ph) * 0.22;
    body.rotation.y = Math.sin(t * 1.7 + ph) * 0.35;
    body.rotation.z = Math.sin(t * 2.2 + ph) * 0.12;
    if (mon.glb && refs.core) {
      const k = 1 + Math.sin(t * 4.6 + ph) * 0.08;
      refs.core.scale.setScalar(k);
    }
  } else if (type === 'paper') {
    body.position.y = 1.45 + Math.sin(t * 3.6 + ph) * 0.18;
    refs.flapL.rotation.z = 0.5 + Math.sin(t * (moving ? 11 : 5) + ph) * 0.45;
    refs.flapR.rotation.z = -0.5 - Math.sin(t * (moving ? 11 : 5) + ph) * 0.45;
    body.rotation.x = Math.sin(t * 2.4 + ph) * 0.12;
    body.rotation.z = Math.sin(t * 1.9 + ph) * 0.1;
  } else if (type === 'desk') {
    body.rotation.x = charge ? -0.38 : Math.sin(t * 4 + ph) * 0.05;
    body.position.y = moving && !charge ? Math.abs(Math.sin(t * 7 + ph)) * 0.1 : 0;
    for (let i = 0; i < refs.legs.length; i++) {
      const dir = i % 2 === 0 ? 1 : -1;
      refs.legs[i].rotation.x = (moving ? Math.sin(t * 8 + ph + (i < 2 ? 0 : Math.PI)) : 0) * 0.5 * dir;
    }
    if (refs.mouth) {
      refs.mouth.rotation.x = -(0.03 + (charge ? 0.42 : 0.11 * Math.max(0, Math.sin(t * 3.4 + ph))));
    }
  } else if (type === 'broom') {
    body.rotation.x = charge ? -0.62 : Math.sin(t * (moving ? 9 : 4.5) + ph) * 0.08;
    body.position.y = charge ? 0.2 : Math.abs(Math.sin(t * (moving ? 9 : 4.5) + ph)) * 0.13;
    body.rotation.z = Math.sin(t * 7.2 + ph) * (moving ? 0.12 : 0.04);
    if (refs.head) refs.head.rotation.z = Math.sin(t * 8 + ph) * 0.12;
    if (refs.eyeL) { const k = 1 + (charge ? 0.5 : Math.sin(t * 6 + ph) * 0.12); refs.eyeL.scale.setScalar(0.065 * k); refs.eyeR.scale.setScalar(0.065 * k); }
  } else if (type === 'eraser') {
    body.position.y = Math.sin(t * 3.2 + ph) * 0.09;
    body.rotation.z = Math.sin(t * 2.6 + ph) * 0.14;
    body.rotation.x = Math.sin(t * 3.8 + ph) * 0.08 + (charge ? -0.16 : 0);
    if (refs.eyeL) { const k = 1 + Math.sin(t * 5 + ph) * 0.15; refs.eyeL.scale.setScalar(0.075 * k); refs.eyeR.scale.setScalar(0.075 * k); }
    if (refs.mouth) refs.mouth.scale.y = 0.035 + 0.02 * Math.abs(Math.sin(t * 4 + ph));
  } else if (type === 'bucket') {
    body.position.y = Math.abs(Math.sin(t * (moving ? 6.4 : 2.2) + ph)) * 0.08;
    body.rotation.z = Math.sin(t * 5 + ph) * (moving ? 0.09 : 0.03);
    if (refs.wads) {
      for (let i = 0; i < refs.wads.length; i++) refs.wads[i].position.y = refs.wadY[i] + Math.sin(t * 3.1 + i * 1.7 + ph) * (moving ? 0.08 : 0.045);
    }
    if (refs.eyeL) { const k = 1 + Math.sin(t * 4.2 + ph) * 0.1; refs.eyeL.scale.setScalar(0.09 * k); refs.eyeR.scale.setScalar(0.09 * k); }
  } else if (type === 'summoner') {
    body.position.y = 0.2 + Math.sin(t * 2.4 + ph) * 0.1;
    body.rotation.y = Math.sin(t * 1.2 + ph) * 0.2;
    body.rotation.z = Math.sin(t * 2.8 + ph) * 0.06;
    if (refs.pages) {
      for (let i = 0; i < refs.pages.length; i++) {
        const a = t * 1.8 + (i / refs.pages.length) * Math.PI * 2 + ph;
        refs.pages[i].position.set(Math.cos(a) * 0.9, 1.3 + Math.sin(t * 3 + i) * 0.25, Math.sin(a) * 0.9);
        refs.pages[i].rotation.set(t * 2 + i, a, t * 1.5);
      }
    }
    if (refs.eye) refs.eye.scale.setScalar(0.1 + Math.sin(t * 5 + ph) * 0.015);
    if (refs.pencil) refs.pencil.rotation.z = 0.3 + Math.sin(t * 6 + ph) * 0.08;
  } else if (type === 'bomber') {
    body.position.y = Math.abs(Math.sin(t * (moving ? 12 : 5) + ph)) * 0.1;
    body.rotation.x = charge ? -0.3 : Math.sin(t * (moving ? 12 : 5) + ph) * 0.1;
    body.rotation.z = Math.sin(t * 9 + ph) * (moving ? 0.15 : 0.05);
    if (refs.spark) { refs.spark.scale.setScalar(1 + Math.sin(t * 18 + ph) * 0.5 + (charge ? 1.2 : 0)); refs.spark.material = M.orangeGlow; }
    if (refs.eyeL) { refs.eyeL.scale.setScalar(0.055 * (1 + Math.sin(t * 10 + ph) * 0.2)); refs.eyeR.scale.setScalar(0.055 * (1 + Math.sin(t * 10 + ph) * 0.2)); }
  } else if (type === 'warden') {
    body.position.y = Math.sin(t * 1.8 + ph) * 0.05;
    body.rotation.z = Math.sin(t * 1.4 + ph) * 0.03;
    if (refs.eyeL) { const k = 1 + Math.sin(t * 3 + ph) * 0.2; refs.eyeL.scale.setScalar(0.06 * k); refs.eyeR.scale.setScalar(0.06 * k); }
    if (refs.pen) refs.pen.rotation.z = -0.9 + Math.sin(t * 7 + ph) * 0.25;
    if (refs.board) refs.board.rotation.z = 0.25 + Math.sin(t * 7 + ph) * 0.08;
  } else {
    body.position.y = 4.1 + Math.sin(t * 1.4 + ph) * 0.35;
    body.rotation.z = Math.sin(t * 0.9 + ph) * 0.07;
    if (mon.glb) {
      refs.ring1.rotation.y += dt * 0.9;
      refs.ring2.rotation.x = 1.05;
      refs.ring2.rotation.y += dt * 0.75;
    } else {
      refs.ring1.rotation.z += dt * 0.9;
      refs.ring2.rotation.x += dt * 0.6;
      refs.glow.material = M.magenta;
    }
    const pulse = 0.72 + Math.sin(t * 3.2) * 0.06;
    refs.glow.scale.setScalar(pulse);
    refs.iris.scale.setScalar(0.85 + Math.sin(t * 4.5) * 0.12);
  }
}

// 第一人称手持「雾光粉笔枪」：挂在相机下
// 返回 { group, muzzle, mixer, actions, play(name, fade) }
export function createWeaponModel() {
  initShared();
  const proto = PROTO.gun;
  if (proto) {
    const g = proto.scene.clone(true);
    g.scale.setScalar(0.62);
    g.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
    const mixer = new THREE.AnimationMixer(g);
    const actions = {};
    for (const clip of proto.clips) {
      const a = mixer.clipAction(clip);
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      actions[clip.name] = a;
    }
    const play = (name, fade = 0.06) => {
      const a = actions[name];
      if (!a) return 0;
      for (const k in actions) {
        const o = actions[k];
        if (o !== a && o.isRunning()) o.fadeOut(fade);
      }
      a.reset();
      a.fadeIn(fade);
      a.play();
      return a.getClip().duration;
    };
    if (!actions.Equip) console.warn('[lost] 枪 GLB 缺少动画片段:', Object.keys(actions).join(','));
    return { group: g, muzzle: new THREE.Vector3(0, 0.01, -0.58), mixer, actions, play };
  }
  // ---- 回退：程序化枪模
  const g = new THREE.Group();
  const gunMat = new THREE.MeshStandardMaterial({ color: 0xdfeef8, roughness: 0.32, metalness: 0.35, emissive: 0x183344, emissiveIntensity: 0.55 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x2a3b4f, roughness: 0.45, metalness: 0.45, emissive: 0x0a1826, emissiveIntensity: 0.5 });
  const glowMat = new THREE.MeshBasicMaterial({ color: 0x74f3ff });
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.115, 0.44), gunMat);
  g.add(body);
  const rail = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.045, 0.32), darkMat);
  rail.position.set(0, 0.075, -0.02);
  g.add(rail);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.044, 0.36, 12), darkMat);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.01, -0.36);
  g.add(barrel);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.017, 8, 16), glowMat);
  ring.position.set(0, 0.01, -0.54);
  g.add(ring);
  const core = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.05, 0.13), glowMat);
  core.position.set(0.055, 0.03, -0.06);
  g.add(core);
  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.17, 0.085), darkMat);
  grip.position.set(0, -0.115, 0.12);
  grip.rotation.x = 0.28;
  g.add(grip);
  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.09, 0.16), gunMat);
  stock.position.set(0, 0.02, 0.28);
  g.add(stock);
  g.scale.setScalar(0.62);
  g.traverse((o) => { if (o.isMesh) { o.frustumCulled = false; } });
  return { group: g, muzzle: new THREE.Vector3(0, 0.01, -0.58), mixer: null, actions: {}, play: () => 0 };
}

// 第一人称副武器「雾榴弹发射器」：六发转轮 + 粗口径炮管 + 全息瞄具 + 侧挂备用弹
// 返回与 createWeaponModel 一致的接口，额外提供 update(dt) 驱动后坐 / 转轮 / 换弹动画
export function createGrenadeLauncherModel() {
  const g = new THREE.Group();
  const parts = new THREE.Group();
  g.add(parts);
  const steel = new THREE.MeshStandardMaterial({ color: 0x2c3848, roughness: 0.34, metalness: 0.78, emissive: 0x0b1622, emissiveIntensity: 0.45 });
  const armor = new THREE.MeshStandardMaterial({ color: 0xd8e6f0, roughness: 0.28, metalness: 0.42, emissive: 0x1b3b52, emissiveIntensity: 0.45 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x161f2b, roughness: 0.62, metalness: 0.35 });
  const brass = new THREE.MeshStandardMaterial({ color: 0xe8a64a, roughness: 0.26, metalness: 0.82, emissive: 0x5a2c08, emissiveIntensity: 0.35 });
  const amber = new THREE.MeshBasicMaterial({ color: 0xffb65e });
  const cyan = new THREE.MeshBasicMaterial({ color: 0x7df9ff });
  const red = new THREE.MeshBasicMaterial({ color: 0xff4a6a });
  const add = (parent, geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    parent.add(m);
    return m;
  };

  // ---- 粗口径主发射管（沿 -Z）----
  add(parts, new THREE.CylinderGeometry(0.062, 0.072, 0.50, 18), steel, 0, 0.015, -0.30, Math.PI / 2);
  add(parts, new THREE.CylinderGeometry(0.070, 0.070, 0.045, 18), armor, 0, 0.015, -0.52, Math.PI / 2);
  // 枪口喇叭制退器 + 开槽 + 内膛蓝光
  add(parts, new THREE.CylinderGeometry(0.086, 0.070, 0.10, 18, 1, true), steel, 0, 0.015, -0.58, Math.PI / 2);
  add(parts, new THREE.TorusGeometry(0.078, 0.012, 8, 20), brass, 0, 0.015, -0.625);
  add(parts, new THREE.TorusGeometry(0.058, 0.009, 8, 18), cyan, 0, 0.015, -0.618);
  add(parts, new THREE.CylinderGeometry(0.050, 0.050, 0.02, 16), dark, 0, 0.015, -0.56, Math.PI / 2);
  // 散热环（三道）
  for (let i = 0; i < 3; i++) {
    add(parts, new THREE.TorusGeometry(0.072, 0.008, 6, 18), armor, 0, 0.015, -0.22 - i * 0.09);
  }
  // 管上方导气条
  add(parts, new THREE.BoxGeometry(0.022, 0.022, 0.34), dark, 0, 0.088, -0.30);
  add(parts, new THREE.BoxGeometry(0.008, 0.008, 0.30), cyan, 0, 0.101, -0.30);

  // ---- 机匣主体 + 切角护木 ----
  add(parts, new THREE.BoxGeometry(0.12, 0.145, 0.30), armor, 0, 0.01, 0.02);
  add(parts, new THREE.BoxGeometry(0.135, 0.06, 0.24), steel, 0, -0.055, -0.01);
  add(parts, new THREE.BoxGeometry(0.10, 0.04, 0.20), dark, 0, 0.095, 0.02);
  // 顶面战术导轨齿
  for (let i = 0; i < 7; i++) add(parts, new THREE.BoxGeometry(0.045, 0.012, 0.014), steel, 0, 0.122, -0.06 + i * 0.028);
  // 全息瞄具：框 + 镜片 + 红点
  add(parts, new THREE.BoxGeometry(0.070, 0.058, 0.080), dark, 0, 0.168, 0.01);
  add(parts, new THREE.BoxGeometry(0.056, 0.042, 0.004), new THREE.MeshBasicMaterial({ color: 0x2b6a84, transparent: true, opacity: 0.55 }), 0, 0.168, -0.028);
  add(parts, new THREE.SphereGeometry(0.006, 8, 8), red, 0, 0.168, -0.035);
  add(parts, new THREE.BoxGeometry(0.010, 0.010, 0.010), amber, 0, 0.202, 0.01);
  // 侧面能量刻线 + 警示条
  for (const s of [-1, 1]) {
    add(parts, new THREE.BoxGeometry(0.006, 0.012, 0.20), cyan, s * 0.062, 0.032, 0.02);
    add(parts, new THREE.BoxGeometry(0.006, 0.010, 0.10), amber, s * 0.070, -0.025, 0.06);
    for (let i = 0; i < 3; i++) add(parts, new THREE.CylinderGeometry(0.006, 0.006, 0.008, 6), brass, s * 0.068, 0.045, -0.06 + i * 0.06, 0, 0, Math.PI / 2);
  }
  // 拉机柄（右侧）
  add(parts, new THREE.BoxGeometry(0.055, 0.018, 0.022), brass, 0.085, 0.045, 0.08);
  add(parts, new THREE.CylinderGeometry(0.014, 0.014, 0.026, 10), dark, 0.112, 0.045, 0.08, 0, 0, Math.PI / 2);

  // ---- 六发转轮弹巢（可旋转 / 换弹摆出）----
  const cylPivot = new THREE.Group();
  cylPivot.position.set(0, -0.008, 0.035);
  parts.add(cylPivot);
  add(cylPivot, new THREE.CylinderGeometry(0.092, 0.092, 0.15, 6, 1), steel, 0, 0, 0, Math.PI / 2);
  add(cylPivot, new THREE.TorusGeometry(0.092, 0.010, 6, 6), brass, 0, 0, -0.075);
  add(cylPivot, new THREE.TorusGeometry(0.092, 0.010, 6, 6), brass, 0, 0, 0.075);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const cx = Math.cos(a) * 0.056, cy = Math.sin(a) * 0.056;
    add(cylPivot, new THREE.CylinderGeometry(0.024, 0.024, 0.16, 10), dark, cx, cy, 0, Math.PI / 2);
    add(cylPivot, new THREE.CylinderGeometry(0.020, 0.020, 0.012, 10), amber, cx, cy, 0.082, Math.PI / 2);
  }
  add(cylPivot, new THREE.CylinderGeometry(0.020, 0.020, 0.19, 12), brass, 0, 0, 0, Math.PI / 2);

  // ---- 握把 / 前握把 / 枪托 ----
  const grip = add(parts, new THREE.BoxGeometry(0.068, 0.19, 0.085), dark, 0, -0.145, 0.13, 0.30);
  for (let i = 0; i < 4; i++) add(grip, new THREE.BoxGeometry(0.072, 0.008, 0.075), steel, 0, -0.05 + i * 0.035, 0);
  add(parts, new THREE.BoxGeometry(0.052, 0.12, 0.055), dark, 0, -0.135, -0.22, -0.18);
  add(parts, new THREE.BoxGeometry(0.075, 0.10, 0.17), steel, 0, 0.0, 0.23);
  add(parts, new THREE.BoxGeometry(0.086, 0.115, 0.045), dark, 0, -0.005, 0.32);
  add(parts, new THREE.BoxGeometry(0.090, 0.014, 0.050), amber, 0, -0.045, 0.32);

  // ---- 左侧挂架 + 两枚备用榴弹 ----
  add(parts, new THREE.BoxGeometry(0.025, 0.035, 0.16), steel, -0.082, -0.01, -0.02);
  for (let i = 0; i < 2; i++) {
    const z = -0.07 + i * 0.09;
    add(parts, new THREE.CylinderGeometry(0.021, 0.021, 0.085, 12), brass, -0.095, -0.01, z, Math.PI / 2);
    add(parts, new THREE.SphereGeometry(0.021, 10, 8), amber, -0.095, -0.01, z - 0.045);
    add(parts, new THREE.TorusGeometry(0.022, 0.004, 6, 12), cyan, -0.095, -0.01, z + 0.02);
  }

  // ---- 枪口发光核心（随时间呼吸）----
  const core = add(parts, new THREE.SphereGeometry(0.026, 10, 8), cyan, 0, 0.015, -0.50);
  g.scale.setScalar(0.62);
  g.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });

  const st = { fire: 0, spin: 0, spinTo: 0, reload: 0, equip: 0, t: 0 };
  const play = (name) => {
    if (name === 'Fire') { st.fire = 1; st.spinTo += Math.PI / 3; }
    else if (name === 'Reload') st.reload = 1.45;
    else if (name === 'Equip') st.equip = 0.42;
    return 0;
  };
  const update = (dt) => {
    st.t += dt;
    st.fire = Math.max(0, st.fire - dt * 6.5);
    st.reload = Math.max(0, st.reload - dt);
    st.equip = Math.max(0, st.equip - dt);
    st.spin += (st.spinTo - st.spin) * Math.min(1, dt * 18);
    cylPivot.rotation.z = st.spin + (st.reload > 0 ? Math.sin((1 - st.reload / 1.45) * Math.PI) * 0.9 : 0);
    cylPivot.position.x = st.reload > 0 ? Math.sin((1 - st.reload / 1.45) * Math.PI) * 0.09 : 0;
    parts.position.z = st.fire * 0.085 - st.equip * 0.09;
    parts.rotation.x = st.fire * 0.20 - st.equip * 0.22;
    core.scale.setScalar(0.85 + Math.sin(st.t * 5) * 0.18);
  };
  return { group: g, muzzle: new THREE.Vector3(0, 0.01, -0.62), mixer: null, actions: {}, play, update };
}
