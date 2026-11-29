// 职责：落叶收集玩法 —— 固定落叶区飘落 + 假物理 + 工具收集 + 挎包卖钱升级。
//
// 手感设计（为什么这么做）：
//   - **不在玩家附近刷**：落叶只在固定「落叶区」（树冠下）生成，玩家得走过去找叶子。
//   - **假物理**：从 3~5m 高处落体，钟摆式左右摇 + 绕自身转 + 空气阻力，落地后贴地；
//     风会缓慢推地上的叶子漂一点，看起来像真的被吹动，而不是悬浮的说明牌。
//   - **真实叶形**：4 种叶子用轮廓几何 + 中脉画线，不是三角片。
//   - **收集靠工具**：徒手 = 准星点一片收一片；钉耙/扫把 = 按住攻击键范围收（3/8 片）。
//   - **增量骨架**：卖钱 → 容量/单价/工具效率升级（自动化进化），数字涨得快。
//
// 静默失效护栏（AGENTS.md）：
//   ① 累加字段（_spawnAcc/_bob/_wind 等）在构造时给初值；
//   ② 不写空 catch；存档失败 console.warn；
//   ③ 只有普通 Mesh 的 visible，不碰 SkinnedMesh；叶子无碰撞体，不影响 trimesh 烘焙；
//   ④ 卖钱校验数量/NaN，防刷钱；
//   ⑤ 每帧落地检测只改叶子自身 mesh，绝不写 localState（否则玩家被拽走）。
import * as THREE from 'three';
import { Config } from '../config.js';
import { addCoins } from '../player/Shop.js';

const SAVE_KEY = 'fp_leaffarm_v2';
const MAX_LEAVES = 80;
const BASE_SPAWN_SEC = 1.4;
const BASE_CAP = 16;
const LEAF_LIFE = 60;
const GROUND_Y = 0.05;   // 落地高度（贴地一点点，避免 z-fighting）
const GRAVITY = 3.2;     // 假物理：比真实重力慢，叶子飘着落（m/s²）
const AIR_DRAG = 0.72;   // 水平空气阻力（每秒保留比例）
const TERMINAL_V = 1.35; // 终端下落速度（m/s），慢到像叶子

// 4 种叶：轮廓类型 / 颜色 / 中脉色 / 价值 / 刷新权重 / 尺寸
const KINDS = [
  { name: '槐叶', color: 0x7fb050, vein: 0x4a7a30, shape: 'oval', value: 3, weight: 50, size: 0.30 },
  { name: '银杏', color: 0xf0c93c, vein: 0xc79a20, shape: 'fan', value: 8, weight: 28, size: 0.30 },
  { name: '枫叶', color: 0xd1512f, vein: 0x963520, shape: 'maple', value: 18, weight: 16, size: 0.38 },
  { name: '金叶', color: 0xffd84a, vein: 0xd9a516, shape: 'maple', value: 45, weight: 6, size: 0.28 },
];

const UPGRADES = [
  { id: 'cap', name: '挎包容量', desc: '每级 +8 片', max: 12, cost: (n) => 40 + n * 30 },
  { id: 'value', name: '叶片品相', desc: '每级售价 +25%', max: 10, cost: (n) => 80 + n * 65 },
  { id: 'spawn', name: '落叶速度', desc: '每级刷新快 12%', max: 10, cost: (n) => 70 + n * 55 },
  { id: 'junk', name: '工具熟练', desc: '钉耙/扫把每次多收 1 片', max: 6, cost: (n) => 120 + n * 100 },
];

function defaultSave() {
  return { levels: { cap: 0, value: 0, spawn: 0, junk: 0 }, bag: {}, sold: 0, totalLeaves: 0 };
}

function loadSave(profile) {
  const id = profile ? (profile.username || profile.nickname || '') : '';
  const key = SAVE_KEY + '__' + (id || 'guest');
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) {
    console.warn('[leaf] 存档读取失败，用新档', e);
  }
  const d = defaultSave();
  if (!raw || typeof raw !== 'object') return d;
  for (const u of UPGRADES) {
    const n = Number(raw.levels && raw.levels[u.id]);
    d.levels[u.id] = Number.isFinite(n) ? Math.max(0, Math.min(u.max, Math.floor(n))) : 0;
  }
  if (raw.bag && typeof raw.bag === 'object') {
    for (const k of KINDS) {
      const n = Number(raw.bag[k.name]);
      if (Number.isFinite(n) && n > 0) d.bag[k.name] = Math.floor(n);
    }
  }
  d.sold = Number.isFinite(Number(raw.sold)) ? Math.max(0, Math.floor(Number(raw.sold))) : 0;
  d.totalLeaves = Number.isFinite(Number(raw.totalLeaves)) ? Math.max(0, Math.floor(Number(raw.totalLeaves))) : 0;
  return d;
}

