// 职责：程序化合成短音效（无需外部音频文件）。
// - 已有：篮球进网「刷网」声；实验室：气体点燃/爆鸣、火柴划燃。
// - 全部用 WebAudio 噪声/振荡器 + 包络合成，不引外部音频资源。
// - AudioContext 必须等用户手势后才能 resume（浏览器自动播放策略）；这里懒创建 + 首次手势兜底。
// - 音量跟随设置里的 BGM 音量（0 = 静音），与 Bgm.js 共用同一个设置值。

import { getBgmVolume } from './Bgm.js';

let ctx = null;
let armed = false;

function ensureCtx() {
  if (ctx) {
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null; // 不支持 WebAudio：静默降级
  try {
    ctx = new AC();
  } catch (e) {
    return null;
  }
  return ctx;
}

// 首次手势时解锁（投篮本身是按键手势，通常已经解锁；这里兜底点击/触摸场景）
function armUnlock() {
  if (armed) return;
  armed = true;
  const kick = () => {
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
  };
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) {
    window.addEventListener(ev, kick, { passive: true });
  }
}

// 进网刷网声：短促带通噪声 + 快速衰减。
export function playNetSwish() {
  const vol = getBgmVolume();
  if (!(vol > 0)) return; // 静音设置：不发声
  const ac = ensureCtx();
  if (!ac) return;
  armUnlock();
  if (ac.state === 'suspended') ac.resume().catch(() => {});

  const dur = 0.34;
  const rate = ac.sampleRate;
  const len = Math.max(1, Math.floor(rate * dur));
  const buf = ac.createBuffer(1, len, rate);
  const data = buf.getChannelData(0);
  // 白噪声，前段稍强（球刚穿网），后段衰减
  for (let i = 0; i < len; i++) {
    const t = i / len;
    data[i] = (Math.random() * 2 - 1) * (1 - t) * (1 - t);
  }
  const src = ac.createBufferSource();
  src.buffer = buf;
  // 带通：模拟网的沙沙频段，频率从高往低扫一下更有"穿过"的感觉
  const bp = ac.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(2600, ac.currentTime);
  bp.frequency.exponentialRampToValueAtTime(900, ac.currentTime + dur);
  bp.Q.value = 0.9;
  const gain = ac.createGain();
  const peak = Math.min(0.5, 0.32 * vol * 4); // vol 默认 0.25 → 0.32
  gain.gain.setValueAtTime(0.0001, ac.currentTime);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), ac.currentTime + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur);
  src.connect(bp).connect(gain).connect(ac.destination);
  src.start();
  src.onended = () => { try { src.disconnect(); bp.disconnect(); gain.disconnect(); } catch (e) { /* 已断开 */ } };
}

// 公共前奏：静音判断 + 懒建 AudioContext + 手势解锁
function ready() {
  const vol = getBgmVolume();
  if (!(vol > 0)) return null;
  const ac = ensureCtx();
  if (!ac) return null;
  armUnlock();
  if (ac.state === 'suspended') ac.resume().catch(() => {});
  return { ac, vol };
}

// 生成一段带包络的噪声缓冲（白噪声 × 衰减曲线）
function noiseBuffer(ac, dur, decayPow) {
  const len = Math.max(1, Math.floor(ac.sampleRate * dur));
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decayPow);
  return buf;
}

// 实验室：可燃气体安静燃烧的「呼」一声（带通扫频噪声，随气体量略长）
export function playLabGasIgnite(opts = {}) {
  const r = ready();
  if (!r) return;
  const { ac, vol } = r;
  const dur = Math.max(0.22, Math.min(0.6, opts.duration || 0.4));
  const src = ac.createBufferSource();
  src.buffer = noiseBuffer(ac, dur, 1.6);
  const bp = ac.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(950, ac.currentTime);
  bp.frequency.exponentialRampToValueAtTime(260, ac.currentTime + dur);
  bp.Q.value = 0.7;
  const gain = ac.createGain();
  const peak = Math.min(0.5, 0.26 * vol * 4);
  gain.gain.setValueAtTime(0.0001, ac.currentTime);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0003, peak), ac.currentTime + 0.03);
  gain.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur);
  src.connect(bp).connect(gain).connect(ac.destination);
  src.start();
  src.onended = () => { try { src.disconnect(); bp.disconnect(); gain.disconnect(); } catch (e) { /* 已断开 */ } };
}

