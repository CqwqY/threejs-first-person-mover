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
  };
}

function addMesh(parent, geo, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

function shadowRadius(type) {
  return type === 'boss' ? 2.5 : type === 'desk' ? 0.95 : type === 'bucket' ? 0.88 : type === 'eraser' ? 0.68 : 0.6;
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

// ---- 扫帚怪：立着的长柄扫帚，帚头朝前、两只红眼，冲刺时整个前倾 ----
function buildFallbackBroom() {
  const body = new THREE.Group();
  const handle = addMesh(body, G.broomHandle, M.broomWood, 0, 1.28, 0.08);
  handle.rotation.x = 0.1;
  const tie = addMesh(body, G.broomTie, M.eraserBlue, 0, 0.5, -0.01);
  const head = addMesh(body, G.broomHead, M.bristle, 0, 0.26, -0.03);
  const eyeL = addMesh(body, G.eye, M.eyeWarn, -0.12, 0.42, -0.36);
  const eyeR = addMesh(body, G.eye, M.eyeWarn, 0.12, 0.42, -0.36);
  eyeL.scale.setScalar(0.06); eyeR.scale.setScalar(0.06);
  return { body, refs: { handle, head, tie, eyeL, eyeR } };
}

// ---- 橡皮怪：悬浮的粉色橡皮，蓝套环 + 青色眼，三连射 ----
function buildFallbackEraser() {
  const body = new THREE.Group();
  const core = addMesh(body, G.eraserBody, M.eraserPink, 0, 1.15, 0);
  core.rotation.z = 0.12;
  const sleeve = addMesh(body, G.eraserSleeve, M.eraserBlue, 0, 1.22, 0);
  sleeve.rotation.z = 0.12;
  const eyeL = addMesh(body, G.eye, M.eyeCyan, -0.2, 1.1, -0.19);
  const eyeR = addMesh(body, G.eye, M.eyeCyan, 0.2, 1.1, -0.19);
  eyeL.scale.setScalar(0.07); eyeR.scale.setScalar(0.07);
  return { body, refs: { core, sleeve, eyeL, eyeR } };
}

// ---- 废纸篓怪：敞口铁皮废纸篓，肚里塞满废纸团，死亡分裂 ----
function buildFallbackBucket() {
  const body = new THREE.Group();
  const shell = addMesh(body, G.bucketBody, M.bucketBlue, 0, 0.53, 0);
  const base = addMesh(body, G.bucketBase, M.bucketRim, 0, 0.03, 0);
  const rim = addMesh(body, G.bucketRim, M.bucketRim, 0, 1.04, 0);
  rim.rotation.x = Math.PI / 2;
  const wads = [], wadY = [];
  for (const [x, y, z] of [[-0.16, 1.0, -0.1], [0.2, 1.06, 0.08], [0.02, 1.12, 0.18], [-0.05, 0.98, 0.2]]) {
    const w = addMesh(body, G.wad, M.paperWad, x, y, z);
    w.rotation.set(x * 3, y * 5, z * 4);
    wads.push(w); wadY.push(y);
  }
  const eyeL = addMesh(body, G.eye, M.eyeAmber, -0.17, 0.72, -0.47);
  const eyeR = addMesh(body, G.eye, M.eyeAmber, 0.17, 0.72, -0.47);
  eyeL.scale.setScalar(0.085); eyeR.scale.setScalar(0.085);
  return { body, refs: { shell, base, rim, wads, wadY, eyeL, eyeR } };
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
    if (refs.eyeL) { const k = 1 + (charge ? 0.5 : Math.sin(t * 6 + ph) * 0.12); refs.eyeL.scale.setScalar(0.06 * k); refs.eyeR.scale.setScalar(0.06 * k); }
  } else if (type === 'eraser') {
    body.position.y = Math.sin(t * 3.2 + ph) * 0.09;
    body.rotation.z = Math.sin(t * 2.6 + ph) * 0.14;
    body.rotation.x = Math.sin(t * 3.8 + ph) * 0.08 + (charge ? -0.16 : 0);
    if (refs.eyeL) { const k = 1 + Math.sin(t * 5 + ph) * 0.15; refs.eyeL.scale.setScalar(0.07 * k); refs.eyeR.scale.setScalar(0.07 * k); }
  } else if (type === 'bucket') {
    body.position.y = Math.abs(Math.sin(t * (moving ? 6.4 : 2.2) + ph)) * 0.08;
    body.rotation.z = Math.sin(t * 5 + ph) * (moving ? 0.09 : 0.03);
    if (refs.wads) {
      for (let i = 0; i < refs.wads.length; i++) refs.wads[i].position.y = refs.wadY[i] + Math.sin(t * 3.1 + i * 1.7 + ph) * 0.045;
    }
    if (refs.eyeL) { const k = 1 + Math.sin(t * 4.2 + ph) * 0.1; refs.eyeL.scale.setScalar(0.085 * k); refs.eyeR.scale.setScalar(0.085 * k); }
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
