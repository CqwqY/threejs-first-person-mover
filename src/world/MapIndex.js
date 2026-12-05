// 上楼路径录制器 + 俯视地图（为 NPC 寻路做准备）。
//
// 自动从模型三角面识别楼梯不可靠（斜面法线混在模型细节里），改为**人工录制**：
//   I 键开始录制 → 玩家实际走一遍上楼 → 再按 I 结束保存。
//   按移动距离采样 3D 轨迹点 (x,y,z)，存 localStorage，地图画绿色路径折线。
//   NPC 以后可直接拿 getPaths() 的路径点做跟随（含高度 y，跨楼层）。
//
// 静默失效护栏：状态字段构造时给初值；不写空 catch；localStorage 读写都 try/catch 且失败降级到内存。
import * as THREE from 'three';
import { ensureTheme } from '../ui/theme.js';

const CANVAS_SIZE = 320;
const STORE_KEY = 'fpm_nav_paths_v1';
const SAMPLE_DIST = 0.35;       // 采样间距（米）：走够这么远才记一个点
const SAMPLE_Y = 0.25;          // 或高度变化超过这个值也记点（原地上下楼也能录）
const MAX_POINTS = 4000;        // 单条路径点数上限，防 localStorage 撑爆

export function createMapIndex(scene, opts = {}) {
  ensureTheme();
  const { getPlayer = () => null, getCamera = () => null, onToggle = null } = opts;

  let open = false;             // I 键开关：false=关；true=录制中/地图开
  let recording = false;        // 是否正在录
  let paths = [];               // [{ id, name, points:[{x,y,z}], createdAt }] 已保存
  let current = null;           // 正在录的路径 [{x,y,z}]
  let mapCanvas = null;
  let ctx = null;
  let bounds = { minX: -30, maxX: 30, minZ: -30, maxZ: 30 };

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
  function ensureCanvas() {
    if (mapCanvas) return;
    mapCanvas = document.createElement('canvas');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    mapCanvas.width = CANVAS_SIZE * dpr;
    mapCanvas.height = CANVAS_SIZE * dpr;
    mapCanvas.style.cssText =
      'position:fixed;top:calc(env(safe-area-inset-top,0px) + 12px);right:12px;' +
      'width:' + CANVAS_SIZE + 'px;height:' + CANVAS_SIZE + 'px;z-index:10500;' +
      'display:none;border-radius:12px;box-shadow:0 4px 24px rgba(0,0,0,.5);' +
      'pointer-events:none;user-select:none;background:rgba(12,18,28,.86);';
    document.body.appendChild(mapCanvas);
    ctx = mapCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function recomputeBounds() {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const all = current ? paths.concat([{ points: current }]) : paths;
    for (const p of all) {
      for (const pt of p.points) {
        if (!Number.isFinite(pt.x + pt.z)) continue;
        minX = Math.min(minX, pt.x); maxX = Math.max(maxX, pt.x);
        minZ = Math.min(minZ, pt.z); maxZ = Math.max(maxZ, pt.z);
      }
    }
    if (!Number.isFinite(minX)) { bounds = { minX: -30, maxX: 30, minZ: -30, maxZ: 30 }; return; }
    // 留边 + 保证最小跨度，避免除零
    const pad = 3;
    bounds = {
      minX: minX - pad, maxX: Math.max(maxX + pad, minX + pad + 10),
      minZ: minZ - pad, maxZ: Math.max(maxZ + pad, minZ + pad + 10),
    };
  }

  function wx2px(x) { return ((x - bounds.minX) / Math.max(0.001, bounds.maxX - bounds.minX)) * CANVAS_SIZE; }
  function wz2py(z) { return ((z - bounds.minZ) / Math.max(0.001, bounds.maxZ - bounds.minZ)) * CANVAS_SIZE; }

  // ---------- 采样 ----------
  function samplePlayer() {
    if (!recording || !current) return;
    const p = getPlayer();
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return;
    const last = current[current.length - 1];
    if (last) {
      const d = Math.hypot(p.x - last.x, p.z - last.z);
      const dy = Math.abs(p.y - last.y);
      if (d < SAMPLE_DIST && dy < SAMPLE_Y) return; // 没走够，不记
    }
    if (current.length >= MAX_POINTS) {
      if (onToggle) onToggle({ type: 'full' });
      stopRecording(); // 到上限自动停，避免撑爆存储
      return;
    }
    current.push({ x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) });
  }

  // ---------- 绘制 ----------
  function draw() {
    if (!ctx) return;
    const S = CANVAS_SIZE;
    recomputeBounds();
    ctx.clearRect(0, 0, S, S);
    ctx.fillStyle = 'rgba(14,22,34,.92)';
    ctx.fillRect(0, 0, S, S);

    // 网格
    ctx.strokeStyle = 'rgba(255,255,255,.10)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) {
      const q = (i / 6) * S;
      ctx.beginPath(); ctx.moveTo(q, 0); ctx.lineTo(q, S); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, q); ctx.lineTo(S, q); ctx.stroke();
    }

    // 已保存路径：绿色折线（含起点/终点标记）
    for (const path of paths) {
      const pts = path.points;
      if (!pts || !pts.length) continue;
      ctx.strokeStyle = recording ? 'rgba(92,230,138,.55)' : '#5ce68a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(wx2px(pts[0].x), wz2py(pts[0].z));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(wx2px(pts[i].x), wz2py(pts[i].z));
      ctx.stroke();
      // 起点绿点 / 终点红点（上楼方向 起→终）
      const a = pts[0], b = pts[pts.length - 1];
      ctx.fillStyle = '#7ee6a8';
      ctx.beginPath(); ctx.arc(wx2px(a.x), wz2py(a.z), 3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ff7a7a';
      ctx.beginPath(); ctx.arc(wx2px(b.x), wz2py(b.z), 3, 0, Math.PI * 2); ctx.fill();
    }

    // 正在录的路径：高亮黄绿虚线
    if (recording && current && current.length > 1) {
      ctx.strokeStyle = '#ffe066';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(wx2px(current[0].x), wz2py(current[0].z));
      for (let i = 1; i < current.length; i++) ctx.lineTo(wx2px(current[i].x), wz2py(current[i].z));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 玩家箭头
    const p = getPlayer();
    if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
      const px = wx2px(p.x), py = wz2py(p.z);
      let yaw = 0;
      const cam = getCamera();
      if (cam) {
        const dir = cam.getWorldDirection(new THREE.Vector3());
        yaw = Math.atan2(dir.x, dir.z);
      }
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(-yaw);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#1a1a1a';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(5, 5); ctx.lineTo(-5, 5); ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.restore();
    }

    // 标题
    ctx.fillStyle = 'rgba(0,0,0,.55)';
    ctx.fillRect(0, 0, S, 19);
    ctx.fillStyle = recording ? '#ffe066' : '#eef3f8';
    ctx.font = '12px system-ui,"Microsoft YaHei",sans-serif';
    const title = recording
      ? '录制中 · ' + current.length + ' 点 · I 结束'
      : '上楼路径 · ' + paths.length + ' 条 · I 录制';
    ctx.fillText(title, 8, 13);
  }

  // ---------- 录制控制 ----------
  function startRecording() {
    current = [];
    recording = true;
    // 立刻记第一个点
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
  function toggle() {
    ensureCanvas();
    open = !open;
    mapCanvas.style.display = open ? 'block' : 'none';
    if (!open) {
      if (recording) stopRecording();
      return;
    }
    // 打开地图 = 开始录制
    startRecording();
    draw();
  }

  function update() {
    if (!open) return;
    samplePlayer();
    draw();
  }

  function getPaths() { return paths.map((p) => ({ ...p, points: p.points.map((q) => ({ ...q })) })); } // 拷贝，防外部污染
  function clearPaths() { paths = []; current = null; recording = false; savePaths(); if (onToggle) onToggle({ type: 'cleared' }); }
  function isOpen() { return open; }
  function isRecording() { return recording; }
  function clear() { open = false; recording = false; current = null; if (mapCanvas) mapCanvas.style.display = 'none'; }

  return { toggle, update, getPaths, clearPaths, isOpen, isRecording, clear, STORE_KEY };
}
