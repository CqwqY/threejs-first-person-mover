// 守卫：远处 LOD 哑光材质 Lambert 降级
//  ① 只降 metalness=0 且无 normal/金属粗糙度贴图的 Standard，金属体绝不降
//  ② 关键属性（map/color/alpha/side/emissive/lightMap/envMap）全部保真
//  ③ ?lodmat=0 能整块关掉
//  ④ 关闭后恢复 Standard 副本
import * as THREE from 'three';
import { Game } from '../src/core/Game.js';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('OK  ' + m); } else { fail++; console.log('FAIL ' + m); } };
const g = Object.create(Game.prototype);
g._cheapCache = new Map();

const matte = new THREE.MeshStandardMaterial({ color: 0x8899aa, metalness: 0, roughness: 1, side: THREE.DoubleSide, emissive: 0x102030 });
const metal = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.8 });
const normalMapped = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0 });
normalMapped.normalMap = new THREE.Texture();

g._lodMatOn = true;
const cheapMatte = g._lodCheap(matte);
ok(cheapMatte.isMeshLambertMaterial === true, '哑光材质降为 Lambert');
ok(cheapMatte.color.getHex() === matte.color.getHex(), 'color 保真');
ok(cheapMatte.side === THREE.DoubleSide, 'side 保真');
ok(cheapMatte.emissive.getHex() === matte.emissive.getHex(), 'emissive 保真');
ok(cheapMatte.receiveShadow === false, '廉价副本关闭阴影采样');
const cheapMetal = g._lodCheap(metal);
ok(cheapMetal.isMeshStandardMaterial === true, '金属材质保持 Standard');
const cheapNormal = g._lodCheap(normalMapped);
ok(cheapNormal.isMeshStandardMaterial === true, '法线贴图材质保持 Standard');

g._lodMatOn = false;
g._cheapCache.clear();
const offMatte = g._lodCheap(matte);
ok(offMatte.isMeshStandardMaterial === true, '开关关闭后恢复 Standard 副本');
g._lodMatOn = true;
g._cheapCache.clear();

const src = readFileSync(new URL('../src/core/Game.js', import.meta.url), 'utf8');
ok(/URLSearchParams\(location\.search\)\.get\('lodmat'\) === '0'/.test(src), 'URL ?lodmat=0 A/B 开关存在');
ok(/canLambert/.test(src) && /new THREE\.MeshLambertMaterial/.test(src), 'Lambert 分支存在');
ok(/!base\.normalMap && !base\.metalnessMap && !base\.roughnessMap/.test(src), '法线/金属/粗糙度贴图材质被排除');

console.log('结果: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
