// 渗透测试：unlit树材质转受光 + 进网音效静默降级，真实执行。
import * as THREE from 'three';
let pass=0,fail=0;
const ok=(c,n)=>{ if(c){pass++;console.log('  OK  '+n);} else {fail++;console.error('  FAIL '+n);} };

const { convertUnlitToLit } = await import('../src/world/AssetLoader.js');

console.log('== 树 unlit → 受光 ==');
function mkTree(){
  const scene=new THREE.Scene();
  const mat=new THREE.MeshBasicMaterial({color:0x228b22,side:THREE.DoubleSide,transparent:true,opacity:0.9,alphaTest:0.5});
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),mat);
  scene.add(mesh);
  return {scene,mesh,mat};
}
// 树模型：应转换
const t=mkTree();
const n=convertUnlitToLit({scene:t.scene},'tree-17_spruce.glb');
ok(n===1,'转换了 1 个 unlit 材质');
ok(t.mesh.material.isMeshStandardMaterial===true,'MeshBasicMaterial → MeshStandardMaterial');
ok(!t.mesh.material.isMeshBasicMaterial,'不再是 Basic（会随光照变暗）');
ok(t.mesh.material.map===null && t.mesh.material.roughness===1,'新材质参数合理');
ok(t.mesh.material.side===THREE.DoubleSide,'保留双面（树叶背面不消失）');
ok(t.mesh.material.transparent===true && Math.abs(t.mesh.material.opacity-0.9)<1e-6,'保留透明/透明度');
ok(Math.abs(t.mesh.material.alphaTest-0.5)<1e-6,'保留 alphaTest（树叶镂空）');
// 共享材质复用
const t2=mkTree(); const shared=t2.mat;
const s2=new THREE.Scene(); s2.add(new THREE.Mesh(new THREE.BoxGeometry(),shared),new THREE.Mesh(new THREE.BoxGeometry(),shared));
ok(convertUnlitToLit({scene:s2},'贴图树-17-云杉.glb')===1,'共享材质只转一次（中文名也识别）');
const ms=[]; s2.traverse(o=>{if(o.isMesh)ms.push(o.material)});
ok(ms[0]===ms[1],'两个网格复用同一个新材质');
// 非树模型：不转换
const t3=mkTree();
ok(convertUnlitToLit({scene:t3.scene},'effect-fire.glb')===0,'非树模型不转换（避免改坏故意unlit的特效）');
ok(t3.mesh.material.isMeshBasicMaterial,'非树材质保持 Basic');
// 无scene：不崩
ok(convertUnlitToLit({},'tree.glb')===0,'空 gltf 不崩');

console.log('\n== 进网音效静默降级 ==');
// mock: 无AudioContext → playNetSwish 不抛错
globalThis.window={};
const { playNetSwish } = await import('../src/audio/Sfx.js');
let threw=false;
try{ playNetSwish(); }catch(e){ threw=true; }
ok(!threw,'无 WebAudio 环境调用不抛错（静默降级）');

console.log('\n结果: '+pass+' pass, '+fail+' fail');
if(fail) process.exit(1);
