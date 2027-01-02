// 化学引擎 · 统一入口
// ---------------------------------------------------------------------------
// 把 parse → balance → thermo → feasibility 串成一条链，UI 层只需调一个函数。
// 全部纯函数，不依赖 Three.js / DOM。
//
// 用法：
//   import { analyze } from './src/lab/chem/index.js';
//   const r = analyze('Zn + 2HCl -> ZnCl2 + H2');
//   r.verdict        // 'feasible'
//   r.thermo.dH      // -153.8  kJ/mol
//   r.equation       // 'Zn + 2HCl -> ZnCl2 + H2'（配平后）
//   r.phenomena      // ['gas', 'exothermic']
// ---------------------------------------------------------------------------
import { parseSpecies } from './parse.js';
import { balance } from './balance.js';
import { deltaH, deltaS, deltaG, equilibriumConstant } from './thermo.js';
import { judge } from './feasibility.js';
import { catalysisFor } from './catalysis.js';
import { SPECIES_DATA, SPECIES_DATA_AQ } from './data.js';

// 默认用完整数据表（120+ 种）；thermo.js 里的 DEFAULT_DATA 只有 22 种，仅供单测和小范围自检
const DEFAULT_SPECIES = SPECIES_DATA;

/**
 * 按反应环境选数据表。
 * 同一化学式在溶液里和固态下热力学值不同（ZnCl2: aq -488.2 / s -415.05）。
 * 规则：体系里有水相（aq 物种或 H2O）→ 叠加 aq 盐表，让盐按溶液态算；否则只用基础表。
 * 这解决了「KMnO4 + HCl 在溶液里放热，却按固态算成吸热」这类物态错配。
 */
function pickSpeciesTable(reactants, products, base) {
  const sides = [...reactants, ...products];
  const hasAqueous = sides.some((f) => /\(aq\)$/i.test(f) || /^(H2O|HCl|H2SO4|HNO3|NaOH|KOH)(\(aq\))?$/i.test(f));
  if (!hasAqueous) return base;
  return { ...base, ...SPECIES_DATA_AQ };
}

/** 显式指定物态：aqueous=true 强制叠加溶液盐表，false 强制纯固/气相表；undefined 走自动判定 */
function resolveSpeciesTable(reactants, products, base, aqueous) {
  if (aqueous === false) return base;
  if (aqueous === true) return { ...base, ...SPECIES_DATA_AQ };
  return pickSpeciesTable(reactants, products, base);
}

const R = 8.314;
const T_STD = 298.15;

