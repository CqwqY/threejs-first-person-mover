import test from 'node:test';
import assert from 'node:assert/strict';
import { GasNetwork, airMolesForVolumeL } from './gas.js';
import { formulaMw } from '../chem/stoich.js';

const MOL_H2 = 0.04;   // 约 1 L H2
const MOL_CO2 = 0.04;  // 约 1 L CO2

function massOf(proj, formula) {
  return proj.mass[formula] || 0;
}

test('1 atm 空气初值与理想气体状态方程', () => {
  const net = new GasNetwork();
  const c = net.addCompartment({ id: 'jar', volumeL: 0.5, heightM: 0.1, zBottom: 0.9, sealed: true });
  assert.ok(Math.abs(c.pressure() - 1) < 1e-6);
  assert.ok(Math.abs(c.density() - 1.184) < 0.02);
  assert.ok(Math.abs(airMolesForVolumeL(24.465) - 1) < 1e-4);
  c.setTemperature(373.15);
  assert.ok(Math.abs(c.pressure() - 373.15 / 298.15) < 1e-6);
});

test('重力分层：CO2 沉底、H2 上浮，无需任何脚本指定层位', () => {
  const net = new GasNetwork();
  const c = net.addCompartment({ id: 'jar', volumeL: 0.4, heightM: 0.12, zBottom: 0.9, sealed: true, layers: 6 });
  // 重气从顶部注入、轻气从底部注入：密度不稳定，重力 current 应立即分层
  net.inject('jar', 'CO2', 0.008, 0.9 + 0.115);
  net.inject('jar', 'H2', 0.008, 0.9 + 0.005);
  for (let i = 0; i < 120; i++) net.step(0.02);
  const bottom = c.cells[0], top = c.cells[c.cells.length - 1];
  assert.ok((bottom.n.CO2 || 0) > (top.n.CO2 || 0) * 3, 'CO2 应主要沉在下部');
  assert.ok((top.n.H2 || 0) > (bottom.n.H2 || 0) * 3, 'H2 应主要浮在上部');
});

test('正放密闭试管 + 导管：轻气体上浮到顶部塞孔并进入导管（不是滞留）', () => {
  const net = new GasNetwork();
  // 发生试管：正放、塞紧，口在上 z=1.0
  net.addCompartment({ id: 'tube', kind: 'vessel', volumeL: 0.05, heightM: 0.10, zBottom: 0.90, sealed: true, mouthDir: 'up', layers: 6 });
  // 导管：从 z=1.0 向上到 z=1.20
  net.addCompartment({ id: 'pipe', kind: 'tube', volumeL: 0.006, heightM: 0.20, zBottom: 1.00, sealed: true, mouthDir: 'up', layers: 6 });
  // 接收端（气囊/集气瓶）：密封
  net.addCompartment({ id: 'recv', kind: 'bag', volumeL: 2.0, heightM: 0.05, zBottom: 1.20, sealed: true, layers: 1 });
  net.addEdge({ a: 'tube', b: 'pipe', aCell: 5, bCell: 0, conductance: 1.2 });
  net.addEdge({ a: 'pipe', b: 'recv', aCell: 5, bCell: 0, conductance: 1.2 });
  // 从试管底部（反应区）产生 H2
  net.inject('tube', 'H2', 0.012, 0.905);
  let pipePeak = 0;
  for (let i = 0; i < 200; i++) {
    net.step(0.02);
    pipePeak = Math.max(pipePeak, massOf(net.project('pipe'), 'H2'));
  }
  const pipe = net.project('pipe'), recv = net.project('recv');
  assert.ok(pipePeak > 1e-6, 'H2 应进入导管（途中峰值）');
  assert.ok(massOf(recv, 'H2') > 0.02, 'H2 应沿导管到达接收端（约 0.012 mol ≈ 0.024 g）');
  assert.ok(massOf(pipe, 'H2') < 1e-3, '气体不滞留导管，而是流到下游');
});

