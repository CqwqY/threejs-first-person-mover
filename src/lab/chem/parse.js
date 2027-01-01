// 化学式解析 · 原子量表 · 摩尔质量
// ---------------------------------------------------------------------------
// 纯函数模块：不依赖 Three.js / DOM。供 balance.js / thermo.js / feasibility.js 共用。
// 支持的语法：
//   元素符号      H2O、NaCl
//   嵌套括号      Fe2(SO4)3、Ca(OH)2、K4[Fe(CN)6]（圆括号与方括号等价）
//   结晶水合物    CuSO4·5H2O（中点 · / . / * 三种分隔符等价）
//   离子电荷      SO4^2-、NH4^+、Fe^3+、Ca^2+（也接受 Fe+3 / SO4-2 的旧写法）
// ---------------------------------------------------------------------------

// 原子质量表（g/mol，IUPAC 2021 常用值，保留到小数点后 3~5 位；前 36 号 + I/Pb/Ag/Ba/Sn/Hg/U 等）
// 本模块内嵌此表，不 import data.js，避免与其他 agent 并行写文件时冲突。
const ATOMIC_MASS = {
  H: 1.008,
  He: 4.003,
  Li: 6.94,
  Be: 9.012,
  B: 10.81,
  C: 12.011,
  N: 14.007,
  O: 15.999,
  F: 18.998,
  Ne: 20.180,
  Na: 22.990,
  Mg: 24.305,
  Al: 26.982,
  Si: 28.085,
  P: 30.974,
  S: 32.065,
  Cl: 35.45,
  Ar: 39.948,
  K: 39.098,
  Ca: 40.078,
  Sc: 44.956,
  Ti: 47.867,
  V: 50.942,
  Cr: 51.996,
  Mn: 54.938,
  Fe: 55.845,
  Co: 58.933,
  Ni: 58.693,
  Cu: 63.546,
  Zn: 65.38,
  Ga: 69.723,
  Ge: 72.630,
  As: 74.922,
  Se: 78.971,
  Br: 79.904,
  Kr: 83.798,
  Rb: 85.468,
  Sr: 87.62,
  Y: 88.906,
  Zr: 91.224,
  Nb: 92.906,
  Mo: 95.95,
  Tc: 98.0,
  Ru: 101.07,
  Rh: 102.91,
  Pd: 106.42,
  Ag: 107.868,
  Cd: 112.414,
  In: 114.818,
  Sn: 118.710,
  Sb: 121.760,
  Te: 127.60,
  I: 126.904,
  Xe: 131.293,
  Cs: 132.905,
  Ba: 137.327,
  La: 138.905,
  Ce: 140.116,
  Pr: 140.908,
  Nd: 144.242,
  Pm: 145.0,
  Sm: 150.36,
  Eu: 151.964,
  Gd: 157.25,
  Tb: 158.925,
  Dy: 162.500,
  Ho: 164.930,
  Er: 167.259,
  Tm: 168.934,
  Yb: 173.045,
  Lu: 174.967,
  Hf: 178.49,
  Ta: 180.948,
  W: 183.84,
  Re: 186.207,
  Os: 190.23,
  Ir: 192.217,
  Pt: 195.084,
  Au: 196.967,
  Hg: 200.592,
  Tl: 204.38,
  Pb: 207.2,
  Bi: 208.980,
  Th: 232.038,
  U: 238.029,
};

// 元素符号白名单（= 原子质量表的键），解析时用于判断"这个大写开头的是不是元素"
const KNOWN_ELEMENTS = new Set(Object.keys(ATOMIC_MASS));

/**
 * 解析化学式 → 元素计量数。
 * @param {string} str 化学式，可含括号、结晶水、中点分隔符
 * @returns {Formula} 元素 → 原子个数（整数；水合物的前缀系数按整体相乘）
 */
