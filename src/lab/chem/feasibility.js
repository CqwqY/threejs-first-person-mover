// 化学引擎 · 反应可行性四级判定（纯函数，不依赖 Three.js / DOM）
// ---------------------------------------------------------------------------
// 四级：impossible（热力学/电化学不允许）→ slow（动力学极慢）→ feasible（可反应）→ equilibrium（已达平衡/逆向）
// 判定顺序与每一步的 reason 都写进 Verdict，给玩家看。
// 物种数据表通过依赖注入传入（{ [formula]: { dHf, S, E?, state? } }），本文件不 import data.js。
// ---------------------------------------------------------------------------

import {
  R, T_STD, F,
  normalizeSide, reactionFormulas, lookupSpecies,
  deltaH, deltaS, deltaG, equilibriumConstant, reactionQuotient, arrheniusRate,
  missingThermoData,
} from './thermo.js';

/** 单质 → 对应水合离子 的配对表（用于由单质推氧化数变化与电子数 n） */
const ELEMENT_ION = {
  'Zn': { ion: 'Zn^2+', n: 2 },
  'Cu': { ion: 'Cu^2+', n: 2 },
  'Fe': { ion: 'Fe^2+', n: 2 },
  'Ag': { ion: 'Ag^+',   n: 1 },
  'H2': { ion: 'H^+',    n: 1 },   // 每个H原子1e-，系数2时 n=2（下面按原子数算）
  'Cl2': { ion: 'Cl^-',  n: 1 },
  'O2': { ion: null,     n: 2 },   // O2/H2O 电对数据不在默认表里，只用于氧化数判定
  'N2': { ion: null,     n: 3 },
};

/** 是否单质（只含一种元素，且无电荷）。不依赖 parse.js：用极简正则判化学式。 */
export function isElementalFormula(formula) {
  if (typeof formula !== 'string') return false;
  const f = formula.replace(/\((s|l|g|aq)\)$/i, '').trim();
  if (!f) return false;
  if (/[+\-]/.test(f)) return false;
  const m = /^([A-Z][a-z]?)(\d*)$/.exec(f);
  return !!m;
}

/** 单质元素符号（H2 → H），非单质返回 null */
export function elementalSymbol(formula) {
  if (!isElementalFormula(formula)) return null;
  return /^([A-Z][a-z]?)/.exec(formula)[1];
}

/** 物质是否带电荷（式里含 ^2- / ^+ / 3- 等后缀） */
export function isCharged(formula) {
  return typeof formula === 'string' && /\^?\d*[+-]$/.test(formula.replace(/\((aq)\)$/i, ''));
}

/** 数据表里的状态（s/l/g/aq），缺省按单质气体规则猜测 */
function stateOf(species, formula) {
  const e = lookupSpecies(species, formula);
  if (e && typeof e.state === 'string') return e.state;
  return null;
}

/**
 * 氧化还原信息收集。
 * 规则：反应物侧有单质 X（被氧化）且数据表里能找到 X 的离子电对；或反应物侧有带电离子且产物侧出现单质。
 * 返回 null 表示不按氧化还原处理（非氧化还原，或数据不足以算 ΔE）。
 * @returns { null | { oxidant: string, reductant: string, n: number, Eox: number, Ered: number, dE: number } }
 */
