// 实验室物理引擎 · 有限体积气体网络（纯 JS，不依赖 Three.js / DOM）
// ---------------------------------------------------------------------------
// 气体不做「脚本转移」：每个容器 / 导管 / 橡胶管 / 气囊被切成沿世界竖直方向
// 排列的有限体积单元（cell），并按需通过压差边（edge）互联。
//
// 每一步求解以下真实物理过程：
//   1. 重力流 / 浮力分层：相邻上下单元密度不稳定（ρ上 > ρ下）时发生重力 current 体积交换，
//      重气体下沉、把空气顶上去；轻气体上浮、把空气压下去。稳定分层只留微弱 Fick 扩散。
//   2. 压差流：边按 Q = G·(P_a - P_b) 输运体积，携带源端口的真实摩尔分数；
//      阀门开度改变流导 G，关闭时 G = 0。
//   3. 开放边界：未密封的瓶口与 1 atm 空气按密度差与朝向交换；
//      正放口轻气体逸出，倒置口重气体沉出 —— 不写 collectMethod 特判。
//   4. 理想气体状态方程 P = nRT/V，温度来自热学模块，热胀冷缩改变压强。
//
// 单位：V L，n mol，P atm，T K，R = 0.082057 L·atm/(mol·K)，ρ g/L，长度 m。
// ---------------------------------------------------------------------------
import { formulaMw as _formulaMwUncached } from '../chem/stoich.js';
// 分子量缓存：气体网络每帧对每个气腔的每种气体反复查分子量（解析化学式字符串），
// 种类只有几十个，缓存后这一项开销归零。结果与 formulaMw 完全一致。
const _mwCache = new Map();
function formulaMw(f) {
  if (typeof f !== 'string') return _formulaMwUncached(f);
  let v = _mwCache.get(f);
  if (v === undefined) { v = _formulaMwUncached(f); _mwCache.set(f, v); }
  return v;
}
import { AIR_COMPOSITION } from '../chem/atmosphere.js';
import { T_AMBIENT, R_LATM } from '../chem/phase.js';

const G_ACCEL = 9.81;
const P_ATM = 1;
const GRAVITY_MIX_K = 0.38;   // 重力 current 混合系数
const DIFFUSIVITY = 2.0e-5;   // 分子扩散 D（m²/s，常温气体典型值）
const MAX_SUBSTEP = 0.02;     // 数值稳定上限（s）
const TINY_VOL_L = 0.02;       // 小于此容积的气腔算「管路」（导管 / 软管 / 阀门）
const TINY_PASSES = 8;         // 每个子步内，管路气腔间的边额外做几轮压差接力

/** 1 atm 空气在温度 T 下的摩尔浓度（mol/L） */
export function airMolesForVolumeL(volumeL, T = T_AMBIENT) {
  return (P_ATM * Math.max(0, volumeL)) / (R_LATM * Math.max(1, T));
}

const AIR_RATIO_SUM = AIR_COMPOSITION.reduce((s, c) => s + c.ratio, 0);

/** 用空气成分填充一个 cell 到 1 atm（归一化，避免成分表舍入误差带出 1.00002 atm） */
export function fillAir(n, volumeL, T = T_AMBIENT) {
  const total = airMolesForVolumeL(volumeL, T);
  for (const c of AIR_COMPOSITION) n[c.formula] = (n[c.formula] || 0) + total * (c.ratio / AIR_RATIO_SUM);
  return n;
}

/** 按空气成分把 volL 升空气加入 mol 表 */
function addAir(n, volumeL, T) {
  const total = airMolesForVolumeL(volumeL, T);
  for (const c of AIR_COMPOSITION) n[c.formula] = (n[c.formula] || 0) + total * (c.ratio / AIR_RATIO_SUM);
  return n;
}

/** 单个有限体积气体单元 */
export class GasCell {
  constructor({ id, compId, layer, zLo, zHi, volL, T = T_AMBIENT, n = null, air = true }) {
    this.id = id;
    this.compId = compId;
    this.layer = layer;
    this.zLo = zLo;
    this.zHi = zHi;
    this.volL = Math.max(1e-5, volL);
    this.T = T;
    this.n = n ? { ...n } : {};
    if (air && !n) fillAir(this.n, this.volL, this.T);
  }

  /** 总物质的量（mol） */
  totalMol() {
    let s = 0;
    for (const k in this.n) s += this.n[k] || 0;
    return s;
  }

  /** 压强（atm）：P = nRT/V */
  pressure() {
    return (this.totalMol() * R_LATM * this.T) / this.volL;
  }

