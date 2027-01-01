// 物理引擎 · 统一入口
// ---------------------------------------------------------------------------
// 把「查公式 → 换算单位 → 计算 → 生成推导步骤」串成一条链。UI 只需调一个函数。
//
// 用法：
//   import { calcPhysics, solveCircuit } from './src/lab/physics/index.js';
//   const r = calcPhysics('mechanics', 'newton2', { m: 2, a: 10 });
//   r.result.F       // 20
//   r.steps          // ['已知 m = 2 kg', '代入 F = m * a', 'F = 2 × 10 = 20 N']
//   r.formula.formula // 'F = m * a'
// ---------------------------------------------------------------------------

import { FORMULAS, DOMAIN_NAMES, getFormula } from './formulas.js';
import { unitConvert, getUnit, toSI, dimEq } from './units.js';
import { solveCircuit, solveLinear, combineResistors } from './circuit.js';

/** 数值格式化：最多 6 位有效数字，去掉多余的 0 */
function fmt(v) {
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e6 || a < 1e-4) return v.toExponential(4).replace(/\.?0+e/, 'e');
  return String(parseFloat(v.toPrecision(6)));
}

/**
 * 把玩家给的输入（可能带非 SI 单位）换算成 SI，并生成「已知 xxx」步骤。
 * @param {Array} schema  公式的 inputs 数组
 * @param {Object} inputs  { key: number } 或 { key: { value, unit } }
 * @returns {{ si: Object<string, number>, known: string[] }}
 */
function normalizeInputs(schema, inputs) {
  const si = {};
  const known = [];
  for (const inp of schema) {
    const raw = inputs[inp.key];
    if (raw == null) throw new Error(`缺少参数 ${inp.label}（${inp.key}）`);
    if (typeof raw === 'object') {
      const { value, unit } = raw;
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`参数 ${inp.label} 的值无效：${value}`);
      }
      const converted = unitConvert(value, unit, inp.unit);
      if (!Number.isFinite(converted)) {
        throw new Error(`参数 ${inp.label} 无法从 ${unit} 换算到 ${inp.unit}`);
      }
      si[inp.key] = converted;
      known.push(`${inp.key} = ${fmt(value)} ${unit}`);
    } else if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) throw new Error(`参数 ${inp.label} 不是有限数：${raw}`);
      si[inp.key] = raw;
      known.push(`${inp.key} = ${fmt(raw)} ${inp.unit}`);
    } else {
      throw new Error(`参数 ${inp.label} 类型错误：${typeof raw}`);
    }
  }
  return { si, known };
}

/**
 * 一站式计算。
 * @param {string} domain   'mechanics' | 'electricity' | 'optics' | 'thermodynamics' | 'waves'
 * @param {string} formulaId 公式 id，如 'newton2'
 * @param {Object} inputs    { key: number | { value, unit } }
 * @returns {{ ok: boolean, error?: string, domain: string, domainName: string,
 *             formula: object, result: Object<string, number>, steps: string[] }}
 */
export function calcPhysics(domain, formulaId, inputs) {
  const base = { domain, domainName: DOMAIN_NAMES[domain] || domain };
  if (!FORMULAS[domain]) {
    return { ...base, ok: false, error: `未知领域：${domain}（可选 ${Object.keys(FORMULAS).join(', ')}）` };
  }
  const f = getFormula(formulaId);
  if (!f || f.domain !== domain) {
    return { ...base, ok: false, error: `领域 ${domain} 下没有公式 ${formulaId}` };
  }
  let si;
  let known;
  try {
    const n = normalizeInputs(f.inputs, inputs || {});
    si = n.si;
    known = n.known;
  } catch (e) {
    return { ...base, ok: false, error: e.message, formula: publicFormula(f), result: {}, steps: [] };
  }

  let result;
  try {
    result = f.calc(si);
  } catch (e) {
    return { ...base, ok: false, error: e.message, formula: publicFormula(f), result: {}, steps: [] };
  }

  // 生成推导步骤：已知 → 公式 → 代入 → 结果
  const steps = [`已知 ${known.join('，')}`, `代入 ${f.formula}`];
  const subs = f.inputs.map((inp) => `${inp.key} = ${fmt(si[inp.key])}`).join('，');
  steps.push(`其中 ${subs}（SI 单位）`);
  for (const out of f.outputs) {
    const v = result[out.key];
    if (typeof v === 'number' && Number.isFinite(v)) {
      steps.push(`${out.key} = ${fmt(v)} ${out.unit}`);
    }
  }

  return {
    ...base,
    ok: true,
    formula: publicFormula(f),
    result,
    steps,
  };
}

/** 只暴露可序列化字段，不把 calc 函数泄漏给 UI 层 */
function publicFormula(f) {
  return {
    id: f.id, domain: f.domain, name: f.name, formula: f.formula,
    inputs: f.inputs, outputs: f.outputs,
  };
}

/** 列出某个领域的全部公式（或全部领域） */
export function listFormulas(domain) {
  if (domain) {
    return (FORMULAS[domain] || []).map(publicFormula);
  }
  const out = {};
  for (const [d, list] of Object.entries(FORMULAS)) out[d] = list.map(publicFormula);
  return out;
}

/**
 * 量纲检查：判断一组输入的单位是否与公式要求的量纲一致。
 * 不做换算，只回答「单位对不对」，用于 UI 即时提示。
 * @returns {{ ok: boolean, mismatch: Array<{ key, expected, got }> }}
 */
export function checkDimension(formulaId, inputUnits) {
  const f = getFormula(formulaId);
  if (!f) return { ok: false, mismatch: [], error: `没有公式 ${formulaId}` };
  const mismatch = [];
  for (const inp of f.inputs) {
    const got = inputUnits && inputUnits[inp.key];
    if (!got) continue;                     // 没给单位就按 SI 处理，不算错
    const want = getUnit(inp.unit);
    const have = getUnit(got);
    if (!want || !have) {
      mismatch.push({ key: inp.key, expected: inp.unit, got, reason: '未登记的单位' });
      continue;
    }
    if (!dimEq(want.d, have.d)) {
      mismatch.push({ key: inp.key, expected: inp.unit, got, reason: '量纲不同' });
    }
  }
  return { ok: mismatch.length === 0, mismatch };
}

/**
 * 从已知量推出还能算什么：遍历公式库，找出「输入全齐」的公式。
 * 用于 UI 的「你还能算…」提示。
 * @param {Object} known  { key: number }，如 { m: 2, a: 10 }
 * @returns {Array<{ domain, id, name, formula, outputs: string[] }>}
 */
export function derive(known) {
  const out = [];
  for (const [domain, list] of Object.entries(FORMULAS)) {
    for (const f of list) {
      const ready = f.inputs.every((inp) => typeof known[inp.key] === 'number' && Number.isFinite(known[inp.key]));
      if (!ready) continue;
      let res;
      try { res = f.calc(known); } catch (e) { continue; }  // 参数非法（如除零）就跳过，这是预期内的
      out.push({
        domain, id: f.id, name: f.name, formula: f.formula,
        outputs: f.outputs.map((o) => `${o.key} = ${fmt(res[o.key])} ${o.unit}`),
      });
    }
  }
  return out;
}

export {
  FORMULAS, DOMAIN_NAMES, getFormula,
  solveCircuit, solveLinear, combineResistors,
  unitConvert, getUnit, toSI,
};

export default {
  calcPhysics, listFormulas, checkDimension, derive,
  FORMULAS, DOMAIN_NAMES, getFormula,
  solveCircuit, solveLinear, combineResistors,
  unitConvert, getUnit, toSI,
};