export function redoxInfo(reaction, species) {
  const reactants = normalizeSide(reaction && reaction.reactants);
  const products = normalizeSide(reaction && reaction.products);
  if (!reactants.length || !products.length) return null;

  // 被氧化的单质：在反应物侧
  let oxidized = null;
  let nElec = 0;
  for (const { formula, coef } of reactants) {
    const sym = elementalSymbol(formula);
    if (!sym) continue;
    const ionKey = formula.replace(/\(s\)$/i, '').replace(/\(g\)$/i, '').trim();
    const pair = ELEMENT_ION[ionKey] || ELEMENT_ION[sym];
    if (!pair || !pair.ion) continue;
    const ionEntry = lookupSpecies(species, pair.ion);
    const Eion = ionEntry && typeof ionEntry.E === 'number' ? ionEntry.E : NaN;
    if (Number.isNaN(Eion)) continue;
    oxidized = { formula, ion: pair.ion, E: Eion, perAtom: pair.n, coef };
    break;
  }

  // 被还原的氧化剂：反应物侧带电离子，或数据表里有 E 且不是单质对应的离子
  let reduced = null;
  for (const { formula, coef } of reactants) {
    if (!isCharged(formula)) continue;
    if (oxidized && formula === oxidized.ion) continue;
    const e = lookupSpecies(species, formula);
    if (!e || typeof e.E !== 'number') continue;
    reduced = { formula, E: e.E, coef };
    break;
  }

  // 兜底：若反应物里有 HCl/H2SO4 这类强酸（提供 H+），且反应物有金属单质，氧化剂视为 H+
  if (!reduced && oxidized) {
    const hasAcid = reactants.some(({ formula }) => /^(HCl|H2SO4|HNO3)(\(aq\))?$/i.test(formula));
    if (hasAcid) {
      const h = lookupSpecies(species, 'H^+');
      if (h && typeof h.E === 'number') reduced = { formula: 'H^+', E: h.E, coef: 1 };
    }
  }

  if (!oxidized || !reduced) return null;

  // 电子数：按被氧化单质的原子个数 × 每个原子失电子数（H2 系数 1 → 2 个 H → n=2）
  const atomsPerFormula = (symbol => {
    const m = new RegExp('^' + symbol + '(\\d*)$').exec(oxidized.formula.replace(/\((s|l|g)\)$/i, ''));
    return m && m[1] ? Number(m[1]) : 1;
  })(elementalSymbol(oxidized.formula));
  nElec = oxidized.coef * atomsPerFormula * oxidized.perAtom;
  if (!Number.isFinite(nElec) || nElec <= 0) nElec = oxidized.perAtom;

  const dE = reduced.E - oxidized.E;
  return {
    oxidant: reduced.formula, Eox: reduced.E,
    reductant: oxidized.formula, Ered: oxidized.E,
    n: nElec, dE,
  };
}

/**
 * 物理直觉规则（写进注释）：
 *   若反应物全是气体单质，且其中含强氧化性双原子分子（O2 / Cl2 / F2 / Br2），
 *   产物又是化合物，则 ΔG 往往很负，但常温无催化剂时活化能极高（键能大、需三体碰撞），k 极小。
 *   典型：2H2 + O2 → 2H2O，H2 + Cl2 → 2HCl。
 *   游戏里默认判为 slow，除非 opts.forceFast（已点燃/加催化剂）。
 *
 *   注意：N2 + 3H2 → 2NH3 虽然常温也慢，但 contract 把它列为 feasible（条件依赖：低 Q 正向），
 *   且它的慢源于 N≡N 三键而非"氧化剂+单质"的燃烧直觉，这里不纳入本规则，走 ΔG/Q 路径。
 * @returns { boolean }
 */
export function isGasElementCombo(reaction, species) {
  const reactants = normalizeSide(reaction && reaction.reactants);
  const products = normalizeSide(reaction && reaction.products);
  if (!reactants.length || !products.length) return false;
  const STRONG_OXIDIZERS = /^(O2|Cl2|F2|Br2)(\(g\))?$/;
  const hasStrongOxidizer = reactants.some(({ formula }) => STRONG_OXIDIZERS.test(formula));
  if (!hasStrongOxidizer) return false;
  const allGasElement = reactants.every(({ formula }) => {
    if (!isElementalFormula(formula)) return false;
    const st = stateOf(species, formula);
    if (st) return st === 'g';
    return /^(H2|O2|N2|Cl2|F2|Br2|He|Ne|Ar)$/.test(formula);
  });
  if (!allGasElement) return false;
  return products.every(({ formula }) => !isElementalFormula(formula));
}

