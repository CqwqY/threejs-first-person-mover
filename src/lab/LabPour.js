// 实验沙盒 · 加药动效系统（试剂瓶 / 倾倒 / 胶头滴管 / 药匙 / 镊子）
// ---------------------------------------------------------------------------
// 真实取用流程：先在桌面上摆出对应试剂的试剂瓶（细口瓶 / 广口瓶 / 棕色避光瓶），
// 再按药品的物态与盛放容器选工具：
//   - 液体 + 烧杯/锥形瓶/集气瓶… → 试剂瓶倾斜倾倒（液流）
//   - 液体 + 试管/容量瓶          → 胶头滴管吸取后逐滴滴入
//   - 固体粉末（药匙）            → 药匙从广口瓶舀出、倾倒在容器口上方撒落
//   - 块状 / 颗粒固体（镊子）      → 镊子夹取后松开落入容器
//   - 气体                        → 试剂瓶倾倒（淡色气流）
// 动效推进到「药品进入容器」那一刻才真正 contentsAdd，随后面板再自动触发反应。
// 同一容器多次加药按队列串行（不出现两个瓶子同时往一个烧杯里倒）；同一试剂复用同一个试剂瓶。
// 所有模型/材质按需创建并缓存，dispose() 统一释放。
import * as THREE from 'three';
import { gasAppearance, describeAppearance } from './chem/appearance.js';

const DEG = Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0);
const _dirV = new THREE.Vector3();
const MAX_BOTTLES = 8;             // 桌上最多同时摆几个试剂瓶（超过回收最早的空闲瓶）
const AMBER_RE = /AgNO3|HNO3|Cl2|Br2|I2|KMnO4|H2O2|氯|溴|碘|硝酸银|高锰酸钾|双氧水/;
const POWDER_RE = /粉|末/;
const LUMP_RE = /块|粒|条|片|钉|晶|大理石|石灰石/;

function ease(k) { k = Math.max(0, Math.min(1, k)); return k * k * (3 - 2 * k); }
function lerp(a, b, k) { return a + (b - a) * k; }

/**
 * 取用工具判定：返回 { tool: 'pour'|'dropper'|'spatula'|'tweezers', label }
 * 面板提示与场景动效共用这一份规则（改一处两处同步）。
 */
export function reagentToolOf(reagent, targetName) {
  const kind = reagent && reagent.kind;
  const name = (reagent && (reagent.name || '')) || '';
  if (kind === 'solid') {
    if (POWDER_RE.test(name)) return { tool: 'spatula', label: '药匙' };
    if ((reagent && reagent.category === 'element') || LUMP_RE.test(name)) return { tool: 'tweezers', label: '镊子' };
    return { tool: 'spatula', label: '药匙' };
  }
  if (kind === 'liquid') {
    // 试管 / 容量瓶口径小，用胶头滴管滴加；其余容器直接倾倒
    if (targetName === 'test_tube' || targetName === 'volumetric_flask') return { tool: 'dropper', label: '胶头滴管' };
    return { tool: 'pour', label: '倾倒' };
  }
  return { tool: 'pour', label: '倾倒' };
}

export class ReagentPourSystem {
  constructor({ lab } = {}) {
    this.lab = lab;
    this.bottles = [];            // 桌上的试剂瓶（THREE.Group 包装，userData 存状态）
    this._queue = [];             // 等待开始的加药任务
    this._active = [];            // 进行中的加药任务（最多 4 个不同容器并发）
    this._g = {};                 // 共享几何缓存
    this._mats = new Map();       // 共享材质缓存
    this._labels = new Map();     // 标签贴图缓存
    this._t = 0;
    this._seq = 0;
  }

  _parent() { return this.lab && (this.lab._itemRoot || this.lab.root); }

  _geo(key, make) {
    if (!this._g[key]) this._g[key] = make();
    return this._g[key];
  }

  _flatMat(color, opts = {}) {
    const o = opts || {};
    const op = o.opacity == null ? 1 : o.opacity;
    const key = 'flat|' + color + '|' + op + '|' + (o.metal || 0) + '|' + (o.rough == null ? 0.5 : o.rough);
    if (!this._mats.has(key)) {
      this._mats.set(key, new THREE.MeshStandardMaterial({
        color, roughness: o.rough == null ? 0.5 : o.rough, metalness: o.metal || 0,
        transparent: op < 1, opacity: op, depthWrite: op >= 1,
      }));
    }
    return this._mats.get(key);
  }

  _glassMat(amber) {
    const key = amber ? 'glass-amber' : 'glass-clear';
    if (!this._mats.has(key)) {
      this._mats.set(key, new THREE.MeshStandardMaterial({
        color: amber ? 0x8a4a1c : 0xe6f3fa, roughness: 0.08, metalness: 0.0,
        transparent: true, opacity: amber ? 0.62 : 0.22, depthWrite: false, side: THREE.DoubleSide,
      }));
    }
    return this._mats.get(key);
  }

  _bottleProfile(wide) {
    const R = wide ? 0.032 : 0.030;
    const H = wide ? 0.088 : 0.112;
    const neck = wide ? 0.017 : 0.0105;
    const pts = [
      new THREE.Vector2(0, 0),
      new THREE.Vector2(R, 0),
      new THREE.Vector2(R, H * 0.70),
      new THREE.Vector2(R * 0.74, H * 0.86),
      new THREE.Vector2(neck, H * 0.94),
      new THREE.Vector2(neck, H),
      new THREE.Vector2(neck + 0.0022, H),
    ];
    return new THREE.LatheGeometry(pts, 18);
  }

