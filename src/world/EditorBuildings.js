// 职责：把编辑器（editor.html「保存场景」）写入 src/world/editorMapData.js 的地图数据
// 直接 import 并应用到游戏场景。保存即改动源码模块，游戏刷新即生效。
// 数据格式：{ scenery:[{key,x,y,z,rotY,scale:{x,y,z}}...], placed:[{name,url,x,y,z,rotY,scale:{x,y,z},collider:{...}}...] }
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { instantiate } from './AssetLoader.js';
import { courtFromPoints } from './builtins.js';
import { editorMapData } from './editorMapData.js';
import { API_BASE } from '../config.js';
import { bakeTriMeshAsync } from './collision/trimesh.js';
import { track } from './loadTracker.js';
import {
  registerPointLight, unregisterPointLight, enableAreaShadow, releaseAreaShadow, clearShadowBudgets,
  AREA_LIGHT_DEFAULTS, LIGHT_SCALE, enableDynamicLighting, bakeFeatureEnabled,
} from './Lights.js';
import {
  markBakedLayers, collectBakeableMeshes, applyBakedLightmapsToMeshes,
} from './LightBaker.js';
import { registerLodTarget, clearLodTargets } from './Lod.js';
import { applyBackfaceCulling } from './BackfaceCull.js';
import { clearBuiltinInstances } from './builtins.js';
import { registerSceneMover, clearSceneMovers, syncMoverColliders } from './sceneMovers.js';
import { clearSceneEvents } from './sceneEvents.js';
import {
  createWindowMesh, setWindowEnv, WINDOW_DEFAULTS, applyWindowHoles,
  holeAabbOf, objectTouchesAnyHole,
} from './FakeWindow.js';

// 记录上一次已挂进场景的 holder（防止重复调用时旧建筑残留），再次构建前先清空
let _addedHolders = [];
// 本次构建创建的全部障眼法窗户网格。环境贴图（scene.environment）在场景构建时可能还没就绪
// （天空贴图是异步加载的），所以这里登记下来，由 syncFakeWindowEnvs() 在环境就绪/换时段时补挂。
let windowMeshes = [];
// 本次构建里「标记了挖洞」的窗户记录（角度为**弧度**），供 applyEditorHoles() 写进共享 uniform。
let _holeWins = [];
// 挖洞厚度（米）：洞盒在墙面法线方向的厚度，必须大于最厚的墙。
const HOLE_DEPTH = 1.2;
// 本次构建的「模型加载」Promise 列表（不含 trimesh 烘焙）——
// optimizeEditorScene 要等它们全都 settle 才能做跨物件合并。
let _pendingLoads = [];
// 本次构建的 trimesh 烘焙 Promise 列表：加载屏**不等**它（分片烘焙、进游戏后烘完即可），
// 但 optimizeEditorScene 登记 LOD 前要等它 —— 决定 complex 楼能否被远处隐藏（__bakeDone）。
let _pendingBakes = [];
// 构建代数：异步 trimesh 烘焙是「先返回、后回调」的，
// 回调里必须校验代数，避免上一份场景的烘焙结果被 push 进重建后的碰撞体数组。
let _buildGen = 0;
function clearHolders(scene) {
  for (const h of _addedHolders) scene.remove(h);
  _addedHolders = [];
  windowMeshes = [];
  _holeWins = [];
  // 内置摆件（滑索/三维区域）也随之失效：清掉登记，避免旧引用一直堆着
  clearBuiltinInstances();
  // 上一份场景的运动器全部注销（事件订阅 + 运动状态），否则旧运动器还挂着已删除的模型
  clearSceneMovers();
  // 事件总线一并清空：运动器的订阅随 clearSceneMovers 退订，这里兜底防其它模块漏退
  clearSceneEvents();
}

// 把当前 scene.environment 同步到所有障眼法窗户上。
// 调用时机：①场景构建完 ②天空/环境贴图就绪或被替换时（SkyBox 换时段的路径里）。
// ⚠ 不要每帧调用 —— 每帧写 uniform 只会白白增加开销，而环境贴图只在时段切换时变。
// 传入 scene 是为了拿最新引用；不传则只清空引用（防持有已 dispose 的贴图）。
export function syncFakeWindowEnvs(scene) {
  const env = (scene && scene.environment) || null;
  for (const mesh of windowMeshes) {
    if (!mesh || !mesh.material) continue;
    setWindowEnv(mesh.material, env);
  }
}

// 把「标记了挖洞的窗户」应用成墙上的真洞（fragment discard，零额外开销）。
//
// ⚠ 调用时机很关键：**必须等建筑模型加载完**（材质此刻才存在，也才打得上补丁）。
//   所以本函数只在 whenEditorLoadsSettled() 之后有意义，由 optimizeEditorScene() 调用；
//   另外窗户数据本身是同步就好 的，洞的**位置**在场景重建后立刻可用。
//
// ⚠⚠ 收集范围**必须做空间筛选**（2026-10-06 手机端"卡成啥了"的真凶）：
//   片元里只要有 `discard`，GPU 就得放弃 early-Z / 隐藏面消除（HSR）。手机 GPU 全是 TBDR，
//   HSR 失效 = 整屏 overdraw 翻数倍，帧率断崖（桌面独显带宽大，所以当时没发现）。
//   而最初的实现是"把**所有**摆放物件的材质都打上补丁"，理由是"uHoleCount=0 时几乎免费"——
//   那个判断只看到了 CPU 侧的一次 uniform 比较，忽略了**着色器里存在 discard 这件事本身**
//   就会让整个材质丢掉 early-Z。于是 1 个洞污染了全场景的材质。
//   现在改为：只给**包围盒真的碰到洞盒**的物件打补丁，其余一律保持原生材质。
export function applyEditorHoles(scene) {
  if (!scene) return { count: 0, patched: 0, shadow: 0 };
  // ① 洞数据：把窗户记录里的角度（已存为弧度）喂给共享 uniform
  const wins = _holeWins;
  // ② 目标材质：只取「可能被挖到」的物件的材质。窗户自己的 ShaderMaterial 由
  //    patchBuildingMaterial 显式排除（它继承 Material 的 onBeforeCompile 空函数，
  //    旧版没拦住，手写 vertex 被注入 transformed 后整个材质编译失败）。
  const aabbs = wins.map((w) => holeAabbOf(w, HOLE_DEPTH));
  const mats = [];
  const seen = new Set();
  const collect = (h) => {
    h.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const list = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of list) {
        if (!m || seen.has(m)) continue;
        seen.add(m);
        mats.push(m);
      }
    });
  };
  for (const h of _addedHolders) {
    if (!h || !h.parent) continue;
    if (objectTouchesAnyHole(h, aabbs, 0.5)) collect(h);
  }
  // ⚠ 兜底：一个都没筛到（包围盒不可靠 / 模型还没加载完）但确实有洞 → 宁可全打也不能不出洞。
  //   这条分支一旦经常走到，说明包围盒有问题，会在控制台留下痕迹。
  if (!mats.length && aabbs.length) {
    console.warn('[EditorBuildings] 洞的空间筛选没有命中任何物件，回退为全量打补丁（可能是模型还没加载完）');
    for (const h of _addedHolders) { if (h && h.parent) collect(h); }
  }
  // ③ 阴影：太阳方向光的阴影深度材质要单独打补丁，否则洞在阴影里"补回去"了。
  //    找场景里第一盏开了阴影的平行光（本项目的太阳）。
  const lights = [];
  scene.traverse((o) => { if (o.isDirectionalLight && o.castShadow) lights.push(o); });
  return applyWindowHoles(wins, mats, lights, { depth: HOLE_DEPTH });
}

