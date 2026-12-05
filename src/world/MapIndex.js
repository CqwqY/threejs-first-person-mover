// 地图索引 + 平面地图（为 NPC 寻路做准备）。
//
// 职责：
//   1) I 键切换俯视平面地图（canvas 覆盖层，不进场景树，不影响阴影/渲染）；
//   2) 索引场景里的「非平地楼房」——有立体高度的建筑（带 userData.navBlock）以及
//      editor 摆放的 shared-buildings 里高度超过阈值的对象；
//   3) 每栋楼采集水平投影包围盒 + 高度范围 → navNodes[]，并提供 2D 可走性网格，
//      NPC 以后可直接拿去做 A*/导航（本模块只产出索引，不做任何寻路）。
//
// 静默失效护栏：
//   - 状态字段构造时给初值（累加/开关都显式初始化）；
//   - 索引只在切换/重扫时跑，不在每帧跑（Box3.setFromObject 对 GLB 很贵）；
//   - 不写空 catch；模型未加载完时用占位方块的高度也能索引到。
import * as THREE from 'three';
import { ensureTheme } from '../ui/theme.js';

const WORLD_HALF = 30;          // 地图覆盖半宽（米），与 CityGen 的 ±24 + 余量
const MIN_BUILDING_H = 3;       // 高度 ≥ 3m 才算「非平地楼房」（矮灌木/地面排除）
const CANVAS_SIZE = 300;        // 地图边长（CSS 像素）

