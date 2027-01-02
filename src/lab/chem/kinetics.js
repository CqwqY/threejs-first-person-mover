// 化学引擎 · 真实反应动力学（纯 ES module，无 DOM / Three 依赖）
// ---------------------------------------------------------------------------
// 取代「按现象类型查表给动画秒数」：
//   k(T) = A · exp(-Ea_eff / (R·T))            Arrhenius
//   Ea_eff = max(Ea_diff, Ea - R·T_ref·ln(f))  催化剂降低活化能（仅改动力学，不改 ΔG / K）
//   v = k(T) · c_ref · Π (c_i / c_ref)^{n_i} · max(0, 1 - Q/K)
//   dξ/dt = v · V                               反应进度按质量作用定律积分
// 固体与纯液体活度取 1；气体与溶液计入浓度。
// ---------------------------------------------------------------------------

import { formulaMw } from './stoich.js';
import { SPECIES_DATA } from './data.js';
import { CATALYSTS } from './catalysis.js';

export const R_GAS = 8.314462618;
export const T_REF = 298.15;
export const C_REF = 1.0;          // mol/L，标准浓度（用于无量纲归一化，使 A 对各级数同单位 s^-1）
export const K_DIFFUSION = 1e10;   // s^-1，扩散控制上限
export const Ea_DIFFUSION = 8000;  // J/mol，扩散控制表观活化能下限
export const MAX_SUBSTEP = 0.02;   // s

/**
 * 经验动力学类别（按反应物/产物化学特征分类，绝不按现象类型给时长）。
 * logA 已在 T_REF、c=1 mol/L 下标定，使常见反应落在 0.1 ~ 25 s 的可观察窗口。
 */
export const KINETIC_CLASSES = Object.freeze({
  ionic:          Object.freeze({ Ea: 20000,  logA: 3.50,  order: 2, label: '离子反应' }),
  metal_acid:     Object.freeze({ Ea: 45000,  logA: 7.58,  order: 1, label: '金属与酸' }),
  decomposition:  Object.freeze({ Ea: 75000,  logA: 12.30, order: 1, label: '分解反应' }),
  combustion:     Object.freeze({ Ea: 150000, logA: 24.95, order: 2, label: '气体燃烧' }),
  redox:          Object.freeze({ Ea: 55000,  logA: 9.10,  order: 2, label: '氧化还原' }),
  explosive:      Object.freeze({ Ea: 40000,  logA: 7.90,  order: 2, label: '爆炸反应' }),
});

const ACIDS = new Set(['HCl', 'H2SO4', 'HNO3', 'CH3COOH', 'H3PO4']);
const METALS = new Set(['Zn', 'Fe', 'Mg', 'Al', 'Cu', 'Na', 'K', 'Ca', 'Li', 'Ba', 'Sn', 'Pb', 'Ni', 'Cr', 'Ag']);
const GASES = new Set(['H2', 'O2', 'N2', 'Cl2', 'CO', 'CO2', 'NO', 'NO2', 'SO2', 'NH3', 'CH4', 'H2S', 'HCl', 'C2H4', 'Br2', 'I2']);
const IONS = /^[A-Za-z0-9()]+\^?\d*[+-]$/;
const OXIDIZERS = new Set(['O2', 'Cl2', 'KMnO4', 'KClO3', 'H2O2', 'HNO3', 'Br2', 'MnO2']);

const PURE_LIQUIDS = new Set(['H2O', 'CCl4', 'CH3COOH', 'Br2', 'Hg', 'CH3CH2OH']);

/** 物种在反应动力学中的有效相态：固体 / 纯液体活度 = 1；优先按容器内实际 kind 判定 */
export function activityPhase(formula, kind = null) {
  const f = String(formula || '').replace(/\((s|l|g|aq)\)$/i, '');
  if (kind === 'gas' || (kind == null && (GASES.has(f) || (SPECIES_DATA[f] && SPECIES_DATA[f].state === 'g')))) return 'gas';
  if (kind === 'solid' || (kind == null && SPECIES_DATA[f] && SPECIES_DATA[f].state === 's')) return 'solid';
  if (kind === 'liquid') return PURE_LIQUIDS.has(f) ? 'pure_liquid' : 'aq';
  if (IONS.test(String(formula || ''))) return 'aq';
  if (PURE_LIQUIDS.has(f)) return 'pure_liquid';
  const d = SPECIES_DATA[f];
  if (d && d.state === 'aq') return 'aq';
  if (d && d.state === 'l') return 'pure_liquid';
  return 'solid';
}

