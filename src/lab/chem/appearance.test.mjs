// 物质外观（颜色 / 物态 / 溶解性）回归：真实物种查表，未知物种按组成推算且标注 estimated。
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeAppearance, hasAppearance, gasAppearance, isColoredGas } from './appearance.js';

test('常见物种：真实颜色与物态', () => {
  const cu = describeAppearance('CuSO4');
  assert.equal(cu.known, true);
  assert.equal(cu.kind, 'liquid');
  assert.equal(cu.state, 'aq');
  assert.equal(cu.color, '#2f7fd8');

  const cl = describeAppearance('Cl2');
  assert.equal(cl.kind, 'gas');
  assert.equal(cl.color, '#a8d538');

  const cuo = describeAppearance('CuO');
  assert.equal(cuo.kind, 'solid');
  assert.equal(cuo.soluble, false);

  const feoh3 = describeAppearance('Fe(OH)3');
  assert.equal(feoh3.kind, 'solid');
  assert.equal(feoh3.soluble, false);
  assert.equal(feoh3.color, '#8a4b1f');
});

test('水合物别名与结晶水回退', () => {
  const cuso4h2o = describeAppearance('CuSO4·5H2O');
  assert.equal(cuso4h2o.known, true);
  assert.equal(cuso4h2o.name, '五水硫酸铜');
  assert.equal(cuso4h2o.kind, 'solid');
});

test('未知物种：按组成推算颜色 / 物态，estimated=true', () => {
  const x = describeAppearance('Cu(NO3)2');
  assert.equal(x.known, true); // 表里其实收录了硝酸铜
  const unk = describeAppearance('CuBr2');
  assert.equal(unk.estimated, true);
  assert.ok(/^#[0-9a-fA-F]{6}$/.test(unk.color));
  assert.equal(unk.kind, 'solid');
  assert.equal(unk.name, 'CuBr2');
});

test('hasAppearance 只对表内物种为真', () => {
  assert.equal(hasAppearance('H2SO4'), true);
  assert.equal(hasAppearance('CuBr2'), false);
});

test('气体颜色：有色气体按真实颜色显色，无色气体几乎不可见', () => {
  const cl2 = gasAppearance('Cl2');
  assert.equal(cl2.colored, true);
  assert.equal(cl2.color, '#a8d538');
  assert.equal(cl2.label, '黄绿色');
  assert.ok(cl2.opacity >= 0.4);
  assert.equal(isColoredGas('Cl2'), true);

  const no2 = gasAppearance('NO2');
  assert.equal(no2.colored, true);
  assert.equal(no2.label, '红棕色');

  for (const f of ['O2', 'H2', 'CO2', 'NH3', 'N2', 'CH4']) {
    const g = gasAppearance(f);
    assert.equal(g.colored, false, f + ' 应为无色气体');
    assert.equal(isColoredGas(f), false);
    assert.ok(g.opacity <= 0.06, f + ' 无色气体不应画成明显雾色');
  }
});
