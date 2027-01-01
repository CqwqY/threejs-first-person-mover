// 实验沙盒 · 容器实验面板（F 对准玻璃容器打开）
// ---------------------------------------------------------------------------
// 面板只负责这一个容器：往里面加药品（按分类的药品库 / 手输化学式实时预览外观）→
// 自动匹配反应规则 → 交给 chem 引擎算配平 / ΔG / 可行性 / 现象 → 点「开始反应」把结果落到容器上
// （LabScene 会改液体颜色、冒气泡、放沉淀、换内容物）。
// 另外提供「仪器互联」：用导气管把本容器连到附近的接收容器，气体产物沿连接送过去。
// 不常驻：只有 F 打开它，关掉就没了。
import { describePhenomena } from '../chem/index.js';
import { predictReaction, FX_LABEL } from '../chem/predict.js';
import { REAGENTS, REAGENT_CATEGORIES, reagentFromFormula, previewFormula } from '../chem/reagents.js';
import { formulaMw, doseMassOf } from '../chem/stoich.js';
import { reagentToolOf } from '../LabPour.js';
import { LAB_ITEMS } from '../LabScene.js';
import { el, fmtNum, fmtSigned, verdictBadge, panelShell, highlightCoefs } from './common.js';

const LABELS = new Map(LAB_ITEMS.map((i) => [i.name, i.label]));
LABELS.set('beaker_500', '烧杯 500mL');
LABELS.set('volumetric_flask', '容量瓶');
LABELS.set('gas_jar', '集气瓶');
LABELS.set('evaporating_dish', '蒸发皿');
LABELS.set('crucible', '坩埚');

const KIND_LABEL = { liquid: '液体', solid: '固体', gas: '气体' };
const STATE_LABEL = {
  aq: '水溶液', s: '固体', l: '液体', g: '气体',
};

function stateText(kind, state) {
  if (state && STATE_LABEL[state] && state !== 's') return STATE_LABEL[state];
  return KIND_LABEL[kind] || '物质';
}

export class LabExpPanel {
  constructor({ labScene, onToast } = {}) {
    this.lab = labScene;
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.shell = null;
    this._item = null;
    this._mounted = false;
    this._focusFormula = false; // 加完手输化学式后重画面板要把焦点还给输入框（连着加几种药不用重新点）
    this._cat = REAGENT_CATEGORIES[0] ? REAGENT_CATEGORIES[0][0] : 'acid'; // 当前展开的药品分类
    this._formulaText = '';     // 手输框内容（重画面板后保留，避免已输入的式子被清掉）
    this._raf = 0;              // 反应进度跟踪（rAF 句柄）
  }

  mount() {
    if (this._mounted) return this;
    this.shell = panelShell({ title: '实验', id: 'lab-exp-panel', onClose: () => this.close() });
    document.body.appendChild(this.shell.root);
    this._mounted = true;
    return this;
  }

  unmount() {
    this._stopTrack();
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
    this.shell.setTitle('实验 · ' + (LABELS.get(this._item.name) || this._item.name));
    this.shell.open();
    this.render();
  }

  close() {
    this._stopTrack();
    if (this.shell) this.shell.close();
    this._item = null;
  }

