// 探针：校园本地学生群（LocalStudents）与 Game 接线、资产完整性。
// 静态断言查"语义"，不钉死代码字面形状（AGENTS.md §4）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const fails = [];
const ok = (cond, msg) => { if (!cond) fails.push(msg); };

const src = read('src/world/LocalStudents.js');
const game = read('src/core/Game.js');

// 资产：6 个模型必须真实存在、是合法 GLB、带骨骼 + 动画
const assets = [
  'student', 'schoolboy', 'schoolgirl', 'schoolkid', 'backpack-pupil', 'homeroom-teacher',
];
for (const name of assets) {
  const p = path.join(ROOT, 'public/assets/students', name + '.glb');
  ok(fs.existsSync(p), '缺少学生模型 public/assets/students/' + name + '.glb');
  if (!fs.existsSync(p)) continue;
  const buf = fs.readFileSync(p);
  ok(buf.toString('ascii', 0, 4) === 'glTF', name + '.glb 不是合法 GLB');
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  ok((gltf.skins || []).length > 0, name + '.glb 没有骨骼');
  ok((gltf.animations || []).length >= 2, name + '.glb 动画少于 2 个');
  const anims = (gltf.animations || []).map((a) => a.name.toLowerCase());
  ok(anims.some((n) => n.includes('idle')), name + '.glb 缺 idle 动画');
  ok(anims.some((n) => n.includes('walk')), name + '.glb 缺 walk 动画');
}

// 语义：骨架克隆（普通 clone 会断骨）；边界显式注入；先加后摘；累加字段初值；不碰背面剔除
ok(/instantiateRigged\s*\(/.test(src), '学生模型没有走 instantiateRigged（骨架会断）');
ok(/s\.physics\.bound\s*=\s*bound/.test(src), '学生 Physics 没有显式设 bound');
ok(/s\.holder\.add\(face\)[\s\S]{0,200}s\.holder\.remove\(fallback\)/.test(src), '换模型不是先加后摘（空窗口）');
ok(/_stopT:\s*0/.test(src) && /_stuckT:\s*0/.test(src), '累加字段缺初值（NaN 静默失效）');
ok(!/BackfaceCull|forceSingleSide/.test(src), '学生模块不应触碰背面剔除开关（SkinnedMesh 会整只消失）');
ok(/setBoundary\s*\(b\)[\s\S]{0,200}s\.physics\.bound\s*=\s*bound/.test(src), '边界变化没有同步到学生');
ok(/Math\.atan2\(-nx,\s*-nz\)/.test(src), '物理朝向换算缺失（学生倒走）');
ok(/s\.physics\.update\(dt,\s*s\.input/.test(src), '学生没有跑 PlayerPhysics（会穿墙）');

// Game 接线：import / 创建 / 每帧 update / 边界同步 / 对战隐藏
ok(/import\s*\{\s*createLocalStudents\s*\}/.test(game), 'Game 没有 import createLocalStudents');
ok(/createLocalStudents\(this\.scene,\s*this\.colliders,\s*this\.boundary\)/.test(game), 'Game 没有创建学生群');
ok(/this\.students\.update\(dt\)/.test(game), '主循环没有 update 学生群');
ok(/this\.students\.setBoundary\(active\)/.test(game), '边界同步没有下传到学生群');
ok(/this\.students\.setVisible\(!this\._combat\)/.test(game), '对战中没有隐藏学生群');

// 角色动画 Clip 名按大小写不敏感匹配（Gobkit 是 Idle/Walk 大写开头）
ok(/new RegExp\(kw,\s*'i'\)/.test(src), '动画 clip 匹配没有忽略大小写（Gobkit 用大写开头）');

if (fails.length) {
  console.error('✗ probe-local-students 失败 ' + fails.length + ' 项:');
  for (const f of fails) console.error('  - ' + f);
  process.exit(1);
}
console.log('✓ probe-local-students 通过：6 个学生 GLB 合法（骨骼+动画），骨架克隆/边界/朝向/先加后摘/接线全部就位');
