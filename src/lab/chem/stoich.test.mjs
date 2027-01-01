// 化学计量回归：相对分子质量 → 物质的量 n = m/M → 限量反应物定 ξ → 产物质量（变化量）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { formulaMw, molesOf, parseEquation, computeStoich, kindDoseMass } from './stoich.js';

test('相对分子质量：常见物种与无法解析的代号', () => {
  assert.equal(formulaMw('H2O'), 18.02);
  assert.equal(formulaMw('HCl'), 36.46);
  assert.equal(formulaMw('CuSO4'), 159.61);
  assert.equal(formulaMw('NaOH'), 40);
  assert.equal(formulaMw('Cu(OH)2'), 97.56);
  assert.equal(formulaMw('CuSO4·5H2O'), 249.68);
  assert.equal(formulaMw('litmus'), null);
});

test('n = m / M：同样 10 g，M 小的物质的量更大', () => {
  assert.ok(Math.abs(molesOf('HCl', 10) - 0.2743) < 1e-3);
  assert.ok(Math.abs(molesOf('CuSO4', 10) - 0.06265) < 1e-3);
  assert.equal(molesOf('litmus', 10), null);
});

test('加药默认质量：液体 10 g / 固体 5 g / 气体 1 g', () => {
  assert.equal(kindDoseMass('liquid'), 10);
  assert.equal(kindDoseMass('solid'), 5);
  assert.equal(kindDoseMass('gas'), 1);
});

test('parseEquation：系数 + 状态标记 + 箭头', () => {
  const e = parseEquation('Zn + 2HCl -> ZnCl2 + H2');
  assert.deepEqual(e.reactants.map((r) => r.formula + '×' + r.coeff), ['Zn×1', 'HCl×2']);
  assert.deepEqual(e.products.map((r) => r.formula + '×' + r.coeff), ['ZnCl2×1', 'H2×1']);
  const e2 = parseEquation('CaCO3(s) -> CaO(s) + CO2(g)');
  assert.deepEqual(e2.products.map((r) => r.formula), ['CaO', 'CO2']);
});

test('Zn + HCl：Zn 限量（5 g / 65.38 = 0.0765 mol），H2 只生成 0.154 g，HCl 有剩余', () => {
  const s = computeStoich([{ formula: 'Zn', mass: 5 }, { formula: 'HCl', mass: 10 }], 'Zn + 2HCl -> ZnCl2 + H2');
  assert.equal(s.limiting, 'Zn');
  assert.ok(Math.abs(s.extent - 0.07648) < 1e-4);
  const h2 = s.products.find((p) => p.formula === 'H2');
  assert.ok(Math.abs(h2.mol - 0.07648) < 1e-4);
  assert.ok(Math.abs(h2.mass - 0.1545) < 1e-3);
  const hcl = s.reactants.find((r) => r.formula === 'HCl');
  assert.ok(hcl.leftover > 0.12);
  assert.ok(Math.abs(hcl.leftover * hcl.mw - 4.42) < 0.01);
  const zn = s.reactants.find((r) => r.formula === 'Zn');
  assert.ok(zn.leftover < 1e-9);
});

test('CuSO4 + NaOH：CuSO4 限量，Cu(OH)2 生成 6.11 g，NaOH 剩余 5 g', () => {
  const s = computeStoich([{ formula: 'CuSO4', mass: 10 }, { formula: 'NaOH', mass: 10 }], 'CuSO4 + 2NaOH -> Cu(OH)2 + Na2SO4');
  assert.equal(s.limiting, 'CuSO4');
  const cuoh2 = s.products.find((p) => p.formula === 'Cu(OH)2');
  assert.ok(Math.abs(cuoh2.mass - 6.112) < 0.02);
  const naoh = s.reactants.find((r) => r.formula === 'NaOH');
  assert.ok(Math.abs(naoh.leftover * naoh.mw - 4.99) < 0.05);
});

test('单反应物受热分解也能算（2KClO3 -> 2KCl + 3O2）', () => {
  const s = computeStoich([{ formula: 'KClO3', mass: 5 }], '2KClO3 -> 2KCl + 3O2');
  assert.ok(Math.abs(s.extent - (5 / 122.55) / 2) < 1e-4);
  const o2 = s.products.find((p) => p.formula === 'O2');
  assert.ok(Math.abs(o2.mol - 3 * s.extent) < 1e-6);
});
