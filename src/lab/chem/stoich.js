// 化学引擎 · 化学计量（相对分子质量 → 物质的量 → 反应进度 ξ → 变化量）
// ---------------------------------------------------------------------------
// 为什么需要它：同样「加一份药」，相对分子质量不同，物质的量 n = m / M 差很多；
// 反应能进行多少由限量反应物决定（ξ = min(n_i / 系数_i)），
// 生成物的质量 = 系数 × ξ × M_产物 —— 液体涨多少、沉淀析出多少、产气多少都要看这个。
import { parseFormula, molarMass } from './parse.js';

// 一次加药的默认质量（克）：液体按 10 g（≈10 mL 水溶液）、固体 5 g、气体 1 g
export const DOSE_G = { liquid: 10, solid: 5, gas: 1 };

export function kindDoseMass(kind) {
  return DOSE_G[kind] || 5;
}

export function doseMassOf(reagent) {
  return kindDoseMass(reagent && reagent.kind);
}

/** 相对分子质量 M（g/mol）；化学式无法解析（如指示剂代号 litmus）返回 null */
export function formulaMw(formula) {
  try {
    const atoms = parseFormula(String(formula || ''));
    const m = molarMass(atoms);
    return Number.isFinite(m) && m > 0 ? m : null;
  } catch (e) {
    return null;
  }
}

/** 由质量求物质的量（mol）；M 未知返回 null */
export function molesOf(formula, massG) {
  const mw = formulaMw(formula);
  if (!mw || !(Number(massG) > 0)) return null;
  return Number(massG) / mw;
}

/** 拆方程式一侧：'2HCl + Zn' → [{ formula:'HCl', coeff:2 }, { formula:'Zn', coeff:1 }] */
export function sideTerms(side) {
  const out = [];
  for (const raw of String(side == null ? '' : side).split('+')) {
    let s = raw.trim();
    if (!s) continue;
    s = s.replace(/\((s|aq|g|l)\)/gi, '').replace(/[↑↓]/g, '').trim();
    const m = /^(\d+(?:\.\d+)?)\s*(.+)$/.exec(s);
    const coeff = m ? Number(m[1]) : 1;
    const formula = (m ? m[2] : s).trim();
    if (formula && coeff > 0) out.push({ formula, coeff });
  }
  return out;
}

/** 方程式 → { reactants, products }（带系数） */
export function parseEquation(eq) {
  const parts = String(eq == null ? '' : eq).split(/->|=>|→|=/);
  if (parts.length < 2) return { reactants: [], products: [] };
  return { reactants: sideTerms(parts[0]), products: sideTerms(parts[parts.length - 1]) };
}

/**
 * 按相对分子质量与化学计量算反应进度。
 * @param {{formula:string, mass:number}[]} reactants 容器里的反应物（质量，克）
 * @param {string} eq 已配平方程式
 * @returns {{
 *   extent:number, limiting:string|null, totalMass:number, productMass:number,
 *   reactants:{formula,coeff,mw,mass,mol,consumed,leftover,limiting}[],
 *   products:{formula,coeff,mw,mol,mass}[]
 * }}
 */
export function computeStoich(reactants, eq) {
  const { reactants: rTerms, products: pTerms } = parseEquation(eq);
  const nByFormula = {};
  const mByFormula = {};
  let totalMass = 0;
  for (const r of reactants || []) {
    if (!r || !r.formula) continue;
    const mass = Number(r.mass);
    if (!(mass > 0)) continue;
    totalMass += mass;
    const mw = formulaMw(r.formula);
    if (!mw) continue;
    nByFormula[r.formula] = (nByFormula[r.formula] || 0) + mass / mw;
    mByFormula[r.formula] = (mByFormula[r.formula] || 0) + mass;
  }
  let extent = null;
  let limiting = null;
  const rows = [];
  for (const t of rTerms) {
    const n = nByFormula[t.formula] || 0;
    const mw = formulaMw(t.formula);
    const row = {
      formula: t.formula, coeff: t.coeff, mw,
      mass: mByFormula[t.formula] || 0, mol: n,
      consumed: 0, leftover: n, limiting: false,
    };
    rows.push(row);
    if (n > 0) {
      const xi = n / t.coeff;
      if (extent === null || xi < extent) { extent = xi; limiting = t.formula; }
    }
  }
  if (extent === null) extent = 0;
  for (const row of rows) {
    row.consumed = row.coeff * extent;
    row.leftover = Math.max(0, row.mol - row.consumed);
    row.limiting = row.formula === limiting;
  }
  const products = [];
  let productMass = 0;
  for (const t of pTerms) {
    const mw = formulaMw(t.formula);
    const mol = t.coeff * extent;
    const mass = mw ? mol * mw : 0;
    productMass += mass;
    products.push({ formula: t.formula, coeff: t.coeff, mw, mol, mass });
  }
  return { extent, limiting, totalMass, productMass, reactants: rows, products };
}

export default { DOSE_G, kindDoseMass, doseMassOf, formulaMw, molesOf, sideTerms, parseEquation, computeStoich };
