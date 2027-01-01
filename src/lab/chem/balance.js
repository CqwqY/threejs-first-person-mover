// 化学方程式配平 · 氧化数推导
// ---------------------------------------------------------------------------
// 纯函数模块：不依赖 Three.js / DOM。
// 两级策略：
//   1. redox   —— 氧化还原电子守恒法：算氧化数变化 → 找氧化剂/还原剂 → 按得失电子配平 → 元素守恒校验
//   2. algebra —— 代数法兜底：构造「元素 × 物质」矩阵 → 求零空间 → 通分取最小正整数
// 配平失败返回 { balanced:false, method:'none', reactants:[], products:[] }
// ---------------------------------------------------------------------------

import { parseSpecies } from './parse.js';

// ---- 氧化数规则表 ---------------------------------------------------------
// 规则优先级（从高到低）：
//   R1 单质（分子只含一种元素）→ 0
//   R2 F → -1（永远）
//   R3 O → -2；但在过氧化物（O-O 单键，如 H2O2、Na2O2）中为 -1
//   R4 H → +1；但在金属氢化物（NaH、CaH2、LiAlH4 等）中为 -1
//   R5 碱金属(Li/Na/K/Rb/Cs) → +1；碱土金属(Be/Mg/Ca/Sr/Ba) → +2
//   R6 卤素(Cl/Br/I)在非单质中 → -1（除非与 O/F 同在，如 ClO⁻ 中 Cl 为正价，此时由电荷守恒反推）
//   R7 其余元素（C、N、S、过渡金属等）→ 由「各元素氧化数之和 = 物种净电荷」反推
// 反推时若有两个未知元素，采用"常见氧化数优先"的候选表逐一试探，取能同时满足电荷与常见值的一组。
// 过渡金属常见值（用于单组分未知时的优先候选）：
//   Mn:+2,+4,+7  Fe:+2,+3  Cu:+1,+2  Cr:+3,+6  Co:+2,+3  Ni:+2  Ag:+1  Zn:+2  Hg:+1,+2  Sn:+2,+4  Pb:+2,+4
//   V:+2,+3,+5  Ti:+3,+4  Au:+1,+3  Pt:+2,+4  Ce:+3,+4  Cl 在含氧化合物中:+1,+3,+5,+7  S:+4,+6  N:-3,+2,+4,+5  C:+2,+4
const FIXED_OX = {
  F: [-1],
  Li: [1], Na: [1], K: [1], Rb: [1], Cs: [1],
  Be: [2], Mg: [2], Ca: [2], Sr: [2], Ba: [2],
  Al: [3],
};
const HALOGENS = new Set(['Cl', 'Br', 'I']);
const ALKALI = new Set(['Li', 'Na', 'K', 'Rb', 'Cs']);
const ALKALINE_EARTH = new Set(['Be', 'Mg', 'Ca', 'Sr', 'Ba']);
const METALS_HYDRIDE = new Set([...ALKALI, ...ALKALINE_EARTH, 'Al', 'Li']);
const TRANSITION_CANDIDATES = {
  Mn: [2, 4, 7], Fe: [2, 3], Cu: [1, 2], Cr: [3, 6], Co: [2, 3], Ni: [2],
  Ag: [1], Zn: [2], Hg: [1, 2], Sn: [2, 4], Pb: [2, 4], V: [2, 3, 5],
  Ti: [3, 4], Au: [1, 3], Pt: [2, 4], Ce: [3, 4], Cd: [2],
};
// 非金属常见氧化数（当它不是唯一未知时的候选顺序）
const NONMETAL_CANDIDATES = {
  C: [4, 2, 0, -4, -2],
  N: [-3, 3, 2, 4, 5, 0],
  S: [-2, 4, 6, 0, 2],
  P: [-3, 3, 5, 0],
  Cl: [-1, 1, 3, 5, 7, 0],
  Br: [-1, 1, 3, 5, 7, 0],
  I: [-1, 1, 3, 5, 7, 0],
  Si: [4, -4, 0],
  B: [3, -3, 0],
  H: [1, -1, 0],
  O: [-2, -1, 0],
  As: [-3, 3, 5, 0],
  Se: [-2, 4, 6, 0],
};

/**
 * 判断一个物种是否为单质（分子只含一种元素，且电荷为 0）。
 * @param {Species} sp
 * @returns {boolean}
 */
