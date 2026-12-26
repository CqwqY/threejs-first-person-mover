// 天气系统（客户端表现层）：晴天 / 阴天 / 雨天 / 雪天 / 大雾。
// 由「气象控制台」（WeatherStation）切换，只影响本地画面：光照倍率、曝光、雾、雨雪粒子。
// 不参与玩法判定，也不走网络同步（别人看到什么天气由各自的气象台决定）。
import * as THREE from 'three';

const STORE_KEY = 'fpm-weather-v1';

// 环境倍率说明：
//   sun/amb/hemi/bg —— 乘在昼夜（或设计光照）算出的太阳/环境/半球光/天空亮度上
//   exposure        —— 乘在 renderer.toneMappingExposure 上（整屏压暗/提亮，天空也吃）
//   fog             —— 线性雾 { color, near, far }；null = 无雾
export const WEATHERS = [
  { id: 'clear',  name: '晴天', desc: '视野通透，阳光充足',          sun: 1.00, amb: 1.00, hemi: 1.00, bg: 1.00, exposure: 1.00, fog: null },
  { id: 'cloudy', name: '阴天', desc: '云层遮蔽，天色发灰',          sun: 0.34, amb: 0.96, hemi: 1.04, bg: 0.72, exposure: 0.90, fog: { color: 0xaab4c0, near: 45, far: 300 } },
  { id: 'rain',   name: '雨天', desc: '冷色暗光 + 密集雨丝',          sun: 0.20, amb: 0.84, hemi: 0.94, bg: 0.52, exposure: 0.80, fog: { color: 0x8e99a6, near: 18, far: 135 } },
  { id: 'snow',   name: '雪天', desc: '冷白漫射 + 漫天飘雪',          sun: 0.46, amb: 1.10, hemi: 1.16, bg: 0.86, exposure: 0.95, fog: { color: 0xd3dbe4, near: 14, far: 110 } },
  { id: 'fog',    name: '大雾', desc: '能见度极低，远处一片白茫',     sun: 0.42, amb: 1.02, hemi: 1.12, bg: 0.68, exposure: 0.92, fog: { color: 0xc9d1d6, near: 4,  far: 48  } },
];

export function getWeather(id) {
  return WEATHERS.find((w) => w.id === id) || WEATHERS[0];
}

export function loadWeatherId() {
  try {
    const s = localStorage.getItem(STORE_KEY);
    if (s && WEATHERS.some((w) => w.id === s)) return s;
  } catch (e) { /* 隐私模式忽略 */ }
  return 'clear';
}

export function saveWeatherId(id) {
  try { localStorage.setItem(STORE_KEY, id); } catch (e) { /* 忽略 */ }
}

// 雨丝：LineSegments，每滴 2 个顶点（上端 + 下端），围绕相机一个盒子循环下落
const RAIN_N = 900;
const RAIN_BOX = 26;      // 水平半边长（米）
const RAIN_TOP = 11;      // 相机上方多高生成
const RAIN_BOTTOM = -4;   // 跌到相机下方多少算落地回收
const RAIN_LEN = 0.42;    // 雨丝长度（米）
const RAIN_SLANT = 0.10;  // 风把雨丝下端吹偏多少（米，-X 方向）

// 雪花：Points，白点缓慢下落 + 左右摆动
const SNOW_N = 650;
const SNOW_BOX = 24;
const SNOW_TOP = 10;
const SNOW_BOTTOM = -4;

