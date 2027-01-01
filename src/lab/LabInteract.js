// 实验沙盒 · 准星交互（对准仪器 → 高亮 → F 操作 / G 拾取·放下）
// ---------------------------------------------------------------------------
// 和搭建工具（LabBuildTool，按 B 开关）是两条互斥的路径：
//   - 搭建模式：鼠标自由，左键放置/右键删除（LabBuildTool 管）
//   - 普通模式：第一人称准星对准仪器，物品整组材质发青光高亮，底端出现按键提示
// 这里不做物理/碰撞，只做「射线 → 命中哪件已放仪器 → 高亮 + 分派动作」。
//
// 高亮实现注意：GLB 克隆体与原型**共享材质**（Object3D.clone 不克隆材质），
// 直接改 material.emissive 会让同型号的所有仪器一起发光 → 必须先 clone 材质再换，
// 离开时换回原材质并 dispose 掉借用出来的副本。
import * as THREE from 'three';
import { isEditableTarget } from '../core/Input.js';
import { isCoarsePointer } from '../util/isCoarse.js';
import { LAB_ITEMS, CONTAINERS } from './LabScene.js';
import { isCircuitItem } from './physics/circuitLab.js';

const LABELS = new Map(LAB_ITEMS.map((i) => [i.name, i.label]));

const MAX_DIST = 4.0;                 // 准星能瞄准的最远距离（米）
const GRID = 0.05;                    // 放置吸附网格（与 LabBuildTool 一致）
const CENTER = new THREE.Vector2(0, 0);
const HOVER_COLOR = 0x35c7b8;         // 高亮自发光色（与预览青色同色系）

const BURNERS = new Set(['alcohol_burner', 'bunsen_burner']);
// F 操作的一行说明（加热器具与容器走各自分支，其余给静态说明）
const INFO = {
  iron_stand: '铁架台：夹持试管、烧瓶、冷凝管、温度计，用于加热与收集气体',
  iron_ring: '铁圈（带座）：托住石棉网 / 漏斗 / 蒸发皿',
  iron_clamp: '铁夹：夹住试管、烧瓶或冷凝管，固定在铁架台上',
  tripod: '三脚架：垫上石棉网，给烧杯或烧瓶加热',
  wire_gauze: '石棉网：让受热均匀，防止玻璃局部过热炸裂',
  'test_tube rack': '试管架：插放试管的架子',
  funnel_glass: '漏斗：过滤时架在锥形瓶/烧杯上，或放在铁圈上',
  separatory_funnel: '分液漏斗：分离互不相溶的液体，夹在铁架台上',
  condenser: '直形冷凝管：蒸馏时通冷水冷凝蒸气，夹在铁架台上',
  delivery_tube: '导气管：插在容器口，把产生的气体导到另一件仪器里',
  thermometer: '温度计：测量反应或蒸馏时的温度，夹在铁架台上',
  dropper: '胶头滴管：逐滴加入液体试剂',
  gas_jar: '集气瓶：收集或贮存气体，可装药品做实验',
  water_trough: '水槽：排水法收集气体时盛水用',
  evaporating_dish: '蒸发皿：蒸发浓缩溶液，放在铁圈或三脚架上加热',
  crucible: '坩埚：高温灼烧固体，放在铁圈或三脚架上',
  combustion_spoon: '燃烧匙：盛放可燃物伸入集气瓶中燃烧',
  spatula: '药匙：取用固体粉末药品',
  volumetric_flask: '容量瓶：配制一定物质的量浓度的溶液',
};

const DEG = Math.PI / 180;

export class LabInteract {
  constructor({ labScene, camera, onToast, onOpenChem, onOpenExp, onOpenCircuit, onFocus, onPickItem } = {}) {
    this.lab = labScene;
    this.camera = camera;
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.onOpenChem = typeof onOpenChem === 'function' ? onOpenChem : () => {};
    // 对准玻璃容器按 F → 打开「实验面板」（加药品 / 反应）；没挂这个回调时退回旧的化学分析面板
    this.onOpenExp = typeof onOpenExp === 'function' ? onOpenExp : null;
    // 对准电学元件（电池盒/灯泡/开关/电阻）按 F → 打开「电学实验面板」（接线柱连导线 / 读数）
    this.onOpenCircuit = typeof onOpenCircuit === 'function' ? onOpenCircuit : null;
    // 对准仪器按 T / 点「专注」→ 相机移到仪器近旁环绕观察（LabFocus）
    this.onFocus = typeof onFocus === 'function' ? onFocus : null;
    this.onPickItem = typeof onPickItem === 'function' ? onPickItem : null;
    this.enabled = false;
    this.bag = [];                        // 拾取但不在地图上的仪器：[{ name, lit }]
    // 触屏：提示条里显示可点的「操作 / 拾取 / 放下」按钮（手机没有 F / G 键）
    this._coarse = isCoarsePointer();
    this._ray = new THREE.Raycaster();
    this._ray.far = MAX_DIST;
    this._hover = null;
    this._swaps = [];                     // 当前高亮借出的材质：[{ mesh, orig, clones }]
    this._hint = null;
    this._hintKey = '';
    this._t = 0;
    this._onKey = this._handleKey.bind(this);
    window.addEventListener('keydown', this._onKey);
  }

