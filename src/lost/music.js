// 落失校园 · 背景音乐（WebAudio 实时合成，零音频资产）
// 风格：紧张向 —— 快速低音脉冲 + 切分和弦刺击 + 高音装饰
// 调度：16 分音符网格，setInterval 40ms 驱动，向前看 0.12s；Boss 波切换到更急促的 pattern
// 与 audio.js 共用 master / wet 总线（通过 initMusic 注入），静音时整体不发声
let ctx = null;
let master = null;
let wet = null;
let muted = false;
let on = false;
let gain = null;
let timer = null;
let nextT = 0;
let step = 0;
let mode = 'calm';            // calm | boss
let intensity = 0;            // 0-1：随波次/血量渐强（加厚配器）

const BPM = 150;
const STEP = 60 / BPM / 4;    // 0.1s
const BASS = [55, 55, 65.4, 55, 73.4, 55, 65.4, 49];         // A 根音 + 半音邻音
const ROOTS = [220, 261.6, 277.2, 246.9, 196];              // Am / C / Ab / Bb / G
const HI = [880, 987.8, 1046.5, 1174.7, 1318.5];            // 小调五声
// 记谱：16 步一循环。b = 低音脉冲，s = 和弦刺击，h = 高音装饰
const SEQ = {
  calm: { bass: 'bbb.bbb.bbb.bbb.', stac: '..s...s...s...s.', hi: 'h.......h.......' },
  boss: { bass: 'b.b.b.b.b.b.b.b.', stac: 's.ss.ss.s.ss.ss.', hi: 'h.h.h.h.h.h.h.h.' },
};

function note(t, freq, dur, vol, type, lp, send) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(Math.max(20, freq), t);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  let tail = o;
  if (lp) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = lp; f.Q.value = 1.1;
    o.connect(f); tail = f;
  }
  tail.connect(g);
  g.connect(gain);
  if (wet && send) { const s = ctx.createGain(); s.gain.value = send; g.connect(s); s.connect(wet); }
  o.start(t); o.stop(t + dur + 0.05);
}

function tick() {
  if (!on || !ctx) return;
  const ahead = ctx.currentTime + 0.12;
  while (nextT < ahead) {
    const t = nextT;
    const i = step % 16;
    const bar = Math.floor(step / 16);
    const seq = SEQ[mode] || SEQ.calm;
    if (seq.bass[i] === 'b') note(t, BASS[i % BASS.length], 0.2, 0.2, 'square', 520, 0.05);
    if (seq.stac[i] === 's') {
      const root = ROOTS[bar % ROOTS.length];
      for (const sm of [0, 3, 7]) note(t, root * Math.pow(2, sm / 12), 0.14, 0.035, 'sawtooth', 1700, 0.18);
    }
    if (seq.hi[i] === 'h') note(t, HI[(i * 7 + bar) % HI.length], 0.1, 0.03, 'sine', 0, 0.45);
    // 强度 ≥ 0.5：加入 16 分音符踩镲（噪声），让场面更急
    if (intensity >= 0.5 && i % 2 === 0) hat(t, 0.03);
    nextT += STEP;
    step++;
  }
}

let noiseBuf = null;
function hat(t, vol) {
  if (!noiseBuf) {
    const len = Math.floor(ctx.sampleRate * 0.1);
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = 'highpass'; f.frequency.value = 6000;
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
  src.connect(f); f.connect(g); g.connect(gain);
  src.start(t); src.stop(t + 0.06);
}

export function initMusic(shared) {
  ctx = shared.ctx; master = shared.master; wet = shared.wet;
  if (!gain && ctx) {
    gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(master);
  }
}

export function musicStart(m) {
  if (!ctx) return;
  mode = m || mode || 'calm';
  on = true;
  nextT = ctx.currentTime + 0.06;
  step = 0;
  intensity = 0;
  if (!timer) timer = setInterval(tick, 40);
  if (gain) gain.gain.setTargetAtTime(muted ? 0 : 0.5, ctx.currentTime, 0.4);
}

export function musicMode(m) {
  if (!on || mode === m) return;
  mode = m;
}

export function musicIntensity(v) {
  intensity = Math.max(0, Math.min(1, +v || 0));
}

export function musicStop() {
  on = false;
  if (gain && ctx) gain.gain.setTargetAtTime(0, ctx.currentTime, 0.25);
  if (timer) { clearInterval(timer); timer = null; }
}

export function musicMute(m) {
  muted = !!m;
  if (gain && ctx) gain.gain.setTargetAtTime((muted || !on) ? 0 : 0.5, ctx.currentTime, 0.1);
}
