// 实验沙盒 · 可添加的化学药品库（大库：指示剂 / 酸 / 碱 / 盐 / 单质 / 氧化物 / 有机物）
// ---------------------------------------------------------------------------
// 字段：id 唯一键、name 显示名、formula 化学式、category 分类、kind 'liquid' | 'solid' | 'gas'、
//       state 'aq' | 'l' | 's' | 'g'、color 外观色（CSS 十六进制）、note 外观说明（可选）。
// 颜色遵循真实物质外观（溶液按水合离子颜色，固体按单质/化合物颜色，气体按自身颜色）。
// 新条目允许热力学表（chem/data.js）未收录：它们能加入容器、有正确外观，只是不参与反应演算。
import { parseFormula } from './parse.js';
import { SPECIES_DATA, SPECIES_DATA_AQ } from './data.js';
import { describeAppearance, hasAppearance } from './appearance.js';

const R = (id, name, formula, category, kind, color, note, state) => ({
  id, name, formula, category, kind, color,
  state: state || (kind === 'liquid' ? 'aq' : kind === 'gas' ? 'g' : 's'),
  note: note || '',
});

export const REAGENTS = [
  // ===================== 指示剂 =====================
  R('litmus', '紫色石蕊试液', 'litmus', 'indicator', 'liquid', '#7a4fa0', '紫色溶液：遇酸变红、遇碱变蓝'),
  R('phenolphthalein', '无色酚酞试液', 'phenolphthalein', 'indicator', 'liquid', '#f2f4f6', '无色溶液：遇碱变红（pH 8.2~10）'),
  R('methyl_orange', '甲基橙试液', 'methylOrange', 'indicator', 'liquid', '#e0862b', '橙色溶液：遇酸变红、遇碱变黄'),

  // ===================== 酸（均为水溶液，无色） =====================
  R('hcl', '稀盐酸', 'HCl', 'acid', 'liquid', '#e8f4ff', '无色溶液，有挥发性'),
  R('h2so4', '稀硫酸', 'H2SO4', 'acid', 'liquid', '#f0f4f8', '无色黏稠液体'),
  R('hno3', '稀硝酸', 'HNO3', 'acid', 'liquid', '#eef4fa', '无色溶液，有氧化性'),
  R('h3po4', '磷酸', 'H3PO4', 'acid', 'liquid', '#f0f4f8', '无色溶液'),
  R('ch3cooh', '醋酸', 'CH3COOH', 'acid', 'liquid', '#f2f5f8', '无色有刺激性酸味的液体'),
  R('h2s', '氢硫酸', 'H2S', 'acid', 'liquid', '#eef4f4', '无色溶液，有臭鸡蛋气味'),
  R('h2s_g', '硫化氢气体', 'H2S', 'acid', 'gas', '#eef4f4', '无色有臭鸡蛋气味的有毒气体，密度大于空气', 'g'),

  // ===================== 碱 =====================
  R('naoh', '氢氧化钠溶液', 'NaOH', 'base', 'liquid', '#eef7ff', '无色强碱溶液，有滑腻感'),
  R('koh', '氢氧化钾溶液', 'KOH', 'base', 'liquid', '#eef7ff', '无色强碱溶液'),
  R('caoh2', '澄清石灰水', 'Ca(OH)2', 'base', 'liquid', '#f2f7f7', '无色透明溶液（饱和石灰水）'),
  R('baoh2', '氢氧化钡溶液', 'Ba(OH)2', 'base', 'liquid', '#f2f7f7', '无色强碱溶液'),
  R('nh3h2o', '氨水', 'NH3·H2O', 'base', 'liquid', '#eef6f6', '无色有刺激性气味的弱碱溶液'),
  R('nh3', '氨气', 'NH3', 'base', 'gas', '#eef4f4', '无色有刺激性气味的气体，密度小于空气（倒置集气瓶收集）', 'g'),
  R('mgoh2', '氢氧化镁', 'Mg(OH)2', 'base', 'solid', '#eef2f4', '白色难溶固体'),
  R('cuoh2', '氢氧化铜', 'Cu(OH)2', 'base', 'solid', '#2f86d1', '蓝色絮状沉淀'),
  R('feoh3', '氢氧化铁', 'Fe(OH)3', 'base', 'solid', '#8a4b1f', '红褐色沉淀'),
  R('aloh3', '氢氧化铝', 'Al(OH)3', 'base', 'solid', '#f2f4f4', '白色胶状固体'),

  // ===================== 盐 · 溶液 =====================
  R('nacl', '氯化钠溶液', 'NaCl', 'salt', 'liquid', '#eef3f8', '无色溶液'),
  R('kcl', '氯化钾溶液', 'KCl', 'salt', 'liquid', '#eef3f8', '无色溶液'),
  R('na2so4', '硫酸钠溶液', 'Na2SO4', 'salt', 'liquid', '#eef3f8', '无色溶液'),
  R('k2so4', '硫酸钾溶液', 'K2SO4', 'salt', 'liquid', '#eef3f8', '无色溶液'),
  R('nano3', '硝酸钠溶液', 'NaNO3', 'salt', 'liquid', '#eef3f8', '无色溶液'),
  R('kno3', '硝酸钾溶液', 'KNO3', 'salt', 'liquid', '#eef3f8', '无色溶液'),
  R('na2co3', '碳酸钠溶液', 'Na2CO3', 'salt', 'liquid', '#f0f5fa', '无色溶液，显碱性'),
  R('k2co3', '碳酸钾溶液', 'K2CO3', 'salt', 'liquid', '#f0f5fa', '无色溶液，显碱性'),
  R('nahco3_sol', '碳酸氢钠溶液', 'NaHCO3', 'salt', 'liquid', '#f2f6fa', '无色溶液'),
  R('cacl2', '氯化钙溶液', 'CaCl2', 'salt', 'liquid', '#f2f6fa', '无色溶液'),
  R('bacl2', '氯化钡溶液', 'BaCl2', 'salt', 'liquid', '#f2f6fa', '无色溶液'),
  R('mgcl2', '氯化镁溶液', 'MgCl2', 'salt', 'liquid', '#eef3f8', '无色溶液'),
  R('mgso4', '硫酸镁溶液', 'MgSO4', 'salt', 'liquid', '#eef3f8', '无色溶液'),
  R('znso4', '硫酸锌溶液', 'ZnSO4', 'salt', 'liquid', '#eef3f8', '无色溶液'),
  R('zncl2', '氯化锌溶液', 'ZnCl2', 'salt', 'liquid', '#eef3f8', '无色溶液'),
  R('cuso4', '硫酸铜溶液', 'CuSO4', 'salt', 'liquid', '#2f7fd8', '蓝色溶液（Cu2+ 水合离子）'),
  R('cucl2', '氯化铜溶液', 'CuCl2', 'salt', 'liquid', '#2a9e86', '蓝绿色溶液（浓时黄绿）'),
  R('cuno32', '硝酸铜溶液', 'Cu(NO3)2', 'salt', 'liquid', '#2f7fd8', '蓝色溶液'),
  R('feso4', '硫酸亚铁溶液', 'FeSO4', 'salt', 'liquid', '#9fd39a', '浅绿色溶液（Fe2+）'),
  R('fecl2', '氯化亚铁溶液', 'FeCl2', 'salt', 'liquid', '#b9dcae', '浅绿色溶液（Fe2+）'),
  R('fecl3', '氯化铁溶液', 'FeCl3', 'salt', 'liquid', '#d8a63c', '棕黄色溶液（Fe3+）'),
  R('feno33', '硝酸铁溶液', 'Fe(NO3)3', 'salt', 'liquid', '#d8a63c', '棕黄色溶液（Fe3+）'),
  R('agno3', '硝酸银溶液', 'AgNO3', 'salt', 'liquid', '#f7f9fb', '无色溶液，见光易分解'),
  R('pbno32', '硝酸铅溶液', 'Pb(NO3)2', 'salt', 'liquid', '#f2f6fa', '无色溶液，有毒'),
  R('kscn', '硫氰化钾溶液', 'KSCN', 'salt', 'liquid', '#eef3f8', '无色溶液，遇 Fe3+ 变血红色'),
  R('naclo', '次氯酸钠溶液', 'NaClO', 'salt', 'liquid', '#eef6f4', '无色溶液（84 消毒液有效成分）'),
  R('na2sio3', '硅酸钠溶液', 'Na2SiO3', 'salt', 'liquid', '#eef2f2', '无色黏稠液体（水玻璃）'),
  R('kbro3', '溴酸钾溶液', 'KBrO3', 'salt', 'liquid', '#eef3f8', '无色溶液'),

  // ===================== 盐 · 固体 =====================
  R('nacl_s', '氯化钠', 'NaCl', 'salt', 'solid', '#f4f5f6', '白色晶体（食盐）'),
  R('ki', '碘化钾', 'KI', 'salt', 'solid', '#f2f0e6', '白色晶体，催化双氧水分解（大象牙膏）'),
  R('nahco3', '小苏打', 'NaHCO3', 'salt', 'solid', '#f4f1e6', '白色粉末（碳酸氢钠）'),
  R('na2co3_s', '碳酸钠', 'Na2CO3', 'salt', 'solid', '#f2f2ee', '白色粉末（纯碱）'),
  R('k2co3_s', '碳酸钾', 'K2CO3', 'salt', 'solid', '#f2f2ee', '白色粉末'),
  R('caco3', '碳酸钙', 'CaCO3', 'salt', 'solid', '#efeee6', '白色难溶固体（大理石/石灰石）'),
  R('baco3', '碳酸钡', 'BaCO3', 'salt', 'solid', '#f0efe8', '白色难溶固体'),
  R('baso4', '硫酸钡', 'BaSO4', 'salt', 'solid', '#f4f4f0', '白色难溶固体'),
  R('agcl', '氯化银', 'AgCl', 'salt', 'solid', '#f2f2ee', '白色难溶固体，不溶于稀硝酸'),
  R('agbr', '溴化银', 'AgBr', 'salt', 'solid', '#efe3a8', '淡黄色难溶固体'),
  R('agi', '碘化银', 'AgI', 'salt', 'solid', '#e8d44d', '黄色难溶固体'),
  R('cuso4_c', '胆矾', 'CuSO4·5H2O', 'salt', 'solid', '#2f7fd8', '蓝色晶体（五水硫酸铜）'),
  R('kmno4', '高锰酸钾', 'KMnO4', 'salt', 'solid', '#6f2a56', '紫黑色晶体，溶液紫红'),
  R('k2cr2o7', '重铬酸钾', 'K2Cr2O7', 'salt', 'solid', '#d2571f', '橙红色晶体'),
  R('kclo3', '氯酸钾', 'KClO3', 'salt', 'solid', '#f2f2ee', '白色晶体，受热放氧'),
  R('nh4cl', '氯化铵', 'NH4Cl', 'salt', 'solid', '#f2f4f4', '白色晶体'),
  R('nh4no3', '硝酸铵', 'NH4NO3', 'salt', 'solid', '#f4f4f0', '白色晶体，溶解吸热'),
  R('na2so3', '亚硫酸钠', 'Na2SO3', 'salt', 'solid', '#f0f2f2', '白色粉末'),
  R('na2s', '硫化钠', 'Na2S', 'salt', 'solid', '#f2f0e6', '白色至淡黄色固体'),
  R('feso4_s', '硫酸亚铁', 'FeSO4', 'salt', 'solid', '#9fd39a', '浅绿色晶体（绿矾）'),
  R('znso4_s', '硫酸锌', 'ZnSO4', 'salt', 'solid', '#f2f3f4', '白色晶体'),
  R('mgso4_s', '硫酸镁', 'MgSO4', 'salt', 'solid', '#f2f3f4', '白色晶体（泻盐）'),
  R('caso4', '硫酸钙', 'CaSO4', 'salt', 'solid', '#eef0f0', '白色固体（石膏），微溶'),
  R('cuso4_s', '无水硫酸铜', 'CuSO4', 'salt', 'solid', '#f2f2ee', '白色粉末，遇水变蓝'),
  R('cuco3', '碱式碳酸铜', 'CuCO3', 'salt', 'solid', '#3f8f6e', '绿色固体（铜绿）'),
  R('fes', '硫化亚铁', 'FeS', 'salt', 'solid', '#1f2023', '黑色固体'),
  R('cus', '硫化铜', 'CuS', 'salt', 'solid', '#1c1c20', '黑色固体（黑色沉淀）'),

  // ===================== 单质 =====================
  R('zn', '锌粒', 'Zn', 'element', 'solid', '#aeb6bf', '银灰色金属颗粒'),
  R('fe', '铁粉', 'Fe', 'element', 'solid', '#6b7078', '灰黑色粉末'),
  R('fe_s', '铁钉', 'Fe', 'element', 'solid', '#8a8f96', '银灰色金属（表面有光泽）'),
  R('mg', '镁条', 'Mg', 'element', 'solid', '#c6ccd2', '银白色金属条，燃烧发耀眼白光'),
  R('cu', '铜片', 'Cu', 'element', 'solid', '#c87137', '紫红色金属片'),
  R('al', '铝片', 'Al', 'element', 'solid', '#c8cdd3', '银白色金属片'),
  R('na', '钠', 'Na', 'element', 'solid', '#cfd4d9', '银白色软金属，遇水剧烈反应'),
  R('k', '钾', 'K', 'element', 'solid', '#d6d9dc', '银白色软金属，遇水剧烈燃烧'),
  R('ca', '钙', 'Ca', 'element', 'solid', '#c2c8ce', '银白色金属（颗粒）'),
  R('c', '木炭', 'C', 'element', 'solid', '#22252a', '黑色多孔固体'),
  R('s', '硫粉', 'S', 'element', 'solid', '#e8d44d', '淡黄色粉末'),
  R('p', '红磷', 'P', 'element', 'solid', '#a33a2a', '暗红色粉末'),
  R('i2', '碘', 'I2', 'element', 'solid', '#3a2a4f', '紫黑色晶体，受热升华成紫色蒸气'),
  R('br2', '液溴', 'Br2', 'element', 'liquid', '#8c2f1c', '深红棕色发烟液体'),
  R('ag', '银片', 'Ag', 'element', 'solid', '#d9dde2', '银白色金属'),
  R('o2', '氧气', 'O2', 'element', 'gas', '#e6f3ff', '无色无味气体，助燃（铁丝在其中火星四射）', 'g'),
  R('h2', '氢气', 'H2', 'element', 'gas', '#eef6ff', '无色可燃气体，点燃爆鸣', 'g'),
  R('n2', '氮气', 'N2', 'element', 'gas', '#eef4ff', '无色无味气体，空气主要成分（78.08%）', 'g'),
  R('cl2', '氯气', 'Cl2', 'element', 'gas', '#a8d538', '黄绿色有刺激性气味的有毒气体，密度大于空气', 'g'),
  R('f2', '氟气', 'F2', 'element', 'gas', '#e2eda0', '淡黄绿色、极活泼的剧毒气体', 'g'),
  R('o3', '臭氧', 'O3', 'element', 'gas', '#9ed8f0', '淡蓝色、有鱼腥味的气体', 'g'),

  // ===================== 氧化物 =====================
  R('h2o', '水', 'H2O', 'oxide', 'liquid', '#cfe8ff', '无色透明液体', 'l'),
  R('h2o2', '双氧水', 'H2O2', 'oxide', 'liquid', '#e6f2ff', '无色液体，遇碘化钾/二氧化锰剧烈分解放氧（大象牙膏）', 'l'),
  R('cuo', '氧化铜', 'CuO', 'oxide', 'solid', '#232327', '黑色粉末'),
  R('fe2o3', '氧化铁', 'Fe2O3', 'oxide', 'solid', '#8e3b1e', '红棕色粉末（铁锈主要成分）'),
  R('fe3o4', '四氧化三铁', 'Fe3O4', 'oxide', 'solid', '#23262b', '黑色晶体，有磁性'),
  R('zno', '氧化锌', 'ZnO', 'oxide', 'solid', '#f2f1ea', '白色粉末（锌白）'),
  R('mgo', '氧化镁', 'MgO', 'oxide', 'solid', '#f4f4f0', '白色粉末'),
  R('cao', '生石灰', 'CaO', 'oxide', 'solid', '#f2f1ec', '白色块状固体'),
  R('na2o', '氧化钠', 'Na2O', 'oxide', 'solid', '#f0f0ec', '白色固体'),
  R('al2o3', '氧化铝', 'Al2O3', 'oxide', 'solid', '#f1f2f2', '白色难熔固体'),
  R('mno2', '二氧化锰', 'MnO2', 'oxide', 'solid', '#202020', '黑色粉末，常用催化剂'),
  R('sio2', '二氧化硅', 'SiO2', 'oxide', 'solid', '#e9eef2', '白色粉末/石英砂'),
  R('p2o5', '五氧化二磷', 'P4O10', 'oxide', 'solid', '#f5f5f0', '白色粉末，强吸水性'),
  R('co2', '二氧化碳', 'CO2', 'oxide', 'gas', '#eef4f8', '无色无味气体，密度大于空气，能使澄清石灰水变浑浊', 'g'),
  R('co', '一氧化碳', 'CO', 'oxide', 'gas', '#eef2f6', '无色无味剧毒气体', 'g'),
  R('so2', '二氧化硫', 'SO2', 'oxide', 'gas', '#eef0dc', '无色有刺激性气味的气体，密度大于空气', 'g'),
  R('no2', '二氧化氮', 'NO2', 'oxide', 'gas', '#b8421a', '红棕色有刺激性气味的气体，密度大于空气', 'g'),

  // ===================== 有机物 =====================
  R('ethanol', '乙醇', 'CH3CH2OH', 'organic', 'liquid', '#eef4f8', '无色有特殊香味的液体（酒精）', 'l'),
  R('methanol', '甲醇', 'CH3OH', 'organic', 'liquid', '#eef4f8', '无色易挥发的剧毒液体', 'l'),
  R('glucose', '葡萄糖', 'C6H12O6', 'organic', 'solid', '#f4f2ea', '白色晶体，易溶于水'),
  R('sucrose', '蔗糖', 'C12H22O11', 'organic', 'solid', '#f6f3ea', '白色晶体，易溶于水'),
  R('ch4', '甲烷', 'CH4', 'organic', 'gas', '#eef4f4', '无色无味可燃气体（天然气主要成分），密度小于空气', 'g'),
  R('ccl4', '四氯化碳', 'CCl4', 'organic', 'liquid', '#eef2f4', '无色不溶于水的液体', 'l'),
  R('benzene', '苯', 'C6H6', 'organic', 'liquid', '#eef2f6', '无色有特殊气味的液体，有毒', 'l'),
];

