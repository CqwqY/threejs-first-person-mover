// 投篮玩法：球场内按住跳键起跳 + 减慢下落，判定条出现并往复滑动，松手出手定格。
//
// 交互契约（用户定稿）：
//   - 按住跳键（PC 空格 / 手机「跳」按钮）：起跳并把下落重力临时调小，判定条出现；
//   - 条分红黄绿三段：绿色段位置随机、黄色包在绿色外侧、红色占两端；
//   - 游标在条上往复滑动；松手那一刻读游标所在段 → 命中率 绿90% / 黄50% / 红10%；
//   - 球从玩家面前飞向篮筐，命中穿网、未命中弹开；2 秒后球自动回到球场中心。
//
// 静默失效护栏：
//   - 所有累加/状态字段在构造时给初值，不靠隐式初始化；
//   - 起跳与出手走 Input.consumeJump / isDown('Space')，PC 与手机共用一套；
//   - 重力倍率改动必须成对保存/恢复，异常路径（对战/死亡/离开球场）也要恢复；
//   - 不写空 catch；UI 节点挂 body，不进场景树，不影响阴影/碰撞。
import * as THREE from 'three';
import { getHoops, pointInHoopCourtLocal } from './builtins.js';
import { ensureTheme } from '../ui/theme.js';

const HIT_RATE = { green: 90, yellow: 50, red: 10 };
const SLOW_FALL = 0.34;          // 蓄力期间重力倍率（正常 1，越小滞空越久）
const CURSOR_SPEED = 1.15;       // 游标往返速度（0..1 每秒）
const SHOT_TIME = 0.85;          // 球飞行时长（秒）
const RESET_DELAY = 1.8;         // 出手后多久把球送回中心

