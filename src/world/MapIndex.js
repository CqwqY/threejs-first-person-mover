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

// 小地图直径：移动端 96px（横屏只有 ~390px 高，地图必须让出操作三角），PC 保持 180。
// ⚠ 横屏时 innerWidth=844 > 720，所以用「短边」判定，别只看宽度。
const MAP_SIZE = (typeof window !== 'undefined'
  && Math.min(window.innerWidth, window.innerHeight) <= 500) ? 96 : 180;
// 全屏态：占满整个视口（不是放大圆），矩形铺满，个人信息此时才显示
const STORE_KEY = 'fpm_nav_paths_v1';
const SAMPLE_DIST = 0.35;       // 采样间距（米）
const SAMPLE_Y = 0.25;          // 或高度变化超过这个值也记点
const MAX_POINTS = 4000;
const VIEW_R = 45;              // 小态视野半径（米）：玩家在圆心，显示周围 45m
const VIEW_R_FULL = 160;        // 全屏态视野半径（米）
// ⚠ 俯瞰图必须预烘焙：每帧重扫几万三角形 + 逐格 fillRect 会卡死渲染线程。
//   一次性把世界 XZ 栅格成高度图（离屏 canvas），每帧只 drawImage 一次。
// ⚠ 分辨率：全屏 1920px 显示 320m ⇒ 需 ~6px/米才不糊。0.35m/格(2.8px/米)比显示还低 →
//   用户报"分辨率太低"。改 0.1m/格(10px/米)，高分辨放大也不糊。
// ⚠ 超清关键：烘焙范围**裁到可玩边界**，不用整个模型包围盒（远处无关物件会把范围撑到 500m+，
//   触发 MAX_BAKE_DIM 降采样 → 实际 cell 放大到 0.17m → 看起来糊）。裁边界后 352×450m，
//   在 3600 格上限下 cell≈0.125m（8px/米），全屏 6px/米有足够余量。
const BAKE_CELL = 0.1;          // 高度图分辨率（米/格）；越小越精细（10px/米）
const MAX_BAKE_DIM = 3600;      // 高度图单边最大格数（防极端场景爆内存；3600²×8B≈104MB 峰值）
const BAKE_PAD = 60;            // 可玩边界外扩（米）：覆盖全屏视野边缘

