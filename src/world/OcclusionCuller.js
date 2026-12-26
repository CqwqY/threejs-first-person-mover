// CPU 软件遮挡剔除：对齐 UE 的 Software Occlusion Queries（r.mobile.AllowSoftwareOcclusion）。
// 为什么放 CPU：本机实测场景 pass 里 CPU 提交只占 ~6ms（有 10ms 空闲），GPU 填充被
//   「墙后仍提交并被 PBR 着色」的片元吃掉。UE 的做法就是 CPU 把遮挡体的低模光栅化成一张
//   低分辨率深度图，再拿它去剔后面的 Actor —— 这里用**建筑包围盒（OBB）**当那个「低模」。
//
// 每帧（O(遮挡体×12 三角 + 对象数)，全预分配零 GC）：
//   1. 深度图 depth[W×H]：存 invz = 1/前方距离（越大越近），0 = 无遮挡体。只光栅化朝向相机的面。
//   2. min 金字塔：level L 的 texel = 2^L×2^L 块里 invz 的最小值（= 最远遮挡面）。
//      空像素是 0 → 任何包含空洞的块 min=0 → 永远不会误剔。
//   3. 对每个对象（包围球）：投影出屏幕矩形，取覆盖它的那一级 pyramid 里 ≤2×2 个 texel 的 min。
//      若 min > 1/最近距离（带 bias）⇒ 矩形内每个像素都被更近的遮挡体盖住 ⇒ 整块不可见。
//   「用超集 + 最近点下界」两头都偏保守：宁可少剔，绝不把看得见的东西剔掉。
//
// 约束：只改 `visible`，且**只还原自己隐藏过的**（rec.__occHidden）。
//   editor（EditorApp 自己 render，不走 _renderFrame）与对战模式（!this._combat 守卫）不启用。
//   URL ?occ=0 可整块关掉做 A/B。
import * as THREE from 'three';
import { lodTargets } from './Lod.js';

const BASE_W = 160;              // 深度缓冲宽（高按相机宽高比）
const OCCLUDER_MIN_RADIUS = 7;   // 能当遮挡体的最小包围球半径（米）——楼级别
const OCCLUDER_MAX_RADIUS = 140; // 太大的（天空/巨壳/合并批）不当遮挡体
const OCCLUDER_MIN_HEIGHT = 4;   // 太扁的（地面/操场/池子）不当遮挡体
const OCCLUDE_MIN_RADIUS = 0.9;  // 不值得测的小摆件直接跳过
const NEAR_M = 0.12;             // 相机前方这个距离以内不参与判定
const DEPTH_BIAS = 1.04;         // 遮挡体要更近 4% 才判被挡（防共面/贴墙误剔）

let enabled = true;
try {
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('occ') === '0') enabled = false;
} catch (e) { /* 非浏览器环境 */ }

export function occlusionEnabled() { return enabled; }

// 运行期开关（A/B 实测用）：关掉时把已隐藏的对象还原
export function setOcclusionEnabled(v) {
  enabled = !!v;
  if (!enabled) {
    for (const t of lodTargets()) if (t.__occHidden) { t.obj.visible = true; t.__occHidden = false; }
  }
}
if (typeof window !== 'undefined') window.__occSet = setOcclusionEnabled;

let W = BASE_W, H = Math.max(1, Math.round(BASE_W * 9 / 16));
let depth = new Float32Array(W * H);
let pyr = [];                    // [{ w, h, d }] level 0 = depth 本身
const stats = { occluders: 0, tested: 0, culled: 0, ms: 0 };
let first = true;

// 相机/矩阵复用的临时量
const _mwi = new THREE.Matrix4();
const _cw = new Float64Array(8 * 3);   // 8 角世界坐标
const _sv = new Float64Array(8 * 3);   // 8 角：sx, sy, invz
const _cc = new Float64Array(8 * 3);   // 8 角 view 坐标

// 6 个面：{ 轴, 符号, 四个角索引（bit0=x,bit1=y,bit2=z）}
const FACES = [
  [0, -1, 0, 2, 6, 4], [0, 1, 1, 3, 7, 5],
  [1, -1, 0, 1, 5, 4], [1, 1, 2, 3, 7, 6],
  [2, -1, 0, 1, 3, 2], [2, 1, 4, 5, 7, 6],
];