// 实验室：气体爆鸣 / 爆炸（低频冲击 + 下扫正弦 + 低通噪声，muffled thump）
export function playLabExplosion(strength = 1) {
  const r = ready();
  if (!r) return;
  const { ac, vol } = r;
  const k = Math.max(0.4, Math.min(1.6, Number(strength) || 1));
  const t0 = ac.currentTime;
  const peak = Math.min(0.62, 0.4 * vol * 4 * Math.min(1.25, 0.7 + k * 0.35));

  // 1) 低频下扫：冲击波主体
  const osc = ac.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(150 * Math.min(1.4, 0.8 + k * 0.3), t0);
  osc.frequency.exponentialRampToValueAtTime(38, t0 + 0.42 * k);
  const og = ac.createGain();
  og.gain.setValueAtTime(0.0001, t0);
  og.gain.exponentialRampToValueAtTime(Math.max(0.0004, peak), t0 + 0.015);
  og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.5 * k);
  osc.connect(og).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + 0.55 * k + 0.05);
  osc.onended = () => { try { osc.disconnect(); og.disconnect(); } catch (e) { /* 已断开 */ } };

  // 2) 低通噪声：爆裂的「砰」质感
  const nd = 0.55 * k;
  const nsrc = ac.createBufferSource();
  nsrc.buffer = noiseBuffer(ac, nd, 2.2);
  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(900, t0);
  lp.frequency.exponentialRampToValueAtTime(140, t0 + nd);
  const ng = ac.createGain();
  ng.gain.setValueAtTime(0.0001, t0);
  ng.gain.exponentialRampToValueAtTime(Math.max(0.0004, peak * 0.85), t0 + 0.02);
  ng.gain.exponentialRampToValueAtTime(0.0001, t0 + nd);
  nsrc.connect(lp).connect(ng).connect(ac.destination);
  nsrc.start(t0);
  nsrc.onended = () => { try { nsrc.disconnect(); lp.disconnect(); ng.disconnect(); } catch (e) { /* 已断开 */ } };
}

// 实验室：划火柴（短促高频擦刮声）
export function playLabMatchStrike() {
  const r = ready();
  if (!r) return;
  const { ac, vol } = r;
  const dur = 0.16;
  const src = ac.createBufferSource();
  src.buffer = noiseBuffer(ac, dur, 1.2);
  const hp = ac.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 2200;
  const gain = ac.createGain();
  const peak = Math.min(0.35, 0.18 * vol * 4);
  gain.gain.setValueAtTime(0.0001, ac.currentTime);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0003, peak), ac.currentTime + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur);
  src.connect(hp).connect(gain).connect(ac.destination);
  src.start();
  src.onended = () => { try { src.disconnect(); hp.disconnect(); gain.disconnect(); } catch (e) { /* 已断开 */ } };
}

// 实验室：瓶内受热膨胀顶飞橡胶塞（短促「啵」的一声）
export function playLabStopperPop() {
  const r = ready();
  if (!r) return;
  const { ac, vol } = r;
  const t0 = ac.currentTime;
  const osc = ac.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(240, t0);
  osc.frequency.exponentialRampToValueAtTime(70, t0 + 0.12);
  const gain = ac.createGain();
  const peak = Math.min(0.4, 0.22 * vol * 4);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0003, peak), t0 + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
  osc.connect(gain).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + 0.2);
  osc.onended = () => { try { osc.disconnect(); gain.disconnect(); } catch (e) { /* 已断开 */ } };
  const nd = 0.09;
  const nsrc = ac.createBufferSource();
  nsrc.buffer = noiseBuffer(ac, nd, 2);
  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 1600;
  const ng = ac.createGain();
  ng.gain.setValueAtTime(0.0001, t0);
  ng.gain.exponentialRampToValueAtTime(Math.max(0.0003, peak * 0.7), t0 + 0.006);
  ng.gain.exponentialRampToValueAtTime(0.0001, t0 + nd);
  nsrc.connect(lp).connect(ng).connect(ac.destination);
  nsrc.start(t0);
  nsrc.onended = () => { try { nsrc.disconnect(); lp.disconnect(); ng.disconnect(); } catch (e) { /* 已断开 */ } };
}
