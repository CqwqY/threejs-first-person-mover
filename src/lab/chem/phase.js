// 化学引擎 · 热物性、比热容与固液气六相变（纯函数，不依赖 Three.js / DOM）
// ---------------------------------------------------------------------------
// 单位约定：
//   T / Tm / Tb / Tsub : K
//   c                  : J/(g·K)（比热容，随物态不同）
//   Lf / Lv / Lsub     : J/g（潜热）
//   Q                  : J
//   mass               : g
// ---------------------------------------------------------------------------
// 相变只改 contents 条目的 phase / kind / name，formula 保持不变，
// 保证化学计量与反应引擎始终按同一化学式处理。
// ---------------------------------------------------------------------------

export const T_AMBIENT = 298.15;   // 室温 25°C
export const R_LATM = 0.082057366; // L·atm/(mol·K)，气体网络压强计算共用

export const PHASE_KIND = Object.freeze({ solid: 'solid', liquid: 'liquid', gas: 'gas' });

/**
 * 中学常见物质热物性表。
 * c: { s, l, g }（J/(g·K)）；Tm 熔点 / Tb 沸点 / Tsub 升华点（K）；
 * Lf 熔化热 / Lv 汽化热 / Lsub 升华热（J/g）；
 * noLiquid: true 表示常压无液相（干冰 CO2）；
 * sublimes: true 表示常压加热先升华（碘）；sublimeT 升华温度（K）。
 * 数据来源：CRC Handbook / NIST Chemistry WebBook / 中学物理教材常用值。
 */
export const THERMO_PROPS = Object.freeze({
  'H2O': {
    c: { s: 2.09, l: 4.186, g: 2.01 },
    Tm: 273.15, Tb: 373.15, Lf: 333.5, Lv: 2257,
    names: { s: '冰', l: '水', g: '水蒸气' },
  },
  'I2': {
    c: { s: 0.214, l: 0.291, g: 0.155 },
    Tm: 386.85, Tb: 457.4, Lf: 62.4, Lv: 165,
    sublimes: true, sublimeT: 352, Lsub: 165,
    names: { s: '固态碘', l: '液态碘', g: '碘蒸气' },
  },
  'CO2': {
    c: { s: 1.02, l: 1.6, g: 0.846 },
    noLiquid: true, Tsub: 194.7, Lsub: 571,
    names: { s: '干冰', l: '液态二氧化碳', g: '二氧化碳' },
  },
  'CH3CH2OH': {
    c: { s: 1.7, l: 2.44, g: 1.43 },
    Tm: 158.9, Tb: 351.4, Lf: 108, Lv: 846,
    names: { s: '固态乙醇', l: '乙醇', g: '乙醇蒸气' },
  },
  'C25H52': {
    c: { s: 2.1, l: 2.3, g: 1.9 },
    Tm: 330, Tb: 640, Lf: 200, Lv: 320,
    names: { s: '石蜡', l: '熔融石蜡', g: '石蜡蒸气' },
  },
  'Hg': {
    c: { s: 0.14, l: 0.139, g: 0.104 },
    Tm: 234.32, Tb: 629.88, Lf: 11.4, Lv: 285,
    names: { s: '固态汞', l: '汞', g: '汞蒸气' },
  },
  'Fe': {
    c: { s: 0.449, l: 0.82, g: 0.46 },
    Tm: 1811, Tb: 3134, Lf: 247, Lv: 6090,
    names: { s: '铁', l: '熔融铁', g: '铁蒸气' },
  },
  'Cu': {
    c: { s: 0.385, l: 0.62, g: 0.35 },
    Tm: 1357.77, Tb: 2835, Lf: 209, Lv: 4730,
    names: { s: '铜', l: '熔融铜', g: '铜蒸气' },
  },
  'S': {
    c: { s: 0.71, l: 0.75, g: 0.71 },
    Tm: 388.36, Tb: 717.8, Lf: 38.1, Lv: 326,
    names: { s: '硫', l: '熔融硫', g: '硫蒸气' },
  },
  'Na': {
    c: { s: 1.23, l: 1.32, g: 0.67 },
    Tm: 370.87, Tb: 1156, Lf: 113, Lv: 4260,
    names: { s: '钠', l: '熔融钠', g: '钠蒸气' },
  },
  'CCl4': {
    c: { s: 0.9, l: 0.9, g: 0.55 },
    Tm: 250.3, Tb: 349.9, Lf: 16.3, Lv: 195,
    names: { s: '固态四氯化碳', l: '四氯化碳', g: '四氯化碳蒸气' },
  },
  'CH3COOH': {
    c: { s: 1.5, l: 2.18, g: 1.2 },
    Tm: 289.8, Tb: 391.2, Lf: 195, Lv: 402,
    names: { s: '冰醋酸', l: '醋酸', g: '醋酸蒸气' },
  },
  'C10H8': {
    c: { s: 1.2, l: 1.7, g: 1.1 },
    Tm: 353.4, Tb: 491.1, Lf: 146, Lv: 352,
    names: { s: '萘', l: '熔融萘', g: '萘蒸气' },
  },
  'Br2': {
    c: { s: 0.47, l: 0.47, g: 0.36 },
    Tm: 265.8, Tb: 331.9, Lf: 66, Lv: 183,
    names: { s: '固态溴', l: '液溴', g: '溴蒸气' },
  },
  'P4': {
    c: { s: 0.75, l: 0.95, g: 0.55 },
    Tm: 317.3, Tb: 553.7, Lf: 16.7, Lv: 160,
    names: { s: '白磷', l: '熔融白磷', g: '白磷蒸气' },
  },
});