// 统一显隐「编辑器建筑」：进入对战独立竞技场时把城市建筑整组隐藏，退出时恢复。
// 编辑器建筑是直接挂在 scene 下的 holder，不在 buildScenery 的 roots 里，必须单独切换。
export function setEditorSceneVisible(visible) {
  for (const h of _addedHolders) h.visible = !!visible;
}

// 编辑器建筑根列表（直接挂 scene，不在 buildScenery 的 roots 里）。
// 供阴影烘焙等需要「全部静态根」的系统取用。
export function getEditorSceneRoots() {
  return _addedHolders;
}

// 运行时从远程后端拉取最新编辑器场景（在线同步）；失败返回 null 由调用方回退到打包数据
// mapId 可选：传命名地图 id 则拉 data/scenes/<id>.json；不传 = 主地图（全局 editor-scene.json）
export async function fetchRemoteScene(mapId) {
  try {
    const id = mapId ? String(mapId) : '';
    const q = id ? '?id=' + encodeURIComponent(id) : '';
    const r = await fetch(API_BASE + '/api/scene' + q);
    if (!r.ok) return null;
    const d = await r.json();
    return d && typeof d === 'object' ? d : null;
  } catch (e) {
    return null;
  }
}

// 从模型 url 推显示名：/assets/import-xxx-zhaji.glb → zhaji（去目录、去扩展名、解码中文）
function nameFromUrl(url) {
  if (!url) return '';
  const file = String(url).split('/').pop().split('?')[0];
  const bare = file.replace(/\.glb$/i, '');
  try { return decodeURIComponent(bare); } catch (e) { return bare; }
}

// scale 规范化：统一为 {x,y,z}，兼容旧的单数值
function normScale(s) {
  if (s && typeof s === 'object' && typeof s.x === 'number') {
    return { x: s.x, y: (typeof s.y === 'number' ? s.y : s.x), z: (typeof s.z === 'number' ? s.z : s.x) };
  }
  const v = (typeof s === 'number' && Number.isFinite(s)) ? s : 1;
  return { x: v, y: v, z: v };
}

// 合并工具独立在 Merge.js（AssetLoader 也要用，留在本文件会循环依赖）。
// ⚠ 必须写成 import + export 两条：`export { x } from './Merge.js'` **不会**在本文件产生局部绑定，
//   下面 mergeStaticMeshes / materialSigKey / countMeshes 等直接调用会变成未声明标识符
//   （node --check 与 esbuild 都抓不到，只在运行时炸 —— 踩过）。
import {
  mergeStaticMeshes, flipTriangleWinding, materialSigKey, geometrySigKey, planBatches, countMeshes,
} from './Merge.js';
export { mergeStaticMeshes, flipTriangleWinding };

