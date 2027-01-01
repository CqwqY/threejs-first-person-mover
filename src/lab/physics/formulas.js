// 物理引擎 · 公式库（纯计算，不依赖 Three.js / DOM）
// ---------------------------------------------------------------------------
// 每个公式都是一条可展示给玩家的记录：公式本身、输入量、输出量、计算函数。
// 玩家改参数 → 结果连续变化；UI 直接把 formula 字符串渲染出来，做到「看到公式」。
//
// 约定：
//   inputs / outputs 的 unit 用 units.js 里登记过的单位名（m, kg, s, A, N, W ...）。
//   calc 接收一个 { key: value } 对象，所有值已换算成 SI 单位；返回 { key: value }，SI 单位。
//   任何输入缺失或非有限数 → calc 抛错，由 index.calcPhysics 统一转成 { ok:false }。
// ---------------------------------------------------------------------------

import { toSI, fromSI, getUnit } from './units.js';

/** 取有限数，否则抛错。idx 是第几个参数，用于错误提示。 */
function num(inputs, key) {
  const v = inputs[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`参数 ${key} 缺失或不是有限数（收到 ${v}）`);
  }
  return v;
}

/** 定义一条公式 */
function def(domain, id, name, formula, inputs, outputs, calc) {
  return { domain, id, name, formula, inputs, outputs, calc };
}

const IN = (key, label, unit) => ({ key, label, unit });
const OUT = (key, label, unit) => ({ key, label, unit });

