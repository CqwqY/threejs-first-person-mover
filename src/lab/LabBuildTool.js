// 实验沙盒 · 搭建工具（底部物品栏选仪器 → 预览 → 放置 / 旋转 / 删除）
// ---------------------------------------------------------------------------
// 交互（桌面）：
//   底部物品栏点一件仪器 → 进入放置模式（鼠标自由，不锁指针）；再点同一件 → 退出放置模式
//   鼠标移动 → 射线打桌面 → 青色半透明预览吸附 0.05m 网格
//   左键 → 放置当前选中仪器；右键 → 删除射线打到的仪器；R → 旋转 45°
//   B 键（Game 转发）→ 退出/进入放置模式
//   物品栏上滚鼠标滚轮 → 横向滚动（竖向 delta 映射到 scrollLeft）
// 交互（触屏，无鼠标/无 hover）：
//   手指在物品栏横滑、点选仪器 → 中心准星射线定位预览 → 上方出现 旋转 / 拆除 / 放置 按钮
//   选中的仪器放在准星对准的桌面上（与桌面同一套 _pickSurface()，只是 ndc 恒为屏幕中心）
//   触屏下不往画布挂鼠标事件：右半屏是 MobileControls 的转视角触控区，pointer 过不来
//
// 指针锁定：放置模式下必须让鼠标自由，Game 把 window.__BUILD_TOOL_ACTIVE__ 置位，
//   Input.setCanvas 看到它就跳过 requestPointerLock，所以 pointermove 拿到的是真实光标坐标。
//
// 静默失效防护：
//   - 预览网格必须 raycast = () => {}，否则射线会打到自己身上，永远「打不到桌面」
//   - 预览体的 geometry 与 glb 原型共享，移除预览时**不能** dispose（只释放预览材质）
//   - 物品栏的 pointerdown / wheel 必须 stopPropagation，否则点仪器会顺手在画布上放一件
import * as THREE from 'three';
import { LAB_ITEMS } from './LabScene.js';
import { isEditableTarget } from '../core/Input.js';
import { isCoarsePointer } from '../util/isCoarse.js';

const GRID = 0.05;          // 吸附网格（米）
const ROT_STEP = 45;        // R 键旋转步长：度（全项目 rotY 单位是度）
const PREVIEW_COLOR = 0x4fd1c5;
const PREVIEW_OPACITY = 0.45;
const SURFACE_NAMES = new Set(['lab-island-top', 'lab-table-top']);
const CATS = [['glassware', '玻璃仪器'], ['equipment', '设备器具'], ['circuit', '电学元件']];

/** 注入样式（只注入一次） */
let cssInjected = false;
function injectCss() {
  if (cssInjected) return;
  cssInjected = true;
  const style = document.createElement('style');
  style.textContent = `
.lab-hotbar{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 14px);transform:translateX(-50%);
  display:flex;align-items:center;gap:6px;padding:7px 10px;max-width:min(94vw,880px);box-sizing:border-box;
  overflow-x:auto;overflow-y:hidden;white-space:nowrap;
  background:rgba(26,29,35,.92);border:1px solid #3a4150;border-radius:12px;
  box-shadow:0 8px 26px rgba(0,0,0,.45);z-index:9000;
  scrollbar-width:thin;scrollbar-color:#4a5364 transparent;
  overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;touch-action:pan-x;
  font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:#e4e6eb}
.lab-hotbar::-webkit-scrollbar{height:6px}
.lab-hotbar::-webkit-scrollbar-thumb{background:#4a5364;border-radius:3px}
.lab-hotbar::-webkit-scrollbar-track{background:transparent}
.lab-hot-sep{flex:0 0 auto;width:1px;height:28px;background:#3a4150;margin:0 4px}
.lab-hot-btn{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;
  height:44px;padding:0 12px;background:#2b303b;border:1px solid #3a4150;border-radius:8px;
  color:#c8ccd4;cursor:pointer;font:600 12px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;
  white-space:nowrap;touch-action:pan-x}
.lab-hot-btn:hover{background:#343b48;border-color:#5a6478;color:#e4e6eb}
.lab-hot-btn.is-active{background:#1f6f66;border-color:#4fd1c5;color:#fff;box-shadow:0 0 0 1px rgba(79,209,197,.35)}
.lab-hot-actions{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom,0px) + 86px);
  display:none;gap:10px;z-index:9000}
.lab-hot-actions.is-on{display:flex}
.lab-act-btn{min-width:68px;height:44px;padding:0 16px;border-radius:999px;cursor:pointer;
  font:600 14px/1 system-ui,-apple-system,"Segoe UI",sans-serif;
  background:rgba(43,48,59,.95);border:1px solid #5a6478;color:#e4e6eb}
.lab-act-btn:active{transform:translateY(1px)}
.lab-act-btn.is-primary{background:#1f6f66;border-color:#4fd1c5;color:#fff}
.lab-act-btn.is-danger{background:#5a2b2b;border-color:#c0392b;color:#ffd9d4}
.lab-pal-hint{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 88px);transform:translateX(-50%);
  font:12px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#9aa0ab;
  background:rgba(26,29,35,.82);padding:4px 10px;border-radius:6px;z-index:9000;
  pointer-events:none;white-space:nowrap}
.lab-pal-hint b{color:#e4e6eb;font-weight:600}
/* 触屏：物品栏/动作按钮要让开左下摇杆（bottom 26 + 高 118）与右下跳跃键 */
.lab-hotbar.is-touch{bottom:calc(env(safe-area-inset-bottom,0px) + 150px);max-width:94vw}
.lab-hot-actions.is-touch{bottom:calc(env(safe-area-inset-bottom,0px) + 204px)}
`;
  document.head.appendChild(style);
}

