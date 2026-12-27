// 落失校园 · 程序化音效（WebAudio 合成，零音频资产）
let ctx = null;
let master = null;
let noiseBuf = null;
let muted = false;

export function initAudio() {
  if (ctx) { try { ctx.resume(); } catch (e) { /* 未获手势许可时忽略 */ } return; }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.22;
    master.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.6), ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  } catch (e) { ctx = null; }
}

export function toggleMute() { muted = !muted; return muted; }

function tone(type, f0, f1, dur, vol, delay = 0) {
  if (!ctx || muted) return;
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.001, vol), t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(master);
  o.start(t); o.stop(t + dur + 0.02);
}

function noise(dur, vol, freq0, freq1, q = 1) {
  if (!ctx || muted || !noiseBuf) return;
  const t = ctx.currentTime;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = 'bandpass';
  f.Q.value = q;
  f.frequency.setValueAtTime(freq0, t);
  f.frequency.exponentialRampToValueAtTime(Math.max(40, freq1), t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f); f.connect(g); g.connect(master);
  src.start(t); src.stop(t + dur + 0.02);
}

export function sfx(name) {
  if (!ctx || muted) return;
  switch (name) {
    case 'shoot':
      tone('square', 760, 240, 0.075, 0.32);
      noise(0.05, 0.12, 1800, 600, 1.2);
      break;
    case 'hit':
      tone('triangle', 980, 620, 0.045, 0.28);
      break;
    case 'crit':
      tone('triangle', 1320, 880, 0.07, 0.36);
      break;
    case 'kill':
      tone('sine', 240, 70, 0.16, 0.4);
      noise(0.12, 0.18, 500, 160, 0.9);
      break;
    case 'hurt':
      tone('sawtooth', 160, 68, 0.2, 0.45);
      noise(0.14, 0.22, 320, 120, 0.8);
      break;
    case 'pickup':
      tone('sine', 920 + Math.random() * 180, 1500, 0.06, 0.16);
      break;
    case 'levelup':
      [523, 659, 784, 1046].forEach((f, i) => tone('triangle', f, f, 0.16, 0.3, i * 0.085));
      break;
    case 'nova':
      noise(0.42, 0.55, 1600, 90, 0.7);
      tone('sine', 180, 42, 0.4, 0.5);
      break;
    case 'boss':
      tone('sawtooth', 82, 44, 0.7, 0.45);
      noise(0.55, 0.3, 240, 70, 0.6);
      break;
    case 'wave':
      [392, 494, 587].forEach((f, i) => tone('triangle', f, f, 0.2, 0.25, i * 0.11));
      break;
    case 'win':
      [523, 659, 784, 1046, 1318].forEach((f, i) => tone('triangle', f, f, 0.26, 0.3, i * 0.12));
      break;
    case 'lose':
      [330, 262, 196, 131].forEach((f, i) => tone('sawtooth', f, f * 0.92, 0.32, 0.28, i * 0.15));
      break;
    case 'empty':
      tone('square', 180, 120, 0.05, 0.12);
      break;
    case 'volley':
      [880, 1175, 1568].forEach((f, i) => tone('triangle', f, f * 1.5, 0.1, 0.26, i * 0.05));
      noise(0.14, 0.16, 4200, 1400, 1.4);
      break;
    case 'shield':
      [392, 587, 784].forEach((f, i) => tone('sine', f, f * 1.02, 0.24, 0.3, i * 0.07));
      break;
    case 'freeze':
      tone('triangle', 1400, 320, 0.34, 0.3);
      noise(0.3, 0.2, 3600, 240, 0.6);
      break;
    default:
      break;
  }
}
