// 学生 NPC（客户端表现）：服务端权威，客户端只按快照渲染 + 程序化违纪挂件。
//
// 违纪位掩码 viol：1=没戴红领巾 2=没戴校卡 4=穿奇怪衣服（可组合）。
// 外观 = 现成人物模型 + 代码生成的挂件：
//   红领巾 = 脖子上一块红色三角布（守纪才有）；校卡 = 胸前小白牌（守纪才有）；
//   奇装   = 把衣服材质染成荧光色（不改骨骼/贴图，零风险）。
// ⚠ 绝不对 SkinnedMesh 做双面收敛（骨骼矩阵可带镜像 → 人整只消失，见 MEMORY 静默失效 #6）。
//
// 扣分交互：靠近 NPC（8m 内）按 F，客户端发 { t:'fine', npc:id }，服务端判定后回结果。
import * as THREE from 'three';
import { createPlayerModel } from './PlayerModel.js';
import { enableDynamicLighting } from '../world/Lights.js';

const REACH = 8; // 扣分距离（米）

export class SchoolNpcManager {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.npcs = new Map();     // id -> { model, viol, x, y, z, target:Vector3, label }
    this.getPlayer = opts.getPlayer || (() => null);
    this.onFineResult = opts.onFineResult || (() => {});
    this.sendFine = opts.sendFine || (() => {});
    this.wantLevel = 0;
    this._keyHandler = null;
    this._miss = new Map();
  }

  _makeAccessories(viol) {
    const g = new THREE.Group();
    // 红领巾（守纪才有）：脖子前一块红色三角
    if (!(viol & 1)) {
      const scarf = new THREE.Mesh(
        new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([
          0, 1.45, 0.18, -0.12, 1.28, 0.2, 0.12, 1.28, 0.2,
        ], 3)),
        new THREE.MeshBasicMaterial({ color: 0xd72b2b, side: THREE.DoubleSide }),
      );
      scarf.name = 'scarf'; g.add(scarf);
    }
    // 校卡（守纪才有）：胸前小白牌
    if (!(viol & 2)) {
      const card = new THREE.Mesh(
        new THREE.PlaneGeometry(0.12, 0.18),
        new THREE.MeshBasicMaterial({ color: 0xf5f5f5, side: THREE.DoubleSide }),
      );
      card.position.set(0, 1.15, 0.24);
      card.name = 'idcard'; g.add(card);
    }
    // 奇装：把身体材质染成荧光色（只改 MeshStandard/Lambert 的 color，不动贴图）
    if (viol & 4) {
      g.userData.oddClothes = true;
    }
    return g;
  }

  add(id, data) {
    if (this.npcs.has(id)) return this.npcs.get(id);
    const viol = data.viol | 0;
    const model = createPlayerModel('', 'boy', '#ffd166');
    model.position.set(data.x || 0, data.y || 0, data.z || 0);
    // 违纪学生头顶挂个标记（颜色随违纪数增加），远处也能认出来
    const acc = this._makeAccessories(viol);
    model.add(acc);
    if (acc.userData.oddClothes) {
      model.traverse((o) => {
        if (o.isMesh && o.material && o.material.color && !o.isSkinnedMesh) {
          o.material = o.material.clone();
          o.material.color.setHSL(Math.random(), 0.85, 0.6);
        }
      });
    }
    enableDynamicLighting(model);
    this.scene.add(model);
    const npc = {
      id, model, viol,
      x: data.x || 0, y: data.y || 0, z: data.z || 0,
      yaw: data.yaw || 0,
      target: new THREE.Vector3(data.x || 0, data.y || 0, data.z || 0),
    };
    this.npcs.set(id, npc);
    this._miss.delete(id);
    return npc;
  }

  // 快照增量：缺席连续 ~2s 才删（与真人 applySnapshot 同一护栏，防 join/快照空窗误删）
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
      if (m > 40) { // 20Hz × 2s
        this.scene.remove(npc.model);
        this.npcs.delete(id);
        this._miss.delete(id);
      }
    }
  }

  update(dt) {
    for (const npc of this.npcs.values()) {
      // 平滑追随服务端位置（快照 20Hz，客户端插值到目标）
      npc.model.position.lerp(npc.target, Math.min(1, dt * 12));
      npc.model.rotation.y = npc.yaw;
    }
  }

  // 找最近的 NPC（扣分用），返回 { id, dist, viol } 或 null
  nearest() {
    const p = this.getPlayer();
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return null;
    let best = null, bestD = REACH;
    for (const npc of this.npcs.values()) {
      const d = Math.hypot(npc.x - p.x, npc.z - p.z);
      if (d < bestD) { bestD = d; best = npc; }
    }
    return best ? { id: best.id, dist: bestD, viol: best.viol } : null;
  }

  // F 键扣分：把最近 NPC id 发给服务端，结果由 onFineResult 回调
  tryFine() {
    const near = this.nearest();
    if (!near) return null;
    this.sendFine(near.id);
    return near;
  }

  setWant(level) { this.wantLevel = Math.max(0, Math.min(4, level | 0)); }

  clear() {
    for (const npc of this.npcs.values()) this.scene.remove(npc.model);
    this.npcs.clear();
    this._miss.clear();
  }
}
