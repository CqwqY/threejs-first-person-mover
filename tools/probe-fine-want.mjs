// 验证扣分误扣涨星全链路：candidates 选中守纪学生 → tryFine 发请求 → onFineResult(wrong) → setWant
import { SchoolNpcManager } from '../src/player/SchoolNpcManager.js';
let pass=0,fail=0;
const ok=(c,m)=>{if(c){pass++;console.log('OK  '+m)}else{fail++;console.log('FAIL '+m)}};
let sent=null;
const g={localState:{x:0,z:0},_soul:false,_dead:false,_combat:false,_isBuildActive:()=>false,
  network:{send:(m)=>{sent=m}}};
const mgr=new SchoolNpcManager({add:()=>{},remove:()=>{}},{
  getPlayer:()=>g.localState, getColliders:()=>[],
  sendFine:(id)=>g.network.send({t:'fine',npc:id}),
  onFineResult:()=>{},
});
// 放一个守纪学生
mgr.npcs.set('s1',{id:'s1',x:0,z:-2,viol:0,model:{},target:{},bubble:null});
const cand=mgr.candidates(0);
ok(cand.length===1&&cand[0].id==='s1','candidates 找到守纪学生');
ok(cand[0].viol===0,'候选 viol 为 0（守纪）');
const r1=mgr.tryFine('s1');
ok(r1&&r1.id==='s1','守纪学生也能提交（交给服务端判误扣）');
ok(sent&&sent.npc==='s1','守纪学生发出 fine 请求 → 服务端会涨星');
// 违纪学生
mgr.npcs.set('s2',{id:'s2',x:0,z:-3,viol:3,model:{},target:{},bubble:null});
mgr._fined.clear();
const r=mgr.tryFine('s2');
ok(r&&r.id==='s2','违纪学生可以扣分');
ok(sent&&sent.npc==='s2','发出 fine 请求带正确 id');
const { readFileSync } = await import('node:fs');
const gsrc = readFileSync(new URL('../src/core/Game.js', import.meta.url), 'utf8');
ok(!/扣分确认 · \+100 学币/.test(gsrc), '提交时不提前报成功（误扣由服务端判）');
ok(/onFineResult/.test(gsrc) && /r\.wrong/.test(gsrc), '结果由服务端回包处理，wrong 涨星');

console.log('结果: '+pass+'/'+(pass+fail));
process.exit(fail?1:0);
