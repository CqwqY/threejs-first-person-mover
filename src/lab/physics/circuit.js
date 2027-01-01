// 物理引擎 · 电路求解器（改进节点分析法 MNA）
// ---------------------------------------------------------------------------
// 玩家用导线把电源、电阻、灯泡、开关、电容连成电路，这里解出每个节点电压、每条支路电流。
//
// 原理：
//   把每条支路看成「一个二端元件接在两个节点之间」。对每个节点列 KCL：流出电流之和 = 0。
//   电阻支路电流 = (Va - Vb) / R，代入 KCL 得到线性方程；电源支路电流未知，追加一个
//   「Va - Vb = E」的方程，并把该电流作为新增未知量（这就是「改进」节点分析法）。
//   得到 A·x = b，高斯消元求解。
//
// 局限（如实标注，不在 UI 里假装能算）：
//   - 电容按稳态处理 = 断路，暂态（充放电曲线）不解，结果里用 transient 字段说明。
//   - 不含电感、互感、受控源。
//   - 开关断开 = 该支路不存在。
// ---------------------------------------------------------------------------

/** 元件类型中文名，用于错误提示 */
const TYPE_NAMES = {
  battery: '电源', resistor: '电阻', bulb: '灯泡', switch: '开关', capacitor: '电容',
};

/**
 * 解线性方程组 A·x = b（高斯消元 + 部分主元）。
 * @returns { null | number[] }  奇异矩阵返回 null
 */
export function solveLinear(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    // 选主元
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    }
    if (Math.abs(M[piv][col]) < 1e-12) return null;
    if (piv !== col) [M[col], M[piv]] = [M[piv], M[col]];
    // 消元
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / M[col][col];
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  // 回代
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
    x[r] = s / M[r][r];
  }
  return x;
}

/**
 * 求解电路。
 * @param {Array} components  [{ id, type:'battery'|'resistor'|'bulb'|'switch'|'capacitor', value, nodes:[a,b] }]
 *   - battery: value = 电动势 V（nodes[0] 是正极）
 *   - resistor/bulb: value = 电阻 Ω
 *   - switch: value = true 闭合 / false 断开
 *   - capacitor: value = 电容 F（稳态按断路）
 * @param {Array} wires  [[nodeA, nodeB], ...]  额外的理想导线（把两个节点短接）
 * @returns {{ ok: boolean, error?: string, nodeVoltages: Object<string, number>,
 *             branchCurrents: Array<{ id: string, type: string, current: number, voltage: number, power: number }>,
 *             powerDissipated: number, batteryPower: number, equationsUsed: string[], transient?: string }}
 */
