// 跨年晚会烟花：升空弹 + 爆炸粒子，全部走 THREE.Points + 自定义 ShaderMaterial。
//
// 性能红线（本项目像素着色已是瓶颈，烟花绝不能再加负担）：
//   · 一套系统 = 1 个 Points = 1 个 draw call：所有烟花的所有粒子都在同一份 buffer 里，
//     颜色 / 大小 / 透明度全是 attribute（不用 uniform 数组），绝不用一堆 Mesh 球。
//   · 粒子池预分配：MAX_SHELLS 发 × PARTS_PER_SHELL 粒子，运行时零分配（update 里不 new 任何东西）。
//   · 共享资源（点精灵贴图）是模块级、只建一次；几何 / 材质只在 createFireworks 时建一次，
//     帧循环里绝不重建，dispose 只在整场晚会结束时调一次。
//
// 用法：
//   const fw = createFireworks(scene, { sfx: (kind) => audio.play(kind) });
//   fw.launch(0, 0, -40, { h: 20, r: 4, n: 160, c1: '#ff5533', c2: '#ffd24a', shape: 'chun', second: true });
//   // 每帧：fw.update(dt)
//
// scheme 是纯数据（可 JSON 序列化，供联机同步）；字段含义与钳制范围见 clampScheme。
import * as THREE from 'three';

export const MAX_SHELLS = 6;          // 同屏最多几发（超出则复用最旧的一发）
export const PARTS_PER_SHELL = 160;   // 每发最多粒子数（scheme.n 内部钳到此值）
const TRAIL_PARTS = 10;               // 每发升空拖尾的粒子数（含弹头）
const SLOT = PARTS_PER_SHELL + TRAIL_PARTS;   // 每发在池里占的粒子数
const MAX_PARTS = MAX_SHELLS * SLOT;
const RISE_SPEED = 16;                // 升空速度（米/秒）
const SECOND_DELAY = 0.35;            // 二段爆：爆炸后多少秒再给一次向外脉冲
const SECOND_KICK = 2.2;              // 二段爆速度脉冲（米/秒）
const HEAD_BRIGHT = [1.0, 0.92, 0.72]; // 升空弹头颜色（暖白）

const VERT = [
  'attribute vec3 aColor;',
  'attribute float aSize;',
  'attribute float aAlpha;',
  'uniform float uPixelRatio;',
  'varying vec3 vColor;',
  'varying float vAlpha;',
  'void main() {',
  '  vColor = aColor;',
  '  vAlpha = aAlpha;',
  '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
  '  gl_PointSize = aSize * (300.0 / -mv.z) * uPixelRatio;',
  '  gl_Position = projectionMatrix * mv;',
  '}',
].join('\n');
const FRAG = [
  'uniform sampler2D uMap;',
  'varying vec3 vColor;',
  'varying float vAlpha;',
  'void main() {',
  '  float a = texture2D(uMap, gl_PointCoord).a * vAlpha;',
  '  if (a < 0.004) discard;',
  '  gl_FragColor = vec4(vColor * a, a);',
  '}',
].join('\n');

// 点精灵贴图：64×64 径向渐变（中心白、边缘透明），整个进程只画一次。
let _spriteTex = null;
function spriteTexture() {
  if (_spriteTex) return _spriteTex;
  const s = 64;
  const cv = document.createElement('canvas');
  cv.width = cv.height = s;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0.0, 'rgba(255,255,255,1)');
  g.addColorStop(0.3, 'rgba(255,255,255,0.6)');
  g.addColorStop(1.0, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  _spriteTex = new THREE.CanvasTexture(cv);
  return _spriteTex;
}

// ---------------------------------------------------------------------------
// 点阵：「春」字 16×16 与数字 0-9（5×7 数码管字模放大到 16×16）
// 粒子初速度方向 = 点亮点位置（相对中心归一化）。
// ---------------------------------------------------------------------------
export const CHUN = [
  '................',
  '.......##.......',
  '.......##.......',
  '..############..',
  '..############..',
  '.......##.......',
  '.......##.......',
  '..############..',
  '..############..',
  '.......##.......',
  '....#..##..#....',
  '....#..##..#....',
  '....#..##..#....',
  '....########....',
  '....########....',
  '................',
];
const DIGIT_FONTS = [
  ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  ['.###.', '#...#', '....#', '..##.', '....#', '#...#', '.###.'],
  ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  ['.###.', '#....', '####.', '#...#', '#...#', '#...#', '.###.'],
  ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  ['.###.', '#...#', '#...#', '.####', '....#', '#...#', '.###.'],
];
// 5×7 字模放大到 16×16：每格占 2×2，整体居中（左右留 3 列、上下留 1 行）
export const DIGITS = DIGIT_FONTS.map((rows) => {
  const grid = [];
  for (let y = 0; y < 16; y++) {
    let line = '';
    for (let x = 0; x < 16; x++) {
      const fx = (x - 3) >> 1, fy = (y - 1) >> 1;
      line += (fx >= 0 && fx < 5 && fy >= 0 && fy < 7 && rows[fy][fx] === '#') ? '#' : '.';
    }
    grid.push(line);
  }
  return grid;
});