export function createBasketball(scene, opts = {}) {
  ensureTheme();
  const {
    getPlayer = () => null,
    getCamera = () => null,
    input = null,
    onToast = () => {},
    isEnabled = () => true,
  } = opts;

  const balls = [];   // [{ hoop, mesh, flight:null|{t,from,to,apex,hit}, resetT }]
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

  // 蓄力状态：{ ball, dir, green0, green1, yellow0, yellow1, t, savedGravity, savedJetpack }
  let shot = null;
  let spaceWasDown = false;
  let made = 0;
  let attempted = 0;

  function makeBall() {
    const g = new THREE.Group();
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(0.12, 14, 10),
      new THREE.MeshStandardMaterial({ color: 0xe0632a, roughness: 0.78, metalness: 0.02 }),
    );
    m.castShadow = false; // 小球不投阴影：省像素着色开销
    g.add(m);
    // 黑色条纹（三条经线 + 一条赤道），让滚动看得出来
    const lineMat = new THREE.LineBasicMaterial({ color: 0x201410 });
    for (let k = 0; k < 3; k++) {
      const pts = [];
      for (let i = 0; i <= 24; i++) {
        const a = i / 24 * Math.PI * 2;
        const r = 0.121;
        pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0));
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
    // 移除已失效的球
    for (let i = balls.length - 1; i >= 0; i--) {
      if (!hoops.includes(balls[i].hoop)) {
        if (shot && shot.ball === balls[i]) cancel();
        scene.remove(balls[i].mesh);
        balls.splice(i, 1);
      }
    }
    // 给新篮球架补球
    for (const hoop of hoops) {
      if (balls.some((b) => b.hoop === hoop)) continue;
      const mesh = makeBall();
      mesh.position.copy(hoopPoint(hoop, 'ballStart'));
      balls.push({ hoop, mesh, flight: null, resetT: 0 });
    }
  }

  function ballAtHoop(hoop) { return balls.find((b) => b.hoop === hoop) || null; }

  // 找玩家所在球场：把玩家世界坐标转进球场 holder 的局部系，跟矩形选区盒比大小
  // （跟三维区域 pointInZoneLocal 同构；holder 有 scale，worldToLocal 会自动抵消）
  function findCourt() {
    const p = getPlayer();
    if (!p) return null;
    const wp = new THREE.Vector3(p.x, p.y != null ? p.y : 0, p.z);
    for (const b of balls) {
      b.hoop.updateMatrixWorld(true);
      const local = b.hoop.worldToLocal(wp.clone());
      if (pointInHoopCourtLocal(local.x, local.z)) return b;
    }
    return null;
  }

  function buildZones() {
    // 绿段中心随机 0.28~0.72，宽度 0.12~0.20；黄段各外扩 0.14；剩下两端红
    const gc = 0.28 + Math.random() * 0.44;
    const gw = 0.12 + Math.random() * 0.08;
    const green0 = gc - gw / 2, green1 = gc + gw / 2;
    const yellow0 = Math.max(0, green0 - 0.14), yellow1 = Math.min(1, green1 + 0.14);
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
    // ⚠ 不能写 `if (shot) return`：beginCharge 是先赋值 shot 再调这里，
    //   那样守卫会恒成立 → 重力永远调不小 → 蓄力滞空没效果（零报错静默失效）。
    if (!phys || !shot) return;
    shot.savedGravity = phys.gravityMult;
    shot.savedJetpack = phys.jetpack;
    phys.gravityMult = SLOW_FALL;
    phys.jetpack = false; // 蓄力投篮期间喷气背包让位，避免一直往上飘
  }

  function thisPlayerPhysics() {
    // 由 opts 注入或运行时从 Game 拿；统一走一个函数，避免散落引用
    return (opts.getPhysics && opts.getPhysics()) || null;
  }

  function beginCharge() {
    const b = findCourt();
    if (!b) return false;
    if (b.flight || b.resetT > 0) return false;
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

    const hoop = s.ball.hoop;
    const rim = hoopPoint(hoop, 'rim');
    const from = s.ball.mesh.position.clone();
    // 未命中：落点在篮筐旁边偏一点
    const to = rim.clone();
    if (!hit) { to.x += (Math.random() - 0.5) * 1.1; to.z += 0.45 + Math.random() * 0.5; }
    const apex = Math.max(from.y, to.y) + 1.6 + Math.random() * 0.6;
    s.ball.flight = { t: 0, from, to, apex, hit, zone, rate };
    s.ball.resetT = 0;
    onToast((hit ? '命中！' : '没进…') + ' ' + (zone === 'green' ? '绿' : zone === 'yellow' ? '黄' : '红') +
      '区 ' + rate + '% 命中率（' + made + '/' + attempted + '）');
  }

  // 与 restoreGravity 分开：出手时 shot 已置空，这里用保存的值直接还原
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
    const enabled = !!isEnabled();
    const spaceDown = !!(input && input.isDown && input.isDown('Space'));

    if (enabled && spaceDown && !spaceWasDown && !shot) beginCharge();
    if (!spaceDown && spaceWasDown && shot) release();
    if (!enabled && shot) cancel();
    spaceWasDown = spaceDown;

    if (shot) {
      shot.t += CURSOR_SPEED * dt;
      if (shot.t > 1) { shot.t = 2 - shot.t; shot.dir *= -1; } // 往复
      if (shot.t < 0) shot.t = -shot.t;
      cursorEl.style.left = (shot.t * 100).toFixed(2) + '%';
    }

    for (const b of balls) {
      if (b.flight) {
        const f = b.flight;
        f.t += dt / SHOT_TIME;
        if (f.t >= 1) {
          b.mesh.position.copy(f.to);
          b.flight = null;
          b.resetT = RESET_DELAY;
        } else {
          const t = f.t;
          b.mesh.position.lerpVectors(f.from, f.to, t);
          b.mesh.position.y += Math.sin(Math.PI * t) * (f.apex - Math.max(f.from.y, f.to.y));
        }
      } else if (b.resetT > 0) {
        b.resetT -= dt;
        if (b.resetT <= 0) {
          b.resetT = 0;
          b.mesh.position.copy(hoopPoint(b.hoop, 'ballStart'));
        }
      } else {
        // 球静置在起点（无物理，避免多球滚动互相干扰）
        b.mesh.position.copy(hoopPoint(b.hoop, 'ballStart'));
      }
    }
  }

  function clear() {
    cancel();
    for (const b of balls) scene.remove(b.mesh);
    balls.length = 0;
    bar.style.display = 'none';
    spaceWasDown = false;
  }

  function getInfo() { return { made, attempted, charging: !!shot, courts: balls.length }; }

  return { update, clear, getInfo, beginCharge, cancel };
}
