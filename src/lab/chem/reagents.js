// 实验沙盒 · 可添加的化学药品清单
// ---------------------------------------------------------------------------
// 字段：id 唯一键、name 显示名、formula 化学式（对应 chem/data.js 键名）、
//       kind 'liquid' | 'solid'、color 溶液/固体颜色（CSS 十六进制）、
//       state 'aq' | 'l'（液体）或 's'（固体）。
// 每条 formula 都必须能通过 chem 引擎 analyze() 配平（有单测守住）。
import { parseFormula } from './parse.js';
import { SPECIES_DATA, SPECIES_DATA_AQ } from './data.js';
import { SPECIES_COLOR } from './predict.js';

export const REAGENTS = [
  // ---- 溶液 ----
  { id: 'h2o', name: '水', formula: 'H2O', state: 'l', kind: 'liquid', color: '#cfe8ff' },
  { id: 'hcl', name: '稀盐酸', formula: 'HCl', state: 'aq', kind: 'liquid', color: '#e8f4ff' },
  { id: 'h2so4', name: '稀硫酸', formula: 'H2SO4', state: 'aq', kind: 'liquid', color: '#f0f4f8' },
  { id: 'naoh', name: '氢氧化钠溶液', formula: 'NaOH', state: 'aq', kind: 'liquid', color: '#eef7ff' },
  { id: 'cuso4', name: '硫酸铜溶液', formula: 'CuSO4', state: 'aq', kind: 'liquid', color: '#2f7fd8' },
  { id: 'agno3', name: '硝酸银溶液', formula: 'AgNO3', state: 'aq', kind: 'liquid', color: '#f7f9fb' },
  { id: 'nacl', name: '氯化钠溶液', formula: 'NaCl', state: 'aq', kind: 'liquid', color: '#eef3f8' },
  { id: 'na2co3', name: '碳酸钠溶液', formula: 'Na2CO3', state: 'aq', kind: 'liquid', color: '#f0f5fa' },
  { id: 'bacl2', name: '氯化钡溶液', formula: 'BaCl2', state: 'aq', kind: 'liquid', color: '#f2f6fa' },
  { id: 'cacl2', name: '氯化钙溶液', formula: 'CaCl2', state: 'aq', kind: 'liquid', color: '#f2f6fa' },
  { id: 'fecl3', name: '氯化铁溶液', formula: 'FeCl3', state: 'aq', kind: 'liquid', color: '#d8a63c' },
  // ---- 固体 ----
  { id: 'zn', name: '锌粒', formula: 'Zn', state: 's', kind: 'solid', color: '#aeb6bf' },
  { id: 'fe', name: '铁粉', formula: 'Fe', state: 's', kind: 'solid', color: '#6b7078' },
  { id: 'mg', name: '镁条', formula: 'Mg', state: 's', kind: 'solid', color: '#c6ccd2' },
  { id: 'cu', name: '铜片', formula: 'Cu', state: 's', kind: 'solid', color: '#c87137' },
  { id: 'caco3', name: '碳酸钙', formula: 'CaCO3', state: 's', kind: 'solid', color: '#efeee6' },
  { id: 'cuo', name: '氧化铜', formula: 'CuO', state: 's', kind: 'solid', color: '#232327' },
  { id: 'nahco3', name: '小苏打', formula: 'NaHCO3', state: 's', kind: 'solid', color: '#f4f1e6' },
  { id: 'kmno4', name: '高锰酸钾', formula: 'KMnO4', state: 's', kind: 'solid', color: '#6f2a56' },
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
 * 解析失败抛 Error（message 是给玩家看的中文）；数据表里没有的物种仍可加入容器（known:false），
 * 只是热力学表里没有它，反应分析不会把它算进任何规则。
 * @returns {{ id, name, formula, state, kind, color, known: boolean }}
 */
export function reagentFromFormula(raw) {
  const formula = normalizeFormula(raw);
  if (!formula) throw new Error('请输入化学式');
  if (formula.length > 40) throw new Error('化学式太长');
  parseFormula(formula); // 未知元素 / 非法字符 / 括号不配对在这里抛错
  const preset = REAGENTS.find((r) => r.formula === formula);
  if (preset) return { ...preset, known: true };

  const has = (tbl, k) => Object.prototype.hasOwnProperty.call(tbl, k);
  const aq = has(SPECIES_DATA_AQ, formula);
  // ⚠ 不能写 SPECIES_DATA[formula]?.state：SPECIES_DATA 是普通对象，'constructor' 这类键会被原型链命中
  const entry = has(SPECIES_DATA, formula) ? SPECIES_DATA[formula] : null;
  let kind = 'solid';
  if (aq || formula === 'H2O') kind = 'liquid';
  else if (entry && (entry.state === 'l' || entry.state === 'aq')) kind = 'liquid';
  const color = SPECIES_COLOR[formula] || (kind === 'liquid' ? DEFAULT_LIQUID : DEFAULT_SOLID);
  return {
    id: 'formula_' + formula,
    name: formula,
    formula,
    state: kind === 'liquid' ? (aq ? 'aq' : 'l') : 's',
    kind,
    color,
    known: !!(aq || entry),
  };
}

export default { REAGENTS, reagentById, reagentByFormula, reagentFromFormula, normalizeFormula };