// buildEditorBuildings(scene, roots, dataOverride, outColliders)：roots 为 buildScenery 返回的统一可编辑根列表，
// 数组下标即 scenery 的 key，两侧顺序完全一致。
// dataOverride 可选：传入运行时拉取到的后端场景数据时，用它替换打包的 editorMapData；
// 缺省则使用打包数据，保证离线也能显示。
// outColliders 可选：碰撞体的输出数组（调用方传入自己的「共享数组」，异步烘焙结果也会 push 进同一个引用）；
// 缺省则新建一个数组并返回。
// 返回世界空间碰撞体数组 [{cx,cy,cz,hx,hy,hz}]（complex 物体额外异步 push {type:'trimesh',...}）。
export function buildEditorBuildings(scene, roots, dataOverride, outColliders) {
  clearHolders(scene); // 重跑前先移除上一次添加的 holder，避免重复叠加
  clearLodTargets(); // 场景重建 → 上一轮的 LOD 登记全部作废
  clearShadowBudgets(); // 同理：上一轮的阴影名额登记全部作废（旧灯会被 disposeLight 逐个注销，这里先兜底防漏）
  const gen = ++_buildGen; // 本次构建代数（异步烘焙回调据此丢弃过期结果）
  _pendingLoads = [];  // 本次构建的模型加载 Promise（供 optimizeEditorScene 等待「都加载完」）
  _pendingBakes = [];  // 本次构建的 trimesh 烘焙 Promise（供 LOD 登记前等待）
  let data = dataOverride || editorMapData || {};
  // 兼容旧格式：纯数组（仅含 placed）
  if (Array.isArray(data)) data = { scenery: [], placed: data };

  // ---- 1) 把保存的景物变换按 key 套回到已构建好的景物对象上 ----
  const scenery = Array.isArray(data.scenery) ? data.scenery : [];
  if (Array.isArray(roots)) {
    scenery.forEach((s) => {
      const root = roots[s && s.key];
      if (!root) return;
      if (s.id != null) root.userData.id = s.id; // 编辑器分配的数字 id
      if (typeof s.x === 'number') root.position.x = s.x;
      if (typeof s.y === 'number') root.position.y = s.y;
      if (typeof s.z === 'number') root.position.z = s.z;
      if (typeof s.rotY === 'number') root.rotation.y = s.rotY;
      if (s.scale) {
        const sc = normScale(s.scale);
        root.scale.set(sc.x, sc.y, sc.z);
      }
    });
  }

  // ---- 2) 渲染编辑器新建的建筑，并收集其世界空间碰撞体 ----
  const colliders = outColliders || [];
  const placed = Array.isArray(data.placed) ? data.placed : [];
  placed.forEach((it) => {
    if (!it) return;
    // ---- 障眼法窗户：没有模型可加载，只贴一块用环境贴图采样的 quad（零额外渲染趟数）----
    // 必须在下面的模型加载路径**之前**分流，否则会走 instantiate(undefined) 报错。
    if (it.kind === 'window') {
      const holder = new THREE.Group();
      holder.name = it.name || '障眼法窗户';
      holder.userData.id = (it.id ?? '');
      holder.position.set(it.x ?? 0, it.y ?? 0, it.z ?? 0);
      // ⚠ 窗户三轴都要：rotY 定面朝向，rotX/rotZ 修正贴在斜墙/斜顶上
      holder.rotation.set(it.rotX ?? 0, it.rotY ?? 0, it.rotZ ?? 0);
      scene.add(holder);
      _addedHolders.push(holder);
      // 环境贴图此刻可能还没就绪（天空加载晚于场景构建）——先建网格，之后由
      // syncFakeWindowEnvs() 在环境就绪/换时段时统一补挂。见本文件末尾导出。
      const mesh = createWindowMesh({
        w: it.xw ?? WINDOW_DEFAULTS.w,
        h: it.xh ?? WINDOW_DEFAULTS.h,
        env: scene.environment || null,
        glass: it.glass || WINDOW_DEFAULTS.glass,
        opacity: it.opacity != null ? it.opacity : WINDOW_DEFAULTS.opacity,
        mirror: it.mirror != null ? it.mirror : WINDOW_DEFAULTS.mirror,
      });
      holder.add(mesh);
      windowMeshes.push(mesh);
      // 勾了「挖穿墙体」的窗户：墙上真开洞（fragment discard）。洞口那圈「墙剖面」(洞壁) 已按用户
      // 要求去掉 —— 洞里空着就空着，不再补管子。
      // 洞的**位置**数据在这里登记（角度已是弧度），真正的挖洞补丁在 applyEditorHoles() 里打
      // —— 那时建筑模型才加载完、材质才存在。
      if (it.hole === true) {
        _holeWins.push({
          x: it.x ?? 0, y: it.y ?? 0, z: it.z ?? 0,
          rotX: it.rotX ?? 0, rotY: it.rotY ?? 0, rotZ: it.rotZ ?? 0,
          xw: it.xw ?? WINDOW_DEFAULTS.w,
          xh: it.xh ?? WINDOW_DEFAULTS.h,
        });
      }
      return; // 窗户没有碰撞体、不参与 LOD/批次合并，到此为止
    }
    const sc = normScale(it.scale);
    // 统一挂到 holder，应用位置/轴向缩放/朝向
    const holder = new THREE.Group();
    holder.name = it.name || nameFromUrl(it.url) || 'editor-object';
    holder.userData.id = (it.id ?? ''); // 编辑器分配的数字 id，运行时可据此定位
    holder.position.set(it.x ?? 0, it.y ?? 0, it.z ?? 0);
    holder.scale.set(sc.x, sc.y, sc.z);
    holder.rotation.y = it.rotY ?? 0;
    scene.add(holder);
    _addedHolders.push(holder); // 记录以便下次重建时移除

    // ---- 运动器（placed 记录的 movers / mover 字段）：事件触发后开始运动 ----
    // 一个物体可以挂多个运动器（movers 数组）；旧存档的单个 mover 字段照常兼容。
    // 配了运动器 = 活动物体 → 它的盒/凸包碰撞体每帧随动（见下方 registerSceneMover 调用）。
    const moverCfgs = (Array.isArray(it.movers) && it.movers.length)
      ? it.movers
      : (it.mover && it.mover.event ? [it.mover] : []);
    const wantMover = moverCfgs.some((c) => c && c.event);
    const wantDyn = wantMover;
    const dynRecs = []; // 需要随动的碰撞体记录（供 syncMoverColliders 每帧重算）

    // ---- 三维区域的交互配置（选项卡 = 玩家 UI，由 Game 端画 HTML 面板）----
    //   tab   { text, event }  站进区域时玩家界面出现选项卡，点击触发 event
    //   enter / leave          进入 / 离开区域时各触发一个事件（自动门、迎宾灯这类）
    if (it.tab && (it.tab.text || it.tab.event)) {
      holder.userData.__zoneTab = {
        text: String(it.tab.text || '互动').slice(0, 12),
        event: String(it.tab.event || '').trim(),
      };
    }
    const zEnter = String(it.enter || '').trim();
    const zLeave = String(it.leave || '').trim();
    if (zEnter || zLeave) {
      holder.userData.__zoneEvents = {};
      if (zEnter) holder.userData.__zoneEvents.enter = zEnter;
      if (zLeave) holder.userData.__zoneEvents.leave = zLeave;
    }

    // ---- complex 模式：模型加载完成后，从渲染网格异步烘焙 trimesh（运行时零存储）----
    // 为什么必须在这里烘焙：室内模型常把「一整块合并的大地面 + 多层楼板」放进同一个 mesh，
    // 逐 mesh 求盒/凸包只会得到一个罩住整栋楼的大凸包，完全不可用；trimesh 直接取三角形本身，
    // 再配合 3D 宽相位（XZ 分格 + Y 分层）与 BVH，多层楼板才能各自正确碰撞。
    const isComplex = it.collisionMode === 'complex';
    // 跨 object3D 的稳定缓存键：同一 url + 同一变换只烘一次（场景重建时可直接复用，含位置/朝向/缩放）
    const bakeKey = it.url
      ? [it.url, it.x ?? 0, it.y ?? 0, it.z ?? 0, it.rotY ?? 0, sc.x, sc.y, sc.z].join('|')
      : '';
    const bakeComplex = () => {
      holder.updateMatrixWorld(true);
      const p = bakeTriMeshAsync(holder, { key: bakeKey })
        .then((tm) => {
          // 场景已重建 → 丢弃过期结果（否则上一份场景的碰撞体会混进新场景）
          if (gen !== _buildGen) return;
          if (tm && tm.triCount > 0) colliders.push(tm);
          // 烘焙完成 → 解禁 LOD 隐藏。noHide 的唯一理由是「烘焙要读可见的渲染网格」，
          // 烘完就没有这个依赖了；继续 noHide = 这栋楼在 300 米外也永远全细节渲染。
          holder.userData.__bakeDone = true;
        })
        // ⚠ 这里曾经是 .catch(() => {})：2026-10-05 那次「碰撞全没了、控制台却不报错」就是它干的 ——
        //    回调里一个 ReferenceError 被静默吞掉，碰撞体永远 push 不进去。现在必须打日志。
        .catch((e) => { console.error('[EditorBuildings] trimesh 烘焙失败:', e); });
      // ⚠ 不进 _pendingLoads：加载屏不等它（烘焙分片让出主线程，进游戏后再烘完也不影响游玩）。
      //   LOD 登记处（optimizeEditorScene）单独等这些 Promise，以决定该楼能否被远处隐藏。
      _pendingBakes.push(p);
    };

    // 模型加载完成后的统一处理：合并静态子网格 → 开阴影 → 按需烘焙 trimesh
      const setupModel = (m) => {
      holder.add(m);
      adoptModelLights(m);
        // 交互玩具的稳定 id：必须用 placed 初始位置算（抱起后会移动，重算会让远端匹配不到）
        if (/^builtin:(hydrant|trashbin|desk)$/.test(it.url || '')) {
          const prefix = it.url === 'builtin:hydrant' ? 'h' : it.url === 'builtin:trashbin' ? 'b' : 'd';
          m.userData.__toyId = prefix + '_' + Math.round((it.x || 0) * 10) + '_' + Math.round((it.z || 0) * 10);
        }
        // 合家欢交互物：同规则打稳定 id（前缀 f_），运行时 FamilyFun 按它匹配服务端回包
        if (/^builtin:(swing|seesaw|merry|hammock|fountain|firework|portal|fishpond|arcade|chess|sled|dance|lift|lantern|lanternstring|springgate|redflag|galaboard|micstand)$/.test(it.url || '')) {
          m.userData.__toyId = 'f' + Math.round((it.x || 0) * 10) + '_' + Math.round((it.z || 0) * 10);
          if (it.pair) m.userData.__portalPair = 'f' + Math.round((it.pair.x || 0) * 10) + '_' + Math.round((it.pair.z || 0) * 10);
        }
        // 钓鱼池（Blender 导出的 GLB）：按 URL 识别；water 节点单独存给运行时做波动/浮标定位
        if (/\/fishpond\.glb(\?|$)/.test(it.url || '')) {
          m.userData.__toyId = 'fp_' + Math.round((it.x || 0) * 10) + '_' + Math.round((it.z || 0) * 10);
          let water = null;
          m.traverse((o) => { if (!water && o.isMesh && /water/i.test(o.name)) water = o; });
          // ⚠⚠ 2026-12-26 高面数掉帧真凶②：GLB 里水面是 MeshPhysicalMaterial transmission=0.5。
          //   three.js 对 transmission>0 的材质每帧会先跑 renderTransmissionPass —— 把**整个不透明场景**
          //   再完整渲染一遍进折射 RT（本机实测 draw call 511 → 296、帧 CPU 9.96ms → 6.08ms，
          //   整整吞掉 40% 帧时间；场景面数越高翻倍得越多 = 「低面数好了、高面数还是 20 多帧」）。
          //   小池塘根本看不出折射差别：改成普通半透明反射（保留原 roughness/envMap 质感），
          //   transmission 置 0 后 three 不再走全场景折射 pass。
          if (water) {
            const wm = water.material;
            for (const wmat of (Array.isArray(wm) ? wm : [wm])) {
              if (wmat && wmat.transmission > 0) {
                wmat.transmission = 0;
                wmat.transparent = true;
                wmat.opacity = 0.55; // 原 transmission=0.5 的等效透底程度
                wmat.depthWrite = false;
                wmat.needsUpdate = true;
              }
            }
          }
          m.userData.__fishpond = { water, radius: 1.55, waterY: 0.42 };
        }
      // 篮球架：把编辑器两点选出的世界矩形写进 userData（判定与可视化由 Basketball.js 读）
      if (it.url === 'builtin:hoop' && it.court) {
        const c = it.court;
        m.userData.__hoop.court = courtFromPoints(c.minX, c.minZ, c.maxX, c.maxZ);
      }
      // 三维区域游戏端**完全隐形**（纯逻辑体积，半透明盒/线框只在编辑器里给摆位看）：
      // 直接关整棵子树的 visible。它没有碰撞体、不在批次/阴影链路里，getZones 登记与
      // visible 无关（按 parent 判活），隐藏不影响区域判定与进/离事件。
      if (it.url === 'builtin:zone') {
        m.visible = false;
        // ⚠⚠ 交互配置必须搬到区域子组上：getZones() 登记的是 builtins 里 buildZone 造的
        // 这个子组（holder 的孩子），而 Game._updateZoneUI 读的是「它自己的 userData」——
        // 配置只留在 holder 上 = 游戏端永远读不到，选项卡/进/离事件全部静默失配。
        if (holder.userData.__zoneTab) m.userData.__zoneTab = holder.userData.__zoneTab;
        if (holder.userData.__zoneEvents) m.userData.__zoneEvents = holder.userData.__zoneEvents;
        return;
      }
      holder.updateMatrixWorld(true); // 合并要用正确的 matrixWorld（相对 root 烘几何）
      // 巨型地皮（草地/操场地面这类一整片贴地的大模型）关视锥剔除：
      // 它们几乎任何视角都在画面里，关掉零成本；却能修掉「玩家走近其包围球中心、
      // 球心落到视锥外时整片地皮被误剔」的 bug —— 症状是草地+道路整块消失、
      // 露出天空球壳下沿（下沿是灰白贴图），走远又恢复。267×118m 的『未命名』地皮就中过招。
      if ((it.fw || 0) * (it.fd || 0) >= 8000 && Math.abs(it.y || 0) <= 2.5) {
        m.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
      }
      const lightmaps = (it.lightmaps && it.lightmaps.length) ? it.lightmaps : null;
      // 是否真的会套用烘焙光照图：只有烘焙功能开着（默认关，?bake=1 才开）才算。
      // ⚠ 以前只看存档里有没有 lightmaps 字段 → 游戏端烘焙明明是关的（图根本不贴），
      //   却因为字段存在就跳过 EditorBuildings 层合并 + 跨物件合并：行政楼/111 这种大模型
      //   只剩「不合并」的坏处，一点光照收益都没有。
      const useBake = !!lightmaps && bakeFeatureEnabled();
      // ⚠ 烘焙过的物体：绝不做跨子网格合并 —— 合并会把网格名改掉，烘焙按「网格名」存的 key 就对不上了。
      //   保留原始网格结构，烘焙结果才能按名套回；同时静态体改走 lightMap（关第 1 层、收实时太阳）。
      // ⚠ builtin 交互摆件：**只合并运行时不单独操作的那部分网格**。
      //   mergeStaticMeshes 会把被合并的 mesh removeFromParent —— userData 里持有的
      //   screen/lid/lens 一旦被并走就成游离节点（不渲染、matrixWorld 停在旧值）：
      //   售货机屏幕不亮、桶盖不透明、摄像头视角偏到原点。
      //   以前的做法是整件跳过合并 → 8 张课桌 = 48 个 mesh、7 个垃圾桶 = 21 个，主渲染 + 阴影趟各画一遍，
      //   「面向建筑时 draw call 翻倍」里它们占大头（线上实测 27 件交互摆件 ≈ 300 个独立 mesh）。
      //   现在：把 userData 里引用到的 mesh 收进 keep 集合（它们原样保留），其余同材质的照合。
      //   ⚠ 钓鱼池是 GLB（water 子节点按名字找，不是引用）：整件不动。
      const isInteractiveBuiltin = /^builtin:(hydrant|trashbin|trampoline|desk|vending|securitycam|monitor|swing|seesaw|merry|hammock|fountain|firework|portal|fishpond|arcade|chess|sled|dance|lift)$/.test(it.url || '');
      const isFishPondGlb = /\/fishpond\.glb(\?|$)/.test(it.url || '');   // 钓鱼池：运行时要找 water 子节点，不能合并
      const doMerge = !useBake && !isFishPondGlb;
      if (doMerge) {
        // 交互 builtin：收集 userData（任意层级）里引用到的 Object3D，合并时原样保留
        let keep = null;
        if (isInteractiveBuiltin) {
          keep = new Set();
          const scan = (v, depth) => {
            if (!v || depth > 3) return;
            if (v && v.isObject3D) { keep.add(v); return; }
            if (typeof v !== 'object') return;
            for (const k of Object.keys(v)) scan(v[k], depth + 1);
          };
          scan(m.userData, 0);
        }
        const st = mergeStaticMeshes(m, keep ? { keep, minMeshes: 3 } : undefined);
        if (st.after < st.before) {
          console.info('[EditorBuildings] ' + (holder.name || 'model') + ' 网格合并 ' + st.before + ' → ' + st.after +
            '（主渲染 + 阴影贴图两趟各少 ' + (st.before - st.after) + ' 次 draw call）');
        }
      }
      enableShadows(m);
      // 标记「可以参与跨物件合并」：complex 物体要靠渲染网格烘 trimesh 碰撞，
      // 合并会把网格搬走，可能让还在后台跑的烘焙算一半 —— 宁可少合也不出错。
      // 交互 builtin（2026-12-26 高面数掉帧修复）：运行期只读、位置固定的静态摆件允许跨实例合并。
      //   keep 的 mesh（桶盖/屏幕）打 __batchKeep 跳过，仍留在各自 holder 里供运行时引用；
      //   其余 mesh（已被实例内合并成 1 份/材质）由 mergeSceneBatches 按共享材质合并成 1 批。
      //   课桌（可搬运）、垃圾桶（整桶会倾斜）等会整体动的仍排除（__batchable=false）。
      //   ⚠ 必须配合 builtins.js 的 sharedMat：同种摆件共用同一材质实例/同参数指纹才分得进同一批。
      const BATCHABLE_BUILTIN = /^builtin:(hydrant|trampoline|securitycam|vending|monitor)$/;
      const canCrossBatch = !isComplex && doMerge && (!isInteractiveBuiltin || BATCHABLE_BUILTIN.test(it.url || ''));
      if (canCrossBatch && isInteractiveBuiltin) {
        holder.userData.__staticBuiltin = true;
        if (keep) for (const o of keep) o.traverse((c) => { if (c.isMesh) c.userData.__batchKeep = true; });
      }
      holder.userData.__batchable = canCrossBatch;
      if (isComplex) { holder.userData.__complex = true; bakeComplex(); }
      // 光照烘焙分层：默认开第 1 层（受太阳实时照）；下面若带烘焙结果则关掉第 1 层改走 lightMap。
      enableDynamicLighting(holder);
      if (useBake) {
        applyBakedLightmapsToMeshes(collectBakeableMeshes(holder), lightmaps)
          .then(() => markBakedLayers(holder))
          .catch((e) => console.error('[EditorBuildings] 烘焙光照应用失败（退回实时太阳）:', e));
      }
    };

    // 统一绝对路径 /assets/xxx.glb 调用；兼容旧的内嵌 data URL 记录
    if (it.url) {
      _pendingLoads.push(instantiate(it.url).then(setupModel).catch(() => {}));
    } else if (it.data) {
      // 旧的内嵌 data URL 记录：不走 AssetLoader 缓存，这里手动登记进加载计数
      _pendingLoads.push(track(new Promise((resolve) => {
        const loader = new GLTFLoader();
        loader.load(it.data, (gltf) => { resolve(gltf.scene); setupModel(gltf.scene); }, undefined, () => resolve(null));
      })));
    }

    // 碰撞体：OBB（有向包围盒），把朝向 rotY（Y 轴旋转角）一并给出，使碰撞体随模型旋转。
    // 盒尺寸按 holder 的缩放换算到世界尺寸；多盒优先：存在 colliders 数组时按每个盒生成，否则回退单盒 collider。
    // P1：逐盒支持 ox/oz（水平偏移）与可选四元数（逐盒朝向）。缺省 ox/oz=0、无四元数 → 与旧行为完全一致。
    //   - 合成朝向为纯 Y 旋转 → 仍走盒快路径（物理侧 OBB/rotY），无需新增代码路径
    //   - 合成朝向含 X/Z 分量 → 展开 8 角点为凸包（复用现有凸包 SAT）
    holder.updateMatrixWorld(true);
    const _corner = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    // 盒的 8 角点索引：bit2=+X, bit1=+Y, bit0=+Z；面按外法线 CCW 缠绕
    const BOX_FACES = [
      4, 6, 7, 4, 7, 5, // +X
      0, 1, 3, 0, 3, 2, // -X
      2, 3, 7, 2, 7, 6, // +Y
      0, 4, 5, 0, 5, 1, // -Y
      1, 5, 7, 1, 7, 3, // +Z
      0, 2, 6, 0, 6, 4, // -Z
    ];
    const mkColl = (cb) => {
      const hx = cb.hx ?? 0, hy = cb.hy ?? 0, hz = cb.hz ?? 0;
      const ox = cb.ox ?? 0, oy = cb.oy ?? 0, oz = cb.oz ?? 0;
      const bx = hx * sc.x, by = hy * sc.y, bz = hz * sc.z; // 世界半尺寸
      // 盒本地中心 → 世界中心（经 holder 矩阵，含位置/rotY/缩放）
      _corner.set(ox, oy, oz).applyMatrix4(holder.matrixWorld);
      const cx = _corner.x, cy = _corner.y, cz = _corner.z;

      // 合成朝向 = 物体朝向(仅 rotY) ∘ 盒四元数
      let pureY = true;
      let rotY = it.rotY ?? 0;
      if (typeof cb.qw === 'number') {
        _q.set(cb.qx ?? 0, cb.qy ?? 0, cb.qz ?? 0, cb.qw);
        if (Math.abs(cb.qx ?? 0) > 1e-6 || Math.abs(cb.qz ?? 0) > 1e-6) pureY = false;
        else rotY = (it.rotY ?? 0) + 2 * Math.atan2(cb.qy ?? 0, cb.qw);
      }

      if (pureY) {
        const c = { cx, cy, cz, hx: bx, hy: by, hz: bz, rotY };
        // 活动物体：记下「盒中心在 holder 局部坐标 + 相对 holder 的朝向偏移」，
        // 之后每帧用新的 holder 矩阵重算世界中心/朝向（见 syncMoverColliders）。
        if (wantDyn) {
          c.dyn = true;
          dynRecs.push({ kind: 'box', c, ox, oy, oz, rotOff: rotY - (it.rotY ?? 0) });
        }
        colliders.push(c);
        return;
      }

      // 含非 Y 分量：展开 8 角点为世界凸包（物理侧走凸包 SAT）
      // local = 盒局部顶点（含盒四元数旋转 + 盒偏移），世界坐标由它经 holder.matrixWorld 变换而来；
      // 活动物体每帧只需重新跑这一步，不必重算盒定义。
      const local = new Float64Array(24);
      const verts = new Float64Array(24);
      const _v = new THREE.Vector3();
      for (let i = 0; i < 8; i++) {
        const sx = (i & 4) ? 1 : -1, sy = (i & 2) ? 1 : -1, sz = (i & 1) ? 1 : -1;
        // 先按盒四元数绕盒中心旋转，再加上盒偏移，最后经 holder 矩阵变换到世界
        _v.set(sx * hx, sy * hy, sz * hz);
        if (typeof cb.qw === 'number') _v.applyQuaternion(_q);
        local[i * 3] = ox + _v.x; local[i * 3 + 1] = oy + _v.y; local[i * 3 + 2] = oz + _v.z;
      }
      let minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < 24; i += 3) {
        _corner.set(local[i], local[i + 1], local[i + 2]).applyMatrix4(holder.matrixWorld);
        verts[i] = _corner.x; verts[i + 1] = _corner.y; verts[i + 2] = _corner.z;
        if (_corner.y < minY) minY = _corner.y;
        if (_corner.y > maxY) maxY = _corner.y;
      }
      const c = {
        type: 'convex',
        vertices: Array.from(verts),
        faces: BOX_FACES.slice(),
        minY, maxY,
        cx, cy, cz,
      };
      if (wantDyn) { c.dyn = true; dynRecs.push({ kind: 'convex', c, local }); }
      colliders.push(c);
    };
    // collisionMode：simple（默认）走逐盒/凸包生成；complex 由运行时从渲染网格烘焙，此处不生成
    if (it.collisionMode !== 'complex') {
      if (Array.isArray(it.colliders) && it.colliders.length) {
        for (const cb of it.colliders) mkColl(cb);
      } else {
        const c = it.collider;
        if (c && c.enabled !== false) mkColl(c);
      }
    }

    // 凸包碰撞体（优先于盒类）：把本地凸包顶点按 holder 的 位置/旋转(rotY)/缩放 变换到世界空间。
    // 玩家物理按凸包面法线 + 世界三轴做 SAT 检测。多凸包(convexParts，V-HACD 凸分解)优先于单凸包。
    const pushHull = (hull, mtx) => {
      const sv = hull.vertices;
      if (!Array.isArray(sv) || sv.length < 9) return;
      const wv = new Float64Array(sv.length);
      const p = new THREE.Vector3();
      let minY = Infinity, maxY = -Infinity;
      let cx = 0, cy = 0, cz = 0;
      for (let i = 0; i < sv.length; i += 3) {
        p.set(sv[i], sv[i + 1], sv[i + 2]).applyMatrix4(mtx);
        wv[i] = p.x; wv[i + 1] = p.y; wv[i + 2] = p.z;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        cx += p.x; cy += p.y; cz += p.z;
      }
      const n = sv.length / 3;
      const c = {
        type: 'convex',
        vertices: Array.from(wv),
        faces: hull.faces.slice(),
        minY, maxY,
        cx: cx / n, cy: cy / n, cz: cz / n, // 世界空间质心，用于解析方向判断
      };
      // 活动物体：凸包顶点保存一份局部副本，每帧按新矩阵重算世界顶点
      if (wantDyn) {
        c.dyn = true;
        dynRecs.push({ kind: 'convex', c, local: Float64Array.from(sv) });
        // 性能护栏：凸包随动是「每帧逐顶点做一次矩阵变换」。几千顶点无感，
        // 上万顶点（V-HACD 凸分解的大模型）就值得换成盒碰撞了 —— 只提示一次，不阻断。
        if (n > 4000) {
          console.warn('[EditorBuildings] 活动物体「' + (holder.name || it.url) + '」的凸包有 ' + n +
            ' 个顶点，每帧随动重算会有可见开销（建议改用盒碰撞）');
        }
      }
      colliders.push(c);
    };
    if (Array.isArray(it.convexParts) && it.convexParts.length) {
      if (!isComplex) { // complex：碰撞完全由 trimesh 提供，不再产出凸包（避免与 trimesh 重复/罩住整栋楼）
        holder.updateMatrixWorld(true);
        for (const hull of it.convexParts) pushHull(hull, holder.matrixWorld);
      }
    } else if (it.convex && Array.isArray(it.convex.vertices) && Array.isArray(it.convex.faces) && it.convex.faces.length >= 3) {
      if (!isComplex) {
        holder.updateMatrixWorld(true);
        pushHull(it.convex, holder.matrixWorld);
      }
    }

    // ---- 运动器注册（必须在本物件的碰撞体都生成之后：活动物体的碰撞随动依赖 dynRecs）----
    if (wantMover) {
      // 标记「活动物体」：阴影烘焙靠它把会动的摆件排除在静态阴影图之外（否则留下原位的残影）
      holder.userData.__mover = true;
      for (const mc of moverCfgs) {
        if (!mc || !mc.event) continue;
        // 多个运动器共享同一份 dynRecs：任一动了都把碰撞体重刷到 holder 当前姿态（幂等）
        registerSceneMover(holder, mc, () => syncMoverColliders(dynRecs, holder));
      }
      // complex 的碰撞是从渲染网格烘死的三角形汤（整栋楼几十万顶点），每帧重烘不现实 →
      // 明确不支持随动，宁可打警告也不让人以为"配了运动器碰撞就跟着走"。
      if (isComplex) {
        console.warn('[EditorBuildings] 「' + (holder.name || it.url) +
          '」同时配了运动器与 complex 复杂碰撞：复杂碰撞不会随运动移动（需要随动请改成盒/凸包碰撞）');
      }
    }
  });
  // 场景刚建好时环境贴图往往还没就绪（天空是异步加载的）。这里先同步一次，
  // 之后 SkyBox 换环境贴图的路径会再调一次 syncFakeWindowEnvs() 补上真正的反射。
  syncFakeWindowEnvs(scene);
  return colliders;
}