// =========================================================================
// 力学 mechanics
// =========================================================================
const MECHANICS = [
  def('mechanics', 'newton2', '牛顿第二定律', 'F = m * a',
    [IN('m', '质量', 'kg'), IN('a', '加速度', 'm/s^2')],
    [OUT('F', '合力', 'N')],
    ({ m, a }) => ({ F: m * a })),

  def('mechanics', 'gravity', '重力', 'G = m * g',
    [IN('m', '质量', 'kg'), IN('g', '重力加速度', 'm/s^2')],
    [OUT('G', '重力', 'N')],
    ({ m, g }) => ({ G: m * g })),

  def('mechanics', 'friction', '滑动摩擦力', 'f = mu * N',
    [IN('mu', '动摩擦因数', '1'), IN('N', '正压力', 'N')],
    [OUT('f', '摩擦力', 'N')],
    ({ mu, N }) => ({ f: mu * N })),

  def('mechanics', 'hooke', '胡克定律', 'F = k * x',
    [IN('k', '劲度系数', 'N/m'), IN('x', '形变量', 'm')],
    [OUT('F', '弹力', 'N')],
    ({ k, x }) => ({ F: k * x })),

  def('mechanics', 'kinetic', '动能', 'Ek = (1/2) * m * v^2',
    [IN('m', '质量', 'kg'), IN('v', '速度', 'm/s')],
    [OUT('Ek', '动能', 'J')],
    ({ m, v }) => ({ Ek: 0.5 * m * v * v })),

  def('mechanics', 'potential', '重力势能', 'Ep = m * g * h',
    [IN('m', '质量', 'kg'), IN('g', '重力加速度', 'm/s^2'), IN('h', '高度', 'm')],
    [OUT('Ep', '势能', 'J')],
    ({ m, g, h }) => ({ Ep: m * g * h })),

  def('mechanics', 'momentum', '动量', 'p = m * v',
    [IN('m', '质量', 'kg'), IN('v', '速度', 'm/s')],
    [OUT('p', '动量', 'kg·m/s')],
    ({ m, v }) => ({ p: m * v })),

  def('mechanics', 'impulse', '冲量', 'I = F * t',
    [IN('F', '力', 'N'), IN('t', '作用时间', 's')],
    [OUT('I', '冲量', 'N·s')],
    ({ F, t }) => ({ I: F * t })),

  def('mechanics', 'power', '功率', 'P = W / t = F * v',
    [IN('F', '力', 'N'), IN('v', '速度', 'm/s')],
    [OUT('P', '功率', 'W')],
    ({ F, v }) => ({ P: F * v })),

  def('mechanics', 'work', '功', 'W = F * s * cos(theta)',
    [IN('F', '力', 'N'), IN('s', '位移', 'm'), IN('theta', '力与位移夹角', 'rad')],
    [OUT('W', '功', 'J')],
    ({ F, s, theta }) => ({ W: F * s * Math.cos(theta) })),

  def('mechanics', 'kinematics_v', '匀变速速度', 'v = v0 + a * t',
    [IN('v0', '初速度', 'm/s'), IN('a', '加速度', 'm/s^2'), IN('t', '时间', 's')],
    [OUT('v', '末速度', 'm/s')],
    ({ v0, a, t }) => ({ v: v0 + a * t })),

  def('mechanics', 'kinematics_x', '匀变速位移', 'x = v0 * t + (1/2) * a * t^2',
    [IN('v0', '初速度', 'm/s'), IN('a', '加速度', 'm/s^2'), IN('t', '时间', 's')],
    [OUT('x', '位移', 'm')],
    ({ v0, a, t }) => ({ x: v0 * t + 0.5 * a * t * t })),

  def('mechanics', 'kinematics_v2', '速度位移关系', 'v^2 - v0^2 = 2 * a * x',
    [IN('v0', '初速度', 'm/s'), IN('a', '加速度', 'm/s^2'), IN('x', '位移', 'm')],
    [OUT('v', '末速度', 'm/s')],
    ({ v0, a, x }) => ({ v: Math.sqrt(Math.max(0, v0 * v0 + 2 * a * x)) })),

  def('mechanics', 'centripetal', '向心力', 'F = m * v^2 / r',
    [IN('m', '质量', 'kg'), IN('v', '线速度', 'm/s'), IN('r', '半径', 'm')],
    [OUT('F', '向心力', 'N')],
    ({ m, v, r }) => {
      if (r === 0) throw new Error('半径 r 不能为 0');
      return { F: m * v * v / r };
    }),

  def('mechanics', 'shm_period', '弹簧振子周期', 'T = 2 * pi * sqrt(m / k)',
    [IN('m', '质量', 'kg'), IN('k', '劲度系数', 'N/m')],
    [OUT('T', '周期', 's')],
    ({ m, k }) => {
      if (k <= 0) throw new Error('劲度系数 k 必须为正');
      return { T: 2 * Math.PI * Math.sqrt(m / k) };
    }),

  def('mechanics', 'pendulum', '单摆周期', 'T = 2 * pi * sqrt(L / g)',
    [IN('L', '摆长', 'm'), IN('g', '重力加速度', 'm/s^2')],
    [OUT('T', '周期', 's')],
    ({ L, g }) => {
      if (g <= 0) throw new Error('重力加速度 g 必须为正');
      return { T: 2 * Math.PI * Math.sqrt(L / g) };
    }),

  def('mechanics', 'universal_gravitation', '万有引力', 'F = G * m1 * m2 / r^2',
    [IN('m1', '质量1', 'kg'), IN('m2', '质量2', 'kg'), IN('r', '距离', 'm')],
    [OUT('F', '引力', 'N')],
    ({ m1, m2, r }) => {
      if (r === 0) throw new Error('距离 r 不能为 0');
      const G = 6.674e-11;
      return { F: G * m1 * m2 / (r * r) };
    }),

  def('mechanics', 'energy_conserve', '机械能守恒', 'Ek1 + Ep1 = Ek2 + Ep2',
    [IN('m', '质量', 'kg'), IN('v1', '初速度', 'm/s'), IN('h1', '初高度', 'm'), IN('h2', '末高度', 'm'), IN('g', '重力加速度', 'm/s^2')],
    [OUT('v2', '末速度', 'm/s')],
    ({ m, v1, h1, h2, g }) => {
      const E = 0.5 * v1 * v1 + g * h1 - g * h2;
      if (E < 0) throw new Error('末高度过高，剩余机械能不足以到达（动能会变成负数）');
      return { v2: Math.sqrt(2 * E) };
    }),

  def('mechanics', 'momentum_conserve', '动量守恒（完全非弹性碰撞）', 'm1*v1 + m2*v2 = (m1 + m2)*v',
    [IN('m1', '质量1', 'kg'), IN('v1', '速度1', 'm/s'), IN('m2', '质量2', 'kg'), IN('v2', '速度2', 'm/s')],
    [OUT('v', '碰后共同速度', 'm/s')],
    ({ m1, v1, m2, v2 }) => ({ v: (m1 * v1 + m2 * v2) / (m1 + m2) })),
];

