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
import { instantiate } from '../world/AssetLoader.js';
import { Config } from '../config.js';

const REACH = 8;          // 交互/扣分距离（米）
const BUBBLE_REACH = 10;  // 头顶气泡显示距离（米）
const NPC_RADIUS = 0.38;  // NPC 碰撞半径（米）
const PATROL_REACH = 30;  // 巡视老师气泡显示距离（米，比学生远，方便看见追捕者）

// 违纪中文名（面板与气泡用）
export const VIOL_LABEL = { 1: '没戴红领巾', 2: '没戴校卡', 4: '穿奇怪衣服' };

export class SchoolNpcManager {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.npcs = new Map();     // id -> { model, viol, x, y, z, target:Vector3, bubble }
    this.teachers = new Map(); // 巡视老师：id -> { model, x, y, z, target, yaw, bubble }
    this.getPlayer = opts.getPlayer || (() => null);
    this.getColliders = opts.getColliders || (() => []);
    this.onFineResult = opts.onFineResult || (() => {});
    this.sendFine = opts.sendFine || (() => {});
    this.onTeacherAlert = opts.onTeacherAlert || (() => {});
    this.wantLevel = 0;
    this._miss = new Map();
    this._fined = new Set();   // 本机已成功扣过的学生：再扣会变误扣涨星，直接挡住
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

