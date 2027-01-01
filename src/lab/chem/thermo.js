// 化学引擎 · 热力学计算（纯函数，不依赖 Three.js / DOM）
// ---------------------------------------------------------------------------
// 单位约定：
//   ΔH、ΔG: kJ/mol（按配平系数、以反应进度 1 mol 计）
//   ΔS:      J/(mol·K)
//   T:       K
//   浓度:    mol/L
//   R = 8.314 J/(mol·K)
// 物质数据表通过依赖注入传入（{ [formula]: { dHf, S, E? } }），本文件不 import data.js。
// 缺数据时返回 NaN（绝不静默当成 0），调用方据 NaN 在 Verdict.reason 里说明。
// ---------------------------------------------------------------------------

export const R = 8.314;
export const T_STD = 298.15;
export const F = 96485;

/**
 * 把 reaction 里 { sp, coef } 列表归一成 [{ formula, coef }]。
 * 兼容三种写法：
 *   - { sp: { formula }, coef }        contract.js 的 Reaction 结构
 *   - { formula, coef }                极简结构
 *   - 'H2O' / ['H2O', 2]               字符串或 [式, 系数] 元组
 * @param {Array} list
 * @returns { Array<{ formula: string, coef: number }> }
 */
export function normalizeSide(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (item == null) continue;
    if (typeof item === 'string') {
      out.push({ formula: item, coef: 1 });
    } else if (Array.isArray(item)) {
      out.push({ formula: String(item[0]), coef: Number(item[1] ?? 1) });
    } else if (typeof item === 'object') {
      const sp = item.sp;
      const formula = typeof sp === 'string' ? sp : (sp && sp.formula) || item.formula;
      if (!formula) continue;
      const coef = Number(item.coef ?? 1);
      out.push({ formula: String(formula), coef: Number.isFinite(coef) ? coef : 1 });
    }
  }
  return out;
}

/** 列出反应里所有物质式（去重，反应物在前） */
export function reactionFormulas(reaction) {
  const set = new Set();
  for (const s of normalizeSide(reaction && reaction.reactants)) set.add(s.formula);
  for (const s of normalizeSide(reaction && reaction.products)) set.add(s.formula);
  return [...set];
}

/**
 * 按键查物种条目，依次尝试：原式 → 去掉状态后缀 (s)/(l)/(g)/(aq) → 去电荷 → 去结晶水。
 * @param {Object} species  { [formula]: data }
 * @param {string} formula
 * @returns { Object|undefined }
 */
export function lookupSpecies(species, formula) {
  if (!species || typeof formula !== 'string') return undefined;
  if (species[formula] != null) return species[formula];
  const base = formula.replace(/\((s|l|g|aq)\)$/i, '').trim();
  if (species[base] != null) return species[base];
  const neutral = base.replace(/\^?\d*[+-]$/, '').replace(/\^\d*[+-]$/, '');
  if (neutral && species[neutral] != null) return species[neutral];
  const noHydrate = neutral.split(/·|\.\s/)[0];
  if (noHydrate && species[noHydrate] != null) return species[noHydrate];
  return undefined;
}

