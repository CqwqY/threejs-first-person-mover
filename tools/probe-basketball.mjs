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
// 第三人称相机挂件守卫（2026-12-12）：挂在相机下的手持模型必须在第一人称才显示，
// 否则第三人称相机拉远后会变成贴屏巨物。四个 rig（篮球/棍子/控制枪/加特林）都要判。
ok(/isFirstPerson = \(\) => true/.test(bb) && /handRig\.visible = inHand && enabled && isFirstPerson\(\)/.test(bb),
  '手持篮球可见性含 isFirstPerson 判据（第三人称收起）');
ok(/isFirstPerson: \(\) => !this\.thirdPerson/.test(game), 'Game 给 Basketball 传 !thirdPerson');
ok(/if \(cam && isFirstPerson\(\)\)/.test(bb) && /const yaw = Number\.isFinite\(pl\.viewYaw\) \? pl\.viewYaw : pl\.yaw/.test(bb),
  '出手点第三人称分支：用玩家位置+视线，不用相机位置');
ok(/new THREE\.Vector3\(pl\.x, \(pl\.y \|\| 0\), pl\.z\)/.test(bb),
  '第三人称出手点用 localState.y 眼睛高度（不多加 1.5m 抬高）');

ok(/this\._clubRig\.visible =[\s\S]{0,120}!this\.thirdPerson/.test(game), '棍子第三人称收起');
ok(/this\._ctrlRig\.visible = held/.test(game) && /const held =[\s\S]{0,120}!this\.thirdPerson/.test(game), '控制枪第三人称收起');
ok(/this\._gatlingRig\.visible = held/.test(game) && /const held = this\._gatlingOn && !this\.thirdPerson/.test(game), '加特林第三人称收起');

ok(/HIT_RATE\s*=\s*\{\s*green:\s*90,\s*yellow:\s*50,\s*red:\s*10\s*\}/.test(bb), '命中率 绿90/黄50/红10');
ok(/let\s+shot\s*=\s*null/.test(bb) && /let\s+spaceWasDown\s*=\s*false/.test(bb)
  && /let\s+made\s*=\s*0/.test(bb) && /let\s+attempted\s*=\s*0/.test(bb), '累加/状态字段构造时给初值');