// 点阵 → 中心化坐标表 [x, y, ...]（单位：格），缓存避免重复计算
const _gridCache = new Map();
function gridPoints(grid) {
  let pts = _gridCache.get(grid);
  if (pts) return pts;
  pts = [];
  let cx = 0, cy = 0, n = 0;
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      if (grid[y][x] !== '#') continue;
      pts.push(x, 15 - y);            // 翻转 y 让字正立（第 0 行在顶）
      cx += x; cy += 15 - y; n++;
    }
  }
  cx /= n; cy /= n;
  for (let i = 0; i < pts.length; i += 2) { pts[i] -= cx; pts[i + 1] -= cy; }
  _gridCache.set(grid, pts);
  return pts;
}

// ---------------------------------------------------------------------------
// scheme 钳制：所有数值字段都有范围，越界一律钳回（联机同步时对端数据不可信）
// ---------------------------------------------------------------------------
const SHAPES = ['sphere', 'ring', 'heart', 'star', 'chun'];
const DEFAULTS = { h: 18, r: 3, n: 120, c1: '#ff5533', c2: '#ffd24a' };
export function clampScheme(scheme) {
  const s = scheme && typeof scheme === 'object' ? scheme : {};
  const num = (v, lo, hi, dflt) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);
  const col = (v, dflt) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : dflt);
  return {
    h: num(s.h, 8, 30, DEFAULTS.h),                 // 爆点高度 8~30 米
    r: num(s.r, 1, 6, DEFAULTS.r),                  // 爆炸半径 1~6
    n: Math.round(num(s.n, 20, PARTS_PER_SHELL, DEFAULTS.n)),   // 粒子数 20~160
    c1: col(s.c1, DEFAULTS.c1),                     // 主色
    c2: col(s.c2, DEFAULTS.c2),                     // 副色
    shape: SHAPES.includes(s.shape) ? s.shape : 'sphere',
    trail: s.trail !== false,
    second: s.second !== false,
    g: num(s.g, 0, 1, 0.35),                        // 重力 0~1
    life: num(s.life, 1, 3, 2.2),                   // 寿命 1~3 秒
  };
}

const _c = new THREE.Color();   // 模块级临时对象：只在 launch 时用，update 不碰
function hexToRgb(hex, out) {
  _c.set(hex);
  out[0] = _c.r; out[1] = _c.g; out[2] = _c.b;
}

