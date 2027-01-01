// 物理引擎 · 单位与量纲（纯函数，不依赖 Three.js / DOM / npm 包）
// ---------------------------------------------------------------------------
// 量纲用五维向量 [L, M, T, I, Θ] 表示：长度、质量、时间、电流、温度。
// 例：力的量纲 kg·m/s²  =  [ 1, 1, -2, 0, 0 ]
//     电压 kg·m²/(s³·A) =  [ 2, 1, -3, -1, 0 ]
// 每个「单位名」都有一条记录：{ d: 量纲向量, k: 到该量纲 SI 基准单位的倍率 }
// ---------------------------------------------------------------------------

/** 五个基本量纲的顺序（写死，所有向量都按这个顺序） */
export const BASE_DIMS = ['L', 'M', 'T', 'I', 'Θ'];

/** 无量纲（纯数） */
export const DIMLESS = [0, 0, 0, 0, 0];

/** 量纲向量加法：a + b */
export function dimAdd(a, b) {
  const out = [];
  for (let i = 0; i < BASE_DIMS.length; i++) out.push((a[i] || 0) + (b[i] || 0));
  return out;
}

/** 量纲向量减法：a - b */
export function dimSub(a, b) {
  const out = [];
  for (let i = 0; i < BASE_DIMS.length; i++) out.push((a[i] || 0) - (b[i] || 0));
  return out;
}

/** 量纲向量数乘：a * n */
export function dimScale(a, n) {
  return a.map((x) => (x || 0) * n);
}

/** 量纲是否相等 */
export function dimEq(a, b) {
  for (let i = 0; i < BASE_DIMS.length; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return false;
  }
  return true;
}

/** 量纲向量 → 人类可读字符串，例：'kg·m/s^2' */
export function dimToString(d) {
  const names = ['m', 'kg', 's', 'A', 'K'];
  const num = [];
  const den = [];
  for (let i = 0; i < BASE_DIMS.length; i++) {
    const e = d[i] || 0;
    if (e === 0) continue;
    const s = names[i] + (Math.abs(e) === 1 ? '' : '^' + Math.abs(e));
    if (e > 0) num.push(s);
    else den.push(s);
  }
  if (!num.length && !den.length) return '1 (无量纲)';
  if (!den.length) return num.join('·');
  if (!num.length) return '1/' + den.join('·');
  return num.join('·') + '/' + den.join('·');
}

// ---------------------------------------------------------------------------
// 单位表。k 是「1 个该单位 = k 个 SI 基准单位」，基准单位：
//   长度 m、质量 kg、时间 s、电流 A、温度 K、物质的量 mol
// 复合单位（N、J、W、V、Ω……）的量纲全由定义式推出来，不靠手抄。
// ---------------------------------------------------------------------------
const D = { L: [1, 0, 0, 0, 0], M: [0, 1, 0, 0, 0], T: [0, 0, 1, 0, 0], I: [0, 0, 0, 1, 0], TH: [0, 0, 0, 0, 1] };
const add = dimAdd;
const sub = dimSub;

// 常用量纲（都由基本量纲组合而来）
const VEL = sub(D.L, D.T);                               // m/s
const ACC = sub(VEL, D.T);                               // m/s^2
const FORCE = add(D.M, ACC);                             // N = kg·m/s^2
const ENERGY = add(FORCE, D.L);                          // J = N·m
const POWER = sub(ENERGY, D.T);                          // W = J/s
const PRESSURE = sub(FORCE, dimScale(D.L, 2));           // Pa = N/m^2
const CHARGE = add(D.I, D.T);                            // C = A·s
const VOLTAGE = sub(ENERGY, CHARGE);                     // V = J/C
const RESIST = sub(VOLTAGE, D.I);                        // Ω = V/A
const CONDUCT = sub(D.I, VOLTAGE);                       // S = A/V
const CAPACIT = sub(CHARGE, VOLTAGE);                    // F = C/V
const MAGFLUX = sub(VOLTAGE, D.T);                       // Wb = V·s
const MAGFIELD = sub(MAGFLUX, dimScale(D.L, 2));         // T = Wb/m^2
const EFIELD = sub(FORCE, CHARGE);                       // N/C = V/m
const FREQ = dimScale(D.T, -1);                          // Hz
const ANGLE = DIMLESS;                                   // rad 按无量纲处理
const INTENSITY = sub(POWER, dimScale(D.L, 2));          // W/m^2
const LIN_DENS = dimScale(D.M, 1);                        // kg/m  (线密度只带 M，长度归一)
const LIN_MU = sub(D.M, D.L);                            // kg/m 线密度
const LINDENS = [0, 1, -1, 0, 0];
const MOLAR = [0, 0, 0, 0, 0];                            // mol 单独处理（见 toBase）
const PER_K = dimScale(D.TH, -1);
const PER_MOL = DIMLESS;
const AMOUNT = [0, 0, 0, 0, 0, 1];                       // 第六维：物质的量（只在气体常数里用到）

