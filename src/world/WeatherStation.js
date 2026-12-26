// 气象控制台：出生点前方的可交互台子（Blender 建模的赛博终端 + 悬浮全息环）。
// 玩家靠近时 Game 显示「操控天气」按钮，打开面板切换 晴/阴/雨/雪/雾（视觉表现由 Weather.js 负责）。
// 台子本身纯展示：无碰撞体；全息环自转 + 核心脉冲；切到教室等地图时由 Game 整组隐藏。
import * as THREE from 'three';
import { Config } from '../config.js';
import { instantiate, createFallback } from './AssetLoader.js';
import { attachFakeShadow } from './FakeShadow.js';

export function createWeatherStation() {
  const pos = Config.WEATHER_STATION_POS;
  const group = new THREE.Group();
  group.position.set(pos.x, 0, pos.z);
  group.rotation.y = Config.WEATHER_STATION_YAW;

  let core = null;
  let ringA = null, ringB = null, ringC = null;
  let t = 0;

  instantiate(Config.WEATHER_STATION_MODEL)
    .then((model) => {
      // 按包围盒把模型归一到设定高度，脚底贴地 y=0（和商人模型同一套标定思路）
      const box = new THREE.Box3().setFromObject(model);
      const h = box.max.y - box.min.y;
      const s = h > 1e-4 ? Config.WEATHER_STATION_HEIGHT / h : 1;
      model.scale.setScalar(s);
      model.position.y = -box.min.y * s;
      model.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true;
        o.receiveShadow = false;
        if (o.name === 'WC_Core') { core = o; o.castShadow = false; }
        else if (o.name === 'WC_RingA') { ringA = o; o.castShadow = false; }
        else if (o.name === 'WC_RingB') { ringB = o; o.castShadow = false; }
        else if (o.name === 'WC_RingC') { ringC = o; o.castShadow = false; }
        // 自发光材质不投阴影：省 shadow pass，也避免高亮部件自遮挡出黑斑
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const glowing = mats.some((m) => m && m.emissive && (m.emissive.r + m.emissive.g + m.emissive.b) > 0.4);
        if (glowing && o.name !== 'WC_Body') o.castShadow = false;
      });
      group.add(model);
      attachFakeShadow(group, { radius: 0.62 });
    })
    .catch((e) => {
      console.warn('[weather] 控制台模型加载失败，使用占位体:', e);
      const fb = createFallback({ color: 0x2b6a8a, width: 0.9, height: 1.3, depth: 0.9 }); // 自带立地（y=0）
      group.add(fb);
    });

  let inRange = false;
  let onRange = null;
  let _px = 0, _pz = 0;

  function update(dt, px, pz) {
    t += dt;
    // 全息环自转（对象原点在环心，旋转即原地陀螺）
    if (ringA) { ringA.rotation.y += dt * 1.15; ringA.rotation.z += dt * 0.42; }
    if (ringB) { ringB.rotation.y -= dt * 1.35; ringB.rotation.x += dt * 0.55; }
    if (ringC) { ringC.rotation.y += dt * 0.85; ringC.rotation.x += dt * 0.25; }
    if (core) core.scale.setScalar(1 + Math.sin(t * 3.1) * 0.07);
    if (!Number.isFinite(px) || !Number.isFinite(pz)) return;
    _px = px; _pz = pz;
    const near = Math.hypot(px - pos.x, pz - pos.z) <= Config.WEATHER_STATION_PROXIMITY;
    if (near !== inRange) {
      inRange = near;
      if (onRange) onRange(near);
    }
  }

  return {
    group,
    update,
    isNear: () => inRange,
    onRange: (fn) => { onRange = fn; },
  };
}
