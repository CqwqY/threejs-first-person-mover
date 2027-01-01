// 反应预测回归：每条规则都必须能被 chem 引擎配平并算出有限 ΔG；
// 所有可添加药品的化学式都必须在数据表里；常见实验必须命中预期反应。
import test from 'node:test';
import assert from 'node:assert/strict';
import { listRules, listDecompRules, predictReaction, parseProducts, parseReactants, FX_LABEL } from './predict.js';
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

test('可添加药品：库足够大、每条颜色/物态合法、多数在热力学表内（未收录的只做外观展示）', () => {
  const known = REAGENTS.filter((g) => Object.prototype.hasOwnProperty.call(SPECIES_DATA, g.formula));
  const indicators = REAGENTS.filter((g) => g.category === 'indicator');
  assert.ok(REAGENTS.length >= 100, '药品库应不少于 100 条，当前 ' + REAGENTS.length);
  assert.ok(indicators.length >= 3, '指示剂不少于 3 条');
  assert.ok(known.length >= 70, '热力学表内药品应不少于 70 条，当前 ' + known.length);
  for (const g of REAGENTS) {
    assert.ok(/^#[0-9a-fA-F]{6}$/.test(g.color), g.name + ' 缺合法颜色：' + g.color);
    assert.ok(['liquid', 'solid', 'gas'].includes(g.kind), g.name + ' 物态非法：' + g.kind);
    assert.ok(g.category, g.name + ' 缺 category');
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


test('预设实验库每条都有中文标题与合法视觉现象码', () => {
  const rules = listRules();
  assert.ok(rules.length >= 60, '预设实验太少：' + rules.length);
  for (const r of rules) {
    assert.ok(r.title && r.title.length >= 3, r.a + '+' + r.b + ' 缺 title');
    assert.ok(Array.isArray(r.fx) && r.fx.length >= 1, r.a + '+' + r.b + ' 缺 fx');
    for (const f of r.fx) assert.ok(FX_LABEL[f], r.title + ' 有未知现象码 ' + f);
  }
  // 无序二物质对不能重复（重复会让后一条永远匹配不到）
  const seen = new Set();
  for (const r of rules) {
    const k = [r.a, r.b].sort().join('|');
    assert.ok(!seen.has(k), '规则重复：' + k);
    seen.add(k);
  }
});

test('爆炸 / 强现象实验存在且命中', () => {
  const hit = predictReaction(['Na', 'H2O'], {});
  assert.ok(hit && hit.rule.fx.includes('boom'), '钠与水应命中爆炸实验');
  assert.ok(hit.rule.fx.includes('flash'));
  const k = predictReaction(['K', 'H2O'], {});
  assert.ok(k && k.rule.fx.includes('boom'));
});

test('受热分解：不加热不命中，加热才命中', () => {
  assert.equal(predictReaction(['NaHCO3'], {}), null);
  const hit = predictReaction(['NaHCO3'], { heat: true, T: 373.15, forceFast: true });
  assert.ok(hit && hit.result.ok && hit.rule.title.includes('受热分解'));
  const cu = predictReaction(['Cu(OH)2'], { heat: true, T: 373.15, forceFast: true });
  assert.ok(cu && cu.result.ok);
  for (const d of listDecompRules()) {
    assert.ok(SPECIES_DATA[d.a], d.a + ' 不在数据表');
    assert.ok(d.title && d.fx.length);
  }
});