/** 按化学特征给反应分类，返回 { kind, Ea, A, order, label } */
export function classifyReaction(eq, opts = {}) {
  const [left = '', right = ''] = String(eq || '').split(/->|=>|→|=/);
  const rList = left.split('+').map((s) => s.trim().replace(/^\d+(?:\.\d+)?\s*/, '')).filter(Boolean);
  const pList = right.split('+').map((s) => s.trim().replace(/^\d+(?:\.\d+)?\s*/, '')).filter(Boolean);
  const fx = Array.isArray(opts.fx) ? opts.fx : [];
  const phaseOf = opts.phaseOf || (() => null);
  const ph = (f, i) => phaseOf(f, i) || activityPhase(f);
  const hasBoom = fx.includes('boom') || fx.includes('flash');
  const hasMetal = rList.some((f) => METALS.has(f));
  const hasAcid = rList.some((f) => ACIDS.has(f));
  const gasElements = rList.filter((f) => GASES.has(f));
  const hasOxidizer = rList.some((f) => OXIDIZERS.has(f));
  const ionic = rList.every((f, i) => ph(f, i) === 'aq' || f === 'H2O');

  let kind = 'redox';
  if (hasBoom) kind = 'explosive';
  else if (hasMetal && hasAcid) kind = 'metal_acid';
  else if (gasElements.length >= 2 && hasOxidizer) kind = 'combustion';
  else if (rList.length === 1 && pList.length >= 2) kind = 'decomposition';
  else if (ionic) kind = 'ionic';

  const c = KINETIC_CLASSES[kind];
  // 点燃 / 加热具备越过活化能的外源能量：燃烧类按火焰温度提供有效活化
  const Ea = opts.ignited && kind === 'combustion' ? 70000 : c.Ea;
  return { kind, Ea, A: Math.pow(10, c.logA), order: c.order, label: c.label };
}

/** 催化剂降低活化能：参考温度下恰好等于 factor 倍加速 */
export function catalystDeltaEa(factor, T = T_REF) {
  if (!(Number(factor) > 1)) return 0;
  return R_GAS * T * Math.log(Number(factor));
}

/** 催化剂倍率（由 hit.result.catalyst 查表，兼容自定义传入） */
export function catalystFactorOf(result) {
  if (!result) return 1;
  if (Number(result.catalystFactor) > 1) return Number(result.catalystFactor);
  const cat = result.catalyst;
  if (cat && CATALYSTS[cat]) return CATALYSTS[cat].factor;
  if (typeof result.catalystLabel === 'string' && result.catalystLabel.includes('催化')) return 10;
  return 1;
}

/** Arrhenius 速率常数；催化通过降低 Ea_eff 表达（扩散控制上限） */
export function arrheniusK(Ea, A, T = T_REF, opts = {}) {
  const factor = Number(opts.catalystFactor) > 1 ? Number(opts.catalystFactor) : 1;
  const TK = Number(T) > 0 ? Number(T) : T_REF;
  const dEa = catalystDeltaEa(factor, T_REF);
  const EaEff = Math.max(Ea_DIFFUSION, Number(Ea) - dEa);
  const k = Number(A) * Math.exp(-EaEff / (R_GAS * TK));
  return Math.min(K_DIFFUSION, Math.max(0, k));
}

/** 按当前浓度算浓度商 Q（固 / 纯液活度 = 1） */
export function reactionQuotient(state) {
  let lnQ = 0;
  for (const p of state.products) {
    if (p.activity === 'solid' || p.activity === 'pure_liquid') continue;
    lnQ += p.coeff * Math.log(Math.max(1e-12, (state.productConc[p.formula] || 0) / C_REF));
  }
  for (const r of state.reactants) {
    if (r.activity === 'solid' || r.activity === 'pure_liquid') continue;
    lnQ -= r.coeff * Math.log(Math.max(1e-12, (state.conc[r.formula] || 0) / C_REF));
  }
  return Math.exp(lnQ);
}

