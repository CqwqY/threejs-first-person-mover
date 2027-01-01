// 实验沙盒 · 搭建工具（鼠标悬浮预览 + 左键放置 + 右键删除 + R 旋转）
// ---------------------------------------------------------------------------
// 职责：在实验室桌面上自由摆放仪器。
//
// 交互：
//   鼠标移动 → 射线打桌面 → 半透明预览吸附到 0.05m 网格，y 固定为桌面高度
//   左键     → 放置当前选中的仪器
//   右键     → 删除射线打到的仪器（预置的也可删，删了不会再自动补回）
//   R        → 预览旋转 45 度（rotY 单位是度，与 LabScene.placeItem 一致）
//
// 指针锁定：搭建模式下 Game 不锁定指针（Input.setCanvas 看到 window.__BUILD_TOOL_ACTIVE__
//   会跳过 requestPointerLock），所以这里的 pointermove 拿到的是真实光标坐标。
//   万一进入搭建模式时指针还锁着，update() 会退回「屏幕中心准星」取点，不至于完全失灵。
//
// 静默失效防护：
//   - 预览网格必须 raycast = () => {}，否则射线会打到自己身上，永远「打不到桌面」
//   - 预览体的 geometry / material 与 glb 原型共享，移除预览时**不能** dispose
//   - 搭建模式下玩家移动被锁（isBlockingMovement() 返回 true，Game 据此设 movementLocked）
import * as THREE from 'three';
import { LAB_ITEMS } from './LabScene.js';
import { isEditableTarget } from '../core/Input.js';

const GRID = 0.05;          // 吸附网格（米）
const ROT_STEP = 45;        // R 键旋转步长：度（全项目 rotY 单位是度）
const PREVIEW_COLOR = 0x4fd1c5;
const PREVIEW_OPACITY = 0.45;
const SURFACE_NAMES = new Set(['lab-island-top', 'lab-table-top']);

/** 注入样式（只注入一次） */
let cssInjected = false;
function injectCss() {
  if (cssInjected) return;
  cssInjected = true;
  const style = document.createElement('style');
  style.textContent = `
.lab-palette{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);display:flex;gap:6px;
  padding:8px 10px;background:rgba(26,29,35,.92);border:1px solid #3a4150;border-radius:10px;
  font:13px/1.4 system-ui,sans-serif;color:#e4e6eb;z-index:9000;max-width:94vw;flex-wrap:wrap;
  box-shadow:0 6px 24px rgba(0,0,0,.45)}
.lab-pal-group{display:flex;flex-direction:column;gap:4px;margin-right:8px}
.lab-pal-title{font-size:11px;color:#9aa0ab;letter-spacing:.5px}
.lab-pal-items{display:flex;gap:4px;flex-wrap:wrap}
.lab-pal-btn{padding:4px 8px;background:#2b303b;border:1px solid #3a4150;border-radius:6px;
  color:#c8ccd4;cursor:pointer;font-size:12px;white-space:nowrap}
.lab-pal-btn:hover{background:#343b48;border-color:#5a6478}
.lab-pal-btn.is-active{background:#1f6f66;border-color:#4fd1c5;color:#fff}
.lab-pal-hint{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);
  font:12px/1.5 system-ui,sans-serif;color:#9aa0ab;background:rgba(26,29,35,.8);
  padding:4px 10px;border-radius:6px;z-index:9000;pointer-events:none}
.lab-pal-hint b{color:#c8ccd4;font-weight:600}
`;
  document.head.appendChild(style);
}