  _labelMat(reagent) {
    const formula = reagent.formula || reagent.name || '';
    const name = reagent.name || '';
    const key = 'label|' + formula + '|' + name;
    if (this._mats.has(key)) return this._mats.get(key);
    const tkey = formula + '|' + name;
    let tex = this._labels.get(tkey);
    if (!tex) {
      const cv = document.createElement('canvas');
      cv.width = 192; cv.height = 112;
      const g = cv.getContext('2d');
      g.fillStyle = '#f4f2e8'; g.fillRect(0, 0, cv.width, cv.height);
      g.strokeStyle = '#b9b3a0'; g.lineWidth = 4; g.strokeRect(2, 2, cv.width - 4, cv.height - 4);
      g.fillStyle = reagent.color || '#cfe8ff';
      g.fillRect(0, cv.height - 16, cv.width, 16);
      g.fillStyle = '#1d2430';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      let fs = 40;
      let f = formula;
      g.font = '700 ' + fs + 'px "Microsoft YaHei", Arial, sans-serif';
      while (g.measureText(f).width > cv.width - 18 && fs > 18) {
        fs -= 3;
        g.font = '700 ' + fs + 'px "Microsoft YaHei", Arial, sans-serif';
      }
      g.fillText(f, cv.width / 2, 44);
      g.fillStyle = '#5a6270';
      g.font = '500 17px "Microsoft YaHei", Arial, sans-serif';
      g.fillText(name.length > 10 ? name.slice(0, 10) : name, cv.width / 2, 80);
      tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      this._labels.set(tkey, tex);
    }
    const mat = new THREE.MeshBasicMaterial({ map: tex });
    this._mats.set(key, mat);
    return mat;
  }

  _buildBottle(reagent, spot) {
    const kind = reagent.kind === 'solid' ? 'solid' : reagent.kind === 'gas' ? 'gas' : 'liquid';
    const wide = kind !== 'liquid';
    const amber = AMBER_RE.test((reagent.formula || '') + ' ' + (reagent.name || ''));
    const R = wide ? 0.032 : 0.030;
    const H = wide ? 0.088 : 0.112;
    const neck = wide ? 0.017 : 0.0105;
    const ga = kind === 'gas' ? gasAppearance(reagent.formula) : null;
    // 无色溶液：瓶内液体按近中性透明渲染（不把水/稀盐酸画成浅蓝）
    let colorlessLiq = false;
    if (kind === 'liquid') {
      colorlessLiq = reagent.colorless === true;
      if (!colorlessLiq && reagent.colorless !== false) {
        try { colorlessLiq = describeAppearance(reagent.formula).colorless === true; } catch (e) { colorlessLiq = false; }
      }
    }
    const color = ga ? ga.color : (colorlessLiq ? '#f0f6f9' : (reagent.color || '#cfe8ff'));
    const group = new THREE.Group();
    group.name = 'lab-reagent-bottle';
    const body = new THREE.Mesh(this._geo(wide ? 'bottle-wide' : 'bottle-narrow', () => this._bottleProfile(wide)), this._glassMat(amber));
    body.renderOrder = 11; body.castShadow = false; body.receiveShadow = false;
    group.add(body);
    // 瓶内药品：液体占瓶身约六成；固体粉末铺底；气体淡色充满
    let inner = null;
    if (kind === 'liquid') {
      const h = H * 0.60;
      inner = new THREE.Mesh(this._geo('bottle-liquid', () => new THREE.CylinderGeometry(1, 1, 1, 14)), this._flatMat(color, { rough: 0.15, opacity: colorlessLiq ? 0.3 : 0.84 }));
      inner.scale.set(R * 0.84, h, R * 0.84);
      inner.position.y = 0.004 + h / 2;
      inner.renderOrder = 12;
    } else if (kind === 'solid') {
      const h = H * 0.42;
      inner = new THREE.Mesh(this._geo('bottle-powder', () => new THREE.CylinderGeometry(1, 1, 1, 14)), this._flatMat(color, { rough: 0.92 }));
      inner.scale.set(R * 0.80, h, R * 0.80);
      inner.position.y = 0.004 + h / 2;
    } else {
      const h = H * 0.70;
      inner = new THREE.Mesh(this._geo('bottle-gas', () => new THREE.CylinderGeometry(1, 1, 1, 14)),
        this._flatMat(color, { rough: 0.2, opacity: ga.colored ? 0.56 : 0.08 }));
      inner.scale.set(R * 0.84, h, R * 0.84);
      inner.position.y = 0.004 + h / 2;
      inner.renderOrder = 12;
    }
    inner.castShadow = false; inner.receiveShadow = false;
    group.add(inner);
    // 瓶塞（玻璃磨口塞；棕色瓶配棕色塞）
    const stopper = new THREE.Mesh(
      this._geo(wide ? 'stopper-wide' : 'stopper-narrow', () => new THREE.CylinderGeometry(neck * 0.92, neck * 0.78, wide ? 0.016 : 0.018, 12)),
      this._flatMat(amber ? 0x5a3316 : 0xdfe8ec, { rough: 0.35, opacity: 0.88 }),
    );
    stopper.position.y = H + 0.006;
    stopper.renderOrder = 11;
    stopper.castShadow = false; stopper.receiveShadow = false;
    group.add(stopper);
    // 标签（朝房间中央，略微随瓶随机偏转）
    if (typeof document !== 'undefined') {
      const label = new THREE.Mesh(
        this._geo('bottle-label', () => new THREE.PlaneGeometry(0.036, 0.023)),
        this._labelMat(reagent),
      );
      label.position.set(0, H * 0.44, R + 0.0015);
      group.add(label);
    }
    group.position.set(spot.x, spot.y, spot.z);
    group.rotation.y = Math.atan2(-spot.x, -spot.z) + (Math.random() - 0.5) * 0.4;
    group.userData = {
      labId: 'bottle', // 让 LabInteract 的射线能追溯到这瓶桌上试剂（可直接取回）
      key: (reagent.formula || reagent.name) + '|' + kind,
      reagent,
      busy: false, uses: 0, stopper, inner, kind, wide,
      mouthY: H, radius: R,
      spot: { x: spot.x, y: spot.y, z: spot.z, rotY: group.rotation.y },
    };
    const parent = this._parent();
    if (parent) parent.add(group);
    return group;
  }

  _removeBottle(b) {
    const i = this.bottles.indexOf(b);
    if (i >= 0) this.bottles.splice(i, 1);
    if (b.parent) b.parent.remove(b);
  }