/** 当前净反应速率 v（mol/(L·s)） */
export function reactionRate(state, opts = {}) {
  if (!state || state.done) return 0;
  const T = opts.T != null ? opts.T : state.T;
  const k = arrheniusK(state.Ea, state.A, T, { catalystFactor: state.catalystFactor });
  let product = 1;
  for (const r of state.reactants) {
    const order = r.activity === 'solid' || r.activity === 'pure_liquid' ? 0 : r.order;
    if (!order) continue; // 固体 / 纯液体活度恒为 1，不进浓度幂次
    const c = Math.max(0, state.conc[r.formula] || 0) / C_REF;
    product *= Math.pow(c, order);
  }
  // 平衡驱动：开放体系 / K 极大视为不可逆
  let drive = 1;
  if (Number.isFinite(state.K) && state.K > 0 && state.K < 1e12 && !state.openSystem) {
    const Q = reactionQuotient(state);
    drive = Math.max(0, 1 - Q / state.K);
  }
  return k * C_REF * product * drive;
}

/**
 * 初始化一次反应的动力学状态。
 * @param {object} item      容器（提供 contents / temperatureK / name）
 * @param {object} hit       predictReaction / analyze 命中结果
 * @param {object} stoich    computeStoich(reactants, eq) 结果
 * @param {object} opts      { volumeL?: 容器容积, liquidVolumeL?: 液相体积, fx?: [], ignited?: boolean }
 */
export function initKinetics(item, hit, stoich, opts = {}) {
  const eq = hit && hit.result && hit.result.equation;
  if (!eq || !stoich || !(stoich.extent > 0)) return null;
  // 按容器实际内容物相态判定活度（数据表给的是标准态，水溶液中的盐应作 aq 而非固体）
  const kindBy = new Map();
  for (const c of (item && Array.isArray(item.contents) ? item.contents : [])) {
    if (c && c.formula && c.kind && !kindBy.has(c.formula)) kindBy.set(c.formula, c.kind);
  }
  const phaseOf = (f) => activityPhase(f, kindBy.get(f) || null);
  const cls = classifyReaction(eq, {
    fx: (hit.rule && hit.rule.fx) || (hit.result && hit.result.phenomena) || [],
    ignited: !!opts.ignited,
    phaseOf,
  });
  const result = hit.result || {};
  const catalystFactor = catalystFactorOf(result);
  const thermo = result.thermo || {};
  const dH = Number.isFinite(thermo.dH) ? thermo.dH : NaN;
  const K = Number.isFinite(thermo.K) ? thermo.K : NaN;
  const T = Number(item && item.temperatureK) > 0 ? Number(item.temperatureK) : T_REF;

  // 反应体系体积：优先液相体积（g ≈ mL），纯气相用容器容积，最小 0.02 L
  const liquidMass = (item && Array.isArray(item.contents)
    ? item.contents.filter((c) => c && c.kind === 'liquid').reduce((s, c) => s + (Number(c.mass) || 0), 0)
    : 0);
  const V = Math.max(0.02, Number(opts.liquidVolumeL) > 0
    ? Number(opts.liquidVolumeL)
    : (liquidMass > 0 ? liquidMass / 1000 : (Number(opts.volumeL) > 0 ? Number(opts.volumeL) : 0.05)));

  // 反应级数：固体/纯液体活度 1（order=0），其余按化学计量分配类别总级数
  const active = stoich.reactants.filter((r) => r.coeff > 0 && r.mol > 0
    && phaseOf(r.formula) !== 'solid' && phaseOf(r.formula) !== 'pure_liquid');
  const orderSum = active.length ? active.reduce((s, r) => s + r.coeff, 0) : 1;
  const reactants = stoich.reactants.map((r) => {
    const act = phaseOf(r.formula);
    return {
      formula: r.formula, coeff: r.coeff, mol0: r.mol,
      activity: act,
      order: (act === 'solid' || act === 'pure_liquid') ? 0 : cls.order * (r.coeff / orderSum),
    };
  });
  const products = stoich.products.map((p) => ({
    formula: p.formula, coeff: p.coeff,
    activity: phaseOf(p.formula),
    mw: formulaMw(p.formula) || p.mw || null,
  }));

  const conc = {}, productConc = {};
  for (const r of reactants) conc[r.formula] = r.mol0 / V;
  for (const p of products) productConc[p.formula] = 0;

  // 开放体系：产物有气体逸出时标准平衡常数不适用（密闭气路仍受 K 限制）
  const openSystem = products.some((p) => p.activity === 'gas') && !opts.sealed;

  return {
    eq, kind: cls.kind, label: cls.label,
    Ea: cls.Ea, A: cls.A, catalystFactor, catalyst: result.catalyst || null,
    T, V, K, dH, openSystem,
    extent: 0, extentMax: stoich.extent,
    reactants, products, conc, productConc,
    done: false,
    k0: arrheniusK(cls.Ea, cls.A, T, { catalystFactor }),
  };
}