  // 巡视老师气泡：红底白字「老师 · 抓违纪」，让人一眼认出是来抓自己的
  _makeTeacherBubble() {
    const cv = typeof document !== 'undefined' && document.createElement
      ? document.createElement('canvas') : null;
    if (!cv) return null;
    cv.width = 256; cv.height = 72;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, 256, 72);
    ctx.fillStyle = 'rgba(120,18,18,.94)';
    ctx.beginPath(); ctx.roundRect(4, 4, 248, 56, 12); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 30px system-ui,"Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('老师 · 抓违纪', 128, 32);
    ctx.beginPath(); ctx.moveTo(120, 60); ctx.lineTo(136, 60); ctx.lineTo(128, 70); ctx.fill();
    const tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
    sp.scale.set(2.8, 0.79, 1);
    sp.position.y = 2.7;
    sp.renderOrder = 13;
    sp.name = 'teacherBubble';
    sp.visible = false;
    return sp;
  }

  _addTeacher(id, data) {
    if (this.teachers.has(id)) return this.teachers.get(id);
    // 用现成的老师模型（与传送门 Boss 同一个 teacher.glb），按 BOSS_HEIGHT 归一化。
    // 加载是异步的：先立一个 group 占位，模型到了再挂进去 —— 避免首帧无模型。
    const model = new THREE.Group();
    model.position.set(data.x || 0, data.y || 0, data.z || 0);
    instantiate(Config.BOSS_MODEL).then((glb) => {
      const box = new THREE.Box3();
      glb.traverse((o) => {
        if (o.isMesh) { o.geometry.computeBoundingBox(); box.expandByObject(o); }
      });
      const h = box.max.y - box.min.y;
      const s = h > 1e-4 ? Config.BOSS_HEIGHT / h : 1;
      glb.scale.setScalar(s);
      glb.position.y = -box.min.y * s; // 脚底压到 y=0
      glb.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      model.add(glb);
      enableDynamicLighting(glb); // 模型异步到达，灯光层要在这时候开
      // 2星电动车：脚下加 scooter 底座；3星飞行：脚下加发光环
      if (data.kind === 'bike') {
        instantiate(Config.VEHICLE_MODEL).then((v) => {
          const vb = new THREE.Box3();
          v.traverse((o) => { if (o.isMesh) { o.geometry.computeBoundingBox(); vb.expandByObject(o); } });
          const vy = vb.max.y - vb.min.y;
          const vs = vy > 1e-4 ? 1.3 / vy : 1;
          v.scale.setScalar(vs);
          v.position.y = -vb.min.y * vs;
          model.add(v);
        }).catch(() => { /* 载具失败不影响老师本体 */ });
      } else if (data.kind === 'fly') {
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(0.7, 0.06, 8, 24),
          new THREE.MeshBasicMaterial({ color: 0xff5555, transparent: true, opacity: 0.85 }),
        );
        ring.rotation.x = Math.PI / 2;
        ring.position.y = 0.08;
        ring.name = 'flyRing';
        model.add(ring);
      }
    }).catch((e) => {
      console.warn('[patrol] 老师模型加载失败，用占位身体:', e);
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(0.7, Config.BOSS_HEIGHT, 0.45),
        new THREE.MeshBasicMaterial({ color: 0xb03a55 }),
      );
      body.position.y = Config.BOSS_HEIGHT / 2;
      model.add(body);
    });
    const bubble = this._makeTeacherBubble();
    if (bubble) model.add(bubble);
    this.scene.add(model);
    const t = {
      id, model, bubble, targetId: data.target || '',
      x: data.x || 0, y: data.y || 0, z: data.z || 0,
      yaw: data.yaw || 0,
      target: new THREE.Vector3(data.x || 0, data.y || 0, data.z || 0),
    };
    this.teachers.set(id, t);
    return t;
  }

  applyTeacherSnapshot(list) {
    const seen = new Set();
    for (const d of list || []) {
      if (!d || !d.id) continue;
      seen.add(d.id);
      let t = this.teachers.get(d.id) || this._addTeacher(d.id, d);
      if (Number.isFinite(d.x) && Number.isFinite(d.z)) {
        t.x = d.x; t.y = d.y || 0; t.z = d.z;
        t.target.set(d.x, d.y || 0, d.z);
      }
      if (Number.isFinite(d.yaw)) t.yaw = d.yaw;
      if (d.target) t.targetId = d.target;
    }
    for (const [id, t] of this.teachers) {
      if (!seen.has(id)) {
        this.scene.remove(t.model);
        this.teachers.delete(id);
      }
    }
  }

  // 目标玩家断线：服务端 teachersGone 回包触发，立刻隐藏属于他的老师。
  dropTeachersOf(ownerId) {
    for (const [id, t] of this.teachers) {
      if (t.targetId !== ownerId) continue;
      this.scene.remove(t.model);
      this.teachers.delete(id);
    }
  }

  // 惊慌气泡（被攻击后 GTA 式反应）：替换违纪气泡，告诉玩家"你把它吓跑了"
  _makeFleeBubble() {
    const cv = typeof document !== 'undefined' && document.createElement ? document.createElement('canvas') : null;
    if (!cv) return null;
    cv.width = 256; cv.height = 72;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = 'rgba(180,40,40,.94)';
    ctx.beginPath(); ctx.roundRect(4, 4, 248, 56, 12); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 30px system-ui,"Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('! 惊慌逃跑', 128, 32);
    const tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
    sp.scale.set(2.4, 0.68, 1); sp.position.y = 2.7; sp.renderOrder = 13; sp.name = 'fleeBubble';
    sp.visible = false;
    return sp;
  }

  add(id, data) {
    if (this.npcs.has(id)) return this.npcs.get(id);
    const viol = data.viol | 0;
    const model = createPlayerModel('', 'boy', '#ffd166');
    model.position.set(data.x || 0, data.y || 0, data.z || 0);
    const acc = this._makeAccessories(viol);
    acc.name = 'npcAccessories';
    model.add(acc);
    if (acc.userData.oddClothes) { this._rainbow(model); model.userData.oddApplied = true; }
    enableDynamicLighting(model);
    const bubble = this._makeBubble(viol);
    if (bubble) model.add(bubble);
    const fleeBubble = this._makeFleeBubble();
    if (fleeBubble) model.add(fleeBubble);
    this.scene.add(model);
    const npc = {
      id, model, viol, bubble, fleeBubble,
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
      // 受惊逃跑（被攻击后）：切到惊慌气泡，玩家能看到"你把它吓跑了"
      const fleeing = !!d.flee;
      if (npc.fleeBubble && npc.bubble) {
        npc.fleeBubble.visible = fleeing;
        npc.bubble.userData.fleeing = fleeing;
      }
      // 违纪状态变了（比如刚被扣分纠正）→ 重建挂件/气泡，让外观跟着快照走
      const nv = d.viol | 0;
      if (nv !== npc.viol) {
        npc.viol = nv;
        const acc = this._makeAccessories(nv);
        const old = npc.model.children.find((c) => c.name === 'npcAccessories');
        if (old) npc.model.remove(old);
        acc.name = 'npcAccessories';
        npc.model.add(acc);
        // 奇装变化需重涂彩虹：简单起见换回基础色（原模型自带贴图色），再从 acc 标记决定
        if (!npc.model.userData.oddApplied && acc.userData.oddClothes) {
          this._rainbow(npc.model);
          npc.model.userData.oddApplied = true;
        }
        const nb = this._makeBubble(nv);
        if (npc.bubble) npc.model.remove(npc.bubble);
        if (nb) { npc.model.add(nb); npc.bubble = nb; }
      }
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
        // floorY 用服务端权威的台阶高度：NPC 在楼梯上时不会被隐式地面拽回 y=0（"跳不上坎"真因）
        const floorY = npc.y || 0;
        moveSphereWorld(colliders, s, dt, NPC_RADIUS, { floorY });
        if (Number.isFinite(s.x) && Number.isFinite(s.z)) {
          m.position.x = s.x; m.position.z = s.z;
        }
        if (Number.isFinite(s.y)) m.position.y = s.y - 0.9;
      }
      // 模型 faceHolder 内已转 180°（student.glb 面朝 +Z，要朝 -Z 移动方向），
      // 服务端 yaw 是朝 +Z 的方位角 atan2(dx,dz)，这里 +π 才让脸朝前进方向。
      m.rotation.y = npc.yaw + Math.PI;
      // 头顶气泡：靠近才显示
      if (npc.bubble && p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
        const d = Math.hypot(npc.x - p.x, npc.z - p.z);
        const near = d < BUBBLE_REACH;
        npc.bubble.visible = near && !npc.bubble.userData.fleeing;
        if (npc.fleeBubble) npc.fleeBubble.visible = near && !!npc.bubble.userData.fleeing;
      }
    }
    // 巡视老师：朝服务端权威位置插值 + 靠近才显示气泡（不走场景碰撞，避免卡在建筑外追不到）
    for (const t of this.teachers.values()) {
      const m = t.model;
      m.position.lerp(t.target, Math.min(1, dt * 10));
      m.rotation.y = t.yaw + Math.PI; // 同学生：faceHolder 内 180°，这里补回来
      if (t.bubble && p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
        const td = Math.hypot(t.x - p.x, t.z - p.z);
        t.bubble.visible = td < PATROL_REACH;
        // 老师逼近到 18m 内提醒一次（每轮只报一次，避免刷屏）
        if (td < 18 && !t._alerted) {
          t._alerted = true;
          this.onTeacherAlert();
        } else if (td > 26) t._alerted = false;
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

  // PC 准星指向的学生：yaw 是 three 相机约定（0 朝 -Z），
  // 水平朝向向量 = (-sin(yaw), -cos(yaw))；夹角小于阈值且距离够近才算「指着」。
  // 不用射线：NPC 是 SkinnedMesh 动态体，射线会被场景遮挡/骨骼误判（静默失效 #6）。
  aimed(yaw, maxDist = REACH, cosMin = Math.cos(0.26)) {
    const p = this.getPlayer();
    if (!Number.isFinite(yaw) || !p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return null;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    let best = null, bestScore = -Infinity;
    for (const npc of this.npcs.values()) {
      const dx = npc.x - p.x, dz = npc.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > maxDist || d < 0.05) continue;
      const cos = (fx * dx + fz * dz) / d;
      if (cos < cosMin) continue;
      const score = cos * 2 - d / maxDist; // 先取最正对，再取最近
      if (score > bestScore) { bestScore = score; best = npc; }
    }
    return best ? { id: best.id, dist: Math.hypot(best.x - p.x, best.z - p.z), viol: best.viol,
      missing: [1, 2, 4].filter((b) => best.viol & b).map((b) => VIOL_LABEL[b]) } : null;
  }

  // 准星前方锥形内的所有学生（多目标扣分用）：按「正对程度优先、再近」排序。
  // PC 用 yaw 锥形；手机无准星传 yaw=null → 取半径内全部、按距离排序。
  candidates(yaw, maxDist = REACH) {
    const p = this.getPlayer();
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return [];
    const useAim = Number.isFinite(yaw);
    const fx = useAim ? -Math.sin(yaw) : 0, fz = useAim ? -Math.cos(yaw) : 0;
    const out = [];
    for (const npc of this.npcs.values()) {
      const dx = npc.x - p.x, dz = npc.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > maxDist || d < 0.05) continue;
      const cos = useAim ? (fx * dx + fz * dz) / d : 1;
      if (useAim && cos < Math.cos(0.52)) continue; // 30° 半角（比 aimed 的 15° 宽，容纳多个）
      out.push({ id: npc.id, dist: d, cos,
        viol: npc.viol,
        missing: [1, 2, 4].filter((b) => npc.viol & b).map((b) => VIOL_LABEL[b]) });
    }
    out.sort((a, b) => (b.cos - a.cos) * 2 + (a.dist - b.dist) / Math.max(0.01, maxDist));
    return out;
  }

  // 范围伤害命中检测（枪/手雷/球）：返回半径内最近的 NPC id。
  // y 也参与判定（2m 高），这样楼上打不到楼下的人。
  hitAt(x, y, z, radius) {
    let best = null, bd = Infinity;
    for (const npc of this.npcs.values()) {
      const d = Math.hypot(npc.x - x, npc.z - z);
      if (d > radius || d >= bd) continue;
      const dy = Math.abs((npc.y || 0) - (y || 0));
      if (dy > 2.2) continue;
      bd = d; best = npc.id;
    }
    return best;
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
    const pick = npc || this.nearest();
    if (!pick) return null;
    const nid = npc ? npc.id : pick.id;
    // ⚠⚠ 只拦「本机已成功扣过」的重复请求。绝不能拦 viol===0 的守纪学生——
    //   误扣必须照样发到服务端，由它权威判定 wrong 并涨违纪星。
    //   旧版这里写了 `|| npc.viol === 0`（本意保护玩家），结果守纪学生根本不发请求，
    //   服务端永远判不了误扣 → 涨星机制被彻底架空（用户实测「怎么扣都不张星」）。
    if (this._fined.has(nid)) {
      if (this.onFineBlocked) this.onFineBlocked('这名学生已处理过');
      return null;
    }
    this.sendFine(nid);
    return { id: nid, viol: npc ? npc.viol : pick.viol };
  }

  markFined(id) { if (id) this._fined.add(id); }

  setWant(level) { this.wantLevel = Math.max(0, Math.min(4, level | 0)); }

  clear() {
    for (const npc of this.npcs.values()) this.scene.remove(npc.model);
    for (const t of this.teachers.values()) this.scene.remove(t.model);
    this.npcs.clear();
    this.teachers.clear();
    this._fined.clear();
    this._miss.clear();
    this._sel = null;
  }
}
