// 化学引擎 · parse.js / balance.js 单元测试（node:test）
// 运行：node --test src/lab/chem/parse.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import { CONTRACT } from './contract.js';
import { parseFormula, parseSpecies, molarMass } from './parse.js';
import { balance, oxidationNumbers } from './balance.js';

/** 比较两个 Formula（元素计量数）是否完全相等 */
function sameFormula(a, b) {
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort());
  for (const k of Object.keys(b)) {
    assert.equal(a[k], b[k], `元素 ${k} 的计量数不一致`);
  }
}

// ---- parseFormula ----

test('parseFormula · 契约验收用例', () => {
  for (const c of CONTRACT.parseFormula) {
    const got = parseFormula(c.input);
    sameFormula(got, c.expect);
  }
});

test('parseFormula · 水合物分隔符 · / . / * 等价', () => {
  sameFormula(parseFormula('CuSO4.5H2O'), { Cu: 1, S: 1, O: 9, H: 10 });
  sameFormula(parseFormula('CuSO4*5H2O'), { Cu: 1, S: 1, O: 9, H: 10 });
  sameFormula(parseFormula('CuSO4·5H2O'), { Cu: 1, S: 1, O: 9, H: 10 });
});

test('parseFormula · 多层嵌套括号', () => {
  sameFormula(parseFormula('K4[Fe(CN)6]'), { K: 4, Fe: 1, C: 6, N: 6 });
  sameFormula(parseFormula('Ca(OH)2'), { Ca: 1, O: 2, H: 2 });
  sameFormula(parseFormula('Mg(NO3)2'), { Mg: 1, N: 2, O: 6 });
  sameFormula(parseFormula('Al2(SO4)3·18H2O'), { Al: 2, S: 3, O: 30, H: 36 });
});

test('parseFormula · 元素符号回退（Co 不存在时退回 C）', () => {
  // Co 是真实元素；这里验证"未知两字母组合回退到单字母元素"
  sameFormula(parseFormula('CS2'), { C: 1, S: 2 });
});

test('parseFormula · 非法输入抛错', () => {
  assert.throws(() => parseFormula(''));
  assert.throws(() => parseFormula('Xx9'));
  assert.throws(() => parseFormula('Fe2(SO4'));
});

// ---- parseSpecies ----

test('parseSpecies · 契约验收用例', () => {
  for (const c of CONTRACT.parseSpecies) {
    const got = parseSpecies(c.input);
    assert.equal(got.charge, c.expect.charge, `${c.input} 电荷不符`);
    sameFormula(got.atoms, c.expect.atoms);
    assert.equal(got.formula, c.input);
    assert.ok(got.mw > 0, `${c.input} 摩尔质量应为正`);
  }
});

test('parseSpecies · 兼容旧写法 Fe+3 / SO4-2', () => {
  assert.equal(parseSpecies('Fe+3').charge, 3);
  assert.equal(parseSpecies('SO4-2').charge, -2);
  assert.equal(parseSpecies('Ca^2+').charge, 2);
  assert.equal(parseSpecies('Cl^-').charge, -1);
  assert.equal(parseSpecies('Na^+').charge, 1);
});

test('parseSpecies · 中性物种电荷为 0', () => {
  assert.equal(parseSpecies('H2O').charge, 0);
  assert.equal(parseSpecies('NaCl').charge, 0);
});

// ---- molarMass ----

test('molarMass · 契约验收用例', () => {
  for (const c of CONTRACT.molarMass) {
    const atoms = parseFormula(c.input);
    assert.equal(molarMass(atoms), c.expect, `${c.input} 摩尔质量不符`);
  }
});

test('molarMass · 结果保留 2 位小数', () => {
  const mw = molarMass(parseFormula('CuSO4·5H2O'));
  assert.equal(mw, 249.68);
  assert.equal(Math.round(mw * 100) / 100, mw);
});

test('molarMass · 未知元素抛错', () => {
  assert.throws(() => molarMass({ Xx: 1 }));
});

// ---- balance ----

test('balance · 契约验收用例', () => {
  for (const c of CONTRACT.balance) {
    const r = balance(c.reactants, c.products);
    assert.ok(r.balanced, `${c.reactants.join('+')} -> ${c.products.join('+')} 应能配平`);
    const got = [...r.reactants.map((x) => x.coef), ...r.products.map((x) => x.coef)];
    assert.deepEqual(got, c.expect, `系数不符：${c.reactants.join('+')} -> ${c.products.join('+')}`);
    assert.notEqual(r.method, 'none');
  }
});

test('balance · 系数顺序与入参一致，且 Species 完整', () => {
  const r = balance(['Zn', 'HCl'], ['ZnCl2', 'H2']);
  assert.equal(r.reactants[0].sp.formula, 'Zn');
  assert.equal(r.reactants[0].coef, 1);
  assert.equal(r.reactants[1].sp.formula, 'HCl');
  assert.equal(r.reactants[1].coef, 2);
  assert.equal(r.products[0].sp.formula, 'ZnCl2');
  assert.equal(r.products[1].sp.formula, 'H2');
  assert.ok(r.reactants[0].sp.mw > 0);
});

test('balance · KMnO4 + HCl（氧化还原，电子守恒）', () => {
  const r = balance(['KMnO4', 'HCl'], ['KCl', 'MnCl2', 'Cl2', 'H2O']);
  assert.deepEqual([...r.reactants.map((x) => x.coef), ...r.products.map((x) => x.coef)], [2, 16, 2, 2, 5, 8]);
  assert.equal(r.method, 'redox');
});