export function solveCircuit(components, wires = []) {
  if (!Array.isArray(components) || components.length === 0) {
    return { ok: false, error: '电路为空', nodeVoltages: {}, branchCurrents: [], powerDissipated: 0, batteryPower: 0, equationsUsed: [] };
  }

  // ---- 1. 用并查集合并被导线短接的节点 ----
  const parent = {};
  const find = (x) => {
    if (!(x in parent)) parent[x] = x;
    let r = x;
    while (parent[r] !== r) r = parent[r];
    while (parent[x] !== r) { const nx = parent[x]; parent[x] = r; x = nx; }
    return r;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  for (const [a, b] of wires) union(String(a), String(b));

  // ---- 2a. 第一遍：参数校验 + 先把所有闭合开关合并完 ----
  // 必须先于任何 find() 调用：否则排在开关后面的元件会拿到合并前的旧节点号。
  for (const c of components) {
    if (!c || !c.id || !Array.isArray(c.nodes) || c.nodes.length < 2) {
      return { ok: false, error: `元件缺少 id 或 nodes：${JSON.stringify(c)}`, nodeVoltages: {}, branchCurrents: [], powerDissipated: 0, batteryPower: 0, equationsUsed: [] };
    }
    const type = String(c.type || '').toLowerCase();
    if (!(type in TYPE_NAMES)) {
      return { ok: false, error: `未知元件类型：${c.type}`, nodeVoltages: {}, branchCurrents: [], powerDissipated: 0, batteryPower: 0, equationsUsed: [] };
    }
    // 闭合的开关 = 理想导线：把它两端的节点合并，而不是作为一条支路参与求解。
    // 开关本身没有电阻，若当支路处理会在矩阵里留下一个无电导的空行，导致方程组奇异。
    if (type === 'switch' && c.value) union(String(c.nodes[0]), String(c.nodes[1]));
  }

  // ---- 2b. 第二遍：收集有效支路（此时节点合并已全部完成）----
  const branches = [];
  const capacitors = [];
  for (const c of components) {
    const type = String(c.type || '').toLowerCase();
    if (type === 'switch') continue;                           // 闭合的已合并，断开的不存在
    const a = find(String(c.nodes[0]));
    const b = find(String(c.nodes[1]));
    if (a === b) {
      // 两端接在同一节点：电阻/灯泡被短路，电流为 0；电源两端短接 = 短路事故
      if (type === 'battery') {
        return { ok: false, error: '短路：电源两端被导线直接相连，电流理论无穷大，电源会烧毁', nodeVoltages: {}, branchCurrents: [], powerDissipated: 0, batteryPower: 0, equationsUsed: ['KCL', 'KVL'] };
      }
      continue;
    }
    if (type === 'capacitor') { capacitors.push(c); continue; }  // 稳态断路
    branches.push({ id: String(c.id), type, a, b, value: Number(c.value) });
  }

  const batteries = branches.filter((x) => x.type === 'battery');
  if (batteries.length === 0) {
    return {
      ok: false, error: '没有电源，电路中无电流',
      nodeVoltages: {}, branchCurrents: [], powerDissipated: 0, batteryPower: 0,
      equationsUsed: ['KCL', 'KVL', 'U=IR'], transient: capacitors.length ? '含电容，稳态按断路处理' : undefined,
    };
  }

  // ---- 3. 节点编号（选一个电池负极为参考地） ----
  const nodeList = [];
  const nodeIndex = {};
  const ground = batteries[0].b;
  const addNode = (n) => {
    if (!(n in nodeIndex)) { nodeIndex[n] = nodeList.length; nodeList.push(n); }
    return nodeIndex[n];
  };
  addNode(ground);
  for (const br of branches) { addNode(br.a); addNode(br.b); }
  const N = nodeList.length;
  const isGround = (n) => nodeIndex[n] === 0;

  // ---- 4. 组装 MNA 矩阵 ----
  // 未知量：[V_1 .. V_{N-1}, I_battery_1, I_battery_2, ...]（地节点电压固定 0，不进方程）
  const nVolt = N - 1;                       // 非地节点数
  const nBat = batteries.length;
  const size = nVolt + nBat;
  if (size === 0) {
    return { ok: false, error: '电路退化：所有节点等电位', nodeVoltages: {}, branchCurrents: [], powerDissipated: 0, batteryPower: 0, equationsUsed: ['KCL'] };
  }
  const A = Array.from({ length: size }, () => new Array(size).fill(0));
  const rhs = new Array(size).fill(0);
  const voltIdx = (n) => (isGround(n) ? -1 : nodeIndex[n] - 1);  // 地节点返回 -1
  const batIdx = (i) => nVolt + i;

  // 电阻支路：对两端节点注入 ±1/R 的电导
  for (const br of branches) {
    if (br.type !== 'resistor' && br.type !== 'bulb') continue;
    if (!(br.value > 0)) {
      return { ok: false, error: `${TYPE_NAMES[br.type]} ${br.id} 的电阻必须为正（收到 ${br.value}）`, nodeVoltages: {}, branchCurrents: [], powerDissipated: 0, batteryPower: 0, equationsUsed: ['KCL', 'U=IR'] };
    }
    const g = 1 / br.value;
    const ia = voltIdx(br.a), ib = voltIdx(br.b);
    if (ia >= 0) A[ia][ia] += g;
    if (ib >= 0) A[ib][ib] += g;
    if (ia >= 0 && ib >= 0) { A[ia][ib] -= g; A[ib][ia] -= g; }
  }

  // 电源支路：KCL 里加电流未知量；追加 Va - Vb = E
  // 约定 I_bat 为「电源对外输出的电流」，方向 a(正极) → 外电路 → b(负极)。
  // 对节点 a：该电流流出，KCL（流出 = 流入）里记作 -I；对节点 b：流入，记作 +I。
  // 这样解出的 I > 0 表示电源在放电，I < 0 表示被充电（电路里有别的更高电动势）。
  batteries.forEach((br, i) => {
    const E = Number(br.value);
    if (!Number.isFinite(E)) {
      throw new Error(`电源 ${br.id} 电动势无效`);
    }
    const ia = voltIdx(br.a), ib = voltIdx(br.b);
    const k = batIdx(i);
    if (ia >= 0) A[ia][k] -= 1;
    if (ib >= 0) A[ib][k] += 1;
    // KVL：Va - Vb = E
    if (ia >= 0) A[k][ia] += 1;
    if (ib >= 0) A[k][ib] -= 1;
    rhs[k] = E;
  });

  // ---- 5. 求解 ----
  let x;
  try {
    x = solveLinear(A, rhs);
  } catch (e) {
    return { ok: false, error: e.message, nodeVoltages: {}, branchCurrents: [], powerDissipated: 0, batteryPower: 0, equationsUsed: ['KCL', 'KVL'] };
  }
  if (!x) {
    return { ok: false, error: '方程组无解或有多解：检查是否有悬空节点、或电源被理想导线短接', nodeVoltages: {}, branchCurrents: [], powerDissipated: 0, batteryPower: 0, equationsUsed: ['KCL', 'KVL'] };
  }

  // ---- 6. 还原结果 ----
  const nodeVoltages = {};
  for (const n of nodeList) {
    const i = nodeIndex[n];
    nodeVoltages[n] = i === 0 ? 0 : x[i - 1];
  }
  const V = (n) => nodeVoltages[n];

  const branchCurrents = [];
  let powerDissipated = 0;
  let batteryPower = 0;
  for (const br of branches) {
    let current;
    if (br.type === 'battery') {
      current = x[batIdx(batteries.indexOf(br))];
      batteryPower += current * br.value;
    } else {
      current = (V(br.a) - V(br.b)) / br.value;
      powerDissipated += current * current * br.value;
    }
    branchCurrents.push({
      id: br.id, type: br.type,
      current,
      voltage: V(br.a) - V(br.b),
      power: br.type === 'battery' ? current * br.value : current * current * br.value,
    });
  }

  return {
    ok: true,
    nodeVoltages,
    branchCurrents,
    powerDissipated,
    batteryPower,
    equationsUsed: ['KCL', 'KVL', 'U=IR'],
    transient: capacitors.length ? `含 ${capacitors.length} 个电容，稳态按断路处理，未解充放电暂态` : undefined,
  };
}

/** 电阻串并联快捷求解（不建矩阵，供 UI 即时预览） */
export function combineResistors(resistors, mode) {
  const rs = resistors.map(Number).filter((r) => Number.isFinite(r) && r > 0);
  if (rs.length === 0) return NaN;
  if (mode === 'series') return rs.reduce((s, r) => s + r, 0);
  if (mode === 'parallel') return 1 / rs.reduce((s, r) => s + 1 / r, 0);
  throw new Error(`未知连接方式：${mode}`);
}

export default { solveCircuit, solveLinear, combineResistors };
