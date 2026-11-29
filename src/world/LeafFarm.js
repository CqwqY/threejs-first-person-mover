// 职责：增量玩法「落叶 → 挎包 → 卖学币 → 升级」。
//
// 设计（为什么这么做，而不是简单「捡叶子卖钱」）：
//   - 增量游戏的粘性来自「数值涨得快 + 自动化进化」，所以升级链是：
//     容量 → 吸取半径 → 单价 → 刷新速度 → 自动吸取（挂机）。每一档都能立刻看见数字变大。
//   - 落叶只在玩家周围刷（跟随玩家），不做全岛固定点：省内存、永远有得捡、换图也不用重配。
//   - 纯客户端：落叶不同步（各人捡各的，避免抢叶子的联机争议）；收益走 Shop.addCoins（已有云同步）。
//   - 存档：升级/挎包存 localStorage（与钱包同一账号维度），刷新只存「累计卖出」数字。
//
// 静默失效护栏（AGENTS.md）：
//   ① 所有累加字段（_spawnAcc / _bob 等）在构造时给初值；
//   ② 不写空 catch；存档失败要出声（console.warn）；
//   ③ 只有普通 Mesh 的 visible，不碰 SkinnedMesh；叶子无碰撞体，不影响 trimesh 烘焙；
//   ④ 卖钱必须校验容量/数量，负数或 NaN 一律拦下，否则学币会被刷成天文数字。
import * as THREE from 'three';
import { Config } from '../config.js';
import { addCoins } from '../player/Shop.js';

const SAVE_KEY = 'fp_leaffarm_v1';
const MAX_LEAVES = 60;           // 同屏落叶上限（池化，不无限增长）
const BASE_SPAWN_SEC = 0.9;      // 基础刷新间隔（秒）
const BASE_PICK_R = 2.4;         // 基础吸取半径（米）
const BASE_CAP = 12;             // 基础挎包容量（片）
const SPAWN_R_MIN = 6;           // 刷新环内半径
const SPAWN_R_MAX = 22;          // 刷新环外半径
const LEAF_LIFE = 45;            // 落叶未捡存在时长（秒）

// 4 种落叶：越稀有越值钱，刷新权重越低
const KINDS = [
  { name: '槐叶', color: 0x8fbf5a, value: 3, weight: 50, size: 0.34 },
  { name: '银杏', color: 0xf2c53d, value: 8, weight: 28, size: 0.30 },
  { name: '枫叶', color: 0xd45a36, value: 18, weight: 16, size: 0.40 },
  { name: '金叶', color: 0xffd700, value: 45, weight: 6, size: 0.28 },
];

// 升级表：cost(n) 是买第 n 级的价格（n 从当前等级算起）
const UPGRADES = [
  { id: 'cap', name: '挎包容量', desc: '每级 +6 片', max: 12, cost: (n) => 40 + n * 30 },
  { id: 'radius', name: '吸取范围', desc: '每级 +0.8 米', max: 12, cost: (n) => 55 + n * 40 },
  { id: 'value', name: '叶片品相', desc: '每级售价 +25%', max: 10, cost: (n) => 80 + n * 65 },
  { id: 'spawn', name: '落叶速度', desc: '每级刷新快 12%', max: 10, cost: (n) => 70 + n * 55 },
  { id: 'auto', name: '自动吸取', desc: '解锁后走进范围自动收', max: 4, cost: (n) => 150 + n * 180 },
];