export function createMapIndex(scene, opts = {}) {
  ensureTheme();
  const { getPlayer = () => null, getCamera = () => null, getColliders = () => [],
    getMarkers = () => [], getBounds = () => null, onToggle = null } = opts;

  let open = false;             // I 键开关
  let recording = false;        // 是否正在录
  let paths = [];
  let current = null;
  let mapCanvas = null;
  let timeLabel = null;
  let ctx = null;
  let fullscreen = false;
  let timeText = '--:--';
  let bakeCanvas = null;        // 预烘焙的校园俯瞰图（离屏 canvas）
  let bakeMeta = null;          // { minX, minZ, cell, cols, rows }
  let bakeKey = '';             // 碰撞体变化检测：长度 + 首末三角数
  let bakeDirty = true;
  // 全屏缩放/拖动：zoom 是放大倍率（1=默认 160m 视野），panX/panZ 是视图中心相对玩家的世界偏移。
  // 只在全屏态生效；退出全屏或双击复位。⚠ 初值必须在构造时给（静默失效 #2：累加字段未初始化）。
  let zoom = 1;
  let panX = 0, panZ = 0;
  let dragging = false, dragMoved = false, dragX = 0, dragY = 0, suppressClick = false;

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
    // ⚠ 小地图常驻时不能压在设置/商店面板上（它们 z≈9999）；只有全屏地图才是覆盖层。
    mapCanvas.style.zIndex = fullscreen ? '10500' : '62';
    timeLabel.style.zIndex = fullscreen ? '10500' : '62';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 时间：小态在地图下方；全屏态放底部中间（个人信息之上），始终无背景
    timeLabel.style.width = fullscreen ? '100%' : (w + 'px');
    timeLabel.style.top = fullscreen
      ? 'calc(100% - 74px)'
      : 'calc(env(safe-area-inset-top,0px) + 14px + ' + MAP_SIZE + 'px + 4px)';
    timeLabel.style.left = fullscreen ? '0' : 'calc(env(safe-area-inset-left,0px) + 12px)';
    timeLabel.style.textAlign = fullscreen ? 'center' : 'center';
  }

  // 全屏地图的缩放/拖动：滚轮以光标为锚点缩放，拖动平移视图中心。
  // ⚠ 事件用 pointer 而非 mouse：手机/触屏也能拖；pointerup 挂 window 上，
  //    手指/鼠标移出画布再松手也能正确收尾（复用设计器那次的教训）。
  function installViewControls() {
    mapCanvas.addEventListener('wheel', (e) => {
      if (!fullscreen) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = mapCanvas.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const W = rect.width, H = rect.height;
      const before = viewCenter();
      const R0 = VIEW_R_FULL / zoom;
      const s0 = scaleOf(W, H, R0);
      // 光标下的世界坐标（缩放前）
      const wx = before.x + (mx - W / 2) / s0;
      const wz = before.z + (my - H / 2) / s0;
      const next = Math.max(0.25, Math.min(6, zoom * (e.deltaY > 0 ? 0.85 : 1.18)));
      if (next === zoom) return;
      zoom = next;
      // 缩放后让同一世界点仍落在光标下：反解 pan
      const R1 = VIEW_R_FULL / zoom;
      const s1 = scaleOf(W, H, R1);
      const p = getPlayer();
      const bx = p && Number.isFinite(p.x) ? p.x : 0;
      const bz = p && Number.isFinite(p.z) ? p.z : 0;
      panX = wx - (mx - W / 2) / s1 - bx;
      panZ = wz - (my - H / 2) / s1 - bz;
      draw();
    }, { passive: false });

    mapCanvas.addEventListener('pointerdown', (e) => {
      if (!fullscreen) return;
      dragging = true; dragMoved = false;
      dragX = e.clientX; dragY = e.clientY;
      if (mapCanvas.setPointerCapture) { try { mapCanvas.setPointerCapture(e.pointerId); } catch (_) { /* 老浏览器忽略 */ } }
      e.preventDefault(); e.stopPropagation();
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging || !fullscreen) return;
      const dx = e.clientX - dragX, dy = e.clientY - dragY;
      if (!dragMoved && Math.hypot(dx, dy) > 4) dragMoved = true;
      if (!dragMoved) return;
      const W = mapCanvas.clientWidth || 1280, H = mapCanvas.clientHeight || 720;
      const s = scaleOf(W, H, VIEW_R_FULL / zoom);
      panX -= dx / s; panZ -= dy / s; // 拖动方向与世界坐标反向
      dragX = e.clientX; dragY = e.clientY;
      if (dragMoved) suppressClick = true;
      draw();
    });
    window.addEventListener('pointerup', () => {
      if (!dragging) return;
      dragging = false;
      // 拖过就吞掉紧接着的 click；没拖过保留点击切全屏
      if (dragMoved) suppressClick = true;
    });
    mapCanvas.addEventListener('dblclick', (e) => {
      if (!fullscreen) return;
      e.preventDefault(); e.stopPropagation();
      zoom = 1; panX = 0; panZ = 0; draw();
    });
  }

  // 当前视图中心（世界坐标）：小态恒玩家位置；全屏态玩家 + pan 偏移
  function viewCenter() {
    const p = getPlayer();
    const bx = p && Number.isFinite(p.x) ? p.x : 0;
    const bz = p && Number.isFinite(p.z) ? p.z : 0;
    if (!fullscreen) return { x: bx, z: bz };
    return { x: bx + panX, z: bz + panZ };
  }

  function ensureCanvas() {
    if (mapCanvas) return;
    mapCanvas = document.createElement('canvas');
    mapCanvas.className = 'minimap';
    mapCanvas.style.cssText =
      'position:fixed;z-index:10500;cursor:pointer;user-select:none;background:rgba(12,18,28,.82);';
    document.body.appendChild(mapCanvas);
    timeLabel = document.createElement('div');
    timeLabel.className = 'minimap-time';
    timeLabel.style.cssText =
      'position:fixed;z-index:10500;color:#fff;font:600 15px/1.2 var(--kui-font,system-ui);' +
      'text-shadow:0 1px 3px rgba(0,0,0,.9);pointer-events:none;background:transparent;';
    timeLabel.textContent = timeText;
    document.body.appendChild(timeLabel);
    ctx = mapCanvas.getContext('2d');
    applySize();
    installViewControls();
    mapCanvas.addEventListener('click', (e) => {
      e.stopPropagation();
      // 拖动超过阈值后不当作点击（否则拖着拖着就退出全屏了）
      if (suppressClick) { suppressClick = false; return; }
      fullscreen = !fullscreen;
      if (!fullscreen) { zoom = 1; panX = 0; panZ = 0; } // 回小地图恢复玩家居中
      applySize();
      // 全屏才显示个人信息（校卡），小态隐藏
      if (opts.onFullscreen) opts.onFullscreen(fullscreen);
      draw();
    });
    window.addEventListener('resize', () => { if (open) { applySize(); draw(); } });
  }

  // 玩家恒在画布中心。⚠ X/Z 必须用**同一个**比例（取短边），否则宽屏全屏时地图横向拉伸变形。
  // 短边对应视野半径 R；长边方向自然显示更多世界范围（等比、不拉伸）。
  function scaleOf(W, H, R) { return Math.min(W, H) / 2 / R; }
  function pxOf(x, px, W, H, R) { return W / 2 + (x - px) * scaleOf(W, H, R); }
  function pyOf(z, pz, W, H, R) { return H / 2 + (z - pz) * scaleOf(W, H, R); }

  // ---------- 校园俯瞰图：一次性预烘焙，每帧只 drawImage ----------
  // ⚠ 绝不每帧重扫场景三角形（几万面 × 采样 = 卡死渲染线程）。
  //   烘焙：场景可见网格的世界 XZ 三角形 → 栅格化到世界高度图（每格存高度 + 材质色）。
  //   颜色直接取材质（草地绿/道路灰/建筑色），不自己发明灰白 → 保留底色。
  //   分辨率由 BAKE_CELL 控制（0.35m/格），比旧的 4px 网格精细一个量级。
  const _texColorCache = new WeakMap(); // 贴图 → 平均色（烘焙时采样一次，避免真实场景 material.color=白 导致俯瞰图全白）
  function materialColor(mat) {
    if (!mat) return [120, 128, 132];
    const c = mat.color;
    const h = c && c.getHex ? c.getHex() : 0x808080;
    let r = (h >> 16) & 255, g = (h >> 8) & 255, b = h & 255;
    // 贴图材质（草地/道路 GLB 多为白色 color + 贴图）→ 取贴图平均色作为底色
    const tex = mat.map && mat.map.image;
    if (tex && r > 225 && g > 225 && b > 225) {
      let avg = _texColorCache.get(tex);
      if (!avg) {
        try {
          const cw = document.createElement('canvas');
          cw.width = 8; cw.height = 8;
          const cc = cw.getContext('2d');
          cc.drawImage(tex, 0, 0, 8, 8);
          const px = cc.getImageData(0, 0, 8, 8).data;
          let tr = 0, tg = 0, tb = 0, n = 0;
          for (let i = 0; i < px.length; i += 4) {
            if (px[i + 3] < 16) continue; // 透明像素不计
            tr += px[i]; tg += px[i + 1]; tb += px[i + 2]; n++;
          }
          avg = n ? [Math.round(tr / n), Math.round(tg / n), Math.round(tb / n)] : [r, g, b];
        } catch (e) {
          avg = [r, g, b]; // 跨域贴图取色失败 → 退回材质色，不影响烘焙
        }
        _texColorCache.set(tex, avg);
      }
      r = avg[0]; g = avg[1]; b = avg[2];
    }
    return [r, g, b];
  }

  function invalidateBake() { bakeDirty = true; }

  function currentBakeKey() {
    const cs = getColliders() || [];
    if (!cs.length) return '';
    const first = cs[0], last = cs[cs.length - 1];
    const b = getBounds();
    const bs = b ? [b.minX, b.maxX, b.minZ, b.maxZ].map((v) => Number(v).toFixed(1)).join(',') : '';
    return cs.length + '|' + (first && first.triCount) + '|' + (last && last.maxY) + '|' + bs;
  }

  function buildBake() {
    bakeDirty = false;
    bakeKey = currentBakeKey();
    bakeCanvas = null;
    bakeMeta = null;
    if (!scene || typeof scene.traverseVisible !== 'function') return;

    scene.updateMatrixWorld(true);
    // 世界网格：以 BAKE_CELL 米为格，收集所有可见 mesh 的世界三角形
    const tris = [];
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    scene.traverseVisible((o) => {
      if (!o.isMesh || !o.geometry) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const m0 = mats[0];
      // ⚠ 排除天空球壳：BackSide / renderOrder<0 / depthWrite=false 的巨大球，
      //   否则它的浅蓝贴图投影覆盖整个世界 → 俯瞰图整屏浅蓝（用户实际报的 bug）。
      if (m0 && (m0.side === THREE.BackSide || m0.depthWrite === false || o.renderOrder < 0)) return;
      const g = o.geometry;
      const pos = g.attributes && g.attributes.position;
      if (!pos) return;
      const idx = g.index;
      const n = idx ? idx.count : pos.count;
      if (n < 3) return;
      const col = materialColor(m0);
      const mw = o.matrixWorld.elements;
      // 世界坐标变换（含旋转/缩放/平移），避免为每顶点 new Vector3
      const wx = (i) => mw[0] * pos.getX(i) + mw[4] * pos.getY(i) + mw[8] * pos.getZ(i) + mw[12];
      const wy = (i) => mw[1] * pos.getX(i) + mw[5] * pos.getY(i) + mw[9] * pos.getZ(i) + mw[13];
      const wz = (i) => mw[2] * pos.getX(i) + mw[6] * pos.getY(i) + mw[10] * pos.getZ(i) + mw[14];
      for (let i = 0; i + 2 < n; i += 3) {
        const a = idx ? idx.getX(i) : i, b = idx ? idx.getX(i + 1) : i + 1, c = idx ? idx.getX(i + 2) : i + 2;
        const ax = wx(a), ay = wy(a), az = wz(a);
        const bx = wx(b), by = wy(b), bz = wz(b);
        const cx = wx(c), cy = wy(c), cz = wz(c);
        if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) continue;
        tris.push(ax, ay, az, bx, by, bz, cx, cy, cz, col[0], col[1], col[2]);
        if (ax < minX) minX = ax; if (bx < minX) minX = bx; if (cx < minX) minX = cx;
        if (ax > maxX) maxX = ax; if (bx > maxX) maxX = bx; if (cx > maxX) maxX = cx;
        if (az < minZ) minZ = az; if (bz < minZ) minZ = bz; if (cz < minZ) minZ = cz;
        if (az > maxZ) maxZ = az; if (bz > maxZ) maxZ = bz; if (cz > maxZ) maxZ = cz;
      }
    });
    if (!tris.length || !Number.isFinite(minX + maxX + minZ + maxZ)) return;

    // 超清：优先裁到可玩边界（游戏场景模型包围盒可能非常大，裁掉远处无关物件）。
    // 边界外仍需一圈 pad 铺满全屏视野；裁剪只影响烘焙范围，不影响场景/碰撞。
    const b = getBounds();
    if (b && [b.minX, b.maxX, b.minZ, b.maxZ].every(Number.isFinite)
        && b.maxX > b.minX && b.maxZ > b.minZ) {
      minX = Math.max(minX, b.minX); maxX = Math.min(maxX, b.maxX);
      minZ = Math.max(minZ, b.minZ); maxZ = Math.min(maxZ, b.maxZ);
    }
    // 向外扩一圈（玩家跑到边缘时仍能铺满视野）+ 限制最大格数
    const pad = Math.max(BAKE_PAD, VIEW_R_FULL * 1.5); // 覆盖全屏长边视野，避免边缘露白
    minX -= pad; maxX += pad; minZ -= pad; maxZ += pad;
    let cell = BAKE_CELL;
    let cols = Math.ceil((maxX - minX) / cell), rows = Math.ceil((maxZ - minZ) / cell);
    const over = Math.max(cols, rows) / MAX_BAKE_DIM;
    if (over > 1) { cell *= over; cols = Math.ceil((maxX - minX) / cell); rows = Math.ceil((maxZ - minZ) / cell); }
    cols = Math.max(1, cols); rows = Math.max(1, rows);

    const cv = document.createElement('canvas');
    cv.width = cols; cv.height = rows;
    const cx2 = cv.getContext('2d');
    const img = cx2.createImageData(cols, rows);
    const data = img.data;
    const depth = new Float32Array(cols * rows).fill(-Infinity);
    // 背景：深色（未覆盖区域，如场景外的虚空）
    for (let i = 0; i < data.length; i += 4) { data[i] = 22; data[i + 1] = 32; data[i + 2] = 46; data[i + 3] = 255; }

    const paint = (gx, gz, y, r, g, b) => {
      if (gx < 0 || gz < 0 || gx >= cols || gz >= rows) return;
      const i = gz * cols + gx;
      if (y <= depth[i]) return;
      depth[i] = y;
      // 高度做轻微提亮（高楼层更亮），底色仍是材质色
      const lift = Math.max(0, Math.min(40, y * 2.2));
      const o = i * 4;
      data[o] = Math.min(255, r + lift); data[o + 1] = Math.min(255, g + lift); data[o + 2] = Math.min(255, b + lift);
    };
    // 三角形栅格化：扫描线（每行只遍历三角形覆盖的 x 区间，避免大平面包围盒空扫）
    for (let t = 0; t < tris.length; t += 12) {
      const ax = tris[t], ay = tris[t + 1], az = tris[t + 2];
      const bx = tris[t + 3], by = tris[t + 4], bz = tris[t + 5];
      const cx = tris[t + 6], cy = tris[t + 7], cz = tris[t + 8];
      const r = tris[t + 9], g = tris[t + 10], b = tris[t + 11];
      const zMin = Math.min(az, bz, cz), zMax = Math.max(az, bz, cz);
      if (zMax - zMin < 1e-9) continue; // 退化/水平面（俯视投影无面积）
      const g0z = Math.max(0, Math.floor((zMin - minZ) / cell));
      const g1z = Math.min(rows - 1, Math.ceil((zMax - minZ) / cell));
      const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(den) < 1e-9) continue;
      for (let gz = g0z; gz <= g1z; gz++) {
        const wz2 = minZ + (gz + 0.5) * cell;
        // 三条边与扫描线求交 → 覆盖的 x 区间
        let xLo = Infinity, xHi = -Infinity;
        const edge = (x0, z0, x1, z1) => {
          if (z0 === z1) return;
          if (wz2 < Math.min(z0, z1) || wz2 >= Math.max(z0, z1)) return;
          const xi = x0 + (x1 - x0) * ((wz2 - z0) / (z1 - z0));
          if (xi < xLo) xLo = xi;
          if (xi > xHi) xHi = xi;
        };
        edge(ax, az, bx, bz); edge(bx, bz, cx, cz); edge(cx, cz, ax, az);
        if (xLo === Infinity) continue;
        const gx0 = Math.max(0, Math.floor((xLo - minX) / cell));
        const gx1 = Math.min(cols - 1, Math.ceil((xHi - minX) / cell));
        for (let gx = gx0; gx <= gx1; gx++) {
          const wx2 = minX + (gx + 0.5) * cell;
          const u = ((bz - cz) * (wx2 - cx) + (cx - bx) * (wz2 - cz)) / den;
          const v = ((cz - az) * (wx2 - cx) + (ax - cx) * (wz2 - cz)) / den;
          const w = 1 - u - v;
          if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
          paint(gx, gz, u * ay + v * by + w * cy, r, g, b);
        }
      }
    }
    cx2.putImageData(img, 0, 0);
    bakeCanvas = cv;
    bakeMeta = { minX, minZ, cell, cols, rows };
  }

  function drawBake(px, pz, W, H, R) {
    if (!bakeCanvas || !bakeMeta) return;
    const { minX, minZ, cell } = bakeMeta;
    // ⚠ X/Z 统一比例（短边为准）：可见世界范围 = 画布尺寸 / scale。
    //   长边方向看到更多世界（等比），不再像旧版那样把世界强行拉伸铺满 W×H。
    const scale = scaleOf(W, H, R);          // 像素/米
    const worldW = W / scale, worldH = H / scale;
    const sx = (px - worldW / 2 - minX) / cell;
    const sy = (pz - worldH / 2 - minZ) / cell;
    const sw = worldW / cell, sh = worldH / cell;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(bakeCanvas, sx, sy, sw, sh, 0, 0, W, H);
  }

  // ---------- 动态标记：NPC / 玩家 / 载具 / 超市 ----------
  // 数据源由 Game 注入 getMarkers()（每帧现取，因为 NPC/载具是移动的）。
  // ⚠ 只画视野内的点：全屏 160m、小态 45m，超出的跳过省绘制。
  const MARKER_STYLE = {
    npc:     { fill: '#ffd166', text: '#3a2a00' }, // 学生：黄
    teacher: { fill: '#ff5252', text: '#fff' },    // 老师：红
    player:  { fill: '#4fc3ff', text: '#00293d' }, // 其他玩家：蓝
    vehicle: { fill: '#b388ff', text: '#1d0033' }, // 载具：紫
    shop:    { fill: '#69f0ae', text: '#00301c' }, // 超市：绿
  };
  function drawMarkers(px, pz, W, H, R) {
    let list;
    try { list = getMarkers(); } catch (e) { console.warn('[MapIndex] 标记读取失败:', e); return; }
    if (!Array.isArray(list)) return;
    const scale = scaleOf(W, H, R);
    const limit = Math.max(W, H) / scale / 2 + 4; // 视野边缘再留 4m 余量
    for (const m of list) {
      if (!m || !Number.isFinite(m.x) || !Number.isFinite(m.z)) continue;
      const dx = m.x - px, dz = m.z - pz;
      if (Math.abs(dx) > limit || Math.abs(dz) > limit) continue;
      const st = MARKER_STYLE[m.type] || MARKER_STYLE.npc;
      const x = pxOf(m.x, px, W, H, R), y = pyOf(m.z, pz, W, H, R);
      // 超市画方块（固定设施），其它画圆点；都是实心 + 深色描边，俯瞰底色再花也看得清
      ctx.beginPath();
      if (m.type === 'shop') ctx.rect(x - 5, y - 5, 10, 10);
      else ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = st.fill; ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.75)'; ctx.lineWidth = 1.5; ctx.stroke();
      // 全屏才写标签（小态 96/180px 写字会糊成一团）
      if (fullscreen && m.label) {
        ctx.font = '600 11px system-ui,"Microsoft YaHei",sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.85)';
        ctx.strokeText(m.label, x, y - 6);
        ctx.fillStyle = st.fill; ctx.fillText(m.label, x, y - 6);
        ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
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
    const R = fullscreen ? VIEW_R_FULL / zoom : VIEW_R;
    const p = getPlayer();
    const center = viewCenter();
    const px = center.x, pz = center.z;

    ctx.clearRect(0, 0, W, H);
    ctx.save();
    // 小态圆形裁剪；全屏矩形不裁
    if (!fullscreen) {
      ctx.beginPath(); ctx.arc(W / 2, H / 2, W / 2 - 1, 0, Math.PI * 2); ctx.clip();
    }
    ctx.fillStyle = 'rgba(16,26,40,.94)';
    ctx.fillRect(0, 0, W, H);
    // 校园俯瞰：碰撞体变化才重烘焙；平时每帧只 drawImage 一次（不重扫场景）
    const key = currentBakeKey();
    if (bakeDirty || key !== bakeKey) buildBake();
    drawBake(px, pz, W, H, R);

    // 已保存路径：绿色折线
    for (const path of paths) {
      const pts = path.points;
      if (!pts || !pts.length) continue;
      ctx.strokeStyle = recording ? 'rgba(92,230,138,.5)' : '#5ce68a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pxOf(pts[0].x, px, W, H, R), pyOf(pts[0].z, pz, W, H, R));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pxOf(pts[i].x, px, W, H, R), pyOf(pts[i].z, pz, W, H, R));
      ctx.stroke();
      const a = pts[0], b = pts[pts.length - 1];
      ctx.fillStyle = '#7ee6a8';
      ctx.beginPath(); ctx.arc(pxOf(a.x, px, W, H, R), pyOf(a.z, pz, W, H, R), 3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ff7a7a';
      ctx.beginPath(); ctx.arc(pxOf(b.x, px, W, H, R), pyOf(b.z, pz, W, H, R), 3, 0, Math.PI * 2); ctx.fill();
    }

    // 正在录：黄色虚线
    if (recording && current && current.length > 1) {
      ctx.strokeStyle = '#ffe066';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(pxOf(current[0].x, px, W, H, R), pyOf(current[0].z, pz, W, H, R));
      for (let i = 1; i < current.length; i++) ctx.lineTo(pxOf(current[i].x, px, W, H, R), pyOf(current[i].z, pz, W, H, R));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 动态标记：NPC / 玩家 / 载具 / 超市（在玩家箭头之前画，箭头压最上）
    drawMarkers(px, pz, W, H, R);

    // 玩家箭头：小态恒在画布中心；全屏拖动后按世界坐标画（可能不在中心，甚至移出视野）。
    const ax = p && Number.isFinite(p.x) ? p.x : px;
    const az = p && Number.isFinite(p.z) ? p.z : pz;
    const sx = pxOf(ax, px, W, H, R), sy = pyOf(az, pz, W, H, R);
    // 完全移出视野就不画（省得画在边缘外）；外面 ctx.save() 必须成对 restore
    if (sx >= -20 && sx <= W + 20 && sy >= -20 && sy <= H + 20) {
    let yaw = 0;
    const cam = getCamera();
    if (cam) {
      const dir = cam.getWorldDirection(new THREE.Vector3());
      yaw = Math.atan2(dir.x, dir.z);
    }
    ctx.save();
    ctx.translate(sx, sy);
    // 地图 Y 轴 = 世界 +Z（pyOf 中 z 增大→屏幕下），与 three 相机 yaw 的符号约定相反 →
    // 必须 +π 翻转，否则玩家看 +Z 时箭头却指向屏幕上方（差 180°，用户实测确认）。
    ctx.rotate(Math.PI - yaw);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(5, 5); ctx.lineTo(-5, 5); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
    }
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
    // 全屏操作提示：缩放倍率 + 拖动/双击复位（画在左下，避开底部时间标签）
    if (fullscreen) {
      const txt = '滚轮缩放 ' + zoom.toFixed(1) + '×   拖动平移   双击复位   点击退出';
      ctx.font = '12px system-ui,"Microsoft YaHei",sans-serif';
      ctx.textAlign = 'left';
      const tw = ctx.measureText(txt).width;
      ctx.fillStyle = 'rgba(8,14,24,.72)';
      ctx.fillRect(12, H - 40, tw + 20, 26);
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.fillText(txt, 22, H - 22);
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

  return { toggle, update, setTime, getPaths, clearPaths, isOpen, isRecording, show, clear, invalidateBake, STORE_KEY };
}
