// 化学引擎 · 表外反应自动合成（纯 ES module，无依赖）
// ---------------------------------------------------------------------------
// 容器内出现预设实验库未收录的组合时，按化学规律推导候选方程式，
// 再交给 analyze() 做配平 / 热力学 / 可行性 / 现象判定。
// 支持：酸碱中和、金属与酸、金属置换、复分解沉淀、产气、燃烧氧化、受热分解、卤素置换。
// ---------------------------------------------------------------------------
import { parseFormula } from './parse.js';
import { SPECIES_DATA, SPECIES_DATA_AQ } from './data.js';

// 常见离子：符号 → 电荷（阳离子为正，阴离子为负）
export const CATION_CHARGE = Object.freeze({
  H: 1, Li: 1, Na: 1, K: 1, NH4: 1, Ag: 1, Cu: 1, Hg: 1,
  Mg: 2, Ca: 2, Ba: 2, Sr: 2, Zn: 2, Fe: 2, Cu2: 2, Pb: 2, Sn: 2, Mn: 2, Ni: 2, Co: 2, Be: 2,
  Al: 3, Fe3: 3, Cr: 3, Cr3: 3, Bi: 3,
  Sn4: 4, Ti: 4,
});

export const ANION_CHARGE = Object.freeze({
  Cl: -1, Br: -1, I: -1, F: -1, OH: -1, NO3: -1, HCO3: -1, HSO4: -1,
  ClO: -1, ClO3: -1, ClO4: -1, MnO4: -1, CH3COO: -1, CN: -1, SCN: -1,
  NO2: -1, H2PO4: -1,
  O: -2, S: -2, SO4: -2, SO3: -2, CO3: -2, C2O4: -2, CrO4: -2, SiO3: -2,
  HPO4: -2, S2O3: -2,
  PO4: -3, BO3: -3,
});

// 仅在电解质/盐中出现时用于识别阳离子前缀（按长度降序匹配）
const CATION_KEYS = Object.keys(CATION_CHARGE).sort((a, b) => b.length - a.length);
const ANION_KEYS = Object.keys(ANION_CHARGE).sort((a, b) => b.length - a.length);

/** 离子式 → 电荷数（'SO4^2-' → -2；'Na^+' → 1） */
export function chargeOfIon(ion) {
  const s = String(ion || '').trim();
  const m = /(\d*)([+-])$/.exec(s);
  if (!m) return null;
  const n = m[1] ? Number(m[1]) : 1;
  return m[2] === '+' ? n : -n;
}

/** 标准离子写法（供配平器与数据表使用） */
function ionFormula(name, charge) {
  const mag = Math.abs(charge);
  const sup = mag === 1 ? (charge > 0 ? '+' : '-') : (mag + (charge > 0 ? '+' : '-'));
  return name + '^' + sup;
}

/** 拆盐/碱/酸为 { cation, cCharge, anion, aCharge }；由电荷守恒推价态，支持任意括号式盐 */
export function splitIons(formula) {
  const f = String(formula || '').trim();
  if (!f || /[+-]$/.test(f) || /\^/.test(f)) return null;
  for (const c of CATION_KEYS) {
    if (!f.startsWith(c)) continue;
    const rest = f.slice(c.length);
    const cm = /^(\d*)(.*)$/.exec(rest);
    if (!cm) continue;
    const nc = cm[1] ? Number(cm[1]) : 1;
    const tail = cm[2];
    if (!tail) continue;
    let a = null, na = 1;
    const paren = /^\(([^)]+)\)(\d*)$/.exec(tail);
    if (paren) {
      if (Object.prototype.hasOwnProperty.call(ANION_CHARGE, paren[1])) {
        a = paren[1];
        na = paren[2] ? Number(paren[2]) : 1;
      }
    } else {
      for (const k of ANION_KEYS) {
        if (k === 'O') continue; // 氧化物不当盐拆
        const m = new RegExp('^' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\d*)$').exec(tail);
        if (m) { a = k; na = m[1] ? Number(m[1]) : 1; break; }
      }
    }
    if (!a || nc <= 0 || na <= 0) continue;
    const aCharge = ANION_CHARGE[a];
    // 电荷守恒：nc * cCharge + na * aCharge = 0
    const cCharge = -(na * aCharge) / nc;
    if (!Number.isInteger(cCharge) || cCharge <= 0 || cCharge > 4) continue;
    return {
      cation: c === 'Cu2' ? 'Cu' : c === 'Fe3' ? 'Fe' : c === 'Cr3' ? 'Cr' : c === 'Sn4' ? 'Sn' : c,
      cCharge,
      anion: a,
      aCharge,
      cationKey: c,
    };
  }
  return null;
}

