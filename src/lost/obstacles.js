// 落失校园 · 末日障碍物：陨石残骸 / 断墙 / 断裂石柱（程序化建模，零外部资产）
// 所有障碍统一为 2D 胶囊（线段 A-B + 半径 r，高 h）：圆形 = 退化线段（A==B）。
// 导出玩家推挤 / 点阻挡 / 射线命中 / 视线遮挡 / 绕行转向的公共几何查询（全部纯函数，热路径零分配可选 out）。
import * as THREE from 'three';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// 几何查询（2D 平面 x/z）
// ---------------------------------------------------------------------------
// 点到线段最近点 → [qx, qz]
export function closestOnSeg(px, pz, ax, az, bx, bz) {
  const vx = bx - ax, vz = bz - az;
  const l2 = vx * vx + vz * vz;
  let t = l2 > 1e-9 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return [ax + vx * t, az + vz * t];
}

// 两线段最近点（返回 s∈[0,1] 在 AB 上、t 在 CD 上、最小距离平方 d2）
export function segSegClosest(ax, az, bx, bz, cx, cz, dx, dz) {
  const d1x = bx - ax, d1z = bz - az, d2x = dx - cx, d2z = dz - cz;
  const rx = ax - cx, rz = az - cz;
  const a = d1x * d1x + d1z * d1z, e = d2x * d2x + d2z * d2z, f = d2x * rx + d2z * rz;
  const EPS = 1e-9;
  let s = 0, t = 0;
  if (a <= EPS && e <= EPS) { s = 0; t = 0; }
  else if (a <= EPS) { s = 0; t = clamp(f / e, 0, 1); }
  else {
    const c = d1x * rx + d1z * rz;
    if (e <= EPS) { t = 0; s = clamp(-c / a, 0, 1); }
    else {
      const b = d1x * d2x + d1z * d2z, denom = a * e - b * b;
      s = denom > EPS ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); }
      else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
    }
  }
  const q1x = ax + d1x * s, q1z = az + d1z * s;
  const q2x = cx + d2x * t, q2z = cz + d2z * t;
  const ex = q1x - q2x, ez = q1z - q2z;
  return { s, t, d2: ex * ex + ez * ez };
}

// 把半径 r 的圆从所有障碍胶囊里推出来（最多迭代 2 轮处理夹角）。
// 返回 [x, z, hit(bool), nx, nz]（out 可复用数组，避免热路径分配）。
export function obsResolve(items, x, z, r, out) {
  let px = x, pz = z, hit = false, nx = 0, nz = 0;
  const n = items ? items.length : 0;
  for (let it = 0; it < 2; it++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      const o = items[i];
      const c = closestOnSeg(px, pz, o.ax, o.az, o.bx, o.bz);
      let dx = px - c[0], dz = pz - c[1];
      let d = Math.hypot(dx, dz);
      const minD = r + o.r;
      if (d < minD) {
        if (d < 1e-5) {
          // 圆心正落在障碍中心线里：沿障碍中心 → 圆心的反方向（或任意固定方向）推
          const mx = (o.ax + o.bx) * 0.5, mz = (o.az + o.bz) * 0.5;
          dx = px - mx; dz = pz - mz;
          const dl = Math.hypot(dx, dz);
          if (dl < 1e-5) { dx = 1; dz = 0; } else { dx /= dl; dz /= dl; }
        } else { dx /= d; dz /= d; }
        const push = minD - d;
        px += dx * push; pz += dz * push;
        nx = dx; nz = dz; hit = true; moved = true;
      }
    }
    if (!moved) break;
  }
  if (out) { out[0] = px; out[1] = pz; out[2] = hit; out[3] = nx; out[4] = nz; return out; }
  return [px, pz, hit, nx, nz];
}

// 点是否在任一障碍内（圆半径 = 障碍半径 + pad）
export function obsPointBlocked(items, x, z, pad) {
  const n = items ? items.length : 0;
  for (let i = 0; i < n; i++) {
    const o = items[i];
    const c = closestOnSeg(x, z, o.ax, o.az, o.bx, o.bz);
    const dx = x - c[0], dz = z - c[1];
    const rr = o.r + pad;
    if (dx * dx + dz * dz < rr * rr) return o;
  }
  return null;
}

