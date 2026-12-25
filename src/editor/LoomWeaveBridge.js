// LoomWeave 桥接：把编辑器已加载的场景交给 LoomWeave（人机协同编辑器），
// 让 AI 能读取 / 挪动场景里的物件。
//
// 契约（见 LoomWeave 的 electron/preview-preload.cjs）：
//   window.mountLoomWeave({ mode:'3d', scene, camera, renderer, objects, raycast, THREE })
//   objects 是 { id: Object3D }；LoomWeave 只会改 Object3D 的 position / rotation / scale。
//
// 这个文件只做「接线」，不含任何编辑逻辑：
//   - 对象表直接指向编辑器的 rec.obj（不是副本），所以 LoomWeave 改了物体，编辑器画面立刻变。
//   - LoomWeave 改完的变换要回写进 rec，否则编辑器「保存场景」时会丢掉这次改动。
//     回写靠每帧对比 obj 与 rec 的差异，不侵入 EditorApp 的 readTransformFromObject。
//   - 进门密码门、服务端读写、碰撞 / 窗户 / 运动器等字段，全部仍由编辑器自己管，这里不碰。
//   - 选中状态不联动：LoomWeave 没有接收「外部选中」的通道，两边各自选中各自的。
import * as THREE from 'three';

// 每帧对比用的容差：浮点数回写会有 1e-7 级别的抖动，不能拿 === 比。
const EPS = 1e-6;

// 对象 id 前缀。LoomWeave 把对象镜像成 ent_live_<id> 实体，前缀区分摆放物 / 光源 / 景物。
// 三类记录的数字 id 由编辑器统一编号（全局唯一），前缀只是让人一眼看出类别。
const P_PLACE = 'p';
const P_LIGHT = 'l';
const P_SCENERY = 's';
const PREFIX = { placed: P_PLACE, light: P_LIGHT, scenery: P_SCENERY };

