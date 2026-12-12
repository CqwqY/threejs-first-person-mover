// 守卫：消火栓水流联机同步 —— 本机持续发方向，远端增量更新而非重建
import fs from 'node:fs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('OK  ' + m); } else { fail++; console.log('FAIL ' + m); } };
const src = fs.readFileSync(new URL('../src/world/Toys.js', import.meta.url), 'utf8');

ok(/let spraySyncAt = 0/.test(src), '方向同步节流时间戳已初始化');
ok(/now - spraySyncAt >= 90/.test(src), '本机握管每 90ms 同步一次方向');
ok(/sendToy\('hydrant', sprayInfo\(activeHydrant\.group, origin, dir\)\)/.test(src), '同步带上当前 origin/dir');
ok(/startSprayWith\(group, origin, dir, remote, outlet\)/.test(src) && /if \(!remote\) sendToy\('hydrant', sprayInfo/.test(src), '开阀瞬间也发一次');

// 远端增量更新分支
ok(/if \(msg\.owner && selfOwner\(\) === msg\.owner\) return/.test(src), '忽略自己回包（防旧方向回写抖动）');
ok(/if \(activeHydrant && activeHydrant\.group === group\) \{/.test(src), '远端已有同物件水柱时走增量分支');
ok(/activeHydrant\.mesh\.origin\.copy\(origin\)/.test(src) && /activeHydrant\.mesh\.dir\.copy\(dir\)/.test(src), '增量更新 origin/dir');
ok(/cyl\.quaternion\.setFromUnitVectors/.test(src), '增量更新圆柱姿态');
const remoteBranch = src.slice(src.indexOf("if (msg.ev === 'hydrant')"), src.indexOf("} else if (msg.ev === 'bin')"));
ok(!/startSprayWith\(group, origin, dir, true\)[\s\S]*startSprayWith/.test(remoteBranch), '增量分支不重复重建水柱');

// 服务端转发 hyd 带方向字段
const srv = fs.readFileSync('E:/玩法/fp-relay/index.js', 'utf8');
ok(/dx: n\(msg\.dx/.test(srv) && /dz: n\(msg\.dz/.test(srv), '服务端转发 dx/dy/dz');
ok(/roomBroadcast\(ws\.__room, out, null\)/.test(srv), '服务端广播含发送者（状态一致）');

console.log('结果: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
