// 学生 NPC（客户端表现）：服务端权威位置，客户端渲染 + 程序化违纪挂件 + 头顶气泡。
//
// 违纪位掩码 viol：1=没戴红领巾 2=没戴校卡 4=穿奇怪衣服（可组合）。
// 外观 = 现成人物模型(student.glb) + 代码生成的挂件：
//   红领巾 = 脖子上一块红三角（守纪才有）；校卡 = 胸前小白牌（守纪才有）；
//   奇装   = **整个人按部位涂成彩虹多色**（每个网格不同 hue，而非全身一色）。
// ⚠ 绝不对 SkinnedMesh 做双面收敛（骨骼矩阵可带镜像 → 人整只消失，见 MEMORY 静默失效 #6）。
//
// 头顶气泡：靠近玩家(REACH 内)才显示；有违纪显示 ❌ + 缺失物图标，守纪显示 ✓。
// 物理碰撞：服务端给权威目标位置，客户端用 moveSphereWorld 把显示位置推出碰撞体
//   （服务端不带场景碰撞体，精确避障只能放客户端；服务端另有粗粒度区域避让兜底）。
//
// 交互：靠近按 F → 打开状况面板（扣分/离开），手机上底部标准互动按钮也列「查看学生」。
import * as THREE from 'three';
import { createPlayerModel } from './PlayerModel.js';
import { enableDynamicLighting } from '../world/Lights.js';
import { moveSphereWorld } from '../world/collision/worldQuery.js';

const REACH = 8;          // 交互/扣分距离（米）
const BUBBLE_REACH = 10;  // 头顶气泡显示距离（米）
const NPC_RADIUS = 0.38;  // NPC 碰撞半径（米）

// 违纪中文名（面板与气泡用）
export const VIOL_LABEL = { 1: '没戴红领巾', 2: '没戴校卡', 4: '穿奇怪衣服' };

