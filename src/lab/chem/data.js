// 化学引擎 · 物种热力学数据表（纯 ES module，无依赖，Node / 浏览器均可运行）
// ---------------------------------------------------------------------------
// 字段说明：
//   dHf:  标准摩尔生成焓 kJ/mol（298.15 K，100 kPa）
//   S:    标准摩尔熵 J/(mol·K)
//   E:    标准还原电极电势 V（仅氧化还原判定用；非电对物种填 null）
//   state: 数据对应的物态 's' | 'l' | 'g' | 'aq'
//
// 约定：
//   - 键名 = 去掉状态后缀的化学式；离子写成 'SO4^2-'（先数字后符号）
//   - 单质标准态 dHf = 0
//   - 水合离子（aq）的 dHf 以 H^+(aq) = 0 为基准；S 为绝对熵（热力学第三定律）
//   - 盐类优先取固态（s）数据；溶液中进行的离子反应请配合 aq 离子条目使用
//
// 数据来源：CRC Handbook of Chemistry and Physics、NIST-JANAF、
//           《无机化学》教材附录 / Lange's Handbook 标准值。
//           不确定的物种已省略并在文件末尾 NOT_INCLUDED 中说明。
// ---------------------------------------------------------------------------

export const SPECIES_DATA = {
  // =========================================================================
  // A. 单质（标准态，dHf 全为 0）
  // =========================================================================
  'H2':   { dHf: 0, S: 130.7,  E: null, state: 'g' },
  'O2':   { dHf: 0, S: 205.2,  E: null, state: 'g' },
  'N2':   { dHf: 0, S: 191.6,  E: null, state: 'g' },
  'Cl2':  { dHf: 0, S: 223.1,  E: null, state: 'g' },
  'Br2':  { dHf: 0, S: 152.2,  E: null, state: 'l' },
  'F2':   { dHf: 0, S: 202.8,  E: null, state: 'g' },
  'S':    { dHf: 0, S: 31.8,   E: null, state: 's' },   // 正交硫（斜方硫）
  'C':    { dHf: 0, S: 5.7,    E: null, state: 's' },   // 石墨
  'P':    { dHf: 0, S: 41.09,  E: null, state: 's' },   // 白磷 P4
  'Na':   { dHf: 0, S: 51.21,  E: null, state: 's' },
  'K':    { dHf: 0, S: 64.18,  E: null, state: 's' },
  'Mg':   { dHf: 0, S: 32.68,  E: null, state: 's' },
  'Al':   { dHf: 0, S: 28.33,  E: null, state: 's' },
  'Ca':   { dHf: 0, S: 41.42,  E: null, state: 's' },
  'Fe':   { dHf: 0, S: 27.28,  E: null, state: 's' },
  'Cu':   { dHf: 0, S: 33.15,  E: null, state: 's' },
  'Zn':   { dHf: 0, S: 41.63,  E: null, state: 's' },
  'Ag':   { dHf: 0, S: 42.55,  E: null, state: 's' },
  'Sn':   { dHf: 0, S: 51.18,  E: null, state: 's' },   // 白锡
  'Pb':   { dHf: 0, S: 64.80,  E: null, state: 's' },
  'Hg':   { dHf: 0, S: 76.02,  E: null, state: 'l' },   // 常温液态

  // =========================================================================
  // B. 氧化物
  // =========================================================================
  'H2O':    { dHf: -285.83, S: 69.95,  E: null, state: 'l' },
  'H2O2':   { dHf: -187.78, S: 109.6,  E: null, state: 'l' },   // 过氧化氢（液态，纯品）
  'MnO2':   { dHf: -520.0,  S: 53.1,   E: null, state: 's' },   // 二氧化锰
  'CO':     { dHf: -110.53, S: 197.7,  E: null, state: 'g' },
  'CO2':    { dHf: -393.51, S: 213.8,  E: null, state: 'g' },
  'SO2':    { dHf: -296.8,  S: 248.2,  E: null, state: 'g' },
  'SO3':    { dHf: -395.7,  S: 256.8,  E: null, state: 'g' },
  'NO':     { dHf: 90.25,   S: 210.8,  E: null, state: 'g' },
  'NO2':    { dHf: 33.18,   S: 240.1,  E: null, state: 'g' },
  'N2O':    { dHf: 82.05,   S: 219.9,  E: null, state: 'g' },
  'MgO':    { dHf: -601.6,  S: 26.95,  E: null, state: 's' },
  'CaO':    { dHf: -635.0,  S: 39.75,  E: null, state: 's' },
  'CuO':    { dHf: -157.3,  S: 42.63,  E: null, state: 's' },
  'Fe2O3':  { dHf: -824.2,  S: 87.40,  E: null, state: 's' },   // 赤铁矿
  'Fe3O4':  { dHf: -1118.4, S: 146.4,  E: null, state: 's' },   // 磁铁矿
  'Al2O3':  { dHf: -1675.7, S: 50.92,  E: null, state: 's' },   // 刚玉
  'ZnO':    { dHf: -350.5,  S: 43.65,  E: null, state: 's' },
  'Na2O':   { dHf: -414.2,  S: 75.06,  E: null, state: 's' },
  'P4O10':  { dHf: -2984.0, S: 228.9,  E: null, state: 's' },   // 六方晶系

  // =========================================================================
  // C. 酸
  // =========================================================================
  'HCl':      { dHf: -167.16, S: 56.5,  E: null, state: 'aq' },  // 溶液态（无限稀释）
  'H2SO4':    { dHf: -909.27, S: 20.1,  E: null, state: 'aq' },  // 溶液态（无限稀释）
  'HNO3':     { dHf: -207.36, S: 146.4, E: null, state: 'aq' },  // 溶液态（无限稀释）
  'H3PO4':    { dHf: -1277.4, S: 176.1, E: null, state: 'aq' },  // 溶液态（无限稀释）
  'H2CO3':    { dHf: -677.1,  S: 187.0, E: null, state: 'aq' },  // 溶液态（不稳，仅在溶液中存在）
  'CH3COOH':  { dHf: -485.76, S: 178.7, E: null, state: 'l' },   // 纯液态（醋酸）
  'H2S':      { dHf: -20.6,   S: 205.8, E: null, state: 'g' },   // 气态

  // =========================================================================
  // D. 碱
  // =========================================================================
  'NaOH':     { dHf: -425.61, S: 64.45,  E: null, state: 's' },  // 固态
  'KOH':      { dHf: -424.76, S: 78.9,   E: null, state: 's' },  // 固态
  'Ca(OH)2':  { dHf: -986.09, S: 83.39,  E: null, state: 's' },  // 固态
  'Mg(OH)2':  { dHf: -924.54, S: 63.18,  E: null, state: 's' },  // 固态
  'NH3·H2O':  { dHf: -361.2,  S: 165.6,  E: null, state: 'aq' }, // 溶液态（NH3(aq) 的表观值）
  'NH3':      { dHf: -45.9,   S: 192.8,  E: null, state: 'g' }, // 气态（与 NH3·H2O 是两种物态，勿混用）
  'Cu(OH)2':  { dHf: -449.8,  E: null, S: 43.0,   state: 's' },  // 固态（S 值近似）
  'Fe(OH)3':  { dHf: -823.0,  S: 106.7,  E: null, state: 's' },  // 固态
  'Al(OH)3':  { dHf: -1276.0, S: 104.5,  E: null, state: 's' },  // 固态（S 值近似）
  'Ba(OH)2':  { dHf: -944.7,  S: 84.0,   E: null,  state: 's' }, // 固态
  'Fe(OH)2':  { dHf: -569.0,  S: 79.9,   E: null, state: 's' },  // 固态

  // =========================================================================
  // E. 盐
  // =========================================================================
  'NaCl':      { dHf: -411.15, S: 72.13,  E: null, state: 's' },  // 固态
  'KCl':       { dHf: -436.5,  S: 82.59,  E: null, state: 's' },  // 固态
  'KI':        { dHf: -327.9,  S: 106.3,  E: null, state: 's' },  // 碘化钾（固态）
  'MnCl2':     { dHf: -481.3,  S: 118.2,  E: null, state: 's' },  // 固态（无水）
  'NaNO3':     { dHf: -467.0,  S: 116.5,  E: null, state: 's' },  // 固态
  'KNO3':      { dHf: -494.63, S: 133.05, E: null, state: 's' },  // 固态
  'Na2SO4':    { dHf: -1387.1, S: 149.6,  E: null, state: 's' },  // 固态
  'K2SO4':     { dHf: -1437.8, S: 175.6,  E: null, state: 's' },  // 固态
  'Na2CO3':    { dHf: -1130.7, S: 135.0,  E: null, state: 's' },  // 固态
  'K2CO3':     { dHf: -1151.0, S: 155.5,  E: null, state: 's' },  // 固态
  'CaCO3':     { dHf: -1206.9, S: 92.9,   E: null, state: 's' },  // 固态（方解石）
  'BaCO3':     { dHf: -1216.3, S: 112.1,  E: null, state: 's' },  // 固态（毒重石）
  'NaHCO3':    { dHf: -950.8,  S: 101.7,  E: null, state: 's' },  // 固态
  'Na2SO3':    { dHf: -1100.8, S: 145.4,  E: null, state: 's' },  // 固态
  'CaSO3':     { dHf: -982.0,  S: 76.0,   E: null, state: 's' },  // 固态（S 值近似）
  'CaSO4':     { dHf: -1434.5, S: 106.7,  E: null, state: 's' },  // 固态（硬石膏）
  'BaSO4':     { dHf: -1473.2, S: 132.2,  E: null, state: 's' },  // 固态（重晶石）
  'AgCl':      { dHf: -127.07, S: 96.2,   E: null, state: 's' },  // 固态
  'AgNO3':     { dHf: -124.39, S: 140.92, E: null, state: 's' },  // 固态
  'CuSO4':     { dHf: -771.4,  S: 109.2,  E: null, state: 's' },  // 固态（无水）
  'CuCl2':     { dHf: -220.1,  S: 108.1,  E: null, state: 's' },  // 固态
  'ZnSO4':     { dHf: -982.0,  S: 110.5,  E: null, state: 's' },  // 固态
  'ZnCl2':     { dHf: -415.05, S: 111.46, E: null, state: 's' },  // 固态
  'FeSO4':     { dHf: -928.4,  S: 107.5,  E: null, state: 's' },  // 固态
  'FeCl2':     { dHf: -341.79, S: 117.95, E: null, state: 's' },  // 固态
  'FeCl3':     { dHf: -399.49, S: 142.3,  E: null, state: 's' },  // 固态
  'CuSO4·5H2O':{ dHf: -2279.7, S: 300.4,  E: null, state: 's' },  // 固态（胆矾）
  'MgCl2':     { dHf: -641.3,  S: 89.63,  E: null, state: 's' },  // 固态
  'CaCl2':     { dHf: -795.4,  S: 104.6,  E: null, state: 's' },  // 固态
  'CaCl2·6H2O':{ dHf: -2633.0, S: 395.0,  E: null, state: 's' },  // 固态（S 值近似）
  'BaCl2':     { dHf: -855.0,  S: 123.7,  E: null, state: 's' },  // 固态
  'Pb(NO3)2':  { dHf: -451.9,  S: 203.0,  E: null, state: 's' },  // 固态
  'PbS':       { dHf: -100.4,  S: 91.2,   E: null, state: 's' },  // 固态（方铅矿）
  'CuS':       { dHf: -53.1,   S: 66.5,   E: null, state: 's' },  // 固态
  'KMnO4':     { dHf: -837.2,  S: 171.7,  E: null, state: 's' },  // 固态
  'K2Cr2O7':   { dHf: -2061.5, S: 291.2,  E: null, state: 's' },  // 固态
  'NaClO':     { dHf: -347.1,  S: 42.0,   E: null, state: 's' },  // 固态（无水，S 值近似）
  // 初中核心有机物 / 气体 / 铵盐 / 卤化银 / 多价盐（CRC / NIST）
  'CH4':          { dHf: -74.6,   S: 186.3,  E: null, state: 'g' },
  'CH3CH2OH':     { dHf: -277.69, S: 160.7,  E: null, state: 'l' },
  'C25H52':       { dHf: -696.0,  S: 750.0,  E: null, state: 's' },  // 石蜡（正二十五烷，S 近似）
  'NH4Cl':        { dHf: -314.43, S: 94.6,   E: null, state: 's' },
  '(NH4)2SO4':    { dHf: -1181.0, S: 187.5,  E: null, state: 's' },
  'NH4HCO3':      { dHf: -849.4,  S: 141.9,  E: null, state: 's' },
  'KBr':          { dHf: -393.8,  S: 95.9,   E: null, state: 's' },
  'KClO3':        { dHf: -397.7,  S: 143.1,  E: null, state: 's' },
  'K2MnO4':       { dHf: -1180.0, S: 160.0,  E: null, state: 's' },  // CRC 95ed
  'Cu2(OH)2CO3':  { dHf: -1330.7, S: 152.0,  E: null, state: 's' },  // 碱式碳酸铜（孔雀石）
  'AgBr':         { dHf: -100.37, S: 107.1,  E: null, state: 's' },
  'AgI':          { dHf: -61.84,  S: 115.5,  E: null, state: 's' },
  'AlCl3':        { dHf: -704.2,  S: 109.3,  E: null, state: 's' },
  'Al2(SO4)3':    { dHf: -3440.0, S: 239.0,  E: null, state: 's' },
  'Fe2(SO4)3':    { dHf: -2581.7, S: 264.8,  E: null, state: 's' },
  'Fe(NO3)3':     { dHf: -287.0,  S: 210.0,  E: null, state: 's' },  // 无水，S 近似
  'NaAlO2':       { dHf: -1135.0, S: 70.0,   E: null, state: 's' },

  // =========================================================================
  // F. 离子（水合，带标准还原电势 E）
  // =========================================================================
  'H^+':      { dHf: 0,       S: 0,      E: 0.00,  state: 'aq' },
  'Zn^2+':    { dHf: -153.89, S: -112.1, E: -0.76, state: 'aq' },
  'Cu^2+':    { dHf: 64.77,   S: -99.6,  E: 0.34,  state: 'aq' },
  'Fe^2+':    { dHf: -89.1,   S: -137.7, E: -0.44, state: 'aq' },
  'Fe^3+':    { dHf: -48.5,   S: -315.9, E: 0.77,  state: 'aq' },
  'Ag^+':     { dHf: 105.58,  S: 72.68,  E: 0.80,  state: 'aq' },
  'NO3^-':    { dHf: -205.0,  S: 146.4,  E: 0.96,  state: 'aq' },
  'Cl^-':     { dHf: -167.16, S: 56.5,   E: 1.36,  state: 'aq' },
  'Br^-':     { dHf: -121.55, S: 82.4,   E: 1.07,  state: 'aq' },
  'I^-':      { dHf: -55.19,  S: 111.3,  E: 0.54,  state: 'aq' },
  'SO4^2-':   { dHf: -909.27, S: 20.1,   E: null,  state: 'aq' },
  'CO3^2-':   { dHf: -677.14, S: -56.9,  E: null,  state: 'aq' },
  'MnO4^-':   { dHf: -541.4,  S: 191.2,  E: 1.51,  state: 'aq' },
  'Mn^2+':    { dHf: -220.75, S: -73.6,  E: 1.51,  state: 'aq' },  // E 为 MnO4-/Mn2+ 电对
  'Cr2O7^2-': { dHf: -1460.6, S: 237.7,  E: 1.36,  state: 'aq' },
  'Na^+':     { dHf: -240.12, S: 59.0,   E: -2.71, state: 'aq' },
  'K^+':      { dHf: -252.38, S: 102.5,  E: -2.93, state: 'aq' },
  'Ca^2+':    { dHf: -542.83, S: -53.1,  E: -2.87, state: 'aq' },
  'Mg^2+':    { dHf: -466.85, S: -138.1, E: -2.37, state: 'aq' },
  'Al^3+':    { dHf: -531.0,  S: -321.7, E: -1.66, state: 'aq' },
  'Ba^2+':    { dHf: -537.64, S: 9.6,    E: -2.91, state: 'aq' },
  'Pb^2+':    { dHf: -1.7,    S: 10.5,   E: -0.13, state: 'aq' },
  'Sn^2+':    { dHf: -8.8,    S: -17.0,  E: -0.14, state: 'aq' },
  'Ni^2+':    { dHf: -54.0,   S: -128.9, E: -0.26, state: 'aq' },

  // 其它常见离子（补充，E 值为对应电对，仅供交叉验证）
  'OH^-':     { dHf: -229.99, S: -10.75, E: -0.83, state: 'aq' },  // E 为 O2/OH- 电对
  'NH4^+':    { dHf: -132.51, S: 113.4,  E: null,  state: 'aq' },
  'MnO4^2-':  { dHf: -653.0,  S: 50.0,   E: 0.56,  state: 'aq' },  // E 为 MnO4^2-/MnO2 电对，S 值近似
  'HCO3^-':   { dHf: -692.0,  S: 91.2,   E: null,  state: 'aq' },
  'PO4^3-':   { dHf: -1277.4, S: -220.5, E: null,  state: 'aq' },
  'S^2-':     { dHf: 33.1,    S: -14.6,  E: null,  state: 'aq' },
  'CH3COO^-': { dHf: -486.01, S: 86.6,   E: null,  state: 'aq' },
};

