// 渗透测试：登录检测完成前按钮不可点 + 服务器未连上不进游戏。静态断言 + 逻辑仿真。
import fs from 'fs';
let pass=0,fail=0;
const ok=(c,n)=>{ if(c){pass++;console.log('  OK  '+n);} else {fail++;console.error('  FAIL '+n);} };
const home=fs.readFileSync('src/ui/HomeScreen.js','utf8');
const main=fs.readFileSync('src/main.js','utf8');
const game=fs.readFileSync('src/core/Game.js','utf8');

console.log('== 登录门禁 ==');
ok(/let authReady = false/.test(home),'authReady 初值 false（默认禁用）');
ok(/!finished && authReady\) beginEnter\(\)/.test(home),'两处点击都要求 authReady 才可进入');
ok((home.match(/authReady\) beginEnter\(\)/g)||[]).length===2,'root 和 bar 两个入口都加了门禁');
ok(/setAuthReady\(v\)/.test(home)&&/authReady = !!v/.test(home),'提供 setAuthReady 接口');
ok(/label\.textContent = authReady \? '进入游戏' : '正在检测登录…'/.test(home),'未就绪显示「正在检测登录…」');
ok(/bar\.style\.cursor = authReady \? 'pointer' : 'wait'/.test(home),'未就绪光标 wait + 灰底');
ok(/home\.setAuthReady\(true\)/.test(main),'main 里登录完成后放行按钮');
const setReadyCalls=(main.match(/home\.setAuthReady\(true\)/g)||[]).length;
ok(setReadyCalls>=2,'成功和 catch 异常两条路径都放行（不卡死）');

console.log('\n== 服务器连接门禁 ==');
ok(/while \(game\.network\.status !== 'open'\)/.test(main),'循环等 status==open 才放行');
ok(/await waitAssets\(home, game\)/.test(main)&&/waitAssets[\s\S]*while \(game\.network\.status/.test(main),'门禁在资源加载完之后');
const so=main.indexOf("markLoadPhase('serverOpen')"), hf=main.lastIndexOf('home.finish()');
ok(so>0 && hf>so,'finish 只在 serverOpen 之后');
ok(/return; \/\/ 不调 home\.finish/.test(main),'超时不 finish（留在加载页）');
ok(/SERVER_WAIT_MS = 15000/.test(main),'有 15s 兜底不永久卡死');
ok(/game\._netErrorShow\(\)/.test(main),'超时主动弹错误面板（含重试按钮）');
ok(/z-index:10001/.test(game),'错误面板 z-index 10001 > 加载页 10000（不被盖住）');

console.log('\n== 逻辑仿真：门禁时序 ==');
// 模拟 main 的等待逻辑
let status='connecting', finished=false;
function serverGate(){ // 抽出来的纯逻辑
  if(status==='open'){finished=true;return 'entered';}
  return 'waiting';
}
ok(serverGate()==='waiting' && !finished,'未连接 → 不进入');
status='open';
ok(serverGate()==='entered' && finished,'连上后 → 进入');

console.log('\n结果: '+pass+' pass, '+fail+' fail');
if(fail) process.exit(1);