  /** 密度（g/L）：Σ n_i·M_i / V */
  density() {
    let mass = 0;
    for (const k in this.n) {
      const mw = formulaMw(k);
      if (mw) mass += (this.n[k] || 0) * mw;
    }
    return mass / this.volL;
  }

  /** 平均摩尔质量（g/mol）： pressures 归一后的密度判据，排除压强扰动误判 */
  meanMolarMass() {
    const tot = this.totalMol();
    if (tot <= 0) return 28.97;
    let mass = 0;
    for (const k in this.n) {
      const mw = formulaMw(k);
      if (mw) mass += (this.n[k] || 0) * mw;
    }
    return mass / tot;
  }

  /** 某气体的摩尔分数 */
  moleFraction(formula) {
    const tot = this.totalMol();
    return tot > 0 ? (this.n[formula] || 0) / tot : 0;
  }

  /** 按当前组分取出体积 volL 对应的物质的量（返回移除的 mol 表） */
  takeVolume(volL) {
    const tot = this.totalMol();
    const P = this.pressure();
    if (tot <= 0 || P <= 0) return {};
    const wantMol = Math.min(tot, (P * Math.max(0, volL)) / (R_LATM * this.T));
    const frac = tot > 0 ? wantMol / tot : 0;
    const out = {};
    for (const k in this.n) {
      const v = (this.n[k] || 0) * frac;
      if (v > 0) { out[k] = v; this.n[k] -= v; }
    }
    return out;
  }

  /** 加入 mol 表 */
  addMoles(dict) {
    for (const k in dict) {
      const v = Number(dict[k]);
      if (Number.isFinite(v) && v > 0) this.n[k] = (this.n[k] || 0) + v;
    }
  }

  /** 按体积比替换成环境空气（开放边界） */
  exchangeWithAir(frac) {
    const f = Math.max(0, Math.min(0.85, frac));
    if (f <= 0) return;
    for (const k in this.n) this.n[k] *= (1 - f);
    addAir(this.n, this.volL * f, this.T);
  }
}

/**
 * 一个气腔（容器 / 导管 / 橡胶管 / 气囊 / 阀门）。
 * mouthDir: 'up' 瓶口朝上（正放）| 'down' 瓶口朝下（倒置）| 'side' 侧倾 | 'sealed' 无开放口
 * sealed=true 时忽略 mouthDir，不与空气直接交换。
 */
export class GasCompartment {
  constructor({
    id, kind = 'vessel', volumeL = 0.3, heightM = 0.1, zBottom = 0,
    layers = 6, T = T_AMBIENT, sealed = false, mouthDir = 'up',
    portZ = null, air = true, mouthAreaM2 = 0, underwater = false,
  }) {
    this.id = id;
    this.kind = kind;
    this.volumeL = Math.max(0.001, volumeL);
    this.heightM = Math.max(0.002, heightM);
    this.zBottom = zBottom;
    this.T = T;
    this.sealed = !!sealed;
    this.underwater = !!underwater; // 瓶口被水封住（倒扣在水里的集气瓶）：不与空气做开放边界交换
    this.mouthDir = mouthDir;
    this.layers = Math.max(1, Math.min(12, layers | 0));
    this.cells = [];
    const dz = this.heightM / this.layers;
    const v = this.volumeL / this.layers;
    for (let i = 0; i < this.layers; i++) {
      this.cells.push(new GasCell({
        id: `${id}:c${i}`, compId: id, layer: i,
        zLo: zBottom + i * dz, zHi: zBottom + (i + 1) * dz,
        volL: v, T, air,
      }));
    }
    this.portZ = portZ != null ? portZ
      : mouthDir === 'down' ? zBottom : mouthDir === 'up' ? zBottom + this.heightM : zBottom + this.heightM * 0.5;
    this.mouthAreaM2 = Math.max(0.00008, Number(mouthAreaM2) > 0
      ? Number(mouthAreaM2)
      : (this.volumeL * 1e-3) / Math.max(0.002, this.heightM));
  }