// 每个 scene 一套实例（launchDigit 复用，不额外增加 draw call）
const _instances = new Map();

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------
export function createFireworks(scene, opts = {}) {
  const sfx = typeof opts.sfx === 'function' ? opts.sfx : null;

  const positions = new Float32Array(MAX_PARTS * 3);
  const colors = new Float32Array(MAX_PARTS * 3);
  const sizes = new Float32Array(MAX_PARTS);
  const alphas = new Float32Array(MAX_PARTS);
  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  const colAttr = new THREE.BufferAttribute(colors, 3);
  const sizeAttr = new THREE.BufferAttribute(sizes, 1);
  const alphaAttr = new THREE.BufferAttribute(alphas, 1);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  colAttr.setUsage(THREE.DynamicDrawUsage);
  sizeAttr.setUsage(THREE.DynamicDrawUsage);
  alphaAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('aColor', colAttr);
  geo.setAttribute('aSize', sizeAttr);
  geo.setAttribute('aAlpha', alphaAttr);
  // 粒子是绝对世界坐标且每帧变化：用超大包围球 + frustumCulled=false，防止过期包围球把整朵烟花剔掉
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e6);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: spriteTexture() }, uPixelRatio: { value: 1 } },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.name = 'fireworks';
  points.frustumCulled = false;
  points.visible = false;
  points.renderOrder = 10;
  scene.add(points);

  // ---- 粒子池（全部预分配的扁平数组，update 里零分配）----
  const vel = new Float32Array(MAX_PARTS * 3);   // 速度
  const life = new Float32Array(MAX_PARTS);      // 剩余寿命
  const maxLife = new Float32Array(MAX_PARTS);   // 总寿命
  const baseSize = new Float32Array(MAX_PARTS);  // 初始大小
  const shells = [];
  for (let i = 0; i < MAX_SHELLS; i++) {
    shells.push({
      active: false, rising: false, secondDone: false,
      start: i * SLOT, count: 0, n: 0,
      x: 0, y: 0, z: 0, baseY: 0, t: 0, riseTime: 0,
      grid: null,                       // 数字烟花：点阵坐标表（null = 走 shape 采样）
      scheme: null,
      c1: new Float32Array(3), c2: new Float32Array(3),
    });
  }
  let enabled = true;
  let alive = 0;
  let roundRobin = 0;

  function allocShell() {
    for (let i = 0; i < MAX_SHELLS; i++) {
      if (!shells[i].active) return shells[i];
    }
    // 全忙：复用最旧的一发（round-robin）
    const sh = shells[roundRobin % MAX_SHELLS];
    roundRobin++;
    clearShell(sh);
    return sh;
  }
  function clearShell(sh) {
    for (let i = sh.start; i < sh.start + SLOT; i++) {
      alphas[i] = 0;
      life[i] = 0;
    }
    sh.active = false;
  }

  // 发射一枚升空弹：从 (x,y,z) 升空，到高度后爆炸
  // 内部参数 grid：数字点阵（launchDigit 用）；外部不传
  function launch(x, y, z, scheme, grid) {
    if (!enabled) return null;
    if (!Number.isFinite(x)) x = 0;
    if (!Number.isFinite(y)) y = 0;
    if (!Number.isFinite(z)) z = 0;
    const s = clampScheme(scheme);
    const sh = allocShell();
    const count = grid ? Math.min(PARTS_PER_SHELL, Math.max(s.n, 60)) : s.n;
    sh.active = true;
    sh.rising = true;
    sh.secondDone = false;
    sh.x = x; sh.y = y; sh.z = z; sh.baseY = y;
    sh.t = 0;
    sh.riseTime = Math.max(0.25, s.h / RISE_SPEED);
    sh.count = count;
    sh.n = s.n;
    sh.grid = grid || null;
    sh.scheme = s;
    hexToRgb(s.c1, sh.c1);
    hexToRgb(s.c2, sh.c2);
    // 弹头 + 拖尾粒子占本槽位的尾部 TRAIL_PARTS 个（爆炸时弹头并入爆炸粒子、拖尾熄灭）
    const head = sh.start + PARTS_PER_SHELL;
    for (let i = 0; i < TRAIL_PARTS; i++) {
      const pi = head + i;
      positions[pi * 3] = x; positions[pi * 3 + 1] = y - i * 0.4; positions[pi * 3 + 2] = z;
      colors[pi * 3] = HEAD_BRIGHT[0]; colors[pi * 3 + 1] = HEAD_BRIGHT[1]; colors[pi * 3 + 2] = HEAD_BRIGHT[2];
      sizes[pi] = i === 0 ? 0.55 : 0.2 * (1 - i / TRAIL_PARTS) + 0.05;
      alphas[pi] = i === 0 ? 1 : 0.9 * (1 - i / TRAIL_PARTS);
      life[pi] = 1e9; maxLife[pi] = 1e9; baseSize[pi] = sizes[pi];
    }
    alive = Math.max(alive, 1);
    points.visible = true;
    if (sfx) sfx('launch');
    return sh;
  }

  // 形状 → 单位方向（写入预分配的 _shapeDirs，长度 count*3）
  const _shapeDirs = new Float32Array(PARTS_PER_SHELL * 3);
  function fillDirs(shape, count) {
    const d = _shapeDirs;
    if (shape === 'ring') {
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + Math.random() * 0.08;
        const rr = 0.96 + Math.random() * 0.08;
        d[i * 3] = Math.cos(a) * rr;
        d[i * 3 + 1] = (Math.random() - 0.5) * 0.12;
        d[i * 3 + 2] = Math.sin(a) * rr;
      }
    } else if (shape === 'heart') {
      for (let i = 0; i < count; i++) {
        const t = (i / count) * Math.PI * 2;
        const hx = 16 * Math.pow(Math.sin(t), 3);
        const hy = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
        const len = Math.hypot(hx, hy) || 1;
        const j = 0.94 + Math.random() * 0.12;
        d[i * 3] = (hx / len) * j;
        d[i * 3 + 1] = (hy / len) * j + 0.35;      // 心形重心偏下，整体上移让形状居中
        d[i * 3 + 2] = (Math.random() - 0.5) * 0.15;
      }
    } else if (shape === 'star') {
      for (let i = 0; i < count; i++) {
        const k = Math.floor((i / count) * 10);
        const t0 = (k / 10) * Math.PI * 2 + Math.PI / 2;
        const t1 = ((k + 1) / 10) * Math.PI * 2 + Math.PI / 2;
        const r0 = (k & 1) === 0 ? 1 : 0.45;
        const r1 = (k & 1) === 0 ? 0.45 : 1;
        const u = Math.random();
        const ax = Math.cos(t0) * r0, ay = Math.sin(t0) * r0;
        const bx = Math.cos(t1) * r1, by = Math.sin(t1) * r1;
        d[i * 3] = ax + (bx - ax) * u;
        d[i * 3 + 1] = ay + (by - ay) * u;
        d[i * 3 + 2] = (Math.random() - 0.5) * 0.12;
      }
    } else if (shape === 'chun') {
      fillGridDirs(CHUN, count, d, 0.28);
    } else {
      // sphere：黄金螺旋球面均匀 + 轻微随机扰动
      const ga = Math.PI * (3 - Math.sqrt(5));
      for (let i = 0; i < count; i++) {
        const yy = count > 1 ? 1 - (i / (count - 1)) * 2 : 0;
        const rad = Math.sqrt(Math.max(0, 1 - yy * yy));
        const th = ga * i;
        const j = 0.92 + Math.random() * 0.16;
        d[i * 3] = Math.cos(th) * rad * j;
        d[i * 3 + 1] = yy * j;
        d[i * 3 + 2] = Math.sin(th) * rad * j;
      }
    }
    return d;
  }
  // 点阵 → 方向表：每个亮点一个粒子，粒子多于亮点时在亮点附近随机加厚
  function fillGridDirs(grid, count, d, jitter) {
    const pts = gridPoints(grid);
    const n = pts.length / 2;
    const k = 1 / 7;    // 16 格宽 → 约 ±1 单位
    for (let i = 0; i < count; i++) {
      const p = (i % n) * 2;
      d[i * 3] = pts[p] * k + (Math.random() - 0.5) * jitter;
      d[i * 3 + 1] = pts[p + 1] * k + (Math.random() - 0.5) * jitter;
      d[i * 3 + 2] = (Math.random() - 0.5) * jitter;
    }
  }

  // 爆炸：按形状给粒子初速度
  function explode(sh) {
    const s = sh.scheme;
    const start = sh.start, count = sh.count;
    const bx = sh.x, by = sh.y, bz = sh.z;
    const spd = s.r * 1.6;              // 初速：让粒子在寿命内大致铺满半径 r
    const dirs = sh.grid ? fillGridDirsInto(sh.grid, count) : fillDirs(s.shape, count);
    const c1 = sh.c1, c2 = sh.c2;
    for (let i = 0; i < count; i++) {
      const pi = start + i;
      positions[pi * 3] = bx; positions[pi * 3 + 1] = by; positions[pi * 3 + 2] = bz;
      vel[pi * 3] = dirs[i * 3] * spd;
      vel[pi * 3 + 1] = dirs[i * 3 + 1] * spd;
      vel[pi * 3 + 2] = dirs[i * 3 + 2] * spd;
      const k = count > 1 ? i / (count - 1) : 0;
      colors[pi * 3] = c1[0] + (c2[0] - c1[0]) * k;
      colors[pi * 3 + 1] = c1[1] + (c2[1] - c1[1]) * k;
      colors[pi * 3 + 2] = c1[2] + (c2[2] - c1[2]) * k;
      const sz = 0.5 + Math.random() * 0.3;
      sizes[pi] = sz; baseSize[pi] = sz; alphas[pi] = 1;
      const lf = s.life * (0.85 + Math.random() * 0.3);
      life[pi] = lf; maxLife[pi] = lf;
    }
    // 拖尾粒子熄灭（弹头已在上面被爆炸粒子覆盖不到——弹头是独立 index，这里清掉）
    const head = start + PARTS_PER_SHELL;
    for (let i = 0; i < TRAIL_PARTS; i++) { alphas[head + i] = 0; life[head + i] = 0; }
    if (sfx) sfx('boom');
  }
  function fillGridDirsInto(grid, count) {
    fillGridDirs(grid, count, _shapeDirs, 0.06);
    return _shapeDirs;
  }

  // 每帧推进：dt 为真实秒数
  function update(dt) {
    if (!points.visible) return;
    const step = Math.min(0.1, Math.max(0, dt || 0));    // 切后台回来 dt 可能很大，钳一下防跳变
    let n = 0;
    for (let si = 0; si < MAX_SHELLS; si++) {
      const sh = shells[si];
      if (!sh.active) continue;
      sh.t += step;
      if (sh.rising) {
        const k = Math.min(1, sh.t / sh.riseTime);
        sh.y = sh.baseY + sh.scheme.h * k;
        const head = sh.start + PARTS_PER_SHELL;
        for (let i = 0; i < TRAIL_PARTS; i++) {
          const pi = head + i;
          positions[pi * 3] = sh.x;
          positions[pi * 3 + 1] = sh.y - i * 0.4;
          positions[pi * 3 + 2] = sh.z;
          n++;
        }
        if (sh.t >= sh.riseTime) { sh.rising = false; sh.t = 0; explode(sh); }
        continue;
      }
      const s = sh.scheme;
      const start = sh.start, count = sh.count;
      const g = s.g * 9.8;
      const secondNow = s.second && !sh.secondDone && sh.t >= SECOND_DELAY;
      if (secondNow) sh.secondDone = true;
      let any = false;
      for (let i = 0; i < count; i++) {
        const pi = start + i;
        if (life[pi] <= 0) continue;
        life[pi] -= step;
        if (life[pi] <= 0) { alphas[pi] = 0; continue; }
        any = true;
        n++;
        const v = pi * 3;
        vel[v + 1] -= g * step;
        if (s.trail) {
          const damp = 1 - Math.min(0.9, 1.1 * step);    // 空气阻力：拖尾感
          vel[v] *= damp; vel[v + 1] *= damp; vel[v + 2] *= damp;
        }
        if (secondNow) {
          // 二段爆：沿当前位置相对爆点的方向再推一把（在爆点附近的随机推）
          let dx = positions[v] - sh.x, dy = positions[v + 1] - sh.y, dz = positions[v + 2] - sh.z;
          const dl = Math.hypot(dx, dy, dz);
          if (dl > 1e-4) { dx /= dl; dy /= dl; dz /= dl; }
          else { dx = 0; dy = 1; dz = 0; }
          vel[v] += dx * SECOND_KICK;
          vel[v + 1] += dy * SECOND_KICK;
          vel[v + 2] += dz * SECOND_KICK;
        }
        positions[v] += vel[v] * step;
        positions[v + 1] += vel[v + 1] * step;
        positions[v + 2] += vel[v + 2] * step;
        const u = 1 - life[pi] / maxLife[pi];             // 0→1 年龄比例
        alphas[pi] = 1 - u * u;                           // 前段亮、后段加速淡出
        sizes[pi] = baseSize[pi] * (u < 0.15 ? 0.7 + u / 0.15 * 0.5 : 1.2 - u * 0.8);   // 先大后小
      }
      if (!any) clearShell(sh);
    }
    alive = n;
    points.visible = n > 0;
    if (n > 0) {
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      sizeAttr.needsUpdate = true;
      alphaAttr.needsUpdate = true;
    }
  }

  function setEnabled(b) {
    enabled = !!b;
    if (enabled) return;
    for (const sh of shells) clearShell(sh);
    alive = 0;
    points.visible = false;
    alphaAttr.needsUpdate = true;
  }

  function setPixelRatio(pr) {
    mat.uniforms.uPixelRatio.value = Math.max(0.5, Math.min(3, pr || 1));
  }

  function dispose() {
    scene.remove(points);
    geo.dispose();
    mat.dispose();
    // 点精灵贴图是模块级共享资源（多个实例 / 再次创建时复用），这里不释放
    for (const [k, v] of _instances) if (v === api) _instances.delete(k);
  }

  const api = { launch, update, setEnabled, setPixelRatio, dispose, points, material: mat, geometry: geo };
  return api;
}

// 取（或建）某个 scene 的共享实例：launchDigit 用它，不额外增加 draw call
function sharedInstance(scene, opts) {
  let inst = _instances.get(scene);
  if (!inst) {
    inst = createFireworks(scene, opts);
    _instances.set(scene, inst);
  }
  return inst;
}

// 数字烟花：爆出一朵「数字」形状的烟花（跨年倒数 10→1 用）。
// 复用该 scene 上已有的烟花实例；调用方仍需每帧 update（用返回值上的 update）。
// color 可省略（默认暖白）。digit 钳到 0~9。
export function launchDigit(scene, x, y, z, digit, color, opts) {
  const d = Math.max(0, Math.min(9, Math.floor(Number(digit) || 0)));
  const col = (typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)) ? color : '#ffffff';
  const fw = sharedInstance(scene, opts);
  fw.launch(x, y, z, {
    h: 18, r: 3.2, n: 120, c1: col, c2: col,
    shape: 'sphere', trail: false, second: false, g: 0.15, life: 2.4,
  }, DIGITS[d]);
  return fw;
}
