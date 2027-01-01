// 环境空气与气体密度回归：空气成分 / 平均摩尔质量 / 密度 / 轻重分层 / 排空气收集法。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AIR_COMPOSITION, AIR_MW, AIR_DENSITY, MOLAR_VOLUME_L,
  gasDensity, densityRatio, gasLayer, gasVolumeL,
  airMolesOf, airMassOf, airCompositionMoles, collectMethod,
} from './atmosphere.js';

test('空气成分之和 ≈ 1，平均摩尔质量 ≈ 28.97 g/mol，密度 ≈ 1.185 g/L', () => {
  const sum = AIR_COMPOSITION.reduce((s, c) => s + c.ratio, 0);
  assert.ok(Math.abs(sum - 1) < 0.001);
  assert.ok(Math.abs(AIR_MW - 28.97) < 0.05);
  assert.ok(Math.abs(AIR_DENSITY - 1.185) < 0.005);
  assert.ok(Math.abs(AIR_MW / MOLAR_VOLUME_L - AIR_DENSITY) < 1e-9);
});

test('气体密度 = M / Vm，按真实相对分子质量区分轻重', () => {
  assert.ok(Math.abs(gasDensity('O2') - 32 / MOLAR_VOLUME_L) < 1e-9);
  assert.ok(gasDensity('CO2') > AIR_DENSITY);
  assert.ok(gasDensity('Cl2') > gasDensity('O2'));
  assert.ok(gasDensity('H2') < AIR_DENSITY);
  assert.ok(gasDensity('NH3') < AIR_DENSITY);
  assert.equal(gasDensity('litmus'), null);
  assert.equal(densityRatio('litmus'), null);

  assert.equal(gasLayer('CO2'), 'heavy');
  assert.equal(gasLayer('Cl2'), 'heavy');
  assert.equal(gasLayer('SO2'), 'heavy');
  assert.equal(gasLayer('O2'), 'heavy');
  assert.equal(gasLayer('H2'), 'light');
  assert.equal(gasLayer('NH3'), 'light');
  assert.equal(gasLayer('CH4'), 'light');
  assert.equal(gasLayer('litmus'), 'neutral');
});

test('气体体积与空气质量按理想气体换算', () => {
  const mCO2 = gasDensity('CO2') * MOLAR_VOLUME_L;
  assert.ok(Math.abs(gasVolumeL('CO2', mCO2) - MOLAR_VOLUME_L) < 1e-6);
  assert.ok(Math.abs(gasVolumeL('CO2', 44) - MOLAR_VOLUME_L) < 0.01);
  assert.ok(Math.abs(airMolesOf(24.465) - 1) < 1e-9);
  assert.ok(Math.abs(airMassOf(24.465) - AIR_MW) < 1e-6);
  const parts = airCompositionMoles(24.465);
  assert.equal(parts.length, 4);
  assert.ok(Math.abs(parts[0].mol - 0.7808) < 1e-9);
  assert.ok(Math.abs(parts[1].mol - 0.2095) < 1e-9);
});

test('集气瓶收集法由密度决定：重气向上排空气，轻气需倒置向下排空气', () => {
  assert.equal(collectMethod('CO2', false), 'upward');
  assert.equal(collectMethod('O2', false), 'upward');
  assert.equal(collectMethod('H2', false), 'escapes');
  assert.equal(collectMethod('NH3', false), 'escapes');
  assert.equal(collectMethod('H2', true), 'downward');
  assert.equal(collectMethod('NH3', true), 'downward');
});
