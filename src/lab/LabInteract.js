// 实验沙盒 · 准星交互（对准仪器 → 高亮 → E 使用 / Q 取 / F 组装·放下 / T 专注）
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
import { reagentToolOf } from './LabPour.js';
import { isCircuitItem } from './physics/circuitLab.js';

const LABELS = new Map(LAB_ITEMS.map((i) => [i.name, i.label]));

const MAX_DIST = 4.0;                 // 准星能瞄准的最远距离（米）
const GRID = 0.05;                    // 放置吸附网格（与 LabBuildTool 一致）
const CENTER = new THREE.Vector2(0, 0);
const HOVER_COLOR = 0x35c7b8;         // 高亮自发光色（与预览青色同色系）
// 手持模型跟随相机用的临时向量（避免每帧 new）
const TMP_R = new THREE.Vector3();
const TMP_U = new THREE.Vector3();
const TMP_F = new THREE.Vector3();
const TMP_P = new THREE.Vector3();

const BURNERS = new Set(['alcohol_burner', 'bunsen_burner']);
// F 操作的一行说明（加热器具与容器走各自分支，其余给静态说明）
const INFO = {
  iron_stand: '铁架台：夹持试管、烧瓶、冷凝管、温度计，用于加热与收集气体',
  iron_ring: '铁圈（带座）：托住石棉网 / 漏斗 / 蒸发皿',
  iron_clamp: '铁夹：夹住试管、烧瓶或冷凝管，固定在铁架台上',
  tripod: '三脚架：垫上石棉网，给烧杯或烧瓶加热',
  wire_gauze: '石棉网：让受热均匀，防止玻璃局部过热炸裂',
  'test_tube rack': '试管架：把试管放到架子附近会自动插进孔位（一排 5 个孔）',
  funnel_glass: '漏斗：过滤时架在锥形瓶/烧杯上，或放在铁圈上',
  separatory_funnel: '分液漏斗：分离互不相溶的液体，夹在铁架台上',
  condenser: '直形冷凝管：蒸馏时通冷水冷凝蒸气，夹在铁架台上',
  delivery_tube: '导气管：插在容器口，把产生的气体导到另一件仪器里',
  thermometer: '温度计：测量反应或蒸馏时的温度，夹在铁架台上',
  dropper: '胶头滴管：逐滴加入液体试剂',
  gas_jar: '集气瓶：瓶口向上收集比空气重的气体（向上排空气法）；按 E 倒置后瓶口向下，收集比空气轻的气体（向下排空气法）',
  water_trough: '水槽：排水法收集气体时盛水用',
  evaporating_dish: '蒸发皿：蒸发浓缩溶液，放在铁圈或三脚架上加热',
  crucible: '坩埚：高温灼烧固体，放在铁圈或三脚架上',
  combustion_spoon: '燃烧匙：盛放可燃物伸入集气瓶中燃烧',
  spatula: '药匙：取用固体粉末药品',
  tweezers: '镊子：夹取块状 / 颗粒固体药品（锌粒、铁钉、铜片……）',
  wash_bottle: '洗瓶：盛蒸馏水，冲洗内壁或定容时加水',
  volumetric_flask: '容量瓶：配制一定物质的量浓度的溶液',
  reagent_shelf: '试剂架：点「使用」选已有试剂瓶，或输入化学式配制新试剂瓶',
};

const DEG = Math.PI / 180;