/** 从物种条目取数值字段（缺或非数字 → NaN） */
function num(entry, key) {
  if (!entry) return NaN;
  const v = entry[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : NaN;
}

/**
 * Σ coef·dHf(生成物) - Σ coef·dHf(反应物)，kJ/mol。
 * 任一物质缺 ΔHf → NaN。
 * @param {Reaction} reaction
 * @param {Object} species
 * @returns {number}
 */
export function deltaH(reaction, species) {
  const products = normalizeSide(reaction && reaction.products);
  const reactants = normalizeSide(reaction && reaction.reactants);
  let sum = 0;
  for (const { formula, coef } of products) {
    const v = num(lookupSpecies(species, formula), 'dHf');
    if (Number.isNaN(v)) return NaN;
    sum += coef * v;
  }
  for (const { formula, coef } of reactants) {
    const v = num(lookupSpecies(species, formula), 'dHf');
    if (Number.isNaN(v)) return NaN;
    sum -= coef * v;
  }
  return sum;
}

/**
 * Σ coef·S(生成物) - Σ coef·S(反应物)，J/(mol·K)。
 * 任一物质缺 S → NaN。
 */
export function deltaS(reaction, species) {
  const products = normalizeSide(reaction && reaction.products);
  const reactants = normalizeSide(reaction && reaction.reactants);
  let sum = 0;
  for (const { formula, coef } of products) {
    const v = num(lookupSpecies(species, formula), 'S');
    if (Number.isNaN(v)) return NaN;
    sum += coef * v;
  }
  for (const { formula, coef } of reactants) {
    const v = num(lookupSpecies(species, formula), 'S');
    if (Number.isNaN(v)) return NaN;
    sum -= coef * v;
  }
  return sum;
}

/**
 * ΔG = ΔH - T·ΔS，kJ/mol（ΔS 单位 J，内部除 1000）。
 * T <= 0 或非有限数 → NaN（T=0 时 ΔS 项在物理上无定义；调用方应据 NaN 在 reason 里说明）。
 */
export function deltaG(reaction, species, T = T_STD) {
  if (typeof T !== 'number' || !Number.isFinite(T) || T <= 0) return NaN;
  const dH = deltaH(reaction, species);
  const dS = deltaS(reaction, species);
  if (Number.isNaN(dH) || Number.isNaN(dS)) return NaN;
  return dH - (T * dS) / 1000;
}

/**
 * K = exp(-ΔG / (R·T))，ΔG 单位 kJ/mol → 内部 ×1000 转 J。
 * T <= 0 → NaN；ΔG 非有限 → NaN；溢出时返回 Infinity / 0（Math.exp 的自然行为）。
 */
export function equilibriumConstant(reaction, species, T = T_STD) {
  if (typeof T !== 'number' || !Number.isFinite(T) || T <= 0) return NaN;
  const dG = deltaG(reaction, species, T);
  if (Number.isNaN(dG)) return NaN;
  return Math.exp(-dG * 1000 / (R * T));
}

/**
 * Q = Π[生成物]^coef / Π[反应物]^coef（浓度 mol/L，纯固体/纯液体应不在表里，缺省视为 1）。
 * @param {Reaction} reaction
 * @param {Object<string, number>} concentrations
 * @returns {number}
 */
export function reactionQuotient(reaction, concentrations) {
  const c = concentrations || {};
  let lnQ = 0;
  let counted = 0;
  for (const { formula, coef } of normalizeSide(reaction && reaction.products)) {
    const v = c[formula];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (v <= 0) return 0;
    lnQ += coef * Math.log(v);
    counted++;
  }
  for (const { formula, coef } of normalizeSide(reaction && reaction.reactants)) {
    const v = c[formula];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (v <= 0) return Infinity;
    lnQ -= coef * Math.log(v);
    counted++;
  }
  if (counted === 0) return NaN;
  return Math.exp(lnQ);
}

/**
 * Arrhenius 速率常数 k = A·exp(-Ea/(R·T))，Ea 单位 J/mol，A 单位与 k 同。
 * T <= 0 或参数非有限 → NaN。
 */
export function arrheniusRate(Ea, A, T) {
  if (typeof T !== 'number' || !Number.isFinite(T) || T <= 0) return NaN;
  if (typeof Ea !== 'number' || !Number.isFinite(Ea)) return NaN;
  if (typeof A !== 'number' || !Number.isFinite(A)) return NaN;
  return A * Math.exp(-Ea / (R * T));
}

/**
 * 缺失数据清单：返回 reaction 中缺少 dHf 或 S 的物质式列表（去重）。
 * 用于在 Verdict.reason 里写明「缺少 ΔHf 数据：XXX」。
 * @returns {string[]}
 */
export function missingThermoData(reaction, species) {
  const miss = new Set();
  for (const formula of reactionFormulas(reaction)) {
    const e = lookupSpecies(species, formula);
    if (!e) {
      miss.add(formula);
      continue;
    }
    if (Number.isNaN(num(e, 'dHf'))) miss.add(formula);
    else if (Number.isNaN(num(e, 'S'))) miss.add(formula);
  }
  return [...miss];
}

// ---------------------------------------------------------------------------
// DEFAULT_DATA：极简内置热力学表（教材标准值，298.15 K）
//   dHf: kJ/mol      S: J/(mol·K)      E: 标准电极电势 V（还原电势，只给需要做氧化还原判定的物种）
//   水合离子（aq）的 dHf 为相对值（H+ aq 取 0），S 为绝对熵。单质标准态 dHf = 0。
//   ZnCl2(aq) 取无限稀释值 -488.2（NBS Tables），使 Zn + 2HCl 量热值 ≈ -153 kJ/mol 与教材一致。
// ---------------------------------------------------------------------------
export const DEFAULT_DATA = {
  // ---- 单质（标准态）----
  'H2':   { dHf: 0,      S: 130.7, E: null, state: 'g' },
  'O2':   { dHf: 0,      S: 205.2, E: null, state: 'g' },
  'N2':   { dHf: 0,      S: 191.6, E: null, state: 'g' },
  'Cl2':  { dHf: 0,      S: 223.1, E: null, state: 'g' },
  'C':    { dHf: 0,      S: 5.7,   E: null, state: 's' },
  'Zn':   { dHf: 0,      S: 41.6,  E: null, state: 's' },
  'Cu':   { dHf: 0,      S: 33.2,  E: null, state: 's' },
  'Fe':   { dHf: 0,      S: 27.3,  E: null, state: 's' },
  'Ag':   { dHf: 0,      S: 42.6,  E: null, state: 's' },

  // ---- 氧化物 / 化合物 ----
  'H2O':  { dHf: -285.8, S: 70.0,  E: null, state: 'l' },
  'CO2':  { dHf: -393.5, S: 213.8, E: null, state: 'g' },
  'HCl':  { dHf: -167.2, S: 56.5,  E: null, state: 'aq' },
  'NaOH': { dHf: -470.1, S: 48.1,  E: null, state: 'aq' },
  'NaCl': { dHf: -407.3, S: 115.5, E: null, state: 'aq' },
  'ZnCl2':{ dHf: -488.2, S: -0.8,   E: null, state: 'aq' },
  'CuCl2':{ dHf: -205.9, S: 108.1, E: null, state: 'aq' },
  'Fe2O3':{ dHf: -824.2, S: 87.4,  E: null, state: 's' },
  'NH3':  { dHf: -45.9,  S: 192.8, E: null, state: 'g' },
  'H2SO4':{ dHf: -909.3, S: 20.1,  E: null, state: 'aq' },
  'FeCl3':{ dHf: -399.5, S: 142.3, E: null, state: 'aq' },
  'AgNO3':{ dHf: -124.4, S: 140.9, E: null, state: 'aq' },
  'AgCl': { dHf: -127.0, S: 96.2,  E: null, state: 's' },
  'CaCO3':{ dHf: -1206.9, S: 92.9, E: null, state: 's' },
  'CaCl2':{ dHf: -795.4, S: 104.6, E: null, state: 'aq' },

  // ---- 氧化还原判定用离子（dHf/S 仅供配平后整体求和，E 为标准还原电势）----
  'H^+':  { dHf: 0,      S: 0,     E: 0.00,  state: 'aq' },
  'Zn^2+':{ dHf: -153.9, S: -112.1, E: -0.76, state: 'aq' },
  'Cu^2+':{ dHf: 64.8,   S: -99.6, E:  0.34, state: 'aq' },
  'Fe^3+':{ dHf: -48.5,  S: -315.9, E:  0.77, state: 'aq' },
  'Fe^2+':{ dHf: -89.1,  S: -137.7, E: -0.44, state: 'aq' },
  'Ag^+': { dHf: 105.6,  S: 72.7,  E:  0.80, state: 'aq' },
  'NO3^-':{ dHf: -205.0, S: 146.7, E:  0.96, state: 'aq' },
  'Cl^-': { dHf: -167.2, S: 56.5,  E:  1.36,  state: 'aq' },
};

export default {
  R, T_STD, F, DEFAULT_DATA,
  normalizeSide, reactionFormulas, lookupSpecies,
  deltaH, deltaS, deltaG, equilibriumConstant, reactionQuotient, arrheniusRate,
  missingThermoData,
};