  /** 最接近世界高度 z 的单元 */
  cellAtZ(z) {
    let best = this.cells[0], bestD = Infinity;
    for (const c of this.cells) {
      const mid = (c.zLo + c.zHi) * 0.5;
      const d = Math.abs(mid - z);
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  }

  get portCell() { return this.cellAtZ(this.portZ); }

  /** 设置温度（热学耦合，不改变物质的量） */
  setTemperature(T) {
    if (!Number.isFinite(T) || T <= 0) return;
    this.T = T;
    for (const c of this.cells) c.T = T;
  }

  totalMol() {
    let s = 0;
    for (const c of this.cells) s += c.totalMol();
    return s;
  }

  /** 汇总整个气腔的组分（mol） */
  composition() {
    const n = {};
    for (const c of this.cells) {
      for (const k in c.n) n[k] = (n[k] || 0) + c.n[k];
    }
    return n;
  }

  /** 汇总质量（g / 化学式） */
  massByFormula() {
    const n = this.composition();
    const m = {};
    for (const k in n) {
      const mw = formulaMw(k);
      if (mw) m[k] = n[k] * mw;
    }
    return m;
  }

  /** 平均密度（g/L） */
  density() {
    let mass = 0;
    for (const c of this.cells) mass += c.density() * c.volL;
    return mass / this.volumeL;
  }

  /** 平均压强（atm） */
  pressure() {
    return (this.totalMol() * R_LATM * this.T) / this.volumeL;
  }
}

/**
 * 物理气体网络：气腔 + 压差边 + 开放空气边界。
 */
export class GasNetwork {
  constructor(opts = {}) {
    this.comps = new Map();
    this.edges = [];
    this.ambientT = opts.ambientT || T_AMBIENT;
    this.gravityK = opts.gravityK != null ? opts.gravityK : GRAVITY_MIX_K;
    this.buoyancyK = opts.buoyancyK != null ? opts.buoyancyK : 0.85;
    this.diffusivity = opts.diffusivity != null ? opts.diffusivity : DIFFUSIVITY;
    this.openK = opts.openK != null ? opts.openK : 0.6;
    this.stepCount = 0;
    this.simTime = 0;
    this.flowLog = [];          // 流动历史（聚合，最多 400 条）
    this.flowEvents = [];       // 本帧实时流动（供 3D 流向箭头/飘字读取）
    this._logBucket = new Map(); // 0.5 s 聚合桶：from|to|formula|mechanism → { mol, t }
  }

  /** 记录一次物质流动（聚合进 0.5 s 桶，避免每子步刷屏） */
  _recordFlow(fromId, toId, formula, mol, mechanism) {
    if (!(mol > 1e-6)) return; // 只记有物理意义（>1 µmol ≈ 0.024 mL）的流动，避免数值噪声刷屏
    const key = `${fromId}|${toId}|${formula}|${mechanism}`;
    const b = this._logBucket.get(key);
    if (b) { b.mol += mol; b.t = this.simTime; }
    else this._logBucket.set(key, { fromId, toId, formula, mechanism, mol, t: this.simTime });
    this.flowEvents.push({ fromId, toId, formula, mol, mechanism, t: this.simTime });
  }

  /** 取出并清空本帧实时流动事件 */
  drainFlowEvents() {
    const out = this.flowEvents;
    this.flowEvents = [];
    return out;
  }

  /** 把 0.5 s 聚合桶刷入历史（每帧调用一次） */
  flushFlowLog(maxEntries = 800) {
    for (const [key, b] of this._logBucket) {
      const mw = formulaMw(b.formula) || 1;
      this.flowLog.push({
        t: b.t, from: b.fromId, to: b.toId, formula: b.formula,
        mol: b.mol, mass: b.mol * mw, mechanism: b.mechanism,
      });
      this._logBucket.delete(key);
    }
    if (this.flowLog.length > maxEntries) this.flowLog.splice(0, this.flowLog.length - maxEntries);
    return this.flowLog;
  }

  /** 查询某容器相关的流动历史（最近 n 条） */
  flowsOf(compId, n = 40) {
    return this.flowLog
      .filter((e) => e.from === compId || e.to === compId)
      .slice(-n).reverse();
  }

  addCompartment(opts) {
    if (!opts || !opts.id) return null;
    this.removeCompartment(opts.id);
    const comp = new GasCompartment(opts);
    this.comps.set(comp.id, comp);
    return comp;
  }

  removeCompartment(id) {
    this.comps.delete(id);
    this.edges = this.edges.filter((e) => e.aComp !== id && e.bComp !== id);
  }

  get(id) { return this.comps.get(id) || null; }

  /**
   * 添加一条压差连通边。
   * a/b 为气腔 id；conductance 单位 L/(s·atm)；valveOpen/valveFlow 控制流导。
   */
  addEdge({
    a, b, conductance = 0.6, valveOpen = true, valveFlow = 1, leaky = false, id = null,
    aCell = null, bCell = null, aZ = null, bZ = null,
  }) {
    const ca = this.comps.get(a), cb = this.comps.get(b);
    if (!ca || !cb || a === b) return null;
    const e = {
      id: id || `${a}->${b}:${this.edges.length}`,
      aComp: a, bComp: b, conductance, valveOpen, valveFlow, leaky,
      aCell: typeof aCell === 'number' ? ca.cells[Math.max(0, Math.min(ca.cells.length - 1, aCell))]
        : (aZ != null ? ca.cellAtZ(aZ) : ca.portCell),
      bCell: typeof bCell === 'number' ? cb.cells[Math.max(0, Math.min(cb.cells.length - 1, bCell))]
        : (bZ != null ? cb.cellAtZ(bZ) : cb.portCell),
    };
    this.edges.push(e);
    return e;
  }