/** 难溶/微溶表（复分解沉淀判据；无数据物种按离子规则兜底） */
export const INSOLUBLE = Object.freeze(new Set([
  'AgCl', 'AgBr', 'AgI', 'Ag2S', 'Ag2CO3', 'Ag2SO4', 'Ag3PO4', 'Ag2SO3',
  'BaSO4', 'BaCO3', 'BaSO3', 'Ba3(PO4)2', 'BaCrO4',
  'CaCO3', 'CaSO3', 'Ca3(PO4)2', 'CaC2O4', 'CaSO4', 'CaF2',
  'PbCl2', 'PbBr2', 'PbI2', 'PbSO4', 'PbCO3', 'PbS', 'PbCrO4',
  'Cu(OH)2', 'CuS', 'CuCO3', 'CuSO3', 'Cu2(OH)2CO3',
  'Fe(OH)2', 'Fe(OH)3', 'FeS', 'FeCO3', 'FePO4',
  'Mg(OH)2', 'MgCO3', 'Mg3(PO4)2', 'MgSO3',
  'Zn(OH)2', 'ZnS', 'ZnCO3', 'Zn3(PO4)2',
  'Al(OH)3', 'AlPO4', 'Mn(OH)2', 'MnS', 'Ni(OH)2', 'Co(OH)2', 'Sn(OH)2',
  'SrSO4', 'SrCO3', 'Sr3(PO4)2', 'Li2CO3', 'Li3PO4',
  'SiO2', 'H2SiO3', 'CuO', 'Fe2O3', 'Fe3O4', 'MgO', 'CaO', 'ZnO', 'Al2O3', 'MnO2',
]));
export const SLIGHTLY_SOLUBLE = Object.freeze(new Set(['CaSO4', 'Ag2SO4', 'PbCl2', 'Ca(OH)2', 'Sr(OH)2', 'MgCO3']));

/** 金属活动性顺序（可由 E° 判据替代，但活动性表对盐类数据缺失时更稳） */
export const METAL_ACTIVITY = Object.freeze([
  'K', 'Ca', 'Na', 'Li', 'Mg', 'Al', 'Zn', 'Fe', 'Sn', 'Pb', '(H)', 'Cu', 'Hg', 'Ag', 'Pt', 'Au',
]);
const activityIndex = (m) => METAL_ACTIVITY.indexOf(m);

/** 单质符号（H2 → H, O2 → O, Cl2 → Cl）；非单质返回 null */
export function elementOf(formula) {
  const f = String(formula || '').replace(/\((s|l|g|aq)\)$/i, '').trim();
  if (!f || /[+\-^]/.test(f)) return null;
  const m = /^([A-Z][a-z]?)(\d*)$/.exec(f);
  return m ? m[1] : null;
}

// 常见酸 → 阴离子（含弱酸）
const ACID_ANION = Object.freeze({
  HCl: 'Cl', HBr: 'Br', HI: 'I', HF: 'F', HNO3: 'NO3', HNO2: 'NO2',
  H2SO4: 'SO4', H2SO3: 'SO3', H2CO3: 'CO3', H3PO4: 'PO4', H2S: 'S',
  HClO: 'ClO', HClO3: 'ClO3', HClO4: 'ClO4', CH3COOH: 'CH3COO', HCOOH: 'HCOO',
  H2C2O4: 'C2O4', H2SiO3: 'SiO3',
});

