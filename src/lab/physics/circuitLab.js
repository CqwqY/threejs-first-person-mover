// 实验沙盒 · 电路实物实验（元件规格 + 场上元件/导线 → 电路求解器输入）
// ---------------------------------------------------------------------------
// 纯函数：输入是「摆在桌上的电路元件数组」和「导线数组」，输出每个元件的读数。
// 3D 场景（LabScene）只负责摆放、画导线、灯泡发光；面板（CircuitExpPanel）只负责显示。
// 这样串联 / 并联 / 短路 / 断路全部可以用 node:test 直接测。
//
// 约定：
//   - 每个元件两个接线柱，端子号 0 / 1；电池的 0 = 正极（电路求解器要求 nodes[0] 是正极）。
//   - 导线 = 两端子之间的理想导线（电路求解器内部用并查集合并节点）。
//   - 闭合的开关也当理想导线（电路求解器里就是这样处理的），断开的开关整条支路消失。
//   - 和电源不在同一个连通块的元件（完全悬空摆着的）在送入求解器前被剔除：
//     否则 MNA 矩阵里会出现「浮空节点」导致方程组奇异（表现为莫名其妙报「有多解」）。
import { solveCircuit } from './circuit.js';

export const BULB_RATED_V = 2.5;
export const BULB_RATED_I = 0.3;
export const BULB_RATED_P = BULB_RATED_V * BULB_RATED_I;          // 0.75 W
export const BULB_R = (BULB_RATED_V * BULB_RATED_V) / BULB_RATED_P; // 8.333 Ω（2.5V 0.3A）

// terminals: 局部坐标 [x, y, z]（原点在模型底部中心，y 向上，单位米；与 Blender 模型尺寸一一对应）
export const CIRCUIT_META = {
  battery_box: {
    type: 'battery', value: 3, label: '电池盒', spec: '3 V（2 节干电池串联）',
    tNames: ['正极 +', '负极 -'], terminals: [[-0.052, 0.030, 0], [0.052, 0.030, 0]],
  },
  bulb_holder: {
    type: 'bulb', value: BULB_R, label: '小灯泡', spec: '额定 2.5 V 0.3 A（R ≈ 8.3 Ω）',
    tNames: ['左接线柱', '右接线柱'], terminals: [[-0.030, 0.028, 0], [0.030, 0.028, 0]],
    bulbCenter: [0, 0.062, 0],
  },
  switch_single: {
    type: 'switch', label: '单刀开关', spec: '闭合 = 导线，断开 = 断路',
    tNames: ['左接线柱', '右接线柱'], terminals: [[-0.028, 0.032, 0], [0.028, 0.032, 0]],
    hinge: [-0.028, 0.032, 0], bladeLen: 0.056,
  },
  resistor_10: {
    type: 'resistor', value: 10, label: '定值电阻', spec: '10 Ω',
    tNames: ['左接线柱', '右接线柱'], terminals: [[-0.030, 0.028, 0], [0.030, 0.028, 0]],
  },
  // 电解器材（模型 lab-electro.glb，blender/build_lab_electro.py 生成）。
  // solverType = 电阻负载：电阻由槽内液体决定（LabScene 每步写 item.cellR：无液体 ≈ 断路、纯水很大、电解质溶液小）。
  // type 'cell' / 'electrode' 是显示与电解判定用的类别；LabScene._scanElectrolysis 按 item.cellCharge 累计电量。
  electrolysis_cell: {
    type: 'cell', solverType: 'resistor', value: 500, label: '电解槽', spec: '碳棒电极 ×2 · 电阻随槽内液体变化',
    tNames: ['左电极（接电源负极 = 阴极）', '右电极（接电源正极 = 阳极）'],
    terminals: [[-0.030, 0.096, -0.022], [0.030, 0.096, -0.022]],
  },
  electrode_carbon: {
    type: 'electrode', solverType: 'resistor', value: 250, label: '碳棒电极', spec: '插进盛有电解质溶液的容器；两根分别接电源正负极即构成电解池',
    tNames: ['接线柱'], terminals: [[0, 0.112, -0.010]],
  },
};

export function isCircuitItem(name) {
  return Object.prototype.hasOwnProperty.call(CIRCUIT_META, name);
}

/** 端子节点名：item id + 端子号 */
export function nodeId(itemId, t) {
  return 'i' + itemId + ':' + t;
}

/**
 * 解当前桌上的电路。
 * @param {Array<{id:number,name:string,closed?:boolean}>} items 场上所有仪器（非电路元件自动忽略）
 * @param {Array<{id:number,a:{id:number,t:number},b:{id:number,t:number}}>} wires
 * @returns {{ status:'empty'|'nobattery'|'open'|'closed'|'short'|'error', statusText:string,
 *   error:string|null, perItem:Object<number,{id,name,type,current,voltage,power,voltageAbs,closed,brightness,overload,charging}>,
 *   totalPower:number, batteryPower:number }}
 */
