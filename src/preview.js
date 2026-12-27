// 职责：花草中学「校园预览」独立页面（preview.html）。
// 无账号 / 无登录 / 无联机 / 无玩法逻辑：只拉取线上场景数据渲染整座校园，相机自由飞行查看。
// URL 参数：?map=<id> 指定命名地图（缺省为主地图）；?t=0.44 指定初始时刻（0=午夜, 0.5=正午）。
import * as THREE from 'three';
import { Config } from './config.js';
import { createTimeSky } from './world/SkyBox.js';
import { createLights, enableDynamicLighting } from './world/Lights.js';
import { buildScenery } from './world/buildScenery.js';
import {
  buildEditorBuildings, buildEditorLights, fetchRemoteScene,
  syncFakeWindowEnvs, whenEditorLoadsSettled, optimizeEditorScene,
} from './world/EditorBuildings.js';
import { loadSettings, computeSunOffset, DEFAULT_SETTINGS } from './ui/SettingsPanel.js';
import { stats, quietFor } from './world/loadTracker.js';
import { ADAPT, adaptScaleDecision } from './core/AdaptiveScale.js';

const $ = (id) => document.getElementById(id);
const qs = new URLSearchParams(location.search);
const MAP_ID = qs.get('map') || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// 时段预设（世界时刻 t：0 = 00:00，0.5 = 12:00）
const PRESET_T = 0.44;
const parsedT = Number(qs.get('t'));
let curTime = qs.get('t') !== null && Number.isFinite(parsedT) ? ((parsedT % 1) + 1) % 1 : PRESET_T;

// 四时段太阳方向（与游戏 _shadowPhaseDefs 一致：太阳方向按相位量化，不连续漂移）
const PHASE_DEFS = [
  { elev: 12, az: 70 },
  { elev: 38, az: 120 },
  { elev: 72, az: 180 },
  { elev: 30, az: 255 },
];

// 出生点：校门外上空，俯瞰整座校园并朝北看向教学楼（可按需拖动飞行）
const SPAWN = { x: 16, y: 26, z: 168, lookX: -10, lookZ: 20 };

// 相机（自由飞行）
const camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.1, 1400);
camera.rotation.order = 'YXZ';
const pos = new THREE.Vector3(SPAWN.x, SPAWN.y, SPAWN.z);
let yaw = 0;
let pitch = 0;

function resetSpawn() {
  pos.set(SPAWN.x, SPAWN.y, SPAWN.z);
  const dx = SPAWN.lookX - SPAWN.x;
  const dz = SPAWN.lookZ - SPAWN.z;
  yaw = Math.atan2(-dx, -dz);
  pitch = -Math.atan2(SPAWN.y - 9, Math.hypot(dx, dz));
}
resetSpawn();

// 渲染器（移动端适配：高 DPR 触屏关 MSAA —— 手机像素已很密，MSAA 几乎是纯填充率开销）
const isCoarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
const container = $('app');
let renderer;
const wantAA = !(isCoarse && (window.devicePixelRatio || 1) >= 2);
try {
  renderer = new THREE.WebGLRenderer({ antialias: wantAA, powerPreference: 'high-performance' });
} catch (e) {
  $('lg-stage').textContent = '当前浏览器不支持 WebGL，无法查看校园预览';
  throw e;
}
// 弱机自适应分辨率：帧率不够就自动压低 drawingBuffer（0.5~1.0×），流畅后再慢慢升回。
// 复用主站同一套决策（AdaptiveScale.js），弱机不再被写死的 1.75× 像素比烧显卡。
// 移动端 dpr 封顶更低（1.5，主站 mid 档同款）、起点 0.6（同主站移动端公式）。
const DPR_CAP = isCoarse ? 1.5 : 1.75;
let dynScale = isCoarse ? 0.6 : 0.85;
const baseDpr = () => Math.min(window.devicePixelRatio || 1, DPR_CAP);
const applyPixelRatio = () => renderer.setPixelRatio(baseDpr() * dynScale);
applyPixelRatio();
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false; // 阴影只在相机/时段变化时重渲（由 updateSun 置 needsUpdate）
container.appendChild(renderer.domElement);
const canvas = renderer.domElement;