function ensurePyr() {
  if (pyr.length) {
    const l0 = pyr[0];
    if (l0.w === W && l0.h === H && l0.d === depth) return;
  }
  pyr = [{ w: W, h: H, d: depth }];
  let pw = W, ph = H;
  while (pw > 1 || ph > 1) {
    const nw = Math.max(1, (pw + 1) >> 1), nh = Math.max(1, (ph + 1) >> 1);
    pyr.push({ w: nw, h: nh, d: new Float32Array(nw * nh) });
    pw = nw; ph = nh;
  }
}

function buildPyr() {
  for (let L = 1; L < pyr.length; L++) {
    const p = pyr[L - 1], c = pyr[L];
    const pd = p.d, cd = c.d, pw = p.w, ph = p.h, cw = c.w, ch = c.h;
    for (let y = 0; y < ch; y++) {
      const y0 = y << 1, y1 = Math.min(y0 + 1, ph - 1);
      const r0 = y0 * pw, r1 = y1 * pw;
      for (let x = 0; x < cw; x++) {
        const x0 = x << 1, x1 = Math.min(x0 + 1, pw - 1);
        let m = pd[r0 + x0];
        const v1 = pd[r0 + x1]; if (v1 < m) m = v1;
        const v2 = pd[r1 + x0]; if (v2 < m) m = v2;
        const v3 = pd[r1 + x1]; if (v3 < m) m = v3;
        cd[y * cw + x] = m;
      }
    }
  }
}

// 三角形光栅化：屏幕坐标 + invz 透视正确（1/z 在屏幕空间线性，平面三角形精确）
function rasterTri(ax, ay, ai, bx, by, bi, cx, cy, ci) {
  const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  if (area > -1e-6 && area < 1e-6) return;
  let minX = Math.floor(Math.min(ax, bx, cx)); if (minX < 0) minX = 0;
  let maxX = Math.ceil(Math.max(ax, bx, cx)); if (maxX > W) maxX = W;
  let minY = Math.floor(Math.min(ay, by, cy)); if (minY < 0) minY = 0;
  let maxY = Math.ceil(Math.max(ay, by, cy)); if (maxY > H) maxY = H;
  if (minX >= maxX || minY >= maxY) return;
  const inv = 1 / area;
  const pos = area > 0;
  for (let y = minY; y < maxY; y++) {
    const py = y + 0.5;
    let row = y * W;
    for (let x = minX; x < maxX; x++) {
      const px = x + 0.5;
      const e0 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
      const e1 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
      const e2 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
      if (pos) { if (e0 < 0 || e1 < 0 || e2 < 0) continue; }
      else { if (e0 > 0 || e1 > 0 || e2 > 0) continue; }
      // 顶点对应：e1 对 a、e2 对 b、e0 对 c
      const z = (e1 * ai + e2 * bi + e0 * ci) * inv;
      if (z > depth[row + x]) depth[row + x] = z;
    }
  }
}

