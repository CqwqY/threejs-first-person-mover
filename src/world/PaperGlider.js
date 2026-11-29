// 职责：空中按跳 → 纸飞机从后方飞入承载 → 可控方向滑行 → 再按跳取消。
//
// 设计取舍（与项目现有系统的关系）：
//   - 本地权威：滑行位置由本模块每帧写 localState，跟球内骑乘 _updateBallRide 同一套路；
//     不跑 PlayerPhysics（否则重力/碰撞会把飞机拽下来）。
//   - 联机：复用 state.veh='paper'（ride 保持 0，不能占用：updateLook 用 ride 判定车辆视角分支，
//     设成非 0 会让鼠标转不了视角）。远端靠 veh 字段做视觉近似，不做服务端权威判定。
//   - 触发：只在「空中」按跳才接管（地面按跳仍是普通跳跃）。Input.consumeJump 一次性消费，
//     所以本模块拿到 jump 后不会让 PlayerPhysics 再跳一次。
//   - 退出：再按跳立即退出，玩家恢复常规物理（给一点向下初速，避免卡在空中）。
//
// 静默失效护栏（AGENTS.md）：
//   ① 所有累加字段（_t / _speed / _yaw 等）在构造函数给初值；
//   ② 绝不写空 catch；失败都出声；
//   ③ 不碰 SkinnedMesh 的背面剔除（纸飞机是普通 Mesh，玩家身体是 SkinnedMesh，互不干扰）；
//   ④ visible 只用于纸飞机自身（无碰撞体，不影响 trimesh 烘焙）。
import * as THREE from 'three';
import { Config } from '../config.js';
import { sphereWorldMTV } from './collision/worldQuery.js';

const ENTER_SEC = 0.55;   // 纸飞机从后方飞入并承载的时长（秒）
const EXIT_SEC = 0.35;    // 取消后飞机飞走的时长（秒）
const GLIDE_SPEED = 11;   // 巡航速度（米/秒）
const MIN_SPEED = 6;
const MAX_SPEED = 18;
const ACCEL = 7;          // W/S 加减速（米/秒²）
const TURN_RATE = 1.5;    // A/D 转向（弧度/秒）
const PITCH_RATE = 0.9;   // 鼠标俯仰写入State（由 updateLook 负责），这里是按键微调
const SINK = 0.35;        // 松手时缓降速度（米/秒），不会瞬间掉下来
const ENTER_DIST = 6;     // 飞入起点在身后多少米
const RIDE_HEIGHT = 0.35; // 玩家视点相对机身的抬高（米）—— 0.35 让机身出现在下方，不在腰部
// 触发门槛：平地原地跳最高 = JUMP_VELOCITY²/(2×|GRAVITY|) = 6²/40 = 0.9m。
// 门槛 1.2m > 0.9m ⇒ 平地跳起来也触发不了；只有从楼/台阶/坡上跳下、脚底已超 1.2m 才算滞空。
const MIN_AIR_HEIGHT = 1.2;
const BOUND_PAD = 3;      // 出界提前量：靠近空气墙就自动退出

// 程序化纸飞机：一张折起来的三角翼，纯几何无贴图（省一次请求）。
// 机头朝 -Z（与 glTF 前进约定一致），玩家在机身上方。
function buildPaperPlane() {
  const g = new THREE.Group();
  const paper = new THREE.MeshStandardMaterial({
    color: 0xf4f6fb, roughness: 0.85, metalness: 0,
    side: THREE.DoubleSide, // 纸是薄片，两面都要看得见
  });
  const fold = new THREE.MeshStandardMaterial({
    color: 0xc9d4e4, roughness: 0.9, metalness: 0, side: THREE.DoubleSide,
  });

  // 两片主翼（从机头到翼尖的三角面），中间有折痕
  const wing = (sign) => {
    const geo = new THREE.BufferGeometry();
    // 机头 (0,0,-1.1)、翼根后缘 (0,0,0.8)、翼尖 (sign*1.15,0.06,0.55)
    geo.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, -1.1,  sign * 1.15, 0.06, 0.55,  0, 0, 0.8,
    ], 3));
    geo.computeVertexNormals();
    return new THREE.Mesh(geo, paper);
  };
  g.add(wing(1), wing(-1));

  // 中央折痕（竖起的窄片，让纸飞机在斜视角下有体积）
  const keel = new THREE.BufferGeometry();
  keel.setAttribute('position', new THREE.Float32BufferAttribute([
    0, -0.02, -1.1,  0, 0.24, 0.75,  0, -0.02, 0.8,
  ], 3));
  keel.computeVertexNormals();
  g.add(new THREE.Mesh(keel, fold));

  // 尾翼小折片
  const fin = new THREE.BufferGeometry();
  fin.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0.0, 0.35,  0.32, 0.10, 0.82,  0, 0.0, 0.82,
  ], 3));
  fin.computeVertexNormals();
  g.add(new THREE.Mesh(fin, fold));

  g.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
  return g;
}