export class LabBuildTool {
  constructor({ labScene, camera, domElement, onPlace, onRemove } = {}) {
    this.lab = labScene;
    this.camera = camera;
    this.dom = domElement;
    this.onPlace = onPlace || (() => {});
    this.onRemove = onRemove || (() => {});

    this._active = false;
    this._selected = LAB_ITEMS[0] ? LAB_ITEMS[0].name : null;
    this._rotY = 0;               // 度
    this._preview = null;
    this._previewName = null;
    this._previewMat = null;      // 预览专用材质（只此一份，移除预览时只释放它）
    this._ray = new THREE.Raycaster();
    this._ndc = new THREE.Vector2(-2, -2); // 画布外：未移动鼠标前不显示预览
    this._mouseX = 0;
    this._mouseY = 0;
    this._hoverId = null;
    this._paletteEl = null;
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

  /** 搭建模式下玩家不能走动（否则一按 W 人就离开放置点）。Game 每帧读这个设 movementLocked。 */
  isBlockingMovement() { return this._active; }

  setActive(on) {
    if (this._active === !!on) return;
    this._active = !!on;
    if (this._active) {
      injectCss();
      this._buildPalette();
      this.dom.addEventListener('pointermove', this._onMove);
      this.dom.addEventListener('mousedown', this._onDown);
      this.dom.addEventListener('contextmenu', this._onContext);
      window.addEventListener('keydown', this._onKey);
      this.dom.addEventListener('pointerleave', this._onLeave);
      this._showHint();
    } else {
      this._removePreview();
      this._destroyPalette();
      this.dom.removeEventListener('pointermove', this._onMove);
      this.dom.removeEventListener('mousedown', this._onDown);
      this.dom.removeEventListener('contextmenu', this._onContext);
      window.removeEventListener('keydown', this._onKey);
      this.dom.removeEventListener('pointerleave', this._onLeave);
      this._hideHint();
    }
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
    if (this._active) this._buildPalette();
  }

  /** 当前选中的仪器名 */
  getSelected() { return this._selected; }

  /** 当前预览旋转角（度） */
  getRotation() { return this._rotY; }

  // ---------------------------------------------------------------------
  // 物品栏
  // ---------------------------------------------------------------------
  _buildPalette() {
    this._destroyPalette();
    const el = document.createElement('div');
    el.className = 'lab-palette';
    el.addEventListener('pointerdown', (ev) => ev.stopPropagation()); // 点工具栏不要传给画布（否则会顺手放一件）
    el.addEventListener('mousedown', (ev) => ev.stopPropagation());
    const items = this._customPalette || LAB_ITEMS;
    // 当前选中项不在清单里时退到清单第一项，避免「选中的仪器放不出来」
    if (!items.some((i) => i.name === this._selected)) this._selected = items[0] ? items[0].name : null;
    const groups = { glassware: '玻璃仪器', equipment: '设备器具' };
    for (const [cat, title] of Object.entries(groups)) {
      const list = items.filter((i) => i.category === cat);
      if (!list.length) continue;
      const g = document.createElement('div');
      g.className = 'lab-pal-group';
      const t = document.createElement('div');
      t.className = 'lab-pal-title';
      t.textContent = title;
      g.appendChild(t);
      const row = document.createElement('div');
      row.className = 'lab-pal-items';
      for (const it of list) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'lab-pal-btn' + (it.name === this._selected ? ' is-active' : '');
        b.textContent = it.label;
        b.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this._selected = it.name;
          this._rotY = 0;
          this._removePreview();
          row.querySelectorAll('.lab-pal-btn').forEach((x) => x.classList.remove('is-active'));
          b.classList.add('is-active');
        });
        row.appendChild(b);
      }
      g.appendChild(row);
      el.appendChild(g);
    }
    document.body.appendChild(el);
    this._paletteEl = el;
  }

  _destroyPalette() {
    if (this._paletteEl) { this._paletteEl.remove(); this._paletteEl = null; }
  }

  _showHint() {
    this._hideHint();
    const el = document.createElement('div');
    el.className = 'lab-pal-hint';
    el.innerHTML = '<b>左键</b>放置　<b>右键</b>删除　<b>R</b>旋转　<b>B</b>退出搭建';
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
  // 事件
  // ---------------------------------------------------------------------
  _handleMove(ev) {
    const r = this.dom.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    this._mouseX = ev.clientX;
    this._mouseY = ev.clientY;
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
      this._rotY = (this._rotY + ROT_STEP) % 360; // 度
      if (this._preview) this._preview.rotation.y = this._rotY * Math.PI / 180;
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
      this._placeAtPointer();
    } else if (ev.button === 2) {
      ev.preventDefault();
      ev.stopPropagation();
      this._removeAtPointer();
    }
  }

  /** 更新射线方向：有真实光标就用光标；指针锁着 / 还没动过鼠标就用屏幕中心准星 */
  _updateRay() {
    const locked = document.pointerLockElement === this.dom;
    if (locked || !this._pointerSeen) this._ndc.set(0, 0);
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

  _placeAtPointer() {
    if (!this._selected) return;
    const pt = this._pickSurface();
    if (!pt) return;
    try {
      const item = this.lab.placeItem(this._selected, pt.x, pt.z, this._rotY);
      if (item) this.onPlace(item);
    } catch (e) {
      console.warn('[LabBuildTool] 放置失败:', this._selected, e && e.message ? e.message : e);
    }
  }

  _removeAtPointer() {
    if (!this.lab.placed.length) return;
    this._updateRay();
    const objects = this.lab.placed.map((p) => p.object);
    const hits = this._ray.intersectObjects(objects, true);
    if (!hits.length) return;
    // 从命中的 mesh 往上找，直到找到带 labId 的 item group
    let node = hits[0].object;
    while (node && !(node.userData && node.userData.labId)) node = node.parent;
    if (!node) return;
    const item = this.lab.placed.find((p) => p.object === node);
    if (!item) return;
    if (this.lab.removeItem(item.id)) this.onRemove(item);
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
    this._destroyPalette();
    this._hideHint();
    this._customPalette = null;
  }
}

export default { LabBuildTool };
