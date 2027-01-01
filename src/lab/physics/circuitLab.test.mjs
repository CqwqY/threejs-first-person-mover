// 电路实物实验回归：串联 / 开关 / 短路 / 断路 / 并联过载 / 悬空元件不拖垮求解。
import test from 'node:test';
import assert from 'node:assert/strict';
import { solveLabCircuit, CIRCUIT_META, BULB_R, BULB_RATED_P } from './circuitLab.js';

const battery = (id) => ({ id, name: 'battery_box' });
const bulb = (id) => ({ id, name: 'bulb_holder' });
const sw = (id, closed = false) => ({ id, name: 'switch_single', closed });
const res10 = (id) => ({ id, name: 'resistor_10' });
const W = (aid, at, bid, bt) => ({ a: { id: aid, t: at }, b: { id: bid, t: bt } });

test('没有元件 / 没有电源 → 明确状态，不抛错', () => {
  const e = solveLabCircuit([], []);
  assert.equal(e.status, 'empty');
  const nb = solveLabCircuit([bulb(2), res10(3)], [W(2, 1, 3, 0)]);
  assert.equal(nb.status, 'nobattery');
  assert.equal(nb.perItem[2].current, 0);
});

test('串联回路：电池 + 闭合开关 + 灯泡 + 10Ω 电阻', () => {
  const items = [battery(1), sw(2, true), bulb(3), res10(4)];
  const wires = [W(1, 0, 2, 0), W(2, 1, 3, 0), W(3, 1, 4, 0), W(4, 1, 1, 1)];
  const st = solveLabCircuit(items, wires);
  assert.equal(st.status, 'closed');
  const I = 3 / (BULB_R + 10);
  assert.ok(Math.abs(st.perItem[3].current - I) < 1e-9, '灯泡电流 I=' + st.perItem[3].current + ' 期望 ' + I);
  assert.ok(Math.abs(st.perItem[4].current - I) < 1e-9);
  assert.ok(Math.abs(st.perItem[1].current - I) < 1e-9, '电池输出电流应等于回路电流');
  // 灯泡分压 U = I·R
  assert.ok(Math.abs(st.perItem[3].voltage - I * BULB_R) < 1e-9);
  // 功率守恒：灯泡 + 电阻 = 电池输出
  assert.ok(Math.abs(st.totalPower - st.batteryPower) < 1e-9);
  // 亮度：P / 0.75W
  assert.ok(Math.abs(st.perItem[3].brightness - (I * I * BULB_R) / BULB_RATED_P) < 1e-9);
  assert.equal(st.perItem[3].overload, false);
  assert.equal(st.perItem[2].closed, true);
});

test('开关断开 → 没有电流，灯泡熄灭', () => {
  const items = [battery(1), sw(2, false), bulb(3), res10(4)];
  const wires = [W(1, 0, 2, 0), W(2, 1, 3, 0), W(3, 1, 4, 0), W(4, 1, 1, 1)];
  const st = solveLabCircuit(items, wires);
  assert.equal(st.status, 'open');
  assert.equal(st.perItem[3].current, 0);
  assert.equal(st.perItem[3].brightness, 0);
  assert.equal(st.perItem[2].closed, false);
});

test('导线直接连电池两端 → 短路；同元件同端子空导线被忽略', () => {
  const st = solveLabCircuit([battery(1)], [W(1, 0, 1, 1)]);
  assert.equal(st.status, 'short');
  assert.ok(/短路/.test(st.error || ''));
  const st2 = solveLabCircuit([battery(1), bulb(2)], [W(1, 0, 1, 0), W(1, 0, 1, 1)]);
  assert.equal(st2.status, 'short');
});

test('悬空元件（完全没接线）不拖垮求解；接了一端的元件也正常', () => {
  const items = [battery(1), bulb(2), bulb(3), res10(4)];
  // 2 号灯泡直接并在电池两端；3/4 号完全悬空
  const st = solveLabCircuit(items, [W(1, 0, 2, 0), W(1, 1, 2, 1)]);
  assert.equal(st.status, 'closed');
  assert.ok(Math.abs(st.perItem[2].current - 3 / BULB_R) < 1e-9);
  assert.equal(st.perItem[3].current, 0);
  assert.equal(st.perItem[4].current, 0);
  // 3 号灯泡只接一端（悬空端）→ 仍然解得开，无电流
  const st2 = solveLabCircuit(items, [W(1, 0, 2, 0), W(1, 1, 2, 1), W(2, 0, 3, 0)]);
  assert.equal(st2.status, 'closed');
  assert.equal(st2.perItem[3].current, 0);
  assert.ok(Math.abs(st2.perItem[2].current - 3 / BULB_R) < 1e-9);
});

test('灯泡直接接 3V 电源会过载（P 超过额定 1.35 倍，亮度 = P/额定 ≈ 1.44）', () => {
  const st = solveLabCircuit([battery(1), bulb(2)], [W(1, 0, 2, 0), W(1, 1, 2, 1)]);
  assert.ok(st.perItem[2].power > BULB_RATED_P * 1.35);
  assert.equal(st.perItem[2].overload, true);
  assert.ok(Math.abs(st.perItem[2].brightness - 1.44) < 0.01, 'brightness=' + st.perItem[2].brightness);
});

test('并联两支路：电压相同、电流按电阻反比（10Ω 支路分流）', () => {
  const items = [battery(1), bulb(2), res10(3)];
  // 灯泡与 10Ω 电阻都并在电池两端
  const wires = [W(1, 0, 2, 0), W(2, 0, 3, 0), W(2, 1, 1, 1), W(3, 1, 1, 1)];
  const st = solveLabCircuit(items, wires);
  assert.equal(st.status, 'closed');
  assert.ok(Math.abs(st.perItem[2].voltage - 3) < 1e-9);
  assert.ok(Math.abs(st.perItem[3].voltage - 3) < 1e-9);
  assert.ok(Math.abs(st.perItem[3].current - 0.3) < 1e-9);
  assert.ok(Math.abs(st.perItem[1].current - (3 / BULB_R + 0.3)) < 1e-9, '电池输出总电流 = 两支路之和');
});

test('元件被删除后，残留导线自动作废', () => {
  const st = solveLabCircuit([battery(1), bulb(2)], [W(1, 0, 2, 0), W(2, 1, 99, 0), W(1, 1, 99, 1)]);
  // 99 号已不存在 → 相当于灯泡没接回来 → 断路
  assert.ok(st.status === 'open' || st.status === 'closed');
  assert.equal(st.perItem[2].current, 0);
  assert.equal(CIRCUIT_META.battery_box.type, 'battery');
});