function enableShadows(obj) {
  obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
}

// GLB 自带的灯（KHR_lights_punctual，Blender 导出时写进去的）：three 的 GLTFLoader 会把它们
// 按物理单位挂成 PointLight/SpotLight/DirectionalLight。Blender 点光源按「瓦特」导出，换算成
// 坎德拉后数值很大（教室 45W 灯 ≈ 2445 cd），而本项目的编辑器点光源是 intensity*0.7 的量级。
// 这里统一缩到与编辑器点光源同一量级，并登记进阴影管理器（光被墙挡住、按距离分配阴影名额）。
// 否则教室这类「自带灯的模型」一进去就过曝白屏，且灯不投影。
// 缩放系数：Blender 45W 灯 ≈ 2445 cd，目标 ~30 cd（3m 处约 3 lux，室内柔和照明）→ 1/80。
const GLB_POINT_LIGHT_SCALE = 1 / 80;
function adoptModelLights(m) {
  m.traverse((o) => {
    if (o.isPointLight) {
      o.intensity = Math.max(0.05, o.intensity * GLB_POINT_LIGHT_SCALE);
      o.decay = 2;
      registerPointLight(o);
      o.userData.__baseIntensity = o.intensity;
    } else if (o.isSpotLight) {
      o.intensity = Math.max(0.05, o.intensity * GLB_POINT_LIGHT_SCALE);
      o.decay = 2;
    } else if (o.isDirectionalLight) {
      // 模型里不该带太阳（场景已有昼夜循环的太阳），直接关掉，避免双太阳把白天烧白
      o.intensity = 0;
    }
  });
}