  /** 把手里放下的试剂瓶摆到桌面（可再次取回或复用）；返回瓶对象或 null */
  placeBottle(reagent, x, z) {
    if (!reagent || !this.lab || !this.lab.root) return null;
    if (this.bottles.length >= MAX_BOTTLES) {
      let old = null;
      for (const b of this.bottles) {
        if (b.userData && b.userData.busy) continue;
        if (!old || (b.userData.uses || 0) < (old.userData.uses || 0)) old = b;
      }
      if (old) this._removeBottle(old);
    }
    const t = this.lab._tableAt(x, z);
    const tb = t && t.table;
    if (tb) {
      x = Math.max(tb.x - tb.w / 2 + 0.05, Math.min(tb.x + tb.w / 2 - 0.05, x));
      z = Math.max(tb.z - tb.d / 2 + 0.05, Math.min(tb.z + tb.d / 2 - 0.05, z));
    }
    let y = t ? t.y : this.lab.getTopSurfaceY(x, z);
    if (!Number.isFinite(y)) y = 0.9;
    // 与已有瓶保持间距，避免叠在一起
    for (let k = 0; k < 10 && this._blockedAt(x, z, null); k++) {
      const a = k * 0.9 + 0.4;
      const nx = x + Math.cos(a) * 0.065, nz = z + Math.sin(a) * 0.065;
      const nt = this.lab._tableAt(nx, nz);
      if (!nt) continue;
      x = nx; z = nz; y = nt.y;
    }
    const b = this._buildBottle(reagent, { x, y, z });
    b.userData.busy = false;
    this.bottles.push(b);
    return b;
  }

  /** 手持试剂瓶模型：共享几何/材质，不登记到桌上瓶位，供 LabInteract 挂在相机前 */
  makeBottleModel(reagent) {
    if (!reagent) return null;
    const g = this._buildBottle(reagent, { x: 0, y: 0, z: 0 });
    if (g.parent) g.parent.remove(g);
    return g;
  }

  _blockedAt(x, z, skipItem) {
    const lab = this.lab;
    for (const p of lab.placed) {
      if (p === skipItem) continue;
      const h = lab._halfExtents(p.name, p.rotY);
      if (Math.abs(x - p.x) < h.hw + 0.035 && Math.abs(z - p.z) < h.hd + 0.035) return true;
    }
    for (const b of this.bottles) {
      if (Math.abs(x - b.position.x) < 0.055 && Math.abs(z - b.position.z) < 0.055) return true;
    }
    return false;
  }

  /** 在容器附近的桌面上找一个空位摆试剂瓶（不挡其它仪器、不出桌面） */
  _spotFor(item) {
    const lab = this.lab;
    // 优先摆在离容器 0.24~0.34m 的位置：太贴近会把容器挡住，太远又不在同一张桌面
    for (const r of [0.26, 0.32, 0.21, 0.38, 0.17, 0.44]) {
      for (let k = 0; k < 14; k++) {
        const a = k * (Math.PI * 2 / 14) + 0.25;
        const x = item.x + Math.cos(a) * r;
        const z = item.z + Math.sin(a) * r;
        const t = lab._tableAt(x, z);
        if (!t) continue;
        const tb = t.table;
        if (Math.abs(x - tb.x) > tb.w / 2 - 0.07 || Math.abs(z - tb.z) > tb.d / 2 - 0.07) continue;
        if (this._blockedAt(x, z, item)) continue;
        return { x, y: t.y, z };
      }
    }
    return { x: item.x + 0.24, y: lab.getTopSurfaceY(item.x + 0.24, item.z + 0.05), z: item.z + 0.05 };
  }

  /** 取试剂瓶：同试剂复用桌上已有的空闲瓶（液面下降一点），否则新建；超过上限回收最早的 */
  _ensureBottle(reagent, spot) {
    const kind = reagent.kind === 'solid' ? 'solid' : reagent.kind === 'gas' ? 'gas' : 'liquid';
    const key = (reagent.formula || reagent.name) + '|' + kind;
    let b = this.bottles.find((x) => x.userData && x.userData.key === key && !x.userData.busy);
    if (b) {
      b.userData.busy = true;
      if (b.userData.kind === 'liquid' && b.userData.inner) {
        const inner = b.userData.inner;
        inner.scale.y = Math.max(0.016, inner.scale.y * 0.9);
        inner.position.y = 0.004 + inner.scale.y / 2;
      }
      return b;
    }
    if (this.bottles.length >= MAX_BOTTLES) {
      let old = null;
      for (const x of this.bottles) {
        if (x.userData && x.userData.busy) continue;
        if (!old || (x.userData.uses || 0) < (old.userData.uses || 0)) old = x;
      }
      if (old) this._removeBottle(old);
    }
    b = this._buildBottle(reagent, spot);
    b.userData.busy = true;
    this.bottles.push(b);
    return b;
  }

  _mouthOf(item) {
    const box = this.lab._containerBox(item);
    if (!box) return null;
    const c = box.getCenter(new THREE.Vector3());
    const sz = box.getSize(new THREE.Vector3());
    return {
      x: c.x, z: c.z, y: box.max.y, minY: box.min.y,
      height: Math.max(0.01, sz.y),
      rx: Math.max(0.005, sz.x * 0.5), rz: Math.max(0.005, sz.z * 0.5),
    };
  }

  // =========================================================================
  // 对外：加一份药品（返回 Promise<boolean>：药品确实进了容器为 true）
  // =========================================================================
  pour(item, reagent, opts = {}) {
    return new Promise((resolve) => {
      if (!this.lab || !this.lab.root || !item || !reagent) { resolve(false); return; }
      this._queue.push({
        id: ++this._seq, item, reagent,
        mass: Number(opts && opts.mass) > 0 ? Number(opts.mass) : 0,
        // hand: 试剂瓶从玩家手里出发、倒完回到手里（{ getHandPose() }），不走桌上瓶位
        hand: opts && opts.hand ? opts.hand : null,
        resolve, applied: false, phases: null, t: 0,
      });
      this._pump();
    });
  }

  _pump() {
    for (let i = 0; i < this._queue.length;) {
      const task = this._queue[i];
      if (this._active.some((t) => t.item === task.item) || this._active.length >= 4) { i++; continue; }
      this._queue.splice(i, 1);
      this._start(task);
    }
  }

