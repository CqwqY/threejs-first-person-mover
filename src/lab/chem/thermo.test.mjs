// thermo.js / feasibility.js 单元测试（node:test + node:assert）
// 只用 thermo.js 末尾导出的 DEFAULT_DATA，不 import data.js（第三个 agent 在并行写）。
// 运行：node --test src/lab/chem/thermo.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';

import { CONTRACT } from './contract.js';
import {
  R, T_STD, DEFAULT_DATA,
  deltaH, deltaS, deltaG, equilibriumConstant, reactionQuotient, arrheniusRate,
  normalizeSide, lookupSpecies, missingThermoData,
} from './thermo.js';
import { judge, isElementalFormula, isGasElementCombo, redoxInfo, openSystemGasEscape } from './feasibility.js';

// ΔH 允许误差 kJ/mol（contract 规定）
const TOL_DH = 2;

/** 极简配平表：不依赖 balance.js，手写系数（与 contract.balance 一致） */
const RX = {
  'HCl+NaOH': { r: [['HCl', 1], ['NaOH', 1]], p: [['NaCl', 1], ['H2O', 1]] },
  'C+O2':     { r: [['C', 1], ['O2', 1]],     p: [['CO2', 1]] },
  'Zn+2HCl':  { r: [['Zn', 1], ['HCl', 2]],   p: [['ZnCl2', 1], ['H2', 1]] },
  'Cu+2HCl':  { r: [['Cu', 1], ['HCl', 2]],   p: [['CuCl2', 1], ['H2', 1]] },
  '2H2+O2':   { r: [['H2', 2], ['O2', 1]],    p: [['H2O', 2]] },
  'N2+3H2':   { r: [['N2', 1], ['H2', 3]],    p: [['NH3', 2]] },
  'CaCO3+2HCl': { r: [['CaCO3', 1], ['HCl', 2]], p: [['CaCl2', 1], ['H2O', 1], ['CO2', 1]] },
};

/** 构造 contract.Reaction 结构（sp 是 Species，这里只填 formula，热力学只认 formula） */
function mk(key) {
  const { r, p } = RX[key];
  return {
    reactants: r.map(([formula, coef]) => ({ sp: { formula, charge: 0, atoms: {}, mw: 0 }, coef })),
    products:  p.map(([formula, coef]) => ({ sp: { formula, charge: 0, atoms: {}, mw: 0 }, coef })),
    balanced: true,
    method: 'none',
  };
}

/** contract.eq 字符串 → RX 键 */
const EQ2KEY = {
  'HCl + NaOH -> NaCl + H2O': 'HCl+NaOH',
  'C + O2 -> CO2':            'C+O2',
  'Zn + 2HCl -> ZnCl2 + H2':  'Zn+2HCl',
  'Cu + 2HCl -> CuCl2 + H2':  'Cu+2HCl',
  '2H2 + O2 -> 2H2O':         '2H2+O2',
  'N2 + 3H2 -> 2NH3':         'N2+3H2',
};

// ---------------------------------------------------------------------------
// normalizeSide / lookupSpecies
// ---------------------------------------------------------------------------
test('normalizeSide 兼容三种写法并保持系数', () => {
  const a = normalizeSide([{ sp: { formula: 'HCl' }, coef: 2 }, 'Zn', ['H2O', 3]]);
  assert.deepEqual(a, [
    { formula: 'HCl', coef: 2 },
    { formula: 'Zn', coef: 1 },
    { formula: 'H2O', coef: 3 },
  ]);
  assert.deepEqual(normalizeSide(null), []);
});

test('lookupSpecies 能去掉状态后缀与电荷找到条目', () => {
  assert.equal(lookupSpecies(DEFAULT_DATA, 'H2O(l)').dHf, -285.8);
  assert.equal(lookupSpecies(DEFAULT_DATA, 'Zn^2+').E, -0.76);
  assert.equal(lookupSpecies(DEFAULT_DATA, '不存在的物质'), undefined);
});

// ---------------------------------------------------------------------------
// thermo 验收（±2 kJ/mol）
// ---------------------------------------------------------------------------
for (const c of CONTRACT.thermo) {
  test(`thermo: ${c.eq}  ΔH ≈ ${c.expectDH}`, () => {
    const key = EQ2KEY[c.eq];
    assert.ok(key, `测试表里没有 ${c.eq}`);
    const dH = deltaH(mk(key), DEFAULT_DATA);
    assert.ok(Number.isFinite(dH), 'ΔH 应为有限数');
    assert.ok(Math.abs(dH - c.expectDH) <= TOL_DH, `ΔH=${dH} 偏离期望 ${c.expectDH} 超过 ${TOL_DH}`);
  });
}