function isElemental(sp) {
  return sp.charge === 0 && Object.keys(sp.atoms).length === 1;
}

/**
 * 判断 O 是否以过氧化物形式存在（物种含 O、H 或碱金属，且 O 数 ≥ 2 且没有其他能"夺取"O 的元素）。
 * 简化判据：物种只由 {H, O} 或 {碱金属/碱土金属, O} 组成，且 O 的个数 > 阳离子正常价态所需。
 * 如 H2O2（H2 O2 → 若 O 为 -2 则需 H 为 +2，不是常见值 → 判为过氧化物）；Na2O2（Na 为 +1，2 个 O 需 -1）。
 * @param {Species} sp
 * @returns {boolean}
 */
function isPeroxide(sp) {
  const els = Object.keys(sp.atoms);
  if (!els.includes('O')) return false;
  const others = els.filter((e) => e !== 'O');
  if (others.length === 0) return false;
  // 只允许 H / 碱金属 / 碱土金属 与 O 组成的过氧化物
  const allowed = others.every((e) => e === 'H' || ALKALI.has(e) || ALKALINE_EARTH.has(e));
  if (!allowed) return false;
  // 计算"若 O 为 -2"时阳离子总正电荷需求 vs 实际可提供的电荷
  let positive = 0;
  for (const e of others) {
    if (e === 'H') positive += sp.atoms[e] * 1;
    else if (ALKALI.has(e)) positive += sp.atoms[e] * 1;
    else if (ALKALINE_EARTH.has(e)) positive += sp.atoms[e] * 2;
  }
  const oCount = sp.atoms.O;
  // 正电荷总量若恰好等于 O 数（即每个 O 平摊 -1），判为过氧化物
  return oCount > 0 && positive === oCount && oCount * 2 !== positive;
}

/**
 * 判断 H 是否以金属氢化物形式存在（物种只含金属元素 + H，没有 O/N/F/Cl 等电负性大的元素）。
 * @param {Species} sp
 * @returns {boolean}
 */
function isMetalHydride(sp) {
  const els = Object.keys(sp.atoms);
  if (!els.includes('H')) return false;
  const others = els.filter((e) => e !== 'H');
  if (others.length === 0) return false;
  const electroneg = new Set(['O', 'N', 'F', 'Cl', 'Br', 'I', 'S', 'Se', 'C', 'P', 'Si', 'B']);
  // 若含任何电负性较大的非金属，则 H 视为 +1
  if (others.some((e) => electroneg.has(e))) return false;
  return others.every((e) => METALS_HYDRIDE.has(e));
}

/**
 * 推导单个物种中每个元素的氧化数。
 * 返回 { el: ox } 映射；推导失败返回 null。
 * @param {Species} sp
 * @returns {{ [el:string]: number } | null}
 */
export function oxidationNumbers(sp) {
  const els = Object.keys(sp.atoms);
  const result = {};
  if (isElemental(sp)) {
    for (const e of els) result[e] = 0;
    return result;
  }
  const unknown = [];
  for (const e of els) {
    if (FIXED_OX[e]) {
      result[e] = FIXED_OX[e][0];
    } else if (e === 'O') {
      result[e] = isPeroxide(sp) ? -1 : -2;
    } else if (e === 'H') {
      result[e] = isMetalHydride(sp) ? -1 : 1;
    } else if (HALOGENS.has(e)) {
      // 卤素：若物种中同时含 O 或 F，则卤素为正价（由电荷守恒反推），否则 -1
      if (els.includes('O') || els.includes('F')) {
        unknown.push(e);
      } else {
        result[e] = -1;
      }
    } else {
      unknown.push(e);
    }
  }
  // 没有未知元素：直接校验电荷守恒
  if (unknown.length === 0) {
    return checkCharge(sp, result) ? result : null;
  }
  // 只有一个未知：由电荷守恒直接解出
  if (unknown.length === 1) {
    const el = unknown[0];
    const fixedSum = weightedSum(sp, result);
    const n = sp.atoms[el];
    const ox = (sp.charge - fixedSum) / n;
    result[el] = ox;
    return Number.isFinite(ox) && Math.abs(ox * 2 - Math.round(ox * 2)) < 1e-9 ? result : null;
  }
  // 多个未知：用候选表做笛卡尔积搜索，要求电荷守恒且值在候选表内
  const cands = unknown.map((e) => {
    const list = TRANSITION_CANDIDATES[e] || NONMETAL_CANDIDATES[e];
    if (!list) return null;
    return list;
  });
  if (cands.some((c) => c === null)) return null;
  const best = searchCandidates(sp, result, unknown, cands, 0);
  return best;
}

