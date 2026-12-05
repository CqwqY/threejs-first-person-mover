// 上楼路径录制器 + 圆形小地图（为 NPC 寻路做准备）。
//
// 自动从模型三角面识别楼梯不可靠（斜面法线混在模型细节里），改为**人工录制**：
//   I 键开始录制 → 玩家实际走一遍上楼 → 再按 I 结束保存。
//   按移动距离采样 3D 轨迹点 (x,y,z)，存 localStorage，地图画绿色路径折线。
//   NPC 以后可直接拿 getPaths() 的路径点做跟随（含高度 y，跨楼层）。
//
// 地图 UI：左侧圆形，玩家恒在圆心；下方显示世界时间（无背景）；
//   点地图切全屏。校卡已移到左下角（见 PlayerHUD.js）。
//
// 静默失效护栏：状态字段构造时给初值；不写空 catch；localStorage 读写都 try/catch 且失败降级到内存。
import * as THREE from 'three';
import { ensureTheme } from '../ui/theme.js';

const MAP_SIZE = 180;           // 圆形地图直径（CSS 像素，小态）
const FULL_SIZE = 560;          // 全屏态直径
const STORE_KEY = 'fpm_nav_paths_v1';
const SAMPLE_DIST = 0.35;       // 采样间距（米）
const SAMPLE_Y = 0.25;          // 或高度变化超过这个值也记点
const MAX_POINTS = 4000;
const VIEW_R = 45;              // 小态视野半径（米）：玩家在圆心，显示周围 45m
const VIEW_R_FULL = 160;        // 全屏态视野半径（米）