// =========================================================================
// 电学 electricity
// =========================================================================
const ELECTRICITY = [
  def('electricity', 'ohm', '欧姆定律', 'U = I * R',
    [IN('I', '电流', 'A'), IN('R', '电阻', 'ohm')],
    [OUT('U', '电压', 'V')],
    ({ I, R }) => ({ U: I * R })),

  def('electricity', 'resistor_series', '电阻串联', 'R = R1 + R2 + ...',
    [IN('R1', '电阻1', 'ohm'), IN('R2', '电阻2', 'ohm')],
    [OUT('R', '总电阻', 'ohm')],
    ({ R1, R2 }) => ({ R: R1 + R2 })),

  def('electricity', 'resistor_parallel', '电阻并联', '1/R = 1/R1 + 1/R2',
    [IN('R1', '电阻1', 'ohm'), IN('R2', '电阻2', 'ohm')],
    [OUT('R', '总电阻', 'ohm')],
    ({ R1, R2 }) => {
      if (R1 === 0 || R2 === 0) throw new Error('并联电阻不能为 0（短路）');
      return { R: 1 / (1 / R1 + 1 / R2) };
    }),

  def('electricity', 'electric_power', '电功率', 'P = U * I',
    [IN('U', '电压', 'V'), IN('I', '电流', 'A')],
    [OUT('P', '功率', 'W')],
    ({ U, I }) => ({ P: U * I })),

  def('electricity', 'electric_power_i', '电功率（电流式）', 'P = I^2 * R',
    [IN('I', '电流', 'A'), IN('R', '电阻', 'ohm')],
    [OUT('P', '功率', 'W')],
    ({ I, R }) => ({ P: I * I * R })),

  def('electricity', 'electric_power_u', '电功率（电压式）', 'P = U^2 / R',
    [IN('U', '电压', 'V'), IN('R', '电阻', 'ohm')],
    [OUT('P', '功率', 'W')],
    ({ U, R }) => {
      if (R === 0) throw new Error('电阻 R 不能为 0');
      return { P: U * U / R };
    }),

  def('electricity', 'electric_work', '电功', 'W = U * I * t',
    [IN('U', '电压', 'V'), IN('I', '电流', 'A'), IN('t', '时间', 's')],
    [OUT('W', '电功', 'J')],
    ({ U, I, t }) => ({ W: U * I * t })),

  def('electricity', 'joule_heat', '焦耳热', 'Q = I^2 * R * t',
    [IN('I', '电流', 'A'), IN('R', '电阻', 'ohm'), IN('t', '时间', 's')],
    [OUT('Q', '热量', 'J')],
    ({ I, R, t }) => ({ Q: I * I * R * t })),

  def('electricity', 'current_def', '电流定义', 'I = q / t',
    [IN('q', '电荷量', 'C'), IN('t', '时间', 's')],
    [OUT('I', '电流', 'A')],
    ({ q, t }) => {
      if (t === 0) throw new Error('时间 t 不能为 0');
      return { I: q / t };
    }),

  def('electricity', 'capacitance', '电容', 'C = Q / U',
    [IN('Q', '电荷量', 'C'), IN('U', '电压', 'V')],
    [OUT('C', '电容', 'F')],
    ({ Q, U }) => {
      if (U === 0) throw new Error('电压 U 不能为 0');
      return { C: Q / U };
    }),

  def('electricity', 'capacitor_energy', '电容器储能', 'Ee = (1/2) * C * U^2',
    [IN('C', '电容', 'F'), IN('U', '电压', 'V')],
    [OUT('Ee', '储能', 'J')],
    ({ C, U }) => ({ Ee: 0.5 * C * U * U })),

  def('electricity', 'ampere_force', '安培力', 'F = B * I * L',
    [IN('B', '磁感应强度', 'T'), IN('I', '电流', 'A'), IN('L', '导线长度', 'm')],
    [OUT('F', '安培力', 'N')],
    ({ B, I, L }) => ({ F: B * I * L })),

  def('electricity', 'lorentz', '洛伦兹力', 'F = q * v * B',
    [IN('q', '电荷量', 'C'), IN('v', '速度', 'm/s'), IN('B', '磁感应强度', 'T')],
    [OUT('F', '洛伦兹力', 'N')],
    ({ q, v, B }) => ({ F: q * v * B })),

  def('electricity', 'electric_field', '电场强度', 'E = F / q',
    [IN('F', '电场力', 'N'), IN('q', '电荷量', 'C')],
    [OUT('E', '电场强度', 'V/m')],
    ({ F, q }) => {
      if (q === 0) throw new Error('检验电荷 q 不能为 0');
      return { E: F / q };
    }),

  def('electricity', 'faraday', '法拉第电磁感应', 'emf = -N * dPhi / dt',
    [IN('N', '匝数', '1'), IN('dPhi', '磁通量变化', 'Wb'), IN('dt', '时间间隔', 's')],
    [OUT('emf', '感应电动势', 'V')],
    ({ N, dPhi, dt }) => {
      if (dt === 0) throw new Error('时间间隔 dt 不能为 0');
      return { emf: -N * dPhi / dt };
    }),

  def('electricity', 'kcl', '基尔霍夫电流定律', 'I_in = I_out',
    [IN('I1', '流入电流1', 'A'), IN('I2', '流入电流2', 'A'), IN('I3', '流出电流', 'A')],
    [OUT('I4', '剩余流出电流', 'A')],
    ({ I1, I2, I3 }) => ({ I4: I1 + I2 - I3 })),

  def('electricity', 'resistance_temp', '电阻温度特性', 'R = R0 * (1 + alpha * dT)',
    [IN('R0', '参考温度电阻', 'ohm'), IN('alpha', '电阻温度系数', '1/K'), IN('dT', '温度变化', 'K')],
    [OUT('R', '当前电阻', 'ohm')],
    ({ R0, alpha, dT }) => ({ R: R0 * (1 + alpha * dT) })),
];

