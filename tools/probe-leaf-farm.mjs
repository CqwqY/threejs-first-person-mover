// 静态探针：落叶增量玩法 + R 键复位。
// 守卫点：① 卖钱数值护栏 ② 升级链完整 ③ 复位清掉所有「脱离物理」状态 ④ 建造模式避让。
import { readFileSync, existsSync } from 'node:fs';

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const leaf = read('src/world/LeafFarm.js');
const panel = read('src/ui/LeafPanel.js');
const game = read('src/core/Game.js');
const cfg = read('src/config.js');
const hints = read('src/ui/KeyHints.js');
const mobile = read('src/ui/MobileControls.js');
const main = read('src/main.js');

console.log('\n【1】文件与接线');
for (const p of ['src/world/LeafFarm.js', 'src/ui/LeafPanel.js']) ok(existsSync(p), p + ' 存在');
ok(/import \{ createLeafFarm \}/.test(game) && /import \{ createLeafPanel \}/.test(game), 'Game 引入两个模块');
ok(/this\.leafFarm\s*=\s*createLeafFarm/.test(game) && /this\.leafPanel\s*=\s*createLeafPanel/.test(game), 'Game 创建实例');
ok(/this\.leafFarm\.update\(dt\)/.test(game), '主循环推进落叶');
ok(/onCoins:\s*\(\)\s*=>\s*this\._refreshCoins\(\)/.test(game), '卖钱后刷新校卡余额');

console.log('\n【2】数值护栏（刷钱/NaN 是致命伤）');
ok(/w\.coins\s*=\s*Math\.max\(0,\s*w\.coins\s*\+\s*Math\.floor\(Number\(n\)\s*\|\|\s*0\)\)/.test(read('src/player/Shop.js')),
  'addCoins 有 clamp（升级扣钱依赖它）');
