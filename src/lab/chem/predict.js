// 实验沙盒 · 反应预测（容器里的药品集合 → 匹配预设实验 → 交给 chem/index.analyze 算）
// ---------------------------------------------------------------------------
// analyze() 需要完整方程式（含产物）；玩家做实验时只负责「往容器里加药品」，
// 产物由这里的「预设实验库」匹配，再交给 analyze 做配平 / 热力学 / 可行性 / 现象计算。
// 规则是无序二物质对：容器里同时存在 a 与 b 就命中（先命中先算）。
// 每条规则写「未配平」的方程即可，配平与热力学全部由引擎计算，不写死数字。
// fx 是给场景的视觉现象码：boom 爆炸 / flash 强光 / smoke 烟 / heat 放热 / gas 气泡 /
//   precipitate 沉淀 / color 变色 / sparks 火星四射 / foam 泡沫溢出（大象牙膏）/ boil 剧烈放热沸腾。
//   没写 fx 的按 analyze 的现象派生。
// 组合不在库里时：面板提示「未收录」，玩家可以切到「化学」数据面板手输方程式让引擎演算兜底。
import { analyze } from './index.js';

// 预设实验库（无序二物质对）
const RULES = [
  // ===================== 一、剧烈反应 / 爆炸 / 强现象 =====================
  { a: 'Fe', b: 'O2', eq: 'Fe + O2 -> Fe3O4', title: '铁丝在氧气中燃烧（火星四射·生成黑色 Fe3O4）', fx: ['sparks', 'flash', 'heat'] },
  { a: 'Mg', b: 'O2', eq: 'Mg + O2 -> MgO', title: '镁条在氧气中燃烧（耀眼白光·火星）', fx: ['flash', 'sparks', 'smoke'] },
  { a: 'H2', b: 'O2', eq: 'H2 + O2 -> H2O', title: '氢气在氧气中燃烧（爆鸣·爆炸）', fx: ['boom', 'flash', 'heat'] },
  { a: 'H2O2', b: 'KI', eq: 'H2O2 -> H2O + O2', title: '大象牙膏（碘化钾催化双氧水·泡沫喷涌溢出）', fx: ['foam', 'heat', 'gas'] },
  { a: 'H2O2', b: 'MnO2', eq: 'H2O2 -> H2O + O2', title: '二氧化锰催化双氧水（剧烈放氧·泡沫溢出）', fx: ['foam', 'gas', 'heat'] },
  { a: 'Na', b: 'H2O', eq: 'Na + H2O -> NaOH + H2', title: '钠与水反应（浮熔游响红·爆燃）', fx: ['boom', 'flash', 'sparks', 'boil', 'smoke', 'gas'] },
  { a: 'K', b: 'H2O', eq: 'K + H2O -> KOH + H2', title: '钾与水反应（剧烈爆燃）', fx: ['boom', 'flash', 'sparks', 'boil', 'foam', 'smoke', 'gas'] },
  { a: 'Na2O', b: 'H2O', eq: 'Na2O + H2O -> NaOH', title: '氧化钠溶于水（剧烈放热沸腾）', fx: ['boil', 'heat'] },
  { a: 'CaO', b: 'H2O', eq: 'CaO + H2O -> Ca(OH)2', title: '生石灰遇水（放热沸腾）', fx: ['boil', 'heat', 'smoke'] },
  { a: 'NaClO', b: 'HCl', eq: 'NaClO + HCl -> NaCl + Cl2 + H2O', title: '84 消毒液遇洁厕灵（产生有毒氯气）', fx: ['gas', 'smoke'] },
  { a: 'KMnO4', b: 'HCl', eq: 'KMnO4 + HCl -> KCl + MnCl2 + Cl2 + H2O', title: '高锰酸钾氧化浓盐酸（黄绿色气体）', fx: ['gas', 'smoke', 'color'] },
  // ===================== 二、金属 + 酸（置换氢气）=====================
  { a: 'HCl', b: 'Zn', eq: 'Zn + HCl -> ZnCl2 + H2', title: '锌粒与稀盐酸（实验室制氢气）', fx: ['gas', 'heat'] },
  { a: 'HCl', b: 'Fe', eq: 'Fe + HCl -> FeCl2 + H2', title: '铁与稀盐酸（溶液变浅绿）', fx: ['gas', 'color'] },
  { a: 'HCl', b: 'Mg', eq: 'Mg + HCl -> MgCl2 + H2', title: '镁与稀盐酸（剧烈冒泡）', fx: ['gas', 'heat', 'smoke'] },
  { a: 'H2SO4', b: 'Zn', eq: 'Zn + H2SO4 -> ZnSO4 + H2', title: '锌粒与稀硫酸（制氢气）', fx: ['gas', 'heat'] },
  { a: 'H2SO4', b: 'Fe', eq: 'Fe + H2SO4 -> FeSO4 + H2', title: '铁与稀硫酸（溶液变浅绿）', fx: ['gas', 'color'] },
  // ===================== 三、金属 + 盐溶液（置换）=====================
  { a: 'CuSO4', b: 'Fe', eq: 'Fe + CuSO4 -> FeSO4 + Cu', title: '铁钉浸入硫酸铜（表面析出红色铜）', fx: ['color', 'precipitate'] },
  { a: 'CuSO4', b: 'Zn', eq: 'Zn + CuSO4 -> ZnSO4 + Cu', title: '锌粒置换硫酸铜中的铜', fx: ['color', 'precipitate'] },
  { a: 'Fe', b: 'CuCl2', eq: 'Fe + CuCl2 -> FeCl2 + Cu', title: '铁置换氯化铜中的铜', fx: ['color', 'precipitate'] },
  { a: 'Zn', b: 'CuCl2', eq: 'Zn + CuCl2 -> ZnCl2 + Cu', title: '锌置换氯化铜中的铜', fx: ['color', 'precipitate'] },
  { a: 'Fe', b: 'FeCl3', eq: 'Fe + FeCl3 -> FeCl2', title: '铁与氯化铁（棕黄变浅绿）', fx: ['color'] },
  { a: 'Cu', b: 'FeCl3', eq: 'Cu + FeCl3 -> CuCl2 + FeCl2', title: '铜与氯化铁（腐蚀铜板，溶液变蓝绿）', fx: ['color'] },
  // ===================== 四、中和反应（酸 + 碱）=====================
  { a: 'HCl', b: 'NaOH', eq: 'HCl + NaOH -> NaCl + H2O', title: '盐酸中和氢氧化钠', fx: ['heat'] },
  { a: 'H2SO4', b: 'NaOH', eq: 'H2SO4 + NaOH -> Na2SO4 + H2O', title: '硫酸中和氢氧化钠', fx: ['heat'] },
  { a: 'HCl', b: 'KOH', eq: 'HCl + KOH -> KCl + H2O', title: '盐酸中和氢氧化钾', fx: ['heat'] },
  { a: 'H2SO4', b: 'KOH', eq: 'H2SO4 + KOH -> K2SO4 + H2O', title: '硫酸中和氢氧化钾', fx: ['heat'] },
  { a: 'HCl', b: 'Ca(OH)2', eq: 'HCl + Ca(OH)2 -> CaCl2 + H2O', title: '盐酸中和石灰水', fx: ['heat'] },
  { a: 'H2SO4', b: 'Ca(OH)2', eq: 'H2SO4 + Ca(OH)2 -> CaSO4 + H2O', title: '硫酸中和石灰水（微溶）', fx: ['heat'] },
  { a: 'HCl', b: 'Ba(OH)2', eq: 'HCl + Ba(OH)2 -> BaCl2 + H2O', title: '盐酸中和氢氧化钡', fx: ['heat'] },
  { a: 'H2SO4', b: 'Ba(OH)2', eq: 'H2SO4 + Ba(OH)2 -> BaSO4 + H2O', title: '硫酸中和氢氧化钡（白色沉淀·放热）', fx: ['precipitate', 'heat'] },
  { a: 'HNO3', b: 'NaOH', eq: 'HNO3 + NaOH -> NaNO3 + H2O', title: '硝酸中和氢氧化钠', fx: ['heat'] },
  // ===================== 五、酸 + 碱（不溶性碱溶解）=====================
  { a: 'H2SO4', b: 'Cu(OH)2', eq: 'H2SO4 + Cu(OH)2 -> CuSO4 + H2O', title: '硫酸溶解氢氧化铜（蓝色沉淀消失）', fx: ['color'] },
  { a: 'HCl', b: 'Cu(OH)2', eq: 'HCl + Cu(OH)2 -> CuCl2 + H2O', title: '盐酸溶解氢氧化铜', fx: ['color'] },
  // ===================== 六、金属氧化物 + 酸 =====================
  { a: 'HCl', b: 'CuO', eq: 'CuO + HCl -> CuCl2 + H2O', title: '盐酸溶解氧化铜（黑色粉末消失，溶液变绿）', fx: ['color'] },
  { a: 'H2SO4', b: 'CuO', eq: 'CuO + H2SO4 -> CuSO4 + H2O', title: '硫酸溶解氧化铜（蓝色溶液）', fx: ['color'] },
  { a: 'HCl', b: 'ZnO', eq: 'HCl + ZnO -> ZnCl2 + H2O', title: '盐酸溶解氧化锌', fx: ['color'] },
  { a: 'H2SO4', b: 'ZnO', eq: 'H2SO4 + ZnO -> ZnSO4 + H2O', title: '硫酸溶解氧化锌', fx: ['color'] },
  { a: 'HCl', b: 'Na2O', eq: 'HCl + Na2O -> NaCl + H2O', title: '盐酸溶解氧化钠', fx: ['heat'] },
  { a: 'H2SO4', b: 'Na2O', eq: 'H2SO4 + Na2O -> Na2SO4 + H2O', title: '硫酸溶解氧化钠', fx: ['heat'] },
  { a: 'HCl', b: 'CaO', eq: 'HCl + CaO -> CaCl2 + H2O', title: '盐酸溶解氧化钙', fx: ['heat'] },
  { a: 'H2SO4', b: 'CaO', eq: 'H2SO4 + CaO -> CaSO4 + H2O', title: '硫酸溶解氧化钙（微溶）', fx: ['heat'] },
  // ===================== 七、酸 + 碳酸盐 / 碳酸氢盐（放 CO2）=====================
  { a: 'HCl', b: 'Na2CO3', eq: 'HCl + Na2CO3 -> NaCl + H2O + CO2', title: '盐酸与碳酸钠（剧烈冒泡）', fx: ['gas'] },
  { a: 'HCl', b: 'NaHCO3', eq: 'HCl + NaHCO3 -> NaCl + H2O + CO2', title: '盐酸与小苏打（剧烈冒泡）', fx: ['gas'] },
  { a: 'HCl', b: 'CaCO3', eq: 'HCl + CaCO3 -> CaCl2 + H2O + CO2', title: '盐酸与碳酸钙（鸡蛋壳/大理石冒泡）', fx: ['gas'] },
  { a: 'H2SO4', b: 'Na2CO3', eq: 'H2SO4 + Na2CO3 -> Na2SO4 + H2O + CO2', title: '硫酸与碳酸钠', fx: ['gas'] },
  { a: 'H2SO4', b: 'NaHCO3', eq: 'H2SO4 + NaHCO3 -> Na2SO4 + H2O + CO2', title: '硫酸与小苏打', fx: ['gas'] },
  { a: 'H2SO4', b: 'CaCO3', eq: 'H2SO4 + CaCO3 -> CaSO4 + H2O + CO2', title: '硫酸与碳酸钙（生成微溶硫酸钙）', fx: ['gas'] },
  { a: 'HCl', b: 'K2CO3', eq: 'HCl + K2CO3 -> KCl + H2O + CO2', title: '盐酸与碳酸钾', fx: ['gas'] },
  { a: 'H2SO4', b: 'K2CO3', eq: 'H2SO4 + K2CO3 -> K2SO4 + H2O + CO2', title: '硫酸与碳酸钾', fx: ['gas'] },
  { a: 'HCl', b: 'BaCO3', eq: 'HCl + BaCO3 -> BaCl2 + H2O + CO2', title: '盐酸与碳酸钡', fx: ['gas'] },
  { a: 'H2SO4', b: 'BaCO3', eq: 'H2SO4 + BaCO3 -> BaSO4 + H2O + CO2', title: '硫酸与碳酸钡（白色沉淀+气泡）', fx: ['gas', 'precipitate'] },
  { a: 'HNO3', b: 'Na2CO3', eq: 'HNO3 + Na2CO3 -> NaNO3 + H2O + CO2', title: '硝酸与碳酸钠', fx: ['gas'] },
  { a: 'HCl', b: 'Na2SO3', eq: 'HCl + Na2SO3 -> NaCl + SO2 + H2O', title: '盐酸与亚硫酸钠（刺激性气味气体）', fx: ['gas', 'smoke'] },
  { a: 'H2SO4', b: 'Na2SO3', eq: 'H2SO4 + Na2SO3 -> Na2SO4 + SO2 + H2O', title: '硫酸与亚硫酸钠（刺激性气味气体）', fx: ['gas', 'smoke'] },
  // ===================== 八、沉淀反应 =====================
  { a: 'HCl', b: 'AgNO3', eq: 'HCl + AgNO3 -> AgCl + HNO3', title: '盐酸与硝酸银（白色沉淀·检验氯离子）', fx: ['precipitate'] },
  { a: 'AgNO3', b: 'NaCl', eq: 'AgNO3 + NaCl -> AgCl + NaNO3', title: '硝酸银与氯化钠（白色沉淀）', fx: ['precipitate'] },
  { a: 'AgNO3', b: 'KCl', eq: 'AgNO3 + KCl -> AgCl + KNO3', title: '硝酸银与氯化钾（白色沉淀）', fx: ['precipitate'] },
  { a: 'H2SO4', b: 'BaCl2', eq: 'H2SO4 + BaCl2 -> BaSO4 + HCl', title: '硫酸与氯化钡（白色沉淀·检验硫酸根）', fx: ['precipitate'] },
  { a: 'CuSO4', b: 'BaCl2', eq: 'CuSO4 + BaCl2 -> BaSO4 + CuCl2', title: '硫酸铜与氯化钡（白色沉淀·溶液变绿）', fx: ['precipitate', 'color'] },
  { a: 'BaCl2', b: 'K2SO4', eq: 'BaCl2 + K2SO4 -> BaSO4 + KCl', title: '氯化钡与硫酸钾（白色沉淀）', fx: ['precipitate'] },
  { a: 'BaCl2', b: 'Na2SO4', eq: 'BaCl2 + Na2SO4 -> BaSO4 + NaCl', title: '氯化钡与硫酸钠（白色沉淀）', fx: ['precipitate'] },
  { a: 'ZnSO4', b: 'BaCl2', eq: 'ZnSO4 + BaCl2 -> BaSO4 + ZnCl2', title: '硫酸锌与氯化钡（白色沉淀）', fx: ['precipitate'] },
  { a: 'CuSO4', b: 'NaOH', eq: 'CuSO4 + NaOH -> Cu(OH)2 + Na2SO4', title: '硫酸铜与氢氧化钠（蓝色絮状沉淀）', fx: ['precipitate', 'color'] },
  { a: 'CuSO4', b: 'KOH', eq: 'CuSO4 + KOH -> Cu(OH)2 + K2SO4', title: '硫酸铜与氢氧化钾（蓝色沉淀）', fx: ['precipitate', 'color'] },
  { a: 'CuSO4', b: 'Ca(OH)2', eq: 'CuSO4 + Ca(OH)2 -> Cu(OH)2 + CaSO4', title: '硫酸铜与石灰水（配制波尔多液）', fx: ['precipitate', 'color'] },
  { a: 'CuCl2', b: 'NaOH', eq: 'CuCl2 + NaOH -> Cu(OH)2 + NaCl', title: '氯化铜与氢氧化钠（蓝色沉淀）', fx: ['precipitate', 'color'] },
  { a: 'FeCl3', b: 'NaOH', eq: 'FeCl3 + NaOH -> Fe(OH)3 + NaCl', title: '氯化铁与氢氧化钠（红褐色沉淀）', fx: ['precipitate', 'color'] },
  { a: 'FeCl3', b: 'KOH', eq: 'FeCl3 + KOH -> Fe(OH)3 + KCl', title: '氯化铁与氢氧化钾（红褐色沉淀）', fx: ['precipitate', 'color'] },
  { a: 'MgCl2', b: 'NaOH', eq: 'MgCl2 + NaOH -> Mg(OH)2 + NaCl', title: '氯化镁与氢氧化钠（白色沉淀）', fx: ['precipitate'] },
  { a: 'Na2CO3', b: 'CaCl2', eq: 'Na2CO3 + CaCl2 -> CaCO3 + NaCl', title: '碳酸钠与氯化钙（白色沉淀）', fx: ['precipitate'] },
  { a: 'Na2CO3', b: 'BaCl2', eq: 'Na2CO3 + BaCl2 -> BaCO3 + NaCl', title: '碳酸钠与氯化钡（白色沉淀）', fx: ['precipitate'] },
  { a: 'CaCl2', b: 'K2CO3', eq: 'CaCl2 + K2CO3 -> CaCO3 + KCl', title: '氯化钙与碳酸钾（白色沉淀）', fx: ['precipitate'] },
  { a: 'CaCl2', b: 'K2SO4', eq: 'CaCl2 + K2SO4 -> CaSO4 + KCl', title: '氯化钙与硫酸钾（微溶变浑）', fx: ['precipitate'] },
  { a: 'Ba(OH)2', b: 'Na2SO4', eq: 'Ba(OH)2 + Na2SO4 -> BaSO4 + NaOH', title: '氢氧化钡与硫酸钠（白色沉淀）', fx: ['precipitate'] },
  { a: 'Ba(OH)2', b: 'CuSO4', eq: 'Ba(OH)2 + CuSO4 -> BaSO4 + Cu(OH)2', title: '氢氧化钡与硫酸铜（两种沉淀）', fx: ['precipitate', 'color'] },
];

