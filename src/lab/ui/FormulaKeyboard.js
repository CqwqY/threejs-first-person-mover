// 实验沙盒 · 化学方程式专用虚拟键盘
// ---------------------------------------------------------------------------
// 动机：手机横屏点化学式输入框会弹系统输入法，占掉大半屏幕且打不出下标/电荷/反应箭头。
// 做法：触屏端输入框 readonly + inputmode=none，点输入框不弹系统键盘，改为本模块自绘键盘；
//       桌面端保留实体键盘输入，点「键盘」按钮也可展开同一套虚拟键盘。
import { el } from './common.js';

const ELEMENTS = [
  'H', 'He', 'Li', 'Be', 'B', 'C', 'N', 'O', 'F', 'Ne',
  'Na', 'Mg', 'Al', 'Si', 'P', 'S', 'Cl', 'Ar', 'K', 'Ca',
  'Sc', 'Ti', 'V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni', 'Cu', 'Zn',
  'Br', 'Ag', 'Ba', 'I', 'Sn', 'Pb', 'Hg', 'Pt', 'Pd', 'Au',
];
const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '(', ')', '[', ']', '·'];
const SYMBOLS = ['+', '->', '=', '↑', '↓', '(s)', '(l)', '(g)', '(aq)', '2+', '3+', '2-', '3-'];
const EXAMPLES = [
  '2NaOH + H2SO4 = Na2SO4 + 2H2O',
  'CaCO3 + 2HCl = CaCl2 + H2O + CO2↑',
  '2H2O2 = 2H2O + O2↑',
  'Fe + CuSO4 = FeSO4 + Cu',
  'NaCl + AgNO3 = AgCl↓ + NaNO3',
];

function isCoarse() {
  return typeof window !== 'undefined' && !!(
    (window.matchMedia && window.matchMedia('(pointer: coarse)').matches)
    || /[?&]touch=1/.test(window.location.search || '')
  );
}

export class FormulaKeyboard {
  constructor({ onToast } = {}) {
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.root = null;
    this.input = null;
    this.onSubmit = null;
    this._coarse = isCoarse();
  }

  /** 绑定到输入框；onSubmit(value) 返回 false 表示校验失败，不关闭键盘 */
  attach(input, onSubmit) {
    if (!input) return;
    this.detach();
    this.input = input;
    this.onSubmit = typeof onSubmit === 'function' ? onSubmit : null;
    if (this._coarse) {
      input.readOnly = true;
      input.setAttribute('inputmode', 'none');
      input.setAttribute('autocomplete', 'off');
      input.addEventListener('pointerdown', this._block = (ev) => {
        ev.preventDefault();
        this.show();
      });
      input.addEventListener('focus', this._onFocus = () => this.show());
      this._build();
      // 默认收起：挂载即展开会常驻遮挡整块屏幕（尤其手机横屏），点输入框才弹出
      this.hide();
    } else {
      // 桌面端：保留实体键盘；附加一个「键盘」按钮按需展开
      this._build();
      const toggle = el('button', 'lab-kb-toggle', { type: 'button', text: '键盘', title: '展开化学方程式虚拟键盘' });
      toggle.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      toggle.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this.root.classList.toggle('is-open');
      });
      if (input.parentElement) input.parentElement.appendChild(toggle);
      this._toggle = toggle;
    }
  }

  detach() {
    if (this._block && this.input) this.input.removeEventListener('pointerdown', this._block);
    if (this._onFocus && this.input) this.input.removeEventListener('focus', this._onFocus);
    if (this._toggle && this._toggle.parentElement) this._toggle.remove();
    if (this.root) this.root.remove();
    this._block = null;
    this._onFocus = null;
    this._toggle = null;
    this.root = null;
    this.input = null;
    this.onSubmit = null;
  }

  show() { if (this.root) this.root.classList.add('is-open'); }
  hide() { if (this.root) this.root.classList.remove('is-open'); }

  _build() {
    const root = el('div', 'lab-formula-kb');
    root.addEventListener('pointerdown', (ev) => ev.stopPropagation());

    const mkRows = (list, cls) => {
      const row = el('div', 'lab-kb-row ' + cls);
      for (const s of list) {
        const b = el('button', 'lab-kb-key', { type: 'button', text: s });
        b.addEventListener('click', () => this._insert(s));
        row.appendChild(b);
      }
      return row;
    };
    const els = mkRows(ELEMENTS, 'lab-kb-row--scroll');
    root.appendChild(el('div', 'lab-kb-label', { text: '元素' }));
    root.appendChild(els);
    root.appendChild(mkRows(DIGITS, 'lab-kb-row--digits'));
    root.appendChild(mkRows(SYMBOLS, 'lab-kb-row--sym'));

    const edit = el('div', 'lab-kb-row lab-kb-row--edit');
    const addKey = (text, cls, fn) => {
      const b = el('button', 'lab-kb-key ' + cls, { type: 'button', text });
      b.addEventListener('click', fn);
      edit.appendChild(b);
    };
    addKey('退格', 'lab-kb-key--wide', () => this._backspace());
    addKey('清空', '', () => this._clear());
    addKey('示例', '', () => {
      const s = EXAMPLES[Math.floor(Math.random() * EXAMPLES.length)];
      this._clear();
      this._insert(s);
    });
    addKey('完成', '', () => this.hide());
    addKey(this._coarse ? '配制 / 分析' : '提交', 'lab-kb-key--go', () => {
      if (this.onSubmit) {
        const ok = this.onSubmit(this.input ? this.input.value : '');
        if (ok === false) return;
      }
      this.hide();
    });
    root.appendChild(edit);
    root.addEventListener('click', (ev) => ev.stopPropagation());
    document.body.appendChild(root);
    this.root = root;
  }

  _insert(text) {
    const inp = this.input;
    if (!inp) return;
    const val = String(inp.value || '');
    const start = inp.readOnly ? val.length : (inp.selectionStart ?? val.length);
    const end = inp.readOnly ? val.length : (inp.selectionEnd ?? val.length);
    inp.value = val.slice(0, start) + text + val.slice(end);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    if (!inp.readOnly && inp.setSelectionRange) inp.setSelectionRange(start + text.length, start + text.length);
  }

  _backspace() {
    const inp = this.input;
    if (!inp) return;
    const val = String(inp.value || '');
    if (!val) return;
    inp.value = val.slice(0, -1);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }

  _clear() {
    const inp = this.input;
    if (!inp) return;
    inp.value = '';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

export default { FormulaKeyboard };
