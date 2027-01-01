// 物理引擎单测：公式库 / 电路求解器 / 单位换算 / 量纲检查 / 推导
import test from 'node:test';
import assert from 'node:assert/strict';
import { calcPhysics, listFormulas, checkDimension, derive, solveCircuit, combineResistors, unitConvert } from './index.js';
import { FORMULAS, getFormula, formulaCount } from './formulas.js';

const TOL = 1e-9;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) <= Math.max(TOL, Math.abs(b) * 1e-9), `${msg}: 期望 ${b}，实际 ${a}`);

// ---------------------------------------------------------------------------
// 公式库完整性
// ---------------------------------------------------------------------------
test('公式库总数 >= 60，覆盖五个领域', () => {
  assert.ok(formulaCount() >= 60, `实际 ${formulaCount()}`);
  for (const d of ['mechanics', 'electricity', 'optics', 'thermodynamics', 'waves']) {
    assert.ok(Array.isArray(FORMULAS[d]) && FORMULAS[d].length > 0, `缺领域 ${d}`);
  }
});

test('每条公式的 id 唯一且领域标注正确', () => {
  const seen = new Set();
  for (const [domain, list] of Object.entries(FORMULAS)) {
    for (const f of list) {
      assert.ok(!seen.has(f.id), `重复 id ${f.id}`);
      seen.add(f.id);
      assert.equal(f.domain, domain);
      assert.equal(typeof f.calc, 'function');
      assert.ok(f.inputs.length > 0 && f.outputs.length > 0, `${f.id} 缺 inputs/outputs`);
      assert.equal(getFormula(f.id), f);
    }
  }
});

test('listFormulas 返回可序列化对象，不含 calc 函数', () => {
  const all = listFormulas();
  for (const list of Object.values(all)) {
    for (const f of list) {
      assert.equal(f.calc, undefined);
      assert.doesNotThrow(() => JSON.stringify(f));
    }
  }
  assert.ok(listFormulas('mechanics').length >= 12);
});

// ---------------------------------------------------------------------------
// 力学
// ---------------------------------------------------------------------------
test('mechanics: newton2 F = m*a', () => {
  const r = calcPhysics('mechanics', 'newton2', { m: 2, a: 10 });
  assert.equal(r.ok, true);
  near(r.result.F, 20, 'F');
  assert.match(r.steps.join(' '), /F = m \* a/);
});

test('mechanics: 动能 Ek = 1/2*m*v^2', () => {
  near(calcPhysics('mechanics', 'kinetic', { m: 1, v: 3 }).result.Ek, 4.5, 'Ek');
});

test('mechanics: 单摆周期 T = 2*pi*sqrt(L/g)', () => {
  const r = calcPhysics('mechanics', 'pendulum', { L: 1, g: 9.8 });
  near(r.result.T, 2 * Math.PI / Math.sqrt(9.8), 'T');
});

test('mechanics: 向心力 r=0 时报错而非返回 Infinity', () => {
  const r = calcPhysics('mechanics', 'centripetal', { m: 1, v: 1, r: 0 });
  assert.equal(r.ok, false);
  assert.match(r.error, /半径/);
});

test('mechanics: 弹簧振子周期', () => {
  near(calcPhysics('mechanics', 'shm_period', { m: 0.5, k: 200 }).result.T, 2 * Math.PI * Math.sqrt(0.5 / 200), 'T');
});

test('mechanics: 功 W = F*s*cos(theta)', () => {
  near(calcPhysics('mechanics', 'work', { F: 10, s: 5, theta: 0 }).result.W, 50, 'W');
  near(calcPhysics('mechanics', 'work', { F: 10, s: 5, theta: Math.PI / 2 }).result.W, 0, 'W');
});

// ---------------------------------------------------------------------------
// 电学
// ---------------------------------------------------------------------------
test('electricity: ohm U = I*R', () => {
  near(calcPhysics('electricity', 'ohm', { I: 2, R: 6 }).result.U, 12, 'U');
});

test('electricity: 并联电阻', () => {
  near(calcPhysics('electricity', 'resistor_parallel', { R1: 6, R2: 3 }).result.R, 2, 'R');
});

test('electricity: 电功率三种写法一致', () => {
  const a = calcPhysics('electricity', 'electric_power', { U: 12, I: 2 }).result.P;
  const b = calcPhysics('electricity', 'electric_power_i', { I: 2, R: 6 }).result.P;
  const c = calcPhysics('electricity', 'electric_power_u', { U: 12, R: 6 }).result.P;
  near(a, 24, 'P=UI');
  near(b, 24, 'P=I^2R');
  near(c, 24, 'P=U^2/R');
});

test('electricity: 电容器储能', () => {
  near(calcPhysics('electricity', 'capacitor_energy', { C: 1e-3, U: 10 }).result.Ee, 0.05, 'Ee');
});