// 未知物质按物态给保守估算比热（J/(g·K)），不置 0，避免数值爆炸
const FALLBACK_C = Object.freeze({ s: 0.8, l: 2.0, g: 1.0 });

/** 取物性条目（兼容带状态后缀的化学式） */
export function phaseProps(formula) {
  if (typeof formula !== 'string') return null;
  const base = formula.replace(/\((s|l|g|aq)\)$/i, '').trim();
  return THERMO_PROPS[base] || THERMO_PROPS[formula] || null;
}

/** 由 content 条目推导相态 */
export function contentPhase(c) {
  if (!c) return 'liquid';
  if (c.phase === 'solid' || c.phase === 'liquid' || c.phase === 'gas') return c.phase;
  return c.kind === 'gas' ? 'gas' : c.kind === 'solid' ? 'solid' : 'liquid';
}

/** 比热容 c（J/(g·K)）；未知物质返回估算值 */
export function specificHeat(formula, phase) {
  const p = phaseProps(formula);
  const key = phase === 'solid' ? 's' : phase === 'gas' ? 'g' : 'l';
  const v = p && p.c && p.c[key];
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return { value: v, estimated: false };
  return { value: FALLBACK_C[key], estimated: true };
}

/** 体系总热容 C = Σ m·c（J/K） */
export function heatCapacity(contents) {
  if (!Array.isArray(contents)) return 0;
  let C = 0;
  for (const c of contents) {
    const m = Number(c && c.mass);
    if (!(m > 0)) continue;
    C += m * specificHeat(c.formula, contentPhase(c)).value;
  }
  return C;
}

/** 某物质在某相态下的中文名称 */
export function phaseName(formula, phase, fallback) {
  const p = phaseProps(formula);
  const key = phase === 'solid' ? 's' : phase === 'gas' ? 'g' : 'l';
  if (p && p.names && p.names[key]) return p.names[key];
  return fallback || formula || '';
}

/** 相变中文动作名 */
export function transitionName(from, to) {
  if (from === 'solid' && to === 'liquid') return '熔化';
  if (from === 'liquid' && to === 'solid') return '凝固';
  if (from === 'liquid' && to === 'gas') return '汽化';
  if (from === 'gas' && to === 'liquid') return '液化';
  if (from === 'solid' && to === 'gas') return '升华';
  if (from === 'gas' && to === 'solid') return '凝华';
  return '相变';
}

