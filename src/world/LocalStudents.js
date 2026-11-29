// 职责：校园里的**本地学生群**（纯装饰，不进服务端权威、不进 LLM）。
//
// 与 2026-10-16 移除的旧 Students.js 的区别（别混淆）：
//   - 旧：服务端 5Hz 下发目标 tx/tz + A* 路点 + 名片气泡 + LLM 对话 + 上报 clientState；
//   - 新：客户端按固定路点巡逻，只做「看见学生在校园里走」这件事，不联网、不说话、不掉线。
//     这样恢复 GTA 式街景不需要把整套已删的 NPC 大脑/服务器链路拉回来。
//
// 硬约束（项目静默失效清单）：
//   ① 每个学生一个 PlayerPhysics，必须显式 physics.bound = 与玩家同一份边界（第 10 条）；
//   ② 模型用 instantiateRigged（SkeletonUtils.clone），普通 clone 会让骨架共用、动画全乱；
//   ③ 加载失败先挂占位再替换，绝不「先 clear 再加」留下空窗口（第 8 条）；
//   ④ 累加字段（_stuckT / _stopT 等）全部在构造时给初值，避免 NaN 让整块逻辑静默失效（第 2 条）；
//   ⑤ SkinnedMesh 不参与任何"省片元/背面剔除"渲染开关（第 6 条）；
//   ⑥ 动画模型不进 mergeStaticMeshes（AssetLoader 已自动跳过）。
import * as THREE from 'three';
import { Config } from '../config.js';
import { instantiateRigged, createFallback } from './AssetLoader.js';
import { attachFakeShadow } from './FakeShadow.js';
import { PlayerPhysics } from '../player/PlayerPhysics.js';
import { sphereWorldMTV } from './collision/worldQuery.js';

// Gobkit CC0 卡通学生：13 骨骼 / 7 动画（Idle Walk Run Attack Hit Death Special）
// 模型正面朝 +Z（Gobkit API 明确）；物理 yaw 换算见 update：yaw = atan2(-nx,-nz)。
const MODELS = [
  '/assets/students/student.glb',
  '/assets/students/schoolboy.glb',
  '/assets/students/schoolgirl.glb',
  '/assets/students/schoolkid.glb',
  '/assets/students/backpack-pupil.glb',
  '/assets/students/homeroom-teacher.glb',
];
const MODEL_DEG = 0; // 模型自带正面已经是 +Z，不需要 boy-rig 那套 90° 补偿
const STUDENT_HEIGHT = Config.PLAYER_HEIGHT;
const STUDENT_SPEED = 1.15; // 米/秒，比玩家步行略慢
const REF_SPEED = 1.25;     // walk 动画播满速对应的速度
const ARRIVE = 1.4;         // 到路点阈值（米）
const WALK_PROBE = 0.7;     // 前方避障探测距离（米）
const STEER_FAN = [0, 0.45, -0.45, 0.9, -0.9, 1.4, -1.4, 2.2, -2.2];
const ROT_LAMBDA = 6;

// 校园巡逻环路：地面 x∈[-80,80] z∈[-155,155]，出生点 (2,144)。
// 路点刻意放在主楼/广场一带空地；撞墙由 STEER_FAN + Physics 处理，不靠 A*。
const LOOPS = [
  [[-6, 132], [-6, 105], [8, 96], [16, 116]],
  [[-18, 120], [-14, 88], [2, 82], [8, 112]],
  [[20, 128], [24, 96], [38, 92], [34, 120]],
  [[-24, 136], [-30, 104], [-16, 98], [-12, 128]],
  [[6, 76], [18, 68], [30, 76], [18, 88]],
  [[-12, 72], [-24, 66], [-30, 80], [-16, 90]],
  [[40, 134], [46, 108], [56, 100], [52, 130]],
  [[-40, 130], [-46, 106], [-36, 98], [-32, 124]],
];
const NAMES = ['林同学', '陈同学', '黄同学', '李同学', '张同学', '吴同学', '周同学', '郑同学'];

// 合成输入：学生没有 WASD/相机，每帧只置 forwarded，并把 cameraYaw 对准要走的路，
// 复用 PlayerPhysics 的全部解算（重力 / 贴地 / 盒 + trimesh 碰撞 / 子步进）。
function makeInput() {
  return {
    _f: 0,
    _jump: false,
    forwarded() { return this._f; },
    backwarded() { return 0; },
    strafeRight() { return 0; },
    strafeLeft() { return 0; },
    joyX: 0, joyY: 0, joyMagnitude() { return 0; },
    sprinting() { return false; },
    consumeJump() { const j = this._jump; this._jump = false; return j; },
    isDown() { return false; },
  };
}