// 单一物质受热分解（需要加热才命中）：heat 由面板根据「下方有无火焰 / 加热开关」传进来
const DECOMP = [
  { a: 'NaHCO3', eq: 'NaHCO3 -> Na2CO3 + H2O + CO2', title: '小苏打受热分解（放出 CO2）', fx: ['gas'] },
  { a: 'Cu(OH)2', eq: 'Cu(OH)2 -> CuO + H2O', title: '氢氧化铜受热分解（蓝色变黑）', fx: ['color'] },
  { a: 'Fe(OH)3', eq: 'Fe(OH)3 -> Fe2O3 + H2O', title: '氢氧化铁受热分解（红褐色变红棕）', fx: ['color'] },
  { a: 'Al(OH)3', eq: 'Al(OH)3 -> Al2O3 + H2O', title: '氢氧化铝受热分解（白色固体失水）', fx: ['color'] },
];

// 视觉现象码 → 中文（面板徽章 + describePhenomena 文案）
export const FX_LABEL = {
  boom: '爆炸',
  flash: '强光',
  smoke: '烟/雾',
  heat: '放热',
  gas: '气泡',
  precipitate: '沉淀',
  color: '变色',
  sparks: '火星四射',
  foam: '泡沫溢出',
  boil: '剧烈放热沸腾',
};