test('balance · Fe + O2 -> Fe2O3', () => {
  const r = balance(['Fe', 'O2'], ['Fe2O3']);
  assert.deepEqual([...r.reactants.map((x) => x.coef), ...r.products.map((x) => x.coef)], [4, 3, 2]);
});

test('balance · Cu + HCl 能配平（可行性由别的模块判断）', () => {
  const r = balance(['Cu', 'HCl'], ['CuCl2', 'H2']);
  assert.ok(r.balanced);
  assert.deepEqual([...r.reactants.map((x) => x.coef), ...r.products.map((x) => x.coef)], [1, 2, 1, 1]);
});

test('balance · 非氧化还原反应走代数法', () => {
  const r = balance(['CaCO3', 'HCl'], ['CaCl2', 'H2O', 'CO2']);
  assert.ok(r.balanced);
  assert.equal(r.method, 'algebra');
  assert.deepEqual([...r.reactants.map((x) => x.coef), ...r.products.map((x) => x.coef)], [1, 2, 1, 1, 1]);
});

test('balance · 失败返回 method none 且数组为空', () => {
  const r = balance(['H2O'], ['H2O2']);
  assert.equal(r.balanced, false);
  assert.equal(r.method, 'none');
  assert.deepEqual(r.reactants, []);
  assert.deepEqual(r.products, []);
});

test('balance · 输入非法不抛错', () => {
  assert.equal(balance([], []).balanced, false);
  assert.equal(balance(['Xx'], ['H2O']).balanced, false);
  assert.equal(balance(null, undefined).balanced, false);
  assert.equal(balance(['H2'], null).method, 'none');
});

test('balance · 经典离子方程式（含电荷）', () => {
  const a = balance(['Cr2O7^2-', 'H^+', 'Fe^2+'], ['Cr^3+', 'Fe^3+', 'H2O']);
  assert.deepEqual([...a.reactants.map((x) => x.coef), ...a.products.map((x) => x.coef)], [1, 14, 6, 2, 6, 7]);
  const b = balance(['MnO4^-', 'H^+', 'C2O4^2-'], ['Mn^2+', 'CO2', 'H2O']);
  assert.deepEqual([...b.reactants.map((x) => x.coef), ...b.products.map((x) => x.coef)], [2, 16, 5, 2, 10, 8]);
  const c = balance(['I2', 'Na2S2O3'], ['NaI', 'Na2S4O6']);
  assert.deepEqual([...c.reactants.map((x) => x.coef), ...c.products.map((x) => x.coef)], [1, 2, 2, 1]);
});

test('balance · 同一元素在对侧有多个氧化数时仍能配平', () => {
  // Cl 在产物侧既有 -1（NaCl）又有 +1（NaClO），歧义不能让配平失败
  const r = balance(['Cl2', 'NaOH'], ['NaCl', 'NaClO', 'H2O']);
  assert.ok(r.balanced);
  assert.deepEqual([...r.reactants.map((x) => x.coef), ...r.products.map((x) => x.coef)], [1, 2, 1, 1, 1]);
});

test('balance · 有机物与混合反应', () => {
  const a = balance(['C2H5OH', 'O2'], ['CO2', 'H2O']);
  assert.deepEqual([...a.reactants.map((x) => x.coef), ...a.products.map((x) => x.coef)], [1, 3, 2, 3]);
  const b = balance(['CH4', 'O2'], ['CO2', 'H2O']);
  assert.deepEqual([...b.reactants.map((x) => x.coef), ...b.products.map((x) => x.coef)], [1, 2, 1, 2]);
  const c = balance(['Na', 'H2O'], ['NaOH', 'H2']);
  assert.deepEqual([...c.reactants.map((x) => x.coef), ...c.products.map((x) => x.coef)], [2, 2, 2, 1]);
  const d = balance(['Fe', 'O2'], ['Fe3O4']);
  assert.deepEqual([...d.reactants.map((x) => x.coef), ...d.products.map((x) => x.coef)], [3, 2, 1]);
});

test('balance · 元素不守恒时返回 none', () => {
  assert.equal(balance(['CO2'], ['H2O']).balanced, false);
  assert.equal(balance(['H2O'], ['H2O2']).balanced, false);
});

// ---- 氧化数推导 ----

test('oxidationNumbers · 基本规则', () => {
  const ox = (s) => oxidationNumbers(parseSpecies(s));
  assert.deepEqual(ox('H2O'), { H: 1, O: -2 });
  assert.deepEqual(ox('O2'), { O: 0 });
  assert.deepEqual(ox('Fe'), { Fe: 0 });
  assert.deepEqual(ox('H2O2'), { H: 1, O: -1 });
  assert.deepEqual(ox('Na2O2'), { Na: 1, O: -1 });
  assert.deepEqual(ox('NaH'), { Na: 1, H: -1 });
  assert.deepEqual(ox('KMnO4'), { K: 1, Mn: 7, O: -2 });
  assert.deepEqual(ox('Fe^3+'), { Fe: 3 });
  assert.deepEqual(ox('SO4^2-'), { S: 6, O: -2 });
  assert.deepEqual(ox('MnO2'), { Mn: 4, O: -2 });
  assert.deepEqual(ox('Fe2O3'), { Fe: 3, O: -2 });
  assert.deepEqual(ox('Cl2'), { Cl: 0 });
  assert.deepEqual(ox('HCl'), { H: 1, Cl: -1 });
  assert.deepEqual(ox('CO2'), { C: 4, O: -2 });
  assert.deepEqual(ox('NH3'), { N: -3, H: 1 });
  assert.deepEqual(ox('Ca(OH)2'), { Ca: 2, O: -2, H: 1 });
});