  isEnabled() { return !!this.enabled; }

  setEnabled(on) {
    const next = !!on;
    if (this.enabled === next) return;
    this.enabled = next;
    if (!next) {
      this._setHover(null);
      this._showHint('');
    }
  }

  // 给 Game 的 F 分派调用：对当前高亮仪器执行「操作」
  activate() {
    if (!this.enabled || !this._hover) return;
    const item = this._hover;
    const label = this._label(item.name);
    if (isCircuitItem(item.name)) {
      if (this.onOpenCircuit) {
        this.onOpenCircuit(item);
        this.onToast('「' + label + '」：在电学面板里连接导线、拨动开关、看电流电压');
      } else {
        this.onToast(label + '：电路实验面板未就绪');
      }
      return;
    }
    if (BURNERS.has(item.name)) { this._setFlame(item, !item.lit); return; }
    if (CONTAINERS.has(item.name)) {
      if (this.onOpenExp) {
        this.onOpenExp(item);
        this.onToast('「' + label + '」：在实验面板里加药品，做反应');
      } else {
        this.onOpenChem();
        this.onToast('「' + label + '」：在「化学」面板输入反应式，做配平与可行性分析');
      }
      return;
    }
    this.onToast(INFO[item.name] || (label + '：暂时没有可执行的操作'));
  }

  // ---------------------------------------------------------------------
  // 每帧
  // ---------------------------------------------------------------------
  update(dt = 0.016) {
    if (!this.enabled) return;
    this._t += dt;
    const lab = this.lab;
    if (!lab || !lab.root) { this._setHover(null); this._showHint(''); return; }

    // 火焰抖动（点着的酒精灯/本生灯）
    for (const p of lab.placed) {
      if (!p.flame) continue;
      const wob = Math.sin(this._t * 21 + p.id * 1.7);
      p.flame.scale.set(1 + 0.05 * wob, 1 + 0.12 * wob, 1 + 0.05 * wob);
    }

    // 准星射线：先看有没有打到仪器
    const item = this._pickItem();
    this._setHover(item);
    if (item) this._tickHighlight();

    // 没瞄到仪器、背包里又有东西 → 看准星是不是对着桌面（可以放下）
    let placeAt = null;
    if (!item && this.bag.length) placeAt = this._surfacePoint();

    if (item) {
      const label = this._esc(this._label(item.name));
      this._showHint(
        '<b>' + label + '</b>' +
        (this._coarse
          ? this._hintBtn('use', '操作') + this._hintBtn('focus', '专注') + this._hintBtn('pick', '拾取')
          : '<span class="lab-use-k"><kbd>F</kbd> 操作</span>' +
            '<span class="lab-use-k"><kbd>T</kbd> 专注</span>' +
            '<span class="lab-use-k"><kbd>G</kbd> 拾取</span>') +
        (this.bag.length ? '<span class="lab-use-bag">背包 ' + this.bag.length + '</span>' : '')
      );
    } else if (placeAt) {
      const last = this.bag[this.bag.length - 1];
      const label = this._esc(this._label(last.name));
      this._showHint(
        (this._coarse
          ? this._hintBtn('drop', '放下「' + label + '」', 'is-primary')
          : '<span class="lab-use-k"><kbd>G</kbd> 放下「' + label + '」</span>') +
        '<span class="lab-use-bag">背包 ' + this.bag.length + '</span>'
      );
    } else if (this.bag.length) {
      this._showHint('<span class="lab-use-bag">背包 ' + this.bag.length + ' 件 · ' +
        (this._coarse ? '对准桌面点「放下」' : '对准桌面按 G 放下') + '</span>');
    } else {
      this._showHint('');
    }
  }

  /** 触屏提示里的可点按钮（data-lab-act 由 _onHintClick 委托处理） */
  _hintBtn(act, text, cls) {
    return '<button type="button" class="lab-use-btn' + (cls ? ' ' + cls : '') +
      '" data-lab-act="' + act + '">' + text + '</button>';
  }