function saveSave(profile, data) {
  const id = profile ? (profile.username || profile.nickname || '') : '';
  const key = SAVE_KEY + '__' + (id || 'guest');
  try { localStorage.setItem(key, JSON.stringify(data)); } catch (e) {
    console.warn('[leaf] 存档写入失败（本次会话仍有效）', e);
  }
}

// ---- 真实叶形轮廓几何（单位尺寸 1，后面按 size 缩放）----
function leafShape(kind) {
  const pts = [];
  if (kind.shape === 'fan') {
    // 银杏：扇形，底部收窄成柄，顶部圆弧带中间缺口
    pts.push([0, -0.5]);
    for (let i = 0; i <= 12; i++) {
      const a = Math.PI * (0.15 + 0.7 * i / 12);
      pts.push([Math.cos(a) * 0.62, -0.10 + Math.sin(a) * 0.82]);
    }
    pts.push([0, -0.5]);
  } else if (kind.shape === 'maple') {
    // 枫叶：5 裂掌状，锯齿用多个尖点
    const lobes = [
      [-0.05, -0.5], [-0.18, -0.20], [-0.62, -0.08], [-0.42, 0.10],
      [-0.72, 0.32], [-0.30, 0.34], [-0.34, 0.72], [0, 0.48],
      [0.34, 0.72], [0.30, 0.34], [0.72, 0.32], [0.42, 0.10],
      [0.62, -0.08], [0.18, -0.20], [0.05, -0.5],
    ];
    pts.push(...lobes);
  } else {
    // 椭圆（槐叶）：两端尖，中间宽
    pts.push([0, -0.5]);
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const a = Math.PI * t;
      pts.push([Math.cos(a) * 0.42, -0.5 + t]);
    }
    pts.push([0, 0.5]);
  }
  return pts;
}

function makeLeafMesh(kind) {
  const g = new THREE.BufferGeometry();
  const pts = leafShape(kind);
  // ⚠ 顶点 0 必须是叶子内部中心（扇形剖分的扇形心），轮廓点从 1 开始。
  //   之前用 pts[0]（柄尖，在边界上）当扇形心 → 三角形覆盖不全、叶片缺角畸形。
  const pos = [0, 0, 0];
  for (const p of pts) pos.push(p[0] * kind.size, 0, p[1] * kind.size);
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const idx = [];
  const n = pts.length;
  for (let i = 1; i <= n; i++) idx.push(0, i, i === n ? 1 : i + 1); // 末片闭合回第一个轮廓点
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
    color: kind.color, roughness: 0.82, metalness: 0, side: THREE.DoubleSide,
    emissive: kind.color, emissiveIntensity: 0.08,
  }));

  // 中脉：一根细线，从柄到叶尖（颜色比叶面深）
  const vg = new THREE.BufferGeometry();
  const maxY = Math.max(...pts.map((p) => p[1])) * kind.size;
  const minY = Math.min(...pts.map((p) => p[1])) * kind.size;
  vg.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0.002, minY, 0, 0.002, maxY,
  ], 3));
  const vein = new THREE.LineSegments(vg, new THREE.LineBasicMaterial({ color: kind.vein }));
  mesh.add(vein);
  return mesh;
}

// 固定落叶区：按边界比例分布 12 处（树冠位置），不在玩家附近生成
function makeZones(boundary) {
  const b = boundary || { minX: -80, maxX: 80, minZ: -155, maxZ: 155 };
  const spanX = b.maxX - b.minX, spanZ = b.maxZ - b.minZ;
  const spots = [
    [0.14, 0.12], [0.30, 0.20], [0.52, 0.10], [0.75, 0.18], [0.88, 0.32],
    [0.18, 0.45], [0.40, 0.38], [0.62, 0.52], [0.84, 0.60],
    [0.12, 0.72], [0.35, 0.82], [0.68, 0.88],
  ];
  return spots.map(([u, v]) => ({
    x: b.minX + spanX * u,
    z: b.minZ + spanZ * v,
    r: 5.5 + Math.random() * 2.5,
  }));
}

