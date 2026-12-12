// 守卫：跨物件批合并（re-enabled 2026-12-12）必须满足
//  ① 真正减少 draw call（相同材质+同空间格的多件并成一批）
//  ② __batchable=false 的 holder（交互 builtin / complex 碰撞）绝不被搬走
//  ③ 三角形总数守恒、世界包围盒守恒（几何没被挪位/翻面）
//  ④ ?batch=0 能关掉
import * as THREE from 'three';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('OK  ' + m); } else { fail++; console.log('FAIL ' + m); } };

const src = readFileSync(new URL('../src/world/EditorBuildings.js', import.meta.url), 'utf8');
ok(/ENABLE_BATCH_MERGE = true/.test(src), '批合并默认开启');
ok(/get\('batch'\) === '0'\) ENABLE_BATCH_MERGE = false/.test(src), '?batch=0 A/B 开关存在');
ok(/await whenEditorLoadsSettled\(\)/.test(src.slice(src.indexOf('export async function optimizeEditorScene'))),
  'optimizeEditorScene 等所有加载完成后才合并（碰撞烘焙先完成）');

// 动态 import 拿真函数（需要 window.location 在 node 里不存在 → 走默认开）
const { mergeSceneBatches } = await import('../src/world/EditorBuildings.js');

function makeHolder(name, x, batchable) {
  const h = new THREE.Group();
  h.name = name;
  h.position.set(x, 0, 0);
  h.userData.__batchable = batchable;
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x889900 }));
  mesh.name = name + '-mesh';
  h.add(mesh);
  return h;
}
function bboxOf(scene) {
  const b = new THREE.Box3();
  scene.updateMatrixWorld(true);
  scene.traverse((o) => { if (o.isMesh) b.expandByObject(o); });
  return b;
}
function meshesOf(scene) {
  let n = 0;
  scene.traverse((o) => { if (o.isMesh) n++; });
  return n;
}
function trisOf(scene) {
  let t = 0;
  scene.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    t += o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3;
  });
  return t;
}

const scene = new THREE.Scene();
const holders = [];
for (let i = 0; i < 8; i++) {
  const h = makeHolder('wall' + i, i * 2, true);
  scene.add(h); holders.push(h);
}
// 两类不可合并：交互 builtin + complex 碰撞
const toy = makeHolder('builtin:trashbin', 40, false);
const complex = makeHolder('complex-building', 45, false);
scene.add(toy); scene.add(complex); holders.push(toy, complex);

// 追加 4 个不同几何布局但同材质的物件：验证属性归一化能把它们也合并
for (let i = 0; i < 4; i++) {
  const h = new THREE.Group(); h.name = 'shape' + i; h.position.set(100 + i * 2, 0, 0); h.userData.__batchable = true;
  const geo = i % 2 ? new THREE.SphereGeometry(0.7, 8, 6) : new THREE.BoxGeometry(1.2, 1.2, 1.2);
  geo.setAttribute('uv2', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
  h.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x889900 })));
  scene.add(h); holders.push(h);
}
const bb0 = bboxOf(scene), m0 = meshesOf(scene), t0 = trisOf(scene);
const st = mergeSceneBatches(scene, holders);
ok(st.batches > 0 && st.after < st.before, 'draw call 下降（' + st.before + ' → ' + st.after + '，' + st.batches + ' 批）');
ok(st.after <= 3, '不同几何布局（Box/Sphere+uv2）被归一化合并（剩 ' + st.after + ' 网格）');
ok(meshesOf(scene) < m0, '场景网格数下降 ' + m0 + ' → ' + meshesOf(scene));
ok(trisOf(scene) === t0, '三角形总数守恒（' + t0 + '）');
const bb1 = bboxOf(scene);
ok(bb0.min.distanceTo(bb1.min) < 1e-4 && bb0.max.distanceTo(bb1.max) < 1e-4, '世界包围盒守恒');
ok(toy.parent === scene && toy.children.some((o) => o.isMesh), '交互 builtin 未被搬走且仍有网格');
ok(complex.parent === scene && complex.children.some((o) => o.isMesh), 'complex 碰撞物件未被搬走且仍有网格');

console.log('结果: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
