// 实验沙盒 · 物理计算面板
// ---------------------------------------------------------------------------
// 五个领域标签页 → 公式列表 → 动态生成输入框 → 结果 + 逐步推导。
// 输入变化时调 derive 反查「还能算什么」，给玩家探索感。
import {
  calcPhysics as calcFn,
  listFormulas as listFn,
  derive as deriveFn,
  DOMAIN_NAMES,
} from '../physics/index.js';
import { el, fmtNum, panelShell } from './common.js';

const DOMAIN_ORDER = ['mechanics', 'electricity', 'optics', 'thermodynamics', 'waves'];

// 每个输入量常见的替代单位（引擎会自动换算到 SI）。没列的量只能用 SI 单位。
const ALT_UNITS = {
  m: ['m', 'cm', 'mm', 'km'],
  'm/s': ['m/s', 'km/h', 'cm/s'],
  'm/s^2': ['m/s^2', 'cm/s^2'],
  kg: ['kg', 'g', 'mg', 't'],
  s: ['s', 'ms', 'min', 'h'],
  A: ['A', 'mA', 'uA', 'kA'],
  V: ['V', 'mV', 'kV'],
  ohm: ['ohm', 'kohm'],
  W: ['W', 'kW', 'mW'],
  J: ['J', 'kJ'],
  N: ['N', 'kN'],
  Pa: ['Pa', 'kPa', 'atm'],
  'm^2': ['m^2', 'cm^2'],
  'm^3': ['m^3', 'cm^3'],
  K: ['K', 'degC'],
  Hz: ['Hz', 'kHz'],
  C: ['C', 'uC'],
  F: ['F', 'uF'],
  T: ['T', 'mT'],
};

export class PhysicsPanel {
  constructor({ calcFn: c, listFn: l, deriveFn: d } = {}) {
    this.calc = c || calcFn;
    this.list = l || listFn;
    this.derive = d || deriveFn;
    this.shell = null;
    this._domain = 'mechanics';
    this._formulaId = null;
    this._inputs = {};        // { key: { valueEl, unitEl } }
    this._formulaListEl = null;
    this._inputBox = null;
    this._resultBox = null;
    this._deriveBox = null;
    this._tabEls = {};
  }

  mount(container) {
    const host = container || document.body;
    this.shell = panelShell({ title: '物理计算', id: 'lab-physics-panel', onClose: () => this.close() });

    // 领域标签
    const tabs = el('div', 'lab-tabs');
    for (const d of DOMAIN_ORDER) {
      const b = el('button', 'lab-tab' + (d === this._domain ? ' is-active' : ''), {
        type: 'button', text: DOMAIN_NAMES[d] || d,
      });
      b.addEventListener('click', () => this._switchDomain(d));
      this._tabEls[d] = b;
      tabs.appendChild(b);
    }

    this._formulaListEl = el('div', 'lab-formula-list');
    this._inputBox = el('div');
    this._resultBox = el('div');
    this._deriveBox = el('div', 'lab-derive');

    this.shell.body.appendChild(tabs);
    this.shell.body.appendChild(el('div', 'lab-muted', { text: '选一条公式' }));
    this.shell.body.appendChild(this._formulaListEl);
    this.shell.body.appendChild(this._inputBox);
    this.shell.body.appendChild(this._resultBox);
    this.shell.body.appendChild(this._deriveBox);

    host.appendChild(this.shell.root);
    this._renderFormulaList();
    return this;
  }

  unmount() {
    if (this.shell) { this.shell.root.remove(); this.shell = null; }
  }

  open() { if (this.shell) this.shell.open(); }
  close() { if (this.shell) this.shell.close(); }
  isOpen() { return !!(this.shell && this.shell.isOpen()); }

  _switchDomain(d) {
    this._domain = d;
    this._formulaId = null;
    for (const [k, b] of Object.entries(this._tabEls)) {
      b.classList.toggle('is-active', k === d);
    }
    this._renderFormulaList();
    this._inputBox.textContent = '';
    this._resultBox.textContent = '';
    this._deriveBox.textContent = '';
  }

  _renderFormulaList() {
    const list = this._formulaListEl;
    list.textContent = '';
    let formulas;
    try {
      formulas = this.list(this._domain) || [];
    } catch (e) {
      list.appendChild(el('div', 'lab-warn', { text: '公式列表加载失败：' + e.message }));
      return;
    }
    for (const f of formulas) {
      const b = el('button', 'lab-formula-item' + (f.id === this._formulaId ? ' is-active' : ''), { type: 'button' });
      b.appendChild(el('div', 'lab-formula-item__n', { text: f.name }));
      b.appendChild(el('div', 'lab-formula-item__f', { text: f.formula }));
      b.addEventListener('click', () => this._selectFormula(f.id));
      list.appendChild(b);
    }
  }

  _selectFormula(id) {
    this._formulaId = id;
    this._renderFormulaList();
    this._renderInputs();
    this._calculate();
  }

  _currentFormula() {
    const list = this.list(this._domain) || [];
    return list.find((f) => f.id === this._formulaId) || null;
  }