test('thermo: deltaS 单位 J/(mol·K)，C + O2 -> CO2 按系数求差', () => {
  const dS = deltaS(mk('C+O2'), DEFAULT_DATA);
  // S(C 石墨)=5.7 极小，所以 C(s) + O2(g) → CO2(g) 的 ΔS 略正（+2.9），不是负
  assert.ok(Math.abs(dS - (213.8 - 5.7 - 205.2)) < 0.01, `ΔS=${dS}`);
  // 气体摩尔数明显减少的反应 ΔS 为负：N2 + 3H2 → 2NH3
  assert.ok(deltaS(mk('N2+3H2'), DEFAULT_DATA) < 0);
});

test('thermo: deltaG = ΔH - TΔS，单位 kJ/mol', () => {
  const r = mk('C+O2');
  const dH = deltaH(r, DEFAULT_DATA);
  const dS = deltaS(r, DEFAULT_DATA);
  const dG = deltaG(r, DEFAULT_DATA, 298.15);
  assert.ok(Math.abs(dG - (dH - 298.15 * dS / 1000)) < 1e-9);
});

test('thermo: equilibriumConstant 放热反应 K 很大，吸热反应 K 很小', () => {
  const kExo = equilibriumConstant(mk('C+O2'), DEFAULT_DATA, 298.15);
  const kEndo = equilibriumConstant(mk('Cu+2HCl'), DEFAULT_DATA, 298.15);
  assert.ok(kExo > 1e50, `K(放热)=${kExo}`);
  assert.ok(kEndo > 0 && kEndo < 1e-5, `K(吸热)=${kEndo}`);
});

test('thermo: reactionQuotient 按配平系数计算', () => {
  // N2 + 3H2 -> 2NH3，Q = [NH3]^2 / ([N2]·[H2]^3)
  const r = mk('N2+3H2');
  const Q = reactionQuotient(r, { N2: 1, H2: 3, NH3: 2 });
  const expect = (2 ** 2) / (1 * 3 ** 3);
  assert.ok(Math.abs(Q - expect) < 1e-12, `Q=${Q} expect=${expect}`);
  // 纯固体/未给浓度的物质视为 1（不计入）
  const Q2 = reactionQuotient(mk('C+O2'), { CO2: 1, O2: 1 });
  assert.equal(Q2, 1);
  // 反应物浓度为 0 → Q = Infinity
  assert.equal(reactionQuotient(mk('N2+3H2'), { H2: 0, N2: 1, NH3: 1 }), Infinity);
  // 完全没给浓度 → NaN
  assert.ok(Number.isNaN(reactionQuotient(mk('N2+3H2'), {})));
});

test('thermo: arrheniusRate k = A·exp(-Ea/RT)', () => {
  const k = arrheniusRate(50000, 1e13, 298.15);
  const expect = 1e13 * Math.exp(-50000 / (R * 298.15));
  assert.ok(Math.abs(k - expect) < 1e-20, `k=${k} expect=${expect}`);
  // 高温更快
  assert.ok(arrheniusRate(50000, 1e13, 1000) > k);
  // 非法参数 → NaN
  assert.ok(Number.isNaN(arrheniusRate(50000, 1e13, 0)));
  assert.ok(Number.isNaN(arrheniusRate(NaN, 1e13, 298)));
});

test('thermo: T=0 不崩，deltaG/equilibriumConstant 返回 NaN', () => {
  const r = mk('Zn+2HCl');
  assert.ok(Number.isNaN(deltaG(r, DEFAULT_DATA, 0)));
  assert.ok(Number.isNaN(equilibriumConstant(r, DEFAULT_DATA, 0)));
  assert.ok(Number.isNaN(deltaG(r, DEFAULT_DATA, -5)));
  assert.ok(Number.isNaN(deltaG(r, DEFAULT_DATA, NaN)));
});

test('thermo: 缺数据返回 NaN 并被 missingThermoData 列出', () => {
  const r = {
    reactants: [{ sp: { formula: 'Au' }, coef: 1 }, { sp: { formula: 'HCl' }, coef: 2 }],
    products:  [{ sp: { formula: 'AuCl3' }, coef: 1 }, { sp: { formula: 'H2' }, coef: 3 }],
    balanced: true, method: 'none',
  };
  assert.ok(Number.isNaN(deltaH(r, DEFAULT_DATA)));
  assert.ok(Number.isNaN(deltaS(r, DEFAULT_DATA)));
  assert.deepEqual(missingThermoData(r, DEFAULT_DATA), ['Au', 'AuCl3']);
});

