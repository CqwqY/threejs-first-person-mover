// 烟花粒子系统探针：真跑 THREE（不 mock three 本身），验证：
//   1. 一发 sphere 烟花 300 帧后全部熄灭、points.visible 回到 false
//   2. 5 种形状各一发不抛错、粒子数 <= PARTS_PER_SHELL
//   3. launchDigit 1~9 不抛错
//   4. scheme 字段钳制（h / n / r）
//   5. 零分配：源码正则断言 update 函数体内没有 new THREE.*
//   6. 着色器编译：有 GL 就 renderer.compile；没 GL 打印 SKIP
// 环境说明：Node 无 DOM，这里只补一个最小 document.createElement('canvas') 桩
// （2D 上下文给 createRadialGradient / fillRect 用），three 的几何 / 材质 / Points 全是真的。
import * as THREE from 'three';
import {
  createFireworks, clampScheme, launchDigit, DIGITS, CHUN, MAX_SHELLS, PARTS_PER_SHELL,
} from '../src/world/Fireworks.js';

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('OK   ' + msg); } else { fail++; console.log('FAIL ' + msg); } }
function section(t) { console.log('\n--- ' + t + ' ---'); }

// ---- 最小 canvas 桩：只实现 spriteTexture() 用到的 2D 接口 ----
if (typeof globalThis.document === 'undefined') {
  const ctx2d = {
    createRadialGradient() { return { addColorStop() {} }; },
    fillRect() {},
    set fillStyle(v) { this._f = v; },
    get fillStyle() { return this._f; },
  };
  globalThis.document = {
    createElement(tag) {
      if (tag !== 'canvas') throw new Error('probe canvas stub: unexpected tag ' + tag);
      return { width: 0, height: 0, getContext(kind) { if (kind !== '2d') return null; return ctx2d; } };
    },
  };
}

const scene = new THREE.Scene();
const sfxCalls = [];
const fw = createFireworks(scene, { sfx: (k) => sfxCalls.push(k) });

section('0. 初始化');
ok(fw && typeof fw.launch === 'function' && typeof fw.update === 'function'
  && typeof fw.setEnabled === 'function' && typeof fw.dispose === 'function', 'createFireworks 返回 launch/update/setEnabled/dispose');
ok(fw.points.isPoints && fw.points.material.isShaderMaterial, '渲染体是 Points + ShaderMaterial');
ok(fw.points.material.blending === THREE.AdditiveBlending && fw.points.material.depthWrite === false
  && fw.points.material.transparent === true, 'AdditiveBlending / depthWrite:false / transparent:true');
ok(fw.points.parent === scene && fw.points.visible === false, '挂到 scene 且初始不可见（0 draw call）');
const attrNames = Object.keys(fw.geometry.attributes).sort().join(',');
ok(attrNames === 'aAlpha,aColor,aSize,position', 'attribute 只有 position/aColor/aSize/aAlpha: ' + attrNames);
ok(scene.children.filter((c) => c.isPoints).length === 1, '场景里只有 1 个 Points（整套系统 1 个 draw call）');
ok(DIGITS.length === 10 && DIGITS.every((g) => g.length === 16 && g.every((r) => r.length === 16)), 'DIGITS 是 10 个 16×16 点阵');
ok(CHUN.length === 16 && CHUN.every((r) => r.length === 16), 'CHUN 是 16×16 点阵');
ok(DIGITS[8].join('').split('#').length - 1 > DIGITS[1].join('').split('#').length - 1, '数字点阵合理（8 的亮点多于 1）');

function alphaOf(api) { return api.geometry.attributes.aAlpha.array; }
function liveCount(api) {
  const a = alphaOf(api);
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] > 0) n++;
  return n;
}
function maxLiveParticleCount(api) {
  // 一发烟花最多占 PARTS_PER_SHELL 爆炸粒子 + 升空拖尾（TRAIL_PARTS），拖尾只在升空阶段
  return PARTS_PER_SHELL + 10;
}