  removeEdge(id) {
    const i = this.edges.findIndex((e) => e.id === id);
    if (i < 0) return false;
    this.edges.splice(i, 1);
    return true;
  }

  clearEdges() { this.edges.length = 0; }

  /** 向气腔注入气体（mol）；z 为注入高度，默认注入反应区（容器下部），随后由浮力/重力流自行迁移 */
  inject(compId, formula, mol, z = null, T = null) {
    const comp = this.comps.get(compId);
    const mw = formulaMw(formula);
    if (!comp || !mw || !(Number(mol) > 0)) return false;
    const cell = z != null ? comp.cellAtZ(z) : comp.cells[0];
    cell.n[formula] = (cell.n[formula] || 0) + Number(mol);
    this._recordFlow('external', compId, formula, Number(mol), '气体生成/加入');
    if (T != null) comp.setTemperature(T);
    return true;
  }

  /** 从气腔抽取某气体（mol），优先从浓度最高的单元抽 */
  extract(compId, formula, mol) {
    const comp = this.comps.get(compId);
    if (!comp || !(mol > 0)) return 0;
    const sorted = comp.cells.slice().sort((a, b) => (b.n[formula] || 0) - (a.n[formula] || 0));
    let left = mol;
    for (const c of sorted) {
      if (left <= 0) break;
      const take = Math.min(left, c.n[formula] || 0);
      c.n[formula] = (c.n[formula] || 0) - take;
      left -= take;
    }
    return mol - left;
  }

  /** 同步容器温度（热学模块驱动） */
  setTemperature(compId, T) {
    const c = this.comps.get(compId);
    if (c) c.setTemperature(T);
  }

  /** 投影一个气腔的数据供 UI / 3D 渲染读取 */
  project(compId) {
    const comp = this.comps.get(compId);
    if (!comp) return null;
    const mass = comp.massByFormula();
    const n = comp.composition();
    const total = comp.totalMol();
    let airMol = 0;
    for (const c of AIR_COMPOSITION) airMol += n[c.formula] || 0;
    return {
      id: compId,
      sealed: comp.sealed,
      mouthDir: comp.mouthDir,
      volumeL: comp.volumeL,
      pressureKPa: comp.pressure() * 101.325,
      density: comp.density(),
      temperatureK: comp.T,
      mass,
      mol: n,
      airFraction: total > 0 ? airMol / total : 1,
      cells: comp.cells.map((c) => ({
        zLo: c.zLo, zHi: c.zHi, volL: c.volL, T: c.T,
        n: { ...c.n }, pressureKPa: c.pressure() * 101.325, density: c.density(),
      })),
    };
  }

