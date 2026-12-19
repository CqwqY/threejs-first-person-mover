// 多地图（编辑器侧）守卫探针：纯静态断言，不依赖浏览器。
// 守三件事：
//  ① 编辑器读写都带 ?id=（否则「教室」存进了主地图 = 静默覆盖用户的主图，最严重）
//  ② 地图 id 在前端也按服务端规则校验（小写字母数字/下划线/连字符，≤32）
//  ③ 切换地图有未保存确认；当前地图不在列表时补「（未保存）」项（否则下拉静默跳回第一项）
// 用法：node tools/probe-maps.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const app = read('src/editor/EditorApp.js');
const html = read('editor.html');

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) fails++; };

console.log('[1] 编辑器读写按地图 id 分流');
ok(/const MAP_QUERY = MAP_ID \? '\?id=' \+ encodeURIComponent\(MAP_ID\) : '';/.test(app), 'MAP_QUERY 由 MAP_ID 拼出（encodeURIComponent）');
ok(/const MAP_URL = API_ROOT \+ '\/api\/scene' \+ MAP_QUERY;/.test(app), '读场景 URL 带 id');
ok(/const SAVE_URL = API_ROOT \+ '\/api\/scene' \+ MAP_QUERY;/.test(app), '保存场景 URL 带 id（不带就会写进主地图）');
ok(/const SCENES_URL = API_ROOT \+ '\/api\/scenes';/.test(app), '地图列表 URL');
ok(/fetch\(MAP_URL\)/.test(app), 'restore() 用 MAP_URL 拉当前地图');
ok(/fetch\(SAVE_URL, \{/.test(app), 'saveToFile() 用 SAVE_URL 存当前地图');

console.log('[2] id 校验与服务端一致');
ok(/const id = String\(new URLSearchParams\(location\.search\)\.get\('id'\) \|\| ''\)\.trim\(\)\.toLowerCase\(\);/.test(app), '从 ?id= 读并小写归一');
ok(/return \/\^\[a-z0-9_-\]\{1,32\}\$\/\.test\(id\) \? id : '';/.test(app), '非法 id 回落主地图（规则同服务端 sceneIdParam）');

console.log('[3] 切换交互');
ok(/<select id="mapSel"/.test(html), '顶栏有地图下拉 #mapSel');
ok(/if \(dirty && !window\.confirm\(/.test(app), '有未保存改动时切换前确认');
ok(/sel\.value = MAP_ID; \/\/ 撤销选择/.test(app), '取消切换时下拉回滚');
ok(/if \(!ids\.has\(MAP_ID\)\) sel\.appendChild\(option\(MAP_ID, nameOf\(MAP_ID\) \+ '（未保存）'\)\);/.test(app), '当前地图不在列表时补「未保存」项');
ok(/if \(next\) u\.searchParams\.set\('id', next\); else u\.searchParams\.delete\('id'\);/.test(app), '切回主地图时删掉 ?id=（不留空参数）');
ok(/'已保存' \+ \(MAP_ID \? '地图「' \+ MAP_ID \+ '」' : '编辑器场景'\)/.test(app), '保存提示里带地图名（知道存到哪张图）');

console.log('[4] 试玩直达当前地图');
ok(/pu\.searchParams\.set\('map', MAP_ID\);/.test(app), '「试玩」链接带 ?map=<当前地图>');
ok(/const pu = new URL\(play\.getAttribute\('href'\) \|\| '\/', location\.href\);/.test(app), '试玩链接基于原 href 改，不写死路径');

console.log(fails ? '\n' + fails + ' 条失败' : '\n全部通过');
process.exit(fails ? 1 : 0);
