// 舞台音游守卫：谱面真实鼓点 + 双轨判定 + 程序化编舞 + 相机运镜 + 手机 UI 隐藏 + F 键清空修复
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => fs.readFileSync(root + p, 'utf8').replace(/\r\n/g, '\n');
const stage = read('src/world/DanceStage.js');
const charts = read('src/world/dance-charts.js');
const game = read('src/core/Game.js');
let fail = 0;
const ok = (c, m) => { if (c) console.log('  OK  ' + m); else { console.error('  FAIL ' + m); fail++; } };

console.log('== 舞台音游 ==');
// 1) 谱面来自真实鼓点：4 首、每首有 beats、时间是秒不是拍号
const songBlocks = charts.split(/\n\s*\{ name: /).slice(1);
ok(songBlocks.length === 4, '4 首歌谱面齐全');
for (const block of songBlocks) {
  const name = block.match(/^'([^']+)'/)[1];
  const bpm = parseInt(block.match(/bpm: (\d+)/)[1], 10);
  const src = block.match(/src: '([^']+)'/)[1];
  const beats = [...block.matchAll(/\[([\d.]+),([01])\]/g)].map((m) => [parseFloat(m[1]), parseInt(m[2], 10)]);
  const times = beats.map((b) => b[0]);
  const lanes = new Set(beats.map((b) => b[1]));
  ok(beats.length > 50, `${name}: 音符数 ${beats.length} > 50`);
  ok(src.includes('/audio/dance/song') && src.endsWith('.mp3'), `${name}: 音频源指向本地 mp3`);
  ok(times.every((t) => t >= 0 && t <= 90) && bpm >= 80, `${name}: 时间/ BPM 合理`);
  ok(lanes.size === 2 && [...lanes].every((l) => l === 0 || l === 1), `${name}: 双轨 (0/1)`);
  ok(fs.existsSync(root + 'public' + src), `${name}: mp3 文件存在`);
}
// 2) 判定窗口 + 下落
ok(/HIT_PERFECT = 0\.09/.test(stage) && /HIT_GOOD = 0\.18/.test(stage), 'Perfect/Good 判定窗口');
ok(/FALL_SECONDS = 1\.8/.test(stage), '音符下落时长 1.8s');
ok(/best\.state = 'hit'/.test(stage) && /n\.state !== 'idle'/.test(stage), '命中后音符状态切换（防重复计分）');
ok(/remain < -HIT_GOOD[\s\S]{0,120}n\.state = 'miss'/.test(stage), '漏掉判 MISS 并断连击');
// 3) 程序化编舞
ok(/grabBones\(\)/.test(stage) && /skeleton\.bones/.test(stage), '运行时抓取玩家骨骼');
ok(/animateBones\(dt, now \/ spb\)/.test(stage), '编舞跟拍（bpm 相位）');
ok(/boneRest\[i\]\) b\.quaternion\.copy\(boneRest\[i\]\)/.test(stage), '退出还原骨骼初始姿态');
// 4) 相机 + UI + 触发
ok(/applyCamera\(cam, dt\)/.test(stage) && /Math\.sin\(angle\)/.test(stage), '绕舞台环绕运镜');
ok(/document\.body\.classList\.add\('dance-active'\)/.test(stage), '进入时加 dance-active（手机 UI 隐藏）');
// ⚠ 致命 bug 守卫：buildUI 里曾先写 ui.judgeLine=/ui.lanesEl=（ui 还 null）→ TypeError 崩在 start，
//   入口按钮点了没反应。要求 ui 一次性整体赋值，且 judgeLine/lanesEl 在对象字面量里。
{
  const bi = stage.indexOf('function buildUI()');
  const body = stage.slice(bi, stage.indexOf('\n  }', bi));
  const assignAt = body.indexOf('ui = {');
  const before = assignAt >= 0 ? body.slice(0, assignAt) : body;
  const realCode = before.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  ok(assignAt >= 0 && !/ui\.\w+\s*=/.test(realCode), 'buildUI 中 ui 整体赋值前无 ui.xxx=（防 null 崩溃）');
  ok(/ui = \{[\s\S]*?judgeLine:[\s\S]*?lanesEl:/.test(body), 'ui 对象字面量含 judgeLine/lanesEl');
}
ok(/isNear\(x, z\)/.test(stage) && /STAGE = \{ x: 88, z: -36/.test(stage), '靠近 zhuqitai (88,-36) 触发');
ok(/halfX: 6\.26 \+ 4, halfZ: 26\.16 \+ 4/.test(stage)
  && /Math\.abs\(x - STAGE\.x\) <= STAGE\.halfX && Math\.abs\(z - STAGE\.z\) <= STAGE\.halfZ/.test(stage),
  '触发范围覆盖整个 52m 舞台（矩形判定，非旧 9m 半径 → 站两端也能触发）');
ok(/z-index:12000;display:none;cursor:pointer/.test(game)
  && /bottom:calc\(env\(safe-area-inset-bottom, 0px\) \+ 31%\)/.test(game),
  '入口跳舞按钮 z-index 12000 不被 HUD 盖住');
ok(/ArrowLeft[\s\S]{0,80}press\(0\)/.test(stage) && /ArrowRight[\s\S]{0,80}press\(1\)/.test(stage), '电脑方向键判定');
ok(/dance-btn[\s\S]{0,400}pointerdown/.test(stage), '手机左右按钮 pointerdown 判定');
ok(/function press\(lane\)/.test(stage) && /flashLane\(lane, false\)/.test(stage) && /hit\(lane\)/.test(stage),
  '按下立即亮轨道+按钮（打不中也有反馈，不再像卡死）');
ok(/lane\.addEventListener\('pointerdown'/.test(stage) && /press\(parseInt\(lane\.dataset\.lane/.test(stage),
  '整条轨道可点判定（不只底部按钮）');
ok(/flashLane\(lane/.test(stage) && /flash-perfect|flash-good/.test(stage), '命中时对应轨道+按钮亮起（Perfect/Good 分色）');
ok(/notes = song\.beats\.map\(\(\[sec, lane\]\) => \(\{ t: sec/.test(stage),
  '谱面秒数直接用，不误乘 spb（判定线与音乐对齐）');
ok(/getBoundingClientRect\(\)/.test(stage) && /lr\.top \+ lr\.height \/ 2 - laneRect\.top - 9/.test(stage),
  '判定线位置从真实 DOM 量（手机地址栏/安全区不错位）');
ok(/animation:danceFlashP/.test(stage) && /@keyframes danceFlashP/.test(stage), '闪光用 CSS 动画（自动淡出不残留）');
const input = read('src/core/Input.js');
ok(/setGate\(fn\)/.test(input) && /this\._gate && this\._gate\(\)/.test(input), 'Input 输入闸门（音游中按左右不移动人物）');
ok(/input\.setGate/.test(game) && /_danceStage\.isPlaying\(\)/.test(game), 'Game 给 Input 装闸门');
ok(/跳舞 \(F\)/.test(game) && /_danceStage\.isNear[\s\S]{0,200}_danceStage\.start\(\)/.test(game), 'F 键靠近舞台直接开始跳舞');
ok(/el\.addEventListener\('click'[\s\S]{0,180}_danceStage\.start\(\)/.test(game), '入口按钮 pointerdown+click 双绑定（WebView 不派发 pointerdown 也能进）');
ok(/function start\(force\)/.test(stage) && /if \(playing && !force\) return;/.test(stage), 'start 幂等守卫（双触发不重置分数/不双份音乐）');
// 切歌：selectSong 用 force 绕过守卫，且不覆盖最初 prevThird（否则退出回不到原视角）
ok(/if \(playing\) start\(true\); \/\/ 切歌立即重开/.test(stage), '选曲调用 start(true) 切歌重开');
ok(/if \(!restarting\) prevThird = !!g\.thirdPerson/.test(stage), '切歌不覆盖最初 prevThird');
ok(/if \(restarting\) restoreBones\(\)/.test(stage), '切歌先还原骨骼再重抓（rest 正确）');
// 判定线光圈：命中时从白线扩散，Perfect 金/Good 蓝
ok(/class="dance-ring"/.test(stage) && /dance-ring.ring-perfect\{animation:danceRingP/.test(stage)
  && /@keyframes danceRingP/.test(stage), '判定线光圈元素 + 扩散动画');
ok(/ringCls = perfect \? 'ring-perfect' : 'ring-good'/.test(stage)
  && /\[ring, ringCls\]/.test(stage), 'flashLane 同时触发判定线光圈');
// 看不到自己：applyCamera 必须把本地模型摆到 localState 坐标（Game 跳过 _thirdPerson）
ok(/import \{ Config \} from '..\/config\.js'/.test(stage), 'DanceStage 引入 Config（模型对地高度）');
ok(/local\.model\.position\.set\(s\.x, s\.y - Config\.PLAYER_HEIGHT \* size, s\.z\)/.test(stage)
  && /local\.model\.visible = true/.test(stage), 'applyCamera 摆正本地模型位置并强制可见（看得到自己）');
ok(/animateBones\(dt, t \/ \(60 \/ song\.bpm\)\)/.test(stage), 'applyCamera 在 tickPlayerModels 之后重摆编舞（不被 Idle 覆盖）');
ok(/exitPointerLock\(\)/.test(game.slice(game.indexOf('_createDanceHint'), game.indexOf('_updateDanceHint'))), '入口点击兜底解锁指针（锁定态按钮收不到点击）');
// 5) Game 接入
ok(/createDanceStage\(this\)/.test(game) && /this\._danceStage\.start\(\)/.test(game), 'Game 创建舞台 + 按钮触发');
ok(/this\._danceStage\.isPlaying\(\)[\s\S]{0,80}onKey\(e\)/.test(game), '音游中键盘优先（吞掉走动）');
ok(/this\._danceStage\.applyCamera\(this\.camera, dt\)/.test(game), '相机 hook 优先于普通第三人称');
ok(/body\.dance-active \.std-hints/.test(game) && /body\.dance-active \.mc-joy/.test(game), '手机摇杆/按钮板隐藏');
// 退出链路：音游 UI 必须盖过所有顶部 HUD（对战≈9400/FPS 角标 11000），
// 且 dance-active 要隐藏 body 直属的其它 UI（顶部 HUD 没藏 → 盖住退出钮 → 退不出卡死）。
ok(/z-index:12000/.test(stage), '音游 UI z-index 12000 盖过顶部 HUD（退出按钮可点）');
ok(/pointer-events:auto;display:none/.test(stage), '音游层 pointer-events:auto 接管触点（防穿透到 canvas 触发指针锁定）');
ok(/exitPointerLock\(\)/.test(stage), '进入音游先解锁指针（否则鼠标点击全归 canvas，按钮点不动）');
ok(/body\.dance-active > \*:not\(#app\):not\(\.dance-ui\):not\(\.npc-toast\)/.test(game)
  && /visibility:hidden!important;pointer-events:none!important/.test(game),
  'dance-active 隐藏 body 直属其它 UI（顶部 HUD 全藏，退出不再被盖）');
ok(/classList\.remove\('dance-active'\)/.test(stage), '退出/结束时移除 dance-active 还原 UI');
// 6) F 键上车 bug 修复
ok(/if \(!acts\.length\) \{ box\.style\.display = 'none'; this\._stdActsKey = ''; this\._stdActs = \[\]; return; \}/.test(game),
  'vehVisible 空列表时清空 _stdActs（F 键上车不被旧候选拦截）');

if (fail) { console.error('\n探针失败 ' + fail + ' 项'); process.exit(1); }
console.log('\n全部通过');
