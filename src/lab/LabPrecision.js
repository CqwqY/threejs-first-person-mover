// 实验沙盒 · 精细模式（上帝视角：人固定在实验桌范围内，相机在桌区自由平移/环绕/缩放）
// ---------------------------------------------------------------------------
// 玩法：右上「精细模式」或按 Y 进入；玩家身体被固定在桌边，不随 WASD 跑开，
//       相机则取上帝视角在实验桌范围内自由移动，视野与专注模式同样开阔（FOV 62°）。
//       桌面：左键拖动环绕 / 右键或 Shift+左键拖动平移 / 滚轮缩放 / WASD 平移观察点；
//       触屏：单指拖动平移 / 双指捏合缩放 + 双指旋转环绕。
//       准星交互照常复用（射线从覆盖后的相机发出）；Esc / Y / 右上按钮退出。
import * as THREE from 'three';
import { isEditableTarget } from '../core/Input.js';

const FOV = 62;               // 与专注模式同样的大视野，便于看清整张实验桌
const INTRO_SEC = 0.38;
// 观察点允许范围（实验室局部米）：覆盖中央岛台 + 相邻操作桌，不飞出实验桌区域
const TARGET_BOUNDS = { x: 2.15, z: 1.35, yMin: 0.90, yMax: 1.32 };
// 相机允许范围（局部米）：始终在桌面上方，不穿墙、不钻桌板
const CAM_BOUNDS = { x: 2.75, z: 1.85, yMin: 1.06, yMax: 3.15 };
const MIN_DIST = 0.30;
const MAX_DIST = 2.30;

export class LabPrecision {
  constructor({ camera, domElement, labScene, onToast, onEnter, onExit } = {}) {
    this.camera = camera;
    this.dom = domElement;
    this.lab = labScene;
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.onEnter = typeof onEnter === 'function' ? onEnter : null;
    this.onExit = typeof onExit === 'function' ? onExit : null;
    this._active = false;
    this._t = 0;
    this._yaw = 0.35;
    this._pitch = 0.82;         // 默认俯视约 47°
    this._dist = 1.35;          // 局部米
    this._target = new THREE.Vector3(0, 0.98, 0);
    this._fromPos = new THREE.Vector3();
    this._fromQuat = new THREE.Quaternion();
    this._toPos = new THREE.Vector3();
    this._toQuat = new THREE.Quaternion();
    this._m4 = new THREE.Matrix4();
    this._up = new THREE.Vector3(0, 1, 0);
    this._tmp = new THREE.Vector3();
    this._pointers = new Map();
    this._pinchDist = 0;
    this._pinchAngle = 0;
    this._keys = new Set();

    this._onKey = this._handleKey.bind(this);
    this._onDown = this._handleDown.bind(this);
    this._onMove = this._handleMove.bind(this);
    this._onUp = this._handleUp.bind(this);
    this._onWheel = this._handleWheel.bind(this);
    this._onContext = (ev) => { if (this._active) ev.preventDefault(); };
  }

  isActive() { return this._active; }

  enter() {
    if (!this._active && this.lab && this.lab.root) {
      this._active = true;
      this._t = 0;
      this._pointers.clear();
      this._keys.clear();
      this._pinchDist = 0;
      this._target.set(0, 0.98, 0);
      this._yaw = 0.35;
      this._pitch = 0.82;
      this._dist = 1.35;
      this._fromPos.copy(this.camera.position);
      this._fromQuat.copy(this.camera.quaternion);
      this._prevFov = this.camera.fov;
      if (this.camera.fov !== FOV) {
        this.camera.fov = FOV;
        this.camera.updateProjectionMatrix();
      }
      // 触屏上必须显式禁掉画布手势，否则浏览器在第一次 pointermove 后就发 pointercancel，
      // 表现为「精细模式手指划不动」。不依赖宿主页面 CSS（touch-action 不继承）。
      if (this.dom) {
        this._prevTouchAction = this.dom.style.touchAction;
        this.dom.style.touchAction = 'none';
      }
      if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
      window.__LAB_PRECISION_ACTIVE__ = true;
      window.addEventListener('keydown', this._onKey);
      window.addEventListener('keyup', this._onKeyUp = (ev) => this._keys.delete(ev.code));
      window.addEventListener('pointerdown', this._onDown, true);
      window.addEventListener('pointermove', this._onMove, true);
      window.addEventListener('pointerup', this._onUp, true);
      window.addEventListener('pointercancel', this._onUp, true);
      window.addEventListener('wheel', this._onWheel, { passive: false });
      window.addEventListener('contextmenu', this._onContext);
      this._showBar();
      this.onToast('精细模式：视角固定在实验桌范围，拖动平移 / 环绕，滚轮缩放；Y 或 Esc 退出');
      if (this.onEnter) this.onEnter();
    }
    return this._active;
  }