export function createLeafFarm(scene, opts = {}) {
  const {
    getPlayer = () => null,
    getBoundary = () => null,
    getProfile = () => null,
    onToast = () => {},
    onCoins = () => {},
    getTool = () => 'hand',  // 'hand' | 'rake' | 'broom'，由 Game 从技能槽读
  } = opts;

  let save = loadSave(getProfile());
  const leaves = [];
  const group = new THREE.Group();
  group.name = '落叶';
  scene.add(group);

  let zones = [];
  let _spawnAcc = 0;
  let _windT = 0;
  let _windX = 0, _windZ = 0;
  let _sweepAcc = 0;

  function cap() { return BASE_CAP + save.levels.cap * 8; }
  function valueMul() { return 1 + save.levels.value * 0.25; }
  function spawnSec() { return BASE_SPAWN_SEC * Math.pow(0.88, save.levels.spawn); }
  function bonus() { return save.levels.junk; }
  function bagCount() { return KINDS.reduce((s, k) => s + (save.bag[k.name] || 0), 0); }
  function bagValue() { return KINDS.reduce((s, k) => s + (save.bag[k.name] || 0) * k.value, 0) * valueMul(); }

  function ensureZones() {
    const b = getBoundary();
    const key = b ? [b.minX, b.maxX, b.minZ, b.maxZ].join(',') : 'default';
    if (!zones.length || zones._key !== key) {
      zones = makeZones(b);
      zones._key = key;
    }
  }

  function pickKind() {
    const total = KINDS.reduce((s, k) => s + k.weight, 0);
    let r = Math.random() * total;
    for (let i = 0; i < KINDS.length; i++) { r -= KINDS[i].weight; if (r <= 0) return i; }
    return 0;
  }

  function spawnOne() {
    if (leaves.length >= MAX_LEAVES) return;
    ensureZones();
    const zone = zones[Math.floor(Math.random() * zones.length)];
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * zone.r;
    const ki = pickKind();
    const mesh = makeLeafMesh(KINDS[ki]);
    const startY = 3 + Math.random() * 2;
    mesh.position.set(zone.x + Math.cos(a) * r, startY, zone.z + Math.sin(a) * r);
    mesh.rotation.set((Math.random() - 0.5) * 0.6, Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.6);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    group.add(mesh);
    leaves.push({
      mesh, ki, life: LEAF_LIFE,
      vy: 0, vx: (Math.random() - 0.5) * 0.5, vz: (Math.random() - 0.5) * 0.5,
      fall: true, phase: Math.random() * Math.PI * 2, spin: (Math.random() - 0.5) * 1.2,
    });
  }

  function collect(leaf) {
    const k = KINDS[leaf.ki];
    save.bag[k.name] = (save.bag[k.name] || 0) + 1;
    save.totalLeaves++;
    group.remove(leaf.mesh);
    const i = leaves.indexOf(leaf);
    if (i >= 0) leaves.splice(i, 1);
    saveSave(getProfile(), save);
  }

  // 徒手：准星点一片（由 Game 射线命中后调用），手机点屏幕也是这条
  function pickupOne(leaf) {
    if (!leaf) return false;
    if (bagCount() >= cap()) { onToast('挎包满了（' + cap() + '片），去找小满卖掉'); return false; }
    const name = KINDS[leaf.ki].name;
    collect(leaf);
    onToast('捡到 ' + name + '（挎包 ' + bagCount() + '/' + cap() + '）');
    return true;
  }

  // 工具：按住攻击键，范围收（不用射线，扫身边一圈）
  function sweep() {
    const p = getPlayer();
    if (!p) return 0;
    const tool = getTool();
    if (tool === 'hand') return 0;
    const range = tool === 'broom' ? 3.4 : 2.2;
    const want = (tool === 'broom' ? 8 : 3) + bonus();
    let got = 0;
    for (let i = leaves.length - 1; i >= 0 && got < want; i--) {
      const leaf = leaves[i];
      const dx = leaf.mesh.position.x - p.x, dz = leaf.mesh.position.z - p.z;
      if (dx * dx + dz * dz <= range * range) {
        if (bagCount() >= cap()) { onToast('挎包满了，先卖掉'); break; }
        collect(leaf);
        got++;
      }
    }
    return got;
  }

  function sellAll() {
    const n = bagCount();
    if (n <= 0) { onToast('挎包是空的，先去捡叶子'); return { ok: false }; }
    const value = Math.floor(bagValue());
    for (const k of KINDS) delete save.bag[k.name];
    save.sold += value;
    saveSave(getProfile(), save);
    const coins = addCoins(getProfile(), value);
    onCoins(coins);
    onToast('卖了 ' + n + ' 片叶子，得到 ' + value + ' 学币（余额 ' + coins + '）');
    return { ok: true, value, coins };
  }

  function buyUpgrade(id) {
    const u = UPGRADES.find((x) => x.id === id);
    if (!u) return { ok: false, reason: '没有这项升级' };
    const n = save.levels[id];
    if (n >= u.max) return { ok: false, reason: '已经满级' };
    const price = u.cost(n);
    const before = addCoins(getProfile(), 0);
    if (before < price) return { ok: false, reason: '学币不够（还差 ' + (price - before) + '）' };
    const coins = addCoins(getProfile(), -price);
    save.levels[id] = n + 1;
    saveSave(getProfile(), save);
    onCoins(coins);
    onToast(u.name + ' 升到 ' + (n + 1) + ' 级，花费 ' + price + ' 学币');
    return { ok: true, coins, level: n + 1 };
  }

  function update(dt) {
    if (!(dt > 0)) return;
    _spawnAcc += dt;
    _windT += dt;
    _windX = Math.sin(_windT * 0.23) * 0.16 + Math.sin(_windT * 0.07) * 0.08;
    _windZ = Math.cos(_windT * 0.19) * 0.14 + Math.sin(_windT * 0.05) * 0.07;

    const sec = spawnSec();
    while (_spawnAcc >= sec) { _spawnAcc -= sec; spawnOne(); }

    for (let i = leaves.length - 1; i >= 0; i--) {
      const leaf = leaves[i];
      leaf.life -= dt;
      if (leaf.life <= 0) { group.remove(leaf.mesh); leaves.splice(i, 1); continue; }
      const pos = leaf.mesh.position;
      if (leaf.fall) {
        leaf.vy = Math.max(-TERMINAL_V, leaf.vy - GRAVITY * dt);
        leaf.vx = (leaf.vx + (_windX + Math.sin(_windT * 1.7 + leaf.phase) * 0.5) * dt) * Math.pow(AIR_DRAG, dt);
        leaf.vz = (leaf.vz + (_windZ + Math.cos(_windT * 1.4 + leaf.phase) * 0.5) * dt) * Math.pow(AIR_DRAG, dt);
        pos.x += leaf.vx * dt;
        pos.z += leaf.vz * dt;
        pos.y += leaf.vy * dt;
        leaf.mesh.rotation.x += leaf.spin * dt * 1.6;
        leaf.mesh.rotation.z += leaf.spin * dt;
        if (pos.y <= GROUND_Y) {
          pos.y = GROUND_Y;
          leaf.fall = false;
          leaf.vy = 0;
          leaf.mesh.rotation.x = -Math.PI / 2 + (Math.random() - 0.5) * 0.3;
          leaf.mesh.rotation.z = Math.random() * Math.PI * 2;
        }
      } else {
        pos.x += _windX * dt * 0.6;
        pos.z += _windZ * dt * 0.6;
        pos.y = GROUND_Y + Math.sin(_windT * 2 + leaf.phase) * 0.006;
      }
    }
  }

  // 持续扫：由 Game 每帧在攻击键按住时调用（限制频率，防止一秒收光）
  function updateToolHeld(dt, held) {
    if (!held) { _sweepAcc = 0; return 0; }
    _sweepAcc += dt;
    if (_sweepAcc < 0.28) return 0;
    _sweepAcc = 0;
    return sweep();
  }

  function clear() {
    for (const leaf of leaves) group.remove(leaf.mesh);
    leaves.length = 0;
    _spawnAcc = 0;
    zones = [];
  }

  function getInfo() {
    return {
      save, kinds: KINDS, upgrades: UPGRADES,
      cap: cap(), count: bagCount(), value: Math.floor(bagValue()),
      levels: save.levels, sold: save.sold, totalLeaves: save.totalLeaves,
      onGround: leaves.filter((l) => !l.fall).length,
      falling: leaves.filter((l) => l.fall).length,
    };
  }

  // 给 Game 射线用：返回可被点击的叶子 mesh 列表
  function pickables() { return leaves.map((l) => l.mesh); }
  function leafFromMesh(mesh) { return leaves.find((l) => l.mesh === mesh) || null; }

  return {
    update, updateToolHeld, clear, pickupOne, sellAll, buyUpgrade,
    getInfo, pickables, leafFromMesh, group,
  };
}
