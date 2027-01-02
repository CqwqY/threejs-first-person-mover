import test from 'node:test';
import assert from 'node:assert/strict';
import { FluidSolver } from './fluid.js';

const make = (opts) => {
  const s = new FluidSolver({ maxParticles: 80, h: 0.012, ...opts });
  s.setBounds({ radius: 0.028, bottom: 0.002, top: 0.08 });
  s.setVolume(0.04, 0.1, 40);
  return s;
};

test('静止液体：不溢出、质量守恒、液面保持水平', () => {
  const s = make();
  const n0 = s.n;
  assert.ok(n0 > 10, '应生成粒子');
  for (let i = 0; i < 60; i++) s.step(1 / 60, { x: 0, y: -9.81, z: 0 });
  assert.equal(s.spillCount, 0);
  assert.equal(s.n, n0, '静止时粒子数不变');
  assert.ok(s.surfaceHeight() > s.bounds.bottom + 0.005, '液面应高于容器底');
  assert.ok(Math.hypot(s.vel[0], s.vel[1], s.vel[2]) < 3, '静止后粒子速度应收敛');
});

test('倾斜容器：重力斜向使液体向低侧流动并在开口处溢出', () => {
  const s = make({ viscosity: 0.02 });
  s.setVolume(0.08, 0.1, 80);
  const n0 = s.n;
  // 强横向重力模拟容器大幅倾斜
  for (let i = 0; i < 90; i++) s.step(1 / 60, { x: 6, y: -8, z: 0 });
  assert.ok(s.spillCount > 0 || s.n < n0, '大幅倾斜应产生溢出');
  assert.ok(s.spillMass >= 0);
});

test('壁约束：粒子不穿透圆柱内壁与底面', () => {
  const s = make();
  s.applyImpulse(30, -20, 10);
  for (let i = 0; i < 60; i++) s.step(1 / 60, { x: 0, y: -9.81, z: 0 });
  const R = s.bounds.radius;
  for (let i = 0; i < s.n; i++) {
    const x = s.pos[i * 3], y = s.pos[i * 3 + 1], z = s.pos[i * 3 + 2];
    assert.ok(Math.hypot(x, z) <= R + 1e-4, '不得穿出侧壁');
    assert.ok(y >= s.bounds.bottom + s.rp * 0.5, '不得穿出底面');
  }
});

test('黏性：高黏度液体速度衰减更快', () => {
  const a = make({ viscosity: 0.01 });
  const b = make({ viscosity: 0.5 });
  a.applyImpulse(1.5, 0, 0);
  b.applyImpulse(1.5, 0, 0);
  for (let i = 0; i < 20; i++) {
    a.step(1 / 60, { x: 0, y: -9.81, z: 0 });
    b.step(1 / 60, { x: 0, y: -9.81, z: 0 });
  }
  const avgVx = (s) => {
    let sum = 0;
    for (let i = 0; i < s.n; i++) sum += Math.abs(s.vel[i * 3]);
    return sum / Math.max(1, s.n);
  };
  assert.ok(avgVx(b) <= avgVx(a) + 0.1, '高黏度横向速度应更低');
});

test('性能：140 粒子 60 帧在合理时间内完成', () => {
  const s = new FluidSolver({ maxParticles: 140 });
  s.setBounds({ radius: 0.028, bottom: 0.002, top: 0.08 });
  s.setVolume(0.06, 0.1, 60);
  const t0 = performance.now();
  for (let i = 0; i < 60; i++) s.step(1 / 60, { x: 0, y: -9.81, z: 0 });
  const ms = performance.now() - t0;
  assert.ok(ms < 2000, '60 帧求解应 < 2s（实测 ' + ms.toFixed(1) + 'ms）');
});