export function parseFormula(str) {
  const s = String(str ?? '').replace(/\s+/g, '');
  if (!s) {
    throw new Error('parseFormula: 空化学式');
  }
  const pos = { i: 0 };
  const total = {};
  // 顶层由若干片段组成，片段之间用 · / . / * 分隔（如 CuSO4·5H2O）。
  // 每个片段 = [可选整数前缀系数] + 若干「基团 + 下标」；前缀系数对整个片段相乘。
  while (pos.i < s.length) {
    if (isHydrateSeparator(s[pos.i])) {
      pos.i += 1;
      continue;
    }
    const prefix = parseNumber(s, pos);
    const mult = prefix === null ? 1 : prefix;
    const seg = {};
    let segHasContent = false;
    // 读到分隔符或字符串结尾为止，把这个片段里所有基团累加进 seg
    while (pos.i < s.length && !isHydrateSeparator(s[pos.i])) {
      const g = parseGroup(s, pos, 0);
      const n = parseNumber(s, pos);
      addInto(seg, g, n === null ? 1 : n);
      segHasContent = true;
    }
    if (!segHasContent) {
      throw new Error(`parseFormula: 位置 ${pos.i} 出现多余的前缀系数`);
    }
    addInto(total, seg, mult);
  }
  if (Object.keys(total).length === 0) {
    throw new Error(`parseFormula: 无法从 "${str}" 解析出任何元素`);
  }
  return total;
}

/** 是否为水合物分隔符（中点 ·、英文句点 .、星号 *） */
function isHydrateSeparator(ch) {
  return ch === '\u00b7' || ch === '.' || ch === '*';
}

/**
 * 递归解析一个"基团"：若当前字符为开括号则解析括号内并要求闭合，否则读一个元素符号。
 * @param {string} s 完整字符串
 * @param {{i:number}} pos 游标
 * @param {number} depth 嵌套深度，防止无限递归
 * @returns {Formula}
 */
function parseGroup(s, pos, depth) {
  if (depth > 8) {
    throw new Error('parseFormula: 括号嵌套过深');
  }
  const ch = s[pos.i];
  if (ch === '(' || ch === '[' || ch === '{') {
    const open = ch;
    const close = matchingClose(open);
    pos.i += 1;
    const acc = {};
    while (pos.i < s.length && s[pos.i] !== close) {
      if (isHydrateSeparator(s[pos.i])) {
        // 括号内不允许出现水合物分隔符，直接报错避免静默错配
        throw new Error(`parseFormula: 括号内出现非法分隔符 "${s[pos.i]}"`);
      }
      const g = parseGroup(s, pos, depth + 1);
      const n = parseNumber(s, pos);
      addInto(acc, g, n === null ? 1 : n);
    }
    if (s[pos.i] !== close) {
      throw new Error(`parseFormula: 缺少与 "${open}" 配对的右括号`);
    }
    pos.i += 1;
    return acc;
  }
  // 元素符号：大写字母 + 可选小写字母
  const m = /^[A-Z][a-z]?/.exec(s.slice(pos.i));
  if (!m) {
    throw new Error(`parseFormula: 位置 ${pos.i} 出现非法字符 "${ch}"`);
  }
  const sym = m[0];
  // 若两字母组合不是元素，而首字母是元素（如 "Co" 不存在时退回 "C"），做一次回退
  let el = sym;
  if (!KNOWN_ELEMENTS.has(el) && el.length === 2 && KNOWN_ELEMENTS.has(el[0])) {
    el = el[0];
  }
  if (!KNOWN_ELEMENTS.has(el)) {
    throw new Error(`parseFormula: 未知元素 "${el}"`);
  }
  pos.i += el.length;
  return { [el]: 1 };
}

/** 括号配对表 */
function matchingClose(open) {
  if (open === '(') return ')';
  if (open === '[') return ']';
  return '}';
}

/**
 * 读取紧跟其后的整数下标（允许前导数字如 5H2O），没有则返回 null。
 * @returns {number|null}
 */