// 线段 A→B 命中胶囊（半径 R）的最近参数 t∈[0,1]，没命中返回 -1
export function lineCapsuleT(ax, az, bx, bz, o, R) {
  const c0 = closestOnSeg(ax, az, o.ax, o.az, o.bx, o.bz);
  const s0 = (c0[0] - ax) * (c0[0] - ax) + (c0[1] - az) * (c0[1] - az);
  if (s0 <= R * R) return 0;
  const cc = segSegClosest(ax, az, bx, bz, o.ax, o.az, o.bx, o.bz);
  if (cc.d2 <= R * R) return cc.s;
  return -1;
}

// 视线/弹道 2D 遮挡：A→B 被哪个障碍挡住（只看平面；需要高度判断走 obsRay）
export function obsLineBlocked(items, ax, az, bx, bz, pad = 0.1) {
  const n = items ? items.length : 0;
  for (let i = 0; i < n; i++) {
    const o = items[i];
    if (lineCapsuleT(ax, az, bx, bz, o, o.r + pad) >= 0) return o;
  }
  return null;
}

// 3D 射线（起点 o + 方向 d，长度 maxT）命中障碍：命中的高度超过障碍高度 = 从顶上飞过不算
// 返回 { t, o }（t 为沿射线的距离）或 null
export function obsRay(items, ox, oy, oz, dx, dy, dz, maxT, pad = 0.06) {
  const n = items ? items.length : 0;
  if (!n) return null;
  let bestT = -1, best = null;
  const ex = ox + dx * maxT, ez = oz + dz * maxT;
  for (let i = 0; i < n; i++) {
    const o = items[i];
    const s = lineCapsuleT(ox, oz, ex, ez, o, o.r + pad);
    if (s < 0) continue;
    const tt = s * maxT;
    const y = oy + dy * tt;
    if (y > o.h + 0.15) continue;   // 从墙顶 / 石块上方掠过
    if (bestT < 0 || tt < bestT) { bestT = tt; best = o; }
  }
  return best ? { t: bestT, o: best } : null;
}

// 绕障转向：期望方向 (dx,dz)（单位向量）在 look 米前瞻内遇到障碍时，沿切线绕过去。
// sideSeed 用于正对障碍（叉积≈0）时挑边，保证同一只怪方向稳定。
export function steerAvoid(items, x, z, dx, dz, radius, look, sideSeed) {
  const n = items ? items.length : 0;
  if (!n) return [dx, dz];
  let ax = dx, az = dz;
  for (let i = 0; i < n; i++) {
    const o = items[i];
    const c = closestOnSeg(x, z, o.ax, o.az, o.bx, o.bz);
    let tx = c[0] - x, tz = c[1] - z;
    let d = Math.hypot(tx, tz);
    const margin = o.r + radius + 1.5;
    if (d > margin + look) continue;
    const along = tx * dx + tz * dz;        // 沿期望方向的前向距离
    if (along < -o.r - 0.6) continue;        // 在身后
    let px = tx, pz = tz, pd = d;
    if (d < 1e-4) { px = dx; pz = dz; pd = 1; }
    const w = clamp((margin + look * 0.5 - d) / margin, 0.12, 1) * clamp(1.15 - Math.max(0, along) / (look + 1.4), 0, 1);
    if (w <= 0.01) continue;
    // cross > 0：障碍在右手边（right = (-dz, dx)）
    const cross = dx * pz - dz * px;
    let side;
    if (cross > 0.08) side = -1;
    else if (cross < -0.08) side = 1;
    else side = sideSeed ? 1 : -1;
    ax += side * (-dz) * w * 2.6;
    az += side * dx * w * 2.6;
    ax -= (px / pd) * w * 0.45;
    az -= (pz / pd) * w * 0.45;
  }
  const l = Math.hypot(ax, az) || 1;
  return [ax / l, az / l];
}

// ---------------------------------------------------------------------------
// 程序化建模
// ---------------------------------------------------------------------------
let _scorchTex = null;
function scorchTexture() {
  if (_scorchTex) return _scorchTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  gr.addColorStop(0, 'rgba(4,5,9,0.96)');
  gr.addColorStop(0.5, 'rgba(10,8,13,0.72)');
  gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  _scorchTex = new THREE.CanvasTexture(c);
  _scorchTex.needsUpdate = true;
  return _scorchTex;
}

