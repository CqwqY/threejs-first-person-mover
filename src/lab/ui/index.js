// 实验沙盒 · 数据面板加载器
// ---------------------------------------------------------------------------
// 把三个数据面板挂到页面上，左上角给出「化学 / 物理 / 电路」切换条。
// 进实验室默认**全部收起**（界面跟教室一样精简：底部仪器物品栏 + 右上退出），
// 点切换条或对玻璃仪器按 F 才弹出对应面板。
import { ChemPanel } from './ChemPanel.js';
import { PhysicsPanel } from './PhysicsPanel.js';
import { CircuitPanel } from './CircuitPanel.js';
import { el } from './common.js';

export class LabPanels {
  constructor() {
    this.chem = null;
    this.physics = null;
    this.circuit = null;
    this.bar = null;
    this._mounted = false;
    this._active = null;
  }

  mount() {
    if (this._mounted) return this;
    this.chem = new ChemPanel();
    this.physics = new PhysicsPanel();
    this.circuit = new CircuitPanel();
    this.chem.mount();
    this.physics.mount();
    this.circuit.mount();
    this._buildBar();
    this._mounted = true;
    this.hideAll();
    return this;
  }

  _buildBar() {
    this.bar = el('div', 'lab-tabbar', { role: 'toolbar' });
    this.bar.setAttribute('aria-label', '实验数据面板');
    const mk = (key, label) => {
      const b = el('button', 'lab-tabbtn', { type: 'button', text: label });
      b.dataset.labTab = key;
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.toggle(key);
      });
      this.bar.appendChild(b);
      return b;
    };
    mk('chem', '化学');
    mk('physics', '物理');
    mk('circuit', '电路');
    document.body.appendChild(this.bar);
  }

  _syncBar() {
    if (!this.bar) return;
    this.bar.querySelectorAll('[data-lab-tab]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.labTab === this._active);
    });
  }

  show(key) {
    this._active = key;
    // 数据面板要鼠标点/输入：指针锁着就先释放
    if (typeof document !== 'undefined' && document.pointerLockElement && document.exitPointerLock) {
      document.exitPointerLock();
    }
    if (this.chem) this.chem.shell.root.classList.toggle('is-open', key === 'chem');
    if (this.physics) this.physics.shell.root.classList.toggle('is-open', key === 'physics');
    if (this.circuit) this.circuit.shell.root.classList.toggle('is-open', key === 'circuit');
    this._syncBar();
  }

  /** 点切换条按钮：已打开同一面板则收起，否则切到它（手机上相当于再点一次关面板） */
  toggle(key) {
    if (this._active === key) {
      this.hideAll();
      return;
    }
    this.show(key);
  }

  hideAll() {
    this._active = null;
    if (this.chem) this.chem.close();
    if (this.physics) this.physics.close();
    if (this.circuit) this.circuit.close();
    this._syncBar();
  }

  unmount() {
    if (this.chem) { this.chem.unmount(); this.chem = null; }
    if (this.physics) { this.physics.unmount(); this.physics = null; }
    if (this.circuit) { this.circuit.unmount(); this.circuit = null; }
    if (this.bar) { this.bar.remove(); this.bar = null; }
    this._mounted = false;
    this._active = null;
  }
}

export default { LabPanels };
