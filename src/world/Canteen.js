// ---------------------------------------------------------------------------
// 食堂经营（Canteen）—— 第一人称打饭小游戏
// ---------------------------------------------------------------------------
// 场景：大世界里已有的食堂模型（线上 editor-scene.json id=131「school-hall」，
//       x=-77.8 z=1.77 rotY=π），不另建场景。玩家被传送到打饭台内侧（配餐通道），
//       学生（真人骨骼模型，与远端玩家同一套 createPlayerModel）从外侧（z≈-8）走到窗口前排队下单。
//
// 实测坐标（运行时从 merged-CN_Steel 的三角形反推，见 _pwtest/_canteen_probe3.mjs）：
//   · 外侧台面（学生侧）z ≈ -9.5 ~ -10.2，x 从 -99 到 -59 连续
//   · 内侧配餐台 z ≈ -16 ~ -17，按窗口分段
//   · 台面高度 y ≈ 1.4；学生饭堂地板 y ≈ 0.36
//   · 8 个窗口中心 x ≈ -95 / -92.5 / -88.5 / -85.5 / -82 / -78.5 / -75 / -71（间隔 ~3.5m）
//
// 核心循环：
//   学生走到窗口 → 头顶冒订单（2~3 道菜）→ 玩家瞄准菜盆按左键打菜 → 齐了按空格递餐
//   → 收钱 + 满意度 → 下一位。打错菜 / 超时 → 满意度下降。满意度归零 = 本轮结束。
//   每波 60 秒，波次结束弹「三选一」升级（打菜更快 / 单价更高 / 学生更耐心）。
//
// 接入方式与 world/SprintGame.js 一致：Game 懒建 + 每帧 update + stop() 还原。
// ---------------------------------------------------------------------------
import * as THREE from 'three';
import { Config } from '../config.js';
import { instantiate, instantiateRaw } from './AssetLoader.js';
import { createPlayerModel } from '../player/PlayerModel.js';
import { enableDynamicLighting } from '../world/Lights.js';

const TAU = Math.PI * 2;
const NDC_CENTER = { x: 0, y: 0 };

// 本机最好成绩的存档键（按用户名分开）：Game 的模式菜单在实例懒建之前就要读它，所以单独导出
export function canteenBestKey(profile) {
  const name = (profile && (profile.username || profile.nickname)) || 'guest';
  return 'fp_canteen_best__' + name;
}

export const CANTEEN = {
  // 场地（世界坐标，实测）。窗口 x/z 从线上模型 school-hall-canteen.glb 的 CN_Win00~07 窗框反推，
  // 并在游戏里用三角形实测校准（_pwtest/_ct_where.mjs：窗框竖柱 z≈-8.2，x -99.6~-58.8）。
  // 换算：世界 x = -77.8 - 模型 x；世界 z = 1.77 + 模型 y（模型 rotY=π 已含在内，别再翻符号）。
  FLOOR_Y: 0.36,          // 学生饭堂地板
  PREP_Y: 1.12,           // 内侧配餐台顶（菜盆放这里）
  POT_Z: -10.5,           // 菜盆中心 z（配餐台上，窗台后 0.5m）
  STAND_Z: -13.6,         // 玩家站位（配餐通道：台后与后厨之间）
  QUEUE_Z: -7.6,          // 学生排队站位（窗台外）
  WINDOWS: [-60.59, -65.09, -70.02, -75.6, -81.12, -86.6, -92.34, -97.67],
  POT_DX: 0.56,           // 同窗口相邻餐盆间距（盆口 0.52m + 0.04 缝；8 盆 = 3.9m，窗口宽 3.4~4.3）
  LINE_MODEL: '/assets/canteen-line.glb',     // Blender 精修打饭台（窗框/窗台/菜盆），叠在原模型窗口区上
  DISH_MODEL: '/assets/canteen-dishes.glb',   // Blender 精修 8 道菜（节点 CL_Dish_<id>）
  // 菜单（8 道；color 只在模型没加载到时作兜底色）
  DISHES: [
    { id: 'rice', name: '米饭', color: 0xf2efe6, price: 2 },
    { id: 'chicken', name: '黄焖鸡', color: 0xc9822a, price: 12 },
    { id: 'pork', name: '红烧肉', color: 0x8e3b2f, price: 14 },
    { id: 'fish', name: '糖醋鱼', color: 0xd9a066, price: 15 },
    { id: 'tofu', name: '麻婆豆腐', color: 0xb84a3c, price: 8 },
    { id: 'greens', name: '青菜', color: 0x5fa84a, price: 6 },
    { id: 'egg', name: '番茄炒蛋', color: 0xe6b84a, price: 7 },
    { id: 'soup', name: '紫菜汤', color: 0x7a8c5a, price: 3 },
  ],
  // 节奏
  WAVE_SECONDS: 60,
  PATIENCE_BASE: 14,      // 学生耐心（秒），超时不满
  PATIENCE_MIN: 6,
  SERVE_COOLDOWN: 0.25,   // 两次打菜之间的最短间隔（秒）
  MAX_QUEUE: 4,           // 每个窗口最多排几个人
  SAT_MAX: 100,
  SAT_START: 70,
  SAT_HIT_MISS: 8,        // 打错一道菜扣的满意度
  SAT_HIT_TIMEOUT: 12,    // 超时一位扣的满意度
  SAT_GAIN_SERVE: 3,      // 成功出餐回的满意度
  EARN_BASE: 1,           // 钱数倍率
};