/**
 * 列出当前 contents 在 temperatureK 附近按温度排序的相变点。
 * 每个元素 { T, from, to, L, formula, entries:[content] }。
 */
export function transitionsOf(contents, T) {
  const out = [];
  const baseT = Number.isFinite(T) ? T : T_AMBIENT;
  for (const c of contents || []) {
    const m = Number(c && c.mass);
    if (!(m > 0)) continue;
    const p = phaseProps(c.formula);
    if (!p) continue;
    const ph = contentPhase(c);
    const push = (temp, from, to, L) => {
      if (!Number.isFinite(temp) || !(L > 0)) return;
      out.push({ T: temp, from, to, L, formula: c.formula, entries: [c] });
    };
    if (p.noLiquid) {
      if (ph === 'solid') push(p.Tsub, 'solid', 'gas', p.Lsub);
      else if (ph === 'gas') push(p.Tsub, 'gas', 'solid', p.Lsub);
      continue;
    }
    if (p.sublimes && ph === 'solid' && baseT <= p.sublimeT) {
      push(p.sublimeT, 'solid', 'gas', p.Lsub || p.Lf + p.Lv);
      continue;
    }
    if (p.sublimes && ph === 'gas' && baseT <= p.sublimeT) {
      push(p.sublimeT, 'gas', 'solid', p.Lsub || p.Lf + p.Lv);
      continue;
    }
    if (ph === 'solid') push(p.Tm, 'solid', 'liquid', p.Lf);
    else if (ph === 'liquid') {
      push(p.Tm, 'liquid', 'solid', p.Lf);
      push(p.Tb, 'liquid', 'gas', p.Lv);
    } else if (ph === 'gas') push(p.Tb, 'gas', 'liquid', p.Lv);
  }
  // 同一温度的相变合并成一组，保证潜热平台温度一致；
  // 每种物质潜热不同，所以按条目保存 L，不能用组级单一 L 覆盖。
  out.sort((a, b) => a.T - b.T);
  const groups = [];
  for (const t of out) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(last.T - t.T) < 0.01 && last.from === t.from && last.to === t.to) {
      last.entries.push(...t.entries);
      last.latent.set(t.formula, t.L);
    } else {
      const g = { T: t.T, from: t.from, to: t.to, L: t.L, formula: t.formula, entries: t.entries.slice() };
      g.latent = new Map([[t.formula, t.L]]);
      groups.push(g);
    }
  }
  return groups;
}

/** 把一条 content 的部分/全部质量转到新相（拆分条目，保留 formula） */
function convertPhase(contents, entry, fraction, to) {
  const m = Number(entry.mass) || 0;
  const moved = m * Math.max(0, Math.min(1, fraction));
  if (!(moved > 0)) return null;
  entry.mass = m - moved;
  const clone = { ...entry, mass: moved, phase: to, kind: PHASE_KIND[to] };
  const baseName = entry.baseName || entry.name;
  clone.baseName = baseName;
  clone.name = phaseName(entry.formula, to, baseName);
  if (entry.baseName == null) entry.baseName = baseName;
  entry.name = phaseName(entry.formula, contentPhase(entry), baseName);
  contents.push(clone);
  return clone;
}

/** 清理质量为 0 的条目，并合并同化学式同相态的条目 */
function prune(contents) {
  for (let i = contents.length - 1; i >= 0; i--) {
    if (!(Number(contents[i].mass) > 1e-9)) contents.splice(i, 1);
  }
  for (let i = 0; i < contents.length; i++) {
    const a = contents[i];
    for (let j = contents.length - 1; j > i; j--) {
      const b = contents[j];
      if (b.formula !== a.formula || contentPhase(b) !== contentPhase(a)) continue;
      a.mass = (Number(a.mass) || 0) + (Number(b.mass) || 0);
      if (a.mol != null) a.mol = a.mass / (a.mw || 1);
      contents.splice(j, 1);
    }
  }
}