  /** 单子步：垂向压强平衡 + 重力流 + 分子扩散 */
  _stepVertical(h) {
    for (const comp of this.comps.values()) {
      // 0) 声速级压强平衡（整体）：同温等体积各层总压强应立即拉平（真实时标 ~ms）。
      //    原来只在相邻两层间各搬「差值的一半」、每子步扫一遍，底层几倍大气压要十几个子步才摊开 ——
      //    敞口容器下层长期超压、导管里的气体进不来，上层却已是 1 atm 在往里吸气
      // 性能：静置的容器里各层早已等压，先用一遍只读扫描判断是否平衡，平衡就跳过整个 12 轮循环
      let settled = true;
      for (let i = 0; i < comp.cells.length - 1 && settled; i++) {
        const Plo = comp.cells[i].pressure(), Phi = comp.cells[i + 1].pressure();
        if (Math.abs(Plo - Phi) >= 1e-4 * Math.max(Plo, Phi)) settled = false;
      }
      for (let pass = 0; pass < 12 && !settled; pass++) {
        let worst = 0;
        for (let i = 0; i < comp.cells.length - 1; i++) {
          const lo = comp.cells[i], hi = comp.cells[i + 1];
          const Plo = lo.pressure(), Phi = hi.pressure();
          const dP = Plo - Phi;
          if (Math.abs(dP) < 1e-4) continue;
          worst = Math.max(worst, Math.abs(dP) / Math.max(Plo, Phi));
          const src = dP > 0 ? lo : hi, dst = dP > 0 ? hi : lo;
          const nS = src.totalMol();
          if (nS <= 1e-12) continue;
          const pMid = (Plo + Phi) * 0.5;
          const nSTarget = (pMid * src.volL) / (R_LATM * src.T);
          const moveMol = Math.max(0, Math.min(nS, nS - nSTarget)) * 0.7;
          if (moveMol <= 1e-12) continue;
          // 排开的是最轻的组分（空气被顶到上层 / 瓶口），重气留在下层 —— 这才是「重气把空气挤出去」的置换。
          // 按比例搬运动会把刚沉到底的 CO₂ 也一起搬到瓶口排掉，集气瓶永远收不满。
          // 只在「有组分与空气平均摩尔质量（28.97）相差 ≥ 8」时才分层置换（CO₂ 44、H₂ 2、NH₃ 17、Cl₂ 71…）。
          // ⚠ 不能比较组分彼此之间的摩尔质量差：空气里本来就有 Ar（40），O₂ 32 与 Ar 40 正好差 8、N₂ 28 与 Ar 差 12，
          //   以前会把 N₂ 当「轻气」不断泵到瓶口排掉 —— 静置的空集气瓶放着放着 O₂ 就从 21% 涨到 50% 以上。
          let foreign = false;
          for (const k in src.n) {
            if (!((src.n[k] || 0) > 1e-12)) continue;
            if (Math.abs((formulaMw(k) || 0) - 28.97) >= 8) { foreign = true; break; }
          }
          if (!comp.mixing && foreign) {
            let need = moveMol;
            // 搬运顺序：比空气轻的气体最先，空气组分（N₂ / O₂ / Ar / CO₂，视为一体）其次，重气最后
            const key = (f) => { const m = formulaMw(f) || 1; const d = m - 28.97; return d <= -8 ? m : (d >= 8 ? m + 1000 : 29); };
            const order = Object.keys(src.n).sort((a, b) => key(a) - key(b));
            for (const k of order) {
              if (need <= 1e-15) break;
              const take = Math.min(src.n[k] || 0, need);
              if (take <= 0) continue;
              src.n[k] -= take;
              dst.n[k] = (dst.n[k] || 0) + take;
              need -= take;
            }
            continue;
          }
          const frac = moveMol / nS;
          for (const k in src.n) {
            const d = (src.n[k] || 0) * frac;
            if (!(d > 0)) continue;
            src.n[k] -= d;
            dst.n[k] = (dst.n[k] || 0) + d;
          }
        }
        if (worst < 0.01) break;
      }
      for (let i = 0; i < comp.cells.length - 1; i++) {
        const lo = comp.cells[i], hi = comp.cells[i + 1];
        const dz = Math.max(0.001, (hi.zLo + hi.zHi) * 0.5 - (lo.zLo + lo.zHi) * 0.5);
        const A = (comp.volumeL * 1e-3) / Math.max(0.001, comp.heightM); // m²
        const Plo = lo.pressure(), Phi = hi.pressure();

        // 1) 声速级压强平衡：同温（近似）等体积两层压平 = 每层总摩尔向相等靠拢。
        //    只搬「压力差额的一半」并松弛：以前按 qL ≤ 45% 层体积的流量搬，Gv 极大时会一步过冲，
        //    把顶层灌到超压又反向搬回来 → 数值振荡，重气被搅到瓶口随排气漏光。
        const dP = Plo - Phi;
        if (Math.abs(dP) > 1e-7) {
          const src = dP > 0 ? lo : hi, dst = dP > 0 ? hi : lo;
          const nS = src.totalMol();
          const pMid = (Plo + Phi) * 0.5;
          const nSTarget = (pMid * src.volL) / (R_LATM * src.T);
          const moveMol = Math.max(0, Math.min(nS, nS - nSTarget)) * 0.5;
          if (moveMol > 1e-12 && nS > 1e-12) {
            const frac = Math.min(1, moveMol / nS);
            for (const k in src.n) {
              const d = (src.n[k] || 0) * frac;
              if (!(d > 0)) continue;
              src.n[k] -= d;
              dst.n[k] = (dst.n[k] || 0) + d;
              this._recordFlow(src.compId, dst.compId, k, d, '压强平衡');
            }
          }
        }

        // 2) 重力不稳定：上层平均摩尔质量更大（同压下密度更大）→ 重力 current 交换
        //    重气下沉、轻气上浮；用平均摩尔质量排除压强扰动造成的误判
        const mLo = lo.meanMolarMass(), mHi = hi.meanMolarMass();
        const pAvg = (Plo + Phi) * 0.5;
        const rhoLo = mLo * pAvg / (R_LATM * lo.T), rhoHi = mHi * pAvg / (R_LATM * hi.T);
        const rhoAvg = (rhoLo + rhoHi) * 0.5 || 1;
        if (mHi > mLo + 1e-4) {
          // 不稳定分层要「翻转」而不是把两层差值抹平：只互换两层组成比例（各自总摩尔不变，
          // 避免与上面的压强平衡打架——压强平衡负责每层总 mol 拉平，翻转负责把重气换到底层、
          // 轻气换到上层）。若只按差值匀给对层，结果只是平均成同一混合组成，重气会被搅到瓶口排掉。
          const loN = lo.n, hiN = hi.n;
          const loTot = lo.totalMol(), hiTot = hi.totalMol();
          if (loTot > 1e-12 && hiTot > 1e-12) {
            const loSnap = { ...loN }, hiSnap = { ...hiN };
            const kLo = loTot / hiTot, kHi = hiTot / loTot;
            for (const k in loSnap) {
              const v = loSnap[k], h = hiSnap[k] || 0;
              if (v > h + 1e-12) this._recordFlow(lo.compId, hi.compId, k, v - h, '重力对流');
              else if (h > v + 1e-12) this._recordFlow(hi.compId, lo.compId, k, h - v, '重力对流');
            }
            for (const k in loN) delete loN[k];
            for (const k in hiN) delete hiN[k];
            for (const k in hiSnap) loN[k] = hiSnap[k] * kLo;
            for (const k in loSnap) hiN[k] = loSnap[k] * kHi;
          }
        }
        const keys0 = new Set([...Object.keys(lo.n), ...Object.keys(hi.n)]);
        // 3) 组分浮力漂移：M_i 小于周围平均摩尔质量 → 相对空气上浮；大于则下沉。
        //    正在冒泡的容器（comp.mixing）里气泡剧烈搅动气相，不存在稳定分层：跳过浮力漂移，只做加强的扩散
        if (comp.mixing) {
          const gMix = (this.diffusivity * 60 * A) / dz * 1000;
          for (const k of keys0) {
            const cLo = (lo.n[k] || 0) / lo.volL, cHi = (hi.n[k] || 0) / hi.volL;
            const dmol = gMix * (cLo - cHi) * h;
            if (Math.abs(dmol) < 1e-12) continue;
            const move = Math.sign(dmol) * Math.min(Math.abs(dmol), Math.max(lo.n[k] || 0, hi.n[k] || 0) * 0.25);
            lo.n[k] = (lo.n[k] || 0) - move;
            hi.n[k] = (hi.n[k] || 0) + move;
          }
          continue;
        }
        //    这是「轻气体上浮、重气体下沉」的微观机制，不依赖脚本判定收集法。
        const mAvg = Math.max(1, (mLo + mHi) * 0.5);
        const keys = new Set([...Object.keys(lo.n), ...Object.keys(hi.n)]);
        for (const k of keys) {
          const mw = formulaMw(k);
          if (!mw) continue;
          // ⚠ 空气组分（N₂ 28 / O₂ 32 / Ar 40 / CO₂ 44 与空气均值 28.97 相差 < 8）不做浮力漂移：
          //   它们在真实空气里靠分子扩散完全混匀，以前连 N₂、O₂、Ar 也按「比层平均轻 / 重」各自漂移，
          //   而漂移速度取的是重力流量级 —— 静置的空集气瓶几秒内 Ar 沉底、N₂ 上浮，O₂ 从 21% 涨到 50%。
          //   只有与空气摩尔质量相差 ≥ 8 的气体（H₂、NH₃、CO₂、Cl₂、SO₂…）才按轻重分层
          if (Math.abs(mw - 28.97) < 8) continue;
          const dM = mw - mAvg;
          if (Math.abs(dM) < 0.05) continue;
          const driftRho = Math.abs(dM) * pAvg / (R_LATM * lo.T);
          const v = Math.sqrt((G_ACCEL * driftRho / (rhoAvg || 1)) * dz);
          const qL = Math.min(this.buoyancyK * A * v * h * 1000, Math.min(lo.volL, hi.volL) * 0.25);
          if (!(qL > 1e-9)) continue;
          const donor = dM > 0 ? hi : lo; // 重气体从上层下沉、轻气体从下层上浮
          const recv = dM > 0 ? lo : hi;
          const conc = (donor.n[k] || 0) / donor.volL; // mol/L
          const move = Math.min((donor.n[k] || 0) * 0.3, conc * qL);
          if (move > 1e-12) {
            // 等摩尔置换：重气下沉的同时把下层等量混合气换到上层，两层总摩尔不变，
            // 否则会打破压强平衡 → 下一步压强平衡又把刚沉下的重气顶回去（来回搬运、持续排气泄漏）
            donor.n[k] -= move;
            const rTot = recv.totalMol();
            if (rTot > 1e-12) {
              const fr = Math.min(1, move / rTot);
              for (const q in recv.n) {
                const dq = (recv.n[q] || 0) * fr;
                if (!(dq > 1e-12)) continue;
                recv.n[q] -= dq;
                donor.n[q] = (donor.n[q] || 0) + dq;
              }
            }
            recv.n[k] = (recv.n[k] || 0) + move;
            this._recordFlow(donor.compId, recv.compId, k, move, '浮力分层');
          }
        }
        // 4) 稳定分层也保留真实分子扩散（慢）
        const gDiff = (this.diffusivity * A) / dz * 1000; // L/s
        for (const k of keys) {
          const cLo = (lo.n[k] || 0) / lo.volL, cHi = (hi.n[k] || 0) / hi.volL;
          const dmol = gDiff * (cLo - cHi) * h;
          if (Math.abs(dmol) < 1e-12) continue;
          const move = Math.sign(dmol) * Math.min(Math.abs(dmol), Math.max(lo.n[k] || 0, hi.n[k] || 0) * 0.25);
          lo.n[k] = (lo.n[k] || 0) - move;
          hi.n[k] = (hi.n[k] || 0) + move;
        }
      }
    }
  }