function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }


// 学生排队 → 窗口分配：找排队最短的窗口
function pickWindow(students) {
  let best = 0, bestN = Infinity;
  for (let i = 0; i < CANTEEN.WINDOWS.length; i++) {
    const n = students.filter((s) => s.win === i && s.state !== 'leaving').length;
    if (n < bestN) { bestN = n; best = i; }
    if (n === 0) break;
  }
  return bestN >= CANTEEN.MAX_QUEUE ? -1 : best;
}

export class Canteen {
  constructor(opts) {
    this.game = opts.game;
    this.scene = opts.scene;
    this.onFinish = opts.onFinish || null;
    this.group = new THREE.Group();
    this.group.name = 'canteen-game';
    this.group.visible = false;
    this.scene.add(this.group);
    this.active = false;
    this.state = null;
    this._hud = null;
    this._bestKey = canteenBestKey(this.game && this.game._profile);
    // 懒建实例时登录资料可能还没到（username 为空会落到 guest）：开局时重新取一次键名
    this._pots = [];        // 8 个窗口 × 8 道菜 = 64 个菜盆 mesh
    this._students = [];    // 学生对象 { win, slot, order, served, state, t, patience, mesh, bubble }
    this._flyers = [];      // 飞行中的菜（打出去 → 落到托盘）
    this._pendingPick = null; // 三选一升级面板
    this._buildStatic();
  }

