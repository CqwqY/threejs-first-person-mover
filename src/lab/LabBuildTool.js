// 实验沙盒 · 搭建工具（底部物品栏选仪器 → 智能预览 → 放置 / 移动 / 旋转 / 删除 / 专注）
// ---------------------------------------------------------------------------
// 交互（桌面）：
//   底部物品栏点一件仪器 → 进入放置模式（鼠标自由，不锁指针）；再点同一件 → 退出放置模式
//   鼠标移动 → 射线打桌面 → 智能落点（吸附兼容 host / 夹在桌面内 / 重叠自动让位）→ 青/绿预览，放不下变红
//   左键 → 在落点放置；左键点在已放仪器上 → 拿起移动（再点落点放下）；右键 → 删除（移动中为取消）
//   R → 旋转 45°；T → 专注观察指向的仪器；Esc → 取消移动 / 退出放置模式
//   B 键（Game 转发）→ 退出/进入放置模式
//   物品栏上滚鼠标滚轮 → 横向滚动（竖向 delta 映射到 scrollLeft）
// 交互（触屏，横屏为主）：
//   物品栏底部常驻（窄条、可横滑）；上方一行 5 个紧凑动作按钮：专注 / 旋转 / 移动 / 拆除 / 放置
//   触屏不往画布挂鼠标事件：右半屏是 MobileControls 的转视角触控区，pointer 过不来，射线恒为屏幕中心
//   建造模式不锁玩家移动：双端都可以边走边摆（摇杆 / WASD 照常推着人走）
//
// 静默失效防护：
//   - 预览网格必须 raycast = () => {}，否则射线会打到自己身上，永远「打不到桌面」
//   - 预览体的 geometry 与 glb 原型共享，移除预览时**不能** dispose（只释放预览材质）
//   - 物品栏的 pointerdown / wheel 必须 stopPropagation，否则点仪器会顺手在画布上放一件
import * as THREE from 'three';
import { LAB_ITEMS } from './LabScene.js';
import { isEditableTarget } from '../core/Input.js';
import { isCoarsePointer } from '../util/isCoarse.js';

const ROT_STEP = 45;          // R 键旋转步长：度（全项目 rotY 单位是度）
const PREVIEW_OK = 0x4fd1c5;  // 可放置：青
const PREVIEW_SHIFT = 0x7bd88f; // 自动让位后：绿
const PREVIEW_BAD = 0xe05252; // 放不下：红
const PREVIEW_OPACITY = 0.42;
const SURFACE_NAMES = new Set(['lab-island-top', 'lab-table-top']);
// 底部物品栏一级分类：玻璃仪器 / 设备器具 / 气体器材（胶塞·导气管·气囊·活塞阀·软管）/ 点火用品（火柴盒·火柴）/ 电学元件
const CATS = [
  ['glassware', '玻璃仪器', '玻璃'],
  ['equipment', '设备器具', '设备'],
  ['gas', '气体器材', '气体'],
  ['heat', '点火用品', '点火'],
  ['circuit', '电学元件', '电学'],
];
const LABELS = new Map(LAB_ITEMS.map((i) => [i.name, i.label]));