function makeTag(text) {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 64;
  const g = cv.getContext('2d');
  g.fillStyle = 'rgba(10,20,32,0.72)';
  g.beginPath();
  g.roundRect ? g.roundRect(4, 6, 248, 52, 14) : g.rect(4, 6, 248, 52);
  g.fill();
  g.fillStyle = '#ffffff';
  g.font = 'bold 30px "Microsoft YaHei","PingFang SC",sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 128, 32);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  spr.scale.set(1.5, 0.375, 1);
  spr.position.y = STUDENT_HEIGHT + 0.45;
  return spr;
}

export function createLocalStudents(scene, colliders, boundary) {
  const root = new THREE.Group();
  root.name = '学生群';
  scene.add(root);
  let disposed = false;
  let bound = boundary || null;
  const list = [];

  for (let i = 0; i < LOOPS.length; i++) {
    const pts = LOOPS[i];
    const s = {
      holder: new THREE.Group(),
      model: null, mixer: null, act: null, tag: null,
      physics: new PlayerPhysics(),
      input: makeInput(),
      pstate: { x: pts[0][0], y: STUDENT_HEIGHT, z: pts[0][1], onGround: false },
      pts,
      wp: 0,
      yaw: 0,
      speed: 0,
      _stopT: 0,   // 站着不动的累计秒数（决定要不要换路点）
      _stuckT: 0,  // 想走却几乎没位移的累计秒数
      _lastUx: 0, _lastUz: 0,
    };
    s.holder.position.set(s.pstate.x, 0, s.pstate.z);
    root.add(s.holder);
    s.physics.canJump = true;
    s.physics.maxJumps = 1;
    s.physics.jumpMult = 1;
    s.physics.speedMult = STUDENT_SPEED / Config.MOVE_SPEED;
    s.physics.bound = bound; // ⚠ 必须显式设，否则退回 Config.GROUND_* 旧矩形
    s.tag = makeTag(NAMES[i % NAMES.length]);
    s.holder.add(s.tag);
    list.push(s);
  }

  // 模型异步加载：先挂占位方块（人和名牌立刻在场上），到了再换真身。
  // 换的时候用「先加新的、再摘旧的」，中间失败也不会把学生变成空壳。
  function loadModel(s, index) {
    const url = MODELS[index % MODELS.length];
    instantiateRigged(url).then(({ root: model, animations }) => {
      if (disposed || !list.includes(s)) return;
      const box = new THREE.Box3().setFromObject(model);
      const h = box.max.y - box.min.y;
      const k = h > 1e-4 ? STUDENT_HEIGHT / h : 1;
      model.scale.setScalar(k);
      model.position.y = -box.min.y * k;
      model.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });

      const face = new THREE.Group();
      face.rotation.y = (MODEL_DEG * Math.PI) / 180;
      face.add(model);

      const fallback = s.fallback;
      s.holder.add(face); // 先加新的
      if (fallback && fallback.parent) s.holder.remove(fallback); // 再摘旧的
      s.fallback = null;
      s.model = model;
      attachFakeShadow(s.holder, { radius: 0.45 });

      if (animations && animations.length) {
        const mixer = new THREE.AnimationMixer(model);
        const pick = (kw) => animations.find((a) => new RegExp(kw, 'i').test(a.name));
        const act = {};
        for (const key of ['idle', 'walk']) {
          const clip = pick(key);
          if (!clip) continue;
          act[key] = mixer.clipAction(clip);
          act[key].play();
          act[key].setEffectiveWeight(key === 'idle' ? 1 : 0);
        }
        s.mixer = mixer;
        s.act = act;
      }
    }).catch((e) => {
      if (disposed) return;
      console.warn('[LocalStudents] 模型加载失败，保留占位:', url, e);
      // AssetLoader 已把失败的 Promise 从缓存里删掉；下次可重试。
    });
  }

  list.forEach((s, i) => {
    s.fallback = createFallback({ color: 0x6f8ba8, width: 0.45, height: STUDENT_HEIGHT, depth: 0.3 });
    s.holder.add(s.fallback);
    loadModel(s, i);
  });

  function update(dt) {
    if (disposed || !dt || dt <= 0) return;
    const cs = colliders;
    for (const s of list) {
      const target = s.pts[s.wp];
      const dx = target[0] - s.pstate.x;
      const dz = target[1] - s.pstate.z;
      const dist = Math.hypot(dx, dz);

      // 到路点：停一小会儿再换下一个（像人，不像匀速扫描器）
      let moving = dist > ARRIVE;
      if (!moving) {
        s._stopT += dt;
        if (s._stopT > 1.6 + (s.wp % 3) * 0.7) {
          s.wp = (s.wp + 1) % s.pts.length;
          s._stopT = 0;
          moving = true;
        }
      } else {
        s._stopT = 0;
      }

      if (moving) {
        let ux = dx / dist, uz = dz / dist;
        // 卡住时保持上一帧方向，等绕过障碍；从 0 开始时直接朝目标。
        if (dist <= 1e-3) { ux = s._lastUx; uz = s._lastUz; }
        let nx = ux, nz = uz;
        const probeY = s.pstate.y - STUDENT_HEIGHT * 0.5;
        for (const a of STEER_FAN) {
          const ca = Math.cos(a), sa = Math.sin(a);
          const cx = ux * ca - uz * sa;
          const cz = ux * sa + uz * ca;
          const px = s.pstate.x + cx * WALK_PROBE;
          const pz = s.pstate.z + cz * WALK_PROBE;
          if (!sphereWorldMTV(cs, px, probeY, pz, Config.PLAYER_RADIUS)) {
            nx = cx; nz = cz; break;
          }
        }
        if (nx || nz) { s._lastUx = nx; s._lastUz = nz; }
        // 前方全被挡 + 只有矮挡 → 抬脚跨过去（台阶）；高墙不跳，避免贴墙弹跳。
        if (sphereWorldMTV(cs, s.pstate.x + ux * WALK_PROBE, probeY, s.pstate.z + uz * WALK_PROBE, Config.PLAYER_RADIUS)) {
          const footY = s.pstate.y - STUDENT_HEIGHT;
          const px = s.pstate.x + ux * WALK_PROBE;
          const pz = s.pstate.z + uz * WALK_PROBE;
          if (sphereWorldMTV(cs, px, footY + 0.15, pz, Config.PLAYER_RADIUS) &&
              !sphereWorldMTV(cs, px, footY + 0.85, pz, Config.PLAYER_RADIUS) &&
              s.pstate.onGround) s.input._jump = true;
        }
        s.input._f = 1;
        s.physics.update(dt, s.input, Math.atan2(-nx, -nz), s.pstate, cs);
      } else {
        s.input._f = 0;
        s.physics.update(dt, s.input, s.yaw, s.pstate, cs);
      }

      s.holder.position.set(s.pstate.x, s.pstate.y - STUDENT_HEIGHT, s.pstate.z);

      // 朝向：按真实速度算，避免「倒着走」；走最短弧。
      const vx = s.physics.velocity.x, vz = s.physics.velocity.z;
      s.speed = Math.hypot(vx, vz);
      let faceYaw = s.yaw;
      if (s.speed > 0.06) faceYaw = Math.atan2(vx, vz) + MODEL_DEG * Math.PI / 180;
      let dy = ((faceYaw - s.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      s.yaw += dy * Math.min(1, dt * ROT_LAMBDA);
      s.holder.rotation.y = s.yaw;

      // 想走却走不动：累计超时就换下个路点（防死循环，项目铁律）
      if (moving && s.speed < 0.12) s._stuckT += dt;
      else s._stuckT = 0;
      if (s._stuckT > 2.5) {
        s.wp = (s.wp + 1) % s.pts.length;
        s._stuckT = 0;
        s._stopT = 0;
      }

      if (s.mixer) {
        s.mixer.update(dt);
        const w = Math.max(0, Math.min(1, s.speed / REF_SPEED));
        if (s.act.idle) s.act.idle.setEffectiveWeight(1 - w);
        if (s.act.walk) s.act.walk.setEffectiveWeight(w);
      }
    }
  }

  function setBoundary(b) {
    bound = b || null;
    for (const s of list) s.physics.bound = bound;
  }

  function setVisible(v) { root.visible = !!v; }

  function dispose() {
    disposed = true;
    // 逐个摘，不 clear()：避免「父节点还在、子节点没了」的空窗口
    for (const s of list) {
      if (s.holder && s.holder.parent) s.holder.parent.remove(s.holder);
    }
    list.length = 0;
    if (root.parent) root.parent.remove(root);
  }

  return { root, update, setBoundary, setVisible, dispose, count: list.length };
}