  // ---------------------------------------------------------------------
  // 射线
  // ---------------------------------------------------------------------
  _pickItem() {
    const items = this.lab.placed;
    if (!items.length) return null;
    this._ray.setFromCamera(CENTER, this.camera);
    this._ray.far = MAX_DIST;
    // 只把「当前可见的那一级 LOD」交给射线：_instantiate 给每件仪器挂了 high/mid/low 三份克隆，
    // 不可见的两份照样参与 raycast 就白白多测两倍三角形（每帧都测）
    const objs = [];
    for (const p of items) {
      for (const c of p.object.children) { if (c.visible) objs.push(c); }
    }
    if (!objs.length) return null;
    const hits = this._ray.intersectObjects(objs, true);
    if (!hits.length) return null;
    let node = hits[0].object;
    while (node && !(node.userData && node.userData.labId)) node = node.parent;
    if (!node) return null;
    return items.find((p) => p.object === node) || null;
  }

  _surfacePoint() {
    const tops = typeof this.lab.getSurfaceMeshes === 'function' ? this.lab.getSurfaceMeshes() : [];
    if (!tops.length) return null;
    this._ray.setFromCamera(CENTER, this.camera);
    this._ray.far = MAX_DIST;
    const hs = this._ray.intersectObjects(tops, false);
    if (!hs.length) return null;
    const p = hs[0].point;
    return { x: Math.round(p.x / GRID) * GRID, z: Math.round(p.z / GRID) * GRID };
  }

  // ---------------------------------------------------------------------
  // 高亮
  // ---------------------------------------------------------------------
  _setHover(item) {
    const next = item || null;
    if (next === this._hover) return;
    this._unhighlight();
    this._hover = next;
    if (next) this._highlight(next);
  }

  _highlight(item) {
    item.object.traverse((o) => {
      if (!o.isMesh || !o.material || !this._isShown(o)) return;
      const orig = o.material;
      const arr = Array.isArray(orig) ? orig : [orig];
      const clones = arr.map((m) => {
        if (!m || !m.isMaterial) return m;
        const c = m.clone();
        if (c.emissive) {
          c.emissive.setHex(HOVER_COLOR);
          c.emissiveIntensity = 0.5;
        }
        return c;
      });
      o.material = Array.isArray(orig) ? clones : clones[0];
      this._swaps.push({ mesh: o, orig, clones });
    });
  }

  _unhighlight() {
    for (const s of this._swaps) {
      s.mesh.material = s.orig;
      const origArr = Array.isArray(s.orig) ? s.orig : [s.orig];
      for (const c of s.clones) {
        // 只释放克隆出来的副本；原材质（同一引用）绝不能 dispose
        if (c && c.isMaterial && origArr.indexOf(c) < 0) c.dispose();
      }
    }
    this._swaps.length = 0;
  }

  _tickHighlight() {
    if (!this._swaps.length) return;
    const k = 0.35 + 0.3 * (0.5 + 0.5 * Math.sin(this._t * 6.5));
    for (const s of this._swaps) {
      for (const c of s.clones) {
        if (c && c.emissive) c.emissiveIntensity = k;
      }
    }
  }