/** 加权求和：Σ n_el × ox_el（只算 result 里已有的元素） */
function weightedSum(sp, result) {
  let s = 0;
  for (const e of Object.keys(result)) {
    s += (sp.atoms[e] || 0) * result[e];
  }
  return s;
}

/** 电荷守恒校验：Σ n × ox = charge */
function checkCharge(sp, ox) {
  return Math.abs(weightedSum(sp, ox) - sp.charge) < 1e-6;
}

/**
 * 递归枚举未知元素的候选氧化数，找到满足电荷守恒的第一组。
 * @returns {{ [el:string]: number } | null}
 */
function searchCandidates(sp, base, unknown, cands, idx) {
  if (idx === unknown.length) {
    return checkCharge(sp, base) ? { ...base } : null;
  }
  const el = unknown[idx];
  for (const v of cands[idx]) {
    base[el] = v;
    const r = searchCandidates(sp, base, unknown, cands, idx + 1);
    if (r) return r;
  }
  delete base[el];
  return null;
}

// ---- 主入口 --------------------------------------------------------------

/**
 * 配平化学方程式。系数顺序与入参一致。
 * 先试氧化还原电子守恒法，失败则用代数法（零空间）兜底。
 * @param {string[]} reactants 反应物化学式数组
 * @param {string[]} products  生成物化学式数组
 * @returns {Reaction}
 */
export function balance(reactants, products) {
  const empty = { balanced: false, method: 'none', reactants: [], products: [] };
  if (!Array.isArray(reactants) || !Array.isArray(products) || reactants.length === 0 || products.length === 0) {
    return empty;
  }
  let rSp;
  let pSp;
  try {
    rSp = reactants.map(parseSpecies);
    pSp = products.map(parseSpecies);
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return empty;
  }
  const nR = rSp.length;
  const rd = balanceRedox(rSp, pSp);
  if (rd) {
    return buildReaction(rSp, pSp, rd, nR, 'redox');
  }
  const al = balanceAlgebra(rSp, pSp);
  if (al) {
    return buildReaction(rSp, pSp, al, nR, 'algebra');
  }
  return empty;
}

/** 由系数数组构造 Reaction 结构 */
function buildReaction(rSp, pSp, coefs, nR, method) {
  return {
    balanced: true,
    method,
    reactants: rSp.map((sp, i) => ({ sp, coef: coefs[i] })),
    products: pSp.map((sp, i) => ({ sp, coef: coefs[nR + i] })),
  };
}

// ---- 策略 1：氧化还原电子守恒法 --------------------------------------------

/**
 * 氧化还原电子守恒配平。返回全体系系数数组（反应物在前、生成物在后），失败返回 null。
 * @param {Species[]} rSp
 * @param {Species[]} pSp
 * @returns {number[]|null}
 */