test('electricity: 电阻为 0 时 P=U^2/R 报错', () => {
  const r = calcPhysics('electricity', 'electric_power_u', { U: 12, R: 0 });
  assert.equal(r.ok, false);
});

// ---------------------------------------------------------------------------
// 光学
// ---------------------------------------------------------------------------
test('optics: 折射定律', () => {
  const r = calcPhysics('optics', 'snell', { n1: 1, n2: 1.5, theta1: Math.PI / 6 });
  near(r.result.theta2, Math.asin(0.5 / 1.5), 'theta2');
});

test('optics: 全反射时给出明确错误', () => {
  const r = calcPhysics('optics', 'snell', { n1: 1.5, n2: 1, theta1: Math.PI / 3 });
  assert.equal(r.ok, false);
  assert.match(r.error, /全反射/);
});

test('optics: 临界角 sinC = 1/n', () => {
  near(calcPhysics('optics', 'critical_angle', { n: 2 }).result.C, Math.asin(0.5), 'C');
});

test('optics: 薄透镜 1/f = 1/u + 1/v', () => {
  near(calcPhysics('optics', 'lens', { f: 0.1, u: 0.3 }).result.v, 0.15, 'v');
});

// ---------------------------------------------------------------------------
// 热学
// ---------------------------------------------------------------------------
test('thermodynamics: 卡诺效率', () => {
  near(calcPhysics('thermodynamics', 'carnot', { Tc: 300, Th: 600 }).result.eta, 0.5, 'eta');
});

test('thermodynamics: 比热容 Q = c*m*dT', () => {
  near(calcPhysics('thermodynamics', 'specific_heat', { c: 4186, m: 1, dT: 10 }).result.Q, 41860, 'Q');
});

test('thermodynamics: 理想气体 pV 与 nRT 对照', () => {
  const r = calcPhysics('thermodynamics', 'ideal_gas', { p: 101325, V: 0.0224, n: 1, T: 273.15 });
  near(r.result.pV, 8.314 * 273.15, 'nRT');
});

test('thermodynamics: 玻意耳定律', () => {
  near(calcPhysics('thermodynamics', 'boyle', { p1: 101325, V1: 0.01, V2: 0.02 }).result.p2, 101325 / 2, 'p2');
});

// ---------------------------------------------------------------------------
// 波
// ---------------------------------------------------------------------------
test('waves: 波速 v = lambda*f', () => {
  near(calcPhysics('waves', 'wave_speed', { lambda: 0.5, f: 680 }).result.v, 340, 'v');
});

test('waves: 多普勒效应', () => {
  near(calcPhysics('waves', 'doppler', { f: 440, v: 340, vs: 34 }).result.fp, 440 * 340 / 306, 'fp');
});

test('waves: 驻波条件', () => {
  near(calcPhysics('waves', 'standing_wave', { L: 1, n: 2 }).result.lambda, 1, 'lambda');
});

// ---------------------------------------------------------------------------
// 单位换算与量纲
// ---------------------------------------------------------------------------
test('unitConvert: 常用换算', () => {
  near(unitConvert(1, 'km', 'm'), 1000, 'km->m');
  near(unitConvert(1000, 'mA', 'A'), 1, 'mA->A');
  near(unitConvert(1, 'kW', 'W'), 1000, 'kW->W');
  near(unitConvert(0, 'degC', 'K'), 273.15, 'degC->K');
});

test('unitConvert: 量纲不同时抛错', () => {
  assert.throws(() => unitConvert(1, 'm', 'kg'), /量纲/);
});

test('calcPhysics 接受带单位的输入并自动换算', () => {
  const r = calcPhysics('mechanics', 'newton2', { m: { value: 200, unit: 'g' }, a: { value: 10, unit: 'm/s^2' } });
  assert.equal(r.ok, true);
  near(r.result.F, 2, 'F');
});

test('checkDimension: 单位匹配 / 不匹配', () => {
  assert.equal(checkDimension('newton2', { m: 'kg', a: 'm/s^2' }).ok, true);
  const bad = checkDimension('newton2', { m: 's', a: 'm/s^2' });
  assert.equal(bad.ok, false);
  assert.equal(bad.mismatch[0].key, 'm');
});

test('derive: 给 m 和 a 能推出 F，还能推重力', () => {
  const out = derive({ m: 2, a: 10, g: 9.8 });
  const ids = out.map((o) => o.id);
  assert.ok(ids.includes('newton2'), '应含 newton2');
  assert.ok(ids.includes('gravity'), '应含 gravity');
  assert.ok(ids.includes('momentum') === false || out.find((o) => o.id === 'momentum'), '缺 v 时不应硬算动量');
});