  /** 单子步：按组分分压差输运（互扩散），总净流量受总压差与流导约束 */
  _stepEdges(h, tinyOnly = false) {
    for (const e of this.edges) {
      const ca = this.comps.get(e.aComp), cb = this.comps.get(e.bComp);
      if (!ca || !cb) continue;
      if (tinyOnly && !(ca.volumeL < TINY_VOL_L || cb.volumeL < TINY_VOL_L)) continue;
      let G = Number(e.conductance) || 0;
      if (e.valveOpen === false) G = 0;
      else G *= Math.max(0, Math.min(1, e.valveFlow == null ? 1 : e.valveFlow));
      if (G <= 0) continue;
      const cellA = e.aCell || ca.portCell, cellB = e.bCell || cb.portCell;
      const dP = cellA.pressure() - cellB.pressure();
      if (Math.abs(dP) < 1e-7) continue;
      // 防过冲：一次搬运不能让较小气腔的压强变化超过压差的一半。导管 / 软管是 0.006~0.008 L 的微小气腔，
      // 按容积 60% 搬运会一步把下游灌到十几倍大气压、下一步再倒灌回来 —— 气体在管子里来回振荡，净流量≈0
      const budget = Math.min(G * Math.abs(dP) * h, Math.max(cellA.volL, cellB.volL) * 0.6,
        (Math.abs(dP) / (1.1 * Math.max(1e-6, cellA.pressure(), cellB.pressure()))) * Math.min(cellA.volL, cellB.volL));
      if (!(budget > 1e-9)) continue;

      // 每个组分沿自身分压梯度流动：顶部富集的轻气被优先采进导管，而非被空气整体稀释拖走
      const keys = new Set([...Object.keys(cellA.n), ...Object.keys(cellB.n)]);
      const flows = [];
      let sumPos = 0, sumNeg = 0;
      for (const k of keys) {
        const pa = (cellA.n[k] || 0) * R_LATM * cellA.T / cellA.volL;
        const pb = (cellB.n[k] || 0) * R_LATM * cellB.T / cellB.volL;
        const q = G * (pa - pb) * h;
        if (q > 1e-10) sumPos += q;
        else if (q < -1e-10) sumNeg -= q;
        flows.push({ k, q });
      }
      const scale = Math.min(1, budget / Math.max(sumPos, sumNeg, 1e-12));
      for (const { k, q } of flows) {
        const vol = Math.abs(q) * scale;
        if (!(vol > 1e-10)) continue;
        const src = q > 0 ? cellA : cellB;
        const dst = q > 0 ? cellB : cellA;
        const mol = Math.min((src.n[k] || 0) * 0.6, (src.n[k] || 0) * vol / src.volL);
        if (mol > 1e-12) {
          src.n[k] = (src.n[k] || 0) - mol;
          dst.n[k] = (dst.n[k] || 0) + mol;
          this._recordFlow(src.compId, dst.compId, k, mol, '压差输运');
        }
      }
    }
  }

