import test from 'node:test';
import assert from 'node:assert/strict';
import {
  T_AMBIENT, THERMO_PROPS, phaseProps, specificHeat, heatCapacity,
  phaseName, transitionName, transitionsOf, stepThermal, coolingPower,
} from './phase.js';

function vessel(contents, T = T_AMBIENT) {
  return { temperatureK: T, contents };
}

test('比热容：水的质量与比热成正比，冰/水/水蒸气不同', () => {
  const c = specificHeat('H2O', 'liquid');
  assert.equal(c.value, 4.186);
  assert.equal(c.estimated, false);
  assert.equal(specificHeat('H2O', 'solid').value, 2.09);
  assert.equal(specificHeat('H2O', 'gas').value, 2.01);
  assert.ok(Math.abs(heatCapacity([{ formula: 'H2O', mass: 100, phase: 'liquid' }]) - 418.6) < 1e-6);
  assert.ok(Math.abs(heatCapacity([
    { formula: 'H2O', mass: 100, phase: 'liquid' },
    { formula: 'Cu', mass: 100, phase: 'solid' },
  ]) - (418.6 + 38.5)) < 1e-6);
});

test('未知物质不置 0，走保守估算比热', () => {
  const c = specificHeat('XxYy', 'liquid');
  assert.ok(c.value > 0);
  assert.equal(c.estimated, true);
});

test('冰加热：先升温到 0°C，再走熔化潜热平台，最后升温成水', () => {
  const v = vessel([{ formula: 'H2O', name: '冰', mass: 10, phase: 'solid', kind: 'solid' }], 263.15);
  // 10 g 冰从 -10°C 升到 0°C 需 10*2.09*10 = 209 J
  const r1 = stepThermal(v, 209);
  assert.ok(Math.abs(r1.T - 273.15) < 1e-6);
  assert.equal(r1.events.length, 0);
  assert.equal(v.contents[0].phase, 'solid');
  // 再给一半熔化热 1667.5 J → 5 g 熔化、5 g 仍是冰，温度停在 273.15 K
  const r2 = stepThermal(v, 10 * 333.5 / 2);
  assert.ok(Math.abs(r2.T - 273.15) < 1e-6);
  assert.equal(r2.events[0].type, '熔化');
  assert.ok(Math.abs(v.contents.filter((c) => c.phase === 'liquid').reduce((s, c) => s + c.mass, 0) - 5) < 1e-6);
  assert.ok(Math.abs(v.contents.filter((c) => c.phase === 'solid').reduce((s, c) => s + c.mass, 0) - 5) < 1e-6);
  // 给完剩余潜热 + 升温 41.86 J（1°C）→ 全部液态，274.15 K
  const r3 = stepThermal(v, 10 * 333.5 / 2 + 41.86);
  assert.ok(Math.abs(r3.T - 274.15) < 1e-4);
  assert.equal(v.contents.length, 1);
  assert.equal(v.contents[0].phase, 'liquid');
  assert.equal(v.contents[0].name, '水');
});

test('水沸腾：100°C 走汽化潜热，液态质量转为气态', () => {
  const v = vessel([{ formula: 'H2O', name: '水', mass: 20, phase: 'liquid', kind: 'liquid' }], 373.15);
  const r = stepThermal(v, 20 * 2257);
  assert.ok(Math.abs(r.T - 373.15) < 1e-6);
  assert.equal(r.events[0].type, '汽化');
  assert.equal(v.contents.length, 1);
  assert.equal(v.contents[0].phase, 'gas');
  assert.equal(v.contents[0].kind, 'gas');
  assert.equal(v.contents[0].name, '水蒸气');
});

test('降温：水蒸气凝结成水，水凝固成冰，温度停在相变点', () => {
  const v = vessel([{ formula: 'H2O', name: '水蒸气', mass: 10, phase: 'gas', kind: 'gas' }], 373.15);
  const r1 = stepThermal(v, -10 * 2257);
  assert.ok(Math.abs(r1.T - 373.15) < 1e-6);
  assert.equal(r1.events[0].type, '液化');
  assert.equal(v.contents[0].phase, 'liquid');
  const r2 = stepThermal(v, -10 * 4.186 * 100 - 10 * 333.5);
  assert.ok(Math.abs(r2.T - 273.15) < 1e-4);
  assert.equal(v.contents[0].phase, 'solid');
  assert.equal(v.contents[0].name, '冰');
});

test('碘升华与凝华（常压不经过液相）', () => {
  const v = vessel([{ formula: 'I2', name: '碘', mass: 2, phase: 'solid', kind: 'solid' }], 330);
  const r = stepThermal(v, 2 * 0.214 * (352 - 330) + 2 * 165);
  assert.ok(Math.abs(r.T - 352) < 1e-6);
  assert.equal(r.events[0].type, '升华');
  assert.equal(v.contents[0].phase, 'gas');
  assert.equal(v.contents[0].name, '碘蒸气');
  // 凝华
  const r2 = stepThermal(v, -(2 * 165 + 2 * 0.155 * 20));
  assert.ok(r2.events.some((e) => e.type === '凝华'));
  assert.equal(v.contents[0].phase, 'solid');
});

test('干冰升华：常压无液相，直接固→气', () => {
  const v = vessel([{ formula: 'CO2', name: '干冰', mass: 5, phase: 'solid', kind: 'solid' }], 194.7);
  const r = stepThermal(v, 5 * 571);
  assert.equal(r.events[0].type, '升华');
  assert.equal(v.contents[0].phase, 'gas');
  assert.equal(v.contents[0].name, '二氧化碳');
  assert.equal(THERMO_PROPS.CO2.noLiquid, true);
});

test('放热与吸热：中和放热升温、硝酸铵溶解吸热降温', () => {
  const hot = vessel([{ formula: 'H2O', mass: 100, phase: 'liquid' }], 298.15);
  const rHot = stepThermal(hot, 1000);
  assert.ok(rHot.T > 300);
  const cold = vessel([{ formula: 'H2O', mass: 100, phase: 'liquid' }], 298.15);
  const rCold = stepThermal(cold, -1000);
  assert.ok(rCold.T < 296);
});

test('相变点表与工具函数自洽', () => {
  assert.equal(phaseProps('H2O(l)').Tm, 273.15);
  assert.equal(phaseName('H2O', 'solid'), '冰');
  assert.equal(transitionName('solid', 'gas'), '升华');
  assert.equal(coolingPower(373.15) > 0, true);
  assert.equal(coolingPower(273.15) < 0, true);
  const trans = transitionsOf([{ formula: 'H2O', mass: 10, phase: 'liquid' }], 298.15);
  assert.ok(trans.some((t) => Math.abs(t.T - 373.15) < 0.01));
  assert.ok(trans.some((t) => Math.abs(t.T - 273.15) < 0.01));
});