// ---------------------------------------------------------------------------
// 溶解（固体 → 溶液）
// ---------------------------------------------------------------------------
// 室温溶解度（g / 100 g 水）。未列出的可溶固体按 20 处理；不溶固体不在此表也不默认可溶。
// 数据来源：人教版初中化学 / 高中化学教材附表，25 ℃。
export const SOLUBILITY_G_PER_100G = Object.freeze({
  NaCl: 36, KCl: 34.7, KNO3: 31.6, NH4Cl: 38, NH4NO3: 192, NaNO3: 92, K2SO4: 11.1,
  Na2SO4: 28, MgSO4: 35, ZnSO4: 54, CuSO4: 20, 'CuSO4·5H2O': 20, FeSO4: 26, FeCl2: 62, FeCl3: 91,
  Na2CO3: 30, K2CO3: 111, NaHCO3: 9.6, CaCl2: 74, BaCl2: 36, MgCl2: 54, AgNO3: 170, KI: 144,
  KBr: 68, KMnO4: 6.4, Na2SO3: 26, Na2S: 19, NH4HCO3: 21, 'C12H22O11': 200, KSCN: 177,
  NaOH: 109, KOH: 110, 'H2C2O4': 9.5, CH3COONa: 46, Na2S2O3: 70, K2Cr2O7: 13, K2CrO4: 63,
});
// 明确不溶于水的固体（金属、氧化物、沉淀、非金属单质等）
export const INSOLUBLE_SOLIDS = Object.freeze(new Set([
  'AgCl', 'BaSO4', 'CaSO4', 'CaCO3', 'BaCO3', 'Cu(OH)2', 'Fe(OH)3', 'Fe(OH)2', 'Mg(OH)2', 'Al(OH)3',
  'CuO', 'Fe2O3', 'Fe3O4', 'ZnO', 'MgO', 'CaO', 'Na2O', 'Al2O3', 'SiO2', 'MnO2', 'P2O5', 'CuS', 'FeS', 'PbS',
  'Cu', 'Ag', 'Fe', 'Zn', 'Mg', 'Na', 'K', 'Al', 'Ca', 'CuCO3', 'Cu2(OH)2CO3', 'Ca3(PO4)2', 'AgBr', 'AgI', 'PbI2',
  'C', 'S', 'P', 'I2', 'Br2', 'CuO·H2O', 'FeOOH', 'Ca(OH)2', 'MgCO3', 'CaSO3', 'BaSO3', 'Fe(OH)2',
]));
// 溶解热（kJ / mol，正值放热）。未列出的按 0 处理（多数盐溶解热较小）。
export const HEAT_OF_SOLUTION_KJ_MOL = Object.freeze({
  NaOH: -44.5, KOH: -57.6, CaO: -63.7, 'H2SO4': -95, Na: -1,
  NH4NO3: 25.7, NH4Cl: 14.8, KNO3: 34.9, NH4HCO3: 27,
  'C12H22O11': 6, KCl: 17.2, NaCl: 3.9, NaNO3: 20.4,
});

/**
 * 推进一步固体溶解。
 * @param {Array} contents 容器内容物（会被原地修改）
 * @param {number} dt 秒
 * @param {object} opts { T: K, colorOf: (formula) => css 颜色, mwOf: (formula) => g/mol }
 * @returns {{ dissolvedG: number, heatJ: number, sat: string[] }} 本次溶解的克数、放热量（J，负为吸热）、达到饱和的物质
 */