// =========================================================================
// 光学 optics
// =========================================================================
const OPTICS = [
  def('optics', 'snell', '折射定律', 'n1 * sin(theta1) = n2 * sin(theta2)',
    [IN('n1', '入射介质折射率', '1'), IN('n2', '折射介质折射率', '1'), IN('theta1', '入射角', 'rad')],
    [OUT('theta2', '折射角', 'rad')],
    ({ n1, n2, theta1 }) => {
      const s = n1 * Math.sin(theta1) / n2;
      if (s > 1) throw new Error('发生全反射，不存在折射角');
      return { theta2: Math.asin(s) };
    }),

  def('optics', 'critical_angle', '全反射临界角', 'sin(C) = 1 / n',
    [IN('n', '折射率', '1')],
    [OUT('C', '临界角', 'rad')],
    ({ n }) => {
      if (n <= 1) throw new Error('折射率必须 > 1 才有全反射临界角');
      return { C: Math.asin(1 / n) };
    }),

  def('optics', 'lens', '薄透镜成像', '1/f = 1/u + 1/v',
    [IN('f', '焦距', 'm'), IN('u', '物距', 'm')],
    [OUT('v', '像距', 'm')],
    ({ f, u }) => {
      const inv = 1 / f - 1 / u;
      if (inv === 0) throw new Error('不成像（光线平行射出）');
      return { v: 1 / inv };
    }),

  def('optics', 'magnification', '透镜放大率', 'm = v / u',
    [IN('v', '像距', 'm'), IN('u', '物距', 'm')],
    [OUT('m', '放大率', '1')],
    ({ v, u }) => {
      if (u === 0) throw new Error('物距 u 不能为 0');
      return { m: v / u };
    }),

  def('optics', 'light_speed', '光速关系', 'c = lambda * f',
    [IN('lambda', '波长', 'm'), IN('f', '频率', 'Hz')],
    [OUT('c', '波速', 'm/s')],
    ({ lambda, f }) => ({ c: lambda * f })),

  def('optics', 'double_slit', '双缝干涉条纹间距', 'dy = lambda * L / d',
    [IN('lambda', '波长', 'm'), IN('L', '缝到屏距离', 'm'), IN('d', '缝间距', 'm')],
    [OUT('dy', '相邻亮纹间距', 'm')],
    ({ lambda, L, d }) => {
      if (d === 0) throw new Error('缝间距 d 不能为 0');
      return { dy: lambda * L / d };
    }),

  def('optics', 'refractive_index', '折射率与光速', 'n = c / v',
    [IN('v', '介质中光速', 'm/s')],
    [OUT('n', '折射率', '1')],
    ({ v }) => {
      if (v <= 0) throw new Error('光速 v 必须为正');
      return { n: 299792458 / v };
    }),
];