function balanceRedox(rSp, pSp) {
  const rOx = rSp.map(oxidationNumbers);
  const pOx = pSp.map(oxidationNumbers);
  if (rOx.some((x) => x === null) || pOx.some((x) => x === null)) return null;

  // 电子守恒法：对每个物种算"每 1 个物种转移的电子数" e_k（正 = 失电子/被氧化）。
  // 对元素 el：设本侧该物种的氧化数为 o，对侧出现的氧化数集合为 S。
  //   - 若 S 中存在与 o 不同的值，则取其中绝对值差最小者 o' 作为"该元素在反应后的氧化数"，
  //     该物种对该元素贡献 Δ = n_el × (o - o')；只有真正变价的物种才会得到非零 Δ。
  //   - 若 S 中所有值都与 o 相同，说明该元素未变价，Δ = 0。
  // 这样即使同一元素在对侧有多个氧化数（如 KMnO4 + HCl 中 Cl 有 -1 和 0），
  // 也能只让"变价的那部分"产生电子转移，未变价的部分 Δ = 0，由元素守恒定系数。
  const els = collectElements(rSp, pSp);
  const n = rSp.length + pSp.length;
  const nR = rSp.length;
  const sideValues = (list, oxList, el) => {
    const vals = new Set();
    for (let i = 0; i < list.length; i++) {
      if (list[i].atoms[el]) vals.add(oxList[i][el]);
    }
    return [...vals];
  };
  // 取集合中与 o 不同的值里 |v-o| 最小者；没有则返回 null
  const pickChanged = (vals, o) => {
    let best = null;
    for (const v of vals) {
      if (Math.abs(v - o) < 1e-9) continue;
      if (best === null || Math.abs(v - o) < Math.abs(best - o)) best = v;
    }
    return best;
  };
  const elec = new Array(n).fill(0);
  let anyChange = false;
  for (const el of els) {
    const rv = sideValues(rSp, rOx, el);
    const pv = sideValues(pSp, pOx, el);
    if (rv.length === 0 || pv.length === 0) continue;
    for (let i = 0; i < nR; i++) {
      const c = rSp[i].atoms[el] || 0;
      if (!c) continue;
      const target = pickChanged(pv, rOx[i][el]);
      if (target === null) continue;
      elec[i] += c * (target - rOx[i][el]); // 反应物侧：n × (反应后 - 反应前)，正 = 失电子
      anyChange = true;
    }
    for (let j = 0; j < pSp.length; j++) {
      const c = pSp[j].atoms[el] || 0;
      if (!c) continue;
      const target = pickChanged(rv, pOx[j][el]);
      if (target === null) continue;
      elec[nR + j] += c * (pOx[j][el] - target); // 产物侧：n × (反应后 - 反应前) = n × (自身 - 反应物侧值)
      anyChange = true;
    }
  }
  if (!anyChange) return null;

  const donors = [];
  const acceptors = [];
  for (let k = 0; k < n; k++) {
    if (elec[k] > 1e-9) donors.push(k);
    else if (elec[k] < -1e-9) acceptors.push(k);
  }
  if (donors.length === 0 || acceptors.length === 0) return null;

  // 对每一对（失电子方, 得电子方）：按得失电子数的最小公倍数定这两个系数，再用元素守恒解其余
  for (const d of donors) {
    for (const a of acceptors) {
      if (d === a) continue;
      const lost = Math.abs(elec[d]);
      const gained = Math.abs(elec[a]);
      if (lost < 1e-9 || gained < 1e-9) continue;
      const li = Math.round(lost);
      const gi = Math.round(gained);
      if (Math.abs(lost - li) > 1e-6 || Math.abs(gained - gi) > 1e-6) continue;
      const g = gcd(li, gi);
      if (!g) continue;
      const c = new Array(n).fill(0);
      c[d] = gi / g;
      c[a] = li / g;
      if (c[d] <= 0 || c[a] <= 0) continue;
      const solved = solveRemaining(rSp, pSp, c, nR);
      if (solved && isConsistent(rSp, pSp, solved)) {
        return normalize(solved);
      }
    }
  }
  return null;
}

// ---- 策略 2：代数法（零空间） ---------------------------------------------

/**
 * 代数法配平：构造元素 × 物质矩阵，求零空间，通分取最小正整数。
 * @returns {number[]|null}
 */
function balanceAlgebra(rSp, pSp) {
  const n = rSp.length + pSp.length;
  const els = collectElements(rSp, pSp);
  // 矩阵行 = 元素，列 = 物质；反应物系数为正，生成物系数为负
  const rows = els.map((e) => {
    const row = new Array(n).fill(0);
    for (let i = 0; i < rSp.length; i++) row[i] = rSp[i].atoms[e] || 0;
    for (let j = 0; j < pSp.length; j++) row[rSp.length + j] = -(pSp[j].atoms[e] || 0);
    return row;
  });
  // 电荷守恒也作为一行
  const chargeRow = new Array(n).fill(0);
  for (let i = 0; i < rSp.length; i++) chargeRow[i] = rSp[i].charge;
  for (let j = 0; j < pSp.length; j++) chargeRow[rSp.length + j] = -pSp[j].charge;
  if (chargeRow.some((v) => v !== 0)) rows.push(chargeRow);
  const ns = nullSpace(rows, n);
  if (!ns) return null;
  const vec = ns;
  const ints = toSmallestIntegers(vec);
  if (!ints) return null;
  // 要求全部系数 > 0
  if (ints.some((v) => v <= 0)) {
    // 尝试取反
    const neg = ints.map((v) => -v);
    if (neg.every((v) => v > 0)) return neg;
    return null;
  }
  return ints;
}

