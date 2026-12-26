// 编译期光循环等价优化（P1a + P1b，数值逐位等价，不改画面）
//
// P1a｜LTC 采样提到面光循环外
//   r187 的 RE_Direct_RectArea_Physical 每个面光都重新算一遍 LTC_Uv(normal, viewDir, roughness)
//   并采一次 ltc_1 / ltc_2。这三个输入只跟材质（roughness）和几何（normal / viewDir）有关，
//   与具体哪盏面光无关 —— 3 盏灯时同一组 uv / t1 / t2 被重复计算并采集 3 遍。
//   ⇒ 循环外算一次，循环内作为参数传入（函数体只改签名 + 变量来源，公式一字不动）。
//
// P1b｜零贡献点光/聚光早退
//   getPointLightInfo / getSpotLightInfo 已按距离衰减把颜色乘到 0 并置 directLight.visible = false，
//   但循环里 RE_Direct 原先无条件调用。包进 if ( directLight.visible ) 后零贡献光跳过整段 BRDF。
//   方向光/太阳可见性恒 true，统一包裹不影响结果。
//   （面光"四角全在背面"早退没做：本机 E3 实测只关 3 盏面光 18.2 -> 18.3fps，LTC 总成本 ≈ 0，
//    再加每像素 4 次点积只会净亏 ALU。）
//
// 实现方式：直接改写 THREE.ShaderChunk（全局、编译前一次性）。
//   ⇒ 不需要给材质挂 onBeforeCompile，也就没有 customProgramCacheKey 串味问题；
//   ⇒ 任何锚点与预期不符（three 升级改了 chunk 文本）就整体放弃并 warn，绝不半改。
//   ⇒ URL 加 ?shaderopt=0 可整块关闭做 A/B。
import * as THREE from 'three';

const SIG_OLD =
  'void RE_Direct_RectArea_Physical( const in RectAreaLight rectAreaLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {';
const SIG_NEW =
  'void RE_Direct_RectArea_Physical( const in RectAreaLight rectAreaLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight, const in vec2 ltcUV, const in vec4 ltcT1, const in vec4 ltcT2 ) {';

const LTC_OLD =
  '\t\tvec2 uv = LTC_Uv( normal, viewDir, roughness );\n\t\tvec4 t1 = texture2D( ltc_1, uv );\n\t\tvec4 t2 = texture2D( ltc_2, uv );';
const LTC_NEW =
  '\t\t// P1a：uv/t1/t2 已由调用方在面光循环外算好（与具体面光无关）\n' +
  '\t\tvec2 uv = ltcUV;\n\t\tvec4 t1 = ltcT1;\n\t\tvec4 t2 = ltcT2;';

const RECT_OLD =
  '#if ( NUM_RECT_AREA_LIGHTS > 0 ) && defined( RE_Direct_RectArea )\n' +
  '\tRectAreaLight rectAreaLight;\n' +
  '\t#pragma unroll_loop_start\n' +
  '\tfor ( int i = 0; i < NUM_RECT_AREA_LIGHTS; i ++ ) {\n' +
  '\t\trectAreaLight = rectAreaLights[ i ];\n' +
  '\t\tRE_Direct_RectArea( rectAreaLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );\n' +
  '\t}\n' +
  '\t#pragma unroll_loop_end\n' +
  '#endif\n';
const RECT_NEW =
  '#if ( NUM_RECT_AREA_LIGHTS > 0 ) && defined( RE_Direct_RectArea )\n' +
  '\tRectAreaLight rectAreaLight;\n\n' +
  '\t// P1a：3 盏面光共用同一组 LTC 参数（只依赖 normal / viewDir / roughness）\n' +
  '\tvec2 ltcUV = LTC_Uv( geometryNormal, geometryViewDir, material.roughness );\n' +
  '\tvec4 ltcT1 = texture2D( ltc_1, ltcUV );\n' +
  '\tvec4 ltcT2 = texture2D( ltc_2, ltcUV );\n\n' +
  '\t#pragma unroll_loop_start\n' +
  '\tfor ( int i = 0; i < NUM_RECT_AREA_LIGHTS; i ++ ) {\n' +
  '\t\trectAreaLight = rectAreaLights[ i ];\n' +
  '\t\tRE_Direct_RectArea( rectAreaLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight, ltcUV, ltcT1, ltcT2 );\n' +
  '\t}\n' +
  '\t#pragma unroll_loop_end\n' +
  '#endif\n';

const DIRECT_OLD =
  '\t\tRE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
const DIRECT_NEW =
  '\t\t// P1b：零贡献光（distance 衰减归零 / 聚光锥外）跳过整段 BRDF\n' +
  '\t\tif ( directLight.visible ) {\n' +
  '\t\t\tRE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );\n' +
  '\t\t}';

let _state = 'idle';   // 'idle' | 'on' | 'off' | 'failed'

/**
 * 安装光循环优化（幂等）。必须在任何材质首次编译之前调用。
 * @returns {'on'|'off'|'failed'|'already'}
 */
export function installLightLoopOpts() {
  if (_state !== 'idle') return _state === 'on' ? 'already' : _state;
  let enabled = true;
  try {
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('shaderopt') === '0') enabled = false;
  } catch (e) { /* ignore */ }
  if (!enabled) { _state = 'off'; return _state; }

  const C = THREE.ShaderChunk;
  if (!C || typeof C.lights_physical_pars_fragment !== 'string' || typeof C.lights_fragment_begin !== 'string') {
    console.warn('[shaderopt] 找不到 lights chunk，跳过光循环优化');
    _state = 'failed';
    return _state;
  }

  let pars = C.lights_physical_pars_fragment;
  let begin = C.lights_fragment_begin;
  const count = (s, sub) => s.split(sub).length - 1;

  if (count(pars, SIG_OLD) !== 1 || count(pars, LTC_OLD) !== 1) {
    console.warn('[shaderopt] lights_physical_pars_fragment 锚点不匹配（three 版本变了？），跳过');
    _state = 'failed';
    return _state;
  }
  if (count(begin, RECT_OLD) !== 1) {
    console.warn('[shaderopt] 面光循环锚点不匹配（three 版本变了？），跳过');
    _state = 'failed';
    return _state;
  }
  const directCount = count(begin, DIRECT_OLD);
  if (directCount < 1) {
    console.warn('[shaderopt] RE_Direct 调用锚点不匹配，跳过');
    _state = 'failed';
    return _state;
  }

  pars = pars.replace(SIG_OLD, SIG_NEW).replace(LTC_OLD, LTC_NEW);
  begin = begin.replace(RECT_OLD, RECT_NEW).split(DIRECT_OLD).join(DIRECT_NEW);

  C.lights_physical_pars_fragment = pars;
  C.lights_fragment_begin = begin;
  _state = 'on';
  return _state;
}

export function isLightLoopOptOn() {
  return _state === 'on';
}
