// 实验沙盒 · 专注视角（把相机移到某一台仪器近旁，可拖动环绕 / 滚轮缩放）
// ---------------------------------------------------------------------------
// 玩法：准星对准仪器按 T（触屏点提示条「专注」/ 建造模式「专注」按钮）→ 相机平滑飞近仪器，
//       按住拖动可环绕观察，滚轮 / 双指捏合缩放；Esc / T / 点「退出专注」→ 回到第一人称。
// 实现：每帧由 Game 在 LocalPlayer.update 之后调用 update(dt) 覆盖相机位置与朝向。
//       拖动 / 缩放只改轨道参数（yaw / pitch / zoom），相机位置围绕仪器包围盒中心实时重算。
//       进入时释放指针锁并置 window.__LAB_FOCUS_ACTIVE__，避免点击画布重新锁指针 / 误触操作。
import * as THREE from 'three';
import { isEditableTarget } from '../core/Input.js';
import { LAB_ITEMS } from './LabScene.js';

const LABELS = new Map(LAB_ITEMS.map((i) => [i.name, i.label]));
const DEG = Math.PI / 180;
const INTRO_SEC = 0.45;       // 飞近动画时长（秒）
const MIN_ZOOM = 0.55;
const MAX_ZOOM = 2.2;

export class LabFocus {
  constructor({ camera, domElement, labScene, onToast, onEnter, onExit, onUse, onInspect, onUseLabel } = {}) {
    this.camera = camera;
    this.dom = domElement;
    this.lab = labScene;
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.onEnter = typeof onEnter === 'function' ? onEnter : null;
    this.onExit = typeof onExit === 'function' ? onExit : null;
    // 专注视角下照样要能操作当前仪器（打开实验面板 / 往容器倒试剂）
    this.onUse = typeof onUse === 'function' ? onUse : null;
    this.onInspect = typeof onInspect === 'function' ? onInspect : null;
    this.onUseLabel = typeof onUseLabel === 'function' ? onUseLabel : null;
    this._active = false;
    this._item = null;
    this._center = new THREE.Vector3();
    this._radius = 0.1;
    this._yaw = 0;
    this._pitch = 0.32;
    this._zoom = 1;
    this._baseDist = 0.5;
    this._t = 0;
    this._fromPos = new THREE.Vector3();
    this._fromQuat = new THREE.Quaternion();
    this._toPos = new THREE.Vector3();
    this._toQuat = new THREE.Quaternion();
    this._pointers = new Map();
    this._pinchDist = 0;
    this._bar = null;
    this._coarse = typeof window !== 'undefined' && !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    this._m4 = new THREE.Matrix4();
    this._up = new THREE.Vector3(0, 1, 0);
    this._tmp = new THREE.Vector3();

    this._onKey = this._handleKey.bind(this);
    this._onDown = this._handleDown.bind(this);
    this._onMove = this._handleMove.bind(this);
    this._onUp = this._handleUp.bind(this);
    this._onWheel = this._handleWheel.bind(this);
  }

  isActive() { return this._active; }
  getItem() { return this._item; }

  /** 开始专注观察某件仪器 */
  focus(item) {
    if (!item || !item.object || !this.lab || !this.lab.root) return false;
    const box = this.lab.itemBounds ? this.lab.itemBounds(item) : null;
    if (!box || box.isEmpty()) return false;
    // itemBounds 返回实验室局部坐标，相机在玩家世界坐标 → 按实验室倍率换算
    const S = this.lab.scale || 1;
    box.getCenter(this._center).multiplyScalar(S);
    const size = box.getSize(new THREE.Vector3()).multiplyScalar(S);
    const radius = Math.max(0.05, size.length() * 0.5);
    this._radius = radius;
    // 初始方位：从当前相机看向仪器的方向（保持玩家原本的视角方位，转身不突兀）
    const cp = this.camera.position;
    let dx = cp.x - this._center.x, dz = cp.z - this._center.z;
    if (Math.abs(dx) + Math.abs(dz) < 1e-4) { dx = 0; dz = 1; }
    this._yaw = Math.atan2(dx, dz);
    this._pitch = 0.34;
    this._zoom = 1;
    const fov = (this.camera.fov || 55) * DEG;
    this._baseDist = Math.max(radius * 2.2, radius / Math.max(0.15, Math.sin(fov / 2)) * 1.15);
    this._computeTarget();

    this._item = item;
    this._active = true;
    this._t = 0;
    this._fromPos.copy(this.camera.position);
    this._fromQuat.copy(this.camera.quaternion);
    this._pointers.clear();
    this._pinchDist = 0;

    if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
    window.__LAB_FOCUS_ACTIVE__ = true;
    window.addEventListener('keydown', this._onKey);
    window.addEventListener('pointerdown', this._onDown, true);
    window.addEventListener('pointermove', this._onMove, true);
    window.addEventListener('pointerup', this._onUp, true);
    window.addEventListener('pointercancel', this._onUp, true);
    window.addEventListener('wheel', this._onWheel, { passive: false });
    this._showBar();
    if (this.onEnter) this.onEnter(item);
    return true;
  }