  _renderInputs() {
    const box = this._inputBox;
    box.textContent = '';
    this._inputs = {};
    const f = this._currentFormula();
    if (!f) return;

    box.appendChild(el('div', 'lab-muted', { style: { margin: '12px 0 6px' }, text: f.formula }));
    const grid = el('div', 'lab-field-grid');
    for (const inp of f.inputs) {
      const valueEl = el('input', 'lab-input', {
        type: 'number', step: 'any', placeholder: '0', 'data-key': inp.key,
      });
      const units = ALT_UNITS[inp.unit] || [inp.unit];
      const unitEl = el('select', 'lab-select');
      for (const u of units) {
        const o = el('option', null, { value: u, text: u });
        unitEl.appendChild(o);
      }
      if (units.length === 1) unitEl.disabled = true;

      valueEl.addEventListener('input', () => this._calculate());
      unitEl.addEventListener('change', () => this._calculate());

      this._inputs[inp.key] = { valueEl, unitEl };
      grid.appendChild(el('div', 'lab-field', null,
        el('label', 'lab-label', { text: inp.label + '（' + inp.key + '）' }),
        el('div', 'lab-row', { style: { marginBottom: '0' } }, valueEl, unitEl),
      ));
    }
    box.appendChild(grid);
    box.appendChild(el('div', 'lab-muted', {
      style: { marginTop: '6px' },
      text: '改任意数值即时重算',
    }));
  }

  _collectInputs() {
    const out = {};
    for (const [key, { valueEl, unitEl }] of Object.entries(this._inputs)) {
      const raw = valueEl.value;
      if (raw === '' || raw == null) return null;    // 有空字段就不算
      const v = Number(raw);
      if (!Number.isFinite(v)) return null;
      const unit = unitEl.value;
      // 单位就是 SI 单位时直接传数字，省一次换算
      out[key] = unit === this._siUnitOf(key) ? v : { value: v, unit };
    }
    return out;
  }

  _siUnitOf(key) {
    const f = this._currentFormula();
    if (!f) return null;
    const inp = f.inputs.find((i) => i.key === key);
    return inp ? inp.unit : null;
  }

  _calculate() {
    const inputs = this._collectInputs();
    const box = this._resultBox;
    box.textContent = '';
    this._deriveBox.textContent = '';
    if (!inputs) {
      box.appendChild(el('div', 'lab-muted', { text: '填齐所有参数后显示结果' }));
      return;
    }
    let r;
    try {
      r = this.calc(this._domain, this._formulaId, inputs);
    } catch (e) {
      box.appendChild(el('div', 'lab-warn', { text: '计算出错：' + e.message }));
      return;
    }
    if (!r.ok) {
      box.appendChild(el('div', 'lab-warn', { text: r.error || '无法计算' }));
      return;
    }

    // 结果数值
    const res = el('div', 'lab-card lab-res');
    for (const o of r.formula.outputs) {
      const v = r.result[o.key];
      res.appendChild(el('div', 'lab-res__row', null,
        el('span', 'lab-res__k', { text: o.label + '（' + o.key + '）' }),
        el('span', null, {},
          el('span', 'lab-res__v', { text: fmtNum(v) }),
          el('span', 'lab-res__u', { text: o.unit })),
      ));
    }
    box.appendChild(res);

    // 推导步骤
    const ol = el('ol', 'lab-steps');
    for (const s of r.steps || []) ol.appendChild(el('li', null, { text: s }));
    box.appendChild(el('div', 'lab-card', null,
      el('div', 'lab-muted', { style: { marginBottom: '6px' }, text: '推导过程' }), ol));

    // 还能算什么
    this._renderDerive(inputs);
  }

  _renderDerive(inputs) {
    const box = this._deriveBox;
    box.textContent = '';
    let out = [];
    try {
      out = this.derive(inputs) || [];
    } catch (e) {
      console.warn('[PhysicsPanel] derive 失败:', e.message);
      return;
    }
    const others = out.filter((o) => !(o.domain === this._domain && o.id === this._formulaId));
    if (!others.length) return;
    box.appendChild(el('div', 'lab-muted', {
      style: { width: '100%', marginBottom: '2px' },
      text: '用这些参数还能算：',
    }));
    for (const o of others.slice(0, 8)) {
      const b = el('button', { type: 'button', text: o.name });
      b.addEventListener('click', () => {
        this._domain = o.domain;
        for (const [k, t] of Object.entries(this._tabEls)) t.classList.toggle('is-active', k === o.domain);
        this._formulaId = o.id;
        this._renderFormulaList();
        this._renderInputs();
        this._refillAndCalc(inputs, o);
      });
      box.appendChild(b);
    }
  }

  /** 跳到另一条公式后，把已知量按同名键填进去再算 */
  _refillAndCalc(inputs, target) {
    const f = (this.list(target.domain) || []).find((x) => x.id === target.id);
    if (!f) return;
    for (const inp of f.inputs) {
      const slot = this._inputs[inp.key];
      if (!slot) continue;
      const raw = inputs[inp.key];
      if (raw == null) continue;
      slot.valueEl.value = typeof raw === 'object' ? raw.value : raw;
    }
    this._calculate();
  }
}

export default { PhysicsPanel };
