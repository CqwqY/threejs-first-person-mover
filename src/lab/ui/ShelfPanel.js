// 实验沙盒 · 试剂架面板（E 对准东墙试剂架打开）
// ---------------------------------------------------------------------------
// 取药的唯一入口：在架子上按分类选已有试剂瓶，或手输化学式现场配制新试剂瓶。
// 选中后试剂瓶进入手持（LabInteract 显示在画面右下），再对准容器按 E 倾倒。
// 手机上以底部抽屉呈现（见 lab-ui.css 的 @media (pointer: coarse)）。
import { REAGENTS, REAGENT_CATEGORIES, reagentFromFormula, previewFormula } from '../chem/reagents.js';
import { formulaMw, doseMassOf } from '../chem/stoich.js';
import { el, panelShell } from './common.js';
import { FormulaKeyboard } from './FormulaKeyboard.js';

const KIND_LABEL = { liquid: '液体', solid: '固体', gas: '气体' };

function stateText(kind, state) {
  if (state && state === 'aq') return '水溶液';
  if (state && state === 'l') return '液体';
  if (state && state === 'g') return '气体';
  return KIND_LABEL[kind] || '物质';
}

export class LabShelfPanel {
  constructor({ labScene, onToast, onTakeBottle } = {}) {
    this.lab = labScene;
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.onTakeBottle = typeof onTakeBottle === 'function' ? onTakeBottle : () => {};
    this.shell = null;
    this._mounted = false;
    this._cat = REAGENT_CATEGORIES[0] ? REAGENT_CATEGORIES[0][0] : 'acid';
    this._formulaText = '';
    this._focusFormula = false;
    this._kb = null;
  }

  mount() {
    if (this._mounted) return this;
    this.shell = panelShell({ title: '试剂架', id: 'lab-shelf-panel', onClose: () => this.close() });
    document.body.appendChild(this.shell.root);
    this._mounted = true;
    return this;
  }

  unmount() {
    if (this._kb) { this._kb.detach(); this._kb = null; }
    if (this.shell) { this.shell.root.remove(); this.shell = null; }
    this._mounted = false;
  }

  open() {
    if (!this.shell) this.mount();
    if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
    this.shell.setTitle('试剂架 · 取试剂瓶');
    this.shell.open();
    this.render();
  }

  close() {
    if (this._kb) { this._kb.detach(); this._kb = null; }
    if (this.shell) this.shell.close();
  }

  isOpen() { return !!(this.shell && this.shell.isOpen()); }