// 酸根逸出气体：酸 + 含该酸根的盐 → 气体 + 水
const ACID_GAS = Object.freeze({
  CO3: 'CO2', HCO3: 'CO2', SO3: 'SO2', HSO3: 'SO2', S: 'H2S', CN: 'HCN', SiO3: 'H2SiO3',
});

// 金属/非金属 + O2 燃烧的常见氧化物
const COMBUSTION_OXIDE = Object.freeze({
  H: 'H2O', C: 'CO2', S: 'SO2', P: 'P2O5', Mg: 'MgO', Al: 'Al2O3', Ca: 'CaO',
  Na: 'Na2O2', K: 'K2O2', Zn: 'ZnO', Fe: 'Fe3O4', Cu: 'CuO', Sn: 'SnO2',
  Pb: 'PbO', Si: 'SiO2', Mn: 'MnO2', Cr: 'Cr2O3', Ni: 'NiO', Co: 'Co3O4', Li: 'Li2O',
});

// 受热分解模板（需要 heat）
const DECOMP_TEMPLATES = Object.freeze([
  { test: (f) => /^(Ca|Ba|Sr|Mg|Zn|Cu|Fe|Pb|Ag)CO3$/.test(f), prod: (f) => [f.replace('CO3', 'O'), 'CO2'], fx: ['gas'], title: '碳酸盐受热分解' },
  { test: (f) => /^(Na|K|Li)HCO3$/.test(f), prod: (f) => [f.replace('HCO3', '2CO3'), 'H2O', 'CO2'], fx: ['gas'], title: '碳酸氢盐受热分解' },
  { test: (f) => /^(Cu|Fe|Mg|Zn|Al)\(OH\)(\d+)$/.test(f), prod: null, fx: ['color'], title: '难溶氢氧化物受热分解' },
  { test: (f) => /^(K|Na|Ca|Mg|Cu|Ag|Pb)NO3$/.test(f), prod: null, fx: ['gas', 'color'], title: '硝酸盐受热分解' },
  { test: (f) => /^(K|Na)ClO3$/.test(f), prod: (f) => [f.replace('ClO3', 'Cl'), 'O2'], fx: ['gas', 'flash'], title: '氯酸盐受热分解' },
  { test: (f) => /^(Na|K|Li)2O2$/.test(f), prod: (f) => [f.replace('O2', '2O'), 'O2'], fx: ['gas', 'heat'], title: '过氧化物受热分解' },
]);

/** 生成交叉盐的化学式（最简整数比） */
function saltFormula(cation, cCharge, anion, aCharge) {
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = gcd(Math.abs(cCharge), Math.abs(aCharge));
  const nc = Math.abs(aCharge) / g, na = Math.abs(cCharge) / g;
  const withSub = (s, n) => (n <= 1 ? s : (/^[A-Z][a-z]?$/.test(s) ? s + n : '(' + s + ')' + n));
  return withSub(cation, nc) + withSub(anion, na);
}