/**
 * 开放体系判定：产物侧出现「反应物侧没有的气体」= 气体逸出敞开容器。
 *
 * 物理依据（写死在注释里，供审阅）：
 *   ΔG° 只对「各物质都处于标准态（气体 100 kPa、溶质 1 mol/L）」的密闭体系成立。
 *   CaCO3(s) + 2H+(aq) -> Ca2+(aq) + H2O(l) + CO2(g)  的 ΔG° = +12.2 kJ/mol > 0，
 *   但二氧化碳从敞口容器逸出，气相分压远低于 100 kPa，Q 远小于 K，ΔG = ΔG° + RT·lnQ 持续为负，
 *   反应不可逆地进行到底。只看 ΔG° 会把它误判成「不反应」——这与玩家的日常经验（盐酸滴大理石冒泡）冲突。
 *
 * 判据：产物里有 state='g' 的物种，且该物种不在反应物侧（新生成的气体）。
 * 注意：CaCO3 -> CaO + CO2 这类「固体分解」虽然也放出气体，但反应物是纯固体、没有溶液相，
 * 常温下固体离子迁移极慢，ΔG° > 0 时确实不反应（需要高温煅烧），不应放宽。所以只放宽「有水相参与」的反应。
 *
 * 有效 ΔG 的算法：
 *   ΔG = ΔG° + RT·lnQ，Q = Π(产物活度)^coef / Π(反应物活度)^coef。
 *   气体逸出 → 该组分分压 p → 0 → Q → 0 → RT·lnQ → −∞。
 *   这里不追求「逸出后平衡在哪里」（答案是：进行到底），而是给玩家一个「气体分压降到多少反应就转自发」
 *   的定量门槛：令 ΔG = 0 解出临界分压 p*，p* < 100 kPa 就说明只要气体跑掉就自发。
 *   这比「删掉气体算 ΔG°」正确（那样等于不算气体的生成，ΔG 会虚高）。
 *
 * @returns { null | { gas: string, dGstd: number, pCritical: number } }
 *         pCritical: 让 ΔG 恰好 = 0 的气体分压（单位 atm），< 1 即「只要分压低于标准态就自发」
 */
export function openSystemGasEscape(reaction, species, T) {
  const reactants = normalizeSide(reaction && reaction.reactants);
  const products = normalizeSide(reaction && reaction.products);
  if (!reactants.length || !products.length) return null;

  // 体系里必须有水相（数据表标 aq/l，或式子带 (aq) 后缀），否则是纯固/气相反应，不适用本规则
  const isAqueous = ({ formula }) => {
    if (/\(aq\)$/i.test(formula)) return true;
    const e = lookupSpecies(species, formula);
    return !!(e && (e.state === 'aq' || (e.state === 'l' && /^H2O/i.test(formula))));
  };
  const hasAqueous = reactants.some(isAqueous) || products.some(isAqueous);
  if (!hasAqueous) return null;

  const reactantKeys = new Set(reactants.map(({ formula }) => formula.replace(/\((s|l|g|aq)\)$/i, '')));

  for (const { formula, coef } of products) {
    const key = formula.replace(/\((s|l|g|aq)\)$/i, '');
    if (reactantKeys.has(key)) continue;
    const entry = lookupSpecies(species, formula);
    const isGas = (entry && entry.state === 'g') || /\(g\)$/i.test(formula);
    if (!isGas) continue;
    const dGstd = deltaG(reaction, species, T);
    if (!Number.isFinite(dGstd) || dGstd <= 0) return null;
    // 令 ΔG = ΔG° + coef·RT·ln p = 0  ⇒  p* = exp(−ΔG° / (coef·RT))
    const RT = R * T / 1000;                       // kJ/mol
    const pCritical = Math.exp(-dGstd / (coef * RT));
    if (!Number.isFinite(pCritical)) return null;
    return { gas: key, dGstd, pCritical };
  }
  return null;
}

/** 把 ΔG 从 kJ/mol 转成相对 ΔE 的期望值，并给交叉验证结果 */
function crossCheck(dG, dE, n) {
  if (!Number.isFinite(dG) || !Number.isFinite(dE) || !Number.isFinite(n) || n <= 0) return null;
  const dGfromE = -n * F * dE / 1000;
  const scale = Math.max(Math.abs(dGfromE), Math.abs(dG), 1);
  const rel = Math.abs(dG - dGfromE) / scale;
  return { dGfromE, relErr: rel, consistent: rel <= 0.25 };
}

