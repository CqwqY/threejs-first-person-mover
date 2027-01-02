// 表外反应自动合成 + 通用催化 单测
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from './index.js';
import { predictReaction } from './predict.js';
import { synthesizeReactions, splitIons, estimatedThermo } from './synthesize.js';
import { catalysisFor, CATALYSTS } from './catalysis.js';

test('离子拆分：支持带括号与多价离子', () => {
  const a = splitIons('Sr(NO3)2');
  assert.equal(a.cation, 'Sr');
  assert.equal(a.cCharge, 2);
  assert.equal(a.anion, 'NO3');
  assert.equal(a.aCharge, -1);
  const b = splitIons('Fe2(SO4)3');
  assert.equal(b.cation, 'Fe');
  assert.equal(b.cCharge, 3);
  assert.equal(b.anion, 'SO4');
  assert.equal(b.aCharge, -2);
  assert.equal(splitIons('H2O'), null);
});

test('表外金属与酸：Li + HCl 能自动推导并判定可行', () => {
  const eqs = synthesizeReactions(['Li', 'HCl']).map((c) => c.equation);
  assert.ok(eqs.includes('Li + HCl -> LiCl + H2'), eqs.join(' | '));
  const hit = predictReaction(['Li', 'HCl']);
  assert.ok(hit && hit.result && hit.result.ok, '表外组合应命中合成反应');
  assert.equal(hit.result.verdict, 'feasible');
  assert.ok(hit.result.equation.includes('H2'), hit.result.equation);
  assert.match(hit.rule.title, /置换氢气/);
});

test('表外复分解沉淀：SrCl2 + Na2SO4 自动推导沉淀', () => {
  const hit = predictReaction(['SrCl2', 'Na2SO4']);
  assert.ok(hit && hit.result && hit.result.ok);
  assert.equal(hit.result.verdict, 'feasible');
  assert.ok(hit.result.equation.includes('SrSO4'), hit.result.equation);
  assert.ok(hit.rule.fx.includes('precipitate'));
});

test('表外金属置换：Al + CuSO4 自动推导', () => {
  const hit = predictReaction(['Al', 'CuSO4']);
  assert.ok(hit && hit.result && hit.result.ok);
  assert.equal(hit.result.verdict, 'feasible');
  assert.ok(hit.result.equation.includes('Cu'), hit.result.equation);
});

test('表外碳酸盐 + 酸：K2CO3 + HBr 自动放 CO2', () => {
  const hit = predictReaction(['K2CO3', 'HBr']);
  assert.ok(hit && hit.result && hit.result.ok);
  assert.ok(hit.result.equation.includes('CO2'), hit.result.equation);
});

test('催化：MnO2 催化 H2O2 分解，催化剂不进方程式', () => {
  const hit = predictReaction(['H2O2', 'MnO2']);
  assert.ok(hit && hit.result && hit.result.ok);
  assert.equal(hit.result.catalyst, 'MnO2');
  assert.equal(hit.result.verdict, 'feasible');
  assert.ok(!hit.result.reactants.some((r) => r.formula === 'MnO2'), 'MnO2 不作为反应物被消耗');
  assert.ok(hit.rule.fx.includes('foam'));
});

test('催化：Pt 让 H2 + O2 从 slow 升为 feasible，无 Pt 仍 slow', () => {
  const raw = analyze('2H2 + O2 -> 2H2O');
  assert.equal(raw.verdict, 'slow');
  const cat = analyze('2H2 + O2 -> 2H2O', { catalysts: ['H2', 'O2', 'Pt'] });
  assert.equal(cat.verdict, 'feasible');
  assert.equal(cat.catalyst, 'Pt');
  const hit = predictReaction(['H2', 'O2', 'Pt']);
  assert.ok(hit && hit.result.verdict === 'feasible');
});

test('催化查询：催化剂本身作为反应物时不算催化', () => {
  assert.equal(catalysisFor(['H2O2', 'MnO2'], ['H2O2', 'MnO2']), null);
  assert.equal(catalysisFor(['H2O2', 'MnO2'], ['H2O2']).catalyst, 'MnO2');
  assert.ok(CATALYSTS.Pt.factor > 1e6);
});

test('缺失热力学数据的表外盐：离子加和估算可补全', () => {
  const est = estimatedThermo('SrSO4');
  assert.ok(est && est.estimated === true);
  assert.equal(est.state, 'aq');
});