// （旧版曾在这里画「区域顶上选项卡」的 canvas sprite —— 选项卡已改成玩家 UI
//   （Game 端 HTML 面板），世界内不再放牌子，这两个函数随之删除。）

// ---- 编辑器光源（点光源 / 面光源）----
// 数据字段：{ id, type:'point'|'area', x, y, z, color, intensity, distance, decay, width, height, rotY, rotX }
// 其中 distance/decay 仅 point 使用，width/height/rotY/rotX 仅 area 使用。
// RectAreaLight 的 LTC 查找表只初始化一次即可，用模块级标志位保证幂等（重复 init 会重复生成纹理）。
let _rectAreaLibReady = false;
function ensureRectAreaLib() {
  if (_rectAreaLibReady) return;
  RectAreaLightUniformsLib.init();
  _rectAreaLibReady = true;
}

// 各字段缺省值（与编辑器约定保持一致）。
// ⚠ 面光源那几个字段**必须**从 AREA_LIGHT_DEFAULTS 取 —— 分叉写死过一次默认值，
//   结果「存档里没有 rotX 的灯」在编辑器里是横的、在游戏端是朝下的（横转 90° 那个 bug）。
const LIGHT_DEFAULTS = {
  color: '#ffffff', intensity: 1, distance: 12, decay: 2,
  width: AREA_LIGHT_DEFAULTS.width, height: AREA_LIGHT_DEFAULTS.height,
  rotY: AREA_LIGHT_DEFAULTS.rotY, rotX: AREA_LIGHT_DEFAULTS.rotX,
};
// 面光源没有 distance/decay（LTC 自带平方反比），但阴影代理需要一个衰减半径，这里给个默认值
const AREA_SHADOW_DEFAULT_DISTANCE = AREA_LIGHT_DEFAULTS.distance;