  /** 单子步：开放瓶口与 1 atm 空气按浮力（阿基米德密度差）与朝向交换 */
  _stepOpenBoundary(h) {
    const airRho = airMolesForVolumeL(1, this.ambientT) * 28.97;
    for (const comp of this.comps.values()) {
      if (comp.sealed) continue;
      // 倒扣在水里的集气瓶：瓶口被水封住，不与空气做开口交换（进气 / 排水由 LabScene 按体积排水）
      if (comp.underwater) continue;
      const cell = comp.portCell;
      const P = cell.pressure();
      const dir = comp.mouthDir;
      const A = comp.mouthAreaM2;
      // 同压下的密度差来自平均摩尔质量：M < M_air 浮力向上，M > M_air 重力向下
      const rho = cell.meanMolarMass() * P / (R_LATM * cell.T);
      const dRho = rho - airRho;
      let drive = 0;
      if (dir === 'up' && dRho < -1e-4) drive = -dRho;     // 瓶口朝上：轻气体上浮逸出
      else if (dir === 'down' && dRho > 1e-4) drive = dRho; // 瓶口朝下：重气体下沉逸出
      else if (dir === 'side') drive = Math.abs(dRho);
      const hPort = Math.max(0.01, comp.heightM / comp.layers);
      const vg = drive > 0 ? Math.sqrt((G_ACCEL * drive / airRho) * hPort) : 0;
      const qL = Math.min(cell.volL * 0.45, comp.volumeL * 0.45, this.openK * A * vg * h * 1000);
      if (qL > 1e-9) {
        const out = cell.takeVolume(qL);
        for (const k in out) {
          if (k !== 'N2' && k !== 'O2' && k !== 'Ar' && k !== 'CO2') {
            this._recordFlow(comp.id, 'air', k, out[k], '瓶口浮力逸出');
          }
        }
        addAir(cell.n, qL, this.ambientT);
        this._recordFlow('air', comp.id, 'N2', airMolesForVolumeL(qL, this.ambientT) * 0.7808, '空气补入');
      }
      // 压强差引起的直接排气 / 吸气
      if (P > P_ATM * 1.001) {
        // 排气按开口面积 × 压差 × 声速量级流速（真实时标 ~ms）；以前系数太小，进气管一快瓶子就憋到超压。
        // 最多只把瓶口单元排到 1 atm（按理想气体算出多余体积），不能超过单元自身容量 —— 否则会把瓶口单元抽成真空，
        // 下一步压强平衡又从下层抽气（含刚沉底的 CO₂）来填补，气体被「泵」出瓶口
        const qP = Math.min(cell.volL * (P - P_ATM) / P, 0.8 * A * (P - P_ATM) * h * 1000 * 60);
        if (qP > 1e-9) {
          const out = cell.takeVolume(qP);
          for (const k in out) this._recordFlow(comp.id, 'air', k, out[k], '瓶口压强排气');
        }
      } else if (P < P_ATM * 0.999) {
        const qP = Math.min(cell.volL * 0.3, 0.8 * A * (P_ATM - P) * h * 1000);
        if (qP > 1e-9) {
          addAir(cell.n, qP, this.ambientT);
          this._recordFlow('air', comp.id, 'N2', airMolesForVolumeL(qP, this.ambientT) * 0.7808, '空气吸入');
        }
      }
      // 敞口容器：超压气体只能从瓶口（最上层）流出，下层重气靠 0) 的整体压强平衡把上层空气顶出去。
      // 注意不能按各层比例「整体泄压」—— 那会把刚沉到底的 CO₂ 也直接排掉。
      // 这里只保证最上层压强不超过大气压（否则外面的气体进不来）
      { /* 占位：泄压逻辑见下方「瓶口压强排气」 */ }
    }
  }

  /** 推进物理时间 dt（秒） */
  step(dt) {
    if (!(dt > 0)) return;
    this.simTime += dt;
    const n = Math.max(1, Math.min(6, Math.ceil(dt / MAX_SUBSTEP)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this._stepVertical(h);
      this._stepEdges(h);
      // 导管 / 软管 / 阀门是 0.006~0.008 L 的微小气腔，串成管路时每个子步只能把气压「接力」一跳，
      // 多跳的管路要很久才能建立稳定流动 —— 产气实验里气体几乎到不了收集容器。
      // 微小气腔间的边多做几轮只按压差接力的子步（不涉及大容器，开销极小）
      for (let k = 0; k < TINY_PASSES && this.edges.length; k++) this._stepEdges(h, true);
      this._stepOpenBoundary(h);
    }
    this.flushFlowLog();
    this.stepCount++;
  }
}

export default { GasCell, GasCompartment, GasNetwork, airMolesForVolumeL, fillAir };
