// 实验沙盒 · 化学分析面板
// ---------------------------------------------------------------------------
// 输入方程式 → 调化学引擎 → 展示配平结果、判定徽章、热力学数据、现象。
// 判定理由原样显示（里面带 ΔG / ΔE 数值和公式），让玩家看到「为什么能/不能反应」。
import { analyze as chemAnalyze } from '../chem/index.js';
import { el, fmtNum, fmtSigned, verdictBadge, panelShell, highlightCoefs, escHtml } from './common.js';
import { FormulaKeyboard } from './FormulaKeyboard.js';

export class ChemPanel {
  constructor({ analyzeFn } = {}) {
    this.analyzeFn = analyzeFn || chemAnalyze;
    this.shell = null;
    this._input = null;
    this._forceFast = null;
    this._tempInput = null;
    this._resultBox = null;
    this._last = null;
  }

  mount(container) {
    const host = container || document.body;
    this.shell = panelShell({ title: '化学分析', id: 'lab-chem-panel', onClose: () => this.close() });

    // 输入区
    this._input = el('input', 'lab-input', {
      type: 'text',
      placeholder: 'Zn + 2HCl -> ZnCl2 + H2',
      spellcheck: false,
      autocomplete: 'off',
    });
    this._input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.run();
    });
    const goBtn = el('button', 'lab-btn lab-btn--primary', { type: 'button', text: '分析' });
    goBtn.addEventListener('click', () => this.run());

    const inputRow = el('div', 'lab-row', null, this._input, goBtn);
    // 化学方程式专用虚拟键盘（触屏不弹系统输入法）
    this._kb = new FormulaKeyboard();
    this._kb.attach(this._input, () => { this.run(); return true; });

    // 可选参数（折叠）
    this._tempInput = el('input', 'lab-input', { type: 'number', value: '298.15', step: '1', min: '0' });
    this._forceFast = el('input', { type: 'checkbox' });
    const fold = el('details', 'lab-fold', null,
      el('summary', null, { text: '反应条件' }),
      el('div', 'lab-fold__body', null,
        el('div', 'lab-field', null,
          el('label', 'lab-label', { text: '温度 T（K）' }),
          this._tempInput),
        el('label', null, { style: { display: 'flex', gap: '6px', alignItems: 'center', fontSize: '12px', color: '#9aa0ab' } },
          this._forceFast, '已点燃 / 加催化剂'),
      ));

    // 结果区
    this._resultBox = el('div', 'lab-result');
    this._resultBox.appendChild(el('div', 'lab-muted', { text: '输入方程式后点「分析」。系数可以省略，引擎会自动配平。' }));

    this.shell.body.appendChild(inputRow);
    this.shell.body.appendChild(fold);
    this.shell.body.appendChild(this._resultBox);
    host.appendChild(this.shell.root);
    return this;
  }

  unmount() {
    if (this._kb) { this._kb.detach(); this._kb = null; }
    if (this.shell) { this.shell.root.remove(); this.shell = null; }
    this._last = null;
  }

  open() { if (this.shell) this.shell.open(); }
  close() { if (this.shell) this.shell.close(); }
  isOpen() { return !!(this.shell && this.shell.isOpen()); }

  setEquation(eq) {
    if (this._input) this._input.value = eq;
    this.run();
  }

  getResult() { return this._last; }

  run() {
    const eq = (this._input.value || '').trim();
    if (!eq) return;
    const T = Number(this._tempInput.value);
    const opts = {
      T: Number.isFinite(T) && T > 0 ? T : 298.15,
      forceFast: !!this._forceFast.checked,
    };

    let r;
    try {
      r = this.analyzeFn(eq, opts);
    } catch (e) {
      this._renderError('解析失败：' + e.message);
      return;
    }
    this._last = r;
    if (!r.ok) {
      this._renderError(r.error || r.reason || '无法分析这个方程式');
      return;
    }
    this._renderResult(r, opts);
  }

  _renderResult(r, opts) {
    const box = this._resultBox;
    box.textContent = '';

    // 配平方程式 + 方法
    const eqDiv = el('div', 'lab-eq', { html: highlightCoefs(r.equation) });
    const methodMap = { redox: '氧化还原电子守恒法', algebra: '代数法（矩阵零空间）', none: '无需配平' };
    const eqCard = el('div', 'lab-card', null,
      eqDiv,
      el('div', 'lab-muted', { text: '配平方法：' + (methodMap[r.method] || r.method || '--') }));

    // 判定徽章 + 理由
    const badgeCard = el('div', 'lab-card', null,
      verdictBadge(r.verdict),
      el('div', { style: { marginTop: '8px', fontSize: '12.5px', lineHeight: '1.6' } },
        el('span', 'lab-mono', { text: r.reason })),
    );

    // 热力学四卡
    const th = r.thermo || {};
    const cards = el('div', 'lab-card lab-card--grid', null,
      thermoCard('ΔH', fmtSigned(th.dH), 'kJ/mol', th.dH < 0 ? '负值 = 放热' : '正值 = 吸热'),
      thermoCard('ΔS', fmtSigned(th.dS), 'J/(mol·K)', th.dS > 0 ? '正值 = 混乱度增' : '负值 = 混乱度减'),
      thermoCard('ΔG', fmtSigned(th.dG), 'kJ/mol', th.dG < 0 ? '负值 = 可自发' : '正值 = 需外加能量'),
      thermoCard('K', fmtNum(th.K), '', '平衡常数，越大越彻底'),
    );

    box.appendChild(eqCard);
    box.appendChild(badgeCard);
    box.appendChild(cards);

    // 电极电势（氧化还原才有）
    if (typeof r.deltaE === 'number' && Number.isFinite(r.deltaE)) {
      box.appendChild(el('div', 'lab-card', null,
        el('div', 'lab-muted', { text: '电极电势差 ΔE°' }),
        el('div', 'lab-mono', { style: { fontSize: '16px', fontWeight: '600' }, text: fmtSigned(r.deltaE, 2) + ' V' }),
        el('div', 'lab-muted', { text: r.deltaE > 0 ? 'ΔE° > 0，氧化还原可进行' : 'ΔE° ≤ 0，需要外加电能' }),
      ));
    }

    // 现象
    if (r.phenomenaText && r.phenomenaText.length) {
      const ul = el('ul', 'lab-phen');
      for (const t of r.phenomenaText) ul.appendChild(el('li', null, { text: t }));
      box.appendChild(el('div', 'lab-card', null,
        el('div', 'lab-muted', { text: '实验现象（由计算结果推导）' }), ul));
    }

    // 温度提示
    if (opts.T !== 298.15) {
      box.appendChild(el('div', 'lab-muted', { text: '当前温度 ' + opts.T + ' K（非标准态 298.15 K）' }));
    }
  }

  _renderError(msg) {
    const box = this._resultBox;
    box.textContent = '';
    box.appendChild(el('div', 'lab-warn', { text: msg }));
  }
}

function thermoCard(k, v, u, note) {
  return el('div', 'lab-th', null,
    el('div', 'lab-th__k', { text: k }),
    el('div', 'lab-th__v', null, v || '--', u ? el('span', 'lab-th__u', { text: ' ' + u }) : null),
    el('div', 'lab-th__n', { text: note }),
  );
}

export default { ChemPanel };
