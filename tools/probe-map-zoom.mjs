// 全屏地图缩放/拖动回归探针：状态初值、锚点缩放、拖动阈值、点击抑制、复位。
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../src/world/MapIndex.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? '  PASS  ' : '  FAIL  ') + m); };

console.log('== 状态初值（静默失效 #2） ==');
ok(/let zoom = 1;/.test(src), 'zoom 初值 1');
ok(/let panX = 0, panZ = 0;/.test(src), 'panX/panZ 初值 0');
ok(/let dragging = false, dragMoved = false, dragX = 0, dragY = 0, suppressClick = false;/.test(src), '拖动状态全部有初值');

console.log('\n== 滚轮以光标为锚点缩放 ==');
ok(/addEventListener\('wheel'/.test(src) && /passive: false/.test(src), 'wheel 监听非 passive（能 preventDefault）');
ok(/Math\.max\(0\.25, Math\.min\(6, zoom \* \(e\.deltaY > 0 \? 0\.85 : 1\.18\)\)\)/.test(src), '缩放范围 0.25~6×，滚轮上下分档');
ok(/const wx = before\.x \+ \(mx - W \/ 2\) \/ s0/.test(src), '记录光标下的世界坐标（缩放前）');
ok(/panX = wx - \(mx - W \/ 2\) \/ s1 - bx/.test(src) && /panZ = wz - \(my - H \/ 2\) \/ s1 - bz/.test(src), '反解 pan 保持锚点不动');

console.log('\n== 拖动平移 ==');
ok(/addEventListener\('pointerdown'/.test(src) && /pointerup/.test(src), 'pointer 事件（触屏可用）');
ok(/window\.addEventListener\('pointermove'/.test(src), 'move/up 挂 window（移出画布也能收尾）');
ok(/Math\.hypot\(dx, dy\) > 4\) dragMoved = true/.test(src), '4px 阈值区分点击与拖动');
ok(/panX -= dx \/ s; panZ -= dy \/ s/.test(src), '拖动方向与世界坐标反向（拖图跟手）');
ok(/if \(suppressClick\) \{ suppressClick = false; return; \}/.test(src), '拖动后吞掉 click，不会误退出全屏');

console.log('\n== 复位与视图中心 ==');
ok(/zoom = 1; panX = 0; panZ = 0/.test(src), '退出全屏/双击复位');
ok(/dblclick/.test(src), '双击复位入口');
ok(/const R = fullscreen \? VIEW_R_FULL \/ zoom : VIEW_R;/.test(src), '缩放影响视野半径');
ok(/return \{ x: bx \+ panX, z: bz \+ panZ \}/.test(src), '全屏视图中心 = 玩家 + pan');
ok(/ctx\.translate\(sx, sy\)/.test(src), '箭头按玩家世界坐标画（不再是画布中心）');
ok(/全屏操作提示/.test(src), '全屏显示缩放倍率与操作说明');

console.log('\n结果: ' + pass + ' pass, ' + fail + ' fail');
if (fail) process.exit(1);