  /** 退出专注：相机控制权还给第一人称（LocalPlayer 下一帧自动写回眼位） */
  exit(silent) {
    if (!this._active) return;
    this._active = false;
    this._item = null;
    window.__LAB_FOCUS_ACTIVE__ = false;
    window.removeEventListener('keydown', this._onKey);
    window.removeEventListener('pointerdown', this._onDown, true);
    window.removeEventListener('pointermove', this._onMove, true);
    window.removeEventListener('pointerup', this._onUp, true);
    window.removeEventListener('pointercancel', this._onUp, true);
    window.removeEventListener('wheel', this._onWheel);
    this._hideBar();
    this._pointers.clear();
    if (this.onExit) this.onExit(); // silent 只表示「非用户主动退出」（移除仪器 / 切图），锁也必须一起释放
  }

  _handleKey(ev) {
    if (!this._active) return;
    if (isEditableTarget(ev.target)) return; // 在输入框里打字不要退出专注 / 触发使用
    if (ev.code === 'Escape' || ev.code === 'KeyT') {
      ev.preventDefault();
      this.exit();
    } else if (ev.code === 'KeyE' && !ev.repeat) {
      ev.preventDefault();
      this.use();
    } else if (ev.code === 'KeyV' && !ev.repeat) {
      ev.preventDefault();
      this.inspect();
    }
  }

  /** 对专注中的仪器执行「使用 / 倾倒」（与准星模式 E 同一条分派） */
  use() {
    if (!this._active || !this._item) return false;
    if (!this.onUse) return false;
    this.onUse(this._item);
    return true;
  }

  /** 专注视角下的「查看」：只读，与「使用 / 倾倒」分开 */
  inspect() {
    if (!this._active || !this._item) return false;
    if (!this.onInspect) return false;
    this.onInspect(this._item);
    return true;
  }

  _handleDown(ev) {
    if (!this._active) return;
    // 只接管画布上的按下：面板 / 按钮 / 动作条自己的点击不参与环绕
    if (ev.target !== this.dom) return;
    ev.preventDefault();
    ev.stopPropagation();
    this._pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this._pointers.size === 2) {
      const pts = Array.from(this._pointers.values());
      this._pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
  }

