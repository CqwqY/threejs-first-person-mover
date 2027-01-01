// 实验沙盒 · 可添加的化学药品清单
// ---------------------------------------------------------------------------
// 字段：id 唯一键、name 显示名、formula 化学式（对应 chem/data.js 键名）、
//       kind 'liquid' | 'solid'、color 溶液/固体颜色（CSS 十六进制）、
//       state 'aq' | 'l'（液体）或 's'（固体）。
// 每条 formula 都必须能通过 chem 引擎 analyze() 配平（有单测守住）。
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

export default { REAGENTS, reagentById, reagentByFormula };