  _start(task) {
    const lab = this.lab;
    if (!lab || !lab.root || lab.placed.indexOf(task.item) < 0) {
      if (task.resolve) { const r = task.resolve; task.resolve = null; r(false); }
      return;
    }
    const mouth = this._mouthOf(task.item);
    if (!mouth) {
      if (task.resolve) { const r = task.resolve; task.resolve = null; r(false); }
      return;
    }
    const info = reagentToolOf(task.reagent, task.item.name);
    // 手持模型若不可用，退回桌上试剂瓶流程，别把瓶子摆到世界原点
    if (task.hand && (!task.hand.getHandPose || !task.hand.getHandPose())) task.hand = null;
    let bottle;
    let ownBottle = false;
    try {
      if (task.hand) {
        // 手持试剂瓶：临时造一个动画瓶，从手里出发，倒完回手，不占桌上瓶位
        bottle = this._buildBottle(task.reagent, { x: 0, y: 0, z: 0 });
        ownBottle = true;
        const hp = task.hand.getHandPose ? task.hand.getHandPose() : null;
        if (hp && hp.pos) {
          bottle.position.copy(hp.pos);
          if (hp.quat) bottle.quaternion.copy(hp.quat);
        }
      } else {
        bottle = this._ensureBottle(task.reagent, this._spotFor(task.item));
      }
    } catch (e) {
      console.warn('[LabPour] 创建试剂瓶失败:', e);
      if (task.resolve) { const r = task.resolve; task.resolve = null; r(false); }
      return;
    }
    task.mouth = mouth;
    task.toolKind = info.tool;
    task.toolLabel = info.label;
    task.bottle = bottle;
    task.ownBottle = ownBottle;
    task.bottleFrom = {
      x: bottle.position.x, y: bottle.position.y, z: bottle.position.z,
      q: bottle.quaternion.clone(),
    };
    task.t = 0;
    task.applied = false;
    if (bottle.userData.stopper) bottle.userData.stopper.visible = false;
    this._active.push(task);
    try {
      if (info.tool === 'pour') this._setupPour(task);
      else if (info.tool === 'dropper') this._setupDropper(task);
      else if (info.tool === 'spatula') this._setupSpatula(task);
      else this._setupTweezers(task);
    } catch (e) {
      console.warn('[LabPour] 取用动效初始化失败，直接加入:', e);
      this._apply(task);
      this._endTask(task);
    }
  }

  _apply(task) {
    if (task.applied) return;
    if (!this.lab || this.lab.placed.indexOf(task.item) < 0) return;
    task.applied = true;
    // 漏斗（内有滤纸）：倾倒到达漏斗口时按过滤规则分流 —— 液体进下方接收容器，不溶固体留在滤纸上
    if (task.item.name === 'funnel_glass' && typeof this.lab.filterApply === 'function') {
      task.filterResult = this.lab.filterApply(task.item, task.reagent, task.mass || undefined) || null;
      return;
    }
    this.lab.contentsAdd(task.item, task.reagent, task.mass || undefined);
    // 倒入 / 滴入给液面一点侧向冲量（真实晃动）
    const S = task.item._liqState;
    if (S && task.side && (task.toolKind === 'pour' || task.toolKind === 'dropper')) {
      S.vx += task.side.x * 0.32;
      S.vz += task.side.z * 0.32;
    }
  }

  update(dt) {
    if (!this.lab || !this.lab.root) return;
    dt = Math.min(0.05, Math.max(0.001, Number(dt) || 0));
    this._t += dt;
    for (const task of this._active.slice()) {
      if (this.lab.placed.indexOf(task.item) < 0) { this._cancelTask(task); continue; }
      if (task.phases) this._tickActor(task, dt);
    }
    this._pump();
  }

  _tickActor(task, dt) {
    task.t += dt;
    let rem = task.t, cur = null, k = 1, done = false;
    for (const ph of task.phases) {
      if (rem <= ph.d) { cur = ph; k = rem / ph.d; break; }
      rem -= ph.d;
    }
    if (!cur) { done = true; cur = task.phases[task.phases.length - 1]; k = 1; }
    if (cur.run) cur.run(Math.max(0, Math.min(1, k)), dt);
    if (task.drops) this._tickDrops(task, dt);
    if (task.particles) this._tickParticles(task, dt);
    if (task.chunkFly) this._tickChunk(task, dt);
    if (done) this._endTask(task);
  }

  _tickDrops(task, dt) {
    for (let i = task.drops.length - 1; i >= 0; i--) {
      const d = task.drops[i];
      d.t += dt;
      if (d.t < 0) continue;
      const k = Math.max(0, Math.min(1, d.t / 0.13));
      d.mesh.position.y = lerp(d.y0, d.y1, k * k);
      if (k >= 1) {
        if (d.mesh.parent) d.mesh.parent.remove(d.mesh);
        task.drops.splice(i, 1);
      }
    }
  }

  _tickParticles(task, dt) {
    const landY = task.landY != null ? task.landY : -1e9;
    for (let i = task.particles.length - 1; i >= 0; i--) {
      const p = task.particles[i];
      p.t += dt;
      p.vy -= 2.6 * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.z += p.vz * dt;
      if (p.mesh.position.y <= landY || p.t > 0.5) {
        if (p.mesh.parent) p.mesh.parent.remove(p.mesh);
        task.particles.splice(i, 1);
      }
    }
  }

  _tickChunk(task, dt) {
    const m = task.chunkFly;
    if (!m) return;
    task.chunkT += dt;
    const k = Math.min(1, task.chunkT / 0.14);
    m.position.y = lerp(task.chunkY0, task.chunkLand.y + 0.006, k * k);
    if (k >= 1) {
      if (m.parent) m.parent.remove(m);
      task.chunkFly = null;
    }
  }

  _cleanupTask(task) {
    const rm = (o) => { if (o && o.parent) o.parent.remove(o); };
    rm(task.stream);
    rm(task.tool);
    rm(task.chunkFly);
    if (task.drops) for (const d of task.drops) rm(d.mesh);
    if (task.particles) for (const p of task.particles) rm(p.mesh);
    task.stream = null; task.tool = null; task.chunkFly = null;
    task.drops = null; task.particles = null;
    if (task.ownBottle && task.bottle) {
      // 手持动画瓶：直接摘走（几何/材质是共享缓存，不能 dispose）
      if (task.bottle.parent) task.bottle.parent.remove(task.bottle);
      task.bottle = null;
    } else if (task.bottle) {
      const s = task.bottle.userData.spot;
      if (s) task.bottle.position.set(s.x, s.y, s.z);
      if (task.bottleFrom) task.bottle.quaternion.copy(task.bottleFrom.q);
      else task.bottle.quaternion.identity();
    }
  }