// 绿段位置随机
ok(/const\s+gc\s*=\s*0\.25\s*\+\s*Math\.random\(\)/.test(bb), '绿色段位置随机');
ok(/CURSOR_SPEED\s*=\s*1\.6/.test(bb), '游标速度折中 1.6');
ok(/const gw = 0\.10 \+ Math\.random\(\) \* 0\.06/.test(bb), '绿区折中 0.10~0.16');
ok(/BALL_R = 0\.25/.test(bb), '篮球半径放大到 0.25m');
ok(/TorusGeometry\(0\.46/.test(builtins), '篮筐口径放大到 0.46m');
// 黄包绿外侧、红两端
ok(/seg\(0,\s*yellow0,\s*'#c62828'\)/.test(bb) && /seg\(yellow1,\s*1,\s*'#c62828'\)/.test(bb), '红色在两端');
ok(/yellow0\s*=\s*Math\.max\(0,\s*green0\s*-\s*0\.12\)/.test(bb)
  && /yellow1\s*=\s*Math\.min\(1,\s*green1\s*\+\s*0\.12\)/.test(bb), '黄色包在绿色外侧');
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
ok(/pointInCourtWorld\(px,\s*pz,\s*court\)/.test(builtins), '世界矩形判定函数');
ok(/courtFromPoints\(x1,\s*z1,\s*x2,\s*z2/.test(builtins), '两点规整成矩形函数');
ok(/let minX = Math\.min/.test(builtins), 'courtFromPoints 用 let（可钳制最小边长）');
ok(/\{ label: '篮球架', url: 'builtin:hoop' \}/.test(editor), '编辑器素材库含篮球架');
ok(/id="tCourt"/.test(html) && /id="courtPanel"/.test(html), '编辑器有「球场」模式按钮与面板');
ok(/setMode\('court'\)/.test(editor), '球场模式可切换');
ok(/onCourtDown\(e\)/.test(editor) && /groundPos\(e\.clientX, e\.clientY, hit\)/.test(editor), '球场模式点地面取点');
ok(/frameCourtTop\(\)/.test(editor), '球场模式俯瞰取景');
ok(/state\.courtPts\.length === 2/.test(editor), '两点定矩形');
ok(/out\.court = \{/.test(editor) && /court:\s*\(it\.court/.test(editor), '球场矩形随场景序列化/反序列化');
ok(/m\.userData\.__hoop\.court = courtFromPoints/.test(read('src/world/EditorBuildings.js')), '游戏端读档写入球场矩形');
ok(/pointInCourtWorld\(p\.x, p\.z, court\)/.test(bb), 'Basketball.js 用世界矩形判定');
ok(/makeCourtViz\(court\)/.test(bb), '篮球场选区可视化框');
ok(/HOOP_URL/.test(editor) && /item\.url === HOOP_URL/.test(editor), '篮球架不占碰撞');

console.log('== 手持球 / 纸飞机互斥 / 物理 / 光柱 ==');
ok(/ensureHandRig\(\)/.test(bb) && /cam\.add\(handRig\)/.test(bb), '第一人称手持篮球挂在相机下');
ok(/handRig\.visible = inHand/.test(bb), '进球场才显示手中球');
ok(/basketBusy/.test(game) && /!basketBusy && this\.glider\.tryStart\(\)/.test(game), '投篮期间不触发纸飞机');
ok(/launchPoint\(\)/.test(bb) && /cam\.getWorldDirection/.test(bb), '球从视线前方（手中）飞出');
ok(/moveSphereWorld\(colliders, b\.phys, dt, BALL_R/.test(bb), '球用真实物理积分器');
ok(/setColliders\(c\)/.test(bb) && /basketball\.setColliders\(this\.colliders\)/.test(game), 'Game 注入碰撞体给球');
ok(/b\.phys = null;\s*b\.resetT = RESET_DELAY/.test(bb), '球停稳后才回位');
ok(/makeBeam\(\)/.test(bb) && /placeBeam\(/.test(bb), '球下方光柱');
ok(/missX = \(Math\.random\(\) - 0\.5\) \* 6/.test(bb) && /missZ = 1 \+ Math\.random\(\) \* 3/.test(bb), '不中落点大幅随机（左右±3m/前方1~4m）');
ok(/vx: f\.dir\.x \* \(f\.hit \? 0\.8 : 1\.8\) \+ \(f\.hit \? 0 : \(Math\.random\(\) - 0\.5\) \* 3\)/.test(bb), '不中弹开速度随机');
ok(/if \(f\.hit\) playNetSwish\(\)/.test(bb), '命中且飞行结束时播放刷网声一次');
ok(/import \{ playNetSwish \} from '..\/audio\/Sfx\.js'/.test(bb), '引入音效模块');

console.log('== 落叶玩法移除 ==');
for (const file of ['Game.js', 'Shop.js', 'KeyHints.js']) {
  const src = file === 'Game.js' ? game : (file === 'Shop.js' ? shop : hints);
  ok(!/leafFarm|LeafFarm|LeafPanel|leaf_rake|leaf_broom|leafTool|落叶|挎包/.test(src), file + ' 无落叶引用');
}
ok(!fs.existsSync(root + 'src/world/LeafFarm.js'), 'LeafFarm.js 已删除');
ok(!fs.existsSync(root + 'src/ui/LeafPanel.js'), 'LeafPanel.js 已删除');

if (fail) { console.error('\n探针失败 ' + fail + ' 项'); process.exit(1); }
console.log('\n全部通过');