  render() {
    if (!this.shell) return;
    const body = this.shell.body;
    body.textContent = '';

    // ---- 手输化学式配制 ----
    const input = el('input', 'lab-input lab-exp-formula', {
      type: 'text', placeholder: '输入化学式，如 H2SO4、CuSO4、NaOH', maxLength: 40,
      autocomplete: 'off', spellcheck: false, value: this._formulaText || '',
    });
    const preview = el('div', 'lab-exp-preview');
    const upd = () => this._renderPreview(preview, input.value);
    input.addEventListener('input', () => { this._formulaText = input.value; upd(); });
    const make = () => {
      let r;
      try { r = reagentFromFormula(input.value); }
      catch (e) {
        this.onToast('化学式无效：' + ((e && e.message) || e));
        if (input.isConnected) { input.focus(); input.select(); }
        return;
      }
      if (!this.onTakeBottle(r)) return;
      if (this._kb) { this._kb.detach(); this._kb = null; }
      this._formulaText = '';
      this._focusFormula = true;
      this.render();
    };
    input.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      ev.stopPropagation();
      make();
    });
    const makeBtn = el('button', 'lab-btn lab-btn--primary lab-btn--sm', { type: 'button', text: '配制' });
    makeBtn.addEventListener('click', make);
    body.appendChild(el('div', 'lab-card lab-shelf-make', null,
      el('div', 'lab-exp-sub lab-shelf-caption', { text: '输入化学式配制试剂瓶' }),
      el('div', 'lab-exp-formula-row', null, input, makeBtn),
      preview,
      el('div', 'lab-muted lab-shelf-note', { text: '下标可直接写数字（H₂SO₄ 也行）。外观按真实颜色 / 物态推算；数据表中未收录的物种也能配出来。' })));
    upd();
    // 专用虚拟键盘：触屏端不弹系统输入法，桌面端可点「键盘」展开
    if (this._kb) this._kb.detach();
    this._kb = new FormulaKeyboard({ onToast: this.onToast });
    this._kb.attach(input, make);
    if (this._focusFormula) {
      this._focusFormula = false;
      setTimeout(() => { if (input.isConnected) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); } }, 0);
    }

    // ---- 桌上已有试剂瓶（取回再用，不用重复配制） ----
    const bottles = (this.lab && this.lab._pour && this.lab._pour.bottles) || [];
    if (bottles.length) {
      const row = el('div', 'lab-exp-link-cands');
      for (const b of bottles.slice()) {
        const r = b.userData && b.userData.reagent;
        if (!r) continue;
        const take = () => {
          if (!this.onTakeBottle(r)) return; // 手里已有东西：不移除桌上瓶，避免试剂凭空消失
          if (typeof this.lab.takeBottle === 'function') this.lab.takeBottle(b);
          this.render();
        };
        const btn = el('button', 'lab-btn lab-btn--sm lab-exp-reagent', { type: 'button' });
        btn.appendChild(el('span', 'lab-exp-dot', { style: { background: r.color || '#cfe8ff' } }));
        btn.appendChild(document.createTextNode(r.name || r.formula));
        btn.addEventListener('click', take);
        row.appendChild(btn);
      }
      if (row.childNodes.length) {
        body.appendChild(el('div', 'lab-card', null,
          el('div', 'lab-exp-sub lab-shelf-caption', { text: '桌上现有试剂瓶（点取回）' }), row));
      }
    }

    // ---- 架上已有试剂瓶 ----
    const catRow = el('div', 'lab-exp-cats');
    for (const [cat, title] of REAGENT_CATEGORIES) {
      const n = REAGENTS.filter((r) => r.category === cat).length;
      if (!n) continue;
      const b = el('button', 'lab-exp-cat' + (cat === this._cat ? ' is-active' : ''), {
        type: 'button', text: title, title: title + '（' + n + ' 种）',
      });
      b.addEventListener('click', () => { this._cat = cat; this.render(); });
      catRow.appendChild(b);
    }
    // 同一化学式只占一个条目（溶液 / 固体 / 粉末 / 铁钉等形态做成组内小标签），
    // 避免 NaCl 在列表里同时出现「氯化钠溶液」和「氯化钠」两条。
    const groups = new Map();
    for (const r of REAGENTS.filter((x) => x.category === this._cat)) {
      const key = r.formula || r.name;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const grid = el('div', 'lab-shelf-grid');
    for (const [key, list] of groups) {
      const main = list[0];
      const b = el('button', 'lab-shelf-item', { type: 'button' });
      b.appendChild(el('span', 'lab-exp-dot', { style: { background: main.color || '#cfe8ff' } }));
      b.appendChild(el('span', 'lab-shelf-item-txt', null,
        el('span', 'lab-shelf-item-name', { text: main.name }),
        el('span', 'lab-shelf-item-formula', { text: main.formula + (list.length > 1 ? ' · ' + list.length + ' 种形态' : '') })));
      b.title = list.map((r) => r.name + (r.note ? '：' + r.note : '')).join('\n');
      b.addEventListener('click', () => { this.onTakeBottle(main); });
      if (list.length > 1) {
        const forms = el('span', 'lab-shelf-forms');
        for (const r of list) {
          const chip = el('span', 'lab-shelf-form', {
            text: r.name,
            title: stateText(r.kind, r.state) + ' · ' + r.name,
          });
          chip.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            this.onTakeBottle(r);
          });
          forms.appendChild(chip);
        }
        b.appendChild(forms);
      }
      grid.appendChild(b);
    }
    body.appendChild(el('div', 'lab-card lab-shelf-list', null,
      el('div', 'lab-exp-sub lab-shelf-caption', { text: '架上试剂瓶（点选拿到手里；同化学式可按形态切换）' }),
      catRow, grid));
  }

  _renderPreview(box, raw) {
    if (!box) return;
    box.textContent = '';
    const text = String(raw == null ? '' : raw).trim();
    if (!text) {
      box.className = 'lab-exp-preview is-empty';
      box.appendChild(el('span', 'lab-muted', { text: '输入化学式即可预览外观（颜色 / 物态）' }));
      return;
    }
    const p = previewFormula(text);
    if (p && p.error) {
      box.className = 'lab-exp-preview is-bad';
      box.appendChild(el('span', 'lab-warn', { text: '无法识别：' + p.error }));
      return;
    }
    box.className = 'lab-exp-preview is-ok';
    const sw = el('span', 'lab-exp-swatch', { style: { background: p.color || '#cfe8ff' } });
    const info = el('div', 'lab-exp-prev-info');
    const line = el('div', 'lab-exp-prev-name');
    line.appendChild(el('b', null, { text: p.name && p.name !== p.formula ? p.name : p.formula }));
    if (p.name && p.name !== p.formula) line.appendChild(el('span', 'lab-exp-prev-formula', { text: '（' + p.formula + '）' }));
    line.appendChild(el('span', 'lab-exp-tag', { text: stateText(p.kind, p.state) }));
    if (p.estimated) line.appendChild(el('span', 'lab-exp-tag is-est', { text: '推算外观' }));
    else if (p.appearanceKnown) line.appendChild(el('span', 'lab-exp-tag is-real', { text: '真实外观' }));
    info.appendChild(line);
    const mw = formulaMw(p.formula);
    if (mw) {
      const dose = doseMassOf(p);
      info.appendChild(el('div', 'lab-muted', {
        text: 'M = ' + mw.toFixed(2) + ' g/mol · 每次 ' + dose + ' g',
      }));
    }
    box.appendChild(sw);
    box.appendChild(info);
  }
}

export default { LabShelfPanel };