/** 去掉方程式里的重复候选 */
function dedup(list) {
  const seen = new Set();
  const out = [];
  for (const r of list) {
    const k = r.equation.replace(/\s+/g, '');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

const cand = (equation, title, fx, extra = {}) => ({ equation, title, fx, source: 'synthesized', ...extra });

/**
 * 由容器内化学式集合推导候选反应方程式（未配平）。
 * 只产出化学上合理的候选；是否能发生由 analyze() 的配平 + 热力学 + 动力学判定。
 * @param {string[]} formulas
 * @param {object} opts { heat?: boolean }
 */
export function synthesizeReactions(formulas, opts = {}) {
  const have = Array.from(new Set((formulas || []).map((f) => String(f || '').trim()).filter(Boolean)));
  if (have.length < 2 && !(opts.heat && have.length === 1)) return [];
  const out = [];
  const ions = new Map();
  for (const f of have) {
    const sp = splitIons(f);
    if (sp) ions.set(f, sp);
  }
  const isAcid = (f) => Object.prototype.hasOwnProperty.call(ACID_ANION, f);
  const isBase = (f) => /^(Li|Na|K|Ba|Sr|Ca|Mg|Al|Zn|Fe|Cu|NH4)(OH|\(OH\)\d+)$/.test(f) || /^(Li|Na|K)2O$/.test(f);
  const acids = have.filter(isAcid);
  const bases = have.filter(isBase);
  const metals = have.filter((f) => elementOf(f) && activityIndex(elementOf(f)) >= 0 && elementOf(f) !== 'H');
  const nonmetals = have.filter((f) => ['H2', 'O2', 'Cl2', 'Br2', 'I2', 'S', 'C', 'P', 'F2'].includes(f));

  // 1) 酸碱中和（含酸 + 金属氧化物）
  for (const a of acids) {
    const an = ACID_ANION[a];
    const aTest = splitIons(a);
    const aCharge = ANION_CHARGE[an] || (aTest ? aTest.aCharge : -1);
    for (const b of bases) {
      const bi = ions.get(b);
      if (!bi) continue;
      const salt = saltFormula(bi.cation, bi.cCharge, an, aCharge);
      if (b.endsWith('O') || b.endsWith('O2')) {
        out.push(cand(a + ' + ' + b + ' -> ' + salt + ' + H2O', '酸与金属氧化物反应', ['heat'], { kind: 'neutralization' }));
      } else {
        out.push(cand(a + ' + ' + b + ' -> ' + salt + ' + H2O', '酸碱中和反应', INSOLUBLE.has(salt) ? ['heat', 'precipitate'] : ['heat'], { kind: 'neutralization' }));
      }
    }
    for (const b of have) {
      if (!/^(Na|K|Ca|Mg|Al|Zn|Cu|Fe|Ba)O$/.test(b)) continue;
      const c = elementOf(b);
      const charge = ({ Na: 1, K: 1, Ca: 2, Mg: 2, Ba: 2, Zn: 2, Cu: 2, Fe: 3, Al: 3 })[c] || 2;
      const salt = saltFormula(c, charge, an, aCharge);
      out.push(cand(a + ' + ' + b + ' -> ' + salt + ' + H2O', '酸溶解金属氧化物', ['heat'], { kind: 'neutralization' }));
    }
  }

  // 2) 活泼金属 + 酸 → 盐 + H2（H 前金属，氧化性酸 HNO3 不产 H2）
  for (const m of metals) {
    const mi = activityIndex(elementOf(m));
    if (mi < 0 || mi >= activityIndex('(H)')) continue;
    const charge = ({ Li: 1, Na: 1, K: 1, Mg: 2, Ca: 2, Ba: 2, Sr: 2, Zn: 2, Fe: 2, Sn: 2, Pb: 2, Al: 3 })[elementOf(m)] || 2;
    for (const a of acids) {
      if (a === 'HNO3' || a === 'HClO' || a === 'HClO3') continue; // 氧化性酸
      const an = ACID_ANION[a];
      const aCharge = ANION_CHARGE[an] || -1;
      const salt = saltFormula(elementOf(m), charge, an, aCharge);
      out.push(cand(m + ' + ' + a + ' -> ' + salt + ' + H2', '活泼金属与酸置换氢气', ['gas', 'heat'], { kind: 'metal_acid' }));
    }
  }

  // 3) 金属 + 盐溶液置换（活动性强的置换弱的）
  for (const m of metals) {
    const mi = activityIndex(elementOf(m));
    if (mi < 0 || mi >= activityIndex('(H)')) continue; // 水中的金属盐置换限 H 前
    const mCharge = ({ Li: 1, Na: 1, K: 1, Mg: 2, Ca: 2, Zn: 2, Fe: 2, Al: 3 })[elementOf(m)] || 2;
    for (const [f, sp] of ions.entries()) {
      if (sp.cCharge <= 0 || activityIndex(sp.cation) <= mi) continue;
      if (activityIndex(sp.cation) < 0) continue;
      const salt = saltFormula(sp.cation, sp.cCharge, ACID_ANION['HCl'] === sp.anion ? 'Cl' : sp.anion, sp.aCharge);
      const newSalt = saltFormula(elementOf(m), mCharge, sp.anion, sp.aCharge);
      out.push(cand(m + ' + ' + f + ' -> ' + newSalt + ' + ' + sp.cation, '金属置换盐溶液中的金属', ['color', 'precipitate'], { kind: 'displacement' }));
      void salt;
    }
  }

  // 4) 复分解（盐 + 盐 / 盐 + 碱 / 盐 + 酸）：有沉淀 / 气体 / 弱电解质才可能
  const salts = have.filter((f) => ions.has(f) && !isAcid(f) && !isBase(f));
  const electrolytes = [...salts, ...bases, ...acids];
  for (let i = 0; i < electrolytes.length; i++) {
    for (let j = i + 1; j < electrolytes.length; j++) {
      const x = electrolytes[i], y = electrolytes[j];
      const ix = ions.get(x), iy = ions.get(y);
      if (!ix || !iy) continue;
      const p1 = saltFormula(ix.cation, ix.cCharge, iy.anion, iy.aCharge);
      const p2 = saltFormula(iy.cation, iy.cCharge, ix.anion, ix.aCharge);
      const gas1 = ACID_GAS[iy.anion], gas2 = ACID_GAS[ix.anion];
      const gas = isAcid(x) ? gas1 : (isAcid(y) ? gas2 : null);
      const isGas = !!gas;
      const isPpt = INSOLUBLE.has(p1) || INSOLUBLE.has(p2);
      const isWater = (ix.anion === 'OH' && isAcid(y)) || (iy.anion === 'OH' && isAcid(x));
      if (!isGas && !isPpt && !isWater) continue;
      let eq;
      const fx = [];
      if (isGas) {
        // 酸 + 碳酸盐/亚硫酸盐/硫化物 → 盐 + 气体 + 水（盐 = 非酸方的阳离子 + 酸的阴离子）
        eq = x + ' + ' + y + ' -> ' + (isAcid(x) ? p2 : p1) + ' + ' + gas + ' + H2O';
        fx.push('gas', 'heat');
      } else {
        // 一般复分解：两种交叉产物；若一方是 OH- 与 H+ 则其中一项写作 H2O
        const prod1 = (ix.anion === 'OH' && isAcid(y)) ? 'H2O' : p1;
        const prod2 = (iy.anion === 'OH' && isAcid(x)) ? 'H2O' : p2;
        eq = x + ' + ' + y + ' -> ' + (prod1 === prod2 ? prod1 : prod1 + ' + ' + prod2);
        if (isPpt) fx.push('precipitate');
        if (isWater) fx.push('heat');
      }
      out.push(cand(eq, isPpt ? '复分解生成沉淀' : '复分解放出气体', fx, { kind: 'metathesis' }));
    }
  }

  // 5) 碳酸盐 / 亚硫酸盐 / 硫化物 + 酸（直接产气，确保产物不被写成 H2CO3 等不稳定物）
  for (const a of acids) {
    const an = ACID_ANION[a];
    const ac = ANION_CHARGE[an] || -1;
    for (const [f, sp] of ions.entries()) {
      const gas = ACID_GAS[sp.anion];
      if (!gas || gas === 'H2SiO3') continue;
      const salt = saltFormula(sp.cation, sp.cCharge, an, ac);
      out.push(cand(a + ' + ' + f + ' -> ' + salt + ' + ' + gas + ' + H2O',
        '酸与' + sp.anion + '盐反应放出 ' + gas, ['gas', 'heat'], { kind: 'acid_gas' }));
    }
  }

  // 6) 单质燃烧 / 与 O2 化合
  if (have.includes('O2')) {
    for (const e of nonmetals.concat(metals)) {
      const sym = elementOf(e);
      const ox = COMBUSTION_OXIDE[sym];
      if (!ox || sym === 'H') continue;
      const fx = ['heat', 'flash'];
      if (sym === 'Fe' || sym === 'Mg') fx.push('sparks');
      if (sym === 'C' || sym === 'S' || sym === 'P') fx.push('smoke');
      out.push(cand(e + ' + O2 -> ' + ox, sym + '在氧气中燃烧生成 ' + ox, fx, { kind: 'combustion' }));
    }
    if (have.includes('H2')) {
      out.push(cand('H2 + O2 -> H2O', '氢气在氧气中燃烧', ['boom', 'flash', 'heat'], { kind: 'combustion' }));
    }
  }

  // 7) 卤素置换：Cl2 + Br-/I-，Br2 + I-
  const halogens = [['Cl2', 'Br', 'Br2'], ['Cl2', 'I', 'I2'], ['Br2', 'I', 'I2']];
  for (const [h, target, free] of halogens) {
    if (!have.includes(h)) continue;
    for (const [f, sp] of ions.entries()) {
      if (sp.anion !== target) continue;
      const salt = saltFormula(sp.cation, sp.cCharge, 'Cl', -1);
      out.push(cand(h + ' + ' + f + ' -> ' + salt + ' + ' + free,
        '卤素置换出 ' + free, ['color'], { kind: 'halogen_displacement' }));
    }
  }

  // 8) 受热分解
  // opts.solid：容器里以固体 / 纯液体形态存在的化学式集合。受热分解只对这些形态成立 ——
  // 盐的水溶液加热到沸腾也不会分解（KNO₃ 溶液 ≠ 熔融 KNO₃）。调用方不传则按旧行为（全部允许）。
  if (opts.heat) {
    for (const f of have) {
      if (opts.solid && !opts.solid.has(f)) continue;
      for (const t of DECOMP_TEMPLATES) {
        if (!t.test(f)) continue;
        let prods = t.prod ? t.prod(f) : null;
        if (!prods) {
          const m = /^(Cu|Fe|Mg|Zn|Al)\(OH\)(\d+)$/.exec(f);
          if (m) {
            const ox = ({ Cu: 'CuO', Fe: 'Fe2O3', Mg: 'MgO', Zn: 'ZnO', Al: 'Al2O3' })[m[1]];
            prods = [ox, 'H2O'];
          } else if (/^(K|Na|Ca|Mg|Cu|Ag|Pb)NO3$/.test(f)) {
            const c = /^([A-Z][a-z]?)NO3$/.exec(f)[1];
            if (c === 'K' || c === 'Na') prods = [c + 'NO2', 'O2'];
            else if (c === 'Ag' || c === 'Hg') prods = [c, 'NO2', 'O2'];
            else prods = [c + 'O', 'NO2', 'O2'];
          }
        }
        if (prods && prods.length) out.push(cand(f + ' -> ' + prods.join(' + '), t.title, t.fx, { kind: 'decomposition' }));
      }
    }
  }

  return dedup(out);
}

// 标准水合离子热力学数据（kJ/mol, J/(mol·K)，H^+(aq)=0 基准，CRC Handbook）
export const ION_THERMO = Object.freeze({
  'Li^+': [-278.5, 13.4], 'Na^+': [-240.1, 59.0], 'K^+': [-252.4, 102.5],
  'NH4^+': [-132.5, 113.4], 'Ag^+': [105.6, 73.9], 'H^+': [0, 0],
  'Mg^2+': [-466.9, -138.1], 'Ca^2+': [-542.8, -53.1], 'Sr^2+': [-545.8, -32.2],
  'Ba^2+': [-538.4, 9.6], 'Zn^2+': [-153.9, -112.1], 'Fe^2+': [-89.1, -137.7],
  'Fe^3+': [-48.5, -315.9], 'Cu^2+': [64.8, -98.0], 'Al^3+': [-531.0, -321.7],
  'Pb^2+': [-1.7, 10.5], 'Mn^2+': [-223.0, -73.6], 'Ni^2+': [-54.0, -128.9],
  'Co^2+': [-59.0, -113.0], 'Sn^2+': [-8.8, -17.0],
  'Cl^-': [-167.16, 56.5], 'Br^-': [-121.55, 82.4], 'I^-': [-55.19, 111.3],
  'F^-': [-332.6, -13.8], 'OH^-': [-230.0, -10.8], 'NO3^-': [-207.4, 146.4],
  'NO2^-': [-104.6, 123.0], 'SO4^2-': [-909.3, 20.1], 'SO3^2-': [-637.0, -22.0],
  'CO3^2-': [-677.1, -56.9], 'HCO3^-': [-691.99, 91.2], 'PO4^3-': [-1277.4, -221.0],
  'S^2-': [-12.0, 67.0], 'HS^-': [-17.6, 62.0], 'CN^-': [150.6, 94.1],
  'CH3COO^-': [-486.0, 86.6], 'ClO^-': [-98.3, 44.0], 'ClO3^-': [-98.3, 162.0],
  'ClO4^-': [-129.3, 182.0], 'MnO4^-': [-541.4, 191.2],
  'CrO4^2-': [-881.2, 50.5], 'Cr2O7^2-': [-1491.5, 261.9],
  'C2O4^2-': [-825.1, 109.6], 'SiO3^2-': [-1508.0, 43.9],
});

function gcd(a, b) { return b ? gcd(b, a % b) : a; }

/** 为缺少热力学数据的产物补估算值（离子生成焓加和；仍缺则不补） */
export function estimatedThermo(formula) {
  const f = String(formula || '').replace(/\((s|l|g|aq)\)$/i, '');
  if (SPECIES_DATA[f] || SPECIES_DATA_AQ[f]) return null;
  // 单质标准态 dHf = 0；熵取常见值，保证缺数据表时不阻断判定
  if (elementOf(f)) {
    return { dHf: 0, S: 40, E: null, state: 's', estimated: true };
  }
  const sp = splitIons(f);
  if (!sp) return null;
  const catIon = ionFormula(sp.cation, sp.cCharge);
  const anIon = ionFormula(sp.anion, sp.aCharge);
  const ionVal = (key) => {
    const d = SPECIES_DATA[key];
    if (d && Number.isFinite(d.dHf) && Number.isFinite(d.S)) return [d.dHf, d.S];
    return ION_THERMO[key] || null;
  };
  const c = ionVal(catIon), a = ionVal(anIon);
  if (!c || !a) return null;
  // 由电荷守恒推出离子个数：nCat·(+cCharge) + nAn·(aCharge) = 0，取最小整数比
  const lcm = (x, y) => (x * y) / gcd(x, y);
  const nCat = lcm(sp.aCharge === -1 ? 1 : -sp.aCharge, sp.cCharge) / sp.cCharge;
  const nAn = lcm(sp.aCharge === -1 ? 1 : -sp.aCharge, sp.cCharge) / (-sp.aCharge);
  return {
    dHf: +(nCat * c[0] + nAn * a[0]).toFixed(2),
    S: +(nCat * c[1] + nAn * a[1]).toFixed(2),
    E: null,
    state: 'aq',
    estimated: true,
  };
}

export default {
  synthesizeReactions, estimatedThermo, splitIons, chargeOfIon,
  CATION_CHARGE, ANION_CHARGE, INSOLUBLE, METAL_ACTIVITY, COMBUSTION_OXIDE,
};