/** 注入样式（只注入一次）。桌面紧凑底栏；触屏 = 横屏贴底 / 竖屏让开摇杆。 */
let cssInjected = false;
function injectCss() {
  if (cssInjected) return;
  cssInjected = true;
  const style = document.createElement('style');
  style.textContent = `
.lab-hotbar{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 8px);transform:translateX(-50%);
  display:flex;align-items:center;gap:4px;padding:4px 6px;max-width:min(74vw,760px);box-sizing:border-box;
  overflow-x:auto;overflow-y:hidden;white-space:nowrap;
  background:rgba(20,23,29,.88);border:1px solid #343b48;border-radius:9px;
  box-shadow:0 6px 18px rgba(0,0,0,.42);z-index:9000;
  scrollbar-width:thin;scrollbar-color:#4a5364 transparent;
  overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;touch-action:pan-x;
  font:12px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;color:#e4e6eb}
.lab-hotbar::-webkit-scrollbar{height:4px}
.lab-hotbar::-webkit-scrollbar-thumb{background:#4a5364;border-radius:2px}
.lab-hotbar::-webkit-scrollbar-track{background:transparent}
.lab-hot-sep{flex:0 0 auto;width:1px;height:18px;background:#3a4150;margin:0 2px}
.lab-hot-btn{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;
  height:28px;padding:0 8px;background:#262b35;border:1px solid #363d4a;border-radius:6px;
  color:#c8ccd4;cursor:pointer;font:600 11.5px/1 system-ui,-apple-system,"Segoe UI",sans-serif;
  white-space:nowrap;touch-action:pan-x}
.lab-hot-btn:hover{background:#303744;border-color:#566074;color:#eef1f5}
.lab-hot-btn.is-active{background:#1f6f66;border-color:#4fd1c5;color:#fff;box-shadow:0 0 0 1px rgba(79,209,197,.3)}
.lab-hot-cat{flex:0 0 auto;height:28px;padding:0 8px;background:#1b2c2b;border:1px solid #2f6b64;border-radius:6px;
  color:#8fe3d8;cursor:pointer;font:600 11.5px/1 system-ui,-apple-system,"Segoe UI",sans-serif;white-space:nowrap}
.lab-hot-cat.is-active{background:#1f6f66;border-color:#4fd1c5;color:#fff}
.lab-hot-actions{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom,0px) + 44px);
  display:none;gap:6px;z-index:9000}
.lab-hot-actions.is-on{display:flex}
.lab-act-btn{min-width:52px;height:32px;padding:0 10px;border-radius:999px;cursor:pointer;
  font:600 12.5px/1 system-ui,-apple-system,"Segoe UI",sans-serif;white-space:nowrap;
  background:rgba(38,43,53,.94);border:1px solid #545e72;color:#e4e6eb}
.lab-act-btn:active{transform:translateY(1px)}
.lab-act-btn.is-primary{background:#1f6f66;border-color:#4fd1c5;color:#fff}
.lab-act-btn.is-danger{background:#5a2b2b;border-color:#c0392b;color:#ffd9d4}
/* 分类行：桌面端居中贴在物品栏正上方（键鼠点分类切页），触屏走右对齐（见下） */
.lab-hot-cats{position:fixed;left:50%;transform:translateX(-50%);
  bottom:calc(env(safe-area-inset-bottom,0px) + 52px);display:flex;gap:4px;z-index:9000;
  max-width:94vw;box-sizing:border-box}
.lab-hot-cats .lab-hot-cat{flex:0 1 auto;min-width:62px;height:28px;padding:0 10px;font-size:12px;text-align:center}
.lab-pal-hint{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 88px);transform:translateX(-50%);
  font:11.5px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#a6acb8;
  background:rgba(20,23,29,.78);padding:3px 9px;border-radius:6px;z-index:9000;
  pointer-events:none;white-space:nowrap;max-width:94vw;overflow:hidden;text-overflow:ellipsis}
.lab-pal-hint b{color:#e4e6eb;font-weight:600}
.lab-pal-hint .is-bad{color:#ff8b80}
.lab-pal-hint .is-good{color:#8fe3d8}
/* 触屏（横屏）：分类行固定 + 物品行横滑，贴右下；左下留给摇杆，中央留给 3D 视野 */
.lab-hotbar.is-touch{left:auto;right:max(8px,env(safe-area-inset-right,0px));transform:none;
  bottom:calc(env(safe-area-inset-bottom,0px) + 8px);max-width:min(58vw,460px);padding:4px;gap:4px}
.lab-hotbar.is-touch .lab-hot-btn{height:40px;padding:0 13px;font-size:13.5px}
.lab-hot-cats.is-touch{left:auto;right:max(8px,env(safe-area-inset-right,0px));transform:none;
  bottom:calc(env(safe-area-inset-bottom,0px) + 56px);gap:4px;
  width:min(58vw,460px);max-width:none}
.lab-hot-cats.is-touch .lab-hot-cat{flex:1 1 0;min-width:0;height:32px;padding:0 8px;font-size:13px}
.lab-hot-actions.is-touch{left:auto;right:max(8px,env(safe-area-inset-right,0px));transform:none;
  bottom:calc(env(safe-area-inset-bottom,0px) + 96px);gap:6px}
.lab-hot-actions.is-touch .lab-act-btn{min-width:58px;height:38px;padding:0 12px;font-size:13.5px}
.lab-pal-hint.is-touch{left:auto;right:max(8px,env(safe-area-inset-right,0px));transform:none;
  bottom:calc(env(safe-area-inset-bottom,0px) + 142px);max-width:min(58vw,460px);font-size:12.5px}
@media (orientation: portrait) {
  .lab-hotbar.is-touch{right:max(8px,env(safe-area-inset-right,0px));bottom:calc(env(safe-area-inset-bottom,0px) + 126px);max-width:92vw}
  .lab-hot-cats.is-touch{right:max(8px,env(safe-area-inset-right,0px));bottom:calc(env(safe-area-inset-bottom,0px) + 174px);width:calc(92vw - max(8px,env(safe-area-inset-right,0px)))}
  .lab-hot-actions.is-touch{right:max(8px,env(safe-area-inset-right,0px));bottom:calc(env(safe-area-inset-bottom,0px) + 214px)}
  .lab-pal-hint.is-touch{right:max(8px,env(safe-area-inset-right,0px));bottom:calc(env(safe-area-inset-bottom,0px) + 260px)}
}
/* 手机端侧栏展开时视为模态：收起底部物品栏与其附属条，关掉侧栏即恢复，避免窄屏左右互压 */
@media (pointer: coarse) {
  body:has(.lab-panel.is-open) .lab-hotbar.is-touch,
  body:has(.lab-panel.is-open) .lab-hot-cats,
  body:has(.lab-panel.is-open) .lab-hot-actions.is-touch,
  body:has(.lab-panel.is-open) .lab-pal-hint.is-touch { display: none; }
}
`;
  document.head.appendChild(style);
}

