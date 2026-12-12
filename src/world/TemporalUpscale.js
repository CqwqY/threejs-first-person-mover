// 职责：WebGL2 下的「时域超分」(TSR, Temporal Super Resolution)。
//
// 为什么这不是上一版那个「降分辨率 + 单 pass 锐化」：
//   单 pass 只能把已有的低分辨率像素插值放大，信息量永远只有 1 帧 1 样本，
//   所以边缘糊、细线闪、斜边爬楼梯。DLSS / FSR2 / UE TSR 的画质来自**多帧重建**：
//     ① 每帧把投影矩阵偏移一个亚像素抖动（Halton 2,3），让每帧采样位置不同；
//     ② 静态场景在 8~32 帧内相当于被超采样，把这些样本按 jitter 相位汇到显示像素网格；
//     ③ 用深度把当前像素反投影回世界，再用上一帧 VP 找到它在历史图里的位置（reprojection）；
//     ④ 历史色做 YCoCg 方差裁剪 + 深度 disocclusion 权重，压住鬼影；
//     ⑤ 末尾 RCAS/CAS 锐化找回细节。
//   AI 网络（DLSS 4.5 的二代 Transformer）只是「重建器」的一种实现，需要 Tensor Core FP8/FP4
//   + DX12/Vulkan + Streamline；WebGL2 无法调用。但上面 ①~⑤ 是纯 shader，能在老卡上跑，
//   得到的就是 DLSS 那类「低分辨率看起来接近甚至好于原生」的效果。
//
// 功耗控制（本项目实测：像素着色占 89%，唯一有效杠杆是降分辨率）：
//   · 主场景仍渲在低分辨率 RT（0.5× 时像素量 1/4）；
//   · 历史累积跑在显示分辨率，但每帧只多 1 趟全屏 pass（Lanczos 权重走 256×1 LUT，
//     不在片元里算 sin）；原来的锐化 pass 变成「读历史图 + 8 邻域自适应锐化」，数量不变；
//   · ⚠ TSR 路径的 RT 强制 HalfFloat（Config.TSR_HDR_RT）：8bit 存线性色时 1/255 的
//     量化步长与相邻 jitter 相位的色差同量级，历史里根本存不进新信息 —— 这是
//     「开了 TSR 却看不出提升」的主因之一。单 pass CAS 路径仍可用 8bit 省带宽；
//   · 无 velocity buffer（要重渲整场景，老卡不划算）→ 相机运动靠深度重投影，
//     动态人物/球靠颜色方差裁剪与深度差异快速降权，而不是额外渲染一趟。
//   · 低分辨率会让 GPU 自动选更粗的 mip 层，纹理细节在采样瞬间就丢了；
//     Game 侧另行注入负 LOD bias（MipBias.js），这一步时域重建补不回来。
//
// 失败/降级：任何一步抛错或能力不足 → failed=true，Game 永久退回单 pass CAS，并出声 warn，
//   绝不静默半黑屏。kill-switch：Config.TSR_ENABLED=0 或 URL ?tsr=0。
import * as THREE from 'three';
import { Config } from '../config.js';

