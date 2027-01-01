// 化学引擎 · 环境空气与气体密度（理想气体，25°C / 101.325 kPa）
// ---------------------------------------------------------------------------
// 实验室环境不是真空：空气有确定成分和密度（≈1.185 g/L）。
// 气体进入容器后按相对分子质量分层：比空气重的沉在底部、把空气从上口排出
// （向上排空气法），比空气轻的浮到上方、正放容器里会逸出，只有把集气瓶倒置
// 才能用向下排空气法收集。所有判定都从真实摩尔质量算，不写死某几种气体。
import { formulaMw } from './stoich.js';

export const T_K = 298.15;             // 室温 25°C
export const P_KPA = 101.325;          // 标准大气压
export const MOLAR_VOLUME_L = 24.465;  // 25°C 1 atm 下理想气体摩尔体积（L/mol）

// 干燥空气体积分数（NASA 标准海平面干空气，忽略氖/氦/氪等痕量组分）
export const AIR_COMPOSITION = Object.freeze([
  Object.freeze({ formula: 'N2',  name: '氮气',     ratio: 0.7808 }),
  Object.freeze({ formula: 'O2',  name: '氧气',     ratio: 0.2095 }),
  Object.freeze({ formula: 'Ar',  name: '氩气',     ratio: 0.0093 }),
  Object.freeze({ formula: 'CO2', name: '二氧化碳', ratio: 0.00042 }),
]);

/** 空气平均摩尔质量（g/mol）：由成分加权求和，≈28.97 */
export const AIR_MW = AIR_COMPOSITION.reduce(
  (sum, c) => sum + c.ratio * (formulaMw(c.formula) || 0), 0,
);
/** 空气密度（g/L）：M / Vm ≈ 1.1845 */
export const AIR_DENSITY = AIR_MW / MOLAR_VOLUME_L;

/** 某气体的摩尔质量 M（g/mol），未知返回 null */
export function gasMolarMass(formula) {
  return formulaMw(formula);
}

/** 某气体在室温常压下的密度（g/L）：rho = M / Vm */
export function gasDensity(formula) {
  const M = formulaMw(formula);
  return M ? M / MOLAR_VOLUME_L : null;
}

/** 相对空气的密度比（M / M_air）：>1 比空气重，<1 比空气轻 */
export function densityRatio(formula) {
  const M = formulaMw(formula);
  return M ? M / AIR_MW : null;
}

/** 密度分层：heavy 沉底 / light 上浮 / neutral 接近空气 */
export function gasLayer(formula) {
  const r = densityRatio(formula);
  if (r == null) return 'neutral';
  return r > 1.05 ? 'heavy' : r < 0.95 ? 'light' : 'neutral';
}

/** 一定质量的气体占多少升（L） */
export function gasVolumeL(formula, massG) {
  const rho = gasDensity(formula);
  return rho && Number(massG) > 0 ? Number(massG) / rho : 0;
}

/** 体积 V 升空气的物质的量（mol）与质量（g） */
export function airMolesOf(volumeL) {
  return Number(volumeL) > 0 ? Number(volumeL) / MOLAR_VOLUME_L : 0;
}
export function airMassOf(volumeL) {
  return airMolesOf(volumeL) * AIR_MW;
}

/** 按空气成分拆分 V 升空气里各气体的物质的量（mol） */
export function airCompositionMoles(volumeL) {
  const n = airMolesOf(volumeL);
  return AIR_COMPOSITION.map((c) => ({ ...c, mol: n * c.ratio }));
}

/**
 * 收集方法：
 * - 比空气重（或接近空气）：瓶口向上，气体沉底把空气从上方排出 → 'upward'（向上排空气法）
 * - 比空气轻：正放会逸出 → 'escapes'；集气瓶倒置后气体上浮到瓶底（倒置时的顶部）把空气向下排出 → 'downward'
 */
export function collectMethod(formula, invertedJar) {
  const layer = gasLayer(formula);
  if (layer === 'light') return invertedJar ? 'downward' : 'escapes';
  return 'upward';
}

/** 环境空气成分简述（用于 HUD / 面板） */
export function airCompositionText() {
  return 'N₂ 78.08% · O₂ 20.95% · Ar 0.93% · CO₂ 0.042%';
}

export default {
  T_K, P_KPA, MOLAR_VOLUME_L, AIR_COMPOSITION, AIR_MW, AIR_DENSITY,
  gasMolarMass, gasDensity, densityRatio, gasLayer, gasVolumeL,
  airMolesOf, airMassOf, airCompositionMoles, collectMethod, airCompositionText,
};
