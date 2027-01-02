// 实验沙盒 · 仪器架取用面板（对准北墙仪器架按 E 打开）
// ---------------------------------------------------------------------------
// 按类别列出全部仪器，点选即拿在手里（LabInteract 单手持组合仪器）；
// 支持搜索与「一键摆到岛台」快速布置常用器材。
import { LAB_ITEMS } from '../LabScene.js';
import { el, panelShell } from './common.js';

const CATS = [
  ['glassware', '玻璃仪器'],
  ['equipment', '夹持/工具'],
  ['heat', '加热/点火'],
  ['gas', '气路器件'],
  ['circuit', '电学元件'],
];
const PRESET_KIT = [
  'iron_stand', 'alcohol_burner', 'test_tube', 'rubber_stopper_hole',
  // 橡胶软管不再是玩家可直接摆放的器材：它是「手持导气管对准另一根导气管按 F」的连接产物（见 LabScene.joinTubesWithHose）。
  // 预设实验套件仍会预先摆好软管。
  'delivery_tube', 'gas_jar', 'gas_valve', 'gas_bag', 'matchbox',
];

export class InstrumentRackPanel {
  constructor({ labScene, onToast, onTakeInstrument } = {}) {
    this.lab = labScene;
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.onTakeInstrument = typeof onTakeInstrument === 'function' ? onTakeInstrument : () => false;
    this.shell = null;
    this._cat = 'glassware';
    this._query = '';
  }

  mount() {
    if (this.shell) return this;
    this.shell = panelShell({ title: '仪器架', id: 'lab-instrument-panel', onClose: () => this.close() });
    document.body.appendChild(this.shell.root);
    return this;
  }

  unmount() {
    if (this.shell) { this.shell.root.remove(); this.shell = null; }
  }

  open() {
    if (!this.shell) this.mount();
    if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
    this.shell.open();
    this.render();
  }

  close() { if (this.shell) this.shell.close(); }
  isOpen() { return !!(this.shell && this.shell.isOpen()); }

  render() {
    if (!this.shell) return;
    const body = this.shell.body;
    body.textContent = '';

    const search = el('input', 'lab-input', {
      type: 'text', placeholder: '搜索仪器名称或英文名…', value: this._query,
      autocomplete: 'off', spellcheck: false,
    });
    search.addEventListener('input', () => { this._query = search.value.trim().toLowerCase(); this.render(); });

    const kitBtn = el('button', 'lab-btn lab-btn--sm lab-btn--primary', { type: 'button', text: '一键摆好气路套装' });
    kitBtn.title = '在中央岛台自动摆好铁架台、酒精灯、试管、橡胶塞、导气管、集气瓶、阀门、气囊';
    kitBtn.addEventListener('click', () => this._placeKit());

    const cats = el('div', 'lab-exp-cats');
    for (const [cat, title] of CATS) {
      const n = LAB_ITEMS.filter((i) => i.category === cat).length;
      if (!n) continue;
      const b = el('button', 'lab-exp-cat' + (this._cat === cat ? ' is-active' : ''), {
        type: 'button', text: title,
      });
      b.addEventListener('click', () => { this._cat = cat; this.render(); });
      cats.appendChild(b);
    }
    body.append(
      el('div', 'lab-card', null,
        el('div', 'lab-exp-sub', { text: '取用仪器（点一下拿在手里，对准桌面/仪器按 F 组装或放下）' }),
        search, cats),
      el('div', 'lab-card', null,
        el('div', 'lab-exp-sub', { text: '常用组合' }),
        kitBtn),
    );

    const list = LAB_ITEMS.filter((i) => {
      if (i.hidden) return false; // 例如橡胶软管：由连接操作生成，不在面板里直接摆放
      if (i.category !== this._cat) return false;
      if (!this._query) return true;
      return (i.name + ' ' + i.label).toLowerCase().includes(this._query);
    });
    const grid = el('div', 'lab-shelf-grid');
    for (const meta of list) {
      const b = el('button', 'lab-shelf-item', { type: 'button' });
      b.append(
        el('span', 'lab-exp-dot', { style: { background: meta.category === 'gas' ? '#4a3327' : '#7fd8ce' } }),
        el('span', 'lab-shelf-item-txt', null,
          el('span', 'lab-shelf-item-name', { text: meta.label }),
          el('span', 'lab-shelf-item-formula', { text: meta.name })));
      b.addEventListener('click', () => { if (this.onTakeInstrument(meta.name)) this.close(); });
      grid.appendChild(b);
    }
    body.appendChild(el('div', 'lab-card lab-shelf-list', null,
      el('div', 'lab-exp-sub', { text: '全部仪器 · ' + list.length + ' 件' }), grid));
  }

  /** 一键把气路实验常用器材摆到岛台空位（防重叠由 resolvePlacement 处理） */
  _placeKit() {
    if (!this.lab || typeof this.lab.resolvePlacement !== 'function') return;
    const spots = [
      [-0.9, -0.25], [-0.45, -0.25], [-0.9, 0.25], [-0.45, 0.25],
      [0.05, 0.25], [0.55, 0.25], [0.85, -0.1], [1.05, -0.25],
      [0.15, -0.25], [1.15, 0.25],
    ];
    let n = 0;
    for (let i = 0; i < PRESET_KIT.length; i++) {
      const name = PRESET_KIT[i];
      const [sx, sz] = spots[i] || [0, 0];
      const res = this.lab.resolvePlacement(name, sx, sz, 0);
      if (!res || !res.valid) continue;
      if (this.lab.placeItem(name, res.x, res.z, 0, { y: res.y, skipAssemble: !res.snapped })) n++;
    }
    this.onToast('已在岛台摆好 ' + n + ' 件气路实验器材');
    this.render();
  }
}

export default { InstrumentRackPanel };
