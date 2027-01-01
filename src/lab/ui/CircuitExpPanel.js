// 实验沙盒 · 电学实验面板（F 对准电池盒 / 灯泡 / 开关 / 电阻打开）
// ---------------------------------------------------------------------------
// 面板干三件事：
//   1. 接线柱选两个 → 连一根导线（LabScene.addWire 画 3D 导线弧）；
//   2. 拨动单刀开关（刀闸转动 + 灯泡亮灭）；
//   3. 实时显示每个元件的 U / I / P 与灯泡亮度（物理引擎 MNA 求解）。
// 不常驻：关掉就没了，像容器实验面板一样按 F 打开。
import { el, fmtNum, panelShell } from './common.js';
import { CIRCUIT_META, isCircuitItem, BULB_RATED_P } from '../physics/circuitLab.js';

const STATUS_CLASS = {
  closed: 'is-on', open: 'is-off', short: 'is-short',
  nobattery: 'is-warn', empty: 'is-warn', error: 'is-short',
};

export class LabCircuitPanel {
  constructor({ labScene, onToast } = {}) {
    this.lab = labScene;
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.shell = null;
    this._mounted = false;
    this._armed = null; // 已点选的第一个接线柱：{ id, t }
    this._focus = null; // 打开面板时对准的元件
  }

  mount() {
    if (this._mounted) return this;
    this.shell = panelShell({ title: '电学实验', id: 'lab-circuit-panel', onClose: () => this.close() });
    document.body.appendChild(this.shell.root);
    this._mounted = true;
    return this;
  }

  unmount() {
    if (this.shell) { this.shell.root.remove(); this.shell = null; }
    this._armed = null;
    this._focus = null;
    this._mounted = false;
  }

  openFor(item) {
    if (!this.shell) this.mount();
    this._focus = item || null;
    // 面板要鼠标点按钮：指针还锁着就先释放（否则光标被 canvas 吞掉，点不到面板）
    if (typeof document !== 'undefined' && document.pointerLockElement && document.exitPointerLock) {
      document.exitPointerLock();
    }
    this.shell.setTitle('电学实验 · ' + (item ? (CIRCUIT_META[item.name] ? CIRCUIT_META[item.name].label : item.name) : '电路'));
    this.shell.open();
    this.render();
  }

  close() {
    if (this.shell) this.shell.close();
    this._armed = null;
    this._focus = null;
  }

  getItem() { return this._focus; }

  isOpen() { return !!(this.shell && this.shell.isOpen()); }

  _items() {
    return (this.lab && Array.isArray(this.lab.placed) ? this.lab.placed : []).filter((it) => it && isCircuitItem(it.name));
  }

  /** 同种元件按摆放顺序编号：电池盒 1 / 电池盒 2 … */
  _ordinalMap(items) {
    const seen = {};
    const map = new Map();
    for (const it of items) {
      seen[it.name] = (seen[it.name] || 0) + 1;
      map.set(it.id, CIRCUIT_META[it.name].label + ' ' + seen[it.name]);
    }
    return map;
  }

  _termLabel(names, itemId, ref) {
    const m = CIRCUIT_META[this._items().find((i) => i.id === itemId).name];
    return names.get(itemId) + ' · ' + m.tNames[ref.t];
  }