function defaultSave() {
  return {
    levels: { cap: 0, radius: 0, value: 0, spawn: 0, auto: 0 },
    bag: {},          // kind name -> 片数
    sold: 0,          // 累计卖出的学币
    totalLeaves: 0,   // 累计捡的片数（纯成就感数字）
  };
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

// 程序化叶片几何：一片带中脉的椭圆薄片，正反面都看得见
function makeLeafGeo(size) {
  const g = new THREE.BufferGeometry();
  const pts = [];
  const seg = 6;
  for (let i = 0; i < seg; i++) {
    const a0 = -Math.PI / 2 + Math.PI * i / seg;
    const a1 = -Math.PI / 2 + Math.PI * (i + 1) / seg;
    const r0 = Math.cos(a0) * size, z0 = Math.sin(a0) * size * 1.5;
    const r1 = Math.cos(a1) * size, z1 = Math.sin(a1) * size * 1.5;
    pts.push(0, 0, z0, r1, 0, z1, r0, 0, z0);
    pts.push(0, 0, z0, 0, 0, z1, r1, 0, z1);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  g.computeVertexNormals();
  return g;
}

export function createLeafFarm(scene, opts = {}) {
  const {
    getPlayer = () => null,
    getBoundary = () => null,
    getProfile = () => null,
    onToast = () => {},
    onCoins = () => {},
  } = opts;

  let save = loadSave(getProfile());
  const leaves = [];        // 池中的落叶 { mesh, kind, life, spin, bob }
  const geoByKind = KINDS.map((k) => makeLeafGeo(k.size));
  const matByKind = KINDS.map((k) => new THREE.MeshStandardMaterial({
    color: k.color, roughness: 0.85, metalness: 0, side: THREE.DoubleSide,
    emissive: k.color, emissiveIntensity: 0.12,
  }));
  const group = new THREE.Group();
  group.name = '落叶农场';
  scene.add(group);

  let _spawnAcc = 0;
  let _bob = 0;
  let _hintAt = 0;

  function cap() { return BASE_CAP + save.levels.cap * 6; }
  function pickRadius() { return BASE_PICK_R + save.levels.radius * 0.8; }
  function valueMul() { return 1 + save.levels.value * 0.25; }
  function spawnSec() { return BASE_SPAWN_SEC * Math.pow(0.88, save.levels.spawn); }
  function autoRadius() { return save.levels.auto > 0 ? 1.2 + save.levels.auto * 0.9 : 0; }
  function bagCount() { return KINDS.reduce((s, k) => s + (save.bag[k.name] || 0), 0); }
  function bagValue() {
    return KINDS.reduce((s, k) => s + (save.bag[k.name] || 0) * k.value, 0) * valueMul();
  }

  function pickKind() {
    const total = KINDS.reduce((s, k) => s + k.weight, 0);
    let r = Math.random() * total;
    for (let i = 0; i < KINDS.length; i++) {
      r -= KINDS[i].weight;
      if (r <= 0) return i;
    }
    return 0;
  }

  function spawnOne() {
    if (leaves.length >= MAX_LEAVES) return;
    const p = getPlayer();
    if (!p) return;
    const b = getBoundary();
    const a = Math.random() * Math.PI * 2;
    const r = SPAWN_R_MIN + Math.random() * (SPAWN_R_MAX - SPAWN_R_MIN);
    let x = p.x + Math.cos(a) * r;
    let z = p.z + Math.sin(a) * r;
    // 不刷出边界（留 2m 余量）：空场地没有边界就照刷
    if (b) {
      if (x < b.minX + 2 || x > b.maxX - 2 || z < b.minZ + 2 || z > b.maxZ - 2) return;
    }
    const ki = pickKind();
    const mesh = new THREE.Mesh(geoByKind[ki], matByKind[ki]);
    mesh.position.set(x, 0.12 + Math.random() * 0.06, z);
    mesh.rotation.set(-Math.PI / 2 + (Math.random() - 0.5) * 0.4, Math.random() * Math.PI, 0);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    group.add(mesh);
    leaves.push({ mesh, ki, life: LEAF_LIFE, spin: (Math.random() - 0.5) * 0.8, bob: Math.random() * 6.28 });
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

  function tryCollectNear() {
    const p = getPlayer();
    if (!p) return;
    const r = pickRadius();
    const auto = autoRadius();
    let got = null;
    for (let i = leaves.length - 1; i >= 0; i--) {
      const leaf = leaves[i];
      const dx = leaf.mesh.position.x - p.x, dz = leaf.mesh.position.z - p.z;
      const dy = Math.abs(leaf.mesh.position.y - (p.y - Config.PLAYER_HEIGHT * 0.5));
      const d = Math.sqrt(dx * dx + dz * dz);
      // 自动档：范围内直接收；手动档：走近 1.4m 才收（避免站原地自动吸满）
      const reach = auto > 0 ? Math.max(r, auto) : Math.min(r, 1.4);
      if (d <= reach && dy < 2.2) { collect(leaf); got = leaf; }
    }
    if (got && bagCount() >= cap()) {
      const now = performance.now();
      if (now - _hintAt > 3000) {
        _hintAt = now;
        onToast('挎包满了（' + cap() + '片），去找小满卖掉');
      }
    }
  }

  // 手动拾取键（E）：与现有掉落物共用按键，由 Game 在无掉落物目标时转发过来
  function pickupByHand() {
    const p = getPlayer();
    if (!p) return false;
    if (bagCount() >= cap()) { onToast('挎包满了，先卖掉'); return false; }
    let best = null, bestD = pickRadius();
    for (const leaf of leaves) {
      const dx = leaf.mesh.position.x - p.x, dz = leaf.mesh.position.z - p.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < bestD) { best = leaf; bestD = d; }
    }
    if (!best) return false;
    collect(best);
    onToast('捡到 ' + KINDS[best.ki].name + '（挎包 ' + bagCount() + '/' + cap() + '）');
    return true;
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
    // 从钱包读余额、直接扣：复用 Shop 的 addCoins 负值入口（它自己 clamp 到 0）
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
    _bob += dt;
    _spawnAcc += dt;
    const sec = spawnSec();
    while (_spawnAcc >= sec) {
      _spawnAcc -= sec;
      spawnOne();
    }
    // 已落地的叶子慢慢飘动（视觉），超时消失（防止堆满池）
    for (let i = leaves.length - 1; i >= 0; i--) {
      const leaf = leaves[i];
      leaf.life -= dt;
      if (leaf.life <= 0) {
        group.remove(leaf.mesh);
        leaves.splice(i, 1);
        continue;
      }
      leaf.mesh.rotation.z += leaf.spin * dt;
      leaf.mesh.position.y = 0.12 + Math.sin(_bob * 1.5 + leaf.bob) * 0.04;
    }
    tryCollectNear();
  }

  function clear() {
    for (const leaf of leaves) group.remove(leaf.mesh);
    leaves.length = 0;
    _spawnAcc = 0;
  }

  function getInfo() {
    return {
      save, kinds: KINDS, upgrades: UPGRADES,
      cap: cap(), count: bagCount(), value: Math.floor(bagValue()),
      levels: save.levels, sold: save.sold, totalLeaves: save.totalLeaves,
      radius: pickRadius(), spawnSec: spawnSec(), auto: autoRadius(),
    };
  }

  return {
    update, clear, pickupByHand, sellAll, buyUpgrade, getInfo,
    group,
  };
}
