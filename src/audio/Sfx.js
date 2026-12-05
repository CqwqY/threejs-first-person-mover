// 职责：程序化合成短音效（无需外部音频文件）。当前只有篮球进网的「刷网」声。
// - WebAudio：白噪声经带通滤波 + 快速衰减包络，模拟球穿过篮网的沙沙声。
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
