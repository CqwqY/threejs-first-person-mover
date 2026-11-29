// 探针：纸飞机滑行的语义护栏（触发/承载/可控/取消/联机字段/静默失效）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const fails = [];
const ok = (c, m) => { if (!c) fails.push(m); };
const src = read('src/world/PaperGlider.js');
const game = read('src/core/Game.js');

// 触发：仅空中、消费一次性 jump
ok(/localState\.onGround[\s\S]{0,40}return false/.test(src), '地面按跳不应触发纸飞机');
ok(/input\.consumeJump\(\)/.test(src), '触发没有消费一次性 jump（会重复起跳）');
// 平地不给起飞：脚底高度门槛 + 必须先判高度再消费 jump（否则吞掉平地那次普通跳）
ok(/MIN_AIR_HEIGHT/.test(src), '没有滞空高度门槛');
const ts = src.slice(src.indexOf('function tryStart()'), src.indexOf('function tryStart()') + 700);
const heightAt = ts.indexOf('feet < MIN_AIR_HEIGHT');
const consumeAt = ts.indexOf('consumeJump()');
ok(heightAt > 0 && consumeAt > 0 && heightAt < consumeAt,
  '先消费 jump 再判高度 → 平地按跳被吞，玩家连普通跳都跳不起来');
ok(/1\.2m\s*>\s*0\.9m/.test(src), '缺少「门槛高于平地跳高」的推导注释');

// 三阶段状态机
for (const ph of ['entering', 'gliding', 'exiting']) {
  ok(src.includes("'" + ph + "'"), '缺阶段 ' + ph);
}
ok(/ENTER_DIST/.test(src) && /enterFromX/.test(src), '纸飞机没有从后方飞入');
ok(/localState\.x\s*=\s*x[\s\S]{0,120}localState\.z\s*=\s*z/.test(src), '承载阶段没有把位置写回玩家状态');

// 可控方向 + 加减速
ok(/input\.forwarded/.test(src) && /input\.joyY/.test(src), '没有支持 WASD/摇杆加减速');
ok(/input\.strafeRight/.test(src) && /yaw\s*[-+]=\s*s\s*\*\s*TURN_RATE/.test(src), '没有支持转向');
// 操作方向回归：yaw 减小=右转、pitch 正=抬头=上升（写反就是"所有操作反了"）
ok(/yaw\s*-=\s*s\s*\*\s*TURN_RATE/.test(src), '按 D 转向反了（yaw 必须 -=，减小=右转）');
ok(/Math\.sin\(pitch\)\s*\*\s*speed/.test(src) && !/Math\.sin\(-pitch\)/.test(src),
  '俯仰反了（抬头应上升：sin(pitch)，不是 sin(-pitch)）');
// 碰撞回归：滑行跳过 PlayerPhysics，必须自己查碰撞体，否则穿墙
ok(/sphereWorldMTV/.test(src) && /getColliders\(\)/.test(src), '滑行没有碰撞检测（会穿墙/无视物理）');
ok(/cancel\(\);\s*\/\/ 撞墙/.test(src), '撞墙没有退出滑行');
ok(/this\.glider\.getColliders\s*=/.test(game), 'Game 没有注入 colliders');

// 取消：再按跳 + 恢复常规物理
ok(/isGliding\(\)[\s\S]{0,60}consumeJump\(\)[\s\S]{0,60}cancel\(\)/.test(game), '滑行中再按跳没有取消');
ok(/function cancel\(\)/.test(src) && /setState\(''\)/.test(src), '取消没有清 veh 标记');
ok(/phase\s*=\s*'idle'[\s\S]{0,200}root\.visible\s*=\s*false/.test(src), '退出后没有隐藏飞机');
// exiting 卡死回归：必须算 active，且 Game 里 exit 期间只驱动动画、不跳过物理
ok(/phase === 'exiting'/.test(src) && /isActive\(\)[\s\S]{0,200}phase === 'exiting'/.test(src),
  'exiting 不算 active → update 永不执行 → phase 永久卡死 → 再也飞不起来');
ok(/gliderPhase === 'exiting'[\s\S]{0,80}this\.glider\.update\(dt\)/.test(game),
  'exiting 期间没有推进飞走动画');
// 飞走动画与玩家物理必须并行：exit 动画不能是 else-if 的一支，否则跳过 localPlayer.update ⇒ 人悬停被粘住
ok(/if \(gliderRiding\)[\s\S]{0,500}if \(gliderPhase === 'exiting'\)[\s\S]{0,300}this\.localPlayer\.update\(dt\)/.test(game),
  'exit 动画与玩家物理没并行 —— 飞机飞走时人会被粘住悬停');
ok(/resetJumps\(\)/.test(src) && /this\.glider\.resetJumps\s*=/.test(game),
  '取消时没重置 _jumpsUsed → 空中跳不起来');
ok(/RIDE_HEIGHT = 0\.35/.test(src), '机身高度没抬到视点下方（还在腰部）');

// 累加字段初值（静默失效第 2 条）
for (const v of ['t = 0', 'speed = GLIDE_SPEED', 'yaw = 0', 'pitch = 0', 'x = 0, y = 0, z = 0']) {
  ok(src.includes(v), '累加字段缺初值: ' + v);
}
// 不写空 catch
ok(!/\.catch\(\s*\(\)\s*=>\s*\{\s*\}\)|\.catch\(\s*\{\s*\}\)|\.catch\(\(\)\s*=>\s*\{\}\)/.test(src), '存在空 catch（静默失效第 1 条）');

// 联机：ride 必须保持 0（否则 updateLook 走车辆分支，鼠标转不了视角）
ok(/setState\('paper'\)/.test(src), '触发时没有设 veh=paper');
ok(!/setState\('paper',\s*[1-9]/.test(src), '不应把 ride 设成非 0（会破坏视角）');
ok(/ride 必须保持 0/.test(src), '缺少 ride=0 的约束注释');

// Game 接线
ok(/import\s*\{\s*createPaperGlider\s*\}/.test(game), 'Game 没有 import');
ok(/createPaperGlider\(this\.scene,\s*this\.camera,\s*this\.localState,\s*this\.input\)/.test(game), 'Game 没有创建');
ok(/this\.glider\.tryStart\(\)/.test(game) && /gliderRiding/.test(game), '主循环没有接入触发');
ok(/this\.glider\.update\(dt\)|_updatePaperGlider\(dt\)/.test(game), '主循环没有驱动');
ok(/this\.glider\.clear\(\)/.test(game), '死亡/对战没有清理');
ok(/getBoundary\s*=\s*\(\)/.test(game), '边界 getter 没注入（会飞出空气墙）');

if (fails.length) {
  console.error('✗ probe-paper-glider 失败 ' + fails.length + ' 项:');
  for (const f of fails) console.error('  - ' + f);
  process.exit(1);
}
console.log('✓ probe-paper-glider 通过：空中触发 / 后方飞入 / 承载 / 可控 / 按跳取消 / 联机字段 / 护栏全部就位');
