// 守卫：GLB 绘制优化必须满足
//  ① 所有被设成单面的网格，其几何必须闭合（零误伤——墙/地板不能消失）
//  ② 未使用材质已清除、材质引用有效
//  ③ 不碰 KHR_materials_unlit（无 NORMAL 的树，转单面会黑）
//  ④ 材质数显著下降（防止优化未生效就交付）
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { geometryEdgeStats } from '../src/world/BackfaceCull.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('OK  ' + m); } else { fail++; console.log('FAIL ' + m); } };
globalThis.document = globalThis.document || { createElementNS: () => ({ getContext: () => null }), createElement: () => ({ getContext: () => null }) };
globalThis.self = globalThis;

const names = [
  'import-1789968389055-zhaji.glb', 'import-1790908774172-111.glb',
  'import-1790933386381-___.glb', 'import-1791188164505-school-hall.glb',
];
let totalMats = 0;
for (const name of names) {
  const p = path.resolve('E:/玩法/fp-relay/data/assets', name);
  if (!fs.existsSync(p)) { ok(false, name + ' 缺失'); continue; }
  const buf = fs.readFileSync(p);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const gltf = await new Promise((res, rej) => new GLTFLoader().parse(ab, '', res, rej));
  const mats = new Set();
  let singleOpen = 0, unlitTouched = 0, badRef = 0, meshes = 0;
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    meshes++;
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!m) return;
    mats.add(m);
    if (m.isMeshBasicMaterial && m.side === THREE.FrontSide) unlitTouched++;
    if (m.side === THREE.FrontSide && o.geometry?.attributes?.position) {
      const st = geometryEdgeStats(o.geometry);
      if (st.tris >= 2 && st.ratio < 0.9) singleOpen++;
    }
  });
  // 源码 JSON 里未使用材质检查
  const len = buf.readUInt32LE(12);
  const j = JSON.parse(buf.toString('utf8', 20, 20 + len));
  const used = new Set();
  for (const mesh of j.meshes || []) for (const pr of mesh.primitives || []) {
    if (pr.material !== undefined) { used.add(pr.material); if (pr.material >= (j.materials || []).length) badRef++; }
  }
  totalMats += (j.materials || []).length;
  ok(singleOpen === 0, name + ' 零误伤：单面网格全闭合（误判 ' + singleOpen + '）');
  ok(badRef === 0, name + ' 材质引用有效');
  ok((j.materials || []).length === used.size, name + ' 无未使用材质残留');
  console.log('   ' + name + ': meshes=' + meshes + ' mats=' + mats.size + ' singleOpen=' + singleOpen);
}
ok(totalMats < 120, '材质总数大幅下降（当前 ' + totalMats + '，原 403）');
const src = fs.readFileSync('E:/玩法/fp-relay/tools/optimize-glb-draw.mjs', 'utf8');
ok(/KHR_materials_unlit/.test(src) && /unlit\.has\(i\)/.test(src), 'unlit 材质不参与合并/剔除');
ok(/copyFileSync\(file, file \+ '\.bak-drawopt'\)/.test(src), 'apply 前自动备份');

console.log('结果: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
