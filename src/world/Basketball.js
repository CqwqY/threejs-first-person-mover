// 投篮玩法：球场内按住跳键起跳 + 减慢下落，判定条出现并往复滑动，松手出手定格。
//
// 交互契约（用户定稿）：
//   - 按住跳键（PC 空格 / 手机「跳」按钮）：起跳并把下落重力临时调小，判定条出现；
//   - 条分红黄绿三段：绿色段位置随机、黄色包在绿色外侧、红色占两端；
//   - 游标在条上往复滑动；松手那一刻读游标所在段 → 命中率 绿90% / 黄50% / 红10%；
//   - 球从**手中**飞向篮筐（不是从球场原点），命中穿网、未命中用真实物理弹到地上滚动；
//   - 每颗球拖一根朝下的光柱，远处也能一眼找到球。
//
// 静默失效护栏：
//   - 所有累加/状态字段在构造时给初值，不靠隐式初始化；
//   - 起跳与出手走 Input.consumeJump / isDown('Space')，PC 与手机共用一套；
//   - 重力倍率改动必须成对保存/恢复，异常路径（对战/死亡/离开球场）也要恢复；
//   - 物理球用 worldQuery.moveSphereWorld（项目已有的球体积分器），不自己造轮子；
//   - 不写空 catch；UI 节点挂 body，不进场景树，不影响阴影/碰撞。
import * as THREE from 'three';
import { getHoops, pointInCourtWorld } from './builtins.js';
import { playNetSwish } from '../audio/Sfx.js';
import { moveSphereWorld } from './collision/worldQuery.js';
import { ensureTheme } from '../ui/theme.js';

const HIT_RATE = { green: 90, yellow: 50, red: 10 };
const SLOW_FALL = 0.34;          // 蓄力期间重力倍率（正常 1，越小滞空越久）
const CURSOR_SPEED = 1.6;        // 游标往返速度（折中：原 1.15 太容易、2.2 太难，取 1.6）
const SHOT_TIME = 0.62;          // 出手后球在手前方"飞行意象"时长（随后交给物理）
const BALL_R = 0.25;             // 球半径（直径 0.5m，比真实篮球大一圈，场上/手里看得清）
const BALL_GRAVITY = -22;
const BALL_REST = 0.62;          // 篮球弹性：落地弹几下再停
const BALL_FRIC = 0.55;          // 落地摩擦
const PHYS_LIFE = 12;            // 物理球最长存活（秒），超时回位防丢球
const RESET_DELAY = 2.0;         // 球停稳后多久送回中心