  render() {
    if (!this.shell) return;
    const body = this.shell.body;
    body.textContent = '';
    const lab = this.lab;
    if (!lab) return;
    const st = typeof lab._refreshCircuit === 'function' ? lab._refreshCircuit() : (lab.circuitState || null);
    const items = this._items();
    const names = this._ordinalMap(items);

    if (!items.length) {
      body.appendChild(el('div', 'lab-card', null,
        el('div', 'lab-muted', { text: '桌上还没有电学元件。从底部物品栏选「电池盒 / 小灯泡 / 单刀开关 / 定值电阻」放到桌面（最好放同一张桌子，导线才拉得过去）。' })));
      return;
    }

    // ---- 状态 ----
    const status = st ? st.status : 'empty';
    const badge = el('span', 'lab-cir-badge ' + (STATUS_CLASS[status] || ''), null,
      el('span', 'lab-cir-dot'), (st && st.statusText) || '');
    const statusCard = el('div', 'lab-card', null, badge);
    if (st && st.error) statusCard.appendChild(el('div', 'lab-warn', { style: { marginTop: '8px' }, text: st.error }));
    if (st && status === 'closed') {
      let txt = '电源输出功率 P = ' + fmtNum(st.batteryPower) + ' W，电路总耗散 ' + fmtNum(st.totalPower) + ' W';
      // 单个电源时补一条欧姆定律推导：R总 = E / I总
      const batItem = items.find((it) => CIRCUIT_META[it.name].type === 'battery');
      const br = batItem ? st.perItem[batItem.id] : null;
      const batCount = items.filter((it) => CIRCUIT_META[it.name].type === 'battery').length;
      if (batCount === 1 && br && Math.abs(br.current) > 1e-6) {
        const E = CIRCUIT_META[batItem.name].value;
        txt += '\n回路总电阻 R总 = E / I = ' + fmtNum(E) + ' V / ' + fmtNum(br.current) + ' A = ' + fmtNum(E / br.current) + ' Ω';
      }
      statusCard.appendChild(el('div', 'lab-muted', { style: { marginTop: '8px', whiteSpace: 'pre-line' }, text: txt }));
    }
    body.appendChild(statusCard);

    // ---- 元件读数 ----
    const listCard = el('div', 'lab-card', null, el('div', 'lab-exp-sub', { text: '元件读数（U = I·R，P = U·I）' }));
    for (const it of items) {
      const m = CIRCUIT_META[it.name];
      const r = st && st.perItem ? st.perItem[it.id] : null;
      const row = el('div', 'lab-cir-row');
      row.appendChild(el('div', 'lab-cir-name', null,
        el('b', null, { text: names.get(it.id) }),
        el('span', 'lab-muted', { text: ' ' + m.spec })));

      if (m.type === 'switch') {
        const closed = !!(r ? r.closed : it.closed);
        row.appendChild(el('div', 'lab-cir-read', {
          text: closed ? '闭合（相当于导线）' : '断开（断路）',
        }));
        const btn = el('button', 'lab-btn lab-btn--sm' + (closed ? '' : ' lab-btn--primary'),
          { type: 'button', text: closed ? '断开开关' : '闭合开关' });
        btn.addEventListener('click', () => {
          const next = lab.toggleSwitch(it);
          this.onToast(next ? '开关闭合' : '开关断开');
          this.render();
        });
        row.appendChild(el('div', 'lab-exp-actions', null, btn));
      } else {
        const cur = r ? r.current : 0;
        const vol = r ? r.voltage : 0;
        const pow = r ? r.power : 0;
        const extra = m.type === 'battery'
          ? (r && r.charging ? '　（被充电）' : '')
          : '';
        row.appendChild(el('div', 'lab-cir-read', {
          text: 'I = ' + fmtNum(Math.abs(cur)) + ' A　U = ' + fmtNum(Math.abs(vol)) + ' V　P = ' + fmtNum(Math.abs(pow)) + ' W' + extra,
        }));
        if (m.type === 'bulb' && r) {
          const pct = Math.round(Math.max(0, Math.min(1.5, r.brightness)) * 100);
          const bar = el('div', 'lab-cir-bar', null,
            el('div', 'lab-cir-bar-fill', { style: { width: Math.min(100, pct) + '%' } }));
          row.appendChild(el('div', 'lab-cir-bulb', null,
            el('span', 'lab-muted', { text: '亮度 ' + pct + '%（额定 ' + fmtNum(BULB_RATED_P) + ' W）' }),
            r.overload ? el('span', 'lab-cir-over', { text: '过载' }) : null,
            bar));
        }
      }
      listCard.appendChild(row);
    }
    body.appendChild(listCard);

    // ---- 接线柱 / 导线 ----
    const wireCard = el('div', 'lab-card', null, el('div', 'lab-exp-sub', { text: '接线柱与导线' }));
    wireCard.appendChild(el('div', 'lab-muted', {
      style: { marginBottom: '6px' },
      text: '先点一个接线柱，再点另一个元件的接线柱，就连成一根导线。每个接线柱只能接一根，导线可以随时拆。',
    }));
    const armed = this._armed;
    for (const it of items) {
      const m = CIRCUIT_META[it.name];
      const row = el('div', 'lab-cir-term-row');
      row.appendChild(el('span', 'lab-cir-term-name', { text: names.get(it.id) }));
      for (let t = 0; t < 2; t++) {
        const ref = { id: it.id, t };
        const busy = typeof lab._terminalBusy === 'function' ? lab._terminalBusy(ref) : false;
        const isArmed = !!(armed && armed.id === it.id && armed.t === t);
        const b = el('button', 'lab-btn lab-btn--sm lab-cir-term' +
          (isArmed ? ' is-armed' : '') + (busy ? ' is-busy' : ''),
          { type: 'button', text: m.tNames[t] + (busy ? '（已接）' : ''), disabled: !!busy });
        if (busy) b.classList.add('is-disabled');
        b.addEventListener('click', () => this._clickTerminal(ref, names));
        row.appendChild(b);
      }
      wireCard.appendChild(row);
    }
    const wires = Array.isArray(lab.wires) ? lab.wires : [];
    if (wires.length) {
      wireCard.appendChild(el('div', 'lab-exp-sub', { style: { marginTop: '10px' }, text: '已接导线（' + wires.length + ' 根）' }));
      for (const w of wires) {
        const itemA = items.find((i) => i.id === w.a.id);
        const itemB = items.find((i) => i.id === w.b.id);
        if (!itemA || !itemB) continue;
        const text = this._termLabel(names, w.a.id, w.a) + '  ↔  ' + this._termLabel(names, w.b.id, w.b);
        const del = el('button', 'lab-btn lab-btn--sm', { type: 'button', text: '拆除' });
        del.addEventListener('click', () => {
          lab.removeWire(w.id);
          this.onToast('已拆除导线');
          this.render();
        });
        wireCard.appendChild(el('div', 'lab-cir-wire', null, el('span', null, { text }), del));
      }
    }
    body.appendChild(wireCard);
  }

  _clickTerminal(ref, names) {
    const lab = this.lab;
    if (!lab) return;
    const armed = this._armed;
    if (!armed) {
      this._armed = { id: ref.id, t: ref.t };
      this.render();
      return;
    }
    if (armed.id === ref.id && armed.t === ref.t) {
      this._armed = null; // 再点一次取消
      this.render();
      return;
    }
    const res = lab.addWire(armed, ref);
    if (!res || !res.ok) {
      this.onToast('接不上：' + ((res && res.error) || '未知原因'));
      this._armed = null;
      this.render();
      return;
    }
    const item = this._items().find((i) => i.id === ref.id);
    this.onToast('已接导线：到 ' + (item ? names.get(item.id) : '') + ' ' + (CIRCUIT_META[item.name] ? CIRCUIT_META[item.name].tNames[ref.t] : '') + '（共 ' + lab.wires.length + ' 根）');
    this._armed = null;
    this.render();
  }
}

export default { LabCircuitPanel };
