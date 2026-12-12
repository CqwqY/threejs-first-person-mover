// CCTV 大屏摆件守卫：builtin 注册 + 服务端代理 + hls 按需加载 + VideoTexture 贴屏 + 泄漏清理
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => fs.readFileSync(root + p, 'utf8').replace(/\r\n/g, '\n');
const builtins = read('src/world/builtins.js');
const cctv = read('src/world/CctvScreen.js');
const game = read('src/core/Game.js');
const editor = read('src/editor/EditorApp.js');
const eb = read('src/world/EditorBuildings.js');
const relay = fs.readFileSync(fileURLToPath(new URL('../../fp-relay/index.js', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
let fail = 0;
const ok = (c, m) => { if (c) console.log('  OK  ' + m); else { console.error('  FAIL ' + m); fail++; } };

console.log('== CCTV 大屏摆件 ==');
// 1) builtin 注册全链路
ok(/export const CCTV_URL = 'builtin:cctvscreen'/.test(builtins), 'builtin URL 常量');
ok(/if \(kind === 'cctvscreen'\) return buildCctvScreen\(\)/.test(builtins), '工厂分支');
ok(/function buildCctvScreen\(\)/.test(builtins) && /g\.userData\.__cctv = \{ screen \}/.test(builtins), '大屏几何 + screen 引用');
ok(/_cctvs\.push\(g\)/.test(builtins) && /export function getCctvScreens\(\)/.test(builtins), '实例表 + getter');
// 单平面：无底座/实心框（旧版屏幕被框挡住/共面 z-fighting 导致全黑），DoubleSide 两面可见
ok(/function buildCctvScreen\(\)[\s\S]{0,700}PlaneGeometry\(3\.2, 1\.8\)/.test(builtins), '大屏是单平面 3.2x1.8（16:9）');
ok(/side: THREE\.DoubleSide/.test(builtins), '平面双面可见（任意朝向都能看到画面）');
ok(!/BoxGeometry\(3\.4|CylinderGeometry\(0\.9/.test(builtins.split('function buildCctvScreen')[1]||''), '无实心框/底座遮挡屏幕');
ok(/CCTV 大屏/.test(editor) && /builtin:cctvscreen/.test(editor), '编辑器素材库可放置');
ok(/isInteractiveBuiltin = /.test(eb) && /cctvscreen\)\$\/\.test\(it\.url/.test(eb),
  'cctvscreen 在 isInteractiveBuiltin 白名单（防合并搬走 screen 变游离节点）');

// 2) hls 按需加载（不进主 bundle 首屏）
ok(/await import\('\.\.\/vendor\/hls\.mjs'\)/.test(cctv), 'hls.js 动态 import（无摆件零下载）');
ok(fs.existsSync(root + 'src/vendor/hls.mjs'), 'vendor/hls.mjs 本地文件存在');
ok(/Hls\.isSupported\(\)/.test(cctv) && /video\.src = url/.test(cctv), '原生 HLS 兜底（Safari）');

// 3) 视频纹理贴屏 + 自动播放政策
ok(/new THREE\.VideoTexture\(video\)/.test(cctv) && /mesh\.material\.map = texture/.test(cctv), 'VideoTexture 贴到屏幕材质');
ok(/mesh\.material\.color\.setHex\(0x8b1a1a\)/.test(cctv) && /FRAG_LOADED/.test(cctv), '断流染红屏 + 收到分片恢复（区分黑屏/流故障）');
ok(/v\.muted = mutedWanted/.test(cctv) && /mutedWanted = true/.test(cctv) && /v\.playsInline = true/.test(cctv), '初始静音 + playsInline（浏览器 autoplay 政策）');
ok(!/v\.style\.display\s*=/.test(cctv), 'video 不用 display:none（Chrome 会暂停解码，只剩第一帧）');
ok(/left:-9999px/.test(cctv) && /opacity:0/.test(cctv), 'video 移出视口但保持渲染');
ok(!/v\.style\.display\s*=/.test(cctv), 'video 不用 display:none（Chrome 会暂停解码，只剩第一帧）');
ok(/left:-9999px/.test(cctv) && /opacity:0/.test(cctv), 'video 移出视口但保持渲染');
ok(/texture\.colorSpace = THREE\.SRGBColorSpace/.test(cctv), '视频纹理 sRGB 色彩空间');
// 抗卡顿 + 声音
ok(/lowLatencyMode: false/.test(cctv) && /maxBufferLength: 20/.test(cctv), '关低延迟+稳健缓冲（6MB分片不反复卡）');
ok(/'waiting', 'stalled', 'error'/.test(cctv), 'video 卡顿事件恢复播放');
ok(/function setMuted\(muted\)/.test(cctv) && /v\.muted = mutedWanted/.test(cctv), '声音开关（继承状态）');
ok(/isNear\(x, z, maxDist = 20\)/.test(cctv), '靠近判定放宽到 20m（大屏很远也能开声）');
ok(/if \(!g\.userData \|\| !g\.userData\.__cctv\) continue/.test(cctv) && !/if \(!g\.parent\) continue/.test(cctv),
  'isNear 不再依赖 g.parent（摆件重建瞬间 parent 为空也生效）');
ok(/v\.muted = mutedWanted/.test(cctv) && /v\.play\(\)\.catch/.test(cctv),
  '取消静音后在用户手势内重新 play()（修复「开了没声音」）');
ok(/getWorldPosition\(wp\)/.test(cctv) && /Math\.hypot\(wp\.x - x, wp\.z - z\)/.test(cctv),
  '靠近判定用世界坐标（cctv 是 holder 子节点，局部坐标=0,0,0 会永远判不靠近）');
ok(!/const p = g\.position;/.test(cctv), '不再用 g.position 局部坐标判定');
ok(/KeyV/.test(game) && /cctvScreens\.setMuted/.test(game), 'V 键切换 CCTV 声音');
ok(/CCTV 开声音/.test(game) && /CCTV 静音/.test(game), '靠近大屏显示声音按钮');
ok(/this\._cctvHint = this\._createCctvHint\(\)/.test(game) && /_updateCctvHint\(\)/.test(game),
  'CCTV 按钮是独立固定按钮（不进 stdActions，避免被 vehVisible 抢占隐藏）');
ok(/el\.addEventListener\('pointerdown'/.test(game) && /this\.cctvScreens\.setMuted\(next\)/.test(game),
  '按钮用 pointerdown 用户手势切静音（浏览器解锁音频必需）');
ok(!/CCTV 开声音 \(V\)'[\s\S]{0,200}out\.push/.test(game), 'stdActions 不再塞 CCTV 按钮');

// 4) 服务端代理：CORS 绕过 + 白名单 + 缓存
ok(/url\.pathname === '\/live\/cctv1\.m3u8'/.test(relay), '服务端 m3u8 代理端点');
ok(/url\.pathname\.startsWith\('\/live\/ts\/'\)/.test(relay), '服务端 ts 分片代理端点');
ok(/\/\^live_1000_1_\\d\+\\\.ts\$\/\.test\(file\)/.test(relay), 'ts 文件名白名单（防开放代理）');
ok(/LIVE_TS_CACHE/.test(relay) && /LIVE_TS_CACHE_MAX/.test(relay), '分片 LRU 缓存（防重复拉爆带宽）');
ok(/\/live\/ts\/' \+ encodeURIComponent\(file\)/.test(relay), 'm3u8 中 ts 路径改写为同源代理');

// 5) Game 接入 + relay 地址转换
ok(/import \{ createCctvScreens \}/.test(game), 'Game 导入 CctvScreen');
ok(/this\.cctvScreens = createCctvScreens\(\)/.test(game), 'Game 创建屏幕管理器');
ok(/this\.cctvScreens\.setRelayBase\(Config\.RELAY_HTTP\)/.test(game), '用 Config.RELAY_HTTP（同源 https，避免混合内容）');
ok(/this\.cctvScreens\.update\(dt\)/.test(game), '每帧驱动屏幕');

// 6) 泄漏清理
ok(/function release\(entry\)/.test(cctv) && /entry\.hls\.destroy\(\)/.test(cctv) && /entry\.texture\.dispose\(\)/.test(cctv), '场景重建释放 hls/视频/纹理');
ok(/!g\.parent && attached\.has/.test(cctv), '检测摆件被摘除自动释放');

if (fail) { console.error('\n探针失败 ' + fail + ' 项'); process.exit(1); }
console.log('\n全部通过');
