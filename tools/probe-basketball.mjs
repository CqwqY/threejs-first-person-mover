// 投篮玩法静态 + 行为探针：
//  1) 关键字段必须在构造时给初值（防 NaN 累加静默失效）
//  2) 命中率映射 绿90/黄50/红10
//  3) 绿段随机、黄包两侧、红在两端（区间连续、无缝无重叠）
//  4) 重力保存/恢复成对出现；蓄力开始时不能写 `if (shot) return` 这类恒真守卫
//  5) 落叶玩法引用必须清零（createLeafFarm / leafFarm / leafTool / LeafPanel）
//  6) 篮球架 builtin 注册 + 球场半径落盘字段存在
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => fs.readFileSync(root + p, 'utf8').replace(/\r\n/g, '\n');
const game = read('src/core/Game.js');
const bb = read('src/world/Basketball.js');
const builtins = read('src/world/builtins.js');
const editor = read('src/editor/EditorApp.js');
const shop = read('src/player/Shop.js');
const hints = read('src/ui/KeyHints.js');
const html = read('editor.html');
let fail = 0;
const ok = (cond, name) => { if (cond) console.log('  OK  ' + name); else { console.error('  FAIL ' + name); fail++; } };

console.log('== 投篮玩法 ==');
ok(/HIT_RATE\s*=\s*\{\s*green:\s*90,\s*yellow:\s*50,\s*red:\s*10\s*\}/.test(bb), '命中率 绿90/黄50/红10');
ok(/let\s+shot\s*=\s*null/.test(bb) && /let\s+spaceWasDown\s*=\s*false/.test(bb)
  && /let\s+made\s*=\s*0/.test(bb) && /let\s+attempted\s*=\s*0/.test(bb), '累加/状态字段构造时给初值');
// 绿段位置随机
ok(/const\s+gc\s*=\s*0\.28\s*\+\s*Math\.random\(\)/.test(bb), '绿色段位置随机');
// 黄包绿外侧、红两端
ok(/seg\(0,\s*yellow0,\s*'#c62828'\)/.test(bb) && /seg\(yellow1,\s*1,\s*'#c62828'\)/.test(bb), '红色在两端');
ok(/yellow0\s*=\s*Math\.max\(0,\s*green0\s*-\s*0\.14\)/.test(bb)
  && /yellow1\s*=\s*Math\.min\(1,\s*green1\s*\+\s*0\.14\)/.test(bb), '黄色包在绿色外侧');
// 重力成对
ok(/phys\.gravityMult\s*=\s*SLOW_FALL/.test(bb) && /phys\.gravityMult\s*=\s*s\.savedGravity/.test(bb), '重力调小 + 出手恢复成对');
ok(!/if\s*\(!phys\s*\|\|\s*shot\)\s*return/.test(bb), 'saveGravity 无恒真守卫');
// 松手出手
ok(/if\s*\(!spaceDown\s*&&\s*spaceWasDown\s*&&\s*shot\)\s*release\(\)/.test(bb), '松手 = 出手');
// 游标往复
ok(/shot\.t\s*>\s*1/.test(bb) && /shot\.t\s*=\s*2\s*-\s*shot\.t/.test(bb), '游标往复滑动');
// Game 接入
ok(/this\.basketball\s*=\s*createBasketball/.test(game), 'Game 创建投篮模块');
ok(/this\.basketball\.update\(dt\)/.test(game), 'Game 主循环调用投篮更新');
ok(/getPhysics:\s*\(\)\s*=>\s*this\.localPlayer\s*&&\s*this\.localPlayer\.physics/.test(game), '注入玩家物理引用');

console.log('== 篮球架摆件 ==');
ok(/export const HOOP_URL\s*=\s*'builtin:hoop'/.test(builtins), 'builtin:hoop 注册');
ok(/kind === 'hoop'/.test(builtins), 'createBuiltin 识别 hoop');
ok(/HOOP_COURT_HALF\s*=\s*4/.test(builtins), '矩形选区半尺寸 4m');
ok(/pointInHoopCourtLocal\(px,\s*pz\)/.test(builtins), '矩形选区判定函数（跟三维区域同构）');
ok(/syncHoopStructure\(model\)/.test(builtins), '架体反向 scale 补偿函数');
ok(/h\.structure\.scale\.set\(1 \/ hx/.test(builtins), '反向 scale 用 1/holder.scale');
ok(/\{ label: '篮球架', url: 'builtin:hoop' \}/.test(editor), '编辑器素材库含篮球架');
ok(!/mvCourtR|mvCourtRow/.test(html), '编辑器已移除球场半径输入框（改用缩放轴）');
ok(!/courtR/.test(editor) && !/courtR/.test(builtins) && !/courtR/.test(read('src/world/EditorBuildings.js')), 'radius 参数已全清');
ok(/syncHoopStructure\(m\)/.test(read('src/world/EditorBuildings.js')), '游戏端读档补偿架体');
ok(/readTransformFromObject[\s\S]{0,900}syncHoopStructure/.test(editor), '编辑器缩放轴拖动后补偿架体');
ok(/HOOP_URL/.test(editor) && /item\.url === HOOP_URL/.test(editor), '篮球架不占碰撞');

console.log('== 落叶玩法移除 ==');
for (const file of ['Game.js', 'Shop.js', 'KeyHints.js']) {
  const src = file === 'Game.js' ? game : (file === 'Shop.js' ? shop : hints);
  ok(!/leafFarm|LeafFarm|LeafPanel|leaf_rake|leaf_broom|leafTool|落叶|挎包/.test(src), file + ' 无落叶引用');
}
ok(!fs.existsSync(root + 'src/world/LeafFarm.js'), 'LeafFarm.js 已删除');
ok(!fs.existsSync(root + 'src/ui/LeafPanel.js'), 'LeafPanel.js 已删除');

if (fail) { console.error('\n探针失败 ' + fail + ' 项'); process.exit(1); }
console.log('\n全部通过');