export function createLoomWeaveBridge(app) {
  const { state, scene, camera, renderer, markDirty, syncPropsUI } = app;
  if (!state || !scene || !camera) return null;

  // LoomWeave 没运行时（普通浏览器打开编辑器）mountLoomWeave 不存在，桥接整体不启用。
  if (typeof window.mountLoomWeave !== 'function') return null;

  const objects = {};
  // rec -> obj 的反向索引，用来从 Object3D 找回记录（回写时用）。
  const recOf = new Map();

  function objId(kind, id) { return (PREFIX[kind] || P_PLACE) + id; }

  // 数值比较：缺字段（undefined）按 0 处理。
  // ⚠ 不能直接 Math.abs(rec.x - o.x)：undefined 参与运算得 NaN，NaN > EPS 恒 false，
  //   这一字段就永远不会回写，而且没有任何报错。
  const diff = (a, b) => Math.abs((Number(a) || 0) - b) > EPS;

  // 重建对象表。记录会在 restore() 里异步增加，所以要反复调用。
  function syncObjects() {
    const next = {};
    recOf.clear();
    const add = (rec, kind) => {
      if (!rec || !rec.obj) return;
      const id = objId(kind, rec.id);
      next[id] = rec.obj;
      recOf.set(rec.obj, { rec, kind });
      // LoomWeave 列表里显示的名字
      rec.obj.name = rec.name || rec.obj.name || id;
    };
    state.placed.forEach((r) => add(r, 'placed'));
    state.lights.forEach((r) => add(r, 'light'));
    state.scenery.forEach((r) => add(r, 'scenery'));

    // 原地更新（保持 objects 引用不变，LoomWeave 持有的是同一个对象）
    for (const k of Object.keys(objects)) if (!(k in next)) delete objects[k];
    for (const k of Object.keys(next)) objects[k] = next[k];
    return Object.keys(objects).length;
  }

  // 把 LoomWeave（或任何外部代码）直接写到 Object3D 上的变换回写进 rec。
  // 只回写「真的变了」的字段，避免每帧都触发 markDirty。
  function writeBackTransforms() {
    let changed = false;
    recOf.forEach(({ rec, kind }) => {
      const o = rec.obj;
      if (!o) return;
      if (kind === 'light') {
        // 光源记录用 x/y/z + rotY/rotX（面光源有朝向），与 readLightFromObject 保持一致
        if (diff(rec.x, o.position.x)) { rec.x = o.position.x; changed = true; }
        if (diff(rec.y, o.position.y)) { rec.y = o.position.y; changed = true; }
        if (diff(rec.z, o.position.z)) { rec.z = o.position.z; changed = true; }
        if (diff(rec.rotY, o.rotation.y)) { rec.rotY = o.rotation.y; changed = true; }
        if (rec.type === 'area' && diff(rec.rotX, o.rotation.x)) { rec.rotX = o.rotation.x; changed = true; }
        return;
      }
      if (rec.kind === 'window') {
        if (diff(rec.x, o.position.x)) { rec.x = o.position.x; changed = true; }
        if (diff(rec.y, o.position.y)) { rec.y = o.position.y; changed = true; }
        if (diff(rec.z, o.position.z)) { rec.z = o.position.z; changed = true; }
        if (diff(rec.rotX, o.rotation.x)) { rec.rotX = o.rotation.x; changed = true; }
        if (diff(rec.rotY, o.rotation.y)) { rec.rotY = o.rotation.y; changed = true; }
        if (diff(rec.rotZ, o.rotation.z)) { rec.rotZ = o.rotation.z; changed = true; }
        return;
      }
      if (diff(rec.x, o.position.x)) { rec.x = o.position.x; changed = true; }
      if (diff(rec.y, o.position.y)) { rec.y = o.position.y; changed = true; }
      if (diff(rec.z, o.position.z)) { rec.z = o.position.z; changed = true; }
      if (diff(rec.rotY, o.rotation.y)) { rec.rotY = o.rotation.y; changed = true; }
      const s = rec.scale || (rec.scale = { x: 1, y: 1, z: 1 });
      if (diff(s.x, o.scale.x) || diff(s.y, o.scale.y) || diff(s.z, o.scale.z)) {
        s.x = o.scale.x; s.y = o.scale.y; s.z = o.scale.z;
        changed = true;
      }
    });
    if (changed) {
      // 走编辑器自己的「有未保存变更」提示；不调 applyPlTransform，避免把刚写进去的变换又覆盖一遍。
      if (typeof markDirty === 'function') markDirty();
      if (state.selected && typeof syncPropsUI === 'function') syncPropsUI();
    }
  }

  // 屏幕坐标 -> 对象 id。LoomWeave 点选时调用，返回 'p12' / 'l7' 这样的 id。
  function raycast(x, y) {
    const el = renderer && renderer.domElement;
    const w = el ? el.clientWidth : window.innerWidth;
    const h = el ? el.clientHeight : window.innerHeight;
    const r = el ? el.getBoundingClientRect() : { left: 0, top: 0 };
    const ndc = new THREE.Vector2(((x - r.left) / w) * 2 - 1, -((y - r.top) / h) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, camera);
    const roots = [];
    recOf.forEach(({ rec }) => { if (rec.obj) roots.push(rec.obj); });
    const hits = rc.intersectObjects(roots, true);
    for (const hit of hits) {
      let n = hit.object;
      while (n) {
        const found = recOf.get(n);
        if (found) return objId(found.kind, found.rec.id);
        n = n.parent;
      }
    }
    return null;
  }

  function tick() {
    // 记录数变了才重建表（restore() 逐条 push，比对长度足够）
    const n = state.placed.length + state.lights.length + state.scenery.length;
    if (n !== tick._n) { tick._n = n; syncObjects(); }
    writeBackTransforms();
    requestAnimationFrame(tick);
  }

  // 首次挂载：先交出已有的对象表，LoomWeave 立刻能连上；记录随后异步到达时自动补进表里。
  syncObjects();
  tick._n = state.placed.length + state.lights.length + state.scenery.length;
  window.mountLoomWeave({ mode: '3d', scene, camera, renderer, objects, raycast, THREE });

  requestAnimationFrame(tick);

  return {
    objects,
    syncObjects,
    raycast,
    dispose() { /* 预览页随 BrowserView 销毁，无需手动清理 */ },
  };
}