  _releaseBottle(task) {
    if (!task.bottle) return;
    task.bottle.userData.busy = false;
    task.bottle.userData.uses = (task.bottle.userData.uses || 0) + 1;
    if (task.bottle.userData.stopper) task.bottle.userData.stopper.visible = true;
  }

  _endTask(task) {
    this._cleanupTask(task);
    const i = this._active.indexOf(task);
    if (i >= 0) this._active.splice(i, 1);
    this._releaseBottle(task);
    const ok = !!task.applied;
    const r = task.resolve;
    task.resolve = null;
    if (r) r(ok);
    this._pump();
  }

  _cancelTask(task) {
    this._cleanupTask(task);
    const i = this._active.indexOf(task);
    if (i >= 0) this._active.splice(i, 1);
    this._releaseBottle(task);
    const r = task.resolve;
    task.resolve = null;
    if (r) r(false);
    this._pump();
  }

  /** 容器被移除时：取消它的排队与进行中的加药动效（不吞异常，promise 以 false 收尾） */
  cancelFor(item) {
    if (!item) return;
    for (const t of this._queue.slice()) {
      if (t.item !== item) continue;
      const i = this._queue.indexOf(t);
      if (i >= 0) this._queue.splice(i, 1);
      const r = t.resolve;
      t.resolve = null;
      if (r) r(false);
    }
    for (const t of this._active.slice()) {
      if (t.item === item) this._cancelTask(t);
    }
  }

  /**
   * 手持模式（滴管 / 药匙 / 镊子）：先把瓶从手里移到容器旁的桌面并竖直放好，
   * 工具取药后瓶子再回到手里。返回 { bm, bring, back }；非手持返回 null。
   */
  _handTransfer(task, mouth, H) {
    if (!task.hand) return null;
    const bottle = task.bottle;
    const hp = task.hand.getHandPose ? task.hand.getHandPose() : null;
    const startP = hp && hp.pos ? hp.pos.clone() : bottle.position.clone();
    const startQ = hp && hp.quat ? hp.quat.clone() : bottle.quaternion.clone();
    const d = new THREE.Vector3(startP.x - mouth.x, 0, startP.z - mouth.z);
    if (d.lengthSq() < 1e-6) d.set(1, 0, 0);
    d.normalize();
    const rim = Math.max(mouth.rx, mouth.rz);
    const hoverP = new THREE.Vector3(mouth.x + d.x * (rim + 0.095), mouth.minY, mouth.z + d.z * (rim + 0.095));
    const standQ = new THREE.Quaternion();
    const bm = hoverP.clone().add(new THREE.Vector3(0, H, 0));
    return {
      bm,
      bring: { d: 0.22, run: (k) => {
        const e = ease(k);
        bottle.position.lerpVectors(startP, hoverP, e);
        bottle.quaternion.copy(startQ).slerp(standQ, e);
      } },
      back: { d: 0.20, run: (k) => {
        const e = ease(k);
        const cur = (task.hand.getHandPose && task.hand.getHandPose()) || null;
        const p = cur && cur.pos ? cur.pos : startP;
        const q = cur && cur.quat ? cur.quat : startQ;
        bottle.position.lerpVectors(hoverP, p, e);
        bottle.quaternion.copy(standQ).slerp(q, e);
      } },
    };
  }

