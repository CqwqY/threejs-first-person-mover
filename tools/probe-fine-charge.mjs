// F/G 长按扣分蓄力状态机探针：直接用 Game.prototype 真方法，跳过 WebGL 构造。
import { Game } from '../src/core/Game.js';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('OK  ' + m); } else { fail++; console.log('FAIL ' + m); } };

const g = Object.create(Game.prototype);
const fines = [], toasts = [];
const paints = [];
g._fakeList = [{ id: 's1', viol: 1, missing: ['没红领巾'], dist: 2 }, { id: 's2', viol: 0, missing: [], dist: 3 }];
g.schoolNpc = {
  candidates: () => (g._fakeAim ? g._fakeList : []),
  tryFine: (id) => { fines.push(id); return { id }; },
};
g._fineCharge = 0; g._fineCharging = false; g._fineTarget = null; g._fineChargeMs = 900; g._fineCands = []; g._fineSel = 0; g._fineCandKey = '';
g._attackCoarse = false; g._soul = false; g._dead = false; g._combat = false;
g._isBuildActive = () => false;
g.localState = { yaw: 0 };
g._fakeAim = true;
g._fineHint = { style: {}, textContent: '', children: [{ style: {}, textContent: '' }, { style: {}, textContent: '' }] };
g._aimNpcHint = { style: { display: 'block' }, textContent: '' };
g._stdHintBox = { children: [{ style: {}, textContent: '' }, { style: {}, textContent: '' }] };
g._stdActs = [{ text: '扣分·学生1', fine: true, fn: () => g._beginFineCharge() },
             { text: '拉水管', fn: () => { toasts.push('玩具执行'); } }];
g._stdSel = 0;
g._renderFineButtons = () => {}; // DOM 构建交给浏览器，探针只测状态机
g._toast = (m) => toasts.push(m);
// 捕获底色写入
const origPaint = Game.prototype._paintFineCharge;

// 无目标：不开始蓄力
g._fakeAim = false;
ok(g._beginFineCharge() === false, '无目标不进入蓄力');
ok(!g._fineCharging, '无目标状态未污染');

// 有目标：开始，推进未满不扣分
g._fakeAim = true;
ok(g._beginFineCharge() === true, '有目标开始蓄力');
ok(g._fineCharging && g._fineTarget === 's1', '目标 id 记录');
g._updateFineCharge(0.2); // 200ms
ok(fines.length === 0 && g._fineCharge > 0.2 && g._fineCharge < 0.25, '未满不扣分，进度正确');
ok(/扣分/.test(g._stdHintBox.children[0].textContent), '选中按钮显示进度文字');

// 中途松开 → 取消，不扣分
g._cancelFineCharge();
ok(!g._fineCharging && g._fineCharge === 0 && fines.length === 0, '松开取消且不扣分');

// 目标变化 → 自动取消
g._beginFineCharge();
g._fakeAim = false;
g._updateFineCharge(0.1);
ok(!g._fineCharging && fines.length === 0, '目标丢失自动取消');

// 满蓄力 → 自动扣分一次
g._fakeAim = true;
g._beginFineCharge();
for (let i = 0; i < 6; i++) g._updateFineCharge(0.2); // 1.2s
ok(fines.length === 1 && fines[0] === 's1', '满蓄力自动扣分一次');
ok(!g._fineCharging && g._fineCharge === 0, '扣分后状态清零');
for (let i = 0; i < 5; i++) g._updateFineCharge(0.2);
ok(fines.length === 1, '清零后不再重复扣分');

// 多目标：滚轮切换选中项，蓄力打中的是选中学生
g._fakeAim = true;
g._fineCands = g._fakeList; g._fineSel = 0;
ok(g._fineCandidate().id === 's1', '选中项默认为第 1 个学生');
g._cycleFineSel(1);
ok(g._fineSel === 1, '滚轮向下切到第 2 个学生');
ok(g._fineCandidate().id === 's2', '蓄力目标跟随选中项');
g._cycleFineSel(1);
ok(g._fineSel === 0, '滚轮循环回第 1 个');

// 多交互物统一候选：滚轮切换 _stdActs，F 作用于选中项
g._stdSel = 0; g._cycleStdSel(1);
ok(g._stdSel === 1, '滚轮在 F 交互候选间切换');
g._stdActs[g._stdSel].fn();
ok(toasts.includes('玩具执行'), 'F 执行选中的非扣分类候选');
g._cycleStdSel(1);
ok(g._stdSel === 0, '候选循环回扣分');

// 源码断言：左键扣分已移除、F/G 走蓄力、按钮底色随进度
const gs = readFileSync(new URL('../src/core/Game.js', import.meta.url), 'utf8');
ok(!/schoolNpc\.tryFine\(\);\s*return;\s*\}/.test(gs.slice(gs.indexOf("addEventListener('mousedown'"), gs.indexOf("addEventListener('mouseup'"))), '左键不再直接扣分');
ok(/_beginFineCharge\(\)/.test(gs) && /_updateFineCharge\(dt\)/.test(gs), 'F 与手机按钮都走蓄力');
ok(!/FINE_KEY/.test(gs), 'G 键扣分监听已移除');
ok(/_cycleStdSel/.test(gs) && /_stdActs/.test(gs) && /candidates\(/.test(gs), '滚轮切换统一 F 候选 + 多候选');
ok(/box\.style\.display = 'flex'/.test(gs) && /outline:2px solid #8fd8ff/.test(gs), '交互物按钮横向排列 + 选中高亮');
ok(/linear-gradient\(90deg/.test(gs) && /hsl\(' \+ hue/.test(gs), '按钮底色随进度变化');
ok(/_fineCharge = 0;\s*\n\s*this\._fineCharging = false;\s*\n\s*this\._fineTarget = null;/.test(gs), '蓄力字段构造期初始化（静默失效 #2）');
ok(/this\._fineCharge = Math\.min\(1, this\._fineCharge \+ \(dt \* 1000\) \/ this\._fineChargeMs\)/.test(gs), '进度按毫秒计时，与帧率无关');

console.log('结果: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