export class LabInteract {
  constructor({ labScene, camera, onToast, onOpenChem, onOpenExp, onOpenCircuit, onOpenShelf, onFocus, onPickItem, onContentsChanged } = {}) {
    this.lab = labScene;
    this.camera = camera;
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.onOpenChem = typeof onOpenChem === 'function' ? onOpenChem : () => {};
    // 对准试剂架按 E → 打开试剂架面板（选已有试剂瓶 / 输入化学式配制）
    this.onOpenShelf = typeof onOpenShelf === 'function' ? onOpenShelf : null;
    // 对准玻璃容器按 E → 打开「实验面板」（加药品 / 反应）；没挂这个回调时退回旧的化学分析面板
    this.onOpenExp = typeof onOpenExp === 'function' ? onOpenExp : null;
    // 对准电学元件（电池盒/灯泡/开关/电阻）按 E → 打开「电学实验面板」（接线柱连导线 / 读数）
    this.onOpenCircuit = typeof onOpenCircuit === 'function' ? onOpenCircuit : null;
    // 对准仪器按 T / 点「专注」→ 相机移到仪器近旁环绕观察（LabFocus）
    this.onFocus = typeof onFocus === 'function' ? onFocus : null;
    this.onPickItem = typeof onPickItem === 'function' ? onPickItem : null;
    this.onContentsChanged = typeof onContentsChanged === 'function' ? onContentsChanged : null;
    this.enabled = false;
    this.bag = [];                        // 旧字段（已弃用，保留空数组避免旧引用报错）
    // 单手持：最多一件「组合仪器」或一瓶试剂（显示在画面右下）
    this.held = null;                     // { name, rotY, parts:[...], ... }，见 LabScene.collectAssembly
    this.heldBottle = null;               // 手上拿着的试剂瓶（reagent 对象），来自试剂架
    this._heldView = null;                // 画面里的手持模型（挂在 scene 上，每帧跟随相机）
    this._heldSwayT = 0;                  // 手持晃动相位
    this._pouring = false;                // 正在播放手持瓶倾倒动效（临时隐藏手持模型）
    // 触屏：提示条里显示可点的「使用 / 取 / 组装」按钮（手机没有 Q / E / F 键）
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
    if (item.name === 'reagent_shelf') {
      if (this.onOpenShelf) this.onOpenShelf();
      else this.onToast('试剂架面板未就绪');
      return;
    }
    if (this.heldBottle) {
      if (CONTAINERS.has(item.name)) { this.pourHeldBottle(item); return; }
      this.onToast('手里拿着「' + (this.heldBottle.name || this.heldBottle.formula) + '」：对准容器按 E 倾倒，按 F 放桌上');
      return;
    }
    if (item.name === 'gas_jar' && this.lab && typeof this.lab.setJarInverted === 'function') {
      const next = this.lab.setJarInverted(item, !item.inverted);
      const gases = (item.contents || []).filter((c) => c.kind === 'gas');
      const gasTxt = gases.length
        ? (' 已收集：' + gases.map((c) => (c.name || c.formula) + (c.density ? ' ' + c.density.toFixed(2) + ' g/L' : '')).join('、') +
          '；空气余量 ' + Math.round((item.air ? item.air.fraction : 1) * 100) + '%')
        : '';
      this.onToast(next
        ? '集气瓶已倒置（瓶口向下）：用向下排空气法收集比空气轻的气体' + gasTxt
        : '集气瓶已正放（瓶口向上）：用向上排空气法收集比空气重的气体' + gasTxt);
      return;
    }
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
        this.onToast('「' + label + '」：看内容物 / 加热 / 连导气管；加药请去试剂架取瓶后倾倒');
      } else {
        this.onOpenChem();
        this.onToast('「' + label + '」：在「化学」面板输入反应式，做配平与可行性分析');
      }
      return;
    }
    this.onToast(INFO[item.name] || (label + '：暂时没有可执行的操作'));
  }

  /** 专注视角下的「使用」：把指定仪器当作当前目标执行同一条分派 */
  activateFor(item) {
    if (!item) return;
    const prev = this._hover;
    const was = this.enabled;
    this._hover = item;
    this.enabled = true;
    try { this.activate(); }
    finally { this.enabled = was; this._hover = prev; }
  }

  // ---------------------------------------------------------------------
  // 每帧
  // ---------------------------------------------------------------------
  update(dt = 0.016) {
    const lab = this.lab;
    // 手持模型只在正常准星模式下显示（搭建模式 / 专注视角 / 面板 / 倾倒动效中不显示）
    if (this._heldView) this._heldView.visible = !!this.enabled && !!lab && !!lab.root && !this._pouring;
    if (!this.enabled) return;
    this._t += dt;
    if (!lab || !lab.root) { this._setHover(null); this._showHint(''); return; }
    if (this._heldView) this._updateHeldView(dt);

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

    const held = this.held;
    const bottle = this.heldBottle;
    const bLabel = bottle ? (bottle.name || bottle.formula) : '';
    if (item) {
      const label = this._esc(this._label(item.name));
      const canPour = bottle && CONTAINERS.has(item.name);
      const isShelf = item.name === 'reagent_shelf';
      const dropLabel = isShelf ? '放回架子' : '放桌上';
      const primaryAct = canPour ? '倾倒'
        : item.name === 'gas_jar' ? (item.inverted ? '正放' : '倒置') : '使用';
      const primary = bottle && !canPour ? '' : (this._coarse
        ? this._hintBtn('use', primaryAct, 'is-primary')
        : '<span class="lab-use-k"><kbd>E</kbd> ' + primaryAct + '</span>');
      this._showHint(
        '<b>' + label + '</b>' +
        primary +
        (isShelf ? '' : (this._coarse
          ? this._hintBtn('focus', '专注')
          : '<span class="lab-use-k"><kbd>T</kbd> 专注</span>')) +
        (bottle
          ? (this._coarse
            ? this._hintBtn('assemble', dropLabel)
            : '<span class="lab-use-k"><kbd>F</kbd> ' + dropLabel + '</span>')
          : (held || isShelf
            ? ''
            : (this._coarse
              ? this._hintBtn('pick', '取')
              : '<span class="lab-use-k"><kbd>Q</kbd> 取</span>'))) +
        (held ? '<span class="lab-use-bag">手持 ' + this._esc(this._label(held.name)) + '</span>' : '') +
        (bottle ? '<span class="lab-use-bag">手持试剂瓶 ' + this._esc(bLabel) + '</span>' : '')
      );
    } else if (bottle || held) {
      const txt = bottle
        ? ('手持试剂瓶「' + this._esc(bLabel) + '」')
        : ('手持「' + this._esc(this._label(held.name)) + '」' + (held.parts && held.parts.length > 1 ? '（组合 ' + held.parts.length + ' 件）' : ''));
      this._showHint(
        '<span class="lab-use-bag">' + txt + '</span>' +
        (this._coarse
          ? this._hintBtn('assemble', bottle ? '放桌上' : '组装 / 放下', 'is-primary')
          : '<span class="lab-use-k"><kbd>F</kbd> ' + (bottle ? '放桌上' : '组装 / 放下') + '</span>')
      );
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
    const items = this.lab.placed.concat(Array.isArray(this.lab.fixtures) ? this.lab.fixtures : []);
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
    const owner = (hit) => {
      let node = hit.object;
      while (node && !(node.userData && node.userData.labId)) node = node.parent;
      return node ? (items.find((p) => p.object === node) || null) : null;
    };
    // 手持试剂瓶时：优先命中容器（试管架/托盘挡在前面也能倒进试管），
    // 且试管很细，准星擦边 4.5cm 内也视为瞄准，避免「对不准倒不进去」。
    if (this.heldBottle) {
      for (const h of hits) {
        const it = owner(h);
        if (it && CONTAINERS.has(it.name)) return it;
      }
      let best = null, bestD = 0.045;
      for (const p of items) {
        if (!CONTAINERS.has(p.name)) continue;
        const box = this.lab._containerBox && this.lab._containerBox(p);
        if (!box) continue;
        const c = box.getCenter(TMP_P);
        if (this.camera.position.distanceTo(c) > MAX_DIST) continue;
        const d = Math.sqrt(this._ray.ray.distanceSqToPoint(c));
        if (d < bestD) { bestD = d; best = p; }
      }
      if (best) return best;
    }
    return owner(hits[0]);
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
      if (!o.isMesh || !o.material || o.userData.noHighlight || !this._isShown(o)) return;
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
  // 使用（E）/ 取（Q）/ 组装（F）/ 手持（显示在画面里）
  // ---------------------------------------------------------------------
  // ---------------------------------------------------------------------
  // 操作（E）/ 取（Q）/ 组装（F，由 Game 统一互动键分派）/ 专注（T）
  // ---------------------------------------------------------------------
  _handleKey(ev) {
    if (!this.enabled) return;
    if (ev.code !== 'KeyQ' && ev.code !== 'KeyE' && ev.code !== 'KeyT') return;
    if (ev.repeat) return;
    if (isEditableTarget(ev.target)) return;
    ev.preventDefault();
    if (ev.code === 'KeyT') {
      if (this._hover && this.onFocus) this.onFocus(this._hover);
      return;
    }
    if (ev.code === 'KeyE') { this.activate(); return; }
    this.pickUp();
  }

  /** 触屏「专注」按钮 / 对外入口 */
  focusHover() {
    if (this.enabled && this._hover && this.onFocus) this.onFocus(this._hover);
  }

  /** Q 取：把准星指的仪器（连同组装在上面的整组部件）取到手里；最多只能拿一件 */
  pickUp() {
    if (!this.enabled) return;
    if (this.held || this.heldBottle) {
      this.onToast('手里已有「' + (this.heldBottle ? (this.heldBottle.name || this.heldBottle.formula) : this._label(this.held.name)) + '」，按 F 先放下才能再取');
      return;
    }
    const hover = this._hover;
    if (!hover) {
      this.onToast('先用准星对准一件仪器，再按 Q 取');
      return;
    }
    if (hover.name === 'reagent_shelf') {
      if (this.onOpenShelf) this.onOpenShelf();
      return;
    }
    const combo = typeof this.lab.collectAssembly === 'function' ? this.lab.collectAssembly(hover) : null;
    if (!combo || !combo.parts || !combo.parts.length) {
      this.onToast('取起失败：无法打包这件仪器');
      return;
    }
    // 先摘子件再摘根件（避免拆根时把子件放回桌面）
    for (let i = combo.parts.length - 1; i >= 0; i--) this.lab.removeItem(combo.parts[i].id);
    this._unhighlight();
    this._swaps.length = 0;
    this._hover = null;
    this.held = combo;
    this._buildHeldView();
    if (this.onPickItem) this.onPickItem(hover, hover.id);
    const n = combo.parts.length;
    this.onToast('已取起：' + this._label(combo.name) + (n > 1 ? '（组合仪器 ' + n + ' 件）' : '') + ' · 按 F 组装 / 放下');
  }

  /** F 组装键（Game 统一互动键分派进来）：手里有东西 → 放到准星处（兼容仪器上自动吸附组装）；空手 → 就近组装准星指的仪器 */
  assembleKey() {
    if (!this.enabled) return;
    if (this.heldBottle) { this.dropBottle(); return; }
    if (this.held) { this.placeHeld(); return; }
    const hover = this._hover;
    if (!hover) {
      this.onToast('按 Q 取起仪器后按 F 组装 / 放下；或对准一台仪器按 F 就近组装');
      return;
    }
    const added = typeof this.lab.assembleNearby === 'function' ? this.lab.assembleNearby(hover) : [];
    if (added && added.length) {
      this.onToast('已组装：' + added.join('、'));
    } else {
      this.onToast('附近没有可以组装到「' + this._label(hover.name) + '」上的仪器');
    }
  }

  /** 放出手持仪器：对准仪器 → 以它为中心吸附/让位；对准桌面 → 落在桌上 */
  placeHeld() {
    const combo = this.held;
    if (!combo) return;
    let x = null, z = null;
    if (this._hover) {
      x = this._hover.x; z = this._hover.z;
    } else {
      const p = this._surfacePoint();
      if (p) { x = p.x; z = p.z; }
    }
    if (x == null) {
      this.onToast('准星对准桌面或兼容仪器，再按 F 组装 / 放下');
      return;
    }
    const res = typeof this.lab.restoreCombo === 'function' ? this.lab.restoreCombo(combo, x, z, combo.rotY || 0) : null;
    if (!res || !res.ok) {
      this.onToast('放不下：' + ((res && res.reason) || '这里太挤了'));
      return;
    }
    // 还原点燃状态（不重复弹点燃提示）
    for (let i = 0; i < res.items.length; i++) {
      const part = combo.parts[i];
      const it = res.items[i];
      if (part && part.lit && it && BURNERS.has(it.name)) this._setFlame(it, true, true);
    }
    this._disposeHeldView();
    this.held = null;
    const n = combo.parts.length;
    this.onToast((n > 1 ? '已组装放置：' : '已放置：') + this._label(combo.name) + (n > 1 ? '（' + n + ' 件）' : ''));
  }

  /** 从试剂架取一瓶试剂到手里（单手持：与组合仪器互斥） */
  takeBottle(reagent) {
    if (!this.enabled || !reagent) return false;
    if (this.held || this.heldBottle) {
      this.onToast('手里已有东西，按 F 先放回才能再取试剂瓶');
      return false;
    }
    this.heldBottle = reagent;
    this._buildHeldView();
    this.onToast('已取试剂瓶：' + (reagent.name || reagent.formula) + ' · 对准容器按 E 倾倒，按 F 放桌上');
    return true;
  }

  /** 把试剂瓶放回架子 / 收起手持（清空手持，不在桌上生成新瓶） */
  putBackBottle() {
    if (!this.heldBottle) return;
    const label = this.heldBottle.name || this.heldBottle.formula;
    this.heldBottle = null;
    this._disposeHeldView();
    this.onToast('已放回试剂架：' + label);
  }

  /** F 放下手持试剂瓶：默认放到桌面（可再次取用），对准试剂架才放回架子 */
  dropBottle() {
    const reagent = this.heldBottle;
    if (!reagent) return;
    const label = reagent.name || reagent.formula;
    if (this._hover && this._hover.name === 'reagent_shelf') {
      this.putBackBottle();
      return;
    }
    let p = this._surfacePoint();
    if (!p && this._hover && Number.isFinite(this._hover.x) && Number.isFinite(this._hover.z)) {
      p = { x: this._hover.x, z: this._hover.z };
    }
    const b = p && typeof this.lab.placeBottle === 'function'
      ? this.lab.placeBottle(reagent, p.x, p.z) : null;
    this.heldBottle = null;
    this._disposeHeldView();
    if (b) this.onToast('已放到桌上：' + label + '（点试剂架「桌上现有试剂瓶」可取回）');
    else this.onToast('已放回试剂架：' + label);
  }

  /** 手持瓶倾倒时的世界位姿（供 LabPour 从手里出发、倒完回到手里） */
  getHandPose() {
    const g = this._heldView;
    if (!g) return null;
    g.updateMatrixWorld(true);
    const e = g.matrixWorld.elements;
    return {
      pos: new THREE.Vector3(e[12], e[13], e[14]),
      quat: g.quaternion.clone(),
    };
  }

  /** 对准容器按 E：用手里的试剂瓶真实倾倒（倾倒完成后自动判定反应） */
  pourHeldBottle(item) {
    const reagent = this.heldBottle;
    if (!reagent || !item || !this.lab || typeof this.lab.pourReagent !== 'function') return;
    this._pouring = true;
    const tip = reagentToolOf(reagent, item.name);
    this.onToast('倾倒 ' + (reagent.name || reagent.formula) + '（' + tip.label + '）…');
    this.lab.pourReagent(item, reagent, { hand: this }).then((ok) => {
      this._pouring = false;
      if (!ok) return;
      const rx = typeof this.lab.autoReact === 'function' ? this.lab.autoReact(item) : null;
      if (rx) {
        this.onToast('反应开始：' + (rx.label || reagent.formula) + (rx.duration ? '（约 ' + rx.duration.toFixed(1) + ' 秒）' : ''));
      } else {
        this.onToast('已加入：' + (reagent.name || reagent.formula));
      }
      if (this.onContentsChanged) this.onContentsChanged(item);
    }).catch((e) => {
      this._pouring = false;
      console.warn('[LabInteract] 手持倾倒失败:', e);
    });
  }

  // ---- 手持模型（显示在画面右下角，跟随相机轻微晃动） ----
  _buildHeldView() {
    this._disposeHeldView();
    if (!this.lab || !this.lab.scene) return;
    let g = null;
    try {
      if (this.heldBottle) g = typeof this.lab.buildHeldBottle === 'function' ? this.lab.buildHeldBottle(this.heldBottle) : null;
      else if (this.held && typeof this.lab.buildHeldModel === 'function') g = this.lab.buildHeldModel(this.held);
    } catch (e) {
      console.warn('[LabInteract] 手持模型构建失败:', e);
    }
    if (!g) return;
    this._heldView = g;
    this._heldSwayT = 0;
    this.lab.scene.add(g);
    this._updateHeldView(0);
  }

  _updateHeldView(dt) {
    const g = this._heldView;
    if (!g) return;
    this._heldSwayT += dt || 0;
    const cam = this.camera;
    cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements;
    const t = this._heldSwayT;
    TMP_R.set(e[0], e[1], e[2]).normalize();
    TMP_U.set(e[4], e[5], e[6]).normalize();
    TMP_F.set(-e[8], -e[9], -e[10]).normalize();
    TMP_P.set(e[12], e[13], e[14]);
    // 右下角手持位：略低于视线中心，不挡准星；走动/呼吸带一点晃动
    const bob = Math.sin(t * 1.7) * 0.006;
    const sway = Math.sin(t * 0.9) * 0.004;
    TMP_P.addScaledVector(TMP_F, 0.52)
      .addScaledVector(TMP_R, 0.24 + sway)
      .addScaledVector(TMP_U, -0.16 + bob);
    g.position.copy(TMP_P);
    g.quaternion.copy(cam.quaternion);
    g.rotateZ(Math.sin(t * 1.3) * 0.03);
    g.rotateX(Math.sin(t * 1.1 + 0.6) * 0.025);
  }

  _disposeHeldView() {
    const g = this._heldView;
    if (!g) return;
    if (g.parent) g.parent.remove(g);
    // 克隆体与原型共享几何/材质，只摘下来不 dispose（资源随 LabScene 统一释放）
    this._heldView = null;
  }

  // ---------------------------------------------------------------------
  // 火焰（酒精灯 / 本生灯）
  // ---------------------------------------------------------------------
  _setFlame(item, on, silent) {
    const label = this._label(item.name);
    if (!on) {
      this._removeFlame(item);
      item.lit = false;
      if (!silent) this.onToast(label + '已熄灭');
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
    if (!silent) this.onToast(label + '已点燃（再按 E 熄灭）');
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

  /** 触屏提示条按钮点击：使用 / 专注 / 取 / 组装 / 放下 */
  _onHintClick(ev) {
    const t = ev.target;
    const btn = t && t.closest ? t.closest('[data-lab-act]') : null;
    if (!btn) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = btn.dataset.labAct;
    if (act === 'use') this.activate();
    else if (act === 'focus') this.focusHover();
    else if (act === 'pick') this.pickUp();
    else if (act === 'assemble') this.assembleKey();
    else if (act === 'drop') { if (this.heldBottle) this.dropBottle(); else this.placeHeld(); }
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
    this._disposeHeldView();
    this.held = null;
    this.heldBottle = null;
    this._pouring = false;
    this.bag.length = 0;
    this.lab = null;
  }
}

export default { LabInteract };
