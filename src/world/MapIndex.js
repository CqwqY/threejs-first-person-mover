// 多层导航索引 + 平面地图（为 NPC 寻路做准备）。
//
// 数据源：不是场景对象，而是**碰撞体三角汤**（bakeTriMesh 已烘成世界坐标，带法线）。
// 从中提取两类 NPC 寻路真正需要的东西：
//   ① 可行走平面（levels）：法线朝上(ny>0.7)的三角形，按 y 高度聚类 → 每层一块水平可走区；
//   ② 上楼区域（ramps）：法线倾斜(0.25<ny<0.7)的三角形 = 楼梯/坡道，连接相邻两层。
//
// 静默失效护栏：
//   - 状态字段构造时给初值；
//   - 索引只在切换/重扫时跑（遍历几万三角形很贵），不在每帧跑；
//   - 不写空 catch；collider 结构不符时跳过而不是崩。
import * as THREE from 'three';
import { ensureTheme } from '../ui/theme.js';

const CANVAS_SIZE = 320;        // 地图边长（CSS 像素）
const WALK_NY = 0.7;            // 朝上法线阈值：>0.7 算水平可行走面
const RAMP_NY_MIN = 0.25;       // 斜面法线阈值：0.25~0.7 算楼梯/坡道
const LEVEL_TOL = 0.5;          // 高度聚类容差（米）：y 差 <0.5 归为同一层
const MIN_LAYER_Y = -1;         // 忽略地面以下
const MIN_RAMP_TRI_AREA = 0.15; // 斜面单三角形最小 XZ 投影面积（㎡），滤掉模型细节斜面
const MIN_RAMP_AREA = 1;        // 上楼区聚类后最小包围盒面积（㎡）