test('倒置集气瓶：比空气轻的 H2 经导管进入后留在倒置容器上部，空气被向下排出', () => {
  const net = new GasNetwork();
  net.addCompartment({ id: 'pipe', kind: 'tube', volumeL: 0.005, heightM: 0.12, zBottom: 0.78, sealed: true, mouthDir: 'up', layers: 4 });
  // 倒置容器：瓶口朝下 z=0.90，瓶底（封闭端）在 z=1.00
  net.addCompartment({ id: 'jar', kind: 'vessel', volumeL: 0.25, heightM: 0.10, zBottom: 0.90, sealed: true, mouthDir: 'down', layers: 6 });
  net.addEdge({ a: 'pipe', b: 'jar', aCell: 3, bCell: 0, conductance: 1.4 });
  net.inject('pipe', 'H2', 0.008, 0.80);
  for (let i = 0; i < 240; i++) net.step(0.02);
  const proj = net.project('jar');
  const top = proj.cells[proj.cells.length - 1];
  const bottom = proj.cells[0];
  assert.ok(massOf(proj, 'H2') > 0.01, 'H2 应进入倒置容器');
  assert.ok((top.n.H2 || 0) > (bottom.n.H2 || 0) * 2, 'H2 应浮到倒置容器封闭端（世界高处）');
  assert.ok((bottom.n.N2 || 0) > (top.n.N2 || 0), '空气应被挤到下方瓶口');
});

test('倒置集气瓶：比空气重的 CO2 从下方瓶口沉出，留不住', () => {
  const net = new GasNetwork();
  // 倒置瓶口朝下、开放（未塞胶塞）
  net.addCompartment({ id: 'jar', kind: 'vessel', volumeL: 0.25, heightM: 0.10, zBottom: 0.90, sealed: false, mouthDir: 'down', layers: 6 });
  net.inject('jar', 'CO2', MOL_CO2, 0.92);
  for (let i = 0; i < 300; i++) net.step(0.02);
  const proj = net.project('jar');
  assert.ok(massOf(proj, 'CO2') < 0.02, '倒置敞口瓶留不住重气体 CO2');
});

test('正放敞口集气瓶：CO2 沉底留存，H2 从上口逸出', () => {
  const net = new GasNetwork();
  net.addCompartment({ id: 'jar', kind: 'vessel', volumeL: 0.25, heightM: 0.10, zBottom: 0.90, sealed: false, mouthDir: 'up', layers: 6 });
  net.inject('jar', 'CO2', 0.006, 0.91);
  net.inject('jar', 'H2', 0.006, 0.91);
  for (let i = 0; i < 300; i++) net.step(0.02);
  const proj = net.project('jar');
  assert.ok(massOf(proj, 'CO2') > 0.03, '正放瓶应留住 CO2（0.006 mol≈0.26 g，底部富集）');
  assert.ok(massOf(proj, 'H2') < 0.01, '正放瓶 H2 应从上口逸出');
  assert.ok((proj.cells[0].n.CO2 || 0) > (proj.cells[5].n.CO2 || 0), 'CO2 应沉在底部');
});

test('阀门关闭阻断气流，打开后恢复', () => {
  const net = new GasNetwork();
  net.addCompartment({ id: 'a', volumeL: 0.1, heightM: 0.06, zBottom: 0.9, sealed: true, layers: 3 });
  net.addCompartment({ id: 'b', volumeL: 0.1, heightM: 0.06, zBottom: 0.9, sealed: true, layers: 3 });
  const edge = net.addEdge({ a: 'a', b: 'b', conductance: 2.0, valveOpen: false });
  net.inject('a', 'H2', 0.01, 0.91);
  for (let i = 0; i < 60; i++) net.step(0.02);
  assert.equal(massOf(net.project('b'), 'H2'), 0, '关阀时下游无 H2');
  edge.valveOpen = true;
  edge.valveFlow = 0.5;
  for (let i = 0; i < 120; i++) net.step(0.02);
  assert.ok(massOf(net.project('b'), 'H2') > 1e-4, '开阀后气体通过');
});

test('胶塞密封：正放容器塞紧后轻气体不再直接逸散，而按气路走', () => {
  const net = new GasNetwork();
  net.addCompartment({ id: 'sealed', volumeL: 0.1, heightM: 0.08, zBottom: 0.9, sealed: true, mouthDir: 'up', layers: 4 });
  net.addCompartment({ id: 'open', volumeL: 0.1, heightM: 0.08, zBottom: 0.9, sealed: false, mouthDir: 'up', layers: 4 });
  net.inject('sealed', 'H2', 0.004);
  net.inject('open', 'H2', 0.004);
  for (let i = 0; i < 200; i++) net.step(0.02);
  assert.ok(massOf(net.project('sealed'), 'H2') > 0.007, '塞紧的 H2 应保留');
  assert.ok(massOf(net.project('open'), 'H2') < 0.01, '敞口正放的 H2 应逸出');
  assert.ok(Math.abs(formulaMw('H2') - 2.016) < 0.01);
});