function displacedRock(R, rng, flat = 0.78, detail = 2) {
  const base = new THREE.IcosahedronGeometry(1, detail);
  const pos = base.attributes.position;
  const v = new THREE.Vector3();
  const s1 = rng() * 6.28, s2 = rng() * 6.28;
  const bump = 0.26 + rng() * 0.12;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    const n = Math.sin(v.x * 3.1 + s1) * Math.cos(v.y * 2.7 + s2) * 0.6
      + Math.sin((v.x + v.y + v.z) * 4.3 + s2) * 0.4;
    const k = 1 + n * bump;
    pos.setXYZ(i, v.x * k * R, v.y * k * R * flat, v.z * k * R);
  }
  base.computeVertexNormals();
  return base;
}

function buildMeteor(root, R, rng, M) {
  // 焦黑坑底
  const scorch = new THREE.Mesh(new THREE.CircleGeometry(1, 26), M.scorch);
  scorch.rotation.x = -Math.PI / 2;
  scorch.position.y = 0.035;
  scorch.scale.setScalar(R * 2.05);
  scorch.renderOrder = 1;
  root.add(scorch);
  // 主岩体
  const rock = new THREE.Mesh(displacedRock(R, rng, 0.78, 2), M.rock);
  rock.position.set((rng() - 0.5) * 0.25, R * 0.52, (rng() - 0.5) * 0.25);
  rock.rotation.set((rng() - 0.5) * 0.4, rng() * TAU, (rng() - 0.5) * 0.4);
  rock.castShadow = true; rock.receiveShadow = true;
  root.add(rock);
  // 周围崩落的小块
  const ns = 2 + Math.floor(rng() * 2);
  for (let i = 0; i < ns; i++) {
    const a = rng() * TAU, d = R * (0.55 + rng() * 0.3), sr = R * (0.22 + rng() * 0.2);
    const mk = new THREE.Mesh(displacedRock(sr, rng, 0.72, 1), M.rock2);
    mk.position.set(Math.cos(a) * d, sr * 0.55, Math.sin(a) * d);
    mk.rotation.set(rng() * 2, rng() * TAU, rng() * 2);
    mk.castShadow = true; mk.receiveShadow = true;
    root.add(mk);
  }
  // 发红裂纹（加色叠加的弧段 + 余烬点）
  const nv = 2 + Math.floor(rng() * 2);
  for (let i = 0; i < nv; i++) {
    const arc = Math.PI * (0.7 + rng() * 0.7);
    const vein = new THREE.Mesh(new THREE.TorusGeometry(R * (0.55 + rng() * 0.22), 0.045 + R * 0.012, 5, 18, arc), M.ember);
    vein.position.set((rng() - 0.5) * 0.3, R * (0.55 + rng() * 0.35), (rng() - 0.5) * 0.3);
    vein.rotation.set(-Math.PI / 2 + (rng() - 0.5) * 1.1, rng() * TAU, (rng() - 0.5) * 0.7);
    root.add(vein);
  }
  for (let i = 0; i < 4; i++) {
    const a = rng() * TAU, d = R * (0.2 + rng() * 0.55);
    const em = new THREE.Mesh(M.emberGeo, M.ember);
    em.position.set(Math.cos(a) * d, R * (0.66 + rng() * 0.32), Math.sin(a) * d);
    em.scale.setScalar(0.75 + rng() * 0.6);
    root.add(em);
  }
}

