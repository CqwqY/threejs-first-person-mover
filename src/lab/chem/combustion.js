// 化学引擎 · 可燃气体燃烧/爆炸判定（纯函数模块，不依赖 Three.js / DOM）
// ---------------------------------------------------------------------------
// 真化学：火焰颜色随气体种类不同；混合气在爆炸极限内才会爆鸣，过浓在瓶口安静燃烧，
// 过稀则点不着。全部从气腔的摩尔组成算，不按「哪只容器」特判。
//
// 数据来源（中学化学 / 常用爆炸极限，体积分数）：
//   H2  空气 4.0%–75.0%   纯氧 4.0%–94.0%
//   CO  空气 12.5%–74.0%  纯氧 12.5%–94.0%
//   CH4 空气 5.0%–15.0%   纯氧 5.0%–61.0%
//   C2H2 空气 2.5%–81.0%  纯氧 2.5%–93.0%
//   C2H4 空气 2.7%–36.0%  纯氧 2.7%–80.0%
//   H2S 空气 4.3%–46.0%   纯氧 4.3%–60.0%
//   NH3 空气 15.0%–28.0%  纯氧 15.0%–79.0%
//   PH3 空气 1.8%–90.0%（极易自燃/爆燃）  纯氧 1.8%–95.0%

export const GAS_COMBUSTION = Object.freeze({
  H2: Object.freeze({
    name: '氢气', stoichO2: 0.5, heat: 242000,
    products: Object.freeze([{ formula: 'H2O', ratio: 1 }]),
    limitsAir: Object.freeze([0.04, 0.75]), limitsO2: Object.freeze([0.04, 0.94]),
    flame: Object.freeze({ color: 0x9fd8ff, inner: 0xdff4ff, css: '#9fd8ff', name: '淡蓝色火焰' }),
  }),
  CO: Object.freeze({
    name: '一氧化碳', stoichO2: 0.5, heat: 283000,
    products: Object.freeze([{ formula: 'CO2', ratio: 1 }]),
    limitsAir: Object.freeze([0.125, 0.74]), limitsO2: Object.freeze([0.125, 0.94]),
    flame: Object.freeze({ color: 0x7fb8ff, inner: 0xd6ecff, css: '#7fb8ff', name: '蓝色火焰' }),
  }),
  CH4: Object.freeze({
    name: '甲烷', stoichO2: 2, heat: 802000,
    products: Object.freeze([{ formula: 'CO2', ratio: 1 }, { formula: 'H2O', ratio: 2 }]),
    limitsAir: Object.freeze([0.05, 0.15]), limitsO2: Object.freeze([0.05, 0.61]),
    flame: Object.freeze({ color: 0x6fb4ff, inner: 0xd4ebff, css: '#6fb4ff', name: '淡蓝色火焰' }),
  }),
  C2H2: Object.freeze({
    name: '乙炔', stoichO2: 2.5, heat: 1300000,
    products: Object.freeze([{ formula: 'CO2', ratio: 2 }, { formula: 'H2O', ratio: 1 }]),
    limitsAir: Object.freeze([0.025, 0.81]), limitsO2: Object.freeze([0.025, 0.93]),
    flame: Object.freeze({ color: 0xffd27a, inner: 0xffffff, css: '#ffd27a', name: '明亮橙白色火焰（冒黑烟）' }),
    smoke: true,
  }),
  C2H4: Object.freeze({
    name: '乙烯', stoichO2: 3, heat: 1411000,
    products: Object.freeze([{ formula: 'CO2', ratio: 2 }, { formula: 'H2O', ratio: 2 }]),
    limitsAir: Object.freeze([0.027, 0.36]), limitsO2: Object.freeze([0.027, 0.80]),
    flame: Object.freeze({ color: 0xffbe5c, inner: 0xfff1d0, css: '#ffbe5c', name: '明亮橙黄色火焰' }),
  }),
  H2S: Object.freeze({
    name: '硫化氢', stoichO2: 1.5, heat: 518000,
    products: Object.freeze([{ formula: 'SO2', ratio: 1 }, { formula: 'H2O', ratio: 1 }]),
    limitsAir: Object.freeze([0.043, 0.46]), limitsO2: Object.freeze([0.043, 0.60]),
    flame: Object.freeze({ color: 0x9ecfff, inner: 0xe4f4ff, css: '#9ecfff', name: '淡蓝色火焰' }),
  }),
  NH3: Object.freeze({
    name: '氨气', stoichO2: 0.75, heat: 317000,
    products: Object.freeze([{ formula: 'N2', ratio: 0.5 }, { formula: 'H2O', ratio: 1.5 }]),
    limitsAir: Object.freeze([0.15, 0.28]), limitsO2: Object.freeze([0.15, 0.79]),
    flame: Object.freeze({ color: 0xa8e6b0, inner: 0xe8ffe9, css: '#a8e6b0', name: '淡绿色火焰' }),
  }),
  PH3: Object.freeze({
    name: '磷化氢', stoichO2: 2, heat: 950000,
    products: Object.freeze([{ formula: 'P4O10', ratio: 0.25 }, { formula: 'H2O', ratio: 1.5 }]),
    limitsAir: Object.freeze([0.018, 0.90]), limitsO2: Object.freeze([0.018, 0.95]),
    flame: Object.freeze({ color: 0x9be8c6, inner: 0xeafff5, css: '#9be8c6', name: '淡蓝绿色火焰（冒白烟）' }),
    smoke: true,
  }),
});