  // ---------- 场景搭建（只建一次）----------
  // 打饭台与菜都来自 Blender 模型；这里只做：加载 → 按窗口摆菜 → 给每个菜盆挂一个射线检测体。
  // 射线检测体是透明小盒（userData.kind='pot'），比直接对精细菜模型做射线检测便宜且稳定。
  _buildStatic() {
    // 菜盆射线体：每个窗口 8 个，一排（x 方向），与 Blender 菜盆位置一致
    const hitGeo = new THREE.BoxGeometry(0.54, 0.7, 0.6); // 比盆大一圈（高 0.7 / 深 0.6）：低头看盆即可命中，不用像素级对准
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    for (let w = 0; w < CANTEEN.WINDOWS.length; w++) {
      const wx = CANTEEN.WINDOWS[w];
      const row = [];
      for (let d = 0; d < CANTEEN.DISHES.length; d++) {
        const x = wx + (d - 3.5) * CANTEEN.POT_DX;
        const hit = new THREE.Mesh(hitGeo, hitMat);
        hit.position.set(x, CANTEEN.PREP_Y + 0.2, CANTEEN.POT_Z);
        hit.userData = { win: w, dish: d, kind: 'pot' };
        this.group.add(hit);
        row.push(hit);
      }
      this._pots.push(row);
    }
    // 兜底菜色盘（模型没到时先显示有色圆盘，保证「看得见哪盆是哪道」；模型到了就摘掉）
    const discGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.02, 14);
    for (const row of this._pots) {
      for (const hit of row) {
        const disc = new THREE.Mesh(discGeo, new THREE.MeshStandardMaterial({ color: CANTEEN.DISHES[hit.userData.dish].color, roughness: 0.75 }));
        disc.position.copy(hit.position);
        disc.position.y = CANTEEN.PREP_Y + 0.08;
        disc.userData.kind = 'fallback-dish';
        this.group.add(disc);
        hit.userData.fallback = disc;
      }
    }
    this._loadModels();
  }

  // 加载 Blender 模型：打饭台（静态装饰）+ 8 道菜（克隆到 64 个盆位）。
  // 两步互不依赖、各自兜底：任一失败都不影响玩法（射线体与兜底圆盘已经就位）。
  // ⚠ 菜模型必须走 instantiateRaw（不合并）：instantiate 的同材质合并会把 8 个 CL_Dish_* 节点下
  //   同材质的网格烘成一批，按名字取节点再克隆就只剩碎片（不报错、数量也对、样子是几片渣）。
  _loadModels() {
    instantiate(CANTEEN.LINE_MODEL).then((root) => {
      this._lineRoot = root;
      root.name = 'canteen-line';
      this.group.add(root);
      console.info('[Canteen] 打饭台模型已加载');
    }).catch((e) => { console.warn('[Canteen] 打饭台模型加载失败（用兜底）', e); });
    instantiateRaw(CANTEEN.DISH_MODEL).then((root) => {
      // 原型：按菜 id 收集子节点（Blender 里每道菜是一个空节点 CL_Dish_<id>，下面挂若干小网格）
      const proto = {};
      root.updateMatrixWorld(true);
      for (const dish of CANTEEN.DISHES) {
        const node = root.getObjectByName('CL_Dish_' + dish.id);
        if (node) proto[dish.id] = node;
      }
      let placed = 0;
      for (let w = 0; w < this._pots.length; w++) {
        for (let d = 0; d < this._pots[w].length; d++) {
          const dish = CANTEEN.DISHES[d];
          const node = proto[dish.id];
          if (!node) continue;
          const inst = node.clone(true);
          // Blender 导出的菜节点原点在盆口中心、Blender z 向上 → glTF 导入后已经是 y 向上，直接平移即可
          inst.position.set(this._pots[w][d].position.x, CANTEEN.PREP_Y + 0.07, CANTEEN.POT_Z);
          inst.rotation.y = (w * 0.7 + d * 1.3) % TAU; // 每盆随机转一下，避免 64 份一模一样的朝向
          this.group.add(inst);
          const fb = this._pots[w][d].userData.fallback;
          if (fb) { this.group.remove(fb); this._pots[w][d].userData.fallback = null; }
          placed++;
        }
      }
      console.info('[Canteen] 菜模型已加载，摆了 ' + placed + ' 盆');
    }).catch((e) => { console.warn('[Canteen] 菜模型加载失败（用兜底色盘）', e); });
  }

  // 准星标签：只在准星压住菜盆时显示菜名（一个 DOM 元素跟随，不常驻、不堆叠）
  _ensureLabel() {
    if (this._label) return this._label;
    const el = document.createElement('div');
    el.style.cssText =
      'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%) translateY(34px);z-index:9450;' +
      'display:none;pointer-events:none;white-space:nowrap;padding:5px 14px;border-radius:999px;' +
      'background:rgba(12,20,32,.86);color:#eef4fb;font:700 14px/1.2 var(--kui-font);' +
      'border:1px solid rgba(143,199,255,.6);box-shadow:0 6px 18px rgba(0,0,0,.4);';
    document.body.appendChild(el);
    this._label = el;
    return el;
  }
  _setLabel(txt) {
    const el = this._ensureLabel();
    if (txt) { if (el.textContent !== txt) el.textContent = txt; el.style.display = 'block'; }
    else el.style.display = 'none';
  }

  // ---------- 开局 / 结束 ----------
  start() {
    if (this.active) return;
    const g = this.game;
    const st = g.localState;
    this._bestKey = canteenBestKey(g._profile); // 登录资料晚于懒建到达时，这里补正键名
    // 传送到配餐通道中段，面向菜盆/窗口（+z 方向：菜盆 → 窗口 → 学生）
    st.x = CANTEEN.WINDOWS[3];
    st.z = CANTEEN.STAND_Z;
    st.y = g._feetToTop(CANTEEN.FLOOR_Y);
    st.yaw = Math.PI;      // yaw=π 朝 +z（菜盆 → 窗口 → 学生）
    st.pitch = -0.3;
    g.localPlayer.physics.velocity.set(0, 0, 0);
    this._prevThird = !!g.thirdPerson;
    g.thirdPerson = false;
    if (g.playerManager) g.playerManager.setLocalVisible(false);
    // 不锁移动：玩家在配餐通道里自由走动/转头，靠瞄准菜盆打菜
    this.state = {
      t: 0,
      wave: 1,
      waveT: 0,
      money: 0,
      sat: CANTEEN.SAT_START,
      served: 0,
      misses: 0,
      timeouts: 0,
      cooldown: 0,
      upgrades: { speed: 0, price: 0, patience: 0 },
      spawnT: 0.5,
      best: this.best(),
    };
    this._students.length = 0;
    this._flyers.length = 0;
    this._clearPick();
    this.group.visible = true;
    this.active = true;
    this._hudShow(true);
    this._hudTick(true);
    this._toast('食堂开张：瞄准菜盆按左键打菜 · 齐了按空格递餐');
  }

  stop(finished) {
    if (!this.active) return null;
    this.active = false;
    this.group.visible = false;
    this._hudShow(false);
    this._clearPick();
    this._setLabel(null);
    const s = this.state;
    const result = s ? {
      money: s.money, served: s.served, misses: s.misses, timeouts: s.timeouts, wave: s.wave,
      t: s.t, finished: !!finished,
    } : null;
    if (result && (result.served > 0)) {
      const prev = this.best();
      result.isNewBest = !prev || result.money > prev.money;
      if (result.isNewBest) this._saveBest(result);
    }
    const g = this.game;
    if (g && this._prevThird !== undefined) {
      g.thirdPerson = this._prevThird;
      if (g.playerManager) g.playerManager.setLocalVisible(this._prevThird);
      this._prevThird = undefined;
    }
    // 清掉学生/飞行菜/升级面板，避免下次开局重复挂载
    for (const stu of this._students) this._groupRemove(stu.mesh);
    for (const f of this._flyers) this._groupRemove(f.mesh);
    this._students.length = 0;
    this._flyers.length = 0;
    this.state = null;
    return result;
  }

  best() {
    try {
      const raw = localStorage.getItem(this._bestKey);
      if (!raw) return null;
      const v = JSON.parse(raw);
      return (v && Number.isFinite(v.money)) ? v : null;
    } catch (e) { return null; }
  }

  _saveBest(result) {
    try {
      localStorage.setItem(this._bestKey, JSON.stringify({ money: result.money, served: result.served, wave: result.wave, at: Date.now() }));
    } catch (e) { /* 隐私模式忽略 */ }
  }

  // ---------- 每帧 ----------
  update(dt) {
    if (!this.active || !this.state) return;
    const s = this.state;
    if (this._pendingPick) return;     // 升级面板打开时暂停计时
    s.t += dt;
    s.waveT += dt;
    if (s.cooldown > 0) s.cooldown -= dt;
    // 生成学生
    s.spawnT -= dt;
    if (s.spawnT <= 0 && this._students.length < CANTEEN.MAX_QUEUE * CANTEEN.WINDOWS.length) {
      this._spawnStudent();
      const base = Math.max(0.9, 3.2 - s.wave * 0.22);
      s.spawnT = base * (0.75 + Math.random() * 0.5);
    }
    // 学生推进
    for (const stu of this._students) this._updateStudent(stu, dt);
    // 飞行中的菜
    for (let i = this._flyers.length - 1; i >= 0; i--) {
      const f = this._flyers[i];
      f.t += dt * 4.2;
      if (f.t >= 1) {
        this._groupRemove(f.mesh);
        this._flyers.splice(i, 1);
        this._onDishLanded(f.stu, f.dish);
      } else {
        const p = f.t;
        f.mesh.position.lerpVectors(f.from, f.to, p);
        f.mesh.position.y += Math.sin(p * Math.PI) * 0.5;
      }
    }
    // 波次结束 → 三选一
    if (s.waveT >= CANTEEN.WAVE_SECONDS) {
      s.waveT = 0;
      s.wave++;
      this._showPick();
    }
    // 满意度归零 → 结束
    if (s.sat <= 0) {
      s.sat = 0;
      const r = this.stop(false);
      this._toast('学生都气跑了… 本轮收入 ¥' + (r ? r.money : 0));
      if (this.onFinish) this.onFinish(r);
      return;
    }
    this._tickAim();
    this._hudTick();
  }

  _spawnStudent() {
    const s = this.state;
    const win = pickWindow(this._students);
    if (win < 0) return;
    const wx = CANTEEN.WINDOWS[win];
    const slot = this._students.filter((x) => x.win === win && x.state !== 'leaving').length;
    const n = 2 + (Math.random() < 0.35 ? 1 : 0);
    const order = [];
    for (let i = 0; i < n; i++) { const d = Math.floor(Math.random() * CANTEEN.DISHES.length); if (order.indexOf(d) < 0) order.push(d); }
    // 真人学生模型（骨骼 + 行走动画）：与远端玩家 / 校园 NPC 同一套 createPlayerModel，
    // 行走动画由 Game 主循环的 tickPlayerModels(dt) 按帧间位移自动驱动，这里只管移动。
    // ⚠ 顾客挂在 this.group 下，而 this.group 一直在场景里（开局只是切 visible），所以动画照常跑。
    const mesh = createPlayerModel('', Math.random() < 0.5 ? 'boy' : 'girl');
    // 血量条对顾客没意义：头顶只留订单气泡
    const hpBar = mesh.userData.hpBar;
    if (hpBar && hpBar.sprite) hpBar.sprite.visible = false;
    const bubble = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false }));
    bubble.scale.set(1.6, 0.8, 1);
    bubble.position.y = 2.3;
    bubble.renderOrder = 999;
    mesh.add(bubble);
    mesh.position.set(wx + (slot - 1) * 0.9, CANTEEN.FLOOR_Y, CANTEEN.QUEUE_Z + 3 + slot * 0.9);
    // 面朝窗口（-z）：模型在 faceHolder 内已转 180°（面朝 +Z），所以 group 的 rotation.y 取 π 才朝 -z
    mesh.rotation.y = Math.PI;
    mesh.userData.kind = 'student';
    enableDynamicLighting(mesh);
    this.group.add(mesh);
    const stu = {
      win, slot, order: order.slice(), served: [],
      state: 'walk', t: 0,
      patience: CANTEEN.PATIENCE_BASE + s.upgrades.patience * 3,
      patienceMax: CANTEEN.PATIENCE_BASE + s.upgrades.patience * 3,
      mesh, bubble,
    };
    this._drawBubble(stu);
    this._students.push(stu);
  }

  _updateStudent(stu, dt) {
    const s = this.state;
    if (stu.state === 'walk') {
      stu.t += dt;
      const targetZ = CANTEEN.QUEUE_Z;
      const z = stu.mesh.position.z - dt * 2.2;
      stu.mesh.position.z = Math.max(targetZ, z);
      if (stu.mesh.position.z <= targetZ + 0.01) { stu.state = 'wait'; stu.t = 0; }
    } else if (stu.state === 'wait') {
      stu.patience -= dt;
      // 耐心条：气泡透明度随耐心降低
      stu.bubble.material.opacity = clamp(stu.patience / stu.patienceMax, 0.35, 1);
      if (stu.patience <= 0) {
        stu.state = 'leaving';
        stu.t = 0;
        stu.mesh.rotation.y = 0; // 转身往回走（面朝 +z）
        s.sat -= CANTEEN.SAT_HIT_TIMEOUT;
        s.timeouts++;
        this._toast('有学生等不及走了');
      }
    } else if (stu.state === 'leaving') {
      stu.t += dt;
      stu.mesh.position.z += dt * 3;  // 往回走（+z）
      stu.mesh.position.y -= dt * 0.2;
      if (stu.t > 1.2) this._removeStudent(stu);
    } else if (stu.state === 'served') {
      stu.t += dt;
      stu.mesh.position.z += dt * 2.5; // 端着饭走了（+z）
      stu.mesh.position.y += Math.sin(stu.t * 12) * 0.01;
      if (stu.t > 1.0) this._removeStudent(stu);
    }
  }

  _drawBubble(stu) {
    // 每个气泡一张独立画布（订单不同）：2~3 道菜名，已打的打勾，未打的亮色
    const c = stu.bubbleCanvas || (stu.bubbleCanvas = Object.assign(document.createElement('canvas'), { width: 256, height: 128 }));
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 256, 128);
    // 圆角底
    ctx.fillStyle = 'rgba(12,20,32,.9)';
    ctx.fillRect(16, 12, 224, 96);
    ctx.strokeStyle = 'rgba(143,199,255,.85)'; ctx.lineWidth = 3;
    ctx.strokeRect(16, 12, 224, 96);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '700 22px sans-serif';
    const names = stu.order;
    for (let i = 0; i < names.length; i++) {
      const done = stu.served.indexOf(names[i]) >= 0;
      ctx.fillStyle = done ? '#7be08a' : '#eef4fb';
      const y = 44 + i * 26;
      ctx.fillText(done ? '✓ ' : '· ', 30, y);
      ctx.fillStyle = done ? 'rgba(238,244,251,.45)' : '#eef4fb';
      ctx.fillText(CANTEEN.DISHES[names[i]].name, 56, y);
    }
    if (!stu.bubbleTex) {
      stu.bubbleTex = new THREE.CanvasTexture(c);
      stu.bubble.material = new THREE.SpriteMaterial({ map: stu.bubbleTex, transparent: true, depthTest: false });
    }
    stu.bubbleTex.needsUpdate = true;
  }

  _removeStudent(stu) {
    const i = this._students.indexOf(stu);
    if (i >= 0) this._students.splice(i, 1);
    this._groupRemove(stu.mesh);
  }

  _groupRemove(obj) {
    if (obj && obj.parent) obj.parent.remove(obj);
  }

  // ---------- 打菜 / 递餐 ----------
  // 瞄准的菜盆（射线检测，返回 pot mesh 或 null）
  aimPot() {
    if (!this.active) { this._setLabel(null); return null; }
    const ray = this._ray || (this._ray = new THREE.Raycaster());
    ray.setFromCamera(NDC_CENTER, this.game.camera);
    // 只测 64 个射线体（扁平数组，缓存一次）：精细菜模型有几千个三角，直接对它做射线又慢又容易被菜叶挡住
    const hits = ray.intersectObjects(this._hitList(), false);
    const pot = hits.length ? hits[0].object : null;
    this._setLabel(pot ? CANTEEN.DISHES[pot.userData.dish].name : null);
    return pot;
  }
  _hitList() {
    if (!this._hits) this._hits = this._pots.reduce((a, r) => a.concat(r), []);
    return this._hits;
  }
  // 每帧调用：不点左键也要更新准星标签（玩家转头时名字要跟着变/消失）
  _tickAim() {
    if (!this.active) { this._setLabel(null); return; }
    this.aimPot();
  }

  // 左键：往瞄准的窗口打一道菜
  fire() {
    if (!this.active || !this.state) return false;
    const s = this.state;
    if (s.cooldown > 0) return false;
    if (this._pendingPick) return false;
    const pot = this.aimPot();
    if (!pot) { this._toast('先瞄准一个菜盆'); return false; }
    const w = pot.userData.win, d = pot.userData.dish;
    // 找该窗口第一位等待中的学生
    const stu = this._students.find((x) => x.win === w && x.state === 'wait');
    if (!stu) { this._toast('这个窗口没人排队'); return false; }
    s.cooldown = CANTEEN.SERVE_COOLDOWN - s.upgrades.speed * 0.04;
    // 飞行的菜：从菜盆飞到学生气泡下方（托盘位置）
    const from = pot.position.clone();
    from.y += 0.1;
    const to = stu.mesh.position.clone();
    to.y += 1.2;
    // 托盘在学生前方：他面朝 -z（排队）时托盘在 -z 侧
    to.z -= 0.4;
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 8, 6),
      new THREE.MeshStandardMaterial({ color: CANTEEN.DISHES[d].color, emissive: CANTEEN.DISHES[d].color, emissiveIntensity: 0.25 })
    );
    mesh.position.copy(from);
    this.group.add(mesh);
    this._flyers.push({ mesh, from, to, t: 0, stu, dish: d });
    return true;
  }

  _onDishLanded(stu, dish) {
    if (!this.state) return;
    if (this._students.indexOf(stu) < 0 || stu.state !== 'wait') return; // 学生已走/已出餐就不算
    const need = stu.order.indexOf(dish);
    if (need >= 0 && stu.served.indexOf(dish) < 0) {
      stu.served.push(dish);
      this._toast('打对了：' + CANTEEN.DISHES[dish].name);
      this._drawBubble(stu);
    } else {
      this.state.sat -= CANTEEN.SAT_HIT_MISS;
      this.state.misses++;
      this._toast('打错了，学生皱了皱眉');
    }
  }

  // 空格：把当前瞄准窗口的餐递出去
  serve() {
    if (!this.active || !this.state) return false;
    if (this._pendingPick) return false;
    const pot = this.aimPot();
    if (!pot) { this._toast('先瞄准窗口'); return false; }
    const w = pot.userData.win;
    const stu = this._students.find((x) => x.win === w && x.state === 'wait');
    if (!stu) { this._toast('这个窗口没人排队'); return false; }
    const done = stu.order.every((d) => stu.served.indexOf(d) >= 0);
    if (!done) { this._toast('还差 ' + (stu.order.length - stu.served.length) + ' 道菜'); return false; }
    const s = this.state;
    let price = 0;
    for (const d of stu.order) price += CANTEEN.DISHES[d].price;
    price = Math.round(price * (1 + s.upgrades.price * 0.15) * CANTEEN.EARN_BASE);
    s.money += price;
    s.served++;
    s.sat = Math.min(CANTEEN.SAT_MAX, s.sat + CANTEEN.SAT_GAIN_SERVE);
    stu.state = 'served';
    stu.t = 0;
    stu.mesh.rotation.y = 0; // 端着饭转身往 +z 走
    stu.bubble.visible = false;
    this._toast('+' + price + ' 元');
    return true;
  }

  // ---------- 三选一升级 ----------
  _showPick() {
    const s = this.state;
    if (!s) return;
    const opts = [
      { k: 'speed', name: '手速提升', desc: '打菜间隔 -0.04 秒' },
      { k: 'price', name: '菜价上浮', desc: '每单收入 +15%' },
      { k: 'patience', name: '和蔼可亲', desc: '学生耐心 +3 秒' },
    ];
    const el = document.createElement('div');
    el.style.cssText =
      'position:fixed;inset:0;z-index:9700;display:flex;align-items:center;justify-content:center;' +
      'background:rgba(6,12,20,.72);font-family:var(--kui-font);color:#eef4fb;';
    const card = document.createElement('div');
    card.style.cssText =
      'display:flex;flex-direction:column;gap:10px;padding:22px 26px;border-radius:16px;' +
      'background:linear-gradient(180deg, rgba(20,30,44,.96), rgba(12,19,30,.96));' +
      'box-shadow:0 18px 50px rgba(0,0,0,.5);min-width:300px;';
    const title = document.createElement('div');
    title.style.cssText = 'font:700 20px/1.2 var(--kui-font);color:#ffd36b;text-align:center;margin-bottom:4px;';
    title.textContent = '第 ' + s.wave + ' 波结束';
    const sub = document.createElement('div');
    sub.style.cssText = 'font-size:12px;color:#9fb3c6;text-align:center;margin-bottom:8px;';
    sub.textContent = '选一个升级，继续经营';
    card.appendChild(title); card.appendChild(sub);
    for (const o of opts) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hz-btn';
      b.style.cssText = 'display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-height:52px;padding:8px 16px;text-align:left;';
      const n = document.createElement('div');
      n.style.cssText = 'font:700 14px/1.3 var(--kui-font);color:#f4f8fd;';
      n.textContent = o.name;
      const d = document.createElement('div');
      d.style.cssText = 'font-size:11px;color:#9fb3c6;';
      d.textContent = o.desc;
      b.appendChild(n); b.appendChild(d);
      b.addEventListener('click', () => { s.upgrades[o.k]++; this._clearPick(); });
      card.appendChild(b);
    }
    el.appendChild(card);
    document.body.appendChild(el);
    this._pendingPick = el;
  }

  _clearPick() {
    if (this._pendingPick) {
      if (this._pendingPick.parentNode) this._pendingPick.parentNode.removeChild(this._pendingPick);
      this._pendingPick = null;
    }
  }

  // ---------- HUD ----------
  _buildHud() {
    const el = document.createElement('div');
    el.style.cssText =
      'position:fixed;left:50%;transform:translateX(-50%);top:calc(env(safe-area-inset-top, 0px) + 94px);' +
      'z-index:9400;display:none;background:color-mix(in srgb, var(--kui-ink) 80%, transparent);' +
      'color:var(--kui-paper);padding:8px 16px;border-radius:12px;font:13px/1.35 var(--kui-font);' +
      'box-shadow:var(--kui-shadow);pointer-events:none;white-space:nowrap;text-align:center;';
    const line1 = document.createElement('div');
    line1.style.cssText = 'font:700 20px/1.2 var(--kui-font-num);';
    const line2 = document.createElement('div');
    line2.style.cssText = 'font-size:11px;opacity:.85;margin-top:2px;';
    const bar = document.createElement('div');
    bar.style.cssText =
      'width:180px;height:7px;margin:6px auto 0;border-radius:999px;' +
      'background:color-mix(in srgb, var(--kui-paper) 22%, transparent);overflow:hidden;';
    const fill = document.createElement('div');
    fill.style.cssText = 'height:100%;width:70%;border-radius:999px;background:var(--kui-ok);transition:background .15s;';
    bar.appendChild(fill);
    el.appendChild(line1); el.appendChild(line2); el.appendChild(bar);
    document.body.appendChild(el);
    this._hudL1 = line1; this._hudL2 = line2; this._hudFill = fill;
    return el;
  }

  _hudShow(on) {
    if (!this._hud) this._hud = this._buildHud();
    this._hud.style.display = on ? 'block' : 'none';
  }

  _hudTick(force) {
    const s = this.state;
    if (!s || !this._hud) return;
    const txt = '¥' + s.money;
    const sub = '第 ' + s.wave + ' 波 · 剩 ' + Math.max(0, CANTEEN.WAVE_SECONDS - s.waveT).toFixed(0) + ' 秒 · 出餐 ' + s.served
      + ' · 满意 ' + Math.round(s.sat) + '/' + CANTEEN.SAT_MAX;
    if (force || this._hudL1.textContent !== txt) this._hudL1.textContent = txt;
    if (force || this._hudL2.textContent !== sub) this._hudL2.textContent = sub;
    this._hudFill.style.width = (s.sat / CANTEEN.SAT_MAX * 100).toFixed(1) + '%';
    this._hudFill.style.background = s.sat < 30 ? 'var(--kui-danger)' : (s.sat < 55 ? 'var(--kui-warn)' : 'var(--kui-ok)');
  }

  _toast(m) {
    if (this.game && this.game._toast) this.game._toast(m);
  }

  // 外部查询：Game 用来决定是否拦截攻击键
  isActive() { return this.active; }
  isPicking() { return !!this._pendingPick; }
}