export function createMapIndex(scene, opts = {}) {
  ensureTheme();
  const {
    getPlayer = () => null,
    getCamera = () => null,
    getColliders = () => [],   // 由 Game 注入（原地改写的碰撞体数组，不能整体替换）
    onToggle = null,
  } = opts;

  let open = false;             // I 键开关
  let levels = [];              // [{ y, minX, maxX, minZ, maxZ, tris, area }] 可行走平面（按 y 升序）
  let ramps = [];               // [{ yLow, yHigh, minX, maxX, minZ, maxZ, tris }] 上楼区域
  let bounds = { minX: -30, maxX: 30, minZ: -30, maxZ: 30 };
  let mapCanvas = null;
  let ctx = null;
  let dirty = true;
  let focusLevel = -1;          // -1 = 自动跟随玩家高度；否则显示指定层索引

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

  // ---------- 索引：从碰撞体三角汤提取多层可行走面 ----------
  let trimeshCount = 0, convexCount = 0;
  function forEachTriangle(fn) {
    const colliders = getColliders() || [];
    for (const c of colliders) {
      if (!c) continue;
      if (c.type === 'trimesh' && c.positions && c.normals) {
        trimeshCount++;
        const pos = c.positions, nor = c.normals, n = c.triCount || Math.floor(pos.length / 9);
        for (let t = 0; t < n; t++) {
          const no = t * 3, po = t * 9;
          fn(nor[no], nor[no + 1], nor[no + 2],
             pos[po], pos[po + 1], pos[po + 2],
             pos[po + 3], pos[po + 4], pos[po + 5],
             pos[po + 6], pos[po + 7], pos[po + 8]);
        }
      } else if (c.type === 'convex' && c.vertices) {
        // 兜底：simple/convex 碰撞体没有三角面法线，但楼板/盒子的**顶面**可视为可行走面。
        // 用凸包的 XZ 包围盒 + maxY 合成一张水平三角形，至少能让玩家所在楼层显示出来。
        convexCount++;
        const v = c.vertices;
        let minX = INF, maxX = -INF, minZ = INF, maxZ = -INF;
        for (let i = 0; i + 2 < v.length; i += 3) {
          minX = Math.min(minX, v[i]); maxX = Math.max(maxX, v[i]);
          minZ = Math.min(minZ, v[i + 2]); maxZ = Math.max(maxZ, v[i + 2]);
        }
        const y = c.maxY;
        if (!Number.isFinite(y + minX + maxX + minZ + maxZ) || maxX - minX < 0.3 || maxZ - minZ < 0.3) return;
        // 用 maxY 的水平面（法线朝上），覆盖包围盒
        fn(0, 1, 0, minX, y, minZ, maxX, y, minZ, maxX, y, maxZ);
        fn(0, 1, 0, minX, y, minZ, maxX, y, maxZ, minX, y, maxZ);
      }
    }
  }

  function boxOf(tri, ax, ay, az, bx, by, bz, cx, cy, cz) {
    tri.minX = Math.min(tri.minX, ax, bx, cx); tri.maxX = Math.max(tri.maxX, ax, bx, cx);
    tri.minY = Math.min(tri.minY, ay, by, cy); tri.maxY = Math.max(tri.maxY, ay, by, cy);
    tri.minZ = Math.min(tri.minZ, az, bz, cz); tri.maxZ = Math.max(tri.maxZ, az, bz, cz);
    tri.tris++;
  }

  const INF = 1e9;
  function newBox(extra) {
    return { ...extra, tris: 0, minX: INF, maxX: -INF, minY: INF, maxY: -INF, minZ: INF, maxZ: -INF };
  }

  function reindex() {
    dirty = false;
    levels = [];
    ramps = [];
    trimeshCount = 0;
    convexCount = 0;
    bounds = { minX: INF, maxX: -INF, minZ: INF, maxZ: -INF };

    const levelBuckets = [];
    const rampBuckets = [];

    forEachTriangle((nx, ny, nz, ax, ay, az, bx, by, bz, cx, cy, cz) => {
      if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz + ny)) return; // NaN 防线
      // 全局可见范围
      bounds.minX = Math.min(bounds.minX, ax, bx, cx); bounds.maxX = Math.max(bounds.maxX, ax, bx, cx);
      bounds.minZ = Math.min(bounds.minZ, az, bz, cz); bounds.maxZ = Math.max(bounds.maxZ, az, bz, cz);

      const absNy = Math.abs(ny);
      if (ny > WALK_NY) {
        // 水平可行走面：按中心 y 聚类成层
        const y = (ay + by + cy) / 3;
        if (y < MIN_LAYER_Y) return;
        let bucket = levelBuckets.find((b) => Math.abs(b.ySum / b.tris - y) <= LEVEL_TOL);
        if (!bucket) { bucket = newBox({ ySum: 0 }); levelBuckets.push(bucket); }
        bucket.ySum += y;
        boxOf(bucket, ax, ay, az, bx, by, bz, cx, cy, cz);
      } else if (absNy > RAMP_NY_MIN && absNy <= WALK_NY) {
        // 斜面候选 = 楼梯/坡道。⚠ 大量普通模型（人/椅/洗衣机）也有斜面法线，
        //   必须用「投影面积 + 高度跨度」过滤，否则扫出成千上万假上楼区。
        const yLow = Math.min(ay, by, cy), yHigh = Math.max(ay, by, cy);
        if (yHigh < MIN_LAYER_Y || (yHigh - yLow) < 0.3) return; // 高度跨度至少 0.3m
        const projArea = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2;
        if (projArea < MIN_RAMP_TRI_AREA) return; // 单三角形投影面积太小 → 模型细节，不是楼梯
        let bucket = rampBuckets.find((b) =>
          Math.abs(b.yLow - yLow) <= LEVEL_TOL && Math.abs(b.yHigh - yHigh) <= LEVEL_TOL);
        if (!bucket) { bucket = newBox({ yLow, yHigh }); rampBuckets.push(bucket); }
        boxOf(bucket, ax, ay, az, bx, by, bz, cx, cy, cz);
      }
    });

    levels = levelBuckets
      .map((b) => ({
        y: b.tris ? b.ySum / b.tris : 0,
        minX: b.minX, maxX: b.maxX, minY: b.minY, maxY: b.maxY, minZ: b.minZ, maxZ: b.maxZ,
        tris: b.tris, area: (b.maxX - b.minX) * (b.maxZ - b.minZ),
      }))
      .filter((l) => l.tris > 0 && l.area > 0.01)
      .sort((a, b) => a.y - b.y);
    // 聚类后总面积也要够（单个大斜面可能被拆成多三角形），否则是模型碎面
    ramps = rampBuckets
      .filter((b) => b.tris > 0 && (b.maxX - b.minX) * (b.maxZ - b.minZ) >= MIN_RAMP_AREA)
      .map((b) => ({ ...b }));

    // 每个上楼区记录连接的层索引（供 NPC 跨层寻路）；
    // 两端高度必须贴近某个可行走层（±1.2m），否则不算有效上楼通道。
    const goodRamps = [];
    for (const r of ramps) {
      const from = nearestLevel(r.yLow), to = nearestLevel(r.yHigh);
      if (from < 0 || to < 0 || from === to) continue;
      if (Math.abs(levels[from].y - r.yLow) > 1.2 || Math.abs(levels[to].y - r.yHigh) > 1.2) continue;
      r.fromLevel = from;
      r.toLevel = to;
      goodRamps.push(r);
    }
    ramps = goodRamps;
    if (bounds.minX >= INF) bounds = { minX: -30, maxX: 30, minZ: -30, maxZ: 30 };
  }

  function nearestLevel(y) {
    let best = -1, bestD = Infinity;
    for (let i = 0; i < levels.length; i++) {
      const d = Math.abs(levels[i].y - y);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  // ---------- 2D 网格：指定层的可走性（供 NPC A* 消费）----------
  // 返回 { cell, minX, maxX, minZ, maxZ, cols, rows, blocked:Uint8Array, level, y }
  // blocked=0 可走，1 不可走。
  function getNavGrid(opts = {}) {
    if (dirty) reindex();
    const cell = Number.isFinite(opts.cell) && opts.cell > 0 ? opts.cell : 1;
    const lv = Number.isFinite(opts.level) ? opts.level : (levels.length ? 0 : -1);
    const layer = levels[lv];
    if (!layer) return { cell, cols: 0, rows: 0, blocked: new Uint8Array(0), level: -1 };
    const minX = layer.minX - cell, maxX = layer.maxX + cell;
    const minZ = layer.minZ - cell, maxZ = layer.maxZ + cell;
    const cols = Math.max(1, Math.ceil((maxX - minX) / cell));
    const rows = Math.max(1, Math.ceil((maxZ - minZ) / cell));
    const blocked = new Uint8Array(cols * rows);
    blocked.fill(1);
    forEachTriangle((nx, ny, nz, ax, ay, az, bx, by, bz, cx, cy, cz) => {
      if (ny <= WALK_NY) return;
      const y = (ay + by + cy) / 3;
      if (Math.abs(y - layer.y) > LEVEL_TOL) return;
      const ix0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - minX) / cell));
      const ix1 = Math.min(cols - 1, Math.floor((Math.max(ax, bx, cx) - minX) / cell));
      const iz0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - minZ) / cell));
      const iz1 = Math.min(rows - 1, Math.floor((Math.max(az, bz, cz) - minZ) / cell));
      for (let iz = iz0; iz <= iz1; iz++) {
        for (let ix = ix0; ix <= ix1; ix++) blocked[iz * cols + ix] = 0;
      }
    });
    return { cell, minX, maxX, minZ, maxZ, cols, rows, blocked, level: lv, y: layer.y };
  }

  // ---------- 渲染 ----------
  function wx2px(x) { return ((x - bounds.minX) / Math.max(0.001, bounds.maxX - bounds.minX)) * CANVAS_SIZE; }
  function wz2py(z) { return ((z - bounds.minZ) / Math.max(0.001, bounds.maxZ - bounds.minZ)) * CANVAS_SIZE; }

  function draw() {
    if (!ctx) return;
    if (dirty) reindex();
    const S = CANVAS_SIZE;
    ctx.clearRect(0, 0, S, S);
    ctx.fillStyle = 'rgba(14,22,34,.92)';
    ctx.fillRect(0, 0, S, S);

    const p = getPlayer();
    const playerY = p && Number.isFinite(p.y) ? p.y : 0;
    let show = focusLevel;
    if (show < 0 || show >= levels.length) show = nearestLevel(playerY);

    ctx.strokeStyle = 'rgba(255,255,255,.10)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) {
      const q = (i / 6) * S;
      ctx.beginPath(); ctx.moveTo(q, 0); ctx.lineTo(q, S); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, q); ctx.lineTo(S, q); ctx.stroke();
    }

    // 其它层淡虚线（看出立体叠加）
    for (let i = 0; i < levels.length; i++) {
      const l = levels[i];
      if (i === show) continue;
      const x0 = wx2px(l.minX), y0 = wz2py(l.minZ);
      ctx.strokeStyle = 'rgba(150,170,190,.28)';
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(x0, y0, wx2px(l.maxX) - x0, wz2py(l.maxZ) - y0);
      ctx.setLineDash([]);
    }

    // 玩家所在层：灰色实心可行走面
    const layer = levels[show];
    if (layer) {
      const x0 = wx2px(layer.minX), y0 = wz2py(layer.minZ);
      ctx.fillStyle = 'rgba(150,160,170,.42)';
      ctx.fillRect(x0, y0, wx2px(layer.maxX) - x0, wz2py(layer.maxZ) - y0);
      ctx.strokeStyle = '#c8d0d8';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x0, y0, wx2px(layer.maxX) - x0, wz2py(layer.maxZ) - y0);
    }

    // 上楼区域：绿色虚线框 + 层号
    for (const r of ramps) {
      const x0 = wx2px(r.minX), y0 = wz2py(r.minZ);
      ctx.strokeStyle = '#5ce68a';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 2]);
      ctx.strokeRect(x0, y0, wx2px(r.maxX) - x0, wz2py(r.maxZ) - y0);
      ctx.setLineDash([]);
      ctx.fillStyle = '#9bffbe';
      ctx.font = '10px system-ui,sans-serif';
      ctx.fillText('L' + r.fromLevel + '→L' + r.toLevel, x0 + 2, y0 + 10);
    }

    // 玩家箭头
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
      ctx.fillStyle = '#ffe066';
      ctx.strokeStyle = '#1a1a1a';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(5, 5); ctx.lineTo(-5, 5); ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.restore();
    }

    // 标题
    ctx.fillStyle = 'rgba(0,0,0,.5)';
    ctx.fillRect(0, 0, S, 19);
    ctx.fillStyle = '#eef3f8';
    ctx.font = '12px system-ui,"Microsoft YaHei",sans-serif';
    const lname = layer ? 'L' + show + ' y=' + layer.y.toFixed(1) : '无';
    ctx.fillText('地图 ' + levels.length + '层/' + ramps.length + '上楼 · ' + lname + ' · I关', 8, 13);
  }

  // ---------- 对外接口 ----------
  function toggle() {
    ensureCanvas();
    open = !open;
    mapCanvas.style.display = open ? 'block' : 'none';
    if (open) {
      dirty = true;
      reindex();
      draw();
      if (onToggle) onToggle({ levels: levels.length, ramps: ramps.length, trimesh: trimeshCount, convex: convexCount });
    } else if (onToggle) {
      onToggle(null);
    }
  }

  function update() { if (!open) return; draw(); }
  function markDirty() { dirty = true; }
  function cycleLevel() { focusLevel = (focusLevel + 1) % Math.max(1, levels.length); }
  function clear() { levels = []; ramps = []; dirty = true; open = false; focusLevel = -1; if (mapCanvas) mapCanvas.style.display = 'none'; }
  function isOpen() { return open; }
  function getIndex() {
    if (dirty) reindex();
    return { levels: levels.map((l) => ({ ...l })), ramps: ramps.map((r) => ({ ...r })) };
  }

  return { toggle, update, markDirty, reindex, getIndex, getNavGrid, cycleLevel, isOpen, clear };
}