export function combustionOf(formula) {
  return GAS_COMBUSTION[formula] || null;
}

export function isCombustibleGas(formula) {
  return Object.prototype.hasOwnProperty.call(GAS_COMBUSTION, formula);
}

/**
 * 判定一份气腔组成（{ 化学式: mol }）点燃后的行为。
 * @returns null | {
 *   fuels: [{ formula, mol, info }], fuelMol, totalMol, richO2, impure,
 *   explosive, explosiveFuels: [formula], tooLean, overRich,
 *   flame: { formula, color, inner, css, name }, names: [string]
 * }
 */
export function analyzeCombustion(comp) {
  if (!comp || typeof comp !== 'object') return null;
  let totalMol = 0;
  for (const k in comp) {
    const v = Number(comp[k]);
    if (v > 0) totalMol += v;
  }
  if (!(totalMol > 0)) return null;
  const fuels = [];
  let fuelMol = 0;
  for (const formula in GAS_COMBUSTION) {
    const mol = Number(comp[formula]) || 0;
    if (mol > 1e-7) {
      fuels.push({ formula, mol, info: GAS_COMBUSTION[formula] });
      fuelMol += mol;
    }
  }
  if (!fuels.length) return null;

  const o2 = Number(comp.O2) || 0;
  const inert = (Number(comp.N2) || 0) + (Number(comp.Ar) || 0);
  const oxidizer = o2 + inert;
  // 氧气占「氧气 + 惰性气体」的比例：>50% 视为富氧/纯氧环境，放宽到纯氧爆炸极限
  const richO2 = oxidizer > 0 ? (o2 / oxidizer) > 0.5 : o2 > 0;
  const impure = inert > totalMol * 0.02;
  // 纯净可燃气体（腔内几乎只有燃料、混入的助燃气不足化学计量的一半）在瓶口只安静燃烧，不在腔内爆鸣

  let explosive = false;
  const explosiveFuels = [];
  let anyAboveLower = false;
  let allAboveUpper = true;
  for (const f of fuels) {
    const frac = f.mol / totalMol;
    const [lo, hi] = richO2 ? f.info.limitsO2 : f.info.limitsAir;
    if (frac >= lo) anyAboveLower = true;
    if (frac <= hi) allAboveUpper = false;
    // 需要腔内本身有足够助燃气体才能爆；没有 O2 或只有痕量 O2（纯净燃料）时只能在瓶口借空气安静燃烧
    const enoughO2 = o2 >= f.mol * f.info.stoichO2 * 0.15;
    if (frac >= lo && frac <= hi && enoughO2) {
      explosive = true;
      explosiveFuels.push(f.formula);
    }
  }

  // 火焰颜色取物质的量最大的可燃气体
  let lead = fuels[0];
  for (const f of fuels) if (f.mol > lead.mol) lead = f;
  const flame = {
    formula: lead.formula,
    color: lead.info.flame.color,
    inner: lead.info.flame.inner,
    css: lead.info.flame.css,
    name: lead.info.flame.name,
    smoke: !!lead.info.smoke,
  };
  const names = fuels.map((f) => f.formula);
  const tooLean = !explosive && !anyAboveLower;
  const overRich = !explosive && !tooLean && allAboveUpper;
  return {
    fuels, fuelMol, totalMol, richO2, impure,
    explosive, explosiveFuels, tooLean, overRich, flame, names,
  };
}

/** 单次燃烧反应的产物清单与耗氧量（mol） */
export function combustionProducts(fuels) {
  let o2Need = 0;
  let heatJ = 0;
  const products = [];
  for (const f of fuels) {
    o2Need += f.mol * f.info.stoichO2;
    heatJ += f.mol * f.info.heat;
    for (const p of f.info.products) {
      products.push({ formula: p.formula, mol: f.mol * p.ratio });
    }
  }
  return { o2Need, heatJ, products };
}

export default { GAS_COMBUSTION, combustionOf, isCombustibleGas, analyzeCombustion, combustionProducts };