// 光栅化一个遮挡体（局部 AABB × matrixWorld 的 OBB）
function rasterOccluder(obj, lb, camX, camY, camZ) {
  const e = obj.matrixWorld.elements;
  // 相机是否在盒内（在盒内/贴面 → 这栋楼当不了遮挡体，跳过）
  // 面可见性：世界法线 = matrixWorld 第 axis 列 * sign；dot(n, cam - faceCorner) > 0 才朝向相机
  const mn = [lb.min.x, lb.min.y, lb.min.z], mx = [lb.max.x, lb.max.y, lb.max.z];
  // 先把 8 角算世界 + view 坐标
  const V = _mwi.elements;
  const P = _cam.P;
  for (let i = 0; i < 8; i++) {
    const lx = (i & 1) ? mx[0] : mn[0];
    const ly = (i & 2) ? mx[1] : mn[1];
    const lz = (i & 4) ? mx[2] : mn[2];
    const wx = e[0] * lx + e[4] * ly + e[8] * lz + e[12];
    const wy = e[1] * lx + e[5] * ly + e[9] * lz + e[13];
    const wz = e[2] * lx + e[6] * ly + e[10] * lz + e[14];
    _cw[i * 3] = wx; _cw[i * 3 + 1] = wy; _cw[i * 3 + 2] = wz;
    const vx = V[0] * wx + V[4] * wy + V[8] * wz + V[12];
    const vy = V[1] * wx + V[5] * wy + V[9] * wz + V[13];
    const vz = V[2] * wx + V[6] * wy + V[10] * wz + V[14];
    _cc[i * 3] = vx; _cc[i * 3 + 1] = vy; _cc[i * 3 + 2] = vz;
    const zf = -vz;
    // 穿过近平面/在相机后面 → 整块放弃（保守：不剔）
    if (zf <= NEAR_M + 0.05) return;
    const w = P[3] * vx + P[7] * vy + P[11] * vz + P[15];
    if (w <= 1e-6) return;
    const px = P[0] * vx + P[4] * vy + P[8] * vz + P[12];
    const py = P[1] * vx + P[5] * vy + P[9] * vz + P[13];
    _sv[i * 3] = (px / w * 0.5 + 0.5) * W;
    _sv[i * 3 + 1] = (py / w * 0.5 + 0.5) * H;
    _sv[i * 3 + 2] = 1 / zf;
  }
  let any = false;
  for (let f = 0; f < 6; f++) {
    const F = FACES[f];
    const axis = F[0], sign = F[1];
    const nx = sign * e[axis * 4], ny = sign * e[axis * 4 + 1], nz = sign * e[axis * 4 + 2];
    const a = F[2];
    const dx = camX - _cw[a * 3], dy = camY - _cw[a * 3 + 1], dz = camZ - _cw[a * 3 + 2];
    if (nx * dx + ny * dy + nz * dz <= 0) continue; // 背向相机（或在盒内）
    any = true;
    const b = F[3], c = F[4], d = F[5];
    const ax = _sv[a * 3], ay = _sv[a * 3 + 1], ai = _sv[a * 3 + 2];
    const bx = _sv[b * 3], by = _sv[b * 3 + 1], bi = _sv[b * 3 + 2];
    const cx = _sv[c * 3], cy = _sv[c * 3 + 1], ci = _sv[c * 3 + 2];
    const dx2 = _sv[d * 3], dy2 = _sv[d * 3 + 1], di = _sv[d * 3 + 2];
    rasterTri(ax, ay, ai, bx, by, bi, cx, cy, ci);
    rasterTri(ax, ay, ai, cx, cy, ci, dx2, dy2, di);
  }
  return any;
}

// 相机解算缓存：P 矩阵 + 当前位置
const _cam = { P: null, x: 0, y: 0, z: 0 };