export function stepDissolution(contents, dt, opts = {}) {
  const res = { dissolvedG: 0, heatJ: 0, sat: [] };
  if (!Array.isArray(contents) || !(dt > 0)) return res;
  const water = contents.filter((c) => c && c.kind === 'liquid' && (c.formula === 'H2O' || c.solvent === true));
  const waterG = water.reduce((s, c) => s + (Number(c.mass) || 0), 0);
  if (waterG <= 1e-6) return res;
  const T = Number(opts.T) || T_AMBIENT;
  const colorOf = typeof opts.colorOf === 'function' ? opts.colorOf : () => '#cfe8ff';
  const mwOf = typeof opts.mwOf === 'function' ? opts.mwOf : () => 100;
  // 搅拌 / 加快：温度越高溶解越快（Arrhenius 简化）
  const rate = 0.06 * (1 + Math.max(0, T - T_AMBIENT) / 40); // 每秒最多溶解 "水质量 × rate" 克
  for (const c of contents) {
    if (!c || c.kind !== 'solid' || !(Number(c.mass) > 1e-6)) continue;
    const f = String(c.formula || '');
    if (INSOLUBLE_SOLIDS.has(f)) continue;
    const sol = SOLUBILITY_G_PER_100G[f];
    if (sol == null) continue; // 未收录溶解度：不溶解（保守，避免把不该溶的固体溶掉）
    // 已溶解的同种溶质
    const dis = contents.find((x) => x !== c && x.kind === 'liquid' && x.formula === f && x.dissolved === true);
    const disG = dis ? Number(dis.mass) || 0 : 0;
    const capG = sol * waterG / 100;
    const room = capG - disG;
    if (room <= 1e-6) { if (res.sat.indexOf(f) < 0) res.sat.push(f); continue; }
    const want = Math.min(Number(c.mass), room, waterG * rate * dt);
    if (!(want > 1e-7)) continue;
    c.mass -= want;
    if (c.mass <= 1e-6) { c.mass = 0; }
    if (dis) dis.mass = disG + want;
    else {
      const mw = mwOf(f);
      contents.push({ formula: f, kind: 'liquid', phase: 'liquid', mass: want, mol: mw > 0 ? want / mw : null, mw, color: colorOf(f), dissolved: true, name: f });
    }
    res.dissolvedG += want;
    const dh = HEAT_OF_SOLUTION_KJ_MOL[f];
    if (dh) {
      const mw = mwOf(f);
      // dh 单位 kJ/mol × 物质的量 = kJ，换成 J 要 × 1000；负 ΔH（放热）→ 体系得正热
      if (mw > 0) res.heatJ += -dh * (want / mw) * 1000;
    }
  }
  for (let i = contents.length - 1; i >= 0; i--) {
    if (contents[i] && contents[i].kind === 'solid' && !(Number(contents[i].mass) > 1e-6)) contents.splice(i, 1);
  }
  return res;
}

/**
 * 结晶（溶液 → 固体）：溶液里溶质超过当前温度下的溶解度时析出晶体；水蒸干时全部析出。
 * 溶解度随温度变化用简化 van't Hoff 修正（s(T) = s25 · exp(k·(1/298 − 1/T))），
 * k 取自常见教材：KNO₃ 等溶解度随温度变化大的取大值，NaCl 几乎不变取 0。
 * 与 stepDissolution 互为逆过程，两者用同一张溶解度表，达到平衡后不再来回搬。
 * @returns {{ precipG: number, products: string[] }}
 */