// 场景 + 编辑器保存的光照设计（与游戏同源：没保存过就用默认值）
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87ceeb);
const design = loadSettings('scene-settings-v1');
renderer.toneMappingExposure = Number(design.exposure) || DEFAULT_SETTINGS.exposure;

let lights = null;
const timeSky = createTimeSky(scene, renderer, {
  ambientRef: () => (lights ? lights.ambient.intensity : 0),
  onEnvChange: () => syncFakeWindowEnvs(scene),
});

// ---- 输入状态 ----
const keys = new Set();
const look = { id: null, lx: 0, ly: 0 };
const joy = { id: null, x0: 0, y0: 0, x: 0, y: 0 };
let touchUp = false;
let touchDown = false;
let speed = 14; // 米/秒，滚轮可调
const LOOK_SENS = 0.0034;

if (isCoarse) document.body.classList.add('touch');

canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 某些内核不支持，忽略 */ }
  canvas.classList.add('dragging');
  const isTouch = e.pointerType !== 'mouse';
  if (isTouch && e.clientX < window.innerWidth * 0.45 && joy.id === null) {
    joy.id = e.pointerId; joy.x0 = e.clientX; joy.y0 = e.clientY; joy.x = 0; joy.y = 0;
    const el = $('joy');
    el.style.display = 'block';
    el.style.left = e.clientX + 'px';
    el.style.top = e.clientY + 'px';
    el.firstElementChild.style.transform = 'translate(0px,0px)';
  } else if (look.id === null) {
    look.id = e.pointerId; look.lx = e.clientX; look.ly = e.clientY;
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerId === look.id) {
    const dx = e.clientX - look.lx;
    const dy = e.clientY - look.ly;
    look.lx = e.clientX; look.ly = e.clientY;
    yaw -= dx * LOOK_SENS;
    pitch = clamp(pitch - dy * LOOK_SENS, -1.45, 1.45);
  } else if (e.pointerId === joy.id) {
    const r = 52;
    let dx = e.clientX - joy.x0;
    let dy = e.clientY - joy.y0;
    const len = Math.hypot(dx, dy);
    if (len > r) { dx *= r / len; dy *= r / len; }
    joy.x = dx / r;
    joy.y = dy / r;
    $('joy').firstElementChild.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
  }
});
const endPointer = (e) => {
  if (e.pointerId === look.id) look.id = null;
  if (e.pointerId === joy.id) {
    joy.id = null; joy.x = 0; joy.y = 0;
    $('joy').style.display = 'none';
  }
  if (look.id === null && joy.id === null) canvas.classList.remove('dragging');
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyH') { $('hint').classList.toggle('hide'); return; }
  if (e.code === 'KeyR') { resetSpawn(); return; }
  keys.add(e.code);
  if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  speed = clamp(speed * (e.deltaY > 0 ? 0.85 : 1.18), 2, 90);
}, { passive: false });

// 触屏按钮：升降 / 回起点
const bindHold = (el, set) => {
  const on = (e) => { e.preventDefault(); set(true); };
  const off = () => set(false);
  el.addEventListener('pointerdown', on);
  el.addEventListener('pointerup', off);
  el.addEventListener('pointercancel', off);
  el.addEventListener('pointerleave', off);
};
bindHold($('tp-up'), (v) => { touchUp = v; });
bindHold($('tp-down'), (v) => { touchDown = v; });
$('tp-home').addEventListener('click', resetSpawn);

// 时段切换按钮
const timeButtons = [...document.querySelectorAll('#timebar button')];
function markTimeButton() {
  let best = null;
  let bestD = 1e9;
  for (const b of timeButtons) {
    const d = Math.abs(Number(b.dataset.t) - curTime);
    if (d < bestD) { bestD = d; best = b; }
  }
  for (const b of timeButtons) b.classList.toggle('on', b === best && bestD < 0.02);
}
for (const b of timeButtons) b.addEventListener('click', () => { applyTime(Number(b.dataset.t)); });