export class LabBuildTool {
  constructor({ labScene, camera, domElement, onPlace, onRemove, onGrab, onRequestActive, onNotify, onFocus } = {}) {
    this.lab = labScene;
    this.camera = camera;
    this.dom = domElement;
    this.onPlace = onPlace || (() => {});
    this.onRemove = onRemove || (() => {});
    this.onGrab = typeof onGrab === 'function' ? onGrab : null;
    // 点物品栏要「激活/退出放置模式」：交给 Game 的 _setLabToolActive 统一管（它还管指针锁与移动锁）
    this.onRequestActive = typeof onRequestActive === 'function' ? onRequestActive : null;
    this.onNotify = typeof onNotify === 'function' ? onNotify : (() => {});
    this.onFocus = typeof onFocus === 'function' ? onFocus : null;

    this._coarse = isCoarsePointer();
    this._active = false;
    this._selected = LAB_ITEMS[0] ? LAB_ITEMS[0].name : null;
    this._rotY = 0;               // 度
    this._preview = null;
    this._previewName = null;
    this._previewMat = null;      // 预览专用材质（只此一份，移除预览时只释放它）
    this._ray = new THREE.Raycaster();
    this._ndc = new THREE.Vector2(-2, -2); // 画布外：未移动鼠标前不显示预览
    this._bar = null;             // 底部物品栏（常显）
    this._barBtns = new Map();    // name -> button
    this._catBtns = new Map();    // 触屏分类筛选按钮：cat -> button
    this._catFilter = CATS[0][0]; // 触屏当前分类（减少一屏塞 36 个按钮）
    this._actions = null;         // 触屏动作按钮行（专注 / 旋转 / 移动 / 拆除 / 放置）
    this._barVisible = false;
    this._hintEl = null;
    this._hintHtml = '';
    this._customPalette = null;
    this._pointerSeen = false;    // 是否收到过真实光标坐标（没收到时 update 用屏幕中心）
    this._moving = null;          // 移动已放仪器：{ name, rotY, contents, phenomena, origin:{x,z,rotY} }
    this._resolved = null;        // 最近一次智能落点结果

    this._onMove = this._handleMove.bind(this);
    this._onDown = this._handleDown.bind(this);
    this._onKey = this._handleKey.bind(this);
    this._onLeave = this._handleLeave.bind(this);
    this._onContext = (ev) => { if (this._active) ev.preventDefault(); };
  }

