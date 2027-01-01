// 实验沙盒 · 电路面板
// ---------------------------------------------------------------------------
// 列元件 → 求解 → 支路电流/电压/功率表 + 节点电压 + SVG 示意图。
// 短路、断路、无电源等异常用红色警告框显示引擎给的 error 文案。
import { solveCircuit as solveFn } from '../physics/index.js';
import { el, fmtNum, panelShell } from './common.js';

const TYPE_LABEL = {
  battery: '电源', resistor: '电阻', bulb: '灯泡', switch: '开关', capacitor: '电容',
};

export class CircuitPanel {
  constructor({ solveFn: s } = {}) {
    this.solve = s || solveFn;
    this.shell = null;
    this._components = [];
    this._wires = [];
    this._listEl = null;
    this._resultEl = null;
    this._svgEl = null;
  }

  mount(container) {
    const host = container || document.body;
    this.shell = panelShell({ title: '电路求解', id: 'lab-circuit-panel', onClose: () => this.close() });

    // 新增元件
    const typeSel = el('select', 'lab-select');
    for (const [k, label] of Object.entries(TYPE_LABEL)) {
      typeSel.appendChild(el('option', null, { value: k, text: label }));
    }
    const valIn = el('input', 'lab-input', { type: 'number', step: 'any', placeholder: '数值', value: '1' });
    const addBtn = el('button', 'lab-btn', { type: 'button', text: '添加' });
    addBtn.addEventListener('click', () => {
      const t = typeSel.value;
      const raw = Number(valIn.value);
      const value = t === 'switch' ? true : (Number.isFinite(raw) ? raw : 1);
      this._components.push({
        id: 'c' + (this._components.length + 1),
        type: t,
        value,
        nodes: ['n' + (this._components.length + 1), 'g'],
      });
      this._renderList();
      this.solveNow();
    });

    this._listEl = el('div');
    this._resultEl = el('div');
    this._svgEl = el('svg', 'lab-svg', { viewBox: '0 0 340 92', preserveAspectRatio: 'xMidYMid meet' });

    const toolbar = el('div', 'lab-row', null, typeSel, valIn, addBtn);
    const clearBtn = el('button', 'lab-btn lab-btn--sm', { type: 'button', text: '清空' });
    clearBtn.addEventListener('click', () => {
      this._components = [];
      this._renderList();
      this._resultEl.textContent = '';
      this._svgEl.textContent = '';
    });
    const solveBtn = el('button', 'lab-btn lab-btn--primary', { type: 'button', text: '求解' });
    solveBtn.addEventListener('click', () => this.solveNow());

    this.shell.body.appendChild(el('div', 'lab-card', null,
      el('div', 'lab-label', { text: '元件（自动串联，电源正极接第一个节点）' }),
      toolbar,
      el('div', 'lab-row', null, solveBtn, clearBtn),
    ));
    this.shell.body.appendChild(this._svgEl);
    this.shell.body.appendChild(this._listEl);
    this.shell.body.appendChild(this._resultEl);

    host.appendChild(this.shell.root);
    this._renderList();
    return this;
  }

  unmount() {
    if (this.shell) { this.shell.root.remove(); this.shell = null; }
  }

  open() { if (this.shell) this.shell.open(); }
  close() { if (this.shell) this.shell.close(); }
  isOpen() { return !!(this.shell && this.shell.isOpen()); }

  setComponents(list, wires = []) {
    this._components = Array.isArray(list) ? list.slice() : [];
    this._wires = Array.isArray(wires) ? wires.slice() : [];
    this._renderList();
    this.solveNow();
  }

  _renderList() {
    const box = this._listEl;
    box.textContent = '';
    if (!this._components.length) {
      box.appendChild(el('div', 'lab-muted', { text: '还没有元件。添加一个电源和至少一个电阻。' }));
      return;
    }
    const table = el('table', 'lab-table');
    const thead = el('thead', null, null, el('tr', null, null,
      el('th', null, { text: '元件' }), el('th', null, { text: '参数' }),
      el('th', null, { text: '节点' }), el('th', null, { text: '' })));
    table.appendChild(thead);
    const tbody = el('tbody');
    for (const c of this._components) {
      const del = el('button', 'lab-btn lab-btn--sm', { type: 'button', text: '删' });
      del.addEventListener('click', () => {
        this._components = this._components.filter((x) => x.id !== c.id);
        this._renderList();
        this.solveNow();
      });
      tbody.appendChild(el('tr', null, null,
        el('td', null, { text: TYPE_LABEL[c.type] || c.type }),
        el('td', null, { text: c.type === 'switch' ? (c.value ? '闭合' : '断开') : String(c.value) }),
        el('td', null, { text: c.nodes.join(' - ') }),
        el('td', null, null, del)));
    }
    table.appendChild(tbody);
    box.appendChild(table);
  }