export function createBasketball(scene, opts = {}) {
  ensureTheme();
  const {
    getPlayer = () => null,
    getCamera = () => null,
    input = null,
    onToast = () => {},
    isEnabled = () => true,
    // 手持球挂在相机下，只在第一人称显示；第三人称相机拉远后会贴在屏幕上（2026-12-12 修）
    isFirstPerson = () => true,
  } = opts;

  const balls = [];   // [{ hoop, mesh, beam, phys:{x,y,z,vx,vy,vz}|null, flight, settleT, resetT, life }]
  let colliders = []; // 世界碰撞体（由 Game 注入，与玩家共用同一份）
  // ⚠ 这些状态字段必须在这里显式给初值：否则严格模式下赋值即隐式全局，
  //   且 spaceWasDown 变成 undefined → 递增/比较恒 false → 蓄力/出手整块静默失效。
  let shot = null;
  let spaceWasDown = false;
  let made = 0;
  let attempted = 0;
  const bar = document.createElement('div');
  bar.style.cssText =
    'position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom, 0px) + 21%);transform:translateX(-50%);' +
    'z-index:9300;display:none;width:min(420px,84vw);pointer-events:none;user-select:none;' +
    'font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif;color:#eef3f8;text-align:center;';
  bar.innerHTML =
    '<div style="margin-bottom:5px;font-weight:600;text-shadow:0 1px 3px #000;">按住跳键蓄力 · 松手出手</div>' +
    '<div class="bb-track" style="position:relative;height:22px;border-radius:6px;overflow:hidden;' +
    'border:2px solid rgba(255,255,255,.85);background:#222;box-shadow:0 2px 10px rgba(0,0,0,.5);">' +
    '<div class="bb-zones" style="position:absolute;inset:0;display:flex;"></div>' +
    '<div class="bb-cursor" style="position:absolute;top:-2px;bottom:-2px;width:4px;left:0%;' +
    'background:#fff;box-shadow:0 0 6px #fff,0 0 2px #000;"></div>' +
    '</div>' +
    '<div style="margin-top:4px;font-size:11px;text-shadow:0 1px 3px #000;">绿 90% · 黄 50% · 红 10%</div>';
  document.body.appendChild(bar);
  const zonesEl = bar.querySelector('.bb-zones');
  const cursorEl = bar.querySelector('.bb-cursor');

  // 第一人称手持篮球：挂在相机下（和 clubRig 一样），进球场就握在手里，出手瞬间收起
  let handRig = null;
  function ensureHandRig() {
    const cam = getCamera();
    if (!cam || handRig) return;
    handRig = new THREE.Group();
    const ball = new THREE.Mesh(
      new THREE.SphereGeometry(0.28, 16, 12),
      new THREE.MeshStandardMaterial({ color: 0xe0632a, roughness: 0.78, metalness: 0.02 }),
    );
    handRig.add(ball);
    const lineMat = new THREE.LineBasicMaterial({ color: 0x201410 });
    for (let k = 0; k < 3; k++) {
      const pts = [];
      for (let i = 0; i <= 24; i++) {
        const a = i / 24 * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * 0.281, Math.sin(a) * 0.281, 0));
      }
      const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), lineMat);
      ring.rotation.y = k * Math.PI / 3;
      handRig.add(ring);
    }
    handRig.position.set(0.28, -0.30, -0.46); // 右下、略前，和棍子/加特林一致
    handRig.visible = false;
    cam.add(handRig);
  }

  // 球下方的光柱：半透明圆柱 + 底部光斑，随球走（用 Basic 材质，不吃光照）
  function makeBeam() {
    const g = new THREE.Group();
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.06, 1, 8, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffd070, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }),
    );
    shaft.name = 'shaft';
    const spot = new THREE.Mesh(
      new THREE.CircleGeometry(0.42, 16),
      new THREE.MeshBasicMaterial({ color: 0xffd070, transparent: true, opacity: 0.30, depthWrite: false, side: THREE.DoubleSide }),
    );
    spot.rotation.x = -Math.PI / 2;
    spot.name = 'spot';
    g.add(shaft, spot);
    scene.add(g);
    return g;
  }
  function placeBeam(beam, x, y, z) {
    // 柱顶贴球、柱底贴地（y=0.02）；高度 = 球高 - 0.02
    const h = Math.max(0.1, y - 0.02);
    const shaft = beam.getObjectByName('shaft');
    shaft.scale.set(1, h, 1);
    shaft.position.set(0, -h / 2, 0);
    const spot = beam.getObjectByName('spot');
    spot.position.set(0, -h - 0.01, 0);
    beam.position.set(x, y, z);
  }

  // 球场选区可视化：矩形地板 + 四边描边（跟编辑器里两点选出的框一致）
  function makeCourtViz(court) {
    const g = new THREE.Group();
    const w = court.maxX - court.minX, d = court.maxZ - court.minZ;
    const cx = (court.minX + court.maxX) / 2, cz = (court.minZ + court.maxZ) / 2;
    const fill = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({
      // ⚠ 不能用 depthTest:false：那样填充面会永远压在模型上面，看起来像把建筑/球场盖住了。
      //   只让边框 depthTest:false 置顶；填充面走正常深度测试，被模型挡住才自然。
      color: 0x2f6b5f, transparent: true, opacity: 0.10, depthWrite: false, side: THREE.DoubleSide,
    }));
    fill.position.x = cx;
    fill.position.z = cz;
    fill.rotation.x = -Math.PI / 2;
    fill.position.y = 0.02;
    const pts = [
      new THREE.Vector3(court.minX, 0.03, court.minZ), new THREE.Vector3(court.maxX, 0.03, court.minZ),
      new THREE.Vector3(court.maxX, 0.03, court.maxZ), new THREE.Vector3(court.minX, 0.03, court.maxZ),
    ];
    const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: 0x8fd8b0, transparent: true, opacity: 0.7 }));
    g.add(fill, edge);
    g.position.set(0, 0, 0); // 顶点已是世界坐标
    scene.add(g);
    return g;
  }

  function makeBall() {
    const g = new THREE.Group();
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(BALL_R, 14, 10),
      new THREE.MeshStandardMaterial({ color: 0xe0632a, roughness: 0.78, metalness: 0.02 }),
    );
    m.castShadow = false; // 小球不投阴影：省像素着色开销
    g.add(m);
    const lineMat = new THREE.LineBasicMaterial({ color: 0x201410 });
    for (let k = 0; k < 3; k++) {
      const pts = [];
      for (let i = 0; i <= 24; i++) {
        const a = i / 24 * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * (BALL_R + 0.001), Math.sin(a) * (BALL_R + 0.001), 0));
      }
      const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), lineMat);
      ring.rotation.y = k * Math.PI / 3;
      g.add(ring);
    }
    scene.add(g);
    return g;
  }

  // 篮筐/球起点的世界坐标：都从 structure 子组换算（它带反向 scale，抵消选区缩放）
  function hoopPoint(hoop, localKey) {
    const h = hoop.userData.__hoop;
    const src = h.structure || hoop;
    return src.localToWorld(h[localKey].clone());
  }

  function syncBalls() {
    const hoops = getHoops();
    for (let i = balls.length - 1; i >= 0; i--) {
      if (!hoops.includes(balls[i].hoop)) {
        if (shot && shot.ball === balls[i]) cancel();
        scene.remove(balls[i].mesh);
        scene.remove(balls[i].beam);
        if (balls[i].courtViz) scene.remove(balls[i].courtViz);
        balls.splice(i, 1);
      }
    }
    for (const hoop of hoops) {
      const court = hoop.userData.__hoop && hoop.userData.__hoop.court;
      if (!court) continue; // 没画球场的篮球架不生成球（纯装饰）
      const existing = balls.find((b) => b.hoop === hoop);
      if (existing) {
        // 编辑器改了选区 → 重建可视化框
        const sig = [court.minX, court.maxX, court.minZ, court.maxZ].join(',');
        if (existing.courtSig !== sig) {
          if (existing.courtViz) scene.remove(existing.courtViz);
          existing.courtViz = makeCourtViz(court);
          existing.courtSig = sig;
        }
        continue;
      }
      const mesh = makeBall();
      const beam = makeBeam();
      const courtViz = makeCourtViz(court);
      const start = hoopPoint(hoop, 'ballStart');
      mesh.position.copy(start);
      placeBeam(beam, start.x, start.y, start.z);
      balls.push({ hoop, mesh, beam, courtViz,
        courtSig: [court.minX, court.maxX, court.minZ, court.maxZ].join(','),
        phys: null, flight: null, settleT: 0, resetT: 0, life: 0 });
    }
  }

  // 找玩家所在球场：世界坐标跟两点圈出的矩形比大小
  function findCourt() {
    const p = getPlayer();
    if (!p) return null;
    for (const b of balls) {
      const court = b.hoop.userData.__hoop && b.hoop.userData.__hoop.court;
      if (pointInCourtWorld(p.x, p.z, court)) return b;
    }
    return null;
  }

  function buildZones() {
    const gc = 0.25 + Math.random() * 0.5;
    const gw = 0.10 + Math.random() * 0.06;          // 绿区 0.10~0.16（原 0.12~0.20 / 0.07~0.12 的折中）
    const green0 = gc - gw / 2, green1 = gc + gw / 2;
    const yellow0 = Math.max(0, green0 - 0.12), yellow1 = Math.min(1, green1 + 0.12); // 黄 0.12 折中
    const seg = (left, right, color) =>
      '<div style="position:absolute;left:' + (left * 100).toFixed(2) + '%;width:' +
      ((right - left) * 100).toFixed(2) + '%;top:0;bottom:0;background:' + color + ';"></div>';
    zonesEl.innerHTML =
      seg(0, yellow0, '#c62828') + seg(yellow0, green0, '#f9a825') +
      seg(green0, green1, '#2e7d32') + seg(green1, yellow1, '#f9a825') +
      seg(yellow1, 1, '#c62828');
    return { green0, green1, yellow0, yellow1 };
  }

  function saveGravity(phys) {
    // ⚠ 不能写 `if (shot) return`：beginCharge 是先赋值 shot 再调这里。
    if (!phys || !shot) return;
    shot.savedGravity = phys.gravityMult;
    shot.savedJetpack = phys.jetpack;
    phys.gravityMult = SLOW_FALL;
    phys.jetpack = false;
  }

  function thisPlayerPhysics() {
    return (opts.getPhysics && opts.getPhysics()) || null;
  }

  function beginCharge() {
    const b = findCourt();
    if (!b) return false;
    if (b.flight || b.phys || b.resetT > 0) return false;
    const z = buildZones();
    shot = {
      ball: b, dir: 1, t: 0,
      green0: z.green0, green1: z.green1, yellow0: z.yellow0, yellow1: z.yellow1,
      savedGravity: null, savedJetpack: null,
    };
    saveGravity(thisPlayerPhysics());
    bar.style.display = 'block';
    cursorEl.style.left = '0%';
    return true;
  }

  // 球出手起点：玩家视线前方 0.55m（手里那颗球的位置），不是球场原点。
  // ⚠ 第三人称时相机在玩家后上方 4m，用 cam 世界位置会让球从相机前/玩家身后飞出（贴屏）；
  //   此时改由玩家位置 + localState 的 yaw/pitch 重建视线，与第一人称等效。
  function launchPoint() {
    const cam = getCamera();
    const pl = getPlayer();
    if (cam && isFirstPerson()) {
      const p = cam.getWorldPosition(new THREE.Vector3());
      const dir = cam.getWorldDirection(new THREE.Vector3());
      return p.addScaledVector(dir, 0.55).add(new THREE.Vector3(0, -0.18, 0));
    }
    if (pl && Number.isFinite(pl.yaw)) {
      // 与 Game._thirdPerson 的 viewDir 同源：yaw 水平转向 + pitch 俯仰
      const yaw = Number.isFinite(pl.viewYaw) ? pl.viewYaw : pl.yaw;
      const cp = Math.cos(pl.pitch || 0), sp = Math.sin(pl.pitch || 0);
      const dir = new THREE.Vector3(-Math.sin(yaw) * cp, sp, -Math.cos(yaw) * cp);
      return new THREE.Vector3(pl.x, (pl.y || 0), pl.z) // localState.y 就是眼睛高度（与 _thirdPerson 的 eye 同源）
        .addScaledVector(dir, 0.55).add(new THREE.Vector3(0, -0.18, 0));
    }
    return new THREE.Vector3(pl ? pl.x : 0, (pl ? pl.y : 1.6) || 1.6, pl ? pl.z : 0);
  }

  function release() {
    if (!shot) return;
    const s = shot;
    shot = null;
    restoreGravityFor(s);
    bar.style.display = 'none';

    const p = s.t;
    let zone = 'red';
    if (p >= s.green0 && p <= s.green1) zone = 'green';
    else if (p >= s.yellow0 && p <= s.yellow1) zone = 'yellow';
    const rate = HIT_RATE[zone];
    const hit = Math.random() * 100 < rate;
    attempted++;
    if (hit) made++;

    // 从手中出发，先走一小段抛物线意象（飞向篮筐方向），结束后交给物理自由落地
    const from = launchPoint();
    const rim = hoopPoint(s.ball.hoop, 'rim');
    const to = rim.clone();
    // 不中：落点大幅随机（左右 ±3m、前方 1~4m），并给一个随机的横向漂移，
    // 否则每次都弹到篮筐正前方差不多同一个位置，看着像"球卡住了"。
    const missX = (Math.random() - 0.5) * 6;
    const missZ = 1 + Math.random() * 3;
    if (!hit) { to.x += missX; to.z += missZ; }
    const dir = to.clone().sub(from).normalize();
    s.ball.flight = {
      t: 0, from, to, dir, hit, zone, rate,
    };
    s.ball.resetT = 0;
    s.ball.life = 0;
    onToast((hit ? '命中！' : '没进…') + ' ' + (zone === 'green' ? '绿' : zone === 'yellow' ? '黄' : '红') +
      '区 ' + rate + '% 命中率（' + made + '/' + attempted + '）');
  }

  function restoreGravityFor(s) {
    const phys = thisPlayerPhysics();
    if (phys) {
      if (s.savedGravity != null) phys.gravityMult = s.savedGravity;
      if (s.savedJetpack != null) phys.jetpack = s.savedJetpack;
    }
  }

  function cancel() {
    if (!shot) return;
    const s = shot;
    shot = null;
    restoreGravityFor(s);
    bar.style.display = 'none';
  }

  function update(dt) {
    if (!(dt > 0)) return;
    syncBalls();
    ensureHandRig();
    const enabled = !!isEnabled();
    const spaceDown = !!(input && input.isDown && input.isDown('Space'));

    if (enabled && spaceDown && !spaceWasDown && !shot) beginCharge();
    if (!spaceDown && spaceWasDown && shot) release();
    if (!enabled && shot) cancel();
    spaceWasDown = spaceDown;

    if (shot) {
      shot.t += CURSOR_SPEED * dt;
      if (shot.t > 1) { shot.t = 2 - shot.t; shot.dir *= -1; }
      if (shot.t < 0) shot.t = -shot.t;
      cursorEl.style.left = (shot.t * 100).toFixed(2) + '%';
    }

    // 手持篮球：站在球场里、球不在飞/不在物理/不在回位冷却时握在手上；出手瞬间收起
    const court = findCourt();
    const inHand = !!court && !shot && !court.flight && !court.phys && court.resetT <= 0;
    if (handRig) {
      // 第三人称必须收起手持球：它挂在相机下（cam.add），第三人称相机拉远后
      // 会变成贴在屏幕中央的巨球。球场里的球/光柱是 scene 子节点，不受影响。
      handRig.visible = inHand && enabled && isFirstPerson();
      // 蓄力时球往后拉一点、微微上抬，出手前有个"举球"的感觉
      if (inHand) {
        const pull = shot ? 0.08 : 0;
        handRig.position.set(0.28, -0.30 + pull * 0.5, -0.46 + pull);
        handRig.rotation.x = shot ? -0.18 : 0;
      } else {
        handRig.rotation.x = 0;
      }
    }

    for (const b of balls) {
      if (b.flight) {
        const f = b.flight;
        f.t += dt / SHOT_TIME;
        if (f.t >= 1) {
          // 飞行结束：把球放到落点上方，交给真实物理继续弹跳滚动
          if (f.hit) playNetSwish(); // 进网瞬间刷网声（只在命中时，且只响一次）
          b.mesh.position.copy(f.to);
          b.flight = null;
          b.life = 0;
          // 命中：给球一个向下的速度穿网；不中：带一点前向速度弹开
          b.phys = {
            x: f.to.x, y: Math.max(f.to.y, BALL_R + 0.05), z: f.to.z,
            vx: f.dir.x * (f.hit ? 0.8 : 1.8) + (f.hit ? 0 : (Math.random() - 0.5) * 3),
            vy: f.hit ? -1.5 : 0.4 + Math.random() * 1.2,
            vz: f.dir.z * (f.hit ? 0.8 : 1.8) + (f.hit ? 0 : (Math.random() - 0.5) * 2),
          };
        } else {
          const t = f.t;
          b.mesh.position.lerpVectors(f.from, f.to, t);
          b.mesh.position.y += Math.sin(Math.PI * t) * 1.2;
        }
      } else if (b.phys) {
        b.life += dt;
        const before = b.phys.y;
        const grounded = moveSphereWorld(colliders, b.phys, dt, BALL_R, {
          gravity: BALL_GRAVITY, restitution: BALL_REST, friction: BALL_FRIC, floorY: 0,
        });
        b.mesh.position.set(b.phys.x, b.phys.y, b.phys.z);
        // 滚动：按水平速度转球（视觉）
        b.mesh.rotation.x += b.phys.vz * dt / BALL_R * 0.4;
        b.mesh.rotation.z -= b.phys.vx * dt / BALL_R * 0.4;
        // 停稳判定：贴地且三轴速度都很小
        const speed = Math.hypot(b.phys.vx, b.phys.vy, b.phys.vz);
        if ((grounded && speed < 0.35 && Math.abs(before - b.phys.y) < 0.05) || b.life > PHYS_LIFE) {
          b.phys = null;
          b.resetT = RESET_DELAY;
        }
      } else if (b.resetT > 0) {
        b.resetT -= dt;
        if (b.resetT <= 0) {
          b.resetT = 0;
          b.mesh.position.copy(hoopPoint(b.hoop, 'ballStart'));
        }
      } else {
        b.mesh.position.copy(hoopPoint(b.hoop, 'ballStart'));
      }
      // 光柱跟着球（只有球不在手上时才显示，手上那颗不需要指）
      const held = inHand && b === court;
      b.beam.visible = !held;
      if (b.beam.visible) placeBeam(b.beam, b.mesh.position.x, b.mesh.position.y, b.mesh.position.z);
    }
  }

  function clear() {
    cancel();
    for (const b of balls) {
      scene.remove(b.mesh); scene.remove(b.beam);
      if (b.courtViz) scene.remove(b.courtViz);
    }
    balls.length = 0;
    if (handRig) handRig.visible = false;
    bar.style.display = 'none';
    spaceWasDown = false;
  }

  function getInfo() { return { made, attempted, charging: !!shot, courts: balls.length }; }
  function isCharging() { return !!shot; }
  function setColliders(c) { colliders = c || []; }
  function activeCount() { return balls.filter((b) => b.flight || b.phys).length; }

  return { update, clear, getInfo, setColliders, activeCount, isCharging, beginCharge, cancel };
}