function collectElements(rSp, pSp) {
  const set = new Set();
  for (const sp of [...rSp, ...pSp]) {
    for (const e of Object.keys(sp.atoms)) set.add(e);
  }
  return [...set];
}

/**
 * 高斯消元求零空间（有理数运算用 BigInt 分数保证精确）。
 * 返回一个基向量（若零空间维数 > 1，返回第一列自由变量对应的基向量）。
 * 这里采用浮点高斯消元 + 后续通分，对教学规模的矩阵足够精确。
 * @param {number[][]} rows
 * @param {number} n 变量数
 * @returns {number[]|null}
 */
function nullSpace(rows, n) {
  const m = rows.length;
  const A = rows.map((r) => r.slice());
  const pivots = [];
  let row = 0;
  for (let col = 0; col < n && row < m; col++) {
    let sel = -1;
    let best = 0;
    for (let i = row; i < m; i++) {
      const v = Math.abs(A[i][col]);
      if (v > best) {
        best = v;
        sel = i;
      }
    }
    if (sel < 0 || best < 1e-12) continue;
    [A[row], A[sel]] = [A[sel], A[row]];
    const pv = A[row][col];
    for (let c = col; c < n; c++) A[row][c] /= pv;
    for (let i = 0; i < m; i++) {
      if (i === row) continue;
      const f = A[i][col];
      if (Math.abs(f) < 1e-12) continue;
      for (let c = col; c < n; c++) A[i][c] -= f * A[row][c];
    }
    pivots.push(col);
    row += 1;
  }
  if (row === n) return null; // 只有零解
  // 找第一个自由列
  const free = [];
  for (let c = 0; c < n; c++) {
    if (!pivots.includes(c)) free.push(c);
  }
  if (free.length === 0) return null;
  const f0 = free[0];
  const x = new Array(n).fill(0);
  x[f0] = 1;
  for (let i = 0; i < pivots.length; i++) {
    x[pivots[i]] = -A[i][f0];
  }
  // 若该基向量全为 0 或含 0 系数（会导致某物质系数为 0，不合理），尝试其他自由列
  if (x.some((v) => Math.abs(v) < 1e-9)) {
    for (const f of free) {
      if (f === f0) continue;
      const y = new Array(n).fill(0);
      y[f] = 1;
      for (let i = 0; i < pivots.length; i++) y[pivots[i]] = -A[i][f];
      if (y.every((v) => Math.abs(v) > 1e-9)) return y;
    }
  }
  return x;
}

/**
 * 把浮点向量通分为最小正整数（各分量同乘最小公倍数分母后除以最大公约数）。
 * @returns {number[]|null}
 */
function toSmallestIntegers(vec) {
  // 先用有理数近似：每个分量乘以 1..2000 的整数，找到能让所有分量接近整数的分母
  let best = null;
  for (let den = 1; den <= 2000; den++) {
    const scaled = vec.map((v) => v * den);
    const ok = scaled.every((v) => Math.abs(v - Math.round(v)) < 1e-7 * Math.max(1, Math.abs(v)));
    if (ok) {
      best = scaled.map((v) => Math.round(v));
      break;
    }
  }
  if (!best) return null;
  const g = best.reduce((acc, v) => gcd(acc, Math.abs(v)));
  if (g === 0) return null;
  return best.map((v) => v / g);
}

function gcd(a, b) {
  a = Math.abs(Math.round(a));
  b = Math.abs(Math.round(b));
  while (b) {
    [a, b] = [b, a % b];
  }
  return a;
}

// ---- 通用工具 --------------------------------------------------------------

/**
 * 已知部分系数，用元素守恒 + 电荷守恒解出剩余系数。
 * @param {Species[]} rSp
 * @param {Species[]} pSp
 * @param {number[]} c 长度 = 物种总数；已知系数填具体值，未知填 0
 * @param {number} nR 反应物个数
 * @returns {number[]|null} 全部系数（含已知），失败返回 null
 */