function buildWall(root, yaw, len, rng, M) {
  root.rotation.y = yaw;
  const thick = 0.5;
  // 混凝土基座
  const base = new THREE.Mesh(new THREE.BoxGeometry(len + 0.35, 0.3, thick + 0.18), M.concreteDark);
  base.position.y = 0.15; base.castShadow = true; base.receiveShadow = true;
  root.add(base);
  // 砖块（InstancedMesh，一次 draw call）
  const bw = 0.44, bh = 0.16, gap = 0.012;
  const cols = Math.max(4, Math.floor(len / (bw + gap)));
  const totalW = cols * (bw + gap) - gap;
  const startX = -totalW / 2 + bw / 2;
  const hBase = 2.1 + rng() * 0.55;
  const phase = rng() * 6.28;
  const rowsOf = [];
  let maxRows = 0;
  for (let ci = 0; ci < cols; ci++) {
    const u = cols > 1 ? ci / (cols - 1) : 0.5;
    const prof = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(u * Math.PI * 1.25 + phase));
    const edge = (u < 0.12 || u > 0.88) ? 0.45 + rng() * 0.35 : 1;
    const h = hBase * prof * edge * (0.88 + rng() * 0.2);
    const rows = Math.max(3, Math.round(h / (bh + gap)));
    rowsOf.push(rows);
    if (rows > maxRows) maxRows = rows;
  }
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(bw, bh, thick), M.brick, cols * maxRows);
  inst.castShadow = true; inst.receiveShadow = true;
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  const palette = [0x7d4638, 0x6a3b31, 0x8a5642, 0x574744, 0x63504a, 0x5c5855, 0x74503f];
  let idx = 0;
  for (let ci = 0; ci < cols; ci++) {
    const rows = rowsOf[ci];
    for (let ri = 0; ri < rows; ri++) {
      // 顶部两排随机缺砖（残破缺口），中间偶发小洞
      if (ri >= rows - 2 && rng() < 0.48) continue;
      if (ri < rows - 2 && rng() < 0.035) continue;
      // 隔行错半块（半砖砌法），越界端头略收一点避免超出基座
      const offX = (ri % 2 === 0 ? 0 : (bw + gap) * 0.5);
      const x = startX + ci * (bw + gap) + offX;
      dummy.position.set(
        x + (rng() - 0.5) * 0.012,
        0.3 + bh * 0.5 + ri * (bh + gap) + 0.02,
        (rng() - 0.5) * 0.03,
      );
      dummy.rotation.set(0, (rng() - 0.5) * 0.03, ri >= rows - 2 ? (rng() - 0.5) * 0.22 : (rng() - 0.5) * 0.03);
      dummy.scale.set(1, 1 - rng() * 0.05, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      col.setHex(palette[Math.floor(rng() * palette.length)]).multiplyScalar(0.82 + rng() * 0.34);
      inst.setColorAt(idx, col);
      idx++;
    }
  }
  inst.count = idx;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  root.add(inst);
  // 露出的钢筋
  const nRebar = 3 + Math.floor(rng() * 3);
  const rebarGeo = new THREE.CylinderGeometry(0.022, 0.022, 1, 5);
  for (let i = 0; i < nRebar; i++) {
    const ci = 1 + Math.floor(rng() * (cols - 2));
    const hTop = 0.3 + rowsOf[ci] * (bh + gap);
    const rb = new THREE.Mesh(rebarGeo, M.rebar);
    const L = 0.55 + rng() * 0.55;
    rb.scale.y = L;
    rb.position.set(startX + ci * (bw + gap), hTop + L * 0.5 - 0.1, (rng() - 0.5) * 0.2);
    rb.rotation.set((rng() - 0.5) * 0.5, rng() * TAU, (rng() - 0.5) * 0.7);
    root.add(rb);
  }
  // 警示条（褪色黄）
  for (const sz of [-1, 1]) {
    const st = new THREE.Mesh(new THREE.BoxGeometry(len * 0.52, 0.16, 0.03), M.hazard);
    st.position.set((rng() - 0.5) * len * 0.16, 0.36, sz * (thick / 2 + 0.02));
    root.add(st);
  }
  // 墙脚碎砖/混凝土块
  const nDeb = 4 + Math.floor(rng() * 3);
  for (let i = 0; i < nDeb; i++) {
    const s = 0.16 + rng() * 0.22;
    const deb = new THREE.Mesh(new THREE.BoxGeometry(s, s * 0.62, s * 0.8), rng() < 0.5 ? M.concrete : M.brickDebris);
    deb.position.set((rng() - 0.5) * (len + 0.8), s * 0.3, (rng() < 0.5 ? -1 : 1) * (thick / 2 + 0.25 + rng() * 0.45));
    deb.rotation.set(rng() * 0.5, rng() * TAU, rng() * 0.5);
    deb.castShadow = true;
    root.add(deb);
  }
}