export const SOLUBILITY_TEMP_K = Object.freeze({
  KNO3: 3040, NH4NO3: 1700, NH4Cl: 1450, K2Cr2O7: 1900, K2CO3: 1500, NaNO3: 1500,
  CuSO4: 1150, 'CuSO4·5H2O': 1150, KCl: 1300, MgSO4: 800, Na2SO4: 1100, 'C12H22O11': 1100,
  KBr: 1000, KI: 600, NaCl: 160, AgNO3: 900, BaCl2: 600, CaCl2: 300,
});
// s(T) = s25 · exp(−k·(1/T − 1/298.15))。k 由教材溶解度表反推（KNO3：25℃ 31.6 → 100℃ 246 g/100 g 水，k ≈ 3040 K）
export function solubilityAt(formula, T) {
  const s25 = SOLUBILITY_G_PER_100G[formula];
  if (s25 == null) return null;
  const k = SOLUBILITY_TEMP_K[formula] != null ? SOLUBILITY_TEMP_K[formula] : 800;
  return s25 * Math.exp(-k * (1 / Math.max(250, Math.min(400, T)) - 1 / 298.15));
}
export function stepCrystallization(contents, opts = {}) {
  const res = { precipG: 0, products: [] };
  if (!Array.isArray(contents) || !contents.length) return res;
  const T = Number(opts.T) || T_AMBIENT;
  const colorOf = typeof opts.colorOf === 'function' ? opts.colorOf : () => '#f0f0e8';
  const mwOf = typeof opts.mwOf === 'function' ? opts.mwOf : () => 100;
  const water = contents.filter((c) => c && c.kind === 'liquid' && (c.formula === 'H2O' || c.solvent === true));
  const waterG = water.reduce((s, c) => s + (Number(c.mass) || 0), 0);
  for (const c of contents) {
    if (!c || c.kind !== 'liquid' || c.formula === 'H2O' || Number(c.mass) <= 1e-6) continue;
    const f = String(c.formula || '');
    const s = SOLUBILITY_G_PER_100G[f] != null ? solubilityAt(f, T) : null;
    // 未收录溶解度的溶质：水干了也析出；有水时保持溶解（不擅自沉淀）
    let capG = 0;
    if (waterG > 1e-6) { if (s == null) continue; capG = s * waterG / 100; }
    const over = Number(c.mass) - capG;
    // 阈值 0.005 g：饱和边界上的浮点抖动不算过饱和，否则会在「恰好饱和」处反复析出 1e-6 g
    if (over <= 0.005) continue;
    c.mass = Number(c.mass) - over;
    if (c.mass <= 1e-6) c.mass = 0;
    const existing = contents.find((x) => x !== c && x.kind === 'solid' && x.formula === f);
    if (existing) existing.mass = Number(existing.mass) + over;
    else contents.push({ formula: f, kind: 'solid', phase: 'solid', mass: over, mw: mwOf(f), color: colorOf(f), name: f, crystal: true });
    res.precipG += over;
    if (res.products.indexOf(f) < 0) res.products.push(f);
  }
  for (let i = contents.length - 1; i >= 0; i--) {
    const x = contents[i];
    if (x && x.kind === 'liquid' && x.formula !== 'H2O' && !(Number(x.mass) > 1e-6)) contents.splice(i, 1);
  }
  return res;
}

/**
 * 给容器体系输入热量 Q（J），推进温度与相变。
 * 直接修改 item.temperatureK 与 item.contents；返回 { T, events, changed, Qused }。
 * events: [{ type:'melt'|'freeze'|'vaporize'|'condense'|'sublime'|'deposit', formula, name, mass, T }]
 */