// Halton 低差异序列：抖动相位必须均匀铺满像素，随机序列会留下成片噪点。
function halton(index, base) {
  let f = 1;
  let r = 0;
  let i = index;
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

// Lanczos(a=2) 核：只在生成 LUT 时用一次，运行时由 tLut 查表。
function lanczos2(x) {
  const ax = Math.abs(x);
  if (ax < 1e-5) return 1;
  if (ax >= 2) return 0;
  const p = Math.PI * x;
  return 2 * Math.sin(p) * Math.sin(p / 2) / (p * p);
}

const VERT = [
  'varying vec2 vUv;',
  'void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
].join('\n');

const FRAG = [
  'uniform sampler2D tColor;',
  'uniform sampler2D tDepth;',
  'uniform sampler2D tHistory;',
  'uniform sampler2D tLut;',
  'uniform vec2 uRenderSize;',
  'uniform vec2 uInvRenderSize;',
  'uniform vec2 uJitter;',
  'uniform mat4 uInvVP;',
  'uniform mat4 uPrevVP;',
  'uniform float uHistoryValid;',
  'uniform float uFeedback;',
  'uniform float uHistoryMax;',
  'uniform float uHistoryMin;',
  'uniform float uVarGamma;',
  'uniform float uNear;',
  'uniform float uFar;',
  'varying vec2 vUv;',
  '',
  'float lanczos2(float d) {',
  '  float t = clamp(abs(d) * 0.5, 0.0, 1.0);',
  '  return max(texture2D(tLut, vec2(t, 0.5)).r * 1.25 - 0.25, 0.0);',
  '}',
  'vec3 toYCoCg(vec3 c) {',
  '  return vec3(dot(c, vec3(0.25, 0.5, 0.25)), 0.5 * (c.r - c.b), dot(c, vec3(-0.25, 0.5, -0.25)));',
  '}',
  'vec3 toRGB(vec3 y) {',
  '  return vec3(y.x + y.y - y.z, y.x + y.z, y.x - y.y - y.z);',
  '}',
  '',
  'void main() {',
  '  // 本帧渲染样本 i 在显示网格中的位置 = (i + 0.5 + jitter) / scale。',
  '  // 反解出显示像素对应的渲染像素坐标；投影矩阵那侧改的是 e[8]/e[9]，符号与这里一致。',
  '  vec2 src = vUv * uRenderSize - 0.5 - uJitter;',
  '  vec2 base = floor(src);',
  '  vec2 f = src - base;',
  '  float wx0 = lanczos2(f.x + 0.5);',
  '  float wx1 = lanczos2(f.x - 0.5);',
  '  float wx2 = lanczos2(f.x - 1.5);',
  '  float wy0 = lanczos2(f.y + 0.5);',
  '  float wy1 = lanczos2(f.y - 0.5);',
  '  float wy2 = lanczos2(f.y - 1.5);',
  '  vec2 centerUv = clamp((base + 0.5) * uInvRenderSize, uInvRenderSize * 0.5, 1.0 - uInvRenderSize * 0.5);',
  '  float centerD = texture2D(tDepth, centerUv).r;',
  '',
  '  vec3 acc = vec3(0.0);',
  '  float wsum = 0.0;',
  '  vec3 mn = vec3(1e6), mx = vec3(-1e6);',
  '  vec3 sumY = vec3(0.0), sumY2 = vec3(0.0);',
  '  for (int j = 0; j < 3; j++) {',
  '    for (int i = 0; i < 3; i++) {',
  '      float wi = (i == 0) ? wx0 : ((i == 1) ? wx1 : wx2);',
  '      float wj = (j == 0) ? wy0 : ((j == 1) ? wy1 : wy2);',
  '      vec2 q = base + vec2(float(i) - 1.0, float(j) - 1.0) + 0.5;',
  '      vec2 uv = clamp(q * uInvRenderSize, uInvRenderSize * 0.5, 1.0 - uInvRenderSize * 0.5);',
  '      vec3 c = texture2D(tColor, uv).rgb;',
  '      float w = max(wi * wj, 0.0);',
  '      acc += c * w;',
  '      wsum += w;',
  '      mn = min(mn, c);',
  '      mx = max(mx, c);',
  '      vec3 y = toYCoCg(c);',
  '      sumY += y;',
  '      sumY2 += y * y;',
  '    }',
  '  }',
  '  vec3 cur = (wsum > 1e-5) ? (acc / wsum) : texture2D(tColor, centerUv).rgb;',
  '  cur = clamp(cur, mn, mx); // anti-ringing：Lanczos 负瓣不允许越过邻域极值',
  '',
  '  // 线性视深 + sqrt 编码：8bit alpha 也能分辨近处 (1m/500m 直接存会被量化成 0)',
  '  float linZ = (uNear * uFar) / max(uFar - (uFar - uNear) * centerD, 1e-4);',
  '  float curA = sqrt(clamp(linZ / uFar, 0.0, 1.0));',
  '',
  '  // 第一帧 / 重投影落到屏幕外 / 相机瞬移：完全不碰未初始化的历史图，',
  '  // 否则 0 * NaN 还是 NaN，整屏会花（记忆里那条 NaN 静默失效）。',
  '  // clip.xy 必须用「显示像素」的 NDC：重投影出来的是显示分辨率历史图上的 uv。',
  '  // 若误用渲染像素中心 centerUv，静止画面 puv 会被量化到低分辨率网格（最多差 1 个显示像素），',
  '  // 历史每天被平移一次 → 越积越糊。深度仍取最近渲染像素，误差只在边缘，属保守。',
  '  vec4 clip = vec4(vUv * 2.0 - 1.0, centerD * 2.0 - 1.0, 1.0);',
  '  vec4 wp = uInvVP * clip;',
  '  wp /= wp.w;',
  '  vec4 pc = uPrevVP * vec4(wp.xyz, 1.0);',
  '  float behind = step(1e-4, pc.w);',
  '  vec2 puv = pc.xy / max(pc.w, 1e-4) * 0.5 + 0.5;',
  '  // 深度为 1 = 没写入几何（天空/背景）。它们跟随相机、没有真实距离，',
  '  // 按 far 平面反投影会在相机平移时算出假视差 → 天空拖影。强制原地累积。',
  '  float isFar = step(0.9999, centerD);',
  '  puv = mix(puv, vUv, isFar);',
  '  float inside = behind * step(0.0, puv.x) * step(puv.x, 1.0) * step(0.0, puv.y) * step(puv.y, 1.0);',
  '  inside = mix(inside, 1.0, isFar);',
  '  if (uHistoryValid < 0.5 || inside < 0.5) {',
  '    gl_FragColor = vec4(cur, curA);',
  '    return;',
  '  }',
  '',
  '  vec4 h = texture2D(tHistory, puv);',
  '  vec3 mu = sumY / 9.0;',
  '  vec3 sigma = sqrt(max(sumY2 / 9.0 - mu * mu, vec3(0.0)));',
  // ⚠⚠ 虚影三宗罪（2026-12-05 实测修复）：
  //   ① 旧版把 mu±γσ 与邻域 min/max 取**并集** → 裁剪范围被放宽，历史里的旧物体颜色
  //      一直能通过 → 动态物体拖尾。FSR2 标准是先 clamp 到当前邻域 AABB，再轻微 σ 收紧。
  //   ② 旧版 colorConf/depthConf 有 0.35/0.4 地板 → 即使完全不匹配仍有 ~13% 历史混入，
  //      这是虚影的直接来源。置信度必须能到 0。
  //   ③ 深度用 sqrt 编码 alpha 比较，远处 curA≈1 → 差异被压扁，远处动态体虚影。
  //      改用线性视深差归一化。
  // 邻域 AABB（YCoCg）：历史颜色先夹进当前 3x3 范围，超出的视为旧帧残影。
  '  vec3 mnY = toYCoCg(mn) - 0.02;',
  '  vec3 mxY = toYCoCg(mx) + 0.02;',
  // variance 收紧：只在方差明确非零时把 AABB 往 mu 收一点，平坦区不收（保留亚像素细节）。
  '  vec3 loY = mix(mnY, max(mnY, mu - uVarGamma * sigma), 0.35);',
  '  vec3 hiY = mix(mxY, min(mxY, mu + uVarGamma * sigma), 0.35);',
  '  vec3 hY = toYCoCg(h.rgb);',
  '  vec3 cY = clamp(hY, loY, hiY); // 历史裁到当前邻域，杜绝跨物体残影',
  '  vec3 histClipped = toRGB(cY);',
  // ⚠⚠ 颜色置信：宽平台 + 窄过渡带，不能全程连续斜坡！
  //   静止时相邻 jitter 相位的 Lanczos 权重不同 → clipDist 小幅波动（细线/边缘尤其）；
  //   连续斜坡 1-clipDist*5.0（从 0 就开始降）会把波动直接变成权重跳变 → **闪烁**。
  //   现在：clipDist<0.12 恒 1（宽平台，稳定累积）；0.12~0.28 才平滑降；
  //   蓝球vs灰墙≈0.4 > 0.28 → 归零（虚影仍根治）。
  '  float clipDist = length(hY - cY);',
  '  float colorConf = 1.0 - smoothstep(0.12, 0.28, clipDist);',
  // ⚠⚠ 深度置信：必须用**硬判定**（step），不能用连续 smoothstep！
  //   静止场景里 jitter 每帧不同 → 深度采样落在不同渲染像素 → linZ 有小波动（斜面尤其）。
  //   连续 smoothstep(0.02,0.12) 会把这个波动直接变成 depthConf 在 0~1 跳 → 混合权重忽大忽小 → **像素闪烁**。
  //   改成：depthDiff<0.12 恒 1（宽平台稳定累积）；0.12~0.30 才下降；>0.30 归零。
  //   同一表面的抖动远小于 12%，遮挡切换（近处挡远处）必然远超 30%。
  '  float linPrev = (uNear * uFar) / max(uFar - (uFar - uNear) * h.a * h.a, 1e-4);',
  '  float depthDiff = abs(linZ - linPrev) / max(linZ, 1.0);',
  '  float depthConf = 1.0 - smoothstep(0.12, 0.30, depthDiff);',
  // uFeedback 由 JS 按累积帧数与相机运动算好（静止几帧就拉到 HISTORY_MAX，
  // 运动时降到 MOTION_FEEDBACK），这里只夹到 [HistoryMin, HistoryMax] 护栏内。
  '  float fb = clamp(uFeedback, uHistoryMin, uHistoryMax);',
  // ⚠ 不要加「邻域方差大就降权」：静止的细线/边缘 sigma 本来就高，
  //   会把需要多帧收敛的细节永久压成单帧 → 反而更糊（和旧版 AABB 取交集同错）。
  //   颜色突变交给 colorConf、几何变化交给 depthConf，两者足够。
  // 天空/背景（depth=1）不累积：它跟随相机旋转，原地累积会把上一帧天空色留在屏幕边缘 → 转头虚影。
  // 天空本身是纯贴图/渐变，没有亚像素细节需要多帧重建，单帧就够清晰。
  '  float bgFade = 1.0 - isFar;',
  // 无置信度地板：任一维度明显不匹配 → 该项归零 → 历史立刻丢弃（虚影根治）。
  // 静止且颜色/深度都一致时 colorConf≈1、depthConf≈1 → 反馈完整保留，超分收益不变。
  '  float a = fb * colorConf * depthConf * bgFade;',
  '  gl_FragColor = vec4(mix(cur, histClipped, a), curA);',
  '}',
].join('\n');

export class TemporalUpscale {
  // WebGL2 才有可靠的 DEPTH_COMPONENT24 深度纹理；WebGL1 一律退回单 pass CAS。
  static supported(renderer) {
    try {
      const gl = renderer && renderer.getContext ? renderer.getContext() : null;
      return !!(gl && renderer.capabilities && renderer.capabilities.isWebGL2);
    } catch (e) {
      console.warn('[TSR] 能力检测失败，退回单 pass 锐化:', e);
      return false;
    }
  }

  constructor(renderer) {
    this.renderer = renderer;
    this.failed = false;
    this.sceneRT = null;       // 主场景低分辨率 RT，带可读 depthTexture
    this.hist = [null, null];  // 显示分辨率历史图，ping-pong
    this.histIdx = 0;          // 指向「下一帧要读」的那张
    this.renderW = 2;
    this.renderH = 2;
    this.displayW = 2;
    this.displayH = 2;
    this._hasHistory = false;
    this._seq = 0;
    this._phases = 8;
    this._accum = 0;            // 连续有效累积帧数（驱动反馈权重快速爬升）
    this._motion = 1;           // 平滑后的相机运动量，0=完全静止，1=明显在动
    this._feedback = Config.TSR_FEEDBACK_MIN || 0.3;
    this._jitterApplied = false;
    this._hasCam = false;

    this._scene = null;
    this._cam = null;
    this._mat = null;
    this._quad = null;
    this._lut = null;

    this._curVP = new THREE.Matrix4();   // 当前帧「未抖动」VP（重投影基准）
    this._prevVP = new THREE.Matrix4();  // 上一帧「未抖动」VP
    this._savedProj = new THREE.Matrix4();
    this._savedProjInv = new THREE.Matrix4();
    this._jitter = new THREE.Vector2();
    this._prevPos = new THREE.Vector3();
    this._prevQuat = new THREE.Quaternion();
    this._tmpPos = new THREE.Vector3();
    this._tmpQuat = new THREE.Quaternion();
  }

  // 历史图（显示分辨率）的当前可读纹理；present pass 拿它做 RCAS。
  get historyTexture() {
    const t = this.hist[this.histIdx];
    return t ? t.texture : null;
  }

  /** 连续有效累积帧数（HUD 诊断用：静止时应稳定涨到 60+）。 */
  get accumFrames() { return this._accum; }

  /** 当前帧历史反馈权重（HUD 诊断用）。 */
  get feedback() { return this._feedback; }

  // 尺寸/格式变化时重建全部 RT 并清历史。调用频率：每帧一次，尺寸没变时是几个整数比较。
  ensure(rw, rh, dw, dh, type) {
    if (this.failed) return false;
    rw = Math.max(2, Math.floor(rw));
    rh = Math.max(2, Math.floor(rh));
    dw = Math.max(2, Math.floor(dw));
    dh = Math.max(2, Math.floor(dh));
    // ⚠ 8bit RT 存的是**线性**色：1/255 ≈ 0.0039 的量化步长，正好和相邻 jitter 相位
    //   之间的颜色差同量级 → 写进历史图时细节被量化抹平，多帧累积等于白做。
    //   TSR 路径（sceneRT + 2 张历史图）一律 HalfFloat；单 pass CAS 路径仍可用 8bit 省带宽。
    if (Config.TSR_HDR_RT) type = THREE.HalfFloatType;
    // ⚠⚠ 分离重建判据（2026-12-12 抽帧修复）：历史图是**显示分辨率**，与内部 render scale 无关。
    //   旧版 scale 每变一档就 _disposeTargets() 重建全部 3 张 RT —— 含 2 张 1920×1080 HalfFloat
    //   历史图（≈33MB 显存分配）= 一次 100ms 巨帧。现在：
    //   · sceneRT 尺寸变（scale 变化）→ 只重建这张小图；历史内容 reset 但不重新分配显存。
    //   · hist 尺寸/类型变（窗口 resize / 画质档切换）→ 才重建历史图。
    const histSame = this.hist[0] && this.hist[1]
      && this.displayW === dw && this.displayH === dh
      && this.hist[0].texture.type === type;
    const sceneSame = this.sceneRT && this.renderW === rw && this.renderH === rh
      && this.sceneRT.texture.type === type;
    if (histSame && sceneSame) return true;
    try {
      if (!histSame) {
        for (let i = 0; i < 2; i++) {
          if (this.hist[i]) { try { this.hist[i].dispose(); } catch (e) {} this.hist[i] = null; }
        }
        this.displayW = dw;
        this.displayH = dh;
        for (let i = 0; i < 2; i++) {
          const rth = new THREE.WebGLRenderTarget(dw, dh, {
            minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
            type, depthBuffer: false, stencilBuffer: false, samples: 0,
          });
          rth.texture.generateMipmaps = false;
          this.hist[i] = rth;
        }
      }
      if (!sceneSame) {
        // ⚠⚠ 必须先单独 dispose depthTexture，再 dispose RT —— WebGLRenderTarget.dispose()
        //   不会自动释放挂上去的 depthTexture。漏掉就是每次 scale 变化泄漏一张 DepthTexture，
        //   显存堆积后表现为间歇性巨帧（用户实测 renderMs 8→29ms）。
        if (this.sceneRT) {
          try { if (this.sceneRT.depthTexture) this.sceneRT.depthTexture.dispose(); } catch (e) {}
          try { this.sceneRT.dispose(); } catch (e) {}
          this.sceneRT = null;
        }
        this.renderW = rw;
        this.renderH = rh;

      const depth = new THREE.DepthTexture(rw, rh, THREE.UnsignedIntType);
      depth.format = THREE.DepthFormat;
      depth.minFilter = THREE.NearestFilter;
      depth.magFilter = THREE.NearestFilter;
      depth.generateMipmaps = false;
      this.sceneRT = new THREE.WebGLRenderTarget(rw, rh, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        type,
        depthTexture: depth,
        depthBuffer: true,
        stencilBuffer: false,
        // MSAA 与 depthTexture 不能共存，且降分辨率时 MSAA 本来就是纯填充开销。
        samples: 0,
      });
      this.sceneRT.texture.generateMipmaps = false;

      } // sceneSame
      this._ensurePass();
      this.reset();
      return true;
    } catch (e) {
      console.warn('[TSR] 渲染目标创建失败，退回单 pass 锐化:', e);
      this.failed = true;
      this._disposeTargets();
      return false;
    }
  }

  _ensurePass() {
    if (this._mat) return;
    const N = 256;
    const data = new Uint8Array(N * 4);
    for (let i = 0; i < N; i++) {
      const v = lanczos2((i / (N - 1)) * 2);
      const enc = Math.round(((Math.max(-0.25, Math.min(1, v)) + 0.25) / 1.25) * 255);
      data[i * 4] = enc;
      data[i * 4 + 1] = enc;
      data[i * 4 + 2] = enc;
      data[i * 4 + 3] = 255;
    }
    this._lut = new THREE.DataTexture(data, N, 1, THREE.RGBAFormat);
    this._lut.minFilter = THREE.LinearFilter;
    this._lut.magFilter = THREE.LinearFilter;
    this._lut.wrapS = THREE.ClampToEdgeWrapping;
    this._lut.wrapT = THREE.ClampToEdgeWrapping;
    this._lut.generateMipmaps = false;
    this._lut.needsUpdate = true;

    this._mat = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: null },
        tDepth: { value: null },
        tHistory: { value: null },
        tLut: { value: this._lut },
        uRenderSize: { value: new THREE.Vector2(this.renderW, this.renderH) },
        uInvRenderSize: { value: new THREE.Vector2(1 / this.renderW, 1 / this.renderH) },
        uJitter: { value: new THREE.Vector2() },
        uInvVP: { value: new THREE.Matrix4() },
        uPrevVP: { value: new THREE.Matrix4() },
        uHistoryValid: { value: 0 },
        uFeedback: { value: this._feedback },
        uHistoryMax: { value: Config.TSR_HISTORY_MAX },
        uHistoryMin: { value: Config.TSR_FEEDBACK_MIN || 0.3 },
        uVarGamma: { value: Config.TSR_VAR_GAMMA },
        uNear: { value: 0.1 },
        uFar: { value: 500 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this._quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this._mat);
    this._quad.frustumCulled = false;
    this._scene = new THREE.Scene();
    this._scene.add(this._quad);
    this._cam = new THREE.Camera();
  }

  // 加载期把 resolve 程序编掉，避免游戏中第一次触发时单帧卡顿。
  precompile(renderer) {
    if (this.failed || !this._scene) return;
    try {
      if (typeof renderer.compile === 'function') renderer.compile(this._scene, this._cam);
    } catch (e) {
      console.warn('[TSR] 预热编译失败（忽略，运行时再编译）:', e);
    }
  }

  // 每帧渲染主场景前调用：记录干净 VP、检测相机跳变、应用亚像素抖动。
  // 返回 Vector2（单位=渲染像素，范围 [-0.5,0.5)）；失败返回 null，调用方退回 CAS。
  beginFrame(camera) {
    if (this.failed || !this.sceneRT) return null;
    try {
      camera.updateMatrixWorld();
      camera.getWorldPosition(this._tmpPos);
      camera.getWorldQuaternion(this._tmpQuat);
      // 相机运动量：位移 0.15m/帧 或转角约 3.6°/帧 视为「明显在动」。
      // 重投影在运动时误差大（双线性采样 + 无 velocity buffer），反馈要降下来防拖影。
      let motion = 1;
      if (this._hasCam) {
        const dist = this._prevPos.distanceTo(this._tmpPos);
        const spin = 1 - Math.abs(this._prevQuat.dot(this._tmpQuat));
        const jump = dist > (Config.TSR_RESET_DIST || 30);
        // dot 是 cos(半角)；0.25 对应约 151 度，正常甩鼠标不会误判。
        const snap = spin > 0.75;
        if (jump || snap) this.reset();
        motion = Math.min(1, dist / 0.15 + spin / 0.002);
      }
      this._prevPos.copy(this._tmpPos);
      this._prevQuat.copy(this._tmpQuat);
      this._hasCam = true;
      // 反馈权重自加速：旧版固定 0.88 → 每帧新样本只占 12%，要 ~30 帧才收敛，
      // 走动一次又清零，玩家根本等不到「变清楚」的那一刻。
      // 现在按累积帧数 n/(n+1) 起步（0.5→0.67→0.75→0.83→…），静止 3~5 帧即见效。
      this._motion = this._motion * 0.5 + motion * 0.5;
      this._accum = Math.min(64, this._accum + 1);
      const ramp = this._accum / (this._accum + 1);
      const stillFb = Math.min(Config.TSR_HISTORY_MAX, Math.max(ramp, 0.5));
      const movFb = Config.TSR_MOTION_FEEDBACK || 0.62;
      this._feedback = Math.max(Config.TSR_FEEDBACK_MIN || 0.3,
        movFb + (stillFb - movFb) * (1 - this._motion));

      // 重投影必须使用「消掉 jitter」的 VP：否则静止画面也会因相位变化被反复重采样，
      // 累积永远收敛不了（等于自己把超采样打散）。
      this._curVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

      const scale = Math.min(1, this.renderW / Math.max(2, this.displayW));
      this._phases = Math.max(8, Math.ceil(8 / Math.max(0.0625, scale * scale)));
      const seq = (this._seq % this._phases) + 1;
      this._seq++;
      let jx = halton(seq, 2) - 0.5;
      let jy = halton(seq, 3) - 0.5;
      // FSR2 要求抖动序列不产生零向量，否则该帧与上一帧完全同相位。
      if (Math.abs(jx) < 1e-4 && Math.abs(jy) < 1e-4) jx = 0.25;

      this._savedProj.copy(camera.projectionMatrix);
      this._savedProjInv.copy(camera.projectionMatrixInverse);
      const e = camera.projectionMatrix.elements;
      // makePerspective 的 e[8]/e[9] 是 NDC 平移量；+2*j/w 等价于内容平移 -j 个渲染像素。
      e[8] += (2 * jx) / this.renderW;
      e[9] += (2 * jy) / this.renderH;
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      this._jitter.set(jx, jy);
      this._jitterApplied = true;
      return this._jitter;
    } catch (e) {
      console.warn('[TSR] 抖动应用失败，退回单 pass 锐化:', e);
      this.failed = true;
      this.endFrame(camera);
      return null;
    }
  }

  // 渲染主场景后立刻恢复：交互/射线检测看到的永远是干净投影矩阵。
  endFrame(camera) {
    if (!this._jitterApplied) return;
    this._jitterApplied = false;
    camera.projectionMatrix.copy(this._savedProj);
    camera.projectionMatrixInverse.copy(this._savedProjInv);
  }

  // 把当前帧样本汇入历史（写显示分辨率 RT）。成功返回 true。
  resolve(renderer, camera, jitter) {
    if (this.failed || !this.sceneRT || !this._mat || !jitter) return false;
    const read = this.hist[this.histIdx];
    const write = this.hist[1 - this.histIdx];
    if (!read || !write) return false;
    try {
      const u = this._mat.uniforms;
      u.tColor.value = this.sceneRT.texture;
      u.tDepth.value = this.sceneRT.depthTexture;
      u.tHistory.value = read.texture;
      u.uRenderSize.value.set(this.renderW, this.renderH);
      u.uInvRenderSize.value.set(1 / this.renderW, 1 / this.renderH);
      u.uJitter.value.copy(jitter);
      u.uInvVP.value.copy(this._curVP).invert();
      u.uPrevVP.value.copy(this._prevVP);
      u.uHistoryValid.value = this._hasHistory ? 1 : 0;
      u.uFeedback.value = this._feedback;
      u.uNear.value = camera.near;
      u.uFar.value = camera.far;
      renderer.setRenderTarget(write);
      renderer.render(this._scene, this._cam);
      renderer.setRenderTarget(null);
      this._prevVP.copy(this._curVP);
      this._hasHistory = true;
      this.histIdx = 1 - this.histIdx;
      return true;
    } catch (e) {
      console.warn('[TSR] 时域累积失败，退回单 pass 锐化:', e);
      this.failed = true;
      try { renderer.setRenderTarget(null); } catch (e2) { console.warn('[TSR] 恢复渲染目标失败:', e2); }
      return false;
    }
  }

  // 任何「画面不连续」的事件都要清：瞬移/重生/换房、分辨率变化、resize、开关切换。
  reset() {
    this._hasHistory = false;
    this._seq = 0;
    this._hasCam = false;
    this._accum = 0;
    this._motion = 1;
    this._feedback = Config.TSR_FEEDBACK_MIN || 0.3;
  }

  _disposeTargets() {
    for (const rt of [this.sceneRT, this.hist[0], this.hist[1]]) {
      if (!rt) continue;
      try {
        if (rt.depthTexture) rt.depthTexture.dispose();
        rt.dispose();
      } catch (e) {
        console.warn('[TSR] 释放渲染目标失败:', e);
      }
    }
    this.sceneRT = null;
    this.hist[0] = null;
    this.hist[1] = null;
  }

  dispose() {
    this._disposeTargets();
    if (this._quad) {
      try { this._quad.geometry.dispose(); } catch (e) { console.warn('[TSR] 释放 quad 失败:', e); }
      this._quad = null;
    }
    if (this._mat) {
      try { this._mat.dispose(); } catch (e) { console.warn('[TSR] 释放材质失败:', e); }
      this._mat = null;
    }
    if (this._lut) {
      try { this._lut.dispose(); } catch (e) { console.warn('[TSR] 释放 LUT 失败:', e); }
      this._lut = null;
    }
    this._scene = null;
    this._cam = null;
  }
}
