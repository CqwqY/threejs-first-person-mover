// 实验沙盒 · 公共 UI 工具（面板外壳、格式化、元素构造）
// ---------------------------------------------------------------------------
// 三个面板（化学/物理/电路）共用这些，避免各写一套。

/** 创建元素：el('div', 'lab-card', { textContent: 'hi' }, child1, child2) */
export function el(tag, className, props, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (k === 'style' && v && typeof v === 'object') Object.assign(node.style, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else node[k] = v;
    }
  }
  for (const c of children) {
    if (c == null) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

/** 数值格式化：普通数保留 3 位有效，极大极小用科学计数 */
export function fmtNum(v, digits = 3) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '--';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e5 || a < 1e-3) {
    const s = v.toExponential(digits - 1);
    return s.replace(/\.?0+e/, 'e');
  }
  return String(parseFloat(v.toPrecision(digits)));
}

/** 带符号的数值（热力学量常用） */
export function fmtSigned(v, digits = 3) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '--';
  const s = fmtNum(Math.abs(v), digits);
  return (v > 0 ? '+' : v < 0 ? '-' : '') + s;
}

/** 判定徽章 */
const VERDICT_LABEL = {
  feasible: '可反应',
  slow: '极慢',
  impossible: '不能反应',
  equilibrium: '已达平衡',
};

export function verdictBadge(verdict) {
  const cls = VERDICT_LABEL[verdict] ? 'lab-badge--' + verdict : 'lab-badge--unknown';
  const label = VERDICT_LABEL[verdict] || String(verdict || '未知');
  return el('span', 'lab-badge ' + cls, null,
    el('span', 'lab-badge__dot'),
    label);
}

/** 面板外壳：头部 + 关闭按钮 + 可滚动主体。返回 { root, body, setTitle } */
export function panelShell({ title, onClose, id }) {
  const closeBtn = el('button', 'lab-close', { type: 'button', text: '\u00d7', title: '关闭' });
  if (onClose) closeBtn.addEventListener('click', onClose);
  const head = el('div', 'lab-head', null, el('h2', null, { text: title }), closeBtn);
  const body = el('div', 'lab-body');
  const root = el('div', 'lab-panel', id ? { id } : null, head, body);
  return {
    root,
    body,
    setTitle(t) { head.querySelector('h2').textContent = t; },
    open() { root.classList.add('is-open'); },
    close() { root.classList.remove('is-open'); },
    isOpen() { return root.classList.contains('is-open'); },
  };
}

/** 把 CSS 类名转成中文标签（玻璃仪器/设备） */
export function categoryLabel(cat) {
  return cat === 'glassware' ? '玻璃仪器' : cat === 'equipment' ? '设备器具' : cat;
}

/** 危险 HTML 字符转义（方程式等用户输入要显示在页面上时用） */
export function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 方程式里的系数高亮：把 "2HCl" 渲染成 <span class="coef">2</span>HCl */
export function highlightCoefs(eq) {
  const safe = escHtml(eq);
  return safe.replace(/(\d+)(?=[A-Z(])/g, '<span class="coef">$1</span>');
}