// 阴影视锥上限（米）：线上编辑器灯常带 distance=100，会让每盏点光源的 6 个立方体阴影面
// 把整场景各渲一遍 → 阴影成本爆炸。钳到 30m 后阴影相机 far 同步收紧，大幅降阴影趟开销。
// 注：light.distance 同时决定灯照明半径，钳上限会把远距离灯变成"局部灯"（性能换观感）。
const MAX_EDITOR_POINT_LIGHT_DIST = 30;

// 数值容错：非有限数取默认值
function finiteOr(v, dflt) {
  return (typeof v === 'number' && Number.isFinite(v)) ? v : dflt;
}

// 颜色容错：仅接受 #rrggbb / #rgb / 有限数值，否则用默认白
function colorOf(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return new THREE.Color(v);
  if (typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v.trim())) return new THREE.Color(v.trim());
  return new THREE.Color(LIGHT_DEFAULTS.color);
}

// 开启时段：把存档里的 onMode/onFrom/onTo 解析成「开关窗口」描述，供游戏端昼夜循环判断。
// 返回 null 表示常亮（无需逐帧判断）；否则 { mode, from, to }（hours，0–24，可跨午夜）。
function parseOnWindow(it) {
  const mode = it && it.onMode;
  if (mode !== 'day' && mode !== 'night' && mode !== 'custom') return null; // 常亮
  return {
    mode,
    from: Number.isFinite(Number(it.onFrom)) ? Number(it.onFrom) : 18,
    to: Number.isFinite(Number(it.onTo)) ? Number(it.onTo) : 6,
  };
}

// 释放光源：Light 本身不占 GPU 资源，但仍按需清理其子树可能携带的几何/材质，避免残留。
// 同时从阴影管理器注销 —— 本函数会被调用两次（打包数据 + 远端数据），不注销的话旧灯会一直占着名额。
function disposeLight(obj) {
  // ⚠ 面光源要先归还阴影代理（它会把本体亮度改回去并注销名额），再走下面的子树清理
  if (obj.isRectAreaLight) releaseAreaShadow(obj);
  obj.traverse((o) => {
    if (o.isRectAreaLight) releaseAreaShadow(o);
    if (o.isLight) unregisterPointLight(o);
    if (o.geometry && o.geometry.dispose) o.geometry.dispose();
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) if (m && m.dispose) m.dispose();
    }
  });
}

