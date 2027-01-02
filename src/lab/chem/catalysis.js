// 化学引擎 · 通用催化表（纯 ES module，无依赖）
// ---------------------------------------------------------------------------
// 催化剂改变动力学速率、不被消耗、不进入化学计量。
// 匹配规则：容器里存在催化剂物种 + 体系里存在该催化剂适用的反应物关键物种。
// ---------------------------------------------------------------------------

export const CATALYSTS = Object.freeze({
  MnO2: Object.freeze({ keys: ['H2O2', 'KClO3', 'KMnO4'], factor: 40, label: '二氧化锰催化', fx: ['foam', 'gas', 'heat'] }),
  KI:   Object.freeze({ keys: ['H2O2'], factor: 30, label: '碘离子催化', fx: ['foam', 'heat', 'gas'] }),
  FeCl3: Object.freeze({ keys: ['H2O2'], factor: 22, label: 'Fe³⁺ 催化', fx: ['foam', 'gas', 'heat'] }),
  CuSO4: Object.freeze({ keys: ['H2O2'], factor: 12, label: 'Cu²⁺ 催化', fx: ['gas'] }),
  Pt:   Object.freeze({ keys: ['H2', 'O2', 'NH3', 'SO2', 'C2H4'], factor: 1e8, label: '铂催化', fx: ['heat', 'flash'] }),
  Pd:   Object.freeze({ keys: ['H2', 'O2', 'C2H4'], factor: 1e8, label: '钯催化', fx: ['heat'] }),
  Ni:   Object.freeze({ keys: ['H2', 'O2', 'C2H4', 'CO'], factor: 1e5, label: '镍催化', fx: ['heat'] }),
  V2O5: Object.freeze({ keys: ['SO2', 'O2'], factor: 1e6, label: '五氧化二钒催化', fx: ['heat', 'smoke'] }),
  Ag:   Object.freeze({ keys: ['H2O2', 'C2H4', 'O2'], factor: 1e4, label: '银催化', fx: ['gas'] }),
  activated_carbon: Object.freeze({ keys: ['H2O2'], factor: 15, label: '活性炭催化', fx: ['gas'] }),
});

/** 容器的化学式集合里是否存在能催化该反应物的催化剂（催化剂本身不算反应物） */
export function catalysisFor(formulas, reactants = []) {
  const have = new Set((formulas || []).filter(Boolean));
  const rs = new Set((reactants || []).filter(Boolean));
  for (const [cat, info] of Object.entries(CATALYSTS)) {
    if (!have.has(cat) || rs.has(cat)) continue;
    if (info.keys.some((k) => rs.has(k) || have.has(k))) {
      return { catalyst: cat, factor: info.factor, label: info.label, fx: info.fx.slice() };
    }
  }
  return null;
}

/** 一个催化剂是否参与指定反应物体系（面板提示用） */
export function catalystNote(catalyst) {
  const c = CATALYSTS[catalyst];
  return c ? (c.label + '（加速反应，本身不被消耗）') : '';
}

export default { CATALYSTS, catalysisFor, catalystNote };