// =========================================================================
// 热学 thermodynamics
// =========================================================================
const THERMO = [
  def('thermodynamics', 'ideal_gas', '理想气体状态方程', 'p * V = n * R * T',
    [IN('p', '压强', 'Pa'), IN('V', '体积', 'm^3'), IN('n', '物质的量', 'mol'), IN('T', '温度', 'K')],
    [OUT('pV', 'pV 乘积', 'J')],
    ({ p, V, n, T }) => {
      const R = 8.314;
      return { pV: n * R * T, pV_measured: p * V };
    }),

  def('thermodynamics', 'gay_lussac', '盖-吕萨克定律', 'V1 / T1 = V2 / T2',
    [IN('V1', '初体积', 'm^3'), IN('T1', '初温度', 'K'), IN('T2', '末温度', 'K')],
    [OUT('V2', '末体积', 'm^3')],
    ({ V1, T1, T2 }) => {
      if (T1 === 0) throw new Error('初温度 T1 不能为 0 K');
      return { V2: V1 * T2 / T1 };
    }),

  def('thermodynamics', 'charles', '查理定律', 'p1 / T1 = p2 / T2',
    [IN('p1', '初压强', 'Pa'), IN('T1', '初温度', 'K'), IN('T2', '末温度', 'K')],
    [OUT('p2', '末压强', 'Pa')],
    ({ p1, T1, T2 }) => {
      if (T1 === 0) throw new Error('初温度 T1 不能为 0 K');
      return { p2: p1 * T2 / T1 };
    }),

  def('thermodynamics', 'boyle', '玻意耳定律', 'p1 * V1 = p2 * V2',
    [IN('p1', '初压强', 'Pa'), IN('V1', '初体积', 'm^3'), IN('V2', '末体积', 'm^3')],
    [OUT('p2', '末压强', 'Pa')],
    ({ p1, V1, V2 }) => {
      if (V2 === 0) throw new Error('末体积 V2 不能为 0');
      return { p2: p1 * V1 / V2 };
    }),

  def('thermodynamics', 'first_law', '热力学第一定律', 'dU = Q + W',
    [IN('Q', '吸热', 'J'), IN('W', '外界做功', 'J')],
    [OUT('dU', '内能变化', 'J')],
    ({ Q, W }) => ({ dU: Q + W })),

  def('thermodynamics', 'heat_engine', '热机效率', 'eta = W / Qh',
    [IN('W', '对外做功', 'J'), IN('Qh', '吸热', 'J')],
    [OUT('eta', '效率', '1')],
    ({ W, Qh }) => {
      if (Qh === 0) throw new Error('吸热 Qh 不能为 0');
      return { eta: W / Qh };
    }),

  def('thermodynamics', 'carnot', '卡诺效率', 'eta = 1 - Tc / Th',
    [IN('Tc', '低温热源', 'K'), IN('Th', '高温热源', 'K')],
    [OUT('eta', '效率', '1')],
    ({ Tc, Th }) => {
      if (Th === 0) throw new Error('高温热源温度 Th 不能为 0');
      return { eta: 1 - Tc / Th };
    }),

  def('thermodynamics', 'heat_transfer', '热传导', 'Q = k * A * dt * dT / L',
    [IN('k', '导热系数', 'W/(m·K)'), IN('A', '接触面积', 'm^2'), IN('dt', '时间', 's'), IN('dT', '温差', 'K'), IN('L', '厚度', 'm')],
    [OUT('Q', '传导热量', 'J')],
    ({ k, A, dt, dT, L }) => {
      if (L === 0) throw new Error('厚度 L 不能为 0');
      return { Q: k * A * dt * dT / L };
    }),

  def('thermodynamics', 'specific_heat', '比热容', 'Q = c * m * dT',
    [IN('c', '比热容', 'J/(kg·K)'), IN('m', '质量', 'kg'), IN('dT', '温度变化', 'K')],
    [OUT('Q', '热量', 'J')],
    ({ c, m, dT }) => ({ Q: c * m * dT })),

  def('thermodynamics', 'latent_heat', '熔化热', 'Q = lambda * m',
    [IN('lambda', '熔化热', 'J/kg'), IN('m', '质量', 'kg')],
    [OUT('Q', '热量', 'J')],
    ({ lambda, m }) => ({ Q: lambda * m })),

  def('thermodynamics', 'stefan', '斯特藩-玻尔兹曼定律', 'P = sigma * A * T^4',
    [IN('A', '表面积', 'm^2'), IN('T', '温度', 'K')],
    [OUT('P', '辐射功率', 'W')],
    ({ A, T }) => {
      const sigma = 5.670e-8;
      return { P: sigma * A * Math.pow(T, 4) };
    }),
];