// ---- 昼夜光照（与 Game._updateDayNight 同一套公式）----
const sunOffset = new THREE.Vector3();
let sunUpNow = 1;
let shadowDirty = true;
function applyTime(t) {
  curTime = t;
  const s = Math.sin((t - 0.25) * Math.PI * 2);
  const sunUp = Math.max(0, s);
  sunUpNow = sunUp;
  const phaseIdx = Math.floor((((t + 0.125) % 1) * 4)) % 4;
  const pd = PHASE_DEFS[(phaseIdx + PHASE_DEFS.length) % PHASE_DEFS.length];
  const off = computeSunOffset(pd.elev, pd.az);
  sunOffset.set(off.x, off.y, off.z);
  if (lights) {
    lights.sun.intensity = (Number(design.sun) || DEFAULT_SETTINGS.sun) * sunUp;
    const na = Config.NIGHT_AMBIENT_MIN;
    const nh = Config.NIGHT_HEMI_MIN;
    lights.ambient.intensity = (Number(design.ambient) || DEFAULT_SETTINGS.ambient) * (na + (1 - na) * sunUp);
    lights.hemi.intensity = (Number(design.hemi) || DEFAULT_SETTINGS.hemi) * (nh + (1 - nh) * sunUp);
    lights.sun.castShadow = sunUp > 0.02;
  }
  if ('backgroundIntensity' in scene) {
    scene.backgroundIntensity = Config.NIGHT_BG_MIN + (1 - Config.NIGHT_BG_MIN) * sunUp;
  }
  shadowDirty = true;
  markTimeButton();
}

// 阴影跟随相机：太阳焦点按阴影 texel 对齐（防阴影边缘抖动），只在相机/时段变了才重渲阴影图
let lastShadowX = NaN;
let lastShadowZ = NaN;
function updateSun() {
  if (!lights) return;
  const sc = lights.sun.shadow.camera;
  const R = (sc.right - sc.left) / 2;
  const texel = (R * 2) / lights.sun.shadow.mapSize.x;
  const sx = Math.round(camera.position.x / texel) * texel;
  const sz = Math.round(camera.position.z / texel) * texel;
  const st = lights.sunTarget;
  st.position.set(sx, 0, sz);
  lights.sun.position.copy(st.position).add(sunOffset);
  st.updateMatrixWorld();
  if (shadowDirty || sx !== lastShadowX || sz !== lastShadowZ) {
    lastShadowX = sx; lastShadowZ = sz; shadowDirty = false;
    renderer.shadowMap.needsUpdate = true;
  }
}

// ---- 自由飞行 ----
function updateFly(dt) {
  let f = 0, s = 0, u = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) f += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) f -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) s += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) s -= 1;
  if (keys.has('Space') || keys.has('KeyE')) u += 1;
  if (keys.has('KeyQ') || keys.has('KeyC') || keys.has('ControlLeft')) u -= 1;
  if (joy.id !== null) { f -= joy.y; s += joy.x; }
  if (touchUp) u += 1;
  if (touchDown) u -= 1;
  f = clamp(f, -1, 1);
  s = clamp(s, -1, 1);
  u = clamp(u, -1, 1);
  if (!f && !s && !u) return;
  const boost = (keys.has('ShiftLeft') || keys.has('ShiftRight')) ? 3.5 : 1;
  const v = speed * boost * dt;
  // 水平前向只取 yaw（俯仰不改变上升量，便于贴地飞行）
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  pos.x += (fx * f + rx * s) * v;
  pos.z += (fz * f + rz * s) * v;
  pos.y += u * v;
  pos.x = clamp(pos.x, -600, 600);
  pos.z = clamp(pos.z, -600, 600);
  pos.y = clamp(pos.y, 0.6, 320);
}

// ---- 加载校园 ----
function setProgress(p, stage) {
  $('lg-fill').style.width = Math.round(clamp(p, 0.04, 1) * 100) + '%';
  if (stage) $('lg-stage').textContent = stage;
}

