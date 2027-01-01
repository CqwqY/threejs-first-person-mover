// 落失校园 · 程序化音效（WebAudio 合成，零音频资产）
// 分层思路：高频噪声瞬态（枪口/撞击）+ 带通扫频（腔体/风声）+ 低频重击（三角/正弦下滑）+ 卷积混响发送（楼间空间感）
// 每层都做随机音高扰动与 3ms 级起音，避免早期单一方波/三角波"哔哔"的玩具感
let ctx = null;
let master = null;
let wet = null;
let noiseBuf = null;
let muted = false;

function makeNoise(sec) {
  const len = Math.floor(ctx.sampleRate * sec);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

function makeImpulse(sec, decay) {
  const len = Math.floor(ctx.sampleRate * sec);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return buf;
}

export function initAudio() {
  if (ctx) { try { ctx.resume(); } catch (e) { /* 未获手势许可时忽略 */ } return; }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.62;
    // 总线压缩：把瞬态压实，连发不糊也不爆音
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -17;
    comp.knee.value = 16;
    comp.ratio.value = 4.5;
    comp.attack.value = 0.003;
    comp.release.value = 0.16;
    master.connect(comp);
    comp.connect(ctx.destination);
    // 短混响发送（楼梯间/食堂那种略空的空间感）
    const conv = ctx.createConvolver();
    conv.buffer = makeImpulse(1.2, 2.8);
    wet = ctx.createGain();
    wet.gain.value = 0.42;
    wet.connect(conv);
    conv.connect(master);
    noiseBuf = makeNoise(1.5);
  } catch (e) { ctx = null; }
}

export function toggleMute() { muted = !muted; return muted; }
export function isMuted() { return muted; }
export function audioBus() { return { ctx, master, wet }; }

// 噪声层：type/f0→f1 扫频 + 起音/衰减包络 + 可选声像与混响发送
function nz(o) {
  if (!ctx || muted || !noiseBuf) return;
  const t = ctx.currentTime + (o.t || 0);
  const dur = o.dur || 0.1;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = o.type || 'bandpass';
  f.Q.value = o.q != null ? o.q : 1;
  f.frequency.setValueAtTime(Math.max(20, o.f0 || 1000), t);
  if (o.f1 && o.f1 !== o.f0) f.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t + dur);
  const g = ctx.createGain();
  const atk = o.attack != null ? o.attack : 0.003;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(Math.max(0.0002, o.vol || 0.4), t + Math.min(atk, dur * 0.8));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f);
  f.connect(g);
  let node = g;
  if (ctx.createStereoPanner && o.pan) {
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, o.pan));
    g.connect(p);
    node = p;
  }
  node.connect(master);
  if (wet && o.send) {
    const s = ctx.createGain();
    s.gain.value = o.send;
    node.connect(s);
    s.connect(wet);
  }
  src.start(t, Math.random() * 1.2);
  src.stop(t + dur + 0.06);
}

// 振荡层：频率下滑 / 上升 + 可选低通 + 混响
function os(o) {
  if (!ctx || muted) return;
  const t = ctx.currentTime + (o.t || 0);
  const dur = o.dur || 0.1;
  const osc = ctx.createOscillator();
  osc.type = o.type || 'sine';
  osc.frequency.setValueAtTime(Math.max(20, o.f0), t);
  const gl = dur * (o.glide != null ? o.glide : 1);
  if (o.f1 && o.f1 !== o.f0) osc.frequency.exponentialRampToValueAtTime(Math.max(15, o.f1), t + gl);
  const g = ctx.createGain();
  const atk = o.attack != null ? o.attack : 0.004;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(Math.max(0.0002, o.vol || 0.25), t + Math.min(atk, dur * 0.8));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  let tail = osc;
  if (o.lp) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = o.lp;
    f.Q.value = 0.7;
    osc.connect(f);
    tail = f;
  }
  tail.connect(g);
  let node = g;
  if (ctx.createStereoPanner && o.pan) {
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, o.pan));
    g.connect(p);
    node = p;
  }
  node.connect(master);
  if (wet && o.send) {
    const s = ctx.createGain();
    s.gain.value = o.send;
    node.connect(s);
    s.connect(wet);
  }
  osc.start(t);
  osc.stop(t + dur + 0.06);
}

