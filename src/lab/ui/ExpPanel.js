// 实验沙盒 · 容器实验面板（F 对准玻璃容器打开）
// ---------------------------------------------------------------------------
// 面板只负责这一个容器：往里面加药品（溶液 / 固体）→ 自动匹配反应规则 →
// 交给 chem 引擎算配平 / ΔG / 可行性 / 现象 → 点「开始反应」把结果落到容器上
// （LabScene 会改液体颜色、冒气泡、放沉淀、换内容物）。
// 不常驻：只有 F 打开它，关掉就没了。
import { describePhenomena } from '../chem/index.js';
import { predictReaction, FX_LABEL } from '../chem/predict.js';
import { REAGENTS, reagentFromFormula } from '../chem/reagents.js';
import { el, fmtNum, fmtSigned, verdictBadge, panelShell, highlightCoefs } from './common.js';

const LABELS = {
  beaker_250: '烧杯 250mL', beaker_100: '烧杯 100mL', flask_conical: '锥形瓶',
  flask_round: '圆底烧瓶', test_tube: '试管', graduated_cylinder: '量筒',
  glass_rod: '玻璃棒', watch_glass: '表面皿',
};

export class LabExpPanel {
  constructor({ labScene, onToast } = {}) {
    this.lab = labScene;
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.shell = null;
    this._item = null;
    this._mounted = false;
    this._focusFormula = false; // 加完手输化学式后重画面板要把焦点还给输入框（连着加几种药不用重新点）
  }

  mount() {
    if (this._mounted) return this;
    this.shell = panelShell({ title: '实验', id: 'lab-exp-panel', onClose: () => this.close() });
    document.body.appendChild(this.shell.root);
    this._mounted = true;
    return this;
  }

  unmount() {
    if (this.shell) { this.shell.root.remove(); this.shell = null; }
    this._item = null;
    this._mounted = false;
  }

  openFor(item) {
    if (!this.shell) this.mount();
    this._item = item || null;
    if (!this._item) return;
    // 面板要鼠标点按钮：指针还锁着就先释放（否则光标被 canvas 吞掉，点不到面板）
    if (typeof document !== 'undefined' && document.pointerLockElement && document.exitPointerLock) {
      document.exitPointerLock();
    }
    this.shell.setTitle('实验 · ' + (LABELS[this._item.name] || this._item.name));
    this.shell.open();
    this.render();
  }

  close() {
    if (this.shell) this.shell.close();
    this._item = null;
  }

  isOpen() { return !!(this.shell && this.shell.isOpen()); }
  getItem() { return this._item; }

  _heat() {
    return !!(this.lab && this._item && this.lab.isHeated(this._item));
  }

  _predict() {
    const item = this._item;
    if (!item || !Array.isArray(item.contents) || item.contents.length < 1) return null;
    const formulas = item.contents.map((c) => c.formula);
    const heat = this._heat();
    // heat 同时作为「受热分解」的匹配开关（单一物质也能反应）；T/forceFast 给引擎算高温可行性
    const opts = heat ? { T: 373.15, forceFast: true, heat: true } : {};
    return predictReaction(formulas, opts);
  }