/** 单位表：名 → { d: 量纲, k: 到 SI 的倍率 } */
export const UNITS = {
  // 长度
  m: { d: D.L, k: 1 },
  km: { d: D.L, k: 1e3 },
  cm: { d: D.L, k: 1e-2 },
  mm: { d: D.L, k: 1e-3 },
  um: { d: D.L, k: 1e-6 },
  nm: { d: D.L, k: 1e-9 },
  // 时间
  s: { d: D.T, k: 1 },
  ms: { d: D.T, k: 1e-3 },
  min: { d: D.T, k: 60 },
  h: { d: D.T, k: 3600 },
  // 质量
  kg: { d: D.M, k: 1 },
  g: { d: D.M, k: 1e-3 },
  mg: { d: D.M, k: 1e-6 },
  t: { d: D.M, k: 1e3 },
  // 电流
  A: { d: D.I, k: 1 },
  mA: { d: D.I, k: 1e-3 },
  uA: { d: D.I, k: 1e-6 },
  kA: { d: D.I, k: 1e3 },
  // 温度（温度差换算特殊处理，见 unitConvert）
  K: { d: D.TH, k: 1 },
  degC: { d: D.TH, k: 1 },
  degF: { d: D.TH, k: 1 },
  // 物质的量（不进量纲向量，换算靠 k）
  mol: { d: DIMLESS, k: 1 },
  mmol: { d: DIMLESS, k: 1e-3 },
  // 角度（按无量纲，弧度为基准）
  rad: { d: ANGLE, k: 1 },
  deg: { d: ANGLE, k: Math.PI / 180 },
  // 频率
  Hz: { d: FREQ, k: 1 },
  kHz: { d: FREQ, k: 1e3 },
  MHz: { d: FREQ, k: 1e6 },
  // 速度 / 加速度
  'm/s': { d: VEL, k: 1 },
  'km/h': { d: VEL, k: 1000 / 3600 },
  'cm/s': { d: VEL, k: 1e-2 },
  'm/s^2': { d: ACC, k: 1 },
  'cm/s^2': { d: ACC, k: 1e-2 },
  // 力
  N: { d: FORCE, k: 1 },
  kN: { d: FORCE, k: 1e3 },
  mN: { d: FORCE, k: 1e-3 },
  dyn: { d: FORCE, k: 1e-5 },
  // 能量
  J: { d: ENERGY, k: 1 },
  kJ: { d: ENERGY, k: 1e3 },
  MJ: { d: ENERGY, k: 1e6 },
  erg: { d: ENERGY, k: 1e-7 },
  eV: { d: ENERGY, k: 1.602176634e-19 },
  cal: { d: ENERGY, k: 4.184 },
  kcal: { d: ENERGY, k: 4184 },
  Wh: { d: ENERGY, k: 3600 },
  kWh: { d: ENERGY, k: 3.6e6 },
  // 功率
  W: { d: POWER, k: 1 },
  kW: { d: POWER, k: 1e3 },
  MW: { d: POWER, k: 1e6 },
  mW: { d: POWER, k: 1e-3 },
  hp: { d: POWER, k: 745.6998715822702 },
  // 压强
  Pa: { d: PRESSURE, k: 1 },
  kPa: { d: PRESSURE, k: 1e3 },
  MPa: { d: PRESSURE, k: 1e6 },
  atm: { d: PRESSURE, k: 101325 },
  mmHg: { d: PRESSURE, k: 133.322387415 },
  bar: { d: PRESSURE, k: 1e5 },
  // 电荷
  C: { d: CHARGE, k: 1 },
  mC: { d: CHARGE, k: 1e-3 },
  uC: { d: CHARGE, k: 1e-6 },
  // 电压
  V: { d: VOLTAGE, k: 1 },
  mV: { d: VOLTAGE, k: 1e-3 },
  kV: { d: VOLTAGE, k: 1e3 },
  // 电阻
  Ω: { d: RESIST, k: 1 },
  ohm: { d: RESIST, k: 1 },
  kΩ: { d: RESIST, k: 1e3 },
  kohm: { d: RESIST, k: 1e3 },
  MΩ: { d: RESIST, k: 1e6 },
  // 电导
  S: { d: CONDUCT, k: 1 },
  mS: { d: CONDUCT, k: 1e-3 },
  // 电容
  F: { d: CAPACIT, k: 1 },
  mF: { d: CAPACIT, k: 1e-3 },
  uF: { d: CAPACIT, k: 1e-6 },
  nF: { d: CAPACIT, k: 1e-9 },
  pF: { d: CAPACIT, k: 1e-12 },
  // 电感（Ω·s）
  H: { d: add(RESIST, D.T), k: 1 },
  mH: { d: add(RESIST, D.T), k: 1e-3 },
  // 磁感应强度 / 磁通量
  T: { d: MAGFIELD, k: 1 },
  mT: { d: MAGFIELD, k: 1e-3 },
  G: { d: MAGFIELD, k: 1e-4 },
  Wb: { d: MAGFLUX, k: 1 },
  // 电场强度
  'V/m': { d: EFIELD, k: 1 },
  'N/C': { d: EFIELD, k: 1 },
  // 弹簧劲度 N/m
  'N/m': { d: sub(FORCE, D.L), k: 1 },
  // 线密度 kg/m
  'kg/m': { d: LIN_MU, k: 1 },
  'g/m': { d: LIN_MU, k: 1e-3 },
  // 声强 W/m^2
  'W/m^2': { d: INTENSITY, k: 1 },
  // 动量 kg·m/s；冲量 N·s（量纲相同，都是 M·L·T^-1）
  'kg·m/s': { d: add(D.M, VEL), k: 1 },
  'N·s': { d: add(FORCE, D.T), k: 1 },
  // 摩擦系数、折射率、效率等无量纲
  '': { d: DIMLESS, k: 1 },
  '1': { d: DIMLESS, k: 1 },
  dB: { d: DIMLESS, k: 1 },
  '%': { d: DIMLESS, k: 1e-2 },
  // 比热容 J/(kg·K)
  'J/(kg·K)': { d: sub(ENERGY, add(D.M, D.TH)), k: 1 },
  // 热导率 W/(m·K)
  'W/(m·K)': { d: sub(POWER, add(D.L, D.TH)), k: 1 },
  // 电阻温度系数、体膨胀系数等「每开尔文」
  '1/K': { d: PER_K, k: 1 },
  // 熔化热 / 汽化热 J/kg
  'J/kg': { d: sub(ENERGY, D.M), k: 1 },
  'kJ/kg': { d: sub(ENERGY, D.M), k: 1e3 },
  // 气体常数 J/(mol·K)
  'J/(mol·K)': { d: sub(ENERGY, D.TH), k: 1 },
  // 面积 / 体积
  'm^2': { d: dimScale(D.L, 2), k: 1 },
  'cm^2': { d: dimScale(D.L, 2), k: 1e-4 },
  'm^3': { d: dimScale(D.L, 3), k: 1 },
  'cm^3': { d: dimScale(D.L, 3), k: 1e-6 },
  L: { d: dimScale(D.L, 3), k: 1e-3 },
  mL: { d: dimScale(D.L, 3), k: 1e-6 },
  // 摩尔质量 kg/mol（量的维度是 M，换算时按 M 处理，k 带 mol^-1 已并入数值）
  'kg/mol': { d: D.M, k: 1 },
  'g/mol': { d: D.M, k: 1e-3 },
  // 万有引力常量等复合常量的单位（供展示，不参与换算检查）
  'N·m^2/kg^2': { d: dimScale(D.L, 3).map((x, i) => x - (D.M[i] || 0) * 2 + (D.T[i] || 0) * -2), k: 1 },
  // 斯特藩-玻尔兹曼常量 W/(m^2·K^4)
  'W/(m^2·K^4)': { d: sub(INTENSITY, dimScale(D.TH, 4)), k: 1 },
};