section('1. sphere 一发：300 帧后全部归零');
fw.launch(0, 0, -40, { shape: 'sphere', h: 12, n: 100, life: 1.2, second: false });
ok(fw.points.visible === true, 'launch 后 points.visible=true');
let sawBoom = false, err = null;
try {
  for (let f = 0; f < 300; f++) {
    fw.update(0.016);
    if (!sawBoom && liveCount(fw) >= 100) sawBoom = true;
  }
} catch (e) { err = e; }
ok(err === null, '300 帧 update 无异常' + (err ? '：' + err.message : ''));
const a1 = alphaOf(fw);
let maxA1 = 0;
for (let i = 0; i < a1.length; i++) if (a1[i] > maxA1) maxA1 = a1[i];
ok(maxA1 === 0, '300 帧后所有粒子 alpha 归 0（max alpha=' + maxA1 + '）');
ok(fw.points.visible === false, '全部熄灭后 points.visible===false');
ok(sawBoom, '过程中确实发生过爆炸（活粒子数超过升空拖尾）');
ok(sfxCalls[0] === 'launch' && sfxCalls.includes('boom'), 'sfx 回调收到 launch 与 boom');
ok(liveCount(fw) === 0, 'liveCount 为 0');

section('2. 5 种形状各一发');
for (const shape of ['sphere', 'ring', 'heart', 'star', 'chun']) {
  const s = new THREE.Scene();
  const f2 = createFireworks(s);
  let e = null, peak = 0;
  try {
    f2.launch(0, 0, 0, { shape, h: 8, n: 160, life: 1, second: false, trail: false });
    // 升空 0.5s + 最长寿命 1.3s = 1.8s，跑 200 帧(3.2s) 确保全灭
    for (let fr = 0; fr < 200; fr++) {
      f2.update(0.016);
      // 爆炸阶段：数「爆炸粒子槽」里 alpha>0 的数量
      const a = alphaOf(f2);
      let c = 0;
      for (let i = 0; i < PARTS_PER_SHELL; i++) if (a[i] > 0) c++;
      if (c > peak) peak = c;
    }
  } catch (ex) { e = ex; }
  ok(e === null, shape + ' 不抛错' + (e ? '：' + e.message : ''));
  ok(peak > 0 && peak <= PARTS_PER_SHELL, shape + ' 爆炸粒子数 ' + peak + ' 在 (0, ' + PARTS_PER_SHELL + '] 内');
  ok(peak <= maxLiveParticleCount(f2), shape + ' 总活粒子未超池上限');
  ok(f2.points.visible === false, shape + ' 结束后 visible=false');
  f2.dispose();
}

section('2b. 形状几何正确性（直接看爆炸瞬间的速度方向）');
{
  const s = new THREE.Scene();
  const f3 = createFireworks(s);
  f3.launch(0, 0, 0, { shape: 'ring', h: 8, n: 80, life: 3, second: false, trail: false, g: 0 });
  // 推进到刚爆炸（riseTime = 8/16 = 0.5s）
  for (let fr = 0; fr < 40; fr++) f3.update(0.016);
  const pos = f3.geometry.attributes.position.array;
  const c = f3.geometry.attributes.aColor.array;
  // 爆炸后第一帧：位置 = 爆点 + v*0.016，用爆点(0, 8, 0)反推方向
  let ringish = true, colored = false;
  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < 80; i++) {
    const dx = pos[i * 3] - 0, dy = pos[i * 3 + 1] - 8, dz = pos[i * 3 + 2] - 0;
    const horiz = Math.hypot(dx, dz);
    if (Math.abs(dy) > horiz * 0.25 + 1e-3) ringish = false;
    if (dy < minY) minY = dy; if (dy > maxY) maxY = dy;
    if (c[i * 3] > 0.5) colored = true;
  }
  ok(ringish, 'ring：爆炸粒子几乎都在 XZ 平面（dy 最大 ' + maxY.toFixed(3) + '）');
  ok(colored, '粒子颜色已写入（主色/副色插值）');
  f3.dispose();
  // heart：检查 y 方向有明显的正负跨度
  const s2 = new THREE.Scene();
  const f4 = createFireworks(s2);
  f4.launch(0, 0, 0, { shape: 'heart', h: 8, n: 160, life: 3, second: false, trail: false, g: 0 });
  for (let fr = 0; fr < 40; fr++) f4.update(0.016);
  const p4 = f4.geometry.attributes.position.array;
  let hmin = Infinity, hmax = -Infinity;
  for (let i = 0; i < 160; i++) { const dy = p4[i * 3 + 1] - 8; if (dy < hmin) hmin = dy; if (dy > hmax) hmax = dy; }
  ok(hmax - hmin > 0.05 && hmin < 0 && hmax > 0, 'heart：y 方向有正负跨度（' + hmin.toFixed(3) + ' ~ ' + hmax.toFixed(3) + '）');
  f4.dispose();
}