export function solveLabCircuit(items, wires) {
  const list = Array.isArray(items) ? items.filter((it) => it && isCircuitItem(it.name)) : [];
  const perItem = {};
  for (const it of list) {
    const m = CIRCUIT_META[it.name];
    perItem[it.id] = {
      id: it.id, name: it.name, type: m.type,
      current: 0, voltage: 0, power: 0, closed: !!it.closed,
      brightness: 0, overload: false, charging: false,
    };
  }
  const base = {
    status: 'empty', statusText: '还没有摆放电路元件', error: null,
    perItem, totalPower: 0, batteryPower: 0,
  };
  if (!list.length) return base;
  if (!list.some((it) => CIRCUIT_META[it.name].type === 'battery')) {
    return { ...base, status: 'nobattery', statusText: '还没有电源：电路里没有电流' };
  }

  // ---- 1. 连通性：导线 + 闭合开关合并节点（并查集）----
  const parent = new Map();
  const find = (x) => {
    if (!parent.has(x)) parent.set(x, x);
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r);
    while (parent.get(x) !== r) { const nx = parent.get(x); parent.set(x, r); x = nx; }
    return r;
  };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };

  // 电解槽：按电阻负载求解，电阻取当前液体写入的 cellR（缺省用规格值）。
  // 碳棒电极：单接线柱，另一端是「溶液节点」sol:<容器 id> —— 两根电极插在同一杯液体里才导通（item.cellHost = 容器 id，由 LabScene 写入）。
  const solutionNode = (it) => 'sol:' + (Number(it.cellHost) > 0 ? Number(it.cellHost) : it.id + ':dry');
  for (const it of list) { find(nodeId(it.id, 0)); find(nodeId(it.id, 1)); }
  const byId = new Map(list.map((it) => [it.id, it]));
  const pairs = [];
  for (const w of Array.isArray(wires) ? wires : []) {
    if (!w || !w.a || !w.b) continue;
    const A = byId.get(w.a.id), B = byId.get(w.b.id);
    if (!A || !B) continue; // 元件已不在桌上（拾取/删除）→ 导线作废
    if (A.id === B.id && w.a.t === w.b.t) continue; // 同一端子的空导线
    const p = nodeId(w.a.id, w.a.t), q = nodeId(w.b.id, w.b.t);
    pairs.push([p, q]);
    union(p, q);
  }
  // 连通性还要算上「元件自身」这条边：电阻/灯泡/电源把它们两端接成同一块网络，
  // 闭合开关已经合并过。只按导线算会把「经由灯泡串起来的电阻」误判成悬空剔掉。
  for (const it of list) {
    const type = CIRCUIT_META[it.name].type;
    if (type === 'switch' && !it.closed) continue; // 断开的开关不导通
    // 电极接线柱经自身电阻连到溶液节点：连通性上并到一起（电阻由求解器元件体现），两根电极再经同一溶液节点相通
    if (type === 'electrode') { union(nodeId(it.id, 0), solutionNode(it)); continue; }
    union(nodeId(it.id, 0), nodeId(it.id, 1));
  }
  // 只有和电源在同一连通块里的元件才送进求解器（悬空的会被剔掉，避免 MKL 奇异）
  const live = new Set();
  for (const it of list) {
    if (CIRCUIT_META[it.name].type === 'battery') live.add(find(nodeId(it.id, 0)));
  }
  const kept = list.filter((it) => {
    const type = CIRCUIT_META[it.name].type;
    if (type === 'electrode') return live.has(find(nodeId(it.id, 0))) && live.has(find(solutionNode(it)));
    return live.has(find(nodeId(it.id, 0))) || live.has(find(nodeId(it.id, 1)));
  });

  // ---- 2. 拼求解器输入 ----
  const comps = kept.map((it) => {
    const m = CIRCUIT_META[it.name];
    if (m.type === 'electrode') {
      const v = (Number(it.cellR) > 0 && Number(it.cellR) < 1e8) ? Number(it.cellR) : m.value;
      return { id: 'i' + it.id, type: 'resistor', value: v, nodes: [nodeId(it.id, 0), solutionNode(it)] };
    }
    const nodes = [nodeId(it.id, 0), nodeId(it.id, 1)];
    if (m.type === 'switch') return { id: 'i' + it.id, type: 'switch', value: !!it.closed, nodes };
    // 电解槽 / 电极：按电阻负载求解，电阻取当前液体写入的 cellR（缺省用规格值）
    const v = (m.solverType === 'resistor' && Number(it.cellR) > 0) ? Number(it.cellR) : m.value;
    return { id: 'i' + it.id, type: m.solverType || m.type, value: v, nodes };
  });
  let res;
  try {
    res = solveCircuit(comps, pairs);
  } catch (e) {
    return { ...base, perItem, status: 'error', statusText: '电路求解出错', error: String((e && e.message) || e) };
  }
  if (!res || !res.ok) {
    const err = (res && res.error) || '电路求解失败';
    const short = /短路/.test(err);
    return { ...base, perItem, status: short ? 'short' : 'error', statusText: short ? '短路！电源两端被直接连通' : '当前电路无法求解', error: err };
  }

  // ---- 3. 读数回填 ----
  for (const b of res.branchCurrents) {
    const id = Number(String(b.id).replace(/^i/, ''));
    const r = perItem[id];
    if (!r) continue;
    r.current = b.current;
    r.voltage = b.voltage;
    r.power = b.power;
    if (r.type === 'bulb') {
      r.brightness = Math.max(0, Math.min(1.5, b.power / BULB_RATED_P));
      r.overload = b.power > BULB_RATED_P * 1.35 + 1e-9; // 3V 直接接 2.5V 灯泡 = 1.44 倍额定，算过载
    }
    if (r.type === 'battery') r.charging = b.current < -1e-9;
  }
  let maxI = 0;
  for (const it of kept) {
    const r = perItem[it.id];
    if (!r || r.type === 'switch') continue;
    maxI = Math.max(maxI, Math.abs(r.current));
  }
  const flowing = maxI > 1e-6;
  return {
    status: flowing ? 'closed' : 'open',
    statusText: flowing ? '电路闭合，有电流' : '电路未闭合（没有电流）',
    error: null,
    perItem,
    totalPower: res.powerDissipated || 0,
    batteryPower: res.batteryPower || 0,
  };
}

export default { CIRCUIT_META, isCircuitItem, nodeId, solveLabCircuit, BULB_RATED_V, BULB_RATED_I, BULB_RATED_P, BULB_R };