function fmt(x, digits = 1) {
  if (!Number.isFinite(x)) return String(x);
  return x.toFixed(digits);
}

/**
 * 四级判定。
 * @param {Reaction} reaction  已配平 { reactants, products }
 * @param {Object} species     { [formula]: { dHf, S, E?, state? } }
 * @param {{ T?: number, concentrations?: Object<string, number>, Ea?: number, A?: number, forceFast?: boolean }} opts
 * @returns {Verdict}
 */
export function judge(reaction, species, opts = {}) {
  const o = opts || {};
  const T = typeof o.T === 'number' && Number.isFinite(o.T) ? o.T : T_STD;
  const notes = [];

  // ---- 0. 入参与数据完整性 ----
  const miss = missingThermoData(reaction, species);
  if (miss.length) {
    return {
      verdict: 'impossible',
      reason: `缺少 ΔHf 数据：${miss.join('、')}（无法做热力学判定）`,
      dG: NaN, K: NaN,
    };
  }

  // ---- 0b. 温度边界 ----
  if (!(T > 0)) {
    return {
      verdict: 'impossible',
      reason: `温度 T=${T} K 不在物理有效范围（T 必须 > 0），ΔG/K 无定义`,
      dG: NaN, K: NaN,
    };
  }

  // ---- 1. 热力学 ΔG ----
  const dHv = deltaH(reaction, species);
  const dSv = deltaS(reaction, species);
  const dGv = deltaG(reaction, species, T);
  if (!Number.isFinite(dGv)) {
    return {
      verdict: 'impossible',
      reason: `ΔG 计算失败（ΔH=${fmt(dHv)}，ΔS=${fmt(dSv)}），无法判定`,
      dG: dGv, K: NaN,
    };
  }
  const base = {
    dG: dGv,
    dH: dHv,
    dS: dSv,
    T,
  };

  // ---- 3. K（提前算，便于下面各分支都能带回给 UI）----
  const K = equilibriumConstant(reaction, species, T);
  base.K = K;

  // ---- 2. 氧化还原 ΔE 交叉验证（先于 ΔG 下结论，便于给出电化学原因）----
  const redox = redoxInfo(reaction, species);
  let dE = null;
  if (redox) {
    dE = redox.dE;
    if (dE <= 0) {
      return {
        ...base,
        verdict: 'impossible',
        deltaE: dE,
        reason: `氧化还原电势差 ΔE° = ${fmt(dE, 2)} V ≤ 0（氧化剂 ${redox.oxidant} 的 E° 低于还原剂 ${redox.reductant}），`
              + `需要外加能量才能进行`,
      };
    }
    const cc = crossCheck(dGv, dE, redox.n);
    if (cc && !cc.consistent) {
      notes.push(`ΔG 与 -nFΔE 不一致（ΔG=${fmt(dGv)} kJ/mol，-nFΔE=${fmt(cc.dGfromE)} kJ/mol），数据表可能不准`);
    }
  }

  // ---- 1b. ΔG > 0 → 先看是不是开放体系气体逸出 ----
  if (dGv > 0) {
    const esc = openSystemGasEscape(reaction, species, T);
    // pCritical < 1 atm 说明只要气体分压低于标准态（敞口容器必然如此）ΔG 就转负
    if (esc && esc.pCritical < 1) {
      notes.push(`${esc.gas} 从敞口容器逸出，体系开放，ΔG° 不再适用`);
      return {
        ...base, Q: undefined, deltaE: dE == null ? undefined : dE,
        verdict: 'feasible',
        dGeff: 0,
        pCritical: esc.pCritical,
        reason: `标准 ΔG° = ${fmt(dGv)} kJ/mol 虽为正，但生成物 ${esc.gas} 是气体并从敞口容器逸出，`
              + `只要其分压低于 ${fmt(esc.pCritical, 3)} atm（标准态 1 atm）ΔG 即转负，反应不可逆进行`,
      };
    }
    return {
      ...base,
      deltaE: dE == null ? undefined : dE,
      verdict: 'impossible',
      reason: `ΔG = ${fmt(dGv)} kJ/mol > 0，正反应不能自发进行，需要外加能量`
            + (dE != null ? `（ΔE° = ${fmt(dE, 2)} V）` : ''),
    };
  }

  // ---- 4. 浓度商 Q ----
  let Q = null;
  if (o.concentrations && typeof o.concentrations === 'object') {
    Q = reactionQuotient(reaction, o.concentrations);
    if (Number.isFinite(Q) && Number.isFinite(K)) {
      if (Q > K) {
        return {
          ...base, Q, deltaE: dE == null ? undefined : dE,
          verdict: 'equilibrium',
          reason: `当前浓度商 Q = ${Q.toExponential(2)} > K = ${K.toExponential(2)}，反应已越过平衡，实际逆向进行（显示为已平衡）`,
        };
      }
      const tol = 0.05;
      if (Math.abs(Q - K) / Math.max(Math.abs(K), 1e-300) <= tol) {
        return {
          ...base, Q, deltaE: dE == null ? undefined : dE,
          verdict: 'equilibrium',
          reason: `当前浓度商 Q = ${Q.toExponential(2)} ≈ K = ${K.toExponential(2)}（偏差 ≤5%），反应已达平衡`,
        };
      }
      notes.push(`Q = ${Q.toExponential(2)} < K = ${K.toExponential(2)}，正向可进行`);
    } else if (Number.isNaN(Q)) {
      notes.push('浓度数据不完整，Q 未能计算');
    }
  }

  // ---- 5. 动力学（催化剂提高有效速率常数，不改变 ΔG / 平衡）----
  const catFactor = typeof o.catalystFactor === 'number' && Number.isFinite(o.catalystFactor) && o.catalystFactor > 1
    ? o.catalystFactor : 1;
  if (catFactor > 1) notes.push(`催化剂使有效速率提高约 ${catFactor >= 1e4 ? catFactor.toExponential(1) : catFactor} 倍`);
  const hasKinetics = typeof o.Ea === 'number' && typeof o.A === 'number'
    && Number.isFinite(o.Ea) && Number.isFinite(o.A);
  if (hasKinetics) {
    const k = arrheniusRate(o.Ea, o.A, T) * catFactor;
    if (Number.isFinite(k) && k < 1e-8) {
      return {
        ...base, Q: Q == null ? undefined : Q, k,
        deltaE: dE == null ? undefined : dE,
        verdict: 'slow',
        reason: `速率常数 k = ${k.toExponential(2)} < 1e-8，反应极慢（Ea = ${o.Ea} J/mol，T = ${fmt(T)} K），试试加热或加催化剂`,
      };
    }
    return {
      ...base, Q: Q == null ? undefined : Q, k,
      deltaE: dE == null ? undefined : dE,
      verdict: 'feasible',
      reason: `ΔG = ${fmt(dGv)} kJ/mol < 0，k = ${Number.isFinite(k) ? k.toExponential(2) : 'NaN'}，可以反应`
            + (notes.length ? '；' + notes.join('；') : ''),
    };
  }

  // 物理直觉规则：反应物全是气体单质且含 O2/Cl2 等强氧化剂，产物是化合物 → 常温无催化剂/未点燃默认 slow
  if (!o.forceFast && catFactor === 1 && isGasElementCombo(reaction, species)) {
    return {
      ...base, Q: Q == null ? undefined : Q,
      deltaE: dE == null ? undefined : dE,
      verdict: 'slow',
      reason: `ΔG = ${fmt(dGv)} kJ/mol 很负，但反应物全是气体单质（含强氧化剂），常温无催化剂时活化能极高，反应极慢；试试点燃/加热或加催化剂`,
    };
  }

  return {
    ...base, Q: Q == null ? undefined : Q,
    deltaE: dE == null ? undefined : dE,
    verdict: 'feasible',
    reason: `ΔG = ${fmt(dGv)} kJ/mol < 0，K = ${Number.isFinite(K) ? K.toExponential(2) : 'NaN'}，可以反应；未做动力学评估`
          + (notes.length ? '；' + notes.join('；') : ''),
  };
}

export default { judge, redoxInfo, isElementalFormula, elementalSymbol, isCharged, isGasElementCombo, openSystemGasEscape };
