// 反应预测回归：每条规则都必须能被 chem 引擎配平并算出有限 ΔG；
// 所有可添加药品的化学式都必须在数据表里；常见实验必须命中预期反应。
import test from 'node:test';
import assert from 'node:assert/strict';
import { listRules, predictReaction, parseProducts, parseReactants } from './predict.js';
import { REAGENTS } from './reagents.js';
import { SPECIES_DATA } from './data.js';

test('每条规则的两种反应物都在数据表里，且 analyze 能算出有限 ΔG', () => {
  for (const r of listRules()) {
    assert.ok(SPECIES_DATA[r.a], r.a + ' 不在 SPECIES_DATA');
    assert.ok(SPECIES_DATA[r.b], r.b + ' 不在 SPECIES_DATA');
    const hit = predictReaction([r.a, r.b], {});
    assert.ok(hit, r.a + '+' + r.b + ' 没有命中规则');
    assert.ok(hit.result && hit.result.ok, r.eq + ' 无法配平: ' + (hit.result && hit.result.error));
    assert.ok(Number.isFinite(hit.result.thermo && hit.result.thermo.dG), r.eq + ' 的 ΔG 不是有限数');
    assert.notEqual(hit.result.verdict, 'impossible', r.eq + ' 判成了 impossible');
  }
});

test('所有可添加药品的化学式都在数据表里', () => {
  for (const g of REAGENTS) {
    assert.ok(SPECIES_DATA[g.formula], g.name + '（' + g.formula + '）不在 SPECIES_DATA');
  }
});

test('predictReaction: 锌 + 稀盐酸 → 氢气', () => {
  const hit = predictReaction(['Zn', 'HCl'], {});
  assert.equal(hit.result.verdict, 'feasible');
  assert.ok(hit.result.phenomena.includes('gas'));
  assert.ok(parseProducts(hit.result.equation).includes('H2'));
  assert.ok(parseReactants(hit.result.equation).includes('Zn'));
});

test('predictReaction: 硫酸铜 + 氢氧化钠 → 蓝色沉淀 Cu(OH)2', () => {
  const hit = predictReaction(['CuSO4', 'NaOH'], {});
  assert.equal(hit.result.verdict, 'feasible');
  assert.ok(hit.result.phenomena.includes('precipitate'));
  assert.ok(parseProducts(hit.result.equation).includes('Cu(OH)2'));
});

test('predictReaction: 容器里只有一种药品 / 两种但不匹配 → null', () => {
  assert.equal(predictReaction(['HCl'], {}), null);
  assert.equal(predictReaction(['HCl', 'NaCl'], {}), null);
  assert.equal(predictReaction([], {}), null);
});

test('parseProducts / parseReactants: 去掉系数并拆分', () => {
  assert.deepEqual(parseProducts('2KMnO4 + 16HCl -> 2KCl + 2MnCl2 + 5Cl2 + 8H2O'),
    ['KCl', 'MnCl2', 'Cl2', 'H2O']);
  assert.deepEqual(parseReactants('2KMnO4 + 16HCl -> 2KCl + 2MnCl2 + 5Cl2 + 8H2O'),
    ['KMnO4', 'HCl']);
});