export function createMapIndex(scene, opts = {}) {
  ensureTheme();
  const { getPlayer = () => null, getCamera = () => null, onToggle = null } = opts;

  let open = false;             // I 键开关
  let recording = false;        // 是否正在录
  let paths = [];
  let current = null;
  let mapCanvas = null;
  let timeLabel = null;
  let ctx = null;
  let fullscreen = false;
  let timeText = '--:--';

  // ---------- 持久化 ----------
  function loadPaths() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (Array.isArray(d)) paths = d.filter((p) => p && Array.isArray(p.points));
    } catch (e) {
      console.warn('[MapIndex] 读取路径失败，使用空列表:', e);
      paths = [];
    }
  }
  function savePaths() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(paths));
    } catch (e) {
      console.warn('[MapIndex] 保存路径失败（仅留在内存）:', e);
    }
  }
  loadPaths();

  // ---------- UI ----------
  function applySize() {
    const S = fullscreen ? FULL_SIZE : MAP_SIZE;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    mapCanvas.width = S * dpr;
    mapCanvas.height = S * dpr;
    mapCanvas.style.width = S + 'px';
    mapCanvas.style.height = S + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    timeLabel.style.width = S + 'px';
  }

  function ensureCanvas() {
    if (mapCanvas) return;
    mapCanvas = document.createElement('canvas');
    mapCanvas.style.cssText =
      'position:fixed;top:calc(env(safe-area-inset-top,0px) + 14px);left:calc(env(safe-area-inset-left,0px) + 12px);' +
      'z-index:10500;border-radius:50%;box-shadow:0 4px 24px rgba(0,0,0,.45);' +
      'cursor:pointer;user-select:none;background:rgba(12,18,28,.82);';
    document.body.appendChild(mapCanvas);
    // 时间：地图下方、无背景填充
    timeLabel = document.createElement('div');
    timeLabel.style.cssText =
      'position:fixed;top:calc(env(safe-area-inset-top,0px) + 14px + ' + MAP_SIZE + 'px + 4px);' +
      'left:calc(env(safe-area-inset-left,0px) + 12px);z-index:10500;' +
      'text-align:center;color:#fff;font:600 15px/1.2 var(--kui-font,system-ui);' +
      'text-shadow:0 1px 3px rgba(0,0,0,.9);pointer-events:none;background:transparent;';
    timeLabel.textContent = timeText;
    document.body.appendChild(timeLabel);
    ctx = mapCanvas.getContext('2d');
    applySize();
    mapCanvas.addEventListener('click', (e) => {
      e.stopPropagation();
      fullscreen = !fullscreen;
      applySize();
      timeLabel.style.top = fullscreen
        ? 'calc(env(safe-area-inset-top,0px) + 14px + ' + FULL_SIZE + 'px + 4px)'
        : 'calc(env(safe-area-inset-top,0px) + 14px + ' + MAP_SIZE + 'px + 4px)';
      draw();
    });
  }

  // 玩家恒在圆心：以玩家为原点，VIEW_R 映射到半径
  function pxOf(x, px, S, R) { return S / 2 + ((x - px) / R) * (S / 2); }
  function pyOf(z, pz, S, R) { return S / 2 + ((z - pz) / R) * (S / 2); }

  // ---------- 采样 ----------
  function samplePlayer() {
    if (!recording || !current) return;
    const p = getPlayer();
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return;
    const last = current[current.length - 1];
    if (last) {
      const d = Math.hypot(p.x - last.x, p.z - last.z);
      const dy = Math.abs(p.y - last.y);
      if (d < SAMPLE_DIST && dy < SAMPLE_Y) return;
    }
    if (current.length >= MAX_POINTS) {
      if (onToggle) onToggle({ type: 'full' });
      stopRecording();
      return;
    }
    current.push({ x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) });
  }

  // ---------- 绘制 ----------
  function draw() {
    if (!ctx) return;
    const S = fullscreen ? FULL_SIZE : MAP_SIZE;
    const R = fullscreen ? VIEW_R_FULL : VIEW_R;
    const p = getPlayer();
    const px = p && Number.isFinite(p.x) ? p.x : 0;
    const pz = p && Number.isFinite(p.z) ? p.z : 0;

    ctx.clearRect(0, 0, S, S);
    // 圆形裁剪：所有绘制限制在圆内
    ctx.save();
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S / 2 - 1, 0, Math.PI * 2);
    ctx.clip();

    ctx.fillStyle = 'rgba(16,26,40,.94)';
    ctx.fillRect(0, 0, S, S);
    // 网格（相对玩家）
    ctx.strokeStyle = 'rgba(255,255,255,.10)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) {
      const q = (i / 6) * S;
      ctx.beginPath(); ctx.moveTo(q, 0); ctx.lineTo(q, S); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, q); ctx.lineTo(S, q); ctx.stroke();
    }

    // 已保存路径：绿色折线
    for (const path of paths) {
      const pts = path.points;
      if (!pts || !pts.length) continue;
      ctx.strokeStyle = recording ? 'rgba(92,230,138,.5)' : '#5ce68a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pxOf(pts[0].x, px, S, R), pyOf(pts[0].z, pz, S, R));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pxOf(pts[i].x, px, S, R), pyOf(pts[i].z, pz, S, R));
      ctx.stroke();
      const a = pts[0], b = pts[pts.length - 1];
      ctx.fillStyle = '#7ee6a8';
      ctx.beginPath(); ctx.arc(pxOf(a.x, px, S, R), pyOf(a.z, pz, S, R), 3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ff7a7a';
      ctx.beginPath(); ctx.arc(pxOf(b.x, px, S, R), pyOf(b.z, pz, S, R), 3, 0, Math.PI * 2); ctx.fill();
    }

    // 正在录：黄色虚线
    if (recording && current && current.length > 1) {
      ctx.strokeStyle = '#ffe066';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(pxOf(current[0].x, px, S, R), pyOf(current[0].z, pz, S, R));
      for (let i = 1; i < current.length; i++) ctx.lineTo(pxOf(current[i].x, px, S, R), pyOf(current[i].z, pz, S, R));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 玩家箭头：恒在圆心 S/2,S/2
    let yaw = 0;
    const cam = getCamera();
    if (cam) {
      const dir = cam.getWorldDirection(new THREE.Vector3());
      yaw = Math.atan2(dir.x, dir.z);
    }
    ctx.save();
    ctx.translate(S / 2, S / 2);
    ctx.rotate(-yaw);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(5, 5); ctx.lineTo(-5, 5); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();

    ctx.restore(); // 结束圆形裁剪
    // 圆环描边
    ctx.strokeStyle = 'rgba(255,255,255,.55)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(S / 2, S / 2, S / 2 - 1, 0, Math.PI * 2); ctx.stroke();

    // 录制状态角标（圆内底部）
    if (recording) {
      ctx.fillStyle = '#ffe066';
      ctx.font = '12px system-ui,"Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('录制中 ' + current.length + ' 点', S / 2, S - 14);
      ctx.textAlign = 'start';
    }
  }

  // ---------- 录制控制 ----------
  function startRecording() {
    current = [];
    recording = true;
    const p = getPlayer();
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) {
      current.push({ x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) });
    }
    if (onToggle) onToggle({ type: 'start' });
  }

  function stopRecording() {
    recording = false;
    const pts = current || [];
    current = null;
    if (pts.length < 2) {
      if (onToggle) onToggle({ type: 'empty' });
      draw();
      return;
    }
    const y0 = pts[0].y, y1 = pts[pts.length - 1].y;
    paths.push({
      id: 'p' + Date.now(),
      name: '上楼路径 ' + (paths.length + 1),
      points: pts,
      yFrom: y0, yTo: y1,
      createdAt: Date.now(),
    });
    savePaths();
    if (onToggle) onToggle({ type: 'saved', count: paths.length, points: pts.length, rise: +(y1 - y0).toFixed(1) });
    draw();
  }

  // ---------- 对外接口 ----------
  // I 键只控制录制开关，不影响地图常显（地图从游戏启动就一直在）
  function toggle() {
    ensureCanvas();
    if (!open) show();          // 保险：万一还没显示，先显示
    if (recording) {
      stopRecording();
      return;
    }
    startRecording();
    draw();
  }

  function update() {
    if (!open) return;
    samplePlayer();
    draw();
  }

  function setTime(text) {
    timeText = String(text || '--:--');
    if (timeLabel && timeLabel.textContent !== timeText) timeLabel.textContent = timeText;
  }

  function getPaths() { return paths.map((p) => ({ ...p, points: p.points.map((q) => ({ ...q })) })); }
  function clearPaths() { paths = []; current = null; recording = false; savePaths(); if (onToggle) onToggle({ type: 'cleared' }); }
  function isOpen() { return open; }
  function isRecording() { return recording; }
  function show() { // 地图常显（不录制），供游戏启动时显示
    ensureCanvas();
    open = true;
    mapCanvas.style.display = 'block';
    timeLabel.style.display = 'block';
    draw();
  }
  function clear() { open = false; recording = false; current = null; if (mapCanvas) { mapCanvas.style.display = 'none'; } if (timeLabel) timeLabel.style.display = 'none'; }

  return { toggle, update, setTime, getPaths, clearPaths, isOpen, isRecording, show, clear, STORE_KEY };
}
