// 实验沙盒 · 反应预测（容器里的药品集合 → 匹配反应规则 → 交给 chem/index.analyze 算）
// ---------------------------------------------------------------------------
// analyze() 需要完整方程式（含产物）；玩家做实验时只负责「往容器里加药品」，
// 产物由这里的规则表匹配，再交给 analyze 做配平 / 热力学 / 可行性 / 现象计算。
// 规则是无序二物质对：容器里同时存在 a 与 b 就命中（先命中先算）。
// 每条规则写「未配平」的方程即可，配平与热力学全部由引擎计算，不写死数字。
import { analyze } from './index.js';

// 规则：a、b 为数据表里的化学式（键名，不带物态后缀）；eq 的系数由引擎自动配平
const RULES = [
  // ---- 中和反应 ----
  { a: 'HCl', b: 'NaOH', eq: 'HCl + NaOH -> NaCl + H2O' },
  { a: 'H2SO4', b: 'NaOH', eq: 'H2SO4 + NaOH -> Na2SO4 + H2O' },
  // ---- 酸 + 碳酸盐 / 碳酸氢盐（放 CO2）----
  { a: 'HCl', b: 'Na2CO3', eq: 'HCl + Na2CO3 -> NaCl + H2O + CO2' },
  { a: 'HCl', b: 'NaHCO3', eq: 'HCl + NaHCO3 -> NaCl + H2O + CO2' },
  { a: 'HCl', b: 'CaCO3', eq: 'HCl + CaCO3 -> CaCl2 + H2O + CO2' },
  { a: 'H2SO4', b: 'Na2CO3', eq: 'H2SO4 + Na2CO3 -> Na2SO4 + H2O + CO2' },
  { a: 'H2SO4', b: 'NaHCO3', eq: 'H2SO4 + NaHCO3 -> Na2SO4 + H2O + CO2' },
  { a: 'H2SO4', b: 'CaCO3', eq: 'H2SO4 + CaCO3 -> CaSO4 + H2O + CO2' },
  // ---- 金属 + 酸（置换氢气）----
  { a: 'HCl', b: 'Zn', eq: 'Zn + HCl -> ZnCl2 + H2' },
  { a: 'HCl', b: 'Fe', eq: 'Fe + HCl -> FeCl2 + H2' },
  { a: 'HCl', b: 'Mg', eq: 'Mg + HCl -> MgCl2 + H2' },
  { a: 'H2SO4', b: 'Zn', eq: 'Zn + H2SO4 -> ZnSO4 + H2' },
  { a: 'H2SO4', b: 'Fe', eq: 'Fe + H2SO4 -> FeSO4 + H2' },
  // ---- 金属氧化物 + 酸 ----
  { a: 'HCl', b: 'CuO', eq: 'CuO + HCl -> CuCl2 + H2O' },
  { a: 'H2SO4', b: 'CuO', eq: 'CuO + H2SO4 -> CuSO4 + H2O' },
  // ---- 沉淀反应 ----
  { a: 'HCl', b: 'AgNO3', eq: 'HCl + AgNO3 -> AgCl + HNO3' },
  { a: 'AgNO3', b: 'NaCl', eq: 'AgNO3 + NaCl -> AgCl + NaNO3' },
  { a: 'H2SO4', b: 'BaCl2', eq: 'H2SO4 + BaCl2 -> BaSO4 + HCl' },
  { a: 'CuSO4', b: 'BaCl2', eq: 'CuSO4 + BaCl2 -> BaSO4 + CuCl2' },
  { a: 'CuSO4', b: 'NaOH', eq: 'CuSO4 + NaOH -> Cu(OH)2 + Na2SO4' },
  { a: 'FeCl3', b: 'NaOH', eq: 'FeCl3 + NaOH -> Fe(OH)3 + NaCl' },
  { a: 'Na2CO3', b: 'CaCl2', eq: 'Na2CO3 + CaCl2 -> CaCO3 + NaCl' },
  { a: 'Na2CO3', b: 'BaCl2', eq: 'Na2CO3 + BaCl2 -> BaCO3 + NaCl' },
  // ---- 金属 + 盐溶液（置换）----
  { a: 'CuSO4', b: 'Fe', eq: 'Fe + CuSO4 -> FeSO4 + Cu' },
  { a: 'CuSO4', b: 'Zn', eq: 'Zn + CuSO4 -> ZnSO4 + Cu' },
  // ---- 强氧化剂 ----
  { a: 'KMnO4', b: 'HCl', eq: 'KMnO4 + HCl -> KCl + MnCl2 + Cl2 + H2O' },
];

// 常见产物颜色（视觉：溶液变色 / 沉淀 / 金属析出）；未知物种用默认淡色
export const SPECIES_COLOR = {
  CuSO4: '#2f7fd8',
  CuCl2: '#2a9e86',
  FeSO4: '#9fd39a',
  FeCl2: '#b9dcae',
  FeCl3: '#d8a63c',
  'Cu(OH)2': '#3b86d1',
  'Fe(OH)3': '#8a4b1f',
  AgCl: '#f2f2ee',
  BaSO4: '#f4f4f0',
  CaCO3: '#efeee6',
  BaCO3: '#f0efe8',
  Cu: '#b85c2e',
  Ag: '#d9dde2',
  Zn: '#aeb6bf',
  Fe: '#6b7078',
  MnCl2: '#e8b7c8',
  Cl2: '#d8e86a',
  HNO3: '#eef4fa',
  NaCl: '#eef3f8',
  NaNO3: '#eef3f8',
  Na2SO4: '#eef3f8',
  H2O: '#cfe8ff',
  CaCl2: '#eef3f8',
  KCl: '#eef3f8',
};

/** 把方程式的产物侧拆成化学式数组：'Zn + 2HCl -> ZnCl2 + H2' → ['ZnCl2', 'H2'] */
export function parseProducts(eq) {
  const parts = String(eq).split(/->|=>|→|=/);
  if (parts.length < 2) return [];
  return parts[1].split('+').map((s) => s.trim().replace(/^\d+(\.\d+)?\s*(?=[A-Z(])/, '')).filter(Boolean);
}

/** 把方程式的反应物侧拆成化学式数组 */
export function parseReactants(eq) {
  const parts = String(eq).split(/->|=>|→|=/);
  if (parts.length < 2) return [];
  return parts[0].split('+').map((s) => s.trim().replace(/^\d+(\.\d+)?\s*(?=[A-Z(])/, '')).filter(Boolean);
}

/**
 * 在容器内药品里找一条能用的反应规则。
 * @param {string[]} formulas 容器内已有化学式（元素名称，不带系数/物态）
 * @param {object} opts analyze 的选项（T / forceFast / concentrations）
 * @returns {{ rule, equation, result } | null}
 */
export function predictReaction(formulas, opts = {}) {
  const have = new Set((formulas || []).filter(Boolean));
  if (have.size < 2) return null;
  for (const r of RULES) {
    if (r.a === r.b) continue;
    if (!have.has(r.a) || !have.has(r.b)) continue;
    let result;
    try {
      result = analyze(r.eq, opts);
    } catch (e) {
      result = { ok: false, error: String((e && e.message) || e), verdict: 'unknown' };
    }
    return { rule: r, equation: r.eq, result };
  }
  return null;
}

/** 暴露规则表（测试 / 文档用） */
export function listRules() {
  return RULES.map((r) => ({ ...r }));
}

export default { predictReaction, parseProducts, parseReactants, listRules, SPECIES_COLOR };
