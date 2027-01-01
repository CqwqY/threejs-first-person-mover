// 实验沙盒 · 面板加载器
// ---------------------------------------------------------------------------
// 把三个数据面板挂到页面上，提供统一的开关与 Tab 切换。
// 化学面板默认打开（最常用），物理/电路按需切换。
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
    this._active = 'chem';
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
    this.show('chem');
    return this;
  }

  _buildBar() {
    this.bar = el('div', 'lab-palette');
    this.bar.style.bottom = 'auto';
    this.bar.style.top = '14px';
    this.bar.style.right = '400px';
    this.bar.style.left = 'auto';
    this.bar.style.transform = 'none';
    const mk = (key, label) => {
      const b = el('button', 'lab-pal-btn' + (key === this._active ? ' is-active' : ''), { type: 'button', text: label });
      b.addEventListener('click', () => this.show(key));
      b.dataset.labTab = key;
      this.bar.appendChild(b);
      return b;
    };
    mk('chem', '化学');
    mk('physics', '物理');
    mk('circuit', '电路');
    document.body.appendChild(this.bar);
  }

  show(key) {
    this._active = key;
    if (this.chem) this.chem.shell.root.classList.toggle('is-open', key === 'chem');
    if (this.physics) this.physics.shell.root.classList.toggle('is-open', key === 'physics');
    if (this.circuit) this.circuit.shell.root.classList.toggle('is-open', key === 'circuit');
    if (this.bar) {
      this.bar.querySelectorAll('[data-lab-tab]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.labTab === key);
      });
    }
  }

  hideAll() {
    if (this.chem) this.chem.close();
    if (this.physics) this.physics.close();
    if (this.circuit) this.circuit.close();
  }

  unmount() {
    if (this.chem) { this.chem.unmount(); this.chem = null; }
    if (this.physics) { this.physics.unmount(); this.physics = null; }
    if (this.circuit) { this.circuit.unmount(); this.circuit = null; }
    if (this.bar) { this.bar.remove(); this.bar = null; }
    this._mounted = false;
  }
}

export default { LabPanels };