export class SchoolNpcManager {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.npcs = new Map();     // id -> { model, viol, x, y, z, target:Vector3, bubble }
    this.getPlayer = opts.getPlayer || (() => null);
    this.getColliders = opts.getColliders || (() => []);
    this.onFineResult = opts.onFineResult || (() => {});
    this.sendFine = opts.sendFine || (() => {});
    this.wantLevel = 0;
    this._miss = new Map();
    this._sel = null;          // 当前靠近的 NPC（面板用）
  }

  _makeAccessories(viol) {
    const g = new THREE.Group();
    if (!(viol & 1)) {
      const scarf = new THREE.Mesh(
        new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([
          0, 1.45, 0.18, -0.12, 1.28, 0.2, 0.12, 1.28, 0.2,
        ], 3)),
        new THREE.MeshBasicMaterial({ color: 0xd72b2b, side: THREE.DoubleSide }),
      );
      scarf.name = 'scarf'; g.add(scarf);
    }
    if (!(viol & 2)) {
      const card = new THREE.Mesh(
        new THREE.PlaneGeometry(0.12, 0.18),
        new THREE.MeshBasicMaterial({ color: 0xf5f5f5, side: THREE.DoubleSide }),
      );
      card.position.set(0, 1.15, 0.24);
      card.name = 'idcard'; g.add(card);
    }
    if (viol & 4) g.userData.oddClothes = true;
    return g;
  }

  // 奇装：整个人按网格序号涂成不同 hue（彩虹多色），不是全身一个荧光色。
  _rainbow(model) {
    let i = 0;
    model.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const painted = mats.map((m) => {
        if (!m || !m.color) return m;
        const c = m.clone();
        const hue = (i++ * 0.173) % 1; // 黄金比步进，相邻部位色差大
        c.color.setHSL(hue, 0.92, 0.58);
        return c;
      });
      o.material = Array.isArray(o.material) ? painted : painted[0];
    });
  }

  // 头顶气泡 canvas：守纪 ✓ 绿；违纪 ❌ 红 + 缺失物文字
  _makeBubble(viol) {
    const missing = [1, 2, 4].filter((b) => viol & b).map((b) => VIOL_LABEL[b]);
    const cv = typeof document !== 'undefined' && document.createElement
      ? document.createElement('canvas') : null;
    if (!cv) return null;
    cv.width = 256; cv.height = 72;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, 256, 72);
    const bad = missing.length > 0;
    ctx.fillStyle = bad ? 'rgba(150,32,32,.92)' : 'rgba(30,120,60,.92)';
    ctx.beginPath(); ctx.roundRect(4, 4, 248, 56, 12); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 30px system-ui,"Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(bad ? '✕ ' + missing.join(' · ') : '✓ 仪容规范', 128, 32);
    // 气泡小尖角
    ctx.beginPath(); ctx.moveTo(120, 60); ctx.lineTo(136, 60); ctx.lineTo(128, 70); ctx.fill();
    const tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
    sp.scale.set(2.6, 0.73, 1);
    sp.position.y = 2.7;
    sp.renderOrder = 12;
    sp.name = 'violBubble';
    sp.visible = false;
    return sp;
  }

  add(id, data) {
    if (this.npcs.has(id)) return this.npcs.get(id);
    const viol = data.viol | 0;
    const model = createPlayerModel('', 'boy', '#ffd166');
    model.position.set(data.x || 0, data.y || 0, data.z || 0);
    const acc = this._makeAccessories(viol);
    model.add(acc);
    if (acc.userData.oddClothes) this._rainbow(model);
    enableDynamicLighting(model);
    const bubble = this._makeBubble(viol);
    if (bubble) model.add(bubble);
    this.scene.add(model);
    const npc = {
      id, model, viol, bubble,
      x: data.x || 0, y: data.y || 0, z: data.z || 0,
      yaw: data.yaw || 0,
      target: new THREE.Vector3(data.x || 0, data.y || 0, data.z || 0),
    };
    this.npcs.set(id, npc);
    this._miss.delete(id);
    return npc;
  }

  // 快照增量：缺席连续 ~2s 才删（防 join/快照空窗误删）
  applySnapshot(list) {
    const seen = new Set();
    for (const d of list || []) {
      if (!d || !d.id) continue;
      seen.add(d.id);
      let npc = this.npcs.get(d.id);
      if (!npc) npc = this.add(d.id, d);
      if (Number.isFinite(d.x) && Number.isFinite(d.z)) {
        npc.x = d.x; npc.y = d.y || 0; npc.z = d.z;
        npc.target.set(d.x, d.y || 0, d.z);
      }
      if (Number.isFinite(d.yaw)) npc.yaw = d.yaw;
    }
    for (const [id, npc] of this.npcs) {
      if (seen.has(id)) { this._miss.set(id, 0); continue; }
      const m = (this._miss.get(id) || 0) + 1;
      this._miss.set(id, m);
      if (m > 40) {
        this.scene.remove(npc.model);
        this.npcs.delete(id);
        this._miss.delete(id);
      }
    }
  }

  update(dt) {
    const p = this.getPlayer();
    const colliders = this.getColliders();
    for (const npc of this.npcs.values()) {
      // 朝服务端目标推进（客户端插值，快照 20Hz）
      const m = npc.model;
      const k = Math.min(1, dt * 12);
      m.position.lerp(npc.target, k);
      // 物理修正：把显示位置推出碰撞体（避免穿墙）。moveSphereWorld 原地改 s。
      if (colliders && colliders.length) {
        const s = { x: m.position.x, y: m.position.y + 0.9, z: m.position.z, vx: 0, vy: 0, vz: 0, grounded: true };
        moveSphereWorld(colliders, s, dt, NPC_RADIUS, { climb: false });
        if (Number.isFinite(s.x) && Number.isFinite(s.z)) {
          m.position.x = s.x; m.position.z = s.z;
        }
      }
      m.rotation.y = npc.yaw;
      // 头顶气泡：靠近才显示
      if (npc.bubble && p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
        const d = Math.hypot(npc.x - p.x, npc.z - p.z);
        npc.bubble.visible = d < BUBBLE_REACH;
      }
    }
  }

  nearest() {
    const p = this.getPlayer();
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return null;
    let best = null, bestD = REACH;
    for (const npc of this.npcs.values()) {
      const d = Math.hypot(npc.x - p.x, npc.z - p.z);
      if (d < bestD) { bestD = d; best = npc; }
    }
    return best ? { id: best.id, dist: bestD, viol: best.viol,
      missing: [1, 2, 4].filter((b) => best.viol & b).map((b) => VIOL_LABEL[b]) } : null;
  }

  // 打开状况面板（由 Game 调）：返回该校的违纪信息
  inspect() {
    const near = this.nearest();
    if (!near) return null;
    this._sel = near.id;
    return { ...near, name: '学生 ' + near.id.slice(1),
      status: near.viol ? ('违纪：' + near.missing.join('、')) : '仪容规范，无违纪' };
  }

  tryFine(id) {
    const target = id || (this._sel && this.npcs.has(this._sel) ? this._sel : null);
    const npc = target ? this.npcs.get(target) : null;
    if (!npc) {
      const near = this.nearest();
      if (!near) return null;
      this.sendFine(near.id);
      return near;
    }
    this.sendFine(npc.id);
    return { id: npc.id, viol: npc.viol };
  }

  setWant(level) { this.wantLevel = Math.max(0, Math.min(4, level | 0)); }

  clear() {
    for (const npc of this.npcs.values()) this.scene.remove(npc.model);
    this.npcs.clear();
    this._miss.clear();
    this._sel = null;
  }
}