/** 把 'Zn + 2HCl -> ZnCl2 + H2' 拆成 { reactants: string[], products: string[] }，去掉已写的系数 */
function splitEquation(eq) {
  const parts = eq.split(/->|=>|→|=/);
  if (parts.length !== 2) throw new Error('方程式缺少 -> ：' + eq);
  // 只剥「开头 数字+大写字母/括号」这种整体系数，不动 H2O / C2H5OH 这类化学式内部的数字
  const strip = (s) => s.trim().replace(/^\d+(\.\d+)?\s*(?=[A-Z(])/, '');
  const side = (s) => s.split('+').map(strip).filter(Boolean);
  return { reactants: side(parts[0]), products: side(parts[1]) };
}

/** 物种列表 → 数据表键（剥掉 (s)/(l)/(g)/(aq) 与电荷） */
function keyOf(sp) {
  return sp.formula.replace(/\((s|l|g|aq)\)$/i, '').replace(/\^?\d*[+-]$/, '');
}

/** 由 ΔH 符号与产物种类推现象（现象是算出来的，不是查表） */
function derivePhenomena(reaction, species, dH) {
  const out = [];
  if (Number.isFinite(dH)) {
    if (dH < -50) out.push('exothermic');
    else if (dH > 50) out.push('endothermic');
  }
  const gases = new Set(['H2', 'O2', 'CO2', 'SO2', 'Cl2', 'NH3', 'N2', 'CH4', 'H2S', 'NO', 'NO2', 'HCl']);
  for (const p of reaction.products) {
    const k = keyOf(p.sp);
    const d = species[k];
    const isGas = (d && d.state === 'g') || gases.has(k);
    if (isGas && !reaction.reactants.some((r) => keyOf(r.sp) === k)) out.push('gas');
  }
  const insoluble = new Set(['AgCl', 'BaSO4', 'CaCO3', 'PbS', 'CuS', 'Fe(OH)3', 'Mg(OH)2', 'BaCO3', 'PbSO4', 'ZnS', 'Cu(OH)2', 'Fe(OH)2', 'Ag2S', 'CaSO3', 'BaSO3', 'PbCO3', 'H2SiO3', 'Al(OH)3']);
  for (const p of reaction.products) {
    if (insoluble.has(keyOf(p.sp)) && !reaction.reactants.some((r) => keyOf(r.sp) === keyOf(p.sp))) { out.push('precipitate'); break; }
  }
  if (out.indexOf('gas') >= 0 && Number.isFinite(dH) && dH < -200) out.push('vigorous');
  return out;
}

/** 现象 → 中文提示 */
export function describePhenomena(list) {
  const m = {
    exothermic: '放热，容器温度上升',
    endothermic: '吸热，容器温度下降',
    gas: '产生气体，可见气泡',
    precipitate: '生成沉淀，溶液变浑浊',
    vigorous: '反应剧烈，可能放热起雾',
    boom: '剧烈爆炸！火光四射、容器震动',
    flash: '发出耀眼强光',
    smoke: '产生大量烟 / 雾',
    heat: '剧烈放热，溶液沸腾',
    color: '溶液颜色发生变化',
  };
  return list.map((k) => m[k]).filter(Boolean);
}

/**
 * 一站式分析：方程式字符串 → 配平 + 热力学 + 可行性 + 现象
 * @param {string} eq    'Zn + 2HCl -> ZnCl2 + H2'（系数可省略，内部重新配平）
 * @param {object} opts  { T?: K, concentrations?: {formula: mol/L}, Ea?: J/mol, A?: s^-1, species?: 数据表, forceFast?: boolean }
 */
export function analyze(eq, opts = {}) {
  const T = opts.T || T_STD;
  const { reactants, products } = splitEquation(eq);
  const species = opts.species || resolveSpeciesTable(reactants, products, DEFAULT_SPECIES, opts.aqueous);
  const rx = balance(reactants, products);
  if (!rx.balanced) {
    return { ok: false, error: '无法配平：' + eq, equation: eq, verdict: 'impossible', reason: '系数无法配平，请检查化学式' };
  }
  const toSp = (x) => ({ coef: x.coef, sp: x.sp || parseSpecies(x.formula) });
  const reaction = { reactants: rx.reactants.map(toSp), products: rx.products.map(toSp) };
  const dH = deltaH(reaction, species);
  const dS = deltaS(reaction, species);
  const dG = deltaG(reaction, species, T);
  const K = equilibriumConstant(reaction, species, T);
  const cat = opts.catalysts
    ? catalysisFor(opts.catalysts, reactants)
    : (opts.catalyst && typeof opts.catalystFactor === 'number'
      ? { catalyst: opts.catalyst, factor: opts.catalystFactor, label: opts.catalyst + ' 催化' }
      : null);
  const catalystFactor = opts.catalystFactor || (cat ? cat.factor : 1);
  const v = judge(reaction, species, {
    T, concentrations: opts.concentrations, Ea: opts.Ea, A: opts.A,
    forceFast: opts.forceFast, catalystFactor,
  });
  const coef = [...reaction.reactants, ...reaction.products].map((x) => x.coef);
  const names = [...reactants, ...products];
  let balancedEq = '';
  for (let i = 0; i < names.length; i++) {
    balancedEq += (coef[i] !== 1 ? coef[i] : '') + names[i];
    balancedEq += i === reactants.length - 1 ? ' -> ' : (i < names.length - 1 ? ' + ' : '');
  }
  const phenomena = derivePhenomena(reaction, species, dH);
  return {
    ok: true,
    equation: balancedEq,
    method: rx.method,
    verdict: v.verdict,
    reason: v.reason,
    thermo: { dH, dS, dG, T, K },
    deltaE: v.deltaE,
    catalyst: cat ? cat.catalyst : null,
    catalystLabel: cat ? cat.label : null,
    catalystFactor,
    phenomena,
    phenomenaText: describePhenomena(phenomena),
    reactants: reaction.reactants.map((x) => ({ formula: keyOf(x.sp), coef: x.coef })),
    products: reaction.products.map((x) => ({ formula: keyOf(x.sp), coef: x.coef })),
  };
}