export const REAGENT_CATEGORIES = [
  ['acid', '酸'], ['base', '碱'], ['salt', '盐'], ['element', '单质'],
  ['oxide', '氧化物'], ['organic', '有机物'], ['indicator', '指示剂'],
];

export function reagentById(id) {
  return REAGENTS.find((r) => r.id === id) || null;
}

/** 按化学式找试剂（产物视觉用；找不到就返回 null，颜色回落默认） */
export function reagentByFormula(formula) {
  return REAGENTS.find((r) => r.formula === formula) || null;
}

// 玩家手输化学式：全角字符 / 下标（₂₃₄）/ 上标 都由 NFKC 归一，再去掉空白
export function normalizeFormula(raw) {
  return String(raw == null ? '' : raw).normalize('NFKC').replace(/\s+/g, '');
}

const DEFAULT_LIQUID = '#cfe8ff';
const DEFAULT_SOLID = '#d5d8dd';

/**
 * 玩家手输的化学式 → 可直接 contentsAdd 的试剂条目。
 * 解析失败抛 Error（message 是给玩给看的中文）；数据表里没有的物种仍可加入容器。
 * 外观（物态 / 颜色 / 溶解性）由 chem/appearance.js 统一给出：
 *   已知物种用查表真实颜色，未知物种按元素组成推算并标注 estimated。
 * known 表示是否在热力学数据表里（能参与反应演算）。
 * @returns {{ id, name, formula, category, state, kind, color, note, known, appearanceKnown, estimated }}
 */
