// 实验沙盒 · 初中实验手册面板（NB 实验室风格：按实验逐条完成）
// ---------------------------------------------------------------------------
// 列出初中化学核心实验：目标 / 所需器材 / 药品 / 步骤 / 预期现象 / 完成状态。
// 「一键备器材」摆好所需仪器与桌上试剂瓶，后续仍按真实流程取瓶倾倒、组装、加热。
import { JUNIOR_EXPERIMENTS, checkExperiment, experimentProgress } from '../chem/juniorExperiments.js';
import { reagentByFormula } from '../chem/reagents.js';
import { LAB_ITEMS } from '../LabScene.js';
import { el, panelShell } from './common.js';

const LABELS = new Map(LAB_ITEMS.map((i) => [i.name, i.label]));
LABELS.set('instrument_rack', '仪器架');

export class ExperimentGuidePanel {
  constructor({ labScene, onToast, onOpenRack } = {}) {
    this.lab = labScene;
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.onOpenRack = typeof onOpenRack === 'function' ? onOpenRack : null;
    this.shell = null;
    this._openId = null;
  }

  mount() {
    if (this.shell) return this;
    this.shell = panelShell({ title: '实验手册', id: 'lab-guide-panel', onClose: () => this.close() });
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
    if (!this.shell || !this.lab) return;
    const body = this.shell.body;
    body.textContent = '';
    const prog = experimentProgress(this.lab);
    body.appendChild(el('div', 'lab-card', null,
      el('div', 'lab-exp-sub', { text: '初中化学实验 · 已完成 ' + prog.done + ' / ' + prog.total }),
      el('div', 'lab-exp-progress', null,
        (() => {
          const f = el('div', 'lab-exp-progress-fill');
          f.style.width = Math.round(prog.done / Math.max(1, prog.total) * 100) + '%';
          return f;
        })())));

    for (const exp of JUNIOR_EXPERIMENTS) {
      const st = checkExperiment(exp, this.lab);
      const card = el('div', 'lab-card lab-guide-card');
      const head = el('button', 'lab-guide-head', { type: 'button' });
      head.append(
        el('span', 'lab-guide-status' + (st.done ? ' is-done' : st.ready ? ' is-ready' : ''), { text: st.done ? '已' : '·' }),
        el('span', 'lab-guide-title', { text: exp.title }),
        el('span', 'lab-exp-tag', { text: exp.grade }),
      );
      const expanded = this._openId === exp.id;
      head.addEventListener('click', () => { this._openId = expanded ? null : exp.id; this.render(); });
      card.appendChild(head);
      if (!expanded) {
        body.appendChild(card);
        continue;
      }
      card.appendChild(el('div', 'lab-muted', { style: { marginTop: '5px' }, text: '目标：' + exp.objective }));
      card.appendChild(el('div', 'lab-muted', { style: { marginTop: '3px' }, text: '器材：' + exp.equip.map((n) => LABELS.get(n) || n).join('、') }));
      card.appendChild(el('div', 'lab-muted', { style: { marginTop: '3px' }, text: '药品：' + exp.reagents.join('、') }));
      const ol = el('ol', 'lab-guide-steps');
      for (const s of exp.steps) ol.appendChild(el('li', null, { text: s }));
      card.appendChild(ol);
      card.appendChild(el('div', 'lab-guide-phen', { text: '预期现象：' + exp.phenomenon }));
      const btnRow = el('div', 'lab-exp-actions lab-exp-actions--compact');
      const prep = el('button', 'lab-btn lab-btn--sm lab-btn--primary', { type: 'button', text: '一键备器材与试剂瓶' });
      prep.addEventListener('click', () => { this._prepare(exp); this.render(); });
      btnRow.appendChild(prep);
      if (this.onOpenRack) {
        const rack = el('button', 'lab-btn lab-btn--sm', { type: 'button', text: '打开仪器架' });
        rack.addEventListener('click', () => this.onOpenRack());
        btnRow.appendChild(rack);
      }
      card.appendChild(btnRow);
      body.appendChild(card);
    }
  }

  /** 把该实验所需仪器与试剂瓶摆到岛台空位（不直接替玩家做实验） */
  _prepare(exp) {
    const lab = this.lab;
    const spots = [
      [-0.95, -0.35], [-0.55, -0.35], [-0.15, -0.35], [0.25, -0.35], [0.65, -0.35], [1.05, -0.35],
      [-0.95, 0.35], [-0.55, 0.35], [-0.15, 0.35], [0.25, 0.35], [0.65, 0.35], [1.05, 0.35],
    ];
    let si = 0;
    const next = () => spots[si++ % spots.length];
    let nItem = 0, nBottle = 0;
    for (const name of exp.equip || []) {
      if ((lab.placed || []).some((p) => p.name === name)) continue;
      const [x, z] = next();
      const res = typeof lab.resolvePlacement === 'function' ? lab.resolvePlacement(name, x, z, 0) : null;
      if (!res || !res.valid) continue;
      if (lab.placeItem(name, res.x, res.z, 0, { y: res.y, skipAssemble: !res.snapped })) nItem++;
    }
    for (const f of exp.reagents || []) {
      const r = reagentByFormula(f);
      if (!r) continue;
      const [x, z] = next();
      if (lab.placeBottle(r, x, z)) nBottle++;
    }
    this.onToast('已备好 ' + nItem + ' 件仪器、' + nBottle + ' 瓶试剂；按真实流程取瓶倾倒 / 组装 / 加热完成实验');
  }
}

export default { ExperimentGuidePanel };
