// 化学引擎 · 接口契约（类型 + 验收用例）
// ---------------------------------------------------------------------------
// 所有模块都是纯函数：不依赖 Three.js / DOM，可在 node:test 下直接单测。
// 单位约定（SI，显示层再转常用单位）：
//   物质的量 n: mol      温度 T: K       压强 P: Pa        能量: J（热力学数据表用 kJ/mol，函数内换算）
//   浓度 c: mol/L        标准态 T° = 298.15 K
// 本文件只放类型与验收样例，不放实现。
// ---------------------------------------------------------------------------

/** @typedef {{ [element: string]: number }} Formula  元素计量数，如 CuSO4·5H2O → { Cu:1, S:1, O:9, H:10 } */

/** @typedef {{
 *   formula: string,          // 原始化学式字符串
 *   charge: number,           // 净电荷数（电子数为单位），中性为 0
 *   atoms: Formula,           // 元素计量数
 *   mw: number                // 摩尔质量 g/mol（由原子量表算出）
 * }} Species */

/** @typedef {{
 *   reactants: Array<{ sp: Species, coef: number }>,
 *   products:  Array<{ sp: Species, coef: number }>,
 *   balanced: boolean,
 *   method: 'redox' | 'algebra' | 'none'   // redox = 电子守恒配平成功；algebra = 代数法兜底；none = 未能配平
 * }} Reaction */

/** @typedef {{
 *   dH: number,     // kJ/mol（按配平系数、以反应进度 1 mol 计）
 *   dS: number,     // J/(mol·K)
 *   dG: number,     // kJ/mol，指定温度下
 *   T: number       // K
 * }} Thermo */

/** @typedef {{
 *   verdict: 'impossible' | 'slow' | 'feasible' | 'equilibrium',
 *   reason: string,           // 人类可读原因（给玩家看的提示）
 *   dG?: number,              // kJ/mol
 *   K?: number,               // 平衡常数
 *   Q?: number,               // 反应商（给了浓度才有）
 *   k?: number,               // 速率常数（给了 Ea/A 才有）
 *   deltaE?: number           // 氧化还原电势差 V（含氧化还原才有）
 * }} Verdict */

export const CONTRACT = {
  // ---- parse.js 验收 ----
  parseFormula: [
    { input: 'H2O',                 expect: { H: 2, O: 1 } },
    { input: 'CuSO4·5H2O',          expect: { Cu: 1, S: 1, O: 9, H: 10 } },
    { input: 'Fe2(SO4)3',           expect: { Fe: 2, S: 3, O: 12 } },
    { input: 'Ca(OH)2',             expect: { Ca: 1, O: 2, H: 2 } },
    { input: 'Al2(SO4)3·18H2O',     expect: { Al: 2, S: 3, O: 30, H: 36 } },
  ],
  parseSpecies: [
    { input: 'SO4^2-',   expect: { charge: -2, atoms: { S: 1, O: 4 } } },
    { input: 'NH4^+',    expect: { charge:  1, atoms: { N: 1, H: 4 } } },
    { input: 'Fe^3+',    expect: { charge:  3, atoms: { Fe: 1 } } },
    { input: 'Zn',       expect: { charge:  0, atoms: { Zn: 1 } } },
  ],
  molarMass: [
    { input: 'NaCl',  expect: 58.44 },
    { input: 'H2SO4', expect: 98.08 },
  ],

  // ---- balance.js 验收（系数顺序 = 入参顺序）----
  balance: [
    { reactants: ['Zn', 'HCl'],                 products: ['ZnCl2', 'H2'],           expect: [1, 2, 1, 1] },
    { reactants: ['CaCO3', 'HCl'],              products: ['CaCl2', 'H2O', 'CO2'],  expect: [1, 2, 1, 1, 1] },
    { reactants: ['KMnO4', 'HCl'],              products: ['KCl', 'MnCl2', 'Cl2', 'H2O'], expect: [2, 16, 2, 2, 5, 8] },
    { reactants: ['Fe', 'O2'],                  products: ['Fe2O3'],               expect: [4, 3, 2] },
    { reactants: ['C2H5OH', 'O2'],              products: ['CO2', 'H2O'],          expect: [1, 3, 2, 3] },
    { reactants: ['Al', 'H2SO4'],               products: ['Al2(SO4)3', 'H2'],     expect: [2, 3, 1, 3] },
  ],

  // ---- thermo.js 验收（允许 ±2 kJ/mol 误差，取决于数据表来源）----
  thermo: [
    { eq: 'HCl + NaOH -> NaCl + H2O',   expectDH: -57.3 },
    { eq: 'C + O2 -> CO2',              expectDH: -393.5 },
    { eq: 'Zn + 2HCl -> ZnCl2 + H2',    expectDH: -153.0 },
  ],

  // ---- feasibility.js 验收 ----
  judge: [
    { eq: 'Zn + 2HCl -> ZnCl2 + H2',    T: 298.15, expect: 'feasible' },
    { eq: 'Cu + 2HCl -> CuCl2 + H2',    T: 298.15, expect: 'impossible' },   // E°(Cu2+/Cu) > E°(H+/H2)
    { eq: '2H2 + O2 -> 2H2O',           T: 298.15, expect: 'slow' },        // ΔG 很负但无催化剂时 k 极小
    { eq: 'N2 + 3H2 -> 2NH3',           T: 298.15, expect: 'feasible' },    // 条件依赖：低 Q 时正向
  ],
};

// 四级判定语义（给 UI 用）
export const VERDICT_TEXT = {
  impossible: '此条件下不反应',
  slow:       '能反应但极慢，试试加热或加催化剂',
  feasible:   '可以反应',
  equilibrium:'已达平衡',
};