export function reagentFromFormula(raw) {
  const formula = normalizeFormula(raw);
  if (!formula) throw new Error('请输入化学式');
  if (formula.length > 40) throw new Error('化学式太长');
  parseFormula(formula); // 未知元素 / 非法字符 / 括号不配对在这里抛错
  const preset = REAGENTS.find((r) => r.formula === formula);
  const app = describeAppearance(formula);
  if (preset) {
    return { ...preset, known: true, appearanceKnown: true, estimated: false };
  }

  const has = (tbl, k) => Object.prototype.hasOwnProperty.call(tbl, k);
  const aq = has(SPECIES_DATA_AQ, formula);
  // ⚠ 不能写 SPECIES_DATA[formula]?.state：SPECIES_DATA 是普通对象，'constructor' 这类键会被原型链命中
  const entry = has(SPECIES_DATA, formula) ? SPECIES_DATA[formula] : null;
  // 外观优先：外观表给的物态 / 颜色就是真实外观；只有外观表也没有时才退回热力学表物态
  let kind = app.kind;
  let state = app.state;
  let color = app.color;
  if (!app.known) {
    // 表里没收录的：先看热力学表的物态再叠加推算颜色
    if (aq || formula === 'H2O') { kind = 'liquid'; state = aq ? 'aq' : 'l'; }
    else if (entry && (entry.state === 'l' || entry.state === 'aq')) { kind = 'liquid'; state = entry.state; }
    else if (entry && entry.state === 'g') { kind = 'gas'; state = 'g'; }
    if (!color) color = kind === 'liquid' ? DEFAULT_LIQUID : DEFAULT_SOLID;
  }
  return {
    id: 'formula_' + formula,
    name: app.known ? app.name : formula,
    formula,
    category: 'formula',
    state,
    kind,
    color,
    note: app.note,
    known: !!(aq || entry),
    appearanceKnown: app.known,
    estimated: !app.known,
  };
}

/** 外观预览（面板输入框实时显示用，不抛错：非法输入返回 { error }） */
export function previewFormula(raw) {
  try {
    return reagentFromFormula(raw);
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
}

export { hasAppearance };
export default { REAGENTS, REAGENT_CATEGORIES, reagentById, reagentByFormula, reagentFromFormula, normalizeFormula, previewFormula };