/**
 * 推进动力学 dt 秒，返回 { dξ, extent, progress, rate, done, heatJ, gasDelta }。
 * 逐子步积分，保证浓度与反应热同步演化；温度由调用方（_updateThermal）实时回传。
 */
export function stepKinetics(state, dt, opts = {}) {
  if (!state || state.done || !(dt > 0)) {
    return { dξ: 0, extent: state ? state.extent : 0, progress: 0, rate: 0, done: !!(state && state.done), heatJ: 0, gasDelta: {} };
  }
  const frame = Math.min(0.2, Math.max(0, Number(dt) || 0));
  const n = Math.max(1, Math.ceil(frame / MAX_SUBSTEP));
  const h = frame / n;
  let dξTotal = 0;
  let heatJ = 0;
  const gasDelta = {};
  let rate = 0;

  for (let s = 0; s < n; s++) {
    const T = opts.T != null ? opts.T : state.T;
    state.T = T;
    rate = reactionRate(state, { T });
    const remaining = Math.max(0, state.extentMax - state.extent);
    let dξ = Math.min(rate * state.V * h, remaining);
    if (!(dξ > 1e-14)) { state.done = true; break; }
    state.extent += dξ;
    dξTotal += dξ;
    for (const r of state.reactants) {
      state.conc[r.formula] = Math.max(0, (r.mol0 - r.coeff * state.extent) / state.V);
    }
    for (const p of state.products) {
      state.productConc[p.formula] = (state.productConc[p.formula] || 0) + p.coeff * dξ / state.V;
      if (p.activity === 'gas') gasDelta[p.formula] = (gasDelta[p.formula] || 0) + p.coeff * dξ;
    }
    if (Number.isFinite(state.dH)) heatJ += -state.dH * 1000 * dξ;
    if (state.extent >= state.extentMax * (1 - 1e-6) || rate < 1e-9) { state.done = true; break; }
  }
  return {
    dξ: dξTotal,
    extent: state.extent,
    progress: state.extentMax > 0 ? Math.min(1, state.extent / state.extentMax) : 1,
    rate,
    done: state.done,
    heatJ,
    gasDelta,
  };
}

/** 给 UI 的预估完成时间（仅显示，不驱动进度） */
export function estimateDuration(state, T = state.T) {
  if (!state || !(state.extentMax > 0)) return 0;
  const k = arrheniusK(state.Ea, state.A, T, { catalystFactor: state.catalystFactor });
  const v0 = reactionRate(state, { T });
  if (!(v0 > 1e-12)) return Infinity;
  return state.extentMax / (v0 * state.V);
}

export default {
  R_GAS, T_REF, C_REF, KINETIC_CLASSES,
  activityPhase, classifyReaction, catalystDeltaEa, catalystFactorOf,
  arrheniusK, reactionQuotient, reactionRate, initKinetics, stepKinetics, estimateDuration,
};