async function loadWorld() {
  setProgress(0.08, '正在准备场景…');
  // 静态世界（地面）+ 灯光 + 编辑器建筑（远端场景与编辑器走同一套构建，视觉与游戏一致）
  const roots = buildScenery(scene);
  enableDynamicLighting(scene);
  lights = createLights();
  scene.add(lights.group);
  lights.sun.shadow.mapSize.set(
    isCoarse ? 1024 : DEFAULT_SETTINGS.shadowSize,
    isCoarse ? 1024 : DEFAULT_SETTINGS.shadowSize,
  );

  setProgress(0.15, '正在拉取校园场景…');
  let data = null;
  try { data = await fetchRemoteScene(MAP_ID); } catch (e) { data = null; }
  if (!data) console.warn('[preview] 远端场景拉取失败，回退本地兜底地图（可能缺少新建建筑）');
  setProgress(0.22, '正在载入校园建筑…');
  if (data) {
    buildEditorBuildings(scene, roots, data, []);
    buildEditorLights(scene, data);
  } else {
    buildEditorBuildings(scene, roots, undefined, []);
    buildEditorLights(scene);
  }

  // 等所有 GLB 到位（track 计数连续安静 600ms 才算完；45s 兜底放行）
  const t0 = performance.now();
  for (;;) {
    const { pending, total } = stats();
    if (total > 0) setProgress(0.22 + 0.68 * Math.min(1, (total - pending) / total), '正在载入校园建筑…');
    if (quietFor(600)) break;
    if (performance.now() - t0 > 45000) break;
    await sleep(120);
  }
  await whenEditorLoadsSettled().catch(() => {});

  setProgress(0.94, '正在整理场景…');
  try { await optimizeEditorScene(scene); } catch (e) { console.warn('[preview] 场景合并失败（保持原样）:', e); }
  setProgress(1, '即将进入校园…');
}

// ---- 主循环 ----
let ready = false;
let lastFrame = performance.now();
// FPS 统计（每 0.5s 一次）+ 分辨率自适应状态
let fpsWinStart = 0;
let fpsFrames = 0;
let adaptState = { scale: dynScale, lastChange: 0, lastDrop: 0 };
function frame(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
  lastFrame = now;
  if (ready) {
    updateFly(dt);
    camera.position.copy(pos);
    camera.rotation.set(pitch, yaw, 0);
    timeSky.update(curTime, camera);
    updateSun();
    // 自适应分辨率：用真实帧率判（决策内部自带 2s 最小间隔 / 降档冷却 / 死区）。
    // ⚠ 必须在 render 之前改 pixelRatio：setPixelRatio 会重建 drawingBuffer 并清空画布，
    //   放在 render 之后会把「全黑的一帧」直接交给合成器 → 每次调档闪黑一次。
    fpsFrames++;
    if (!fpsWinStart) fpsWinStart = now;
    else if (now - fpsWinStart >= 500) {
      const fps = (fpsFrames * 1000) / (now - fpsWinStart);
      fpsFrames = 0;
      fpsWinStart = now;
      const next = adaptScaleDecision(adaptState, fps, now, { ceil: 1, floor: ADAPT.FLOOR });
      if (next) {
        adaptState = next;
        dynScale = next.scale;
        applyPixelRatio();
      }
    }
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  applyPixelRatio();
  renderer.setSize(window.innerWidth, window.innerHeight);
  shadowDirty = true;
});

(async () => {
  try {
    await loadWorld();
  } catch (e) {
    console.error('[preview] 场景加载失败:', e);
    $('lg-stage').textContent = '校园场景加载失败，请刷新重试';
    return;
  }
  applyTime(curTime);
  camera.position.copy(pos);
  camera.rotation.set(pitch, yaw, 0);
  // 先渲染一帧再揭开加载遮罩，避免闪一帧黑/空场景
  timeSky.update(curTime, camera);
  updateSun();
  renderer.render(scene, camera);
  ready = true;
  lastFrame = performance.now();
  requestAnimationFrame(frame);
  await sleep(120);
  $('loading').classList.add('done');
  setTimeout(() => { const el = $('loading'); if (el && el.parentNode) el.parentNode.removeChild(el); }, 900);
})();