function parseNumber(s, pos) {
  const m = /^\d+/.exec(s.slice(pos.i));
  if (!m) return null;
  pos.i += m[0].length;
  const v = parseInt(m[0], 10);
  if (!Number.isFinite(v) || v <= 0) {
    throw new Error(`parseFormula: 非法下标 "${m[0]}"`);
  }
  return v;
}

/** 把 src 的每个元素乘以 factor 后累加进 dst（就地修改 dst） */
function addInto(dst, src, factor) {
  for (const k of Object.keys(src)) {
    dst[k] = (dst[k] || 0) + src[k] * factor;
  }
}

/**
 * 解析物种（带电荷的化学式）→ Species。
 * 电荷写法：`SO4^2-`、`NH4^+`、`Fe^3+`；兼容 `Ca^2+`/`Ca+2`/`SO4-2`。
 * @param {string} str
 * @returns {Species}
 */
export function parseSpecies(str) {
  const raw = String(str ?? '').trim();
  if (!raw) {
    throw new Error('parseSpecies: 空物种');
  }
  // 拆出电荷部分：^ 后面可跟 数字+符号 或 符号+数字 或 仅符号
  let body = raw;
  let charge = 0;
  const caret = raw.lastIndexOf('^');
  const tail = caret >= 0 ? raw.slice(caret + 1) : '';
  if (caret >= 0 && tail.length > 0) {
    body = raw.slice(0, caret);
    charge = parseChargeTail(tail);
  } else {
    // 兼容无 ^ 的旧写法：Fe+3、SO4-2 —— 要求末尾是 + 或 - 加可选数字
    const m2 = /^(.*?)([+-])(\d*)$/.exec(raw);
    if (m2 && m2[1].length > 0) {
      body = m2[1];
      const mag = m2[3] ? parseInt(m2[3], 10) : 1;
      charge = (m2[2] === '-' ? -1 : 1) * mag;
    }
  }
  if (!body) {
    throw new Error(`parseSpecies: 缺少化学式主体 "${str}"`);
  }
  const atoms = parseFormula(body);
  const mw = molarMass(atoms);
  return { formula: raw, charge, atoms, mw };
}

/**
 * 解析电荷尾部，如 "2-"、"+", "3+"、"+3"、"-2"。
 * @param {string} tail
 * @returns {number}
 */
function parseChargeTail(tail) {
  const t = tail.replace(/\s+/g, '');
  if (!t) return 0;
  let sign = 1;
  let mag = 1;
  if (/^[+-]/.test(t)) {
    sign = t[0] === '-' ? -1 : 1;
    const rest = t.slice(1);
    mag = rest ? parseInt(rest, 10) : 1;
  } else if (/[+-]$/.test(t)) {
    sign = t[t.length - 1] === '-' ? -1 : 1;
    const rest = t.slice(0, -1);
    mag = rest ? parseInt(rest, 10) : 1;
  } else {
    throw new Error(`parseSpecies: 非法电荷写法 "^${tail}"`);
  }
  return sign * mag;
}

/**
 * 由元素计量数计算摩尔质量（g/mol），结果保留 2 位小数。
 * @param {Formula} atoms
 * @returns {number}
 */
export function molarMass(atoms) {
  let sum = 0;
  for (const el of Object.keys(atoms)) {
    const m = ATOMIC_MASS[el];
    if (m === undefined) {
      throw new Error(`molarMass: 原子量表缺少元素 "${el}"`);
    }
    sum += m * atoms[el];
  }
  return Math.round(sum * 100) / 100;
}

/**
 * 原子质量查询（供其他模块使用）。
 * @param {string} symbol
 * @returns {number|undefined}
 */
export function atomicMass(symbol) {
  return ATOMIC_MASS[symbol];
}

/** 导出全部已知元素符号（只读数组） */
export function knownElements() {
  return Object.keys(ATOMIC_MASS);
}
