// 守卫：升采样锐化必须在高对比边缘归零（否则栏杆/文字/黑白交界过冲成锯齿）。
// 纯 JS 复刻 shader 曲线，验证数值；并断言源码用 1.0 收力而非旧的 0.55。
import fs from 'node:fs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('OK  ' + m); } else { fail++; console.log('FAIL ' + m); } };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

const sharp = 0.85;
const kOld = (c) => sharp * 2 * (1 - 0.55 * smoothstep(0.02, 0.5, c));
const kNew = (c) => sharp * 2 * (1 - smoothstep(0.015, 0.25, c));

// 高对比边缘：旧式仍留 45%（=0.765），必然过冲；新式必须归零
ok(kOld(0.5) > 0.7, '旧曲线在最大对比仍有 ' + kOld(0.5).toFixed(3) + ' 锐化（锯齿根因）');
ok(kNew(0.5) === 0, '新曲线在最大对比锐化归零');
ok(kNew(0.25) === 0, '阈值以上完全不锐化');

// 中对比：新曲线应比旧曲线收得更早（0.15 时旧 ~1.3，新 ~0.2）
ok(kNew(0.15) < kOld(0.15), '中对比区新曲线比旧曲线收力更早');

// 平坦区必须保留足够锐化，否则画面发糊
ok(kNew(0.0) === sharp * 2, '平坦区保留满强度锐化 ' + kNew(0).toFixed(3));
ok(kNew(0.01) > sharp, '低对比细节仍被锐化');

// clamp 仍然兜底（邻域范围）
const c = 0.5, mn = 0.2, mx = 0.6;
ok(clamp(c + (c - 0.4) * kNew(0.5), mn, mx) === c, '边缘处结果等于原色，不过冲');

const src = fs.readFileSync(new URL('../src/core/Game.js', import.meta.url), 'utf8');
ok(/float edgeFade = 1\.0 - smoothstep\(0\.015, 0\.25, contrast\)/.test(src), '源码用 1.0 收力 + 0.015~0.25 阈值');
ok(!/1\.0 - 0\.55 \* smoothstep/.test(src), '旧的 0.55 收力已移除');
ok(/float k = uSharp \* 2\.0 \* edgeFade/.test(src), 'k 乘 edgeFade');

console.log('结果: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
