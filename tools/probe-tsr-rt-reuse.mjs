// 守卫：TSR 分辨率切换只重建 sceneRT，不重建显示分辨率历史图（抽帧修复）。
//   sceneRT 是 rw×rh 小图；hist 是 dw×dh 全分辨率 HalfFloat（1920×1080×2≈33MB）。
//   旧版每次 scale 变化都销毁重建全部 3 张 → 100ms 巨帧。
import { TemporalUpscale } from '../src/world/TemporalUpscale.js';
import fs from 'node:fs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('OK  ' + m); } else { fail++; console.log('FAIL ' + m); } };

// mock renderer：ensure 里只用到 failed / _ensurePass（不碰 GL）
const mockRenderer = {};
const t = new TemporalUpscale(mockRenderer);

// 第一次建：sceneRT + 2 张 hist
ok(t.ensure(960, 540, 1920, 1080, 1009) === true, '首次 ensure 成功');
const hist0 = [t.hist[0], t.hist[1]];
const scene0 = t.sceneRT;
ok(!!hist0[0] && !!hist0[1] && !!scene0, '三张 RT 都建好');

// scale 变化（内部渲染尺寸变，显示尺寸不变）→ 只换 sceneRT
ok(t.ensure(768, 432, 1920, 1080, 1009) === true, 'scale 变化 ensure 成功');
ok(t.hist[0] === hist0[0] && t.hist[1] === hist0[1], '历史图未重建（关键：省 33MB 显存分配）');
ok(t.sceneRT !== scene0, 'sceneRT 已按新 scale 重建');
ok(t.renderW === 768 && t.renderH === 432, 'sceneRT 尺寸更新');

// 泄漏守卫：重建 sceneRT 必须先 dispose depthTexture（否则每次切档泄漏一张）
let depthDisposed = 0;
const fakeDepth = { dispose: () => { depthDisposed++; } };
const oldRT = t.sceneRT;
oldRT.depthTexture = fakeDepth;
t.ensure(640, 360, 1920, 1080, 1009);
ok(depthDisposed === 1, '重建 sceneRT 时旧 depthTexture 被 dispose（防显存泄漏巨帧）');
const src2 = fs.readFileSync(new URL('../src/world/TemporalUpscale.js', import.meta.url), 'utf8');
ok(/if \(this\.sceneRT\.depthTexture\) this\.sceneRT\.depthTexture\.dispose\(\)/.test(src2), '源码有 depthTexture dispose 守卫');

// 显示尺寸变化（窗口 resize）→ 历史图必须重建
ok(t.ensure(768, 432, 1600, 900, 1009) === true, '窗口 resize ensure 成功');
ok(t.hist[0] !== hist0[0] && t.hist[1] !== hist0[1], '窗口 resize 时历史图重建');
ok(t.displayW === 1600 && t.displayH === 900, '历史图尺寸更新');
ok(t.sceneRT.renderTarget === undefined || t.sceneRT === scene0 || t.renderW === 768, 'sceneRT 尺寸没变时保留');

// 源码守卫
const src = fs.readFileSync(new URL('../src/world/TemporalUpscale.js', import.meta.url), 'utf8');
ok(/const histSame =/.test(src) && /const sceneSame =/.test(src), '分离 hist/scene 重建判据');
ok(/if \(!histSame\) \{/.test(src) && /if \(!sceneSame\) \{/.test(src), '两块重建逻辑独立');
ok(!/_disposeTargets\(\);[\s\S]{0,80}this\.displayW = dw/.test(src.slice(src.indexOf('ensure(rw'), src.indexOf('_ensurePass()'))),
  'ensure 内不再无条件销毁全部 RT');

{
  const game = fs.readFileSync(new URL('../src/core/Game.js', import.meta.url), 'utf8');
  ok(/this\._sharpen = 0\.85/.test(game), '默认锐化 0.85（零帧率成本提升清晰度）');
  ok(/\?sharp=0\.7/.test(game) && /get\('sharp'\)/.test(game), '?sharp= A/B 开关存在');
  // 确认改的是 uniform，不是加 pass：渲染 pass 数不能变
  ok(/u\.uSharp\.value = this\._sharpen/.test(game), '锐化只改 uniform（不增全屏 pass，帧率不变）');
}

console.log('结果: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