function buildPillar(root, fx, fz, rng, M) {
  // 基座
  const base = new THREE.Mesh(new THREE.BoxGeometry(1.28, 0.3, 1.28), M.concreteDark);
  base.position.y = 0.15; base.castShadow = true; base.receiveShadow = true;
  root.add(base);
  // 立着的两截断柱
  const d1 = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.5, 1.12, 12), M.concrete);
  d1.position.y = 0.3 + 0.56; d1.castShadow = true; d1.receiveShadow = true; root.add(d1);
  const d2 = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.44, 1.0, 12), M.concrete);
  d2.position.set(0.05, 0.3 + 1.12 + 0.5, 0.03);
  d2.rotation.set(0.05, rng() * TAU, -0.07);
  d2.castShadow = true; d2.receiveShadow = true; root.add(d2);
  // 断口碎块
  const cap = new THREE.Mesh(displacedRock(0.36, rng, 0.5, 1), M.concreteDark);
  cap.position.set(0.08, 0.3 + 2.14, 0.04);
  cap.rotation.set(rng(), rng() * TAU, rng() * 0.4);
  root.add(cap);
  // 柱顶钢筋
  const rbGeo = new THREE.CylinderGeometry(0.025, 0.025, 1, 5);
  for (let i = 0; i < 3; i++) {
    const a = rng() * TAU, r = 0.12 + rng() * 0.15, L = 0.5 + rng() * 0.45;
    const rb = new THREE.Mesh(rbGeo, M.rebar);
    rb.scale.y = L;
    rb.position.set(Math.cos(a) * r + 0.05, 0.3 + 2.3 + L * 0.4, Math.sin(a) * r);
    rb.rotation.set((rng() - 0.5) * 0.9, 0, (rng() - 0.5) * 0.9);
    root.add(rb);
  }
  // 倒下的那一截（朝本地 +X 躺倒）
  const fall = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.45, 1.08, 12), M.concrete);
  fall.position.set(fx, 0.42, fz);
  fall.rotation.set(0, rng() * TAU, Math.PI / 2 - 0.06);
  fall.castShadow = true; fall.receiveShadow = true;
  root.add(fall);
  for (let i = 0; i < 3; i++) {
    const s = 0.14 + rng() * 0.18;
    const deb = new THREE.Mesh(new THREE.BoxGeometry(s, s * 0.7, s * 0.9), M.concreteDark);
    deb.position.set((rng() - 0.5) * 2.2, s * 0.32, (rng() - 0.5) * 1.3);
    deb.rotation.set(rng(), rng() * TAU, rng());
    root.add(deb);
  }
}