export function createPaperGlider(scene, camera, localState, input) {
  const root = new THREE.Group();
  root.name = '纸飞机';
  root.visible = false;
  scene.add(root);
  const plane = buildPaperPlane();
  root.add(plane);

  // 状态机：idle → entering → gliding → exiting → idle
  let phase = 'idle';
  let t = 0;                 // 当前阶段累计秒数（必须初值 0）
  let speed = GLIDE_SPEED;   // 巡航速度（初值）
  let yaw = 0;               // 机身水平朝向（弧度）
  let pitch = 0;             // 机身俯仰（弧度）
  let x = 0, y = 0, z = 0;   // 机身位置（初值）
  let enterFromX = 0, enterFromZ = 0;
  let cinematic = false;     // 是否接管相机（第三人称时也用第一人称机位）
  let getBoundary = () => null; // 由 Game 注入：编辑器边界会换对象，不能缓存
  let resetJumps = () => {};     // 由 Game 注入：取消滑行时清 _jumpsUsed，否则空中跳不起来
  let getColliders = () => null; // 由 Game 注入：滑行时自己查碰撞，防止穿墙

  function setState(veh) {
    localState.veh = veh;
    // ride 必须保持 0：updateLook 用 ride 判定车辆视角分支，非 0 会让鼠标转不了视角
  }

  // 触发：只有「真的滞空」才允许；平地按跳必须留给 PlayerPhysics 做普通跳跃。
  // 返回 true 表示 jump 已被本模块消费（主循环据此跳过常规物理）。
  function tryStart() {
    if (phase !== 'idle') return false;
    if (localState.onGround) return false;
    // ⚠ 先判高度、再 consumeJump：顺序反了会把平地那次跳吞掉 ⇒ 玩家连普通跳都跳不起来。
    // state.y 是「脚底 + PLAYER_HEIGHT * sizeScale」，所以脚底 = y - PLAYER_HEIGHT * sizeScale。
    const size = localState.size > 0 ? localState.size : 1;
    const feet = localState.y - Config.PLAYER_HEIGHT * size;
    if (!Number.isFinite(feet) || feet < MIN_AIR_HEIGHT) return false;
    if (!input.consumeJump()) return false;

    phase = 'entering';
    t = 0;
    speed = GLIDE_SPEED;
    yaw = localState.yaw;
    pitch = Math.max(-0.35, Math.min(0.35, localState.pitch));
    x = localState.x;
    y = localState.y;
    z = localState.z;
    // 从正后方飞入：沿当前视线反方向退 ENTER_DIST 米
    enterFromX = x + Math.sin(yaw) * ENTER_DIST;
    enterFromZ = z + Math.cos(yaw) * ENTER_DIST;
    setState('paper');
    root.visible = true;
    root.position.set(enterFromX, y - 0.6, enterFromZ);
    root.rotation.set(0, yaw, 0);
    return true;
  }

  // 取消：再按跳。飞机飞走，玩家回到常规物理。
  function cancel() {
    if (phase === 'idle' || phase === 'exiting') return;
    phase = 'exiting';
    t = 0;
    setState('');
    localState.onGround = false;
    // 重置跳跃计数：滑行期间没跑 PlayerPhysics，_jumpsUsed 还停在触发前那次跳，
    // 取消后玩家在空中想普通跳会被它挡住（"跳不起来"）。
    resetJumps();
    // 给一点向下初速，退出后不会卡在空中（PlayerPhysics 会接管后续重力）
    localState.y = Math.max(0.5, localState.y - 0.2);
  }

  // 每帧驱动。返回 true 表示本帧已接管玩家（主循环应跳过 localPlayer.update）。
  function update(dt) {
    if (phase === 'idle') return false;
    if (!(dt > 0)) return true;
    t += dt;

    if (phase === 'entering') {
      // 纸飞机从后方飞入，玩家被拉到机身上方：位置缓动到机身目标
      const k = Math.min(1, t / ENTER_SEC);
      const e = k * k * (3 - 2 * k); // smoothstep
      const nx = enterFromX + (x - enterFromX) * e;
      const nz = enterFromZ + (z - enterFromZ) * e;
      const ny = (y - 0.6) + 0.6 * e;
      root.position.set(nx, ny, nz);
      root.rotation.set(0, yaw, 0);
      localState.x = x;
      localState.z = z;
      localState.y = y + RIDE_HEIGHT * e;
      localState.yaw = yaw;
      localState.pitch = pitch;
      if (k >= 1) { phase = 'gliding'; t = 0; }
      return true;
    }

    if (phase === 'gliding') {
      // 视角：滑行时摄像机朝向由鼠标控制（updateLook 由主循环调用），这里把 yaw/pitch 同步给机身
      yaw = localState.yaw;
      pitch = Math.max(-0.5, Math.min(0.5, localState.pitch));

      // 加减速：W/摇杆前 = 加速，S/后 = 减速（半推按幅度）
      const f = (input.forwarded && input.forwarded() ? 1 : 0)
        - (input.backwarded && input.backwarded() ? 1 : 0) + (input.joyY || 0);
      speed += f * ACCEL * dt;
      speed = Math.max(MIN_SPEED, Math.min(MAX_SPEED, speed));

      // A/D 转向：滑行时左右键直接改朝向（不是平移），越接近地面越灵活
      const s = (input.strafeRight && input.strafeRight() ? 1 : 0)
        - (input.strafeLeft && input.strafeLeft() ? 1 : 0) + (input.joyX || 0);
      // ⚠ yaw 减小 = 右转（与 updateLook 一致）：按 D 必须减 yaw，写 += 会变成"按右转左"。
      yaw -= s * TURN_RATE * dt;
      localState.yaw = yaw;

      // 前进：水平速度按 yaw，俯仰影响升降。
      // ⚠ pitch 正 = 抬头（updateLook：鼠标上移 → pitch 增）；抬头要上升 ⇒ sin(pitch)，
      //   写 sin(-pitch) 会变成"抬头俯冲、低头爬升"，操作全反。
      const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
      let ny = y + (Math.sin(pitch) * speed * 0.45 - SINK) * dt;
      ny = Math.max(0.8, Math.min(60, ny));

      // 碰撞：纸飞机滑行跳过 PlayerPhysics，必须自己查世界碰撞体，否则直接穿墙。
      // 用机身中心 + 玩家视点两处探测；撞到就取消滑行，交回 PlayerPhysics 正常落地。
      const cs = getColliders();
      const probeY = ny + RIDE_HEIGHT * 0.5;
      if (cs && (sphereWorldMTV(cs, x + fx * speed * dt, probeY, z + fz * speed * dt, 0.55) ||
                 sphereWorldMTV(cs, x + fx * speed * dt, ny + RIDE_HEIGHT, z + fz * speed * dt, 0.55))) {
        x += fx * speed * dt * 0.25;
        z += fz * speed * dt * 0.25;
        y = ny;
        root.position.set(x, y, z);
        cancel(); // 撞墙：退出滑行，玩家恢复物理（不再无视碰撞）
        return true;
      }
      x += fx * speed * dt;
      z += fz * speed * dt;
      y = ny;

      root.position.set(x, y, z);
      root.rotation.set(pitch * 0.6, yaw, s * -0.18); // 转向时机身微微倾斜

      localState.x = x;
      localState.y = y + RIDE_HEIGHT;
      localState.z = z;
      localState.pitch = pitch;
      localState.onGround = false;

      // 出界自动退出（避免飞出空气墙后卡在无法返回的状态）
      const b = getBoundary();
      if (b && (x < b.minX - BOUND_PAD || x > b.maxX + BOUND_PAD ||
                z < b.minZ - BOUND_PAD || z > b.maxZ + BOUND_PAD)) {
        cancel();
        return true;
      }
      return true;
    }

    if (phase === 'exiting') {
      // 飞机继续往前飞走并淡出，玩家位置不再由它驱动（主循环已恢复常规物理）
      const k = Math.min(1, t / EXIT_SEC);
      root.position.x -= Math.sin(yaw) * GLIDE_SPEED * dt;
      root.position.z -= Math.cos(yaw) * GLIDE_SPEED * dt;
      root.position.y += k * 1.5 * dt;
      root.scale.setScalar(Math.max(0.01, 1 - k));
      if (k >= 1) {
        phase = 'idle';
        root.visible = false;
        root.scale.setScalar(1);
      }
      return false;
    }

    return false;
  }

  // exiting 也算 active：主循环靠它继续调 update() 推进飞走动画。
  // 若把 exiting 排除，update() 永不执行 → phase 永远卡在 exiting → tryStart() 永远失败
  // （"取消后再也飞不起来"的根因）。exiting 期间 update() 返回 false，玩家照常跑物理。
  function isActive() { return phase === 'entering' || phase === 'gliding' || phase === 'exiting'; }
  function isGliding() { return phase === 'gliding'; }
  function getPhase() { return phase; }

  function clear() {
    phase = 'idle';
    t = 0;
    speed = GLIDE_SPEED;
    root.visible = false;
    root.scale.setScalar(1);
    setState('');
  }

  return {
    root, plane,
    tryStart, update, cancel, clear,
    isActive, isGliding, getPhase,
    set getBoundary(fn) { getBoundary = typeof fn === 'function' ? fn : () => null; },
    set resetJumps(fn) { resetJumps = typeof fn === 'function' ? fn : () => {}; },
    set getColliders(fn) { getColliders = typeof fn === 'function' ? fn : () => null; },
  };
}