/** 常用别名 → 表内规范名 */
const ALIAS = {
  'm/s²': 'm/s',  'm/s2': 'm/s',
  'm/s^2': 'm/s^2', 'm/s²': 'm/s^2',
  'N·m': 'J', 'N*m': 'J', 'J/s': 'W', 'N·m/s': 'W', 'N*m/s': 'W', 'C/s': 'A', 'V/A': 'Ω',
  'J/C': 'V', 'J/K': 'J/(kg·K)',
  'W·s': 'J', 'W*s': 'J', 'V·s': 'Wb', 'V*s': 'WWb',
  'K/s': 'K',
  '°C': 'degC', '℃': 'degC', '°F': 'degF',
  '°': 'deg', '度': 'deg',
  '升': 'L', '毫升': 'mL',
  '秒': 's', '分钟': 'min', '小时': 'h', '天': 'h',
  '千克': 'kg', '克': 'g', '吨': 't',
  '安': 'A', '毫安': 'mA', '伏': 'V', '千伏': 'kV',
  '欧': 'Ω', '欧姆': 'ohm', '千欧': 'kΩ',
  '瓦': 'W', '千瓦': 'kW', '焦': 'J', '千焦': 'kJ',
  '赫兹': 'Hz', '帕': 'Pa', '千帕': 'kPa', '标准大气压': 'atm',
  '牛顿': 'N', '库': 'C', '库仑': 'C', '法拉': 'F', '微法': 'uF',
  '特斯拉': 'T', '韦伯': 'Wb', '亨利': 'H',
  '焦每千克': 'J/kg', '千焦每千克': 'kJ/kg',
  '瓦每米每开': 'W/(m·K)', '焦每千克每开': 'J/(kg·K)',
};