  isActive() { return this._active; }

  /** 建造模式不再锁玩家移动（双端都能边走边摆）。保留方法给旧调用方。 */
  isBlockingMovement() { return false; }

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
    if (!next && this._moving) this.cancelMove(true); // 退出放置模式时把手里移动的仪器放回原位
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
      this._resolved = null;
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
  getSelected() { return this._moving ? this._moving.name : this._selected; }

  /** 当前预览旋转角（度） */
  getRotation() { return this._rotY; }

  /** 是否正拿着已放仪器在移动 */
  isMoving() { return !!this._moving; }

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

    // 分类筛选行（双端都有）：玻璃 / 设备 / 气体 / 加热 / 电学，一次只显示一类，
    // 物品行只摆这一类的按钮；桌面端居中贴在物品栏正上方，触屏端右对齐（拇指可达）。
    {
      const cats = document.createElement('div');
      cats.className = 'lab-hot-cats' + (this._coarse ? ' is-touch' : '');
      cats.setAttribute('role', 'tablist');
      cats.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      for (const [cat, title, short] of CATS) {
        const cb = document.createElement('button');
        cb.type = 'button';
        cb.className = 'lab-hot-cat' + (cat === this._catFilter ? ' is-active' : '');
        cb.textContent = short || title;
        cb.title = title;
        cb.dataset.labCatBtn = cat;
        cb.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          this._catFilter = cat;
          this._applyCatFilter();
          bar.scrollLeft = 0;
        });
        cats.appendChild(cb);
        this._catBtns.set(cat, cb);
      }
      document.body.appendChild(cats);
      this._catBar = cats;
    }

    let firstGroup = true;
    for (const [cat, title] of CATS) {
      const list = items.filter((i) => i.category === cat);
      if (!list.length) continue;
      if (!firstGroup) {
        const sep = document.createElement('div');
        sep.className = 'lab-hot-sep';
        sep.dataset.labCatSep = cat;
        bar.appendChild(sep);
      }
      firstGroup = false;
      for (const it of list) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'lab-hot-btn' + (this._active && it.name === this._selected ? ' is-active' : '');
        b.dataset.labItem = it.name;
        b.dataset.labCat = cat;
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
    this._applyCatFilter();

    // 触屏动作按钮：专注 / 旋转 / 移动 / 拆除 / 放置（手机没有 R、右键与鼠标点击落点）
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
      mkAct('', '专注', () => this.focusCenter());
      mkAct('', '旋转', () => this.rotate(true));
      mkAct('', '移动', () => this.grabCenter());
      mkAct('is-danger', '拆除', () => this.removeCenter());
      mkAct('is-primary', '放置', () => this.placeCenter());
      acts.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      document.body.appendChild(acts);
      this._actions = acts;
    }
  }

  _destroyBar() {
    if (this._bar) { this._bar.remove(); this._bar = null; }
    if (this._catBar) { this._catBar.remove(); this._catBar = null; }
    if (this._actions) { this._actions.remove(); this._actions = null; }
    this._barBtns.clear();
    this._catBtns.clear();
  }

  /** 只显示当前分类的仪器按钮（双端共用：其余隐藏，避免几十个按钮挤成一条；分隔条也按类显示） */
  _applyCatFilter() {
    if (!this._bar) return;
    for (const [cat, btn] of this._catBtns) btn.classList.toggle('is-active', cat === this._catFilter);
    for (const [name, btn] of this._barBtns) {
      btn.style.display = btn.dataset.labCat === this._catFilter ? '' : 'none';
    }
    for (const sep of this._bar.querySelectorAll('[data-lab-cat-sep]')) {
      sep.style.display = sep.dataset.labCatSep === this._catFilter ? '' : 'none';
    }
  }

  _syncBarActive() {
    for (const [name, btn] of this._barBtns) {
      btn.classList.toggle('is-active', this._active && name === (this._moving ? this._moving.name : this._selected));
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
    if (this._moving) this.cancelMove(true); // 换新仪器 = 放弃移动，原仪器回原位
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
    document.body.appendChild(el);
    this._hintEl = el;
    this._hintHtml = '';
    this._setHint(this._hintDefault());
  }

  _hintDefault() {
    if (this._moving) return '<b>移动中</b>：左键放下　<b>右键 / Esc</b> 取消';
    return '<b>左键</b> 放置 / 点已放仪器可移动　<b>右键</b> 删除　<b>R</b> 旋转　<b>T</b> 专注　<b>Esc</b> 退出';
  }

  _setHint(html) {
    if (!this._hintEl) return;
    if (html === this._hintHtml) return;
    this._hintHtml = html;
    this._hintEl.innerHTML = html;
  }

  _hideHint() {
    if (this._hintEl) { this._hintEl.remove(); this._hintEl = null; }
    this._hintHtml = '';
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
      color: PREVIEW_OK, transparent: true, opacity: PREVIEW_OPACITY, depthWrite: false,
    });
    item.traverse((o) => {
      if (o.isSprite) { o.visible = false; return; } // 读数标签（如温度计示数）不在预览里显示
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

  _tintPreview(hex) {
    if (this._previewMat && this._previewMat.color.getHex() !== hex) this._previewMat.color.setHex(hex);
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
    if (window.__LAB_FOCUS_ACTIVE__ || window.__LAB_PRECISION_ACTIVE__) return; // 专注/精细视角中 T / Esc 归相机模块管
    if (isEditableTarget(ev.target)) return; // 在输入框里打字不要旋转
    if (ev.code === 'KeyR' && !ev.repeat) {
      ev.preventDefault();
      this.rotate(false);
    } else if (ev.code === 'KeyT' && !ev.repeat) {
      ev.preventDefault();
      this.focusUnderRay();
    } else if (ev.code === 'Escape' && !ev.repeat) {
      ev.preventDefault();
      if (this._moving) this.cancelMove(true);
      else this._requestActive(false);
    }
  }

  _handleDown(ev) {
    if (!this._active) return;
    if (window.__LAB_FOCUS_ACTIVE__ || window.__LAB_PRECISION_ACTIVE__) return; // 专注/精细视角中的拖动 / 点击归相机模块，不能顺手放东西
    // 指针锁着时 clientX/Y 是死值：先释放指针锁，这次点击只解锁、不放置（避免第一下放错位置）
    if (document.pointerLockElement === this.dom) {
      ev.preventDefault();
      if (document.exitPointerLock) document.exitPointerLock();
      return;
    }
    if (ev.button === 0) {
      ev.preventDefault();
      ev.stopPropagation(); // 不要冒泡到 Game 的全局 mousedown（会顺手触发攻击）
      this._primaryAction(false);
    } else if (ev.button === 2) {
      ev.preventDefault();
      ev.stopPropagation();
      if (this._moving) this.cancelMove(true);
      else this.removeCenter(false);
    }
  }

  /** 左键：移动中 → 放下；点到已放仪器 → 拿起来移动；否则放一件新的 */
  _primaryAction(tell = false) {
    if (this._moving) { this.dropMoving(tell); return; }
    const hit = this._pickPlaced();
    if (hit) { this.grabItem(hit); return; }
    this.placeCenter(tell);
  }

  /** 更新射线方向：触屏 / 指针锁着 / 还没动过鼠标 → 屏幕中心准星；否则真实光标 */
  _updateRay() {
    const locked = document.pointerLockElement === this.dom;
    if (this._coarse || locked || !this._pointerSeen) this._ndc.set(0, 0);
    this._ray.setFromCamera(this._ndc, this.camera);
  }

  /** 打到桌面的点，打不到返回 null */
  _pickSurface() {
    if (!this.lab.root) return null;
    this._updateRay();
    // 只打桌面：用缓存列表，避免射线打到已放好的仪器或每帧遍历整棵树
    const tops = typeof this.lab.getSurfaceMeshes === 'function'
      ? this.lab.getSurfaceMeshes()
      : this._collectSurfacesByName();
    if (!tops.length) return null;
    // 隔开旧位置半径 0.0001 的 instrument 命中：最多 16 个面
    const hits = this._ray.intersectObjects(tops, false);
    if (!hits.length) return null;
    // raycast 命中的是玩家世界坐标，resolvePlacement / placeItem 用的是实验室局部坐标
    const p = hits[0].point;
    const S = this.lab.scale || 1;
    return { x: p.x / S, z: p.z / S, rawY: p.y / S };
  }

  _collectSurfacesByName() {
    const tops = [];
    this.lab.root.traverse((o) => { if (o.isMesh && SURFACE_NAMES.has(o.name)) tops.push(o); });
    return tops;
  }

  /** 射线打到的已放仪器（item），打不到返回 null */
  _pickPlaced() {
    if (!this.lab.placed.length) return null;
    this._updateRay();
    const objects = [];
    for (const p of this.lab.placed) objects.push(p.object);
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
  /** 在智能落点放一件当前选中仪器；tell=true 时打不到桌面会提示 */
  placeCenter(tell = true) {
    if (this._moving) { this.dropMoving(tell); return; }
    if (!this._selected) return;
    const surf = this._pickSurface();
    if (!surf) {
      if (tell) this.onNotify(this._coarse ? '准星对准桌面再点「放置」' : '对准桌面再放置');
      return;
    }
    const res = this.lab.resolvePlacement(this._selected, surf.x, surf.z, this._rotY, {});
    if (!res || !res.valid) {
      if (tell) this.onNotify('放不下：' + ((res && res.reason) || '换个位置'));
      return;
    }
    try {
      const item = this.lab.placeItem(this._selected, res.x, res.z, this._rotY);
      if (!item) return;
      if (item.assembled) this.onNotify('已吸附到：' + this._label(this._hostName(item)));
      else if (res.moved) this.onNotify('已自动让位，放到空位');
      this.onPlace(item);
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

  /** 触屏「移动」/ 通用入口：拿起射线指向的已放仪器进入移动状态 */
  grabCenter(tell = true) {
    const item = this._pickPlaced();
    if (!item) {
      if (tell) this.onNotify(this._coarse ? '准星对准要移动的仪器，再点「移动」' : '指针对准要移动的仪器');
      return;
    }
    this.grabItem(item);
  }

  /** 拿起一件已放仪器（保留药品内容物与现象，放下时还原） */
  grabItem(item) {
    if (!item || !this._active) return;
    if (this._moving) this.cancelMove(true);
    const entry = {
      name: item.name,
      rotY: item.rotY || 0,
      contents: Array.isArray(item.contents) ? item.contents.map((c) => ({ ...c })) : [],
      phenomena: Array.isArray(item.phenomena) ? item.phenomena.slice() : [],
      inverted: !!item.inverted,
      tiltDeg: item.tiltDeg || 0,
      pose: item.pose ? { ...item.pose } : { pitch: item.tiltDeg || 0, yaw: item.rotY || 0 },
      clampPivot: item._clampPivot ? { ...item._clampPivot } : null,
      origin: { x: item.x, z: item.z, rotY: item.rotY || 0 },
    };
    let ok = false;
    try { ok = this.lab.removeItem(item.id); }
    catch (e) { console.warn('[LabBuildTool] 拿起失败:', e && e.message ? e.message : e); }
    if (!ok) return;
    this._moving = entry;
    this._selected = entry.name;
    this._rotY = entry.rotY;
    this._removePreview();
    this._resolved = null;
    if (this.onGrab) this.onGrab(item);
    this._syncBarActive();
    if (!this._coarse) this._setHint(this._hintDefault());
    this.onNotify('移动「' + this._label(entry.name) + '」：' + (this._coarse ? '准星对准新位置点「放置」' : '左键放下，右键 / Esc 取消'));
  }

  /** 放下正在移动的仪器（按智能落点） */
  dropMoving(tell = true) {
    const mv = this._moving;
    if (!mv) return;
    const surf = this._pickSurface();
    if (!surf) { if (tell) this.onNotify('对准桌面再放下'); return; }
    const res = this.lab.resolvePlacement(mv.name, surf.x, surf.z, this._rotY, {});
    if (!res || !res.valid) { if (tell) this.onNotify('放不下：' + ((res && res.reason) || '换个位置')); return; }
    try {
      const item = this.lab.placeItem(mv.name, res.x, res.z, this._rotY);
      if (!item) return;
      if (mv.contents.length) this.lab.restoreContents(item, mv.contents);
      if (mv.phenomena.length) {
        item.phenomena = mv.phenomena.slice();
        if (mv.contents.length) this.lab._syncContents(item); // 恢复沉淀/气体外观
      }
      this._restorePose(item, mv);
      this._moving = null;
      this._syncBarActive();
      if (!this._coarse) this._setHint(this._hintDefault());
      this.onNotify('已放下：' + this._label(mv.name));
      this.onPlace(item);
    } catch (e) {
      console.warn('[LabBuildTool] 移动放下失败:', e && e.message ? e.message : e);
    }
  }

  /** 取消移动：放回原位（保留内容物） */
  cancelMove(tell = true) {
    const mv = this._moving;
    if (!mv) return;
    this._moving = null;
    try {
      const item = this.lab.placeItem(mv.name, mv.origin.x, mv.origin.z, mv.origin.rotY);
      if (item) {
        if (mv.contents.length) this.lab.restoreContents(item, mv.contents);
        if (mv.phenomena.length) {
          item.phenomena = mv.phenomena.slice();
          if (mv.contents.length) this.lab._syncContents(item);
        }
        this._restorePose(item, mv);
      }
    } catch (e) {
      console.warn('[LabBuildTool] 取消移动回位失败:', e && e.message ? e.message : e);
    }
    this._rotY = mv.origin.rotY;
    this._syncBarActive();
    if (!this._coarse) this._setHint(this._hintDefault());
    if (tell) this.onNotify('已取消移动，仪器回到原位');
  }

  /** 恢复完整姿态（pitch / yaw / 夹点），移动仪器时随内容物一起保留，不触发倒置清空 */
  _restorePose(item, mv) {
    if (!item || !this.lab) return;
    const p = mv.pose || { pitch: mv.tiltDeg || 0, yaw: mv.rotY || 0 };
    if (mv.clampPivot) item._clampPivot = { ...mv.clampPivot };
    item.pose = { pitch: mv.inverted && !p.pitch ? 180 : (p.pitch || 0), yaw: p.yaw || 0, roll: Number(p.roll) || 0 };
    if (typeof this.lab._applyPose === 'function') this.lab._applyPose(item, { keepContents: true });
    else if (item.pose.pitch && typeof this.lab.setTilt === 'function') this.lab.setTilt(item, item.pose.pitch);
  }

  /** 旋转预览（度）；tell=true 时弹个提示（触屏按按钮给反馈） */
  rotate(tell) {
    this._rotY = (this._rotY + ROT_STEP) % 360; // 度
    if (this._preview) this._preview.rotation.y = this._rotY * Math.PI / 180;
    if (tell) this.onNotify('方向 ' + this._rotY + '°');
  }

  /** 专注观察射线指向的仪器（桌面 T 键 / 触屏「专注」按钮） */
  focusUnderRay() {
    if (window.__LAB_FOCUS_ACTIVE__ || window.__LAB_PRECISION_ACTIVE__) return;
    const item = this._pickPlaced();
    if (!item) { this.onNotify('对准一件仪器再专注观察'); return; }
    if (!this.onFocus) return;
    if (this._moving) this.cancelMove(false);
    this.onFocus(item);
  }

  focusCenter() { this.focusUnderRay(); }

  _label(name) { return LABELS.get(name) || name; }

  _hostName(item) {
    if (!item || !item.assembled || !this.lab || !Array.isArray(this.lab.placed)) return '';
    const h = this.lab.placed.find((p) => p.id === item.assembled.hostId);
    return h ? h.name : '';
  }

  // ---------------------------------------------------------------------
  // 每帧
  // ---------------------------------------------------------------------
  update() {
    if (!this._active || !this.lab.root) return;
    if (window.__LAB_FOCUS_ACTIVE__ || window.__LAB_PRECISION_ACTIVE__) {
      if (this._preview) this._preview.visible = false;
      return;
    }
    const name = this._moving ? this._moving.name : this._selected;
    const surf = this._pickSurface();
    if (!surf) {
      this._resolved = null;
      if (this._preview) this._preview.visible = false;
      if (!this._coarse) this._setHint(this._hintDefault());
      return;
    }
    const res = this.lab.resolvePlacement(name, surf.x, surf.z, this._rotY, {});
    this._resolved = res;
    if (!res) {
      if (this._preview) this._preview.visible = false;
      return;
    }
    const pv = this._ensurePreview(name);
    if (!pv) return;
    pv.visible = true;
    // 预览与落位姿态一致：导气管将捅进带孔胶塞时先立起来；软管将套住出气端时先把管口对准出气方向
    let pvYaw = this._rotY * Math.PI / 180;
    let pvRoll = 0;
    let px = res.x, py = res.y, pz = res.z;
    if (res.snapped && res.host) {
      if (name === 'delivery_tube' && res.role === 'through_stopper') {
        pvRoll = Math.PI / 2;
      } else if (name === 'rubber_hose' && res.role === 'hose' && typeof this.lab.portsOf === 'function') {
        const out = this.lab.portsOf(res.host).find((p) => p.type === 'tubeOut');
        const d = out && out.dir ? out.dir.clone() : null;
        if (d && Math.abs(d.y) < 0.9) {
          d.y = 0;
          if (d.lengthSq() > 1e-6) {
            d.normalize();
            pvYaw = Math.atan2(-d.z, d.x);
            // 软管预览原点 = 挂点(出气口) − 旋转后的 A 端锚点（模型局部 -0.098, 0.028, 0）
            px = res.x + 0.098 * Math.cos(pvYaw);
            py = res.y - 0.028;
            pz = res.z - 0.098 * Math.sin(pvYaw);
          }
        }
      }
    }
    pv.position.set(px, py, pz);
    pv.rotation.set(0, pvYaw, pvRoll, 'YXZ');
    this._tintPreview(!res.valid ? PREVIEW_BAD : (res.snapped ? PREVIEW_OK : (res.moved ? PREVIEW_SHIFT : PREVIEW_OK)));
    if (!this._coarse) {
      let extra = '';
      if (!res.valid) extra = '　<span class="is-bad">放不下：' + (res.reason || '换个位置') + '</span>';
      else if (res.snapped && res.host) extra = '　<span class="is-good">将吸附到 ' + this._label(res.host.name) + '</span>';
      else if (res.moved) extra = '　<span class="is-good">已自动让位</span>';
      this._setHint(this._hintDefault() + extra);
    }
  }

  dispose() {
    if (this._moving) this.cancelMove(false);
    this.setActive(false);
    this._removePreview();
    this._destroyBar();
    this._hideHint();
    this._customPalette = null;
    this._barVisible = false;
  }
}

export default { LabBuildTool };