ok(/const value\s*=\s*Math\.floor\(bagValue\(\)\)/.test(leaf), '卖出金额向下取整（不产生小数学币）');
ok(/if \(n <= 0\)\s*\{\s*onToast/.test(leaf), '空挎包拒绝卖出');
ok(/if \(before < price\) return \{ ok: false/.test(leaf), '学币不够拒绝升级');
ok(/for \(const k of KINDS\) delete save\.bag\[k\.name\]/.test(leaf), '卖出后清空挎包（不会重复卖同一批）');
ok(/Number\.isFinite\(n\)/.test(leaf), '存档数字做有限性校验（NaN 不会进存档）');

console.log('\n【3】升级链完整（增量的核心）');
for (const id of ['cap', 'value', 'spawn', 'junk']) {
  ok(new RegExp("id:\\s*'" + id + "'").test(leaf), '升级项 ' + id);
}
ok(/BASE_CAP\s*\+\s*save\.levels\.cap\s*\*\s*8/.test(leaf), '容量升级生效');
ok(/1\s*\+\s*save\.levels\.value\s*\*\s*0\.25/.test(leaf), '单价升级生效');
ok(/Math\.pow\(0\.88,\s*save\.levels\.spawn\)/.test(leaf), '刷新速度升级生效');
ok(/const want\s*=\s*\(tool === 'broom' \? 8 : 3\) \+ bonus\(\)/.test(leaf), '工具熟练升级生效');

console.log('\n【4】固定落叶区 + 假物理');
ok(/MAX_LEAVES\s*=\s*80/.test(leaf), '落叶池有上限');
ok(/function makeZones/.test(leaf) && /zones\[Math\.floor\(Math\.random\(\) \* zones\.length\)\]/.test(leaf),
  '固定落叶区生成（不在玩家附近）');
ok(!/getPlayer\(\)\.x \+|p\.x \+ Math\.cos\(a\)/.test(leaf), '刷新点不依赖玩家坐标');
ok(/GRAVITY\s*=\s*3\.2/.test(leaf) && /TERMINAL_V/.test(leaf), '有重力+终端速度的假物理');
ok(/leaf\.vy\s*=\s*Math\.max\(-TERMINAL_V/.test(leaf), '下落速度被终端速度限制');
ok(/Math\.pow\(AIR_DRAG, dt\)/.test(leaf), '水平空气阻力');
ok(/leaf\.fall = false/.test(leaf) && /pos\.y = GROUND_Y/.test(leaf), '落地贴地并切状态');
ok(/_windX\s*=/.test(leaf) && /_windZ\s*=/.test(leaf) && /pos\.x \+= _windX/.test(leaf), '有风场吹动落叶');
ok(/shape: 'maple'|shape: 'fan'|shape: 'oval'/.test(leaf), '真实叶形轮廓（枫/银杏/椭圆）');
ok(/LineSegments/.test(leaf) && /kind\.vein/.test(leaf), '叶脉线');
ok(/while \(_spawnAcc >= sec\)/.test(leaf), '刷新用 while 补齐（低帧率不停刷）');
ok(/leaf\.life -= dt/.test(leaf) && /if \(leaf\.life <= 0\)/.test(leaf), '落叶有超时回收');

console.log('\n【4b】收集工具 + 逐片点击');
const shop = read('src/player/Shop.js');
ok(/id: 'leaf_rake'/.test(shop) && /id: 'leaf_broom'/.test(shop), '商店有钉耙和扫把');
ok(/effect: \{ k: 'leafTool', tool: 'rake' \}/.test(shop) && /tool: 'broom'/.test(shop), '工具有 effect 定义');
ok(/case 'leafTool'/.test(game), '技能槽 effect 分支');
ok(/this\._leafTool\s*=\s'hand'/.test(game), '默认徒手');
ok(/_pickLeafByAim\(/.test(game) && /new THREE\.Raycaster/.test(game), '射线逐片点击');
ok(/this\._leafRay\.far = 4/.test(game), '射线距离限制（不隔空捡）');
ok(/updateToolHeld\(0, true\)/.test(game) && /this\._leafSweepHeld/.test(game), '按住扫 + 松手停');
ok(/if \(tool === 'hand'\) return 0/.test(leaf), '徒手不能扫（只能点）');

console.log('\n【5】UI 面板');
ok(/createLeafPanel/.test(panel) && /buyUpgrade/.test(panel) && /sellAll/.test(panel), '面板接卖出/升级');
ok(/lf-sell/.test(panel) && /lf-ups/.test(panel) && /lf-cap/.test(panel), '面板有卖出/升级/容量条');
ok(/this\.leafPanel\.toggle\(\)/.test(game) && /KeyZ/.test(game), 'Z 键开关挎包');
ok(/this\._leafHint/.test(game) && /_updateMerchantHint/.test(game), '商人旁有挎包入口');
ok(!/pickupByHand/.test(game) && !/pickupByHand/.test(leaf), '没有残留的旧方法调用（ReferenceError 防线）');
ok(/_pickLeafByAim\(0, 0\)/.test(game), 'E 键/手机拾取兜底到射线点叶');

console.log('\n【6】R 键复位');
ok(/RESET_KEY:\s*'KeyR'/.test(cfg), 'config 定义复位键');
ok(/_resetToSpawn\(\)/.test(game), 'Game 实现复位');
ok(/e\.code === Config\.RESET_KEY/.test(game), '键盘监听用 config 键位');
ok(/!window\.__BUILD_TOOL_ACTIVE__/.test(game), '建造模式避让（R 被旋转占用）');
ok(/if \(this\._combat\) \{ this\._toast\('对战中不能复位'\)/.test(game), '对战中禁用（防作弊）');
for (const [pat, name] of [
  [/this\.glider\.clear\(\)/, '清纸飞机'],
  [/this\._dismountVehicle\(\)/, '下车'],
  [/this\.props\.exitBall\(\)/, '出球'],
  [/this\._zip = null/, '清滑索'],
  [/this\._soul = null/, '收灵魂'],
  [/physics\.velocity\.set\(0, 0, 0\)/, '清速度'],
  [/physics\._jumpsUsed = 0/, '清跳跃计数'],
  [/this\._markTeleport\(\)/, '广播瞬移序号'],
]) ok(pat.test(game.slice(game.indexOf('  _resetToSpawn() {'), game.indexOf('  _resetToSpawn() {') + 1400)), '复位：' + name);
ok(/onReset:\s*\(\)\s*=>\s*game\._resetToSpawn\(\)/.test(main), '手机端注入复位回调');
ok(/opts\.onReset/.test(mobile) && /mc-reset/.test(mobile), '手机端有复位按钮');
ok(/'r'\], label: '复位回出生点/.test(hints) && /'z'\], label: '落叶挎包/.test(hints), '操作说明同步');

console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