// ---------------------------------------------------------------------------
// feasibility 验收（contract.judge 四条）
// ---------------------------------------------------------------------------
for (const c of CONTRACT.judge) {
  test(`judge: ${c.eq} @ ${c.T} K → ${c.expect}`, () => {
    const key = EQ2KEY[c.eq];
    assert.ok(key, `测试表里没有 ${c.eq}`);
    const v = judge(mk(key), DEFAULT_DATA, { T: c.T });
    assert.equal(v.verdict, c.expect, `reason: ${v.reason}`);
    assert.ok(typeof v.reason === 'string' && v.reason.length > 0, '必须给出 reason');
    assert.ok(Number.isFinite(v.dG), 'dG 应为有限数');
    assert.ok(Number.isFinite(v.K), 'K 应为有限数');
  });
}

test('judge: Zn + 2HCl 给出 ΔE > 0 且与 -nFΔE 交叉验证一致', () => {
  const v = judge(mk('Zn+2HCl'), DEFAULT_DATA, { T: 298.15 });
  assert.equal(v.verdict, 'feasible');
  assert.ok(v.deltaE != null && v.deltaE > 0, `deltaE=${v.deltaE}`);
  assert.ok(Math.abs(v.deltaE - 0.76) < 0.01, `E°(H+/H2) - E°(Zn2+/Zn) = ${v.deltaE}`);
  assert.ok(!/不一致/.test(v.reason), '不应报数据不一致');
});

test('judge: Cu + 2HCl 因 ΔE ≤ 0 判 impossible', () => {
  const v = judge(mk('Cu+2HCl'), DEFAULT_DATA, { T: 298.15 });
  assert.equal(v.verdict, 'impossible');
  assert.ok(v.deltaE < 0);
  assert.match(v.reason, /需要外加能量/);
});

test('judge: 2H2 + O2 默认 slow，forceFast 后 feasible', () => {
  const r = mk('2H2+O2');
  assert.equal(isGasElementCombo(r, DEFAULT_DATA), true);
  assert.equal(judge(r, DEFAULT_DATA, { T: 298.15 }).verdict, 'slow');
  const fast = judge(r, DEFAULT_DATA, { T: 298.15, forceFast: true });
  assert.equal(fast.verdict, 'feasible');
  assert.match(fast.reason, /未做动力学评估/);
});

test('judge: 给了 Ea/A 时按 k 判 slow / feasible', () => {
  const r = mk('N2+3H2');
  const slow = judge(r, DEFAULT_DATA, { T: 298.15, Ea: 250000, A: 1e13 });
  assert.equal(slow.verdict, 'slow');
  assert.ok(slow.k < 1e-8);
  assert.match(slow.reason, /催化剂|加热/);
  const fast = judge(r, DEFAULT_DATA, { T: 298.15, Ea: 10000, A: 1e13 });
  assert.equal(fast.verdict, 'feasible');
  assert.ok(fast.k >= 1e-8);
});

test('judge: 给了浓度时 Q > K / Q ≈ K 判 equilibrium', () => {
  // N2 + 3H2 → 2NH3，K ≈ 5.4e5 @ 298 K
  const r = mk('N2+3H2');
  const K = equilibriumConstant(r, DEFAULT_DATA, 298.15);
  // Q > K → equilibrium（逆向）
  const rev = judge(r, DEFAULT_DATA, { T: 298.15, concentrations: { N2: 1e-3, H2: 1e-3, NH3: 10 } });
  assert.equal(rev.verdict, 'equilibrium');
  assert.ok(rev.Q > K, `Q=${rev.Q} K=${K}`);
  assert.match(rev.reason, /逆向/);
  // Q ≈ K（±5%）→ equilibrium
  const eq = judge(r, DEFAULT_DATA, { T: 298.15, concentrations: { N2: 1, H2: 1, NH3: Math.sqrt(K) } });
  assert.equal(eq.verdict, 'equilibrium');
  assert.match(eq.reason, /已达平衡/);
  // Q < K → 正向继续
  const fwd = judge(r, DEFAULT_DATA, { T: 298.15, concentrations: { N2: 1, H2: 1, NH3: 1e-3 } });
  assert.equal(fwd.verdict, 'feasible');
  assert.ok(fwd.Q < K);
});

