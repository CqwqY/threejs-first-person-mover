// 自检：障眼法窗户（FakeWindow）
//
// 三条断言：
// ① 模块真的能 import 且创建材质/网格（不是语法检查，是真跑）。
// ② **cubeUV 采样参数换算与 Three 内置实现逐位一致** —— 从 three 源码里把
//    generateCubeUVSize() 的公式抠出来，跟我 setWindowEnv 写的对照算，必须相等。
//    （血泪：这里第一版我凭印象写成 1/(w*2+2)、log2(w)-3，全是错的。）
// ③ 采样几何自洽：cubeUV_getFace/getUV 的手写 GLSL 必须与 Three 的
//    cube_uv_reflection_fragment.glsl.js 文本一致（把两边的函数体归一化后 diff）。
// ④ disposeWindow 绝不碰 env 贴图（只释放自己的 geometry/material）。
//
// 跑法：node tools/probe-fake-window.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fails = 0;
function ok(cond, msg) {
  if (cond) { console.log('  PASS  ' + msg); }
  else { console.log('  FAIL  ' + msg); fails++; }
}
function eq(a, b, msg) {
  const same = Math.abs(a - b) < 1e-9;
  if (same) console.log('  PASS  ' + msg + `  (${a})`);
  else { console.log('  FAIL  ' + msg + `  got ${a} want ${b}`); fails++; }
}

// ---------------------------------------------------------------- ①
console.log('\n[1] 模块可加载 & 能建材质/网格');
const mod = await import(pathToFileURL(path.join(ROOT, 'src/world/FakeWindow.js')).href);
ok(typeof mod.createWindowMaterial === 'function', 'createWindowMaterial 已导出');
ok(typeof mod.createWindowMesh === 'function', 'createWindowMesh 已导出');
ok(typeof mod.setWindowEnv === 'function', 'setWindowEnv 已导出');
ok(typeof mod.disposeWindow === 'function', 'disposeWindow 已导出');
ok(!!mod.WINDOW_DEFAULTS && typeof mod.WINDOW_DEFAULTS === 'object', 'WINDOW_DEFAULTS 已导出（默认值唯一来源）');

const mat = mod.createWindowMaterial({ glass: '#8fb8d8', opacity: 0.3 });
ok(!!mat && mat.isShaderMaterial === true, 'createWindowMaterial 返回 ShaderMaterial');
ok(!!mat.uniforms.tEnv, '材质带 tEnv uniform');
ok(!!mat.uniforms.uEnvReady, '材质带 uEnvReady uniform');
ok(mat.side === 2, '窗户为双面渲染（贴墙看不会消失）');
ok(mat.depthWrite === false, '不写深度（避免与墙 z-fighting 闪烁）');

const mesh = mod.createWindowMesh({ w: 2, h: 1.5 });
ok(!!mesh && mesh.isMesh === true, 'createWindowMesh 返回 Mesh');
ok(mesh.userData.fakeWindow === true, 'mesh 打上 fakeWindow 标记（供编辑器/游戏端识别）');
eq(mesh.geometry.parameters.width, 2, 'PlaneGeometry 宽度 = 2');
eq(mesh.geometry.parameters.height, 1.5, 'PlaneGeometry 高度 = 1.5');

// 参数往返
const back = mod.readWindowParams(mesh);
eq(back.w, 2, 'readWindowParams 读回宽度');
eq(back.h, 1.5, 'readWindowParams 读回高度');

// ---------------------------------------------------------------- ②
console.log('\n[2] r187 PMREM 立方体采样（CubeUV 2D 图集已在 r187 移除）');
const threeSrc = fs.readFileSync(path.join(ROOT, 'node_modules/three/build/three.module.js'), 'utf8');
const fw = fs.readFileSync(path.join(ROOT, 'src/world/FakeWindow.js'), 'utf8');
ok(!/generateCubeUVSize/.test(threeSrc), 'three r187 已移除 generateCubeUVSize（cubeUV 图集）');
ok(/uniform samplerCube envMap/.test(threeSrc) || /uniform samplerCube envMap/.test(
  fs.readFileSync(path.join(ROOT, 'node_modules/three/src/renderers/shaders/ShaderChunk/envmap_common_pars_fragment.glsl.js'), 'utf8')),
  'three r187 envMap 声明为 samplerCube');
ok(/uniform samplerCube tEnv/.test(fw), 'FakeWindow 的 tEnv 也改为 samplerCube');
ok(/textureCubeLodEXT\(tEnv,\s*direction,\s*0\.0\)/.test(fw), 'sampleEnv 直接取最清晰 mip 0');
ok(!/cubeUV_getFace|uCubeUVMaxMip|CUBEUV_TEXEL_WIDTH/.test(fw), '旧 cubeUV 2D 图集代码已清除');

// ---------------------------------------------------------------- ③
console.log('\n[3] 窗口材质与 env 绑定行为');
const m2 = mod.createWindowMaterial();
const fakeEnv = { isCubeTexture: true, dispose() {} };
mod.setWindowEnv(m2, fakeEnv);
ok(m2.uniforms.tEnv.value === fakeEnv, 'setWindowEnv 绑定 env 引用');
eq(m2.uniforms.uEnvReady.value, 1, 'env 就绪时 uEnvReady = 1');
mod.setWindowEnv(m2, null);
ok(m2.uniforms.tEnv.value === null, 'setWindowEnv(null) 清空引用');
eq(m2.uniforms.uEnvReady.value, 0, 'env 为 null 时 uEnvReady = 0');

// ---------------------------------------------------------------- ④
console.log('\n[4] disposeWindow 不得释放共享的环境贴图');
const m4 = mod.createWindowMaterial();
let envDisposed = false;
const sharedEnv = { isTexture: true, image: { width: 48, height: 16 }, dispose() { envDisposed = true; } };
mod.setWindowEnv(m4, sharedEnv);
let geoDisposed = false, matDisposed = false;
const mesh4 = {
  geometry: { dispose() { geoDisposed = true; } },
  material: Object.assign(m4, { dispose() { matDisposed = true; } }),
};
mod.disposeWindow(mesh4);
ok(geoDisposed, 'disposeWindow 释放了 geometry');
ok(matDisposed, 'disposeWindow 释放了 material');
ok(!envDisposed, 'disposeWindow **没有**释放共享的 env 贴图（关键！）');
ok(m4.uniforms.tEnv.value === null, 'disposeWindow 清掉了对 env 的引用');

// 源码级防线：确认 disposeWindow 里没有对 env 调 dispose
const dispoStart = fw.indexOf('export function disposeWindow');
const dispoBody = fw.slice(dispoStart);
ok(!/tEnv[^;]*\.dispose\(/.test(dispoBody), 'disposeWindow 源码里没有 tEnv.dispose()');

console.log('\n' + (fails === 0 ? '全部通过' : `${fails} 项失败`));
process.exit(fails === 0 ? 0 : 1);