// 每帧调用（在 renderer.render 之前）
export function updateOcclusion(camera) {
  if (!enabled || !camera) return;
  const t0 = performance.now();
  const list = lodTargets();
  if (!list.length) return;

  // 视口比例 → 缓冲尺寸
  const aspect = camera.aspect > 0.2 ? camera.aspect : 16 / 9;
  const nh = Math.max(48, Math.min(260, Math.round(BASE_W / aspect)));
  if (nh !== H) { H = nh; depth = new Float32Array(W * H); pyr = []; }
  ensurePyr();
  depth.fill(0);

  camera.updateMatrixWorld();
  _mwi.copy(camera.matrixWorld).invert();
  const P = camera.projectionMatrix.elements;
  _cam.P = P;
  const cp = camera.position; _cam.x = cp.x; _cam.y = cp.y; _cam.z = cp.z;
  const camX = cp.x, camY = cp.y, camZ = cp.z;

  // 1) 遮挡体：大且高、且不是「合并批/天空壳」的静态物体
  let occluders = 0;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (!t.localBox || t.noHide) continue;
    const r = t.radius;
    if (r < OCCLUDER_MIN_RADIUS || r > OCCLUDER_MAX_RADIUS) continue;
    const bx = t.box;
    if (!bx || (bx.max.y - bx.min.y) < OCCLUDER_MIN_HEIGHT) continue;
    const nm = t.obj.name;
    if (nm === 'scene-batches' || nm === 'Mesh') continue;
    if (!t.obj.parent) continue;
    if (rasterOccluder(t.obj, t.localBox, camX, camY, camZ)) occluders++;
  }
  if (!occluders) {
    // 没有遮挡体：该还原的还原
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (t.__occHidden) { t.obj.visible = true; t.__occHidden = false; }
    }
    stats.occluders = 0; stats.tested = 0; stats.culled = 0; stats.ms = +(performance.now() - t0).toFixed(2);
    if (typeof window !== 'undefined') window.__occStats = stats;
    return;
  }
  buildPyr();

  // 2) 测试对象
  const P0 = Math.abs(P[0]), P5 = Math.abs(P[5]);
  let tested = 0, culled = 0;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (t.noHide || t.radius < OCCLUDE_MIN_RADIUS || !t.obj.parent) continue;
    tested++;
    const c = t.center, r = t.radius;
    const vx = _mwi.elements[0] * c.x + _mwi.elements[4] * c.y + _mwi.elements[8] * c.z + _mwi.elements[12];
    const vy = _mwi.elements[1] * c.x + _mwi.elements[5] * c.y + _mwi.elements[9] * c.z + _mwi.elements[13];
    const vz = _mwi.elements[2] * c.x + _mwi.elements[6] * c.y + _mwi.elements[10] * c.z + _mwi.elements[14];
    const zf = -vz;
    const nearest = zf - r;
    let hide = false;
    if (nearest > NEAR_M && zf > 0.5) {
      const w = P[3] * vx + P[7] * vy + P[11] * vz + P[15];
      if (w > 1e-6) {
        const px = (P[0] * vx + P[4] * vy + P[8] * vz + P[12]) / w;
        const py = (P[1] * vx + P[5] * vy + P[9] * vz + P[13]) / w;
        const cx = (px * 0.5 + 0.5) * W, cy = (py * 0.5 + 0.5) * H;
        const rx = r * P0 / zf * 0.5 * W + 0.5, ry = r * P5 / zf * 0.5 * H + 0.5;
        let x0 = Math.floor(cx - rx), x1 = Math.ceil(cx + rx);
        let y0 = Math.floor(cy - ry), y1 = Math.ceil(cy + ry);
        if (x1 > 0 && x0 < W && y1 > 0 && y0 < H) {
          if (x0 < 0) x0 = 0; if (x1 > W) x1 = W;
          if (y0 < 0) y0 = 0; if (y1 > H) y1 = H;
          const rw = x1 - x0, rh = y1 - y0;
          if (rw > 0 && rh > 0) {
            let L = 0;
            while ((1 << L) < rw || (1 << L) < rh) L++;
            if (L >= pyr.length) L = pyr.length - 1;
            const lv = pyr[L];
            const tx0 = Math.min(x0 >> L, lv.w - 1), tx1 = Math.min((x1 - 1) >> L, lv.w - 1);
            const ty0 = Math.min(y0 >> L, lv.h - 1), ty1 = Math.min((y1 - 1) >> L, lv.h - 1);
            const ld = lv.d, lw = lv.w;
            let m = Infinity;
            for (let ty = ty0; ty <= ty1; ty++) {
              for (let tx = tx0; tx <= tx1; tx++) {
                const v = ld[ty * lw + tx];
                if (v < m) m = v;
              }
            }
            if (m * nearest > DEPTH_BIAS) hide = true;
          }
        }
      }
    }
    if (hide) {
      if (t.obj.visible) { t.obj.visible = false; t.__occHidden = true; culled++; }
      else if (t.__occHidden) culled++;
    } else if (t.__occHidden) {
      t.obj.visible = true; t.__occHidden = false;
    }
  }
  stats.occluders = occluders; stats.tested = tested; stats.culled = culled;
  stats.ms = +(performance.now() - t0).toFixed(2);
  if (typeof window !== 'undefined') window.__occStats = stats;
  if (first) { first = false; console.info('[occ] CPU 软件遮挡剔除已启用：遮挡体 ' + occluders + ' / 测试 ' + tested); }
}

// 切图/换场景重建时清掉「我们隐藏过」的状态（对象本身会被移除，这里只清缓存引用）
export function resetOcclusion() {
  depth.fill(0);
  for (const lv of pyr) lv.d.fill(0);
}