  toggle() {
    if (this._active) { this.exit(); return false; }
    this.enter();
    return true;
  }

  exit(silent) {
    if (!this._active) return;
    this._active = false;
    window.__LAB_PRECISION_ACTIVE__ = false;
    window.removeEventListener('keydown', this._onKey);
    if (this._onKeyUp) window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('pointerdown', this._onDown, true);
    window.removeEventListener('pointermove', this._onMove, true);
    window.removeEventListener('pointerup', this._onUp, true);
    window.removeEventListener('pointercancel', this._onUp, true);
    window.removeEventListener('wheel', this._onWheel);
    window.removeEventListener('contextmenu', this._onContext);
    if (this.dom && typeof this._prevTouchAction === 'string') this.dom.style.touchAction = this._prevTouchAction;
    this._prevTouchAction = null;
    this._hideBar();
    this._pointers.clear();
    this._keys.clear();
    if (this.camera && typeof this._prevFov === 'number' && this.camera.fov !== this._prevFov) {
      this.camera.fov = this._prevFov;
      this.camera.updateProjectionMatrix();
    }
    this._prevFov = null;
    if (!silent) this.onToast('已退出精细模式');
    if (this.onExit) this.onExit();
  }

  _handleKey(ev) {
    if (!this._active) return;
    if (isEditableTarget(ev.target)) return;
    if (ev.code === 'Escape') {
      ev.preventDefault();
      this.exit();
    } else if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight'].includes(ev.code)) {
      // WASD / 方向键改为平移观察点，不再驱动玩家身体
      this._keys.add(ev.code);
      ev.preventDefault();
    }
  }

  _handleDown(ev) {
    if (!this._active) return;
    if (ev.target !== this.dom) return;
    ev.preventDefault();
    // 不 stopPropagation：保留画布上 UI 的 click 交互（触屏取/放/倾倒）
    try { if (this.dom.setPointerCapture) this.dom.setPointerCapture(ev.pointerId); } catch (e) { /* 捕获失败仍可走 window 监听 */ }
    this._pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY, button: ev.button, shift: !!ev.shiftKey });
    if (this._pointers.size === 2) {
      const pts = Array.from(this._pointers.values());
      this._pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      this._pinchAngle = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
    }
  }

  _handleMove(ev) {
    if (!this._active || !this._pointers.has(ev.pointerId)) return;
    const prev = this._pointers.get(ev.pointerId);
    const dx = ev.clientX - prev.x, dy = ev.clientY - prev.y;
    this._pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY, button: prev.button, shift: prev.shift });
    if (this._pointers.size >= 2) {
      const pts = Array.from(this._pointers.values());
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const a = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
      if (this._pinchDist > 0 && d > 0) this._dist = THREE.MathUtils.clamp(this._dist * (this._pinchDist / d), MIN_DIST, MAX_DIST);
      let da = a - this._pinchAngle;
      if (da > Math.PI) da -= Math.PI * 2;
      if (da < -Math.PI) da += Math.PI * 2;
      this._yaw -= da * 0.8;
      this._pinchDist = d;
      this._pinchAngle = a;
      return;
    }
    const pan = prev.button === 2 || prev.shift || this._coarse();
    if (pan) this._pan(dx, dy);
    else {
      this._yaw -= dx * 0.0065;
      this._pitch = THREE.MathUtils.clamp(this._pitch + dy * 0.005, 0.12, 1.42);
    }
  }

  _handleUp(ev) {
    if (!this._active) return;
    this._pointers.delete(ev.pointerId);
    try { if (this.dom && this.dom.releasePointerCapture) this.dom.releasePointerCapture(ev.pointerId); } catch (e) { /* 已释放 */ }
    if (this._pointers.size < 2) { this._pinchDist = 0; this._pinchAngle = 0; }
  }

  _handleWheel(ev) {
    if (!this._active) return;
    ev.preventDefault();
    const k = Math.exp((ev.deltaY > 0 ? 1 : -1) * Math.min(1, Math.abs(ev.deltaY) / 120) * 0.12);
    this._dist = THREE.MathUtils.clamp(this._dist * k, MIN_DIST, MAX_DIST);
  }

  _coarse() {
    return typeof window !== 'undefined' && !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  }

  /** 沿屏幕平面平移观察点（局部米） */
  _pan(dx, dy) {
    const s = this._dist * (this._coarse() ? 0.005 : 0.0032);
    const sy = Math.sin(this._yaw), cy = Math.cos(this._yaw);
    // 屏幕右方向 = (cy, 0, -sy)；屏幕上方向投影到桌面 = (-sy, 0, -cy)
    this._target.x += (-dx * cy - dy * sy) * s;
    this._target.z += (dx * sy - dy * cy) * s;
    this._clampTarget();
  }

  _clampTarget() {
    this._target.x = THREE.MathUtils.clamp(this._target.x, -TARGET_BOUNDS.x, TARGET_BOUNDS.x);
    this._target.z = THREE.MathUtils.clamp(this._target.z, -TARGET_BOUNDS.z, TARGET_BOUNDS.z);
    this._target.y = THREE.MathUtils.clamp(this._target.y, TARGET_BOUNDS.yMin, TARGET_BOUNDS.yMax);
  }

  _computeTarget() {
    const S = this.lab ? (this.lab.scale || 1) : 1;
    this._clampTarget();
    const dist = this._dist;
    const cp = Math.cos(this._pitch), sp = Math.sin(this._pitch);
    const sy = Math.sin(this._yaw), cy = Math.cos(this._yaw);
    const lx = THREE.MathUtils.clamp(this._target.x + sy * cp * dist, -CAM_BOUNDS.x, CAM_BOUNDS.x);
    const lz = THREE.MathUtils.clamp(this._target.z + cy * cp * dist, -CAM_BOUNDS.z, CAM_BOUNDS.z);
    const ly = THREE.MathUtils.clamp(this._target.y + sp * dist, CAM_BOUNDS.yMin, CAM_BOUNDS.yMax);
    this._toPos.set(lx * S, ly * S, lz * S);
    this._tmp.set(this._target.x * S, this._target.y * S, this._target.z * S);
    this._m4.lookAt(this._toPos, this._tmp, this._up);
    this._toQuat.setFromRotationMatrix(this._m4);
  }

  /** 每帧在 LocalPlayer.update 之后调用：覆盖相机 */
  update(dt) {
    if (!this._active || !this.lab || !this.lab.root) return;
    // WASD 平移观察点（相对相机朝向）
    const k = this._keys;
    if (k.size) {
      const v = dt * 1.05;
      const sy = Math.sin(this._yaw), cy = Math.cos(this._yaw);
      const f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
      const r = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
      if (f || r) {
        this._target.x += (-sy * f + cy * r) * v;
        this._target.z += (-cy * f - sy * r) * v;
        this._clampTarget();
      }
    }
    this._t += dt;
    this._computeTarget();
    const u = Math.min(1, this._t / INTRO_SEC);
    const e = u * u * (3 - 2 * u);
    if (u < 1) {
      this.camera.position.lerpVectors(this._fromPos, this._toPos, e);
      this.camera.quaternion.copy(this._fromQuat).slerp(this._toQuat, e);
    } else {
      this.camera.position.copy(this._toPos);
      this.camera.quaternion.copy(this._toQuat);
    }
  }

  _showBar() {
    this._hideBar();
    const bar = document.createElement('div');
    bar.className = 'lab-focus-bar lab-precision-bar';
    const name = document.createElement('span');
    name.className = 'lab-focus-name';
    name.textContent = '精细模式 · 上帝视角';
    const tip = document.createElement('span');
    tip.className = 'lab-focus-tip';
    tip.textContent = this._coarse() ? '单指平移 · 双指缩放/旋转' : '拖动环绕 · 右键平移 · 滚轮缩放 · WASD 移动';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lab-focus-exit';
    btn.textContent = this._coarse() ? '退出' : '退出 (Y)';
    btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    btn.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); this.exit(); });
    bar.append(name, tip, btn);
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

export default { LabPrecision };