// ---------------------------------------------------------------------------
// 入口：按地块生成一套固定布局的障碍（种子取 zone.id → 同一块地每次一样）
// ---------------------------------------------------------------------------
export function buildObstacles(scene, zone, opts = {}) {
  const rng = mulberry32(hashSeed('lost-obst-' + zone.id + '-' + (zone.r | 0)));
  const spawnX = opts.spawnX != null ? opts.spawnX : zone.spawnX;
  const spawnZ = opts.spawnZ != null ? opts.spawnZ : zone.spawnZ;
  const group = new THREE.Group();
  group.name = 'lost-obstacles';
  scene.add(group);

  const M = {
    rock: new THREE.MeshStandardMaterial({ color: 0x343841, roughness: 0.95, metalness: 0.04, flatShading: true, emissive: 0x0b141c, emissiveIntensity: 0.55 }),
    rock2: new THREE.MeshStandardMaterial({ color: 0x403a34, roughness: 0.98, flatShading: true, emissive: 0x120d0a, emissiveIntensity: 0.5 }),
    concrete: new THREE.MeshStandardMaterial({ color: 0x6c727a, roughness: 0.92, flatShading: true }),
    concreteDark: new THREE.MeshStandardMaterial({ color: 0x4a4f57, roughness: 0.95, flatShading: true }),
    brick: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true }),
    brickDebris: new THREE.MeshStandardMaterial({ color: 0x7a4638, roughness: 0.92, flatShading: true }),
    rebar: new THREE.MeshStandardMaterial({ color: 0x7a4f36, roughness: 0.55, metalness: 0.5 }),
    hazard: new THREE.MeshStandardMaterial({ color: 0xb08a2c, roughness: 0.8, emissive: 0x3a2c08, emissiveIntensity: 0.8 }),
    scorch: new THREE.MeshBasicMaterial({ map: scorchTexture(), transparent: true, opacity: 0.9, depthWrite: false, color: 0x0a0c12 }),
    ember: new THREE.MeshBasicMaterial({ color: 0xff8a3c, transparent: true, opacity: 0.88, blending: THREE.AdditiveBlending, depthWrite: false }),
    emberGeo: new THREE.SphereGeometry(0.1, 7, 6),
  };

  const items = [];
  const fits = (ax, az, bx, bz, r) => {
    // 都在地块内（留 3m 边）
    const lim = zone.r - 3.0;
    if (Math.hypot(ax - zone.x, az - zone.z) > lim) return false;
    if (Math.hypot(bx - zone.x, bz - zone.z) > lim) return false;
    // 出生点周围留空
    const cs = segSegClosest(spawnX, spawnZ, spawnX, spawnZ, ax, az, bx, bz);
    if (cs.d2 < Math.pow(5.8 + r, 2)) return false;
    // 与已有障碍留出可穿行的缝隙
    for (let i = 0; i < items.length; i++) {
      const o = items[i];
      const cc = segSegClosest(ax, az, bx, bz, o.ax, o.az, o.bx, o.bz);
      const gap = o.r + r + 2.7;
      if (cc.d2 < gap * gap) return false;
    }
    return true;
  };
  const place = (type) => {
    for (let tryN = 0; tryN < 70; tryN++) {
      if (type === 'meteor') {
        const R = 1.5 + rng() * 0.8;
        const r = R * 0.84;
        const a = rng() * TAU, d = Math.sqrt(rng()) * (zone.r - 5.5 - R);
        const x = zone.x + Math.cos(a) * d, z = zone.z + Math.sin(a) * d;
        if (!fits(x, z, x, z, r)) continue;
        const item = { type: 'meteor', ax: x, az: z, bx: x, bz: z, r, h: R * 1.34 };
        const root = new THREE.Group();
        root.position.set(x, 0, z);
        buildMeteor(root, R, rng, M);
        group.add(root);
        items.push(item);
        return;
      }
      if (type === 'wall') {
        const len = 4.2 + rng() * 1.8;
        const yaw = rng() * Math.PI;
        const half = len * 0.5 - 0.15;
        const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
        const a = rng() * TAU, d = Math.sqrt(rng()) * (zone.r - 6 - len * 0.5);
        const x = zone.x + Math.cos(a) * d, z = zone.z + Math.sin(a) * d;
        const ax = x - cosY * half, az = z + sinY * half;
        const bx = x + cosY * half, bz = z - sinY * half;
        const r = 0.38;
        if (!fits(ax, az, bx, bz, r)) continue;
        const item = { type: 'wall', ax, az, bx, bz, r, h: 2.7 };
        const root = new THREE.Group();
        root.position.set(x, 0, z);
        buildWall(root, yaw, len, rng, M);
        group.add(root);
        items.push(item);
        return;
      }
      if (type === 'pillar') {
        const yaw = rng() * TAU;
        const fx = 0.95 + rng() * 0.28, fz = (rng() - 0.5) * 0.3;
        const a = rng() * TAU, d = Math.sqrt(rng()) * (zone.r - 5 - fx);
        const x = zone.x + Math.cos(a) * d, z = zone.z + Math.sin(a) * d;
        const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
        const bx = x + fx * cosY + fz * sinY;
        const bz = z - fx * sinY + fz * cosY;
        const r = 0.46;
        if (!fits(x, z, bx, bz, r)) continue;
        const item = { type: 'pillar', ax: x, az: z, bx, bz, r, h: 2.6 };
        const root = new THREE.Group();
        root.position.set(x, 0, z);
        root.rotation.y = yaw;
        buildPillar(root, fx, fz, rng, M);
        group.add(root);
        items.push(item);
        return;
      }
    }
  };
  const nMeteor = Math.round(zone.r / 6.8);
  const nWall = Math.round(zone.r / 9.5);
  const nPillar = Math.round(zone.r / 7.8);
  for (let i = 0; i < nMeteor; i++) place('meteor');
  for (let i = 0; i < nWall; i++) place('wall');
  for (let i = 0; i < nPillar; i++) place('pillar');

  return {
    items, group,
    update(t) { M.ember.opacity = 0.72 + 0.22 * Math.sin(t * 3.4); },
    dispose() {
      scene.remove(group);
      group.traverse((o) => { if (o.isMesh && o.geometry) o.geometry.dispose(); });
      for (const k in M) if (M[k] && M[k].dispose) M[k].dispose();
    },
  };
}
