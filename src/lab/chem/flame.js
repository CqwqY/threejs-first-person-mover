// 焰色反应：金属离子在火焰中的特征颜色（中学化学 / NB 实验室风格）
// 纯函数模块，不依赖 Three.js / DOM。
// 颜色按真实焰色：Na 黄、K 紫（需蓝色钴玻璃滤去钠黄）、Ca 砖红、Sr 洋红、Ba 黄绿、Cu 绿、Li 紫红。

export const FLAME_COLORS = Object.freeze({
  Li: Object.freeze({ hex: 0xd41f4e, css: '#d41f4e', name: '紫红色', ion: 'Li⁺', note: '锂盐焰色紫红' }),
  Na: Object.freeze({ hex: 0xffcc16, css: '#ffcc16', name: '黄色', ion: 'Na⁺', note: '钠盐焰色明亮黄色，极易掩盖其它颜色' }),
  K:  Object.freeze({ hex: 0xa855f7, css: '#a855f7', name: '紫色', ion: 'K⁺',  note: '钾盐焰色浅紫，须透过蓝色钴玻璃滤去钠黄后观察' }),
  Ca: Object.freeze({ hex: 0xe05a2b, css: '#e05a2b', name: '砖红色', ion: 'Ca²⁺', note: '钙盐焰色砖红' }),
  Sr: Object.freeze({ hex: 0xe11d48, css: '#e11d48', name: '洋红色', ion: 'Sr²⁺', note: '锶盐焰色洋红（深红）' }),
  Ba: Object.freeze({ hex: 0x9acd32, css: '#9acd32', name: '黄绿色', ion: 'Ba²⁺', note: '钡盐焰色黄绿' }),
  Cu: Object.freeze({ hex: 0x22c55e, css: '#22c55e', name: '绿色', ion: 'Cu²⁺', note: '铜盐焰色绿色' }),
  Rb: Object.freeze({ hex: 0xd946ef, css: '#d946ef', name: '紫红色', ion: 'Rb⁺', note: '铷盐焰色紫红' }),
  Cs: Object.freeze({ hex: 0x3b82f6, css: '#3b82f6', name: '蓝色', ion: 'Cs⁺', note: '铯盐焰色蓝色' }),
});

// MH 中常见但无特征焰色的金属（镁燃烧为耀眼白光，属于燃烧而非焰色）
export const NO_FLAME_METALS = Object.freeze(['Mg', 'Al', 'Zn', 'Fe', 'Ag', 'Pb', 'Sn', 'Ni', 'Cr', 'Mn', 'Pt', 'Au', 'Hg']);

/** 从化学式中提取元素符号 → 计数（支持括号与结晶水，容错未知式） */
export function elementsOf(formula) {
  const out = {};
  const s = String(formula || '').replace(/[·•].*$/, '');
  const re = /([A-Z][a-z]?)(\d*)/g;
  let m;
  while ((m = re.exec(s))) {
    const el = m[1];
    const n = m[2] ? Number(m[2]) : 1;
    if (!Number.isFinite(n) || n <= 0) continue;
    out[el] = (out[el] || 0) + n;
  }
  return out;
}

/**
 * 判定某化学式在焰色反应中的特征显色。
 * @param {string} formula 物质化学式（盐 / 离子 / 单质均可）
 * @param {object} opts { cobaltGlass: boolean } 是否透过蓝色钴玻璃观察
 * @returns {null | { element, hex, css, name, ion, note, maskedByNa?, cobaltGlass? }}
 */
export function flameColorFor(formula, opts = {}) {
  const els = elementsOf(formula);
  const hasNa = (els.Na || 0) > 0;
  const hasK = (els.K || 0) > 0;
  const glass = !!opts.cobaltGlass;
  // 透过蓝色钴玻璃时滤去钠黄，优先显出钾紫
  const order = glass
    ? ['K', 'Li', 'Rb', 'Cs', 'Ba', 'Cu', 'Sr', 'Ca', 'Na']
    : ['Na', 'Li', 'Rb', 'Cs', 'Ba', 'Cu', 'Sr', 'Ca', 'K'];
  for (const el of order) {
    if ((els[el] || 0) <= 0 || !FLAME_COLORS[el]) continue;
    const base = FLAME_COLORS[el];
    const maskedByNa = !glass && hasNa && hasK && el === 'Na';
    return {
      element: el,
      ...base,
      maskedByNa,
      cobaltGlass: glass,
      note: maskedByNa
        ? '钠黄掩盖钾紫：用蓝色钴玻璃滤光后可观察钾的紫色焰色'
        : base.note,
    };
  }
  return null;
}

/** 焰色反应是否可由该物质产生（条件：含可显色金属阳离子） */
export function hasFlameTest(formula) {
  return !!flameColorFor(formula);
}
