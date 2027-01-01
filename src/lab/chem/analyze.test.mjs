// analyze() 端到端回归：锁定「物态感知选表」与「开放体系」两条规则的行为
// 这两个 bug 都曾让判定结果与化学常识相反，必须有用例钉死。
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from './index.js';
import { SPECIES_DATA, SPECIES_DATA_AQ } from './data.js';

test('analyze: N2 + 3H2 是气相反应，用气态 NH3 而非氨水数据', () => {
  // 曾因 NH3 只收录了 NH3·H2O(aq) 而被误判为 impossible
  assert.ok(SPECIES_DATA['NH3'], '数据表应有气态 NH3');
  assert.equal(SPECIES_DATA['NH3'].state, 'g');
  const r = analyze('N2 + 3H2 -> 2NH3');
  assert.equal(r.verdict, 'feasible');
  assert.ok(r.thermo.dG < 0, `ΔG 应为负，实际 ${r.thermo.dG}`);
  assert.ok(r.thermo.dH < -80 && r.thermo.dH > -100, `ΔH 应约 -92，实际 ${r.thermo.dH}`);
});

test('analyze: 有水相时盐按 aq 态算（ZnCl2 aq -488.2，非固态 -415.05）', () => {
  const r = analyze('Zn + 2HCl -> ZnCl2 + H2');
  assert.equal(r.verdict, 'feasible');
  // aq 态 ΔH ≈ -153.8；若错用固态会偏到约 -80
  assert.ok(r.thermo.dH < -140, `ΔH 应约 -154（aq 态），实际 ${r.thermo.dH}`);
  assert.ok(r.thermo.dH > -170, `ΔH 应约 -154（aq 态），实际 ${r.thermo.dH}`);
});

test('analyze: 纯固相分解不叠加 aq 表，CaCO3 常温不分解', () => {
  const r = analyze('CaCO3 -> CaO + CO2');
  assert.equal(r.verdict, 'impossible');
  assert.ok(r.thermo.dG > 100, `ΔG 应约 +130，实际 ${r.thermo.dG}`);
});

test('analyze: CaCO3 + HCl 有水相，判 feasible', () => {
  const r = analyze('CaCO3 + HCl -> CaCl2 + H2O + CO2');
  assert.equal(r.verdict, 'feasible');
  assert.ok(r.phenomena.includes('gas'), '应有气泡现象');
});

test('analyze: Cu + HCl 因电极电势不足判 impossible', () => {
  const r = analyze('Cu + 2HCl -> CuCl2 + H2');
  assert.equal(r.verdict, 'impossible');
  assert.match(r.reason, /ΔE/);
});

test('analyze: 2H2 + O2 常温默认 slow，forceFast 后 feasible', () => {
  assert.equal(analyze('2H2 + O2 -> 2H2O').verdict, 'slow');
  assert.equal(analyze('2H2 + O2 -> 2H2O', { forceFast: true }).verdict, 'feasible');
});

test('analyze: 沉淀反应识别出 precipitate 现象', () => {
  const r = analyze('AgNO3 + NaCl -> AgCl + NaNO3');
  assert.equal(r.verdict, 'feasible');
  assert.ok(r.phenomena.includes('precipitate'));
  assert.ok(r.phenomenaText.some((t) => t.includes('沉淀')));
});

test('analyze: 配平结果与方法随结果返回', () => {
  const r = analyze('KMnO4 + HCl -> KCl + MnCl2 + Cl2 + H2O');
  assert.equal(r.ok, true);
  assert.match(r.equation, /^2KMnO4 \+ 16HCl/);
  assert.equal(r.method, 'redox');
});

test('analyze: 无法配平时返回 ok:false 而不抛错', () => {
  const r = analyze('H2O -> H2O2');
  assert.equal(r.ok, false);
  assert.ok(r.error);
});

test('SPECIES_DATA_AQ 与 SPECIES_DATA 的同名条目物态不同', () => {
  for (const k of Object.keys(SPECIES_DATA_AQ)) {
    assert.equal(SPECIES_DATA_AQ[k].state, 'aq', `${k} 在 aq 表里应标 aq`);
    const solid = SPECIES_DATA[k];
    if (solid) {
      assert.notEqual(solid.state, 'aq', `${k} 在基础表里不应是 aq`);
    }
  }
});

test('analyze: opts.species 可覆盖默认表', () => {
  const tiny = {
    'H2': { dHf: 0, S: 130.7, state: 'g' },
    'O2': { dHf: 0, S: 205.2, state: 'g' },
    'H2O': { dHf: -285.8, S: 70.0, state: 'l' },
  };
  const r = analyze('2H2 + O2 -> 2H2O', { species: tiny, forceFast: true });
  assert.equal(r.verdict, 'feasible');
  assert.ok(Math.abs(r.thermo.dH - (-571.6)) < 1, `ΔH 应约 -571.6，实际 ${r.thermo.dH}`);
});