/** 去掉空白与常见排版差异 */
function normUnit(u) {
  if (u == null) return '';
  let s = String(u).trim();
  if (!s) return '';
  s = s.replace(/\s+/g, '');
  if (ALIAS[s]) return ALIAS[s];
  return s;
}

/** 取单位记录（找不到返回 null） */
export function getUnit(name) {
  const n = normUnit(name);
  if (!n) return UNITS[''];
  return UNITS[n] || null;
}

/** 两个单位名是否表示同一个物理量（量纲相同） */
export function sameKind(a, b) {
  const ua = getUnit(a);
  const ub = getUnit(b);
  if (!ua || !ub) return false;
  return dimEq(ua.d, ub.d);
}

/** 把带单位数值换成 SI 基准：{ value, unit } → SI 数值 */
export function toSI(value, unit) {
  const u = getUnit(unit);
  if (!u) throw new Error('未知单位：' + unit + '（可用单位见 UNITS 表）');
  const v = Number(value);
  if (!Number.isFinite(v)) throw new Error('toSI 收到非数值：' + value);
  if (unit === 'degC') return v + 273.15;
  if (unit === 'degF') return (v - 32) * 5 / 9 + 273.15;
  return v * u.k;
}

/** 把 SI 数值换回目标单位 */
export function fromSI(siValue, unit) {
  const u = getUnit(unit);
  if (unit === 'degC') return siValue - 273.15;
  if (unit === 'degF') return (siValue - 273.15) * 9 / 5 + 32;
  if (!u) throw new Error('未知单位：' + unit);
  return siValue / u.k;
}

/** 单位换算：unitConvert(1, 'km', 'm') → 1000 */
export function unitConvert(value, from, to) {
  if (from == null) from = '';
  if (to == null) to = '';
  const uf = getUnit(from);
  const ut = getUnit(to);
  if (!uf) throw new Error('unitConvert 未知单位：' + from);
  if (!ut) throw new Error('unitConvert 未知单位：' + to);
  if (!dimEq(uf.d, ut.d)) {
    throw new Error('unitConvert 量纲不一致：' + from + ' (' + dimToString(uf.d) + ') 不能换成 ' + to + ' (' + dimToString(ut.d) + ')');
  }
  const si = toSI(value, from);
  return fromSI(si, to);
}

/** 两个单位能否相乘/相除（同量纲则可加；不同则不可）——供 derive 做量纲推演 */
export function canCombine(a, b) {
  const ua = getUnit(a);
  const ub = getUnit(b);
  if (!ua || !ub) return false;
  return true;
}

/** 单位相乘的量纲 */
export function unitMul(a, b) {
  const ua = getUnit(a);
  const ub = getUnit(b);
  if (!ua || !ub) throw new Error('unitMul 未知单位：' + (ua ? b : a));
  return dimAdd(ua.d, ub.d);
}

/** 单位相除的量纲 */
export function unitDiv(a, b) {
  const ua = getUnit(a);
  const ub = getUnit(b);
  if (!ua || !ub) throw new Error('unitDiv 未知单位：' + (ua ? b : a));
  return dimSub(ua.d, ub.d);
}

/** 量纲向量 → 表内最匹配的单位名（用于 derive 推出量选显示单位） */
export function unitForDim(d) {
  // 优先返回短名、常见名
  const preferred = ['m', 'kg', 's', 'A', 'K', 'N', 'J', 'W', 'Pa', 'V', 'Ω', 'C', 'F', 'T', 'Hz', 'm/s', 'm/s^2', 'J/(kg·K)', 'W/(m·K)', 'J/kg', 'W/m^2'];
  for (const name of preferred) {
    const u = UNITS[name];
    if (u && dimEq(u.d, d)) return name;
  }
  for (const name of Object.keys(UNITS)) {
    const u = UNITS[name];
    if (u && dimEq(u.d, d)) return name;
  }
  return '';
}

/** 量纲向量里是否全是 0 */
export function isDimensionless(d) {
  return dimEq(d, DIMLESS);
}
