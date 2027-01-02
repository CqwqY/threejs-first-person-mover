// 结晶过程单元测试（纯函数）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepCrystallization, stepDissolution, solubilityAt, SOLUBILITY_G_PER_100G } from './phase.js';

const mw = (f) => ({ NaCl: 58.5, KNO3: 101, 'C12H22O11': 342 }[f] || 100);
const water = (g) => ({ formula: 'H2O', kind: 'liquid', mass: g, mw: 18 });
const solute = (f, g) => ({ formula: f, kind: 'liquid', mass: g, mw: mw(f), dissolved: true });

test('结晶：水蒸干后溶质全部析出为固体', () => {
  const c = [solute('NaCl', 3)];
  const r = stepCrystallization(c, { T: 373.15, mwOf: mw });
  assert.ok(Math.abs(r.precipG - 3) < 1e-6);
  const s = c.find((x) => x.kind === 'solid');
  assert.ok(s && Math.abs(s.mass - 3) < 1e-6, '应有 3 g NaCl 固体');
  assert.equal(c.filter((x) => x.kind === 'liquid').length, 0);
});

test('结晶：溶液浓缩到超过溶解度时析出多余部分，溶液恰好饱和', () => {
  // 10 g 水 25℃ 最多溶 3.6 g NaCl
  const c = [water(10), solute('NaCl', 6)];
  const r = stepCrystallization(c, { T: 298.15, mwOf: mw });
  assert.ok(Math.abs(r.precipG - 2.4) < 0.01, '应析出 2.4 g，实际 ' + r.precipG);
  const dis = c.find((x) => x.dissolved === true);
  assert.ok(Math.abs(dis.mass - 3.6) < 0.01, '剩余溶液应恰好饱和');
});

test('结晶：未饱和溶液不析出', () => {
  const c = [water(20), solute('NaCl', 2)];
  const r = stepCrystallization(c, { T: 298.15, mwOf: mw });
  assert.equal(r.precipG, 0);
});

test('结晶：冷却结晶 —— KNO3 热饱和溶液降温后析出，NaCl 几乎不受温度影响', () => {
  assert.ok(solubilityAt('KNO3', 373.15) > solubilityAt('KNO3', 298.15) * 2.5, 'KNO3 溶解度应随温度显著升高');
  assert.ok(Math.abs(solubilityAt('NaCl', 373.15) / solubilityAt('NaCl', 298.15) - 1) < 0.15, 'NaCl 溶解度随温度变化很小（真实 36 → 39 g）');
  const hot = [water(20), solute('KNO3', 12)];
  assert.equal(stepCrystallization(hot, { T: 373.15, mwOf: mw }).precipG, 0, '100℃ 时 12 g 应全溶');
  const r = stepCrystallization(hot, { T: 298.15, mwOf: mw });
  assert.ok(r.precipG > 5, '冷却到 25℃ 应析出一半以上，实际 ' + r.precipG);
  assert.deepEqual(r.products, ['KNO3']);
});

test('结晶与溶解互为逆过程：析出的固体重新加水后能再溶解，不来回震荡', () => {
  const c = [water(10), solute('NaCl', 6)];
  stepCrystallization(c, { T: 298.15, mwOf: mw });           // 析出 2.4 g
  c.push(water(20));                                           // 加水
  for (let t = 0; t < 10; t += 0.4) stepDissolution(c, 0.4, { T: 298.15, mwOf: mw });
  assert.equal(c.filter((x) => x.kind === 'solid').length, 0, '加水后应全部重新溶解');
  const again = stepCrystallization(c, { T: 298.15, mwOf: mw });
  assert.equal(again.precipG, 0, '30 g 水溶 6 g 未饱和，不应再析出');
});

test('溶解度表与结晶阈值一致', () => {
  const c = [water(100), solute('NaCl', SOLUBILITY_G_PER_100G.NaCl + 0.001)]; // 仅超出 0.001 g
  assert.equal(stepCrystallization(c, { T: 298.15, mwOf: mw }).precipG, 0, '饱和边界上的浮点抖动不触发析出');
});