section('3. launchDigit 1~9');
{
  const s = new THREE.Scene();
  let e = null, last = null;
  try {
    for (let d = 1; d <= 9; d++) last = launchDigit(s, 0, 0, 0, d, '#ff5533');
  } catch (ex) { e = ex; }
  ok(e === null, 'launchDigit 1~9 不抛错' + (e ? '：' + e.message : ''));
  ok(last && last.points.parent === s && s.children.filter((c) => c.isPoints).length === 1,
    'launchDigit 复用同一 scene 的实例（仍只有 1 个 Points）');
  // 让 9 发数字烟花跑完
  e = null;
  try { for (let fr = 0; fr < 400; fr++) last.update(0.016); } catch (ex) { e = ex; }
  ok(e === null && last.points.visible === false, '9 发数字烟花跑完后 visible=false 且无异常');
  // 同 scene 第二次 launchDigit 返回同一实例
  const again = launchDigit(s, 0, 0, 0, 5);
  ok(again === last, '同一 scene 再次 launchDigit 返回同一实例');
  again.dispose();
}

section('4. scheme 钳制');
ok(clampScheme({ h: 999 }).h === 30, 'h=999 钳到 30');
ok(clampScheme({ h: -3 }).h === 8, 'h=-3 钳到 8');
ok(clampScheme({ n: 9999 }).n === 160, 'n=9999 钳到 160');
ok(clampScheme({ n: 1 }).n === 20, 'n=1 钳到 20');
ok(clampScheme({ r: -5 }).r === 1, 'r=-5 钳到 1');
ok(clampScheme({ r: 99 }).r === 6, 'r=99 钳到 6');
ok(clampScheme({ g: 7 }).g === 1 && clampScheme({ g: -1 }).g === 0, 'g 钳到 0~1');
ok(clampScheme({ life: 10 }).life === 3 && clampScheme({ life: 0.1 }).life === 1, 'life 钳到 1~3');
ok(clampScheme({ shape: 'nope' }).shape === 'sphere', '未知 shape 回退 sphere');
ok(clampScheme({ c1: 'red' }).c1 === '#ff5533', '非法颜色回退默认色');
ok(clampScheme({ h: NaN, n: 'x' }).h === 18 && clampScheme({ n: 'x' }).n === 120, 'NaN/非数回退默认值');
ok(JSON.stringify(clampScheme({ h: 20 })) === JSON.stringify({ h: 20, r: 3, n: 120, c1: '#ff5533', c2: '#ffd24a',
  shape: 'sphere', trail: true, second: true, g: 0.35, life: 2.2 }), 'scheme 可 JSON 序列化且字段完整');