// ===========================================================================
// 跨物件同材质合并（draw call 优化的第二步）
// ---------------------------------------------------------------------------
// 第一步 mergeStaticMeshes 已经把「一个模型内部」的几百个小网格合掉了；
// 但「同一棵树摆了 4 遍」这种**跨物件**的同材质网格仍是各画各的，这里再合一轮。
//
// 为什么按空间格切块：合并之后就只剩「整块显隐」这一种控制粒度了。切成 BATCH_GRID 米的格子、
// 每格一批，Lod.js 才能按距离整块剔除 —— 合并与 LOD 才不互相打架。
//
// ⚠ 只合并不透明的静态网格：透明物体合并会打乱排序，骨骼/morph 网格的几何会随动画变。
// ⚠ 只合并 __batchable（没有 complex 碰撞）的物件：complex 靠渲染网格烘 trimesh 碰撞，
//   合并会把网格搬走，可能让还在后台跑的烘焙算一半。
// ===========================================================================
const BATCH_GRID = 48; // 空间格边长（米）

// 2026-12-12 重开：三处安全前提已全部落地。
//   ① 真凶已修（静默失效 #1：未声明变量 + 空 catch，见 MEMORY.md）；
//   ② optimizeEditorScene 里 await whenEditorLoadsSettled() → 合并发生在所有 trimesh 烘焙完成之后；
//   ③ 只有 `__batchable` 的物件参与合并 —— complex 碰撞物件、交互 builtin（垃圾桶/课桌/售货机等）
//      全部标 false，不会被搬走（否则"人在但模型没了 + 打不到"）。
//   线上遥测显示 draw calls 已达 300~450（旧数据是 45），且 calls 与卡顿强相关 → 重开批合并。
//   ⚠ `?batch=0` 可整块关掉做 A/B 对照。
let ENABLE_BATCH_MERGE = true;
try {
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('batch') === '0') ENABLE_BATCH_MERGE = false;
} catch (e) { /* 非浏览器环境保持默认 */ }

export function whenEditorLoadsSettled() {
  const list = _pendingLoads.slice();
  return Promise.all(list.map((p) => (p && p.catch) ? p.catch(() => {}) : p));
}

// 返回 { before, after, batches } 供日志；失败时原样保留，画面不受影响。
// holdersOverride 仅供自检注入（正常调用不传）。
export function mergeSceneBatches(scene, holdersOverride) {
  if (!ENABLE_BATCH_MERGE) return { before: 0, after: 0, batches: 0, disabled: true };
  const holders = (holdersOverride || _addedHolders).filter((h) => h.parent && h.userData && h.userData.__batchable);
  const srcMeshes = [];
  for (const h of holders) {
    h.updateMatrixWorld(true);
    h.traverse((o) => {
      if (!o.isMesh || o.isSkinnedMesh) return;
      if (o.userData && o.userData.__batchKeep) return; // 交互摆件运行期引用的网格原样保留
      if (o.morphTargetInfluences && o.morphTargetInfluences.length) return;
      if (Array.isArray(o.material)) return;      // 材质数组的网格各部分要各自渲染
      const g = o.geometry;
      if (!g || !g.attributes || !g.attributes.position) return;
      if (!o.material || o.material.transparent) return;
      srcMeshes.push(o);
    });
  }
  const before = srcMeshes.length;
  if (before < 4) return { before, after: before, batches: 0 }; // 太少，收益抵不上开销

  const _p = new THREE.Vector3();
  const groups = new Map(); // 空间格 + 材质外观 → 一批（几何布局差异交给 planBatches 归一化）
  // 2026-12-26：小件（≤8000 三角，含静态交互摆件）不再按 48m 空间格分组 —— 之前 4 个消火栓/4 个摄像头
  //   分散在整张地图上，被格子切成每格 1 件 → 永远凑不够 2 件、跨实例合并不了，跨物件合并只剩 38 个
  //   mesh 的零头。小件合成全图一批：少几十次 draw call 与对应的 PBR 材质上传，代价只是小件不再随距离整块隐藏
  //   （面数占比极小，GPU 无感；真正的瓶颈是每材质一次的全套 PBR uniform 上传）。大件仍按格子切块保 LOD。
  const SMALL_MESH_TRIS = 8000;
  for (const o of srcMeshes) {
    _p.setFromMatrixPosition(o.matrixWorld);
    const gAttr = o.geometry;
    const tris = gAttr.index ? gAttr.index.count / 3 : gAttr.attributes.position.count / 3;
    const cell = tris <= SMALL_MESH_TRIS ? 'all' : (Math.floor(_p.x / BATCH_GRID) + '_' + Math.floor(_p.z / BATCH_GRID));
    const key = cell + '#' + materialSigKey(o.material);
    let grp = groups.get(key);
    if (!grp) { grp = { material: o.material, list: [] }; groups.set(key, grp); }
    grp.list.push(o);
  }

  const batchRoot = new THREE.Group();
  batchRoot.name = 'scene-batches';
  let batches = 0;
  for (const grp of groups.values()) {
    // planBatches 属性归一化：材质用不上的属性（uv2/color…）从克隆体上删掉，
    // 让「Box 与 Cylinder 同材质」也能并进同一批；只动克隆体，源几何零影响。
    const subBatches = planBatches(grp.list, grp.material, true);
    for (const sub of subBatches) {
      if (sub.length < 2) continue; // 单件没有合并收益
      const geos = [];
      for (const mem of sub) {
        const o = mem.o;
        const g = o.geometry.clone(); // 必须克隆：instantiate 是浅克隆，几何与缓存源模型共享
        if (mem.drop) for (const n of mem.drop) g.deleteAttribute(n);
        g.applyMatrix4(o.matrixWorld); // 直接烘到世界坐标（批次挂在 scene 下、单位变换）
        // 镜像节点（行列式为负）合并后绕向会反，必须翻回来，否则出现内壁/破面
        if (o.matrixWorld.determinant() < 0) flipTriangleWinding(g);
        geos.push(g);
      }
      let merged = null;
      try { merged = mergeGeometries(geos, false); } catch (e) { merged = null; }
      for (const g of geos) g.dispose(); // 中间克隆体已烘进 merged
      if (!merged) continue; // 属性布局意外不一致：保留原件，画面不受影响

      const mesh = new THREE.Mesh(merged, grp.material);
      mesh.name = 'batch-' + (grp.material && grp.material.name ? grp.material.name : batches);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; // 单位变换，不必每帧重算矩阵
      mesh.updateMatrix();
      batchRoot.add(mesh);
      // ⚠ 只摘掉本子批的原件；同材质组里其它子批（未归一化成功）必须留着
      for (const mem of sub) mem.o.removeFromParent();
      batches++;
    }
  }
  if (!batches) return { before, after: before, batches: 0 };

  scene.add(batchRoot);
  _addedHolders.push(batchRoot); // 重建时随 clearHolders 一起清掉；对战隐藏也靠它

  // 被掏空的 holder 从场景摘掉（留着只会让每帧的矩阵遍历更长）
  for (const h of holders) {
    let hasMesh = false;
    h.traverse((o) => { if (o.isMesh) hasMesh = true; });
    if (hasMesh) continue;
    h.removeFromParent();
    const i = _addedHolders.indexOf(h);
    if (i >= 0) _addedHolders.splice(i, 1);
  }

  const after = countMeshes(batchRoot);
  console.info('[EditorBuildings] 跨物件同材质合并 ' + before + ' → ' + after +
    ' 个网格（' + batches + ' 批，按 ' + BATCH_GRID + 'm 空间格切块以便远处整块剔除）');
  return { before, after, batches };
}