// =========================================================================
// G. 溶液态盐 / 碱（aq）：与 E/D 组的固态是同一化学式的两种物态，热力学值不同。
//    引擎按「反应体系是否有水相」自动选用：有水相 → 查这里；纯固/气相 → 用基础表。
//    所有条目统一由 F 组水合离子按化学计量加和（H^+ aq = 0 基准，无限稀释），
//    保证 ΔHf 与 S 同源，Hess 定律自洽；不会出现「ΔHf 用 aq、S 用 s」的错配。
// =========================================================================
export const SPECIES_DATA_AQ = {
  'NaCl':      { dHf: -407.28,  S: 115.50, E: null, state: 'aq' },
  'KCl':       { dHf: -419.54,  S: 159.00, E: null, state: 'aq' },
  'MnCl2':     { dHf: -555.07,  S: 39.40,  E: null, state: 'aq' },
  'ZnCl2':     { dHf: -488.21,  S: 0.90,   E: null, state: 'aq' },
  'CuCl2':     { dHf: -269.55,  S: 13.40,  E: null, state: 'aq' },
  'CaCl2':     { dHf: -877.15,  S: 59.90,  E: null, state: 'aq' },
  'MgCl2':     { dHf: -801.17,  S: -25.10, E: null, state: 'aq' },
  'BaCl2':     { dHf: -871.96,  S: 122.60, E: null, state: 'aq' },
  'AgNO3':     { dHf: -99.42,   S: 219.08, E: null, state: 'aq' },
  'NaNO3':     { dHf: -445.12,  S: 205.40, E: null, state: 'aq' },
  'KNO3':      { dHf: -457.38,  S: 248.90, E: null, state: 'aq' },
  'FeSO4':     { dHf: -998.37,  S: -117.60, E: null, state: 'aq' },
  'CuSO4':     { dHf: -844.50,  S: -79.50, E: null, state: 'aq' },
  'ZnSO4':     { dHf: -1063.16, S: -92.00, E: null, state: 'aq' },
  'Na2SO4':    { dHf: -1389.51, S: 138.10, E: null, state: 'aq' },
  'K2SO4':     { dHf: -1414.03, S: 225.10, E: null, state: 'aq' },
  'Na2SO3':    { dHf: -1117.24, S: 96.00,  E: null, state: 'aq' },
  'K2CO3':     { dHf: -1181.90, S: 148.10, E: null, state: 'aq' },
  'KBr':       { dHf: -373.93,  S: 184.90, E: null, state: 'aq' },
  'KI':        { dHf: -307.57,  S: 213.80, E: null, state: 'aq' },
  'NH4Cl':     { dHf: -299.67,  S: 169.90, E: null, state: 'aq' },
  '(NH4)2SO4': { dHf: -1174.29, S: 246.90, E: null, state: 'aq' },
  'FeCl2':     { dHf: -423.42,  S: -24.70, E: null, state: 'aq' },
  'FeCl3':     { dHf: -549.98,  S: -146.40, E: null, state: 'aq' },
  'Fe2(SO4)3': { dHf: -2824.81, S: -571.50, E: null, state: 'aq' },
  'Fe(NO3)3':  { dHf: -663.50,  S: 123.30, E: null, state: 'aq' },
  'AlCl3':     { dHf: -1032.48, S: -152.20, E: null, state: 'aq' },
  'Al2(SO4)3': { dHf: -3789.81, S: -583.10, E: null, state: 'aq' },
  'NaOH':      { dHf: -470.11,  S: 48.25,  E: null, state: 'aq' },
  'KOH':       { dHf: -482.37,  S: 91.75,  E: null, state: 'aq' },
  'Ba(OH)2':   { dHf: -997.62,  S: -11.90, E: null, state: 'aq' },
  'Ca(OH)2':   { dHf: -1002.81, S: -74.60, E: null, state: 'aq' },
  'NaAlO2':    { dHf: -1200.0,  S: 100.0,  E: null, state: 'aq', estimated: true },
};

/** 本表未收录的物种及原因（供引擎在 reason 里说明，不参与计算） */
export const NOT_INCLUDED = {
};

export default { SPECIES_DATA, NOT_INCLUDED };