export class LabBuildTool {
  constructor({ labScene, camera, domElement, onPlace, onRemove, onRequestActive, onNotify } = {}) {
    this.lab = labScene;
    this.camera = camera;
    this.dom = domElement;
    this.onPlace = onPlace || (() => {});
    this.onRemove = onRemove || (() => {});
    // 点物品栏要「激活/退出放置模式」：交给 Game 的 _setLabToolActive 统一管（它还管指针锁与移动锁）
    this.onRequestActive = typeof onRequestActive === 'function' ? onRequestActive : null;
    this.onNotify = typeof onNotify === 'function' ? onNotify : (() => {});

    this._coarse = isCoarsePointer();
    this._active = false;
    this._selected = LAB_ITEMS[0] ? LAB_ITEMS[0].name : null;
    this._rotY = 0;               // 度
    this._preview = null;
    this._previewName = null;
    this._previewMat = null;      // 预览专用材质（只此一份，移除预览时只释放它）
    this._ray = new THREE.Raycaster();
    this._ndc = new THREE.Vector2(-2, -2); // 画布外：未移动鼠标前不显示预览
    this._hoverId = null;
    this._bar = null;             // 底部物品栏（常显）
    this._barBtns = new Map();    // name -> button
    this._actions = null;         // 触屏动作按钮行（旋转 / 拆除 / 放置）
    this._barVisible = false;
    this._hintEl = null;
    this._customPalette = null;
    this._pointerSeen = false;    // 是否收到过真实光标坐标（没收到时 update 用屏幕中心）

    this._onMove = this._handleMove.bind(this);
    this._onDown = this._handleDown.bind(this);
    this._onKey = this._handleKey.bind(this);
    this._onLeave = this._handleLeave.bind(this);
    this._onContext = (ev) => { if (this._active) ev.preventDefault(); };
  }

  isActive() { return this._active; }

  /** 放置模式下玩家不能走动（否则一按 W 人就离开放置点）。Game 每帧读这个设 movementLocked。 */
  isBlockingMovement() { return this._active; }

  /** 底部物品栏常显开关：进实验室就打开，离开时由 dispose 清掉。 */
  setHotbarVisible(on) {
    const next = !!on;
    if (this._barVisible === next) return;
    this._barVisible = next;
    if (next) {
      injectCss();
      this._buildBar();
    } else {
      this._destroyBar();
    }
  }

  setActive(on) {
    const next = !!on;
    if (this._active === next) return;
    this._active = next;
    if (next) {
      injectCss();
      if (!this._bar) this._buildBar();
      if (!this._coarse) {
        // 触屏不挂画布鼠标事件：右半屏是 MobileControls 转视角区，且手机没有 hover/右键
        this.dom.addEventListener('pointermove', this._onMove);
        this.dom.addEventListener('mousedown', this._onDown);
        this.dom.addEventListener('contextmenu', this._onContext);
        this.dom.addEventListener('pointerleave', this._onLeave);
      }
      window.addEventListener('keydown', this._onKey);
      this._showHint();
    } else {
      this._removePreview();
      this.dom.removeEventListener('pointermove', this._onMove);
      this.dom.removeEventListener('mousedown', this._onDown);
      this.dom.removeEventListener('contextmenu', this._onContext);
      this.dom.removeEventListener('pointerleave', this._onLeave);
      window.removeEventListener('keydown', this._onKey);
      this._hideHint();
    }
    this._syncBarActive();
  }