  solveNow() {
    const box = this._resultEl;
    box.textContent = '';
    this._svgEl.textContent = '';
    if (!this._components.length) return;

    let r;
    try {
      r = this.solve(this._components, this._wires);
    } catch (e) {
      box.appendChild(el('div', 'lab-warn', { text: '求解器异常：' + e.message }));
      return;
    }

    if (!r.ok) {
      box.appendChild(el('div', 'lab-warn', { text: r.error || '无法求解' }));
      this._drawSvg(null);
      return;
    }

    // 汇总
    box.appendChild(el('div', 'lab-ok', null,
      el('div', null, { text: '求解成功（基尔霍夫定律 + 欧姆定律）' }),
      el('div', 'lab-mono', { style: { marginTop: '4px', fontSize: '12px' } ,
        text: '总功耗 ' + fmtNum(r.powerDissipated) + ' W　电源输出 ' + fmtNum(r.batteryPower) + ' W' }),
    ));

    // 支路表
    const table = el('table', 'lab-table');
    table.appendChild(el('thead', null, null, el('tr', null, null,
      el('th', null, { text: '元件' }), el('th', null, { text: '电流 A' }),
      el('th', null, { text: '电压 V' }), el('th', null, { text: '功率 W' }))));
    const tbody = el('tbody');
    for (const b of r.branchCurrents) {
      tbody.appendChild(el('tr', null, null,
        el('td', null, { text: (TYPE_LABEL[b.type] || b.type) + ' ' + b.id }),
        el('td', null, { text: fmtNum(b.current) }),
        el('td', null, { text: fmtNum(b.voltage) }),
        el('td', null, { text: fmtNum(b.power) })));
    }
    table.appendChild(tbody);
    box.appendChild(el('div', 'lab-card', null,
      el('div', 'lab-muted', { style: { marginBottom: '6px' }, text: '支路明细' }), table));

    // 节点电压
    const nv = r.nodeVoltages || {};
    const keys = Object.keys(nv);
    if (keys.length) {
      const rows = keys.map((k) => k + ' = ' + fmtNum(nv[k]) + ' V').join('　');
      box.appendChild(el('div', 'lab-card', null,
        el('div', 'lab-muted', { text: '节点电压' }),
        el('div', 'lab-mono', { style: { fontSize: '12px' }, text: rows })));
    }

    if (r.transient) {
      box.appendChild(el('div', 'lab-muted', { text: r.transient }));
    }

    this._drawSvg(r);
  }

  /** 简易示意图：横向排布，电源在左，其余元件依次向右，下方一根回线 */
  _drawSvg(r) {
    const svg = this._svgEl;
    svg.textContent = '';
    const comps = this._components;
    if (!comps.length) return;
    const W = 340, H = 92, y = 30, bot = 70;
    const n = comps.length;
    const gap = n > 1 ? (W - 80) / (n - 1) : 0;
    const xs = comps.map((_, i) => 40 + i * gap);

    const NS = 'http://www.w3.org/2000/svg';
    const mk = (tag, attrs, text) => {
      const e = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
      if (text != null) e.textContent = text;
      return e;
    };

    // 上方导线
    svg.appendChild(mk('path', { class: 'wire', d: `M ${xs[0]} ${y} L ${xs[n - 1]} ${y}` }));
    // 下方回线
    svg.appendChild(mk('path', { class: 'wire', d: `M ${xs[0]} ${y} L ${xs[0]} ${bot} L ${xs[n - 1]} ${bot} L ${xs[n - 1]} ${y}` }));

    comps.forEach((c, i) => {
      const x = xs[i];
      const isBat = c.type === 'battery';
      const cls = isBat ? 'battery' : 'resistor';
      if (isBat) {
        // 电池符号：一长一短两竖线
        svg.appendChild(mk('line', { class: cls, x1: x, y1: y - 9, x2: x, y2: y + 9 }));
        svg.appendChild(mk('line', { class: cls, x1: x + 5, y1: y - 5, x2: x + 5, y2: y + 5 }));
      } else if (c.type === 'switch') {
        // 开关：一小段斜线表示（闭合 = 平，断开 = 翘起）
        const dy = c.value ? 0 : -8;
        svg.appendChild(mk('line', { class: 'resistor', x1: x - 8, y1: y, x2: x + 8, y2: y + dy }));
        svg.appendChild(mk('circle', { cx: x - 8, cy: y, r: 1.6, fill: '#9aa0ab' }));
      } else {
        // 电阻/灯泡/电容：矩形
        svg.appendChild(mk('rect', { class: 'resistor', x: x - 9, y: y - 6, width: 18, height: 12, rx: 2 }));
      }
      svg.appendChild(mk('text', { x: x, y: y - 13, 'text-anchor': 'middle' }, TYPE_LABEL[c.type] || c.type));
      if (r && r.ok) {
        const br = r.branchCurrents.find((b) => b.id === c.id);
        if (br && Math.abs(br.current) > 1e-9) {
          svg.appendChild(mk('text', { x: x, y: bot + 14, 'text-anchor': 'middle' }, fmtNum(br.current) + ' A'));
        }
      }
    });
  }
}

export default { CircuitPanel };