export function createMapIndex(scene, opts = {}) {
  ensureTheme();
  const { getPlayer = () => null, getCamera = () => null, getRoots = () => [] } = opts;

  let open = false;             // I 键开关
  let navNodes = [];            // [{ id, kind, x, z, minX, maxX, minZ, maxZ, yMin, yMax, h }]
  let mapCanvas = null;
  let ctx = null;
  let dirty = true;             // 索引是否需要重扫（模型加载完/场景变化）

  // ---------- UI：canvas 覆盖层 ----------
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
      'pointer-events:none;user-select:none;background:rgba(12,18,28,.82);';
    document.body.appendChild(mapCanvas);
    ctx = mapCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // ---------- 索引：采集非平地楼房 ----------
  function boxOfNode(obj) {
    // 用 Box3 取世界包围盒（GLB 未加载完时是占位方块，同样有高度）
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return null;
    return box;
  }

  function addNode(box, id, kind) {
    const h = box.max.y - box.min.y;
    if (!Number.isFinite(h) || h < MIN_BUILDING_H) return;
    const minX = Math.max(-WORLD_HALF, box.min.x), maxX = Math.min(WORLD_HALF, box.max.x);
    const minZ = Math.max(-WORLD_HALF, box.min.z), maxZ = Math.min(WORLD_HALF, box.max.z);
    if (maxX <= minX || maxZ <= minZ) return;
    navNodes.push({
      id, kind,
      x: (minX + maxX) / 2, z: (minZ + maxZ) / 2,
      minX, maxX, minZ, maxZ,
      yMin: box.min.y, yMax: box.max.y, h,
    });
  }

  function reindex() {
    navNodes = [];
    dirty = false;
    scene.updateMatrixWorld(true);
    let i = 0;
    // 1) 显式标记的楼房（Props.js 的 createBuildingVar 等）
    scene.traverse((o) => {
      if (o.userData && o.userData.navBlock) {
        const box = boxOfNode(o);
        if (box) addNode(box, 'b' + (i++), (o.userData.navBlock.kind) || 'building');
      }
    });
    // 2) 游戏端真实场景：编辑器建筑是直接挂 scene 的 holder（由 Game 注入 getEditorSceneRoots），
    //    ⚠ 不在 shared-buildings 组里（那只是建造工具预览用的）——这里按高度筛选真实楼房。
    //    每次 reindex 现取 roots，在线拉取场景重建后也能拿到最新的那批 holder。
    const roots = getRoots();
    for (const holder of roots) {
      if (!holder || !holder.parent) continue;  // 已被移除的旧 holder 跳过
      if (holder.userData && holder.userData.navBlock) continue; // 已在上面收过，避免重复
      const box = boxOfNode(holder);
      if (box) addNode(box, 'p' + (i++), 'placed');
    }
  }

  // ---------- 2D 可走性网格（供未来 NPC A* 消费）----------
  // 返回 { cell, half, cols, rows, blocked:Uint8Array }，blocked=1 表示该格被楼房占用。
  function getNavGrid(cell = 2) {
    if (dirty) reindex();
    const c = Number.isFinite(cell) && cell > 0 ? cell : 2;
    const cols = Math.ceil((WORLD_HALF * 2) / c);
    const rows = cols;
    const blocked = new Uint8Array(cols * rows);
    for (const n of navNodes) {
      const ix0 = Math.max(0, Math.floor((n.minX + WORLD_HALF) / c));
      const ix1 = Math.min(cols - 1, Math.floor((n.maxX + WORLD_HALF) / c));
      const iz0 = Math.max(0, Math.floor((n.minZ + WORLD_HALF) / c));
      const iz1 = Math.min(rows - 1, Math.floor((n.maxZ + WORLD_HALF) / c));
      for (let iz = iz0; iz <= iz1; iz++) {
        for (let ix = ix0; ix <= ix1; ix++) blocked[iz * cols + ix] = 1;
      }
    }
    return { cell: c, half: WORLD_HALF, cols, rows, blocked };
  }

  // ---------- 渲染平面地图 ----------
  function wx2px(x) { return ((x + WORLD_HALF) / (WORLD_HALF * 2)) * CANVAS_SIZE; }
  function wz2py(z) { return ((z + WORLD_HALF) / (WORLD_HALF * 2)) * CANVAS_SIZE; }

  function draw() {
    if (!ctx) return;
    if (dirty) reindex();
    const S = CANVAS_SIZE;
    ctx.clearRect(0, 0, S, S);

    // 背景 + 网格
    ctx.fillStyle = 'rgba(14,22,34,.92)';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = 'rgba(255,255,255,.10)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) {
      const p = (i / 6) * S;
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, S); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(S, p); ctx.stroke();
    }
    // 原点十字（广场）
    const ox = wx2px(0), oz = wz2py(0);
    ctx.strokeStyle = 'rgba(255,220,120,.35)';
    ctx.beginPath(); ctx.moveTo(ox - 6, oz); ctx.lineTo(ox + 6, oz);
    ctx.moveTo(ox, oz - 6); ctx.lineTo(ox, oz + 6); ctx.stroke();

    // 楼房：按高度着色（越高越红，突出「非平地」）
    for (const n of navNodes) {
      const x0 = wx2px(n.minX), y0 = wz2py(n.minZ);
      const w = wx2px(n.maxX) - x0, h = wz2py(n.maxZ) - y0;
      const t = Math.min(1, Math.max(0, (n.h - MIN_BUILDING_H) / 10));
      ctx.fillStyle = 'rgb(' + Math.round(70 + 150 * t) + ',' + Math.round(170 - 90 * t) + ',' + Math.round(120 - 60 * t) + ')';
      ctx.fillRect(x0, y0, w, h);
      ctx.strokeStyle = 'rgba(255,255,255,.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x0, y0, w, h);
    }

    // 玩家：圆点 + 朝向箭头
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
      ctx.rotate(-yaw); // 地图 up = -Z，屏幕 +y 向下，故取负
      ctx.fillStyle = '#ffe066';
      ctx.strokeStyle = '#1a1a1a';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(5, 5); ctx.lineTo(-5, 5); ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.restore();
    }

    // 标题 + 图例
    ctx.fillStyle = 'rgba(0,0,0,.45)';
    ctx.fillRect(0, 0, S, 20);
    ctx.fillStyle = '#eef3f8';
    ctx.font = '12px system-ui,"Microsoft YaHei",sans-serif';
    ctx.fillText('地图索引 · ' + navNodes.length + ' 栋楼 · I 关闭', 8, 14);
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
      if (opts.onToggle) opts.onToggle(navNodes.length);
    } else if (opts.onToggle) {
      opts.onToggle(-1); // -1 = 关闭
    }
  }

  function update() {
    if (!open) return;
    draw();
  }

  function markDirty() { dirty = true; }

  function getIndex() {
    if (dirty) reindex();
    return navNodes.map((n) => ({ ...n })); // 拷贝，避免外部改动污染内部索引
  }

  function clear() {
    navNodes = [];
    dirty = true;
    open = false;
    if (mapCanvas) mapCanvas.style.display = 'none';
  }

  function isOpen() { return open; }

  return { toggle, update, markDirty, reindex, getIndex, getNavGrid, isOpen, clear, WORLD_HALF };
}
