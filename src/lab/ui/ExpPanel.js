// 实验沙盒 · 容器实验面板（F 对准玻璃容器打开）
// ---------------------------------------------------------------------------
// 面板只负责这一个容器：往里面加药品（按分类的药品库 / 手输化学式实时预览外观）→
// 自动匹配反应规则 → 交给 chem 引擎算配平 / ΔG / 可行性 / 现象 → 点「开始反应」把结果落到容器上
// （LabScene 会改液体颜色、冒气泡、放沉淀、换内容物）。
// 另外提供「仪器互联」：用导气管把本容器连到附近的接收容器，气体产物沿连接送过去。
// 不常驻：只有 F 打开它，关掉就没了。
import { describePhenomena } from '../chem/index.js';
import { gasAppearance, describeAppearance } from '../chem/appearance.js';
import { predictReaction, FX_LABEL } from '../chem/predict.js';
import { REAGENTS, REAGENT_CATEGORIES, reagentFromFormula, previewFormula } from '../chem/reagents.js';
import { formulaMw, doseMassOf } from '../chem/stoich.js';
import { AIR_COMPOSITION, AIR_MW, AIR_DENSITY, airCompositionText, gasDensity, densityRatio, gasLayer, collectMethod } from '../chem/atmosphere.js';
import { heatCapacity, transitionsOf, phaseName } from '../chem/phase.js';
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
    this._flowTimer = 0;        // 气路/流动历史实时刷新（interval 句柄）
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

  openFor(item, opts = {}) {
    if (!this.shell) this.mount();
    this._item = item || null;
    this._focusPose = opts && opts.focusPose ? opts.focusPose : null;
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
    if (this._flowTimer) { clearInterval(this._flowTimer); this._flowTimer = 0; }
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
    const focusPose = this._focusPose;
    this._focusPose = null;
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
        const m = Number(c.mass) || 0;
        const massTxt = m > 0
          ? ' ' + (m >= 10 ? m.toFixed(1) : m >= 1 ? m.toFixed(2) : m >= 0.001 ? m.toFixed(3) : (m * 1000).toFixed(2) + ' mg')
            + (m >= 0.001 ? ' g' : '')
          : '';
        const chip = el('span', 'lab-exp-chip', null,
          el('span', 'lab-exp-dot', { style: { background: c.color || '#cfe8ff' } }),
          label + massTxt);
        if (c.mol != null && c.mw) chip.title = c.formula + '：' + c.mass + ' g ÷ ' + c.mw + ' g/mol = ' + c.mol.toFixed(4) + ' mol';
        chipRow.appendChild(chip);
      }
    }
    // ---- 空气中的气体成分 + 室温（容器里的空气也要看得见，不能只显示加入的药品）----
    const gasComp = this.lab && this.lab.gasNetwork && typeof this.lab.gasNetwork.get === 'function'
      ? this.lab.gasNetwork.get(item.id) : null;
    const compNow = gasComp && typeof gasComp.composition === 'function' ? gasComp.composition() : null;
    if (compNow) {
      const totalMol = Object.values(compNow).reduce((s, v) => s + (Number(v) || 0), 0);
      const proj = this.lab.gasNetwork.project ? this.lab.gasNetwork.project(item.id) : null;
      const TK = proj && Number(proj.temperatureK) > 0 ? Number(proj.temperatureK) : 298.15;
      const airRow = el('div', 'lab-exp-chips lab-exp-air-chips');
      airRow.appendChild(el('span', 'lab-exp-air-label', {
        text: '室温 25 °C（298 K）· 空气中的气体',
        title: '环境温度 25 °C / 298.15 K；容器内空气按真实气压/温度计算摩尔数',
      }));
      let airShown = 0;
      for (const a of AIR_COMPOSITION) {
        const mol = Number(compNow[a.formula]) || 0;
        if (mol <= 1e-7) continue;
        const pct = totalMol > 0 ? (mol / totalMol) * 100 : 0;
        const chip = el('span', 'lab-exp-chip lab-exp-chip--air', {
          text: a.name + ' ' + (pct >= 1 ? pct.toFixed(1) : pct.toFixed(2)) + '%',
          title: a.formula + '：' + (mol >= 0.001 ? mol.toFixed(4) + ' mol' : (mol * 1000).toFixed(2) + ' mmol')
            + '，占容器内气体 ' + pct.toFixed(2) + '%',
        });
        airRow.appendChild(chip);
        airShown++;
      }
      if (!airShown) {
        airRow.appendChild(el('span', 'lab-muted', { text: '容器内已无空气（被排尽）' }));
      }
      if (Math.abs(TK - 298.15) > 0.5) {
        airRow.appendChild(el('span', 'lab-muted', { text: '· 容器内 ' + TK.toFixed(1) + ' K（' + (TK - 273.15).toFixed(1) + ' °C）' }));
      }
      chipRow.appendChild(airRow);
    }
    // ---- 顶部紧凑操作条：内容物 + 清空 / 加热 / 倒置 / 倾斜 一屏可见，不堆大按钮 ----
    const topCard = el('div', 'lab-card lab-exp-toolbar');
    const topHead = el('div', 'lab-card-head');
    topHead.appendChild(el('div', 'lab-exp-sub', { text: '容器内' }));
    const clearBtn = el('button', 'lab-btn lab-btn--xs', { type: 'button', text: '清空', title: '清空容器' });
    clearBtn.addEventListener('click', () => {
      this.lab.contentsClear(item);
      this.onToast('已清空容器');
      this.render();
    });
    topHead.appendChild(clearBtn);
    topCard.appendChild(topHead);
    topCard.appendChild(chipRow);

    const actRow = el('div', 'lab-exp-actions lab-exp-actions--compact');
    const heated = this._heat();
    const heatAuto = this.lab.hasHeatUnder(item);
    const heatBtn = el('button', 'lab-btn lab-btn--xs' + (item.heated ? ' lab-btn--primary' : ''), {
      type: 'button', text: item.heated ? '停热' : '加热',
      title: heated
        ? ('加热中' + (heatAuto ? '（下方酒精灯火焰）' : '（面板加热 Δ）') + '，按 373 K 计算；点此停止')
        : '未加热（298 K）—— 用酒精灯放在容器下方，或点此加热',
    });
    heatBtn.addEventListener('click', () => {
      item.heated = !item.heated;
      // 加热也是直接开始：点加热后符合条件的受热分解 / 高温反应立即启动
      if (item.heated) this._autoStart();
      this.render();
    });
    actRow.appendChild(heatBtn);
    if (typeof this.lab.setPose === 'function') {
      const pitch = item.pose ? Math.round(item.pose.pitch) : (item.tiltDeg || 0);
      const yaw = item.pose ? Math.round(item.pose.yaw) : (item.rotY || 0);
      const pitchBtn = el('button', 'lab-btn lab-btn--xs' + (pitch ? ' lab-btn--primary' : ''), {
        type: 'button', text: '倾角 ' + pitch + '°',
        title: '打开姿态滑条连续调节倾角（0° 正放 / 90° 横放 / 180° 倒置）',
      });
      pitchBtn.addEventListener('click', () => this._focusPoseSlider('pitch'));
      actRow.appendChild(pitchBtn);
      const yawBtn = el('button', 'lab-btn lab-btn--xs' + (yaw ? ' lab-btn--primary' : ''), {
        type: 'button', text: '朝向 ' + yaw + '°',
        title: '打开姿态滑条连续调节朝向（-180° ~ 180°）',
      });
      yawBtn.addEventListener('click', () => this._focusPoseSlider('yaw'));
      actRow.appendChild(yawBtn);
      const roll = item.pose ? Math.round(Number(item.pose.roll) || 0) : 0;
      const rollBtn = el('button', 'lab-btn lab-btn--xs' + (roll ? ' lab-btn--primary' : ''), {
        type: 'button', text: '滚转 ' + roll + '°',
        title: '打开姿态滑条连续调节滚转（绕自身竖轴 -180° ~ 180°，也可按 G 后用三轴手柄）',
      });
      rollBtn.addEventListener('click', () => this._focusPoseSlider('roll'));
      actRow.appendChild(rollBtn);
    }
    topCard.appendChild(actRow);
    body.appendChild(topCard);

    // ---- 姿态滑条：连续可调，手机端拖动不被页面滚动吃掉 ----
    if (typeof this.lab.setPose === 'function') {
      body.appendChild(this._renderPose(item));
      if (focusPose) setTimeout(() => this._focusPoseSlider(focusPose), 0);
    }
    // ---- 气囊 / 阀门专属控件 ----
    const dev = this._renderDevice(item);
    if (dev) body.appendChild(dev);

    // ---- 环境空气与气体密度（折叠信息，默认一行摘要，有气体时自动展开）----
    const air = item.air;
    const gasCards = (item.contents || []).filter((c) => c.kind === 'gas');
    const airCard = el('details', 'lab-card lab-card-fold', {
      open: gasCards.length > 0,
    });
    airCard.appendChild(el('summary', 'lab-exp-sub', {
      text: '环境空气与气体密度 · ρ=' + AIR_DENSITY.toFixed(3) + ' g/L'
        + (gasCards.length ? ' · ' + gasCards.length + ' 种气体' : ''),
    }));
    const airDetail = el('div', 'lab-card-fold-body');
    airDetail.appendChild(el('div', 'lab-muted', {
      text: '环境空气：' + airCompositionText() + ' · M=' + AIR_MW.toFixed(2) +
        ' g/mol · ρ=' + AIR_DENSITY.toFixed(3) + ' g/L（25°C / 1 atm）' +
        (air ? '；本容器 ' + air.volumeL.toFixed(2) + ' L，空气余量 ' + Math.round(air.fraction * 100) + '%' : ''),
    }));
    for (const c of gasCards) {
      const rho = c.density != null ? c.density : gasDensity(c.formula);
      const ratio = c.ratio != null ? c.ratio : densityRatio(c.formula);
      const layer = gasLayer(c.formula);
      const method = collectMethod(c.formula, !!item.inverted);
      const methodTxt = method === 'upward' ? '向上排空气法（瓶口向上）'
        : method === 'downward' ? '向下排空气法（瓶口向下）'
          : '正放留不住，需倒置集气瓶';
      const ga = gasAppearance(c.formula);
      const swatch = el('span', 'lab-exp-dot', {
        style: { background: ga.color, borderColor: ga.colored ? ga.color : '#6b7280' },
      });
      airDetail.appendChild(el('div', 'lab-muted', {
        style: { marginTop: '4px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
      }, swatch, document.createTextNode(
        (c.name || c.formula) + '（' + ga.label + '）：ρ=' + (rho ? rho.toFixed(3) : '?') +
        ' g/L（空气的 ' + (ratio ? ratio.toFixed(2) : '?') + ' 倍）· ' +
        (layer === 'heavy' ? '比空气重，沉在底部' : layer === 'light' ? '比空气轻，浮在上方' : '密度接近空气') +
        ' · ' + methodTxt,
      )));
    }
    airCard.appendChild(airDetail);
    body.appendChild(airCard);

    // ---- 加药入口：一行提示，不占一整张卡 ----
    body.appendChild(el('div', 'lab-exp-guide lab-exp-inline-tip', {
      text: '加药：东墙试剂架取瓶 → 手持对准本容器 E 倾倒（自动开始反应）',
    }));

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

  /** 姿态连续滑条（倾角 / 朝向），替代旧的跳档按钮 */
  _renderPose(item) {
    const card = el('div', 'lab-card lab-pose-card');
    card.appendChild(el('div', 'lab-exp-sub', { text: '姿态调节 · 连续可调' }));
    const mk = (key, label, min, max, val) => {
      const row = el('div', 'lab-pose-row');
      const input = el('input', 'lab-pose-range', { type: 'range', min: String(min), max: String(max), step: '1', value: String(val) });
      input.dataset.pose = key;
      const num = el('span', 'lab-pose-val', { text: val + '°' });
      input.addEventListener('input', () => {
        const v = Number(input.value);
        num.textContent = v + '°';
        this.lab.setPose(item, { [key]: v }, { live: true });
      });
      input.addEventListener('change', () => {
        if (typeof this.lab.commitPose === 'function') this.lab.commitPose(item);
        this.onToast(label + ' ' + num.textContent + '（液面按重力保持水平，超过临界角溢出）');
      });
      row.append(el('span', 'lab-pose-label', { text: label }), input, num);
      return row;
    };
    const pitch = item.pose ? Math.round(item.pose.pitch) : (item.tiltDeg || 0);
    const yaw = item.pose ? Math.round(item.pose.yaw) : (item.rotY || 0);
    const roll = item.pose ? Math.round(Number(item.pose.roll) || 0) : 0;
    card.appendChild(mk('pitch', '倾角', 0, 180, pitch));
    card.appendChild(mk('yaw', '朝向', -180, 180, yaw));
    card.appendChild(mk('roll', '滚转', -180, 180, roll));
    const quick = el('div', 'lab-pose-quick');
    for (const [txt, p] of [['正放 0°', 0], ['横放 90°', 90], ['倒置 180°', 180]]) {
      const b = el('button', 'lab-btn lab-btn--xs', { type: 'button', text: txt });
      b.addEventListener('click', () => { this.lab.setPose(item, { pitch: p }); this.render(); });
      quick.appendChild(b);
    }
    const reset = el('button', 'lab-btn lab-btn--xs', { type: 'button', text: '复位' });
    reset.addEventListener('click', () => { this.lab.setPose(item, { pitch: 0, yaw: item.rotY || 0, roll: 0 }); this.render(); });
    quick.appendChild(reset);
    card.appendChild(quick);
    return card;
  }

  /** 聚焦某条姿态滑条（提示条「倾角 / 朝向」按钮跳转过来） */
  _focusPoseSlider(key) {
    const card = this.shell && this.shell.body.querySelector('.lab-pose-card');
    if (!card) return;
    if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'nearest' });
    const inp = card.querySelector('input[data-pose="' + key + '"]');
    if (inp && inp.focus) inp.focus();
  }

  /** 阀门开度 / 气囊储气控件 */
  _renderDevice(item) {
    if (item.name === 'gas_valve') {
      const card = el('div', 'lab-card');
      card.appendChild(el('div', 'lab-exp-sub', { text: '气路阀门 · 开度控制' }));
      const open = item.valveOpen !== false;
      const flow = Math.round((Number(item.valveFlow) || 0) * 100);
      const btn = el('button', 'lab-btn lab-btn--sm' + (open ? ' lab-btn--primary' : ''), {
        type: 'button', text: open ? '阀门已开 · 点击关闭' : '阀门已关 · 点击打开',
      });
      btn.addEventListener('click', () => { this.lab.toggleValve(item); this.render(); });
      const row = el('div', 'lab-pose-row');
      const range = el('input', 'lab-pose-range', { type: 'range', min: '0', max: '100', step: '5', value: String(flow) });
      const num = el('span', 'lab-pose-val', { text: flow + '%' });
      range.addEventListener('input', () => {
        const v = Number(range.value);
        num.textContent = v + '%';
        this.lab.setValveFlow(item, v / 100);
      });
      row.append(el('span', 'lab-pose-label', { text: '开度' }), range, num);
      card.append(btn, row, el('div', 'lab-muted', { text: '串联在导气管之间，关闭即阻断整条下游气路；开度决定通过流量。' }));
      return card;
    }
    if (item.name === 'gas_bag') {
      const card = el('div', 'lab-card');
      card.appendChild(el('div', 'lab-exp-sub', { text: '气囊 · 储气 2 L' }));
      const comp = this.lab.gasNetwork && this.lab.gasNetwork.get(item.id);
      const bag = comp ? comp.massByFormula() : (item.bagGas || {});
      const airSet = new Set(AIR_COMPOSITION.map((a) => a.formula));
      const entries = Object.entries(bag).filter(([f, m]) => Number(m) > 0 && !airSet.has(f));
      if (!entries.length) {
        card.appendChild(el('div', 'lab-muted', { text: '尚未收集气体：用导气管把产气容器连到气囊即可收集（任意密度气体均可）。' }));
      } else {
        for (const [f, m] of entries) {
          const dot = el('span', 'lab-exp-dot', { style: { background: gasAppearance(f).color } });
          card.appendChild(el('div', 'lab-muted', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, dot,
            document.createTextNode((describeAppearance(f).name || f) + '（' + f + '） ' + Number(m).toFixed(2) + ' g')));
        }
        const rel = el('button', 'lab-btn lab-btn--sm lab-btn--primary', { type: 'button', text: '放气（送回相连容器 / 排入空气）' });
        rel.addEventListener('click', () => { this.lab.releaseBag(item); this.render(); });
        card.appendChild(rel);
      }
      return card;
    }
    return null;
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
  /**
   * 只读气路拓扑 + 热力学状态 + 物质流动历史。
   * 气路不再有「连到 X」按钮：实物把带孔胶塞塞进容器、导气管捅进塞孔、橡胶软管套住两根导管，
   * 端口几何重合即由 GasNetwork 自动建边。这里只展示真实物理状态与流动记录。
   */
  _renderLinks(item) {
    const card = el('div', 'lab-card lab-gas-card');
    card.appendChild(el('div', 'lab-exp-sub', { text: '气路 · 热力学 · 物质流动' }));
    const nameOf = (id) => {
      const p = (this.lab.placed || []).find((x) => x.id === id);
      return p ? (LABELS.get(p.name) || p.name) : (id === 'air' ? '外界空气' : '已移除');
    };
    const proj = this.lab.gasNetwork && this.lab.gasNetwork.project(item.id);
    const T = item.temperatureK != null ? item.temperatureK : 298.15;
    const C = heatCapacity(item.contents || []);
    const lines = [
      '温度 ' + T.toFixed(1) + ' K（' + (T - 273.15).toFixed(1) + ' °C） · 体系热容 ' + C.toFixed(1) + ' J/K',
    ];
    if (proj) {
      lines.push('气腔 ' + proj.volumeL.toFixed(3) + ' L · 压强 ' + proj.pressureKPa.toFixed(1) + ' kPa'
        + ' · ' + (proj.sealed ? '胶塞密封' : '敞口（' + (proj.mouthDir === 'down' ? '瓶口向下' : proj.mouthDir === 'side' ? '侧倾' : '瓶口向上') + '）'));
    }
    const trans = transitionsOf(item.contents || [], T);
    if (trans.length) {
      lines.push('相变点：' + trans.slice(0, 4).map((t) =>
        (describeAppearance(t.formula).name || t.formula) + ' ' + phaseName(t.formula, t.from) +
        '→' + phaseName(t.formula, t.to) + ' @' + t.T.toFixed(1) + ' K').join('；'));
    }
    for (const s of lines) card.appendChild(el('div', 'lab-muted', { text: s }));

    const links = typeof this.lab.linksOf === 'function' ? this.lab.linksOf(item) : [];
    card.appendChild(el('div', 'lab-exp-sub', { style: { marginTop: '8px' }, text: '物理连通（端口重合，' + links.length + ' 条）' }));
    if (links.length) {
      for (const l of links) {
        const outgoing = l.aId === item.id;
        const other = outgoing ? l.bId : l.aId;
        card.appendChild(el('div', 'lab-muted', {
          text: (outgoing ? '→ ' : '← ') + nameOf(other) + ' · ' + (l.mechanism || '物理端口连通')
            + (outgoing ? '（拆开须取下对应橡胶管 / 导管）' : ''),
        }));
      }
    } else {
      card.appendChild(el('div', 'lab-muted', { text: '未接入气路：手持带孔胶塞塞入容器口，再把导气管捅进塞孔。' }));
    }

    // 物质流动历史：由 GasNetwork.flowLog 记录真实输运机制，每 1.2 s 增量刷新
    card.appendChild(el('div', 'lab-exp-sub', { style: { marginTop: '8px' }, text: '物质流动历史（对准此容器）' }));
    const list = el('div', 'lab-flow-list');
    const fillFlow = () => {
      list.textContent = '';
      const flows = this.lab.gasNetwork && typeof this.lab.gasNetwork.flowsOf === 'function'
        ? this.lab.gasNetwork.flowsOf(item.id, 12) : [];
      if (!flows.length) {
        list.appendChild(el('div', 'lab-muted', { text: '暂无流动；产气或倾倒后将记录压强输运 / 浮力分层 / 瓶口逸出。' }));
        return;
      }
      for (const f of flows) {
        const from = f.from === 'air' ? '空气' : (f.from === 'external' ? '生成' : nameOf(f.from));
        const to = f.to === 'air' ? '空气' : nameOf(f.to);
        const mol = f.mol < 0.001 ? (f.mol * 1000).toFixed(2) + ' mmol' : f.mol.toFixed(4) + ' mol';
        list.appendChild(el('div', 'lab-flow-row', {
          text: f.formula + ' · ' + mol + ' · ' + from + ' → ' + to + ' · ' + f.mechanism,
        }));
      }
    };
    fillFlow();
    card.appendChild(list);
    this._flowTimer = setInterval(() => {
      if (!this.isOpen() || this._item !== item || !list.isConnected) {
        clearInterval(this._flowTimer); this._flowTimer = 0;
        return;
      }
      fillFlow();
    }, 1200);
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