export function stepThermal(item, Q, dt = 0, opts = {}) {
  if (!item || !Array.isArray(item.contents)) {
    return { T: T_AMBIENT, events: [], changed: false, Qused: 0 };
  }
  if (typeof item.temperatureK !== 'number' || !Number.isFinite(item.temperatureK)) {
    item.temperatureK = T_AMBIENT;
  }
  // 初始化内容物相态
  for (const c of item.contents) {
    if (!c.phase) c.phase = contentPhase(c);
    // 相变后 kind 可能与 phase 不同步时以 phase 为准
    c.kind = PHASE_KIND[c.phase] || c.kind;
  }
  prune(item.contents);
  let T = item.temperatureK;
  let rem = Number.isFinite(Q) ? Q : 0;
  const events = [];
  const minT = opts.minT != null ? opts.minT : 150;
  const maxT = opts.maxT != null ? opts.maxT : 3200;
  let changed = false;
  let Qused = 0;

  const extraC = Number(opts.extraC) > 0 ? Number(opts.extraC) : 0; // 玻璃器皿自身热容（空容器也不会瞬间飙升）
  for (let iter = 0; iter < 12 && Math.abs(rem) > 1e-6; iter++) {
    const C = heatCapacity(item.contents) + extraC;
    if (C <= 0) break;
    const dir = rem > 0 ? 1 : -1;
    const freeT = T + rem / C;
    // 相变点恰好等于当前温度时也命中（正在潜热平台上加热/冷却）；
    // 同时必须沿能量方向（加热只升相、冷却只降相），否则同温度的反向相变会被误选。
    const rank = { solid: 0, liquid: 1, gas: 2 };
    const trans = transitionsOf(item.contents, T)
      .filter((t) => dir > 0 ? (rank[t.to] > rank[t.from]) : (rank[t.to] < rank[t.from]))
      .filter((t) => dir > 0 ? t.T >= T - 1e-6 : t.T <= T + 1e-6)
      .filter((t) => dir > 0 ? t.T <= freeT + 1e-6 : t.T >= freeT - 1e-6);
    const next = dir > 0
      ? trans.length ? trans[0] : null
      : trans.length ? trans[trans.length - 1] : null;

    if (!next) {
      const tNew = Math.max(minT, Math.min(maxT, freeT));
      const used = (tNew - T) * C;
      T = tNew;
      Qused += used;
      rem -= used;
      changed = Math.abs(used) > 1e-6;
      break;
    }
    // 先升温/降温到相变平台
    const used = (next.T - T) * C;
    T = next.T;
    rem -= used;
    Qused += used;
    changed = true;
    // 再消耗潜热
    let latentTotal = 0;
    for (const e of next.entries) {
      const eL = next.latent && next.latent.get(e.formula) || next.L;
      latentTotal += (Number(e.mass) || 0) * eL;
    }
    if (!(latentTotal > 0)) break;
    const usable = Math.min(Math.abs(rem), latentTotal);
    const frac = usable / latentTotal;
    rem -= dir * usable;
    Qused += dir * usable;
    const type = transitionName(next.from, next.to);
    for (const e of next.entries) {
      const clone = convertPhase(item.contents, e, frac, next.to);
      if (clone) events.push({
        type, formula: clone.formula, name: clone.name,
        mass: clone.mass, T: next.T,
      });
    }
    prune(item.contents);
    if (usable < latentTotal - 1e-9) break; // 潜热平台未走完，温度停在相变点
  }

  item.temperatureK = Math.max(minT, Math.min(maxT, T));
  return { T: item.temperatureK, events, changed, Qused };
}

/**
 * 环境散热功率（W）：牛顿冷却 + 线性化辐射（4σ ε A T³ ΔT，玻璃 ε≈0.85）。
 * h 的单位是 W/(m²·K)（桌面自然对流 ≈ 8），面积按 cm² 传入、内部换算成 m²。
 * 60 cm² 的烧杯在 100 ℃ 时：对流 ≈ 8×0.006×75 = 3.6 W，辐射 ≈ 0.45 W —— 与真实量级一致；
 * 此前 h 取 0.0012 且面积未换算，散热只有真实值的约 1/5，关火后要一小时才凉。
 */
export function coolingPower(temperatureK, areaCm2 = 40, h = 8, emissivity = 0.85) {
  const dT = temperatureK - T_AMBIENT;
  const A = Math.max(1, areaCm2) * 1e-4; // cm² → m²
  // 热得越厉害自然对流越强（瑞利数 ∝ ΔT）：h 随过热度线性增大到 2 倍（ΔT ≥ 80 K）
  const hEff = h * Math.min(2, 1 + Math.max(0, dT) / 80);
  const conv = hEff * A * dT;
  const rad = 4 * 5.670374419e-8 * emissivity * A
    * Math.pow(Math.max(1, temperatureK), 3) * dT;
  return conv + rad;
}

export default {
  T_AMBIENT, R_LATM, PHASE_KIND, THERMO_PROPS,
  phaseProps, contentPhase, specificHeat, heatCapacity, phaseName,
  transitionName, transitionsOf, stepThermal, coolingPower,
  SOLUBILITY_G_PER_100G, INSOLUBLE_SOLIDS, HEAT_OF_SOLUTION_KJ_MOL, stepDissolution,
  SOLUBILITY_TEMP_K, solubilityAt, stepCrystallization,
};