// =========================================================================
// 波 / 声 waves
// =========================================================================
const WAVES = [
  def('waves', 'wave_speed', '波速', 'v = lambda * f',
    [IN('lambda', '波长', 'm'), IN('f', '频率', 'Hz')],
    [OUT('v', '波速', 'm/s')],
    ({ lambda, f }) => ({ v: lambda * f })),

  def('waves', 'string_wave', '弦上横波波速', 'v = sqrt(T / mu)',
    [IN('T', '弦张力', 'N'), IN('mu', '线密度', 'kg/m')],
    [OUT('v', '波速', 'm/s')],
    ({ T, mu }) => {
      if (mu <= 0) throw new Error('线密度 mu 必须为正');
      return { v: Math.sqrt(T / mu) };
    }),

  def('waves', 'doppler', '多普勒效应', "f' = f * v / (v - vs)",
    [IN('f', '波源频率', 'Hz'), IN('v', '波速', 'm/s'), IN('vs', '波源速度', 'm/s')],
    [OUT('fp', '观察频率', 'Hz')],
    ({ f, v, vs }) => {
      if (v === vs) throw new Error('波源速度等于波速，频率发散（冲击波）');
      return { fp: f * v / (v - vs) };
    }),

  def('waves', 'standing_wave', '驻波条件', 'L = n * lambda / 2',
    [IN('L', '弦长', 'm'), IN('n', '谐波数', '1')],
    [OUT('lambda', '波长', 'm')],
    ({ L, n }) => {
      if (n === 0) throw new Error('谐波数 n 不能为 0');
      return { lambda: 2 * L / n };
    }),

  def('waves', 'sound_level', '声强级', 'beta = 10 * log10(I / I0)',
    [IN('I', '声强', 'W/m^2')],
    [OUT('beta', '声强级', 'dB')],
    ({ I }) => {
      if (I <= 0) throw new Error('声强 I 必须为正');
      return { beta: 10 * Math.log10(I / 1e-12) };
    }),

  def('waves', 'sound_speed_temp', '声速与温度', 'v = 331 + 0.6 * t',
    [IN('t', '摄氏温度', 'degC')],
    [OUT('v', '声速', 'm/s')],
    // 输入单位声明为 degC，normalizeInputs 做 degC→degC 换算时净效果为 0，t 到这里已是摄氏值
    ({ t }) => ({ v: 331 + 0.6 * t })),
];

/** 全部公式，按领域分组 */
export const FORMULAS = {
  mechanics: MECHANICS,
  electricity: ELECTRICITY,
  optics: OPTICS,
  thermodynamics: THERMO,
  waves: WAVES,
};

/** 领域中文名 */
export const DOMAIN_NAMES = {
  mechanics: '力学',
  electricity: '电学',
  optics: '光学',
  thermodynamics: '热学',
  waves: '波与声',
};

/** id → 公式记录（扁平索引，查找用） */
const BY_ID = {};
for (const list of Object.values(FORMULAS)) {
  for (const f of list) BY_ID[f.id] = f;
}

export function getFormula(id) {
  return BY_ID[id] || null;
}

export function formulaCount() {
  return Object.keys(BY_ID).length;
}

export default { FORMULAS, DOMAIN_NAMES, getFormula, formulaCount };