// 场景优化统一入口：等模型加载完 → 跨物件合并 → 把结果登记进距离分级（Lod.js）。
// 合并后的每个批次、以及没被合并的物件（complex 碰撞的、透明的、单件的）都要登记，
// 否则它们永远是全细节渲染。
export async function optimizeEditorScene(scene) {
  await whenEditorLoadsSettled();
  // 模型都加载完了 → 现在材质才齐全，可以给墙打挖洞补丁。
  // ⚠ 必须在 mergeSceneBatches 之前：合并会把多个网格的材质并成"首实例"那个，
  //   若合并完再打补丁，被丢弃的那些材质实例上的补丁就白打了（虽然它们本就已不在场景里）。
  let hole = { count: 0, patched: 0, shadow: 0 };
  try {
    hole = applyEditorHoles(scene);
  } catch (e) {
    console.warn('[EditorBuildings] 挖洞应用失败（保持原样）:', e);
  }
  // 背面剔除收敛：把「闭合实心体」上的 doubleSided 材质改成单面。
  // ⚠ 必须放在 mergeSceneBatches **之前**：合并是按材质指纹分组的，先统一 side 能让
  //   「本来只差一个 side」的材质并到一起，多合并掉一批 draw call。
  let cull = { scanned: 0, flipped: 0 };
  try {
    cull = applyBackfaceCulling(scene);
    if (cull.flipped) {
      console.info('[EditorBuildings] 背面剔除：扫描 ' + cull.scanned + ' 三角形，' +
        cull.flipped + ' 个双面材质收敛为单面（看不见的内壁不再着色）');
    }
  } catch (e) {
    console.warn('[EditorBuildings] 背面剔除失败（保持双面）:', e);
  }
  let st = { before: 0, after: 0, batches: 0 };
  try {
    st = mergeSceneBatches(scene);
  } catch (e) {
    console.warn('[EditorBuildings] 场景合并失败（保持原样）:', e);
  }
  // 等 trimesh 烘焙完成：登记 LOD 时要据此决定 complex 楼能不能被远处隐藏。
  // 烘焙失败/超时也不能卡住场景优化 —— 用 allSettled 语义，等它们全部落地（无论成败）。
  try {
    const bakes = _pendingBakes.slice();
    if (bakes.length) await Promise.all(bakes.map((p) => (p && p.catch) ? p.catch(() => {}) : p));
  } catch (e) { /* 上面已逐个 catch，这里只是兜底 */ }
  for (const h of _addedHolders) {
    if (!h.parent) continue;
    if (h.name === 'scene-batches') {
      for (const b of h.children) registerLodTarget(b);
    } else {
      // ⚠ complex 碰撞（trimesh）的物件：碰撞是从**渲染网格**烘出来的，而烘焙会跳过不可见网格
      //   （trimesh.js: `if (!isVisible(o)) return;`）→ 烘焙**没完成前**只许关投影、不许隐藏。
      //   烘焙完成（__bakeDone）后这个依赖就没了 → 允许远处隐藏，否则这栋楼 300 米外也全细节渲染。
      //   交互 builtin（__batchable=false 但不是 complex）本来就允许隐藏。
      const noHide = !!(h.userData && h.userData.__complex && !h.userData.__bakeDone);
      registerLodTarget(h, { noHide });
    }
  }
  return { ...st, holes: hole.count, holePatched: hole.patched, culled: cull.flipped, cullTris: cull.scanned };
}

// buildEditorLights(scene, dataOverride)：把编辑器保存的光源渲染进场景。
// dataOverride 可选：传运行时拉取的后端数据时以其为准，缺省则用打包的 editorMapData（旧存档没有 lights 字段 → 按空数组处理）。
// 去重策略（关键）：本函数会被调用两次（先打包数据、再远端数据）。所有光源都挂在一个 Group 下，
// 并把该 Group 记在 scene.userData.__editorLights 上，每次调用先整体移除并释放这个 Group 再重建，
// 因此不会重复叠加。（注意不能逐个 scene.remove(light)：光源的父节点是 Group 不是 scene，那样删不掉。）
// 返回本次创建的光源 Group（已 add 进 scene）。
export function buildEditorLights(scene, dataOverride) {
  // 先清掉上一次创建的那一整组光源
  const prev = scene.userData ? scene.userData.__editorLights : null;
  if (prev) {
    scene.remove(prev);
    disposeLight(prev);
  }

  const group = new THREE.Group();
  group.name = 'editor-lights';

  const data = dataOverride || editorMapData || {};
  const lights = (!Array.isArray(data) && data && Array.isArray(data.lights)) ? data.lights : [];

  for (const it of lights) {
    if (!it || typeof it !== 'object') continue;

    // 坐标必须是有限数，否则跳过该条
    const x = it.x, y = it.y, z = it.z;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

    const color = colorOf(it.color);
    const intensity = finiteOr(it.intensity, LIGHT_DEFAULTS.intensity);

    if (it.type === 'point') {
      const light = new THREE.PointLight(
        color,
        intensity * LIGHT_SCALE,
        Math.min(finiteOr(it.distance, LIGHT_DEFAULTS.distance), MAX_EDITOR_POINT_LIGHT_DIST),
        finiteOr(it.decay, LIGHT_DEFAULTS.decay)
      );
      light.position.set(x, y, z);
      // 点光源登记进阴影管理器 → 光被墙挡住，不会照进隔壁房间
      // （谁真正投影由 Lights.updateShadowBudgets 按离相机远近决定，最多 4 盏）
      registerPointLight(light);
      light.userData.__baseIntensity = intensity * LIGHT_SCALE; // 开关灯时恢复的基准亮度（含 LIGHT_SCALE）
      light.userData.__onWindow = parseOnWindow(it);
      group.add(light);
    } else if (it.type === 'area') {
      ensureRectAreaLib(); // 面光源使用前必须初始化一次 LTC 查找表
      const light = new THREE.RectAreaLight(
        color,
        intensity,
        finiteOr(it.width, LIGHT_DEFAULTS.width),
        finiteOr(it.height, LIGHT_DEFAULTS.height)
      );
      light.position.set(x, y, z);
      // RectAreaLight 沿本地 -Z 发光：rotX 为俯仰（度，负值朝下），默认 -90 即垂直向下。
      // 用 YXZ 顺序（先偏航 rotY 再俯仰 rotX），与相机朝向约定一致。
      light.rotation.order = 'YXZ';
      light.rotation.set(
        THREE.MathUtils.degToRad(finiteOr(it.rotX, LIGHT_DEFAULTS.rotX)),
        THREE.MathUtils.degToRad(finiteOr(it.rotY, LIGHT_DEFAULTS.rotY)),
        0
      );
      // 面光源自己不能投影（RectAreaLight 没有 shadow 字段，LTC 模型不支持）→ 配一盏阴影代理聚光灯。
      // 代理会分走大部分亮度并真正被墙挡住，本体留一小部分保留面光质感。见 Lights.enableAreaShadow。
      enableAreaShadow(light, { distance: finiteOr(it.distance, AREA_SHADOW_DEFAULT_DISTANCE) });
      // ⚠ 开关灯要改的是「设计基准亮度」而不是 light.intensity：面光源的亮度被拆成
      //   本体 + 阴影代理聚光灯两份，直接写 intensity 会让基准值失真（越调越暗），必须走
      //   setAreaBaseIntensity。这里单独存一份设计值 __onBase 供开关时还原。
      light.userData.__onBase = intensity;
      light.userData.__onWindow = parseOnWindow(it);
      group.add(light);
    } else {
      continue; // 未知类型跳过
    }
  }

  scene.add(group);
  scene.userData.__editorLights = group;
  return group;
}