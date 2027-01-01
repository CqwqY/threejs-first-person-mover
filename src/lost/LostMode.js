// 落失校园 · 主站「模式」运行时（第一人称肉鸽刷怪，挂在 Game 的渲染器上跑，UI 全走 KUI 主题）
//
// 结构：
//   Game._loop() ──(this._lost.active)──> LostMode.frame(dt)
//   LostMode 自带一份独立 scene / camera / 灯光 / 雾 / 粒子，渲染直接复用主站 renderer（退出时原样还原）。
//   状态机：off → menu（选失落地块）→ loading（拉线上场景 + 只留地块附近一小片）→ ready → playing
//          → levelup（三选一）/ paused → ending → over；任意时刻可 leave() 回主世界。
//   UI：全部 .kui-panel / .kui-btn / .kui-bar / .kui-tabs / .kui-hud / .kui-tag，挂在 body 的 #lost-ui 下；
//       进入期间给 body 加 kui-lost，把主站其余直属 UI 压掉，退出即恢复。
import * as THREE from 'three';
import { Config, API_BASE } from '../config.js';
import { createTimeSky } from '../world/SkyBox.js';
import { createLights, enableDynamicLighting } from '../world/Lights.js';
import { buildScenery } from '../world/buildScenery.js';
import {
  buildEditorBuildings, buildEditorLights, fetchRemoteScene,
  syncFakeWindowEnvs, whenEditorLoadsSettled, optimizeEditorScene,
} from '../world/EditorBuildings.js';
import { loadSettings, computeSunOffset, DEFAULT_SETTINGS } from '../ui/SettingsPanel.js';
import { stats, quietFor } from '../world/loadTracker.js';
import { moveSphereWorld } from '../world/collision/worldQuery.js';
import { ADAPT, adaptScaleDecision } from '../core/AdaptiveScale.js';
import { isEditableTarget } from '../core/Input.js';
import { ZONES, DEFAULT_ZONE, MODES, MODES_BY_ID, PLAYER_DEF, GRENADE_DEF, OVERDRIVE, DASH, MONSTERS, LEGACY_MONSTERS, LEGACY_WAVES, WAVES, MAX_ALIVE, UPGRADES, PASSIVES, PASSIVES_BY_ID, RARITY, SKILLS, SKILLS_BY_ID, ELITES, ELITE_IDS } from './config.js';
import { createMonster, animateMonster, createWeaponModel, createGrenadeLauncherModel, preloadLostAssets } from './models.js';
import { LostCoop } from './CoopNet.js';
import { createVFX, createFogWall } from './vfx.js';
import { initAudio, sfx, toggleMute, isMuted, audioBus } from './audio.js';
import { initMusic, musicStart, musicMode, musicIntensity, musicStop, musicMute } from './music.js';
import { buildObstacles, obsResolve, obsRay, obsLineBlocked, steerAvoid, obsPointBlocked } from './obstacles.js';
import { createPlayerModel, tickPlayerModels, setHealthBar, setHeldItem, setNameTagsVisible, setHealthBarsVisible, updateNameTag } from '../player/PlayerModel.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wrapPi = (a) => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };

const STATE = {
  OFF: 'off', MENU: 'menu', READY: 'ready', LOADING: 'loading',
  PLAYING: 'playing', LEVELUP: 'levelup', PAUSED: 'paused', WAITCARD: 'waitcard',
  ENDING: 'ending', OVER: 'over',
};

// 技能升级到 lv（>=2）时的效果说明（数值与 _recomputeStats 保持同一套公式）
const SKILL_RULES = {
  nova: { upDesc: (lv) => '伤害 ' + (34 + 14 * (lv - 2)) + ' → ' + (34 + 14 * (lv - 1)) + '，半径 +0.7m，冷却 -7%' },
  volley: { upDesc: (lv) => '粉笔 ' + (6 + 2 * (lv - 2)) + ' → ' + (6 + 2 * (lv - 1)) + ' 支，单支伤害 +3，冷却 -6%' },
  orbit: { upDesc: (lv) => '飞剑 ' + (2 + (lv - 2)) + ' → ' + (2 + (lv - 1)) + ' 把，单次伤害 +8，环绕半径 +0.25m，转速提升' },
  missile: { upDesc: (lv) => '飞弹 ' + (2 + (lv - 2)) + ' → ' + (2 + (lv - 1)) + ' 枚，伤害 +8，爆炸半径 +0.18m，冷却 -7%' },
  shield: { upDesc: () => '护盾 +22，回血 +6，持续 +0.5 秒，冷却 -4%' },
  freeze: { upDesc: () => '范围 +1.2m，冻结 +0.35 秒，伤害 +9，冷却 -4%' },
  thunder: { upDesc: (lv) => '落雷 ' + (3 + (lv - 2)) + ' → ' + (3 + (lv - 1)) + ' 道，伤害 +10，冷却 -5%' },
  chain: { upDesc: (lv) => '弹跳 ' + (4 + (lv - 2)) + ' → ' + (4 + (lv - 1)) + ' 只，单跳伤害 +6，弹跳距离 +0.5m，冷却 -6%' },
  meteor: { upDesc: () => '伤害 +9，爆炸半径 +0.25m，冷却 -7%，每升 2 级多 1 颗陨石' },
  boomerang: { upDesc: () => '伤害 +6，飞行距离 +1.5m，冷却 -6%，每升 2 级多 1 把' },
  blackhole: { upDesc: () => '每跳伤害 +4，半径 +0.5m，持续 +0.3 秒，冷却 -5%' },
  blade: { upDesc: (lv) => '剑 ' + (3 + (lv - 2)) + ' → ' + (3 + (lv - 1)) + ' 把，单剑伤害 +7，落点半径 +0.4m，冷却 -6%' },
  nuke: { upDesc: () => '中心伤害 +45，爆炸半径 +1.2m，引信缩短 0.15s，冷却 -6%' },
  barrage: { upDesc: (lv) => '火箭 ' + (8 + 2 * (lv - 2)) + ' → ' + (8 + 2 * (lv - 1)) + ' 枚，单枚伤害 +4，冷却 -6%' },
  leech: { upDesc: (lv) => '伤害 +6，回血比例 ' + Math.round((25 + 6 * (lv - 2)) * 0.6) + '% → ' + Math.round((25 + 6 * (lv - 1)) * 0.6) + '%，冷却 -5%' },
  turret: { upDesc: () => '伤害 +5，射速 +0.3 发/秒，持续 +1.2s，冷却 -5%' },
  mirror: { upDesc: (lv) => '分身 ' + (2 + (lv - 2)) + ' → ' + (2 + (lv - 1)) + ' 个，伤害比例 +6%，持续 +1s，冷却 -5%' },
  storm: { upDesc: () => '每跳伤害 +4，半径 +0.8m，持续 +0.5s，冷却 -5%' },
  frost: { upDesc: () => '伤害 +5，减速 +8%，持续 +0.3s，冷却 -5%' },
  mine: { upDesc: (lv) => '地雷 ' + (3 + (lv - 2)) + ' → ' + (3 + (lv - 1)) + ' 颗，单颗伤害 +10，爆炸半径 +0.3m，冷却 -5%' },
  echo: { upDesc: (lv) => '回响齐射 ' + (3 + (lv - 2)) + ' → ' + (3 + (lv - 1)) + ' 次，每次伤害比例 +5%，冷却 -6%' },
};

// 小型 DOM 构造器
function h(tag, cls, css, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (css) el.style.cssText = css;
  if (text != null) el.textContent = text;
  return el;
}

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

// 升级经验：分段线性（参考吸血鬼幸存者：每级增量固定、分段抬升；不用二次项，避免后期"缓期"过长）
//   1→2 需 8，之后每级 +4，直到 Lv.20；Lv.21~40 每级 +6；Lv.41 起每级 +8
function xpNeedFor(lv) {
  const k = lv - 1;
  const inc = lv <= 20 ? 4 : (lv <= 40 ? 6 : 8);
  return 8 + inc * k;
}

// _fx 软边贴图：把纯色几何体的硬边裁成渐变（加色混合下黑/透明 = 不显示）
// 纯色加色圆柱/球/圆盘贴脸时会整屏糊白；贴上渐变后只剩柔光核心
function makeFxGradTex(kind) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  let gr;
  if (kind === 'disc') {
    gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.35, 'rgba(255,255,255,0.7)');
    gr.addColorStop(0.72, 'rgba(255,255,255,0.18)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
  } else if (kind === 'pillar') {
    // v=0 底（亮）→ v=1 顶（灭）
    gr = g.createLinearGradient(0, 128, 0, 0);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.4, 'rgba(255,255,255,0.55)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
  } else {
    // 球/胶囊：中部亮、两极灭
    gr = g.createLinearGradient(0, 0, 0, 128);
    gr.addColorStop(0, 'rgba(255,255,255,0)');
    gr.addColorStop(0.26, 'rgba(255,255,255,0.5)');
    gr.addColorStop(0.5, 'rgba(255,255,255,1)');
    gr.addColorStop(0.74, 'rgba(255,255,255,0.5)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
  }
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.needsUpdate = true;
  return t;
}

// 辅助瞄准档位（0 关 / 1 弱 / 2 标准 / 3 强）：夹角锥（弧度）与吸附强度
const AIM_ASSIST = [
  { name: '关闭', cone: 0, k: 0 },
  { name: '弱', cone: 0.075, k: 0.45 },
  { name: '标准', cone: 0.105, k: 0.66 },
  { name: '强', cone: 0.15, k: 0.86 },
];
const LOCK_CONE = 0.42;          // 目标锁定：偏离锁定目标超过 ~24° 才脱锁
const DEFAULT_LOST_CFG = {
  sens: 1, assist: 1, lock: true, quality: 'mid',
  keys: { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD', jump: 'Space', sprint: 'ShiftLeft', reload: 'KeyR' },
  // 触屏按钮布局（屏幕归一化 0-1，x 相对左/右边缘、y 相对底边；null = 用默认 CSS 位置）
  layout: null,
};
// 落失校园画质档：控制 DPR 封顶 / 自适应起点与下限 / 阴影 / 雾墙
const LOST_QUALITY = [
  { id: 'high',   name: '高',   dprCap: 1.75, start: 0.90, floor: 0.50, shadow: true,  shadowSize: 1024, fogWall: true },
  { id: 'mid',    name: '中',   dprCap: 1.35, start: 0.75, floor: 0.45, shadow: true,  shadowSize: 768,  fogWall: true },
  { id: 'low',    name: '低',   dprCap: 1.00, start: 0.65, floor: 0.40, shadow: true,  shadowSize: 512,  fogWall: true },
  { id: 'potato', name: '极速', dprCap: 0.75, start: 0.55, floor: 0.35, shadow: false, shadowSize: 256,  fogWall: false },
];
const LOST_QUALITY_BY_ID = Object.fromEntries(LOST_QUALITY.map((q) => [q.id, q]));
// 可调位置的触屏控件：id → [类名, 默认锚点说明]
const TOUCH_SLOTS = [
  ['joy', '摇杆'],
  ['fire', '开火'],
  ['jump', '跳跃'],
  ['nova', '过载'],
  ['dash', '冲刺'],
  ['aim', '开镜'],
  ['switch', '切枪'],
  ['reload', '换弹'],
];
// 触屏控件尺寸倍率范围（浮点，滑块步进 0.05）
const SIZE_MIN = 0.7, SIZE_MAX = 1.6, SIZE_STEP = 0.05;
const OPENING_PICKS = 15; // 开局连续三选一构筑次数
const KEY_LABEL = (code) => {
  if (!code) return '未设置';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Arrow')) return ({ Up: '↑', Down: '↓', Left: '←', Right: '→' })[code.slice(5)] || code;
  if (code === 'Space') return '空格';
  if (code === 'ShiftLeft') return '左Shift';
  if (code === 'ShiftRight') return '右Shift';
  if (code === 'ControlLeft') return '左Ctrl';
  if (code === 'ControlRight') return '右Ctrl';
  if (code === 'AltLeft') return '左Alt';
  if (code === 'AltRight') return '右Alt';
  return code.replace(/^Mouse/, '鼠标').replace(/^Key/, '');
};
const KEY_ROWS = [
  ['up', '前进'], ['down', '后退'], ['left', '左移'], ['right', '右移'],
  ['jump', '跳跃'], ['sprint', '冲刺'], ['reload', '换弹'],
];

// 只保留地块附近的一小片布置（+ 必要时保留整块地面/跑道），其余不实例化 → 加载轻、跑得动
function keepPlaced(it, zone) {
  if (!it) return false;
  const name = String(it.name || '') + ' ' + String(it.url || '');
  if (/未命名|ground/i.test(name)) return true;
  if (/playground|运动场|跑道/i.test(name)) return !!zone.track;
  const dx = (Number(it.x) || 0) - zone.x;
  const dz = (Number(it.z) || 0) - zone.z;
  const d0 = Math.hypot(dx, dz);
  const half = Math.hypot(Number(it.fw) || 0, Number(it.fd) || 0) * 0.5;
  return d0 < zone.loadR + Math.min(half, 26);
}

const PHASE_DEFS = [
  { elev: 12, az: 70 }, { elev: 38, az: 120 }, { elev: 72, az: 180 }, { elev: 30, az: 255 },
];

const CSS_TEXT = `
  body.kui-lost > :not(#app):not(#lost-ui):not(.fpm-loading){display:none!important;}
  #lost-ui{position:fixed;inset:0;z-index:9650;display:none;font-family:var(--kui-font);color:var(--kui-paper);
    -webkit-user-select:none;user-select:none;pointer-events:none;}
  #lost-ui.lv-on{display:block;}
  #lost-ui .lv-layer{position:fixed;inset:0;display:none;align-items:center;justify-content:center;flex-direction:column;box-sizing:border-box;padding:14px;}
  #lost-ui .lv-layer.lv-show{display:flex;pointer-events:auto;}
  #lost-ui .lv-pop{pointer-events:auto;}
  #lost-ui .lv-menu{background:rgba(6,12,20,.9);}
  #lost-ui .lv-load{background:rgba(6,12,20,.95);}
  #lost-ui .lv-ready{background:linear-gradient(180deg,rgba(6,12,20,.18) 0%,rgba(6,12,20,.72) 100%);justify-content:flex-end;padding-bottom:max(6vh,20px);}
  #lost-ui .lv-levelup{background:rgba(6,12,20,.62);}
  #lost-ui .lv-pause{background:rgba(6,12,20,.62);}
  #lost-ui .lv-end{background:rgba(6,12,20,.55);}
  #lost-ui .lv-endlessask{background:rgba(6,12,20,.6);}
  #lost-ui .lv-menupanel{width:min(600px,94vw);max-height:92vh;overflow:auto;padding:16px 20px 14px;}
  /* 全屏四宫格主菜单：左上选择地图 / 右上难度 / 左下开始 / 右下其他设置 */
  #lost-ui .lv-layer.lv-show.lv-menuhome{background:rgba(6,12,20,.95);padding:10px;align-items:stretch;justify-content:stretch;}
  #lost-ui .lv-fullmenu{width:100%;height:100%;display:grid;grid-template-columns:45fr 55fr;grid-template-rows:54fr 46fr;gap:10px;box-sizing:border-box;}
  #lost-ui .lv-cell{padding:6px 12px;display:flex;flex-direction:column;min-height:0;min-width:0;overflow:auto;pointer-events:auto;}
  #lost-ui .lv-cell--map{grid-column:1;grid-row:1;}
  #lost-ui .lv-cell--diff{grid-column:2;grid-row:1;}
  #lost-ui .lv-cell--start{grid-column:1;grid-row:2;}
  #lost-ui .lv-cell--other{grid-column:2;grid-row:2;}
  #lost-ui .lv-celltitle{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:15px;font-weight:800;letter-spacing:3px;
    padding-bottom:8px;border-bottom:1px dashed rgba(11,21,34,.22);margin-bottom:10px;flex:none;color:var(--kui-ink);}
  #lost-ui .lv-menuhome .lv-ztabs{display:flex;flex-wrap:wrap;gap:6px;}
  #lost-ui .lv-menuhome .lv-ztabs .kui-tab{flex:1 1 auto;min-width:82px;white-space:nowrap;}
  #lost-ui .lv-menuhome .lv-help{border-top:none;margin-top:auto;padding-top:8px;}
  #lost-ui .lv-cell--start .kui-btn{width:100%;margin-bottom:8px;}
  #lost-ui .lv-cell--start .lv-row{gap:6px;}
  #lost-ui .lv-cell--start .lv-row .kui-btn{padding:0 10px;min-height:34px;font-size:12px;}
  @media (max-width:720px){
    #lost-ui .lv-fullmenu{grid-template-columns:1fr;grid-template-rows:auto auto auto auto;overflow:auto;}
    #lost-ui .lv-cell--map,#lost-ui .lv-cell--diff,#lost-ui .lv-cell--start,#lost-ui .lv-cell--other{grid-column:auto;grid-row:auto;min-height:120px;}
  }
  #lost-ui .lv-loadpanel{width:min(390px,90vw);padding:20px 22px;}
  #lost-ui .lv-readypanel{width:min(580px,94vw);padding:14px 18px;}
  #lost-ui .lv-pausepanel{width:min(340px,90vw);padding:16px 18px;}
  #lost-ui .lv-endpanel{width:min(460px,94vw);padding:16px 18px;}
  #lost-ui .lv-hrow{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;}
  #lost-ui .lv-menutitle{font-size:22px;letter-spacing:4px;}
  #lost-ui .lv-desc{font-size:12.5px;line-height:1.7;color:var(--kui-ink-soft);margin:8px 0 12px;}
  #lost-ui .lv-soft{font-size:12px;line-height:1.6;color:var(--kui-ink-soft);}
  #lost-ui .lv-ztabs{margin:0 0 10px;}
  #lost-ui .lv-zoneinfo{background:rgba(11,21,34,.06);border:1px solid rgba(11,21,34,.14);border-radius:var(--kui-r-md);padding:10px 12px;margin-bottom:12px;}
  #lost-ui .lv-zname{font-weight:800;font-size:14px;}
  #lost-ui .lv-zsub{font-size:11px;color:var(--kui-ink-soft);}
  #lost-ui .lv-zblurb{font-size:12px;line-height:1.65;color:var(--kui-ink-soft);margin:5px 0 6px;}
  #lost-ui .lv-zmeta{font-size:11px;color:var(--kui-ink-soft);font-family:var(--kui-font-num);letter-spacing:.3px;}
  #lost-ui .lv-zbest{font-size:11.5px;color:var(--kui-ink-soft);margin-top:4px;}
  #lost-ui .lv-zbest b{color:var(--kui-blue-deep);}
  #lost-ui .lv-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;}
  #lost-ui .lv-row .kui-btn{padding:0 18px;min-height:38px;font-size:13px;}
  #lost-ui .lv-help{font-size:11px;line-height:1.7;color:var(--kui-ink-soft);margin-top:10px;border-top:1px dashed rgba(11,21,34,.18);padding-top:8px;}
  #lost-ui .lv-help b{color:var(--kui-ink);}
  #lost-ui .lv-loadsub{margin:6px 0 12px;}
  #lost-ui .lv-loadstage{margin-top:8px;font-size:11px;}
  #lost-ui .lv-readyblurb{font-size:12.5px;line-height:1.65;color:var(--kui-ink-soft);margin:6px 0 2px;}

  /* 触屏视角拖动必须落在 canvas 上：#lost-ui 本身 pointer-events:none，只有按钮/面板重新打开接收，
     canvas 给 touch-action:none 防浏览器把拖动当成滚动/下拉刷新 */
  body.kui-lost #app, body.kui-lost #app canvas{touch-action:none;}
  /* ---- HUD ---- */
  #lost-ui .lv-hudwrap{position:fixed;inset:0;display:none;pointer-events:none;}
  #lost-ui .lv-vig{position:absolute;inset:0;background:radial-gradient(ellipse at center,transparent 56%,rgba(4,10,18,.52) 100%);}
  #lost-ui .lv-lowhp{position:absolute;inset:0;opacity:0;transition:opacity .35s;background:radial-gradient(ellipse at center,transparent 50%,rgba(217,83,79,.55) 100%);}
  #lost-ui .lv-lowhp.on{opacity:1;animation:lvLowPulse 1.1s ease-in-out infinite;}
  #lost-ui .lv-wavebanner{position:absolute;left:50%;top:18%;transform:translate(-50%,-8px);opacity:0;pointer-events:none;
    text-align:center;transition:opacity .28s,transform .28s;}
  #lost-ui .lv-wavebanner.on{opacity:1;transform:translate(-50%,0);}
  #lost-ui .lv-wavebanner b{display:block;font:900 30px/1.1 var(--kui-font-num);color:#eafcff;letter-spacing:.06em;
    text-shadow:0 0 18px rgba(64,196,255,.55),0 2px 6px rgba(0,0,0,.85);}
  #lost-ui .lv-wavebanner.boss b{color:#ffd0f4;text-shadow:0 0 22px rgba(228,92,255,.7),0 2px 6px rgba(0,0,0,.85);}
  #lost-ui .lv-wavebanner span{display:inline-block;margin-top:6px;padding:3px 12px;border:1px solid rgba(160,220,255,.45);
    border-radius:99px;font:700 12px/1.4 var(--kui-font-num);color:#bfefff;background:rgba(8,20,34,.55);}
  #lost-ui .lv-wavebanner.boss span{border-color:rgba(255,140,240,.55);color:#ffd0f4;background:rgba(40,6,40,.55);}
  #lost-ui .lv-lowhp.on.is-crit{animation-duration:.62s;}
  @keyframes lvLowPulse{0%,100%{opacity:.42}42%{opacity:1}}
  #lost-ui .lv-dmgv{position:absolute;inset:0;opacity:0;background:radial-gradient(ellipse at center,rgba(217,83,79,0) 38%,rgba(217,83,79,.62) 100%);}
  #lost-ui .lv-nums{position:absolute;inset:0;overflow:hidden;}
  #lost-ui .dnum{position:absolute;transform:translate(-50%,-50%);font:800 16px/1 var(--kui-font-num);color:#bfefff;
    text-shadow:0 2px 4px rgba(0,0,0,.8);animation:lvDnum .62s ease-out forwards;white-space:nowrap;}
  #lost-ui .dnum.crit{color:var(--kui-gold-hi-2);font-size:21px;}
  #lost-ui .dnum.big{color:#9ff6ff;font-size:19px;text-shadow:0 2px 5px rgba(0,0,0,.85),0 0 12px rgba(120,230,255,.55);}
  @keyframes lvDnum{from{opacity:1;transform:translate(-50%,-50%) scale(1.15);}to{opacity:0;transform:translate(-50%,-140%) scale(.85);}}
  /* 过载爆发全屏脉冲：中心透明，只有边缘发光，不挡视野 */
  #lost-ui .lv-overfx{position:absolute;inset:0;opacity:0;pointer-events:none;
    background:radial-gradient(ellipse at center,rgba(140,235,255,0) 36%,rgba(120,225,255,.22) 76%,rgba(255,214,120,.38) 100%);}
  /* 连杀计数：右侧中段，2 连杀起显示 */
  #lost-ui .lv-combo{position:absolute;right:calc(env(safe-area-inset-right,0px) + 22px);top:38%;transform:translateY(-50%);
    display:flex;flex-direction:column;align-items:center;opacity:0;transition:opacity .18s;pointer-events:none;}
  #lost-ui .lv-combo.on{opacity:1;}
  #lost-ui .lv-combonum{font:900 34px/1 var(--kui-font-num);color:var(--kui-gold-hi-2);
    text-shadow:0 2px 10px rgba(0,0,0,.85),0 0 18px rgba(255,200,90,.45);}
  #lost-ui .lv-combotxt{font-size:11px;letter-spacing:4px;color:var(--kui-paper);text-shadow:0 1px 4px rgba(0,0,0,.85);margin-top:2px;}
  #lost-ui .lv-combo.pop .lv-combonum{animation:lvComboPop .22s ease-out;}
  @keyframes lvComboPop{0%{transform:scale(1.55);}100%{transform:scale(1);}}
  /* 雾能过载槽：底部居中（触屏隐藏，改由「超载」按钮显示百分比） */
  #lost-ui .lv-over{position:absolute;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 16px);transform:translateX(-50%);
    width:min(230px,34vw);display:flex;flex-direction:column;gap:4px;pointer-events:none;}
  #lost-ui .lv-overhead{display:flex;align-items:center;justify-content:space-between;font-size:10.5px;font-weight:800;
    letter-spacing:2px;color:var(--kui-paper);text-shadow:0 1px 3px rgba(0,0,0,.85);}
  #lost-ui .lv-overkey{font:800 10px/1 var(--kui-font-num);color:var(--kui-gold-hi-2);letter-spacing:0;}
  #lost-ui .lv-overbar{height:7px;}
  #lost-ui .lv-over .kui-bar__fill{background:linear-gradient(90deg,#3a8fd0,#7df9ff);}
  #lost-ui .lv-over.is-ready .kui-bar__fill{background:linear-gradient(90deg,#ffcf4d,#fff3b0);}
  #lost-ui .lv-over.is-ready{animation:lvOverReady .7s ease-in-out infinite alternate;}
  #lost-ui .lv-over.is-ready .lv-overlabel{color:var(--kui-gold-hi-2);}
  @keyframes lvOverReady{from{filter:brightness(1);}to{filter:brightness(1.4);}}
  #lost-ui.lv-touch .lv-over{display:none;}
  #lost-ui .lv-wave{position:absolute;left:calc(env(safe-area-inset-left,0px) + 12px);top:calc(env(safe-area-inset-top,0px) + 12px);min-width:178px;padding:7px 12px;}
  #lost-ui .lv-wave .kui-hud__title{font-size:13px;}
  #lost-ui .lv-kills{color:var(--kui-gold-hi-2);}
  #lost-ui .lv-boss{position:absolute;left:50%;top:calc(env(safe-area-inset-top,0px) + 12px);transform:translateX(-50%);
    width:min(500px,62vw);padding:8px 12px;display:none;}
  #lost-ui .lv-bossrow{display:flex;align-items:center;gap:8px;margin-bottom:5px;font-size:13px;font-weight:800;}
  #lost-ui .lv-bossrow .lv-ename{font-size:11px;color:var(--kui-ink-mute);font-weight:600;}
  #lost-ui .lv-bossenrage{display:none;margin-left:auto;}
  #lost-ui .lv-boss.is-enraged .lv-bossenrage{display:inline-block;}
  #lost-ui .lv-vitals{position:absolute;left:calc(env(safe-area-inset-left,0px) + 12px);bottom:calc(env(safe-area-inset-bottom,0px) + 12px);
    width:min(248px,54vw);padding:8px 12px;display:flex;flex-direction:column;gap:5px;}
  #lost-ui .lv-vrow{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:800;}
  #lost-ui .lv-hpnum{font-size:12px;color:var(--kui-paper);}
  #lost-ui .lv-shieldtag{font-size:10px;line-height:1.4;padding:1px 6px;}
  #lost-ui .lv-xprow{display:flex;align-items:center;gap:8px;}
  #lost-ui .lv-xprow .kui-bar{flex:1 1 auto;}
  #lost-ui .lv-xpnote{font-size:10.5px;color:var(--kui-ink-mute);white-space:nowrap;}
  #lost-ui .lv-skillbar{position:absolute;right:calc(env(safe-area-inset-right,0px) + 16px);bottom:calc(env(safe-area-inset-bottom,0px) + 16px);
    display:flex;gap:5px;pointer-events:none;}
  #lost-ui .lv-skill{position:relative;pointer-events:auto;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;
    padding:6px 7px 4px;min-width:58px;min-height:52px;cursor:pointer;overflow:visible;}
  #lost-ui .lv-skill b{font-size:12.5px;line-height:1.15;white-space:nowrap;}
  #lost-ui .lv-snote{font:700 9.5px/1.15 var(--kui-font-num);opacity:.9;min-height:11px;white-space:nowrap;}
  #lost-ui .lv-skey{position:absolute;left:-4px;top:-7px;min-width:16px;height:16px;padding:0 3px;border-radius:6px;
    display:flex;align-items:center;justify-content:center;font:800 10px/1 var(--kui-font-num);color:var(--kui-ink);
    background:var(--kui-gold-hi-2);box-shadow:0 1px 3px rgba(0,0,0,.45);}
  #lost-ui .lv-skill.is-cool{filter:saturate(.5);}
  #lost-ui .lv-skill.is-fire{animation:lvSkillFire .34s ease-out;}
  @keyframes lvSkillFire{0%{box-shadow:0 0 0 0 rgba(255,220,130,.9);}100%{box-shadow:0 0 0 11px rgba(255,220,130,0);}}
  #lost-ui .lv-ammo{position:absolute;right:calc(env(safe-area-inset-right,0px) + 16px);bottom:calc(env(safe-area-inset-bottom,0px) + 82px);
    display:flex;align-items:baseline;gap:4px;padding:4px 11px;border-radius:var(--kui-r-md);background:rgba(11,21,34,.66);
    border:1px solid rgba(255,255,255,.13);font:700 11px/1.2 var(--kui-font-num);color:var(--kui-ink-mute);white-space:nowrap;}
  #lost-ui .lv-ammo b{font-size:16px;color:#9ff6ff;}
  #lost-ui .lv-ammo.is-low b{color:var(--kui-danger);}
  #lost-ui .lv-ammo.is-reload{color:var(--kui-gold-hi-2);}
  #lost-ui .lv-ammo.is-reload b{font-size:11px;color:var(--kui-gold-hi-2);}
  #lost-ui .lv-pausebtn{position:absolute;right:calc(env(safe-area-inset-right,0px) + 12px);top:calc(env(safe-area-inset-top,0px) + 12px);
    pointer-events:auto;padding:0 12px;min-height:30px;min-width:0;font-size:12px;}
  #lost-ui .lv-cross{position:absolute;left:50%;top:50%;width:26px;height:26px;margin:-13px 0 0 -13px;display:none;}
  #lost-ui .lv-cross::before{content:'';position:absolute;left:50%;top:50%;width:4px;height:4px;margin:-2px 0 0 -2px;border-radius:50%;
    background:var(--kui-paper);box-shadow:0 0 4px rgba(0,0,0,.85);}
  #lost-ui .lv-cross i{position:absolute;background:rgba(255,255,255,.82);box-shadow:0 0 3px rgba(0,0,0,.7);}
  #lost-ui .lv-cross i:nth-child(1){left:12px;top:0;width:2px;height:7px;}
  #lost-ui .lv-cross i:nth-child(2){left:12px;bottom:0;width:2px;height:7px;}
  #lost-ui .lv-cross i:nth-child(3){top:12px;left:0;width:7px;height:2px;}
  #lost-ui .lv-cross i:nth-child(4){top:12px;right:0;width:7px;height:2px;}
  #lost-ui .lv-cross.is-aim i{opacity:.35;}
  #lost-ui .lv-cross.is-aim::before{width:6px;height:6px;margin:-3px 0 0 -3px;background:#c9f6ff;box-shadow:0 0 8px rgba(150,235,255,.95);}
  /* 开镜视野遮罩：四周压暗 + 环形镜框，透明度跟随 aimK 由 JS 写入 */
  #lost-ui .lv-scope{position:absolute;inset:0;pointer-events:none;opacity:0;
    background:radial-gradient(circle at 50% 50%, rgba(4,9,15,0) 30%, rgba(4,9,15,0) 39%, rgba(4,9,15,.48) 68%, rgba(4,9,15,.9) 100%);}
  #lost-ui .lv-scope__ring{position:absolute;left:50%;top:50%;width:48vmin;height:48vmin;margin:-24vmin 0 0 -24vmin;border-radius:50%;
    border:1.5px solid rgba(185,238,255,.36);box-shadow:inset 0 0 0 1px rgba(0,0,0,.45), 0 0 22px rgba(120,220,255,.14);}
  #lost-ui .lv-scope__ring::before,#lost-ui .lv-scope__ring::after{content:'';position:absolute;background:rgba(190,240,255,.22);}
  #lost-ui .lv-scope__ring::before{left:9%;right:9%;top:50%;height:1px;}
  #lost-ui .lv-scope__ring::after{top:9%;bottom:9%;left:50%;width:1px;}
  #lost-ui .lv-scope__ring i{position:absolute;left:50%;top:50%;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;
    border:1px solid rgba(200,245,255,.55);}
  #lost-ui .lv-skill.is-orbit{filter:none;}
  #lost-ui .lv-hit{position:absolute;left:50%;top:50%;width:36px;height:36px;margin:-18px 0 0 -18px;opacity:0;transform:rotate(45deg);}
  #lost-ui .lv-hit.on{animation:lvHit .22s ease-out;}
  #lost-ui .lv-hit span{position:absolute;background:var(--kui-paper);box-shadow:0 0 4px rgba(0,0,0,.8);}
  #lost-ui .lv-hit span:nth-child(1){left:17px;top:0;width:2px;height:11px;}
  #lost-ui .lv-hit span:nth-child(2){left:17px;bottom:0;width:2px;height:11px;}
  #lost-ui .lv-hit span:nth-child(3){top:17px;left:0;width:11px;height:2px;}
  #lost-ui .lv-hit span:nth-child(4){top:17px;right:0;width:11px;height:2px;}
  #lost-ui .lv-hit.crit span{background:var(--kui-gold-hi-2);}
  @keyframes lvHit{0%{opacity:1;transform:rotate(45deg) scale(1.35);}100%{opacity:0;transform:rotate(45deg) scale(.85);}}
  #lost-ui .lv-hit.kill span{background:var(--kui-danger);box-shadow:0 0 6px rgba(255,90,90,.95);}
  #lost-ui .lv-hit.kill{animation:lvHitKill .26s ease-out;}
  @keyframes lvHitKill{0%{opacity:1;transform:rotate(45deg) scale(1.85);}100%{opacity:0;transform:rotate(45deg) scale(.95);}}
  #lost-ui .lv-lockhint{position:absolute;left:50%;bottom:22%;transform:translateX(-50%);display:none;
    padding:6px 14px;border-radius:var(--kui-r-md);background:rgba(11,21,34,.72);border:1px solid rgba(255,255,255,.14);
    font-size:12px;color:var(--kui-paper);white-space:nowrap;}

  /* ---- 升级三选一 ---- */
  #lost-ui .lv-lu-title{font-size:23px;font-weight:800;letter-spacing:2px;color:var(--kui-paper);
    text-shadow:0 2px 10px rgba(0,0,0,.8);margin-bottom:4px;text-align:center;}
  #lost-ui .lv-lu-sub{font-size:12px;color:#cfe3f7;text-shadow:0 1px 4px rgba(0,0,0,.8);margin-bottom:16px;text-align:center;}
  #lost-ui .lv-cards{display:flex;gap:12px;justify-content:center;align-items:stretch;flex-wrap:wrap;max-width:92vw;max-height:76vh;overflow:auto;padding:4px;}
  #lost-ui .lv-card{width:min(208px,28vw);min-width:156px;padding:12px 13px 11px;cursor:pointer;display:flex;flex-direction:column;gap:5px;
    transition:transform .1s ease,filter .12s ease;}
  #lost-ui .lv-card:hover{transform:translateY(-3px);filter:brightness(1.05);}
  #lost-ui .lv-card:active{transform:translateY(0);}
  #lost-ui .lv-cardhead{display:flex;align-items:center;justify-content:space-between;gap:6px;}
  #lost-ui .lv-rare{display:inline-block;padding:1px 8px;border-radius:var(--kui-r-sm);font-size:11px;font-weight:800;border:1px solid currentColor;}
  #lost-ui .lv-key{font:800 11px/1 var(--kui-font-num);color:var(--kui-ink-soft);border:1px solid rgba(11,21,34,.3);border-radius:5px;padding:2px 5px;}
  #lost-ui .lv-ico{width:42px;height:42px;border-radius:50%;display:flex;align-items:center;justify-content:center;
    font-size:19px;font-weight:800;border:2px solid currentColor;margin:3px 0;}
  #lost-ui .lv-cname{font-size:15px;font-weight:800;color:var(--kui-ink);}
  #lost-ui .lv-cdesc{font-size:12px;line-height:1.55;color:var(--kui-ink-soft);min-height:37px;}
  #lost-ui .lv-cstack{font-size:11px;color:var(--kui-ink-soft);opacity:.85;margin-top:auto;padding-top:4px;border-top:1px dashed rgba(11,21,34,.18);}
  @media (max-width:640px){
    #lost-ui .lv-cards{flex-direction:column;align-items:center;width:min(340px,92vw);}
    #lost-ui .lv-card{width:100%;min-width:0;flex-direction:row;flex-wrap:wrap;align-items:center;}
    #lost-ui .lv-cardhead{width:100%;}
    #lost-ui .lv-ico{margin:0 8px 0 0;}
    #lost-ui .lv-cname{flex:1 1 auto;}
    #lost-ui .lv-cdesc{width:100%;min-height:0;}
    #lost-ui .lv-cstack{width:100%;}
  }

  /* ---- 结算 ---- */
  #lost-ui .lv-endtitle{font-size:22px;letter-spacing:3px;color:var(--kui-blue-deep);}
  #lost-ui .lv-endsub{margin:5px 0 12px;}
  #lost-ui .lv-endgrid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:14px;}
  #lost-ui .lv-stat{background:rgba(11,21,34,.06);border:1px solid rgba(11,21,34,.14);border-radius:var(--kui-r-md);padding:8px 10px;}
  #lost-ui .lv-stat .k{font-size:10.5px;color:var(--kui-ink-soft);}
  #lost-ui .lv-stat .v{font:800 16px/1.3 var(--kui-font-num);color:var(--kui-ink);margin-top:2px;}
  @media (max-width:420px){ #lost-ui .lv-endgrid{grid-template-columns:repeat(2,1fr);} }

  /* ---- 触屏操控（只有 lv-touch 才出现）---- */
  /* ⚠ .lv-tbtn 自己带 display:flex 且选择器带 #lost-ui，特异性压过单类 .lv-touchonly → 必须 !important，否则桌面端触屏键会一直露出来 */
  #lost-ui .lv-touchonly{display:none!important;}
  #lost-ui.lv-touch .lv-touchonly{display:block!important;}
  #lost-ui.lv-touch .lv-tbtn.lv-touchonly{display:flex!important;}
  #lost-ui.lv-touch .lv-tbtn.lv-touchonly.is-locked{display:none!important;}
  #lost-ui.lv-touch .lv-tbtn.lv-touchonly.lv-edit-show{display:flex!important;opacity:.55;}
  #lost-ui.lv-touch .lv-skillbar{display:none;}
  #lost-ui.lv-touch .lv-ammo{right:auto;left:calc(env(safe-area-inset-left,0px) + 12px);bottom:auto;top:calc(env(safe-area-inset-top,0px) + 68px);}
  #lost-ui .lv-joy{position:absolute;left:calc(env(safe-area-inset-left,0px) + 22px);bottom:calc(env(safe-area-inset-bottom,0px) + 26px);
    width:112px;height:112px;border-radius:50%;background:rgba(11,21,34,.42);border:1px solid rgba(255,255,255,.22);
    pointer-events:auto;touch-action:none;}
  #lost-ui .lv-joyknob{position:absolute;left:50%;top:50%;width:46px;height:46px;margin:-23px 0 0 -23px;border-radius:50%;
    background:rgba(255,255,255,.35);border:1px solid rgba(255,255,255,.55);pointer-events:none;}
  #lost-ui .lv-tbtn{position:absolute;border-radius:50%;display:flex;align-items:center;justify-content:center;
    color:var(--kui-paper);font:800 15px/1 var(--kui-font);text-shadow:0 1px 3px rgba(0,0,0,.6);
    background:color-mix(in srgb,var(--kui-blue) 62%,rgba(11,21,34,.45));border:2px solid rgba(255,255,255,.5);
    box-shadow:0 4px 14px rgba(0,0,0,.35);pointer-events:auto;touch-action:none;user-select:none;-webkit-user-select:none;}
  #lost-ui .lv-tbtn:active{filter:brightness(1.15);}
  #lost-ui .lv-tfire{right:calc(env(safe-area-inset-right,0px) + 20px);bottom:calc(env(safe-area-inset-bottom,0px) + 30px);width:78px;height:78px;font-size:16px;}
  #lost-ui .lv-tjump{right:calc(env(safe-area-inset-right,0px) + 110px);bottom:calc(env(safe-area-inset-bottom,0px) + 24px);width:56px;height:56px;font-size:13px;}
  #lost-ui .lv-tnova{right:calc(env(safe-area-inset-right,0px) + 30px);bottom:calc(env(safe-area-inset-bottom,0px) + 118px);width:56px;height:56px;font-size:12px;}
  #lost-ui .lv-tnova.is-ready{background:color-mix(in srgb,var(--kui-gold) 62%,rgba(11,21,34,.4));border-color:#ffe6a6;
    box-shadow:0 0 18px rgba(255,214,110,.85);font-size:14px;}
  #lost-ui .lv-tdash{right:calc(env(safe-area-inset-right,0px) + 176px);bottom:calc(env(safe-area-inset-bottom,0px) + 88px);width:56px;height:56px;font-size:12px;}
  #lost-ui .lv-tdash.is-cool{filter:saturate(.4);color:var(--kui-ink-mute);}
  #lost-ui .lv-taim{right:calc(env(safe-area-inset-right,0px) + 104px);bottom:calc(env(safe-area-inset-bottom,0px) + 104px);width:56px;height:56px;font-size:13px;}
  #lost-ui .lv-tswitch{right:calc(env(safe-area-inset-right,0px) + 176px);bottom:calc(env(safe-area-inset-bottom,0px) + 22px);width:56px;height:56px;font-size:13px;}
  #lost-ui .lv-treload{right:calc(env(safe-area-inset-right,0px) + 30px);bottom:calc(env(safe-area-inset-bottom,0px) + 184px);width:56px;height:56px;font-size:13px;}
  #lost-ui .lv-tswitch.is-grenade{background:color-mix(in srgb,var(--kui-gold) 58%,rgba(11,21,34,.45));border-color:var(--kui-gold-hi-2);}
  #lost-ui .lv-taim.is-aim{background:color-mix(in srgb,var(--kui-gold) 58%,rgba(11,21,34,.45));border-color:var(--kui-gold-hi-2);}
  /* 布局编辑模式：控件半透明高亮 + 可拖提示 */
  #lost-ui .lv-hudwrap.lv-layouting .lv-joy,
  #lost-ui .lv-hudwrap.lv-layouting .lv-tbtn{outline:2px dashed rgba(255,214,110,.85);outline-offset:3px;filter:brightness(1.12);}
  #lost-ui .lv-hudwrap.lv-layouting .lv-tbtn::after{content:'拖动';position:absolute;left:50%;top:-20px;transform:translateX(-50%);
    font:700 10px/1 var(--kui-font);color:#ffd66e;text-shadow:0 1px 2px #000;white-space:nowrap;}
  #lost-ui .lv-hudwrap.lv-layouting .lv-joy::after{content:'拖动摇杆';position:absolute;left:50%;top:-20px;transform:translateX(-50%);
    font:700 10px/1 var(--kui-font);color:#ffd66e;text-shadow:0 1px 2px #000;white-space:nowrap;}
  /* 编辑模式顶部操作条：退出 / 缩放 */
  #lost-ui .lv-layoutbar{position:absolute;left:50%;top:calc(env(safe-area-inset-top,0px) + 10px);transform:translateX(-50%);
    display:none;align-items:center;gap:8px;padding:8px 12px;border-radius:12px;background:rgba(6,12,20,.82);
    border:1px solid rgba(255,214,110,.5);box-shadow:0 4px 18px rgba(0,0,0,.45);pointer-events:auto;z-index:9;flex-wrap:wrap;justify-content:center;max-width:94vw;}
  #lost-ui .lv-layoutbar.lv-show{display:flex;}
  #lost-ui .lv-layoutbar .kui-btn{min-height:34px;font-size:12.5px;padding:0 14px;}
  #lost-ui .lv-layoutbar .lv-lbsize{display:flex;align-items:center;gap:4px;font-size:11.5px;color:#ffe4a6;font-weight:700;}
  #lost-ui .lv-layoutbar .lv-lbsize button{min-width:30px;min-height:30px;font-size:11.5px;padding:0 8px;border-radius:8px;
    border:1px solid rgba(255,255,255,.28);background:rgba(11,21,34,.4);color:#ffe4a6;cursor:pointer;font-weight:800;}
  #lost-ui .lv-layoutbar .lv-lbsize button.on{background:var(--kui-gold-hi-2);color:#1b1408;border-color:var(--kui-gold-hi-2);}
  /* 尺寸倍率（浮点，0.7x~1.6x）：put() 把宽高直接写进控件 style，不依赖 class 档位 */
  #lost-ui .lv-layoutbar .lv-lbsize{gap:10px;}
  #lost-ui .lv-layoutbar .lv-lbsize .lv-lsrow{display:flex;align-items:center;gap:5px;}
  #lost-ui .lv-layoutbar .lv-lbsize input[type=range]{width:84px;min-width:84px;height:26px;accent-color:var(--kui-gold-hi-2);cursor:pointer;}
  #lost-ui .lv-layoutbar .lv-lbsize .lv-lsnum{font:800 11.5px/1 var(--kui-font-num);color:#ffe4a6;min-width:36px;text-align:right;}
  #lost-ui .lv-hudwrap.lv-layouting .lv-joybase,
  #lost-ui .lv-hudwrap.lv-layouting .lv-tbtn{outline:2px dashed rgba(255,214,110,.85);outline-offset:3px;cursor:grab;touch-action:none;}

  /* ---- 提示气泡 ---- */
  #lost-ui .lv-toast{position:fixed;left:50%;top:21%;transform:translate(-50%,-8px);padding:8px 18px;border-radius:var(--kui-r-md);
    background:color-mix(in srgb,var(--kui-blue-deep) 90%,transparent);color:var(--kui-paper);
    font:700 14px/1.3 var(--kui-font);box-shadow:var(--kui-shadow);opacity:0;transition:opacity .2s,transform .2s;
    pointer-events:none;white-space:nowrap;z-index:8;}
  #lost-ui .lv-toast.on{opacity:1;transform:translate(-50%,0);}

  @media (pointer:coarse) and (max-height:460px){
    #lost-ui .lv-vitals{bottom:calc(env(safe-area-inset-bottom,0px) + 8px);padding:5px 9px;width:min(210px,44vw);}
    #lost-ui .lv-joy{width:92px;height:92px;left:calc(env(safe-area-inset-left,0px) + 14px);bottom:calc(env(safe-area-inset-bottom,0px) + 12px);}
    #lost-ui .lv-tfire{width:64px;height:64px;right:calc(env(safe-area-inset-right,0px) + 14px);bottom:calc(env(safe-area-inset-bottom,0px) + 14px);}
    #lost-ui .lv-tjump{width:48px;height:48px;right:calc(env(safe-area-inset-right,0px) + 88px);bottom:calc(env(safe-area-inset-bottom,0px) + 12px);}
    #lost-ui .lv-tnova{width:48px;height:48px;right:calc(env(safe-area-inset-right,0px) + 20px);bottom:calc(env(safe-area-inset-bottom,0px) + 88px);}
    #lost-ui .lv-tdash{width:48px;height:48px;right:calc(env(safe-area-inset-right,0px) + 152px);bottom:calc(env(safe-area-inset-bottom,0px) + 70px);}
    #lost-ui .lv-taim{width:48px;height:48px;right:calc(env(safe-area-inset-right,0px) + 88px);bottom:calc(env(safe-area-inset-bottom,0px) + 76px);}
  }

  /* ---- 脱战回血提示 ---- */
  #lost-ui .lv-regentag{font-size:10px;line-height:1.4;padding:1px 6px;display:none;color:#8dffc4;border-color:rgba(141,255,196,.55);}
  #lost-ui .lv-regentag.on{display:inline-block;}

  /* ---- 后方来袭方向指示（屏幕边缘箭头，跟随相对方位角） ---- */
  #lost-ui .lv-rear{position:absolute;inset:0;pointer-events:none;overflow:hidden;}
  #lost-ui .lv-rear-i{position:absolute;left:50%;top:50%;width:0;height:0;margin:0;opacity:0;transition:opacity .12s;}
  #lost-ui .lv-rear-i.on{opacity:1;}
  #lost-ui .lv-rear-i i{position:absolute;left:-11px;top:-11px;width:22px;height:22px;display:flex;align-items:center;justify-content:center;}
  #lost-ui .lv-rear-i i::before{content:'';width:0;height:0;border-left:8px solid transparent;border-right:8px solid transparent;
    border-bottom:14px solid #ff5a6e;filter:drop-shadow(0 0 6px rgba(255,90,110,.85));}
  #lost-ui .lv-rear-i.is-boss i::before{border-bottom-color:#e45cff;filter:drop-shadow(0 0 8px rgba(228,92,255,.9));}
  #lost-ui .lv-rear-i.is-soft i::before{opacity:.55;transform:scale(.8);}

  /* ---- 设置面板（灵敏度 / 辅助瞄准 / 键位） ---- */
  #lost-ui .lv-set{background:rgba(6,12,20,.86);}
  #lost-ui .lv-setpanel{width:min(520px,94vw);max-height:92vh;overflow:auto;padding:16px 20px 14px;}
  #lost-ui .lv-setsec{margin:10px 0 4px;font-size:12px;font-weight:800;color:var(--kui-ink-soft);letter-spacing:1px;}
  #lost-ui .lv-setrow{display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px dashed rgba(11,21,34,.16);font-size:12.5px;}
  #lost-ui .lv-setrow .lv-setk{flex:0 0 92px;font-weight:700;}
  #lost-ui .lv-setrow .lv-setv{flex:1 1 auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
  #lost-ui .lv-setrow input[type=range]{flex:1 1 90px;min-width:80px;accent-color:var(--kui-blue);}
  #lost-ui .lv-setnum{font:700 11.5px/1 var(--kui-font-num);color:var(--kui-ink-soft);min-width:38px;text-align:right;}
  #lost-ui .lv-seg{display:flex;gap:4px;flex-wrap:wrap;}
  #lost-ui .lv-seg button{padding:3px 9px;min-height:26px;font-size:11.5px;border-radius:6px;border:1px solid rgba(11,21,34,.26);
    background:rgba(11,21,34,.05);color:var(--kui-ink-soft);cursor:pointer;font-weight:700;}
  #lost-ui .lv-seg button.on{background:var(--kui-blue);border-color:var(--kui-blue);color:#fff;}
  #lost-ui .lv-keygrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 12px;}
  #lost-ui .lv-keyrow{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;padding:3px 0;}
  #lost-ui .lv-keybtn{min-width:74px;padding:3px 10px;min-height:28px;font:700 11.5px/1 var(--kui-font-num);border-radius:6px;
    border:1px solid rgba(11,21,34,.28);background:rgba(11,21,34,.05);color:var(--kui-ink);cursor:pointer;}
  #lost-ui .lv-keybtn.is-wait{background:var(--kui-gold-hi-2);border-color:var(--kui-gold-hi-2);color:var(--kui-ink);animation:lvKeyWait .8s ease-in-out infinite alternate;}
  @keyframes lvKeyWait{from{filter:brightness(1);}to{filter:brightness(1.18);}}
  @media (max-width:520px){ #lost-ui .lv-keygrid{grid-template-columns:1fr;} }
  /* ---- 被动栏：持有被动的小方块（图标 + 层数） ---- */
  #lost-ui .lv-passbar{position:absolute;left:14px;top:96px;display:flex;flex-direction:column;gap:4px;pointer-events:none;z-index:6;}
  #lost-ui .lv-pass{display:flex;align-items:center;gap:5px;padding:2px 6px 2px 3px;border-radius:6px;
    background:rgba(8,18,30,.62);border:1px solid rgba(140,220,255,.26);color:#d8f2ff;font-size:11px;font-weight:800;line-height:1;}
  #lost-ui .lv-pass b{width:19px;height:19px;border-radius:4px;display:flex;align-items:center;justify-content:center;
    font-size:11px;background:rgba(90,190,255,.2);color:#bfeaff;}
  #lost-ui .lv-pass.r2 b{background:rgba(170,110,255,.26);color:#e2ccff;}
  #lost-ui .lv-pass.r3 b{background:rgba(255,200,90,.26);color:#ffe4a6;}
  #lost-ui .lv-pass i{font-style:normal;font-family:var(--kui-font-num);opacity:.92;}
  #lost-ui .lv-pass.is-full{border-color:rgba(255,214,110,.65);box-shadow:0 0 8px rgba(255,200,90,.25);}
  #lost-ui .lv-passmore{font-size:10.5px;color:var(--kui-ink-soft);padding-left:2px;}
  #lost-ui .lv-lu-foot{display:flex;justify-content:center;margin-top:10px;}
  #lost-ui .lv-refreshbtn{padding:0 16px;min-height:34px;font-size:12.5px;}
  #lost-ui .lv-refreshbtn:disabled{opacity:.45;cursor:default;}
  #lost-ui .lv-endrow{display:flex;gap:8px;justify-content:center;margin-top:12px;flex-wrap:wrap;}
  #lost-ui .lv-endnote{font-size:12px;color:var(--kui-ink-soft);text-align:center;margin-top:6px;line-height:1.6;}

  /* =====================================================================
     地平线风覆盖层（2027-01-01）：夜间校门图底 + 无边框卡片/按钮 + 左侧细亮条。
     主菜单 / 联机 / 暂停 / 设置 / 加载 / 准备 / 结算 全部走这一套；
     DOM 仍是 kui-panel / kui-btn / kui-tab，只靠 #lost-ui 前缀盖样式，显隐逻辑不动。
     ===================================================================== */
  #lost-ui .lv-menu,
  #lost-ui .lv-pause,
  #lost-ui .lv-set,
  #lost-ui .lv-load{
    background:
      linear-gradient(180deg, rgba(6,12,22,.78) 0%, rgba(6,12,22,.6) 45%, rgba(6,12,22,.9) 100%),
      radial-gradient(ellipse at 50% 28%, rgba(0,0,0,0) 25%, rgba(0,0,0,.6) 100%),
      url('/loading-bg.jpg') center 40% / cover no-repeat;
    background-color:#060c16;
    color:#eef4fb;
  }
  /* 四宫格主菜单：铺满。⚠ 只改 padding，别碰 background —— 上面的底图简写要原样生效 */
  #lost-ui .lv-layer.lv-show.lv-menuhome{padding:12px;}
  #lost-ui .lv-fullmenu{gap:12px;}
  #lost-ui .lv-menuhome .lv-cell{
    position:relative;border:0;border-radius:14px;padding:10px 14px;overflow:auto;
    background:linear-gradient(180deg, rgba(16,26,40,.6), rgba(10,17,28,.66));
    box-shadow:0 10px 30px rgba(0,0,0,.3), inset 0 1px 0 rgba(255,255,255,.06);
    color:#eef4fb;backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);
  }
  #lost-ui .lv-menuhome .lv-celltitle{
    color:#f4f8fd;letter-spacing:.12em;font-size:14px;border-bottom:1px solid rgba(255,255,255,.1);
  }
  #lost-ui .lv-menuhome .kui-tag{background:#8fc7ff;color:#0b1522;border:0;font-weight:800;}
  /* 页签（地图 / 难度）：无边框胶囊，选中亮色实底 */
  #lost-ui .lv-menuhome .kui-tabs{background:rgba(255,255,255,.06);border:0;border-radius:999px;padding:3px;}
  #lost-ui .lv-menuhome .kui-tab{
    border:0;border-radius:999px;background:transparent;color:#b9c9d9;
    font:700 12px/1.2 var(--kui-font);min-height:30px;padding:0 12px;
  }
  #lost-ui .lv-menuhome .kui-tab:hover{background:rgba(255,255,255,.1);color:#fff;}
  #lost-ui .lv-menuhome .kui-tab.is-active{background:#8fc7ff;color:#0b1522;}
  /* 说明块 */
  #lost-ui .lv-menuhome .lv-zoneinfo,
  #lost-ui .lv-zoneinfo{
    background:rgba(255,255,255,.05);border:0;border-radius:10px;color:#c5d3e0;
  }
  #lost-ui .lv-zname{color:#f4f8fd;}
  #lost-ui .lv-zsub,#lost-ui .lv-zmeta{color:#9fb3c6;}
  #lost-ui .lv-zblurb,#lost-ui .lv-help,#lost-ui .lv-soft{color:#b9c9d9;}
  #lost-ui .lv-help{border-top:1px solid rgba(255,255,255,.1);}
  #lost-ui .lv-help b{color:#f4f8fd;}
  #lost-ui .lv-zbest b{color:#8fc7ff;}
  /* 按钮：全部换成无边框胶囊 */
  #lost-ui .kui-btn,
  #lost-ui .lv-row .kui-btn,
  #lost-ui .lv-cell--start .kui-btn,
  #lost-ui .lv-cell--start .lv-row .kui-btn{
    border:0;border-image:none;outline:0;border-radius:999px;
    background:rgba(255,255,255,.1);color:#eef4fb;
    box-shadow:none;text-shadow:none;font:700 13px/1 var(--kui-font);letter-spacing:.02em;
    min-height:36px;padding:0 18px;
    transition:background .14s ease, transform .08s ease, box-shadow .14s ease;
  }
  #lost-ui .kui-btn:hover{background:rgba(255,255,255,.18);color:#fff;filter:none;}
  #lost-ui .kui-btn:active{transform:translateY(1px);filter:none;}
  #lost-ui .kui-btn--primary,
  #lost-ui .lv-cell--start .kui-btn--primary{background:#8fc7ff;color:#0b1522;box-shadow:0 8px 22px rgba(95,180,255,.35);}
  #lost-ui .kui-btn--primary:hover{background:#a9d4ff;}
  #lost-ui .kui-btn--red,#lost-ui .kui-btn--danger{background:rgba(217,83,79,.8);color:#fff;}
  #lost-ui .kui-btn--green{background:rgba(64,175,110,.85);color:#fff;}
  #lost-ui .kui-btn[disabled],#lost-ui .kui-btn.is-disabled{opacity:.45;filter:saturate(.4);}
  /* 弹层面板（联机 / 加载 / 准备 / 暂停 / 设置 / 结算 / 升级三选一） */
  #lost-ui .lv-pop.kui-panel,
  #lost-ui .lv-menupanel.kui-panel,
  #lost-ui .lv-loadpanel.kui-panel,
  #lost-ui .lv-readypanel.kui-panel,
  #lost-ui .lv-pausepanel.kui-panel,
  #lost-ui .lv-setpanel.kui-panel,
  #lost-ui .lv-endpanel.kui-panel,
  #lost-ui .lv-endlessaskpanel.kui-panel{
    position:relative;border:0;border-image:none;border-radius:14px;
    background:linear-gradient(180deg, rgba(20,30,44,.88), rgba(12,19,30,.88));
    box-shadow:0 16px 40px rgba(0,0,0,.5), inset 0 1px 0 rgba(255,255,255,.07);
    color:#eef4fb;padding:16px 20px;
  }
  #lost-ui .kui-title{color:#f4f8fd;letter-spacing:.08em;text-shadow:0 2px 10px rgba(0,0,0,.5);}
  #lost-ui .lv-desc,#lost-ui .lv-readyblurb{color:#b9c9d9;}
  #lost-ui .kui-tag{background:rgba(143,199,255,.18);color:#8fc7ff;border:0;font-weight:800;}
  #lost-ui .kui-tag--ok{background:rgba(120,220,160,.18);color:#8fe0b0;}
  /* 暂停：竖排大按钮 */
  #lost-ui .lv-pausepanel .kui-btn{width:100%;min-height:38px;}
  /* 设置面板里的分段按钮 / 键位按钮 */
  #lost-ui .lv-seg button{border:0;border-radius:999px;background:rgba(255,255,255,.08);color:#b9c9d9;}
  #lost-ui .lv-seg button.on{background:#8fc7ff;color:#0b1522;}
  #lost-ui .lv-keybtn{border:0;border-radius:8px;background:rgba(255,255,255,.08);color:#eef4fb;}
  #lost-ui .lv-keybtn.is-wait{background:#ffd36b;color:#1a1206;}
  #lost-ui .lv-setrow{border-bottom:1px solid rgba(255,255,255,.08);color:#dfe9f3;}
  #lost-ui .lv-setsec{color:#9fb3c6;}
  #lost-ui .lv-setnum{color:#8fc7ff;}
  #lost-ui .lv-setrow input[type=range]{accent-color:#8fc7ff;}
  /* 暂停按钮（HUD 右上角）也走无边框 */
  #lost-ui .lv-pausebtn{border:0;border-image:none;border-radius:999px;background:rgba(10,18,30,.6);color:#eef4fb;}
  /* 升级三选一卡：深底 + 稀有度色左侧亮条（--rc 由 JS 设在卡上） */
  #lost-ui .lv-card{
    position:relative;border:0;border-image:none;border-radius:14px;padding:12px 14px 11px;
    background:linear-gradient(180deg, rgba(24,34,50,.92), rgba(12,19,30,.92));
    box-shadow:0 12px 30px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.06);color:#eef4fb;
  }
  #lost-ui .lv-card:hover{filter:brightness(1.12);}
  #lost-ui .lv-cname{color:#f4f8fd;}
  #lost-ui .lv-cdesc{color:#b9c9d9;}
  #lost-ui .lv-cstack{color:#9fb3c6;border-top:1px solid rgba(255,255,255,.1);}
  #lost-ui .lv-key{color:#b9c9d9;border:1px solid rgba(255,255,255,.2);}
  /* 进度条 */
  #lost-ui .kui-bar{background:rgba(255,255,255,.1);border:0;border-radius:999px;overflow:hidden;}
  #lost-ui .kui-bar__fill{background:#8fc7ff;}
  @media (max-height:520px){
    #lost-ui .lv-menuhome .lv-celltitle{padding-bottom:5px;margin-bottom:6px;}
    #lost-ui .lv-menuhome .lv-cell{padding:8px 12px 8px 16px;}
    #lost-ui .kui-btn{min-height:32px;font-size:12px;}
    #lost-ui .lv-cell--start .kui-btn{margin-bottom:6px;}
  }
`;

export class LostMode {
  // opts: { renderer, coarse, onExit }
  constructor(opts = {}) {
    this.renderer = opts.renderer;
    this.canvas = this.renderer.domElement;
    this.isCoarse = !!opts.coarse;
    this.game = opts.game || null;
    this.onExit = typeof opts.onExit === 'function' ? opts.onExit : null;
    this.active = false;
    this.state = STATE.OFF;
    this.world = null;
    this.worldReady = false;
    this.loadToken = 0;
    this.zoneId = DEFAULT_ZONE.id;
    this.modeId = MODES[0].id;
    // 玩家设置（灵敏度 / 辅助瞄准 / 键位），localStorage 持久化
    this.cfg = this._loadCfg();
    this._rebind = null;
    this._setFrom = 'menu';
    this._lockTarget = null;
    this._obsOut = [0, 0, false, 0, 0];

    // 自适应分辨率（与预览页同源：在 render 之前改 pixelRatio，绝不在 render 之后改 → 不闪黑）
    this._lsDprCap = this.isCoarse ? 1.5 : 1.75;
    this._lsDynScale = this.isCoarse ? 0.6 : 0.85;
    this._lsAdapt = { scale: this._lsDynScale, lastChange: 0, lastDrop: 0 };
    this._lsFpsStart = 0;
    this._lsFpsFrames = 0;
    this._lastFps = 0;

    // ---- 运行状态 ----
    this.G = {
      time: 0, kills: 0, waveIdx: -1, waveTime: 0, waveSpawned: 0, waveAcc: 0, boss: null,
      dmgDealt: 0, dmgFlash: 0, shake: 0, recoil: 0, endTimer: 0, endShown: false,
      lastWallToast: -9, lastPickupSfx: -9, ambientAcc: 0, lookDx: 0, lookDy: 0, menuT: 0,
      endless: false, endlessWave: 0,        // 无尽模式：是否已进入 / 已通过的无尽波数
      dynHpK: 1.25, dynDmgK: 1.10,           // 开局温和，随表现平滑加压
      runStart: 0,
      combo: 0, comboT: -9, comboBest: 0,    // 连杀：2.6s 内连续击杀累加（纯反馈 + 少量过载充能）
      over: 0,                               // 雾能过载槽 0..OVERDRIVE.max
    };
    this.P = {
      pos: { x: DEFAULT_ZONE.spawnX, y: 1.3, z: DEFAULT_ZONE.spawnZ, vx: 0, vy: 0, vz: 0 },
      grounded: false, yaw: 0, pitch: 0, hp: 100, maxHp: 100,
      level: 1, xp: 0, xpNeed: xpNeedFor(1), stacks: {}, passives: {},
      speed: 6, baseSpeed: 6, damageMul: 1, baseDmgMul: 1, fireRate: 5,
      critChance: 0.08, baseCritChance: 0.08, critMult: 1.8,
      bullets: 1, pierce: 0, magnet: 4.2, xpMult: 1, healMul: 1, novaCd: 8, novaDmg: 34, novaRadius: 6.5,
      regen: 0, killHeal: 0, nextShot: 0, nextNova: 0, hurtIframe: 0, bob: 0,
      // 被动运行时状态
      refreshLeft: 0, revLeft: 0, counterT: 0, counterCd: 0, counterK: 0,
      rushInvulnT: 0, rushInvulnCd: 0, godT: 0, echoCd: 0, echoGuardT: 0,
      wallT: 0, wallCd: 0, wallNext: 0, castBuffT: 0, castBuffFrom: '',
      nightReadT: 0, shockNext: 0, stealthT: 0, stillT: 0, inFogEdge: false,
      pickupBuffT: 0, lampHealAcc: 0,
      ammo: PLAYER_DEF.magSize, magSize: PLAYER_DEF.magSize, reloading: false, reloadEnd: 0,
      weapon: 'chalk', ammoSave: {},
      // 主动层：过载增益计时 / 冲刺状态
      overT: 0, dashT: 0, dashCd: 0, dashVX: 0, dashVZ: 0,
      // 技能：默认一个都没有（skillLv 为空），升级三选一解锁；skillOrder=习得顺序（决定 HUD 槽位与 1..N 键位）
      skillLv: {}, skillOrder: [],
      skillNext: Object.fromEntries(SKILLS.map((k) => [k.id, 0])),
      skillCd: Object.fromEntries(SKILLS.map((k) => [k.id, 0])),
      shield: 0, shieldT: 0, shieldMax: 0, shieldTime: PLAYER_DEF.shieldTime,
      volleyCount: PLAYER_DEF.volleyCount, volleyDmg: PLAYER_DEF.volleyDmg,
      orbitCount: PLAYER_DEF.orbitCount, orbitDmg: PLAYER_DEF.orbitDmg,
      orbitRadius: PLAYER_DEF.orbitRadius, orbitSpeed: PLAYER_DEF.orbitSpeed,
      missileCount: PLAYER_DEF.missileCount, missileDmg: PLAYER_DEF.missileDmg, missileSplash: PLAYER_DEF.missileSplash,
      shieldAmt: PLAYER_DEF.shieldAmt, shieldHeal: PLAYER_DEF.shieldHeal,
      freezeRadius: PLAYER_DEF.freezeRadius, freezeTime: PLAYER_DEF.freezeTime, freezeDmg: PLAYER_DEF.freezeDmg,
      thunderCount: PLAYER_DEF.thunderCount, thunderDmg: PLAYER_DEF.thunderDmg,
      chainCount: PLAYER_DEF.chainCount, chainDmg: PLAYER_DEF.chainDmg, chainRange: PLAYER_DEF.chainRange,
      meteorCount: PLAYER_DEF.meteorCount, meteorDmg: PLAYER_DEF.meteorDmg, meteorRadius: PLAYER_DEF.meteorRadius,
      droneCount: PLAYER_DEF.droneCount, droneDmg: PLAYER_DEF.droneDmg, droneRate: PLAYER_DEF.droneRate, droneRange: PLAYER_DEF.droneRange,
      boomCount: PLAYER_DEF.boomCount, boomDmg: PLAYER_DEF.boomDmg, boomRange: PLAYER_DEF.boomRange,
      bhDmg: PLAYER_DEF.bhDmg, bhRadius: PLAYER_DEF.bhRadius, bhDur: PLAYER_DEF.bhDur,
      lastHurtT: -99,
    };

    // 实体容器与对象池
    this.enemies = [];
    this.dying = [];
    this.orbs = [];
    this.projectiles = [];
    this.grenades = [];
    this._weaponModels = null;
    this.pools = { wisp: [], paper: [], desk: [], boss: [], broom: [], eraser: [], bucket: [] };
    this.orbPool = [];
    this.projPool = [];
    this.bolts = [];        // 追踪粉笔 / 铃音飞弹（玩家技能弹道）
    this.boltPool = [];
    this._boltGeo = null; this._boltMat = null;
    this._missileGeo = null; this._missileMat = null;
    this._shieldMesh = null;
    this._bladeGeo = null; this._bladeMat = null;
    this._orbitGroup = null; this._orbitBlades = []; this._orbitPhase = 0;
    this._nextSkillScan = 0;
    this._hitstopT = 0;      // 顿帧剩余（真实秒）：短暂把模拟步长压到 6%
    this._slowT = 0;         // 过载慢放剩余（真实秒）
    this._hsNext = 0;        // 顿帧触发节流（G.time）
    this._fxList = []; this._fxA = null;     // 一次性 mesh 特效池
    this._orbGeo = null; this._orbMat = null; this._projGeo = null;
    this._projMats = new Map();
    // 新技能运行时容器
    this._delayed = [];       // 延迟生效的打击（天降陨石 / Boss 落雷雨 / 震地）
    this._booms = [];         // 回旋粉笔
    this._bhs = [];
    this._turrets = [];
    this._mines = [];
    this._mirrors = [];
    this._storms = [];           // 引力黑洞
    this._turrets = [];       // 自动炮台
    this._mines = [];         // 感应地雷
    this._mirrors = [];       // 镜像分身
    this._storms = [];        // 雷暴领域
    this._droneGroup = null; this._drones = [];
    this._holo = null;        // 边界全息墙
    this._rearPool = [];      // 后方来袭方向箭头（DOM 池）
    this._regenOn = false;
    this._cloud = null;       // 云端战绩（GET /api/lost/record）
    this._passSig = '';       // 被动栏渲染签名（变更才重建 DOM）
    // ---- 联机肉鸽（房主权威 + WebRTC 直连，服务器只搬信令）----
    this.coop = null;
    this.coopMode = '';       // '' | 'host' | 'guest'
    this._coopPeers = [];     // 大厅可见的在线玩家 id
    this._coopPeerInfo = {};  // id -> { id, nick, color, num }
    this._coopGuests = new Map(); // host 侧：cid -> 远端玩家状态与模型
    this._coopSnapT = 0;
    this._coopInputT = 0;
    this._coopSeq = 0;
    this._cidSeq = 1;
    this._coopEvtQueue = [];
    this._coopFxQueue = [];   // 主机：待广播的特效事件（每帧批量下发）
    this._coopCards = new Map(); // 主机：cid -> { on, open }，卡牌选择门控
    this._coopLowTick = 0;
    this._coopCardVeil = null;

    // 输入状态
    this.keys = new Set();
    this.mouseFire = false;
    this.touchFire = false;
    this.mouseAim = false;
    this.touchAim = false;
    this.aimK = 0;
    this.wantJump = false;
    this.joy = { id: null, x: 0, y: 0 };
    this.touchLookId = null;
    this.tlx = 0; this.tly = 0;
    this._lastFrame = 0;
    this._pauseAt = 0;
    this._toastTimer = 0;
    this._luChoices = [];
    this.hudCache = { time: '', kills: '', skill: '', low: null, hp: -1, maxHp: -1, ammo: '', reload: null, lowammo: null, over: -1, combo: -1 };

    // 临时向量（热路径零分配）
    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._v3 = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._tmpEnd = new THREE.Vector3();

    this._injectStyle();
    this._buildUI();
    this._wireUI();
    this._bindInput();
    this._applyQuality();
    window.addEventListener('resize', () => {
      if (this.isCoarse && this.cfg && this.cfg.layout) this._applyLayout();
      if (!this.active || !this.world) return;
      const w = window.innerWidth, hgt = window.innerHeight;
      this.world.camera.aspect = w / hgt;
      this.world.camera.updateProjectionMatrix();
      this.world.shadowDirty = true;
      this._applyPixelRatio();
    });
  }

  // ---------------------------------------------------------------------------
  // 设置（灵敏度 / 辅助瞄准 / 键位）
  // ---------------------------------------------------------------------------
  _loadCfg() {
    const base = { ...DEFAULT_LOST_CFG, keys: { ...DEFAULT_LOST_CFG.keys } };
    try {
      const raw = JSON.parse(localStorage.getItem('fp_lost_cfg_v1') || 'null');
      if (raw && typeof raw === 'object') {
        if (Number.isFinite(+raw.sens)) base.sens = clamp(+raw.sens, 0.2, 3);
        if (Number.isFinite(+raw.assist)) base.assist = clamp(Math.round(+raw.assist), 0, 3);
        base.lock = raw.lock !== false;
        if (LOST_QUALITY_BY_ID[raw.quality]) base.quality = raw.quality;
        if (raw.keys && typeof raw.keys === 'object') {
          for (const k of Object.keys(base.keys)) if (typeof raw.keys[k] === 'string' && raw.keys[k]) base.keys[k] = raw.keys[k];
        }
        // 触屏布局：逐项校验，脏数据直接丢弃该项
        if (raw.layout && typeof raw.layout === 'object') {
          const L = {};
          for (const [id] of TOUCH_SLOTS) {
            const v = raw.layout[id];
            if (!v || typeof v !== 'object') continue;
            const x = +v.x, y = +v.y, side = v.side === 'left' ? 'left' : 'right';
            const sz = +v.size;
            const size = Number.isFinite(sz) && sz > 0 ? clamp(sz, SIZE_MIN, SIZE_MAX) : 1;
            if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) continue;
            L[id] = { x, y, side, size };
          }
          if (Object.keys(L).length) base.layout = L;
        }
      }
    } catch (e) { /* 隐私模式 / 脏数据：用默认 */ }
    return base;
  }

  _saveCfg() {
    try { localStorage.setItem('fp_lost_cfg_v1', JSON.stringify(this.cfg)); } catch (e) { /* 忽略 */ }
  }

  // 设置面板内容的刷新（读数、选中态、按下等待中的键位）
  _renderSettings() {
    const ui = this.ui;
    if (!ui || !ui.setBody) return;
    const cfg = this.cfg;
    if (ui.setSens) { ui.setSens.value = String(cfg.sens); ui.setSensNum.textContent = (+cfg.sens).toFixed(2) + '×'; }
    if (ui.setQualityBtns) {
      ui.setQualityBtns.forEach((b, i) => b.classList.toggle('on', LOST_QUALITY[i].id === cfg.quality));
    }
    if (ui.setAssistBtns) {
      ui.setAssistBtns.forEach((b, i) => b.classList.toggle('on', i === cfg.assist));
    }
    if (ui.setLockBtn) {
      ui.setLockBtn.textContent = cfg.lock ? '开启' : '关闭';
      ui.setLockBtn.classList.toggle('on', !!cfg.lock);
    }
    if (ui.setKeyBtns) {
      for (const k of Object.keys(ui.setKeyBtns)) {
        const b = ui.setKeyBtns[k];
        const waiting = this._rebind === k;
        b.textContent = waiting ? '按任意键…' : KEY_LABEL(cfg.keys[k]);
        b.classList.toggle('is-wait', waiting);
      }
    }
    if (ui.setLayoutSliders) {
      const L = cfg.layout || {};
      for (const id of Object.keys(ui.setLayoutSliders)) {
        const sk = (L[id] && +L[id].size) || 1;
        const o = ui.setLayoutSliders[id];
        o.inp.value = String(sk);
        o.num.textContent = sk.toFixed(2) + '×';
      }
    }
    if (ui.btnLayoutEdit) {
      ui.btnLayoutEdit.textContent = this._layoutEdit ? '完成调整' : '调整按钮位置';
      ui.btnLayoutEdit.classList.toggle('on', !!this._layoutEdit);
    }
  }

  _openSettings(from) {
    this._setFrom = from || 'menu';
    this._rebind = null;
    this._renderSettings();
    this._showLayer('settings');
  }

  _closeSettings() {
    this._rebind = null;
    if (this._layoutEdit) this._setLayoutEdit(false);
    this._renderSettings();
    this._saveCfg();
    if (this._setFrom === 'pause' && this.state === STATE.PAUSED) this._showLayer('pause');
    else this._showLayer('menu');
  }

  // 触屏布局：把配置里的归一化坐标应用到各控件（存的是控件中心点，越界自动钳回屏内）
  _applyLayout() {
    const ui = this.ui;
    if (!ui || !this.isCoarse) return;
    const W = Math.max(1, window.innerWidth), H = Math.max(1, window.innerHeight);
    const L = (this.cfg && this.cfg.layout) || {};
    const put = (el, id, defW, defH) => {
      if (!el) return;
      const v = L[id];
      const sk = (v && Number.isFinite(+v.size) && +v.size > 0) ? clamp(+v.size, SIZE_MIN, SIZE_MAX) : 1;
      // 宽高直接写死：之前只设 CSS 变量、没写 width/height，控件实际尺寸一直没变
      el.style.width = Math.round(defW * sk) + 'px';
      el.style.height = Math.round(defH * sk) + 'px';
      if (id === 'joy' && ui.joyKnob) {
        const kn = Math.round(46 * sk);
        ui.joyKnob.style.width = kn + 'px'; ui.joyKnob.style.height = kn + 'px';
        ui.joyKnob.style.margin = (-kn / 2) + 'px 0 0 ' + (-kn / 2) + 'px';
      }
      if (id !== 'joy' && sk !== 1) el.style.fontSize = Math.round(15 * sk) + 'px';
      else if (id !== 'joy') el.style.fontSize = '';
      if (!v) { el.style.left = el.style.right = el.style.top = el.style.bottom = ''; return; }
      const w = defW * sk;
      const h = defH * sk;
      // x=0 贴左缘 / x=1 贴右缘；y=0 贴底 / y=1 贴顶
      const cx = v.side === 'left' ? v.x * (W - w) + w / 2 : W - (v.x * (W - w) + w / 2);
      const cy = H - (v.y * (H - h) + h / 2);
      el.style.left = Math.round(cx - w / 2) + 'px';
      el.style.top = Math.round(cy - h / 2) + 'px';
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      el.style.transform = 'none';
    };
    put(ui.joyBase, 'joy', 112, 112);
    put(ui.btnFire, 'fire', 78, 78);
    put(ui.btnJump, 'jump', 56, 56);
    put(ui.btnNova, 'nova', 56, 56);
    put(ui.btnDash, 'dash', 56, 56);
    put(ui.btnAim, 'aim', 56, 56);
    put(ui.btnSwitch, 'switch', 56, 56);
    put(ui.btnReload, 'reload', 56, 56);
  }

  // 布局编辑模式：开 = 控件可拖动（游戏暂停）；关 = 落盘并恢复原状态
  _setLayoutEdit(on) {
    if (!this.isCoarse) return;
    this._layoutEdit = !!on;
    const ui = this.ui;
    if (ui && ui.hud) ui.hud.classList.toggle('lv-layouting', this._layoutEdit);
    if (this._layoutEdit) {
      this._saveState = this.state;
      this._saveLayer = Object.keys(this.ui.layers || {}).find((k) => this.ui.layers[k].classList.contains('lv-show')) || '';
      this.state = STATE.PAUSED;
      this._hudShow(true);
      this._showLayer('');
      ui.cross.style.display = 'none';
      this._bindLayoutDrag();
      // 编辑期间临时显示隐藏控件（如未学会的雾爆键），退出时还原
      this._layoutHidden = [];
      if (ui.btnNova && ui.btnNova.classList.contains('is-locked')) {
        ui.btnNova.classList.remove('is-locked');
        ui.btnNova.classList.add('lv-edit-show');
        this._layoutHidden.push(ui.btnNova);
      }
      this._captureLayout();
      this._buildLayoutBar();
      ui.layoutBar.classList.add('lv-show');
    } else {
      if (ui.layoutBar) ui.layoutBar.classList.remove('lv-show');
      for (const el of this._layoutHidden || []) { el.classList.add('is-locked'); el.classList.remove('lv-edit-show'); }
      this._layoutHidden = [];
      if (this.cfg.layout && !Object.keys(this.cfg.layout).length) this.cfg.layout = null;
      this._saveCfg();
      this._applyLayout();
      const back = this._saveState;
      this._saveState = 0;
      if (back === STATE.PLAYING) {
        // 回到对局：清层 → 恢复状态 → 重置帧时钟 → 重新锁鼠标（与 _resume 一致）
        this._blurAll();
        this._showLayer('');
        this.state = STATE.PLAYING;
        this._lastFrame = Math.max(this._lastFrame, performance.now());
        initAudio();
        musicIntensity(0.5);
        this._hudShow(true);
        if (!this.isCoarse) this._lockPointer();
      } else if (back === STATE.PAUSED) {
        this.state = STATE.PAUSED;
        this._hudShow(true);
        this._showLayer('pause');
      } else {
        // 从菜单 / 准备页进入的编辑：回到原状态（不弹暂停面板，避免"黑屏"）
        if (back) this.state = back;
        this._hudShow(false);
        this._showLayer(back === STATE.READY ? 'ready' : (back === STATE.MENU ? 'menu' : ''));
      }
    }
    this._renderSettings();
  }

  // 编辑模式顶部操作条：完成 / 布局重置 / 各控件大小三档循环
  _buildLayoutBar() {
    const ui = this.ui;
    if (!ui || !ui.layoutBar) return;
    const bar = ui.layoutBar;
    bar.innerHTML = '';
    const L = (this.cfg.layout = this.cfg.layout || {});
    const mkBtn = (label, cls, fn) => {
      const b = h('button', 'kui-btn ' + cls, '', label);
      b.type = 'button';
      b.addEventListener('click', (e) => { e.preventDefault(); fn(); });
      return b;
    };
    bar.appendChild(mkBtn('完成调整', 'kui-btn--primary', () => this._setLayoutEdit(false)));
    const sizeWrap = h('div', 'lv-lbsize');
    sizeWrap.appendChild(h('span', '', '', '大小'));
    const names = Object.fromEntries(TOUCH_SLOTS);
    for (const id of Object.keys(names)) {
      const row = h('div', 'lv-lsrow');
      row.appendChild(h('span', '', '', names[id]));
      const inp = h('input', '');
      inp.type = 'range'; inp.min = String(SIZE_MIN); inp.max = String(SIZE_MAX); inp.step = String(SIZE_STEP);
      inp.className = 'lv-ls-' + id;
      const num = h('span', 'lv-lsnum', '', '1.00×');
      const paint = () => {
        const sk = (L[id] && +L[id].size) || 1;
        inp.value = String(sk);
        num.textContent = sk.toFixed(2) + '×';
      };
      inp.addEventListener('input', (e) => {
        e.preventDefault();
        if (!L[id]) this._captureLayout();
        if (!L[id]) return;
        L[id].size = clamp(parseFloat(inp.value) || 1, SIZE_MIN, SIZE_MAX);
        this._applyLayout();
        paint();
      });
      inp.addEventListener('change', () => this._saveCfg());
      // 触屏拖滑块时别让控件拖拽 / 页面滚动抢走事件
      inp.addEventListener('pointerdown', (e) => e.stopPropagation());
      paint();
      row.appendChild(inp); row.appendChild(num);
      sizeWrap.appendChild(row);
    }
    bar.appendChild(sizeWrap);
  }

  // 把当前各控件位置读出来写进 cfg.layout
  _captureLayout() {
    const ui = this.ui;
    if (!ui || !this.isCoarse) return;
    const W = Math.max(1, window.innerWidth), H = Math.max(1, window.innerHeight);
    const L = (this.cfg.layout = this.cfg.layout || {});
    const grab = (el, id, side) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const prev = L[id] || {};
      L[id] = {
        x: +((side === 'left' ? cx - r.width / 2 : W - cx - r.width / 2) / Math.max(1, W - r.width)).toFixed(4),
        y: +((H - cy - r.height / 2) / Math.max(1, H - r.height)).toFixed(4),
        side,
        size: prev.size || 1,
      };
    };
    grab(ui.joyBase, 'joy', 'left');
    grab(ui.btnFire, 'fire', 'right');
    grab(ui.btnJump, 'jump', 'right');
    grab(ui.btnNova, 'nova', 'right');
    grab(ui.btnDash, 'dash', 'right');
    grab(ui.btnAim, 'aim', 'right');
    grab(ui.btnSwitch, 'switch', 'right');
    grab(ui.btnReload, 'reload', 'right');
  }

  // 布局编辑：给每个控件绑定拖拽（只在 _layoutEdit 为 true 时生效）
  // move/up 挂在 window 上：手指滑出控件也能继续拖（挂控件自身在 iOS/部分安卓上 pointermove 不触发）
  _bindLayoutDrag() {
    const ui = this.ui;
    if (!ui || ui._layoutDragBound) return;
    ui._layoutDragBound = true;
    const SLOTS = [
      [ui.joyBase, 'joy', 'left'],
      [ui.btnFire, 'fire', 'right'],
      [ui.btnJump, 'jump', 'right'],
      [ui.btnNova, 'nova', 'right'],
      [ui.btnDash, 'dash', 'right'],
      [ui.btnAim, 'aim', 'right'],
      [ui.btnSwitch, 'switch', 'right'],
      [ui.btnReload, 'reload', 'right'],
    ];
    for (const [el, id, side] of SLOTS) {
      if (!el) continue;
      el.addEventListener('pointerdown', (e) => {
        if (!this._layoutEdit) return;
        e.preventDefault(); e.stopPropagation();
        const r = el.getBoundingClientRect();
        this._drag = { el, id, side, px: e.clientX, py: e.clientY, ox: r.left, oy: r.top, w: r.width, h: r.height, pid: e.pointerId, moved: false };
        try { el.setPointerCapture(e.pointerId); } catch (err) { /* 部分内核不支持 */ }
      }, true);
    }
    const move = (e) => {
      const d = this._drag;
      if (!d || e.pointerId !== d.pid) return;
      e.preventDefault();
      const el = d.el;
      const nx = d.ox + (e.clientX - d.px), ny = d.oy + (e.clientY - d.py);
      const W = window.innerWidth, H = window.innerHeight;
      const cl = Math.max(0, Math.min(W - d.w, nx));
      const ct = Math.max(0, Math.min(H - d.h, ny));
      el.style.left = Math.round(cl) + 'px';
      el.style.top = Math.round(ct) + 'px';
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      let L = this.cfg.layout;
      if (!L) L = this.cfg.layout = {};
      const prev = L[d.id] || {};
      L[d.id] = {
        x: +((d.side === 'left' ? cl : W - cl - d.w) / Math.max(1, W - d.w)).toFixed(4),
        y: +((H - ct - d.h) / Math.max(1, H - d.h)).toFixed(4),
        side: d.side,
        size: prev.size || 1,
      };
      d.moved = true;
    };
    const end = (e) => {
      const d = this._drag;
      if (!d || e.pointerId !== d.pid) return;
      this._drag = null;
      // 松手即落盘（之前只在"完成调整"时保存，中途杀进程会丢）
      if (d.moved) this._saveCfg();
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', end, true);
  }

  _openLayoutEdit() {
    if (!this.isCoarse) return;
    this._showLayer('');
    this._setLayoutEdit(true);
  }

  _setKey(action, code) {
    const keys = this.cfg.keys;
    // 同一个键已绑定给别的动作 → 两边互换，避免冲突
    for (const k of Object.keys(keys)) {
      if (k !== action && keys[k] === code) keys[k] = keys[action];
    }
    keys[action] = code;
    this._saveCfg();
  }

  // ---------------------------------------------------------------------------
  // 生命周期
  // ---------------------------------------------------------------------------
  enter() {
    if (this.active) return;
    this.active = true;
    this.state = STATE.MENU;
    this.root.classList.add('lv-on');
    document.body.classList.add('kui-lost');
    this._showLayer('menu');
    this._hudShow(false);
    this._refreshMenu();
    this._coopSetup();
  }

  // 彻底退出：清世界 + 还原 UI/指针锁 + 通知主站还原渲染器状态
  leave() {
    if (!this.active) return;
    this.active = false;
    this.loadToken++;
    this.state = STATE.OFF;
    this._coopExit();
    this._layoutEdit = false;
    this._drag = null;
    musicStop();
    if (document.pointerLockElement === this.canvas && document.exitPointerLock) document.exitPointerLock();
    this._clearInput();
    this._teardownWorld();
    if (this._toastTimer) { clearTimeout(this._toastTimer); this._toastTimer = 0; }
    if (this.ui.toast) this.ui.toast.classList.remove('on');
    this._showLayer('');
    this._hudShow(false);
    this.root.classList.remove('lv-on');
    document.body.classList.remove('kui-lost');
    if (this.onExit) this.onExit();
  }

  _clearInput() {
    this.keys.clear();
    this.mouseFire = false;
    this.touchFire = false;
    this.wantJump = false;
    this.joy.id = null; this.joy.x = 0; this.joy.y = 0;
    this.touchLookId = null;
    if (this.ui && this.ui.joyKnob) this.ui.joyKnob.style.transform = 'translate(0px, 0px)';
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }

  // ---------------------------------------------------------------------------
  // UI 构建
  // ---------------------------------------------------------------------------
  _injectStyle() {
    if (document.getElementById('lost-style')) return;
    const st = document.createElement('style');
    st.id = 'lost-style';
    st.textContent = CSS_TEXT;
    (document.head || document.documentElement).appendChild(st);
  }

  _buildUI() {
    const root = document.createElement('div');
    root.id = 'lost-ui';
    if (this.isCoarse) root.classList.add('lv-touch');
    document.body.appendChild(root);
    this.root = root;
    const ui = this.ui = {};
    const layers = ui.layers = {};

    ui.toast = h('div', 'lv-toast');
    root.appendChild(ui.toast);

    // ================= 全屏四宫格主菜单 =================
    const menu = h('div', 'lv-layer lv-menu lv-menuhome'); layers.menu = menu;
    const grid = h('div', 'lv-fullmenu');

    // 左上：选择地图
    const cellMap = h('div', 'kui-panel lv-cell lv-cell--map');
    const mapHead = h('div', 'lv-celltitle');
    mapHead.appendChild(h('span', '', '', '选择地图'));
    ui.menuTag = h('span', 'kui-tag', '', '第一人称肉鸽 · 单机模式');
    mapHead.appendChild(ui.menuTag);
    cellMap.appendChild(mapHead);
    const tabs = h('div', 'kui-tabs lv-ztabs'); ui.zoneTabs = tabs;
    ZONES.forEach((z) => {
      const b = h('button', 'kui-tab', '', z.name);
      b.type = 'button';
      b.dataset.zone = z.id;
      b.addEventListener('click', () => { this.zoneId = z.id; this._refreshMenu(); this._coopSendPick(); });
      tabs.appendChild(b);
    });
    cellMap.appendChild(tabs);
    const zi = h('div', 'lv-zoneinfo');
    const ziHead = h('div', 'lv-hrow');
    ui.zoneName = h('span', 'lv-zname');
    ui.zoneSub = h('span', 'lv-zsub');
    ziHead.appendChild(ui.zoneName); ziHead.appendChild(ui.zoneSub);
    zi.appendChild(ziHead);
    ui.zoneBlurb = h('div', 'lv-zblurb');
    ui.zoneMeta = h('div', 'lv-zmeta');
    ui.zoneBest = h('div', 'lv-zbest');
    zi.appendChild(ui.zoneBlurb); zi.appendChild(ui.zoneMeta); zi.appendChild(ui.zoneBest);
    cellMap.appendChild(zi);
    grid.appendChild(cellMap);

    // 右上：难度
    const cellDiff = h('div', 'kui-panel lv-cell lv-cell--diff');
    const diffHead = h('div', 'lv-celltitle');
    diffHead.appendChild(h('span', '', '', '难度'));
    cellDiff.appendChild(diffHead);
    const mtabs = h('div', 'kui-tabs lv-ztabs'); ui.modeTabs = mtabs;
    MODES.forEach((m) => {
      const b = h('button', 'kui-tab', '', m.name);
      b.type = 'button';
      b.dataset.mode = m.id;
      b.addEventListener('click', () => { this.modeId = m.id; this._refreshMenu(); this._coopSendPick(); });
      mtabs.appendChild(b);
    });
    cellDiff.appendChild(mtabs);
    ui.diffInfo = h('div', 'lv-zoneinfo');
    cellDiff.appendChild(ui.diffInfo);
    grid.appendChild(cellDiff);

    // 左下：开始
    const cellStart = h('div', 'kui-panel lv-cell lv-cell--start');
    const startHead = h('div', 'lv-celltitle');
    startHead.appendChild(h('span', '', '', '开始'));
    cellStart.appendChild(startHead);
    ui.btnEnter = h('button', 'kui-btn kui-btn--primary', '', '进入迷雾');
    ui.btnEnter.type = 'button';
    cellStart.appendChild(ui.btnEnter);
    // 本地存档（自动 + 两个手动槽）
    ui.saveRow = h('div', 'lv-row', 'margin-top:8px;');
    ui.btnLoadAuto = h('button', 'kui-btn kui-btn--primary', '', '继续自动存档');
    ui.btnLoad1 = h('button', 'kui-btn kui-btn--grey', '', '读取存档 1');
    ui.btnLoad2 = h('button', 'kui-btn kui-btn--grey', '', '读取存档 2');
    for (const b of [ui.btnLoadAuto, ui.btnLoad1, ui.btnLoad2]) { b.type = 'button'; ui.saveRow.appendChild(b); }
    cellStart.appendChild(ui.saveRow);
    ui.btnMenuExit = h('button', 'kui-btn kui-btn--grey', '', '退出');
    ui.btnMenuExit.type = 'button';
    cellStart.appendChild(ui.btnMenuExit);
    grid.appendChild(cellStart);

    // 右下：其他设置
    const cellOther = h('div', 'kui-panel lv-cell lv-cell--other');
    const otherHead = h('div', 'lv-celltitle');
    otherHead.appendChild(h('span', '', '', '其他设置'));
    cellOther.appendChild(otherHead);
    const oRow = h('div', 'lv-row');
    ui.btnSettings = h('button', 'kui-btn kui-btn--grey', '', '设置（画质 / 灵敏度 / 键位）');
    ui.btnSettings.type = 'button';
    ui.btnCoop = h('button', 'kui-btn kui-btn--primary', '', '联机肉鸽');
    ui.btnCoop.type = 'button';
    oRow.appendChild(ui.btnSettings); oRow.appendChild(ui.btnCoop);
    cellOther.appendChild(oRow);
    cellOther.appendChild(h('div', 'lv-help', '',
      '操作：WASD 移动 · Shift 疾跑 · 空格 跳跃 · 左键 开火 · F 切换粉笔枪 / 雾榴弹发射器 · 右键按住 开镜 · 1-5 手动放技能 · M 静音 · Esc 暂停。技能默认没有：升级三选一里解锁与强化。手机端自动出现摇杆、开火与开镜键。'));
    grid.appendChild(cellOther);

    menu.appendChild(grid);
    root.appendChild(menu);

    // ================= 联机肉鸽房间面板 =================
    const coop = h('div', 'lv-layer lv-menu'); layers.coop = coop;
    const cp = h('div', 'kui-panel lv-menupanel lv-pop');
    const cHead = h('div', 'lv-hrow');
    cHead.appendChild(h('div', 'kui-title lv-menutitle', '', '联机肉鸽'));
    cHead.appendChild(h('span', 'kui-tag kui-tag--ok', '', 'P2P 直连 · 服务器零负载'));
    cp.appendChild(cHead);
    cp.appendChild(h('div', 'lv-desc', '',
      '房主权威跑波次、怪物与伤害，其余玩家通过 WebRTC DataChannel 直连；服务器只转发一次建房 / 邀请 / SDP 信令，不对局期间传输任何游戏数据。最多 4 人：每人独立升级与卡牌，共享波次与怪群，队友可互相支援火力。'));
    ui.coopStatus = h('div', 'lv-zmeta', '', '正在检查在线玩家…');
    cp.appendChild(ui.coopStatus);
    ui.coopGuide = h('div', 'lv-desc', '', '');
    cp.appendChild(ui.coopGuide);
    ui.coopRoom = h('div', 'lv-zoneinfo');
    cp.appendChild(ui.coopRoom);
    cp.appendChild(h('div', 'lv-zmeta', 'margin-top:10px;', '在线玩家（点邀请加入你的房间）'));
    ui.coopInvites = h('div', 'lv-row');
    cp.appendChild(ui.coopInvites);
    ui.coopList = h('div', 'lv-help', 'max-height:170px;overflow:auto;display:flex;flex-direction:column;gap:6px;');
    cp.appendChild(ui.coopList);
    const cRow = h('div', 'lv-row', 'margin-top:12px;');
    ui.btnCoopCreate = h('button', 'kui-btn kui-btn--primary', '', '创建房间');
    ui.btnCoopStart = h('button', 'kui-btn kui-btn--primary', '', '选择场景');
    ui.btnCoopLeave = h('button', 'kui-btn kui-btn--grey', '', '离开房间');
    ui.btnCoopBack = h('button', 'kui-btn kui-btn--grey', '', '返回');
    for (const b of [ui.btnCoopCreate, ui.btnCoopStart, ui.btnCoopLeave, ui.btnCoopBack]) { b.type = 'button'; cRow.appendChild(b); }
    cp.appendChild(cRow);
    coop.appendChild(cp);
    root.appendChild(coop);

    // ================= 加载 =================
    const loading = h('div', 'lv-layer lv-load'); layers.loading = loading;
    const lp = h('div', 'kui-panel lv-loadpanel');
    lp.appendChild(h('div', 'kui-title', 'font-size:18px;letter-spacing:3px;', '落失校园'));
    ui.loadSub = h('div', 'lv-soft lv-loadsub');
    lp.appendChild(ui.loadSub);
    const lbar = h('div', 'kui-bar');
    ui.loadFill = h('div', 'kui-bar__fill', 'width:4%;');
    lbar.appendChild(ui.loadFill);
    lp.appendChild(lbar);
    ui.loadStage = h('div', 'lv-soft lv-loadstage', '', '正在铺开迷雾…');
    lp.appendChild(ui.loadStage);
    loading.appendChild(lp);
    root.appendChild(loading);

    // ================= 准备就绪 =================
    const ready = h('div', 'lv-layer lv-ready'); layers.ready = ready;
    const rp = h('div', 'kui-panel lv-readypanel lv-pop');
    const rHead = h('div', 'lv-hrow');
    ui.readyTitle = h('div', 'kui-title', 'font-size:18px;letter-spacing:2px;');
    ui.readyTag = h('span', 'kui-tag kui-tag--ok', '', '准备就绪');
    rHead.appendChild(ui.readyTitle); rHead.appendChild(ui.readyTag);
    rp.appendChild(rHead);
    ui.readyBlurb = h('div', 'lv-readyblurb');
    rp.appendChild(ui.readyBlurb);
    rp.appendChild(h('div', 'lv-help', '',
      '左键 开火 · F 切换粉笔枪 / 雾榴弹 · 右键按住 开镜 · 1-5 手动技能（需升级解锁）· WASD + Shift 走位 · 空格 跳跃 · 1/2/3 选强化卡 · Esc 暂停 · M 静音'));
    const rRow = h('div', 'lv-row', 'margin-top:10px;');
    ui.btnStart = h('button', 'kui-btn kui-btn--primary', '', '开始净化');
    ui.btnStart.type = 'button';
    ui.btnChange = h('button', 'kui-btn kui-btn--grey', '', '换一块地');
    ui.btnChange.type = 'button';
    ui.btnReadyExit = h('button', 'kui-btn kui-btn--grey', '', '退出校园');
    ui.btnReadyExit.type = 'button';
    rRow.appendChild(ui.btnStart); rRow.appendChild(ui.btnChange); rRow.appendChild(ui.btnReadyExit);
    rp.appendChild(rRow);
    ready.appendChild(rp);
    root.appendChild(ready);

    // ================= HUD =================
    const hud = h('div', 'lv-hudwrap'); ui.hud = hud;
    hud.appendChild(h('div', 'lv-vig'));
    ui.lowhp = h('div', 'lv-lowhp'); hud.appendChild(ui.lowhp);
    ui.dmgv = h('div', 'lv-dmgv'); hud.appendChild(ui.dmgv);
    ui.overfx = h('div', 'lv-overfx'); hud.appendChild(ui.overfx);
    ui.nums = h('div', 'lv-nums'); hud.appendChild(ui.nums);
    ui.rear = h('div', 'lv-rear'); hud.appendChild(ui.rear);

    const wave = h('div', 'kui-hud lv-wave');
    const waveTop = h('div', 'kui-hud__title');
    ui.waveLabel = h('span', '', '', '第 1 / 6 波');
    ui.timeLabel = h('span', 'kui-num', '', '00:00');
    waveTop.appendChild(ui.waveLabel); waveTop.appendChild(ui.timeLabel);
    wave.appendChild(waveTop);
    const waveCap = h('div', 'kui-hud__caption', '', '击杀 ');
    ui.killsLabel = h('b', 'kui-num lv-kills', '', '0');
    waveCap.appendChild(ui.killsLabel);
    waveCap.appendChild(document.createTextNode(' · 伤害 '));
    ui.dmgLabel = h('b', 'kui-num', '', '0');
    waveCap.appendChild(ui.dmgLabel);
    wave.appendChild(waveCap);
    hud.appendChild(wave);

    const boss = h('div', 'kui-hud lv-boss'); ui.bossWrap = boss;
    const bossRow = h('div', 'lv-bossrow');
    ui.bossRowName = h('span', '', '', '巨大广播器');
    ui.bossRowSub = h('span', 'lv-ename', '', '打金色核心 / 站共鸣圈 · 普通伤害刮痧');
    bossRow.appendChild(ui.bossRowName);
    bossRow.appendChild(ui.bossRowSub);
    bossRow.appendChild(h('span', 'kui-tag kui-tag--danger lv-bossenrage', '', '暴走'));
    boss.appendChild(bossRow);
    const bbar = h('div', 'kui-bar kui-bar--danger');
    ui.bossFill = h('div', 'kui-bar__fill', 'width:100%;');
    bbar.appendChild(ui.bossFill);
    boss.appendChild(bbar);
    hud.appendChild(boss);

    const vitals = h('div', 'kui-hud lv-vitals');
    const vrow = h('div', 'lv-vrow');
    ui.lvNum = h('span', 'kui-num', 'font-size:13px;', 'Lv.1');
    ui.hpNum = h('span', 'kui-num lv-hpnum', '', '100 / 100');
    ui.shieldTag = h('span', 'kui-tag kui-tag--ok lv-shieldtag', 'display:none;', '护盾 0');
    ui.regenTag = h('span', 'kui-tag lv-regentag', '', '回复中');
    vrow.appendChild(ui.lvNum); vrow.appendChild(ui.hpNum); vrow.appendChild(ui.shieldTag); vrow.appendChild(ui.regenTag);
    vitals.appendChild(vrow);
    ui.hpBarWrap = h('div', 'kui-bar kui-bar--ok');
    ui.hpFill = h('div', 'kui-bar__fill', 'width:100%;');
    ui.hpBarWrap.appendChild(ui.hpFill);
    vitals.appendChild(ui.hpBarWrap);
    const xrow = h('div', 'lv-xprow');
    const xbar = h('div', 'kui-bar kui-bar--sm');
    ui.xpFill = h('div', 'kui-bar__fill', 'width:0%;');
    xbar.appendChild(ui.xpFill);
    ui.xpNote = h('span', 'kui-num lv-xpnote', '', '0 / 12 经验');
    xrow.appendChild(xbar); xrow.appendChild(ui.xpNote);
    vitals.appendChild(xrow);
    hud.appendChild(vitals);

    ui.skillBar = h('div', 'lv-skillbar');
    ui.skillSlots = {};
    hud.appendChild(ui.skillBar);

    ui.passBar = h('div', 'lv-passbar');
    hud.appendChild(ui.passBar);

    // 连杀计数（右侧中段，2 连杀起显示）
    ui.combo = h('div', 'lv-combo');
    ui.comboNum = h('b', 'lv-combonum', '', '0');
    ui.comboTxt = h('span', 'lv-combotxt', '', '连杀');
    ui.combo.appendChild(ui.comboNum); ui.combo.appendChild(ui.comboTxt);
    hud.appendChild(ui.combo);

    // 波次横幅：大字编号 + 副标题（开局 / 换波时 2.2s，不挡准星）
    ui.waveBanner = h('div', 'lv-wavebanner');
    ui.waveBannerB = h('b');
    ui.waveBannerS = h('span');
    ui.waveBanner.appendChild(ui.waveBannerB); ui.waveBanner.appendChild(ui.waveBannerS);
    hud.appendChild(ui.waveBanner);

    // 雾能过载槽（底部居中；触屏模式隐藏，改由「过载」按钮显示百分比）
    ui.overWrap = h('div', 'lv-over');
    const overHead = h('div', 'lv-overhead');
    ui.overLabel = h('span', 'lv-overlabel', '', '雾能过载');
    ui.overKey = h('span', 'lv-overkey', '', 'Q');
    overHead.appendChild(ui.overLabel); overHead.appendChild(ui.overKey);
    ui.overWrap.appendChild(overHead);
    const overBar = h('div', 'kui-bar kui-bar--sm lv-overbar');
    ui.overFill = h('div', 'kui-bar__fill', 'width:0%;');
    overBar.appendChild(ui.overFill);
    ui.overWrap.appendChild(overBar);
    hud.appendChild(ui.overWrap);

    // 布局编辑操作条（仅编辑模式显示）
    ui.layoutBar = h('div', 'lv-layoutbar');
    hud.appendChild(ui.layoutBar);

    ui.ammo = h('div', 'lv-ammo');
    ui.weaponTag = h('span', 'kui-tag', '', '粉笔枪');
    ui.ammo.appendChild(ui.weaponTag);
    ui.ammoNum = h('b', 'kui-num', '', String(PLAYER_DEF.magSize));
    ui.ammoMax = h('span', '', '', '/ ' + PLAYER_DEF.magSize);
    ui.ammo.appendChild(ui.ammoNum);
    ui.ammo.appendChild(ui.ammoMax);
    hud.appendChild(ui.ammo);

    ui.pauseBtn = h('button', 'kui-btn kui-btn--grey lv-pausebtn');
    ui.pauseBtn.type = 'button';
    ui.pauseBtn.textContent = '暂停';
    hud.appendChild(ui.pauseBtn);

    ui.scope = h('div', 'lv-scope');
    const scopeRing = h('div', 'lv-scope__ring');
    scopeRing.appendChild(h('i'));
    ui.scope.appendChild(scopeRing);
    hud.appendChild(ui.scope);

    ui.cross = h('div', 'lv-cross');
    for (let i = 0; i < 4; i++) ui.cross.appendChild(h('i'));
    hud.appendChild(ui.cross);

    ui.hit = h('div', 'lv-hit');
    for (let i = 0; i < 4; i++) ui.hit.appendChild(h('span'));
    hud.appendChild(ui.hit);

    ui.lockhint = h('div', 'lv-lockhint', '', '点击画面继续 · Esc 暂停');
    hud.appendChild(ui.lockhint);

    // 触屏操控
    ui.joyBase = h('div', 'lv-touchonly lv-joy');
    ui.joyKnob = h('div', 'lv-joyknob');
    ui.joyBase.appendChild(ui.joyKnob);
    hud.appendChild(ui.joyBase);
    ui.btnFire = h('div', 'lv-touchonly lv-tbtn lv-tfire', '', '开火');
    ui.btnJump = h('div', 'lv-touchonly lv-tbtn lv-tjump', '', '跳');
    ui.btnNova = h('div', 'lv-touchonly lv-tbtn lv-tnova', '', '超载');
    ui.btnDash = h('div', 'lv-touchonly lv-tbtn lv-tdash', '', '冲刺');
    ui.btnAim = h('div', 'lv-touchonly lv-tbtn lv-taim', '', '开镜');
    ui.btnSwitch = h('div', 'lv-touchonly lv-tbtn lv-tswitch', '', '切枪');
    ui.btnReload = h('div', 'lv-touchonly lv-tbtn lv-treload', '', '换弹');
    hud.appendChild(ui.btnFire); hud.appendChild(ui.btnJump); hud.appendChild(ui.btnNova); hud.appendChild(ui.btnDash);
    hud.appendChild(ui.btnAim);
    hud.appendChild(ui.btnSwitch); hud.appendChild(ui.btnReload);
    this._buildSkillSlots();

    root.appendChild(hud);

    // ================= 升级三选一 =================
    const levelup = h('div', 'lv-layer lv-levelup'); layers.levelup = levelup;
    ui.luTitle = h('div', 'lv-lu-title', '', '升级 · Lv.1');
    levelup.appendChild(ui.luTitle);
    ui.luSub = h('div', 'lv-lu-sub', '', '选择一项强化（按 1 / 2 / 3）');
    levelup.appendChild(ui.luSub);
    ui.cards = h('div', 'lv-cards');
    levelup.appendChild(ui.cards);
    const luFoot = h('div', 'lv-lu-foot');
    ui.btnRefresh = h('button', 'kui-btn kui-btn--grey lv-refreshbtn', '', '刷新（课代表）');
    ui.btnRefresh.type = 'button';
    luFoot.appendChild(ui.btnRefresh);
    levelup.appendChild(luFoot);
    root.appendChild(levelup);

    // ================= 暂停 =================
    const pause = h('div', 'lv-layer lv-pause'); layers.pause = pause;
    const pp = h('div', 'kui-panel lv-pausepanel lv-pop');
    pp.appendChild(h('div', 'kui-title', 'font-size:18px;letter-spacing:3px;', '已暂停'));
    ui.pauseSub = h('div', 'lv-soft', 'margin:5px 0 12px;');
    pp.appendChild(ui.pauseSub);
    const pcol = h('div', '', 'display:flex;flex-direction:column;gap:8px;');
    const mkP = (label, cls) => {
      const b = h('button', 'kui-btn ' + cls, 'width:100%;min-height:38px;font-size:13px;', label);
      b.type = 'button';
      pcol.appendChild(b);
      return b;
    };
    ui.btnResume = mkP('继续净化', 'kui-btn--primary');
    ui.btnRestart = mkP('重新开始本局', 'kui-btn--grey');
    ui.btnSave1 = mkP('本地存档 · 槽 1', 'kui-btn--grey');
    ui.btnSave2 = mkP('本地存档 · 槽 2', 'kui-btn--grey');
    ui.btnPauseSet = mkP('设置（灵敏度 / 辅助瞄准 / 键位）', 'kui-btn--grey');
    ui.btnPauseChange = mkP('换一块地', 'kui-btn--grey');
    ui.btnPauseExit = mkP('退出到校园', 'kui-btn--grey');
    pp.appendChild(pcol);
    pause.appendChild(pp);
    root.appendChild(pause);

    // ================= 设置 =================
    const set = h('div', 'lv-layer lv-set'); layers.settings = set;
    const sp = h('div', 'kui-panel lv-setpanel lv-pop');
    const sHead = h('div', 'lv-hrow');
    sHead.appendChild(h('div', 'kui-title', 'font-size:18px;letter-spacing:3px;', '设置'));
    sHead.appendChild(h('span', 'kui-tag', '', '落失校园'));
    sp.appendChild(sHead);
    ui.setBody = h('div', '', '');
    sp.appendChild(ui.setBody);

    ui.setBody.appendChild(h('div', 'lv-setsec', '', '视角'));
    const rowSens = h('div', 'lv-setrow');
    rowSens.appendChild(h('span', 'lv-setk', '', '视角灵敏度'));
    const sensWrap = h('div', 'lv-setv');
    ui.setSens = h('input', '');
    ui.setSens.type = 'range'; ui.setSens.min = '0.2'; ui.setSens.max = '3'; ui.setSens.step = '0.05';
    ui.setSensNum = h('span', 'lv-setnum', '', '1.00×');
    sensWrap.appendChild(ui.setSens); sensWrap.appendChild(ui.setSensNum);
    rowSens.appendChild(sensWrap);
    ui.setBody.appendChild(rowSens);

    const rowQual = h('div', 'lv-setrow');
    rowQual.appendChild(h('span', 'lv-setk', '', '画质档位'));
    const qseg = h('div', 'lv-setv lv-seg');
    ui.setQualityBtns = LOST_QUALITY.map((q) => {
      const b = h('button', '', '', q.name);
      b.type = 'button';
      b.title = q.id === 'potato' ? '关阴影 + 低分辨率 + 去雾墙，最省性能' : ('渲染上限 ' + q.dprCap + '×，阴影 ' + q.shadowSize);
      b.addEventListener('click', () => {
        this.cfg.quality = q.id;
        this._saveCfg();
        this._renderSettings();
        this._applyQuality();
        this._applyPixelRatio();
        this._toast('画质：' + q.name + (q.id === 'potato' ? '（极速省电）' : ''), 1200);
      });
      qseg.appendChild(b);
      return b;
    });
    rowQual.appendChild(qseg);
    ui.setBody.appendChild(rowQual);

    const rowAssist = h('div', 'lv-setrow');
    rowAssist.appendChild(h('span', 'lv-setk', '', '辅助瞄准'));
    const seg = h('div', 'lv-setv lv-seg');
    ui.setAssistBtns = AIM_ASSIST.map((a, i) => {
      const b = h('button', '', '', a.name);
      b.type = 'button';
      b.addEventListener('click', () => { this.cfg.assist = i; this._saveCfg(); this._renderSettings(); });
      seg.appendChild(b);
      return b;
    });
    rowAssist.appendChild(seg);
    ui.setBody.appendChild(rowAssist);

    const rowLock = h('div', 'lv-setrow');
    rowLock.appendChild(h('span', 'lv-setk', '', '目标锁定'));
    const lockWrap = h('div', 'lv-setv');
    ui.setLockBtn = h('button', 'lv-keybtn', '', '开启');
    ui.setLockBtn.type = 'button';
    ui.setLockBtn.addEventListener('click', () => { this.cfg.lock = !this.cfg.lock; this._lockTarget = null; this._saveCfg(); this._renderSettings(); });
    lockWrap.appendChild(ui.setLockBtn);
    lockWrap.appendChild(h('span', 'lv-soft', '', '准星靠近的怪会被"咬住"：小幅偏转也继续跟射'));
    rowLock.appendChild(lockWrap);
    ui.setBody.appendChild(rowLock);

    ui.setBody.appendChild(h('div', 'lv-setsec', '', '键位（点击后按新键）'));
    const kg = h('div', 'lv-keygrid');
    ui.setKeyBtns = {};
    for (const [act, label] of KEY_ROWS) {
      const kr = h('div', 'lv-keyrow');
      kr.appendChild(h('span', '', '', label));
      const kb = h('button', 'lv-keybtn', '', '');
      kb.type = 'button';
      kb.addEventListener('click', () => { this._rebind = act; this._renderSettings(); });
      kr.appendChild(kb);
      kg.appendChild(kr);
      ui.setKeyBtns[act] = kb;
    }
    ui.setBody.appendChild(kg);

    // 触屏布局调整（仅触屏设备显示）
    ui.layoutRow = h('div', 'lv-setsec', 'display:none;', '触屏按钮');
    ui.setBody.appendChild(ui.layoutRow);
    ui.setLayoutSliders = {};
    ui.layoutBtnWrap = h('div', 'lv-keygrid');
    for (const [id, label] of TOUCH_SLOTS) {
      const kr = h('div', 'lv-keyrow');
      kr.appendChild(h('span', '', '', label));
      const wrap = h('div', 'lv-setv');
      const inp = h('input', '');
      inp.type = 'range'; inp.min = String(SIZE_MIN); inp.max = String(SIZE_MAX); inp.step = String(SIZE_STEP);
      const num = h('span', 'lv-setnum', '', '1.00×');
      inp.addEventListener('input', () => {
        const L = (this.cfg.layout = this.cfg.layout || {});
        const sk = clamp(parseFloat(inp.value) || 1, SIZE_MIN, SIZE_MAX);
        if (!L[id]) { this._applyLayout(); this._captureLayout(); }
        if (!L[id]) return;
        L[id].size = sk;
        num.textContent = sk.toFixed(2) + '×';
        this._applyLayout();
      });
      inp.addEventListener('change', () => this._saveCfg());
      wrap.appendChild(inp); wrap.appendChild(num);
      kr.appendChild(wrap);
      ui.layoutBtnWrap.appendChild(kr);
      ui.setLayoutSliders[id] = { inp, num };
    }
    ui.setBody.appendChild(ui.layoutBtnWrap);
    const lr = h('div', 'lv-row', 'margin-top:6px;');
    ui.btnLayoutEdit = h('button', 'kui-btn kui-btn--primary', 'padding:0 16px;min-height:34px;font-size:12.5px;', '调整按钮位置');
    ui.btnLayoutEdit.type = 'button';
    ui.btnLayoutEdit.addEventListener('click', () => { this._blurAll(); this._openLayoutEdit(); });
    ui.btnLayoutReset = h('button', 'kui-btn kui-btn--grey', 'padding:0 16px;min-height:34px;font-size:12.5px;', '布局恢复默认');
    ui.btnLayoutReset.type = 'button';
    ui.btnLayoutReset.addEventListener('click', () => {
      this.cfg.layout = null; this._saveCfg(); this._applyLayout(); this._renderSettings();
    });
    lr.appendChild(ui.btnLayoutEdit); lr.appendChild(ui.btnLayoutReset);
    ui.setBody.appendChild(lr);
    ui.setBody.appendChild(h('div', 'lv-soft', 'margin-top:6px;', '点「调整按钮位置」后直接拖动屏幕上的按钮，调好点「完成调整」保存。'));
    ui.setBody.appendChild(h('div', 'lv-soft', 'margin-top:8px;', '常用操作固定：左键 开火 · 右键 开镜 · Q 雾能过载（满槽爆发）· E 闪避冲刺 · 数字键 1-5 技能 · F 切枪 · M 静音 · Esc 暂停'));

    const sRow = h('div', 'lv-row', 'margin-top:12px;');
    ui.btnSetBack = h('button', 'kui-btn kui-btn--primary', 'padding:0 18px;min-height:38px;font-size:13px;', '完成');
    ui.btnSetBack.type = 'button';
    ui.btnSetReset = h('button', 'kui-btn kui-btn--grey', 'padding:0 18px;min-height:38px;font-size:13px;', '恢复默认');
    ui.btnSetReset.type = 'button';
    sRow.appendChild(ui.btnSetBack); sRow.appendChild(ui.btnSetReset);
    sp.appendChild(sRow);
    set.appendChild(sp);
    root.appendChild(set);

    // ================= 结算 =================
    const end = h('div', 'lv-layer lv-end'); layers.end = end;
    const ep = h('div', 'kui-panel lv-endpanel lv-pop');
    const eHead = h('div', 'lv-hrow');
    ui.endTitle = h('div', 'kui-title lv-endtitle', '', '倒在雾里');
    ui.endTag = h('span', 'kui-tag', '');
    eHead.appendChild(ui.endTitle); eHead.appendChild(ui.endTag);
    ep.appendChild(eHead);
    ui.endSub = h('div', 'lv-soft lv-endsub');
    ep.appendChild(ui.endSub);
    ui.endGrid = h('div', 'lv-endgrid');
    ep.appendChild(ui.endGrid);
    const eRow = h('div', 'lv-row');
    ui.btnAgain = h('button', 'kui-btn kui-btn--primary', 'padding:0 18px;min-height:38px;font-size:13px;', '再来一局');
    ui.btnAgain.type = 'button';
    ui.btnEndChange = h('button', 'kui-btn kui-btn--grey', 'padding:0 18px;min-height:38px;font-size:13px;', '换个地块');
    ui.btnEndChange.type = 'button';
    ui.btnEndExit = h('button', 'kui-btn kui-btn--grey', 'padding:0 18px;min-height:38px;font-size:13px;', '退出校园');
    ui.btnEndExit.type = 'button';
    eRow.appendChild(ui.btnAgain); eRow.appendChild(ui.btnEndChange); eRow.appendChild(ui.btnEndExit);
    ep.appendChild(eRow);
    end.appendChild(ep);
    root.appendChild(end);

    // ================= 十波通关 · 无尽模式询问 =================
    const ask = h('div', 'lv-layer lv-endlessask'); layers.endlessAsk = ask;
    const akp = h('div', 'kui-panel lv-endpanel lv-pop');
    const akHead = h('div', 'lv-hrow');
    akHead.appendChild(h('div', 'kui-title lv-endtitle', '', '十波已清空'));
    akHead.appendChild(h('span', 'kui-tag kui-tag--ok', '', '净化完成'));
    akp.appendChild(akHead);
    ui.askSub = h('div', 'lv-soft lv-endsub', '', '广播怪已倒下，雾气正在退散。');
    akp.appendChild(ui.askSub);
    ui.askNote = h('div', 'lv-endnote', '', '');
    akp.appendChild(ui.askNote);
    const akRow = h('div', 'lv-endrow');
    ui.btnEndlessGo = h('button', 'kui-btn kui-btn--primary', 'padding:0 18px;min-height:38px;font-size:13px;', '进入无尽模式');
    ui.btnEndlessGo.type = 'button';
    ui.btnEndlessStop = h('button', 'kui-btn kui-btn--grey', 'padding:0 18px;min-height:38px;font-size:13px;', '带着战绩离开');
    ui.btnEndlessStop.type = 'button';
    akRow.appendChild(ui.btnEndlessGo);
    akRow.appendChild(ui.btnEndlessStop);
    akp.appendChild(akRow);
    ask.appendChild(akp);
    root.appendChild(ask);
  }

  _wireUI() {
    const ui = this.ui;
    ui.btnEnter.addEventListener('click', () => { this._onEnterClick(); });
    ui.btnMenuExit.addEventListener('click', () => this.leave());
    ui.btnStart.addEventListener('click', () => this._startRun());
    ui.btnLoadAuto.addEventListener('click', () => this._loadSave('auto'));
    ui.btnLoad1.addEventListener('click', () => this._loadSave('1'));
    ui.btnLoad2.addEventListener('click', () => this._loadSave('2'));
    ui.btnSave1.addEventListener('click', () => { this._writeSave('1'); this._refreshMenu(); });
    ui.btnSave2.addEventListener('click', () => { this._writeSave('2'); this._refreshMenu(); });
    ui.btnChange.addEventListener('click', () => this._backToMenu());
    ui.btnReadyExit.addEventListener('click', () => this.leave());
    ui.pauseBtn.addEventListener('click', () => { this._pause(); ui.pauseBtn.blur(); });
    ui.btnResume.addEventListener('click', () => this._resume(false));
    ui.btnRestart.addEventListener('click', () => { this._blurAll(); this._startRun(); });
    ui.btnPauseChange.addEventListener('click', () => { this._blurAll(); this._backToMenu(); });
    ui.btnPauseExit.addEventListener('click', () => { this._blurAll(); this.leave(); });
    ui.btnAgain.addEventListener('click', () => { this._blurAll(); this._startRun(); });
    ui.btnEndChange.addEventListener('click', () => { this._blurAll(); this._backToMenu(); });
    ui.btnEndExit.addEventListener('click', () => { this._blurAll(); this.leave(); });
    ui.btnRefresh.addEventListener('click', () => { this._refreshLevelUp(); ui.btnRefresh.blur(); });
    ui.btnEndlessGo.addEventListener('click', () => { this._blurAll(); this._enterEndless(); });
    ui.btnEndlessStop.addEventListener('click', () => { this._blurAll(); this._openEnd(true); });
    // 设置面板
    ui.btnCoop.addEventListener('click', () => {
      this._coopSetup();
      this._refreshCoop();
      this._showLayer('coop');
    });
    ui.btnCoopBack.addEventListener('click', () => this._showLayer('menu'));
    ui.btnCoopCreate.addEventListener('click', () => { if (this.coop) this.coop.createRoom(); });
    ui.btnCoopStart.addEventListener('click', () => this._coopEnterSelect());
    ui.btnCoopLeave.addEventListener('click', () => {
      if (this.coop) this.coop.leaveRoom();
      this.coopMode = '';
    });
    ui.btnSettings.addEventListener('click', () => this._openSettings('menu'));
    ui.btnPauseSet.addEventListener('click', () => this._openSettings('pause'));
    ui.btnSetBack.addEventListener('click', () => { this._blurAll(); this._closeSettings(); });
    if (ui.layoutRow && this.isCoarse) { ui.layoutRow.style.display = ''; ui.layoutBtnWrap.style.display = ''; }
    ui.btnSetReset.addEventListener('click', () => {
      this.cfg = { ...DEFAULT_LOST_CFG, keys: { ...DEFAULT_LOST_CFG.keys }, layout: null };
      if (this.isCoarse) this._applyLayout();
      this._lockTarget = null; this._rebind = null; this._saveCfg(); this._renderSettings();
    });
    ui.setSens.addEventListener('input', () => {
      this.cfg.sens = clamp(parseFloat(ui.setSens.value) || 1, 0.2, 3);
      ui.setSensNum.textContent = this.cfg.sens.toFixed(2) + '×';
    });
    ui.setSens.addEventListener('change', () => this._saveCfg());
    this._renderSettings();

    // 触屏：摇杆 + 三键
    const joyBase = ui.joyBase, joyKnob = ui.joyKnob;
    const updateJoy = (e) => {
      const r = joyBase.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const maxR = r.width * 0.36;
      let dx = e.clientX - cx, dy = e.clientY - cy;
      const len = Math.hypot(dx, dy);
      if (len > maxR) { dx *= maxR / len; dy *= maxR / len; }
      this.joy.x = dx / maxR; this.joy.y = dy / maxR;
      joyKnob.style.transform = 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px)';
    };
    const endJoy = (e) => {
      if (e.pointerId !== this.joy.id) return;
      this.joy.id = null; this.joy.x = 0; this.joy.y = 0;
      joyKnob.style.transform = 'translate(0px, 0px)';
    };
    joyBase.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      this.joy.id = e.pointerId;
      try { joyBase.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      updateJoy(e);
    });
    joyBase.addEventListener('pointermove', (e) => { if (e.pointerId === this.joy.id) updateJoy(e); });
    joyBase.addEventListener('pointerup', endJoy);
    joyBase.addEventListener('pointercancel', endJoy);
    const bindHold = (el, on, off) => {
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); on(); });
      el.addEventListener('pointerup', off);
      el.addEventListener('pointercancel', off);
      el.addEventListener('pointerleave', off);
    };
    bindHold(ui.btnFire, () => { this.touchFire = true; }, () => { this.touchFire = false; });
    bindHold(ui.btnJump, () => { this.wantJump = true; }, () => {});
    // 触屏开镜：按住开镜，松开收镜
    if (ui.btnAim) {
      bindHold(ui.btnAim, () => { this.touchAim = true; ui.btnAim.classList.add('is-aim'); }, () => { this.touchAim = false; ui.btnAim.classList.remove('is-aim'); });
    }
    // 触屏切枪 / 换弹：单次点击
    const bindTap = (el, fn) => {
      if (!el) return;
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
    };
    bindTap(ui.btnSwitch, () => this._switchWeapon());
    bindTap(ui.btnReload, () => this._startReload(false));
    bindTap(ui.btnNova, () => this._triggerOver());
    bindTap(ui.btnDash, () => this._dash());
  }

  _blurAll() {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }

  _showLayer(name) {
    const layers = this.ui.layers;
    for (const k in layers) layers[k].classList.toggle('lv-show', k === name);
    if (name !== 'levelup' && name !== '') this.ui.lockhint.style.display = 'none';
    if (name === 'ready' || name === 'menu') this._applyPixelRatio();
  }

  _hudShow(on) {
    const ui = this.ui;
    ui.hud.style.display = on ? 'block' : 'none';
    if (!on) {
      ui.cross.style.display = 'none';
      ui.lowhp.classList.remove('on');
      ui.dmgv.style.opacity = '0';
      ui.nums.innerHTML = '';
      ui.combo.classList.remove('on', 'pop');
      ui.overfx.style.opacity = '0';
      this._comboShown = false;
      this._overFlash = 0;
      ui.bossWrap.style.display = 'none';
      ui.bossWrap.classList.remove('is-enraged');
      ui.lockhint.style.display = 'none';
      if (ui.regenTag) { ui.regenTag.classList.remove('on'); this._regenShown = false; }
      if (this._rearPool) for (const el of this._rearPool) el.classList.remove('on', 'is-boss', 'is-soft');
    } else {
      ui.cross.style.display = 'block';
    }
  }

  _setProgress(p, msg) {
    this.ui.loadFill.style.width = Math.round(clamp(p, 0.04, 1) * 100) + '%';
    if (msg) this.ui.loadStage.textContent = msg;
  }

  // 波次副标题：点出本波新登场的怪种（按波数递增判断），没有新怪时给通用战术提示
  _waveHint(w) {
    if (!w || !w.types || !w.types.length) return '';
    const seen = new Set();
    for (let i = 0; i < this.G.waveIdx; i++) {
      const pw = this._waveDef(i);
      if (pw && pw.types) for (const t of pw.types) seen.add(t);
    }
    const fresh = [];
    for (const t of w.types) if (!seen.has(t) && fresh.indexOf(t) < 0) fresh.push(t);
    if (fresh.length) {
      const nm = (id) => ((MONSTERS[id] && MONSTERS[id].name) || id);
      return '新敌种 · ' + fresh.slice(0, 2).map(nm).join(' / ');
    }
    return w.count >= 48 ? '敌潮涌来 · 省着用过载' : '';
  }

  // 波次横幅：
  _waveBanner(title, sub, boss) {
    const ui = this.ui;
    if (!ui.waveBanner) return;
    ui.waveBannerB.textContent = title;
    ui.waveBannerS.textContent = sub || '';
    ui.waveBanner.classList.toggle('boss', !!boss);
    ui.waveBanner.classList.remove('on');
    void ui.waveBanner.offsetWidth;
    ui.waveBanner.classList.add('on');
    clearTimeout(this._waveBannerTimer);
    this._waveBannerTimer = setTimeout(() => ui.waveBanner.classList.remove('on'), 2200);
  }

  _toast(msg, ms = 1600) {
    const el = this.ui.toast;
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.remove('on'), ms);
  }

  // ---------------------------------------------------------------------------
  // 记录（按账号云端存档 /本地缓存）
  // ---------------------------------------------------------------------------
  // ---- 账号进度存档：自动槽 + 两个手动槽，按 user_id 同步到云端，本地仅作缓存 ----
  _profileId() {
    const p = this.game && this.game._profile;
    return (p && (p.username || p.nickname)) || 'guest';
  }
  _saveKey(slot) {
    const p = this.game && this.game._profile;
    const id = p && p.userId ? ('u' + p.userId) : this._profileId();
    return 'fp_lost_save__' + id + '__' + slot;
  }
  _legacySaveKey(slot) { return 'fp_lost_save__' + this._profileId() + '__' + slot; }
  _cloudSaveReady() { return !!(API_BASE && this.game && this.game._token && this.game._profile && this.game._profile.userId); }
  _validSave(d) { return !!(d && d.v === 1 && d.zoneId && Number.isFinite(d.waveIdx)); }
  _readSave(slot) {
    try {
      const d = JSON.parse(localStorage.getItem(this._saveKey(slot)) || 'null');
      if (this._validSave(d)) return d;
      // 老版本按昵称存的本地档：首次读取时迁移到按账号 id 的键
      const old = JSON.parse(localStorage.getItem(this._legacySaveKey(slot)) || 'null');
      if (this._validSave(old)) {
        localStorage.setItem(this._saveKey(slot), JSON.stringify(old));
        return old;
      }
      return null;
    } catch (e) { return null; }
  }
  _applyCloudSlots(slots) {
    const hasCloud = !!(slots && Object.keys(slots).length);
    for (const s of ['auto', '1', '2']) {
      const d = slots && slots[s];
      try {
        localStorage.removeItem(this._legacySaveKey(s));
        if (hasCloud) {
          if (this._validSave(d)) localStorage.setItem(this._saveKey(s), JSON.stringify(d));
          else localStorage.removeItem(this._saveKey(s));
        }
      } catch (e) { /* 存储不可用 */ }
    }
  }
  // 拉取该账号的云端存档，按修订号同步到本地缓存
  async _pullCloudSave(force) {
    if (!this._cloudSaveReady()) return null;
    if (!force && this._cloudPulled) return null;
    this._cloudPulled = true;
    const base = String(API_BASE || '').replace(/\/+$/, '');
    try {
      const r = await fetch(base + '/api/lostsave', {
        headers: { Authorization: 'Bearer ' + this.game._token },
      });
      if (!r.ok) return null;
      const j = await r.json();
      if (!j || !j.ok) return null;
      const cloudEmpty = !j.slots || !Object.keys(j.slots).length;
      // 云端还没有记录时，先把老版本按昵称存的本地档迁到按账号的键，再上云
      let hasLocal = false;
      if (cloudEmpty) for (const s of ['auto', '1', '2']) if (this._readSave(s)) hasLocal = true;
      this._cloudRev = j.rev || 0;
      this._applyCloudSlots(j.slots);
      if (hasLocal) this._pushCloudSave();
      if (this.state === STATE.MENU) this._refreshMenu();
      return j.slots || {};
    } catch (e) { return null; }
  }
  // 整包上传三槽；多端冲突时以服务端为准（stale）
  _pushCloudSave() {
    if (!this._cloudSaveReady()) return;
    const base = String(API_BASE || '').replace(/\/+$/, '');
    const token = this.game._token;
    this._saveChain = (this._saveChain || Promise.resolve()).then(async () => {
      // 出队时再读本地，保证连续写入合并成最新一份、不会拿旧快照覆盖新档
      const slots = {};
      for (const s of ['auto', '1', '2']) { const d = this._readSave(s); if (d) slots[s] = d; }
      try {
        const r = await fetch(base + '/api/lostsave', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ slots, rev: this._cloudRev || 0 }),
        });
        if (!r.ok) return;
        const j = await r.json();
        if (!j) return;
        if (j.ok) this._cloudRev = j.rev || this._cloudRev || 0;
        else if (j.error === 'stale') {
          this._cloudRev = j.rev || 0;
          this._applyCloudSlots(j.slots);
          if (this.state === STATE.MENU) this._refreshMenu();
        }
      } catch (e) { /* 离线时保留本地缓存，下次写入再试 */ }
    });
  }
  _writeSave(slot, silent) {
    const w = this.world, P = this.P, G = this.G;
    if (!w || !this.worldReady || !P || !G) return false;
    if (this.state !== STATE.PLAYING && this.state !== STATE.PAUSED) return false;
    const data = {
      v: 1, slot, savedAt: Date.now(),
      zoneId: w.zone.id, modeId: this.modeId, quality: this.cfg.quality,
      waveIdx: G.waveIdx, time: Math.round(G.time * 10) / 10, kills: G.kills,
      dynHpK: G.dynHpK, dynDmgK: G.dynDmgK, endless: !!G.endless, endlessWave: G.endlessWave || 0,
      level: P.level, xp: P.xp, xpNeed: P.xpNeed, hp: Math.max(1, Math.round(P.hp)),
      stacks: Object.assign({}, P.stacks), passives: Object.assign({}, P.passives),
      skillLv: Object.assign({}, P.skillLv), skillOrder: (P.skillOrder || []).slice(),
      weapon: P.weapon || 'chalk', ammoSave: Object.assign({}, P.ammoSave),
    };
    try {
      localStorage.setItem(this._saveKey(slot), JSON.stringify(data));
      this._pushCloudSave();
      if (!silent) this._toast('已存到账号云端' + (slot === 'auto' ? '自动存档' : ('存档 ' + slot)) + ' · 第 ' + (G.waveIdx + 1) + ' 波', 1500);
      return true;
    } catch (e) { this._toast('存档失败（存储不可用）', 1800); return false; }
  }
  _restoreSave(d) {
    const P = this.P, G = this.G;
    P.level = Math.max(1, d.level | 0);
    P.xp = Number(d.xp) || 0;
    P.xpNeed = Number(d.xpNeed) || xpNeedFor(P.level);
    P.stacks = Object.assign({}, d.stacks);
    P.passives = Object.assign({}, d.passives);
    P.skillLv = Object.assign({}, d.skillLv);
    P.skillOrder = Array.isArray(d.skillOrder) ? d.skillOrder.slice() : [];
    P.weapon = d.weapon === 'grenade' ? 'grenade' : 'chalk';
    P.ammoSave = Object.assign({}, d.ammoSave);
    P.hp = Math.max(1, Number(d.hp) || PLAYER_DEF.maxHp);
    this._recomputeStats();
    P.hp = Math.min(P.maxHp, P.hp);
    P.ammo = P.magSize;
    P.reloading = false; P.reloadEnd = 0;
    G.time = Math.max(0, Number(d.time) || 0);
    G.kills = Math.max(0, d.kills | 0);
    G.dynHpK = Number(d.dynHpK) || this._mode().dynStart;
    G.dynDmgK = Number(d.dynDmgK) || (1 + (G.dynHpK - 1) * 0.40);
    G.endless = !!d.endless;
    G.endlessWave = d.endlessWave | 0;
    if (d.quality && LOST_QUALITY_BY_ID[d.quality]) {
      this.cfg.quality = d.quality;
      this._applyQuality();
      this._applyPixelRatio();
    }
    this._mountWeaponModel();
    this._buildPassiveBar();
    this._buildSkillSlots();
    this._updateHpHud(); this._updateXpHud();
  }
  async _loadSave(slot) {
    await this._pullCloudSave(true);
    const d = this._readSave(slot);
    if (!d) { this._toast('没有找到账号云端存档', 1200); return; }
    this.modeId = MODES_BY_ID[d.modeId] ? d.modeId : 'standard';
    if (!this.world || this.world.zone.id !== d.zoneId) {
      await this._loadZone(d.zoneId);
      if (!this.worldReady) return;
    }
    this.zoneId = d.zoneId;
    this._restoreSave(d);
    this._startRun(true);
    this._startWave(d.waveIdx, true);
    this.G.dynHpK = Number(d.dynHpK) || this._mode().dynStart;
    this.G.dynDmgK = Number(d.dynDmgK) || (1 + (this.G.dynHpK - 1) * 0.40);
    this._updateHud(0);
    this._toast('已从账号云端' + (slot === 'auto' ? '自动存档' : ('存档 ' + slot)) + '继续 · 第 ' + (d.waveIdx + 1) + ' 波', 2000);
  }

  _bestKey(zoneId) {
    const p = this.game && this.game._profile;
    const id = p ? (p.username || p.nickname || '') : '';
    const modeSuffix = this.modeId && this.modeId !== 'standard' ? '__' + this.modeId : '';
    return 'fp_lost_best__' + (id || 'guest') + '__' + zoneId + modeSuffix;
  }
  _loadBest(zoneId) {
    try {
      const v = JSON.parse(localStorage.getItem(this._bestKey(zoneId)) || 'null');
      return v && typeof v === 'object' ? v : null;
    } catch (e) { return null; }
  }
  _saveBest(win) {
    // 本局已结束：清掉自动存档，手动存档 1/2 仍保留供回读继续
    try { localStorage.removeItem(this._saveKey('auto')); } catch (e) { /* 忽略 */ }
    this._pushCloudSave();
    if (!this.world) return;
    try {
      const key = this._bestKey(this.world.zone.id);
      const p = this._loadBest(this.world.zone.id) || {};
      const G = this.G;
      const wave = Math.max(0, G.waveIdx) + 1;
      const endlessWave = G.endless ? Math.max(0, G.endlessWave || 0) : 0;
      let endKills = Number(p.endKills) || 0;
      if (endlessWave > 0) {
        const prevEndless = Number(p.endless) || 0;
        if (endlessWave > prevEndless) endKills = G.kills;
        else if (endlessWave === prevEndless) endKills = Math.max(endKills, G.kills);
      }
      const cur = {
        win: !!win || !!p.win,
        wave: Math.max(Number(p.wave) || 0, wave),
        kills: Math.max(Number(p.kills) || 0, G.kills),
        time: win ? (p.win && p.time ? Math.min(Number(p.time), G.time) : G.time) : (Number(p.time) || 0),
        endless: Math.max(Number(p.endless) || 0, endlessWave),
        endKills,
      };
      localStorage.setItem(key, JSON.stringify(cur));
    } catch (e) { /* 隐私模式忽略 */ }
    this._postCloudRecord(!!win);
  }

  // 云端战绩：POST /api/lost/record（登录带 Bearer token，游客按 IP 归属；失败不影响本地记录）
  _postCloudRecord(win) {
    const w = this.world, G = this.G, P = this.P;
    if (!w) return;
    const base = String(API_BASE || '').replace(/\/+$/, '');
    if (!base) return;
    const token = (this.game && this.game._token) || '';
    const payload = {
      zoneId: w.zone.id,
      win: !!win,
      wave: Math.max(0, G.waveIdx) + 1,
      kills: Math.max(0, Math.round(G.kills)),
      time: Math.max(0, Math.round(G.time)),
      level: Math.max(1, P.level | 0),
      endlessWave: G.endless ? Math.max(0, G.endlessWave | 0) : 0,
    };
    try {
      fetch(base + '/api/lost/record', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
        body: JSON.stringify(payload),
      }).then((r) => r.json()).then((j) => {
        if (j && j.ok) {
          this._cloud = this._cloud || { mine: null, top: [] };
          if (j.record) this._cloud.mine = j.record;
          if (Array.isArray(j.top)) this._cloud.top = j.top;
        }
      }).catch((e) => { console.warn('[lost] 云端战绩保存失败（已存本地）:', e && e.message); });
    } catch (e) { console.warn('[lost] 云端战绩请求异常:', e && e.message); }
  }

  // 拉取云端最佳 + 无尽榜（进菜单时懒加载，30s 内不重复拉）
  _loadCloud(force) {
    const base = String(API_BASE || '').replace(/\/+$/, '');
    if (!base) return;
    const now = performance.now();
    if (!force && this._cloudAt && now - this._cloudAt < 30000) return;
    this._cloudAt = now;
    const token = (this.game && this.game._token) || '';
    fetch(base + '/api/lost/record', { headers: token ? { Authorization: 'Bearer ' + token } : {} })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j || !j.ok) return;
        this._cloud = { mine: j.mine || null, top: Array.isArray(j.top) ? j.top : [] };
        if (this.state === STATE.MENU) this._refreshMenu();
      })
      .catch((e) => { console.info('[lost] 云端战绩读取失败（用本地记录）:', e && e.message); });
  }

  _mode() { return MODES_BY_ID[this.modeId] || MODES[0]; }

  _refreshMenu() {
    const ui = this.ui;
    const z = ZONES.find((x) => x.id === this.zoneId) || ZONES[0];
    const m = this._mode();
    if (ui.menuTag) {
      if (this.coopMode && this.coop) {
        const readyN = this.coop.guestIds.filter((id) => this.coop.isReady(id)).length;
        ui.menuTag.textContent = '联机中 · ' + (this.coopMode === 'host' ? '房主' : '队员')
          + ' · ' + (readyN + 1) + '/' + Math.max(1, this.coop.members.length) + ' 已直连';
        ui.menuTag.classList.add('kui-tag--ok');
      } else {
        ui.menuTag.textContent = '第一人称肉鸽 · 单机模式';
        ui.menuTag.classList.remove('kui-tag--ok');
      }
    }
    if (ui.btnEnter) ui.btnEnter.textContent = this.coopMode === 'host' ? '开始联机'
      : (this.coopMode === 'guest' ? '等待房主开始' : '进入校园');
    if (ui.btnEnter) ui.btnEnter.disabled = this.coopMode === 'guest';
    for (const b of ui.zoneTabs.children) b.classList.toggle('is-active', b.dataset.zone === z.id);
    if (ui.modeTabs) for (const b of ui.modeTabs.children) b.classList.toggle('is-active', b.dataset.mode === m.id);
    ui.zoneName.textContent = z.name;
    ui.zoneSub.textContent = z.sub + ' · ' + m.name;
    ui.zoneBlurb.textContent = z.blurb + ' 【' + m.tag + '】' + m.blurb;
    ui.zoneMeta.textContent = '活动半径 ' + z.r + 'm · 视距 ' + z.far + 'm · 雾浓度 ' + z.fogDensity.toFixed(3)
      + ' · ' + ((m.bossDuel || z.bossArena) ? 'Boss 直入 · 无需清波' : (m.bossRush ? '8 波四连 Boss' : (m.timeLimit ? m.timeLimit + ' 秒撤离' : WAVES.length + ' 波 + 无尽')))
      + ' · 怪血 ×' + m.hp + ' 怪伤 ×' + m.dmg;
    if (ui.diffInfo) {
      ui.diffInfo.innerHTML = '';
      ui.diffInfo.appendChild(h('div', 'lv-zname', '', m.name + ' · ' + m.sub + '（' + m.tag + '）'));
      ui.diffInfo.appendChild(h('div', 'lv-zblurb', '', m.blurb));
      ui.diffInfo.appendChild(h('div', 'lv-zmeta', '',
        '怪血 ×' + m.hp + ' · 怪伤 ×' + m.dmg + ' · 移速 ×' + m.speed + ' · 精英 ×' + m.elite
        + ' · 经验 ×' + m.xp + ' · Boss ×' + m.bossHp + ' · 动态起点 ×' + m.dynStart));
    }
    // 本地最佳 + 云端最佳 / 无尽榜（云端由 GET /api/lost/record 懒加载，离线时只显示本地）
    const best = this._loadBest(z.id);
    const cloud = this._cloud;
    const cm = cloud && cloud.mine && cloud.mine.zones ? cloud.mine.zones[z.id] : null;
    ui.zoneBest.innerHTML = '';
    ui.zoneBest.appendChild(document.createTextNode('本地最佳：'));
    if (best) {
      const b = h('b', '', '', (best.win ? '已净化' : '止步第 ' + best.wave + ' 波') + ' · 击杀 ' + best.kills
        + (best.time ? ' · 用时 ' + fmtTime(best.time) : '') + (best.endless ? ' · 无尽 ' + best.endless + ' 波' : ''));
      ui.zoneBest.appendChild(b);
    } else {
      ui.zoneBest.appendChild(document.createTextNode('暂无纪录'));
    }
    if (cm) {
      const cw = cm.endless && cm.endless.wave ? (' · 无尽 ' + cm.endless.wave + ' 波') : '';
      ui.zoneBest.appendChild(document.createElement('br'));
      ui.zoneBest.appendChild(document.createTextNode('云端最佳：'));
      ui.zoneBest.appendChild(h('b', '', '', (cm.normal && cm.normal.win ? '已净化' : ('第 ' + ((cm.normal && cm.normal.wave) || 0) + ' 波'))
        + ' · 击杀 ' + ((cm.endless && cm.endless.kills) || (cm.normal && cm.normal.kills) || 0) + cw));
    } else if (cloud) {
      ui.zoneBest.appendChild(document.createElement('br'));
      ui.zoneBest.appendChild(document.createTextNode('云端最佳：暂无云端纪录'));
    }
    if (cloud && cloud.top && cloud.top.length) {
      const topTxt = cloud.top.slice(0, 3).map((r, i) => (i + 1) + '. ' + (r.name || '玩家') + ' 第 ' + r.wave + ' 波').join('  ');
      ui.zoneBest.appendChild(document.createElement('br'));
      ui.zoneBest.appendChild(document.createTextNode('无尽榜：'));
      ui.zoneBest.appendChild(h('b', '', '', topTxt));
    }
    if (ui.btnLoadAuto) {
      for (const [slot, btn, label] of [['auto', ui.btnLoadAuto, '继续自动存档'], ['1', ui.btnLoad1, '存档 1'], ['2', ui.btnLoad2, '存档 2']]) {
        const s = this._readSave(slot);
        btn.style.display = s ? '' : 'none';
        if (s) {
          const zn = ZONES.find((x) => x.id === s.zoneId);
          btn.textContent = label + ' · ' + (zn ? zn.name : s.zoneId) + ' 第' + (s.waveIdx + 1) + '波 Lv.' + s.level;
        }
      }
    }
    this._loadCloud(false);
    this._pullCloudSave(false);
  }

  _refreshReady() {
    const ui = this.ui;
    const z = this.world.zone;
    const m = this._mode();
    ui.readyTitle.textContent = z.sub + ' · ' + z.name + ' · ' + m.name;
    ui.readyBlurb.textContent = z.blurb + ' 【' + m.tag + '】' + m.blurb
      + ((m.bossDuel || z.bossArena) ? ' 跳过普通波次，直接开始广播器机制战。' : (m.bossRush ? '' : (m.timeLimit ? ' 撑满 ' + m.timeLimit + ' 秒即撤离成功。' : ' 打完 ' + WAVES.length + ' 波可选择进入无尽模式（成绩存云端）。')));
  }

  // ---------------------------------------------------------------------------
  // 联机肉鸽：房主权威 + WebRTC 直连（服务器只搬信令）
  // ---------------------------------------------------------------------------
  _coopSetup() {
    if (this.coop) return;
    const net = this.game && this.game.network;
    if (!net) { this.ui.coopStatus.textContent = '尚未连上主站服务器，无法联机'; return; }
    this.coop = new LostCoop(net, {
      onInvite: () => {
        this._refreshCoop();
        this._toast('收到联机邀请', 2200);
      },
      onInviteResolved: () => {
        if (this.game && this.game._coopInviteConfirm) this.game._coopInviteConfirm.dismiss();
      },
      onRoom: () => this._refreshCoop(),
      onStatus: (s) => { this.ui.coopStatus.textContent = s; },
      onStart: (cfg) => {
        if (this._coopEntering || (this.coopMode === 'guest' && (this.state === STATE.PLAYING || this.state === STATE.LOADING))) return;
        this._coopEntering = true;
        this._toast('房主已开局 · 正在同步场景', 1800);
        Promise.resolve(this._coopEnterRun(cfg, 'guest')).finally(() => { this._coopEntering = false; });
      },
      onLeave: () => this._coopOnPeerLeave(),
      onPeerState: () => this._refreshCoop(),
      onCtl: (from, m) => this._coopCtl(from, m),
      onFast: (from, m) => this._coopFast(from, m),
    });
    this.coop.setSelfId(net.selfId || '');
    this.coop.setSelfName(this._selfNick());
    // welcome 在进入落失校园前就已被 Game 消费，所以在线名单以 20Hz snapshot 为主、
    // join/leave/welcome 增量补齐；snapshot 是增量 diff，只合并字段、不整表覆盖。
    net.onMessage((msg) => {
      if (msg.t === 'welcome' || msg.t === 'snapshot') {
        const list = msg.players || [];
        let changed = false;
        for (const p of list) if (this._coopUpsert(p)) changed = true;
        if (changed) this._refreshCoop();
      } else if (msg.t === 'join' && msg.id) {
        if (this._coopUpsert(Object.assign({ id: msg.id }, msg.state || {}))) this._refreshCoop();
      } else if (msg.t === 'leave' && msg.id) {
        const id = String(msg.id);
        delete this._coopPeerInfo[id];
        delete this.coop.peerNames[id];
        this._coopPeers = this._coopPeers.filter((x) => x !== id);
        this._refreshCoop();
      }
    });
    this.ui.coopStatus.textContent = '在线玩家 ' + this._coopPeers.length + ' 人 · 你 ' + this._selfNick();
  }

  _selfNick() {
    const p = this.game && this.game._profile;
    return (p && (p.nickname || p.username)) || '你（未登录）';
  }
  _coopUpsert(p) {
    if (!p) return false;
    const id = String(p.id || '');
    if (!id || id === (this.coop && this.coop.selfId)) return false;
    const cur = this._coopPeerInfo[id] || { id, nick: '', color: '', num: 0 };
    const nick = p.nick || p.nickname || p.username || '';
    const color = p.color || '';
    const num = Number(p.num) || 0;
    let changed = !this._coopPeers.includes(id);
    if (nick && nick !== cur.nick) { cur.nick = String(nick); changed = true; }
    if (color && color !== cur.color) { cur.color = String(color); changed = true; }
    if (num && num !== cur.num) { cur.num = num; changed = true; }
    this._coopPeerInfo[id] = cur;
    if (nick && this.coop) this.coop.setPeerName(id, cur.nick);
    if (changed && !this._coopPeers.includes(id)) this._coopPeers.push(id);
    return changed;
  }
  _coopName(id, fallback) {
    const c = this.coop;
    if (c && c.peerNames[String(id)]) return c.peerNames[String(id)];
    const info = this._coopPeerInfo[String(id)];
    if (info && info.nick) return info.nick;
    if (info && info.num) return '玩家' + info.num;
    return String(fallback || id || '玩家');
  }

  _refreshCoop() {
    const ui = this.ui, c = this.coop;
    if (!c) return;
    const relayN = c.relayCount();
    const ackN = c.startAcks ? c.startAcks.size : 0;
    ui.coopStatus.textContent = c.inRoom
      ? ('房间 ' + c.room + ' · ' + (c.isHost ? '你是房主' : '房主 ' + this._coopName(c.host)) + ' · 成员 ' + c.members.length + '/4 · 直连 ' + c.directCount() + '/' + Math.max(0, c.members.length - 1)
        + (relayN ? ' · 服务器转发 ' + relayN : '')
        + (c.playing && c.isHost ? ' · 开局确认 ' + ackN : ''))
      : ('在线玩家 ' + this._coopPeers.length + ' 人 · 你 ' + this._selfNick());
    const readyN = c.guestIds.filter((id) => c.isReady(id)).length;
    const guestN = c.guestIds.length;
    ui.coopGuide.textContent = !c.inRoom
      ? '步骤：① 点「创建房间」 → ② 在下方在线玩家点「邀请」（或把你的 ID 发给好友让他邀请你） → ③ 就绪后由房主点「开始联机」（直连失败自动改走服务器转发）。'
      : (c.isHost
        ? (guestN === 0
          ? '房间已创建，等待好友加入；可点下方「邀请」，或把你的 ID 发给好友让他邀请你。'
          : (readyN < guestN
            ? '已邀请 ' + guestN + ' 人，已就绪 ' + readyN + '/' + guestN + '；等全员「直连已通」或「服务器转发」后再点「开始联机」。'
            : '全员已就绪 ' + readyN + '/' + guestN + (relayN ? '（含 ' + relayN + ' 人服务器转发）' : '（P2P 直连）') + '，点「开始联机」即可一起开打。'))
        : '已加入房间，等待房主点「开始联机」；届时会自动进入对局，无需再点其他按钮。');
    ui.coopRoom.innerHTML = '';
    if (c.inRoom) {
      ui.coopRoom.appendChild(h('div', 'lv-zmeta', '', '房间码 ' + c.room));
      for (const id of c.members) {
        const ps = c.peerState(id);
        const st = id === c.selfId ? '本人 ' + this._selfNick() : (ps === 'open' ? '直连已通' : (ps === 'relay' ? '服务器转发' : '握手中…'));
        ui.coopRoom.appendChild(h('div', 'lv-zblurb', '', '· ' + this._coopName(id) + '（' + st + '）'));
      }
    } else {
      ui.coopRoom.appendChild(h('div', 'lv-zblurb', '', '创建房间后，可从下方在线列表邀请好友；也可让好友把你的 ID 发给他直接邀请。'));
    }
    ui.coopInvites.innerHTML = '';
    for (const inv of c.invites) {
      const row = h('div', 'lv-row', 'gap:6px;');
      row.appendChild(h('span', 'lv-zmeta', '', '房主 ' + this._coopName(inv.host, inv.hostName) + ' 邀请你（房间 ' + inv.room + '）'));
      const ok = h('button', 'kui-btn kui-btn--primary', 'padding:0 10px;min-height:28px;font-size:12px;', '加入');
      const no = h('button', 'kui-btn kui-btn--grey', 'padding:0 10px;min-height:28px;font-size:12px;', '拒绝');
      ok.type = 'button'; no.type = 'button';
      ok.addEventListener('click', () => c.acceptInvite(inv));
      no.addEventListener('click', () => c.declineInvite(inv));
      row.appendChild(ok); row.appendChild(no);
      ui.coopInvites.appendChild(row);
    }
    ui.coopList.innerHTML = '';
    const candidates = this._coopPeers.filter((id) => id !== c.selfId);
    if (!candidates.length) ui.coopList.appendChild(h('div', 'lv-soft', '', '大厅暂无其他在线玩家，可让好友在另一个窗口登录后刷新此列表。'));
    for (const id of candidates) {
      const info = this._coopPeerInfo[id] || {};
      const row = h('div', 'lv-row', 'justify-content:space-between;margin-bottom:4px;');
      const label = h('span', '', /^#[0-9a-fA-F]{6}$/.test(info.color || '') ? ('color:' + info.color) : '', this._coopName(id));
      row.appendChild(label);
      const b = h('button', 'kui-btn kui-btn--grey', 'padding:0 10px;min-height:26px;font-size:12px;', '邀请');
      b.type = 'button';
      b.disabled = !c.isHost || c.members.includes(id);
      b.addEventListener('click', () => { c.setPeerName(id, this._coopName(id)); c.invite(id); });
      row.appendChild(b);
      ui.coopList.appendChild(row);
    }
    ui.btnCoopCreate.style.display = c.inRoom ? 'none' : '';
    ui.btnCoopStart.style.display = c.isHost ? '' : 'none';
    ui.btnCoopStart.disabled = guestN === 0 || readyN < guestN;
    ui.btnCoopLeave.style.display = c.inRoom ? '' : 'none';
    // 直连打通即自动进入「选择场景」界面，无需再点开始联机
    if (c.inRoom && readyN >= 1 && !this._coopAutoSelect && this.state === STATE.MENU) {
      this._coopEnterSelect();
    }
  }

  _coopEnterSelect() {
    const c = this.coop;
    if (!c || !c.inRoom) return;
    this.coopMode = c.isHost ? 'host' : 'guest';
    this._coopAutoSelect = true;
    this._refreshMenu();
    this._showLayer('menu');
    this._toast(c.isHost ? '联机已接通 · 选择地块与模式后点「开始联机」' : '已连接房主 · 等待房主选择并开始', 2400);
  }

  _coopSendPick() {
    if (!this.coopMode || !this.coop || !this.coop.inRoom) return;
    this.coop.broadcastCtl({ k: 'pick', zoneId: this.zoneId, modeId: this.modeId });
  }

  _coopCidMap() {
    const c = this.coop;
    const map = {};
    if (!c) return map;
    let n = 1;
    for (const id of c.members) map[id] = n++;
    return map;
  }

  async _coopStartGame() {
    const c = this.coop;
    if (!c || !c.isHost) return;
    const guestN = c.guestIds.length;
    const readyN = c.guestIds.filter((id) => c.isReady(id)).length;
    if (guestN === 0) { this._toast('还没有好友加入房间', 1600); return; }
    if (readyN < guestN) { this._toast('等所有好友「直连已通」或「服务器转发」后再开始', 2000); return; }
    this._coopSendPick();
    if (!this.world || !this.worldReady || this.world.zone.id !== this.zoneId) {
      const ok = await this._loadZone(this.zoneId);
      if (!ok || !this.active || !this.coop || !this.coop.inRoom) return;
    }
    if (!this.world || !this.worldReady) {
      this._toast('场景未就绪，联机开局取消；请重选地块后重试', 2600);
      return;
    }
    const cidMap = this._coopCidMap();
    c.startGame({
      zoneId: this.zoneId, modeId: this.modeId, quality: this.cfg.quality,
      cids: cidMap, members: c.members.slice(),
    });
    this.coopMode = 'host';
    this._coopCid = cidMap[c.selfId] || 1;
    this._coopFxQueue = [];
    this._coopCards = new Map();
    for (let cid = 1; cid <= Math.max(1, c.members.length); cid++) this._coopCards.set(cid, { on: true, open: true });
    this._clearRemotePlayers();
    this._startRun();
    this._toast('联机已开始 · 房主权威', 2000);
  }

  async _coopEnterRun(cfg, role) {
    if (!cfg || !this.coop) return;
    this.coopMode = role;
    this._coopCid = (cfg.cids && cfg.cids[this.coop.selfId]) || 2;
    this.modeId = cfg.modeId || MODES[0].id;
    this.cfg.quality = cfg.quality || this.cfg.quality;
    this._saveCfg();
    this._applyQuality();
    this._coopFxQueue = [];
    this._coopCardVeil = false;
    this._clearRemotePlayers();
    if (!this.world || !this.worldReady || this.world.zone.id !== cfg.zoneId) {
      const ok = await this._loadZone(cfg.zoneId);
      if (!ok || !this.active || !this.coop || !this.coop.inRoom) return;
    }
    if (!this.world || !this.worldReady) {
      this._toast('场景未就绪，等待房主重开或重选地块', 2400);
      return;
    }
    this._startRun();
    this._toast('已加入联机 · 房主同步怪群', 2000);
  }

  _coopOnPeerLeave() {
    for (const [cid, rp] of this._coopGuests) {
      if (rp.netId && this.coop && !this.coop.members.includes(rp.netId)) {
        this._removeRemotePlayer(cid);
      }
    }
    if (this.state === STATE.PLAYING && this.coopMode === 'guest' && !this.coop.inRoom) {
      this._backToMenu();
      this._toast('房主已解散房间', 2000);
    }
    if (this.coopMode === 'host') {
      const total = Math.max(1, this.coop.members.length);
      for (const cid of [...this._coopCards.keys()]) if (cid > total) this._coopCards.delete(cid);
      this._coopCardGate();
    }
    this._refreshCoop();
  }

  _coopExit() {
    this.coopMode = '';
    this._coopAutoSelect = false;
    this._coopEntering = false;
    this._coopCardVeil = false;
    this._coopCards.clear();
    this._coopFxQueue = [];
    this._clearRemotePlayers();
    if (this.coop && this.coop.inRoom) this.coop.leaveRoom();
  }

  _coopCtl(from, m) {
    if (!m) return;
    if (m.k === 'pick') {
      this.zoneId = m.zoneId || this.zoneId;
      this.modeId = m.modeId || this.modeId;
      this._refreshMenu();
      this._toast('房友已选择：' + (ZONES.find((z) => z.id === this.zoneId) || ZONES[0]).name + ' · ' + this._mode().name, 1500);
    } else if (m.k === 'snap') this._coopApplySnapshot(m);
    else if (m.k === 'evt') this._coopEvent(m.e);
    else if (m.k === 'fx' && Array.isArray(m.a)) {
      if (this.coopMode === 'guest') for (const a of m.a) this._coopApplyFx(a);
    } else if (m.k === 'pause') {
      if (this.coopMode === 'guest') {
        if (m.on) { if (this.state === STATE.PLAYING) this._pause(true); }
        else { if (this.state === STATE.PAUSED && !this._coopCardVeil) this._resume(false, true); }
      }
    } else if (m.k === 'pauseReq') {
      if (this.coopMode === 'host') {
        if (m.on) { if (this.state === STATE.PLAYING) this._pause(true); }
        else { if (this.state === STATE.PAUSED && !this._coopCardVeil) this._resume(false, true); }
      }
    } else if (m.k === 'card') {
      if (this.coopMode === 'host') {
        const cid = Number(m.c) || 0;
        if (cid) {
          this._coopCards.set(cid, { on: !!m.on, open: !!m.open });
          this._coopCardGate();
        }
      }
    } else if (m.k === 'waitcard') {
      if (this.coopMode === 'guest') {
        if (m.on) {
          if (this.state === STATE.PLAYING) {
            this._pause(true);
            this.state = STATE.WAITCARD;
            this._coopCardVeil = true;
            this._showLayer('pause');
            this.ui.pauseSub.textContent = '联机 · 等待队友完成卡牌选择（' + (m.d || 0) + '/' + (m.t || 2) + ' 已就绪）';
          }
        } else if (this.state === STATE.WAITCARD) {
          this._coopCardVeil = false;
          this._showLayer('');
          this.state = STATE.PLAYING;
          this._lastFrame = performance.now();
          if (!this.isCoarse) this._lockPointer();
        }
      }
    } else if (m.k === 'end') {
      if (this.state === STATE.PLAYING || this.state === STATE.ENDING) this._openEnd(!!m.win);
    } else if (m.k === 'wave') {
      if (this.state === STATE.PLAYING) this._toast(m.text || ('第 ' + (m.idx + 1) + ' 波'), 1800);
    }
  }

  _coopFast(from, m) {
    if (!m || !this.coop) return;
    if (m.k === 'input') this._coopGuestInput(m);
    else if (m.k === 'snap') this._coopApplySnapshot(m);
    else if (m.k === 'evt') this._coopEvent(m.e);
    else if (m.k === 'fx' && Array.isArray(m.a)) {
      if (this.coopMode === 'guest') for (const a of m.a) this._coopApplyFx(a);
    }
  }

  // ---- 主机特效广播：包装 VFX，把关键特效批量压缩后经可靠通道同步给客机 ----
  _coopWrapVfx(vfx) {
    if (!vfx) return vfx;
    const hexOf = (c) => {
      if (typeof c === 'number') return c;
      if (Array.isArray(c)) {
        const f = (v) => Math.max(0, Math.min(255, Math.round((v || 0) * 255)));
        return (f(c[0]) << 16) | (f(c[1]) << 8) | f(c[2]);
      }
      return 0xffffff;
    };
    const rgbOf = (c) => {
      if (Array.isArray(c)) return [r2(c[0]), r2(c[1]), r2(c[2])];
      const h = typeof c === 'number' ? c : 0xffffff;
      return [r2(((h >> 16) & 255) / 255), r2(((h >> 8) & 255) / 255), r2((h & 255) / 255)];
    };
    const r1 = (v) => Math.round((v || 0) * 10) / 10;
    const r2 = (v) => Math.round((v || 0) * 100) / 100;
    const wrap = (name, build) => {
      const orig = vfx[name] && vfx[name].bind(vfx);
      if (!orig) return;
      vfx[name] = (...args) => { this._coopFxPush(build(args)); return orig(...args); };
    };
    wrap('burst', (a) => ['b', r1(a[0]), r1(a[1]), r1(a[2]), rgbOf(a[3]), a[4] | 0, r1(a[5]), r2(a[6]), r2(a[7])]);
    wrap('puff', (a) => ['p', r1(a[0]), r1(a[1]), r1(a[2]), rgbOf(a[3]), a[4] | 0, r2(a[5]), r2(a[6])]);
    wrap('shockwave', (a) => ['s', r1(a[0]), r1(a[1]), r1(a[2]), r1(a[3]), hexOf(a[4]), r2(a[5]), r2(a[6])]);
    wrap('spawnMark', (a) => ['m', r1(a[0]), r1(a[1]), r2(a[2]), r2(a[3]), hexOf(a[4])]);
    return vfx;
  }

  _coopFxPush(e) {
    if (!e || this.coopMode !== 'host' || !this.coop || !this.coop.isHost || !this.coop.guestIds.length) return;
    if (this.state !== STATE.PLAYING && this.state !== STATE.ENDING) return;
    if (this._coopFxQueue.length < 48) this._coopFxQueue.push(e);
  }

  _coopFlushFx() {
    const q = this._coopFxQueue;
    if (!q || !q.length) return;
    this._coopFxQueue = [];
    if (this.coop && this.coop.isHost && this.coop.guestIds.length) this.coop.broadcastCtl({ k: 'fx', a: q });
  }

  _coopApplyFx(a) {
    const w = this.world;
    if (!w || !w.vfx || !a || !a.length) return;
    const t = a[0];
    if (t === 'b') w.vfx.burst(a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8]);
    else if (t === 'p') w.vfx.puff(a[1], a[2], a[3], a[4], a[5], a[6], a[7]);
    else if (t === 's') w.vfx.shockwave(a[1], a[2], a[3], a[4], a[5], a[6], a[7]);
    else if (t === 'm') w.vfx.spawnMark(a[1], a[2], a[3], a[4], a[5]);
    else if (t === 'n') this._spawnDamageNumber(a[1], a[2], a[3], String(a[4]), a[5] || '');
  }

  // ---- 联机卡牌门控：任意人正在选卡（含开局 15 张）时全员冻结，全部选完才继续 ----
  _coopCardState(on, open) {
    if (!this.coopMode || !this.coop || !this.coop.inRoom) return;
    if (this.coopMode === 'host') {
      this._coopCards.set(1, { on: !!on, open: !!open });
      this._coopCardGate();
    } else {
      this.coop.broadcastCtl({ k: 'card', c: this._coopCid || 2, on: !!on, open: !!open });
    }
  }

  _coopCardGate() {
    if (this.coopMode !== 'host' || !this.coop) return;
    const total = Math.max(1, this.coop.members.length);
    let waiting = 0;
    for (let cid = 1; cid <= total; cid++) {
      const st = this._coopCards.get(cid);
      if (!st || st.on || st.open) waiting++;
    }
    const txt = '联机 · 等待队友完成卡牌选择（' + (total - waiting) + '/' + total + ' 已就绪）';
    if (waiting > 0) {
      if (this.state === STATE.PLAYING) {
        this._pause(true);
        this.state = STATE.WAITCARD;
        this._coopCardVeil = true;
        this._showLayer('pause');
        this.ui.pauseSub.textContent = txt;
        this.coop.broadcastCtl({ k: 'waitcard', on: true, d: total - waiting, t: total });
      } else if (this.state === STATE.WAITCARD || (this.state === STATE.PAUSED && this._coopCardVeil)) {
        this.state = STATE.WAITCARD;
        this.ui.pauseSub.textContent = txt;
        this.coop.broadcastCtl({ k: 'waitcard', on: true, d: total - waiting, t: total });
      }
    } else if (this.state === STATE.WAITCARD || (this.state === STATE.PAUSED && this._coopCardVeil)) {
      this._coopCardVeil = false;
      this._showLayer('');
      this.state = STATE.PLAYING;
      this._lastFrame = performance.now();
      if (!this.isCoarse) this._lockPointer();
      this.coop.broadcastCtl({ k: 'waitcard', on: false });
    }
  }

  _coopGrantXp(v) {
    if (!v) return;
    this._addXp(v);
    if (this.coopMode === 'host' && this.coop && this.coop.isHost && this.coop.guestIds.length) {
      this.coop.broadcastCtl({ k: 'evt', e: { k: 'xp', v } });
    }
  }

  // 主机：接收客机输入并驱动远端玩家火力
  _coopGuestInput(m) {
    if (!this.coop || !this.coop.isHost || this.state !== STATE.PLAYING) return;
    const cid = Number(m.c) || 0;
    if (!cid || cid === (this._coopCid || 1)) return;
    let rp = this._coopGuests.get(cid);
    if (!rp) {
      const netId = this.coop.members[cid - 1] || '';
      if (!netId) return;
      rp = this._makeRemotePlayer(cid, netId);
      this._coopGuests.set(cid, rp);
    }
    rp.x = m.x; rp.y = m.y; rp.z = m.z;
    rp.yaw = m.yw || 0; rp.pitch = m.pt || 0;
    rp.hp = m.hp; rp.maxHp = m.maxHp;
    rp.dmgMul = m.dm || 1;
    rp.weapon = m.w || 'chalk';
    rp.reloading = !!m.rl; rp.ammo = m.am; rp.magSize = m.ms;
    rp.lastT = performance.now();
    this._syncRemoteModel(rp);
    // 开火：按客机视角在主机权威世界里做 hitscan（换弹中不开火）
    if (m.f && !m.rl && (m.seq || 0) > rp.seq && this.world) {
      rp.seq = m.seq || 0;
      const eye = this._v1.set(rp.x, rp.y + PLAYER_DEF.eye, rp.z);
      const sy = Math.sin(rp.yaw), cy = Math.cos(rp.yaw), sp = Math.sin(rp.pitch), cp = Math.cos(rp.pitch);
      const dir = this._v2.set(-sy * cp, sp, -cy * cp).normalize();
      const hit = this._castHitscan(eye, dir, null, { dmgMul: rp.dmgMul, source: cid, silent: true });
      if (hit) this.world.vfx.burst(hit.x, hit.y, hit.z, [0.55, 0.95, 1], 5, 2.5, 0.25, 0.22);
      this.world.vfx.burst(rp.x + dir.x * 0.7, rp.y - 0.15, rp.z + dir.z * 0.7, [1, 0.92, 0.55], 4, 2.2, 0.18, 0.16);
    }
    // 技能：客机按键，主机代为释放
    if (m.sk && (m.sseq || 0) > rp.sseq) {
      rp.sseq = m.sseq || 0;
      const old = { x: this.P.pos.x, y: this.P.pos.y, z: this.P.pos.z, yaw: this.P.yaw, pitch: this.P.pitch };
      this.P.pos.x = rp.x; this.P.pos.y = rp.y; this.P.pos.z = rp.z;
      this.P.yaw = rp.yaw; this.P.pitch = rp.pitch;
      const prevLv = this.P.skillLv[m.sk] || 0;
      this.P.skillLv[m.sk] = Math.max(1, this.P.skillLv[m.sk] || 1);
      try { this._castSkill(m.sk, false); } catch { /* ignore */ }
      if (!prevLv) delete this.P.skillLv[m.sk];
      this.P.pos.x = old.x; this.P.pos.y = old.y; this.P.pos.z = old.z;
      this.P.yaw = old.yaw; this.P.pitch = old.pitch;
    }
    this._removeDeadRemotes();
  }

  _coopBroadcastCtl(m) {
    if (this.coop && this.coop.isHost) this.coop.broadcastCtl(m);
  }

  _coopEvent(e) {
    if (!e) return;
    const w = this.world;
    if (e.k === 'xp') {
      this._addXp(e.v || 0);
    } else if (e.k === 'kill') {
      if (w && w.vfx) {
        w.vfx.burst(e.x, 1.0, e.z, [0.9, 0.75, 0.4], 8, 3.5, 0.35, 0.35);
        w.vfx.shockwave(e.x, 0.3, e.z, 1.8, 0xffd84a, 0.25, 0.3);
      }
    } else if (e.k === 'hurt' && e.v > 0 && this.coopMode === 'guest') {
      this._hurtPlayer(e.v, 0, 0);
    } else if (e.k === 'blast') {
      if (w && w.vfx) {
        w.vfx.shockwave(e.x, 0.3, e.z, e.r || 5, 0xff5a7a, 0.45, 0.4);
        w.vfx.burst(e.x, 1.0, e.z, [1, 0.45, 0.4], 12, 5, 0.4, 0.4);
      }
    } else if (e.k === 'mark') {
      if (w && w.vfx) w.vfx.spawnMark(e.x, e.z, e.t || 1.0, e.r || 3, 0xff5a7a);
    } else if (e.k === 'wave') {
      this._toast(e.text || ('第 ' + ((e.idx || 0) + 1) + ' 波'), 1800);
      sfx('warn');
    } else if (e.k === 'boss') {
      this.ui.bossWrap.classList.add('is-enraged');
      this._toast('广播器进入暴走', 1800);
    } else if (e.k === 'num') {
      this._spawnDamageNumber(e.x, e.y, e.z, String(e.t), e.c || '');
    }
  }

  // 远端队友：直接用主站真实玩家模型（骨骼动画 / 名牌 / 血条 / 皮肤），不再用占位胶囊
  _makeRemotePlayer(cid, netId) {
    const w = this.world;
    if (!w) return null;
    const hue = ((cid * 71) % 360) / 360;
    const col = new THREE.Color().setHSL(hue, 0.72, 0.62);
    const nick = (this.coop && netId) ? this.coop.peerName(netId, '玩家' + cid) : ('玩家' + cid);
    const gender = cid % 2 === 0 ? 'girl' : 'boy';
    const g = createPlayerModel(nick, gender, '#' + col.getHexString());
    setNameTagsVisible(true);
    setHealthBarsVisible(true);
    w.scene.add(g);
    return { cid, netId, x: 0, y: 1.3, z: 0, yaw: 0, pitch: 0, hp: 100, maxHp: 100, dmgMul: 1,
      weapon: 'chalk', seq: 0, sseq: 0, lastT: performance.now(), model: g, name: nick };
  }

  _syncRemoteModel(rp) {
    if (!rp || !rp.model) return;
    if (rp.netId && this.coop) {
      const nick = this.coop.peerName(rp.netId, '');
      if (nick && nick !== rp.name) {
        rp.name = nick;
        const col = new THREE.Color().setHSL((((rp.cid * 71) % 360) / 360), 0.72, 0.62);
        updateNameTag(rp.model, nick, '#' + col.getHexString());
      }
    }
    rp.model.position.set(rp.x, rp.y - PLAYER_DEF.radius, rp.z);
    rp.model.rotation.y = rp.yaw;
    setHealthBar(rp.model, rp.hp, rp.maxHp);
    setHeldItem(rp.model, '', rp.weapon === 'grenade' ? '雾榴弹' : '粉笔');
  }

  _removeRemotePlayer(cid) {
    const rp = this._coopGuests.get(cid);
    if (!rp) return;
    if (rp.model && rp.model.parent) rp.model.parent.remove(rp.model);
    this._coopGuests.delete(cid);
  }

  _clearRemotePlayers() {
    for (const cid of [...this._coopGuests.keys()]) this._removeRemotePlayer(cid);
    if (this._coopMonMap) {
      for (const e of this._coopMonMap.values()) this._coopReleaseEnemy(e);
      this._coopMonMap.clear();
    }
  }

  _removeDeadRemotes() {
    if (this.state !== STATE.PLAYING) return;
    const now = performance.now();
    for (const [cid, rp] of this._coopGuests) {
      const cs = this._coopCards.get(cid);
      if (cs && (cs.on || cs.open)) continue;
      if (now - rp.lastT > 6000) this._removeRemotePlayer(cid);
    }
  }

  // 主机：20Hz 广播压缩快照（怪物 / 敌弹 / 经验球 / 玩家 / 波次）
  // light=true：可靠通道低频兜底，只带实体与波次，防 fast 通道未就绪时客机全黑
  _coopSendSnapshot(light) {
    const c = this.coop;
    if (!c || !c.isHost || this.state !== STATE.PLAYING) return;
    const G = this.G, P = this.P, m = this._mode();
    const cidMap = this._coopCidMap();
    const ens = [];
    for (const e of this.enemies) {
      if (e.dead) continue;
      ens.push([e.cid || 0, e.type, Math.round(e.x * 10) / 10, Math.round(e.z * 10) / 10,
        Math.round(e.hp), Math.round(e.maxHp), e.scale, e.elite ? ELITE_IDS.indexOf(e.elite.id) : -1,
        Math.round(e.shieldHp || 0), e.shieldOn ? 1 : 0, e.enraged ? 1 : 0,
        Math.round((e.coreA || 0) * 100) / 100, Math.round((e.overloadT || 0) * 10) / 10]);
    }
    const pls = [[this._coopCid || 1, Math.round(P.pos.x * 100) / 100, Math.round(P.pos.y * 100) / 100,
      Math.round(P.pos.z * 100) / 100, Math.round(P.yaw * 100) / 100, Math.round(P.pitch * 100) / 100,
      Math.round(P.hp), Math.round(P.maxHp), P.level, P.weapon, P.ammo]];
    for (const rp of this._coopGuests.values()) {
      pls.push([rp.cid, Math.round(rp.x * 100) / 100, Math.round(rp.y * 100) / 100, Math.round(rp.z * 100) / 100,
        Math.round(rp.yaw * 100) / 100, Math.round(rp.pitch * 100) / 100, Math.round(rp.hp), Math.round(rp.maxHp),
        (cidMap && cidMap[rp.netId]) || rp.cid, rp.weapon, 0]);
    }
    const boss = G.boss && !G.boss.dead ? [Math.round(G.boss.hp), Math.round(G.boss.maxHp), G.boss.enraged ? 1 : 0] : null;
    const snap = {
      k: 'snap', w: G.waveIdx, t: Math.round(G.time * 10) / 10, kk: G.kills,
      tl: m.timeLimit ? Math.max(0, Math.round((m.timeLimit - G.time) * 10) / 10) : 0,
      dyn: Math.round((G.dynHpK || 1) * 100) / 100, boss,
      e: ens, pl: pls,
    };
    if (!light) {
      const prs = [];
      for (const p of this.projectiles) {
        prs.push([Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, Math.round(p.z * 10) / 10,
          Math.round(p.vx * 10) / 10, Math.round(p.vy * 10) / 10, Math.round(p.vz * 10) / 10, p.color, Math.round(p.dmg), p.homing || 0]);
      }
      const orbs = [];
      for (const o of this.orbs) orbs.push([Math.round(o.x * 10) / 10, Math.round(o.z * 10) / 10, Math.round(o.val)]);
      snap.p = prs;
      snap.o = orbs;
      c.broadcastFast(snap);
    } else {
      c.broadcastCtl(snap);
    }
  }

  _coopReleaseEnemy(e) {
    const i = this.enemies.indexOf(e);
    if (i >= 0) this.enemies.splice(i, 1);
    e.dead = true;
    e.root.visible = false;
    if (e.root.parent) e.root.parent.remove(e.root);
    if (e._shieldMesh && e._shieldMesh.parent) e._shieldMesh.parent.remove(e._shieldMesh);
    e._shieldMesh = null;
    if (e.coreMesh && e.coreMesh.parent) e.coreMesh.parent.remove(e.coreMesh);
    e.coreMesh = null;
    if (this.pools[e.type]) this.pools[e.type].push(e.mon);
  }

  // 客机：应用主机快照，复用本地怪物 / 弹幕渲染，不跑本地 AI 与波次
  _coopApplySnapshot(s) {
    if (!s || this.coopMode !== 'guest' || this.state !== STATE.PLAYING) return;
    const G = this.G;
    G.waveIdx = s.w; G.time = s.t; G.kills = s.kk !== undefined ? s.kk : (s.k || 0); G.dynHpK = s.dyn || 1;
    this._coopTimeLimit = s.tl || 0;
    const seen = new Set();
    const map = this._coopMonMap || (this._coopMonMap = new Map());
    for (const a of (s.e || [])) {
      const cid = a[0], type = a[1];
      if (!MONSTERS[type]) continue;
      seen.add(cid);
      let e = map.get(cid);
      if (!e || e.dead || e.type !== type) {
        if (e) this._coopReleaseEnemy(e);
        e = this._spawnEnemy(type, a[2], a[3], { spawnT: 0, noElite: true, silent: true, noCore: true });
        if (!e) continue;
        e.cid = cid;
        map.set(cid, e);
      }
      const elite = a[7] >= 0 ? ELITES[ELITE_IDS[a[7]]] : null;
      e.elite = elite;
      e.x = a[2]; e.z = a[3]; e.hp = a[4]; e.maxHp = a[5]; e.scale = a[6];
      e.shieldHp = a[8]; e.shieldOn = !!a[9]; e.enraged = !!a[10];
      e.coreA = a[11] || 0; e.overloadT = a[12] || 0;
      e.mon.root.position.set(e.x, 0, e.z);
      e.mon.root.scale.setScalar(e.scale * (e.spawnT > 0 ? 0.2 + 0.8 * (1 - e.spawnT) : 1));
      e.mon.phase = G.time * 2 + cid;
      if (e.coreMesh) {
        const rad = e.radius * 0.92;
        e.coreMesh.position.set(e.x + Math.cos(e.coreA) * rad, 2.6, e.z + Math.sin(e.coreA) * rad);
        e.coreMesh.material.color.setHex(e.overloadT > 0 ? 0xfff08a : 0xffc93c);
      }
      if (e._shieldMesh) e._shieldMesh.visible = e.shieldOn;
    }
    for (const [cid, e] of map) if (!seen.has(cid)) { this._coopReleaseEnemy(e); map.delete(cid); }
    G.boss = null;
    for (const e of this.enemies) if (e.def.boss) { G.boss = e; break; }
    if (G.boss) {
      if (s.boss) { G.boss.hp = s.boss[0]; G.boss.maxHp = s.boss[1]; G.boss.enraged = !!s.boss[2]; }
      this.ui.bossWrap.style.display = 'block';
      this.ui.bossWrap.classList.toggle('is-enraged', !!G.boss.enraged);
      this._updateBossBar();
    } else {
      this.ui.bossWrap.style.display = 'none';
    }
    // 敌弹：复用现有网格池，按快照重建位置（可靠通道兜底快照不带弹幕时保留现有）
    if (s.p) {
      while (this.projectiles.length) this._releaseProj(this.projectiles.length - 1);
      for (const p of s.p) this._fireEnemyProj(p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8]);
    }
    // 经验球：只作视觉，经验由主机的 xp 事件直发
    if (s.o) {
      while (this.orbs.length) this._releaseOrb(this.orbs.length - 1);
      for (const o of s.o) this._spawnOrb(o[0], o[1], o[2]);
    }
    // 队友模型（主机快照里的 pl 包含全部人，跳过自己）
    const plSeen = new Set();
    for (const a of (s.pl || [])) {
      const cid = a[0];
      if (cid === (this._coopCid || 2)) continue;
      plSeen.add(cid);
      let rp = this._coopGuests.get(cid);
      if (!rp) { rp = this._makeRemotePlayer(cid, cid === 1 ? this.coop.host : ''); if (rp) this._coopGuests.set(cid, rp); }
      if (rp && rp.model) {
        rp.x = a[1]; rp.y = a[2]; rp.z = a[3]; rp.yaw = a[4]; rp.pitch = a[5];
        rp.hp = a[6]; rp.maxHp = a[7];
        rp.weapon = a[9] || rp.weapon;
        this._syncRemoteModel(rp);
      }
    }
    for (const cid of [...this._coopGuests.keys()]) if (!plSeen.has(cid)) this._removeRemotePlayer(cid);
  }

  // 客机：20Hz 上报输入与开火序号
  _coopSendInput(dt) {
    if (!this.coop || !this.coop.isGuest || this.state !== STATE.PLAYING) return;
    const P = this.P, G = this.G;
    let fire = false;
    const nowMs = performance.now();
    if ((this.mouseFire || this.touchFire) && !P.reloading && P.ammo > 0 && nowMs >= (this._coopNextShot || 0)) {
      this._coopNextShot = nowMs + 1000 / P.fireRate;
      P.ammo--;
      P.recoil = Math.min(1, (P.recoil || 0) + 0.45);
      G.recoil = Math.min(1, (G.recoil || 0) + 0.45);
      G.shake = Math.max(G.shake, 0.08);
      sfx('shot');
      this._coopFireSeq = (this._coopFireSeq || 0) + 1;
      fire = true;
      if (P.ammo <= 0) this._startReload(true);
    }
    const sk = this._coopSkillSend || '';
    this._coopSkillSend = '';
    if (sk) this._coopSkillSeq = (this._coopSkillSeq || 0) + 1;
    this.coop.broadcastFast({
      k: 'input', c: this._coopCid || 2,
      x: Math.round(P.pos.x * 100) / 100, y: Math.round(P.pos.y * 100) / 100, z: Math.round(P.pos.z * 100) / 100,
      yw: Math.round(P.yaw * 100) / 100, pt: Math.round(P.pitch * 100) / 100,
      hp: Math.round(P.hp), maxHp: Math.round(P.maxHp), dm: P.damageMul, w: P.weapon,
      rl: P.reloading ? 1 : 0, am: P.ammo, ms: P.magSize,
      f: fire, seq: this._coopFireSeq || 0, sk, sseq: this._coopSkillSeq || 0,
    });
    this._coopHazardCheck(dt);
  }

  // 客机：用主机同步来的怪 / 弹做本地受击判定，保证真实生存压力
  _coopHazardCheck(dt) {
    const P = this.P;
    if (P.hurtIframe > 0 || P.godT > 0) return;
    this._coopHurtCd = Math.max(0, (this._coopHurtCd || 0) - dt);
    if (this._coopHurtCd > 0) return;
    for (const e of this.enemies) {
      if (!e.def || e.dead) continue;
      const reach = (e.radius || 0.6) + (e.def.meleeRange || 1.3);
      if (Math.hypot(P.pos.x - e.x, P.pos.z - e.z) <= reach) {
        this._hurtPlayer((e.def.dmg || 8) * 0.65, 0, 0);
        this._coopHurtCd = 0.5;
        return;
      }
    }
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      if (Math.hypot(P.pos.x - p.x, P.pos.z - p.z) <= 0.7 && Math.abs(P.pos.y - p.y) <= 1.3) {
        this._hurtPlayer((p.dmg || 8) * 0.65, 0, 0);
        this._releaseProj(i);
        this._coopHurtCd = 0.4;
        return;
      }
    }
  }

  _coopHostTick(dt) {
    if (!this.coop || !this.coop.isHost || this.state !== STATE.PLAYING) return;
    this._coopFlushFx();
    this._coopSnapT += dt;
    if (this._coopSnapT >= 0.05) {
      this._coopSnapT = 0;
      this._coopSendSnapshot();
    }
    this._coopSnapCtlT = (this._coopSnapCtlT || 0) + dt;
    if (this._coopSnapCtlT >= 0.8) {
      this._coopSnapCtlT = 0;
      this._coopSendSnapshot(true);
    }
  }

  // ---------------------------------------------------------------------------
  // 场景加载 / 卸载
  // ---------------------------------------------------------------------------
  async _onEnterClick() {
    if (this.coopMode === 'host') { await this._coopStartGame(); return; }
    if (this.coopMode === 'guest') { this._toast('等待房主点「开始联机」', 1600); return; }
    const zoneId = this.zoneId;
    if (this.world && this.worldReady && this.world.zone.id === zoneId && this.state === STATE.MENU) {
      // 同一块地已经建好（从结算/暂停退回来的）→ 直接回准备页，不重复加载
      this._resetRun(true);
      this.state = STATE.READY;
      this._refreshReady();
      this._showLayer('ready');
      return;
    }
    await this._loadZone(zoneId);
  }

  // 超大课桌平面：整张巨桌占满中央，广播器固定在正中，桌沿外是怪群聚集的环形外场
  _buildDeskHall(scene, zone, world) {
    const g = new THREE.Group();
    g.name = 'lost-deskhall';
    scene.add(g);
    const woodTex = (() => {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 256;
      const cx = cv.getContext('2d');
      cx.fillStyle = '#6e4c2e';
      cx.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 96; i++) {
        cx.fillStyle = i % 3 === 0 ? 'rgba(255,215,160,.07)' : 'rgba(36,20,10,.11)';
        cx.fillRect(0, i * 2.7, 256, 1.5);
      }
      cx.strokeStyle = 'rgba(24,14,8,.34)';
      cx.lineWidth = 2;
      for (let k = 1; k < 4; k++) {
        cx.beginPath(); cx.moveTo(k * 64, 0); cx.lineTo(k * 64, 256); cx.stroke();
      }
      const tx = new THREE.CanvasTexture(cv);
      tx.wrapS = tx.wrapT = THREE.RepeatWrapping;
      tx.repeat.set(7, 7);
      return tx;
    })();
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x191c28, roughness: 0.94, metalness: 0.06 });
    const deskMat = new THREE.MeshStandardMaterial({ map: woodTex, color: 0xa07a4e, roughness: 0.86 });
    const wood = new THREE.MeshStandardMaterial({ color: 0x8a6238, roughness: 0.82 });
    const metal = new THREE.MeshStandardMaterial({ color: 0x414856, roughness: 0.65, metalness: 0.5 });
    const paper = new THREE.MeshStandardMaterial({ color: 0xd9d2bd, roughness: 0.95 });
    const glow = new THREE.MeshBasicMaterial({ color: 0xffc93c, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
    // 拉开各层高度，避免与全局地面(y=0)或桌面顶面(y=0)共面 z-fighting 闪烁
    if (world.ground) world.ground.position.y = -0.32;
    // 外场地面（怪群在外围环带聚集）
    const outer = new THREE.Mesh(new THREE.CircleGeometry(zone.r + 3, 64), floorMat);
    outer.rotation.x = -Math.PI / 2; outer.position.set(zone.x, -0.20, zone.z);
    outer.receiveShadow = true;
    g.add(outer);
    // 超巨型课桌桌面：88×88 平面，桌沿包金属边
    const half = 44;
    const table = new THREE.Mesh(new THREE.BoxGeometry(half * 2, 0.24, half * 2), deskMat);
    table.position.set(zone.x, -0.12, zone.z);
    table.receiveShadow = true;
    g.add(table);
    const edgeMat = new THREE.MeshStandardMaterial({ color: 0x303744, roughness: 0.55, metalness: 0.6 });
    for (const [ex, ez, w, d] of [[0, -half, half * 2 + 1.2, 1.2], [0, half, half * 2 + 1.2, 1.2], [-half, 0, 1.2, half * 2], [half, 0, 1.2, half * 2]]) {
      const ed = new THREE.Mesh(new THREE.BoxGeometry(w, 0.42, d), edgeMat);
      ed.position.set(zone.x + ex, 0.06, zone.z + ez);
      g.add(ed);
    }
    // 桌沿刻度线，强化「一整张课桌」的尺度感
    const tickMat = new THREE.MeshBasicMaterial({ color: 0x2b1d12, transparent: true, opacity: 0.45 });
    for (let i = -20; i <= 20; i++) {
      const len = i % 5 === 0 ? 2.2 : 1.0;
      const t1 = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.01, len), tickMat);
      t1.position.set(zone.x + i * 2, 0.01, zone.z - half + 1.6); g.add(t1);
      const t2 = new THREE.Mesh(new THREE.BoxGeometry(len, 0.01, 0.1), tickMat);
      t2.position.set(zone.x - half + 1.6, 0.01, zone.z + i * 2); g.add(t2);
    }
    // 中央广播器基座：底面嵌进桌面 0.04，避免与桌面顶面 y=0 共面闪烁
    const base = new THREE.Mesh(new THREE.CylinderGeometry(5.2, 5.8, 0.4, 32), metal);
    base.position.set(zone.x, 0.16, zone.z); g.add(base);
    const ring = new THREE.Mesh(new THREE.RingGeometry(5.3, 5.8, 40), glow);
    ring.rotation.x = -Math.PI / 2; ring.position.set(zone.x, 0.38, zone.z); g.add(ring);
    // 桌面上巨大的课本 / 直尺 / 铅笔，作为掩体挡弹与挡射线
    const addBox = (x, z, w, h, d, mat, ang) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      b.position.set(x, h * 0.5, z);
      b.rotation.y = ang || 0;
      b.castShadow = true; b.receiveShadow = true;
      g.add(b);
      const ca = Math.cos(b.rotation.y), sa = Math.sin(b.rotation.y);
      const hx = (Math.abs(ca) * w + Math.abs(sa) * d) * 0.5;
      const hz = (Math.abs(sa) * w + Math.abs(ca) * d) * 0.5;
      world.obsItems.push({ type: 'deskhall', ax: x - hx, az: z - hz, bx: x + hx, bz: z + hz, r: 0.45, h: h + 0.2 });
    };
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.22;
      const r = i % 2 ? 16 : 27;
      const x = zone.x + Math.cos(a) * r, z = zone.z + Math.sin(a) * r;
      if (Math.hypot(x - zone.spawnX, z - zone.spawnZ) < 6) continue;
      addBox(x, z, 5.5, 1.5, 3.6, i % 3 === 0 ? paper : wood, -a + 0.6);
    }
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.5;
      const x = zone.x + Math.cos(a) * 34, z = zone.z + Math.sin(a) * 34;
      addBox(x, z, 12, 0.5, 1.1, metal, -a);
    }
    // 桌沿外围的巨型立柱与黑板，标出外场边界
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const x = zone.x + Math.cos(a) * (zone.r - 1.5), z = zone.z + Math.sin(a) * (zone.r - 1.5);
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(1.2, 7, 1.2), metal);
      pillar.position.set(x, 3.5, z); g.add(pillar);
    }
    world.deskHall = g;
    world.deskHalf = half;
  }

  async _loadZone(zoneId) {
    const zone = ZONES.find((x) => x.id === zoneId) || ZONES[0];
    this.zoneId = zone.id;
    this.state = STATE.LOADING;
    const token = ++this.loadToken;
    this._hudShow(false);
    this._showLayer('loading');
    this.ui.loadSub.textContent = '正在陷落「' + zone.name + '」…';
    this._setProgress(0.04, '正在铺开迷雾…');
    this._teardownWorld();
    this._clearInput();
    await sleep(40);
    if (token !== this.loadToken || !this.active) return false;
    try {
      const renderer = this.renderer;
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x0a1520);
      const design = loadSettings('scene-settings-v1');
      const camera = new THREE.PerspectiveCamera(74, window.innerWidth / Math.max(1, window.innerHeight), 0.08, zone.far);
      camera.rotation.order = 'YXZ';
      scene.add(camera);
      const world = {
        zone, scene, camera, design, lights: null, timeSky: null, fogWall: null, vfx: null,
        colliders: [], weapon: null, sunOffset: new THREE.Vector3(),
        shadowDirty: true, lastShadowX: NaN, lastShadowZ: NaN,
        obstacles: null, obsItems: [], holo: null, ground: null,
      };
      this.world = world;
      world.timeSky = createTimeSky(scene, renderer, {
        ambientRef: () => (world.lights ? world.lights.ambient.intensity : 0),
        onEnvChange: () => syncFakeWindowEnvs(scene),
      });

      this._setProgress(0.06, '正在铺开迷雾…');
      const roots = buildScenery(scene);
      world.ground = roots[0] || null;
      enableDynamicLighting(scene);
      const lights = createLights();
      world.lights = lights;
      scene.add(lights.group);
      const qs = this._quality ? this._quality.shadowSize : 768;
      lights.sun.shadow.mapSize.set(qs, qs);
      const sc = lights.sun.shadow.camera;
      sc.left = -32; sc.right = 32; sc.top = 32; sc.bottom = -32;
      sc.near = 1; sc.far = 140;
      sc.updateProjectionMatrix();

      this._setProgress(0.14, '正在拉取失落地带…');
      const data = await fetchRemoteScene('');
      if (token !== this.loadToken || !this.active) return false;
      if (!data) throw new Error('场景数据拉取失败');
      const placed = (data.placed || []).filter((it) => keepPlaced(it, zone));
      const filtered = { ...data, placed, scenery: data.scenery || [] };

      this._setProgress(0.24, '正在陷落校园…');
      buildEditorBuildings(scene, roots, filtered, world.colliders);
      try { buildEditorLights(scene, filtered); } catch (e) { console.warn('[lost] 灯光构建失败:', e); }

      const t0 = performance.now();
      for (;;) {
        const { pending, total } = stats();
        if (total > 0) this._setProgress(0.24 + 0.62 * Math.min(1, (total - pending) / total), '正在陷落校园…');
        if (quietFor(600)) break;
        if (performance.now() - t0 > 45000) break;
        await sleep(120);
        if (token !== this.loadToken || !this.active) return false;
      }
      await whenEditorLoadsSettled().catch(() => {});
      if (token !== this.loadToken || !this.active) return false;

      this._setProgress(0.9, '正在整理残骸…');
      try { await optimizeEditorScene(scene); } catch (e) { console.warn('[lost] 场景合并跳过:', e); }
      if (token !== this.loadToken || !this.active) return false;

      // 末日障碍（陨石 / 断墙 / 断柱）：同一地块固定布局；玩家、怪物、弹道、射线都按 2D 胶囊体处理
      this._setProgress(0.93, '正在堆起残骸…');
      try {
        world.obstacles = buildObstacles(scene, zone, { spawnX: zone.spawnX, spawnZ: zone.spawnZ });
        world.obsItems = world.obstacles.items || [];
        if (zone.bossArena) this._buildDeskHall(scene, zone, world);
      } catch (e) { console.error('[lost] 障碍生成失败:', e); world.obstacles = null; world.obsItems = []; }

      this._setProgress(0.96, '正在起雾…');
      // 浓雾：雾墙圆柱 + 指数雾把远处吞掉（也是「场地只取一小块」的视觉理由）
      scene.fog = new THREE.FogExp2(zone.fogColor, zone.fogDensity);
      world.fogWall = createFogWall(scene, { radius: zone.r + 2.5, height: 34, color: zone.fogColor2 || 0x1c3e52 });
      if (this._quality) world.fogWall.visible = this._quality.fogWall;
      world.holo = this._makeHolo(scene, zone);
      world.vfx = this._coopWrapVfx(createVFX(scene));
      world.vfx.setCamera(camera);
      if (!this._orbGeo) {
        this._orbGeo = new THREE.OctahedronGeometry(0.14, 0);
        this._orbMat = new THREE.MeshBasicMaterial({ color: 0xffd84a });   // 经验晶球：暖黄，雾里最醒目
        this._projGeo = new THREE.SphereGeometry(0.16, 8, 8);
      }
      await preloadLostAssets();
      if (token !== this.loadToken || !this.active) return false;
      this._weaponModels = null;
      this._mountWeaponModel();
      world.weapon.group.visible = false;
      this._applyTime(zone.time);
      this._setProgress(1, '准备就绪');
      this.worldReady = true;
      this._resetRun(true);
      this.state = STATE.READY;
      this.G.menuT = 0;
      this._applyPixelRatio();
      this._refreshReady();
      this._showLayer('ready');
      return true;
    } catch (e) {
      console.error('[lost] 加载失败:', e);
      if (token !== this.loadToken || !this.active) return false;
      this._teardownWorld();
      this.state = STATE.MENU;
      this._showLayer('menu');
      this._refreshMenu();
      this._toast('失落地块加载失败：' + String((e && e.message) || e), 2600);
      return false;
    }
    return false;
  }

  // 边界全息墙：贴近雾墙边缘才显形的扫描线光幕（7.5m 高，圆柱面）
  _makeHolo(scene, zone) {
    let tex = this._holoTex;
    if (!tex) {
      const cv = document.createElement('canvas'); cv.width = 64; cv.height = 128;
      const ctx = cv.getContext('2d');
      ctx.clearRect(0, 0, 64, 128);
      ctx.fillStyle = 'rgba(120,235,255,0.5)';
      for (let y = 0; y < 128; y += 8) ctx.fillRect(0, y, 64, 2);
      ctx.fillStyle = 'rgba(190,250,255,0.85)';
      for (let x = 6; x < 64; x += 26) ctx.fillRect(x, 0, 2, 128);
      tex = new THREE.CanvasTexture(cv);
      tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(22, 2);
      this._holoTex = tex;
    }
    const geo = new THREE.CylinderGeometry(zone.r + 0.15, zone.r + 0.15, 7.5, 96, 1, true);
    const mat = new THREE.MeshBasicMaterial({
      map: tex, color: 0x7de8ff, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false,
    });
    const m = new THREE.Mesh(geo, mat);
    m.position.set(zone.x, 3.75, zone.z);
    m.renderOrder = 5;
    m.frustumCulled = false;
    m.visible = false;
    scene.add(m);
    return m;
  }

  // 拆掉当前世界（池里的怪/球/弹体先归池、脱离旧场景；共享模型几何/贴图不 dispose，避免误伤主世界）
  _teardownWorld() {
    if (!this.world) { this.worldReady = false; return; }
    this._inReson = false;
    this._clearEntities();
    try { if (this.world.obstacles) this.world.obstacles.dispose(); } catch (e) { /* 场景整体丢弃，忽略 */ }
    this.world.vfx = null;
    this.world.fogWall = null;
    this.world.timeSky = null;
    this.world.weapon = null;
    this.world.lights = null;
    this.world.obstacles = null;
    this.world.obsItems = [];
    this.world.holo = null;
    this.world = null;
    this.worldReady = false;
    this.pools = { wisp: [], paper: [], desk: [], boss: [], broom: [], eraser: [], bucket: [] };
    this.orbPool = [];
    this.projPool = [];
    this.grenades = [];
    this._weaponModels = null;
    this._delayed = [];
    this._booms = [];
    this._bhs = [];
    this._lockTarget = null;
    this._droneGroup = null;
    this._drones = [];
    this._holo = null;
  }

  _lockPointer() {
    if (this.isCoarse) return;
    try {
      const pr = this.canvas.requestPointerLock();
      if (pr && pr.catch) pr.catch(() => { /* 浏览器冷却期内拒绝：点击画面可重试 */ });
    } catch (e) { /* 老浏览器无此 API */ }
  }

  // ---------------------------------------------------------------------------
  // 输入（全部在 window 捕获阶段拦下：进入落失校园期间主站热键/指针锁一律不生效）
  // ---------------------------------------------------------------------------
  _lookSens() { const base = this.isCoarse ? 0.0046 : 0.0023; return base * (1 - 0.45 * (this.aimK || 0)) * (this.cfg && this.cfg.sens ? this.cfg.sens : 1); }

  _isUiTarget(t) {
    return !!(t && t.closest && t.closest('#lost-ui'));
  }

  _bindInput() {
    window.addEventListener('keydown', (e) => {
      if (!this.active) return;
      if (isEditableTarget(e.target)) return;
      e.stopImmediatePropagation();
      if (e.repeat) {
        if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
        return;
      }
      const st = this.state;
      // 改键模式：设置面板里点了某个键位按钮 → 下一个按下的键就是新键位（Esc 取消）
      if (this._rebind) {
        e.preventDefault();
        if (e.code !== 'Escape') this._setKey(this._rebind, e.code);
        this._rebind = null;
        this._renderSettings();
        return;
      }
      if (st === STATE.LEVELUP) {
        if (e.code === 'Digit1') this._chooseCard(0);
        else if (e.code === 'Digit2') this._chooseCard(1);
        else if (e.code === 'Digit3') this._chooseCard(2);
        else if (e.code === 'KeyR') this._refreshLevelUp();
        return;
      }
      if (st === STATE.PLAYING) {
        const dm = /^Digit([1-9])$/.exec(e.code);
        if (dm) {
          // 槽位按习得顺序动态排：1..N 对应 P.skillOrder[0..N-1]
          const sid = this.P.skillOrder[Number(dm[1]) - 1];
          if (sid) this._castSkill(sid, true);
          return;
        }
      }
      if (e.code === this.cfg.keys.reload) { if (st === STATE.PLAYING) this._startReload(true); return; }
      if (e.code === 'KeyQ') { if (st === STATE.PLAYING) this._triggerOver(); return; }
      if (e.code === 'KeyE') { if (st === STATE.PLAYING) this._dash(); return; }
      if (e.code === 'KeyF') { if (st === STATE.PLAYING) this._switchWeapon(); return; }
      if (e.code === 'KeyM') { const m = toggleMute(); musicMute(m); this._toast(m ? '已静音' : '已开启音效'); return; }
      if (e.code === 'Escape') {
        if (st === STATE.PAUSED && this.ui.layers.endlessAsk && this.ui.layers.endlessAsk.classList.contains('lv-show')) return;
        if (st === STATE.PAUSED && performance.now() - this._pauseAt > 250) this._resume(false);
        else if (st === STATE.MENU) this.leave();
        else if (st === STATE.READY) this._backToMenu();
        return;
      }
      if (st === STATE.PLAYING) {
        const K = this.cfg.keys;
        if (e.code === K.jump) this.wantJump = true;
        this.keys.add(e.code);
        if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      }
    }, true);

    window.addEventListener('keyup', (e) => {
      if (!this.active) return;
      e.stopImmediatePropagation();
      this.keys.delete(e.code);
    }, true);

    window.addEventListener('blur', () => {
      if (!this.active) return;
      this.keys.clear();
      this.mouseFire = false;
      this.touchFire = false;
      this.mouseAim = false;
      this.touchAim = false;
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.active) return;
      if (this._isUiTarget(e.target)) return;
      e.stopImmediatePropagation();
      if (document.pointerLockElement !== this.canvas || this.state !== STATE.PLAYING) return;
      const s = this._lookSens();
      this.P.yaw -= e.movementX * s;
      this.P.pitch = clamp(this.P.pitch - e.movementY * s, -1.42, 1.42);
      this.G.lookDx += e.movementX;
      this.G.lookDy += e.movementY;
    }, true);

    window.addEventListener('mousedown', (e) => {
      if (!this.active) return;
      if (this._isUiTarget(e.target)) return;
      e.stopImmediatePropagation();
      if (this.isCoarse || this.state !== STATE.PLAYING) return;
      if (e.button === 0) {
        if (document.pointerLockElement === this.canvas) this.mouseFire = true;
        else this._lockPointer();
      } else if (e.button === 2) {
        // 右键按住 = 开镜（雾爆改走 Q / 槽位键 / 自动释放）
        if (document.pointerLockElement === this.canvas) this.mouseAim = true;
        else this._lockPointer();
      }
    }, true);

    window.addEventListener('mouseup', (e) => {
      if (!this.active) return;
      if (this._isUiTarget(e.target)) return;
      e.stopImmediatePropagation();
      if (e.button === 0) this.mouseFire = false;
      else if (e.button === 2) this.mouseAim = false;
    }, true);

    window.addEventListener('click', (e) => {
      if (!this.active) return;
      if (this._isUiTarget(e.target)) return;
      e.stopImmediatePropagation();
    }, true);

    window.addEventListener('contextmenu', (e) => {
      if (!this.active || this._isUiTarget(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);

    window.addEventListener('wheel', (e) => {
      if (!this.active || this._isUiTarget(e.target)) return;
      e.stopImmediatePropagation();
    }, { capture: true, passive: true });

    // 触屏：画布上拖动转视角
    window.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      if (this._isUiTarget(e.target)) return;
      e.stopImmediatePropagation();
      if (e.pointerType === 'mouse') return;
      if (this.state !== STATE.PLAYING || e.target !== this.canvas) return;
      this.touchLookId = e.pointerId;
      this.tlx = e.clientX; this.tly = e.clientY;
      try { this.canvas.setPointerCapture(e.pointerId); } catch (err) { /* 部分内核不支持，忽略 */ }
    }, true);
    window.addEventListener('pointermove', (e) => {
      if (!this.active) return;
      if (this._isUiTarget(e.target)) return;
      e.stopImmediatePropagation();
      if (e.pointerId !== this.touchLookId) return;
      const dx = e.clientX - this.tlx, dy = e.clientY - this.tly;
      this.tlx = e.clientX; this.tly = e.clientY;
      const s = this._lookSens();
      this.P.yaw -= dx * s;
      this.P.pitch = clamp(this.P.pitch - dy * s, -1.42, 1.42);
    }, true);
    const endLook = (e) => {
      if (!this.active) return;
      if (!this._isUiTarget(e.target)) e.stopImmediatePropagation();
      if (e.pointerId === this.touchLookId) this.touchLookId = null;
    };
    window.addEventListener('pointerup', endLook, true);
    window.addEventListener('pointercancel', endLook, true);

    document.addEventListener('pointerlockchange', () => {
      if (!this.active) return;
      const locked = document.pointerLockElement === this.canvas;
      if (locked) {
        if (this.state === STATE.PAUSED) this._resume(true);
      } else if (this.state === STATE.PLAYING && !this.isCoarse) {
        this._pause();
      }
    });
  }

  // ---------------------------------------------------------------------------
  // 状态：准备 / 开始 / 暂停 / 菜单
  // ---------------------------------------------------------------------------
  _applyQuality() {
    const q = LOST_QUALITY_BY_ID[this.cfg && this.cfg.quality] || LOST_QUALITY_BY_ID.mid;
    this._quality = q;
    this._lsDprCap = q.dprCap;
    this._lsDynScale = q.start;
    this._lsMinScale = q.floor;
    this._lsAdapt = { scale: q.start, lastChange: 0, lastDrop: 0 };
    const r = this.renderer;
    if (r && r.shadowMap) {
      r.shadowMap.enabled = q.shadow;
      if (q.shadow) r.shadowMap.needsUpdate = true;
    }
    const w = this.world;
    if (w) {
      if (w.lights && w.lights.sun && w.lights.sun.shadow) {
        w.lights.sun.shadow.mapSize.set(q.shadowSize, q.shadowSize);
        if (w.lights.sun.shadow.map) { w.lights.sun.shadow.map.dispose(); w.lights.sun.shadow.map = null; }
      }
      if (w.fogWall) w.fogWall.visible = q.fogWall;
      w.shadowDirty = true;
    }
  }

  _applyPixelRatio() {
    const r = this.renderer;
    const base = Math.min(window.devicePixelRatio || 1, this._lsDprCap);
    r.setPixelRatio(base * this._lsDynScale);
    r.setSize(window.innerWidth, Math.max(1, window.innerHeight), false);
  }

  _backToMenu() {
    if (!this.active) return;
    this._coopExit();
    if (document.pointerLockElement === this.canvas && document.exitPointerLock) document.exitPointerLock();
    if (this.world && this.worldReady) {
      this._clearEntities();
      if (this.world.vfx) this.world.vfx.flush();
      this._resetRun(true);
      if (this.world.weapon) this.world.weapon.group.visible = false;
    }
    this._clearInput();
    this.state = STATE.MENU;
    musicStop();
    this._hudShow(false);
    this.G.menuT = 0;
    this._refreshMenu();
    this._showLayer('menu');
  }

  _startRun(skipReset) {
    if (!this.world || !this.worldReady) return;
    initAudio();
    this._blurAll();
    this._showLayer('');
    this._hudShow(true);
    if (this.world.weapon) this.world.weapon.group.visible = true;
    if (!skipReset) this._resetRun();
    this.state = STATE.PLAYING;
    this._lastFrame = performance.now();
    initMusic(audioBus());
    musicStart('calm');
    if (this.world.weapon && this.world.weapon.play) this.world.weapon.play('Equip', 0.04);
    if (!skipReset) {
      // 仅 Boss 战（广播器直面 / 广播连战）开局连续 15 轮三选一构筑，普通模式直接开打
      const mode = this._mode();
      if (mode.bossDuel || mode.bossRush) {
        this._openingLeft = OPENING_PICKS;
        this._openLevelUp();
      } else {
        this._writeSave('auto', true);
      }
      return;
    }
    if (!this.isCoarse) this._lockPointer();
  }

  _pause(remote) {
    if (this.state !== STATE.PLAYING) return;
    if (!remote && this.coopMode && this.coop && this.coop.inRoom) {
      if (this.coopMode === 'host') this.coop.broadcastCtl({ k: 'pause', on: true });
      else this.coop.broadcastCtl({ k: 'pauseReq', on: true });
    }
    this.state = STATE.PAUSED;
    this.mouseFire = false; this.touchFire = false;
    this.mouseAim = false; this.touchAim = false;
    this.keys.clear();
    this._blurAll();
    this._pauseAt = performance.now();
    const z = this.world ? this.world.zone : null;
    const waveTxt = this.G.endless ? ('无尽 · 第 ' + (Math.max(0, this.G.waveIdx) + 1) + ' 波') : ('第 ' + (Math.max(0, this.G.waveIdx) + 1) + ' / ' + WAVES.length + ' 波');
    this.ui.pauseSub.textContent = (z ? z.name + ' · ' : '') + waveTxt + ' · Lv.' + this.P.level;
    this._showLayer('pause');
    musicIntensity(0);     // 暂停时收掉踩镲层
    // 触屏丢焦点也能暂停；桌面指针锁被 Esc 解除时走到这里
  }

  _resume(alreadyLocked, remote) {
    if (this.state !== STATE.PAUSED) return;
    if (this.ui.layers.endlessAsk && this.ui.layers.endlessAsk.classList.contains('lv-show')) return;
    if (!remote && this.coopMode && this.coop && this.coop.inRoom) {
      if (this.coopMode === 'host') this.coop.broadcastCtl({ k: 'pause', on: false });
      else this.coop.broadcastCtl({ k: 'pauseReq', on: false });
    }
    this._blurAll();
    this._showLayer('');
    this.state = STATE.PLAYING;
    this._lastFrame = Math.max(this._lastFrame, performance.now());
    initAudio();
    musicIntensity(0.5);
    if (!this.isCoarse && !alreadyLocked) this._lockPointer();
  }

  // ---------------------------------------------------------------------------
  // 场景时间 / 太阳 / 菜单相机
  // ---------------------------------------------------------------------------
  _applyTime(t) {
    const w = this.world;
    if (!w) return;
    const s = Math.sin((t - 0.25) * Math.PI * 2);
    const sunUp = Math.max(0, s);
    const phaseIdx = Math.floor((((t + 0.125) % 1) * 4)) % 4;
    const pd = PHASE_DEFS[(phaseIdx + PHASE_DEFS.length) % PHASE_DEFS.length];
    const off = computeSunOffset(pd.elev, pd.az);
    w.sunOffset.set(off.x, off.y, off.z);
    const lights = w.lights;
    if (lights) {
      // 深夜蓝调：冷色月光保底，场景不能黑到看不清怪
      lights.sun.color.setHex(0xa9c4ff);
      lights.sun.intensity = Math.max(1.15, (Number(w.design.sun) || DEFAULT_SETTINGS.sun) * sunUp);
      const na = Config.NIGHT_AMBIENT_MIN, nh = Config.NIGHT_HEMI_MIN;
      lights.ambient.intensity = Math.max(0.68, (Number(w.design.ambient) || DEFAULT_SETTINGS.ambient) * (na + (1 - na) * sunUp));
      lights.hemi.intensity = Math.max(0.54, (Number(w.design.hemi) || DEFAULT_SETTINGS.hemi) * (nh + (1 - nh) * sunUp));
      lights.sun.castShadow = true;
    }
    if ('backgroundIntensity' in w.scene) {
      w.scene.backgroundIntensity = Config.NIGHT_BG_MIN + (1 - Config.NIGHT_BG_MIN) * sunUp;
    }
    w.shadowDirty = true;
  }

  _updateSun(cx, cz) {
    const w = this.world;
    if (!w || !w.lights) return;
    const lights = w.lights;
    const sc = lights.sun.shadow.camera;
    const R = (sc.right - sc.left) / 2;
    const texel = (R * 2) / lights.sun.shadow.mapSize.x;
    const sx = Math.round(cx / texel) * texel;
    const sz = Math.round(cz / texel) * texel;
    const st = lights.sunTarget;
    st.position.set(sx, 0, sz);
    lights.sun.position.copy(st.position).add(w.sunOffset);
    st.updateMatrixWorld();
    if (w.shadowDirty || Math.abs(sx - w.lastShadowX) > 8 || Math.abs(sz - w.lastShadowZ) > 8) {
      w.lastShadowX = sx; w.lastShadowZ = sz; w.shadowDirty = false;
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  _updateMenuCam(dt) {
    const w = this.world;
    if (!w) return;
    this.G.menuT += dt;
    const Z = w.zone;
    const a = this.G.menuT * 0.055 + 0.65;
    const r = Math.min(Z.r * 0.72, 24);
    w.camera.position.set(Z.x + Math.cos(a) * r, 8.8 + Math.sin(a * 0.7) * 1.4, Z.z + Math.sin(a) * r);
    w.camera.lookAt(Z.x, 2.2, Z.z);
    w.camera.updateMatrixWorld();
  }

  _vfxScale() {
    const w = this.world;
    if (!w) return 600;
    const h2 = this.renderer.domElement.height;
    return h2 / (2 * Math.tan((w.camera.fov * Math.PI) / 360));
  }

  // ---------------------------------------------------------------------------
  // 刷怪 / 波次
  // ---------------------------------------------------------------------------
  // 波次定义：前 10 波来自配置 WAVES；之后是无尽波次（每 5 波一个 Boss，数量 / 血量 / 速度随波数抬升）
  _waveDef(idx) {
    const m = this._mode();
    // 前 4 波沿用原版节奏（Boss 连战模式有自己的波表）
    if (idx < 4 && !m.bossRush) return m.timeLimit ? { ...LEGACY_WAVES[idx], dur: LEGACY_WAVES[idx].dur * 0.75 } : LEGACY_WAVES[idx];
    if (m.bossRush) {
      // 创新「广播连战」：8 波，偶数波为 Boss（后两波双 Boss），奇数波为小怪护卫潮
      if (idx >= 8) return null;
      if ((idx + 1) % 2 === 0) return { n: idx + 1, dur: 999, boss: true, bossCount: idx >= 5 ? 2 : 1 };
      return { n: idx + 1, dur: 20, count: 36 + idx * 6,
        types: ['wisp', 'paper', 'broom', 'eraser', 'desk', 'bomber', 'warden'], elite: 0.16 + idx * 0.03 };
    }
    if (idx < WAVES.length) {
      const w = WAVES[idx] || WAVES[WAVES.length - 1];
      return m.timeLimit ? { ...w, dur: Math.max(10, w.dur * 0.75) } : w;
    }
    const k = idx - WAVES.length + 1;                 // 无尽第 k 波（从 1 起）
    if (k % 5 === 0) return { n: idx + 1, dur: 999, boss: true, bossCount: 1 + Math.floor((k - 5) / 10) };
    const types = k <= 2
      ? ['wisp', 'paper', 'broom', 'eraser', 'desk', 'bucket']
      : ['wisp', 'broom', 'eraser', 'desk', 'bucket', 'bucket'];
    return { n: idx + 1, dur: 24 + Math.min(16, k * 1.0), count: Math.min(150, 56 + k * 9), types, elite: Math.min(0.40, 0.18 + k * 0.02) };
  }

  _startWave(idx, silent) {
    const G = this.G;
    if (idx === 4) {
      const ds = this._mode().dynStart;
      G.dynHpK = ds; G.dynDmgK = 1 + (ds - 1) * 0.40;
    }
    G.waveIdx = idx;
    G.waveTime = 0;
    G.waveSpawned = 0;
    G.waveAcc = 0;
    const w = this._waveDef(idx);
    if (!w) return;
    if (this.coopMode === 'host' && this.coop && this.coop.isHost && idx >= 0) {
      this.coop.broadcastCtl({ k: 'evt', e: { k: 'wave', idx, text: w && w.boss ? '最终波 · 广播器' : ('第 ' + (idx + 1) + ' 波') } });
    }
    const ui = this.ui;
    const endless = idx >= WAVES.length;
    if (endless) {
      G.endlessWave = Math.max(G.endlessWave || 0, idx - WAVES.length + 1);
      ui.waveLabel.textContent = '无尽 · 第 ' + (idx + 1) + ' 波';
      if (w.boss) {
        musicMode('boss');
        if (!silent) { this._waveBanner('无尽 ' + (idx + 1), '广播怪来袭', true); sfx('boss'); }
      } else { musicMode('calm'); if (!silent) { this._waveBanner('无尽 ' + (idx + 1), '守住阵线'); sfx('wave'); } }
    } else {
      const totalW = this._mode().bossRush ? 8 : WAVES.length;
      ui.waveLabel.textContent = w.boss ? '最终波 · 广播怪' : ('第 ' + (idx + 1) + ' / ' + totalW + ' 波');
      if (w.boss) { musicMode('boss'); if (!silent) { this._waveBanner('最终波', '广播怪 · 拆掉三根电线', true); sfx('boss'); } }
      else { musicMode('calm'); if (!silent) { this._waveBanner('第 ' + w.n + ' 波', this._waveHint(w), false); sfx('wave'); } }
    }
    // 全校广播：每波开始重置 20s 计时
    if (this.P.passives && this.P.passives.broadcast) this.P.broadcastNext = G.time + 20;
    const cover = (this.P.stacks && this.P.stacks.cover) || 0;
    if (cover && idx > 0) this.P.shield = Math.min(120, (this.P.shield || 0) + 45 * cover);   // 课桌掩护
    if (w.boss) {
      const n = Math.max(1, w.bossCount | 0 || 1);
      let firstBoss = null;
      for (let k = 0; k < n; k++) {
        const pt = MONSTERS.boss.stationary
          ? { x: this.world.zone.x + (k ? Math.cos(k * 2.1) * 7 : 0), z: this.world.zone.z + (k ? Math.sin(k * 2.1) * 7 : 0) }
          : this._pickSpawnPoint(12, 15);
        const boss = this._spawnEnemy('boss', pt.x, pt.z, { spawnT: 1.25 });
        if (!firstBoss) firstBoss = boss;
        if (boss && this.world) {
          this.world.vfx.shockwave(boss.x, 0.6, boss.z, 14, 0xe45cff, 0.9, 1);
          this.world.vfx.puff(boss.x, 2.0, boss.z, [0.14, 0.08, 0.2], 14, 3.2, 1.4);
        }
      }
      if (firstBoss && (this.world.zone.bossArena || this._mode().bossDuel)) this._setupBossArena(firstBoss);
      if (firstBoss && this.arena) {
        ui.waveLabel.textContent = '直面 · 巨大广播器';
        if (this.ui.bossRowName) this.ui.bossRowName.textContent = '巨大广播器';
        if (this.ui.bossRowSub) this.ui.bossRowSub.textContent = '躲激光/切割 · 浓雾拆装置 · 音波拆电线';
      } else if (MONSTERS.boss.stationary && !silent) {
        this._toast('巨大广播器：普通伤害刮痧 · 打金色共鸣核心 / 站反相共鸣圈', 2800);
      }
      if (this.G.boss) {
        ui.bossWrap.style.display = 'block';
        ui.bossWrap.classList.remove('is-enraged');
        this._updateBossBar();
      }
    }
    // 每波开始静默写入自动存档（_resetRun 的 idx=0 / silent 不触发，避免覆盖已有进度）
    if (idx > 0 && !silent && this.state === STATE.PLAYING) this._writeSave('auto', true);
  }

  // 波次推进：打完才进下一波（不看时间）。本波怪全部刷出、且场上清空 → 下一波
  _updateWaves(dt) {
    const G = this.G;
    G.time += dt;
    const m = this._mode();
    if (m.timeLimit && G.time >= m.timeLimit && this.state === STATE.PLAYING) {
      // 创新「限时突围」：撑满倒计时即撤离成功
      musicMode('calm');
      this.state = STATE.ENDING;
      G.endTimer = 0.95;
      this.mouseFire = false; this.touchFire = false;
      this._toast('撤离成功 · 挺过 ' + m.timeLimit + ' 秒', 2200);
      return;
    }
    const w = this._waveDef(G.waveIdx);
    if (!w) return;
    G.waveTime += dt;
    if (w.boss) {
      // 无尽 Boss 波：Boss 全清后直接进下一无尽波（普通最终波由 Boss 死亡结算接管）
      if (G.endless && this.enemies.length === 0 && G.waveTime > 1) {
        G.endlessWave = Math.max(G.endlessWave || 0, G.waveIdx - WAVES.length + 1);
        this._closeWaveStats();
        this._startWave(G.waveIdx + 1);
      }
      return;
    }
    if (G.waveSpawned < w.count) {
      // 追杀节奏：场上怪少于本波预期的 35% 时刷怪提速（最高 2.2 倍）——清得快就立刻涌上来，不空场等
      const expectAlive = Math.max(3, Math.min(MAX_ALIVE, w.count * 0.35));
      const rush = this.enemies.length < expectAlive ? Math.min(2.2, 1 + (1 - this.enemies.length / expectAlive) * 1.6) : 1;
      const interval = w.dur / w.count / rush;
      G.waveAcc += dt;
      while (G.waveAcc >= interval && G.waveSpawned < w.count) {
        if (this.enemies.length >= MAX_ALIVE) { G.waveAcc = interval; break; }
        G.waveAcc -= interval;
        G.waveSpawned++;
        this._spawnRandom(w.types);
      }
    }
    if (G.waveSpawned >= w.count && this.enemies.length === 0) {
      if (G.waveIdx + 1 < WAVES.length || G.endless) { this._closeWaveStats(); this._startWave(G.waveIdx + 1); }
    }
  }

  _clampToZone(x, z, pad = 1.2) {
    const Z = this.world.zone;
    const dx = x - Z.x, dz = z - Z.z;
    const lim = Z.r - pad;
    const d = Math.hypot(dx, dz);
    if (d > lim) {
      const k = lim / d;
      return [Z.x + dx * k, Z.z + dz * k];
    }
    return [x, z];
  }

  _obsBlocked(x, z, pad) {
    const items = this.world && this.world.obsItems;
    return !!(items && items.length && obsPointBlocked(items, x, z, pad));
  }

  _enemyCol(type, e) {
    if (e && e.elite) {
      const c = e.elite.color;
      return { rgb: [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255], hex: c };
    }
    if (type === 'wisp') return { rgb: [0.55, 0.95, 1], hex: 0x8ef6ff };
    if (type === 'paper') return { rgb: [1, 0.72, 0.42], hex: 0xffb05a };
    if (type === 'broom') return { rgb: [1, 0.5, 0.55], hex: 0xff6a7a };
    if (type === 'eraser') return { rgb: [0.95, 0.6, 0.85], hex: 0xf08ac8 };
    if (type === 'desk') return { rgb: [0.9, 0.65, 0.4], hex: 0xe0a060 };
    if (type === 'bucket') return { rgb: [0.55, 0.8, 1], hex: 0x6ac0ff };
    if (type === 'summoner') return { rgb: [0.72, 0.55, 1], hex: 0xb88cff };
    if (type === 'bomber') return { rgb: [1, 0.6, 0.3], hex: 0xff9a4d };
    if (type === 'warden') return { rgb: [1, 0.42, 0.42], hex: 0xff6b6b };
    return { rgb: [0.9, 0.4, 1], hex: 0xe45cff };
  }

  _pickSpawnPoint(minD, maxD) {
    let best = null, bestD = 0;
    const P = this.P;
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = rand(minD, maxD);
      let x = P.pos.x + Math.cos(a) * d;
      let z = P.pos.z + Math.sin(a) * d;
      [x, z] = this._clampToZone(x, z, 2.6);
      if (this._obsBlocked(x, z, 1.0)) continue;
      const dp = Math.hypot(x - P.pos.x, z - P.pos.z);
      if (!best || dp > bestD) { best = [x, z]; bestD = dp; }
      if (dp >= Math.max(8, minD * 0.75)) return { x, z };
    }
    if (best) return { x: best[0], z: best[1] };
    // 极端情况（全被障碍挡着）：退回环上找空点
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + Math.random();
      for (const d of [16, 12, 20, 9]) {
        let x = P.pos.x + Math.cos(a) * d, z = P.pos.z + Math.sin(a) * d;
        [x, z] = this._clampToZone(x, z, 2.6);
        if (!this._obsBlocked(x, z, 0.9)) return { x, z };
      }
    }
    return { x: this.world.zone.spawnX + 2, z: this.world.zone.spawnZ + 2 };
  }

  _spawnRandom(types) {
    const type = types[Math.floor(Math.random() * types.length)];
    const wv = (this.G && this.G.waveIdx) || 0;
    const pt = this._pickSpawnPoint(wv >= 7 ? 10 : (wv >= 4 ? 13 : 15), wv >= 7 ? 17 : (wv >= 4 ? 20 : 24));
    const e = this._spawnEnemy(type, pt.x, pt.z);
    if (e) this.world.vfx.puff(pt.x, 0.5, pt.z, [0.14, 0.26, 0.34], 3, 1.1, 0.8);
  }

  _acquireMonster(type) {
    const pool = this.pools[type] || (this.pools[type] = []);
    const mon = pool.length ? pool.pop() : createMonster(type);
    mon.root.visible = true;
    mon.root.scale.setScalar(1);
    mon.root.rotation.set(0, 0, 0);
    mon.root.position.set(0, 0, 0);
    if (mon.body) { mon.body.position.set(0, 0, 0); mon.body.rotation.set(0, 0, 0); }
    if (!mon.root.parent && this.world) this.world.scene.add(mon.root);
    return mon;
  }

  // 动态难度：每波结束，用玩家「上一波」的多项数据合成下一波的怪血系数
  //   目标 3.6 发清怪、1.4 秒清一只标准怪；合成后 clamp 到 0.9~2.8，再与上一波系数平滑（各 50%）
  _closeWaveStats() {
    const G = this.G, P = this.P;
    const w = this._waveDef(G.waveIdx) || {};
    if (G.waveIdx >= 6 && !w.boss) {
      const log = (G.hitLog || []).slice().sort((a, b) => a - b);
      const base = 30 * (1 + 0.05 * G.waveIdx);
      const dur = Math.max(1, G.waveTime || 1);
      const q = (p) => log[Math.min(log.length - 1, Math.floor(log.length * p))] || 0;
      let acc = 0, wsum = 0;
      const put = (kPart, weight) => { acc += clamp(kPart, 0.9, 4.5) * weight; wsum += weight; };
      if (log.length >= 12) {
        // ① 命中分布：P25 / P50 / P75 各算「几发能死」，目标 4 发
        const shotsOf = (v) => base / Math.max(1, v);
        put(4.0 / Math.max(0.2, shotsOf(q(0.25))), 0.16);
        put(4.0 / Math.max(0.2, shotsOf(q(0.50))), 0.36);
        put(4.0 / Math.max(0.2, shotsOf(q(0.75))), 0.16);
        // ② DPS：想用 1.5 秒清掉一只标准怪
        const dps = (G.wvDmg || 0) / dur;
        if (dps > 0) put((dps * 1.5) / base, 0.18);
      }
      // ③ 清波速度：实际用时 / 预期用时，清得快（比值 < 1）加压
      put(Math.max(1, (w.dur || 25) / dur), 0.09);
      // ④ 受击：掉血 ≤ 30% 加压；掉得多则减压
      const hurtRatio = (G.wvHurt || 0) / Math.max(1, P.maxHp || 100);
      put(1 + clamp(0.30 - hurtRatio, -0.20, 0.30), 0.05);
      const startK = this._mode().dynStart;
      let k = wsum > 0 ? acc / wsum : startK;
      k = clamp(k, 0.9, 4.5);
      const prev = G.dynHpK || startK;
      // 平滑 0.4/0.6：比原来更快响应玩家火力变化；单波最多 +12%，不会突然跳难
      G.dynHpK = clamp(prev * 0.4 + k * 0.6, Math.max(0.9, prev * 0.90), Math.min(4.5, prev * 1.12));
      G.dynDmgK = 1 + (G.dynHpK - 1) * 0.40;
    }
    G.hitLog = [];
    G.wvDmg = 0; G.wvHurt = 0; G.wvHits = 0;
  }

  // 玩家等级越高，怪物血量与伤害略微上调（每级 +2% 血 / +1.5% 伤）
  // 怪物血量追踪玩家成长：以「玩家实际伤害倍率」为锚（粉笔加量/暴伤/多重弹都算进去），
  // 而不是固定 2%/级 —— 中期玩家 DPS 翻 3~5 倍时，旧的固定比例完全追不上
  _dynHp() {
    const P = this.P;
    const base = ((this.G && this.G.dynHpK) || 1.25);
    const dmgK = (P && P.damageMul) || 1;                       // 玩家当前伤害倍率（含升级/被动）
    const rateK = (P && P.baseFireRate && P.fireRate) ? Math.max(1, P.fireRate / PLAYER_DEF.fireRate) : 1;   // 射速相对开局
    const multiK = (P && P.bullets) ? Math.max(1, P.bullets) : 1;                         // 多重弹
    const growth = Math.sqrt(Math.max(1, dmgK) * Math.max(1, rateK) * Math.max(1, multiK));  // 几何平均，避免某一项爆表
    return base * Math.min(4.2, 0.55 + 0.45 * growth);
  }
  _dynDmg() {
    const P = this.P;
    const base = ((this.G && this.G.dynDmgK) || 1.10);
    const lvl = ((P && P.level) || 1) - 1;
    return base * (1 + 0.035 * Math.max(0, lvl));              // 玩家血量/护盾成长后，怪物伤害也要跟
  }

  // 巨大广播器的发光共鸣核心：绕塔旋转，过载时变金色放大，只有打中它才吃满伤害
  _makeBossCore(scene, e) {
    const g = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: 0xffc93c, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffc93c, side: THREE.DoubleSide, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false });
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.72, 14, 10), mat);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.95, 1.28, 24), ringMat);
    ring.rotation.x = -Math.PI / 2;
    g.add(orb, ring);
    g.userData = { mat, ringMat, orb, ring };
    scene.add(g);
    return g;
  }

  _removeBossCore(e) {
    if (!e) return;
    if (e.coreMesh && e.coreMesh.parent) e.coreMesh.parent.remove(e.coreMesh);
    e.coreMesh = null;
    if (e.resonMesh && e.resonMesh.parent) e.resonMesh.parent.remove(e.resonMesh);
    e.resonMesh = null;
    e.resonPos = null;
    this._inReson = false;
  }

  // ---------------------------------------------------------------------------
  // 课桌大厅 Boss 战：锁定激光 / 10m 浓雾与黑暗装置 / 切割场地 /
  // 20s 持久音波与外露电线 / 1% 血吞入腹中打最终核心
  // ---------------------------------------------------------------------------
  _clearBossArena() {
    const a = this.arena;
    if (!a) return;
    if (this.world && this.world.scene) {
      if (a.fogBase) this.world.scene.fog = a.fogBase;
      if (a.group && a.group.parent) a.group.parent.remove(a.group);
      if (this.world.deskHall) this.world.deskHall.visible = true;
    }
    if (a.veil && a.veil.parent) a.veil.parent.remove(a.veil);
    this.arena = null;
  }

  _setupBossArena(boss) {
    this._clearBossArena();
    const w = this.world;
    if (!w) return;
    const g = new THREE.Group();
    g.name = 'lost-boss-arena';
    w.scene.add(g);
    this.arena = {
      group: g, fogBase: w.scene.fog, boss, phase: 'outer',
      fogT: 0, cutT: 0, cuts: [],
      sonicT: 0, pushX: 0, pushZ: 0,
      // 大招顺序队列：循环释放，同一时刻只存在一个，上一个放完或被破解前不放下一位
      skillQueue: ['sonic', 'laser', 'cut', 'fog', 'orb'], skillIdx: 0, skillGap: 0.5, laserLockT: 0,
      devices: [], wires: [], core: null,
      swallowT: 0, bellySpawnT: 1.5, summonCd: 8,
      veil: null, bellyGroup: null,
    };
    this._toast('巨大广播器 · 外壳刮痧，注意锁定激光与场地切割', 2600);
  }

  _arenaTargets() {
    const a = this.arena;
    if (!a) return [];
    if (a.phase === 'belly') return a.core && !a.core.dead ? [a.core] : [];
    if (a.phase !== 'outer') return [];
    return a.devices.filter((d) => !d.dead).concat(a.wires.filter((w) => !w.dead));
  }

  _applyArenaFog(a) {
    if (!a || a.phase !== 'outer' || !this.world) return;
    const left = a.devices.filter((d) => !d.dead).length;
    if (a.fogT > 0) {
      const far = Math.min(30, 10 + (4 - left) * 5.5);
      this.world.scene.fog = new THREE.Fog(0x05060c, 1.2, far);
    } else {
      this.world.scene.fog = a.fogBase;
    }
  }

  _clearDevices(a) {
    for (const d of a.devices) if (d.mesh && d.mesh.parent) d.mesh.parent.remove(d.mesh);
    a.devices = [];
    this._applyArenaFog(a);
  }
  _clearWires(a) {
    for (const w of a.wires) if (w.mesh && w.mesh.parent) w.mesh.parent.remove(w.mesh);
    a.wires = [];
  }
  _clearCuts(a) {
    for (const c of a.cuts) if (c.mesh && c.mesh.parent) c.mesh.parent.remove(c.mesh);
    a.cuts = [];
    a.cutT = 0;
  }

  _startDarkFog(a) {
    const w = this.world, z = w.zone;
    a.fogT = 22;
    this._clearDevices(a);
    for (let i = 0; i < 4; i++) {
      const ang = (i / 4) * Math.PI * 2 + 0.62;
      const dist = 18 + (i % 2) * 8;
      const x = z.x + Math.cos(ang) * dist, zz = z.z + Math.sin(ang) * dist;
      const mesh = new THREE.Group();
      const ob = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 1.05, 3.4, 8),
        new THREE.MeshStandardMaterial({ color: 0x1a1428, emissive: 0x4b1c7a, emissiveIntensity: 0.8, roughness: 0.5 }));
      ob.position.y = 1.7;
      const ring = w.vfx.createHalo(0, 0.55, 0, 1.25, 0xc06bff);
      mesh.add(ob, ring);
      mesh.position.set(x, 0, zz);
      a.group.add(mesh);
      a.devices.push({ x, z: zz, y: 1.7, r: 1.2, hp: 110, maxHp: 110, mesh, ring, dead: false });
    }
    this._applyArenaFog(a);
    this._toast('噬光浓雾 · 可见度 10m，前往桌面四角击碎黑暗装置', 3000);
    sfx('warn');
  }

  _makeCutRect(a, x, z, w, d) {
    const mesh = this.world.vfx.createRift(x, z, w, d, 0xff3f7a);
    a.group.add(mesh);
    return { x, z, w, d, mesh, warn: 1.2 };
  }

  _startCut(a) {
    const z = this.world.zone, half = this.world.deskHalf || Math.max(20, z.r - 8);
    this._clearCuts(a);
    a.cutT = 10.5;
    const len = half - 7;
    for (const s of [-16, 16]) {
      for (const side of [-1, 1]) {
        a.cuts.push(this._makeCutRect(a, z.x + side * (len * 0.5 + 4), z.z + s, len, 2.4));
        a.cuts.push(this._makeCutRect(a, z.x + s, z.z + side * (len * 0.5 + 4), 2.4, len));
      }
    }
    this._toast('场地切割 · 避开赤红声刃裂隙（可从中央桥口穿过）', 2400);
    sfx('warn');
  }

  _inCut(a, x, z) {
    if (!a || a.cutT <= 0) return false;
    for (const c of a.cuts) {
      if (c.warn > 0) continue;
      if (Math.abs(x - c.x) <= c.w * 0.5 && Math.abs(z - c.z) <= c.d * 0.5) return true;
    }
    return false;
  }

  _startLaserLock(a) {
    const P = this.P, w = this.world;
    const tx = P.pos.x, tz = P.pos.z;
    w.vfx.spawnMark(tx, tz, 1.5, 2.9, 0x56ffc8);
    const glow = w.vfx.createBeam(tx, 0, tz, 0.55, 32, 0x56ffc8);
    a.group.add(glow);
    a.laserLockT = 1.5;
    this._delayed.push({ kind: 'bossLaser', t: 1.5, x: tx, z: tz, r: 2.9, dmg: 22, glow });
    sfx('warn');
  }

  _startSonic(a, boss) {
    a.sonicT = 20;
    this._clearWires(a);
    for (let i = 0; i < 3; i++) {
      const ang = (i / 3) * Math.PI * 2 + 0.45;
      const x = boss.x + Math.cos(ang) * (boss.radius + 2.6);
      const zz = boss.z + Math.sin(ang) * (boss.radius + 2.6);
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 3.6, 8),
        new THREE.MeshBasicMaterial({ color: 0xffd34a, transparent: true, opacity: 0.95 }));
      mesh.position.set(x, 2.4, zz);
      mesh.rotation.z = Math.cos(ang) * 0.35;
      mesh.add(this.world.vfx.createHalo(0, -1.9, 0, 1.0, 0xffd34a));
      a.group.add(mesh);
      a.wires.push({ x, z: zz, y: 2.4, r: 1.1, hp: 130, maxHp: 130, mesh, dead: false });
    }
    this._toast('持久音波 20s · 持续推离！打碎三根外露电线令其瘫痪', 3200);
    sfx('boss');
  }

  _paralyzeBoss(a, boss) {
    a.sonicT = 0; a.pushX = 0; a.pushZ = 0;
    this._clearWires(a);
    boss.paralyzeT = 4.2;
    const cut = boss.maxHp * 0.20;
    boss.hp = Math.max(boss.maxHp * 0.01, boss.hp - cut);
    this.G.dmgDealt += cut;
    this._updateBossBar();
    G.shake = Math.max(G.shake, 0.85);
    this._toast('电线全断 · 广播器瘫痪！扣除 20% 生命', 2600);
    sfx('crit');
  }

  _hitArenaTarget(a, t, dmg, crit, hx, hy, hz) {
    const w = this.world, G = this.G;
    t.hp -= dmg;
    this._spawnDamageNumber(hx, hy, hz, Math.round(dmg), crit ? 'crit' : '', 't' + (t.id || t.kind || ''));
    if (w) w.vfx.burst(hx, hy, hz, t === a.core ? [1, 0.35, 0.5] : [0.8, 0.55, 1], crit ? 9 : 4, 4, 0.36, 0.28);
    sfx(crit ? 'crit' : 'hit');
    if (t.hp > 0) return;
    t.dead = true;
    if (t.mesh && t.mesh.parent) t.mesh.parent.remove(t.mesh);
    if (a.core === t) { this._breakBellyCore(a); return; }
    if (a.devices.includes(t)) {
      this._applyArenaFog(a);
      if (w) w.vfx.shockwave(t.x, 0.4, t.z, 5, 0xc06bff, 0.5, 0.4);
      if (a.devices.every((d) => d.dead)) {
        a.fogT = 0;
        this._applyArenaFog(a);
        this._toast('黑暗装置全破 · 浓雾散去，广播器受创', 2400);
        if (a.boss && !a.boss.dead) {
          const hit = a.boss.maxHp * 0.06;
          a.boss.hp = Math.max(a.boss.maxHp * 0.01, a.boss.hp - hit);
          G.dmgDealt += hit;
          this._updateBossBar();
        }
      } else {
        this._toast('黑暗装置破除 · 视野恢复一截', 1400);
      }
      return;
    }
    if (a.wires.includes(t)) {
      if (w) w.vfx.shockwave(t.x, 1.0, t.z, 4, 0xffd34a, 0.45, 0.35);
      if (a.wires.every((x) => x.dead)) this._paralyzeBoss(a, a.boss);
      else this._toast('电线断裂 ' + a.wires.filter((x) => x.dead).length + '/3', 1200);
    }
  }

  _startSwallow(a, boss) {
    a.phase = 'swallow';
    a.swallowT = 3.2;
    a.sonicT = 0; a.fogT = 0;
    a.pushX = a.pushZ = 0;
    this._clearDevices(a); this._clearWires(a); this._clearCuts(a);
    this._applyArenaFog(a);
    a.veil = h('div', '', 'position:absolute;inset:0;background:radial-gradient(circle,rgba(32,4,20,.12),rgba(5,2,8,.94));opacity:0;pointer-events:none;');
    this.ui.hud.appendChild(a.veil);
    this._toast('广播器张开巨口，将你吸进了腹中……', 2800);
    sfx('boss');
  }

  _enterBelly(a, boss) {
    const w = this.world, z = w.zone, P = this.P;
    a.phase = 'belly';
    if (w.deskHall) w.deskHall.visible = false;
    boss.root.visible = false;
    if (boss.coreMesh) boss.coreMesh.visible = false;
    w.scene.fog = new THREE.Fog(0x16040c, 2, 34);
    const belly = new THREE.Group();
    const wall = new THREE.Mesh(new THREE.SphereGeometry(34, 24, 16),
      new THREE.MeshBasicMaterial({ color: 0x2d0818, side: THREE.BackSide }));
    const floorM = new THREE.Mesh(new THREE.CircleGeometry(34, 40),
      new THREE.MeshStandardMaterial({ color: 0x3a0d1c, roughness: 0.9 }));
    floorM.rotation.x = -Math.PI / 2;
    const coreMesh = new THREE.Group();
    const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(2.5, 1),
      new THREE.MeshBasicMaterial({ color: 0xff4a7a }));
    const halo = new THREE.Mesh(new THREE.TorusGeometry(3.5, 0.18, 10, 32),
      new THREE.MeshBasicMaterial({ color: 0xffc93c }));
    coreMesh.add(orb, halo);
    coreMesh.position.set(z.x, 3.0, z.z);
    belly.add(wall, floorM, coreMesh);
    a.group.add(belly);
    a.bellyGroup = belly;
    const hp = Math.round(4800 * this._mode().bossHp * this._dynHp());
    a.core = { x: z.x, z: z.z, y: 3.0, r: 2.8, hp, maxHp: hp, mesh: coreMesh, orb, halo, dead: false };
    P.pos.x = z.x + 20; P.pos.z = z.z; P.pos.y = 1.3;
    if (this.ui.bossRowName) this.ui.bossRowName.textContent = '广播器腹中核心';
    if (this.ui.bossRowSub) this.ui.bossRowSub.textContent = '拆核心 · 四周持续刷怪';
    this._toast('腹中核心暴露 · 四周刷怪，拆除核心即胜', 3000);
    sfx('boss');
  }

  _breakBellyCore(a) {
    const c = a.core, w = this.world;
    if (c && c.mesh && c.mesh.parent) c.mesh.parent.remove(c.mesh);
    if (w) {
      w.vfx.shockwave(c.x, 1.2, c.z, 24, 0xff4a7a, 1.1, 1);
      w.vfx.burst(c.x, 3, c.z, [1, 0.35, 0.5], 40, 10, 1.1, 0.9);
    }
    this.G.shake = 0.9;
    if (a.veil && a.veil.parent) a.veil.parent.remove(a.veil);
    this.ui.bossWrap.style.display = 'none';
    this._toast('腹中核心已拆除 · 广播器停止', 2600);
    musicMode('calm');
    this.state = STATE.ENDING;
    this.G.endTimer = 1.2;
    this.mouseFire = false; this.touchFire = false;
  }

  _updateBossArena(dt, e) {
    const a = this.arena, G = this.G, P = this.P, w = this.world;
    if (!a || a.boss !== e || !w) return;
    e.coreA += dt * 0.55;
    if (e.coreMesh) {
      const cx = e.x + Math.cos(e.coreA) * (e.radius * 0.92);
      const cz = e.z + Math.sin(e.coreA) * (e.radius * 0.92);
      e.coreMesh.position.set(cx, 2.6, cz);
    }
    if (a.phase === 'swallow') {
      a.swallowT -= dt;
      const dx = e.x - P.pos.x, dz = e.z - P.pos.z;
      const k = Math.min(1, dt * 2.2);
      P.pos.x += dx * k; P.pos.z += dz * k;
      if (a.veil) a.veil.style.opacity = String(Math.min(0.95, Math.max(0, (3.2 - a.swallowT) / 2.6)));
      G.shake = Math.max(G.shake, 0.35);
      if (a.swallowT <= 0) this._enterBelly(a, e);
      return;
    }
    if (a.phase === 'belly') {
      const c = a.core;
      if (!c || c.dead) return;
      this.ui.bossFill.style.width = (100 * Math.max(0, c.hp) / c.maxHp).toFixed(2) + '%';
      c.mesh.rotation.y += dt * 0.9;
      c.halo.rotation.z += dt * 1.6;
      c.orb.scale.setScalar(1 + Math.sin(G.time * 6) * 0.12);
      a.bellySpawnT -= dt;
      if (a.bellySpawnT <= 0 && this.enemies.length < 14) {
        a.bellySpawnT = 3.2;
        const z = w.zone;
        for (let k = 0; k < 3; k++) {
          const ang = Math.random() * Math.PI * 2, d = rand(13, 22);
          const [sx, sz] = this._clampToZone(z.x + Math.cos(ang) * d, z.z + Math.sin(ang) * d, 2.5);
          this._spawnEnemy(['wisp', 'broom', 'eraser', 'bomber'][(Math.random() * 4) | 0], sx, sz, { spawnT: 0.7 });
        }
      }
      return;
    }
    // 1% 血阈值：转入吞噬动画，不再直接击杀
    if (e.hp <= e.maxHp * 0.01) {
      e.hp = e.maxHp * 0.01;
      this._updateBossBar();
      this._startSwallow(a, e);
      return;
    }
    const enraged = e.hp < e.maxHp * 0.70;
    if (enraged && !e.enraged) {
      e.enraged = true;
      this.ui.bossWrap.classList.add('is-enraged');
      this._toast('巨大广播器进入过载暴走', 1800);
      G.shake = Math.max(G.shake, 0.5);
    }
    for (const d of a.devices) if (!d.dead && d.ring) d.ring.rotation.z += dt * 1.5;
    if (a.fogT > 0) {
      a.fogT -= dt;
      if (a.fogT <= 0) { this._clearDevices(a); this._applyArenaFog(a); }
    }
    if (a.cutT > 0) {
      a.cutT -= dt;
      for (const c of a.cuts) {
        if (c.warn > 0) { c.warn -= dt; c.mesh.material.opacity = 0.08 + 0.22 * Math.sin(G.time * 18); }
        else c.mesh.material.opacity = 0.42 + 0.16 * Math.sin(G.time * 9 + c.x);
      }
      if (a.cutT <= 0) this._clearCuts(a);
    }
    if (a.sonicT > 0) {
      a.sonicT -= dt;
      const dx = P.pos.x - e.x, dz = P.pos.z - e.z, dl = Math.hypot(dx, dz) || 1;
      a.pushX = (dx / dl) * 5.2;
      a.pushZ = (dz / dl) * 5.2;
      if (a.sonicT <= 0) { a.sonicT = 0; a.pushX = a.pushZ = 0; this._clearWires(a); }
    }
    if (e.paralyzeT > 0) { e.paralyzeT -= dt; return; }
    // Boss 主动技能：循环排队释放，当前技能放完或被破解前不放下一位，招间留 2.6s 空档
    if (a.laserLockT > 0) a.laserLockT -= dt;
    const skillBusy = a.fogT > 0 || a.cutT > 0 || a.sonicT > 0 || a.laserLockT > 0;
    if (skillBusy) {
      a.skillGap = 2.6;
    } else {
      a.skillGap -= dt;
      if (a.skillGap <= 0) {
        const sk = a.skillQueue[a.skillIdx];
        a.skillIdx = (a.skillIdx + 1) % a.skillQueue.length;
        if (sk === 'sonic') this._startSonic(a, e);
        else if (sk === 'laser') this._startLaserLock(a);
        else if (sk === 'cut') this._startCut(a);
        else if (sk === 'fog') this._startDarkFog(a);
        else if (sk === 'orb') {
          const n = enraged ? 18 : 13, spd = enraged ? 10 : 8.5, baseA = Math.random() * Math.PI * 2;
          for (let k = 0; k < n; k++) {
            const ang = baseA + (k / n) * Math.PI * 2;
            this._fireEnemyProj(e.x, 1.2, e.z, Math.cos(ang) * spd, 0, Math.sin(ang) * spd, 0xe45cff, enraged ? 10 : 8);
          }
          w.vfx.shockwave(e.x, 1.0, e.z, 5.5, 0xe45cff, 0.45, 0.9);
        }
        a.skillGap = 2.6;
      }
    }
    // 外圈怪群：从课桌外场涌上桌面
    a.summonCd -= dt;
    if (a.summonCd <= 0) {
      const z = w.zone, n = enraged ? 5 : 4;
      for (let k = 0; k < n; k++) {
        const ang = Math.random() * Math.PI * 2, d = rand(z.r - 8, z.r - 2.5);
        const [sx, sz] = this._clampToZone(z.x + Math.cos(ang) * d, z.z + Math.sin(ang) * d, 2.5);
        this._spawnEnemy(['desk', 'broom', 'eraser', 'bomber'][(Math.random() * 4) | 0], sx, sz, { spawnT: 0.8 });
        w.vfx.puff(sx, 0.5, sz, [0.16, 0.22, 0.3], 3, 1.0, 0.6);
      }
      a.summonCd = enraged ? 7.2 : 9.5;
    }
  }

  _spawnEnemy(type, x, z, opts = {}) {
    const def0 = MONSTERS[type];
    if (!def0 || !this.world) return null;
    const G = this.G;
    const wv = Math.max(0, G.waveIdx);
    const over = Math.max(0, wv - (WAVES.length - 1));     // 无尽额外强度层数（第 11 波起 = 1）
    const m = this._mode();
    // 前 4 波（非连战模式）：套回原版怪数值；第 5~8 波线性过渡到后段数值，避免断崖
    const leg = LEGACY_MONSTERS[type];
    const early = wv < 4 && !def0.boss && !m.bossRush && !!leg;
    const late = Math.max(0, wv - 4);
    const mix = !def0.boss && !m.bossRush && leg ? clamp(late / 4, 0, 1) : 1;
    const atkRate = early ? 1 : clamp(1 + 0.06 * Math.max(0, wv - 5), 1, 1.8);
    const cdMul = 1 / atkRate;
    let baseDef = def0;
    if (mix < 1) {
      baseDef = { ...def0 };
      for (const k of Object.keys(leg)) {
        if (typeof leg[k] === 'number' && typeof def0[k] === 'number') {
          baseDef[k] = leg[k] + (def0[k] - leg[k]) * mix;
        }
      }
      if (leg.summon && def0.summon) {
        baseDef.summon = {
          ...def0.summon,
          cd: leg.summon.cd + (def0.summon.cd - leg.summon.cd) * mix,
          count: Math.round(leg.summon.count + (def0.summon.count - leg.summon.count) * mix),
        };
      }
    }
    // 后期压缩怪物攻击/施法冷却、拉近远程站桩距离与自爆引信（前 4 波不生成副本，保持原版）
    const def = (!early && atkRate > 1.001) ? {
      ...baseDef,
      attackCd: baseDef.attackCd ? Math.max(0.25, baseDef.attackCd * cdMul) : baseDef.attackCd,
      fireCd: baseDef.fireCd ? Math.max(0.45, baseDef.fireCd * cdMul) : baseDef.fireCd,
      chargeCd: baseDef.chargeCd ? baseDef.chargeCd * cdMul : baseDef.chargeCd,
      lungeCd: baseDef.lungeCd ? baseDef.lungeCd * cdMul : baseDef.lungeCd,
      fuse: baseDef.fuse ? Math.max(0.5, baseDef.fuse * (1 - Math.min(0.3, 0.04 * late))) : baseDef.fuse,
      keep: baseDef.keep ? baseDef.keep * (1 - Math.min(0.28, 0.04 * late)) : baseDef.keep,
      summon: baseDef.summon ? { ...baseDef.summon, cd: baseDef.summon.cd * cdMul } : baseDef.summon,
    } : baseDef;
    const dyn = early ? 1 : this._dynHp();
    const modeHp = def.boss ? m.bossHp : m.hp;
    const hpMul = early ? (1 + 0.06 * wv) * modeHp
      : (def.boss ? (1 + 0.28 * over) : (1 + 0.06 * Math.min(10, wv)) * (1 + 0.16 * over)) * dyn * modeHp;   // 波次基础增幅 6%/波：中期保底压力
    const spdMul = early ? m.speed : (1 + (wv < 7 ? 0.015 : 0.02) * Math.min(10, wv)) * (1 + Math.min(0.18, 0.012 * over)) * m.speed;
    // 精英修饰词：按本波 elite 概率随机套一种（Boss / 分裂出来的小怪不套）
    let elite = null;
    if (!def.boss && !opts.noElite) {
      const wdef = this._waveDef(wv) || {};
      const chance = Math.min(0.60, (wdef.elite || 0) * m.elite * (early ? 1 : dyn));
      if (chance > 0 && Math.random() < chance) elite = ELITES[ELITE_IDS[(Math.random() * ELITE_IDS.length) | 0]];
    }
    // 怪速上限 7.92 < 玩家疾跑 8.28，保证可风筝；冲刺/冲锋仍是短时爆发
    const monSpeed = def.boss ? 0 : Math.min(PLAYER_DEF.speed * 1.32, def.speed * spdMul * (elite ? elite.speed : 1));
    const st0 = opts.spawnT != null ? opts.spawnT : (def.boss ? 1.25 : 0.85);
    // 出生前地面预警圈（半径随怪体积 / Boss 放大；时长 = 出生无敌时长）
    let mark = null;
    if (!opts.silent) {
      try {
        const col = this._enemyCol(type);
        const mr = def.boss ? 4.6 : (def.radius * 1.7 + 0.55);
        mark = this.world.vfx.spawnMark(x, z, st0 + 0.05, mr, col.hex);
      } catch (e) { mark = null; }
    }
    const e = {
      type, def, mon: this._acquireMonster(type),
      cid: opts.cid || this._cidSeq++,
      x, z, elite,
      hp: def.hp * hpMul * (elite ? elite.hp : 1), maxHp: def.hp * hpMul * (elite ? elite.hp : 1),
      scale: def.scale * (elite ? elite.scale : 1), radius: def.radius * (elite ? elite.scale : 1),
      speed: monSpeed,
      baseSpeed: monSpeed,
      shieldHp: def.shieldHp || 0, shieldMax: def.shieldHp || 0,
      freezeT: 0, freezeSlow: 0.06, wasFrozen: false,
      spawnT: st0, spawnDur: st0, mark,
      flash: 0, dead: false, phase: Math.random() * 6.28,
      atkCd: (0.4 + Math.random() * 0.6) * cdMul,
      fireCd: (1.0 + Math.random() * 1.4) * cdMul,
      chargeState: 0, chargeT: 0, chargeCd: (2 + Math.random() * 2.5) * cdMul, chargeDx: 0, chargeDz: 1,
      lungeCd: (1.2 + Math.random() * 1.6) * cdMul,
      ringCd: 3.6 * cdMul, summonCd: 10 * cdMul, rainCd: 9 * cdMul, fanCd: 5.5 * cdMul, slamCd: 9 * cdMul,
      homingCd: 6.5 * cdMul, spiralCd: 9.5 * cdMul, crossCd: 11 * cdMul, spiralLeft: 0, spiralTick: 0, spiralA: 0,
      enraged: false,
      sideSeed: Math.random() < 0.5 ? 1 : 0,
      orbitNext: 0, boomNext: 0,
    };
    e.mon.root.position.set(x, 0, z);
    e.mon.root.scale.setScalar(e.scale * 0.2);
    e.mon.phase = e.phase;
    e.root = e.mon.root;
    if (def.boss && def.stationary && !opts.noCore) {
      e.coreA = Math.random() * Math.PI * 2;
      e.overloadT = 0; e.coreSwitchT = 5.0;
      e.resonT = 7.5; e.resonPos = null; e.resonMesh = null;
      e.beamLeft = 0; e.beamTick = 0; e.beamA = 0;       e.beamCd = 9.0;
      e.guardT = 8.5;
      e.coreMesh = this._makeBossCore(this.world.scene, e);
    }
    this.enemies.push(e);
    if (def.boss) G.boss = e;
    // 精英：出生冲击环 + 持续脉冲（_updateEnemies 里按 elite.color 发光）
    if (elite && !opts.silent && this.world && this.world.vfx) {
      this.world.vfx.shockwave(x, 0.3, z, 3.2, elite.color, 0.5, 0.4);
      this.world.vfx.burst(x, 1.0, z, [((elite.color >> 16) & 255) / 255, ((elite.color >> 8) & 255) / 255, (elite.color & 255) / 255], 10, 4, 0.42, 0.4);
    }
    if (e.shieldHp > 0) {
      // 监考老师护盾：出生时罩上（被打掉后 _updateEnemies 里按 shieldRegen 回复）
      e.shieldOn = true;
    }
    return e;
  }

  // ---------------------------------------------------------------------------
  // 战斗：粉笔枪 hitscan / 伤害 / 击杀 / 雾爆
  // ---------------------------------------------------------------------------
  _castHitscan(origin, dir, muzzle, opts) {
    const P = this.P, G = this.G;
    const extraMul = (opts && opts.dmgMul) || 1;
    const items = this.world.obsItems;
    // 障碍遮挡：射线先撞到陨石/断墙/断柱 → 后面的怪打不到，弹着点冒碎屑
    const oh = (items && items.length) ? obsRay(items, origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, PLAYER_DEF.range, 0.06) : null;
    const obsT = oh ? oh.t : Infinity;
    const hits = [];
    for (const e of this.enemies) {
      if (e.dead) continue;
      if (this.arena && this.arena.phase !== 'outer' && e === this.arena.boss) continue;
      const ey = e.def.boss ? 4.1 : (e.def.hover > 0 ? e.def.hover : 1.0);
      const vx = e.x - origin.x, vy = ey - origin.y, vz = e.z - origin.z;
      const t = vx * dir.x + vy * dir.y + vz * dir.z;
      if (t < 0.3 || t > PLAYER_DEF.range || t >= obsT) continue;
      const d2 = vx * vx + vy * vy + vz * vz - t * t;
      const rr = e.radius + 0.3;
      if (d2 <= rr * rr) hits.push({ t, e });
    }
    hits.sort((a, b) => a.t - b.t);
    const maxHits = 1 + P.pierce;
    const used = new Set();
    let lastT = -1;
    let lastCrit = false;
    // Boss 机制目标（黑暗装置 / 外露电线 / 腹中核心）：按射线优先命中
    let nearAt = null, nearAtT = Infinity;
    for (const t of this._arenaTargets()) {
      const vx = t.x - origin.x, vy = t.y - origin.y, vz = t.z - origin.z;
      const ct = vx * dir.x + vy * dir.y + vz * dir.z;
      if (ct < 0.3 || ct > PLAYER_DEF.range || ct >= obsT) continue;
      const d2 = vx * vx + vy * vy + vz * vz - ct * ct;
      if (d2 <= (t.r + 0.35) * (t.r + 0.35) && ct < nearAtT) { nearAt = t; nearAtT = ct; }
    }
    if (nearAt && (!hits.length || nearAtT < hits[0].t)) {
      const crit = Math.random() < P.critChance;
      let dmg = PLAYER_DEF.damage * P.damageMul * extraMul * (crit ? P.critMult : 1);
      if (this.arena && nearAt === this.arena.core) dmg *= 2.2;
      const hx = origin.x + dir.x * nearAtT, hy = origin.y + dir.y * nearAtT, hz = origin.z + dir.z * nearAtT;
      this._hitArenaTarget(this.arena, nearAt, dmg, crit, hx, hy, hz);
      lastT = nearAtT; lastCrit = crit;
      hits.length = 0;
    }
    for (const h of hits) {
      if (used.size >= maxHits) break;
      if (used.has(h.e)) continue;
      used.add(h.e);
      const base = PLAYER_DEF.damage * P.damageMul * extraMul;
      const crit = Math.random() < P.critChance;
      let dmg = base * (crit ? P.critMult : 1);
      // 反手举报：受击后 2s 内下一发增伤（满 5 层附带击退 + 沉默 1s）；雾墙穿行：贴墙后下一发 +30%
      let counterHit = false;
      if (G.time < (P.counterT || 0)) {
        dmg *= 1 + (P.counterK || 0.4);
        P.counterT = 0;
        counterHit = ((P.passives && P.passives.counter) || 0) >= 5;
      }
      if (P.wallNext && G.time < (P.wallT || 0)) { dmg *= 1.30; P.wallNext = 0; }
      const hx = origin.x + dir.x * h.t, hy = origin.y + dir.y * h.t, hz = origin.z + dir.z * h.t;
      let coreHit = false;
      if (h.e.def.boss && h.e.stationary) {
        // 射线与发光核心球求交（与玩家看到的金色核心位置严格一致）
        const cx = h.e.x + Math.cos(h.e.coreA || 0) * (h.e.radius * 0.92);
        const cz = h.e.z + Math.sin(h.e.coreA || 0) * (h.e.radius * 0.92);
        const vx = cx - origin.x, vy = 2.6 - origin.y, vz = cz - origin.z;
        const ct = vx * dir.x + vy * dir.y + vz * dir.z;
        const cr = h.e.overloadT > 0 ? 2.0 : 1.55;
        coreHit = ct > 0 && (vx * vx + vy * vy + vz * vz - ct * ct) <= cr * cr;
      }
      this._applyDamage(h.e, dmg, crit, hx, hy, hz, { direct: true, coreHit });
      if (counterHit && !h.e.dead) {
        const kx = h.e.x - origin.x, kz = h.e.z - origin.z;
        const kl = Math.hypot(kx, kz) || 1;
        const [nx2, nz2] = this._clampToZone(h.e.x + (kx / kl) * 2.6, h.e.z + (kz / kl) * 2.6);
        h.e.x = nx2; h.e.z = nz2;
        h.e.silenceT = G.time + 1;
        this.world.vfx.shockwave(h.e.x, 0.8, h.e.z, 1.6, 0x7df9ff, 0.26, 0.4);
      }
      lastT = h.t;
      lastCrit = crit;
    }
    const end = this._tmpEnd.copy(origin);
    if (lastT > 0) end.addScaledVector(dir, lastT);
    else if (obsT < Infinity && obsT < PLAYER_DEF.range) {
      end.addScaledVector(dir, obsT);
      // 打在障碍上的火花（障碍确实挡子弹）
      this.world.vfx.burst(end.x, end.y, end.z, [0.78, 0.82, 0.88], 4, 2.6, 0.26, 0.2);
    } else end.addScaledVector(dir, Math.min(PLAYER_DEF.range, this.world.zone.far - 2));
    if (!(opts && opts.silent)) this.world.vfx.tracer(muzzle, end, 0x8ef6ff, 0.07, 0.9);
    if (lastT > 0 && !(opts && opts.silent)) this._showHitmark(lastCrit);
    return lastT > 0 ? { t: lastT, x: end.x, y: end.y, z: end.z } : null;
  }

  // 辅助瞄准：在准星附近挑夹角最小的怪（开启锁定且已有锁定目标时优先保持"咬住"）
  _aimAssist(origin) {
    const cfg = this.cfg;
    if (!cfg) return null;
    const lv = AIM_ASSIST[cfg.assist | 0] || AIM_ASSIST[0];
    if (!lv.k && !cfg.lock) return null;
    const P = this.P;
    const cand = (e) => {
      if (!e || e.dead || e.spawnT > 0.25) return null;
      if (this.enemies.indexOf(e) < 0) return null;
      const ey = e.def.boss ? 4.1 : (e.def.hover > 0 ? e.def.hover : 1.0);
      const dx = e.x - origin.x, dz = e.z - origin.z;
      const hd = Math.hypot(dx, dz);
      if (hd < 0.6 || hd > PLAYER_DEF.range) return null;
      // 被障碍完全挡住的怪不吸
      if (this.world.obsItems && this.world.obsItems.length && obsLineBlocked(this.world.obsItems, origin.x, origin.z, e.x, e.z, 0.05)) return null;
      const yaw = Math.atan2(-dx, -dz);
      const pitch = Math.atan2(ey - origin.y, hd);
      const dy = wrapPi(yaw - P.yaw);
      return { e, yaw, pitch, diff: Math.hypot(dy, pitch - P.pitch) };
    };
    let chosen = null;
    let locked = null;
    if (cfg.lock && this._lockTarget) {
      const c = cand(this._lockTarget);
      if (c && c.diff <= LOCK_CONE) locked = c;
      else this._lockTarget = null;
    }
    if (lv.k) {
      for (const e of this.enemies) {
        const c = cand(e);
        if (!c || c.diff > lv.cone) continue;
        if (!chosen || c.diff < chosen.diff) chosen = c;
      }
    }
    if (locked && (!chosen || locked.e === chosen.e || locked.diff < chosen.diff)) {
      if (cfg.lock) this._lockTarget = locked.e;
      return { yaw: locked.yaw, pitch: locked.pitch, k: Math.min(1, (lv.k || 0.4) + 0.22) };
    }
    if (chosen) {
      if (cfg.lock) this._lockTarget = chosen.e;
      return { yaw: chosen.yaw, pitch: chosen.pitch, k: lv.k };
    }
    return null;
  }

  // 准星方向单位向量（用于镜像/回响等衍生射击）
  _aimDir() {
    const P = this.P;
    if (!P) return null;
    const sinY = Math.sin(P.yaw), cosY = Math.cos(P.yaw), sinP = Math.sin(P.pitch), cosP = Math.cos(P.pitch);
    return { x: -sinY * cosP, y: sinP, z: -cosY * cosP };
  }

  _fireShot() {
    const G = this.G, P = this.P, w = this.world;
    if (!w || !w.vfx) return;
    P.stealthT = 0; P.stillT = 0;      // 攻击破除雾中隐匿
    P.lastShotT = G.time;
    G.recoil = 1;
    G.shake = Math.max(G.shake, 0.1);
    sfx('shoot');
    if (w.weapon && w.weapon.play) w.weapon.play('Fire', 0.02);
    const cam = w.camera;
    const eye = this._v1.copy(cam.position);
    if (P.weapon === 'grenade') { this._fireGrenade(eye, this._aimAssist(eye)); return; }
    const sinY = Math.sin(P.yaw), cosY = Math.cos(P.yaw), sinP = Math.sin(P.pitch), cosP = Math.cos(P.pitch);
    const fx = -sinY * cosP, fy = sinP, fz = -cosY * cosP;
    const rx = cosY, rz = -sinY;
    const muzzle = this._v2.set(
      eye.x + fx * 0.72 + rx * 0.15,
      eye.y + fy * 0.72 - 0.11,
      eye.z + fz * 0.72 + rz * 0.15,
    );
    w.vfx.muzzle(muzzle, 0.5);
    const assist = this._aimAssist(eye);
    const n = P.bullets;
    const spreadA = PLAYER_DEF.spread * (1 - 0.72 * (this.aimK || 0));   // 开镜收束散布
    for (let i = 0; i < n; i++) {
      const off = n > 1 ? (i - (n - 1) / 2) * 0.05 : 0;
      let yawA = P.yaw + off + (Math.random() - 0.5) * spreadA * 2;
      let pitchA = P.pitch + (Math.random() - 0.5) * spreadA * 2;
      if (assist) {
        // 辅助射击：朝被咬住/准星附近的怪偏转一部分，带一点"锁"的吸附感
        const dy = wrapPi(assist.yaw - yawA);
        const dp = assist.pitch - pitchA;
        if (Math.abs(dy) < 0.55 && Math.abs(dp) < 0.45) { yawA += dy * assist.k; pitchA += dp * assist.k; }
      }
      this._dir.set(-Math.sin(yawA) * Math.cos(pitchA), Math.sin(pitchA), -Math.cos(yawA) * Math.cos(pitchA)).normalize();
      this._castHitscan(eye, this._dir, muzzle);
    }
  }

  _startReload(silent) {
    const P = this.P, G = this.G, w = this.world;
    if (!w || this.state !== STATE.PLAYING || P.reloading) return;
    if (P.ammo >= P.magSize) return;
    P.reloading = true;
    P.reloadEnd = G.time + (P.reloadTime || PLAYER_DEF.reloadTime || 0.95);
    if (w.weapon && w.weapon.play) w.weapon.play('Reload', 0.05);
    sfx('empty');
    if (!silent) this._updateHud(0);
  }

  _updateShooting() {
    const P = this.P, G = this.G;
    if (P.reloading) {
      if (G.time >= P.reloadEnd) {
        P.reloading = false;
        P.ammo = P.magSize;
        this._updateHud(0);
      }
      return;
    }
    if ((this.mouseFire || this.touchFire) && G.time >= P.nextShot) {
      if (P.ammo <= 0) { this._startReload(true); return; }
      P.nextShot = G.time + 1 / P.fireRate;
      const every = (P.stacks && P.stacks.ammoSave) ? 6 - P.stacks.ammoSave : 0;
      P.shotCounter = (P.shotCounter || 0) + 1;
      if (!(every > 0 && P.shotCounter % every === 0)) P.ammo--;   // 省粉笔
      this._fireShot();
      if (P.ammo <= 0) this._startReload(true);
    }
  }

  _applyDamage(e, dmg, crit, hx, hy, hz, opts) {
    if (!e || e.dead || !this.world) return;
    const G = this.G, P = this.P, o = opts || {}, pl = P.passives || {}, st = P.stacks || {};
    if (crit && st.precise) dmg *= 1 + 0.25 * st.precise;   // 精准罚写
    if (e.elite || e.def.boss) dmg *= 1 + 0.30 * (st.bossDmg || 0);   // 教研重点
    if (e.def.boss && e.stationary && !o.trueDmg) {
      // 巨大广播器：外壳普通伤害刮痧，必须射中旋转的发光共鸣核心 / 站反相共鸣圈
      if (o.coreHit) {
        dmg *= e.overloadT > 0 ? 26 : 10;
        if (e.overloadT > 0) crit = true;
      } else {
        dmg *= 0.08;
      }
      if (this._inReson) dmg *= 1.8;
    }
    // 错题重做：连续命中同一目标叠层增伤（换目标 / 2.5s 未命中重置）；满 5 层叠满时追加一次 150% 爆发
    let redoBurst = false;
    if ((pl.redo || 0) > 0 && !o.noRedo) {
      if ((e.comboT || 0) < G.time) e.combo = 0;
      const stack = Math.min(5, e.combo || 0);
      dmg *= 1 + 0.04 * pl.redo * stack;
      e.combo = stack + 1;
      e.comboT = G.time + 2.5;
      if (pl.redo >= 5 && e.combo >= 5) { redoBurst = true; e.combo = 0; }
    }
    e._lastHitDmg = dmg;
    // 监考老师护盾：先扣护盾再扣血
    if (e.shieldHp > 0) {
      const abs = Math.min(e.shieldHp, dmg);
      e.shieldHp -= abs;
      dmg -= abs;
      if (e.shieldHp <= 0) { e.shieldHp = 0; e.shieldBreakT = G.time; }
    }
    e.hp -= dmg;
    e.flash = 1;
    G.dmgDealt += dmg;
    G.wvDmg = (G.wvDmg || 0) + dmg;
    // 直接命中充能过载（技能伤害不充能：过载槽靠玩家自己的准头攒）
    if (o.direct) this._overGain(crit ? OVERDRIVE.critGain : OVERDRIVE.hitGain);
    // 暴击顿帧：极短（0.03s）+ 0.22s 节流，只让手感"顿一下"不卡流程
    if (crit) this._tryHitstop(0.03);
    // 命中伤害样本（动态难度用：P50 = 普遍伤，P90 = 最高伤）
    if (!G.hitLog) G.hitLog = [];
    if (G.hitLog.length >= 200) G.hitLog.shift();
    G.hitLog.push(dmg);
    this._spawnDamageNumber(hx, hy, hz, Math.round(dmg), crit ? 'crit' : '', e.netId ? ('e' + e.netId) : ('e' + e.cid));
    const col = this._enemyCol(e.type, e).rgb;
    this.world.vfx.burst(hx, hy, hz, col, crit ? 9 : 4, crit ? 5 : 3, crit ? 0.42 : 0.28, 0.28);
    sfx(crit ? 'crit' : 'hit');
    if (e.def.boss) this._updateBossBar();
    // 夜读专注：暴击后 2s 内射速加成；满 5 层暴击附加 1s 感电（CD 2s）
    if (crit && (pl.nightread || 0) > 0) {
      P.nightReadT = G.time + 2;
      if (pl.nightread >= 5 && G.time >= (P.shockNext || 0) && e.hp > 0) {
        P.shockNext = G.time + 2;
        e.shockT = Math.max(e.shockT || 0, 1.0);
        e.shockTick = 0;
      }
    }
    if (e.hp <= 0) { this._killEnemy(e); return; }
    if (redoBurst && !e.dead) {
      this._applyDamage(e, dmg * 1.5, true, hx, hy, hz, { noRedo: true });
    }
  }

  // 爆竹粉笔自爆：对玩家范围伤害（跑到圈外可躲）
  _enemyBomb(e) {
    const def = e.def, w = this.world;
    if (w) {
      w.vfx.shockwave(e.x, 0.4, e.z, def.bombRadius, 0xff9a4d, 0.5, 0.4);
      w.vfx.shockwave(e.x, 0.45, e.z, def.bombRadius * 0.6, 0xfff1a6, 0.35, 0.25);
      w.vfx.burst(e.x, 0.8, e.z, [1, 0.6, 0.3], 18, 7, 0.55, 0.5);
      w.vfx.puff(e.x, 0.6, e.z, [0.3, 0.22, 0.16], 8, 2.6, 1.2);
      this.G.shake = Math.max(this.G.shake, 0.45);
    }
    sfx('meteor');
    const P = this.P;
    const pd = Math.hypot(P.pos.x - e.x, P.pos.z - e.z);
    if (pd <= def.bombRadius) {
      const inv = 1 / (pd || 1);
      this._hurtPlayer(def.bombDmg, (P.pos.x - e.x) * inv, (P.pos.z - e.z) * inv);
    }
    e.dead = true;
    const idx = this.enemies.indexOf(e);
    if (idx >= 0) this.enemies.splice(idx, 1);
    if (this._lockTarget === e) this._lockTarget = null;
    this.dying.push({ mon: e.mon, t: 0.2, dur: 0.2, scale: e.scale, type: e.type });
  }

  _killEnemy(e) {
    if (e.dead) return;
    const G = this.G, P = this.P, w = this.world;
    e.dead = true;
    // 死亡清理：护盾罩 / 自爆怪死亡也炸（引爆前被打死）
    if (e._shieldMesh && e._shieldMesh.parent) { e._shieldMesh.parent.remove(e._shieldMesh); e._shieldMesh = null; }
    this._removeBossCore(e);
    if (e.def.bomber && !e._bombDone) { e._bombDone = true; this._enemyBomb(e); }
    const idx = this.enemies.indexOf(e);
    if (idx >= 0) this.enemies.splice(idx, 1);
    G.kills++;
    // 连杀：2.6s 内连续击杀累加（HUD 显示 + 音高爬升 + 额外过载充能）
    if (G.time <= (G.comboT || -9)) G.combo = (G.combo || 0) + 1;
    else G.combo = 1;
    G.comboT = G.time + 2.6;
    if (G.combo > (G.comboBest || 0)) G.comboBest = G.combo;
    const isBossKill = !!e.def.boss;
    // 连杀额外充能：前 comboFalloff 连杀全额，之后每多 1 连杀额外收益减半（防滚雪球）
    const cf = Math.max(0, G.combo - OVERDRIVE.comboFalloff);
    const comboExtra = Math.min(OVERDRIVE.comboFalloff, G.combo) * OVERDRIVE.comboGain + Math.min(6, cf) * OVERDRIVE.comboGain * 0.5;
    this._overGain(isBossKill ? OVERDRIVE.bossGain
      : OVERDRIVE.killGain * (e.elite ? OVERDRIVE.eliteMul : 1) + comboExtra);
    if (isBossKill) this._tryHitstop(0.14); else if (e.elite) this._tryHitstop(0.06);
    if (P.killHeal > 0) {
      P.hp = Math.min(P.maxHp, P.hp + P.killHeal);
      this._updateHpHud();
    }
    const plk = P.passives || {};
    // 连坐：击杀时对最近敌人溅射本次伤害 30%/层；满 5 层可连锁 2 次且范围 +50%
    if ((plk.jointpunt || 0) > 0 && !e._noSplash) {
      const jl = plk.jointpunt;
      this._jointSplash(e.x, e.z, (e._lastHitDmg || e.def.hp) * 0.30 * jl, jl >= 5 ? 9 : 6, jl >= 5 ? 2 : 0);
    }
    sfx('kill', { pitch: 1 + Math.min(20, G.combo || 1) * 0.035 });
    this._showHitmark('kill');
    const isBoss = isBossKill;
    const col = this._enemyCol(e.type, e).rgb;
    const cy = e.def.hover > 0 ? e.def.hover : 1.0;
    if (w) {
      w.vfx.burst(e.x, cy, e.z, col, isBoss ? 40 : 14, isBoss ? 9 : 5.5, isBoss ? 1.1 : 0.58, isBoss ? 0.9 : 0.5);
      w.vfx.puff(e.x, cy, e.z, [0.12, 0.2, 0.28], isBoss ? 20 : 6, isBoss ? 3.2 : 1.4, 1.0);
      if (e.elite && !isBoss) {
        // 精英击杀：死亡光环 + 轻微震屏，给"这怪值钱"的反馈
        w.vfx.shockwave(e.x, 0.6, e.z, 3.4, e.elite.color || 0xffd76a, 0.36, 0.4);
        G.shake = Math.max(G.shake, 0.22);
      }
    }
    // 废纸篓怪：死亡分裂成 2 只雾尘（带出生预警）
    if (e.def.split && w) {
      for (let k = 0; k < e.def.split; k++) {
        const a = Math.random() * Math.PI * 2;
        let sx = e.x + Math.cos(a) * 1.3, sz = e.z + Math.sin(a) * 1.3;
        [sx, sz] = this._clampToZone(sx, sz, 2.2);
        if (this._obsBlocked(sx, sz, 0.4)) { sx = e.x; sz = e.z; }
        this._spawnEnemy('wisp', sx, sz, { spawnT: 0.7, noElite: true });
      }
    }
    // 分裂精英：死亡时在原地分裂出 2 只同型普通怪（30% 血量，不套精英）
    if (e.elite === ELITES.split && w) {
      for (let k = 0; k < 2; k++) {
        const a = Math.random() * Math.PI * 2;
        let sx = e.x + Math.cos(a) * 1.1, sz = e.z + Math.sin(a) * 1.1;
        [sx, sz] = this._clampToZone(sx, sz, 2.2);
        const child = this._spawnEnemy(e.type, sx, sz, { spawnT: 0.55, noElite: true });
        if (child) { child.hp = child.maxHp = child.maxHp * 0.3; }
      }
    }
    if (isBoss) {
      if (w) w.vfx.shockwave(e.x, 0.7, e.z, 20, 0xe45cff, 0.9, 1);
      G.shake = 0.85;
      // 无尽多 Boss 波：还有 Boss 活着 → 只更新血条；全清且非无尽最终波才进结算
      const nextBoss = this.enemies.find((o) => !o.dead && o.def.boss) || null;
      G.boss = nextBoss;
      if (!nextBoss) {
        this.ui.bossWrap.style.display = 'none';
        this.ui.bossWrap.classList.remove('is-enraged');
      } else {
        this.ui.bossWrap.classList.remove('is-enraged');
        this._updateBossBar();
      }
      const winWave = this._mode().bossRush ? G.waveIdx >= 7 : G.waveIdx >= WAVES.length - 1;
      if (!G.endless && !nextBoss && winWave && this.state === STATE.PLAYING) {
        musicMode('calm');
        this.state = STATE.ENDING;
        G.endTimer = 0.95;
        this.mouseFire = false; this.touchFire = false;
      }
    }
    let orbN = isBoss ? 6 : e.type === 'desk' ? 3 : (e.type === 'paper' || e.type === 'eraser' || e.type === 'bucket') ? 2 : 1;
    // 学生证：击杀掉落经验 +10%/层（满 5 层精英/Boss 额外掉大晶球 → 该怪经验翻倍）
    // 夜猫子：击杀经验 +12%/层
    let orbVal = e.def.xp * this._mode().xp * (e.elite ? e.elite.xp : 1) * (1 + 0.10 * (plk.studentcard || 0)) * (1 + 0.12 * (plk.nightowl || 0));
    if ((plk.studentcard || 0) >= 5 && (isBoss || e.type === 'desk' || e.type === 'bucket')) { orbVal *= 2; orbN += 1; }
    for (let i = 0; i < orbN; i++) this._spawnOrb(e.x, e.z, orbVal / orbN);
    if (this.coopMode === 'host' && this.coop && this.coop.isHost) {
      this.coop.broadcastCtl({ k: 'evt', e: { k: 'kill', x: e.x, z: e.z } });
    }
    if (this._lockTarget === e) this._lockTarget = null;
    if (!e._inDying) { e._inDying = true; this.dying.push({ mon: e.mon, t: 0.2, dur: 0.2, scale: e.scale, type: e.type }); }
  }

  _updateDying(dt) {
    for (let i = this.dying.length - 1; i >= 0; i--) {
      const d = this.dying[i];
      d.t -= dt;
      const k = Math.max(0, d.t / d.dur);
      d.mon.root.scale.setScalar(d.scale * k);
      d.mon.root.rotation.z += dt * 6;
      if (d.t <= 0) {
        d.mon.root.visible = false;
        if (d.mon.root.parent) d.mon.root.parent.remove(d.mon.root);
        d.mon.root.rotation.set(0, 0, 0);
        if (this.pools[d.type]) this.pools[d.type].push(d.mon);
        this.dying.splice(i, 1);
      }
    }
  }

  // 准星命中标记：普通 / 暴击（金）/ 击杀（红，优先于同发暴击显示）
  _showHitmark(kind) {
    const el = this.ui.hit;
    if (kind === 'kill') this._hitKillT = this.G.time;
    else if (this.G.time - (this._hitKillT || -9) < 0.05) return;
    el.classList.remove('on', 'crit', 'kill');
    void el.offsetWidth;
    if (kind === 'kill') el.classList.add('kill');
    else if (kind) el.classList.add('crit');
    el.classList.add('on');
  }

  // 伤害数字合并：同一目标 90ms 内连续命中只滚一条数字（密集火力下不再满屏糊字）
  // key：目标标识（敌人传 'e' + 序号；场景靶传 't' + 序号）；不传 key 时退化为不合并
  _spawnDamageNumber(wx, wy, wz, text, cls, key) {
    const w = this.world;
    if (!w) return;
    if (key) {
      const now = performance.now();
      let hit = null;
      for (const el of this.ui.nums.children) {
        if (el._dkey === key && now - el._dt < 90) { hit = el; break; }
      }
      if (hit) {
        hit._dsum = (hit._dsum || 0) + (Number(text) || 0);
        hit._dt = now;
        hit.textContent = String(Math.round(hit._dsum));
        const isCrit = cls === 'crit' || hit._dcls === 'crit';
        hit._dcls = isCrit ? 'crit' : '';
        const big = Number(hit.textContent) >= 120;
        hit.className = 'dnum' + (isCrit ? ' crit' : (big ? ' big' : ''));
        const pr = this._v3.set(wx, wy, wz).project(w.camera);
        if (pr.z <= 1) {
          hit.style.left = ((pr.x * 0.5 + 0.5) * window.innerWidth + rand(-10, 10)) + 'px';
          hit.style.top = ((-pr.y * 0.5 + 0.5) * window.innerHeight - 14) + 'px';
        }
        return;
      }
    }
    this._coopFxPush(['n', Math.round(wx * 10) / 10, Math.round(wy * 10) / 10, Math.round(wz * 10) / 10, String(text), cls || '']);
    this._v3.set(wx, wy, wz).project(w.camera);
    if (this._v3.z > 1) return;
    const box = this.ui.nums;
    if (box.childElementCount > 34) box.firstElementChild.remove();
    const el = document.createElement('div');
    el.className = 'dnum' + (cls ? ' ' + cls : '') + (!cls && Number(text) >= 120 ? ' big' : '');
    el.textContent = text;
    if (key) { el._dkey = key; el._dt = performance.now(); el._dsum = Number(text) || 0; el._dcls = cls || ''; }
    el.style.left = ((this._v3.x * 0.5 + 0.5) * window.innerWidth + rand(-10, 10)) + 'px';
    el.style.top = ((-this._v3.y * 0.5 + 0.5) * window.innerHeight - 14) + 'px';
    box.appendChild(el);
    setTimeout(() => { el.remove(); }, 640);
  }

  _hurtPlayer(dmg, nx = 0, nz = 0) {
    const G = this.G, P = this.P;
    if (this.state !== STATE.PLAYING || P.hurtIframe > 0) return;
    if (G.time < (P.godT || 0) || G.time < (P.rushInvulnT || 0)) return;
    const pl = P.passives || {};
    const earlyWave = G.waveIdx < 4 && !this._mode().bossRush;
    const lateDmg = earlyWave ? 1 : 1 + Math.min(0.15, 0.01 * Math.max(0, G.waveIdx - 5));
    dmg *= (earlyWave ? 1 : Math.min(1.60, this._dynDmg())) * lateDmg * this._mode().dmg;
    if (G.waveIdx < 10 && !this._mode().bossRush) dmg *= 0.88;   // 前 10 波保留少量缓冲，但恢复受击压力
    if (pl.deangaze) dmg *= 1.10;        // 教导主任的凝视：自身受伤 +10%
    if (this._inReson) dmg *= 0.55;      // 反相共鸣圈内减伤
    dmg *= Math.pow(0.90, (P.stacks && P.stacks.dodge) || 0);   // 侧身躲闪
    P.hurtIframe = earlyWave ? 0.26 : 0.20;
    P.lastHurtT = G.time;          // 脱战回血计时：每次受击都重置（需连续 5 秒未受伤）
    P.stealthT = 0; P.stillT = 0;  // 受击破隐身
    // 反手举报：受击后 2s 内下一发增伤（5s 内最多触发 1 次）
    if (pl.counter && G.time >= (P.counterCd || 0)) {
      P.counterCd = G.time + 5;
      P.counterT = G.time + 2;
      P.counterK = 0.40 + 0.10 * (pl.counter - 1);
    }
    if (P.shield > 0) {
      const ab = Math.min(P.shield, dmg);
      P.shield -= ab;
      dmg -= ab;
      if (this.world) this.world.vfx.shockwave(P.pos.x, 0.95, P.pos.z, 1.9, 0x8dffc4, 0.22, 0.5);
      if (P.shield <= 0) { P.shield = 0; P.shieldT = 0; }
      this._updateHpHud();
      if (dmg <= 0.001) {
        G.dmgFlash = Math.max(G.dmgFlash, 0.22);
        sfx('hit');
        return;
      }
      sfx('shield');
    }
    P.hp -= dmg;
    G.wvHurt = (G.wvHurt || 0) + dmg; G.wvHits = (G.wvHits || 0) + 1;
    P.pos.vx += nx * 3.4;
    P.pos.vz += nz * 3.4;
    G.dmgFlash = 1;
    G.shake = Math.max(G.shake, 0.38);
    sfx('hurt');
    this._updateHpHud();
    if (P.hp <= 0) {
      if (this._tryRevive()) return;
      P.hp = 0;
      this._updateHpHud();
      this._openEnd(false);
    }
  }

  // 致死时的复活判定：体测达标（满 5 层，每局 1 次） / 补考勇气（每局 1 次，3 层起 2 次）
  _tryRevive() {
    const P = this.P, G = this.G, pl = P.passives || {};
    if ((pl.fit || 0) >= 5 && !P.fitRevUsed) {
      P.fitRevUsed = true;
      P.hp = Math.round(P.maxHp * 0.30);
      P.hurtIframe = 1.2; P.lastHurtT = G.time;
      this._reviveFx('体测达标 · 复活');
      return true;
    }
    if ((pl.retake || 0) > 0 && (P.revLeft || 0) > 0) {
      P.revLeft--;
      P.hp = Math.round(P.maxHp * 0.20);
      P.hurtIframe = 1.2; P.lastHurtT = G.time;
      if ((pl.retake || 0) >= 5) P.godT = G.time + 5;
      this._reviveFx('补考勇气 · 复活');
      return true;
    }
    return false;
  }

  _reviveFx(msg) {
    const P = this.P, w = this.world;
    if (w && w.vfx) {
      w.vfx.shockwave(P.pos.x, 0.9, P.pos.z, 6.5, 0x9dffcf, 0.6, 0.7);
      w.vfx.burst(P.pos.x, 1.2, P.pos.z, [0.6, 1, 0.82], 22, 6, 0.6, 0.6);
    }
    sfx('regen');
    this._toast(msg, 1600);
    this._updateHpHud();
  }

  // 连坐：对最近敌人溅射（chain=连锁次数，每跳 70% 衰减；源头在 x,z）
  _jointSplash(x, z, dmg, radius, chain) {
    const hit = new Set();
    let cx = x, cz = z, curDmg = dmg;
    for (let k = 0; k <= chain; k++) {
      let best = null, bd = radius * radius;
      for (const o of this.enemies) {
        if (o.dead || hit.has(o)) continue;
        const d2 = (o.x - cx) * (o.x - cx) + (o.z - cz) * (o.z - cz);
        if (d2 <= bd) { bd = d2; best = o; }
      }
      if (!best) break;
      hit.add(best);
      best._noSplash = true;
      this._applyDamage(best, curDmg, false, best.x, best.def.hover > 0 ? best.def.hover : 1.0, best.z);
      best._noSplash = false;
      cx = best.x; cz = best.z;
      curDmg *= 0.7;
    }
  }

  // 浮游灯 Lv.5：击杀目标时爆裂伤及周围
  _groupBurst(x, y, z) {
    const P = this.P, w = this.world, lv = (P.skillLv && P.skillLv.drone) || 0;
    if (!w || lv < 5) return;
    const r = 3.9;
    const dmg = 24;
    w.vfx.shockwave(x, 0.7, z, r, 0xffd27a, 0.32, 0.4);
    w.vfx.burst(x, y || 0.9, z, [1, 0.82, 0.45], 8, 3.4, 0.32, 0.26);
    const list = this.enemies.slice();
    for (const e of list) {
      if (e.dead) continue;
      if (Math.hypot(e.x - x, e.z - z) <= r + e.radius) {
        e._noSplash = true;
        this._applyDamage(e, dmg * P.damageMul, false, e.x, e.def.hover > 0 ? e.def.hover : 1.0, e.z);
        e._noSplash = false;
      }
    }
  }

  // ---- 技能：默认全部未学；升级三选一解锁 / 升级。全部自动释放（无键位、无槽位上限），技能栏仅展示等级 ----
  _buildSkillSlots() {
    const ui = this.ui, P = this.P;
    if (!ui || !ui.skillBar) return;
    ui.skillBar.innerHTML = '';
    ui.skillSlots = {};
    const order = (P && P.skillOrder) || [];
    order.forEach((sid) => {
      const sk = SKILLS_BY_ID[sid];
      if (!sk) return;
      const btn = h('div', 'kui-btn kui-btn--primary lv-skill lv-skillauto');
      btn.dataset.skill = sk.id;
      const lvNow = (P.skillLv && P.skillLv[sid]) || 1;
      btn.title = sk.name + ' Lv.' + lvNow + '：' + sk.desc + ' · ' + sk.auto;
      btn.appendChild(h('b', '', '', sk.name));
      const note = h('span', 'lv-snote', '', 'Lv.' + lvNow);
      btn.appendChild(note);
      ui.skillBar.appendChild(btn);
      ui.skillSlots[sid] = { btn, note, cool: false, txt: 'Lv.' + lvNow };
    });
    // 触屏「过载」键由 _triggerOver 驱动，不再作为雾爆专属入口（雾爆仍由自动释放 / 槽位键触发）
    if (ui.btnNova) ui.btnNova.classList.remove('is-locked');
  }

  // ---- 主动层：雾能过载（Q / 触屏「超载」）与闪避冲刺（E / 触屏「冲刺」）----
  // 顿帧：短暂把模拟步长压到 6%（只缩放 dt，不影响真实时间计时），带 0.22s 节流防止连杀时卡成幻灯片
  _tryHitstop(sec) {
    if (this.coopMode === 'guest') return;
    const G = this.G;
    if (G.time < (this._hsNext || 0)) return;
    this._hsNext = G.time + 0.22;
    this._hitstopT = Math.max(this._hitstopT || 0, sec);
  }

  // 过载充能：直接命中 / 击杀 / 连杀
  _overGain(v) {
    const G = this.G;
    if (this.state !== STATE.PLAYING || !(v > 0)) return;
    if ((G.over || 0) >= OVERDRIVE.max) return;
    // 边际递减：槽越满充能越慢（前半槽全额，接近满槽约剩一半），中期火力起来后不会一梭子打满
    const k = 1 - OVERDRIVE.falloff * ((G.over || 0) / OVERDRIVE.max);
    G.over = Math.min(OVERDRIVE.max, (G.over || 0) + v * k);
  }

  // 雾能过载：槽满后手动释放 —— 冲击波清场 + 眩晕击退 + 弹药拉满 + 全技能冷却清零并各放一次 + 5s 增益
  _triggerOver() {
    const P = this.P, G = this.G, w = this.world;
    if (this.state !== STATE.PLAYING || !w) return false;
    if (this.coopMode === 'guest') return false;
    if ((G.over || 0) < OVERDRIVE.max) {
      if (G.time >= (this._overHintT || 0)) {
        this._overHintT = G.time + 1.2;
        this._toast('过载未满 · 命中与击杀充能', 700);
      }
      return false;
    }
    G.over = 0;
    P.overT = G.time + OVERDRIVE.buffTime;
    P.reloading = false; P.ammo = P.magSize;
    // 全技能冷却清零，并立即各释放一次（已学的主动技能）
    for (const k of Object.keys(P.skillNext)) P.skillNext[k] = 0;
    for (const sid of (P.skillOrder || []).slice()) this._castSkill(sid, false);
    // 中心冲击：范围伤害 + 眩晕减速 + 击退（Boss 不吃击退，也按折扣吃伤害）
    const px = P.pos.x, pz = P.pos.z;
    const dmg = PLAYER_DEF.damage * OVERDRIVE.dmgBase * P.damageMul;
    for (const e of [...this.enemies]) {
      if (e.dead) continue;
      const dx = e.x - px, dz = e.z - pz;
      const d = Math.hypot(dx, dz) || 1e-4;
      if (d > OVERDRIVE.radius + e.radius) continue;
      const ey = e.def.boss ? 2.6 : (e.def.hover > 0 ? e.def.hover : 1.0);
      this._applyDamage(e, dmg * (e.def.boss ? OVERDRIVE.bossFactor : 1), false, e.x, ey, e.z, { noRedo: true });
      if (!e.dead && !e.def.boss) {
        e.slowT = G.time + OVERDRIVE.stun;
        e.slowK = OVERDRIVE.slow;
        const push = Math.min(4.5, 12 / d + 1.2);
        const [nx2, nz2] = this._clampToZone(e.x + (dx / d) * push, e.z + (dz / d) * push);
        e.x = nx2; e.z = nz2;
      }
    }
    // 视觉：三层冲击环 + 环形粒子喷流 + 尘浪
    w.vfx.shockwave(px, 0.8, pz, OVERDRIVE.radius, 0x9ff6ff, 0.75, 0.5);
    w.vfx.shockwave(px, 0.95, pz, OVERDRIVE.radius * 0.7, 0xffe08a, 0.55, 0.3);
    w.vfx.shockwave(px, 1.1, pz, OVERDRIVE.radius * 0.42, 0xffffff, 0.4, 0.2);
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      const sp = 13 + (i % 3) * 4;
      w.vfx.glow.emit({
        x: px + Math.cos(a) * 0.6, y: 1.0, z: pz + Math.sin(a) * 0.6,
        vx: Math.cos(a) * sp, vy: 1.2 + (i % 5) * 0.4, vz: Math.sin(a) * sp,
        life: 0.55, size0: 0.58, size1: 0.06, color: i % 2 ? [0.6, 0.95, 1] : [1, 0.86, 0.45],
        alpha: 0.8, drag: 2.4,
      });
    }
    w.vfx.puff(px, 1.0, pz, [0.2, 0.34, 0.44], 16, 2.6, 1.1);
    this._overFlash = 0.62;
    this._hitstopT = Math.max(this._hitstopT || 0, 0.16);
    this._slowT = Math.max(this._slowT || 0, 0.6);
    this._hsNext = G.time + 0.6;
    G.shake = Math.max(G.shake, 0.9);
    sfx('over');
    this._toast('雾能过载 · 全技能重置', 1400);
    return true;
  }

  // 闪避冲刺：朝移动输入方向（无输入则朝准星）短距离爆发位移 + 起手无敌帧
  _dash() {
    const P = this.P, G = this.G, w = this.world;
    if (this.state !== STATE.PLAYING || !w) return false;
    if (G.time < (P.dashCd || 0)) return false;
    const K = this.cfg.keys, keys = this.keys, joy = this.joy;
    let f = (keys.has(K.up) ? 1 : 0) - (keys.has(K.down) ? 1 : 0) - (joy ? joy.y : 0);
    let st = (keys.has(K.right) ? 1 : 0) - (keys.has(K.left) ? 1 : 0) + (joy ? joy.x : 0);
    f = clamp(f, -1, 1); st = clamp(st, -1, 1);
    const sinY = Math.sin(P.yaw), cosY = Math.cos(P.yaw);
    let dx = f * -sinY + st * cosY, dz = f * -cosY + st * -sinY;
    const l = Math.hypot(dx, dz);
    if (l < 0.15) { dx = -sinY; dz = -cosY; } else { dx /= l; dz /= l; }
    P.dashT = DASH.time;
    P.dashVX = dx * DASH.speed; P.dashVZ = dz * DASH.speed;
    P.dashCd = G.time + DASH.cd;
    P.hurtIframe = Math.max(P.hurtIframe || 0, DASH.iframe);
    P.stealthT = 0; P.stillT = 0;
    w.vfx.burst(P.pos.x, 1.0, P.pos.z, [0.65, 0.92, 1], 14, 3.2, 0.34, 0.32);
    w.vfx.shockwave(P.pos.x, 0.7, P.pos.z, 2.0, 0x8ef6ff, 0.22, 0.3);
    sfx('dash');
    return true;
  }

  _useNova() { return this._castSkill('nova', true); }

  _castSkill(id, manual) {
    const P = this.P, G = this.G, w = this.world;
    if (this.state !== STATE.PLAYING || !w) return false;
    if (this.coopMode === 'guest') { this._coopSkillSend = id; return false; }
    if (!P.skillLv[id]) return false;                 // 未学会不能放
    const skDef = SKILLS_BY_ID[id];
    if (skDef && (skDef.kind === 'orbit' || skDef.kind === 'drone')) return false;   // 环绕飞剑 / 浮游灯常驻，不走冷却释放
    if (G.time < (P.skillNext[id] || 0)) return false;
    let ok = false;
    if (id === 'nova') ok = this._castNova();
    else if (id === 'volley') ok = this._castVolley();
    else if (id === 'missile') ok = this._castMissile();
    else if (id === 'shield') ok = this._castShield();
    else if (id === 'freeze') ok = this._castFreeze();
    else if (id === 'thunder') ok = this._castThunder();
    else if (id === 'chain') ok = this._castChain();
    else if (id === 'meteor') ok = this._castMeteor();
    else if (id === 'boomerang') ok = this._castBoomerang();
    else if (id === 'blackhole') ok = this._castBlackhole();
    else if (id === 'blade') ok = this._castBlade();
    else if (id === 'nuke') ok = this._castNuke();
    else if (id === 'barrage') ok = this._castBarrage();
    else if (id === 'leech') ok = this._castLeech();
    else if (id === 'turret') ok = this._castTurret();
    else if (id === 'mirror') ok = this._castMirror();
    else if (id === 'storm') ok = this._castStorm();
    else if (id === 'frost') ok = this._castFrost();
    else if (id === 'mine') ok = this._castMine();
    else if (id === 'echo') ok = this._castEcho();
    if (!ok) {
      if (manual && id !== 'nova' && id !== 'shield') this._toast('附近没有目标', 800);
      return false;
    }
    const pl = P.passives || {};
    let cd = P.skillCd[id] || 8;
    // 粉笔袋扩容：技能冷却 -6%/层；施放后 2s 内下一个技能额外 -10%（满 5 层 -20%，不自我连锁）
    if (pl.chalkbag) cd *= 1 - 0.06 * pl.chalkbag;
    // 路灯导航：贴靠边界光幕（3m 内）技能冷却 -10%/层
    if (pl.lamp && this._edgeDist() <= 3) cd *= 1 - 0.10 * pl.lamp;
    if (pl.chalkbag && G.time < (P.castBuffT || 0) && P.castBuffFrom !== id) {
      cd *= 1 - (pl.chalkbag >= 5 ? 0.20 : 0.10);
      P.castBuffT = 0;
    }
    P.skillNext[id] = G.time + Math.max(0.4, cd);
    if (pl.chalkbag) { P.castBuffT = G.time + 2; P.castBuffFrom = id; }
    this._flashSkillSlot(id);
    return true;
  }

  _flashSkillSlot(id) {
    const slot = this.ui && this.ui.skillSlots && this.ui.skillSlots[id];
    if (!slot) return;
    slot.btn.classList.remove('is-fire');
    void slot.btn.offsetWidth;
    slot.btn.classList.add('is-fire');
  }

  _castNova() {
    const G = this.G, P = this.P, w = this.world;
    const px = P.pos.x, pz = P.pos.z;
    w.vfx.shockwave(px, 0.85, pz, P.novaRadius, 0x7df9ff, 0.55, 0.4);
    w.vfx.shockwave(px, 0.9, pz, P.novaRadius * 0.72, 0xb58cff, 0.42, 0.2);
    for (let i = 0; i < 28; i++) {
      const a = (i / 28) * Math.PI * 2;
      const sp = P.novaRadius * 1.8;
      w.vfx.glow.emit({
        x: px + Math.cos(a) * 0.5, y: 0.9, z: pz + Math.sin(a) * 0.5,
        vx: Math.cos(a) * sp, vy: 0.5, vz: Math.sin(a) * sp,
        life: 0.36, size0: 0.55, size1: 0.05, color: [0.55, 0.92, 1], alpha: 0.95, drag: 3.2,
      });
    }
    G.shake = Math.max(G.shake, 0.45);
    sfx('nova');
    for (const e of [...this.enemies]) {
      if (e.dead) continue;
      const dx = e.x - px, dz = e.z - pz;
      const d = Math.hypot(dx, dz) || 1e-4;
      if (d <= P.novaRadius + e.radius * 0.6) {
        this._applyDamage(e, P.novaDmg * P.damageMul, false, e.x, e.def.hover > 0 ? e.def.hover : 1.1, e.z);
        if (!e.dead && !e.def.boss) {
          const push = Math.min(3.4, 10 / d + 1);
          const [nx2, nz2] = this._clampToZone(e.x + (dx / d) * push, e.z + (dz / d) * push);
          e.x = nx2; e.z = nz2;
        }
      }
    }
    return true;
  }

  _castVolley() {
    const P = this.P, G = this.G, w = this.world;
    const targets = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.2);
    if (!targets.length) return false;
    const n = P.volleyCount;
    for (let i = 0; i < n; i++) {
      const e = targets[i % targets.length];
      const ty = e.def.boss ? 3.4 : (e.def.hover > 0 ? e.def.hover : 1.0);
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.5;
      const bx = P.pos.x + Math.cos(a) * 0.45, by = P.pos.y + 0.55, bz = P.pos.z + Math.sin(a) * 0.45;
      const dx = e.x - bx, dy = ty - by, dz = e.z - bz;
      const dl = Math.hypot(dx, dy, dz) || 1;
      const sp = 26;
      this._spawnBolt(bx, by, bz, (dx / dl) * sp, (dy / dl) * sp, (dz / dl) * sp, e, P.volleyDmg * P.damageMul);
    }
    w.vfx.shockwave(P.pos.x, 0.9, P.pos.z, 1.7, 0xa9f7ff, 0.22, 0.6);
    G.shake = Math.max(G.shake, 0.16);
    sfx('volley');
    return true;
  }

  _castMissile() {
    const P = this.P, G = this.G, w = this.world;
    const targets = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.2);
    if (!targets.length) return false;
    // 优先射最近的怪
    targets.sort((a, b) => Math.hypot(a.x - P.pos.x, a.z - P.pos.z) - Math.hypot(b.x - P.pos.x, b.z - P.pos.z));
    const n = Math.min(targets.length, Math.max(1, P.missileCount | 0));
    for (let i = 0; i < n; i++) {
      const e = targets[i];
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.5;
      const bx = P.pos.x + Math.cos(a) * 0.4, by = P.pos.y + 0.72, bz = P.pos.z + Math.sin(a) * 0.4;
      this._spawnBolt(bx, by, bz, Math.cos(a) * 6.5, 5.2, Math.sin(a) * 6.5, e, P.missileDmg * P.damageMul, {
        kind: 'missile', splash: P.missileSplash || PLAYER_DEF.missileSplash, life: 3.6, launch: 0.16,
      });
    }
    w.vfx.shockwave(P.pos.x, 0.85, P.pos.z, 1.5, 0xffd27a, 0.2, 0.5);
    G.shake = Math.max(G.shake, 0.1);
    sfx('missile');
    return true;
  }

  _spawnBolt(x, y, z, vx, vy, vz, target, dmg, opts = {}) {
    const w = this.world;
    if (!w) return;
    const kind = opts.kind || 'bolt';
    if (!this._boltGeo) {
      this._boltGeo = new THREE.SphereGeometry(0.085, 8, 6);
      this._boltMat = new THREE.MeshBasicMaterial({ color: 0xd8fbff });
      this._missileGeo = new THREE.SphereGeometry(0.13, 10, 8);
      this._missileMat = new THREE.MeshBasicMaterial({ color: 0xffd883 });
    }
    let mesh = this.boltPool.pop();
    if (!mesh) {
      mesh = new THREE.Mesh(this._boltGeo, this._boltMat);
      mesh.frustumCulled = false;
    }
    mesh.geometry = kind === 'missile' ? this._missileGeo : this._boltGeo;
    mesh.material = kind === 'missile' ? this._missileMat : this._boltMat;
    mesh.position.set(x, y, z);
    mesh.visible = true;
    if (!mesh.parent) w.scene.add(mesh);
    this.bolts.push({
      x, y, z, vx, vy, vz, target, dmg, mesh, kind,
      life: opts.life || (kind === 'missile' ? 3.6 : 2.6),
      age: 0,
      launch: opts.launch != null ? opts.launch : (kind === 'missile' ? 0.16 : 0),
      splash: opts.splash || 0,
    });
  }

  _updateBolts(dt) {
    const w = this.world;
    if (!w) return;
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      b.life -= dt;
      b.age += dt;
      let t = b.target;
      if (!t || t.dead) {
        let best = null, bd = 1e9;
        for (const e of this.enemies) {
          if (e.dead) continue;
          const d2 = (e.x - b.x) * (e.x - b.x) + (e.z - b.z) * (e.z - b.z);
          if (d2 < bd) { bd = d2; best = e; }
        }
        t = b.target = best || null;
      }
      const curSp = Math.hypot(b.vx, b.vy, b.vz) || 1;
      const homing = !!t && b.age >= (b.launch || 0);
      const sp = b.kind === 'missile' ? (homing ? Math.min(21, curSp + dt * 36) : curSp) : Math.max(curSp, 24);
      if (homing) {
        const ty = t.def.boss ? 3.6 : (t.def.hover > 0 ? t.def.hover : 1.0);
        const tx = t.x - b.x, tyy = ty - b.y, tz = t.z - b.z;
        const dl = Math.hypot(tx, tyy, tz) || 1;
        const k = Math.min(1, dt * (b.kind === 'missile' ? 7.5 : 9));
        b.vx += ((tx / dl) * sp - b.vx) * k;
        b.vy += ((tyy / dl) * sp - b.vy) * k;
        b.vz += ((tz / dl) * sp - b.vz) * k;
        const nl = Math.hypot(b.vx, b.vy, b.vz) || 1;
        b.vx = (b.vx / nl) * sp; b.vy = (b.vy / nl) * sp; b.vz = (b.vz / nl) * sp;
      }
      b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
      b.mesh.position.set(b.x, b.y, b.z);
      const isMis = b.kind === 'missile';
      w.vfx.glow.emit({
        x: b.x, y: b.y, z: b.z, vx: 0, vy: isMis ? -0.2 : 0.2, vz: 0,
        life: isMis ? 0.24 : 0.16, size0: isMis ? 0.46 : 0.32, size1: 0.04,
        color: isMis ? [1, 0.82, 0.45] : [0.6, 0.95, 1], alpha: isMis ? 0.85 : 0.8, drag: 1,
      });
      // 障碍挡下追踪弹（高于障碍顶掠过不算）
      const items = w.obsItems;
      if (items && items.length) {
        const bx0 = b.x - b.vx * dt, bz0 = b.z - b.vz * dt;
        const o = obsLineBlocked(items, bx0, bz0, b.x, b.z, 0.05);
        if (o && b.y < o.h + 0.1) {
          w.vfx.burst(b.x, b.y, b.z, isMis ? [1, 0.82, 0.45] : [0.65, 0.95, 1], 5, 2.6, 0.26, 0.22);
          b.mesh.visible = false;
          if (b.mesh.parent) b.mesh.parent.remove(b.mesh);
          this.boltPool.push(b.mesh);
          this.bolts.splice(i, 1);
          continue;
        }
      }
      let hit = false;
      if (t && !t.dead) {
        const ty = t.def.boss ? 3.2 : (t.def.hover > 0 ? t.def.hover : 0.9);
        const rr = t.radius * 0.85 + (isMis ? 0.5 : 0.35);
        const ddx = t.x - b.x, ddz = t.z - b.z;
        if (ddx * ddx + ddz * ddz <= rr * rr && Math.abs(ty - b.y) <= 1.8) {
          hit = true;
          if (isMis) {
            // 爆炸：主目标全额，范围内其他怪 60% 溅射（先取名单，伤害可能把怪打死摘除）
            const side = b.splash > 0
              ? this.enemies.filter((e) => !e.dead && e !== t && Math.hypot(e.x - t.x, e.z - t.z) <= b.splash + e.radius)
              : [];
            w.vfx.shockwave(t.x, ty, t.z, b.splash || 1.4, 0xffd27a, 0.36, 0.4);
            w.vfx.burst(b.x, b.y, b.z, [1, 0.82, 0.45], 10, 4.5, 0.42, 0.34);
            this._applyDamage(t, b.dmg, false, b.x, b.y, b.z);
            for (const e of side) {
              if (e.dead) continue;
              this._applyDamage(e, b.dmg * 0.6, false, e.x, e.def.hover > 0 ? e.def.hover : 1.0, e.z);
            }
          } else {
            this._applyDamage(t, b.dmg, false, b.x, b.y, b.z);
            w.vfx.burst(b.x, b.y, b.z, [0.65, 0.95, 1], 5, 3, 0.28, 0.24);
            if (b.kind === 'drone' && t.dead) this._groupBurst(t.x, t.def.hover > 0 ? t.def.hover : 0.9, t.z);
            if (b.kind === 'leech') {
              // 吸血粉笔：按本次伤害比例回血
              const P2 = this.P;
              const heal = Math.min(14, b.dmg * (P2.leechRate || 0.25)) * (P2.healMul || 1);
              if (heal > 0 && P2.hp < P2.maxHp) { P2.hp = Math.min(P2.maxHp, P2.hp + heal); this._updateHpHud(); }
            }
          }
        }
      }
      if (hit || b.life <= 0) {
        b.mesh.visible = false;
        if (b.mesh.parent) b.mesh.parent.remove(b.mesh);
        this.boltPool.push(b.mesh);
        this.bolts.splice(i, 1);
      }
    }
  }

  _castShield() {
    const P = this.P, G = this.G, w = this.world;
    P.shieldMax = P.shieldAmt;
    P.shield = P.shieldAmt;
    P.shieldT = P.shieldTime || PLAYER_DEF.shieldTime;
    P.hp = Math.min(P.maxHp, P.hp + P.shieldHeal * (P.healMul || 1));
    const px = P.pos.x, pz = P.pos.z;
    w.vfx.shockwave(px, 0.9, pz, 2.4, 0x8dffc4, 0.5, 0.5);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      w.vfx.glow.emit({
        x: px + Math.cos(a) * 1.0, y: 0.9 + Math.sin(i * 1.7) * 0.5, z: pz + Math.sin(a) * 1.0,
        vx: Math.cos(a) * 1.2, vy: 1.1, vz: Math.sin(a) * 1.2,
        life: 0.7, size0: 0.5, size1: 0.06, color: [0.55, 1, 0.78], alpha: 0.9, drag: 1.5,
      });
    }
    if (!this._shieldMesh) {
      const geo = new THREE.SphereGeometry(1.05, 24, 16);
      const mat = new THREE.MeshBasicMaterial({
        color: 0x8dffc4, transparent: true, opacity: 0.16,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      });
      this._shieldMesh = new THREE.Mesh(geo, mat);
      this._shieldMesh.frustumCulled = false;
      this._shieldMesh.visible = false;
    }
    if (this._shieldMesh.parent !== w.scene) w.scene.add(this._shieldMesh);
    sfx('shield');
    G.shake = Math.max(G.shake, 0.12);
    this._updateHpHud();
    return true;
  }

  _castFreeze() {
    const P = this.P, G = this.G, w = this.world;
    const px = P.pos.x, pz = P.pos.z;
    const hits = [];
    for (const e of this.enemies) {
      if (e.dead) continue;
      const d = Math.hypot(e.x - px, e.z - pz);
      if (d <= P.freezeRadius + e.radius) hits.push(e);
    }
    if (!hits.length) return false;
    for (const e of hits) {
      let dur = P.freezeTime * (e.def.boss ? 0.35 : 1);
      // 教导主任的凝视：对精英 / Boss 施加的控制时间 +50%
      if ((P.passives && P.passives.deangaze) && (e.def.boss || e.type === 'desk' || e.type === 'bucket')) dur *= 1.5;
      e.freezeT = Math.max(e.freezeT || 0, dur);
      this._applyDamage(e, P.freezeDmg * P.damageMul, false, e.x, e.def.hover > 0 ? e.def.hover : 1.1, e.z);
    }
    w.vfx.shockwave(px, 0.9, pz, P.freezeRadius, 0xa9e6ff, 0.6, 0.7);
    w.vfx.shockwave(px, 0.9, pz, P.freezeRadius * 0.6, 0x6fb6ff, 0.45, 0.4);
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2, r = P.freezeRadius * (0.35 + Math.random() * 0.65);
      w.vfx.glow.emit({
        x: px + Math.cos(a) * r, y: 0.4 + Math.random() * 1.6, z: pz + Math.sin(a) * r,
        vx: 0, vy: 0.8, vz: 0, life: 1.0, size0: 0.6, size1: 0.08,
        color: [0.66, 0.9, 1], alpha: 0.85, drag: 2.0,
      });
    }
    sfx('freeze');
    G.shake = Math.max(G.shake, 0.22);
    return true;
  }

  _castThunder() {
    const P = this.P, G = this.G, w = this.world;
    const targets = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.2);
    if (!targets.length) return false;
    // 优先劈当前血量最多的（Boss / 课桌怪），3 道雷不会重复劈同一目标
    targets.sort((a, b) => b.hp - a.hp);
    const n = Math.min(targets.length, P.thunderCount);
    const radius = PLAYER_DEF.thunderRadius, splash = PLAYER_DEF.thunderSplash;
    for (let i = 0; i < n; i++) {
      const t = targets[i];
      if (t.dead) continue;
      const ty = t.def.boss ? 3.4 : (t.def.hover > 0 ? t.def.hover : 1.0);
      // 落雷光柱：从 7m 高处垂直砸到目标，再叠地面冲击环
      for (let k = 0; k < 14; k++) {
        const yy = ty + 0.3 + (k / 13) * 7;
        w.vfx.glow.emit({
          x: t.x + (Math.random() - 0.5) * 0.22, y: yy, z: t.z + (Math.random() - 0.5) * 0.22,
          vx: 0, vy: -9, vz: 0, life: 0.1 + k * 0.006, size0: 0.5, size1: 0.12,
          color: [0.78, 0.9, 1], alpha: 0.95, drag: 0.4,
        });
      }
      w.vfx.shockwave(t.x, ty - 0.4, t.z, radius, 0xcfe6ff, 0.42, 0.7);
      // 溅射列表先取好（_applyDamage 可能击杀并把怪从 enemies 里摘掉）
      const side = this.enemies.filter((e) => !e.dead && e !== t &&
        Math.hypot(e.x - t.x, e.z - t.z) <= radius + e.radius);
      this._applyDamage(t, P.thunderDmg * P.damageMul, false, t.x, ty, t.z);
      for (const e of side) {
        if (e.dead) continue;
        this._applyDamage(e, P.thunderDmg * splash * P.damageMul, false, e.x, e.def.hover > 0 ? e.def.hover : 1.0, e.z);
      }
    }
    sfx('thunder');
    G.shake = Math.max(G.shake, 0.34);
    return true;
  }

  // ---- 连锁电弧：命中最近怪后逐跳弹到附近未命中的怪 ----
  _castChain() {
    const P = this.P, G = this.G, w = this.world;
    const alive = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.25);
    if (!alive.length) return false;
    let cur = null, bd = 1e9;
    for (const e of alive) { const d = Math.hypot(e.x - P.pos.x, e.z - P.pos.z); if (d < bd) { bd = d; cur = e; } }
    if (!cur || bd > 36) return false;
    const used = new Set([cur]);
    let fx = P.pos.x, fy = P.pos.y + 0.95, fz = P.pos.z;
    const hops = Math.max(1, P.chainCount | 0);
    let dmg = P.chainDmg * P.damageMul;
    for (let i = 0; i < hops && cur; i++) {
      const ty = cur.def.boss ? 3.4 : (cur.def.hover > 0 ? cur.def.hover : 1.0);
      w.vfx.arc(fx, fy, fz, cur.x, ty, cur.z, 0x9fe8ff, 0.24, 0.55);
      w.vfx.glow.emit({
        x: cur.x, y: ty, z: cur.z, vx: 0, vy: 0.6, vz: 0,
        life: 0.22, size0: 0.55, size1: 0.05, color: [0.6, 0.92, 1], alpha: 0.9, drag: 2,
      });
      this._applyDamage(cur, dmg, false, cur.x, ty, cur.z);
      fx = cur.x; fy = ty; fz = cur.z;
      dmg *= 0.92;
      let nxt = null, nd = P.chainRange;
      for (const e of this.enemies) {
        if (e.dead || used.has(e) || e.spawnT > 0.25) continue;
        const d = Math.hypot(e.x - cur.x, e.z - cur.z);
        if (d <= nd) { nd = d; nxt = e; }
      }
      if (nxt) { used.add(nxt); cur = nxt; } else break;
    }
    sfx('chain');
    G.shake = Math.max(G.shake, 0.14);
    return true;
  }

  // ---- 天降陨石：预警圈 0.8s 后，陨石从 28m 高空斜向砸落（带火尾 + 烟迹），落地爆炸 + 焦痕 + 碎石 ----
  _castMeteor() {
    const P = this.P, G = this.G, w = this.world;
    const targets = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.25);
    if (!targets.length) return false;
    targets.sort((a, b) => Math.hypot(a.x - P.pos.x, a.z - P.pos.z) - Math.hypot(b.x - P.pos.x, b.z - P.pos.z));
    const n = Math.min(targets.length, Math.max(1, P.meteorCount | 0));
    const fuse = 0.8;
    for (let i = 0; i < n; i++) {
      const e = targets[i];
      const tx = e.x + (Math.random() - 0.5) * 1.3, tz = e.z + (Math.random() - 0.5) * 1.3;
      w.vfx.spawnMark(tx, tz, fuse, P.meteorRadius, 0xffb347);
      // 入射方向：每颗随机方位；起点离落点水平 15m、高 28m，用单位方向向量 × 速率，保证 fuse 秒后恰好落到落点
      const az = Math.random() * Math.PI * 2;
      const hDist = 15, h0 = 28, yEnd = 0.6;
      const sx = tx - Math.cos(az) * hDist, sz = tz - Math.sin(az) * hDist;
      const L = Math.hypot(hDist, h0 - yEnd);
      const speed = L / fuse;
      const vx = (Math.cos(az) * hDist / L) * speed;
      const vz = (Math.sin(az) * hDist / L) * speed;
      const vy = (-(h0 - yEnd) / L) * speed;
      const rock = this._fx({
        kind: 'rock', mat: 'rockM', x: sx, y: h0, z: sz, vx, vy, vz,
        sx: 0.55, sy: 0.55, sz: 0.55, life: fuse + 0.05, fadeAt: 0.02, spinX: 3.2, spinY: 4.1,
        tick: (f, dt) => {
          // 火尾：沿速度反方向喷
          const sp = Math.hypot(f.vx, f.vy, f.vz) || 1;
          const bx = -f.vx / sp, by = -f.vy / sp, bz = -f.vz / sp;
          const jitter = () => (Math.random() - 0.5) * 0.35;
          w.vfx.glow.emit({ x: f.x + jitter(), y: f.y + jitter(), z: f.z + jitter(), vx: bx * 3 + jitter(), vy: by * 3 + 0.4, vz: bz * 3 + jitter(), life: 0.42, size0: 0.75, size1: 0.08, color: [1, 0.62, 0.22], alpha: 0.95, drag: 1.6 });
          w.vfx.glow.emit({ x: f.x + jitter(), y: f.y + jitter(), z: f.z + jitter(), vx: bx * 1.4 + jitter(), vy: by * 1.4 + 0.9, vz: bz * 1.4 + jitter(), life: 0.7, size0: 0.5, size1: 1.1, color: [0.36, 0.3, 0.26], alpha: 0.42, drag: 0.8 });
          if (Math.random() < 0.5) w.vfx.glow.emit({ x: f.x, y: f.y, z: f.z, vx: jitter() * 2, vy: 1.5, vz: jitter() * 2, life: 0.3, size0: 0.28, size1: 0.02, color: [1, 0.92, 0.6], alpha: 1, drag: 2 });
        },
        onEnd: (f) => this._meteorImpact(tx, tz, P.meteorRadius, P.meteorDmg * P.damageMul),   // 用落点而非 f.x/f.z：帧步长不整除时会有残差
      });
      if (rock) {
        // 入场瞬间天上一道亮线（提示来源方向）
        w.vfx.tracer && w.vfx.tracer(sx, h0, sz, tx, 0.6, tz, 0xffd08a, 0.18, 0.55);
      }
      this._delayed.push({ kind: 'meteor', t: fuse, x: tx, z: tz, r: P.meteorRadius, dmg: P.meteorDmg * P.damageMul });
    }
    sfx('meteor');
    return true;
  }

  // 陨石落地：爆炸 + 焦痕 + 碎石飞溅（伤害仍走 _delayed 的 meteor 条目，这里只管画面）
  _meteorImpact(x, z, r, dmg) {
    const w = this.world, G = this.G;
    if (!w) return;
    const A = this._fxAssets();
    const gy = (G && G.groundY) || 0;
    const pyH = r * 0.85;   // 火柱高度（圆柱几何以中心为原点，位置要抬到 底=地面）
    // 焦痕（不透明贴地圆盘，慢淡）
    const sc = new THREE.Mesh(A.scorch, A.scorchM.clone());
    sc.rotation.x = -Math.PI / 2;
    sc.position.set(x, gy + 0.04, z);
    sc.scale.setScalar(r * 0.95);
    sc.renderOrder = 0;   // 与预警圈/冲击环同批深度排序：焦痕离相机更远先画，不会盖住贴地提示
    w.scene.add(sc);
    this._fxList.push({ mesh: sc, kind: 'scorch', x, y: gy + 0.04, z, vx: 0, vy: 0, vz: 0, rx: -Math.PI / 2, ry: 0, rz: 0, spinX: 0, spinY: 0, spinZ: 0, sx: r * 0.95, sy: r * 0.95, sz: r * 0.95, grow: 0, life: 4.5, t: 4.5, fadeAt: 0.5, gravity: 0, onEnd: null, ground: null, tick: null, baseOpacity: 0.62 });
    // 地面火池（软边圆盘）+ 低矮火柱 + 三重细环冲击波 + 粒子火球/烟
    // 不再用整颗加色发光球体做"烟盖"：贴近镜头就是整屏白球，糊掉整个画面；
    // 加色粒子的总能量也要压住：多发陨石同屏时，单发留白也要小（否则 4 发叠出白屏）
    this._fx({ kind: 'disc', x, y: gy + 0.09, z, rx: -Math.PI / 2, sx: r * 0.62, sy: r * 0.62, sz: 1, grow: 0.9, life: 0.38, fadeAt: 0.5, mat: 'discWarm' });
    this._fx({ kind: 'pillar', mat: 'pillarWarm', x, y: gy + 0.05 + pyH * 0.5, z, sx: r * 0.24, sy: pyH, sz: r * 0.24, grow: 0.6, life: 0.36, fadeAt: 0.45 });
    w.vfx.shockwave(x, gy + 0.2, z, r * 2.0, 0xff8a3a, 0.66, 0.4);
    w.vfx.shockwave(x, gy + 0.17, z, r * 1.35, 0xffb347, 0.5, 0.3);
    w.vfx.shockwave(x, gy + 0.14, z, r * 0.85, 0xffe6b0, 0.34, 0.2);
    w.vfx.burst(x, gy + 0.5, z, [1, 0.6, 0.25], 14, 6.5, 0.46, 0.5);
    // 粒子火球：亮橙 glow 团（少量、小颗、低透明；多发叠加也留得出层次）
    for (let k = 0; k < 7; k++) {
      const a = Math.random() * Math.PI * 2, rr = Math.random() * r * 0.4;
      w.vfx.glow.emit({
        x: x + Math.cos(a) * rr, y: gy + 0.4 + Math.random() * 0.8, z: z + Math.sin(a) * rr,
        vx: Math.cos(a) * 1.4, vy: 1.8 + Math.random() * 2.0, vz: Math.sin(a) * 1.4,
        life: 0.28 + Math.random() * 0.22, size0: 0.45 + Math.random() * 0.3, size1: 0.08,
        color: [1, 0.52 + Math.random() * 0.2, 0.18], alpha: 0.55, drag: 1.8,
      });
    }
    w.vfx.puff(x, gy + 0.5, z, [0.22, 0.16, 0.12], 10, 2.4, 1.2);
    w.vfx.puff(x, gy + 0.9, z, [0.5, 0.26, 0.1], 5, 1.4, 0.6);
    // 岩石碎片：8 片带重力的碎块向外弹开
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + Math.random() * 0.4;
      const sp = 4 + Math.random() * 3;
      this._fx({ kind: 'rock', mat: 'rockM', x, y: gy + 0.5, z, vx: Math.cos(a) * sp, vy: 4 + Math.random() * 3, vz: Math.sin(a) * sp, sx: 0.14, sy: 0.14, sz: 0.14, gravity: 14, ground: gy + 0.12, spinX: 6, spinY: 5, life: 1.1 + Math.random() * 0.3, fadeAt: 0.35 });
    }
    // 径向火星
    for (let k = 0; k < 18; k++) {
      const a = (k / 18) * Math.PI * 2;
      w.vfx.glow.emit({ x, y: 0.5, z, vx: Math.cos(a) * 9, vy: 2.6 + Math.random() * 2, vz: Math.sin(a) * 9, life: 0.5, size0: 0.4, size1: 0.04, color: [1, 0.72, 0.3], alpha: 0.9, drag: 2.2 });
    }
    if (G) G.shake = Math.max(G.shake, 0.42);
  }

  // ---- 回旋粉笔：飞出到最大距离后折返追踪玩家，来回都能穿透伤害 ----
  _castBoomerang() {
    const P = this.P, G = this.G, w = this.world;
    const targets = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.25);
    if (!targets.length) return false;
    if (!this._boomGeo) {
      this._boomGeo = new THREE.TorusGeometry(0.3, 0.06, 6, 14);
      this._boomMat = new THREE.MeshBasicMaterial({ color: 0xfff0a8 });
    }
    const n = Math.max(1, P.boomCount | 0);
    for (let i = 0; i < n; i++) {
      const a = P.yaw + (i - (n - 1) / 2) * 0.2;
      const dx = -Math.sin(a), dz = -Math.cos(a);
      const mesh = new THREE.Mesh(this._boomGeo, this._boomMat);
      mesh.frustumCulled = false;
      w.scene.add(mesh);
      this._booms.push({
        x: P.pos.x + dx * 0.7, y: P.pos.y + 0.95, z: P.pos.z + dz * 0.7,
        dx, dz, sp: Math.max(17, P.boomRange * 1.5), maxD: P.boomRange,
        out: true, traveled: 0, spin: 0, mesh, dmg: P.boomDmg * P.damageMul,
        trail: 0,
      });
    }
    G.shake = Math.max(G.shake, 0.1);
    sfx('boom');
    return true;
  }

  _updateBooms(dt) {
    const P = this.P, G = this.G, w = this.world;
    for (let i = this._booms.length - 1; i >= 0; i--) {
      const b = this._booms[i];
      const ox = b.x, oz = b.z;
      if (b.out) {
        b.sp *= Math.exp(-1.15 * dt);
        const step = b.sp * dt;
        b.x += b.dx * step; b.z += b.dz * step;
        b.traveled += step;
        if (b.traveled >= b.maxD || b.sp < 5.5) b.out = false;
      } else {
        const tx = P.pos.x - b.x, tz = P.pos.z - b.z;
        const d = Math.hypot(tx, tz) || 1;
        b.sp = Math.min(30, b.sp + 16 * dt);
        b.x += (tx / d) * b.sp * dt; b.z += (tz / d) * b.sp * dt;
        if (d < 1.15) {
          if (b.mesh.parent) b.mesh.parent.remove(b.mesh);
          this._booms.splice(i, 1);
          continue;
        }
      }
      b.spin += dt * 16;
      b.mesh.position.set(b.x, b.y, b.z);
      b.mesh.rotation.set(b.spin * 0.6, b.spin, b.spin * 0.3);
      b.trail -= dt;
      if (b.trail <= 0) {
        b.trail = 0.03;
        w.vfx.glow.emit({
          x: b.x, y: b.y, z: b.z, vx: 0, vy: 0.2, vz: 0,
          life: 0.2, size0: 0.36, size1: 0.03, color: [1, 0.9, 0.55], alpha: 0.8, drag: 1.2,
        });
      }
      // 障碍挡下回旋粉笔
      const items = w.obsItems;
      if (items && items.length) {
        const o = obsLineBlocked(items, ox, oz, b.x, b.z, 0.05);
        if (o && b.y < o.h + 0.1) {
          w.vfx.burst(b.x, b.y, b.z, [1, 0.9, 0.55], 5, 2.5, 0.26, 0.22);
          if (b.mesh.parent) b.mesh.parent.remove(b.mesh);
          this._booms.splice(i, 1);
          continue;
        }
      }
      const list = this.enemies.slice();
      for (const e of list) {
        if (e.dead || G.time < (e.boomNext || 0)) continue;
        const ey = e.def.boss ? 3.0 : (e.def.hover > 0 ? e.def.hover : 0.9);
        const ddx = e.x - b.x, ddz = e.z - b.z;
        const rr = e.radius + 0.5;
        if (ddx * ddx + ddz * ddz <= rr * rr && Math.abs(ey - b.y) < 1.9) {
          e.boomNext = G.time + 0.35;
          this._applyDamage(e, b.dmg, false, b.x, b.y, b.z);
        }
      }
    }
  }

  // ---- 引力黑洞：持续把范围内怪往中心吸，并每 0.4 秒绞伤一次 ----
  _castBlackhole() {
    const P = this.P, G = this.G, w = this.world;
    const targets = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.25 && Math.hypot(e.x - P.pos.x, e.z - P.pos.z) < 34);
    if (!targets.length) return false;
    let cx = targets[0].x, cz = targets[0].z, bestScore = -1;
    for (const e of targets) {
      let s = 0;
      for (const o of targets) if (o !== e && Math.hypot(o.x - e.x, o.z - e.z) <= P.bhRadius) s++;
      if (s > bestScore) { bestScore = s; cx = e.x; cz = e.z; }
    }
    if (!this._bhGeo) {
      this._bhGeo = new THREE.SphereGeometry(0.5, 16, 12);
      this._bhMat = new THREE.MeshBasicMaterial({ color: 0x12061f });
      this._bhRingGeo = new THREE.TorusGeometry(1.1, 0.055, 6, 28);
      this._bhRingMat = new THREE.MeshBasicMaterial({ color: 0xc07bff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
    }
    const grp = new THREE.Group();
    const core = new THREE.Mesh(this._bhGeo, this._bhMat);
    grp.add(core);
    const rings = [];
    for (let i = 0; i < 2; i++) {
      const r = new THREE.Mesh(this._bhRingGeo, this._bhRingMat);
      r.rotation.x = Math.PI / 2 + i * 0.7;
      r.rotation.z = i * 1.1;
      grp.add(r);
      rings.push(r);
    }
    grp.position.set(cx, 1.15, cz);
    w.scene.add(grp);
    this._bhs.push({ x: cx, z: cz, y: 1.15, r: P.bhRadius, t: P.bhDur, dur: P.bhDur, tick: 0.12, grp, core, rings, spin: 0 });
    G.shake = Math.max(G.shake, 0.18);
    sfx('blackhole');
    return true;
  }

  // ===========================================================================
  // 第二批技能（10 个）
  // ===========================================================================
  // ---- 万剑归宗：怪群中心上空连续落下剑雨 ----
  _castBlade() {
    const P = this.P, w = this.world;
    const targets = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.25 && Math.hypot(e.x - P.pos.x, e.z - P.pos.z) < 30);
    if (targets.length < 2 && this.enemies.filter((e) => !e.dead).length < 2) return false;
    // 怪群中心
    let cx = 0, cz = 0;
    for (const e of targets) { cx += e.x; cz += e.z; }
    cx /= targets.length; cz /= targets.length;
    const n = Math.max(1, P.bladeCount | 0);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.6;
      const r = Math.random() * P.bladeRadius;
      const tx = cx + Math.cos(a) * r, tz = cz + Math.sin(a) * r;
      w.vfx.spawnMark(tx, tz, 0.55, 0.9, 0xd8fbff);
      // 天上盘旋的剑影（预警 + 氛围）：在落点上空 9m 处绕圈，落剑时消失
      this._fx({ kind: 'sword', x: tx, y: 9 + Math.random() * 2, z: tz, rx: Math.PI, scale: 1, life: 0.55 + i * 0.07, fadeAt: 0.25, spinY: 4 });
      this._delayed.push({ kind: 'blade', t: 0.55 + i * 0.07, x: tx, z: tz, dmg: P.bladeDmg * P.damageMul });
    }
    // 中心聚能光柱（蓄势）
    this._fx({ kind: 'pillar', x: cx, y: 7, z: cz, sx: 1.6, sy: 14, sz: 1.6, life: 0.5, grow: -1.2, fadeAt: 0.9, mat: 'pillarM' });
    w.vfx.shockwave(cx, 0.2, cz, P.bladeRadius + 1, 0xd8fbff, 0.5, 0.3);
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      w.vfx.glow.emit({ x: cx + Math.cos(a) * (P.bladeRadius + 1), y: 0.3, z: cz + Math.sin(a) * (P.bladeRadius + 1), vx: -Math.cos(a) * 6, vy: 5, vz: -Math.sin(a) * 6, life: 0.45, size0: 0.4, size1: 0.05, color: [0.75, 0.95, 1], alpha: 0.9, drag: 1 });
    }
    sfx('volley');
    this.G.shake = Math.max(this.G.shake, 0.18);
    return true;
  }

  // ---- 核能粉笔：投掷核弹，引信后巨型爆炸 ----
  _castNuke() {
    const P = this.P, G = this.G, w = this.world;
    const alive = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.4);
    const boss = alive.find((e) => e.def.boss);
    if (alive.length < 4 && !boss) return false;
    // 优先砸 Boss，否则砸怪最密集处
    let cx, cz;
    if (boss) { cx = boss.x; cz = boss.z; }
    else {
      let best = null, bestN = -1;
      for (const e of alive) {
        let n = 0;
        for (const o of alive) if (Math.hypot(o.x - e.x, o.z - e.z) <= P.nukeRadius * 0.7) n++;
        if (n > bestN) { bestN = n; best = e; }
      }
      cx = best.x; cz = best.z;
    }
    w.vfx.spawnMark(cx, cz, P.nukeFuse, P.nukeRadius, 0xfff1a6);
    // 核弹本体：从 22m 高空落下，落到 1.2m 悬停（引信期间持续发光）
    this._fx({ kind: 'cloud', x: cx, y: 22, z: cz, sx: 0.7, sy: 1.1, sz: 0.7, vy: -(22 - 1.2) / P.nukeFuse, life: P.nukeFuse, fadeAt: 0.02, mat: 'cloudOrange', spinY: 2 });
    // 落点吸能：周围空气往中心拉
    for (let k = 0; k < 30; k++) {
      const a = (k / 30) * Math.PI * 2, r0 = P.nukeRadius * 1.3;
      w.vfx.glow.emit({ x: cx + Math.cos(a) * r0, y: 0.4 + Math.random() * 2, z: cz + Math.sin(a) * r0, vx: -Math.cos(a) * (r0 / P.nukeFuse), vy: 0.5, vz: -Math.sin(a) * (r0 / P.nukeFuse), life: P.nukeFuse * 0.95, size0: 0.3, size1: 0.6, color: [1, 0.85, 0.4], alpha: 0.7, drag: 0 });
    }
    this._delayed.push({ kind: 'nuke', t: P.nukeFuse, x: cx, z: cz, r: P.nukeRadius, dmg: P.nukeDmg * P.damageMul });
    sfx('meteor');
    return true;
  }

  // ---- 齐射火箭：朝最近怪群扇形连射 ----
  _castBarrage() {
    const P = this.P, w = this.world;
    const targets = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.2);
    if (targets.length < 2) return false;
    targets.sort((a, b) => Math.hypot(a.x - P.pos.x, a.z - P.pos.z) - Math.hypot(b.x - P.pos.x, b.z - P.pos.z));
    const n = Math.max(1, P.barrageCount | 0);
    for (let i = 0; i < n; i++) {
      const e = targets[i % Math.min(3, targets.length)];
      const jx = (Math.random() - 0.5) * 3, jz = (Math.random() - 0.5) * 3;
      const bx = P.pos.x + (Math.random() - 0.5) * 0.8, by = P.pos.y + 0.6 + Math.random() * 0.5, bz = P.pos.z + (Math.random() - 0.5) * 0.8;
      this._spawnBolt(bx, by, bz, (e.x + jx - bx) * 1.1, 7.5, (e.z + jz - bz) * 1.1, null, P.barrageDmg * P.damageMul, {
        kind: 'missile', splash: P.barrageRadius, life: 3.2, launch: 0.12,
      });
    }
    sfx('missile');
    this.G.shake = Math.max(this.G.shake, 0.1);
    return true;
  }

  // ---- 吸血粉笔：追踪血箭，按伤害回血 ----
  _castLeech() {
    const P = this.P, w = this.world;
    const targets = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.2);
    if (!targets.length) return false;
    const n = 5;
    for (let i = 0; i < n; i++) {
      const e = targets[i % targets.length];
      const ty = e.def.boss ? 3.4 : (e.def.hover > 0 ? e.def.hover : 1.0);
      const a = (i / n) * Math.PI * 2;
      const bx = P.pos.x + Math.cos(a) * 0.5, by = P.pos.y + 0.5, bz = P.pos.z + Math.sin(a) * 0.5;
      const dx = e.x - bx, dy = ty - by, dz = e.z - bz;
      const dl = Math.hypot(dx, dy, dz) || 1;
      const sp = 22;
      this._spawnBolt(bx, by, bz, (dx / dl) * sp, (dy / dl) * sp, (dz / dl) * sp, e, P.leechDmg * P.damageMul, { kind: 'leech', life: 2.4 });
    }
    sfx('volley');
    return true;
  }

  // ---- 自动炮台：前方架设，持续点射（三脚底座 + 旋转炮塔 + 双管 + 发光核心）----
  _ensureTurretAssets() {
    if (this._turretAssets) return;
    const std = (c, r, m, e, ei) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m, emissive: e || 0x000000, emissiveIntensity: ei || 1 });
    const A = {
      legGeo: new THREE.CylinderGeometry(0.05, 0.08, 0.55, 6),
      footGeo: new THREE.CylinderGeometry(0.1, 0.13, 0.06, 8),
      hubGeo: new THREE.CylinderGeometry(0.26, 0.3, 0.14, 12),
      baseGeo: new THREE.CylinderGeometry(0.3, 0.34, 0.18, 12),
      turretGeo: new THREE.SphereGeometry(0.3, 12, 8),
      barrelGeo: new THREE.CylinderGeometry(0.045, 0.06, 0.7, 8),
      muzzleGeo: new THREE.TorusGeometry(0.07, 0.02, 6, 12),
      coreGeo: new THREE.SphereGeometry(0.09, 10, 8),
      ringGeo: new THREE.TorusGeometry(0.36, 0.02, 6, 24),
      antennaGeo: new THREE.CylinderGeometry(0.01, 0.015, 0.35, 5),
      tipGeo: new THREE.SphereGeometry(0.03, 6, 5),
      legMat: std(0x3a4552, 0.5, 0.7),
      footMat: std(0x1c222a, 0.6, 0.6),
      hubMat: std(0x6a7a8a, 0.35, 0.8),
      turretMat: std(0x4b6b8a, 0.4, 0.6, 0x1c3a52, 0.6),
      barrelMat: std(0x9aa6b2, 0.3, 0.85),
      muzzleMat: new THREE.MeshBasicMaterial({ color: 0x9df3ff }),
      coreMat: new THREE.MeshBasicMaterial({ color: 0x7df9ff }),
      ringMat: new THREE.MeshBasicMaterial({ color: 0x7df9ff, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }),
      antennaMat: std(0x9aa6b2, 0.3, 0.85),
      tipMat: new THREE.MeshBasicMaterial({ color: 0xff6a7a }),
    };
    this._turretAssets = A;
  }

  _buildTurret(x, z, yaw) {
    this._ensureTurretAssets();
    const A = this._turretAssets;
    const grp = new THREE.Group();
    // 三脚底座（三条腿向外张开）
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const leg = new THREE.Mesh(A.legGeo, A.legMat);
      leg.position.set(Math.cos(a) * 0.22, 0.26, Math.sin(a) * 0.22);
      leg.rotation.set(Math.sin(a) * 0.55, 0, -Math.cos(a) * 0.55);
      grp.add(leg);
      const foot = new THREE.Mesh(A.footGeo, A.footMat);
      foot.position.set(Math.cos(a) * 0.4, 0.03, Math.sin(a) * 0.4);
      grp.add(foot);
    }
    // 中心轴 + 底盘
    const hub = new THREE.Mesh(A.hubGeo, A.hubMat);
    hub.position.y = 0.5;
    grp.add(hub);
    const base = new THREE.Mesh(A.baseGeo, A.legMat);
    base.position.y = 0.6;
    grp.add(base);
    // 旋转炮塔（独立 Group，索敌时旋转它）
    const turret = new THREE.Group();
    turret.position.y = 0.78;
    const head = new THREE.Mesh(A.turretGeo, A.turretMat);
    head.scale.set(1.05, 0.8, 1.15);
    turret.add(head);
    // 双管（左右对称）
    const barrels = [];
    for (const sx of [-0.1, 0.1]) {
      const b = new THREE.Mesh(A.barrelGeo, A.barrelMat);
      b.rotation.x = Math.PI / 2;
      b.position.set(sx, 0.02, -0.42);
      turret.add(b);
      const mz = new THREE.Mesh(A.muzzleGeo, A.muzzleMat);
      mz.position.set(sx, 0.02, -0.78);
      turret.add(mz);
      barrels.push(b);
    }
    // 发光核心（炮塔正前方）
    const core = new THREE.Mesh(A.coreGeo, A.coreMat);
    core.position.set(0, 0.08, -0.28);
    turret.add(core);
    // 天线（炮塔顶部）
    const ant = new THREE.Mesh(A.antennaGeo, A.antennaMat);
    ant.position.set(0.12, 0.38, 0.1);
    ant.rotation.z = -0.3;
    turret.add(ant);
    const tip = new THREE.Mesh(A.tipGeo, A.tipMat);
    tip.position.set(0.17, 0.55, 0.1);
    turret.add(tip);
    grp.add(turret);
    // 底座光环（持续旋转，标识工作范围）
    const ring = new THREE.Mesh(A.ringGeo, A.ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.08;
    grp.add(ring);
    grp.position.set(x, 0, z);
    grp.rotation.y = yaw || 0;
    grp.scale.setScalar(0.01);
    return { grp, turret, barrels, core, ring, tip };
  }

  _castTurret() {
    const P = this.P, w = this.world;
    if (this.enemies.filter((e) => !e.dead).length < 2) return false;
    const a = P.yaw;
    const tx = P.pos.x - Math.sin(a) * 2.4, tz = P.pos.z - Math.cos(a) * 2.4;
    const parts = this._buildTurret(tx, tz, a);
    w.scene.add(parts.grp);
    this._turrets.push({ x: tx, z: tz, ...parts, t: P.turretDur, cd: 0.3, born: 0, muzzleT: 0 });
    // 架设冲击
    w.vfx.shockwave(tx, 0.1, tz, 2.2, 0x7df9ff, 0.4, 0.2);
    w.vfx.burst(tx, 0.5, tz, [0.55, 0.92, 1], 8, 3.5, 0.34, 0.35);
    sfx('shield');
    return true;
  }

  _updateTurrets(dt) {
    const P = this.P, w = this.world;
    if (!w) return;
    for (let i = this._turrets.length - 1; i >= 0; i--) {
      const t = this._turrets[i];
      t.t -= dt;
      if (t.born < 1) t.born = Math.min(1, t.born + dt * 4);
      const lifeK = Math.min(1, t.t / 0.35);
      t.grp.scale.setScalar(Math.max(0.01, t.born * lifeK));
      if (t.t <= 0) {
        // 拆除：缩回 + 小烟
        w.vfx.puff(t.x, 0.4, t.z, [0.2, 0.26, 0.32], 5, 1.2, 0.6);
        if (t.grp.parent) t.grp.parent.remove(t.grp);
        this._turrets.splice(i, 1);
        continue;
      }
      t.cd -= dt;
      t.muzzleT = Math.max(0, t.muzzleT - dt);
      t.ring.rotation.z += dt * 1.8;
      t.tip.material = (Math.sin(this.G.time * 6) > 0) ? this._turretAssets.tipMat : this._turretAssets.coreMat;
      // 索敌
      let tgt = null, bd = 18;
      for (const e of this.enemies) {
        if (e.dead || e.spawnT > 0.25) continue;
        const d = Math.hypot(e.x - t.x, e.z - t.z);
        if (d < bd) { bd = d; tgt = e; }
      }
      if (tgt) {
        const ang = Math.atan2(tgt.x - t.x, tgt.z - t.z);
        // 平滑转向
        let dy = ang - t.turret.rotation.y;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        t.turret.rotation.y += dy * Math.min(1, dt * 10);
        t.core.scale.setScalar(1 + Math.sin(this.G.time * 12) * 0.15);
        if (t.cd <= 0) {
          t.cd = 1 / Math.max(0.4, P.turretRate);
          const ty = tgt.def.boss ? 3.4 : (tgt.def.hover > 0 ? tgt.def.hover : 1.0);
          const sx = t.x + Math.sin(t.turret.rotation.y) * 0.78, sz = t.z + Math.cos(t.turret.rotation.y) * 0.78;
          const dx = tgt.x - sx, dy2 = ty - 0.9, dz = tgt.z - sz;
          const dl = Math.hypot(dx, dy2, dz) || 1;
          const sp = 34;
          // 交替用左右管
          const side = (t.shots = (t.shots || 0) + 1) % 2 ? 0.1 : -0.1;
          const ox = Math.cos(t.turret.rotation.y) * side, oz = -Math.sin(t.turret.rotation.y) * side;
          this._spawnBolt(sx + ox, 0.9, sz + oz, (dx / dl) * sp, (dy2 / dl) * sp, (dz / dl) * sp, tgt, P.turretDmg * P.damageMul, { life: 1.4 });
          t.muzzleT = 0.08;
          w.vfx.glow.emit({ x: sx + ox, y: 0.9, z: sz + oz, vx: 0, vy: 0, vz: 0, life: 0.1, size0: 0.4, size1: 0.04, color: [0.62, 0.95, 1], alpha: 0.95, drag: 1 });
          // 后坐：炮塔轻微后缩
          t.turret.position.z = 0.06;
        }
      }
      t.turret.position.z *= Math.exp(-14 * dt);
      // 枪口发光（开火瞬间）
      for (const b of t.barrels) {
        b.material = t.muzzleT > 0 ? this._turretAssets.muzzleMat : this._turretAssets.barrelMat;
      }
    }
  }

  // ---- 镜像分身：两侧召唤分身同步开火 ----
  _castMirror() {
    const P = this.P, w = this.world;
    if (this.enemies.filter((e) => !e.dead).length < 3) return false;
    if (!this._mirrorGeo) {
      this._mirrorGeo = new THREE.CapsuleGeometry(0.26, 0.9, 4, 10);
      this._mirrorMat = new THREE.MeshBasicMaterial({ color: 0x9df3ff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false });
    }
    const n = Math.max(1, P.mirrorCount | 0);
    // 召唤：玩家脚下紫光 + 从身体里"抽出"分身的闪光
    w.vfx.shockwave(P.pos.x, 0.9, P.pos.z, 2.6, 0x9df3ff, 0.4, 0.3);
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      w.vfx.glow.emit({ x: P.pos.x, y: P.pos.y + 0.9, z: P.pos.z, vx: Math.cos(a) * 4, vy: 1.5, vz: Math.sin(a) * 4, life: 0.35, size0: 0.4, size1: 0.04, color: [0.65, 0.95, 1], alpha: 0.9, drag: 2.5 });
    }
    for (let i = 0; i < n; i++) {
      const a = P.yaw + (i % 2 === 0 ? 1 : -1) * (0.9 + Math.floor(i / 2) * 0.7);
      const mx = P.pos.x - Math.sin(a) * 1.7, mz = P.pos.z - Math.cos(a) * 1.7;
      const grp = new THREE.Group();
      const m = new THREE.Mesh(this._mirrorGeo, this._mirrorMat);
      m.position.y = 0.95;
      grp.add(m);
      // 分身头顶光环（标识）—— 用特效池的 ring 几何，不依赖浮游灯是否初始化
      if (!this._mirrorHaloGeo) this._mirrorHaloGeo = new THREE.TorusGeometry(0.27, 0.025, 5, 16);
      const halo = new THREE.Mesh(this._mirrorHaloGeo, this._mirrorMat);
      halo.rotation.x = Math.PI / 2;
      halo.position.y = 1.75;
      halo.scale.setScalar(1.4);
      grp.add(halo);
      grp.position.set(mx, 0, mz);
      w.scene.add(grp);
      this._mirrors.push({ grp, t: P.mirrorDur, cd: 0, side: i, born: 0, halo });
      // 出场：从玩家位置滑到分身位
      this._fx({ kind: 'ghost', x: P.pos.x, y: 0.95, z: P.pos.z, vx: (mx - P.pos.x) * 6, vy: 0, vz: (mz - P.pos.z) * 6, life: 0.25, fadeAt: 0.5, mat: 'ghostM' });
    }
    sfx('shield');
    return true;
  }

  _updateMirrors(dt) {
    const P = this.P, w = this.world;
    if (!w) return;
    for (let i = this._mirrors.length - 1; i >= 0; i--) {
      const m = this._mirrors[i];
      m.t -= dt;
      if (m.t <= 0) { if (m.grp.parent) m.grp.parent.remove(m.grp); this._mirrors.splice(i, 1); continue; }
      // 跟随玩家两侧
      const a = P.yaw + (m.side % 2 === 0 ? 1 : -1) * (0.9 + Math.floor(m.side / 2) * 0.7);
      m.born = Math.min(1, (m.born || 0) + dt * 5);
      m.grp.position.set(P.pos.x - Math.sin(a) * 1.7, 0, P.pos.z - Math.cos(a) * 1.7);
      m.grp.rotation.y = P.yaw;
      m.grp.scale.setScalar(0.6 + 0.4 * m.born);
      if (m.halo) m.halo.rotation.z += dt * 3;
      // 残影：每 0.08s 留一道
      m.ghostT = (m.ghostT || 0) - dt;
      if (m.ghostT <= 0) { m.ghostT = 0.08; this._fx({ kind: 'ghost', x: m.grp.position.x, y: 0.95, z: m.grp.position.z, life: 0.2, fadeAt: 0.9, mat: 'ghostM', scale: 0.9 }); }
      m.cd -= dt;
      if (m.cd <= 0 && !P.reloading && this.state === STATE.PLAYING) {
        // 与玩家同目标：朝准星方向射击
        m.cd = 1 / Math.max(0.2, P.fireRate * 0.8);
        const dir = this._aimDir();
        if (dir) {
          const b = m.grp.position;
          const ox = b.x + dir.x * 0.6, oy = 1.05 + dir.y * 0.6, oz = b.z + dir.z * 0.6;
          this._spawnBolt(ox, oy, oz, dir.x * 40, dir.y * 40, dir.z * 40, null, PLAYER_DEF.damage * P.mirrorRatio * P.damageMul, { life: 1.2, kind: 'mirror' });
          // 曳光 + 枪口闪光
          w.vfx.tracer({ x: ox, y: oy, z: oz }, { x: ox + dir.x * 6, y: oy + dir.y * 6, z: oz + dir.z * 6 }, 0x9df3ff, 0.08, 0.8);
          w.vfx.glow.emit({ x: ox, y: oy, z: oz, vx: 0, vy: 0, vz: 0, life: 0.08, size0: 0.3, size1: 0.03, color: [0.7, 0.95, 1], alpha: 0.9, drag: 1 });
        }
      }
    }
  }

  // ---- 雷暴领域：区域持续落雷 ----
  _castStorm() {
    const P = this.P, w = this.world;
    const targets = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.25 && Math.hypot(e.x - P.pos.x, e.z - P.pos.z) < 30);
    if (targets.length < 3) return false;
    let cx = 0, cz = 0;
    for (const e of targets) { cx += e.x; cz += e.z; }
    cx /= targets.length; cz /= targets.length;
    if (!this._stormGeo) {
      this._stormGeo = new THREE.TorusGeometry(1, 0.05, 6, 32);
      this._stormMat = new THREE.MeshBasicMaterial({ color: 0xbfe8ff, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false });
    }
    const grp = new THREE.Group();
    const ring = new THREE.Mesh(this._stormGeo, this._stormMat);
    ring.rotation.x = Math.PI / 2;
    ring.scale.setScalar(P.stormRadius);
    grp.add(ring);
    // 第二圈反向转 + 内圈慢转（层次感）
    const ring2 = new THREE.Mesh(this._stormGeo, this._stormMat);
    ring2.rotation.x = Math.PI / 2;
    ring2.scale.setScalar(P.stormRadius * 0.62);
    grp.add(ring2);
    grp.position.set(cx, 0.12, cz);
    w.scene.add(grp);
    this._storms.push({ x: cx, z: cz, r: P.stormRadius, t: P.stormDur, tick: 0.45, grp, ring, ring2 });
    // 施放：天穹压下一圈冷光 + 立刻劈 3 道雷（开场即有反馈）
    this._fx({ kind: 'pillar', x: cx, y: 9, z: cz, sx: P.stormRadius * 0.9, sy: 18, sz: P.stormRadius * 0.9, life: 0.5, grow: -1.5, fadeAt: 0.8, mat: 'pillarM' });
    w.vfx.shockwave(cx, 0.2, cz, P.stormRadius, 0xbfe8ff, 0.5, 0.4);
    for (let k = 0; k < 3; k++) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * P.stormRadius * 0.8;
      this._delayed.push({ kind: 'stormTick', t: 0.1 + k * 0.08, x: cx + Math.cos(a) * r, z: cz + Math.sin(a) * r, r: 1.2, dmg: P.stormDmg * P.damageMul });
    }
    sfx('thunder');
    this.G.shake = Math.max(this.G.shake, 0.25);
    return true;
  }

  _updateStorms(dt) {
    const P = this.P, w = this.world;
    if (!w) return;
    for (let i = this._storms.length - 1; i >= 0; i--) {
      const st = this._storms[i];
      st.t -= dt;
      if (st.t <= 0) { if (st.grp.parent) st.grp.parent.remove(st.grp); this._storms.splice(i, 1); continue; }
      st.ring.rotation.z += dt * 1.6;
      if (st.ring2) st.ring2.rotation.z -= dt * 2.4;
      st.tick -= dt;
      if (st.tick <= 0) {
        st.tick = 0.45;
        this._delayed.push({ kind: 'stormTick', t: 0.12, x: st.x, z: st.z, r: st.r, dmg: P.stormDmg * P.damageMul });
      }
    }
  }

  // ---- 冰霜新星：自身为中心扩散冰环，伤害 + 大幅减速 ----
  _castFrost() {
    const P = this.P, G = this.G, w = this.world;
    const near = this.enemies.filter((e) => !e.dead && e.spawnT <= 0.3 && Math.hypot(e.x - P.pos.x, e.z - P.pos.z) < 11);
    if (!near.length) return false;
    const R = 11;
    w.vfx.shockwave(P.pos.x, 0.5, P.pos.z, R, 0x9df3ff, 0.6, 0.5);
    w.vfx.shockwave(P.pos.x, 0.55, P.pos.z, R * 0.66, 0xd8fbff, 0.45, 0.38);
    for (let i = 0; i < 22; i++) {
      const a = (i / 22) * Math.PI * 2;
      w.vfx.glow.emit({ x: P.pos.x + Math.cos(a) * 0.6, y: 0.6, z: P.pos.z + Math.sin(a) * 0.6, vx: Math.cos(a) * 10, vy: 1.2, vz: Math.sin(a) * 10, life: 0.42, size0: 0.42, size1: 0.05, color: [0.62, 0.95, 1], alpha: 0.9, drag: 2.4 });
    }
    G.shake = Math.max(G.shake, 0.2);
    sfx('freeze');
    for (const e of this.enemies.slice()) {
      if (e.dead) continue;
      if (Math.hypot(e.x - P.pos.x, e.z - P.pos.z) <= R + e.radius) {
        this._applyDamage(e, P.frostDmg * P.damageMul, false, e.x, e.def.hover > 0 ? e.def.hover : 1.0, e.z);
        if (!e.dead) {
          e.slowT = Math.max(e.slowT || 0, G.time + P.frostDur);
          e.slowK = Math.min(e.slowK || 1, 1 - P.frostSlow);
        }
      }
    }
    return true;
  }

  // ---- 地雷布设：周围埋感应雷 ----
  _castMine() {
    const P = this.P, w = this.world;
    if (!this._mineGeo) {
      this._mineGeo = new THREE.CylinderGeometry(0.26, 0.3, 0.14, 10);
      this._mineMat = new THREE.MeshStandardMaterial({ color: 0x6a5a2a, roughness: 0.5, metalness: 0.4, emissive: 0xff8c1a, emissiveIntensity: 0.35 });
    }
    const n = Math.max(1, P.mineCount | 0);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, r = 2 + Math.random() * 4.5;
      const mx = P.pos.x + Math.cos(a) * r, mz = P.pos.z + Math.sin(a) * r;
      const mesh = new THREE.Mesh(this._mineGeo, this._mineMat);
      mesh.position.set(mx, 0.07, mz);
      w.scene.add(mesh);
      this._mines.push({ x: mx, z: mz, mesh, t: 18, r: P.mineRadius, dmg: P.mineDmg * P.damageMul, born: 0, blink: Math.random() * 2 });
      // 埋设：从玩家脚下弹到落点的小弧光
      this._fx({ kind: 'shard', x: P.pos.x, y: 0.3, z: P.pos.z, vx: (mx - P.pos.x) * 5, vy: 3, vz: (mz - P.pos.z) * 5, gravity: 9, life: 0.35, fadeAt: 0.7, scale: 0.8, mat: 'shardM' });
    }
    sfx('empty');
    return true;
  }

  _updateMines(dt) {
    const w = this.world;
    if (!w) return;
    for (let i = this._mines.length - 1; i >= 0; i--) {
      const m = this._mines[i];
      m.t -= dt;
      if (m.t <= 0) { if (m.mesh.parent) m.mesh.parent.remove(m.mesh); this._mines.splice(i, 1); continue; }
      // 埋设动画：落地后 0.25s 内弹一下；之后呼吸红光（引信灯）
      m.born = Math.min(1, (m.born || 0) + dt * 4);
      m.mesh.position.y = 0.07 + Math.sin(m.born * Math.PI) * 0.25;
      m.blink = (m.blink || 0) + dt;
      if (m.blink > 0.6) { m.blink = 0; w.vfx.glow.emit({ x: m.x, y: 0.2, z: m.z, vx: 0, vy: 0.4, vz: 0, life: 0.3, size0: 0.22, size1: 0.02, color: [1, 0.55, 0.15], alpha: 0.8, drag: 1 }); }
      let hit = false;
      for (const e of this.enemies) {
        if (e.dead || e.spawnT > 0.3) continue;
        if (Math.hypot(e.x - m.x, e.z - m.z) <= 1.4 + e.radius) { hit = true; break; }
      }
      if (hit) {
        if (m.mesh.parent) m.mesh.parent.remove(m.mesh);
        this._mines.splice(i, 1);
        this._delayed.push({ kind: 'mine', t: 0.06, x: m.x, z: m.z, r: m.r, dmg: m.dmg });
      }
    }
  }

  // ---- 回响弹幕：复读最近 1.5s 的射击 ----
  _castEcho() {
    const P = this.P, G = this.G;
    if (G.time - (P.lastShotT || -99) > 1.5) return false;
    const dir = this._aimDir();
    if (!dir) return false;
    const n = Math.max(1, P.echoCount | 0);
    for (let i = 0; i < n; i++) {
      this._delayed.push({ kind: 'echoShot', t: 0.35 + i * 0.16, dmg: PLAYER_DEF.damage * P.echoRatio * P.damageMul });
    }
    sfx('volley');
    return true;
  }

  _updateBlackholes(dt) {
    const P = this.P, w = this.world;
    for (let i = this._bhs.length - 1; i >= 0; i--) {
      const b = this._bhs[i];
      b.t -= dt;
      b.spin += dt;
      const k = Math.max(0, Math.min(1, b.t / Math.min(0.5, b.dur)));
      const sc = (0.6 + 0.4 * Math.min(1, (b.dur - b.t) * 5)) * (0.9 + 0.1 * Math.sin(b.spin * 9));
      b.grp.scale.setScalar(Math.max(0.01, sc * k));
      b.grp.position.set(b.x, b.y, b.z);
      b.core.rotation.y += dt * 2.4;
      for (let j = 0; j < b.rings.length; j++) { b.rings[j].rotation.z += dt * (2.2 + j * 1.3); b.rings[j].scale.setScalar(1 + 0.12 * Math.sin(b.spin * 6 + j)); }
      // 旋入粒子
      if (Math.random() < dt * 26) {
        const a = Math.random() * Math.PI * 2, rr = b.r * (0.6 + Math.random() * 0.7);
        w.vfx.glow.emit({
          x: b.x + Math.cos(a) * rr, y: b.y + (Math.random() - 0.5) * 1.4, z: b.z + Math.sin(a) * rr,
          vx: -Math.cos(a) * 6, vy: 0, vz: -Math.sin(a) * 6,
          life: 0.3, size0: 0.4, size1: 0.04, color: [0.72, 0.45, 1], alpha: 0.8, drag: 0.6,
        });
      }
      // 吸附
      const reach = b.r * 1.55;
      for (const e of this.enemies) {
        if (e.dead || e.spawnT > 0.25) continue;
        const dx = b.x - e.x, dz = b.z - e.z;
        const d = Math.hypot(dx, dz);
        if (d > reach || d < 0.5) continue;
        const pull = (e.def.boss ? 0.22 : 1) * 6.2 * (1 - d / reach) * dt;
        e.x += (dx / d) * pull; e.z += (dz / d) * pull;
      }
      b.tick -= dt;
      if (b.tick <= 0 && b.t > 0) {
        b.tick = 0.4;
        const list = this.enemies.slice();
        for (const e of list) {
          if (e.dead || e.spawnT > 0.25) continue;
          if (Math.hypot(e.x - b.x, e.z - b.z) <= b.r + e.radius * 0.5) {
            this._applyDamage(e, P.bhDmg * P.damageMul, false, e.x, e.def.hover > 0 ? e.def.hover : 1.0, e.z);
          }
        }
      }
      if (b.t <= 0) {
        w.vfx.shockwave(b.x, 0.8, b.z, b.r * 1.2, 0xc07bff, 0.4, 0.3);
        w.vfx.burst(b.x, 1.0, b.z, [0.72, 0.45, 1], 12, 5, 0.42, 0.36);
        if (b.grp.parent) b.grp.parent.remove(b.grp);
        this._bhs.splice(i, 1);
      }
    }
  }

  // ---- 浮游灯（常驻）：绕身漂浮的小灯，按射速向射程内最近的怪点射 ----
  _updateDrones(dt) {
    const P = this.P, G = this.G, w = this.world;
    if (!w) return;
    const on = !!(P.skillLv && P.skillLv.drone) && this.state === STATE.PLAYING;
    if (!on) {
      if (this._droneGroup) this._droneGroup.visible = false;
      return;
    }
    if (!this._droneGeo) {
      this._droneGeo = new THREE.SphereGeometry(0.13, 10, 8);
      this._droneMat = new THREE.MeshBasicMaterial({ color: 0xfff1a6 });
      this._droneRingGeo = new THREE.TorusGeometry(0.27, 0.025, 5, 16);
      this._droneRingMat = new THREE.MeshBasicMaterial({ color: 0xffd35a, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
    }
    if (!this._droneGroup) {
      this._droneGroup = new THREE.Group();
      this._droneGroup.frustumCulled = false;
    }
    if (this._droneGroup.parent !== w.scene) w.scene.add(this._droneGroup);
    this._droneGroup.visible = true;
    const n = Math.max(1, P.droneCount | 0);
    while (this._drones.length < n) {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(this._droneGeo, this._droneMat));
      const ring = new THREE.Mesh(this._droneRingGeo, this._droneRingMat);
      ring.rotation.x = Math.PI / 2;
      g.add(ring);
      this._droneGroup.add(g);
      this._drones.push({ g, ring, cd: Math.random() * 0.5, ph: Math.random() * 6.28 });
    }
    for (let i = 0; i < this._drones.length; i++) {
      const d = this._drones[i];
      d.g.visible = i < n;
      if (i >= n) continue;
      const a = G.time * 1.45 + (i / n) * Math.PI * 2;
      const dx = P.pos.x + Math.cos(a) * 1.45, dz = P.pos.z + Math.sin(a) * 1.45;
      const dy = P.pos.y + 1.55 + Math.sin(G.time * 3.1 + d.ph) * 0.14;
      d.g.position.set(dx, dy, dz);
      d.g.rotation.y += dt * 1.8;
      d.cd -= dt;
      if (d.cd > 0) continue;
      // 找射程内最近的怪
      let t = null, bd = P.droneRange;
      for (const e of this.enemies) {
        if (e.dead || e.spawnT > 0.25) continue;
        const di = Math.hypot(e.x - dx, e.z - dz);
        if (di < bd) { bd = di; t = e; }
      }
      if (!t) { d.cd = 0.12; continue; }
      d.cd = 1 / Math.max(0.2, P.droneRate);
      const ey = t.def.boss ? 3.4 : (t.def.hover > 0 ? t.def.hover : 1.0);
      const vx0 = t.x - dx, vy0 = ey - dy, vz0 = t.z - dz;
      const dl = Math.hypot(vx0, vy0, vz0) || 1;
      this._spawnBolt(dx, dy, dz, (vx0 / dl) * 24, (vy0 / dl) * 24, (vz0 / dl) * 24, t, P.droneDmg * P.damageMul, { kind: 'drone', life: 1.6 });
      w.vfx.glow.emit({ x: dx, y: dy, z: dz, vx: 0, vy: 0, vz: 0, life: 0.12, size0: 0.34, size1: 0.04, color: [1, 0.9, 0.55], alpha: 0.9, drag: 1 });
    }
  }

  // 延迟打击：天降陨石 / Boss 落雷雨 / Boss 震地
  _updateDelayed(dt) {
    const P = this.P, w = this.world;
    for (let i = this._delayed.length - 1; i >= 0; i--) {
      const d = this._delayed[i];
      d.t -= dt;
      if (d.t > 0) continue;
      this._delayed.splice(i, 1);
      if (d.kind === 'nuke') {
        // 核能粉笔：白闪 → 蘑菇云（柱 + 顶球逐层抬升）→ 三层冲击环 → 火屑四射 → 地面焦痕
        const self = this;
        // 1) 白闪：一个快速放大又消失的扁球
        this._fx({ kind: 'cloud', x: d.x, y: 1.5, z: d.z, sx: d.r * 0.5, sy: 2, sz: d.r * 0.5, life: 0.18, fadeAt: 0.8, grow: 6, mat: 'discM' });
        // 2) 蘑菇云柱：从地面升起
        this._fx({ kind: 'pillar', x: d.x, y: 3, z: d.z, sx: d.r * 0.28, sy: 6, sz: d.r * 0.28, life: 1.6, grow: 0.9, fadeAt: 0.55, mat: 'pillarWarm' });
        this._fx({ kind: 'pillar', x: d.x, y: 4, z: d.z, sx: d.r * 0.16, sy: 8, sz: d.r * 0.16, life: 1.9, grow: 0.6, fadeAt: 0.5, mat: 'cloudOrange' });
        // 3) 蘑菇顶：三个球叠成帽子，缓慢上升 + 膨胀
        for (let k = 0; k < 3; k++) {
          this._fx({ kind: 'cloud', x: d.x + (k - 1) * d.r * 0.18, y: 6 + k * 0.6, z: d.z + (k - 1) * 0.4, sx: d.r * (0.42 - k * 0.08), sy: d.r * (0.3 - k * 0.05), sz: d.r * (0.42 - k * 0.08), vy: 2.2, life: 1.8 + k * 0.15, grow: 0.5, fadeAt: 0.5, mat: k === 0 ? 'cloudOrange' : 'cloudM' });
        }
        // 4) 地面焦痕盘（慢淡出）
        this._fx({ kind: 'disc', x: d.x, y: ((this.G && this.G.groundY) || 0) + 0.08, z: d.z, rx: -Math.PI / 2, sx: d.r, sy: d.r, sz: 1, life: 3.5, fadeAt: 0.8, mat: 'discM' });
        // 5) 三层冲击环
        w.vfx.shockwave(d.x, 0.3, d.z, d.r, 0xfff1a6, 0.9, 0.8);
        w.vfx.shockwave(d.x, 0.32, d.z, d.r * 0.7, 0x7df9ff, 0.7, 0.55);
        w.vfx.shockwave(d.x, 0.34, d.z, d.r * 0.4, 0xffffff, 0.5, 0.35);
        // 6) 火屑：全向 + 竖直上喷
        w.vfx.burst(d.x, 0.8, d.z, [1, 0.9, 0.55], 34, 9, 0.8, 0.7);
        w.vfx.puff(d.x, 0.6, d.z, [0.32, 0.3, 0.24], 16, 4.2, 2.2);
        for (let k = 0; k < 26; k++) {
          const a = (k / 26) * Math.PI * 2;
          w.vfx.glow.emit({ x: d.x, y: 0.5, z: d.z, vx: Math.cos(a) * 13, vy: 6.5, vz: Math.sin(a) * 13, life: 0.55, size0: 0.7, size1: 0.08, color: [1, 0.88, 0.5], alpha: 0.95, drag: 2 });
        }
        for (let k = 0; k < 40; k++) {
          const a = Math.random() * Math.PI * 2, r = Math.random() * d.r * 0.5;
          w.vfx.glow.emit({ x: d.x + Math.cos(a) * r, y: 0.5, z: d.z + Math.sin(a) * r, vx: (Math.random() - 0.5) * 4, vy: 9 + Math.random() * 9, vz: (Math.random() - 0.5) * 4, life: 1.1 + Math.random() * 0.5, size0: 0.5, size1: 0.05, color: [1, 0.6, 0.25], alpha: 0.9, gravity: -4, drag: 0.6 });
        }
        this.G.shake = Math.max(this.G.shake, 1.1);
        const list = this.enemies.slice();
        for (const e of list) {
          if (e.dead) continue;
          const dd = Math.hypot(e.x - d.x, e.z - d.z);
          if (dd <= d.r + e.radius) {
            const fall = Math.max(0.45, 1 - dd / d.r * 0.55);   // 中心满伤，边缘 45%
            this._applyDamage(e, d.dmg * fall * (e.def.boss ? 0.75 : 1), false, e.x, e.def.hover > 0 ? e.def.hover : 1.0, e.z);
            if (!e.dead && !e.def.boss) {
              const inv = 1 / (dd || 1);
              const push = Math.min(5, 14 / (dd + 2));
              const [nx2, nz2] = this._clampToZone(e.x + (e.x - d.x) * inv * push, e.z + (e.z - d.z) * inv * push);
              e.x = nx2; e.z = nz2;
            }
          }
        }
      } else if (d.kind === 'blade') {
        // 万剑归宗单剑落点：剑体从 8m 砸下（带拖尾）→ 插地留剑 0.9s → 碎裂成光片
        const self = this;
        this._fx({
          kind: 'sword', x: d.x, y: 8, z: d.z, rx: Math.PI, scale: 1.15, vy: -34, life: 0.26, fadeAt: 0.05, mat: 'swordSolid',
          onEnd: (f) => {
            // 插地：剑尖朝下静止留一会儿，再碎裂
            self._fx({ kind: 'sword', x: d.x, y: 0.75, z: d.z, rx: Math.PI, scale: 1.15, life: 0.9, fadeAt: 0.5, mat: 'swordM',
              onEnd: () => {
                for (let k = 0; k < 6; k++) {
                  const a = (k / 6) * Math.PI * 2;
                  self._fx({ kind: 'shard', x: d.x, y: 0.6, z: d.z, vx: Math.cos(a) * 3, vy: 4 + Math.random() * 2, vz: Math.sin(a) * 3, gravity: 10, scale: 1.4, life: 0.5, spinY: 8 });
                }
              } });
            w.vfx.shockwave(d.x, 0.3, d.z, 1.6, 0xd8fbff, 0.45, 0.2);
            w.vfx.shockwave(d.x, 0.35, d.z, 0.9, 0xffffff, 0.3, 0.1);
            w.vfx.burst(d.x, 0.8, d.z, [0.85, 0.98, 1], 12, 6, 0.4, 0.35);
            w.vfx.puff(d.x, 0.3, d.z, [0.3, 0.4, 0.5], 5, 1.4, 0.6);
            self.G.shake = Math.max(self.G.shake, 0.22);
          } });
        // 下落拖尾
        for (let k = 0; k < 10; k++) {
          w.vfx.glow.emit({ x: d.x + (Math.random() - 0.5) * 0.3, y: 8 - k * 0.7, z: d.z + (Math.random() - 0.5) * 0.3, vx: 0, vy: -12, vz: 0, life: 0.16, size0: 0.42, size1: 0.04, color: [0.8, 0.97, 1], alpha: 0.9, drag: 0.5 });
        }
        const list = this.enemies.slice();
        for (const e of list) {
          if (e.dead) continue;
          if (Math.hypot(e.x - d.x, e.z - d.z) <= 1.5 + e.radius) {
            this._applyDamage(e, d.dmg, false, e.x, e.def.hover > 0 ? e.def.hover : 1.2, e.z);
          }
        }
      } else if (d.kind === 'stormTick') {
        // 雷暴领域：一次落雷
        const tx = d.x + (Math.random() - 0.5) * d.r * 2, tz = d.z + (Math.random() - 0.5) * d.r * 2;
        // 真电弧：从 12m 高处折线劈到地面（三道并行 + 一道主弧），再地面枝状放电
        w.vfx.arc(tx, 12, tz, tx, 0.2, tz, 0xd8fbff, 0.26, 1.6, 1);
        w.vfx.arc(tx + 0.3, 12, tz + 0.2, tx, 0.2, tz, 0x9fe8ff, 0.2, 2.2, 0.7);
        w.vfx.arc(tx - 0.3, 12, tz - 0.2, tx, 0.2, tz, 0x9fe8ff, 0.2, 2.4, 0.6);
        for (let b = 0; b < 4; b++) {
          const ba = Math.random() * Math.PI * 2, br = 1.2 + Math.random() * 1.6;
          w.vfx.arc(tx, 0.15, tz, tx + Math.cos(ba) * br, 0.1, tz + Math.sin(ba) * br, 0xbfe8ff, 0.18, 0.5, 0.8);
        }
        // 短光柱（落雷瞬间）
        this._fx({ kind: 'pillar', x: tx, y: 6, z: tz, sx: 0.35, sy: 12, sz: 0.35, life: 0.16, fadeAt: 0.9, mat: 'pillarM' });
        w.vfx.shockwave(tx, 1.5, tz, 0.9, 0xbfe8ff, 0.45, 0.18);
        w.vfx.shockwave(tx, 0.2, tz, 1.6, 0xd8fbff, 0.35, 0.2);
        w.vfx.burst(tx, 2.2, tz, [0.72, 0.9, 1], 8, 6, 0.28, 0.2);
        const list = this.enemies.slice();
        for (const e of list) {
          if (e.dead) continue;
          if (Math.hypot(e.x - tx, e.z - tz) <= 1.6 + e.radius) {
            this._applyDamage(e, d.dmg, false, e.x, e.def.hover > 0 ? e.def.hover : 1.2, e.z);
          }
        }
        this.G.shake = Math.max(this.G.shake, 0.08);
      } else if (d.kind === 'echoShot') {
        // 回响弹幕：朝准星方向复射一发
        const dir = this._aimDir();
        if (dir) {
          const eye = w.camera.position;
          const mx = eye.x + dir.x * 0.7, my = eye.y + dir.y * 0.7 - 0.08, mz = eye.z + dir.z * 0.7;
          this._spawnBolt(mx, my, mz, dir.x * 46, dir.y * 46, dir.z * 46, null, d.dmg, { life: 1.6 });
          w.vfx.glow.emit({ x: mx, y: my, z: mz, vx: 0, vy: 0, vz: 0, life: 0.1, size0: 0.3, size1: 0.04, color: [0.85, 0.7, 1], alpha: 0.85, drag: 1 });
        }
      } else if (d.kind === 'mine') {
        // 地雷引爆：火柱 + 碎片 + 焦痕 + 冲击环
        this._fx({ kind: 'pillar', x: d.x, y: 1.5, z: d.z, sx: d.r * 0.35, sy: 3, sz: d.r * 0.35, life: 0.35, grow: 1.5, fadeAt: 0.7, mat: 'pillarWarm' });
        this._fx({ kind: 'disc', x: d.x, y: ((this.G && this.G.groundY) || 0) + 0.06, z: d.z, rx: -Math.PI / 2, sx: d.r * 0.8, sy: d.r * 0.8, sz: 1, life: 2.5, fadeAt: 0.8, mat: 'discM' });
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          this._fx({ kind: 'shard', x: d.x, y: 0.3, z: d.z, vx: Math.cos(a) * 6, vy: 6 + Math.random() * 3, vz: Math.sin(a) * 6, gravity: 12, life: 0.6, spinY: 10, scale: 0.7, mat: 'shardM' });
        }
        w.vfx.shockwave(d.x, 0.25, d.z, d.r, 0xffc46b, 0.5, 0.3);
        w.vfx.shockwave(d.x, 0.3, d.z, d.r * 0.6, 0xffffff, 0.3, 0.15);
        w.vfx.burst(d.x, 0.5, d.z, [1, 0.72, 0.35], 12, 5.5, 0.4, 0.35);
        w.vfx.puff(d.x, 0.4, d.z, [0.25, 0.2, 0.15], 6, 1.8, 1.0);
        this.G.shake = Math.max(this.G.shake, 0.25);
        const list = this.enemies.slice();
        for (const e of list) {
          if (e.dead) continue;
          if (Math.hypot(e.x - d.x, e.z - d.z) <= d.r + e.radius) {
            this._applyDamage(e, d.dmg, false, e.x, e.def.hover > 0 ? e.def.hover : 1.0, e.z);
          }
        }
      } else if (d.kind === 'meteor') {
        // 画面（爆炸/焦痕/碎石）由陨石本体的 onEnd → _meteorImpact 负责，这里只做伤害
        const list = this.enemies.slice();
        for (const e of list) {
          if (e.dead) continue;
          if (Math.hypot(e.x - d.x, e.z - d.z) <= d.r + e.radius) {
            this._applyDamage(e, d.dmg * (e.def.boss ? 0.75 : 1), false, e.x, e.def.hover > 0 ? e.def.hover : 1.0, e.z);
          }
        }
      } else if (d.kind === 'bossLaser') {
        // 锁定后的天降声光激光：预警结束落柱，走出锁定点即可躲开
        if (d.glow && d.glow.parent) d.glow.parent.remove(d.glow);
        const beam = w.vfx.createBeam(d.x, 0, d.z, 1.4, 32, 0x7dffe0);
        w.scene.add(beam);
        this._delayed.push({ kind: 'bossLaserEnd', t: 0.35, beam });
        w.vfx.shockwave(d.x, 0.3, d.z, d.r * 1.4, 0x56ffc8, 0.5, 0.35);
        w.vfx.burst(d.x, 1.0, d.z, [0.45, 1, 0.85], 20, 8, 0.55, 0.45);
        G.shake = Math.max(G.shake, 0.45);
        sfx('boss');
        const pd = Math.hypot(P.pos.x - d.x, P.pos.z - d.z);
        if (pd <= d.r) {
          const inv = 1 / (pd || 1);
          this._hurtPlayer(d.dmg, (P.pos.x - d.x) * inv, (P.pos.z - d.z) * inv);
        }
      } else if (d.kind === 'bossLaserEnd') {
        if (d.beam && d.beam.parent) d.beam.parent.remove(d.beam);
      } else if (d.kind === 'bossCross') {
        // Boss 十字声波：以预警点为中心的横竖两条宽光带，横向/纵向走位躲开
        const dx = Math.abs(P.pos.x - d.x), dz = Math.abs(P.pos.z - d.z);
        for (let s = -2; s <= 2; s++) {
          w.vfx.shockwave(d.x + s * 5, 0.35, d.z, 4.5, 0xff3f7a, 0.5, 0.3);
          w.vfx.shockwave(d.x, 0.35, d.z + s * 5, 4.5, 0xff3f7a, 0.5, 0.3);
        }
        w.vfx.burst(d.x, 0.8, d.z, [1, 0.28, 0.5], 24, 12, 0.6, 0.55);
        this.G.shake = Math.max(this.G.shake, 0.7);
        if ((dz <= d.arm * 0.5 && dx <= d.r) || (dx <= d.arm * 0.5 && dz <= d.r)) {
          this._hurtPlayer(d.dmg, P.pos.x - d.x, P.pos.z - d.z);
        }
      } else {
        // Boss 技能打击（只伤玩家）：落雷雨 / 震地冲击
        const big = d.kind === 'bossSlam';
        w.vfx.shockwave(d.x, 0.3, d.z, d.r * (big ? 1.1 : 0.9), big ? 0xff5a7a : 0xe45cff, big ? 0.55 : 0.4, 0.3);
        w.vfx.burst(d.x, 0.7, d.z, big ? [1, 0.4, 0.42] : [0.95, 0.4, 1], big ? 16 : 10, 5, 0.46, 0.4);
        if (big) w.vfx.puff(d.x, 0.4, d.z, [0.2, 0.16, 0.2], 8, 2.6, 1.2);
        this.G.shake = Math.max(this.G.shake, big ? 0.5 : 0.2);
        const pd = Math.hypot(P.pos.x - d.x, P.pos.z - d.z);
        if (pd <= d.r) {
          const inv = 1 / (pd || 1);
          this._hurtPlayer(d.dmg, (P.pos.x - d.x) * inv, (P.pos.z - d.z) * inv);
        }
      }
    }
  }

  _ensureOrbit() {
    const w = this.world;
    if (!w) return null;
    if (!this._bladeGeo) {
      const g = new THREE.ConeGeometry(0.09, 1.2, 4, 1);
      g.rotateZ(-Math.PI / 2);      // 剑尖朝本地 +X
      g.translate(0.42, 0, 0);
      this._bladeGeo = g;
      this._bladeMat = new THREE.MeshBasicMaterial({
        color: 0xc8f6ff, transparent: true, opacity: 0.96,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
    }
    if (!this._orbitGroup) {
      this._orbitGroup = new THREE.Group();
      this._orbitGroup.frustumCulled = false;
    }
    if (this._orbitGroup.parent !== w.scene) w.scene.add(this._orbitGroup);
    return this._orbitGroup;
  }

  // 环绕飞剑：常驻绕身旋转，触碰怪物按 0.45s/只的间隔切割（每只怪单独记 orbitNext）
  _updateOrbit(dt) {
    const P = this.P, G = this.G, w = this.world;
    if (!w) return;
    if (!(P.skillLv && P.skillLv.orbit)) {
      if (this._orbitGroup) this._orbitGroup.visible = false;
      return;
    }
    const g = this._ensureOrbit();
    if (!g) return;
    g.visible = true;
    const n = Math.max(1, P.orbitCount | 0);
    while (this._orbitBlades.length < n) {
      const m = new THREE.Mesh(this._bladeGeo, this._bladeMat);
      m.frustumCulled = false;
      g.add(m);
      this._orbitBlades.push(m);
    }
    this._orbitPhase += dt * P.orbitSpeed;
    const es = this.enemies.slice();
    const r = P.orbitRadius;
    for (let i = 0; i < this._orbitBlades.length; i++) {
      const m = this._orbitBlades[i];
      m.visible = i < n;
      if (i >= n) continue;
      const th = this._orbitPhase + (i / n) * Math.PI * 2;
      const px = P.pos.x + Math.cos(th) * r;
      const pz = P.pos.z + Math.sin(th) * r;
      const py = P.pos.y + 0.62 + Math.sin(G.time * 2.6 + i * 1.3) * 0.1;
      m.position.set(px, py, pz);
      m.rotation.set(0, -(th + Math.PI / 2), 0);
      if (Math.random() < dt * 12) {
        w.vfx.glow.emit({
          x: px, y: py, z: pz, vx: -Math.cos(th) * 1.4, vy: 0.15, vz: -Math.sin(th) * 1.4,
          life: 0.24, size0: 0.34, size1: 0.04, color: [0.6, 0.95, 1], alpha: 0.7, drag: 1.6,
        });
      }
      for (const e of es) {
        if (e.dead) continue;
        if (G.time < (e.orbitNext || 0)) continue;
        const ey = e.def.hover > 0 ? e.def.hover : (e.type === 'desk' ? 1.0 : 0.9);
        const dx = e.x - px, dz = e.z - pz;
        const rr = e.radius + 0.62;
        if (dx * dx + dz * dz <= rr * rr && Math.abs(ey - py) < 2.4) {
          e.orbitNext = G.time + 0.45;
          this._applyDamage(e, P.orbitDmg * P.damageMul, false, e.x, ey, e.z);
        }
      }
    }
  }

  _updateSkills(dt) {
    const G = this.G, P = this.P, w = this.world, ui = this.ui;
    if (!w) return;
    // 护盾计时 / 护盾罩显示
    if (P.shieldT > 0) {
      P.shieldT -= dt;
      if (P.shieldT <= 0) {
        P.shieldT = 0;
        if (P.shield > 0) { P.shield = 0; this._updateHpHud(); }
      }
    }
    if (this._shieldMesh) {
      const sm = this._shieldMesh;
      const on = P.shield > 0 && P.shieldT > 0 && this.state === STATE.PLAYING;
      sm.visible = on;
      if (on) {
        if (sm.parent !== w.scene) w.scene.add(sm);
        const k = 1 + 0.03 * Math.sin(G.time * 5);
        sm.position.set(P.pos.x, P.pos.y + 0.3, P.pos.z);
        sm.scale.set(k, k * 0.9, k);
        sm.material.opacity = 0.13 + 0.05 * Math.sin(G.time * 6);
      }
    }
    if (ui.shieldTag) {
      const tagOn = P.shield > 0.5 && P.shieldT > 0;
      if (tagOn !== !!ui.shieldTag._on) {
        ui.shieldTag._on = tagOn;
        ui.shieldTag.style.display = tagOn ? '' : 'none';
      }
      if (tagOn) {
        const txt = '护盾 ' + Math.ceil(P.shield);
        if (ui.shieldTag.textContent !== txt) ui.shieldTag.textContent = txt;
      }
    }
    // 自动释放扫描（每 0.1s 一次）
    if (G.time < this._nextSkillScan) return;
    this._nextSkillScan = G.time + 0.1;
    const es = this.enemies;
    if (!es.length) return;
    const px = P.pos.x, pz = P.pos.z;
    const nearNova = P.novaRadius * 0.9;
    const nearFreeze = P.freezeRadius * 0.8;
    let nAlive = 0, nNova = 0, nFreeze = 0, nearAny = false, bossNear = false;
    for (const e of es) {
      if (e.dead || e.spawnT > 0.15) continue;
      nAlive++;
      const d = Math.hypot(e.x - px, e.z - pz) - e.radius;
      if (d < nearNova) nNova++;
      if (d < nearFreeze) nFreeze++;
      if (d < 30) nearAny = true;
      if (e.def.boss && d < 16) bossNear = true;
    }
    if (nAlive >= 2) this._castSkill('thunder', false);
    if (nAlive >= 1) this._castSkill('missile', false);
    if (nearAny) {
      this._castSkill('volley', false);
      this._castSkill('meteor', false);
      this._castSkill('boomerang', false);
      if (P.hp <= P.maxHp * 0.65) this._castSkill('shield', false);
      if (nNova >= 3 && P.hp < P.maxHp * 0.9) this._castSkill('shield', false);
    }
    if (nAlive >= 2) this._castSkill('chain', false);
    if (nAlive >= 3) this._castSkill('blackhole', false);
    if (nNova >= 1) this._castSkill('nova', false);
    if (nFreeze >= 3 || nNova >= 2 || bossNear) this._castSkill('freeze', false);
    // 第二批技能自动释放
    if (nAlive >= 2) { this._castSkill('blade', false); this._castSkill('barrage', false); this._castSkill('mine', false); }
    if (nAlive >= 3) { this._castSkill('mirror', false); this._castSkill('storm', false); }
    if (nAlive >= 4 || bossNear) this._castSkill('nuke', false);
    if (nAlive >= 1) { this._castSkill('leech', false); this._castSkill('turret', false); }
    if (nNova >= 1) this._castSkill('frost', false);
    this._castSkill('echo', false);
  }

  // ---------------------------------------------------------------------------
  // 敌人 AI / 弹幕 / 经验球
  // ---------------------------------------------------------------------------
  // 被动定时效果：全校广播（每 20s 全屏声波减速 2s）/ 夜读专注满层的感电持续伤害
  _updatePassiveTimers(dt) {
    const P = this.P, G = this.G, w = this.world, pl = P.passives || {};
    if (!w) return;
    if (pl.broadcast && G.time >= (P.broadcastNext || 0)) {
      P.broadcastNext = G.time + 20;
      for (const e of this.enemies) if (!e.dead) e.slowT = G.time + 2;
      w.vfx.shockwave(P.pos.x, 0.9, P.pos.z, 16, 0xffe08a, 0.6, 0.7);
      w.vfx.shockwave(P.pos.x, 0.9, P.pos.z, 9, 0xfff4c4, 0.42, 0.4);
      sfx('warn');
      this._toast('全校广播 · 敌群减速', 1100);
    }
    for (const e of this.enemies.slice()) {
      if (e.dead || !(e.shockT > 0)) continue;
      e.shockT -= dt;
      e.shockTick = (e.shockTick || 0) + dt;
      if (e.shockTick >= 0.25) {
        e.shockTick -= 0.25;
        const ey = e.def.hover > 0 ? e.def.hover : 1.0;
        w.vfx.burst(e.x, ey, e.z, this._enemyCol(e.type, e).rgb, 2, 2, 0.18, 0.18);
        e._noSplash = true;
        this._applyDamage(e, 8, false, e.x, ey, e.z);
        e._noSplash = false;
      }
    }
  }

  _updateEnemies(dt) {
    const G = this.G, P = this.P, w = this.world;
    if (!w) return;
    const px = P.pos.x, pz = P.pos.z;
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.dead) { this.enemies.splice(i, 1); continue; }
      const def = e.def;
      e.flash = Math.max(0, e.flash - dt);
      let spdK = 1;
      if (e.freezeT > 0) {
        e.freezeT -= dt;
        e.wasFrozen = true;
        spdK *= (e.freezeSlow || 0.06);
        if (e.fireCd < 0.35) e.fireCd = 0.35;
        if (e.chargeState !== 0) { e.chargeState = 0; e.chargeT = 0; }
      } else if (e.wasFrozen) {
        e.wasFrozen = false;
      }
      // 全校广播：所有敌人减速 2s；雾中行者：雾边敌人移速 -15%/层
      if (e.slowT && G.time < e.slowT) {
        // 全校广播等通用减速 0.55；冰霜新星给独立 slowK（更慢）
        spdK *= (e.slowK != null ? e.slowK : 0.55);
      }
      const fwLv = (P.passives && P.passives.fogwalker) || 0;
      if (fwLv > 0 && this._edgeDist() <= 10) spdK *= Math.max(0.25, 1 - 0.15 * fwLv);
      e.speed = e.baseSpeed * spdK;
      if (e.spawnT > 0) e.spawnT -= dt;
      const spawning = e.spawnT > 0;
      const stealthNow = G.time < (P.stealthT || 0);
      const silenced = !!e.silenceT && G.time < e.silenceT;
      const dx = px - e.x, dz = pz - e.z;
      const dist = Math.hypot(dx, dz) || 1e-4;
      const nx = dx / dist, nz = dz / dist;
      // 绕障转向：朝玩家的方向在陨石/断墙前偏转（Boss 体型大不绕，硬推）
      const items = w.obsItems;
      const hasObs = !!(items && items.length);
      let ax = nx, az = nz;
      if (hasObs && !def.boss) {
        const stv = steerAvoid(items, e.x, e.z, nx, nz, def.radius, 2.8, e.sideSeed);
        const sl = Math.hypot(stv[0], stv[1]) || 1;
        ax = stv[0] / sl; az = stv[1] / sl;
      }
      const targetYaw = Math.atan2(-dx, -dz);
      let dyaw = targetYaw - e.root.rotation.y;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      e.root.rotation.y += dyaw * Math.min(1, dt * 8);

      let moving = false;
      if (stealthNow) {
        // 雾中隐匿：敌人丢失目标，原地不动也不攻击
        moving = false;
      } else if (def.boss) {
        if (!spawning) {
          if (this.arena && this.arena.boss === e) {
            this._updateBossArena(dt, e);
          } else {
          // 巨大广播器：固定在场地中央不动，玩家绕塔走位打旋转核心
          if (def.stationary) {
            const minD = e.radius + 1.5;
            if (dist < minD) {
              const inv = 1 / (dist || 1);
              [P.pos.x, P.pos.z] = this._clampToZone(e.x + nx * inv * minD, e.z + nz * inv * minD, 1.4);
            }
            // 核心旋转 / 过载（金色暴露）
            e.coreA += dt * (e.overloadT > 0 ? 0.22 : 0.72);
            if (e.overloadT > 0) e.overloadT -= dt;
            e.coreSwitchT -= dt;
            if (e.coreSwitchT <= 0 && !silenced) {
              e.coreA = Math.atan2(P.pos.z - e.z, P.pos.x - e.x) + rand(-0.5, 0.5);
              e.overloadT = 3.4;
              e.coreSwitchT = 8.2;
              this._toast('共鸣核心暴露 · 集火金色核心！', 1600);
              sfx('warn');
            }
            if (e.coreMesh) {
              const cx = e.x + Math.cos(e.coreA) * (e.radius * 0.92);
              const cz = e.z + Math.sin(e.coreA) * (e.radius * 0.92);
              e.coreMesh.position.set(cx, 2.6, cz);
              const hot = e.overloadT > 0;
              const pulse = 1 + Math.sin(G.time * (hot ? 12 : 4)) * (hot ? 0.22 : 0.08);
              e.coreMesh.scale.setScalar((hot ? 1.55 : 1.0) * pulse);
              const col = hot ? 0xffd34a : 0x9a6cff;
              e.coreMesh.userData.mat.color.setHex(col);
              e.coreMesh.userData.ringMat.color.setHex(col);
              e.coreMesh.userData.ring.rotation.z += dt * 1.4;
            }
            // 反相共鸣圈：站圈输出 + 减伤，逼迫走位换点
            e.resonT -= dt;
            if (e.resonT <= 0) {
              e.resonT = 9.5;
              const a = Math.random() * Math.PI * 2, d = rand(8, 14);
              const [rx, rz] = this._clampToZone(e.x + Math.cos(a) * d, e.z + Math.sin(a) * d, 3.8);
              e.resonPos = { x: rx, z: rz, r: 3.4, t: 7.0 };
              if (e.resonMesh && e.resonMesh.parent) e.resonMesh.parent.remove(e.resonMesh);
              const rm = new THREE.Mesh(
                new THREE.RingGeometry(2.9, 3.4, 32),
                new THREE.MeshBasicMaterial({ color: 0x56ffc8, side: THREE.DoubleSide, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false }),
              );
              rm.rotation.x = -Math.PI / 2;
              rm.position.set(rx, 0.08, rz);
              w.scene.add(rm);
              e.resonMesh = rm;
              this._toast('反相共鸣圈已生成 · 站圈破防', 1400);
            }
            if (e.resonPos) {
              e.resonPos.t -= dt;
              const inR = Math.hypot(P.pos.x - e.resonPos.x, P.pos.z - e.resonPos.z) <= e.resonPos.r;
              this._inReson = inR;
              if (inR) {
                const rd = 150 * dt;
                e.hp -= rd; G.dmgDealt += rd;
                this._updateBossBar();
                if (e.hp <= 0) { this._killEnemy(e); continue; }
              }
              if (e.resonMesh) e.resonMesh.material.opacity = 0.45 + Math.sin(G.time * 7) * 0.25;
              if (e.resonPos.t <= 0) {
                if (e.resonMesh && e.resonMesh.parent) e.resonMesh.parent.remove(e.resonMesh);
                e.resonMesh = null; e.resonPos = null; this._inReson = false;
              }
            }
            // 周期护卫：课桌怪 / 扫帚怪 / 爆竹粉笔交替压迫
            e.guardT -= dt;
            if (e.guardT <= 0 && !silenced) {
              e.guardT = e.enraged ? 7.5 : 9.5;
              const pool = ['desk', 'broom', 'bomber', 'eraser'];
              for (let k = 0; k < (e.enraged ? 3 : 2); k++) {
                const a = Math.random() * Math.PI * 2, d = rand(9, 14);
                const [sx, sz] = this._clampToZone(e.x + Math.cos(a) * d, e.z + Math.sin(a) * d, 2.5);
                this._spawnEnemy(pool[(Math.random() * pool.length) | 0], sx, sz, { spawnT: 0.7 });
              }
            }
          }
          if (!e.enraged && e.hp < e.maxHp * 0.70) {
            e.enraged = true;
            this.ui.bossWrap.classList.add('is-enraged');
            this._toast('巨大广播器进入过载暴走', 1800);
            sfx('boss');
            G.shake = Math.max(G.shake, 0.5);
          }
          // ① 环形广播弹幕
          e.ringCd -= dt;
          if (e.ringCd <= 0 && !silenced) {
            const n = e.enraged ? 20 : 14;
            const spd = e.enraged ? 11 : 9.5;
            const baseA = Math.random() * Math.PI * 2;
            for (let k = 0; k < n; k++) {
              const a = baseA + (k / n) * Math.PI * 2;
              this._fireEnemyProj(e.x, 1.1, e.z, Math.cos(a) * spd, 0, Math.sin(a) * spd, e.enraged ? 0xff5a7a : 0xe45cff, e.enraged ? 11 : 8);
            }
            w.vfx.shockwave(e.x, 1.0, e.z, 6.2, 0xe45cff, 0.45, 1.0);
            sfx('boss');
            e.ringCd = e.enraged ? 2.7 : 3.6;
          }
          // ② 召唤：暴走时混编高威胁怪
          e.summonCd -= dt;
          if (e.summonCd <= 0 && !silenced) {
            const n = e.enraged ? 6 : 4;
            for (let k = 0; k < n; k++) {
              const a = Math.random() * Math.PI * 2;
              const [sx, sz] = this._clampToZone(e.x + Math.cos(a) * 5.5, e.z + Math.sin(a) * 5.5, 2.5);
              const t = e.enraged ? ['broom', 'bomber', 'desk', 'eraser'][k % 4] : 'wisp';
              this._spawnEnemy(t, sx, sz, { spawnT: 0.7 });
              w.vfx.puff(sx, 0.5, sz, [0.16, 0.22, 0.3], 3, 1.0, 0.6);
            }
            e.summonCd = e.enraged ? 7.2 : 9.0;
          }
          // ③ 扇形弹幕
          e.fanCd -= dt;
          if (e.fanCd <= 0 && !silenced) {
            const n = e.enraged ? 10 : 7, arc = e.enraged ? 0.60 : 0.46, spd = e.enraged ? 13 : 11;
            const baseA = Math.atan2(nz, nx);
            for (let k = 0; k < n; k++) {
              const a = baseA + (k / (n - 1) - 0.5) * arc * 2;
              this._fireEnemyProj(e.x, 1.45, e.z, Math.cos(a) * spd, 0, Math.sin(a) * spd, 0xff6a8a, e.enraged ? 10 : 8);
            }
            w.vfx.burst(e.x, 1.45, e.z, [1, 0.42, 0.56], 8, 4, 0.34, 0.3);
            sfx('warn');
            e.fanCd = e.enraged ? 3.6 : 5.0;
          }
          // ④ 追踪声波弹：慢速折向玩家，靠绕课桌 / 变向甩开
          e.homingCd -= dt;
          if (e.homingCd <= 0 && !silenced) {
            const n = e.enraged ? 4 : 3, baseA = Math.atan2(nz, nx);
            for (let k = 0; k < n; k++) {
              const a = baseA + (k - (n - 1) / 2) * 0.34;
              this._fireEnemyProj(e.x, 1.6, e.z, Math.cos(a) * 8, 0, Math.sin(a) * 8,
                0xffa64d, e.enraged ? 13 : 10, e.enraged ? 2.4 : 1.7);
            }
            w.vfx.shockwave(e.x, 1.6, e.z, 2.8, 0xffa64d, 0.4, 0.8);
            sfx('warn');
            e.homingCd = e.enraged ? 6.0 : 7.8;
          }
          // ⑤ 螺旋弹幕：旋转枪口扫射
          e.spiralCd -= dt;
          if (e.spiralCd <= 0 && !silenced) {
            e.spiralLeft = e.enraged ? 14 : 10;
            e.spiralA = Math.random() * Math.PI * 2;
            e.spiralTick = 0;
            e.spiralCd = e.enraged ? 8.5 : 10.5;
          }
          if (e.spiralLeft > 0 && !silenced) {
            e.spiralTick -= dt;
            if (e.spiralTick <= 0) {
              e.spiralTick = 0.20;
              e.spiralLeft--;
              e.spiralA += e.enraged ? 0.36 : 0.30;
              const n = e.enraged ? 5 : 4;
              for (let k = 0; k < n; k++) {
                const a = e.spiralA + (k / n) * Math.PI * 2;
                this._fireEnemyProj(e.x, 1.3, e.z, Math.cos(a) * 9.0, 0, Math.sin(a) * 9.0, 0xff3f9a, e.enraged ? 10 : 7);
              }
            }
          }
          // ⑥ 十字声波：脚下十字预警，1.0 秒后横竖双带爆发
          e.crossCd -= dt;
          if (e.crossCd <= 0 && !silenced) {
            const tx = P.pos.x, tz = P.pos.z;
            for (let k = -2; k <= 2; k++) {
              w.vfx.spawnMark(tx + k * 5, tz, 1.0, 2.0, 0xff3f7a);
              w.vfx.spawnMark(tx, tz + k * 5, 1.0, 2.0, 0xff3f7a);
            }
            this._delayed.push({ kind: 'bossCross', t: 1.0, x: tx, z: tz, r: 26, arm: 2.6, dmg: e.enraged ? 22 : 16 });
            sfx('warn');
            e.crossCd = e.enraged ? 8.0 : 10.5;
          }
          // ⑦ 落雷雨：点名落点（红圈预警后炸）
          e.rainCd -= dt;
          if (e.rainCd <= 0 && !silenced) {
            const n = e.enraged ? 7 : 5;
            for (let k = 0; k < n; k++) {
              const a = Math.random() * Math.PI * 2, d = k === 0 ? 0 : rand(1.5, 6.0);
              const tx = P.pos.x + Math.cos(a) * d, tz = P.pos.z + Math.sin(a) * d;
              w.vfx.spawnMark(tx, tz, 1.15, 2.3, 0xff5a7a);
              this._delayed.push({ kind: 'bossRain', t: 1.15, x: tx, z: tz, r: 2.6, dmg: e.enraged ? 18 : 14 });
            }
            sfx('boss');
            e.rainCd = e.enraged ? 6.5 : 8.5;
          }
          // ⑧ 连环震地：同心冲击波，逐圈向外追人
          e.slamCd -= dt;
          if (e.slamCd <= 0 && dist < 26 && !silenced) {
            const rings = e.enraged ? 3 : 2;
            for (let k = 0; k < rings; k++) {
              const r = 8 + k * 3.5;
              w.vfx.spawnMark(e.x, e.z, 0.75 + k * 0.3, r, 0xff5a7a);
              this._delayed.push({ kind: 'bossSlam', t: 0.75 + k * 0.3, x: e.x, z: e.z, r, dmg: (e.enraged ? 21 : 16) + k * 4 });
            }
            sfx('warn');
            e.slamCd = e.enraged ? 7.5 : 9.5;
          }
          // ⑨ 扫描声束：朝玩家连扫窄弧高速弹（横移或躲课桌后）
          e.beamCd -= dt;
          if (e.beamCd <= 0 && !silenced) {
            e.beamLeft = e.enraged ? 3 : 2; e.beamTick = 0; e.beamA = Math.atan2(nz, nx) - 0.18;
            e.beamCd = e.enraged ? 7.5 : 9.5;
            sfx('warn');
          }
          if (e.beamLeft > 0 && !silenced) {
            e.beamTick -= dt;
            if (e.beamTick <= 0) {
              e.beamTick = 0.36;
              e.beamLeft--;
              e.beamA += 0.20;
              for (let k = -1; k <= 1; k++) {
                const a = e.beamA + k * 0.08;
                this._fireEnemyProj(e.x, 1.75, e.z, Math.cos(a) * 15, 0, Math.sin(a) * 15, 0x56ffc8, e.enraged ? 11 : 8);
              }
            }
          }
          }
        }
      } else if (def.ranged) {
        let mvx = 0, mvz = 0;
        if (dist > def.keep + 1.5) { mvx += ax; mvz += az; }
        else if (dist < def.keep - 2.5) { mvx -= ax; mvz -= az; }
        const st = Math.sin(G.time * 1.5 + e.phase);
        mvx += -nz * st * 0.75; mvz += nx * st * 0.75;
        const ml = Math.hypot(mvx, mvz) || 1;
        e.x += (mvx / ml) * e.speed * dt;
        e.z += (mvz / ml) * e.speed * dt;
        moving = true;
        if (!spawning) {
          // 抄作业怪：周期性在身边召唤雾尘（带出生预警圈）
          if (def.summon) {
            e.summonCd2 = (e.summonCd2 == null ? def.summon.cd * 0.6 : e.summonCd2) - dt;
            if (e.summonCd2 <= 0 && !silenced) {
              e.summonCd2 = def.summon.cd;
              for (let k = 0; k < def.summon.count; k++) {
                const a = Math.random() * Math.PI * 2;
                const [sx, sz] = this._clampToZone(e.x + Math.cos(a) * 3.2, e.z + Math.sin(a) * 3.2, 2.2);
                this._spawnEnemy(def.summon.type, sx, sz, { spawnT: 0.7, noElite: true });
                w.vfx.puff(sx, 0.5, sz, [0.3, 0.22, 0.42], 3, 1.0, 0.6);
              }
              w.vfx.shockwave(e.x, 0.6, e.z, 3.6, 0xb88cff, 0.45, 0.5);
              sfx('warn');
            }
          }
          // 监考老师：护盾被打破后按 shieldRegen 每秒回充（回满前不重新罩上）
          if (def.shieldHp) {
            if (e.shieldHp < e.shieldMax) e.shieldHp = Math.min(e.shieldMax, e.shieldHp + def.shieldRegen * dt);
          }
          e.fireCd -= dt;
          if (e.fireCd <= 0 && dist < 34 && !silenced) {
            const spd = def.projSpeed;
            const eraser = e.type === 'eraser';
            const col = eraser ? 0xff7ac8 : 0xffa25a;
            const burst = Math.max(1, (def.burst | 0) || 1);
            const baseA = Math.atan2(nz, nx);
            const arc = def.burstArc || 0.22;
            for (let k = 0; k < burst; k++) {
              const a = baseA + (burst > 1 ? (k - (burst - 1) / 2) * arc : 0);   // 三连射：中 + 左右偏角
              this._fireEnemyProj(e.x, def.hover, e.z, Math.cos(a) * spd, 0, Math.sin(a) * spd, col, def.projDmg);
            }
            w.vfx.burst(e.x, def.hover, e.z, eraser ? [1, 0.48, 0.78] : [1, 0.6, 0.32], 4, 2.4, 0.3, 0.28);
            e.fireCd = def.fireCd * (0.8 + Math.random() * 0.4);
          }
        }
      } else if (def.bomber) {
        // 爆竹粉笔：贴脸后点燃引信（红圈起手），引信烧完原地自爆；引爆前被打死也会炸
        if (e.bombState !== 1) {
          e.x += ax * e.speed * dt; e.z += az * e.speed * dt; moving = true;
          if (!spawning && dist < 2.4 && !silenced) { e.bombState = 1; e.bombT = def.fuse; sfx('warn'); }
        } else {
          e.bombT -= dt;
          e.x += ax * e.speed * 0.25 * dt; e.z += az * e.speed * 0.25 * dt;
          w.vfx.glow.emit({ x: e.x, y: 1.0, z: e.z, vx: 0, vy: 1.2, vz: 0, life: 0.18, size0: 0.5, size1: 0.05, color: [1, 0.55, 0.2], alpha: 0.9, drag: 1 });
          if (e.bombT <= 0) {
            this._enemyBomb(e);
            continue;
          }
        }
      } else if (def.lunge) {
        // 扫帚怪：蓄力 0.26 秒（红圈起手）后短距冲刺，冲完硬直
        if (e.chargeState === 0) {
          if (!spawning && dist > def.meleeRange) {
            e.x += ax * e.speed * dt; e.z += az * e.speed * dt; moving = true;
          }
          e.lungeCd -= dt; e.atkCd -= dt;
          if (!spawning && !silenced && e.lungeCd <= 0 && dist < def.lungeRange && dist > 2.0) {
            e.chargeState = 1; e.chargeT = 0.26;
            w.vfx.shockwave(e.x, 0.25, e.z, 1.2, 0xff6a7a, 0.26, 0.3);
          } else if (!spawning && dist <= def.meleeRange + 0.2 && e.atkCd <= 0) {
            this._hurtPlayer(def.dmg, nx, nz);
            e.atkCd = def.attackCd;
          }
        } else if (e.chargeState === 1) {
          e.chargeT -= dt;
          e.chargeDx = nx; e.chargeDz = nz;
          if (e.chargeT <= 0) { e.chargeState = 2; e.chargeT = def.lungeTime; }
        } else {
          e.chargeT -= dt;
          e.x += e.chargeDx * def.lungeSpeed * dt;
          e.z += e.chargeDz * def.lungeSpeed * dt;
          moving = true;
          if (dist <= def.meleeRange + 0.35) {
            this._hurtPlayer(def.dmg + 2, e.chargeDx, e.chargeDz);
            w.vfx.burst(e.x, 0.8, e.z, [1, 0.5, 0.55], 6, 3, 0.32, 0.3);
            e.chargeState = 0; e.lungeCd = def.lungeCd;
          } else if (e.chargeT <= 0) {
            e.chargeState = 0; e.lungeCd = def.lungeCd;
          }
        }
      } else if (def.charge) {
        if (e.chargeState === 0) {
          if (dist > def.radius + 0.6) {
            e.x += ax * e.speed * dt; e.z += az * e.speed * dt; moving = true;
          }
          e.chargeCd -= dt; e.atkCd -= dt;
          if (!spawning && !silenced && e.chargeCd <= 0 && dist < def.chargeRange && dist > 4) {
            e.chargeState = 1; e.chargeT = 0.5;
            w.vfx.shockwave(e.x, 0.25, e.z, 1.6, 0xffcf5a, 0.32, 0.3);
          } else if (!spawning && dist < def.radius + 0.9 && e.atkCd <= 0) {
            this._hurtPlayer(def.dmg, nx, nz);
            e.atkCd = def.attackCd;
          }
        } else if (e.chargeState === 1) {
          e.chargeT -= dt;
          e.chargeDx = nx; e.chargeDz = nz;
          if (e.chargeT <= 0) { e.chargeState = 2; e.chargeT = 0.75; }
        } else {
          e.chargeT -= dt;
          e.x += e.chargeDx * def.chargeSpeed * dt;
          e.z += e.chargeDz * def.chargeSpeed * dt;
          moving = true;
          if (dist < def.radius + 0.8) {
            this._hurtPlayer(def.dmg, e.chargeDx, e.chargeDz);
            w.vfx.burst(e.x, 1.0, e.z, [1, 0.8, 0.4], 8, 3, 0.4, 0.4);
            e.chargeState = 0; e.chargeCd = def.chargeCd;
          } else if (e.chargeT <= 0) {
            e.chargeState = 0; e.chargeCd = def.chargeCd;
          }
        }
      } else {
        if (dist > def.meleeRange) {
          e.x += ax * e.speed * dt; e.z += az * e.speed * dt; moving = true;
        }
        e.atkCd -= dt;
        if (!spawning && dist <= def.meleeRange + 0.25 && e.atkCd <= 0) {
          this._hurtPlayer(def.dmg, nx, nz);
          e.atkCd = def.attackCd;
          w.vfx.burst((e.x + px) / 2, 1.1, (e.z + pz) / 2, [0.55, 0.9, 1], 5, 2, 0.3, 0.25);
        }
      }

      // 障碍推挤（把怪从陨石/断墙里顶出来；冲刺撞墙则被打断）
      if (hasObs) {
        const ob = this._obsOut;
        obsResolve(items, e.x, e.z, def.radius * 0.92, ob);
        if (ob[2]) {
          e.x = ob[0]; e.z = ob[1];
          if (e.chargeState === 2) {
            e.chargeState = 0; e.chargeT = 0;
            const cdv = def.chargeCd || def.lungeCd || 3.4;
            if (def.charge) e.chargeCd = cdv * 1.15;
            if (def.lunge) e.lungeCd = cdv * 1.15;
            w.vfx.burst(e.x, 0.8, e.z, [0.8, 0.82, 0.86], 5, 2.4, 0.3, 0.26);
          }
        }
      }
      [e.x, e.z] = this._clampToZone(e.x, e.z, 1.4);
      let k = 1;
      if (e.spawnT > 0) {
        const t = 1 - Math.max(0, e.spawnT) / e.spawnDur;
        k = 0.2 + 0.8 * (1 - (1 - t) * (1 - t));
      }
      // 精英：持续脉冲（体型呼吸 + 脚下光环）
      if (e.elite) {
        const pulse = 1 + 0.06 * Math.sin(G.time * 6 + e.phase);
        e.root.scale.setScalar(e.scale * k * pulse * (1 + e.flash * 0.85));
        if (Math.random() < dt * 10) {
          const c = e.elite.color;
          w.vfx.glow.emit({ x: e.x + (Math.random() - 0.5) * e.radius * 2, y: 0.15, z: e.z + (Math.random() - 0.5) * e.radius * 2, vx: 0, vy: 1.4, vz: 0, life: 0.5, size0: 0.36, size1: 0.03, color: [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255], alpha: 0.75, drag: 1.2 });
        }
        // 吸血精英：每 3 秒回 8% 最大生命
        if (e.elite === ELITES.vamp) {
          e.vampT = (e.vampT == null ? 3 : e.vampT) - dt;
          if (e.vampT <= 0) { e.vampT = 3; e.hp = Math.min(e.maxHp, e.hp + e.maxHp * 0.08); }
        }
      } else {
        e.root.scale.setScalar(e.scale * k * (1 + e.flash * 0.85));
      }
      // 监考老师护盾罩：半透明红色球壳，护盾值归零后隐藏
      if (def.shieldHp) {
        if (!e._shieldMesh) {
          const gm = new THREE.SphereGeometry(def.radius * 1.5, 14, 10);
          const mm = new THREE.MeshBasicMaterial({ color: 0xff6b6b, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false });
          e._shieldMesh = new THREE.Mesh(gm, mm);
          e._shieldMesh.frustumCulled = false;
        }
        const sm = e._shieldMesh;
        const on = e.shieldHp > 0 && !spawning;
        if (on && sm.parent !== w.scene) w.scene.add(sm);
        if (!on && sm.parent) sm.parent.remove(sm);
        if (on) {
          sm.position.set(e.x, (def.hover || 1.0), e.z);
          sm.scale.setScalar(1 + 0.04 * Math.sin(G.time * 5));
          sm.material.opacity = 0.14 + 0.10 * (e.shieldHp / e.shieldMax);
        }
      }
      e.root.position.set(e.x, 0, e.z);
      animateMonster(e.mon, G.time, dt, moving, (def.charge || def.lunge) && e.chargeState === 2 ? 1 : 0);
    }

    // 简单分离：避免怪叠成一只（Boss 不被推）
    for (let i = 0; i < this.enemies.length; i++) {
      const a = this.enemies[i];
      if (a.def.boss) continue;
      for (let j = i + 1; j < this.enemies.length; j++) {
        const b = this.enemies[j];
        if (b.def.boss) continue;
        let dx = b.x - a.x, dz = b.z - a.z;
        const d = Math.hypot(dx, dz) || 1e-4;
        const minD = (a.radius + b.radius) * 0.72;
        if (d < minD) {
          const push = (minD - d) * 0.5;
          dx /= d; dz /= d;
          a.x -= dx * push; a.z -= dz * push;
          b.x += dx * push; b.z += dz * push;
        }
      }
    }
  }

  _getProjMat(color) {
    let m = this._projMats.get(color);
    if (!m) { m = new THREE.MeshBasicMaterial({ color }); this._projMats.set(color, m); }
    return m;
  }

  _fireEnemyProj(x, y, z, vx, vy, vz, color, dmg, homing = 0) {
    const w = this.world;
    if (!w || !this._projGeo) return;
    let mesh = this.projPool.pop();
    if (!mesh) {
      mesh = new THREE.Mesh(this._projGeo, this._getProjMat(color));
      mesh.frustumCulled = false;
    }
    mesh.material = this._getProjMat(color);
    mesh.position.set(x, y, z);
    mesh.visible = true;
    if (!mesh.parent) w.scene.add(mesh);
    this.projectiles.push({ x, y, z, vx, vy, vz, color, dmg, homing, life: 5.5, mesh, phase: Math.random() * 6.28 });
  }

  _releaseProj(idx) {
    const p = this.projectiles[idx];
    p.mesh.visible = false;
    if (p.mesh.parent) p.mesh.parent.remove(p.mesh);
    this.projPool.push(p.mesh);
    this.projectiles.splice(idx, 1);
  }

  _updateProjectiles(dt) {
    const G = this.G, P = this.P, Z = this.world.zone;
    const py = P.pos.y + 0.55;
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      const ox0 = p.x, oz0 = p.z;
      if (p.homing > 0) {
        // Boss 追踪声波弹：保持速度大小，按转向速率缓慢折向玩家
        const tx = P.pos.x - p.x, tz = P.pos.z - p.z;
        const td = Math.hypot(tx, tz) || 1;
        const spd = Math.hypot(p.vx, p.vz) || 1;
        const k = Math.min(1, p.homing * dt);
        p.vx = p.vx + (tx / td * spd - p.vx) * k;
        p.vz = p.vz + (tz / td * spd - p.vz) * k;
        const nl = Math.hypot(p.vx, p.vz) || 1;
        p.vx = p.vx / nl * spd; p.vz = p.vz / nl * spd;
      }
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      p.life -= dt;
      p.mesh.position.set(p.x, p.y, p.z);
      // 怪的弹幕同样会被陨石/断墙挡住（高于障碍顶的飞过除外）
      const obsIt = this.world.obsItems;
      if (obsIt && obsIt.length) {
        const o = obsLineBlocked(obsIt, ox0, oz0, p.x, p.z, 0.04);
        if (o && p.y < o.h + 0.1) {
          this.world.vfx.burst(p.x, p.y, p.z, [0.8, 0.82, 0.86], 4, 2.2, 0.24, 0.2);
          this._releaseProj(i);
          continue;
        }
      }
      const s = 1 + Math.sin(G.time * 12 + p.phase) * 0.18;
      p.mesh.scale.setScalar(s);
      const dx = P.pos.x - p.x, dz = P.pos.z - p.z;
      if (dx * dx + dz * dz < 0.64 * 0.64 && Math.abs(py - p.y) < 0.62) {
        const inv = 1 / (Math.hypot(p.vx, p.vz) || 1);
        this._hurtPlayer(p.dmg, p.vx * inv, p.vz * inv);
        this.world.vfx.burst(p.x, p.y, p.z, [1, 0.45, 0.5], 6, 3, 0.3, 0.3);
        this._releaseProj(i);
        continue;
      }
      const zd = Math.hypot(p.x - Z.x, p.z - Z.z);
      if (p.life <= 0 || zd > Z.r + 4) this._releaseProj(i);
    }
  }

  // 经验球
  _spawnOrb(x, z, val) {
    const w = this.world;
    if (!w || !this._orbGeo) return;
    let mesh = this.orbPool.pop();
    if (!mesh) {
      mesh = new THREE.Mesh(this._orbGeo, this._orbMat);
      mesh.frustumCulled = false;
    }
    mesh.visible = true;
    const sc = clamp(0.8 + val * 0.055, 0.8, 1.5);
    mesh.scale.setScalar(sc);
    if (!mesh.parent) w.scene.add(mesh);
    const a = Math.random() * Math.PI * 2;
    const sp = rand(1.6, 3.8);
    const o = {
      x: x + rand(-0.4, 0.4), y: 0.9 + rand(0, 0.3), z: z + rand(-0.4, 0.4),
      vx: Math.cos(a) * sp, vy: rand(2.8, 4.4), vz: Math.sin(a) * sp,
      val: Math.max(0.5, val), age: 0, pull: false, mesh, phase: Math.random() * 6.28,
    };
    mesh.position.set(o.x, o.y, o.z);
    this.orbs.push(o);
  }

  _releaseOrb(idx) {
    const o = this.orbs[idx];
    o.mesh.visible = false;
    if (o.mesh.parent) o.mesh.parent.remove(o.mesh);
    this.orbPool.push(o.mesh);
    this.orbs.splice(idx, 1);
  }

  _updateOrbs(dt, visualOnly) {
    const G = this.G, P = this.P;
    // 主机权威：任一队员靠近晶球都能吸收，经验共享给全部人
    const targets = [{ x: P.pos.x, y: P.pos.y + 0.55, z: P.pos.z }];
    if (!visualOnly && this.coopMode === 'host' && this.coop && this.coop.isHost) {
      for (const rp of this._coopGuests.values()) targets.push({ x: rp.x, y: rp.y + 0.55, z: rp.z });
    }
    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const o = this.orbs[i];
      o.age += dt;
      if (o.age > 0.28) {
        let t0 = targets[0], best = Infinity;
        for (const t of targets) {
          const dd = Math.hypot(t.x - o.x, t.z - o.z);
          if (dd < best) { best = dd; t0 = t; }
        }
        const dx = t0.x - o.x, dy = t0.y - o.y, dz = t0.z - o.z;
        const d = Math.hypot(dx, dz) || 1e-4;
        if (o.pull || d < P.magnet || ((P.passives && P.passives.magnetp) || 0) >= 5) {
          o.pull = true;
          const sp = 10 + Math.min(14, o.age * 3);
          const dl = Math.hypot(dx, dy, dz) || 1e-4;
          const iv = 1 - Math.exp(-8 * dt);
          o.vx += ((dx / dl) * sp - o.vx) * iv;
          o.vy += ((dy / dl) * sp - o.vy) * iv;
          o.vz += ((dz / dl) * sp - o.vz) * iv;
          o.x += o.vx * dt; o.y += o.vy * dt; o.z += o.vz * dt;
          if (Math.hypot(dx, dy, dz) < 1.05 || d < 0.85) {
            P.pickupBuffT = G.time + 1;       // 磁吸体质：拾取后 1s 移速加成
            if (visualOnly) {
              // 客机只做本地视觉与音效；经验由主机权威共享下发
              if (G.time - G.lastPickupSfx > 0.06) {
                G.lastPickupSfx = G.time;
                sfx('pickup');
                if (this.world) this.world.vfx.burst(o.x, o.y, o.z, [1, 0.84, 0.36], 4, 2, 0.26, 0.24);
              }
              this._releaseOrb(i);
              continue;
            }
            this._coopGrantXp(o.val);
            if (G.time - G.lastPickupSfx > 0.06) {
              G.lastPickupSfx = G.time;
              sfx('pickup');
              if (this.world) this.world.vfx.burst(o.x, o.y, o.z, [1, 0.84, 0.36], 4, 2, 0.26, 0.24);
            }
            this._releaseOrb(i);
            if (this.state !== STATE.PLAYING) return;
            continue;
          }
        } else {
          o.vy -= 12 * dt;
          o.x += o.vx * dt; o.y += o.vy * dt; o.z += o.vz * dt;
          if (o.y < 0.35) { o.y = 0.35; o.vy = 0; o.vx *= 0.82; o.vz *= 0.82; }
        }
      } else {
        o.vy -= 12 * dt;
        o.x += o.vx * dt; o.y += o.vy * dt; o.z += o.vz * dt;
      }
      if (o.age > 45) { this._releaseOrb(i); continue; }
      o.mesh.position.set(o.x, o.y + Math.sin(G.time * 4 + o.phase) * 0.06, o.z);
      o.mesh.rotation.y += dt * 3;
      o.mesh.rotation.x += dt * 1.4;
    }
  }

  // ---------------------------------------------------------------------------
  // 玩家更新 / 相机 / 武器
  // ---------------------------------------------------------------------------
  _updatePlayer(dt) {
    const G = this.G, P = this.P, w = this.world;
    const pl = (id) => (P.passives && P.passives[id]) || 0;
    P.hurtIframe = Math.max(0, P.hurtIframe - dt);
    const Z = w.zone;
    const edgeNow = Z.r - Math.hypot(P.pos.x - Z.x, P.pos.z - Z.z);   // 距边界剩余米数
    const fogEdge = edgeNow <= 10;      // 雾边（雾中行者 / 雾散回响 / 雾里看花）
    const lowHp = P.hp < P.maxHp * 0.40;
    const idleT = G.time - P.lastHurtT;
    // 雾散回响：离开雾边时回复 5%/层 生命（10s CD；满 5 层翻倍并解除受击硬直）
    if (P.inFogEdge && !fogEdge && pl('echo') && G.time >= (P.echoCd || 0)) {
      P.echoCd = G.time + 10;
      const ev = pl('echo');
      const heal = P.maxHp * 0.05 * ev * (ev >= 5 ? 2 : 1) * P.healMul;
      P.hp = Math.min(P.maxHp, P.hp + heal);
      if (ev >= 5) P.hurtIframe = Math.max(P.hurtIframe, 0.6);
      w.vfx.shockwave(P.pos.x, 0.9, P.pos.z, 3.2, 0x8ef6ff, 0.35, 0.45);
      this._updateHpHud();
    }
    P.inFogEdge = fogEdge;
    // 雾墙穿行：贴上边界雾墙触发 2s 加速 + 下一发增伤（2.5s CD）；满 5 层附带 2s 护盾
    if (pl('wallpass') && edgeNow <= 1.2 && G.time >= (P.wallCd || 0)) {
      P.wallCd = G.time + 2.5;
      P.wallT = G.time + 2;
      P.wallNext = 1;
      if (pl('wallpass') >= 5) {
        P.shield = Math.max(P.shield || 0, 20); P.shieldMax = Math.max(P.shieldMax || 0, 20);
        P.shieldT = Math.max(P.shieldT || 0, 2);
        this._updateHpHud();
      }
      w.vfx.shockwave(P.pos.x, 0.7, P.pos.z, 2.4, 0x7de8ff, 0.3, 0.4);
    }
    // 雾中行者满层：雾边静止 1s → 隐身 2s（攻击 / 受击破除）
    if (pl('fogwalker') >= 5 && fogEdge) {
      if (Math.hypot(P.pos.vx, P.pos.vz) < 0.6) P.stillT = (P.stillT || 0) + dt; else P.stillT = 0;
      if (P.stillT >= 1 && G.time >= (P.stealthT || 0)) {
        P.stealthT = G.time + 2; P.stillT = 0;
        this._toast('雾中隐匿', 800);
      }
    } else P.stillT = 0;
    // ---- 被动：动态倍率（每帧按当前血量 / 雾边 / 状态重算）----
    let spdMul = 1;
    if (pl('morning')) {
      spdMul += 0.06 * pl('morning');
      if (idleT >= 3) spdMul += pl('morning') >= 5 ? 0.30 : 0.15;
    }
    if (pl('rush') && lowHp) spdMul += 0.10 * pl('rush');
    if (pl('fogwalker') && fogEdge) spdMul += 0.10 * pl('fogwalker');
    if (pl('magnetp') && G.time < (P.pickupBuffT || 0)) spdMul += 0.05 * pl('magnetp');
    if (pl('wallpass') && G.time < (P.wallT || 0)) spdMul += 0.20;
    if (G.time < (P.overT || 0)) spdMul += OVERDRIVE.speedMul - 1;
    P.speed = P.baseSpeed * spdMul;
    let dmgMul = P.baseDmgMul;
    if (pl('rush') && lowHp) dmgMul *= 1 + 0.25 * pl('rush');
    if (pl('fogcrit') && fogEdge) dmgMul *= 1 + 0.10 * pl('fogcrit');
    if (G.time < (P.overT || 0)) dmgMul *= OVERDRIVE.dmgMul;
    P.damageMul = dmgMul;
    P.critChance = P.baseCritChance + (pl('fogcrit') >= 5 && fogEdge ? 0.15 : 0);
    const wpnRateMul = P.weapon === 'grenade' ? GRENADE_DEF.fireRate / PLAYER_DEF.fireRate : 1;
    P.fireRate = P.baseFireRate * wpnRateMul * (G.time < (P.nightReadT || 0) ? 1 + 0.05 * pl('nightread') : 1)
      * (G.time < (P.overT || 0) ? OVERDRIVE.fireMul : 1);
    // 考前突击满层：低血时获得 2s 无敌（45s CD）
    if (pl('rush') >= 5 && lowHp && G.time >= (P.rushInvulnCd || 0)) {
      P.rushInvulnCd = G.time + 45;
      P.rushInvulnT = G.time + 2;
      this._toast('考前突击 · 无敌 2s', 900);
    }
    // 脱战回血已移除；仅金色回血词条「缓慢再生」提供常驻回复
    const regenRate = P.regen > 0 ? P.regen * this._mode().regen : 0;
    if (regenRate > 0 && P.hp < P.maxHp) P.hp = Math.min(P.maxHp, P.hp + regenRate * dt);
    // 路灯导航：贴靠边界光幕（距边界 3m 内）定期回血（满 5 层每秒 1%，否则每 2 秒 1%）
    if (pl('lamp') && edgeNow <= 3) {
      P.lampHealAcc = (P.lampHealAcc || 0) + dt;
      const step = pl('lamp') >= 5 ? 1 : 2;
      if (P.lampHealAcc >= step) {
        P.lampHealAcc -= step;
        P.hp = Math.min(P.maxHp, P.hp + P.maxHp * 0.01 * pl('lamp') * P.healMul);
      }
    } else P.lampHealAcc = 0;

    const keys = this.keys, joy = this.joy, K = this.cfg.keys;
    let f = (keys.has(K.up) ? 1 : 0) - (keys.has(K.down) ? 1 : 0) - joy.y;
    let st = (keys.has(K.right) ? 1 : 0) - (keys.has(K.left) ? 1 : 0) + joy.x;
    f = clamp(f, -1, 1); st = clamp(st, -1, 1);
    const len = Math.hypot(f, st);
    if (len > 1) { f /= len; st /= len; }
    const sprint = keys.has(K.sprint) || (K.sprint !== 'ShiftRight' && keys.has('ShiftRight'));
    const inCut = this.arena && this.arena.cutT > 0 && this._inCut(this.arena, P.pos.x, P.pos.z);
    const sp = P.speed * (sprint ? PLAYER_DEF.sprint : 1) * (inCut ? 0.65 : 1);
    const sinY = Math.sin(P.yaw), cosY = Math.cos(P.yaw);
    const dvx = (f * -sinY + st * cosY) * sp;
    const dvz = (f * -cosY + st * -sinY) * sp;
    if ((P.dashT || 0) > 0) {
      // 冲刺：直接覆写水平速度（碰撞/边界仍由后面统一收拾，单帧位移 < 半径不会穿墙）
      P.dashT -= dt;
      P.pos.vx = P.dashVX; P.pos.vz = P.dashVZ;
    } else {
      const acc = 1 - Math.exp(-(P.grounded ? 15 : 4.5) * dt);
      P.pos.vx += (dvx - P.pos.vx) * acc;
      P.pos.vz += (dvz - P.pos.vz) * acc;
    }
    if (this.arena && this.arena.pushX) {
      P.pos.vx += this.arena.pushX * dt;
      P.pos.vz += this.arena.pushZ * dt;
    }
    if (inCut) {
      P._cutTick = (P._cutTick || 0) + dt;
      if (P._cutTick >= 0.55) { P._cutTick = 0; this._hurtPlayer(6, 0, 0); }
    } else P._cutTick = 0;
    if (this.wantJump) {
      this.wantJump = false;
      if (P.grounded) { P.pos.vy = PLAYER_DEF.jumpV; P.grounded = false; }
    }
    P.grounded = moveSphereWorld(w.colliders, P.pos, dt, PLAYER_DEF.radius, {
      gravity: -24, floorY: 0, restitution: 0.02, friction: 1,
    });
    // 地面基准：校园等地图地面不在 y=0，落地后把真实地面高度同步给特效层（预警圈/贴地冲击波不再被埋）
    if (P.grounded) {
      const gy = P.pos.y - PLAYER_DEF.radius;
      if (Math.abs(gy - (G.groundY || 0)) > 0.01) {
        G.groundY = gy;
        if (w.vfx) w.vfx.setFloorY(gy);
      }
    }

    // 末日障碍推挤（陨石 / 断墙 / 断柱是胶囊体，圆球从侧面滑动绕开）
    if (w.obsItems && w.obsItems.length) {
      const oo = this._obsOut;
      obsResolve(w.obsItems, P.pos.x, P.pos.z, PLAYER_DEF.radius, oo);
      if (oo[2]) {
        P.pos.x = oo[0]; P.pos.z = oo[1];
        const vn = P.pos.vx * oo[3] + P.pos.vz * oo[4];
        if (vn < 0) { P.pos.vx -= vn * oo[3]; P.pos.vz -= vn * oo[4]; }
      }
    }

    // 雾墙边界（圆形）+ 靠近时显形的全息边界墙
    const bx = P.pos.x - Z.x, bz = P.pos.z - Z.z;
    const bd = Math.hypot(bx, bz) || 1e-6;
    const lim = Z.r - 0.6;
    if (w.holo) {
      const edge = Z.r - bd;                       // 距边界还剩多少米
      const hk = clamp(1 - edge / 13, 0, 1);       // 13m 外完全看不见 → 贴边时亮起
      const hm = w.holo.material;
      if (hk > 0.01) {
        w.holo.visible = true;
        hm.opacity = (0.08 + 0.5 * hk) * (0.82 + 0.18 * Math.sin(G.time * 5.2));
        if (this._holoTex) this._holoTex.offset.y = (G.time * 0.32) % 1;
        this._holoTex && (this._holoTex.offset.x = Math.sin(G.time * 0.6) * 0.02);
      } else if (w.holo.visible) {
        w.holo.visible = false;
      }
    }
    if (bd > lim) {
      const k = lim / bd;
      P.pos.x = Z.x + bx * k;
      P.pos.z = Z.z + bz * k;
      const ux = bx / bd, uz = bz / bd;
      const vn = P.pos.vx * ux + P.pos.vz * uz;
      if (vn > 0) { P.pos.vx -= vn * ux; P.pos.vz -= vn * uz; }
      if (G.time - G.lastWallToast > 2.8) {
        G.lastWallToast = G.time;
        this._toast('雾墙太浓，退回边界内');
      }
    }
    if (!Number.isFinite(P.pos.x) || !Number.isFinite(P.pos.z) || P.pos.y < -8) {
      P.pos.x = Z.spawnX; P.pos.y = 1.3; P.pos.z = Z.spawnZ;
      P.pos.vx = P.pos.vy = P.pos.vz = 0;
    }

    // 镜头
    const spd = Math.hypot(P.pos.vx, P.pos.vz);
    const moving = P.grounded && spd > 1.0;
    P.bob += dt * (sprint ? 13.5 : 10.5) * (moving ? 1 : 0);
    const bobY = moving ? Math.sin(P.bob) * 0.035 : 0;
    const bobX = moving ? Math.cos(P.bob * 0.5) * 0.02 : 0;
    G.lookDx *= Math.max(0, 1 - dt * 8);
    G.lookDy *= Math.max(0, 1 - dt * 8);
    const swayYaw = clamp(-G.lookDx * 0.0009, -0.035, 0.035);
    const swayPitch = clamp(-G.lookDy * 0.0009, -0.03, 0.03);
    G.shake = Math.max(0, G.shake - dt * 2.4);
    const sh = G.shake;
    const cam = w.camera;
    cam.position.set(
      P.pos.x + cosY * bobX,
      P.pos.y + PLAYER_DEF.eye + bobY,
      P.pos.z - sinY * bobX,
    );
    cam.rotation.set(
      P.pitch + swayPitch + (Math.random() - 0.5) * sh * 0.03,
      P.yaw + swayYaw + (Math.random() - 0.5) * sh * 0.03,
      (Math.random() - 0.5) * sh * 0.02,
    );
    cam.updateMatrixWorld();
  }

  // ---------------------------------------------------------------------------
  // 双武器：粉笔枪 / 雾榴弹发射器（F 切换）
  // ---------------------------------------------------------------------------
  _weaponMagSize(type) {
    const s = (this.P && this.P.stacks && this.P.stacks.mag) || 0;
    return type === 'grenade' ? GRENADE_DEF.magSize + 2 * s : PLAYER_DEF.magSize + 8 * s;
  }
  _weaponReloadTime(type) {
    const s = (this.P && this.P.stacks && this.P.stacks.mag) || 0;
    return type === 'grenade' ? GRENADE_DEF.reloadTime * Math.pow(0.90, s) : PLAYER_DEF.reloadTime * Math.pow(0.88, s);
  }
  _applyWeaponStats() {
    const P = this.P;
    if (!P) return;
    const gr = P.weapon === 'grenade';
    P.magSize = this._weaponMagSize(P.weapon);
    P.reloadTime = this._weaponReloadTime(P.weapon);
    P.fireRate = P.baseFireRate * (gr ? GRENADE_DEF.fireRate / PLAYER_DEF.fireRate : 1);
    if (P.ammo > P.magSize) P.ammo = P.magSize;
    if (this.ui && this.ui.weaponTag) this.ui.weaponTag.textContent = gr ? '雾榴弹' : '粉笔枪';
  }
  _mountWeaponModel() {
    const w = this.world, P = this.P;
    if (!w || !P) return;
    if (w.weapon && w.weapon.group.parent) w.weapon.group.parent.remove(w.weapon.group);
    if (!this._weaponModels) this._weaponModels = {};
    const type = P.weapon || 'chalk';
    if (!this._weaponModels[type]) {
      this._weaponModels[type] = type === 'grenade' ? createGrenadeLauncherModel() : createWeaponModel();
    }
    const model = this._weaponModels[type];
    model.group.position.set(0.24, -0.2, -0.45);
    w.camera.add(model.group);
    w.weapon = model;
  }
  _switchWeapon() {
    const P = this.P, w = this.world;
    if (!P || !w || this.state !== STATE.PLAYING) return;
    P.ammoSave = P.ammoSave || {};
    P.ammoSave[P.weapon] = { ammo: P.ammo, magSize: P.magSize };
    const next = P.weapon === 'grenade' ? 'chalk' : 'grenade';
    P.weapon = next;
    const sv = P.ammoSave[next];
    this._applyWeaponStats();
    P.ammo = sv && sv.ammo != null ? Math.min(P.magSize, sv.ammo) : P.magSize;
    P.reloading = false; P.reloadEnd = 0;
    this._mountWeaponModel();
    if (w.weapon && w.weapon.play) w.weapon.play('Equip', 0.04);
    this._updateHud(0);
    if (this.ui && this.ui.btnSwitch) this.ui.btnSwitch.classList.toggle('is-grenade', next === 'grenade');
    this._toast(next === 'grenade' ? '切换武器：雾榴弹发射器 · 范围爆炸' : '切换武器：雾光粉笔枪', 1300);
  }

  _fireGrenade(eye, assist) {
    const G = this.G, P = this.P, w = this.world;
    const sinY = Math.sin(P.yaw), cosY = Math.cos(P.yaw), sinP = Math.sin(P.pitch), cosP = Math.cos(P.pitch);
    const fx = -sinY * cosP, fy = sinP, fz = -cosY * cosP;
    const rx = cosY, rz = -sinY;
    const muzzle = this._v2.set(eye.x + fx * 0.78 + rx * 0.16, eye.y + fy * 0.78 - 0.10, eye.z + fz * 0.78 + rz * 0.16);
    let yawA = P.yaw + (Math.random() - 0.5) * 0.012;
    let pitchA = P.pitch + (Math.random() - 0.5) * 0.012;
    if (assist) {
      const dy = wrapPi(assist.yaw - yawA), dp = assist.pitch - pitchA;
      if (Math.abs(dy) < 0.55 && Math.abs(dp) < 0.45) { yawA += dy * assist.k; pitchA += dp * assist.k; }
    }
    const dir = this._dir.set(-Math.sin(yawA) * Math.cos(pitchA), Math.sin(pitchA), -Math.cos(yawA) * Math.cos(pitchA)).normalize();
    const spd = GRENADE_DEF.projSpeed;
    if (!this._grenadeGeo) {
      this._grenadeGeo = new THREE.SphereGeometry(0.13, 10, 8);
      this._grenadeRing = new THREE.TorusGeometry(0.135, 0.022, 6, 12);
      this._grenadeBodyMat = new THREE.MeshStandardMaterial({ color: 0x35465a, roughness: 0.32, metalness: 0.75, emissive: 0x3a1b06, emissiveIntensity: 0.4 });
      this._grenadeBandMat = new THREE.MeshBasicMaterial({ color: 0xffb24d });
    }
    const mesh = new THREE.Group();
    const ball = new THREE.Mesh(this._grenadeGeo, this._grenadeBodyMat);
    const band = new THREE.Mesh(this._grenadeRing, this._grenadeBandMat);
    band.rotation.x = Math.PI / 2;
    mesh.add(ball); mesh.add(band);
    mesh.position.copy(muzzle);
    w.scene.add(mesh);
    this.grenades.push({
      x: muzzle.x, y: muzzle.y, z: muzzle.z, mesh, t: 0,
      vx: dir.x * spd, vy: dir.y * spd + 2.4, vz: dir.z * spd,
    });
    w.vfx.muzzle(muzzle, 0.85);
    G.recoil = 1.45;
    G.shake = Math.max(G.shake, 0.24);
    sfx('shoot');
    if (w.weapon && w.weapon.play) w.weapon.play('Fire', 0.02);
  }

  _releaseGrenade(i) {
    const g = this.grenades[i];
    if (g.mesh.parent) g.mesh.parent.remove(g.mesh);
    this.grenades.splice(i, 1);
  }

  _updateGrenades(dt) {
    const w = this.world;
    if (!w) return;
    for (let i = this.grenades.length - 1; i >= 0; i--) {
      const g = this.grenades[i];
      const ox = g.x, oz = g.z;
      g.vy -= GRENADE_DEF.gravity * dt;
      g.x += g.vx * dt; g.y += g.vy * dt; g.z += g.vz * dt;
      g.t += dt;
      g.mesh.position.set(g.x, g.y, g.z);
      g.mesh.rotation.x += dt * 11; g.mesh.rotation.z += dt * 7;
      if (Math.random() < 0.55) {
        w.vfx.glow.emit({ x: g.x, y: g.y, z: g.z, vx: 0, vy: 0.4, vz: 0, life: 0.22, size0: 0.13, size1: 0.02, color: [1, 0.68, 0.3], alpha: 0.75, drag: 1 });
      }
      let hit = g.y <= 0.22 || g.t >= GRENADE_DEF.fuse;
      if (!hit && w.obsItems && w.obsItems.length) {
        const o = obsLineBlocked(w.obsItems, ox, oz, g.x, g.z, 0.14);
        if (o && g.y < o.h + 0.18) hit = true;
      }
      if (!hit) {
        for (const e of this.enemies) {
          if (e.dead) continue;
          const ey = e.def.boss ? 3.4 : (e.def.hover > 0 ? e.def.hover : 1.0);
          if (Math.hypot(e.x - g.x, e.z - g.z) <= e.radius + 0.42 && Math.abs(ey - g.y) <= 1.8) { hit = true; break; }
        }
      }
      if (hit) { this._explodeGrenade(g.x, Math.max(0.3, g.y), g.z); this._releaseGrenade(i); }
    }
  }

  _explodeGrenade(x, y, z) {
    const w = this.world, G = this.G, P = this.P;
    const r = GRENADE_DEF.splash;
    w.vfx.shockwave(x, 0.35, z, r, 0xffb45e, 0.65, 0.45);
    w.vfx.shockwave(x, 0.38, z, r * 0.6, 0xfff2c0, 0.45, 0.3);
    w.vfx.burst(x, y, z, [1, 0.72, 0.32], 22, 8, 0.55, 0.5);
    w.vfx.puff(x, y, z, [0.28, 0.24, 0.20], 10, 3.0, 1.4);
    this._fx({ kind: 'disc', x, y: ((this.G && this.G.groundY) || 0) + 0.07, z, rx: -Math.PI / 2, sx: r * 0.65, sy: r * 0.65, sz: 1, life: 2.0, fadeAt: 0.8, mat: 'discM' });
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      w.vfx.glow.emit({ x, y, z, vx: Math.cos(a) * 8, vy: 3 + Math.random() * 5, vz: Math.sin(a) * 8,
        life: 0.45, size0: 0.35, size1: 0.04, color: [1, 0.72, 0.32], alpha: 0.95, drag: 2 });
    }
    G.shake = Math.max(G.shake, 0.38);
    const dmg = GRENADE_DEF.damage * P.damageMul;
    for (const e of this.enemies.slice()) {
      if (e.dead) continue;
      const d = Math.hypot(e.x - x, e.z - z);
      if (d <= r + e.radius) {
        const fall = Math.max(0.45, 1 - (d / (r + e.radius)) * 0.55);
        this._applyDamage(e, dmg * fall, false, e.x, e.def.hover > 0 ? e.def.hover : 1.0, e.z);
      }
    }
  }

  _updateWeapon(dt) {
    const w = this.world, G = this.G, P = this.P;
    const weapon = w && w.weapon;
    if (!weapon) return;
    if (this.coopMode === 'guest' && P.reloading && G.time >= P.reloadEnd) {
      P.reloading = false;
      P.ammo = P.magSize;
      this._updateHud(0);
    }
    if (weapon.update) weapon.update(dt);
    if (weapon.mixer) weapon.mixer.update(dt);
    // 开镜（右键 / 触屏开镜键按住）：aimK 0..1 平滑过渡 → FOV 收窄、武器居中贴近、准星收束
    const wantAim = (this.mouseAim || this.touchAim) && !P.reloading;
    this.aimK += ((wantAim ? 1 : 0) - this.aimK) * Math.min(1, dt * 14);
    if (this.aimK < 0.002) this.aimK = 0;
    if (this.aimK > 0.998) this.aimK = 1;
    const k = this.aimK;
    const cam = w.camera;
    const fov = 74 - 26 * k;
    if (Math.abs(cam.fov - fov) > 0.02) { cam.fov = fov; cam.updateProjectionMatrix(); }
    const ui = this.ui;
    if (ui.scope) {
      const op = k <= 0.001 ? '0' : (k * 0.96).toFixed(2);
      if (ui.scope.style.opacity !== op) ui.scope.style.opacity = op;
      ui.cross.classList.toggle('is-aim', k > 0.5);
    }
    G.recoil = Math.max(0, G.recoil - dt * 8);
    const moving = P.grounded && Math.hypot(P.pos.vx, P.pos.vz) > 1;
    const damp = 1 - 0.72 * k;              // 开镜后呼吸/晃动/后坐的视觉幅度收小
    const bx = moving ? Math.sin(P.bob) * 0.012 : 0;
    const by = moving ? Math.abs(Math.cos(P.bob)) * 0.012 : 0;
    const swx = clamp(-G.lookDx * 0.0012, -0.05, 0.05);
    const swy = clamp(G.lookDy * 0.0012, -0.04, 0.04);
    // 腰射位 (0.24, -0.2, -0.45) → 开镜位 (0, -0.168, -0.355)
    weapon.group.position.set(
      0.24 * (1 - k) + (bx + swx * 0.3) * damp,
      -0.2 + 0.032 * k + (by - G.recoil * 0.02 + swy * 0.15) * damp,
      -0.45 + 0.095 * k + G.recoil * 0.085 * (1 - 0.4 * k),
    );
    weapon.group.rotation.set(
      -G.recoil * 0.26 * (1 - 0.4 * k) + swy * 0.5 * damp,
      swx * 0.8 * damp + 0.02 * (1 - k),
      swx * 0.4 * damp,
    );
  }

  // ---------------------------------------------------------------------------
  // 成长 / 升级三选一
  // ---------------------------------------------------------------------------
  // 被动栏：按持有顺序显示图标 + 层数（满层高亮）；每帧只比对签名，变更才重建 DOM
  _buildPassiveBar() {
    const ui = this.ui, P = this.P;
    if (!ui || !ui.passBar) return;
    const ps = P.passives || {};
    const ids = Object.keys(ps).filter((k) => ps[k] > 0);
    const sig = ids.map((k) => k + ps[k] + (PASSIVES_BY_ID[k] ? PASSIVES_BY_ID[k].max : 0)).join(',');
    if (sig === this._passSig) return;
    this._passSig = sig;
    const bar = ui.passBar;
    bar.innerHTML = '';
    for (const id of ids) {
      const p = PASSIVES_BY_ID[id];
      if (!p) continue;
      const lv = ps[id];
      const el = h('div', 'lv-pass r' + p.rarity + (lv >= p.max ? ' is-full' : ''));
      el.title = p.name + ' Lv.' + lv + '/' + p.max + '：' + p.desc + (p.full ? ' · ' + p.full : '');
      el.appendChild(h('b', '', '', p.icon));
      el.appendChild(h('i', '', '', lv + (lv >= p.max ? '★' : '')));
      bar.appendChild(el);
    }
    if (ids.length) bar.appendChild(h('div', 'lv-passmore', '', '被动 ' + ids.length));
  }

  // 基础属性成长：等级带来固定加成（技能/强化之外的保底成长曲线）
  // 每级：伤害 +3%、射速 +1.5%、生命 +5、移速 +0.4%（移速上限 +20%）
  _levelBonus() {
    const lv = (this.P && this.P.level) || 1;
    const k = lv - 1;
    return {
      dmg: 1 + 0.03 * k,
      rate: 1 + 0.015 * k,
      hp: 5 * k,
      speed: Math.min(1.20, 1 + 0.004 * k),
    };
  }

  _recomputeStats() {
    const P = this.P, s = P.stacks;
    const ps = P.passives || (P.passives = {});
    const pl = (id) => ps[id] || 0;
    const LB = this._levelBonus();
    let maxHp = (PLAYER_DEF.maxHp + (s.hp || 0) * 30 + LB.hp);   // 等级生命加成
    maxHp *= 1 + 0.10 * pl('fit');                 // 体测达标：最大生命 +10%/层
    if (pl('hospitalvip')) maxHp *= 0.90;          // 校医院VIP：最大生命 -10%
    P.maxHp = Math.round(maxHp);
    // 动态倍率（低血 / 雾边 / 脱战等）每帧在 _updatePlayer 里叠到 P.speed / P.damageMul / P.critChance
    P.baseSpeed = PLAYER_DEF.speed * (1 + 0.12 * (s.speed || 0)) * (1 + 0.08 * (s.dodge || 0)) * LB.speed;
    P.speed = P.baseSpeed;
    P.baseDmgMul = (1 + 0.25 * (s.dmg || 0)) * (pl('curse') ? 1.30 : 1) * LB.dmg;
    P.damageMul = P.baseDmgMul;
    P.baseFireRate = PLAYER_DEF.fireRate * (1 + 0.22 * (s.rate || 0)) * LB.rate * (this._mode().rateBonus || 1);
    P.fireRate = P.baseFireRate;
    // 当前武器弹药 / 射速 / 换弹（弹匣扩容同时作用于粉笔枪与榴弹）
    this._applyWeaponStats();
    P.baseCritChance = PLAYER_DEF.critChance + 0.12 * (s.crit || 0) + 0.06 * (s.precise || 0) + 0.05 * pl('nightread');
    P.critChance = P.baseCritChance;
    P.critMult = PLAYER_DEF.critMult + 0.3 * (s.crit || 0) + 0.45 * (s.critMult || 0) + (pl('nightowl') >= 5 ? 0.30 : 0);
    P.bullets = PLAYER_DEF.bullets + 2 * (s.multi || 0);
    P.pierce = PLAYER_DEF.pierce + (s.pierce || 0);
    P.magnet = (PLAYER_DEF.magnet + 2.5 * (s.magnet || 0)) * (1 + 0.15 * pl('magnetp'));
    P.xpMult = (1 + 0.25 * (s.xp || 0)) * (pl('curse') ? 0.85 : 1) * (pl('magnetp') >= 5 ? 1.10 : 1);
    P.healMul = pl('hospitalvip') ? 1.5 : 1;
    // ---- 技能数值：按技能等级成长（skillLv=0 未学；Lv.1 为配置基础值，每升 1 级按公式加强）----
    const slv = (id) => (P.skillLv && P.skillLv[id]) || 0;
    const sup = (id) => Math.max(0, slv(id) - 1);
    P.novaCd = PLAYER_DEF.novaCd * Math.pow(0.93, sup('nova'));
    P.novaDmg = PLAYER_DEF.novaDmg + 14 * sup('nova');
    P.novaRadius = PLAYER_DEF.novaRadius + 0.7 * sup('nova');
    P.skillCd.nova = P.novaCd;
    P.volleyCount = PLAYER_DEF.volleyCount + 2 * sup('volley');
    P.volleyDmg = PLAYER_DEF.volleyDmg + 3 * sup('volley');
    P.skillCd.volley = PLAYER_DEF.volleyCd * Math.pow(0.94, sup('volley'));
    P.orbitCount = PLAYER_DEF.orbitCount + 1 * sup('orbit');
    P.orbitDmg = PLAYER_DEF.orbitDmg + 8 * sup('orbit');
    P.orbitRadius = PLAYER_DEF.orbitRadius + 0.25 * sup('orbit');
    P.orbitSpeed = PLAYER_DEF.orbitSpeed + 0.18 * sup('orbit');
    P.missileCount = PLAYER_DEF.missileCount + 1 * sup('missile');
    P.missileDmg = PLAYER_DEF.missileDmg + 8 * sup('missile');
    P.missileSplash = PLAYER_DEF.missileSplash + 0.18 * sup('missile');
    P.skillCd.missile = PLAYER_DEF.missileCd * Math.pow(0.93, sup('missile'));
    P.shieldAmt = PLAYER_DEF.shieldAmt + 22 * sup('shield');
    P.shieldHeal = PLAYER_DEF.shieldHeal + 6 * sup('shield');
    P.shieldTime = PLAYER_DEF.shieldTime + 0.5 * sup('shield');
    P.skillCd.shield = PLAYER_DEF.shieldCd * Math.pow(0.96, sup('shield'));
    P.freezeRadius = PLAYER_DEF.freezeRadius + 1.2 * sup('freeze');
    P.freezeTime = PLAYER_DEF.freezeTime + 0.35 * sup('freeze');
    P.freezeDmg = PLAYER_DEF.freezeDmg + 9 * sup('freeze');
    P.skillCd.freeze = PLAYER_DEF.freezeCd * Math.pow(0.96, sup('freeze'));
    P.thunderCount = PLAYER_DEF.thunderCount + 1 * sup('thunder');
    P.thunderDmg = PLAYER_DEF.thunderDmg + 10 * sup('thunder');
    P.skillCd.thunder = PLAYER_DEF.thunderCd * Math.pow(0.95, sup('thunder'));
    P.chainCount = PLAYER_DEF.chainCount + 1 * sup('chain');
    P.chainDmg = PLAYER_DEF.chainDmg + 6 * sup('chain');
    P.chainRange = PLAYER_DEF.chainRange + 0.5 * sup('chain');
    P.skillCd.chain = PLAYER_DEF.chainCd * Math.pow(0.94, sup('chain'));
    P.meteorCount = PLAYER_DEF.meteorCount + Math.floor(sup('meteor') / 2);
    P.meteorDmg = PLAYER_DEF.meteorDmg + 9 * sup('meteor');
    P.meteorRadius = PLAYER_DEF.meteorRadius + 0.25 * sup('meteor');
    P.skillCd.meteor = PLAYER_DEF.meteorCd * Math.pow(0.93, sup('meteor'));
    P.droneCount = PLAYER_DEF.droneCount + (sup('drone') >= 3 ? 1 : 0) + (sup('drone') >= 5 ? 1 : 0);
    P.droneDmg = PLAYER_DEF.droneDmg + 3 * sup('drone');
    P.droneRate = PLAYER_DEF.droneRate * (1 + 0.12 * sup('drone'));
    P.droneRange = PLAYER_DEF.droneRange + 1.5 * sup('drone');
    P.boomCount = PLAYER_DEF.boomCount + Math.floor(sup('boomerang') / 2);
    P.boomDmg = PLAYER_DEF.boomDmg + 6 * sup('boomerang');
    P.boomRange = PLAYER_DEF.boomRange + 1.5 * sup('boomerang');
    P.skillCd.boomerang = PLAYER_DEF.boomCd * Math.pow(0.94, sup('boomerang'));
    P.bhDmg = PLAYER_DEF.bhDmg + 4 * sup('blackhole');
    P.bhRadius = PLAYER_DEF.bhRadius + 0.5 * sup('blackhole');
    P.bhDur = PLAYER_DEF.bhDur + 0.3 * sup('blackhole');
    P.skillCd.blackhole = PLAYER_DEF.bhCd * Math.pow(0.95, sup('blackhole'));
    // ---- 第二批技能（10 个）数值成长 ----
    P.bladeCount = PLAYER_DEF.bladeCount + sup('blade');
    P.bladeDmg = PLAYER_DEF.bladeDmg + 7 * sup('blade');
    P.bladeRadius = PLAYER_DEF.bladeRadius + 0.4 * sup('blade');
    P.skillCd.blade = PLAYER_DEF.bladeCd * Math.pow(0.94, sup('blade'));
    P.nukeDmg = PLAYER_DEF.nukeDmg + 45 * sup('nuke');
    P.nukeRadius = PLAYER_DEF.nukeRadius + 1.2 * sup('nuke');
    P.nukeFuse = Math.max(0.9, 1.6 - 0.15 * sup('nuke'));
    P.skillCd.nuke = PLAYER_DEF.nukeCd * Math.pow(0.94, sup('nuke'));
    P.barrageCount = PLAYER_DEF.barrageCount + 2 * sup('barrage');
    P.barrageDmg = PLAYER_DEF.barrageDmg + 4 * sup('barrage');
    P.skillCd.barrage = PLAYER_DEF.barrageCd * Math.pow(0.94, sup('barrage'));
    P.leechDmg = PLAYER_DEF.leechDmg + 6 * sup('leech');
    P.leechRate = PLAYER_DEF.leechRate + 0.06 * sup('leech');
    P.skillCd.leech = PLAYER_DEF.leechCd * Math.pow(0.95, sup('leech'));
    P.turretDmg = PLAYER_DEF.turretDmg + 5 * sup('turret');
    P.turretRate = PLAYER_DEF.turretRate + 0.3 * sup('turret');
    P.turretDur = PLAYER_DEF.turretDur + 1.2 * sup('turret');
    P.skillCd.turret = PLAYER_DEF.turretCd * Math.pow(0.95, sup('turret'));
    P.mirrorCount = PLAYER_DEF.mirrorCount + sup('mirror');
    P.mirrorRatio = PLAYER_DEF.mirrorRatio + 0.06 * sup('mirror');
    P.mirrorDur = PLAYER_DEF.mirrorDur + 1 * sup('mirror');
    P.skillCd.mirror = PLAYER_DEF.mirrorCd * Math.pow(0.95, sup('mirror'));
    P.stormDmg = PLAYER_DEF.stormDmg + 4 * sup('storm');
    P.stormRadius = PLAYER_DEF.stormRadius + 0.8 * sup('storm');
    P.stormDur = PLAYER_DEF.stormDur + 0.5 * sup('storm');
    P.skillCd.storm = PLAYER_DEF.stormCd * Math.pow(0.95, sup('storm'));
    P.frostDmg = PLAYER_DEF.frostDmg + 5 * sup('frost');
    P.frostSlow = Math.min(0.85, PLAYER_DEF.frostSlow + 0.08 * sup('frost'));
    P.frostDur = PLAYER_DEF.frostDur + 0.3 * sup('frost');
    P.skillCd.frost = PLAYER_DEF.frostCd * Math.pow(0.95, sup('frost'));
    P.mineCount = PLAYER_DEF.mineCount + sup('mine');
    P.mineDmg = PLAYER_DEF.mineDmg + 10 * sup('mine');
    P.mineRadius = PLAYER_DEF.mineRadius + 0.3 * sup('mine');
    P.skillCd.mine = PLAYER_DEF.mineCd * Math.pow(0.95, sup('mine'));
    P.echoCount = PLAYER_DEF.echoCount + sup('echo');
    P.echoRatio = PLAYER_DEF.echoRatio + 0.05 * sup('echo');
    P.skillCd.echo = PLAYER_DEF.echoCd * Math.pow(0.94, sup('echo'));
    P.regen = 0.7 * (s.regen || 0) * P.healMul;
    P.killHeal = 1.5 * (s.heal || 0) * P.healMul;
    // 复活 / 刷新次数上限（局内余量存在 P.revLeft / P.refreshLeft，由 _chooseCard 增补）
    P.revMax = pl('retake') ? (pl('retake') >= 3 ? 2 : 1) : 0;
    P.refreshMax = pl('rep') + (pl('rep') >= 5 ? 1 : 0);
    if ((P.revLeft || 0) > P.revMax) P.revLeft = P.revMax;
    if ((P.refreshLeft || 0) > P.refreshMax) P.refreshLeft = P.refreshMax;
    if (P.hp > P.maxHp) P.hp = P.maxHp;
  }

  // 距边界雾墙还剩多少米（<0 = 已越界；雾边 10m / 光幕 3m / 贴墙 1.2m 判定都用它）
  _edgeDist() {
    const w = this.world, P = this.P;
    if (!w || !w.zone) return 99;
    return w.zone.r - Math.hypot(P.pos.x - w.zone.x, P.pos.z - w.zone.z);
  }

  _openLevelUp() {
    if (this.state === STATE.OVER || this.state === STATE.ENDING) return;
    const G = this.G, P = this.P;
    this.state = STATE.LEVELUP;
    this.mouseFire = false; this.touchFire = false;
    this.keys.clear();
    if (document.pointerLockElement) document.exitPointerLock();
    this.ui.luTitle.textContent = (this._openingLeft > 0)
      ? ('开局构筑 · ' + (OPENING_PICKS - this._openingLeft + 1) + ' / ' + OPENING_PICKS)
      : ('升级 · Lv.' + P.level);
    this._coopCardState(true, this._openingLeft > 0);
    this._rollLevelUp();
    this._showLayer('levelup');
    sfx('levelup');
  }

  // 技能等级上限：学霸笔记 +1（可到 Lv.6）
  _skillMaxLv(sk, P) { return sk.maxLv + (((P.passives && P.passives.notes) || 0) ? 1 : 0); }

  // 抽取并渲染三选一（课代表刷新时复用；升级/刷新都走这里）
  _rollLevelUp() {
    const P = this.P;
    const pl = (id) => (P.passives && P.passives[id]) || 0;
    // 候选池 = 通用强化 + 被动（占被动槽位，可叠层）+ 技能卡（未学→解锁；已学未满级→强化）
    const cands = [];
    for (const u of UPGRADES) {
      const cur = P.stacks[u.id] || 0;
      if (cur >= u.max) continue;
      cands.push({
        id: u.id, kind: 'stat', name: u.name, icon: u.icon, rarity: u.rarity, desc: u.desc,
        cur, max: u.max, prefix: '', tag: cur > 0 ? ('已强化 ' + cur + ' / ' + u.max) : '新强化',
      });
    }
    for (const p of PASSIVES) {
      const cur = (P.passives && P.passives[p.id]) || 0;
      if (cur >= p.max) continue;
      cands.push({
        id: 'pa:' + p.id, kind: 'passive', passiveId: p.id, name: p.name, icon: p.icon, rarity: p.rarity,
        desc: p.desc + (p.full ? '。' + p.full : ''), cur, max: p.max,
        prefix: cur > 0 ? '叠层' : '被动',
        tag: cur > 0 ? ('已叠 ' + cur + ' / ' + p.max) : '新被动',
      });
    }
    for (const sk of SKILLS) {
      const lv0 = P.skillLv[sk.id] || 0;
      const maxLv = this._skillMaxLv(sk, P);
      if (lv0 >= maxLv) continue;
      const rule = SKILL_RULES[sk.id];
      if (lv0 === 0) {
        cands.push({
          id: 'sk:' + sk.id, kind: 'skill', skillId: sk.id, name: sk.name, icon: sk.icon, rarity: sk.rarity || 2,
          desc: sk.desc + '（' + sk.auto + '）', cur: 0, max: maxLv, prefix: '解锁', tag: '新技能',
        });
      } else {
        cands.push({
          id: 'sk:' + sk.id, kind: 'skill', skillId: sk.id, name: sk.name, icon: sk.icon, rarity: sk.rarity || 2,
          desc: rule ? rule.upDesc(lv0 + 1) : sk.desc, cur: lv0, max: maxLv, prefix: '强化',
          tag: 'Lv.' + lv0 + ' → Lv.' + (lv0 + 1),
        });
      }
    }
    const weightOf = (u) => {
      let w = u.rarity === 3 ? 1.5 : u.rarity === 2 ? 2.6 : 4.4;
      // 课代表满层：高稀有度权重 +15%
      if (pl('rep') >= 5 && u.rarity >= 2) w *= 1.15;
      return w;
    };
    const picks = [];
    while (picks.length < 3 && cands.length) {
      let total = 0;
      for (const c of cands) total += weightOf(c);
      let r = Math.random() * total;
      let sel = cands[0];
      for (const c of cands) {
        r -= weightOf(c);
        if (r <= 0) { sel = c; break; }
      }
      picks.push(sel);
      cands.splice(cands.indexOf(sel), 1);
    }
    this._luChoices = picks;
    const wrap = this.ui.cards;
    wrap.innerHTML = '';
    picks.forEach((u, idx) => {
      const info = RARITY[u.rarity] || RARITY[1];
      const rc = info.color;
      const card = h('div', 'kui-panel lv-card');
      card.style.setProperty('--rc', rc);
      const head = h('div', 'lv-cardhead');
      const rare = h('span', 'lv-rare', 'color:' + rc + ';background:color-mix(in srgb,' + rc + ' 14%,transparent);', info.label);
      head.appendChild(rare);
      head.appendChild(h('span', 'lv-key', '', String(idx + 1)));
      const ico = h('div', 'lv-ico', 'color:' + rc + ';border-color:' + rc + ';background:color-mix(in srgb,' + rc + ' 10%,transparent);', u.icon);
      const nm = h('div', 'lv-cname', '', (u.prefix ? u.prefix + ' · ' : '') + u.name);
      const desc = h('div', 'lv-cdesc', '', u.desc);
      const stack = h('div', 'lv-cstack', '', u.tag || '新强化');
      card.appendChild(head); card.appendChild(ico); card.appendChild(nm); card.appendChild(desc); card.appendChild(stack);
      card.addEventListener('click', () => this._chooseCard(idx));
      wrap.appendChild(card);
    });
    // 课代表：刷新按钮（没学过或次数用完则禁用/隐藏）
    const ui = this.ui;
    if (ui.btnRefresh) {
      const left = P.refreshLeft || 0;
      ui.btnRefresh.style.display = (P.refreshMax || 0) > 0 ? '' : 'none';
      ui.btnRefresh.disabled = left <= 0;
      ui.btnRefresh.textContent = left > 0 ? ('刷新三选一（课代表 · 剩 ' + left + ' 次）') : '刷新次数已用完';
    }
  }

  _refreshLevelUp() {
    if (this.state !== STATE.LEVELUP) return;
    const P = this.P;
    if ((P.refreshLeft || 0) <= 0) return;
    P.refreshLeft--;
    this._rollLevelUp();
    sfx('pickup');
  }

  _chooseCard(idx) {
    if (this.state !== STATE.LEVELUP) return;
    const u = this._luChoices[idx];
    if (!u) return;
    const P = this.P;
    if (u.kind === 'skill') {
      const sid = u.skillId, sk = SKILLS_BY_ID[sid];
      const prev = P.skillLv[sid] || 0;
      const maxLv = this._skillMaxLv(sk, P);
      P.skillLv[sid] = Math.min(maxLv, prev + 1);
      if (prev === 0) { P.skillOrder.push(sid); P.skillNext[sid] = 0; }
      this._recomputeStats();
      this._buildSkillSlots();
      this._toast((prev === 0 ? '学会技能：' : '技能强化：') + sk.name + ' Lv.' + P.skillLv[sid], 1300);
    } else if (u.kind === 'passive') {
      const pid = u.passiveId, pdef = PASSIVES_BY_ID[pid];
      const prev = (P.passives && P.passives[pid]) || 0;
      if (pdef) P.passives[pid] = Math.min(pdef.max, prev + 1);
      const prevRev = P.revMax || 0, prevRef = P.refreshMax || 0;
      this._recomputeStats();
      P.revLeft = (P.revLeft || 0) + Math.max(0, (P.revMax || 0) - prevRev);
      P.refreshLeft = (P.refreshLeft || 0) + Math.max(0, (P.refreshMax || 0) - prevRef);
      this._buildPassiveBar();
      const nowLv = P.passives[pid] || 0;
      if (pdef && pdef.full && nowLv >= pdef.max) this._toast('被动机变：' + pdef.name + ' 满层！', 1700);
      else this._toast((prev === 0 ? '获得被动：' : '被动叠层：') + (pdef ? pdef.name : pid) + (nowLv ? ' ' + nowLv + '/' + (pdef ? pdef.max : '?') : ''), 1300);
    } else {
      P.stacks[u.id] = (P.stacks[u.id] || 0) + 1;
      const prevMag = P.magSize;
      this._recomputeStats();
      if (u.id === 'hp') P.hp = Math.min(P.maxHp, P.hp + 30);
      if (u.id === 'mag' && !P.reloading) P.ammo = Math.min(P.magSize, P.ammo + (P.magSize - prevMag));
    }
    this._luChoices = [];
    this._updateHpHud();
    this._updateXpHud();
    if (this._openingLeft > 0) {
      this._openingLeft--;
      if (this._openingLeft > 0) { this._openLevelUp(); return; }
      this._writeSave('auto', true);
      this._toast('开局构筑完成 · 进入失落地带', 1800);
    }
    if (P.xp >= P.xpNeed) {
      P.xp -= P.xpNeed;
      P.level++;
      P.xpNeed = xpNeedFor(P.level);
      this._updateXpHud();
      this._openLevelUp();
      return;
    }
    this._showLayer('');
    this.state = STATE.PLAYING;
    this._lastFrame = performance.now();
    this._blurAll();
    this._coopCardState(false, false);
    if (!this.isCoarse) this._lockPointer();
  }

  _addXp(v) {
    if (this.state !== STATE.PLAYING) return;
    const P = this.P;
    P.xp += v * P.xpMult;
    if (P.xp >= P.xpNeed) {
      P.xp -= P.xpNeed;
      P.level++;
      P.xpNeed = xpNeedFor(P.level);
      this._updateXpHud();
      this._openLevelUp();
    } else {
      this._updateXpHud();
    }
  }

  // ---------------------------------------------------------------------------
  // HUD
  // ---------------------------------------------------------------------------
  _updateHpHud() {
    const P = this.P, ui = this.ui;
    ui.hpNum.textContent = Math.ceil(Math.max(0, P.hp)) + ' / ' + P.maxHp;
    ui.hpFill.style.width = Math.max(0, Math.min(100, (P.hp / P.maxHp) * 100)) + '%';
  }

  _updateXpHud() {
    const P = this.P, ui = this.ui;
    ui.lvNum.textContent = 'Lv.' + P.level;
    ui.xpNote.textContent = Math.floor(P.xp) + ' / ' + P.xpNeed + ' 经验';
    ui.xpFill.style.width = Math.max(0, Math.min(100, (P.xp / P.xpNeed) * 100)) + '%';
  }

  _updateBossBar() {
    const b = this.G.boss;
    if (!b) return;
    const k = Math.max(0, Math.min(1, b.hp / b.maxHp));
    this.ui.bossFill.style.width = (k * 100).toFixed(1) + '%';
  }

  _updateHud(dt) {
    const G = this.G, P = this.P, ui = this.ui, c = this.hudCache;
    const tt = fmtTime(G.time);
    if (tt !== c.time) { c.time = tt; ui.timeLabel.textContent = tt; }
    const kills = String(G.kills);
    if (kills !== c.kills) { c.kills = kills; ui.killsLabel.textContent = kills; }
    const dmg = String(Math.round(G.dmgDealt));
    if (dmg !== c.dmg) { c.dmg = dmg; ui.dmgLabel.textContent = dmg; }
    for (const sid of Object.keys(ui.skillSlots)) {
      if (sid === 'orbit' || sid === 'drone') continue;   // 环绕飞剑 / 浮游灯常驻，没有冷却读数
      const slot = ui.skillSlots[sid];
      if (!slot) continue;
      const left = (P.skillNext[sid] || 0) - G.time;
      if (left > 0.05) {
        const txt = (left < 10 ? left.toFixed(1) : String(Math.ceil(left))) + 's';
        if (slot.txt !== txt) {
          slot.txt = txt;
          if (!slot.cool) {
            slot.cool = true;
            slot.btn.classList.remove('kui-btn--primary');
            slot.btn.classList.add('kui-btn--grey', 'is-cool');
          }
          slot.note.textContent = txt;
        }
      } else if (slot.cool || slot.txt !== '就绪') {
        slot.cool = false; slot.txt = '就绪';
        slot.btn.classList.remove('is-cool', 'kui-btn--grey');
        slot.btn.classList.add('kui-btn--primary');
        slot.note.textContent = '就绪';
      }
    }
    // 弹药 / 换弹提示
    if (P.reloading) {
      if (c.reload !== true) {
        c.reload = true;
        c.ammo = 'reload';
        ui.ammo.classList.add('is-reload');
        ui.ammo.classList.remove('is-low');
        ui.ammoNum.textContent = '换弹';
        ui.ammoMax.textContent = '…';
      }
    } else {
      if (c.reload !== false) {
        c.reload = false;
        ui.ammo.classList.remove('is-reload');
      }
      const am = P.ammo + '/' + P.magSize;
      if (am !== c.ammo) {
        c.ammo = am;
        ui.ammoNum.textContent = String(P.ammo);
        ui.ammoMax.textContent = '/ ' + P.magSize;
      }
      const lowAm = P.ammo <= Math.max(1, Math.floor(P.magSize * 0.25));
      if (c.lowammo !== lowAm) {
        c.lowammo = lowAm;
        ui.ammo.classList.toggle('is-low', lowAm);
      }
    }
    // 受击红晕衰减
    if (G.dmgFlash > 0) {
      G.dmgFlash = Math.max(0, G.dmgFlash - dt * 3.4);
      ui.dmgv.style.opacity = G.dmgFlash.toFixed(2);
    }
    const low = P.hp / P.maxHp < 0.3;
    if (low !== c.low) {
      c.low = low;
      ui.lowhp.classList.toggle('on', low);
      if (!low) ui.lowhp.classList.remove('is-crit');
      this._beatT = 0;
    }
    // 低血心跳：约 0.92s 一拍（两声），血量 <15% 加速到 0.56s 一拍
    if (low) {
      const hpK = P.hp / P.maxHp;
      const beatGap = hpK < 0.15 ? 0.56 : 0.92;
      ui.lowhp.classList.toggle('is-crit', hpK < 0.15);
      if (this._beatT > 0) this._beatT -= dt;
      if (this._beatT <= 0) {
        this._beatT = beatGap;
        sfx('beat', { hpK });
      }
    }
    if (c.hp !== Math.ceil(P.hp) || c.maxHp !== P.maxHp) {
      const wasLow = c.hp / Math.max(1, c.maxHp) < 0.3;
      c.hp = Math.ceil(P.hp); c.maxHp = P.maxHp;
      this._updateHpHud();
      if (wasLow !== low) {
        ui.hpBarWrap.classList.toggle('kui-bar--danger', low);
        ui.hpBarWrap.classList.toggle('kui-bar--ok', !low);
      }
    }
    if (!this.isCoarse) {
      const show = this.state === STATE.PLAYING && document.pointerLockElement !== this.canvas;
      const disp = show ? 'block' : 'none';
      if (ui.lockhint.style.display !== disp) ui.lockhint.style.display = disp;
    }
    // 金色回血词条提示（脱战回血已移除）
    if (ui.regenTag) {
      const on = P.regen > 0 && P.hp < P.maxHp - 0.5;
      if (on !== !!this._regenShown) {
        this._regenShown = on;
        ui.regenTag.classList.toggle('on', on);
      }
      if (on) {
        const rate = P.regen || 0;
        const txt = '回复 +' + (Number.isInteger(rate) ? rate : rate.toFixed(1)) + '/s';
        if (ui.regenTag.textContent !== txt) ui.regenTag.textContent = txt;
      }
    }
    // 过载爆发闪光衰减
    if (this._overFlash > 0) {
      this._overFlash = Math.max(0, this._overFlash - dt * 2.6);
      if (ui.overfx) ui.overfx.style.opacity = this._overFlash.toFixed(2);
    }
    // 连杀显示（2 连杀起；2.6s 无击杀自然消失）
    const comboOn = (G.combo || 0) >= 2 && G.time <= (G.comboT || -9);
    if (comboOn !== !!this._comboShown) {
      this._comboShown = comboOn;
      ui.combo.classList.toggle('on', comboOn);
    }
    if (comboOn) {
      if (c.combo !== G.combo) {
        c.combo = G.combo;
        ui.comboNum.textContent = String(G.combo);
        ui.combo.classList.remove('pop');
        void ui.combo.offsetWidth;
        ui.combo.classList.add('pop');
      }
    } else if (c.combo !== -1) c.combo = -1;
    // 雾能过载槽（HUD 条 + 触屏「超载」键）
    const ov = Math.max(0, Math.min(OVERDRIVE.max, Math.round(G.over || 0)));
    if (c.over !== ov) {
      c.over = ov;
      const ready = ov >= OVERDRIVE.max;
      ui.overFill.style.width = (ov / OVERDRIVE.max * 100).toFixed(0) + '%';
      ui.overWrap.classList.toggle('is-ready', ready);
      if (ui.btnNova) {
        ui.btnNova.classList.toggle('is-ready', ready);
        const txt = ready ? '爆发' : (ov >= 5 ? ov + '%' : '超载');
        if (ui.btnNova.textContent !== txt) ui.btnNova.textContent = txt;
      }
      const keyTxt = ready ? 'Q 爆发' : 'Q';
      if (ui.overKey.textContent !== keyTxt) ui.overKey.textContent = keyTxt;
    }
    // 触屏「冲刺」键冷却读数
    if (ui.btnDash) {
      const left = (P.dashCd || 0) - G.time;
      const cool = left > 0.05;
      if (cool !== !!this._dashCool) {
        this._dashCool = cool;
        ui.btnDash.classList.toggle('is-cool', cool);
      }
      const txt = cool ? (left < 1 ? left.toFixed(1) + 's' : Math.ceil(left) + 's') : '冲刺';
      if (ui.btnDash.textContent !== txt) ui.btnDash.textContent = txt;
    }
    this._updateRearWarn();
  }

  // 后方来袭方向指示：屏幕边缘一圈箭头，指向身后/侧后的怪（倒着走也能知道怪从哪边贴上来）
  _updateRearWarn() {
    const ui = this.ui, P = this.P, G = this.G, w = this.world;
    if (!ui.rear) return;
    if (G.time < (this._rearNext || 0)) return;
    this._rearNext = G.time + 0.07;
    const fwdX = -Math.sin(P.yaw), fwdZ = -Math.cos(P.yaw);
    const rgtX = Math.cos(P.yaw), rgtZ = -Math.sin(P.yaw);
    const cands = [];
    if (w && this.state === STATE.PLAYING) {
      for (const e of this.enemies) {
        if (e.dead || e.spawnT > 0.2) continue;
        const dx = e.x - P.pos.x, dz = e.z - P.pos.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.9 || d > 27) continue;
        const fdot = dx * fwdX + dz * fwdZ;
        const rel = Math.atan2(dx * rgtX + dz * rgtZ, fdot);   // 0=正前，±π=正后
        if (Math.abs(rel) < 1.85) continue;                     // 约 106° 以内不提示
        cands.push({ rel, d, boss: !!e.def.boss });
      }
    }
    cands.sort((a, b) => ((b.boss ? 1 : 0) - (a.boss ? 1 : 0)) || (a.d - b.d));
    while (this._rearPool.length < 4) {
      const el = h('div', 'lv-rear-i');
      el.appendChild(h('i'));
      ui.rear.appendChild(el);
      this._rearPool.push(el);
    }
    const R = Math.min(window.innerWidth, window.innerHeight) * 0.35;
    for (let i = 0; i < this._rearPool.length; i++) {
      const el = this._rearPool[i];
      const c = cands[i];
      if (!c) { if (el.classList.contains('on')) el.classList.remove('on', 'is-boss', 'is-soft'); continue; }
      const x = Math.sin(c.rel) * R, y = -Math.cos(c.rel) * R;
      el.style.transform = 'translate(' + x.toFixed(0) + 'px,' + y.toFixed(0) + 'px) rotate(' + c.rel.toFixed(3) + 'rad)';
      if (!el.classList.contains('on')) el.classList.add('on');
      el.classList.toggle('is-boss', c.boss);
      el.classList.toggle('is-soft', c.d > 17);
    }
  }

  _updateAmbient(dt) {
    const G = this.G, P = this.P, w = this.world;
    if (!w || !w.vfx) return;
    const Z = w.zone;
    G.ambientAcc += dt;
    const step = 0.07;
    while (G.ambientAcc >= step) {
      G.ambientAcc -= step;
      const a = Math.random() * Math.PI * 2;
      const d = rand(5, 20);
      const x = clamp(P.pos.x + Math.cos(a) * d, Z.x - Z.r, Z.x + Z.r);
      const z = clamp(P.pos.z + Math.sin(a) * d, Z.z - Z.r, Z.z + Z.r);
      const tint = Math.random() < 0.3 ? [0.45, 0.3, 0.62] : [0.25, 0.55, 0.66];
      w.vfx.glow.emit({
        x, y: rand(0.2, 4.5), z,
        vx: rand(-0.35, 0.35), vy: rand(0.05, 0.35), vz: rand(-0.35, 0.35),
        life: rand(3.5, 6.5), size0: rand(0.14, 0.32), size1: rand(0.05, 0.12),
        color: tint, alpha: 0.5, drag: 0.1,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 结算 / 重开 / 清理
  // ---------------------------------------------------------------------------
  _openEnd(win) {
    const G = this.G, P = this.P, ui = this.ui;
    if (this.coopMode === 'host' && this.coop && this.coop.isHost) {
      this.coop.broadcastCtl({ k: 'end', win: !!win });
    }
    if (G.endShown && this.state === STATE.OVER) return;
    G.endShown = true;
    this.state = STATE.OVER;
    P.shield = 0; P.shieldT = 0;
    if (this._shieldMesh) this._shieldMesh.visible = false;
    if (ui.shieldTag) { ui.shieldTag._on = false; ui.shieldTag.style.display = 'none'; }
    this.mouseFire = false; this.touchFire = false;
    this.keys.clear();
    if (document.pointerLockElement) document.exitPointerLock();
    this._hudShow(false);
    if (this.world && this.world.weapon) this.world.weapon.group.visible = false;
    this._saveBest(win);
    const Z = this.world ? this.world.zone : DEFAULT_ZONE;
    const endless = !!G.endless;
    ui.endTitle.textContent = endless ? '无尽止步' : (win ? '净化成功' : '倒在雾里');
    ui.endTag.className = 'kui-tag ' + ((win || endless) ? 'kui-tag--ok' : 'kui-tag--danger');
    ui.endTag.textContent = endless ? ('无尽 ' + Math.max(0, G.endlessWave || 0) + ' 波') : (win ? '通关' : '阵亡');
    ui.endSub.textContent = Z.sub + ' · ' + Z.name + (endless
      ? ' 的无尽征程停在第 ' + (Math.max(0, G.waveIdx) + 1) + ' 波。'
      : (win ? ' 已净化，雾正在退去。' : ' 的雾又浓了一分。'));
    const totalUp = Object.values(P.stacks).reduce((a, b) => a + b, 0) + Object.values(P.passives || {}).reduce((a, b) => a + b, 0);
    const rows = [
      ['存活时间', fmtTime(G.time)],
      ['击杀数', String(G.kills)],
      ['最终等级', 'Lv.' + P.level],
      [endless ? '无尽波数' : '到达波次', endless ? ('第 ' + Math.max(0, G.endlessWave || 0) + ' 波') : ((Math.max(0, G.waveIdx) + 1) + ' / ' + WAVES.length)],
      ['造成伤害', String(Math.round(G.dmgDealt))],
      ['强化数量', String(totalUp)],
    ];
    ui.endGrid.innerHTML = '';
    for (const [k, v] of rows) {
      const cell = h('div', 'lv-stat');
      cell.appendChild(h('div', 'k', '', k));
      cell.appendChild(h('div', 'v', '', v));
      ui.endGrid.appendChild(cell);
    }
    this._showLayer('end');
    sfx(win ? 'win' : 'lose');
  }

  // 十波通关后：询问是否进入无尽模式（先按通关记一次战绩；离开则走正常结算画面）
  _openEndlessAsk() {
    const G = this.G, P = this.P, ui = this.ui;
    if (G.endShown || !this.world) return;
    G.endShown = true;
    this.state = STATE.PAUSED;
    this.mouseFire = false; this.touchFire = false;
    this.keys.clear();
    if (document.pointerLockElement) document.exitPointerLock();
    this._hudShow(false);
    if (this.world.weapon) this.world.weapon.group.visible = false;
    this._saveBest(true);
    const Z = this.world.zone;
    ui.askSub.textContent = Z.sub + ' · ' + Z.name + ' 十波已全部清空，广播怪倒下了。雾还没退干净——继续往下走就是无尽模式。';
    ui.askNote.textContent = '无尽模式：波次不封顶，每 5 波一个广播怪（数量与血量随波数抬升），阵亡即结算；成绩会保存到云端。当前 Lv.' + P.level + '，进入后回满生命。';
    this._showLayer('endlessAsk');
    sfx('win');
  }

  _enterEndless() {
    const G = this.G, P = this.P;
    if (!this.world) return;
    G.endless = true;
    G.endShown = false;
    G.endTimer = 0;
    P.hp = P.maxHp;
    P.godT = G.time + 2;
    P.lastHurtT = -99;
    this._updateHpHud();
    this._blurAll();
    this._showLayer('');
    this._hudShow(true);
    if (this.world.weapon) this.world.weapon.group.visible = true;
    this.state = STATE.PLAYING;
    this._lastFrame = performance.now();
    if (!this.isCoarse) this._lockPointer();
    this._toast('无尽模式开启', 1600);
    sfx('boss');
    this._startWave(WAVES.length);
  }

  // ---------------------------------------------------------------------------
  // 一次性 mesh 特效池（技能大招用：有实体的剑 / 光柱 / 蘑菇云，比纯粒子更有冲击力）
  //   _fx({ kind, x,y,z, vx,vy,vz, rx,ry,rz, scale, life, spin, fadeAt, onEnd })
  //   kind: sword | pillar | cloud | shard | ring | ghost
  // ---------------------------------------------------------------------------
  _fxAssets() {
    if (this._fxA) return this._fxA;
    const add = (c, o = {}) => new THREE.MeshBasicMaterial(Object.assign({
      color: c, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false,
    }, o));
    const std = (c, r, m, e, ei) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m, emissive: e || 0x000000, emissiveIntensity: ei || 1 });
    const mapDisc = makeFxGradTex('disc');
    const mapPillar = makeFxGradTex('pillar');
    const mapCloud = makeFxGradTex('cloud');
    this._fxA = {
      sword: new THREE.ConeGeometry(0.1, 1.6, 5, 1),
      swordM: add(0xd8fbff),
      swordSolid: std(0xc8f6ff, 0.3, 0.6, 0x5ad8ff, 0.8),
      pillar: new THREE.CylinderGeometry(1, 1, 1, 14, 1, true),
      pillarM: add(0xbfe8ff, { opacity: 0.34, map: mapPillar, side: THREE.DoubleSide }),
      pillarWarm: add(0xfff1a6, { opacity: 0.42, map: mapPillar, side: THREE.DoubleSide }),
      cloud: new THREE.SphereGeometry(1, 12, 9),
      cloudM: add(0xfff1a6, { opacity: 0.32, map: mapCloud }),
      cloudOrange: add(0xff9a4d, { opacity: 0.36, map: mapCloud }),
      shard: new THREE.OctahedronGeometry(0.22, 0),
      shardM: add(0x9df3ff),
      shardIce: add(0xd8fbff),
      ring: new THREE.TorusGeometry(1, 0.06, 6, 28),
      ringM: add(0xbfe8ff, { opacity: 0.6 }),
      ghost: new THREE.CapsuleGeometry(0.26, 0.9, 4, 10),
      ghostM: add(0x9df3ff, { opacity: 0.34, map: mapCloud }),
      disc: new THREE.CircleGeometry(1, 28),
      discM: add(0xffffff, { opacity: 0.3, map: mapDisc, side: THREE.DoubleSide }),
      discWarm: add(0xffc46b, { opacity: 0.24, map: mapDisc, side: THREE.DoubleSide }),
      rock: new THREE.DodecahedronGeometry(0.5, 0),
      rockM: new THREE.MeshStandardMaterial({ color: 0x4a3a30, roughness: 0.92, metalness: 0.05, emissive: 0xff5a1a, emissiveIntensity: 0.9, flatShading: true }),
      scorch: new THREE.CircleGeometry(1, 24),
      scorchM: new THREE.MeshBasicMaterial({ color: 0x120b06, map: mapDisc, transparent: true, opacity: 0.85, depthWrite: false }),
    };
    return this._fxA;
  }

  _fx(o) {
    const w = this.world;
    if (!w) return null;
    const A = this._fxAssets();
    const geoMap = { sword: 'sword', pillar: 'pillar', cloud: 'cloud', shard: 'shard', ring: 'ring', ghost: 'ghost', disc: 'disc', rock: 'rock', scorch: 'scorch' };
    const g = A[geoMap[o.kind] || 'shard'];
    const mat = o.mat && A[o.mat] ? A[o.mat] : A.shardM;
    const mesh = new THREE.Mesh(g, mat.clone());
    mesh.frustumCulled = false;
    mesh.position.set(o.x, o.y || 0, o.z || 0);
    if (o.rx != null) mesh.rotation.set(o.rx, o.ry || 0, o.rz || 0);
    const sc = o.scale || 1;
    mesh.scale.set(o.sx || sc, o.sy || sc, o.sz || sc);
    w.scene.add(mesh);
    const f = {
      mesh, kind: o.kind,
      x: o.x, y: o.y || 0, z: o.z || 0,
      vx: o.vx || 0, vy: o.vy || 0, vz: o.vz || 0,
      rx: o.rx || 0, ry: o.ry || 0, rz: o.rz || 0,
      spinX: o.spinX || 0, spinY: o.spinY || 0, spinZ: o.spinZ || 0,
      sx: o.sx || sc, sy: o.sy || sc, sz: o.sz || sc,
      grow: o.grow || 0,                       // 每秒放大倍率（相对）
      life: o.life || 0.5, t: o.life || 0.5,
      fadeAt: o.fadeAt != null ? o.fadeAt : 0.6,   // 生命剩余比例低于此开始淡出
      gravity: o.gravity || 0,
      onEnd: o.onEnd || null,
      ground: o.ground,                         // 落到该 y 停住（剑插地）
      tick: o.tick || null,                     // 每帧回调 (f, dt)：用于沿速度方向持续喷尾迹
    };
    this._fxList.push(f);
    return f;
  }

  _updateFx(dt) {
    const list = this._fxList;
    if (!list) return;
    for (let i = list.length - 1; i >= 0; i--) {
      const f = list[i];
      f.t -= dt;
      if (f.gravity) f.vy -= f.gravity * dt;
      f.x += f.vx * dt; f.y += f.vy * dt; f.z += f.vz * dt;
      if (f.ground != null && f.y <= f.ground) { f.y = f.ground; f.vy = 0; f.vx = 0; f.vz = 0; }
      if (f.grow) { const k = 1 + f.grow * dt; f.sx *= k; f.sy *= k; f.sz *= k; }
      f.rx += f.spinX * dt; f.ry += f.spinY * dt; f.rz += f.spinZ * dt;
      f.mesh.position.set(f.x, f.y, f.z);
      f.mesh.rotation.set(f.rx, f.ry, f.rz);
      f.mesh.scale.set(Math.max(0.001, f.sx), Math.max(0.001, f.sy), Math.max(0.001, f.sz));
      if (f.tick) { try { f.tick(f, dt); } catch (e) { console.warn('[lost] fx tick', e); } }
      const k = Math.max(0, f.t / f.life);
      f.mesh.material.opacity = (k < f.fadeAt ? k / f.fadeAt : 1) * (f.baseOpacity || 1);
      if (f.t <= 0) {
        if (f.onEnd) { try { f.onEnd(f); } catch (e) { console.warn('[lost] fx onEnd', e); } }
        if (f.mesh.parent) f.mesh.parent.remove(f.mesh);
        f.mesh.material.dispose();
        list.splice(i, 1);
      }
    }
  }

  _clearFx() {
    if (!this._fxList) return;
    for (const f of this._fxList) {
      if (f.mesh.parent) f.mesh.parent.remove(f.mesh);
      f.mesh.material.dispose();
    }
    this._fxList.length = 0;
  }

  _clearEntities() {
    this._clearBossArena();
    while (this.enemies.length) {
      const e = this.enemies.pop();
      e.root.visible = false;
      if (e.root.parent) e.root.parent.remove(e.root);
      if (e._shieldMesh) { if (e._shieldMesh.parent) e._shieldMesh.parent.remove(e._shieldMesh); e._shieldMesh = null; }
      if (this.pools[e.type]) this.pools[e.type].push(e.mon);
    }
    while (this.dying.length) {
      const d = this.dying.pop();
      d.mon.root.visible = false;
      if (d.mon.root.parent) d.mon.root.parent.remove(d.mon.root);
      if (this.pools[d.type]) this.pools[d.type].push(d.mon);
    }
    while (this.orbs.length) {
      const o = this.orbs.pop();
      o.mesh.visible = false;
      if (o.mesh.parent) o.mesh.parent.remove(o.mesh);
      this.orbPool.push(o.mesh);
    }
    while (this.projectiles.length) {
      const p = this.projectiles.pop();
      p.mesh.visible = false;
      if (p.mesh.parent) p.mesh.parent.remove(p.mesh);
      this.projPool.push(p.mesh);
    }
    while (this.bolts.length) {
      const b = this.bolts.pop();
      b.mesh.visible = false;
      if (b.mesh.parent) b.mesh.parent.remove(b.mesh);
      this.boltPool.push(b.mesh);
    }
    // 新技能 / 机制残留清理
    this._delayed.length = 0;
    this._clearFx();
    this._lockTarget = null;
    for (const b of this._booms) { if (b.mesh.parent) b.mesh.parent.remove(b.mesh); }
    this._booms.length = 0;
    for (const b of this._bhs) { if (b.grp.parent) b.grp.parent.remove(b.grp); }
    this._bhs.length = 0;
    for (const t of this._turrets) { if (t.grp && t.grp.parent) t.grp.parent.remove(t.grp); }
    this._turrets.length = 0;
    for (const m of this._mines) { if (m.mesh && m.mesh.parent) m.mesh.parent.remove(m.mesh); }
    this._mines.length = 0;
    for (const m of this._mirrors) { if (m.grp && m.grp.parent) m.grp.parent.remove(m.grp); }
    this._mirrors.length = 0;
    for (const st of this._storms) { if (st.grp && st.grp.parent) st.grp.parent.remove(st.grp); }
    this._storms.length = 0;
    if (this._droneGroup) this._droneGroup.visible = false;
    if (this.world && this.world.holo) this.world.holo.visible = false;
    this._regenOn = false;
    this._regenShown = false;
    this._rearNext = 0;
    if (this._rearPool) for (const el of this._rearPool) el.classList.remove('on', 'is-boss', 'is-soft');
    if (this.ui.regenTag) this.ui.regenTag.classList.remove('on');
    this.G.boss = null;
    this.ui.bossWrap.style.display = 'none';
    this.ui.bossWrap.classList.remove('is-enraged');
    this.ui.nums.innerHTML = '';
  }

  _resetRun(silent) {
    const G = this.G, P = this.P, ui = this.ui, c = this.hudCache;
    this._openingLeft = 0;
    this._inReson = false; P.shotCounter = 0;
    this._clearEntities();
    G.groundY = 0;
    if (this.world && this.world.vfx) { this.world.vfx.flush(); this.world.vfx.setFloorY(0); }
    P.stacks = {};
    P.passives = {};
    P.skillLv = {};
    P.skillOrder = [];
    P.revLeft = 0; P.fitRevUsed = false; P.refreshLeft = 0; P.refreshMax = 0; P.revMax = 0;
    P.counterT = 0; P.counterCd = 0; P.counterK = 0; P.rushInvulnT = 0; P.rushInvulnCd = 0;
    P.godT = 0; P.echoCd = 0; P.echoGuardT = 0; P.wallT = 0; P.wallCd = 0; P.wallNext = 0;
    P.castBuffT = 0; P.castBuffFrom = ''; P.nightReadT = 0; P.shockNext = 0;
    P.stealthT = 0; P.stillT = 0; P.inFogEdge = false; P.pickupBuffT = 0; P.lampHealAcc = 0;
    P.level = 1;
    P.xp = 0;
    P.xpNeed = xpNeedFor(1);
    this._recomputeStats();
    P.hp = P.maxHp;
    const Z = this.world ? this.world.zone : DEFAULT_ZONE;
    P.pos.x = Z.spawnX; P.pos.y = 1.3; P.pos.z = Z.spawnZ;
    P.pos.vx = 0; P.pos.vy = 0; P.pos.vz = 0;
    P.grounded = false;
    P.yaw = 0; P.pitch = 0;
    P.nextShot = 0; P.nextNova = 0; P.hurtIframe = 0; P.bob = 0;
    P.lastHurtT = -99;
    for (const k of Object.keys(P.skillNext)) P.skillNext[k] = 0;
    for (const k of Object.keys(P.skillCd)) P.skillCd[k] = 0;
    this._orbitPhase = 0;
    if (this._orbitGroup) this._orbitGroup.visible = false;
    this.mouseAim = false; this.touchAim = false; this.aimK = 0;
    if (ui.scope) ui.scope.style.opacity = '0';
    if (ui.cross) ui.cross.classList.remove('is-aim');
    P.shield = 0; P.shieldT = 0; P.shieldMax = 0;
    if (this._shieldMesh) this._shieldMesh.visible = false;
    if (ui.shieldTag) { ui.shieldTag._on = false; ui.shieldTag.style.display = 'none'; }
    P.weapon = 'chalk'; P.ammoSave = {};
    this._applyWeaponStats();
    P.ammo = P.magSize;
    P.reloading = false;
    P.reloadEnd = 0;
    for (let i = this.grenades.length - 1; i >= 0; i--) this._releaseGrenade(i);
    this._mountWeaponModel();
    if (ui.ammo) {
      ui.ammo.classList.remove('is-low', 'is-reload');
      ui.ammoNum.textContent = String(P.magSize);
      ui.ammoMax.textContent = '/ ' + P.magSize;
    }
    G.time = 0; G.kills = 0; G.dmgDealt = 0; G.dmgFlash = 0; G.shake = 0; G.recoil = 0;
    G.combo = 0; G.comboT = -9; G.comboBest = 0; G.over = 0;
    P.overT = 0; P.dashT = 0; P.dashCd = 0; P.dashVX = 0; P.dashVZ = 0;
    this._hitstopT = 0; this._slowT = 0; this._hsNext = 0;
    this._beatT = 0;
    this._overFlash = 0; this._comboShown = false; this._dashCool = false; this._hitKillT = -9; this._overHintT = 0;
    c.over = -1; c.combo = -1;
    if (ui.overfx) ui.overfx.style.opacity = '0';
    ui.overFill.style.width = '0%';
    ui.overWrap.classList.remove('is-ready');
    if (ui.btnNova) { ui.btnNova.classList.remove('is-ready'); ui.btnNova.textContent = '超载'; }
    if (ui.overKey) ui.overKey.textContent = 'Q';
    if (ui.btnDash) { ui.btnDash.classList.remove('is-cool'); ui.btnDash.textContent = '冲刺'; }
    ui.combo.classList.remove('on', 'pop');
    if (ui.waveBanner) ui.waveBanner.classList.remove('on');
    const ms = this._mode().dynStart;
    G.waveK = 1; G.dynHpK = ms; G.dynDmgK = 1 + (ms - 1) * 0.40; G.runStart = 0;
    G.wvHurt = 0; G.wvHits = 0;
    G.waveIdx = -1; G.waveTime = 0; G.waveSpawned = 0; G.waveAcc = 0;
    G.endless = false; G.endlessWave = 0;
    G.endShown = false; G.endTimer = 0; G.lastWallToast = -9; G.lastPickupSfx = -9;
    G.ambientAcc = 0; G.lookDx = 0; G.lookDy = 0;
    c.time = ''; c.kills = ''; c.skill = ''; c.low = null; c.hp = -1; c.maxHp = -1; c.dmg = '';
    c.ammo = ''; c.reload = null; c.lowammo = null;
    this._updateHpHud();
    this._updateXpHud();
    ui.hpBarWrap.classList.remove('kui-bar--danger');
    ui.hpBarWrap.classList.add('kui-bar--ok');
    ui.lowhp.classList.remove('on');
    ui.hpFill.style.width = '100%';
    ui.xpFill.style.width = '0%';
    this._buildSkillSlots();          // 新一局技能清空 → 技能栏重建为空
    this._buildPassiveBar();
    this._nextSkillScan = 0;
    ui.bossFill.style.width = '100%';
    ui.timeLabel.textContent = '00:00';
    ui.killsLabel.textContent = '0';
    ui.dmgLabel.textContent = '0';
    ui.dmgv.style.opacity = '0';
    // 相机立即归位（ready 状态也停在出生点视角）
    if (this.world) {
      const cam = this.world.camera;
      cam.position.set(P.pos.x, P.pos.y + PLAYER_DEF.eye, P.pos.z);
      cam.rotation.set(0, 0, 0);
      cam.updateMatrixWorld();
    }
    // Boss 直入模式 / 课桌大厅：跳过全部普通波次，开局直面巨大广播器
    const directBoss = !!(this._mode().bossDuel || (this.world && this.world.zone.bossArena));
    if (directBoss && !silent) this._toast('直面巨大广播器 · 无需清波', 2200);
    this._startWave(directBoss ? WAVES.length - 1 : 0, !!silent);
  }

  // ---------------------------------------------------------------------------
  // 每帧（由 Game._loop 在落失校园激活时调用）
  // ---------------------------------------------------------------------------
  frame(dt) {
    if (!this.active) return;
    if (this.coopMode === 'host') this._coopFlushFx();
    // 落失校园接管主循环后 Game 不再上报 state；这里低频续报，保证联机大厅能扫到本人与真实昵称
    this._coopStateT = (this._coopStateT || 0) - dt;
    if (this._coopStateT <= 0) {
      this._coopStateT = 1;
      const net = this.game && this.game.network;
      if (net && this.game.localState) net.sendState(this.game.localState.toJSON());
    }
    const st = this.state;
    if (st === STATE.OFF || st === STATE.LOADING) return;
    const w = this.world;
    if (!w || !this.worldReady) return;

    // 顿帧 / 过载慢放：按真实 dt 倒计时，然后只缩放本帧的模拟步长（自适应分辨率计时用 performance.now 不受影响）
    if (this._hitstopT > 0) { this._hitstopT = Math.max(0, this._hitstopT - dt); dt *= 0.06; }
    else if (this._slowT > 0) { this._slowT = Math.max(0, this._slowT - dt); dt *= 0.35; }

    if (st === STATE.MENU || st === STATE.READY) {
      this._updateMenuCam(dt);
      w.timeSky.update(w.zone.time, w.camera);
      this._updateSun(w.camera.position.x, w.camera.position.z);
      if (w.fogWall) w.fogWall.update(dt);
      if (w.obstacles) w.obstacles.update(this.G.time);
      if (w.vfx) w.vfx.update(dt, this._vfxScale());
    } else if (st === STATE.PLAYING && this.coopMode === 'guest') {
      this._updatePlayer(dt);
      if (this.state === STATE.PLAYING) this._coopSendInput(dt);
      for (const e of this.enemies) animateMonster(e.mon, this.G.time, dt, true, 0);
      if (this.state === STATE.PLAYING) this._updateWeapon(dt);
      if (this.state === STATE.PLAYING) this._updateOrbit(dt);
      if (this.state === STATE.PLAYING) this._updateSkills(dt);
      if (this.state === STATE.PLAYING) this._updatePassiveTimers(dt);
      if (this.state === STATE.PLAYING) this._updateOrbs(dt, true);
      this._updateDying(dt);
      this._updateFx(dt);
      if (this.state === STATE.PLAYING) { this._updateAmbient(dt); this._updateHud(dt); }
      if (this._coopGuests.size) tickPlayerModels(dt);
      if (w.obstacles) w.obstacles.update(this.G.time);
      if (w.fogWall) w.fogWall.update(dt);
      w.timeSky.update(w.zone.time, w.camera);
      this._updateSun(w.camera.position.x, w.camera.position.z);
      if (w.vfx) w.vfx.update(dt, this._vfxScale());
    } else if (st === STATE.PLAYING) {
      this._updatePlayer(dt);
      if (this.state === STATE.PLAYING) this._coopHostTick(dt);
      if (this.state === STATE.PLAYING) this._updateWaves(dt);
      if (this.state === STATE.PLAYING) this._updateOrbit(dt);
      if (this.state === STATE.PLAYING) this._updateSkills(dt);
      if (this.state === STATE.PLAYING) this._updatePassiveTimers(dt);
      if (this.state === STATE.PLAYING) this._updateDrones(dt);
      if (this.state === STATE.PLAYING) this._updateWeapon(dt);
      if (this.state === STATE.PLAYING) this._updateShooting();
      if (this.state === STATE.PLAYING) this._updateBolts(dt);
      if (this.state === STATE.PLAYING) this._updateBooms(dt);
      if (this.state === STATE.PLAYING) this._updateBlackholes(dt);
      if (this.state === STATE.PLAYING) this._updateTurrets(dt);
      if (this.state === STATE.PLAYING) this._updateMines(dt);
      if (this.state === STATE.PLAYING) this._updateMirrors(dt);
      if (this.state === STATE.PLAYING) this._updateStorms(dt);
      if (this.state === STATE.PLAYING) this._updateDelayed(dt);
      if (this.state === STATE.PLAYING) this._updateEnemies(dt);
      if (this.state === STATE.PLAYING) this._updateProjectiles(dt);
      if (this.state === STATE.PLAYING) this._updateGrenades(dt);
      if (this.state === STATE.PLAYING) this._updateOrbs(dt);
      this._updateDying(dt);
      this._updateFx(dt);
      if (this.state === STATE.PLAYING) { this._updateAmbient(dt); this._updateHud(dt); }
      if (this._coopGuests.size) tickPlayerModels(dt);
      if (w.obstacles) w.obstacles.update(this.G.time);
      if (w.fogWall) w.fogWall.update(dt);
      w.timeSky.update(w.zone.time, w.camera);
      this._updateSun(w.camera.position.x, w.camera.position.z);
      if (w.vfx) w.vfx.update(dt, this._vfxScale());
    } else if (st === STATE.ENDING) {
      this.G.endTimer -= dt;
      this._updateDying(dt);
      if (w.fogWall) w.fogWall.update(dt);
      w.timeSky.update(w.zone.time, w.camera);
      this._updateSun(w.camera.position.x, w.camera.position.z);
      if (w.vfx) w.vfx.update(dt, this._vfxScale());
      if (this.G.endTimer <= 0 && !this.G.endShown) this._openEndlessAsk();
    } else {
      // paused / levelup / over：世界冻结，只刷新体积雾/粒子淡出
      if (w.fogWall) w.fogWall.update(dt);
      w.timeSky.update(w.zone.time, w.camera);
      if (w.vfx) w.vfx.update(0, this._vfxScale());
    }

    // 自适应分辨率（必须在 render 之前改 pixelRatio：改它会重建 drawingBuffer 清空画布 → 黑帧）
    const now = performance.now();
    if (st === STATE.PLAYING || st === STATE.ENDING || st === STATE.MENU || st === STATE.READY) {
      this._lsFpsFrames++;
      if (!this._lsFpsStart) this._lsFpsStart = now;
      else if (now - this._lsFpsStart >= 500) {
        const fps = (this._lsFpsFrames * 1000) / (now - this._lsFpsStart);
        this._lsFpsFrames = 0; this._lsFpsStart = now;
        this._lastFps = fps;
        const next = adaptScaleDecision(this._lsAdapt, fps, now, { ceil: 1, floor: this._lsMinScale || ADAPT.FLOOR });
        if (next) {
          this._lsAdapt.scale = next.scale;
          this._lsAdapt.lastChange = next.lastChange;
          this._lsAdapt.lastDrop = next.lastDrop;
          this._lsDynScale = next.scale;
          this._applyPixelRatio();
        }
      }
    }

    const r = this.renderer;
    r.setRenderTarget(null);
    r.render(w.scene, w.camera);
  }
}