function solveRemaining(rSp, pSp, c, nR) {
  const fixed = [];
  const unknown = [];
  for (let i = 0; i < c.length; i++) {
    if (c[i] > 0) fixed.push(i);
    else unknown.push(i);
  }
  if (unknown.length === 0) {
    return isConsistent(rSp, pSp, c) ? c.slice() : null;
  }
  // 方程：Σ_unknown coef × count = -Σ_fixed coef × count
  const els = collectElements(rSp, pSp);
  const rows = [];
  for (const e of els) {
    const row = new Array(unknown.length + 1).fill(0);
    let rhs = 0;
    for (const i of fixed) rhs -= c[i] * countOf(rSp, pSp, i, e, nR);
    for (let k = 0; k < unknown.length; k++) {
      row[k] = countOf(rSp, pSp, unknown[k], e, nR);
    }
    row[unknown.length] = rhs;
    rows.push(row);
  }
  const crow = new Array(unknown.length + 1).fill(0);
  let crhs = 0;
  for (const i of fixed) crhs -= c[i] * chargeOf(rSp, pSp, i, nR);
  for (let k = 0; k < unknown.length; k++) {
    crow[k] = chargeOf(rSp, pSp, unknown[k], nR);
  }
  crow[unknown.length] = crhs;
  rows.push(crow);
  const sol = solveLinear(rows, unknown.length);
  if (!sol) return null;
  const out = c.slice();
  for (let k = 0; k < unknown.length; k++) out[unknown[k]] = sol[k];
  return out;
}

/** 物种 idx 在元素 e 下的带符号计量数（反应物正，生成物负） */
function countOf(rSp, pSp, idx, e, nR) {
  if (idx < nR) return rSp[idx].atoms[e] || 0;
  return -(pSp[idx - nR].atoms[e] || 0);
}

function chargeOf(rSp, pSp, idx, nR) {
  if (idx < nR) return rSp[idx].charge;
  return -pSp[idx - nR].charge;
}

/**
 * 解线性方程组 A x = b（A 为 rows 去掉最后一列，b 为最后一列），要求唯一解且全为正整数（允许分数后通分）。
 * @returns {number[]|null}
 */
function solveLinear(rows, n) {
  const A = rows.map((r) => r.slice());
  const m = A.length;
  const pivots = [];
  let row = 0;
  for (let col = 0; col < n && row < m; col++) {
    let sel = -1;
    let best = 0;
    for (let i = row; i < m; i++) {
      const v = Math.abs(A[i][col]);
      if (v > best) {
        best = v;
        sel = i;
      }
    }
    if (sel < 0 || best < 1e-12) continue;
    [A[row], A[sel]] = [A[sel], A[row]];
    const pv = A[row][col];
    for (let c = col; c <= n; c++) A[row][c] /= pv;
    for (let i = 0; i < m; i++) {
      if (i === row) continue;
      const f = A[i][col];
      if (Math.abs(f) < 1e-12) continue;
      for (let c = col; c <= n; c++) A[i][c] -= f * A[row][c];
    }
    pivots.push(col);
    row += 1;
  }
  // 检查 0 = 非零 的矛盾行
  for (let i = row; i < m; i++) {
    if (Math.abs(A[i][n]) > 1e-9) return null;
  }
  if (pivots.length < n) return null; // 解不唯一，放弃
  const x = new Array(n).fill(0);
  for (let i = 0; i < pivots.length; i++) x[pivots[i]] = A[i][n];
  return x;
}

/** 校验系数是否满足全部元素守恒与电荷守恒 */
function isConsistent(rSp, pSp, coefs) {
  const nR = rSp.length;
  const els = collectElements(rSp, pSp);
  for (const e of els) {
    let s = 0;
    for (let i = 0; i < coefs.length; i++) s += coefs[i] * countOf(rSp, pSp, i, e, nR);
    if (Math.abs(s) > 1e-6) return false;
  }
  let q = 0;
  for (let i = 0; i < coefs.length; i++) q += coefs[i] * chargeOf(rSp, pSp, i, nR);
  if (Math.abs(q) > 1e-6) return false;
  return coefs.every((v) => Number.isFinite(v) && v > 0 && Math.abs(v - Math.round(v)) < 1e-6);
}

/** 把系数通分为最小正整数 */
function normalize(coefs) {
  const ints = toSmallestIntegers(coefs);
  if (!ints) return null;
  if (ints.some((v) => v <= 0)) {
    const neg = ints.map((v) => -v);
    if (neg.every((v) => v > 0)) return neg;
    return null;
  }
  return ints;
}
