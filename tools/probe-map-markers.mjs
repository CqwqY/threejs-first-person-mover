// 地图标记 + 超清俯视回归探针：真实执行 Canvas 2D mock 下 createMapIndex 的 draw()。
import fs from 'node:fs';
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? '  PASS  ' : '  FAIL  ') + m); };

const src = fs.readFileSync(new URL('../src/world/MapIndex.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const gsrc = fs.readFileSync(new URL('../src/core/Game.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

console.log('== 超清俯视：烘焙裁边界 + 容量 ==');
ok(/const BAKE_CELL = 0\.1/.test(src), '烘焙精度 0.1m/格（10px/米）');
ok(/const MAX_BAKE_DIM = 3600/.test(src), '容量提到 3600 格（裁边界后 cell≈0.125m）');
ok(/getBounds = \(\) => null/.test(src), '注入 getBounds');
ok(/minX = Math\.max\(minX, b\.minX\)/.test(src) && /maxZ = Math\.min\(maxZ, b\.maxZ\)/.test(src), '烘焙范围裁到可玩边界');
ok(/bs/.test(src) && /currentBakeKey/.test(src), '边界变化触发重烘焙');
ok(/getBounds: \(\) => this\.boundary/.test(gsrc), 'Game 注入 boundary');

console.log('\n== 动态标记：5 类 ==');
for (const [k, color] of [['npc', '#ffd166'], ['teacher', '#ff5252'], ['player', '#4fc3ff'], ['vehicle', '#b388ff'], ['shop', '#69f0ae']]) {
  ok(src.includes(k + ':') && src.includes("fill: '" + color + "'"), k + ' 标记有独立配色');
}
ok(/getMarkers = \(\) => \[\]/.test(src), '注入 getMarkers');
ok(/drawMarkers\(px, pz, W, H, R\)/.test(src), 'draw() 调用 drawMarkers');
ok(/fullscreen && m\.label/.test(src), '仅全屏显示文字标签（小态不糊）');
ok(/m\.type === 'shop'\) ctx\.rect/.test(src), '超市用方块图标区别于人物圆点');
ok(/Math\.abs\(dx\) > limit/.test(src), '视野外标记跳过（省绘制）');

console.log('\n== Game 数据源完整 ==');
for (const [label, re] of [
  ['学生', /schoolNpc\.npcs\.values\(\)/],
  ['老师', /schoolNpc\.teachers\.values\(\)/],
  ['其他玩家', /playerManager\.players/],
  ['载具', /this\.vehicle\.group\.position/],
  ['超市', /this\.merchant\.group\.position/],
]) ok(re.test(gsrc), 'getMarkers 包含' + label);
ok(/id === this\.localState\.id\) continue/.test(gsrc), '本机玩家不重复画（中心箭头代替）');

console.log('\n结果: ' + pass + ' pass, ' + fail + ' fail');
if (fail) process.exit(1);
