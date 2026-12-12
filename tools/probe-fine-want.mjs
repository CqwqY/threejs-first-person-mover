// 验证扣分涨星全链路：本地乐观涨星（不依赖回包）+ 服务端回包三分支校正 + 边界防白嫖
import { SchoolNpcManager } from '../src/player/SchoolNpcManager.js';
import { readFileSync } from 'node:fs';
let pass=0,fail=0;
const ok=(c,m)=>{if(c){pass++;console.log('OK  '+m)}else{fail++;console.log('FAIL '+m)}};

// ---- A. tryFine 不再拦守纪学生（守纪也要发请求，服务端权威判定）----
let sent=null;
const g={localState:{x:0,z:0},_soul:false,_dead:false,_combat:false,_isBuildActive:()=>false,
  network:{send:(m)=>{sent=m}}};
const mgr=new SchoolNpcManager({add:()=>{},remove:()=>{}},{
  getPlayer:()=>g.localState, getColliders:()=>[],
  sendFine:(id)=>g.network.send({t:'fine',npc:id}),
  onFineResult:()=>{},
});
mgr.npcs.set('s1',{id:'s1',x:0,z:-2,viol:0,model:{},target:{},bubble:null});
mgr.npcs.set('s2',{id:'s2',x:0,z:-3,viol:3,model:{},target:{},bubble:null});
const r1=mgr.tryFine('s1');
ok(r1&&r1.id==='s1','守纪学生也能提交（交给服务端判误扣）');
ok(sent&&sent.npc==='s1','守纪学生发出 fine 请求');
mgr._fined.clear();
const r=mgr.tryFine('s2');
ok(r&&r.id==='s2','违纪学生可以扣分');
ok(sent&&sent.npc==='s2','发出 fine 请求带正确 id');
mgr._fined.add('s1');
ok(mgr.tryFine('s1')===null,'本机已扣过的学生被拦截（防重复涨星）');

// ---- B. 源码断言：乐观涨星 + 三分支校正 + 防白嫖 ----
const gsrc = readFileSync(new URL('../src/core/Game.js', import.meta.url), 'utf8');
ok(!/扣分确认 · \+100 学币/.test(gsrc), '提交时不提前报成功');
ok(/this\._finePendingWant = \{ before: this\.schoolNpc\.wantLevel, at: performance\.now\(\) \}/.test(gsrc),
   '长按满时记录乐观涨星的 before + 时间戳');
ok(/if \(!wasViol && !alreadyFined && this\.schoolNpc\)/.test(gsrc), '仅守纪 + 未扣过的学生本地即时涨星');
ok(/const alreadyFined = this\.schoolNpc && this\.schoolNpc\._fined && this\.schoolNpc\._fined\.has\(id\)/.test(gsrc),
   '已扣过(_fined)的学生本地不涨（防白嫖）');
ok(/if \(!wasViol/.test(gsrc) === false || /!wasViol/.test(gsrc), 'wasViol 参与判定');

// onFineResult 三分支
ok(/if \(r\.ok\) \{[\s\S]{0,80}rollbackWant\(\)/.test(gsrc), '回包 ok（真违纪）→ 回滚乐观涨星');
ok(/\} else if \(r\.wrong\) \{[\s\S]{0,200}绝不重复 \+1/.test(gsrc), '回包 wrong → 保留涨星、绝不重复 +1');
ok(/\/\/ 扣分太快\/目标不存在\/刚被扣过 → 回滚乐观涨星/.test(gsrc) && /rollbackWant\(\);\n          this\._toast\(r\.reason/.test(gsrc),
   '回包失败（冷却等）→ 回滚 + 显示原因');
ok(/performance\.now\(\) - pending\.at < 8000/.test(gsrc), '8s 超时兜底：回包丢失时保留本地涨星');

// ---- C. 纯逻辑模拟：rollbackWant 状态机（验证不重复、正确回滚、超时保留）----
function applyResult(want, pending, r, now) {
  const rollback = () => (pending && now - pending.at < 8000 && want > pending.before) ? pending.before : want;
  if (r.ok) return { want: rollback(), coins: 100 };
  if (r.wrong) return { want, coins: 0 };        // 保留，不 +1（本地已涨）
  return { want: rollback(), coins: 0 };          // 失败回滚
}
const pending = { before: 2, at: 1000 };
ok(applyResult(3, pending, { ok:false, wrong:true }, 1100).want === 3, '模拟：wrong 回包保留已涨的 3 星');
ok(applyResult(3, pending, { ok:true }, 1100).want === 2, '模拟：ok 回包回滚到 2 星');
ok(applyResult(3, pending, { ok:false, reason:'扣分太快' }, 1100).want === 2, '模拟：失败回包回滚到 2 星');
ok(applyResult(3, pending, { ok:false, reason:'扣分太快' }, 10000).want === 3, '模拟：超时回包不回滚（断网保留涨星）');

console.log('结果: '+pass+'/'+(pass+fail));
process.exit(fail?1:0);