  // 只给「可见的那一级 LOD」换材质：被隐藏的变体换了也看不到，还会白白克隆材质
  _isShown(o) {
    for (let n = o; n; n = n.parent) {
      if (n.visible === false) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------------
  // 操作 / 拾取
  // ---------------------------------------------------------------------
  _handleKey(ev) {
    if (!this.enabled) return;
    if (ev.code !== 'KeyG' && ev.code !== 'KeyT') return;
    if (ev.repeat) return;
    if (isEditableTarget(ev.target)) return;
    ev.preventDefault();
    if (ev.code === 'KeyT') {
      if (this._hover && this.onFocus) this.onFocus(this._hover);
      return;
    }
    this.pickOrPlace();
  }

  /** 触屏「专注」按钮 / 对外入口 */
  focusHover() {
    if (this.enabled && this._hover && this.onFocus) this.onFocus(this._hover);
  }

  /** 拾取 / 放下（G 键与触屏按钮共用） */
  pickOrPlace() {
    if (!this.enabled) return;
    const hover = this._hover;
    if (hover) {
      // 容器里的药品随仪器一起进背包（放下时还原），不然一拿起来内容物就没了
      const entry = {
        name: hover.name, lit: !!hover.lit,
        contents: Array.isArray(hover.contents) ? hover.contents.map((c) => ({ ...c })) : [],
      };
      if (hover.flame) this._removeFlame(hover);
      const label = this._label(hover.name);
      const id = hover.id;
      this.lab.removeItem(hover.id);
      // 先清悬停引用再入包：removeItem 之后这件的 object 已经摘出场景树，
      // 不换引用的话下一帧高亮还挂在一件已删除的物品上
      this._hover = null;
      this._swaps.length = 0;
      this.bag.push(entry);
      if (this.onPickItem) this.onPickItem(hover, id);
      this.onToast('已拾取：' + label + '（背包 ' + this.bag.length + ' 件）');
      return;
    }
    if (!this.bag.length) {
      this.onToast('先用准星对准一件仪器再按 G 拾取');
      return;
    }
    const p = this._surfacePoint();
    if (!p) {
      this.onToast('准星对准实验桌，再按 G 放下');
      return;
    }
    const entry = this.bag[this.bag.length - 1];
    const item = this.lab.placeItem(entry.name, p.x, p.z, 0);
    if (!item) {
      this.onToast('放置失败：' + this._label(entry.name));
      return;
    }
    this.bag.pop();
    if (entry.lit && BURNERS.has(entry.name)) this._setFlame(item, true);
    if (entry.contents && entry.contents.length) this.lab.restoreContents(item, entry.contents);
    this.onToast('已放下：' + this._label(entry.name) + '（背包剩余 ' + this.bag.length + ' 件）');
  }

  // ---------------------------------------------------------------------
  // 火焰（酒精灯 / 本生灯）
  // ---------------------------------------------------------------------
  _setFlame(item, on) {
    const label = this._label(item.name);
    if (!on) {
      this._removeFlame(item);
      item.lit = false;
      this.onToast(label + '已熄灭');
      return;
    }
    if (item.flame) { item.lit = true; return; }
    // 火苗放在仪器 bounding box 的顶端（模型原点在底部中心，但不同仪器高度差很多，别写死）
    const box = new THREE.Box3().setFromObject(item.object);
    const top = Number.isFinite(box.max.y - box.min.y) ? Math.max(0.03, box.max.y - box.min.y) : 0.12;
    const g = new THREE.Group();
    g.name = 'lab-flame';
    const mk = (r, h, color, opacity, y) => {
      // 不用 AdditiveBlending：桌面是亮的，叠加上去直接糊成一团白。普通透明 + 橙色更像真实火苗
      const mat = new THREE.MeshBasicMaterial({
        color, transparent: true, opacity, depthWrite: false,
        side: THREE.DoubleSide,
      });
      const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 12, 1, true), mat);
      m.position.y = y;
      m.castShadow = false;
      m.receiveShadow = false;
      return m;
    };
    g.add(mk(0.026, 0.08, 0xffa23a, 0.88, 0.04));
    g.add(mk(0.013, 0.045, 0x9fdcff, 0.9, 0.022));
    g.position.set(0, top, 0);
    item.object.add(g);
    item.flame = g;
    item.lit = true;
    this.onToast(label + '已点燃（再按 F 熄灭）');
  }

  _removeFlame(item) {
    const g = item.flame;
    if (!g) return;
    item.object.remove(g);
    g.traverse((o) => {
      if (!o.isMesh) return;
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    item.flame = null;
    item.lit = false;
  }

  // ---------------------------------------------------------------------
  // 提示条 / 工具
  // ---------------------------------------------------------------------
  _label(name) {
    return LABELS.get(name) || name;
  }

  _showHint(html) {
    if (html === this._hintKey) return;
    this._hintKey = html;
    let el = this._hint;
    if (!el) {
      if (!html) return;
      el = document.createElement('div');
      el.className = 'lab-use-hint';
      el.addEventListener('click', (ev) => this._onHintClick(ev));
      document.body.appendChild(el);
      this._hint = el;
    }
    el.innerHTML = html;
    el.style.display = html ? 'flex' : 'none';
  }

  /** 触屏提示条按钮点击：操作 / 拾取 / 放下 */
  _onHintClick(ev) {
    const t = ev.target;
    const btn = t && t.closest ? t.closest('[data-lab-act]') : null;
    if (!btn) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = btn.dataset.labAct;
    if (act === 'use') this.activate();
    else if (act === 'focus') this.focusHover();
    else if (act === 'pick' || act === 'drop') this.pickOrPlace();
  }

  _esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  dispose() {
    window.removeEventListener('keydown', this._onKey);
    this.setEnabled(false);
    this._unhighlight();
    if (this._hint) { this._hint.remove(); this._hint = null; }
    this._hover = null;
    this.bag.length = 0;
    this.lab = null;
  }
}

export default { LabInteract };
