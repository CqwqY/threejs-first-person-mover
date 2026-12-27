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
import { Config } from '../config.js';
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
import { ZONES, DEFAULT_ZONE, PLAYER_DEF, MONSTERS, WAVES, MAX_ALIVE, UPGRADES, RARITY, SKILLS, SKILLS_BY_ID } from './config.js';
import { createMonster, animateMonster, createWeaponModel, preloadLostAssets } from './models.js';
import { createVFX, createFogWall } from './vfx.js';
import { initAudio, sfx, toggleMute } from './audio.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const STATE = {
  OFF: 'off', MENU: 'menu', READY: 'ready', LOADING: 'loading',
  PLAYING: 'playing', LEVELUP: 'levelup', PAUSED: 'paused',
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

function xpNeedFor(lv) { return 12 + (lv - 1) * 8; }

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
  #lost-ui .lv-menupanel{width:min(600px,94vw);max-height:92vh;overflow:auto;padding:16px 20px 14px;}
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
  #lost-ui .lv-lowhp.on{opacity:1;}
  #lost-ui .lv-dmgv{position:absolute;inset:0;opacity:0;background:radial-gradient(ellipse at center,rgba(217,83,79,0) 38%,rgba(217,83,79,.62) 100%);}
  #lost-ui .lv-nums{position:absolute;inset:0;overflow:hidden;}
  #lost-ui .dnum{position:absolute;transform:translate(-50%,-50%);font:800 16px/1 var(--kui-font-num);color:#bfefff;
    text-shadow:0 2px 4px rgba(0,0,0,.8);animation:lvDnum .62s ease-out forwards;white-space:nowrap;}
  #lost-ui .dnum.crit{color:var(--kui-gold-hi-2);font-size:21px;}
  @keyframes lvDnum{from{opacity:1;transform:translate(-50%,-50%) scale(1.15);}to{opacity:0;transform:translate(-50%,-140%) scale(.85);}}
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
  #lost-ui .lv-tnova{right:calc(env(safe-area-inset-right,0px) + 30px);bottom:calc(env(safe-area-inset-bottom,0px) + 118px);width:56px;height:56px;font-size:13px;}
  #lost-ui .lv-taim{right:calc(env(safe-area-inset-right,0px) + 104px);bottom:calc(env(safe-area-inset-bottom,0px) + 104px);width:56px;height:56px;font-size:13px;}
  #lost-ui .lv-taim.is-aim{background:color-mix(in srgb,var(--kui-gold) 58%,rgba(11,21,34,.45));border-color:var(--kui-gold-hi-2);}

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
    #lost-ui .lv-taim{width:48px;height:48px;right:calc(env(safe-area-inset-right,0px) + 88px);bottom:calc(env(safe-area-inset-bottom,0px) + 76px);}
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
    };
    this.P = {
      pos: { x: DEFAULT_ZONE.spawnX, y: 1.3, z: DEFAULT_ZONE.spawnZ, vx: 0, vy: 0, vz: 0 },
      grounded: false, yaw: 0, pitch: 0, hp: 100, maxHp: 100,
      level: 1, xp: 0, xpNeed: xpNeedFor(1), stacks: {},
      speed: 6, damageMul: 1, fireRate: 5, critChance: 0.08, critMult: 1.8,
      bullets: 1, pierce: 0, magnet: 4.2, xpMult: 1, novaCd: 8, novaDmg: 34, novaRadius: 6.5,
      regen: 0, killHeal: 0, nextShot: 0, nextNova: 0, hurtIframe: 0, bob: 0,
      ammo: PLAYER_DEF.magSize, magSize: PLAYER_DEF.magSize, reloading: false, reloadEnd: 0,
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
    };

    // 实体容器与对象池
    this.enemies = [];
    this.dying = [];
    this.orbs = [];
    this.projectiles = [];
    this.pools = { wisp: [], paper: [], desk: [], boss: [] };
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
    this._orbGeo = null; this._orbMat = null; this._projGeo = null;
    this._projMats = new Map();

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
    this.hudCache = { time: '', kills: '', skill: '', low: null, hp: -1, maxHp: -1, ammo: '', reload: null, lowammo: null };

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
    window.addEventListener('resize', () => {
      if (!this.active || !this.world) return;
      const w = window.innerWidth, hgt = window.innerHeight;
      this.world.camera.aspect = w / hgt;
      this.world.camera.updateProjectionMatrix();
      this.world.shadowDirty = true;
      this._applyPixelRatio();
    });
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
  }

  // 彻底退出：清世界 + 还原 UI/指针锁 + 通知主站还原渲染器状态
  leave() {
    if (!this.active) return;
    this.active = false;
    this.loadToken++;
    this.state = STATE.OFF;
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

    // ================= 选地块菜单 =================
    const menu = h('div', 'lv-layer lv-menu'); layers.menu = menu;
    const mp = h('div', 'kui-panel lv-menupanel lv-pop');
    const mHead = h('div', 'lv-hrow');
    mHead.appendChild(h('div', 'kui-title lv-menutitle', '', '落失校园'));
    mHead.appendChild(h('span', 'kui-tag', '', '第一人称肉鸽 · 单机模式'));
    mp.appendChild(mHead);
    mp.appendChild(h('div', 'lv-desc', '',
      '雾夜吞没了花草中学。选一块失落地块钻进浓雾：用雾光粉笔枪清掉六波怪，每次升级三选一强化自己，最后把「广播怪」按回广播室。'));
    const tabs = h('div', 'kui-tabs lv-ztabs'); ui.zoneTabs = tabs;
    ZONES.forEach((z) => {
      const b = h('button', 'kui-tab', '', z.name);
      b.type = 'button';
      b.dataset.zone = z.id;
      b.addEventListener('click', () => { this.zoneId = z.id; this._refreshMenu(); });
      tabs.appendChild(b);
    });
    mp.appendChild(tabs);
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
    mp.appendChild(zi);
    const mRow = h('div', 'lv-row');
    ui.btnEnter = h('button', 'kui-btn kui-btn--primary', '', '进入迷雾');
    ui.btnEnter.type = 'button';
    ui.btnMenuExit = h('button', 'kui-btn kui-btn--grey', '', '退出');
    ui.btnMenuExit.type = 'button';
    mRow.appendChild(ui.btnEnter); mRow.appendChild(ui.btnMenuExit);
    mp.appendChild(mRow);
    mp.appendChild(h('div', 'lv-help', '',
      '操作：WASD 移动 · Shift 疾跑 · 空格 跳跃 · 左键 粉笔枪 · 右键按住 开镜 · 1-5 手动放技能 · M 静音 · Esc 暂停。技能默认没有：升级三选一里解锁与强化。手机端自动出现摇杆、开火与开镜键。'));
    menu.appendChild(mp);
    root.appendChild(menu);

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
      '左键 粉笔枪 · 右键按住 开镜 · 1-5 手动技能（技能需升级三选一解锁）· WASD + Shift 走位 · 空格 跳跃 · 1/2/3 选强化卡 · Esc 暂停 · M 静音'));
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
    ui.nums = h('div', 'lv-nums'); hud.appendChild(ui.nums);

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
    bossRow.appendChild(h('span', '', '', '广播怪'));
    bossRow.appendChild(h('span', 'lv-ename', '', '教务处广播 · 最终波'));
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
    vrow.appendChild(ui.lvNum); vrow.appendChild(ui.hpNum); vrow.appendChild(ui.shieldTag);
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

    ui.ammo = h('div', 'lv-ammo');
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
    ui.btnNova = h('div', 'lv-touchonly lv-tbtn lv-tnova is-locked', '', '雾爆');
    ui.btnAim = h('div', 'lv-touchonly lv-tbtn lv-taim', '', '开镜');
    hud.appendChild(ui.btnFire); hud.appendChild(ui.btnJump); hud.appendChild(ui.btnNova); hud.appendChild(ui.btnAim);
    this._buildSkillSlots();

    root.appendChild(hud);

    // ================= 升级三选一 =================
    const levelup = h('div', 'lv-layer lv-levelup'); layers.levelup = levelup;
    ui.luTitle = h('div', 'lv-lu-title', '', '升级 · Lv.1');
    levelup.appendChild(ui.luTitle);
    levelup.appendChild(h('div', 'lv-lu-sub', '', '选择一项强化（按 1 / 2 / 3）'));
    ui.cards = h('div', 'lv-cards');
    levelup.appendChild(ui.cards);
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
    ui.btnPauseChange = mkP('换一块地', 'kui-btn--grey');
    ui.btnPauseExit = mkP('退出到校园', 'kui-btn--grey');
    pp.appendChild(pcol);
    pause.appendChild(pp);
    root.appendChild(pause);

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
  }

  _wireUI() {
    const ui = this.ui;
    ui.btnEnter.addEventListener('click', () => { this._onEnterClick(); });
    ui.btnMenuExit.addEventListener('click', () => this.leave());
    ui.btnStart.addEventListener('click', () => this._startRun());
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
    bindHold(ui.btnNova, () => { this._castSkill('nova', true); }, () => {});
    bindHold(ui.btnJump, () => { this.wantJump = true; }, () => {});
    // 触屏开镜：按住开镜，松开收镜
    if (ui.btnAim) {
      bindHold(ui.btnAim, () => { this.touchAim = true; ui.btnAim.classList.add('is-aim'); }, () => { this.touchAim = false; ui.btnAim.classList.remove('is-aim'); });
    }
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
      ui.bossWrap.style.display = 'none';
      ui.bossWrap.classList.remove('is-enraged');
      ui.lockhint.style.display = 'none';
    } else {
      ui.cross.style.display = 'block';
    }
  }

  _setProgress(p, msg) {
    this.ui.loadFill.style.width = Math.round(clamp(p, 0.04, 1) * 100) + '%';
    if (msg) this.ui.loadStage.textContent = msg;
  }

  _toast(msg, ms = 1600) {
    const el = this.ui.toast;
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.remove('on'), ms);
  }

  // ---------------------------------------------------------------------------
  // 记录（localStorage）
  // ---------------------------------------------------------------------------
  _bestKey(zoneId) {
    const p = this.game && this.game._profile;
    const id = p ? (p.username || p.nickname || '') : '';
    return 'fp_lost_best__' + (id || 'guest') + '__' + zoneId;
  }
  _loadBest(zoneId) {
    try {
      const v = JSON.parse(localStorage.getItem(this._bestKey(zoneId)) || 'null');
      return v && typeof v === 'object' ? v : null;
    } catch (e) { return null; }
  }
  _saveBest(win) {
    if (!this.world) return;
    try {
      const key = this._bestKey(this.world.zone.id);
      const p = this._loadBest(this.world.zone.id) || {};
      const G = this.G;
      const wave = Math.max(0, G.waveIdx) + 1;
      const cur = {
        win: !!win || !!p.win,
        wave: Math.max(Number(p.wave) || 0, wave),
        kills: Math.max(Number(p.kills) || 0, G.kills),
        time: win ? (p.win && p.time ? Math.min(Number(p.time), G.time) : G.time) : (Number(p.time) || 0),
      };
      localStorage.setItem(key, JSON.stringify(cur));
    } catch (e) { /* 隐私模式忽略 */ }
  }

  _refreshMenu() {
    const ui = this.ui;
    const z = ZONES.find((x) => x.id === this.zoneId) || ZONES[0];
    for (const b of ui.zoneTabs.children) b.classList.toggle('is-active', b.dataset.zone === z.id);
    ui.zoneName.textContent = z.name;
    ui.zoneSub.textContent = z.sub;
    ui.zoneBlurb.textContent = z.blurb;
    ui.zoneMeta.textContent = '活动半径 ' + z.r + 'm · 视距 ' + z.far + 'm · 雾浓度 ' + z.fogDensity.toFixed(3) + ' · ' + WAVES.length + ' 波';
    const best = this._loadBest(z.id);
    if (best) {
      ui.zoneBest.innerHTML = '';
      ui.zoneBest.appendChild(document.createTextNode('最佳战绩：'));
      const b = h('b', '', '', (best.win ? '已净化' : '止步第 ' + best.wave + ' 波') + ' · 击杀 ' + best.kills + (best.time ? ' · 用时 ' + fmtTime(best.time) : ''));
      ui.zoneBest.appendChild(b);
    } else {
      ui.zoneBest.textContent = '还没有战绩 —— 这块地还没人净化过。';
    }
  }

  _refreshReady() {
    const ui = this.ui;
    const z = this.world.zone;
    ui.readyTitle.textContent = z.sub + ' · ' + z.name;
    ui.readyBlurb.textContent = z.blurb + ' 共 ' + WAVES.length + ' 波，最后一波是 Boss「广播怪」。';
  }

  // ---------------------------------------------------------------------------
  // 场景加载 / 卸载
  // ---------------------------------------------------------------------------
  async _onEnterClick() {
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
    if (token !== this.loadToken || !this.active) return;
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
      };
      this.world = world;
      world.timeSky = createTimeSky(scene, renderer, {
        ambientRef: () => (world.lights ? world.lights.ambient.intensity : 0),
        onEnvChange: () => syncFakeWindowEnvs(scene),
      });

      this._setProgress(0.06, '正在铺开迷雾…');
      const roots = buildScenery(scene);
      enableDynamicLighting(scene);
      const lights = createLights();
      world.lights = lights;
      scene.add(lights.group);
      lights.sun.shadow.mapSize.set(1024, 1024);
      const sc = lights.sun.shadow.camera;
      sc.left = -32; sc.right = 32; sc.top = 32; sc.bottom = -32;
      sc.near = 1; sc.far = 140;
      sc.updateProjectionMatrix();

      this._setProgress(0.14, '正在拉取失落地带…');
      const data = await fetchRemoteScene('');
      if (token !== this.loadToken || !this.active) return;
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
        if (token !== this.loadToken || !this.active) return;
      }
      await whenEditorLoadsSettled().catch(() => {});
      if (token !== this.loadToken || !this.active) return;

      this._setProgress(0.9, '正在整理残骸…');
      try { await optimizeEditorScene(scene); } catch (e) { console.warn('[lost] 场景合并跳过:', e); }
      if (token !== this.loadToken || !this.active) return;

      this._setProgress(0.96, '正在起雾…');
      // 浓雾：雾墙圆柱 + 指数雾把远处吞掉（也是「场地只取一小块」的视觉理由）
      scene.fog = new THREE.FogExp2(zone.fogColor, zone.fogDensity);
      world.fogWall = createFogWall(scene, { radius: zone.r + 2.5, height: 34, color: zone.fogColor2 || 0x1c3e52 });
      world.vfx = createVFX(scene);
      if (!this._orbGeo) {
        this._orbGeo = new THREE.OctahedronGeometry(0.14, 0);
        this._orbMat = new THREE.MeshBasicMaterial({ color: 0x7ff2ff });
        this._projGeo = new THREE.SphereGeometry(0.16, 8, 8);
      }
      await preloadLostAssets();
      if (token !== this.loadToken || !this.active) return;
      world.weapon = createWeaponModel();
      world.weapon.group.position.set(0.24, -0.2, -0.45);
      camera.add(world.weapon.group);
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
    } catch (e) {
      console.error('[lost] 加载失败:', e);
      if (token !== this.loadToken || !this.active) return;
      this._teardownWorld();
      this.state = STATE.MENU;
      this._showLayer('menu');
      this._refreshMenu();
      this._toast('失落地块加载失败：' + String((e && e.message) || e), 2600);
    }
  }

  // 拆掉当前世界（池里的怪/球/弹体先归池、脱离旧场景；共享模型几何/贴图不 dispose，避免误伤主世界）
  _teardownWorld() {
    if (!this.world) { this.worldReady = false; return; }
    this._clearEntities();
    this.world.vfx = null;
    this.world.fogWall = null;
    this.world.timeSky = null;
    this.world.weapon = null;
    this.world.lights = null;
    this.world = null;
    this.worldReady = false;
    this.pools = { wisp: [], paper: [], desk: [], boss: [] };
    this.orbPool = [];
    this.projPool = [];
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
  _lookSens() { const base = this.isCoarse ? 0.0046 : 0.0023; return base * (1 - 0.45 * (this.aimK || 0)); }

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
      if (st === STATE.LEVELUP) {
        if (e.code === 'Digit1') this._chooseCard(0);
        else if (e.code === 'Digit2') this._chooseCard(1);
        else if (e.code === 'Digit3') this._chooseCard(2);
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
      if (e.code === 'KeyR') { if (st === STATE.PLAYING) this._startReload(true); return; }
      if (e.code === 'KeyQ') { if (st === STATE.PLAYING) this._castSkill('nova', true); return; }
      if (e.code === 'KeyM') { const m = toggleMute(); this._toast(m ? '已静音' : '已开启音效'); return; }
      if (e.code === 'Escape') {
        if (st === STATE.PAUSED && performance.now() - this._pauseAt > 250) this._resume(false);
        else if (st === STATE.MENU) this.leave();
        else if (st === STATE.READY) this._backToMenu();
        return;
      }
      if (st === STATE.PLAYING) {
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
  _applyPixelRatio() {
    const r = this.renderer;
    const base = Math.min(window.devicePixelRatio || 1, this._lsDprCap);
    r.setPixelRatio(base * this._lsDynScale);
    r.setSize(window.innerWidth, Math.max(1, window.innerHeight), false);
  }

  _backToMenu() {
    if (!this.active) return;
    if (document.pointerLockElement === this.canvas && document.exitPointerLock) document.exitPointerLock();
    if (this.world && this.worldReady) {
      this._clearEntities();
      if (this.world.vfx) this.world.vfx.flush();
      this._resetRun(true);
      if (this.world.weapon) this.world.weapon.group.visible = false;
    }
    this._clearInput();
    this.state = STATE.MENU;
    this._hudShow(false);
    this.G.menuT = 0;
    this._refreshMenu();
    this._showLayer('menu');
  }

  _startRun() {
    if (!this.world || !this.worldReady) return;
    initAudio();
    this._blurAll();
    this._showLayer('');
    this._hudShow(true);
    if (this.world.weapon) this.world.weapon.group.visible = true;
    this._resetRun();
    this.state = STATE.PLAYING;
    this._lastFrame = performance.now();
    if (this.world.weapon && this.world.weapon.play) this.world.weapon.play('Equip', 0.04);
    if (!this.isCoarse) this._lockPointer();
  }

  _pause() {
    if (this.state !== STATE.PLAYING) return;
    this.state = STATE.PAUSED;
    this.mouseFire = false; this.touchFire = false;
    this.mouseAim = false; this.touchAim = false;
    this.keys.clear();
    this._blurAll();
    this._pauseAt = performance.now();
    const z = this.world ? this.world.zone : null;
    this.ui.pauseSub.textContent = (z ? z.name + ' · ' : '') + '第 ' + (Math.max(0, this.G.waveIdx) + 1) + ' / ' + WAVES.length + ' 波 · Lv.' + this.P.level;
    this._showLayer('pause');
    // 触屏丢焦点也能暂停；桌面指针锁被 Esc 解除时走到这里
  }

  _resume(alreadyLocked) {
    if (this.state !== STATE.PAUSED) return;
    this._blurAll();
    this._showLayer('');
    this.state = STATE.PLAYING;
    this._lastFrame = performance.now();
    initAudio();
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
  _startWave(idx, silent) {
    const G = this.G;
    G.waveIdx = idx;
    G.waveTime = 0;
    G.waveSpawned = 0;
    G.waveAcc = 0;
    const w = WAVES[idx];
    if (!w) return;
    const ui = this.ui;
    ui.waveLabel.textContent = w.boss ? '最终波 · 广播怪' : ('第 ' + (idx + 1) + ' / ' + WAVES.length + ' 波');
    if (w.boss) {
      if (!silent) { this._toast('最终波 · 广播怪', 2200); sfx('boss'); }
      const pt = this._pickSpawnPoint(12, 15);
      const boss = this._spawnEnemy('boss', pt.x, pt.z, { spawnT: 1.0 });
      if (boss && this.world) {
        this.world.vfx.shockwave(boss.x, 0.6, boss.z, 14, 0xe45cff, 0.9, 1);
        this.world.vfx.puff(boss.x, 2.0, boss.z, [0.14, 0.08, 0.2], 14, 3.2, 1.4);
        ui.bossWrap.style.display = 'block';
        ui.bossWrap.classList.remove('is-enraged');
        this._updateBossBar();
      }
    } else if (!silent) {
      this._toast('第 ' + w.n + ' 波 来袭', 1500);
      sfx('wave');
    }
  }

  _updateWaves(dt) {
    const G = this.G;
    G.time += dt;
    const w = WAVES[G.waveIdx];
    if (!w) return;
    if (w.boss) return;
    G.waveTime += dt;
    const interval = w.dur / w.count;
    G.waveAcc += dt;
    while (G.waveAcc >= interval && G.waveSpawned < w.count) {
      if (this.enemies.length >= MAX_ALIVE) { G.waveAcc = interval; break; }
      G.waveAcc -= interval;
      G.waveSpawned++;
      this._spawnRandom(w.types);
    }
    if (G.waveTime >= w.dur && G.waveIdx + 1 < WAVES.length) this._startWave(G.waveIdx + 1);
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

  _pickSpawnPoint(minD, maxD) {
    let best = null, bestD = 0;
    const P = this.P;
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = rand(minD, maxD);
      let x = P.pos.x + Math.cos(a) * d;
      let z = P.pos.z + Math.sin(a) * d;
      [x, z] = this._clampToZone(x, z, 2.6);
      const dp = Math.hypot(x - P.pos.x, z - P.pos.z);
      if (!best || dp > bestD) { best = [x, z]; bestD = dp; }
      if (dp >= Math.max(8, minD * 0.75)) return { x, z };
    }
    return { x: best[0], z: best[1] };
  }

  _spawnRandom(types) {
    const type = types[Math.floor(Math.random() * types.length)];
    const pt = this._pickSpawnPoint(15, 24);
    this._spawnEnemy(type, pt.x, pt.z);
    this.world.vfx.puff(pt.x, 0.8, pt.z, [0.14, 0.26, 0.34], 5, 1.4, 0.9);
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

  _spawnEnemy(type, x, z, opts = {}) {
    const def = MONSTERS[type];
    if (!def || !this.world) return null;
    const G = this.G;
    const hpMul = def.boss ? 1 : 1 + 0.06 * Math.max(0, G.waveIdx);
    const e = {
      type, def, mon: this._acquireMonster(type),
      x, z,
      hp: def.hp * hpMul, maxHp: def.hp * hpMul,
      scale: def.scale, radius: def.radius,
      speed: def.speed * (1 + 0.025 * Math.max(0, G.waveIdx)),
      baseSpeed: def.speed * (1 + 0.025 * Math.max(0, G.waveIdx)),
      freezeT: 0, freezeSlow: 0.06, wasFrozen: false,
      spawnT: opts.spawnT != null ? opts.spawnT : 0.45,
      spawnDur: opts.spawnT != null ? opts.spawnT : 0.45,
      flash: 0, dead: false, phase: Math.random() * 6.28,
      atkCd: 0.4 + Math.random() * 0.6,
      fireCd: 1.0 + Math.random() * 1.4,
      chargeState: 0, chargeT: 0, chargeCd: 2 + Math.random() * 2.5, chargeDx: 0, chargeDz: 1,
      ringCd: 2.6, summonCd: 7.5, enraged: false,
      orbitNext: 0,
    };
    e.mon.root.position.set(x, 0, z);
    e.mon.root.scale.setScalar(e.scale * 0.2);
    e.mon.phase = e.phase;
    e.root = e.mon.root;
    this.enemies.push(e);
    if (def.boss) G.boss = e;
    return e;
  }

  // ---------------------------------------------------------------------------
  // 战斗：粉笔枪 hitscan / 伤害 / 击杀 / 雾爆
  // ---------------------------------------------------------------------------
  _castHitscan(origin, dir, muzzle) {
    const P = this.P;
    const hits = [];
    for (const e of this.enemies) {
      if (e.dead) continue;
      const ey = e.def.boss ? 4.1 : (e.def.hover > 0 ? e.def.hover : 1.0);
      const vx = e.x - origin.x, vy = ey - origin.y, vz = e.z - origin.z;
      const t = vx * dir.x + vy * dir.y + vz * dir.z;
      if (t < 0.3 || t > PLAYER_DEF.range) continue;
      const d2 = vx * vx + vy * vy + vz * vz - t * t;
      const rr = e.radius + 0.3;
      if (d2 <= rr * rr) hits.push({ t, e });
    }
    hits.sort((a, b) => a.t - b.t);
    const maxHits = 1 + P.pierce;
    const used = new Set();
    let lastT = -1;
    let lastCrit = false;
    for (const h of hits) {
      if (used.size >= maxHits) break;
      if (used.has(h.e)) continue;
      used.add(h.e);
      const base = PLAYER_DEF.damage * P.damageMul;
      const crit = Math.random() < P.critChance;
      const dmg = base * (crit ? P.critMult : 1);
      const hx = origin.x + dir.x * h.t, hy = origin.y + dir.y * h.t, hz = origin.z + dir.z * h.t;
      this._applyDamage(h.e, dmg, crit, hx, hy, hz);
      lastT = h.t;
      lastCrit = crit;
    }
    const end = this._tmpEnd.copy(origin);
    if (lastT > 0) end.addScaledVector(dir, lastT);
    else end.addScaledVector(dir, Math.min(PLAYER_DEF.range, this.world.zone.far - 2));
    this.world.vfx.tracer(muzzle, end, 0x8ef6ff, 0.07, 0.9);
    if (lastT > 0) this._showHitmark(lastCrit);
  }

  _fireShot() {
    const G = this.G, P = this.P, w = this.world;
    if (!w || !w.vfx) return;
    G.recoil = 1;
    G.shake = Math.max(G.shake, 0.1);
    sfx('shoot');
    if (w.weapon && w.weapon.play) w.weapon.play('Fire', 0.02);
    const cam = w.camera;
    const eye = this._v1.copy(cam.position);
    const sinY = Math.sin(P.yaw), cosY = Math.cos(P.yaw), sinP = Math.sin(P.pitch), cosP = Math.cos(P.pitch);
    const fx = -sinY * cosP, fy = sinP, fz = -cosY * cosP;
    const rx = cosY, rz = -sinY;
    const muzzle = this._v2.set(
      eye.x + fx * 0.72 + rx * 0.15,
      eye.y + fy * 0.72 - 0.11,
      eye.z + fz * 0.72 + rz * 0.15,
    );
    w.vfx.muzzle(muzzle, 0.5);
    const n = P.bullets;
    const spreadA = PLAYER_DEF.spread * (1 - 0.72 * (this.aimK || 0));   // 开镜收束散布
    for (let i = 0; i < n; i++) {
      const off = n > 1 ? (i - (n - 1) / 2) * 0.05 : 0;
      const yawA = P.yaw + off + (Math.random() - 0.5) * spreadA * 2;
      const pitchA = P.pitch + (Math.random() - 0.5) * spreadA * 2;
      this._dir.set(-Math.sin(yawA) * Math.cos(pitchA), Math.sin(pitchA), -Math.cos(yawA) * Math.cos(pitchA)).normalize();
      this._castHitscan(eye, this._dir, muzzle);
    }
  }

  _startReload(silent) {
    const P = this.P, G = this.G, w = this.world;
    if (!w || this.state !== STATE.PLAYING || P.reloading) return;
    if (P.ammo >= P.magSize) return;
    P.reloading = true;
    P.reloadEnd = G.time + (PLAYER_DEF.reloadTime || 0.95);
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
      P.ammo--;
      this._fireShot();
      if (P.ammo <= 0) this._startReload(true);
    }
  }

  _applyDamage(e, dmg, crit, hx, hy, hz) {
    if (!e || e.dead || !this.world) return;
    const G = this.G;
    e.hp -= dmg;
    e.flash = 1;
    G.dmgDealt += dmg;
    this._spawnDamageNumber(hx, hy, hz, Math.round(dmg), crit ? 'crit' : '');
    const col = e.type === 'wisp' ? [0.55, 0.95, 1] : e.type === 'paper' ? [1, 0.72, 0.42] : e.type === 'desk' ? [0.9, 0.65, 0.4] : [0.95, 0.45, 1];
    this.world.vfx.burst(hx, hy, hz, col, crit ? 9 : 4, crit ? 5 : 3, crit ? 0.42 : 0.28, 0.28);
    sfx(crit ? 'crit' : 'hit');
    if (e.def.boss) this._updateBossBar();
    if (e.hp <= 0) this._killEnemy(e);
  }

  _killEnemy(e) {
    if (e.dead) return;
    const G = this.G, P = this.P, w = this.world;
    e.dead = true;
    const idx = this.enemies.indexOf(e);
    if (idx >= 0) this.enemies.splice(idx, 1);
    G.kills++;
    if (P.killHeal > 0) {
      P.hp = Math.min(P.maxHp, P.hp + P.killHeal);
      this._updateHpHud();
    }
    sfx('kill');
    const isBoss = !!e.def.boss;
    const col = e.type === 'wisp' ? [0.55, 0.95, 1] : e.type === 'paper' ? [1, 0.72, 0.42] : e.type === 'desk' ? [0.88, 0.62, 0.36] : [0.95, 0.4, 1];
    const cy = e.def.hover > 0 ? e.def.hover : 1.0;
    if (w) {
      w.vfx.burst(e.x, cy, e.z, col, isBoss ? 40 : 12, isBoss ? 9 : 5, isBoss ? 1.1 : 0.55, isBoss ? 0.9 : 0.5);
      w.vfx.puff(e.x, cy, e.z, [0.12, 0.2, 0.28], isBoss ? 20 : 6, isBoss ? 3.2 : 1.4, 1.0);
    }
    if (isBoss) {
      if (w) w.vfx.shockwave(e.x, 0.7, e.z, 20, 0xe45cff, 0.9, 1);
      G.shake = 0.85;
      this.ui.bossWrap.style.display = 'none';
      this.ui.bossWrap.classList.remove('is-enraged');
      G.boss = null;
      if (this.state === STATE.PLAYING) {
        this.state = STATE.ENDING;
        G.endTimer = 0.95;
        this.mouseFire = false; this.touchFire = false;
      }
    }
    const orbN = isBoss ? 6 : e.type === 'desk' ? 3 : e.type === 'paper' ? 2 : 1;
    for (let i = 0; i < orbN; i++) this._spawnOrb(e.x, e.z, e.def.xp / orbN);
    this.dying.push({ mon: e.mon, t: 0.2, dur: 0.2, scale: e.scale, type: e.type });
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

  _showHitmark(crit) {
    const el = this.ui.hit;
    el.classList.remove('on', 'crit');
    void el.offsetWidth;
    if (crit) el.classList.add('crit');
    el.classList.add('on');
  }

  _spawnDamageNumber(wx, wy, wz, text, cls) {
    const w = this.world;
    if (!w) return;
    this._v3.set(wx, wy, wz).project(w.camera);
    if (this._v3.z > 1) return;
    const box = this.ui.nums;
    if (box.childElementCount > 34) box.firstElementChild.remove();
    const el = document.createElement('div');
    el.className = 'dnum' + (cls ? ' ' + cls : '');
    el.textContent = text;
    el.style.left = ((this._v3.x * 0.5 + 0.5) * window.innerWidth + rand(-10, 10)) + 'px';
    el.style.top = ((-this._v3.y * 0.5 + 0.5) * window.innerHeight - 14) + 'px';
    box.appendChild(el);
    setTimeout(() => { el.remove(); }, 640);
  }

  _hurtPlayer(dmg, nx = 0, nz = 0) {
    const G = this.G, P = this.P;
    if (this.state !== STATE.PLAYING || P.hurtIframe > 0) return;
    P.hurtIframe = 0.14;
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
    P.pos.vx += nx * 3.4;
    P.pos.vz += nz * 3.4;
    G.dmgFlash = 1;
    G.shake = Math.max(G.shake, 0.38);
    sfx('hurt');
    this._updateHpHud();
    if (P.hp <= 0) {
      P.hp = 0;
      this._updateHpHud();
      this._openEnd(false);
    }
  }

  // ---- 技能：默认全部未学；升级三选一解锁 / 升级。HUD 槽位按习得顺序动态生成，键位 1..N 对应 ----
  _buildSkillSlots() {
    const ui = this.ui, P = this.P;
    if (!ui || !ui.skillBar) return;
    // 重建前清掉遗漏的 is-fire 动画状态由重建自然完成
    ui.skillBar.innerHTML = '';
    ui.skillSlots = {};
    const order = (P && P.skillOrder) || [];
    order.forEach((sid, i) => {
      const sk = SKILLS_BY_ID[sid];
      if (!sk) return;
      const btn = h('button', 'kui-btn kui-btn--primary lv-skill');
      btn.type = 'button';
      btn.dataset.skill = sk.id;
      const keyLabel = String(i + 1);
      const lvNow = (P.skillLv && P.skillLv[sid]) || 1;
      btn.title = sk.name + ' Lv.' + lvNow + '（键 ' + keyLabel + '）：' + sk.desc + ' · ' + sk.auto;
      btn.appendChild(h('span', 'lv-skey', '', keyLabel));
      btn.appendChild(h('b', '', '', sk.name));
      const idle = sk.kind === 'orbit' ? '常驻' : '就绪';
      const note = h('span', 'lv-snote', '', idle);
      btn.appendChild(note);
      btn.addEventListener('click', () => { this._castSkill(sk.id, true); btn.blur(); });
      ui.skillBar.appendChild(btn);
      ui.skillSlots[sid] = { btn, note, cool: false, txt: idle };
    });
    // 触屏雾爆键：只在学会雾爆后出现（CSS .is-locked 隐藏）
    if (ui.btnNova) ui.btnNova.classList.toggle('is-locked', !(P && P.skillLv && P.skillLv.nova));
  }

  _useNova() { return this._castSkill('nova', true); }

  _castSkill(id, manual) {
    const P = this.P, G = this.G, w = this.world;
    if (this.state !== STATE.PLAYING || !w) return false;
    if (!P.skillLv[id]) return false;                 // 未学会不能放
    if (SKILLS_BY_ID[id] && SKILLS_BY_ID[id].kind === 'orbit') return false;   // 环绕飞剑常驻，不走冷却释放
    if (G.time < (P.skillNext[id] || 0)) return false;
    let ok = false;
    if (id === 'nova') ok = this._castNova();
    else if (id === 'volley') ok = this._castVolley();
    else if (id === 'missile') ok = this._castMissile();
    else if (id === 'shield') ok = this._castShield();
    else if (id === 'freeze') ok = this._castFreeze();
    else if (id === 'thunder') ok = this._castThunder();
    if (!ok) {
      if (manual && (id === 'volley' || id === 'freeze' || id === 'thunder' || id === 'missile')) this._toast('附近没有目标', 800);
      return false;
    }
    P.skillNext[id] = G.time + (P.skillCd[id] || 8);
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
    P.hp = Math.min(P.maxHp, P.hp + P.shieldHeal);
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
      const dur = P.freezeTime * (e.def.boss ? 0.35 : 1);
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
      if (P.hp <= P.maxHp * 0.65) this._castSkill('shield', false);
      if (nNova >= 3 && P.hp < P.maxHp * 0.9) this._castSkill('shield', false);
    }
    if (nNova >= 1) this._castSkill('nova', false);
    if (nFreeze >= 3 || nNova >= 2 || bossNear) this._castSkill('freeze', false);
  }

  // ---------------------------------------------------------------------------
  // 敌人 AI / 弹幕 / 经验球
  // ---------------------------------------------------------------------------
  _updateEnemies(dt) {
    const G = this.G, P = this.P, w = this.world;
    if (!w) return;
    const px = P.pos.x, pz = P.pos.z;
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.dead) { this.enemies.splice(i, 1); continue; }
      const def = e.def;
      e.flash = Math.max(0, e.flash - dt);
      if (e.freezeT > 0) {
        e.freezeT -= dt;
        e.wasFrozen = true;
        e.speed = e.baseSpeed * (e.freezeSlow || 0.06);
        if (e.fireCd < 0.35) e.fireCd = 0.35;
        if (e.chargeState !== 0) { e.chargeState = 0; e.chargeT = 0; }
      } else if (e.wasFrozen) {
        e.wasFrozen = false;
        e.speed = e.baseSpeed;
      }
      if (e.spawnT > 0) e.spawnT -= dt;
      const spawning = e.spawnT > 0;
      const dx = px - e.x, dz = pz - e.z;
      const dist = Math.hypot(dx, dz) || 1e-4;
      const nx = dx / dist, nz = dz / dist;
      const targetYaw = Math.atan2(-dx, -dz);
      let dyaw = targetYaw - e.root.rotation.y;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      e.root.rotation.y += dyaw * Math.min(1, dt * 8);

      let moving = false;
      if (def.boss) {
        let mvx = 0, mvz = 0;
        if (dist > 13) { mvx = nx; mvz = nz; }
        else if (dist < 8) { mvx = -nx; mvz = -nz; }
        else { mvx = -nz * 0.5; mvz = nx * 0.5; }
        if (!spawning) {
          e.x += mvx * e.speed * dt; e.z += mvz * e.speed * dt;
          moving = true;
          if (!e.enraged && e.hp < e.maxHp * 0.5) {
            e.enraged = true;
            this.ui.bossWrap.classList.add('is-enraged');
            this._toast('广播怪进入暴走', 1800);
            sfx('boss');
            G.shake = Math.max(G.shake, 0.5);
          }
          e.ringCd -= dt;
          if (e.ringCd <= 0) {
            const n = e.enraged ? 16 : 12;
            const spd = e.enraged ? 10.6 : 9.2;
            const baseA = Math.random() * Math.PI * 2;
            for (let k = 0; k < n; k++) {
              const a = baseA + (k / n) * Math.PI * 2;
              this._fireEnemyProj(e.x, 1.1, e.z, Math.cos(a) * spd, 0, Math.sin(a) * spd, e.enraged ? 0xff5a7a : 0xe45cff, e.enraged ? 9 : 7);
            }
            w.vfx.shockwave(e.x, 1.0, e.z, 4.5, 0xe45cff, 0.45, 1.0);
            sfx('boss');
            e.ringCd = e.enraged ? 1.75 : 2.6;
          }
          e.summonCd -= dt;
          if (e.summonCd <= 0) {
            for (let k = 0; k < 4; k++) {
              const a = Math.random() * Math.PI * 2;
              const [sx, sz] = this._clampToZone(e.x + Math.cos(a) * 4.5, e.z + Math.sin(a) * 4.5, 2.5);
              this._spawnEnemy('wisp', sx, sz, { spawnT: 0.4 });
              w.vfx.puff(sx, 0.8, sz, [0.16, 0.22, 0.3], 4, 1.2, 0.7);
            }
            e.summonCd = 9;
          }
        }
      } else if (def.ranged) {
        let mvx = 0, mvz = 0;
        if (dist > def.keep + 1.5) { mvx += nx; mvz += nz; }
        else if (dist < def.keep - 2.5) { mvx -= nx; mvz -= nz; }
        const st = Math.sin(G.time * 1.5 + e.phase);
        mvx += -nz * st * 0.75; mvz += nx * st * 0.75;
        const ml = Math.hypot(mvx, mvz) || 1;
        e.x += (mvx / ml) * e.speed * dt;
        e.z += (mvz / ml) * e.speed * dt;
        moving = true;
        if (!spawning) {
          e.fireCd -= dt;
          if (e.fireCd <= 0 && dist < 34) {
            const spd = def.projSpeed;
            this._fireEnemyProj(e.x, def.hover, e.z, nx * spd, 0, nz * spd, 0xffa25a, def.projDmg);
            w.vfx.burst(e.x, def.hover, e.z, [1, 0.6, 0.32], 4, 2.4, 0.3, 0.28);
            e.fireCd = def.fireCd * (0.8 + Math.random() * 0.4);
          }
        }
      } else if (def.charge) {
        if (e.chargeState === 0) {
          if (dist > def.radius + 0.6) {
            e.x += nx * e.speed * dt; e.z += nz * e.speed * dt; moving = true;
          }
          e.chargeCd -= dt; e.atkCd -= dt;
          if (!spawning && e.chargeCd <= 0 && dist < def.chargeRange && dist > 4) {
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
          e.x += nx * e.speed * dt; e.z += nz * e.speed * dt; moving = true;
        }
        e.atkCd -= dt;
        if (!spawning && dist <= def.meleeRange + 0.25 && e.atkCd <= 0) {
          this._hurtPlayer(def.dmg, nx, nz);
          e.atkCd = def.attackCd;
          w.vfx.burst((e.x + px) / 2, 1.1, (e.z + pz) / 2, [0.55, 0.9, 1], 5, 2, 0.3, 0.25);
        }
      }

      [e.x, e.z] = this._clampToZone(e.x, e.z, 1.4);
      let k = 1;
      if (e.spawnT > 0) {
        const t = 1 - Math.max(0, e.spawnT) / e.spawnDur;
        k = 0.2 + 0.8 * (1 - (1 - t) * (1 - t));
      }
      e.root.scale.setScalar(e.scale * k * (1 + e.flash * 0.85));
      e.root.position.set(e.x, 0, e.z);
      animateMonster(e.mon, G.time, dt, moving, def.charge && e.chargeState === 2 ? 1 : 0);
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

  _fireEnemyProj(x, y, z, vx, vy, vz, color, dmg) {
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
    this.projectiles.push({ x, y, z, vx, vy, vz, color, dmg, life: 5.5, mesh, phase: Math.random() * 6.28 });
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
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      p.life -= dt;
      p.mesh.position.set(p.x, p.y, p.z);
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

  _updateOrbs(dt) {
    const G = this.G, P = this.P;
    const tx = P.pos.x, ty = P.pos.y + 0.55, tz = P.pos.z;
    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const o = this.orbs[i];
      o.age += dt;
      if (o.age > 0.28) {
        const dx = tx - o.x, dy = ty - o.y, dz = tz - o.z;
        const d = Math.hypot(dx, dz) || 1e-4;
        if (o.pull || d < P.magnet) {
          o.pull = true;
          const sp = 10 + Math.min(14, o.age * 3);
          const dl = Math.hypot(dx, dy, dz) || 1e-4;
          const iv = 1 - Math.exp(-8 * dt);
          o.vx += ((dx / dl) * sp - o.vx) * iv;
          o.vy += ((dy / dl) * sp - o.vy) * iv;
          o.vz += ((dz / dl) * sp - o.vz) * iv;
          o.x += o.vx * dt; o.y += o.vy * dt; o.z += o.vz * dt;
          if (Math.hypot(dx, dy, dz) < 1.05 || d < 0.85) {
            this._addXp(o.val);
            if (G.time - G.lastPickupSfx > 0.06) {
              G.lastPickupSfx = G.time;
              sfx('pickup');
              if (this.world) this.world.vfx.burst(o.x, o.y, o.z, [0.5, 0.95, 1], 4, 2, 0.26, 0.24);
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
    P.hurtIframe = Math.max(0, P.hurtIframe - dt);
    if (P.regen > 0) {
      P.hp = Math.min(P.maxHp, P.hp + P.regen * dt);
    }
    const keys = this.keys, joy = this.joy;
    let f = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - joy.y;
    let st = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) + joy.x;
    f = clamp(f, -1, 1); st = clamp(st, -1, 1);
    const len = Math.hypot(f, st);
    if (len > 1) { f /= len; st /= len; }
    const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const sp = P.speed * (sprint ? PLAYER_DEF.sprint : 1);
    const sinY = Math.sin(P.yaw), cosY = Math.cos(P.yaw);
    const dvx = (f * -sinY + st * cosY) * sp;
    const dvz = (f * -cosY + st * -sinY) * sp;
    const acc = 1 - Math.exp(-(P.grounded ? 15 : 4.5) * dt);
    P.pos.vx += (dvx - P.pos.vx) * acc;
    P.pos.vz += (dvz - P.pos.vz) * acc;
    if (this.wantJump) {
      this.wantJump = false;
      if (P.grounded) { P.pos.vy = PLAYER_DEF.jumpV; P.grounded = false; }
    }
    P.grounded = moveSphereWorld(w.colliders, P.pos, dt, PLAYER_DEF.radius, {
      gravity: -24, floorY: 0, restitution: 0.02, friction: 1,
    });

    // 雾墙边界（圆形）
    const Z = w.zone;
    const bx = P.pos.x - Z.x, bz = P.pos.z - Z.z;
    const bd = Math.hypot(bx, bz) || 1e-6;
    const lim = Z.r - 0.6;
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

  _updateWeapon(dt) {
    const w = this.world, G = this.G, P = this.P;
    const weapon = w && w.weapon;
    if (!weapon) return;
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
  _recomputeStats() {
    const P = this.P, s = P.stacks;
    P.maxHp = PLAYER_DEF.maxHp + (s.hp || 0) * 30;
    P.speed = PLAYER_DEF.speed * (1 + 0.12 * (s.speed || 0));
    P.damageMul = 1 + 0.25 * (s.dmg || 0);
    P.fireRate = PLAYER_DEF.fireRate * (1 + 0.22 * (s.rate || 0));
    P.critChance = PLAYER_DEF.critChance + 0.12 * (s.crit || 0);
    P.critMult = PLAYER_DEF.critMult + 0.3 * (s.crit || 0);
    P.bullets = PLAYER_DEF.bullets + 2 * (s.multi || 0);
    P.pierce = PLAYER_DEF.pierce + (s.pierce || 0);
    P.magnet = PLAYER_DEF.magnet + 2.5 * (s.magnet || 0);
    P.xpMult = 1 + 0.25 * (s.xp || 0);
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
    P.regen = 1.5 * (s.regen || 0);
    P.killHeal = 3 * (s.heal || 0);
    if (P.hp > P.maxHp) P.hp = P.maxHp;
  }

  _openLevelUp() {
    if (this.state === STATE.OVER || this.state === STATE.ENDING) return;
    const G = this.G, P = this.P;
    this.state = STATE.LEVELUP;
    this.mouseFire = false; this.touchFire = false;
    this.keys.clear();
    if (document.pointerLockElement) document.exitPointerLock();
    this.ui.luTitle.textContent = '升级 · Lv.' + P.level;
    // 候选池 = 通用强化 + 技能卡（未学→解锁；已学未满级→强化）
    const cands = [];
    for (const u of UPGRADES) {
      const cur = P.stacks[u.id] || 0;
      if (cur >= u.max) continue;
      cands.push({
        id: u.id, kind: 'passive', name: u.name, icon: u.icon, rarity: u.rarity, desc: u.desc,
        cur, max: u.max, prefix: '', tag: cur > 0 ? ('已强化 ' + cur + ' / ' + u.max) : '新强化',
      });
    }
    for (const sk of SKILLS) {
      const lv0 = P.skillLv[sk.id] || 0;
      if (lv0 >= sk.maxLv) continue;
      const rule = SKILL_RULES[sk.id];
      if (lv0 === 0) {
        cands.push({
          id: 'sk:' + sk.id, kind: 'skill', skillId: sk.id, name: sk.name, icon: sk.icon, rarity: sk.rarity || 2,
          desc: sk.desc + '（' + sk.auto + '）', cur: 0, max: sk.maxLv, prefix: '解锁', tag: '新技能',
        });
      } else {
        cands.push({
          id: 'sk:' + sk.id, kind: 'skill', skillId: sk.id, name: sk.name, icon: sk.icon, rarity: sk.rarity || 2,
          desc: rule ? rule.upDesc(lv0 + 1) : sk.desc, cur: lv0, max: sk.maxLv, prefix: '强化',
          tag: 'Lv.' + lv0 + ' → Lv.' + (lv0 + 1),
        });
      }
    }
    const weightOf = (u) => (u.rarity === 3 ? 1.5 : u.rarity === 2 ? 2.6 : 4.4);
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
    this._showLayer('levelup');
    sfx('levelup');
  }

  _chooseCard(idx) {
    if (this.state !== STATE.LEVELUP) return;
    const u = this._luChoices[idx];
    if (!u) return;
    const P = this.P;
    if (u.kind === 'skill') {
      const sid = u.skillId, sk = SKILLS_BY_ID[sid];
      const prev = P.skillLv[sid] || 0;
      P.skillLv[sid] = Math.min(sk.maxLv, prev + 1);
      if (prev === 0) { P.skillOrder.push(sid); P.skillNext[sid] = 0; }
      this._recomputeStats();
      this._buildSkillSlots();
      this._toast((prev === 0 ? '学会技能：' : '技能强化：') + sk.name + ' Lv.' + P.skillLv[sid], 1300);
    } else {
      P.stacks[u.id] = (P.stacks[u.id] || 0) + 1;
      this._recomputeStats();
      if (u.id === 'hp') P.hp = Math.min(P.maxHp, P.hp + 30);
    }
    this._luChoices = [];
    this._updateHpHud();
    this._updateXpHud();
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
      if (sid === 'orbit') continue;         // 环绕飞剑常驻，没有冷却读数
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
    if (G.endShown) return;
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
    ui.endTitle.textContent = win ? '净化成功' : '倒在雾里';
    ui.endTag.className = 'kui-tag ' + (win ? 'kui-tag--ok' : 'kui-tag--danger');
    ui.endTag.textContent = win ? '通关' : '阵亡';
    ui.endSub.textContent = Z.sub + ' · ' + Z.name + (win ? ' 已净化，雾正在退去。' : ' 的雾又浓了一分。');
    const totalUp = Object.values(P.stacks).reduce((a, b) => a + b, 0);
    const rows = [
      ['存活时间', fmtTime(G.time)],
      ['击杀数', String(G.kills)],
      ['最终等级', 'Lv.' + P.level],
      ['到达波次', (Math.max(0, G.waveIdx) + 1) + ' / ' + WAVES.length],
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

  _clearEntities() {
    while (this.enemies.length) {
      const e = this.enemies.pop();
      e.root.visible = false;
      if (e.root.parent) e.root.parent.remove(e.root);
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
    this.G.boss = null;
    this.ui.bossWrap.style.display = 'none';
    this.ui.bossWrap.classList.remove('is-enraged');
    this.ui.nums.innerHTML = '';
  }

  _resetRun(silent) {
    const G = this.G, P = this.P, ui = this.ui, c = this.hudCache;
    this._clearEntities();
    if (this.world && this.world.vfx) this.world.vfx.flush();
    P.stacks = {};
    P.skillLv = {};
    P.skillOrder = [];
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
    P.magSize = PLAYER_DEF.magSize;
    P.ammo = P.magSize;
    P.reloading = false;
    P.reloadEnd = 0;
    if (ui.ammo) {
      ui.ammo.classList.remove('is-low', 'is-reload');
      ui.ammoNum.textContent = String(P.magSize);
      ui.ammoMax.textContent = '/ ' + P.magSize;
    }
    G.time = 0; G.kills = 0; G.dmgDealt = 0; G.dmgFlash = 0; G.shake = 0; G.recoil = 0;
    G.waveIdx = -1; G.waveTime = 0; G.waveSpawned = 0; G.waveAcc = 0;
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
    this._startWave(0, !!silent);
  }

  // ---------------------------------------------------------------------------
  // 每帧（由 Game._loop 在落失校园激活时调用）
  // ---------------------------------------------------------------------------
  frame(dt) {
    if (!this.active) return;
    const st = this.state;
    if (st === STATE.OFF || st === STATE.LOADING) return;
    const w = this.world;
    if (!w || !this.worldReady) return;

    if (st === STATE.MENU || st === STATE.READY) {
      this._updateMenuCam(dt);
      w.timeSky.update(w.zone.time, w.camera);
      this._updateSun(w.camera.position.x, w.camera.position.z);
      if (w.fogWall) w.fogWall.update(dt);
      if (w.vfx) w.vfx.update(dt, this._vfxScale());
    } else if (st === STATE.PLAYING) {
      this._updatePlayer(dt);
      if (this.state === STATE.PLAYING) this._updateWaves(dt);
      if (this.state === STATE.PLAYING) this._updateOrbit(dt);
      if (this.state === STATE.PLAYING) this._updateSkills(dt);
      if (this.state === STATE.PLAYING) this._updateWeapon(dt);
      if (this.state === STATE.PLAYING) this._updateShooting();
      if (this.state === STATE.PLAYING) this._updateBolts(dt);
      if (this.state === STATE.PLAYING) this._updateEnemies(dt);
      if (this.state === STATE.PLAYING) this._updateProjectiles(dt);
      if (this.state === STATE.PLAYING) this._updateOrbs(dt);
      this._updateDying(dt);
      if (this.state === STATE.PLAYING) { this._updateAmbient(dt); this._updateHud(dt); }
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
      if (this.G.endTimer <= 0 && !this.G.endShown) this._openEnd(true);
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
        const next = adaptScaleDecision(this._lsAdapt, fps, now, { ceil: 1, floor: ADAPT.FLOOR });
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