  /** 自定义物品栏：[{ name, label, category }]。name 不在 LAB_ITEMS 里的会被忽略并 warn。 */
  setPalette(items) {
    if (!Array.isArray(items)) { this._customPalette = null; return; }
    const valid = [];
    for (const it of items) {
      if (!it || !LAB_ITEMS.some((m) => m.name === it.name)) {
        console.warn('[LabBuildTool] setPalette: 未登记的仪器，已忽略:', it && it.name);
        continue;
      }
      valid.push({ name: it.name, label: it.label || it.name, category: it.category || 'equipment' });
    }
    this._customPalette = valid.length ? valid : null;
    if (this._bar) this._buildBar();
  }

  /** 当前选中的仪器名 */
  getSelected() { return this._selected; }

  /** 当前预览旋转角（度） */
  getRotation() { return this._rotY; }

  // ---------------------------------------------------------------------
  // 底部物品栏（常显，横向滚动）
  // ---------------------------------------------------------------------
  _buildBar() {
    this._destroyBar();
    const bar = document.createElement('div');
    bar.className = 'lab-hotbar' + (this._coarse ? ' is-touch' : '');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '仪器物品栏');

    const items = this._customPalette || LAB_ITEMS;
    // 当前选中项不在清单里时退到第一项，避免「选了不存在的仪器放不出来」
    if (!items.some((i) => i.name === this._selected)) this._selected = items[0] ? items[0].name : null;