  _handleMove(ev) {
    if (!this._active || !this._pointers.has(ev.pointerId)) return;
    const prev = this._pointers.get(ev.pointerId);
    const dx = ev.clientX - prev.x, dy = ev.clientY - prev.y;
    this._pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this._pointers.size >= 2) {
      // 双指捏合缩放
      const pts = Array.from(this._pointers.values());
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (this._pinchDist > 0 && d > 0) this._setZoom(this._zoom * (this._pinchDist / d));
      this._pinchDist = d;
      return;
    }
    // 单指 / 鼠标拖动环绕：向右拖 → 视角绕到右侧（yaw 减），向下拖 → 抬高俯视（pitch 增）
    this._yaw -= dx * 0.0065;
    this._pitch = Math.max(-0.2, Math.min(1.32, this._pitch + dy * 0.005));
  }

  _handleUp(ev) {
    if (!this._active) return;
    this._pointers.delete(ev.pointerId);
    if (this._pointers.size < 2) this._pinchDist = 0;
  }

  _handleWheel(ev) {
    if (!this._active) return;
    ev.preventDefault();
    const k = Math.exp((ev.deltaY > 0 ? 1 : -1) * Math.min(1, Math.abs(ev.deltaY) / 120) * 0.12);
    this._setZoom(this._zoom * k);
  }

  _setZoom(z) {
    this._zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
  }

  _computeTarget() {
    const dist = this._baseDist * this._zoom;
    const cp = Math.cos(this._pitch), sp = Math.sin(this._pitch);
    const sy = Math.sin(this._yaw), cy = Math.cos(this._yaw);
    this._toPos.set(
      this._center.x + sy * cp * dist,
      this._center.y + sp * dist,
      this._center.z + cy * cp * dist,
    );
    // 相机不能钻到桌面以下（随实验室倍率一起抬高）
    const minCamY = 0.95 * (this.lab.scale || 1);
    if (this._toPos.y < minCamY) this._toPos.y = minCamY;
    this._tmp.copy(this._toPos);
    this._m4.lookAt(this._tmp, this._center, this._up);
    this._toQuat.setFromRotationMatrix(this._m4);
  }

  /** 每帧（Game 在 LocalPlayer.update 之后调用）：飞近动画 + 覆盖相机 */
  update(dt) {
    if (!this._active) return;
    const item = this._item;
    if (!this.lab || !this.lab.root || !item || !item.object || item.object.parent == null || this.lab.placed.indexOf(item) < 0) {
      this.exit();
      return;
    }
    this._t += dt;
    this._computeTarget();
    const k = Math.min(1, this._t / INTRO_SEC);
    const e = k * k * (3 - 2 * k);
    if (k < 1) {
      this.camera.position.lerpVectors(this._fromPos, this._toPos, e);
      this.camera.quaternion.copy(this._fromQuat).slerp(this._toQuat, e);
    } else {
      this.camera.position.copy(this._toPos);
      this.camera.quaternion.copy(this._toQuat);
    }
  }

  _showBar() {
    this._hideBar();
    const item = this._item;
    const label = item ? (LABELS.get(item.name) || item.name) : '';
    const n = item && Array.isArray(item.contents) ? item.contents.length : 0;
    const bar = document.createElement('div');
    bar.className = 'lab-focus-bar';
    const nameEl = document.createElement('span');
    nameEl.className = 'lab-focus-name';
    nameEl.textContent = '专注视角 · ' + label + (n ? '（内含 ' + n + ' 种药品）' : '');
    const tip = document.createElement('span');
    tip.className = 'lab-focus-tip';
    tip.textContent = this._coarse ? '单指拖动环绕 · 双指缩放' : '拖动环绕 · 滚轮缩放';
    const useLabel = this.onUseLabel ? this.onUseLabel() : '使用';
    const useBtn = document.createElement('button');
    useBtn.type = 'button';
    useBtn.className = 'lab-focus-use';
    useBtn.textContent = this._coarse ? useLabel : useLabel + ' (E)';
    useBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    useBtn.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); this.use(); });
    const inspectBtn = document.createElement('button');
    inspectBtn.type = 'button';
    inspectBtn.className = 'lab-focus-use';
    inspectBtn.textContent = this._coarse ? '查看' : '查看 (V)';
    inspectBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    inspectBtn.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); this.inspect(); });
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lab-focus-exit';
    btn.textContent = this._coarse ? '退出' : '退出 (Esc)';
    btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    btn.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); this.exit(); });
    bar.appendChild(nameEl);
    bar.appendChild(tip);
    if (this.onUse) bar.appendChild(useBtn);
    if (this.onInspect) bar.appendChild(inspectBtn);
    bar.appendChild(btn);
    bar.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    document.body.appendChild(bar);
    this._bar = bar;
  }

  _hideBar() {
    if (this._bar) { this._bar.remove(); this._bar = null; }
  }

  dispose() {
    this.exit(true);
    this.lab = null;
  }
}

export default { LabFocus };
