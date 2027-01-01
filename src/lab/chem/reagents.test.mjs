// 手输化学式 → 试剂条目：规范化（全角/下标）、状态判定（溶液/固体）、未知物种可加入。
import test from 'node:test';
import assert from 'node:assert/strict';
import { reagentFromFormula, normalizeFormula } from './reagents.js';

test('normalizeFormula：下标/上标/全角字符归一，去空白', () => {
  assert.equal(normalizeFormula(' H₂SO₄ '), 'H2SO4');
  assert.equal(normalizeFormula('Cu（OH）₂'), 'Cu(OH)2');
  assert.equal(normalizeFormula('Ｆｅ２Ｏ３'), 'Fe2O3');
  assert.equal(normalizeFormula('CuSO4·5H2O'), 'CuSO4·5H2O');
});

test('reagentFromFormula：预设试剂沿用预设（名称/颜色/状态）', () => {
  const r = reagentFromFormula('H₂SO₄');
  assert.equal(r.formula, 'H2SO4');
  assert.equal(r.kind, 'liquid');
  assert.equal(r.known, true);
  assert.equal(r.name, '稀硫酸');
});

test('reagentFromFormula：表里有但不在预设里的物种仍能判定物态', () => {
  const liq = reagentFromFormula('H2O');
  assert.equal(liq.kind, 'liquid');
  assert.equal(liq.known, true);
  const solid = reagentFromFormula('Fe2O3');
  assert.equal(solid.known, true);
  assert.equal(solid.kind, 'solid');
});

test('reagentFromFormula：非法化学式抛出可读错误', () => {
  assert.throws(() => reagentFromFormula(''), /请输入化学式/);
  assert.throws(() => reagentFromFormula('Xx2'), /未知元素|非法/);
  assert.throws(() => reagentFromFormula('H2(O'), /缺少|配对的右括号|非法/);
  assert.throws(() => reagentFromFormula('h2so4'), /非法|未知元素/); // 小写输入必须报错，不静默猜
});

test('reagentFromFormula：数据表没有的合法化学式也能加入（known=false）', () => {
  const r = reagentFromFormula('Li2CO3');
  assert.equal(r.formula, 'Li2CO3');
  assert.equal(r.kind, 'solid');
  assert.equal(r.known, false);
});