  _stopTrack() {
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0; }
  }

  /** 面板开着时用 rAF 跟踪反应进度条；反应结束自动重画一次面板 */
  _trackReaction(item, fill, txt) {
    this._stopTrack();
    const step = () => {
      this._raf = 0;
      if (!this.isOpen() || this._item !== item) return;
      const rx = typeof this.lab.getReactionProgress === 'function' ? this.lab.getReactionProgress(item) : null;
      if (!rx) { this.render(); return; }
      if (fill.isConnected) fill.style.width = Math.round(rx.progress * 100) + '%';
      if (txt.isConnected) txt.textContent = '进度 ' + Math.round(rx.progress * 100) + '% · 剩余约 ' + rx.remaining.toFixed(1) + ' s';
      this._raf = requestAnimationFrame(step);
    };
    this._raf = requestAnimationFrame(step);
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
    this._stopTrack();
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
        const massTxt = Number(c.mass) > 0 ? ' ' + (Number(c.mass) >= 10 ? Number(c.mass).toFixed(0) : Number(c.mass).toFixed(1)) + ' g' : '';
        const chip = el('span', 'lab-exp-chip', null,
          el('span', 'lab-exp-dot', { style: { background: c.color || '#cfe8ff' } }),
          label + massTxt);
        if (c.mol != null && c.mw) chip.title = c.formula + '：' + c.mass + ' g ÷ ' + c.mw + ' g/mol = ' + c.mol.toFixed(4) + ' mol';
        chipRow.appendChild(chip);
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
      // 加热也是直接开始：点加热后符合条件的受热分解 / 高温反应立即启动
      if (item.heated) this._autoStart();
      this.render();
    });
    body.appendChild(el('div', 'lab-card', null,
      el('div', 'lab-muted', {
        text: heated
          ? ('加热中' + (heatAuto ? '（下方酒精灯火焰）' : '（面板加热 Δ）') + '，按 373 K 计算')
          : '未加热（298 K）—— 用酒精灯放在容器下方，或点这里加热',
      }),
      el('div', 'lab-exp-actions', null, heatBtn)));

    // ---- 加入药品：按分类（酸 / 碱 / 盐 / 单质 / 氧化物 / 有机物 / 指示剂）----
    const catRow = el('div', 'lab-exp-cats');
    for (const [cat, title] of REAGENT_CATEGORIES) {
      const n = REAGENTS.filter((r) => r.category === cat).length;
      if (!n) continue;
      const b = el('button', 'lab-exp-cat' + (cat === this._cat ? ' is-active' : ''), {
        type: 'button', text: title,
      });
      b.title = title + '（' + n + ' 种）';
      b.addEventListener('click', () => { this._cat = cat; this.render(); });
      catRow.appendChild(b);
    }
    const list = REAGENTS.filter((r) => r.category === this._cat);
    const wrap = el('div', 'lab-exp-reagents');
    for (const r of list) {
      const b = el('button', 'lab-btn lab-btn--sm lab-exp-reagent', { type: 'button' });
      b.appendChild(el('span', 'lab-exp-dot', { style: { background: r.color } }));
      b.appendChild(document.createTextNode(r.name));
      b.title = r.name + '（' + r.formula + '）' + (r.note ? '：' + r.note : '');
      b.addEventListener('click', () => this._add(r));
      wrap.appendChild(b);
    }
    if (!list.length) wrap.appendChild(el('span', 'lab-muted', { text: '这一分类暂时没有药品' }));
    body.appendChild(el('div', 'lab-card', null,
      el('div', 'lab-exp-sub', { text: '加入药品' }),
      catRow,
      wrap));

    // ---- 手输化学式（点按钮没列出来的药：直接写 H2SO4 / CuSO4 / KMnO4 …），实时显示外观预览 ----
    const fInput = el('input', 'lab-input lab-exp-formula', {
      type: 'text', placeholder: '输入化学式，如 H2SO4、CuSO4、Fe2O3', maxLength: 40,
      autocomplete: 'off', spellcheck: false,
      value: this._formulaText || '',
    });
    const preview = el('div', 'lab-exp-preview');
    const updatePreview = () => this._renderPreview(preview, fInput.value);
    fInput.addEventListener('input', () => {
      this._formulaText = fInput.value;
      updatePreview();
    });
    fInput.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      ev.stopPropagation(); // 别让回车穿透到游戏输入
      this._addFormula(fInput);
    });
    const fBtn = el('button', 'lab-btn lab-btn--primary lab-btn--sm', { type: 'button', text: '加入' });
    fBtn.addEventListener('click', () => this._addFormula(fInput));
    body.appendChild(el('div', 'lab-card', null,
      el('div', 'lab-exp-sub', { text: '手输化学式' }),
      el('div', 'lab-exp-formula-row', null, fInput, fBtn),
      preview,
      el('div', 'lab-muted', { text: '下标可直接写数字（H₂SO₄ 也行）。外观按化学式匹配真实颜色 / 物态；数据表没收的物种也能加，只是不参与反应演算。' })));
    updatePreview();
    if (this._focusFormula) {
      this._focusFormula = false;
      setTimeout(() => { if (fInput.isConnected) { fInput.focus(); fInput.setSelectionRange(fInput.value.length, fInput.value.length); } }, 0);
    }

    // ---- 仪器互联（导气管连接附近容器，气体产物沿连接送过去）----
    body.appendChild(this._renderLinks(item));

    // ---- 反应判定 ----
    const resCard = el('div', 'lab-card', null, el('div', 'lab-exp-sub', { text: '反应分析' }));
    // 反应中（有进度条）：面板开着时用 rAF 跟踪进度，别让用户以为卡住
    const rxNow = typeof this.lab.getReactionProgress === 'function' ? this.lab.getReactionProgress(item) : null;
    if (rxNow) {
      resCard.appendChild(el('div', 'lab-exp-title', { text: '反应进行中 · ' + rxNow.label }));
      const bar = el('div', 'lab-exp-progress');
      const fill = el('div', 'lab-exp-progress-fill');
      fill.style.width = Math.round(rxNow.progress * 100) + '%';
      bar.appendChild(fill);
      const txt = el('div', 'lab-muted', { style: { marginTop: '6px' }, text: '进度 ' + Math.round(rxNow.progress * 100) + '% · 剩余约 ' + rxNow.remaining.toFixed(1) + ' s' });
      resCard.appendChild(bar);
      resCard.appendChild(txt);
      if (rxNow.limiting) {
        resCard.appendChild(el('div', 'lab-muted', {
          style: { marginTop: '4px' },
          text: '按相对分子质量换算：限量反应物 ' + rxNow.limiting + '，反应进度 ξ = ' + rxNow.extent.toFixed(4) +
            ' mol，预计生成产物 ' + rxNow.productMass.toFixed(2) + ' g',
        }));
      }
      resCard.appendChild(el('div', 'lab-muted', { style: { marginTop: '6px' }, text: '颜色 / 液面 / 沉淀 / 气泡按反应速率逐渐变化，结束后才换成最终产物（过量反应物会留下）。' }));
      body.appendChild(resCard);
      this._trackReaction(item, fill, txt);
      return;
    }
    const hit = this._predict();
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

  /** 手输框下方的外观预览：颜色块 + 名称 / 化学式 / 物态 / 备注 + 数据来源标记 */
  _renderPreview(box, raw) {
    if (!box) return;
    box.textContent = '';
    const text = String(raw == null ? '' : raw).trim();
    if (!text) {
      box.appendChild(el('span', 'lab-muted', { text: '输入化学式即可预览外观（颜色 / 物态）' }));
      box.className = 'lab-exp-preview is-empty';
      return;
    }
    const p = previewFormula(text);
    if (p && p.error) {
      box.className = 'lab-exp-preview is-bad';
      box.appendChild(el('span', 'lab-warn', { text: '无法识别：' + p.error }));
      return;
    }
    box.className = 'lab-exp-preview is-ok';
    const sw = el('span', 'lab-exp-swatch', { style: { background: p.color || '#cfe8ff' }, title: p.color || '' });
    const info = el('div', 'lab-exp-prev-info');
    const line1 = el('div', 'lab-exp-prev-name');
    line1.appendChild(el('b', null, { text: p.name && p.name !== p.formula ? p.name : p.formula }));
    line1.appendChild(el('span', 'lab-exp-prev-formula', { text: p.name && p.name !== p.formula ? '（' + p.formula + '）' : '' }));
    line1.appendChild(el('span', 'lab-exp-tag', { text: stateText(p.kind, p.state) }));
    if (p.estimated) line1.appendChild(el('span', 'lab-exp-tag is-est', { text: '推算外观' }));
    else if (p.appearanceKnown) line1.appendChild(el('span', 'lab-exp-tag is-real', { text: '真实外观' }));
    if (!p.known) line1.appendChild(el('span', 'lab-exp-tag is-warn', { text: '热力学表未收录' }));
    info.appendChild(line1);
    if (p.note) info.appendChild(el('div', 'lab-exp-prev-note', { text: p.note }));
    const mw = formulaMw(p.formula);
    if (mw) {
      const dose = doseMassOf(p);
      info.appendChild(el('div', 'lab-muted', {
        text: 'M = ' + mw.toFixed(2) + ' g/mol · 每次加入 ' + dose + ' g（' + (dose / mw).toFixed(4) + ' mol）',
      }));
    }
    info.appendChild(el('div', 'lab-muted', {
      text: p.known ? '可参与反应演算' : '可加入容器作为外观展示，但不参与反应分析（数据表未收录）',
    }));
    box.appendChild(sw);
    box.appendChild(info);
  }

  /** 仪器互联卡片：已连接列表 + 附近可连接容器 */
  _renderLinks(item) {
    const card = el('div', 'lab-card');
    card.appendChild(el('div', 'lab-exp-sub', { text: '仪器互联 · 导气管' }));
    const links = typeof this.lab.linksOf === 'function' ? this.lab.linksOf(item) : [];
    const nameOf = (id) => {
      const p = (this.lab.placed || []).find((x) => x.id === id);
      return p ? (LABELS.get(p.name) || p.name) : '已移除';
    };
    if (links.length) {
      for (const l of links) {
        const outgoing = l.aId === item.id;
        const other = outgoing ? l.bId : l.aId;
        const row = el('div', 'lab-exp-link-row');
        row.appendChild(el('span', 'lab-exp-link-txt', {
          text: (outgoing ? '气体 → ' : '气体 ← ') + nameOf(other),
        }));
        const cut = el('button', 'lab-btn lab-btn--sm', { type: 'button', text: '断开' });
        cut.addEventListener('click', () => {
          this.lab.unlink(l.id);
          this.onToast('已断开连接');
          this.render();
        });
        row.appendChild(cut);
        card.appendChild(row);
      }
    } else {
      card.appendChild(el('div', 'lab-muted', { text: '还没有连接。连上后，这里产生的气体（H2 / CO2 / O2…）会沿导气管送进接收容器。' }));
    }
    const cands = typeof this.lab.linkCandidates === 'function'
      ? this.lab.linkCandidates(item).filter((c) => !c.linked)
      : [];
    if (cands.length) {
      const row = el('div', 'lab-exp-link-cands');
      for (const c of cands.slice(0, 6)) {
        const res = this.lab.canLink(item, c.item);
        const b = el('button', 'lab-btn lab-btn--sm' + (res.ok ? '' : ' is-disabled'), {
          type: 'button',
          text: '连到 ' + (LABELS.get(c.item.name) || c.item.name) + '（' + c.dist.toFixed(2) + 'm）',
        });
        b.title = res.ok ? '用导气管连接' : res.reason;
        b.addEventListener('click', () => {
          const r = this.lab.linkItems(item, c.item);
          this.onToast(r.ok ? ('已连接：' + (LABELS.get(item.name) || item.name) + ' → ' + (LABELS.get(c.item.name) || c.item.name)) : ('不能连接：' + (r.reason || '未知')));
          this.render();
        });
        row.appendChild(b);
      }
      card.appendChild(row);
    } else {
      card.appendChild(el('div', 'lab-muted', { text: '附近没有可连接的容器（接收容器：集气瓶 / 试管 / 烧杯 / 锥形瓶 / 圆底烧瓶 / 容量瓶 / 量筒 / 水槽，距离 ≤ 1.1 m）。' }));
    }
    return card;
  }

  _add(reagent) {
    const item = this._item;
    if (!item) return;
    const tip = reagentToolOf(reagent, item.name);
    // 真实取用流程：先出试剂瓶 → 倾倒 / 胶头滴管 / 药匙 / 镊子 → 进入容器后才自动开始反应
    if (typeof this.lab.pourReagent === 'function') {
      this.onToast('取用 ' + (reagent.name || reagent.formula) + '（' + tip.label + '）…');
      this.lab.pourReagent(item, reagent).then((ok) => {
        if (!ok || this._item !== item) return;
        const started = this._autoStart();
        if (!started) this.onToast('已加入：' + reagent.name + '（' + tip.label + '）');
        this.render();
      });
      return;
    }
    this.lab.contentsAdd(item, reagent);
    // 化学变化是直接开始的：加进去只要满足反应条件就立刻启动（不需要再点「开始反应」）
    const started = this._autoStart();
    if (!started) this.onToast('已加入：' + reagent.name);
    this.render();
  }

  /** 尝试自动开始反应：满足条件（可反应 / 达平衡）就启动；已在反应中或条件不满足返回 false */
  _autoStart() {
    const item = this._item;
    if (!item) return false;
    if (typeof this.lab.getReactionProgress === 'function' && this.lab.getReactionProgress(item)) return false;
    const hit = this._predict();
    if (!hit || !hit.result || !hit.result.ok) return false;
    const v = hit.result.verdict;
    if (v !== 'feasible' && v !== 'equilibrium') return false;
    return this._begin(hit);
  }

  /** 真正启动反应：落到场景（按速率推进）+ 提示 + 重画 */
  _begin(hit) {
    const item = this._item;
    if (!item) return false;
    const rx = this.lab.applyReaction(item, hit);
    const t = hit.rule && hit.rule.title ? hit.rule.title : hit.result.equation;
    this.onToast('反应开始：' + t + (rx && rx.duration ? '（约 ' + rx.duration.toFixed(1) + ' 秒完成）' : ''));
    return true;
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
    this._formulaText = '';
    this._focusFormula = true;
    const kt = stateText(r.kind, r.state);
    const tip = reagentToolOf(r, item.name);
    const label = r.name && r.name !== r.formula ? (r.name + '（' + r.formula + '，' + kt + '）') : (r.formula + '（' + kt + '）');
    const done = () => {
      if (this._item !== item) return;
      this._focusFormula = true;
      const started = this._autoStart();
      if (!started) {
        this.onToast(r.known
          ? ('已加入：' + label + (r.estimated ? ' · 外观按组成推算' : '') + '（' + tip.label + '）')
          : ('已加入：' + r.formula + '（' + kt + ' · 热力学数据表未收录，不参与反应分析）'));
      }
      this.render();
    };
    if (typeof this.lab.pourReagent === 'function') {
      this.onToast('取用 ' + (r.name && r.name !== r.formula ? r.name : r.formula) + '（' + tip.label + '）…');
      this.lab.pourReagent(item, r).then((ok) => { if (ok) done(); });
      this.render();
      return;
    }
    this.lab.contentsAdd(item, r);
    const started = this._autoStart();
    if (!started) {
      this.onToast(r.known
        ? ('已加入：' + label + (r.estimated ? ' · 外观按组成推算' : ''))
        : ('已加入：' + r.formula + '（' + kt + ' · 热力学数据表未收录，不参与反应分析）'));
    }
    this.render();
  }

  _react() {
    const item = this._item;
    if (!item) return;
    if (typeof this.lab.getReactionProgress === 'function' && this.lab.getReactionProgress(item)) {
      this.onToast('反应正在进行中…');
      return;
    }
    const hit = this._predict();
    if (!hit || !hit.result || !hit.result.ok) {
      this.onToast('当前不能反应');
      return;
    }
    const v = hit.result.verdict;
    if (v === 'feasible' || v === 'equilibrium') {
      this._begin(hit);
      this.render();
    } else {
      this.onToast('不反应：' + (hit.result.reason || v));
    }
  }
}

export default { LabExpPanel };
