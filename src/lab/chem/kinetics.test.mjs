import assert from 'node:assert/strict';
import {
  T_REF, arrheniusK, catalystDeltaEa, catalystFactorOf, classifyReaction,
  activityPhase, initKinetics, stepKinetics, reactionRate, estimateDuration,
} from './kinetics.js';
import { computeStoich, formulaMw } from './stoich.js';

function makeHit(eq, extra = {}) {
  return {
    rule: { fx: extra.fx || [] },
    result: {
      ok: true, equation: eq, verdict: 'feasible',
      catalyst: extra.catalyst || null,
      catalystFactor: extra.catalystFactor,
      thermo: { dH: extra.dH ?? -100, dG: extra.dG ?? -50, K: extra.K ?? 1e18, T: T_REF },
      phenomena: extra.fx || [],
    },
  };
}

function makeItem(contents, T = T_REF) {
  return { contents, temperatureK: T, name: 'beaker_250' };
}

// 1. Arrhenius：升温显著加速
{
  const Ea = 45000, A = 3.8e7;
  const k298 = arrheniusK(Ea, A, 298.15);
  const k373 = arrheniusK(Ea, A, 373.15);
  assert.ok(k373 / k298 > 30 && k373 / k298 < 50, `升温加速比 ${k373 / k298}`);
}

// 2. 催化通过降低 Ea 表达，参考温度下严格等于 factor 倍
{
  const Ea = 75000, A = Math.pow(10, 12.3);
  const k0 = arrheniusK(Ea, A, T_REF);
  const kCat = arrheniusK(Ea, A, T_REF, { catalystFactor: 40 });
  assert.ok(Math.abs(kCat / k0 - 40) < 1e-6, `MnO2 催化倍率 ${kCat / k0}`);
  assert.ok(catalystDeltaEa(40) > 9000, '催化剂应降低活化能');
  assert.equal(catalystFactorOf(makeHit('2H2O2 -> 2H2O + O2', { catalyst: 'MnO2' }).result), 40);
}

// 3. 催化剂不改变平衡常数与热力学
{
  const a = makeHit('2H2O2 -> 2H2O + O2', { catalyst: 'MnO2', K: 1e20 });
  const b = makeHit('2H2O2 -> 2H2O + O2', { K: 1e20 });
  const s1 = initKinetics(makeItem([{ formula: 'H2O2', mass: 10, kind: 'liquid' }]), a,
    computeStoich([{ formula: 'H2O2', mass: 10 }], a.result.equation));
  const s2 = initKinetics(makeItem([{ formula: 'H2O2', mass: 10, kind: 'liquid' }]), b,
    computeStoich([{ formula: 'H2O2', mass: 10 }], b.result.equation));
  assert.equal(s1.K, s2.K);
  assert.equal(s1.dH, s2.dH);
  assert.ok(s1.k0 / s2.k0 > 35);
}

// 4. 固体活度 = 1：Zn + 2HCl 速率只由 HCl 浓度决定（1 级，稀释 2 倍 → 速率减半）
{
  assert.equal(activityPhase('Zn', 'solid'), 'solid');
  assert.equal(activityPhase('HCl', 'liquid'), 'aq');
  const hit = makeHit('Zn + 2HCl -> ZnCl2 + H2');
  const r1 = computeStoich([{ formula: 'Zn', mass: 5 }, { formula: 'HCl', mass: 7.3 }], hit.result.equation);
  const r2 = computeStoich([{ formula: 'Zn', mass: 5 }, { formula: 'HCl', mass: 3.65 }], hit.result.equation);
  const s1 = initKinetics(makeItem([{ formula: 'Zn', mass: 5, kind: 'solid' }, { formula: 'HCl', mass: 7.3, kind: 'liquid' }]), hit, r1);
  const s2 = initKinetics(makeItem([{ formula: 'Zn', mass: 5, kind: 'solid' }, { formula: 'HCl', mass: 3.65, kind: 'liquid' }]), hit, r2);
  assert.equal(s1.kind, 'metal_acid');
  assert.equal(s1.reactants.find((r) => r.formula === 'Zn').order, 0);
  assert.ok(Math.abs(reactionRate(s1) / reactionRate(s2) - 2) < 0.05,
    `稀释后速率比 ${reactionRate(s1) / reactionRate(s2)}`);
}

// 5. 二级离子反应：稀释 2 倍 → 速率 1/4
{
  const hit = makeHit('AgNO3 + NaCl -> AgCl + NaNO3', { fx: ['precipitate'] });
  const m1 = 10, m2 = 5;
  const r1 = computeStoich([{ formula: 'AgNO3', mass: m1 }, { formula: 'NaCl', mass: m1 }], hit.result.equation);
  const r2 = computeStoich([{ formula: 'AgNO3', mass: m2 }, { formula: 'NaCl', mass: m2 }], hit.result.equation);
  const s1 = initKinetics(makeItem([{ formula: 'AgNO3', mass: m1, kind: 'liquid' }, { formula: 'NaCl', mass: m1, kind: 'liquid' }]), hit, r1);
  const s2 = initKinetics(makeItem([{ formula: 'AgNO3', mass: m2, kind: 'liquid' }, { formula: 'NaCl', mass: m2, kind: 'liquid' }]), hit, r2);
  assert.equal(s1.kind, 'ionic');
  assert.ok(Math.abs(reactionRate(s1) / reactionRate(s2) - 4) < 0.1,
    `二级稀释速率比 ${reactionRate(s1) / reactionRate(s2)}`);
}

