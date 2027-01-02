// 溶解过程单元测试（纯函数，不依赖浏览器）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepDissolution, SOLUBILITY_G_PER_100G, INSOLUBLE_SOLIDS } from './phase.js';

const mw = (f) => ({ NaCl: 58.5, KMnO4: 158, NH4NO3: 80, NaOH: 40, 'C12H22O11': 342 }[f] || 100);
const run = (contents, seconds, opts = {}) => {
  let acc = { dissolvedG: 0, heatJ: 0 };
  for (let t = 0; t < seconds; t += 0.4) {
    const r = stepDissolution(contents, 0.4, { T: 298.15, mwOf: mw, ...opts });
    acc.dissolvedG += r.dissolvedG; acc.heatJ += r.heatJ;
  }
  return acc;
};
const water = (g) => [{ formula: 'H2O', kind: 'liquid', mass: g, mw: 18 }];
const solid = (formula, mass) => ({ formula, kind: 'solid', mass });

test('溶解：NaCl 在水里逐渐溶解，最终全部进入溶液', () => {
  const c = [...water(100), solid('NaCl', 10)];
  const r = run(c, 10);
  assert.ok(r.dissolvedG > 9.99, '应全部溶解，实际 ' + r.dissolvedG);
  assert.equal(c.filter((x) => x.kind === 'solid').length, 0, '不应残留固体');
  const dis = c.find((x) => x.dissolved === true);
  assert.ok(dis && Math.abs(dis.mass - 10) < 1e-6, '溶液里应有 10 g NaCl');
});

test('溶解：受溶解度限制，KMnO4 超过 6.4 g/100 g 水的部分留在瓶底并报告饱和', () => {
  const c = [...water(100), solid('KMnO4', 20)];
  let sat = [];
  for (let t = 0; t < 30; t += 0.4) { const r = stepDissolution(c, 0.4, { T: 298.15, mwOf: mw }); if (r.sat.length) sat = r.sat; }
  const dis = c.find((x) => x.dissolved === true);
  const left = c.find((x) => x.kind === 'solid');
  assert.ok(Math.abs(dis.mass - SOLUBILITY_G_PER_100G.KMnO4) < 0.5, '溶解量应 ≈ 6.4 g，实际 ' + dis.mass);
  assert.ok(left && left.mass > 12, '剩余固体应留在瓶底');
  assert.deepEqual(sat, ['KMnO4']);
});

test('溶解：不溶固体（二氧化硅 / 铁 / 碳酸钙）不溶解', () => {
  for (const f of ['SiO2', 'Fe', 'CaCO3', 'CuO']) {
    assert.ok(INSOLUBLE_SOLIDS.has(f));
    const c = [...water(50), solid(f, 3)];
    const r = run(c, 10);
    assert.equal(r.dissolvedG, 0, f + ' 不应溶解');
    assert.equal(c.find((x) => x.kind === 'solid').mass, 3);
  }
});

test('溶解热：NaOH 放热、硝酸铵吸热，量按 kJ/mol 换算', () => {
  const base = { T: 298.15, mwOf: mw };
  const c1 = [...water(50), solid('NaOH', 4)]; // 0.1 mol，ΔH = -44.5 kJ/mol → 放热 4.45 kJ
  let heat1 = 0; for (let t = 0; t < 10; t += 0.4) heat1 += stepDissolution(c1, 0.4, base).heatJ;
  assert.ok(Math.abs(heat1 - 4450) < 1, 'NaOH 应放热约 4450 J，实际 ' + heat1);
  const c2 = [...water(50), solid('NH4NO3', 8)]; // 0.1 mol，ΔH = +25.7 kJ/mol → 吸热 2.57 kJ
  let heat2 = 0; for (let t = 0; t < 10; t += 0.4) heat2 += stepDissolution(c2, 0.4, base).heatJ;
  assert.ok(Math.abs(heat2 + 2570) < 1, 'NH4NO3 应吸热约 2570 J，实际 ' + heat2);
});

test('溶解：没有水就不溶解；温度越高溶解越快', () => {
  const dry = [solid('NaCl', 5)];
  assert.equal(run(dry, 5).dissolvedG, 0);
  const cold = [...water(50), solid('NaCl', 5)], hot = [...water(50), solid('NaCl', 5)];
  const rc = stepDissolution(cold, 0.4, { T: 298.15, mwOf: mw });
  const rh = stepDissolution(hot, 0.4, { T: 373.15, mwOf: mw });
  assert.ok(rh.dissolvedG > rc.dissolvedG * 1.5, '热水应溶解更快');
});

test('溶解：溶液里已有的同种溶质计入饱和度', () => {
  const c = [...water(10), solid('KMnO4', 5)];
  for (let t = 0; t < 20; t += 0.4) stepDissolution(c, 0.4, { T: 298.15, mwOf: mw });
  const dis = c.find((x) => x.dissolved === true);
  assert.ok(dis.mass < 0.65 + 0.05, '10 g 水最多溶 0.64 g，实际 ' + dis.mass);
});