export function createWeather({ scene, camera } = {}) {
  let mode = getWeather(loadWeatherId());

  // ---- 雨丝 ----
  const rainGeo = new THREE.BufferGeometry();
  const rainPos = new Float32Array(RAIN_N * 6);
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
  const rainMat = new THREE.LineBasicMaterial({ color: 0xb9d2e6, transparent: true, opacity: 0.55, depthWrite: false, fog: false });
  const rain = new THREE.LineSegments(rainGeo, rainMat);
  rain.frustumCulled = false;
  rain.visible = false;
  rain.renderOrder = 5;
  scene.add(rain);
  const rainSpeed = new Float32Array(RAIN_N);
  const rainX = new Float32Array(RAIN_N), rainY = new Float32Array(RAIN_N), rainZ = new Float32Array(RAIN_N);

  // ---- 雪花 ----
  const snowGeo = new THREE.BufferGeometry();
  const snowPos = new Float32Array(SNOW_N * 3);
  snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
  const snowMat = new THREE.PointsMaterial({ color: 0xffffff, size: 0.11, transparent: true, opacity: 0.9, depthWrite: false, sizeAttenuation: true, fog: false });
  const snow = new THREE.Points(snowGeo, snowMat);
  snow.frustumCulled = false;
  snow.visible = false;
  snow.renderOrder = 5;
  scene.add(snow);
  const snowSpeed = new Float32Array(SNOW_N);
  const snowPhase = new Float32Array(SNOW_N);

  const cpos = new THREE.Vector3();
  function camPos() {
    if (camera) camera.getWorldPosition(cpos);
    else cpos.set(0, 2, 0);
    return cpos;
  }

  function seedRain() {
    const c = camPos();
    for (let i = 0; i < RAIN_N; i++) {
      rainX[i] = c.x + (Math.random() * 2 - 1) * RAIN_BOX;
      rainY[i] = c.y + RAIN_BOTTOM + Math.random() * (RAIN_TOP - RAIN_BOTTOM);
      rainZ[i] = c.z + (Math.random() * 2 - 1) * RAIN_BOX;
      rainSpeed[i] = 15 + Math.random() * 8; // 米/秒
    }
  }
  function seedSnow() {
    const c = camPos();
    for (let i = 0; i < SNOW_N; i++) {
      snowPos[i * 3] = c.x + (Math.random() * 2 - 1) * SNOW_BOX;
      snowPos[i * 3 + 1] = c.y + SNOW_BOTTOM + Math.random() * (SNOW_TOP - SNOW_BOTTOM);
      snowPos[i * 3 + 2] = c.z + (Math.random() * 2 - 1) * SNOW_BOX;
      snowSpeed[i] = 1.1 + Math.random() * 1.1;
      snowPhase[i] = Math.random() * Math.PI * 2;
    }
  }

  let t = 0;
  function stepRain(dt) {
    const c = camPos();
    for (let i = 0; i < RAIN_N; i++) {
      rainY[i] -= rainSpeed[i] * dt;
      rainX[i] -= 1.4 * dt; // 微风：整体往 -X 偏
      if (rainY[i] < c.y + RAIN_BOTTOM) {
        rainY[i] = c.y + RAIN_TOP;
        rainX[i] = c.x + (Math.random() * 2 - 1) * RAIN_BOX;
        rainZ[i] = c.z + (Math.random() * 2 - 1) * RAIN_BOX;
      } else if (Math.abs(rainX[i] - c.x) > RAIN_BOX + 3) {
        rainX[i] = c.x + (Math.random() * 2 - 1) * RAIN_BOX; // 玩家跑太快：出盒就回收
      }
      if (Math.abs(rainZ[i] - c.z) > RAIN_BOX + 3) rainZ[i] = c.z + (Math.random() * 2 - 1) * RAIN_BOX;
      const k = i * 6;
      const len = RAIN_LEN * (0.7 + rainSpeed[i] * 0.02);
      rainPos[k] = rainX[i];
      rainPos[k + 1] = rainY[i];
      rainPos[k + 2] = rainZ[i];
      rainPos[k + 3] = rainX[i] + RAIN_SLANT;
      rainPos[k + 4] = rainY[i] - len;
      rainPos[k + 5] = rainZ[i];
    }
    rainGeo.attributes.position.needsUpdate = true;
  }
  function stepSnow(dt) {
    const c = camPos();
    for (let i = 0; i < SNOW_N; i++) {
      const k = i * 3;
      snowPos[k + 1] -= snowSpeed[i] * dt;
      snowPos[k] += Math.sin(t * 1.4 + snowPhase[i]) * 0.55 * dt + 0.18 * dt;
      if (snowPos[k + 1] < c.y + SNOW_BOTTOM) {
        snowPos[k + 1] = c.y + SNOW_TOP;
        snowPos[k] = c.x + (Math.random() * 2 - 1) * SNOW_BOX;
        snowPos[k + 2] = c.z + (Math.random() * 2 - 1) * SNOW_BOX;
      } else if (Math.abs(snowPos[k] - c.x) > SNOW_BOX + 3) {
        snowPos[k] = c.x + (Math.random() * 2 - 1) * SNOW_BOX;
      }
      if (Math.abs(snowPos[k + 2] - c.z) > SNOW_BOX + 3) snowPos[k + 2] = c.z + (Math.random() * 2 - 1) * SNOW_BOX;
    }
    snowGeo.attributes.position.needsUpdate = true;
  }

  // 雾：按当前天气设置 scene.fog（没有则新建；晴天置空）。雾也盖在天空球上 → 雨雪雾天色自然发灰。
  function applyFog() {
    if (!scene) return;
    const f = mode.fog;
    if (!f) {
      scene.fog = null;
      return;
    }
    if (!scene.fog || !(scene.fog.isFog || scene.fog.isFogExp2)) scene.fog = new THREE.Fog(f.color, f.near, f.far);
    else {
      scene.fog.color.setHex(f.color);
      scene.fog.near = f.near;
      scene.fog.far = f.far;
    }
  }

  function setMode(id) {
    const next = getWeather(id);
    mode = next;
    saveWeatherId(next.id);
    const isRain = next.id === 'rain';
    const isSnow = next.id === 'snow';
    rain.visible = isRain;
    snow.visible = isSnow;
    if (isRain) seedRain();
    if (isSnow) seedSnow();
    applyFog();
    return next;
  }

  function update(dt, camObj) {
    t += dt;
    // 兼容调用方传相机或直接用构造时的 camera
    if (camObj && camObj.getWorldPosition && camObj !== camera) camObj.getWorldPosition(cpos);
    if (rain.visible) stepRain(Math.min(dt, 0.05));
    if (snow.visible) stepSnow(Math.min(dt, 0.05));
  }

  // 初始应用存档里的天气（粒子/雾），光照倍率由 Game._applyWeatherEnv 每帧乘上
  if (mode.id === 'rain') { rain.visible = true; seedRain(); }
  if (mode.id === 'snow') { snow.visible = true; seedSnow(); }
  applyFog();

  return {
    setMode,
    update,
    env: () => mode,
    getMode: () => mode,
  };
}