// 常见产物颜色（视觉：溶液变色 / 沉淀 / 金属析出）；未知物种用默认淡色
export const SPECIES_COLOR = {
  CuSO4: '#2f7fd8',
  CuCl2: '#2a9e86',
  FeSO4: '#9fd39a',
  FeCl2: '#b9dcae',
  FeCl3: '#d8a63c',
  'Cu(OH)2': '#3b86d1',
  'Fe(OH)3': '#8a4b1f',
  'Mg(OH)2': '#eef2f4',
  AgCl: '#f2f2ee',
  BaSO4: '#f4f4f0',
  CaCO3: '#efeee6',
  BaCO3: '#f0efe8',
  CaSO4: '#eef0f0',
  Cu: '#b85c2e',
  Ag: '#d9dde2',
  Zn: '#aeb6bf',
  Fe: '#6b7078',
  Mg: '#c6ccd2',
  MnCl2: '#e8b7c8',
  Cl2: '#d8e86a',
  SO2: '#e6e6c4',
  CuO: '#1e1e22',
  HNO3: '#eef4fa',
  NaCl: '#eef3f8',
  KCl: '#eef3f8',
  NaNO3: '#eef3f8',
  KNO3: '#eef3f8',
  Na2SO4: '#eef3f8',
  K2SO4: '#eef3f8',
  Na2CO3: '#eef3f8',
  K2CO3: '#eef3f8',
  CuSO4_5H2O: '#2f7fd8',
  H2O: '#cfe8ff',
  CaCl2: '#eef3f8',
  NaOH: '#eef7ff',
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

function runAnalyze(eq, opts, rule) {
  let result;
  try {
    result = analyze(eq, opts);
  } catch (e) {
    result = { ok: false, error: String((e && e.message) || e), verdict: 'unknown' };
  }
  return { rule, equation: eq, result };
}

/**
 * 在容器内药品里找一条能用的预设实验（失败时由调用方走「化学」面板手输方程式演算兜底）。
 * @param {string[]} formulas 容器内已有化学式（不带系数/物态）
 * @param {object} opts analyze 的选项（T / forceFast / heat：受热分解需要 opts.heat === true）
 * @returns {{ rule, equation, result } | null}
 */
export function predictReaction(formulas, opts = {}) {
  const have = new Set((formulas || []).filter(Boolean));
  if (have.size < 1) return null;
  const aOpts = { ...opts };
  delete aOpts.heat; // heat 只是匹配开关，不传给 analyze 当未知参数
  // 单一物质：受热分解（有热才命中）
  if (have.size === 1) {
    if (!opts.heat) return null;
    const only = Array.from(have)[0];
    for (const d of DECOMP) {
      if (d.a === only) return runAnalyze(d.eq, aOpts, { ...d, b: null });
    }
    return null;
  }
  for (const r of RULES) {
    if (r.a === r.b) continue;
    if (!have.has(r.a) || !have.has(r.b)) continue;
    return runAnalyze(r.eq, aOpts, r);
  }
  return null;
}

/** 暴露规则表（测试 / 文档用） */
export function listRules() {
  return RULES.map((r) => ({ ...r }));
}

/** 暴露受热分解表 */
export function listDecompRules() {
  return DECOMP.map((r) => ({ ...r }));
}

export default {
  predictReaction, parseProducts, parseReactants, listRules, listDecompRules,
  SPECIES_COLOR, FX_LABEL,
};