  render() {
    if (!this.shell) return;
    const body = this.shell.body;
    body.textContent = '';
    const item = this._item;
    if (!item) return;

    // ---- 容器内已有药品 ----
    const chipRow = el('div', 'lab-exp-chips');
    if (!item.contents || !item.contents.length) {
      chipRow.appendChild(el('span', 'lab-muted', { text: '空容器' }));
    } else {
      for (const c of item.contents) {
        const label = c.name && c.name !== c.formula ? (c.name + '（' + c.formula + '）') : c.formula;
        chipRow.appendChild(el('span', 'lab-exp-chip', null,
          el('span', 'lab-exp-dot', { style: { background: c.color || '#cfe8ff' } }),
          label));
      }
    }
    const clearBtn = el('button', 'lab-btn lab-btn--sm', { type: 'button', text: '清空容器' });
    clearBtn.addEventListener('click', () => {
      this.lab.contentsClear(item);
      this.onToast('已清空容器');
      this.render();
    });
    body.appendChild(el('div', 'lab-card', null,
      el('div', 'lab-exp-sub', { text: '容器内' }),
      chipRow,
      el('div', 'lab-exp-actions', null, clearBtn)));

    // ---- 加热状态 ----
    const heated = this._heat();
    const heatAuto = this.lab.hasHeatUnder(item);
    const heatBtn = el('button', 'lab-btn lab-btn--sm' + (item.heated ? ' lab-btn--primary' : ''),
      { type: 'button', text: item.heated ? '停止加热' : '加热' });
    heatBtn.addEventListener('click', () => {
      item.heated = !item.heated;
      this.render();
    });
    body.appendChild(el('div', 'lab-card', null,
      el('div', 'lab-muted', {
        text: heated
          ? ('加热中' + (heatAuto ? '（下方酒精灯火焰）' : '（面板加热 Δ）') + '，按 373 K 计算')
          : '未加热（298 K）—— 用酒精灯放在容器下方，或点这里加热',
      }),
      el('div', 'lab-exp-actions', null, heatBtn)));

    // ---- 加入药品 ----
    const groups = [['liquid', '溶液'], ['solid', '固体']];
    for (const [kind, title] of groups) {
      const list = REAGENTS.filter((r) => r.kind === kind);
      if (!list.length) continue;
      const wrap = el('div', 'lab-exp-reagents');
      for (const r of list) {
        const b = el('button', 'lab-btn lab-btn--sm lab-exp-reagent', { type: 'button' });
        b.appendChild(el('span', 'lab-exp-dot', { style: { background: r.color } }));
        b.appendChild(document.createTextNode(r.name));
        b.title = r.name + '（' + r.formula + '）';
        b.addEventListener('click', () => this._add(r));
        wrap.appendChild(b);
      }
      body.appendChild(el('div', 'lab-card', null,
        el('div', 'lab-exp-sub', { text: '加入' + title }),
        wrap));
    }

    // ---- 手输化学式（点按钮没列出来的药：直接写 H2SO4 / CuSO4 / KMnO4 …）----
    const fInput = el('input', 'lab-input lab-exp-formula', {
      type: 'text', placeholder: '输入化学式，如 H2SO4、CuSO4、Fe2O3', maxLength: 32,
      autocomplete: 'off', spellcheck: false,
      value: '',
    });
    const fBtn = el('button', 'lab-btn lab-btn--primary lab-btn--sm', { type: 'button', text: '加入' });
    fBtn.addEventListener('click', () => this._addFormula(fInput));
    fInput.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      ev.stopPropagation(); // 别让回车穿透到游戏输入
      this._addFormula(fInput);
    });
    body.appendChild(el('div', 'lab-card', null,
      el('div', 'lab-exp-sub', { text: '手输化学式' }),
      el('div', 'lab-exp-formula-row', null, fInput, fBtn),
      el('div', 'lab-muted', { text: '下标可直接写数字（H₂SO₄ 也行）；按物态自动判溶液 / 固体，数据表没收的物种也能加，只是不参与反应分析。' })));
    if (this._focusFormula) {
      this._focusFormula = false;
      setTimeout(() => { if (fInput.isConnected) fInput.focus(); }, 0);
    }

    // ---- 反应判定 ----
    const hit = this._predict();
    const resCard = el('div', 'lab-card', null, el('div', 'lab-exp-sub', { text: '反应分析' }));
    if (!hit) {
      const one = item.contents.length === 1;
      resCard.appendChild(el('div', 'lab-muted', {
        text: one
          ? '再加入一种能与它反应的药品；或者加热（下方放酒精灯 / 点加热按钮）试试它会不会受热分解。'
          : '这块组合不在预设实验库里（'+ item.contents.map((c) => c.formula).join(' + ') +'）——可以切到左上「化学」面板手输方程式，用引擎演算兜底。',
      }));
      body.appendChild(resCard);
      return;
    }
    const r = hit.result;
    if (!r || !r.ok) {
      resCard.appendChild(el('div', 'lab-warn', { text: '无法分析：' + ((r && (r.error || r.reason)) || '未知') }));
      body.appendChild(resCard);
      return;
    }
    if (hit.rule && hit.rule.title) {
      resCard.appendChild(el('div', 'lab-exp-title', { text: '预设实验：' + hit.rule.title }));
    }
    if (hit.rule && Array.isArray(hit.rule.fx) && hit.rule.fx.length) {
      const fxRow = el('div', 'lab-exp-fx');
      for (const f of hit.rule.fx) fxRow.appendChild(el('span', 'lab-exp-fx-tag', { text: FX_LABEL[f] || f }));
      resCard.appendChild(fxRow);
    }
    resCard.appendChild(el('div', 'lab-eq', { html: highlightCoefs(r.equation) }));
    resCard.appendChild(el('div', { style: { marginTop: '8px' } }, verdictBadge(r.verdict)));
    if (r.reason) {
      resCard.appendChild(el('div', 'lab-muted', { style: { marginTop: '6px' }, text: r.reason }));
    }
    const th = r.thermo || {};
    resCard.appendChild(el('div', 'lab-muted', {
      style: { marginTop: '6px' },
      text: 'ΔH = ' + fmtSigned(th.dH) + ' kJ/mol    ΔG = ' + fmtSigned(th.dG) +
        ' kJ/mol    K = ' + fmtNum(th.K),
    }));
    const allPhen = (r.phenomena || []).concat((hit.rule && hit.rule.fx) || []);
    const phen = describePhenomena(allPhen);
    if (phen.length) {
      const ul = el('ul', 'lab-phen', { style: { marginTop: '8px' } });
      for (const t of phen) ul.appendChild(el('li', null, { text: t }));
      resCard.appendChild(ul);
    }
    const can = r.verdict === 'feasible' || r.verdict === 'equilibrium';
    const goBtn = el('button', 'lab-btn lab-btn--primary' + (can ? '' : ' is-disabled'), { type: 'button', text: '开始反应' });
    goBtn.addEventListener('click', () => this._react());
    resCard.appendChild(el('div', 'lab-exp-actions', null, goBtn));
    body.appendChild(resCard);
  }

  _add(reagent) {
    const item = this._item;
    if (!item) return;
    this.lab.contentsAdd(item, reagent);
    this.onToast('已加入：' + reagent.name);
    this.render();
  }

  /** 手输化学式 → 解析校验 → 加入容器（失败只 toast 报错，不打断已输入内容） */
  _addFormula(input) {
    const item = this._item;
    if (!item || !input) return;
    let r;
    try {
      r = reagentFromFormula(input.value);
    } catch (e) {
      this.onToast('化学式无效：' + ((e && e.message) || e));
      if (input.isConnected) { input.focus(); input.select(); }
      return;
    }
    this.lab.contentsAdd(item, r);
    this.onToast(r.known
      ? ('已加入：' + r.name + '（' + r.formula + '，' + (r.kind === 'liquid' ? '溶液' : '固体') + '）')
      : ('已加入：' + r.formula + '（热力学数据表未收录，不参与反应分析）'));
    this._focusFormula = true;
    this.render();
  }

  _react() {
    const item = this._item;
    if (!item) return;
    const hit = this._predict();
    if (!hit || !hit.result || !hit.result.ok) {
      this.onToast('当前不能反应');
      return;
    }
    const v = hit.result.verdict;
    if (v === 'feasible' || v === 'equilibrium') {
      this.lab.applyReaction(item, hit);
      const t = hit.rule && hit.rule.title ? hit.rule.title : hit.result.equation;
      this.onToast('实验进行：' + t);
      this.render();
    } else {
      this.onToast('不反应：' + (hit.result.reason || v));
    }
  }
}

export default { LabExpPanel };