test('judge: T=0 不崩，reason 说明无定义', () => {
  const v = judge(mk('Zn+2HCl'), DEFAULT_DATA, { T: 0 });
  assert.equal(v.verdict, 'impossible');
  assert.ok(Number.isNaN(v.dG));
  assert.ok(Number.isNaN(v.K));
  assert.match(v.reason, /T=0/);
  assert.match(v.reason, /无定义/);
});

test('judge: 缺数据时 reason 写明「缺少 ΔHf 数据：XXX」', () => {
  const r = {
    reactants: [{ sp: { formula: 'Au' }, coef: 1 }, { sp: { formula: 'HCl' }, coef: 2 }],
    products:  [{ sp: { formula: 'AuCl3' }, coef: 1 }, { sp: { formula: 'H2' }, coef: 3 }],
    balanced: true, method: 'none',
  };
  const v = judge(r, DEFAULT_DATA, {});
  assert.equal(v.verdict, 'impossible');
  assert.match(v.reason, /缺少 ΔHf 数据：Au/);
});

test('辅助：isElementalFormula / redoxInfo', () => {
  assert.equal(isElementalFormula('Zn'), true);
  assert.equal(isElementalFormula('H2'), true);
  assert.equal(isElementalFormula('Cl2'), true);
  assert.equal(isElementalFormula('HCl'), false);
  assert.equal(isElementalFormula('Zn^2+'), false);
  assert.equal(isElementalFormula('H2O(l)'), false);
  const info = redoxInfo(mk('Zn+2HCl'), DEFAULT_DATA);
  assert.ok(info);
  assert.equal(info.oxidant, 'H^+');
  assert.equal(info.reductant, 'Zn');
  assert.equal(info.n, 2);
  assert.equal(redoxInfo(mk('HCl+NaOH'), DEFAULT_DATA), null, '酸碱中和非氧化还原');
});

test('judge: CaCO3 + 2HCl 敞口容器放 CO2，ΔG°>0 仍判 feasible（开放体系规则）', () => {
  const rx = mk('CaCO3+2HCl');
  // 标准态下确实是不自发的，这一步先锁住，确保下面的 feasible 不是因为数据算错
  const dGstd = deltaG(rx, DEFAULT_DATA, T_STD);
  assert.ok(dGstd > 0, `ΔG° 应为正，实际 ${dGstd}`);
  const esc = openSystemGasEscape(rx, DEFAULT_DATA, T_STD);
  assert.ok(esc, '应识别出开放体系气体逸出');
  assert.equal(esc.gas, 'CO2');
  assert.ok(esc.pCritical > 0 && esc.pCritical < 1, `临界分压应落在 (0,1) atm，实际 ${esc.pCritical}`);
  const v = judge(rx, DEFAULT_DATA, {});
  assert.equal(v.verdict, 'feasible');
  assert.match(v.reason, /敞口容器逸出/);
  assert.equal(v.pCritical, esc.pCritical);
});

test('judge: 纯固体分解（无水相）不适用开放体系规则', () => {  // CaCO3 -> CaO + CO2 缺 CaO 数据，这里用 Fe2O3 代替构造一个「固体 -> 固体 + 气体」的假想反应
  const rx = {
    reactants: [{ sp: { formula: 'Fe2O3' }, coef: 2 }],
    products:  [{ sp: { formula: 'Fe' }, coef: 4 }, { sp: { formula: 'O2' }, coef: 3 }],
    balanced: true, method: 'none',
  };
  assert.equal(openSystemGasEscape(rx, DEFAULT_DATA, T_STD), null, '无水相不应触发开放体系规则');
});

test('DEFAULT_DATA 含约定的 ~20 种物质且字段齐全', () => {
  const must = ['HCl', 'NaOH', 'NaCl', 'H2O', 'Zn', 'ZnCl2', 'H2', 'Cu', 'CuCl2', 'CO2', 'C', 'O2',
    'Fe', 'Fe2O3', 'N2', 'NH3', 'H2SO4', 'FeCl3', 'AgNO3', 'AgCl', 'CaCO3', 'CaCl2'];
  for (const f of must) {
    const e = DEFAULT_DATA[f];
    assert.ok(e, `DEFAULT_DATA 缺 ${f}`);
    assert.equal(typeof e.dHf, 'number', `${f}.dHf`);
    assert.equal(typeof e.S, 'number', `${f}.S`);
  }
  assert.ok(Object.keys(DEFAULT_DATA).length >= 20);
  assert.equal(T_STD, 298.15);
});