  // =========================================================================
  // 动效：倾倒（液体 / 气体）
  // =========================================================================
  _setupPour(task) {
    const { reagent, mouth, bottle } = task;
    const side = new THREE.Vector3(bottle.position.x - mouth.x, 0, bottle.position.z - mouth.z);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    task.side = side;
    const H = bottle.userData.mouthY || 0.11;
    // 倾倒点：容器口正上方 5.5cm（瓶口绕这里转）；悬停点：容器外侧一点，避免瓶身插进容器里
    const pourPoint = new THREE.Vector3(mouth.x, mouth.y + 0.055, mouth.z);
    const land = new THREE.Vector3(mouth.x, mouth.minY + Math.min(0.02, mouth.height * 0.1), mouth.z);
    const rim = Math.max(mouth.rx, mouth.rz);
    const hoverMouth = new THREE.Vector3(mouth.x + side.x * (rim + 0.085), mouth.y + 0.035, mouth.z + side.z * (rim + 0.085));
    const dir = side.clone().negate();
    const axis = new THREE.Vector3().crossVectors(UP, dir).normalize();
    const tiltMax = (reagent.kind === 'gas' ? 96 : 106) * DEG;
    const fromP = new THREE.Vector3(task.bottleFrom.x, task.bottleFrom.y, task.bottleFrom.z);
    const standQ = task.bottleFrom.q.clone();
    const hoverP = hoverMouth.clone().sub(new THREE.Vector3(0, H, 0));
    const D = { lift: 0.22, tilt: 0.32, hold: 0.10, untilt: 0.24, back: 0.24 };
    const tApply = D.lift + D.tilt * 0.86;
    const ga = reagent.kind === 'gas' ? gasAppearance(reagent.formula) : null;
    const stream = new THREE.Mesh(
      this._geo('stream', () => new THREE.CylinderGeometry(1, 0.72, 1, 8, 1, true)),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(ga ? ga.color : (reagent.color || '#cfe8ff')),
        transparent: true,
        opacity: ga ? (ga.colored ? 0.52 : 0.10) : 0.72,
        depthWrite: false,
      }),
    );
    stream.visible = false;
    stream.renderOrder = 13;
    stream.frustumCulled = false;
    if (this._parent()) this._parent().add(stream);
    task.stream = stream;
    task.land = land;
    const qTmp = new THREE.Quaternion();
    const off = new THREE.Vector3();
    const mp = new THREE.Vector3();
    const pose = (theta, slerpK, mPoint) => {
      qTmp.setFromAxisAngle(axis, theta);
      const q = standQ.clone().slerp(qTmp, slerpK);
      bottle.quaternion.copy(q);
      off.set(0, H, 0).applyQuaternion(q);
      bottle.position.copy(mPoint).sub(off);
    };
    const rest = () => {
      if (task.hand && task.hand.getHandPose) {
        const hp = task.hand.getHandPose();
        if (hp && hp.pos) return { p: hp.pos, q: hp.quat || standQ };
      }
      return { p: fromP, q: standQ };
    };
    const flowOn = reagent.kind === 'gas' ? 0.62 : 0.56;
    task.phases = [
      { d: D.lift, run: (k) => {
        const e = ease(k);
        const r0 = rest();
        bottle.quaternion.copy(r0.q);
        bottle.position.set(
          lerp(r0.p.x, hoverP.x, e),
          lerp(r0.p.y, hoverP.y, e) + Math.sin(k * Math.PI) * 0.035,
          lerp(r0.p.z, hoverP.z, e),
        );
      } },
      { d: D.tilt, run: (k) => {
        const e = ease(k);
        mp.lerpVectors(hoverMouth, pourPoint, e);
        pose(tiltMax * e, e, mp);
        if (e > flowOn) {
          stream.visible = true;
          this._setStream(stream, pourPoint, land, reagent, task);
        }
        if (task.t >= tApply) this._apply(task);
      } },
      { d: D.hold, run: () => {
        pose(tiltMax, 1, pourPoint);
        stream.visible = true;
        this._setStream(stream, pourPoint, land, reagent, task);
        if (task.t >= tApply) this._apply(task);
      } },
      { d: D.untilt, run: (k) => {
        const e = ease(k);
        mp.lerpVectors(pourPoint, hoverMouth, e);
        pose(tiltMax * (1 - e), 1 - e, mp);
        if (e > 0.42) stream.visible = false;
      } },
      { d: D.back, run: (k) => {
        const e = ease(k);
        const r1 = rest();
        stream.visible = false;
        bottle.quaternion.copy(standQ).slerp(r1.q, e);
        bottle.position.set(
          lerp(hoverP.x, r1.p.x, e),
          lerp(hoverP.y, r1.p.y, e) + Math.sin(k * Math.PI) * 0.03,
          lerp(hoverP.z, r1.p.z, e),
        );
      } },
    ];
  }

  _setStream(mesh, a, b, reagent, task) {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len = Math.max(0.01, Math.sqrt(dx * dx + dy * dy + dz * dz));
    const jit = Math.sin(this._t * 32 + (task.id || 0) * 1.7) * 0.0016;
    const r = (reagent.kind === 'gas' ? 0.0065 : 0.0032) * (1 + jit * 9);
    mesh.scale.set(r, len, r);
    mesh.position.set((a.x + b.x) / 2 + jit * 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    _dirV.set(dx / len, dy / len, dz / len);
    mesh.quaternion.setFromUnitVectors(UP, _dirV);
  }

  // =========================================================================
  // 动效：胶头滴管（液体滴入试管 / 容量瓶）
  // =========================================================================
  _setupDropper(task) {
    const { reagent, mouth, bottle } = task;
    const H = bottle.userData.mouthY || 0.11;
    const tr = this._handTransfer(task, mouth, H);
    const bm = tr ? tr.bm : new THREE.Vector3(bottle.position.x, bottle.position.y + H, bottle.position.z);
    const tm = new THREE.Vector3(mouth.x, mouth.y, mouth.z);
    const side = new THREE.Vector3(bottle.position.x - mouth.x, 0, bottle.position.z - mouth.z);
    if (side.lengthSq() > 1e-6) { side.normalize(); task.side = side; }
    const tool = new THREE.Group();
    tool.name = 'lab-tool-dropper';
    const glass = this._flatMat(0xd8edf6, { rough: 0.1, opacity: 0.42 });
    const rubber = this._flatMat(0x8a3b32, { rough: 0.82 });
    const tube = new THREE.Mesh(this._geo('dropper-tube', () => new THREE.CylinderGeometry(0.0034, 0.0022, 0.072, 10, 1, true)), glass);
    tube.position.y = 0.036; tube.renderOrder = 12;
    const bulb = new THREE.Mesh(this._geo('dropper-bulb', () => new THREE.SphereGeometry(0.0105, 12, 10)), rubber);
    bulb.scale.set(1, 1.3, 1); bulb.position.y = 0.082;
    const liquid = new THREE.Mesh(
      this._geo('dropper-liq', () => new THREE.CylinderGeometry(0.0019, 0.0016, 1, 8)),
      this._flatMat(reagent.color || '#cfe8ff', { rough: 0.2, opacity: 0.9 }),
    );
    liquid.position.y = 0.006; liquid.scale.set(1, 0.001, 1);
    tool.add(tube, bulb, liquid);
    tool.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
    if (this._parent()) this._parent().add(tool);
    task.tool = tool;
    const land = new THREE.Vector3(tm.x, mouth.minY + Math.min(0.015, mouth.height * 0.08), tm.z);
    const D = { inn: 0.12, dip: 0.14, fill: 0.08, lift: 0.10, move: 0.18, drop: 0.26, out: 0.08 };
    const tipIn = new THREE.Vector3(bm.x, bm.y - 0.05, bm.z);
    const tipUp = new THREE.Vector3(bm.x, bm.y + 0.11, bm.z);
    const tipOver = new THREE.Vector3(tm.x, tm.y + 0.075, tm.z);
    task.drops = [];
    const dropGeo = this._geo('drop', () => new THREE.SphereGeometry(0.0042, 8, 6));
    const dropMat = this._flatMat(reagent.color || '#cfe8ff', { rough: 0.15, opacity: 0.88 });
    const spawnDrop = () => {
      const m = new THREE.Mesh(dropGeo, dropMat);
      m.scale.set(0.85, 1.35, 0.85);
      const wx = tm.x + (Math.random() - 0.5) * 0.006;
      const wz = tm.z + (Math.random() - 0.5) * 0.006;
      const y0 = tipOver.y - 0.012;
      m.position.set(wx, y0, wz);
      m.renderOrder = 13;
      m.castShadow = false; m.receiveShadow = false;
      if (this._parent()) this._parent().add(m);
      task.drops.push({ mesh: m, t: -0.04, y0, y1: land.y + 0.004 });
    };
    let emitted = 0;
    const emitAt = [0.12, 0.42, 0.72];
    task.phases = [
      ...(tr ? [tr.bring] : []),
      { d: D.inn, run: (k) => {
        const e = ease(k);
        tool.rotation.set(0, 0, 0);
        tool.position.set(bm.x, lerp(bm.y + 0.18, tipUp.y, e), bm.z);
      } },
      { d: D.dip, run: (k) => {
        const e = ease(k);
        tool.position.set(bm.x, lerp(tipUp.y, tipIn.y, e), bm.z);
      } },
      { d: D.fill, run: (k) => {
        const e = ease(k);
        tool.position.set(bm.x, tipIn.y + Math.sin(k * Math.PI) * 0.004, bm.z);
        const h = lerp(0.0005, 0.05, e);
        liquid.scale.set(1, h, 1);
        liquid.position.y = 0.006 + h / 2;
      } },
      { d: D.lift, run: (k) => {
        const e = ease(k);
        tool.position.set(bm.x, lerp(tipIn.y, tipUp.y, e), bm.z);
      } },
      { d: D.move, run: (k) => {
        const e = ease(k);
        tool.position.set(
          lerp(bm.x, tipOver.x, e),
          lerp(tipUp.y, tipOver.y, e) + Math.sin(k * Math.PI) * 0.03,
          lerp(bm.z, tipOver.z, e),
        );
      } },
      { d: D.drop, run: (k) => {
        tool.position.set(tipOver.x, tipOver.y, tipOver.z);
        tool.rotation.z = 0.2 * Math.sin(k * Math.PI);
        const sq = Math.sin(Math.min(1, k * 1.7) * Math.PI);
        bulb.scale.set(1 + sq * 0.16, 1.3 - sq * 0.14, 1 + sq * 0.16);
        while (emitted < emitAt.length && k >= emitAt[emitted]) { emitted++; spawnDrop(); }
        if (k >= 0.78) this._apply(task);
        const h = Math.max(0.0005, 0.05 * (1 - k));
        liquid.scale.set(1, h, 1);
        liquid.position.y = 0.006 + h / 2;
      } },
      { d: D.out, run: (k) => {
        const e = ease(k);
        tool.rotation.z = 0;
        tool.position.set(tipOver.x, lerp(tipOver.y, tipOver.y + 0.09, e), tipOver.z);
      } },
      ...(tr ? [tr.back] : []),
    ];
  }

  // =========================================================================
  // 动效：药匙（固体粉末）
  // =========================================================================
  _setupSpatula(task) {
    const { reagent, mouth, bottle } = task;
    const H = bottle.userData.mouthY || 0.088;
    const tr = this._handTransfer(task, mouth, H);
    const bm = tr ? tr.bm : new THREE.Vector3(bottle.position.x, bottle.position.y + H, bottle.position.z);
    const tm = new THREE.Vector3(mouth.x, mouth.y, mouth.z);
    const tool = new THREE.Group();
    tool.name = 'lab-tool-spatula';
    const steel = this._flatMat(0xc9d1d9, { rough: 0.3, metal: 0.7 });
    const scoop = new THREE.Mesh(this._geo('spatula-scoop', () => new THREE.BoxGeometry(0.017, 0.003, 0.011)), steel);
    scoop.position.set(0, 0.0015, 0.004);
    const neck = new THREE.Mesh(this._geo('spatula-neck', () => new THREE.BoxGeometry(0.005, 0.024, 0.0035)), steel);
    neck.position.set(0, 0.013, -0.008);
    const handle = new THREE.Mesh(this._geo('spatula-handle', () => new THREE.BoxGeometry(0.007, 0.07, 0.004)), steel);
    handle.position.set(0, 0.058, -0.008);
    const heap = new THREE.Mesh(
      this._geo('spatula-heap', () => new THREE.SphereGeometry(0.0065, 10, 8)),
      this._flatMat(reagent.color || '#f0f0ea', { rough: 0.92 }),
    );
    heap.scale.set(1.02, 0.55, 0.82);
    heap.position.set(0, 0.0055, 0.004);
    tool.add(scoop, neck, handle, heap);
    tool.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
    if (this._parent()) this._parent().add(tool);
    task.tool = tool;
    const land = new THREE.Vector3(tm.x, mouth.minY + Math.min(0.015, mouth.height * 0.08), tm.z);
    task.landY = land.y;
    task.particles = [];
    const D = { dip: 0.16, scoop: 0.10, lift: 0.14, move: 0.20, sprinkle: 0.30, out: 0.06 };
    const dipInto = new THREE.Vector3(bm.x, bm.y - 0.02, bm.z);
    const aboveBottle = new THREE.Vector3(bm.x, bm.y + 0.13, bm.z);
    const overTarget = new THREE.Vector3(tm.x, tm.y + 0.085, tm.z);
    const pGeo = this._geo('powder', () => new THREE.SphereGeometry(0.003, 6, 5));
    const pMat = this._flatMat(reagent.color || '#f0f0ea', { rough: 0.95 });
    const spawnPowder = () => {
      const m = new THREE.Mesh(pGeo, pMat);
      m.castShadow = false; m.receiveShadow = false;
      m.position.set(
        tool.position.x + (Math.random() - 0.5) * 0.012,
        tool.position.y + 0.004,
        tool.position.z + (Math.random() - 0.5) * 0.012,
      );
      if (this._parent()) this._parent().add(m);
      task.particles.push({
        mesh: m, t: 0,
        vx: (Math.random() - 0.5) * 0.05, vy: -0.02, vz: (Math.random() - 0.5) * 0.05,
      });
    };
    const emitAt = [0.10, 0.22, 0.34, 0.46, 0.58, 0.70];
    let emitted = 0;
    const setHeap = (k) => {
      heap.visible = k > 0.02;
      heap.scale.set(1.02 * Math.max(0.05, k), 0.55 * Math.max(0.05, k), 0.82 * Math.max(0.05, k));
    };
    task.phases = [
      ...(tr ? [tr.bring] : []),
      { d: D.dip, run: (k) => {
        const e = ease(k);
        tool.rotation.set(0, 0, 0);
        tool.position.set(lerp(bm.x, dipInto.x, e), lerp(aboveBottle.y, dipInto.y, e), lerp(bm.z, dipInto.z, e));
        setHeap(0);
      } },
      { d: D.scoop, run: (k) => {
        tool.position.copy(dipInto);
        setHeap(ease(k));
      } },
      { d: D.lift, run: (k) => {
        const e = ease(k);
        tool.position.set(dipInto.x, lerp(dipInto.y, aboveBottle.y, e), dipInto.z);
        setHeap(1);
      } },
      { d: D.move, run: (k) => {
        const e = ease(k);
        tool.position.set(
          lerp(aboveBottle.x, overTarget.x, e),
          lerp(aboveBottle.y, overTarget.y, e) + Math.sin(k * Math.PI) * 0.03,
          lerp(aboveBottle.z, overTarget.z, e),
        );
        setHeap(1);
      } },
      { d: D.sprinkle, run: (k) => {
        tool.position.copy(overTarget);
        tool.rotation.z = -1.9 * ease(k);
        while (emitted < emitAt.length && k >= emitAt[emitted]) { emitted++; spawnPowder(); }
        setHeap(Math.max(0.02, 1 - k));
        if (k >= 0.8) this._apply(task);
      } },
      { d: D.out, run: (k) => {
        const e = ease(k);
        tool.rotation.z = -1.9;
        tool.position.set(overTarget.x, overTarget.y + e * 0.08, overTarget.z);
        setHeap(0);
      } },
      ...(tr ? [tr.back] : []),
    ];
  }

  // =========================================================================
  // 动效：镊子（块状 / 颗粒固体）
  // =========================================================================
  _setupTweezers(task) {
    const { reagent, mouth, bottle } = task;
    const H = bottle.userData.mouthY || 0.088;
    const tr = this._handTransfer(task, mouth, H);
    const bm = tr ? tr.bm : new THREE.Vector3(bottle.position.x, bottle.position.y + H, bottle.position.z);
    const tm = new THREE.Vector3(mouth.x, mouth.y, mouth.z);
    const tool = new THREE.Group();
    tool.name = 'lab-tool-tweezers';
    const steel = this._flatMat(0xc6ced6, { rough: 0.32, metal: 0.7 });
    const bladeGeo = this._geo('tw-blade', () => new THREE.BoxGeometry(0.0032, 0.1, 0.010));
    const b1 = new THREE.Mesh(bladeGeo, steel);
    b1.position.set(-0.004, 0.05, 0);
    const b2 = new THREE.Mesh(bladeGeo, steel);
    b2.position.set(0.004, 0.05, 0);
    const joint = new THREE.Mesh(this._geo('tw-joint', () => new THREE.BoxGeometry(0.013, 0.014, 0.011)), steel);
    joint.position.set(0, 0.102, 0);
    tool.add(b1, b2, joint);
    const chunkGeo = this._geo('chunk', () => new THREE.DodecahedronGeometry(0.0075, 0));
    const chunkMat = this._flatMat(reagent.color || '#aeb6bf', { rough: 0.42, metal: 0.35 });
    const held = new THREE.Mesh(chunkGeo, chunkMat);
    held.position.set(0, -0.004, 0);
    held.visible = false;
    tool.add(held);
    tool.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
    if (this._parent()) this._parent().add(tool);
    task.tool = tool;
    const land = new THREE.Vector3(tm.x, mouth.minY + Math.min(0.02, mouth.height * 0.1), tm.z);
    const D = { dip: 0.16, grab: 0.10, lift: 0.12, move: 0.20, drop: 0.18, out: 0.08 };
    const aboveBottle = new THREE.Vector3(bm.x, bm.y + 0.16, bm.z);
    const tipIn = new THREE.Vector3(bm.x, bm.y - 0.02, bm.z);
    const tipUp = new THREE.Vector3(bm.x, bm.y + 0.09, bm.z);
    const tipOver = new THREE.Vector3(tm.x, tm.y + 0.07, tm.z);
    const gape = (g) => { tool.scale.set(1 + g, 1, 1); };
    let released = false;
    task.phases = [
      ...(tr ? [tr.bring] : []),
      { d: D.dip, run: (k) => {
        const e = ease(k);
        gape(0.5);
        held.visible = false;
        tool.position.set(lerp(aboveBottle.x, tipIn.x, e), lerp(aboveBottle.y, tipIn.y, e), lerp(aboveBottle.z, tipIn.z, e));
      } },
      { d: D.grab, run: (k) => {
        tool.position.copy(tipIn);
        gape(0.5 * (1 - ease(k)));
        held.visible = k > 0.55;
        held.position.y = -0.004 - (1 - k) * 0.01;
      } },
      { d: D.lift, run: (k) => {
        const e = ease(k);
        gape(0);
        held.visible = true;
        held.position.y = -0.004;
        tool.position.set(tipIn.x, lerp(tipIn.y, tipUp.y, e), tipIn.z);
      } },
      { d: D.move, run: (k) => {
        const e = ease(k);
        gape(0);
        tool.position.set(
          lerp(tipUp.x, tipOver.x, e),
          lerp(tipUp.y, tipOver.y, e) + Math.sin(k * Math.PI) * 0.03,
          lerp(tipUp.z, tipOver.z, e),
        );
      } },
      { d: D.drop, run: (k) => {
        tool.position.copy(tipOver);
        gape(ease(Math.min(1, k * 3)) * 0.9);
        if (k > 0.18 && !released) {
          released = true;
          held.visible = false;
          const m = new THREE.Mesh(chunkGeo, chunkMat);
          m.castShadow = false; m.receiveShadow = false;
          m.position.set(tipOver.x, tipOver.y - 0.008, tipOver.z);
          if (this._parent()) this._parent().add(m);
          task.chunkFly = m;
          task.chunkLand = land;
          task.chunkY0 = m.position.y;
          task.chunkT = 0;
        }
        if (k >= 0.72) this._apply(task);
      } },
      { d: D.out, run: (k) => {
        const e = ease(k);
        gape(0.3);
        tool.position.set(tipOver.x, tipOver.y + e * 0.08, tipOver.z);
      } },
      ...(tr ? [tr.back] : []),
    ];
  }

  dispose() {
    for (const t of this._queue.slice()) {
      const r = t.resolve; t.resolve = null;
      if (r) r(false);
    }
    this._queue.length = 0;
    for (const t of this._active.slice()) {
      this._cleanupTask(t);
      this._releaseBottle(t);
      const r = t.resolve; t.resolve = null;
      if (r) r(false);
    }
    this._active.length = 0;
    while (this.bottles.length) this._removeBottle(this.bottles[this.bottles.length - 1]);
    for (const k of Object.keys(this._g)) {
      const g = this._g[k];
      if (g && g.dispose) g.dispose();
    }
    this._g = {};
    for (const m of this._mats.values()) { if (m && m.dispose) m.dispose(); }
    this._mats.clear();
    for (const t of this._labels.values()) { if (t && t.dispose) t.dispose(); }
    this._labels.clear();
  }
}

export default { ReagentPourSystem, reagentToolOf };