// 6. 反应物消耗 → 真实速率拖尾（后段慢于前段）
{
  const hit = makeHit('AgNO3 + NaCl -> AgCl + NaNO3', { fx: ['precipitate'] });
  const m = 12;
  const stoich = computeStoich([{ formula: 'AgNO3', mass: m }, { formula: 'NaCl', mass: m }], hit.result.equation);
  const state = initKinetics(makeItem([{ formula: 'AgNO3', mass: m, kind: 'liquid' }, { formula: 'NaCl', mass: m, kind: 'liquid' }]), hit, stoich);
  const v0 = reactionRate(state);
  stepKinetics(state, 0.4);
  const v1 = reactionRate(state);
  stepKinetics(state, 0.4);
  const v2 = reactionRate(state);
  assert.ok(v0 > v1 && v1 > v2, `速率应持续下降: ${v0} > ${v1} > ${v2}`);
}

// 7. 放热闭环：放热自加速（不散热时温度上升 → 后续 dξ 更大）
{
  const hit = makeHit('Zn + 2HCl -> ZnCl2 + H2', { dH: -150 });
  const stoich = computeStoich([{ formula: 'Zn', mass: 5 }, { formula: 'HCl', mass: 10 }], hit.result.equation);
  const stCold = initKinetics(makeItem([{ formula: 'Zn', mass: 5, kind: 'solid' }, { formula: 'HCl', mass: 10, kind: 'liquid' }]), hit, stoich);
  const stHot = initKinetics(makeItem([{ formula: 'Zn', mass: 5, kind: 'solid' }, { formula: 'HCl', mass: 10, kind: 'liquid' }]), hit, stoich);
  stHot.T = 340;
  assert.ok(reactionRate(stHot) > reactionRate(stCold) * 5);
  const step = stepKinetics(stHot, 0.02, { T: 340 });
  assert.ok(step.heatJ > 0, '放热反应应释放正热量');
  assert.ok(!Number.isFinite(step.gasDelta.H2) === false && step.gasDelta.H2 > 0, '应按化学计量产 H2');
}

// 8. 平衡限流：K 有限时停在平衡，不耗尽反应物
{
  const hit = makeHit('A + B -> C', { K: 0.5, dH: 0 });
  const stoich = computeStoich([{ formula: 'H2', mass: 2 }, { formula: 'I2', mass: 2 }], 'H2 + I2 -> 2HI');
  const state = initKinetics(makeItem([{ formula: 'H2', mass: 2, kind: 'gas' }, { formula: 'I2', mass: 2, kind: 'gas' }]), hit, stoich);
  state.K = 0.5;
  state.openSystem = false;
  state.Ea = 20000; state.A = 1e4;
  for (let i = 0; i < 2000; i++) stepKinetics(state, 0.02);
  assert.ok(state.extent < state.extentMax * 0.6, `平衡时应停下: ξ=${state.extent} / ${state.extentMax}`);
  assert.ok(state.extent > 0, '平衡前仍应正向进行');
}

// 9. 分类：气体单质燃烧常温极慢、点燃加快
{
  const cold = classifyReaction('2H2 + O2 -> 2H2O');
  const hot = classifyReaction('2H2 + O2 -> 2H2O', { ignited: true });
  assert.equal(cold.kind, 'combustion');
  assert.ok(hot.Ea < cold.Ea);
  assert.ok(arrheniusK(hot.Ea, hot.A, 700) > arrheniusK(cold.Ea, cold.A, T_REF) * 100);
}

// 10. 完成时间与积分一致性
{
  const hit = makeHit('Zn + 2HCl -> ZnCl2 + H2');
  const stoich = computeStoich([{ formula: 'Zn', mass: 5 }, { formula: 'HCl', mass: 7.3 }], hit.result.equation);
  const state = initKinetics(makeItem([{ formula: 'Zn', mass: 5, kind: 'solid' }, { formula: 'HCl', mass: 7.3, kind: 'liquid' }]), hit, stoich);
  assert.ok(estimateDuration(state) > 0 && Number.isFinite(estimateDuration(state)));
  let total = 0;
  for (let i = 0; i < 1000 && !state.done; i++) total += stepKinetics(state, 0.02).dξ;
  assert.ok(Math.abs(total - stoich.extent) < 1e-6, `积分总进度 ${total} 应等于 ${stoich.extent}`);
  assert.equal(state.done, true);
  assert.equal(state.conc.Zn, 0, '限量反应物 Zn 应耗尽');
  assert.ok(state.conc.HCl > 0, '过量 HCl 应保留');
}

console.log('kinetics: 10/10 pass');