    let firstGroup = true;
    for (const [cat, title] of CATS) {
      const list = items.filter((i) => i.category === cat);
      if (!list.length) continue;
      if (!firstGroup) {
        const sep = document.createElement('div');
        sep.className = 'lab-hot-sep';
        bar.appendChild(sep);
      }
      firstGroup = false;
      for (const it of list) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'lab-hot-btn' + (this._active && it.name === this._selected ? ' is-active' : '');
        b.dataset.labItem = it.name;
        b.textContent = it.label;
        b.title = title + ' · ' + it.label;
        b.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          this._onPick(it.name);
        });
        bar.appendChild(b);
        this._barBtns.set(it.name, b);
      }
    }

    // 鼠标滚轮 → 横向滚动物品栏（竖向 delta 映射到 scrollLeft）。不需要滚动时不拦截，避免吞掉页面滚轮。
    bar.addEventListener('wheel', (ev) => {
      const raw = Math.abs(ev.deltaY) >= Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX;
      const max = bar.scrollWidth - bar.clientWidth;
      if (raw === 0 || max <= 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      bar.scrollLeft += raw * (ev.deltaMode === 1 ? 24 : 1);
    }, { passive: false });

    // 点/滚物品栏不往画布与 window 冒泡（否则会顺手放一件 / 触发全局滚轮切换）
    bar.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    bar.addEventListener('mousedown', (ev) => ev.stopPropagation());

    document.body.appendChild(bar);
    this._bar = bar;

    // 触屏动作按钮：旋转 / 拆除 / 放置（手机没有 R、右键与鼠标点击落点）
    if (this._coarse) {
      const acts = document.createElement('div');
      acts.className = 'lab-hot-actions is-touch' + (this._active ? ' is-on' : '');
      const mkAct = (cls, text, fn) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'lab-act-btn' + (cls ? ' ' + cls : '');
        b.textContent = text;
        b.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          fn();
        });
        acts.appendChild(b);
      };
      mkAct('', '旋转', () => this.rotate(true));
      mkAct('is-danger', '拆除', () => this.removeCenter());
      mkAct('is-primary', '放置', () => this.placeCenter());
      acts.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      document.body.appendChild(acts);
      this._actions = acts;
    }
  }

  _destroyBar() {
    if (this._bar) { this._bar.remove(); this._bar = null; }
    if (this._actions) { this._actions.remove(); this._actions = null; }
    this._barBtns.clear();
  }

  _syncBarActive() {
    for (const [name, btn] of this._barBtns) {
      btn.classList.toggle('is-active', this._active && name === this._selected);
    }
    if (this._actions) this._actions.classList.toggle('is-on', this._active);
  }

  /** 点物品栏：选仪器并进入放置模式；点当前已选中的 → 退出放置模式回到准星交互 */
  _onPick(name) {
    if (name === this._selected) {
      if (this._active) this._requestActive(false);
      else this._requestActive(true);
      return;
    }
    this._selected = name;
    this._rotY = 0;
    this._removePreview();
    const btn = this._barBtns.get(name);
    if (btn) this._centerBtn(btn);
    if (!this._active) this._requestActive(true);
    else this._syncBarActive();
  }

  _requestActive(on) {
    if (this.onRequestActive) this.onRequestActive(!!on);
    else this.setActive(!!on);
  }

  /** 把选中项滚到物品栏可见中央（覆盖溢出时才有意义） */
  _centerBtn(btn) {
    const bar = this._bar;
    if (!bar) return;
    if (bar.scrollWidth <= bar.clientWidth) return;
    const max = bar.scrollWidth - bar.clientWidth;
    const left = btn.offsetLeft - (bar.clientWidth - btn.offsetWidth) / 2;
    const target = Math.max(0, Math.min(max, left));
    try { bar.scrollTo({ left: target, behavior: 'smooth' }); }
    catch (e) { bar.scrollLeft = target; }
  }

  _showHint() {
    this._hideHint();
    if (this._coarse) return; // 触屏用动作按钮，不显示按键提示
    const el = document.createElement('div');
    el.className = 'lab-pal-hint';
    el.innerHTML = '<b>左键</b>放置　<b>右键</b>删除　<b>R</b>旋转　<b>再点仪器</b>退出';
    document.body.appendChild(el);
    this._hintEl = el;
  }

  _hideHint() {
    if (this._hintEl) { this._hintEl.remove(); this._hintEl = null; }
  }

  // ---------------------------------------------------------------------
  // 预览
  // ---------------------------------------------------------------------
  _ensurePreview(name) {
    if (this._preview && this._previewName === name) return this._preview;
    this._removePreview();
    if (!name) return null;
    const item = this.lab._instantiate(name);
    // 预览材质：单独一份青色半透明，绝不改 glb 原型的材质（clone 共享材质引用，改了会污染所有已放仪器）
    this._previewMat = new THREE.MeshBasicMaterial({
      color: PREVIEW_COLOR, transparent: true, opacity: PREVIEW_OPACITY, depthWrite: false,
    });
    item.traverse((o) => {
      if (!o.isMesh) return;
      o.raycast = () => {}; // 预览不参与射线（否则射线永远打中自己，表现为「放不下去」）
      o.material = this._previewMat;
      o.castShadow = false;
      o.receiveShadow = false;
      o.renderOrder = 20;
    });
    // 三级 LOD 全显示会重叠发黑：只留最高精度那一级做预览
    const lods = item.userData.lods;
    if (Array.isArray(lods)) lods.forEach((l, i) => { l.visible = i === 0; });
    item.visible = false;
    item.name = 'lab-preview';
    (this.lab._itemRoot || this.lab.root).add(item);
    this._preview = item;
    this._previewName = name;
    return item;
  }

  _removePreview() {
    if (!this._preview) return;
    (this.lab._itemRoot || this.lab.root || this.lab.scene).remove(this._preview);
    // 注意：只释放预览自己的材质；geometry 与 glb 原型共享，dispose 了全体仪器一起消失
    if (this._previewMat) { this._previewMat.dispose(); this._previewMat = null; }
    this._preview = null;
    this._previewName = null;
  }

  // ---------------------------------------------------------------------
  // 事件（桌面）
  // ---------------------------------------------------------------------
  _handleMove(ev) {
    const r = this.dom.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    this._ndc.x = ((ev.clientX - r.left) / r.width) * 2 - 1;
    this._ndc.y = -((ev.clientY - r.top) / r.height) * 2 + 1;
    this._pointerSeen = true;
  }

  _handleLeave() {
    this._ndc.set(-2, -2);   // 移出画布：让 update 里的射线必然落空
    this._pointerSeen = false;
  }

  _handleKey(ev) {
    if (!this._active) return;
    if (isEditableTarget(ev.target)) return; // 在输入框里打字不要旋转
    if (ev.code === 'KeyR' && !ev.repeat) {
      ev.preventDefault();
      this.rotate(false);
    }
  }

  _handleDown(ev) {
    if (!this._active) return;
    // 指针锁着时 clientX/Y 是死值：先释放指针锁，这次点击只解锁、不放置（避免第一下放错位置）
    if (document.pointerLockElement === this.dom) {
      ev.preventDefault();
      if (document.exitPointerLock) document.exitPointerLock();
      return;
    }
    if (ev.button === 0) {
      ev.preventDefault();
      ev.stopPropagation(); // 不要冒泡到 Game 的全局 mousedown（会顺手触发攻击）
      this.placeCenter(false);
    } else if (ev.button === 2) {
      ev.preventDefault();
      ev.stopPropagation();
      this.removeCenter(false);
    }
  }

  /** 更新射线方向：触屏 / 指针锁着 / 还没动过鼠标 → 屏幕中心准星；否则真实光标 */
  _updateRay() {
    const locked = document.pointerLockElement === this.dom;
    if (this._coarse || locked || !this._pointerSeen) this._ndc.set(0, 0);
    this._ray.setFromCamera(this._ndc, this.camera);
  }

  /** 打到桌面的点（吸附网格后），打不到返回 null */
  _pickSurface() {
    if (!this.lab.root) return null;
    this._updateRay();
    // 只打桌面：用缓存列表，避免射线打到已放好的仪器或每帧遍历整棵树
    const tops = typeof this.lab.getSurfaceMeshes === 'function'
      ? this.lab.getSurfaceMeshes()
      : this._collectSurfacesByName();
    if (!tops.length) return null;
    const hits = this._ray.intersectObjects(tops, false);
    if (!hits.length) return null;
    const p = hits[0].point;
    return {
      x: Math.round(p.x / GRID) * GRID,
      z: Math.round(p.z / GRID) * GRID,
      rawY: p.y,
    };
  }

  _collectSurfacesByName() {
    const tops = [];
    this.lab.root.traverse((o) => { if (o.isMesh && SURFACE_NAMES.has(o.name)) tops.push(o); });
    return tops;
  }

  /** 射线打到的已放仪器（{ item, id }），打不到返回 null */
  _pickPlaced() {
    if (!this.lab.placed.length) return null;
    this._updateRay();
    const objects = this.lab.placed.map((p) => p.object);
    const hits = this._ray.intersectObjects(objects, true);
    if (!hits.length) return null;
    // 从命中的 mesh 往上找，直到找到带 labId 的 item group
    let node = hits[0].object;
    while (node && !(node.userData && node.userData.labId)) node = node.parent;
    if (!node) return null;
    return this.lab.placed.find((p) => p.object === node) || null;
  }

  // ---------------------------------------------------------------------
  // 动作（桌面鼠标与触屏按钮共用）
  // ---------------------------------------------------------------------
  /** 在射线打到的桌面点放一件当前选中仪器。tell=true 时打不到桌面会提示（桌面左键点击场景很常见，不提示） */
  placeCenter(tell = true) {
    if (!this._selected) return;
    const pt = this._pickSurface();
    if (!pt) {
      if (tell) this.onNotify(this._coarse ? '准星对准桌面再点「放置」' : '对准桌面再放置');
      return;
    }
    try {
      const item = this.lab.placeItem(this._selected, pt.x, pt.z, this._rotY);
      if (item) this.onPlace(item);
    } catch (e) {
      console.warn('[LabBuildTool] 放置失败:', this._selected, e && e.message ? e.message : e);
    }
  }

  /** 删除射线打到的仪器。tell=true 时没对准会提示（桌面右键点空处不提示） */
  removeCenter(tell = true) {
    const item = this._pickPlaced();
    if (!item) {
      if (tell) this.onNotify('准星对准要拆的仪器');
      return;
    }
    try {
      if (this.lab.removeItem(item.id)) this.onRemove(item);
    } catch (e) {
      console.warn('[LabBuildTool] 拆除失败:', e && e.message ? e.message : e);
    }
  }

  /** 旋转预览（度）；tell=true 时弹个提示（触屏按按钮给反馈） */
  rotate(tell) {
    this._rotY = (this._rotY + ROT_STEP) % 360; // 度
    if (this._preview) this._preview.rotation.y = this._rotY * Math.PI / 180;
    if (tell) this.onNotify('方向 ' + this._rotY + '°');
  }

  // ---------------------------------------------------------------------
  // 每帧
  // ---------------------------------------------------------------------
  update() {
    if (!this._active || !this.lab.root) return;
    const pt = this._pickSurface();
    if (!pt) {
      if (this._preview) this._preview.visible = false;
      return;
    }
    const pv = this._ensurePreview(this._selected);
    if (!pv) return;
    pv.visible = true;
    pv.position.set(pt.x, this.lab.getTopSurfaceY(pt.x, pt.z), pt.z);
    pv.rotation.y = this._rotY * Math.PI / 180;
  }

  dispose() {
    this.setActive(false);
    this._removePreview();
    this._destroyBar();
    this._hideHint();
    this._customPalette = null;
    this._barVisible = false;
  }
}

export default { LabBuildTool };