export function sfx(name, arg) {
  if (!ctx || muted) return;
  switch (name) {
    case 'shoot': {
      const j = 0.94 + Math.random() * 0.12;
      nz({ dur: 0.035, vol: 0.46, type: 'highpass', f0: 2500 * j, f1: 1300, q: 0.6, send: 0.25 });
      nz({ dur: 0.14, vol: 0.5, type: 'bandpass', f0: 1350 * j, f1: 260, q: 0.8, send: 0.45, attack: 0.002 });
      os({ type: 'triangle', f0: 200 * j, f1: 58, dur: 0.09, vol: 0.34, glide: 0.7, send: 0.12 });
      os({ type: 'sine', f0: 92, f1: 42, dur: 0.16, vol: 0.3, glide: 0.8, send: 0.2 });
      break;
    }
    case 'hit': {
      const j = 0.9 + Math.random() * 0.2;
      nz({ dur: 0.05, vol: 0.24, type: 'bandpass', f0: 1200 * j, f1: 380, q: 1.5, send: 0.12 });
      os({ type: 'sine', f0: 480 * j, f1: 240, dur: 0.05, vol: 0.14, send: 0.1 });
      break;
    }
    case 'crit': {
      const j = 0.94 + Math.random() * 0.12;
      nz({ dur: 0.06, vol: 0.28, type: 'bandpass', f0: 3000 * j, f1: 1400, q: 1.6, send: 0.18 });
      os({ type: 'triangle', f0: 1500 * j, f1: 780, dur: 0.075, vol: 0.2, send: 0.16 });
      os({ type: 'sine', f0: 2200 * j, f1: 1500, dur: 0.05, vol: 0.08, send: 0.12 });
      break;
    }
    case 'kill': {
      // 连杀音高爬升：arg.pitch 每连杀 +0.035（上限 20 连杀 ≈ 1.7 倍），越高越尖
      const k = Math.max(0.6, Math.min(2.2, (arg && arg.pitch) || 1));
      nz({ dur: 0.2, vol: 0.3, type: 'bandpass', f0: 760 * k, f1: 180 * k, q: 0.8, send: 0.4 });
      os({ type: 'sine', f0: 150 * k, f1: 46 * k, dur: 0.18, vol: 0.3, glide: 0.8, send: 0.15 });
      break;
    }
    case 'over': {
      // 雾能过载：低频下潜冲击 + 噪声长尾 + 上行和弦亮音
      nz({ dur: 0.85, vol: 0.62, type: 'lowpass', f0: 5200, f1: 90, q: 0.7, send: 0.55, attack: 0.004 });
      nz({ dur: 0.2, vol: 0.32, type: 'highpass', f0: 2600, f1: 700, q: 0.6, send: 0.35 });
      os({ type: 'sine', f0: 180, f1: 30, dur: 0.75, vol: 0.46, glide: 0.8, send: 0.3 });
      os({ type: 'sawtooth', f0: 62, f1: 28, dur: 0.6, vol: 0.2, lp: 380, send: 0.3 });
      [523, 784, 1046].forEach((f, i) => os({ type: 'triangle', f0: f, f1: f * 1.5, dur: 0.34, vol: 0.15, glide: 0.5, t: 0.03 + i * 0.045, send: 0.45 }));
      break;
    }
    case 'beat': {
      // 低血心跳：两声闷响（咚-咚），血量越低越急（间隔由调用方控制）
      const k = Math.max(0, Math.min(1, (arg && arg.hpK) || 0.3));
      const v = 0.34 - k * 0.12;
      os({ type: 'sine', f0: 88, f1: 40, dur: 0.16, vol: v, glide: 0.6, send: 0.1 });
      os({ type: 'sine', f0: 76, f1: 36, dur: 0.2, vol: v * 0.78, glide: 0.6, send: 0.08, t: 0.17 });
      nz({ dur: 0.05, vol: 0.05, type: 'lowpass', f0: 260, f1: 120, q: 0.7, send: 0.05 });
      break;
    }
    case 'dash': {
      nz({ dur: 0.16, vol: 0.24, type: 'bandpass', f0: 900, f1: 2600, q: 1.8, send: 0.18 });
      os({ type: 'sine', f0: 320, f1: 520, dur: 0.1, vol: 0.08, send: 0.15 });
      break;
    }
    case 'hurt':
      nz({ dur: 0.18, vol: 0.36, type: 'lowpass', f0: 700, f1: 180, q: 0.9, send: 0.2 });
      os({ type: 'sawtooth', f0: 135, f1: 58, dur: 0.2, vol: 0.26, lp: 520, send: 0.15 });
      os({ type: 'sine', f0: 68, f1: 44, dur: 0.22, vol: 0.24 });
      break;
    case 'pickup': {
      const base = 760 + Math.random() * 220;
      os({ type: 'sine', f0: base, f1: base * 1.9, dur: 0.09, vol: 0.12, send: 0.28, glide: 0.45 });
      os({ type: 'triangle', f0: base * 2, f1: base * 3, dur: 0.07, vol: 0.05, send: 0.3, glide: 0.4 });
      break;
    }
    case 'levelup':
      [392, 523, 659, 784].forEach((f, i) => {
        os({ type: 'triangle', f0: f, f1: f, dur: 0.4, vol: 0.16, attack: 0.012, send: 0.35, t: i * 0.09, lp: 2600 });
        os({ type: 'sine', f0: f * 2, f1: f * 2, dur: 0.3, vol: 0.06, attack: 0.02, send: 0.4, t: i * 0.09 });
      });
      break;
    case 'nova':
      nz({ dur: 0.55, vol: 0.62, type: 'lowpass', f0: 1600, f1: 70, q: 0.7, send: 0.4, attack: 0.006 });
      nz({ dur: 0.16, vol: 0.32, type: 'highpass', f0: 1800, f1: 500, q: 0.6, send: 0.3 });
      os({ type: 'sine', f0: 150, f1: 34, dur: 0.5, vol: 0.42, glide: 0.75, send: 0.2 });
      os({ type: 'triangle', f0: 78, f1: 30, dur: 0.4, vol: 0.22, glide: 0.8 });
      break;
    case 'missile':
      nz({ dur: 0.28, vol: 0.2, type: 'bandpass', f0: 700, f1: 2600, q: 2.4, send: 0.2 });
      os({ type: 'triangle', f0: 300, f1: 620, dur: 0.2, vol: 0.1, glide: 0.6, send: 0.2 });
      nz({ dur: 0.08, vol: 0.18, type: 'highpass', f0: 2200, f1: 900, q: 0.7, send: 0.15 });
      break;
    case 'boss':
      nz({ dur: 0.7, vol: 0.36, type: 'lowpass', f0: 300, f1: 60, q: 0.8, send: 0.45 });
      os({ type: 'sawtooth', f0: 84, f1: 40, dur: 0.75, vol: 0.24, lp: 320, send: 0.3 });
      break;
    case 'wave':
      [294, 392, 494].forEach((f, i) => os({ type: 'triangle', f0: f, f1: f, dur: 0.34, vol: 0.13, attack: 0.015, send: 0.4, t: i * 0.11, lp: 2200 }));
      break;
    case 'win':
      [392, 523, 659, 784, 1046].forEach((f, i) => os({ type: 'triangle', f0: f, f1: f, dur: 0.5, vol: 0.16, attack: 0.012, send: 0.45, t: i * 0.11, lp: 3200 }));
      break;
    case 'lose':
      [330, 294, 247, 196].forEach((f, i) => os({ type: 'triangle', f0: f, f1: f * 0.94, dur: 0.5, vol: 0.16, attack: 0.02, send: 0.4, t: i * 0.15, lp: 1100 }));
      break;
    case 'empty':
      nz({ dur: 0.03, vol: 0.12, type: 'highpass', f0: 2200, f1: 1400, q: 0.7, send: 0.08 });
      os({ type: 'triangle', f0: 190, f1: 140, dur: 0.045, vol: 0.07 });
      break;
    case 'volley':
      for (let i = 0; i < 5; i++) {
        nz({ dur: 0.12, vol: 0.14, type: 'bandpass', f0: 2000 + i * 380, f1: 900 + i * 140, q: 2.2, send: 0.22, t: i * 0.035, pan: (i - 2) * 0.3 });
      }
      os({ type: 'sine', f0: 880, f1: 1520, dur: 0.12, vol: 0.09, send: 0.25 });
      break;
    case 'shield':
      [330, 494, 659].forEach((f, i) => os({ type: 'sine', f0: f, f1: f * 1.01, dur: 0.55, vol: 0.14, attack: 0.03, send: 0.4, t: i * 0.07 }));
      nz({ dur: 0.35, vol: 0.1, type: 'bandpass', f0: 900, f1: 2400, q: 1.2, send: 0.35 });
      break;
    case 'freeze':
      nz({ dur: 0.4, vol: 0.22, type: 'bandpass', f0: 3400, f1: 320, q: 1.4, send: 0.35 });
      os({ type: 'sine', f0: 1500, f1: 280, dur: 0.38, vol: 0.11, send: 0.3 });
      os({ type: 'triangle', f0: 2200, f1: 760, dur: 0.22, vol: 0.06, send: 0.3, t: 0.04 });
      break;
    case 'thunder':
      nz({ dur: 0.1, vol: 0.5, type: 'highpass', f0: 3200, f1: 800, q: 0.6, send: 0.35 });
      nz({ dur: 0.6, vol: 0.55, type: 'lowpass', f0: 900, f1: 60, q: 0.8, send: 0.5, attack: 0.004 });
      os({ type: 'sine', f0: 130, f1: 36, dur: 0.5, vol: 0.4, glide: 0.7, send: 0.25 });
      break;
    case 'chain': {
      const j = 0.92 + Math.random() * 0.16;
      for (let i = 0; i < 4; i++) {
        nz({ dur: 0.06, vol: 0.24, type: 'highpass', f0: 3800 * j, f1: 1400, q: 1.2, send: 0.3, t: i * 0.04, pan: (i % 2 ? 0.35 : -0.35) });
        os({ type: 'square', f0: 1800 * j + i * 180, f1: 640, dur: 0.07, vol: 0.07, glide: 0.6, send: 0.22, t: i * 0.04, lp: 4200 });
      }
      break;
    }
    case 'meteor':
      nz({ dur: 0.55, vol: 0.22, type: 'bandpass', f0: 2800, f1: 260, q: 2.6, send: 0.35, attack: 0.12 });
      os({ type: 'sine', f0: 120, f1: 34, dur: 0.4, vol: 0.3, glide: 0.75, send: 0.25, t: 0.36 });
      break;
    case 'boom':
      nz({ dur: 0.26, vol: 0.3, type: 'lowpass', f0: 900, f1: 120, q: 0.9, send: 0.32 });
      os({ type: 'triangle', f0: 420, f1: 190, dur: 0.2, vol: 0.12, glide: 0.7, send: 0.25 });
      break;
    case 'blackhole':
      os({ type: 'sine', f0: 240, f1: 58, dur: 0.9, vol: 0.22, glide: 0.8, send: 0.4, attack: 0.04 });
      os({ type: 'sawtooth', f0: 92, f1: 48, dur: 0.85, vol: 0.12, lp: 380, send: 0.35, attack: 0.05 });
      nz({ dur: 0.7, vol: 0.16, type: 'bandpass', f0: 520, f1: 160, q: 1.8, send: 0.32, attack: 0.1 });
      break;
    case 'warn':
      os({ type: 'square', f0: 880, f1: 880, dur: 0.07, vol: 0.1, lp: 2400, send: 0.22 });
      os({ type: 'square', f0: 880, f1: 880, dur: 0.07, vol: 0.1, lp: 2400, send: 0.22, t: 0.11 });
      break;
    case 'regen':
      os({ type: 'sine', f0: 520, f1: 780, dur: 0.22, vol: 0.07, glide: 0.5, send: 0.35 });
      os({ type: 'sine', f0: 780, f1: 1040, dur: 0.2, vol: 0.05, glide: 0.5, send: 0.35, t: 0.08 });
      break;
    default:
      break;
  }
}
