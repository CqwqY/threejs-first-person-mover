// 渗透测试：unlit树昼夜亮度同步 + 进网音效静默降级，真实执行。
import * as THREE from 'three';
let pass=0,fail=0;
const ok=(c,n)=>{ if(c){pass++;console.log('  OK  '+n);} else {fail++;console.error('  FAIL '+n);} };

const { registerUnlitTrees, setUnlitTreeBrightness } = await import('../src/world/AssetLoader.js');

console.log('== unlit 树昼夜亮度 ==');
function mkTree(color=0xffffff){
  const scene=new THREE.Scene();
  const mat=new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide,transparent:true,opacity:0.9,alphaTest:0.5});
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),mat); // 故意无 NORMAL（模拟贴图树GLB）
  scene.add(mesh);
  return {scene,mesh,mat};
}
const t=mkTree();
ok(registerUnlitTrees({scene:t.scene},'tree-17_spruce.glb')===1,'登记 1 个 unlit 树材质');
ok(t.mesh.material.isMeshBasicMaterial===true,'保持 Basic（无 NORMAL 不能转 PBR，否则全黑）');
ok(t.mesh.material.side===THREE.DoubleSide,'保留双面（树叶背面不消失）');
ok(t.mesh.material.transparent===true && Math.abs(t.mesh.material.opacity-0.9)<1e-6,'保留透明/透明度');
ok(Math.abs(t.mesh.material.alphaTest-0.5)<1e-6,'保留 alphaTest（树叶镂空）');
// 亮度调节
setUnlitTreeBrightness(1);
ok(t.mesh.material.color.r===1,'白天 k=1 恢复原色');
setUnlitTreeBrightness(0.42);
ok(Math.abs(t.mesh.material.color.r-0.42)<1e-6,'夜里 k=0.42 变暗但非全黑');
setUnlitTreeBrightness(1);
ok(Math.abs(t.mesh.material.color.r-1)<1e-6,'反复调节可恢复（基准色未被污染）');
// 非纯白基准色
const t2=mkTree(0xcc8800);
const baseR=t2.mesh.material.color.r; // three 内部是 linear，不能用 sRGB 值直接比
registerUnlitTrees({scene:t2.scene},'贴图树-02-山毛榉.glb');
setUnlitTreeBrightness(0.5);
ok(Math.abs(t2.mesh.material.color.r-baseR*0.5)<1e-4,'非白基准色按比例调暗');
setUnlitTreeBrightness(1);
ok(Math.abs(t2.mesh.material.color.r-baseR)<1e-4,'非白基准色可恢复');
// 共享材质只登记一次
const tm=new THREE.MeshBasicMaterial(); const s=new THREE.Scene();
s.add(new THREE.Mesh(new THREE.BoxGeometry(),tm),new THREE.Mesh(new THREE.BoxGeometry(),tm));
ok(registerUnlitTrees({scene:s},'tree.glb')===1,'共享材质只登记一次');
// 非树不登记
const t3=mkTree();
ok(registerUnlitTrees({scene:t3.scene},'effect-fire.glb')===0,'非树模型不登记（避免改坏特效）');
ok(registerUnlitTrees({},'tree.glb')===0,'空 gltf 不崩');
// 无 NORMAL 的真实场景：Basic 材质不需要法线就能渲染（验证没被改成 Standard）
ok(!t.mesh.material.isMeshStandardMaterial,'没改成 Standard（无 NORMAL 时会全黑）');

console.log('\n== 进网音效静默降级 ==');
globalThis.window={};
const { playNetSwish } = await import('../src/audio/Sfx.js');
let threw=false; try{ playNetSwish(); }catch(e){ threw=true; }
ok(!threw,'无 WebAudio 环境调用不抛错（静默降级）');

console.log('\n结果: '+pass+' pass, '+fail+' fail');
if(fail) process.exit(1);