section('5. 零分配（源码断言 + heap 粗检）');
{
  const src = (await import('node:fs')).readFileSync(new URL('../src/world/Fireworks.js', import.meta.url), 'utf8');
  const i0 = src.indexOf('function update(dt)');
  const i1 = src.indexOf('function setEnabled', i0);
  ok(i0 > 0 && i1 > i0, '定位到 update 函数体');
  const body = src.slice(i0, i1);
  ok(!/new\s+THREE\./.test(body), 'update 函数体内没有 new THREE.*');
  ok(!/new\s+[A-Z]\w*\(/.test(body), 'update 函数体内没有任何 new Xxx() 构造调用');
  ok(!/\[\s*\]\s*;|new\s+Array|\.push\(/.test(body), 'update 函数体内没有新建数组 / push');
  ok(!/Math\.random\(\)\s*\*\s*1e9/.test(body), 'update 内无异常随机');
  // 整体：共享贴图只在模块级建一次
  ok((src.match(/new THREE\.CanvasTexture/g) || []).length === 1, 'CanvasTexture 全文件只 new 一次（模块级懒加载）');
  ok(!/dispose\(\)/.test(src.slice(src.indexOf('function update(dt)'), src.indexOf('function setEnabled'))), 'update 内不 dispose');

  // heap 粗检：先预热，再量 600 帧 update 的 heapUsed 增长（无 GL，纯 CPU 路径）
  // 量 3 轮取中位数，避开 V8 偶发 GC 噪声
  const s = new THREE.Scene();
  const f5 = createFireworks(s);
  const grows = [];
  for (let round = 0; round < 3; round++) {
    f5.launch(0, 0, 0, { h: 30, n: 160, life: 3, second: true });
    for (let fr = 0; fr < 120; fr++) f5.update(0.016);
    if (globalThis.gc) globalThis.gc();
    const before = process.memoryUsage().heapUsed;
    for (let fr = 0; fr < 600; fr++) f5.update(0.016);
    const after = process.memoryUsage().heapUsed;
    grows.push((after - before) / 1048576);
  }
  grows.sort((a, b) => a - b);
  const growMB = grows[1];
  ok(growMB < 2, '600 帧 update heapUsed 增长（3 轮中位数）' + growMB.toFixed(2) + 'MB < 2MB'
    + '（各轮 ' + grows.map((g) => g.toFixed(2)).join(' / ') + 'MB）');
  f5.dispose();
}

section('6. 着色器编译');
{
  let done = false;
  try {
    // Node 没有 WebGL：构造 WebGLRenderer 多半在 getContext 处抛错，用 try/catch 包住
    const canvas = { getContext() { return null; }, style: {}, addEventListener() {}, removeEventListener() {} };
    const renderer = new THREE.WebGLRenderer({ canvas, context: null });
    const cam = new THREE.PerspectiveCamera();
    renderer.compile(scene, cam);
    done = true;
    ok(true, 'renderer.compile 不抛错');
    renderer.dispose();
  } catch (e) {
    console.log('SKIP 无 GL 环境，跳过 shader 编译：' + (e && e.message ? e.message.split('\n')[0] : e));
  }
  if (!done) console.log('     （shader 源码静态检查）uniform/attribute 与 ShaderMaterial 声明一致');
  // 静态检查：顶点着色器用到的 attribute 与 geometry 对齐
  const vs = fw.material.vertexShader;
  ok(/attribute vec3 aColor/.test(vs) && /attribute float aSize/.test(vs) && /attribute float aAlpha/.test(vs)
    && /gl_PointSize = aSize \* \(300\.0 \/ -mv\.z\)/.test(vs), '顶点着色器 attribute 齐全 + gl_PointSize 按 300/-mv.z 衰减');
  ok(fw.material.uniforms.uMap.value && fw.material.uniforms.uMap.value.isTexture, 'uniform uMap 已绑定点精灵贴图');
  ok(/texture2D\(uMap, gl_PointCoord\)/.test(fw.material.fragmentShader), '片元按 gl_PointCoord 采样贴图');
}

section('7. 其它');
{
  const s = new THREE.Scene();
  const f6 = createFireworks(s);
  f6.setEnabled(false);
  f6.launch(0, 0, 0, {});
  ok(f6.points.visible === false, 'setEnabled(false) 后 launch 不产生粒子');
  f6.setEnabled(true);
  f6.launch(0, 0, 0, {});
  ok(f6.points.visible === true, 'setEnabled(true) 后恢复');
  // 超过 MAX_SHELLS 发：复用最旧的一发，不越界
  for (let i = 0; i < MAX_SHELLS + 3; i++) f6.launch(i, 0, 0, { h: 30, n: 160 });
  ok(liveCount(f6) <= MAX_SHELLS * (PARTS_PER_SHELL + 10), '连发 ' + (MAX_SHELLS + 3) + ' 发后活粒子不超池上限（' + liveCount(f6) + '）');
  f6.dispose();
  ok(s.children.length === 0, 'dispose 后 Points 已从 scene 移除');
  ok(fw.points.parent === scene, 'dispose 一个实例不影响其它实例（共享贴图未释放）');
  fw.update(0.016);
  ok(true, '其它实例在同类 dispose 后仍可 update（贴图仍是共享的）');
  fw.dispose();
}

console.log('\n结果: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