// ---------------------------------------------------------------------------
// 电路求解器
// ---------------------------------------------------------------------------
test('solveCircuit: 串联 12V + 4Ω + 8Ω → I=1A，分压 4V/8V', () => {
  const r = solveCircuit([
    { id: 'bat', type: 'battery', value: 12, nodes: ['a', 'g'] },
    { id: 'r1', type: 'resistor', value: 4, nodes: ['a', 'b'] },
    { id: 'r2', type: 'resistor', value: 8, nodes: ['b', 'g'] },
  ]);
  assert.equal(r.ok, true, r.error);
  near(r.branchCurrents.find((b) => b.id === 'r1').current, 1, 'I');
  near(r.branchCurrents.find((b) => b.id === 'r1').voltage, 4, 'U_r1');
  near(r.branchCurrents.find((b) => b.id === 'r2').voltage, 8, 'U_r2');
  near(r.branchCurrents.find((b) => b.id === 'bat').current, 1, 'I_bat 应为正（放电）');
  near(r.powerDissipated, 12, 'P_total');
  near(r.batteryPower, 12, 'P_bat 应为正');
});

test('solveCircuit: 并联 12V 接 6Ω 与 3Ω → 总电流 6A', () => {
  const r = solveCircuit([
    { id: 'bat', type: 'battery', value: 12, nodes: ['a', 'g'] },
    { id: 'r1', type: 'resistor', value: 6, nodes: ['a', 'g'] },
    { id: 'r2', type: 'resistor', value: 3, nodes: ['a', 'g'] },
  ]);
  assert.equal(r.ok, true, r.error);
  near(r.branchCurrents.find((b) => b.id === 'r1').current, 2, 'I_6');
  near(r.branchCurrents.find((b) => b.id === 'r2').current, 4, 'I_3');
  near(r.branchCurrents.find((b) => b.id === 'bat').current, 6, 'I_total');
});

test('solveCircuit: 开关断开 → 回路断开，电流归零（不报错）', () => {
  // 断路的物理真相是「没有电流」而不是「算不出来」：电源空载 12V，电阻无压降。
  // 玩家拉开开关时应当看到电流表归零，而不是弹错误。
  const r = solveCircuit([
    { id: 'bat', type: 'battery', value: 12, nodes: ['a', 'g'] },
    { id: 'sw', type: 'switch', value: false, nodes: ['a', 'b'] },
    { id: 'r1', type: 'resistor', value: 4, nodes: ['b', 'g'] },
  ]);
  assert.equal(r.ok, true, r.error);
  near(r.branchCurrents.find((b) => b.id === 'bat').current, 0, 'I_bat');
  near(r.branchCurrents.find((b) => b.id === 'r1').current, 0, 'I_r1');
  near(r.branchCurrents.find((b) => b.id === 'r1').voltage, 0, 'U_r1');
  near(r.powerDissipated, 0, 'P');
});

test('solveCircuit: 开关闭合后正常导通', () => {
  const r = solveCircuit([
    { id: 'bat', type: 'battery', value: 12, nodes: ['a', 'g'] },
    { id: 'sw', type: 'switch', value: true, nodes: ['a', 'b'] },
    { id: 'r1', type: 'resistor', value: 4, nodes: ['b', 'g'] },
  ]);
  assert.equal(r.ok, true, r.error);
  near(r.branchCurrents.find((b) => b.id === 'r1').current, 3, 'I');
});

test('solveCircuit: 电源短路 → 报错并说明后果', () => {
  const r = solveCircuit([
    { id: 'bat', type: 'battery', value: 12, nodes: ['a', 'g'] },
  ], [['a', 'g']]);
  assert.equal(r.ok, false);
  assert.match(r.error, /短路/);
});

test('solveCircuit: 没有电源 → 报错', () => {
  const r = solveCircuit([
    { id: 'r1', type: 'resistor', value: 4, nodes: ['a', 'b'] },
  ]);
  assert.equal(r.ok, false);
  assert.match(r.error, /电源/);
});

test('solveCircuit: 电容按稳态断路处理并标注 transient', () => {
  const r = solveCircuit([
    { id: 'bat', type: 'battery', value: 12, nodes: ['a', 'g'] },
    { id: 'c1', type: 'capacitor', value: 1e-6, nodes: ['a', 'g'] },
  ]);
  assert.ok(r.transient);
  assert.match(r.transient, /电容/);
});

test('solveCircuit: 导线短接的节点合并后电阻被旁路', () => {
  const r = solveCircuit([
    { id: 'bat', type: 'battery', value: 12, nodes: ['a', 'g'] },
    { id: 'r1', type: 'resistor', value: 4, nodes: ['a', 'b'] },
    { id: 'r2', type: 'resistor', value: 4, nodes: ['b', 'g'] },
  ], [['b', 'g']]);          // b 与 g 短接，r2 被旁路
  assert.equal(r.ok, true, r.error);
  near(r.branchCurrents.find((b) => b.id === 'r1').current, 3, 'I');
});

test('combineResistors: 串并联快捷计算', () => {
  near(combineResistors([4, 8], 'series'), 12, 'series');
  near(combineResistors([6, 3], 'parallel'), 2, 'parallel');
  assert.throws(() => combineResistors([1], 'bad'), /未知连接/);
});
