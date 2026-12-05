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
// 全屏态：占满整个视口（不是放大圆），矩形铺满，个人信息此时才显示
const STORE_KEY = 'fpm_nav_paths_v1';
const SAMPLE_DIST = 0.35;       // 采样间距（米）
const SAMPLE_Y = 0.25;          // 或高度变化超过这个值也记点
const MAX_POINTS = 4000;
const VIEW_R = 45;              // 小态视野半径（米）：玩家在圆心，显示周围 45m
const VIEW_R_FULL = 160;        // 全屏态视野半径（米）

export function createMapIndex(scene, opts = {}) {
  ensureTheme();
  const { getPlayer = () => null, getCamera = () => null, getColliders = () => [], onToggle = null } = opts;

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
  // 小态：左上圆形 180px；全屏态：铺满视口（整块 UI，不是放大圆）
  function applySize() {
    const w = fullscreen ? (window.innerWidth || 1280) : MAP_SIZE;
    const h = fullscreen ? (window.innerHeight || 720) : MAP_SIZE;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    mapCanvas.width = w * dpr;
    mapCanvas.height = h * dpr;
    mapCanvas.style.width = w + 'px';
    mapCanvas.style.height = h + 'px';
    mapCanvas.style.borderRadius = fullscreen ? '0' : '50%';
    mapCanvas.style.top = fullscreen ? '0' : 'calc(env(safe-area-inset-top,0px) + 14px)';
    mapCanvas.style.left = fullscreen ? '0' : 'calc(env(safe-area-inset-left,0px) + 12px)';
    mapCanvas.style.boxShadow = fullscreen ? 'none' : '0 4px 24px rgba(0,0,0,.45)';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 时间：小态在地图下方；全屏态放底部中间（个人信息之上），始终无背景
    timeLabel.style.width = fullscreen ? '100%' : (w + 'px');
    timeLabel.style.top = fullscreen
      ? 'calc(100% - 74px)'
      : 'calc(env(safe-area-inset-top,0px) + 14px + ' + MAP_SIZE + 'px + 4px)';
    timeLabel.style.left = fullscreen ? '0' : 'calc(env(safe-area-inset-left,0px) + 12px)';
    timeLabel.style.textAlign = fullscreen ? 'center' : 'center';
  }

  function ensureCanvas() {
    if (mapCanvas) return;
    mapCanvas = document.createElement('canvas');
    mapCanvas.style.cssText =
      'position:fixed;z-index:10500;cursor:pointer;user-select:none;background:rgba(12,18,28,.82);';
    document.body.appendChild(mapCanvas);
    timeLabel = document.createElement('div');
    timeLabel.style.cssText =
      'position:fixed;z-index:10500;color:#fff;font:600 15px/1.2 var(--kui-font,system-ui);' +
      'text-shadow:0 1px 3px rgba(0,0,0,.9);pointer-events:none;background:transparent;';
    timeLabel.textContent = timeText;
    document.body.appendChild(timeLabel);
    ctx = mapCanvas.getContext('2d');
    applySize();
    mapCanvas.addEventListener('click', (e) => {
      e.stopPropagation();
      fullscreen = !fullscreen;
      applySize();
      // 全屏才显示个人信息（校卡），小态隐藏
      if (opts.onFullscreen) opts.onFullscreen(fullscreen);
      draw();
    });
    window.addEventListener('resize', () => { if (open) { applySize(); draw(); } });
  }

  // 玩家恒在画布中心：以玩家为原点，(x-px)/R 映射到 [-1,1] 再乘半宽/半高
  function pxOf(x, px, W, R) { return W / 2 + ((x - px) / R) * (W / 2); }
  function pyOf(z, pz, H, R) { return H / 2 + ((z - pz) / R) * (H / 2); }

  // ---------- 校园像素俯瞰图：从碰撞体几何取建筑轮廓 ----------
  // 把世界 XZ 划分成 PIXEL 米一格的网格，遍历碰撞体的三角形/凸包占据的格子，
  // 按高度着色 → 得到以玩家为中心的像素风格俯瞰图（不是路径线）。
  function drawTerrain(px, pz, W, H, R) {
    // 以短边为准定网格密度，长边补格（保持像素是方的）
    const n = Math.ceil(Math.min(W, H) / 4);
    const cellPx = Math.min(W, H) / n;
    const cols = Math.ceil(W / cellPx), rows = Math.ceil(H / cellPx);
    // height grid: -1=空, 否则归一化高度 0..1
    const grid = new Float32Array(cols * rows).fill(-1);

    const mark = (x, z, y) => {
      const gx = Math.floor((x - px) / R * (cols / 2) + cols / 2);
      const gz = Math.floor((z - pz) / R * (rows / 2) + rows / 2);
      if (gx < 0 || gz < 0 || gx >= cols || gz >= rows) return;
      const hv = Math.min(1, Math.max(0, (y + 1) / 30));
      const i = gz * cols + gx;
      if (hv > grid[i]) grid[i] = hv;
    };
    // 填充三角形投影（采样三顶点 + 重心，粗但够画轮廓）
    const triSample = (ax, ay, az, bx, by, bz, cx2, cy2, cz2) => {
      const steps = 6;
      for (let i = 0; i <= steps; i++) {
        for (let j = 0; j <= steps - i; j++) {
          const u = i / steps, v = j / steps;
          const x = ax + (bx - ax) * u + (cx2 - ax) * v;
          const z = az + (bz - az) * u + (cz2 - az) * v;
          const y = ay + (by - ay) * u + (cy2 - ay) * v;
          if (Number.isFinite(x + y + z)) mark(x, z, y);
        }
      }
    };

    for (const c of getColliders()) {
      if (!c) continue;
      if (c.type === 'trimesh' && c.positions) {
        const pos = c.positions, ct = c.triCount || Math.floor(pos.length / 9);
        for (let t = 0; t < ct; t++) {
          const o = t * 9;
          triSample(pos[o], pos[o+1], pos[o+2], pos[o+3], pos[o+4], pos[o+5], pos[o+6], pos[o+7], pos[o+8]);
        }
      } else if (c.type === 'convex' && c.vertices && Number.isFinite(c.maxY)) {
        const v = c.vertices;
        for (let i = 0; i + 8 < v.length; i += 9) {
          triSample(v[i], v[i+1], v[i+2], v[i+3], v[i+4], v[i+5], v[i+6], v[i+7], v[i+8]);
        }
      }
    }

    // 画格子：空=草地绿，占用=灰白按高度提亮
    for (let gz = 0; gz < rows; gz++) {
      for (let gx = 0; gx < cols; gx++) {
        const h = grid[gz * cols + gx];
        const x0 = gx * cellPx, y0 = gz * cellPx;
        if (h < 0) {
          ctx.fillStyle = 'rgba(46,92,58,.55)';
        } else {
          const v = Math.round(90 + h * 150);
          ctx.fillStyle = 'rgb(' + v + ',' + (v + 6) + ',' + (v + 2) + ')';
        }
        ctx.fillRect(x0, y0, cellPx + 0.5, cellPx + 0.5);
      }
    }
  }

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
    const W = fullscreen ? (window.innerWidth || 1280) : MAP_SIZE;
    const H = fullscreen ? (window.innerHeight || 720) : MAP_SIZE;
    const R = fullscreen ? VIEW_R_FULL : VIEW_R;
    const p = getPlayer();
    const px = p && Number.isFinite(p.x) ? p.x : 0;
    const pz = p && Number.isFinite(p.z) ? p.z : 0;

    ctx.clearRect(0, 0, W, H);
    ctx.save();
    // 小态圆形裁剪；全屏矩形不裁
    if (!fullscreen) {
      ctx.beginPath(); ctx.arc(W / 2, H / 2, W / 2 - 1, 0, Math.PI * 2); ctx.clip();
    }
    ctx.fillStyle = 'rgba(16,26,40,.94)';
    ctx.fillRect(0, 0, W, H);
    // 校园像素俯瞰图（建筑轮廓按高度着色）
    drawTerrain(px, pz, W, H, R);

    // 已保存路径：绿色折线
    for (const path of paths) {
      const pts = path.points;
      if (!pts || !pts.length) continue;
      ctx.strokeStyle = recording ? 'rgba(92,230,138,.5)' : '#5ce68a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pxOf(pts[0].x, px, W, R), pyOf(pts[0].z, pz, H, R));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pxOf(pts[i].x, px, W, R), pyOf(pts[i].z, pz, H, R));
      ctx.stroke();
      const a = pts[0], b = pts[pts.length - 1];
      ctx.fillStyle = '#7ee6a8';
      ctx.beginPath(); ctx.arc(pxOf(a.x, px, W, R), pyOf(a.z, pz, H, R), 3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ff7a7a';
      ctx.beginPath(); ctx.arc(pxOf(b.x, px, W, R), pyOf(b.z, pz, H, R), 3, 0, Math.PI * 2); ctx.fill();
    }

    // 正在录：黄色虚线
    if (recording && current && current.length > 1) {
      ctx.strokeStyle = '#ffe066';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(pxOf(current[0].x, px, W, R), pyOf(current[0].z, pz, H, R));
      for (let i = 1; i < current.length; i++) ctx.lineTo(pxOf(current[i].x, px, W, R), pyOf(current[i].z, pz, H, R));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 玩家箭头：恒在画布中心
    let yaw = 0;
    const cam = getCamera();
    if (cam) {
      const dir = cam.getWorldDirection(new THREE.Vector3());
      yaw = Math.atan2(dir.x, dir.z);
    }
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-yaw);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(5, 5); ctx.lineTo(-5, 5); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
    ctx.restore();

    // 小态圆环描边
    if (!fullscreen) {
      ctx.strokeStyle = 'rgba(255,255,255,.55)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(W / 2, H / 2, W / 2 - 1, 0, Math.PI * 2); ctx.stroke();
    }
    if (recording) {
      ctx.fillStyle = '#ffe066';
      ctx.font = '12px system-ui,"Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('录制中 ' + current.length + ' 点', W / 2, H - 14);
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
