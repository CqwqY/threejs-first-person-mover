// 多地图（游戏侧）守卫探针：纯静态断言，不依赖浏览器。
// 守四件事：
//  ① ?map= 直达 + 顶栏按钮切换都走同一个 _switchMap；id 规则同服务端
//  ② 切换前清「脱离常规物理」的状态（车/纸飞机/球/滑索/灵魂出窍）——漏一个就是传送后下一帧被拽走
//  ③ 切回主地图时边界/赛道必须回落默认（否则沿用教室的小边界 = 被空气墙困住）
//  ④ 切换后通知顶栏刷新按钮文案（非主地图 → 「返回」）
// 用法：node tools/probe-maps.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const game = read('src/core/Game.js');
const eb = read('src/world/EditorBuildings.js');

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) fails++; };
function blockAt(src, anchor) {
  const i = src.indexOf(anchor);
  if (i < 0) return '';
  const b = src.indexOf('{', i);
  let depth = 0;
  for (let p = b; p < src.length; p++) {
    if (src[p] === '{') depth++;
    else if (src[p] === '}') { depth--; if (depth === 0) return src.slice(i, p + 1); }
  }
  return '';
}
const sw = blockAt(game, 'async _switchMap(mapId) {');

console.log('[1] 入口与 id 规则');
ok(/if \(\/\^\[a-z0-9_-\]\{1,32\}\$\/\.test\(mp\)\) this\._mapId = mp;/.test(game), '?map= 按服务端规则校验，非法回落主地图');
ok(/this\._sceneryRoots = roots;/.test(game), '构造期存下 sceneryRoots（切换重建建筑层要用）');
ok(/const data = await fetchRemoteScene\(game\._mapId \|\| ''\);/.test(game), '启动时按 ?map= 拉对应地图');
ok(/if \(id && !\/\^\[a-z0-9_-\]\{1,32\}\$\/\.test\(id\)\)/.test(sw), '_switchMap 允许空 id（= 主地图），非空才校验');
ok(/if \(id === this\._mapId\) \{ this\._toast\('已经在这张地图里了'\); return true; \}/.test(sw), '切到当前地图直接返回（不重建）');
ok(/if \(this\._combat\) \{ this\._toast\('对战中不能切换地图'\); return false; \}/.test(sw), '对战中禁止切图');

console.log('[2] 切换前清理脱离物理的状态');
ok(/if \(this\.localState\.ride\) this\._dismountVehicle\(\);/.test(sw), '先下车');
ok(/if \(this\.glider\) this\.glider\.clear\(\);/.test(sw), '退出纸飞机');
ok(/if \(this\.props && this\.props\.ridingBall\) this\.props\.exitBall\(\);/.test(sw), '退出大球');
ok(/this\._zip = null;/.test(sw), '脱离滑索');
ok(/this\._soul = null;/.test(sw), '收回灵魂出窍（否则镜头留在旧地图）');
ok(/this\.localState\.veh = '';\s*\n\s*this\.localState\.ride = 0;/.test(sw), '网络状态里的载具字段也清（别人看到你不挂在车上）');

console.log('[3] 重建 + 边界/赛道回落');
ok(/this\.colliders\.length = 0;\s*\n\s*buildEditorBuildings\(this\.scene, roots, data, this\.colliders\);/.test(sw), '清空碰撞体后用目标地图重建（buildEditorBuildings 内部清旧 holder）');
ok(/buildEditorLights\(this\.scene, data\);/.test(sw), '光源随地图换（函数内部先清旧灯）');
ok(/this\._applyBoundary\(data\.boundary \|\| defaultBoundary\(\)\);/.test(sw), '边界：地图没存 → 回落默认（不沿用上一张图的空气墙）');
ok(/this\._applyTrack\(data\.track \|\| defaultTrack\(\)\);/.test(sw), '赛道：地图没存 → 回落默认演示赛道');
ok(/if \(this\.localPlayer\) this\.localPlayer\.markCollidersDirty\(\);/.test(sw), '碰撞体变了 → 宽相位网格重建');
ok(/this\._bakedReady = false;\s*\n\s*this\._bakeWait = 0;/.test(sw), '烘焙阴影图标记过期（新建筑不在图里）');

console.log('[4] 传送与顶栏刷新');
ok(/const cx = b \? \(b\.minX \+ b\.maxX\) \/ 2 : 0;/.test(sw) && /this\._teleportLocal\(cx, 0, cz\);/.test(sw), '传送到目标地图边界中心');
ok(/if \(this\._onMapChanged\) this\._onMapChanged\(id\);/.test(sw), '切换完成后通知顶栏');
ok(/this\._onMapChanged = refreshMapBtn;/.test(game), '顶栏注册了刷新回调');
ok(/const name = this\._mapId \? '返回' : firstKey;/.test(game), '非主地图时按钮文案变「返回」');
ok(/if \(cur\) \{ this\._switchMap\(''\); return; \}/.test(game), '在命名地图里点按钮 → 回主地图');
ok(/this\._mapSwitching = false;/.test(sw) && /this\._mapSwitching = true;/.test(sw), '切换中标志成对置位/复位（防连点）');

console.log('[5] fetchRemoteScene 按 id 分流');
const fr = blockAt(eb, 'export async function fetchRemoteScene(mapId) {');
ok(!!fr, 'fetchRemoteScene 接收 mapId');
ok(/const q = id \? '\?id=' \+ encodeURIComponent\(id\) : '';/.test(fr), 'id 经 encodeURIComponent 拼进查询串');
ok(/fetch\(API_BASE \+ '\/api\/scene' \+ q\)/.test(fr), '拉 /api/scene?id=');

console.log(fails ? '\n' + fails + ' 条失败' : '\n全部通过');
process.exit(fails ? 1 : 0);
