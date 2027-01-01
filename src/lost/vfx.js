// 落失校园 · 特效：全部改用 CC0 贴图精灵 / 贴图粒子（Kenney Particle Pack，public/assets/vfx，LICENSE.txt）
// 不再用 RingGeometry / CircleGeometry / CylinderGeometry / Line 拼几何模型特效；
// 贴图未加载完成时先用程序化 Canvas 纹理占位，避免首帧空白。
import * as THREE from 'three';

const VFX_BASE = (import.meta.env?.BASE_URL || './') + 'assets/vfx/';
const loader = new THREE.TextureLoader();

// 返回一张可原地重绘的 CanvasTexture：贴图下载完成后画进同一张 canvas，
// 所有引用它的材质自动生效，且统一缩放到较小尺寸以节省显存
function loadVfxTex(name, fallback, wrap = false) {
  const tex = fallback();
  const c = tex.image;
  const ctx = c.getContext('2d');
  if (wrap) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  }
  loader.load(VFX_BASE + name + '.png', (loaded) => {
    // ⚠ TextureLoader 的 onLoad 回调参数是 THREE.Texture，不是原始图片元素；
    // 直接 drawImage(texture) 会抛异常，而上面的 clearRect 已经把画布清空 → 贴图变全透明、整套特效消失。
    const img = loaded && loaded.image;
    if (!img) return;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    tex.needsUpdate = true;
    if (loaded.dispose) loaded.dispose();   // 只是临时取像素，别把整张原图长期留在显存
  }, undefined, () => { /* 离线/404 时保留 fallback */ });
  return tex;
}

// 白色径向渐变（贴图加载前的占位）
export function makeGlowTexture(size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.65)');
  grad.addColorStop(0.7, 'rgba(255,255,255,0.18)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.needsUpdate = true;
  return t;
}

// 真正的中空细环（shockwave 专用）：中心完全透明，只有一圈锐利亮边 + 内侧柔光尾
// 原来的 ring.png 是实心圆斑，叠 burst 星芒后同屏多个就是一团糊，这里程序化画一张干净的环
export function makeRingTexture(size = 256) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const h = size / 2;
  const grad = g.createRadialGradient(h, h, 0, h, h, h);
  grad.addColorStop(0.00, 'rgba(255,255,255,0)');
  grad.addColorStop(0.66, 'rgba(255,255,255,0)');
  grad.addColorStop(0.76, 'rgba(255,255,255,0.10)');
  grad.addColorStop(0.83, 'rgba(255,255,255,0.42)');
  grad.addColorStop(0.875, 'rgba(255,255,255,1)');
  grad.addColorStop(0.915, 'rgba(255,255,255,0.38)');
  grad.addColorStop(1.00, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.needsUpdate = true;
  return t;
}

// 占位雾团噪声（贴图加载前使用）
export function makeCloudTexture(w = 256, h = 128) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(0,0,0,0)';
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < 90; i++) {
    const x = Math.random() * w;
    const y = Math.random() * h;
    const r = 14 + Math.random() * 42;
    const a = 0.08 + Math.random() * 0.16;
    for (const ox of [-w, 0, w]) {
      const gr = g.createRadialGradient(x + ox, y, 0, x + ox, y, r);
      gr.addColorStop(0, `rgba(255,255,255,${a})`);
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr;
      g.beginPath();
      g.arc(x + ox, y, r, 0, Math.PI * 2);
      g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(3, 1);
  t.needsUpdate = true;
  return t;
}

// 单池贴图粒子：position + aColor(4) + aSize(1)，一次 draw call
class ParticlePool {
  constructor(scene, max, tex, blending) {
    this.max = max;
    this.cur = 0;
    this.tex = tex;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.siz = new Float32Array(max);
    this.vx = new Float32Array(max);
    this.vy = new Float32Array(max);
    this.vz = new Float32Array(max);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.s0 = new Float32Array(max);
    this.s1 = new Float32Array(max);
    this.a0 = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.rgb = new Float32Array(max * 3);
    this.alive = 0;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.siz, 1));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: tex }, uScale: { value: 600 } },
      vertexShader: `
        attribute float aSize;
        attribute vec4 aColor;
        varying vec4 vColor;
        uniform float uScale;
        void main() {
          vColor = aColor;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uScale / max(0.25, -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D uMap;
        varying vec4 vColor;
        void main() {
          float a = texture2D(uMap, gl_PointCoord).a;
          float outA = vColor.a * a;
          if (outA < 0.004) discard;
          gl_FragColor = vec4(vColor.rgb, outA);
        }`,
      transparent: true,
      depthWrite: false,
      blending,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    scene.add(this.points);
  }

  emit(o) {
    const i = this.cur;
    this.cur = (this.cur + 1) % this.max;
    const i3 = i * 3;
    const i4 = i * 4;
    this.pos[i3] = o.x; this.pos[i3 + 1] = o.y; this.pos[i3 + 2] = o.z;
    this.vx[i] = o.vx || 0; this.vy[i] = o.vy || 0; this.vz[i] = o.vz || 0;
    const life = o.life || 0.6;
    this.life[i] = life; this.maxLife[i] = life;
    this.s0[i] = o.size0 ?? 0.4; this.s1[i] = o.size1 ?? o.size0 ?? 0.4;
    const c = o.color || [0.6, 0.95, 1];
    this.rgb[i3] = c[0]; this.rgb[i3 + 1] = c[1]; this.rgb[i3 + 2] = c[2];
    this.a0[i] = o.alpha ?? 1;
    this.grav[i] = o.gravity || 0;
    this.drag[i] = o.drag || 0;
    this.col[i4] = c[0]; this.col[i4 + 1] = c[1]; this.col[i4 + 2] = c[2]; this.col[i4 + 3] = 1;
  }

  update(dt) {
    let alive = 0;
    const { pos, col, siz, vx, vy, vz, life, maxLife, s0, s1, a0, grav, drag, rgb } = this;
    for (let i = 0; i < this.max; i++) {
      if (life[i] <= 0) { if (siz[i] !== 0) { siz[i] = 0; col[i * 4 + 3] = 0; } continue; }
      life[i] -= dt;
      if (life[i] <= 0) { siz[i] = 0; col[i * 4 + 3] = 0; this.life[i] = 0; continue; }
      alive++;
      const i3 = i * 3;
      const dmp = Math.max(0, 1 - drag[i] * dt);
      vx[i] *= dmp; vz[i] *= dmp; vy[i] = vy[i] * dmp + grav[i] * dt;
      pos[i3] += vx[i] * dt; pos[i3 + 1] += vy[i] * dt; pos[i3 + 2] += vz[i] * dt;
      const k = life[i] / maxLife[i];
      siz[i] = s1[i] + (s0[i] - s1[i]) * k;
      col[i * 4] = rgb[i3]; col[i * 4 + 1] = rgb[i3 + 1]; col[i * 4 + 2] = rgb[i3 + 2];
      col[i * 4 + 3] = a0[i] * Math.min(1, k * 2.2);
    }
    this.alive = alive;
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.aColor.needsUpdate = true;
    this.points.geometry.attributes.aSize.needsUpdate = true;
  }

  setScale(s) { this.mat.uniforms.uScale.value = s; }
}

const ADD = THREE.AdditiveBlending;
const NORM = THREE.NormalBlending;
function texMaterial(tex, color, opacity = 0, extra = {}) {
  return new THREE.MeshBasicMaterial({
    map: tex, color, transparent: true, opacity, side: THREE.DoubleSide,
    blending: ADD, depthWrite: false, ...extra,
  });
}

export function createVFX(scene) {
  const texGlow = loadVfxTex('glow', () => makeGlowTexture(128));
  const texRing = loadVfxTex('ring', () => makeGlowTexture(128));
  const texSmoke = loadVfxTex('smoke', () => makeGlowTexture(128));
  const texMist = loadVfxTex('mist', () => makeGlowTexture(128));
  const texSpark = loadVfxTex('spark', () => makeGlowTexture(128));
  const texMuzzle = loadVfxTex('muzzle', () => makeGlowTexture(128));
  const texFlare = loadVfxTex('flare', () => makeGlowTexture(128));
  const texVortex = loadVfxTex('vortex', () => makeGlowTexture(128));
  const texBurst = loadVfxTex('burst', () => makeGlowTexture(128));
  const texTrace = loadVfxTex('trace', () => makeGlowTexture(128));
  const texThinRing = makeRingTexture(256);   // 中空细环：冲击波/预警圈专用

  // 粒子池用软圆斑：glow.png 是中空光环，做粒子时一叠就是满地"同心圆环"（发花主因之一）
  const glow = new ParticlePool(scene, 560, makeGlowTexture(128), ADD);
  const smoke = new ParticlePool(scene, 260, texSmoke, NORM);
  const spark = new ParticlePool(scene, 320, texSpark, ADD);

  const quad = new THREE.PlaneGeometry(1, 1);
  let camera = null;
  // 地面基准高度：部分地图（如校园）地面不在 y=0，贴地特效（冲击环/预警圈）统一抬到地面之上
  let floorY = 0;

  // 枪口火光：muzzle 焰形 + flare 星芒双层精灵
  const flashMat = new THREE.SpriteMaterial({ map: texMuzzle, color: 0xa9f7ff, transparent: true, opacity: 0, blending: ADD, depthWrite: false });
  const flash = new THREE.Sprite(flashMat);
  flash.visible = false;
  scene.add(flash);
  const starMat = new THREE.SpriteMaterial({ map: texFlare, color: 0xe4ffff, transparent: true, opacity: 0, blending: ADD, depthWrite: false });
  const flashStar = new THREE.Sprite(starMat);
  flashStar.visible = false;
  scene.add(flashStar);
  let flashLife = 0;

  // 冲击波：中空细环（主体）+ 短命中心闪光（dot）+ 仅前段闪现的星芒（burst）
  // 三层职责分离，避免实心圆斑平铺叠成"一团糊"
  const rings = [];
  for (let i = 0; i < 12; i++) {
    const g = new THREE.Group();
    const ringMat = texMaterial(texThinRing, 0x7df9ff);
    const ring = new THREE.Mesh(quad, ringMat);
    ring.rotation.x = -Math.PI / 2;
    const burstMat = texMaterial(texBurst, 0xffffff);
    const burstMesh = new THREE.Mesh(quad, burstMat);
    burstMesh.rotation.x = -Math.PI / 2;
    burstMesh.position.y = 0.012;
    burstMesh.scale.setScalar(0.62);
    const coreMat = texMaterial(texRing, 0xffffff);
    const core = new THREE.Mesh(quad, coreMat);
    core.rotation.x = -Math.PI / 2;
    core.position.y = 0.006;
    core.scale.setScalar(0.5);
    g.add(ring, burstMesh, core);
    g.visible = false;
    scene.add(g);
    rings.push({ group: g, ring, burstMesh, core, ringMat, burstMat, coreMat, life: 0, dur: 0.5, r0: 0.5, r1: 5 });
  }
  let ringCur = 0;

  // 地面出生预警圈：外圈细环脉冲 + 内圈柔光圆斑随倒计时涨满
  const marks = [];
  for (let i = 0; i < 20; i++) {
    const g = new THREE.Group();
    const ringMat = texMaterial(texThinRing, 0x8ef6ff);
    const ring = new THREE.Mesh(quad, ringMat);
    ring.rotation.x = -Math.PI / 2;
    const fillMat = texMaterial(texRing, 0x8ef6ff);
    const fill = new THREE.Mesh(quad, fillMat);
    fill.rotation.x = -Math.PI / 2;
    fill.position.y = 0.005;
    g.add(ring, fill);
    g.position.y = 0.06;
    g.visible = false;
    scene.add(g);
    marks.push({ group: g, ring, fill, ringMat, fillMat, t: 0, dur: 1, radius: 1, active: false });
  }
  let markCur = 0;

  // 弹道拖尾：面向相机的贴图光带（替代 1px Line）
  const tracers = [];
  // trace.png 是竖向电弧：光带沿 X 轴拉伸，把 UV 转 90° 让电弧顺着光带方向
  const quadTrace = new THREE.PlaneGeometry(1, 1);
  {
    const uv = quadTrace.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i), v = uv.getY(i);
      uv.setXY(i, v, 1 - u);
    }
  }
  for (let i = 0; i < 20; i++) {
    const mat = texMaterial(texTrace, 0x8ef6ff);
    const mesh = new THREE.Mesh(quadTrace, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 6;
    scene.add(mesh);
    tracers.push({ mesh, mat, from: new THREE.Vector3(), to: new THREE.Vector3(), life: 0, maxLife: 0.08, opacity: 0.9 });
  }
  let tracerCur = 0;

  // 折线电弧：面向相机的贴图光带 ribbon（替代硬折线 Line）
  const ARC_N = 9;
  const arcs = [];
  for (let i = 0; i < 10; i++) {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array((ARC_N + 1) * 2 * 3);
    const uv = new Float32Array((ARC_N + 1) * 2 * 2);
    const idx = [];
    for (let k = 0; k <= ARC_N; k++) {
      uv[k * 4] = 0; uv[k * 4 + 1] = k / ARC_N;
      uv[k * 4 + 2] = 1; uv[k * 4 + 3] = k / ARC_N;
      if (k < ARC_N) {
        const a = k * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    const mat = texMaterial(texTrace, 0x9fe8ff);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 6;
    scene.add(mesh);
    arcs.push({ mesh, mat, geo, pos, pts: new Float32Array((ARC_N + 1) * 3), life: 0, maxLife: 0.2, opacity: 1 });
  }
  let arcCur = 0;

  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  const tmpC = new THREE.Vector3();
  const tmpD = new THREE.Vector3();
  const tmpE = new THREE.Vector3();
  const tmpM = new THREE.Matrix4();
  const tmpQ = new THREE.Quaternion();

  function orientRibbon(a) {
    if (!camera) return;
    const { pos, pts } = a;
    for (let i = 0; i <= ARC_N; i++) {
      const i3 = i * 3;
      tmpA.set(pts[i3], pts[i3 + 1], pts[i3 + 2]);
      const p0 = Math.max(0, i - 1) * 3;
      const p1 = Math.min(ARC_N, i + 1) * 3;
      tmpB.set(pts[p1] - pts[p0], pts[p1 + 1] - pts[p0 + 1], pts[p1 + 2] - pts[p0 + 2]);
      if (tmpB.lengthSq() < 1e-6) tmpB.set(0, 1, 0);
      tmpB.normalize();
      tmpC.copy(camera.position).sub(tmpA).normalize();
      tmpC.crossVectors(tmpB, tmpC);
      if (tmpC.lengthSq() < 1e-6) tmpC.set(1, 0, 0);
      tmpC.normalize().multiplyScalar(0.13);
      const o = i * 6;
      pos[o] = tmpA.x + tmpC.x; pos[o + 1] = tmpA.y + tmpC.y; pos[o + 2] = tmpA.z + tmpC.z;
      pos[o + 3] = tmpA.x - tmpC.x; pos[o + 4] = tmpA.y - tmpC.y; pos[o + 5] = tmpA.z - tmpC.z;
    }
    a.geo.attributes.position.needsUpdate = true;
  }

  // 粒子预算：池越满，新发的装饰粒子越少（危险预警圈/冲击环走独立对象池，不受影响）
  function particleBudget() {
    let worst = 0;
    for (const p of [glow, smoke, spark]) worst = Math.max(worst, p.alive / p.max);
    if (worst < 0.55) return 1;
    if (worst > 0.92) return 0.25;
    return 1 - (worst - 0.55) / 0.37 * 0.75;
  }

  return {
    glow, smoke, spark,
    _budget: particleBudget,
    setCamera(c) { camera = c; },
    setFloorY(y) { floorY = Number.isFinite(y) ? y : 0; },
    getFloorY() { return floorY; },
    // 贴图书面光柱：Boss 锁定激光用，交叉贴图片替代圆柱模型
    createBeam(x, y, z, radius, height, color = 0x56ffc8) {
      const g = new THREE.Group();
      for (let k = 0; k < 3; k++) {
        const m = new THREE.Mesh(quad, texMaterial(k === 2 ? texTrace : texGlow, color, k === 2 ? 0.7 : 0.42));
        m.scale.set(radius * (k === 2 ? 1.1 : 2.1), height, 1);
        m.rotation.y = k * Math.PI / 3;
        m.position.y = height / 2;
        g.add(m);
      }
      g.position.set(x, y, z);
      scene.add(g);
      return g;
    },
    // 贴图能量裂隙：Boss 场地切割用，替代纯色几何平面
    createRift(x, z, w, d, color = 0xff3f7a) {
      const m = new THREE.Mesh(quad, texMaterial(texSpark, color, 0.08));
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, 0.04, z);
      m.scale.set(w, d, 1);
      scene.add(m);
      return m;
    },
    // 贴图装置光环：黑暗装置/电线光效
    createHalo(x, y, z, r, color = 0xc06bff) {
      const m = new THREE.Mesh(quad, texMaterial(texVortex, color, 0.85));
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, y, z);
      m.scale.set(r * 2, r * 2, 1);
      scene.add(m);
      return m;
    },
    spawnMark(x, z, dur, radius, color = 0x8ef6ff) {
      const m = marks[markCur];
      markCur = (markCur + 1) % marks.length;
      m.t = dur; m.dur = Math.max(0.05, dur); m.radius = radius; m.active = true;
      m.group.position.set(x, floorY + 0.06, z);
      m.group.visible = true;
      m.ringMat.color.setHex(color);
      m.fillMat.color.setHex(color);
      return m;
    },
    arc(ax, ay, az, bx, by, bz, color = 0x9fe8ff, life = 0.22, jag = 0.45, opacity = 1) {
      const a = arcs[arcCur];
      arcCur = (arcCur + 1) % arcs.length;
      const { pts } = a;
      const dx = bx - ax, dy = by - ay, dz = bz - az;
      const len = Math.hypot(dx, dy, dz) || 1;
      const ux = dx / len, uy = dy / len, uz = dz / len;
      let px = -uz, pz = ux;
      const pl = Math.hypot(px, pz) || 1;
      px /= pl; pz /= pl;
      const qx = uy * pz, qy = uz * px - ux * pz, qz = -uy * px;
      for (let i = 0; i <= ARC_N; i++) {
        const t = i / ARC_N;
        const k = Math.sin(t * Math.PI);
        const j1 = (Math.random() - 0.5) * jag * k;
        const j2 = (Math.random() - 0.5) * jag * k;
        const i3 = i * 3;
        pts[i3] = ax + dx * t + px * j1 + qx * j2;
        pts[i3 + 1] = ay + dy * t + qy * j2;
        pts[i3 + 2] = az + dz * t + pz * j1 + qz * j2;
      }
      orientRibbon(a);
      a.life = life; a.maxLife = life; a.opacity = opacity;
      a.mat.color.setHex(color);
      a.mat.opacity = opacity;
      a.mesh.visible = true;
    },
    tracer(from, to, color = 0x8ef6ff, life = 0.075, opacity = 0.9) {
      const t = tracers[tracerCur];
      tracerCur = (tracerCur + 1) % tracers.length;
      t.from.set(from.x, from.y, from.z);
      t.to.set(to.x, to.y, to.z);
      t.life = life; t.maxLife = life; t.opacity = opacity;
      t.mat.color.setHex(color);
      t.mat.opacity = opacity;
      t.mesh.visible = true;
    },
    shockwave(x, y, z, r1, color = 0x7df9ff, dur = 0.5, r0 = 0.5) {
      const r = rings[ringCur];
      ringCur = (ringCur + 1) % rings.length;
      r.life = dur; r.dur = dur; r.r0 = r0; r.r1 = r1;
      // 贴地环抬到地面之上，避免在抬高地面的地图上整圈被埋
      r.group.position.set(x, Math.max(y, floorY + 0.035), z);
      r.ringMat.color.setHex(color);
      r.burstMat.color.setHex(color);
      r.coreMat.color.setHex(color);
      r.group.visible = true;
    },
    muzzle(pos, scale = 0.55) {
      flash.position.copy(pos);
      flashStar.position.copy(pos);
      flash.visible = true; flashStar.visible = true;
      flash.material.opacity = 1; flashStar.material.opacity = 0.9;
      flash.scale.setScalar(scale * 1.8);
      flashStar.scale.setScalar(scale * 2.4);
      starMat.rotation = Math.random() * Math.PI;
      flashLife = 0.055;
    },
    burst(x, y, z, color, count = 8, speed = 4, size = 0.45, life = 0.45) {
      count = Math.max(1, Math.round(count * this._budget()));
      const sparkCount = Math.max(1, Math.round(count * 0.42));
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const up = (Math.random() - 0.2) * 0.9;
        const sp = speed * (0.35 + Math.random() * 0.8);
        const isSpark = i < sparkCount;
        (isSpark ? spark : glow).emit({
          x, y, z, vx: Math.cos(a) * sp, vy: up * speed, vz: Math.sin(a) * sp,
          life: life * (0.6 + Math.random() * 0.7), size0: size * (isSpark ? 0.55 : 0.9) * (0.7 + Math.random() * 0.6),
          size1: size * 0.06, color, alpha: 1, gravity: -6, drag: isSpark ? 2.0 : 1.2,
        });
      }
    },
    puff(x, y, z, color, count = 6, size = 1.1, life = 0.8) {
      count = Math.max(1, Math.round(count * this._budget()));
      const rgb = color || [0.16, 0.24, 0.32];
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 0.6 + Math.random() * 1.2;
        smoke.emit({
          x: x + (Math.random() - 0.5) * 0.7, y: y + (Math.random() - 0.5) * 0.5, z: z + (Math.random() - 0.5) * 0.7,
          vx: Math.cos(a) * sp, vy: 0.4 + Math.random() * 0.7, vz: Math.sin(a) * sp,
          life: life * (0.7 + Math.random() * 0.6), size0: size * 0.65, size1: size * 1.7,
          color: rgb, alpha: 0.45, drag: 1.6,
        });
      }
    },
    update(dt, uScale) {
      glow.setScale(uScale); smoke.setScale(uScale); spark.setScale(uScale);
      glow.update(dt); smoke.update(dt); spark.update(dt);
      for (const t of tracers) {
        if (t.life <= 0) continue;
        t.life -= dt;
        if (t.life <= 0) { t.life = 0; t.mesh.visible = false; continue; }
        t.mat.opacity = Math.max(0, t.life / t.maxLife) * t.opacity;
        if (camera) {
          // 真正贴合弹道：mesh 的 X 轴对齐 from→to，平面法线取「弹道 × 视线」，
          // 光带两端严格落在 from/to 的屏幕投影上；宽度随距离缩放（近粗远细，屏幕上始终是细线）
          tmpA.copy(t.to).sub(t.from);
          const len = tmpA.length() || 0.01;
          tmpA.multiplyScalar(1 / len);                     // X：弹道方向
          tmpB.copy(t.from).add(t.to).multiplyScalar(0.5);  // 中点
          tmpC.copy(camera.position).sub(tmpB);             // 中点 → 相机
          tmpD.copy(tmpA).cross(tmpC);
          if (tmpD.lengthSq() < 1e-6) tmpD.set(0, 1, 0);    // 弹道正对相机时随便给个垂直轴
          tmpD.normalize();                                 // Y：屏幕上的"宽"方向
          tmpE.copy(tmpA).cross(tmpD).normalize();          // Z：平面法线
          tmpM.makeBasis(tmpA, tmpD, tmpE);
          t.mesh.quaternion.setFromRotationMatrix(tmpM);
          t.mesh.position.copy(tmpB);
          t.mesh.scale.set(len, Math.max(0.03, tmpC.length() * 0.011), 1);
        }
      }
      for (const r of rings) {
        if (r.life <= 0) continue;
        r.life -= dt;
        if (r.life <= 0) { r.life = 0; r.group.visible = false; continue; }
        const k = 1 - r.life / r.dur;
        const rad = r.r0 + (r.r1 - r.r0) * (1 - (1 - k) * (1 - k));
        r.group.scale.setScalar(rad * 2);
        // 细环：10% 内快速亮起，随后按 1-k 指数衰减
        const ringFade = Math.min(1, k * 10) * Math.pow(1 - k, 1.35);
        r.ringMat.opacity = ringFade * 0.92;
        // 星芒：只在前 40% 闪现，且随环一起放大但永远小于环（读得出方向，不糊满屏）
        const bk = k / 0.4;
        r.burstMat.opacity = bk < 1 ? (1 - bk) * (1 - bk) * 0.42 : 0;
        r.burstMesh.scale.setScalar(0.55 + k * 0.55);
        // 中心闪光：前 22% 一记白核
        const ck = k / 0.22;
        r.coreMat.opacity = ck < 1 ? (1 - ck) * 0.42 : 0;
        r.core.scale.setScalar(0.35 + k * 0.3);
        r.group.rotation.y += dt * 0.9;
      }
      if (flashLife > 0) {
        flashLife -= dt;
        if (flashLife <= 0) { flash.visible = false; flashStar.visible = false; }
        else {
          const k = flashLife / 0.055;
          flash.material.opacity = k;
          flashStar.material.opacity = k * 0.9;
        }
      }
      for (const m of marks) {
        if (!m.active) continue;
        m.t -= dt;
        if (m.t <= 0) { m.active = false; m.group.visible = false; continue; }
        const k = 1 - m.t / m.dur;
        m.ring.scale.setScalar(m.radius * (1.18 - 0.16 * k + 0.04 * Math.sin(m.t * 22)) * 2);
        m.ringMat.opacity = 0.74 + 0.24 * Math.sin(m.t * 18);
        m.fill.scale.setScalar(m.radius * (0.16 + 0.84 * k) * 2);
        m.fillMat.opacity = 0.07 + 0.17 * k;
        m.group.rotation.y += dt * 1.2;
      }
      for (const a of arcs) {
        if (a.life <= 0) continue;
        a.life -= dt;
        if (a.life <= 0) { a.life = 0; a.mesh.visible = false; }
        else { a.mat.opacity = (a.life / a.maxLife) * a.opacity; orientRibbon(a); }
      }
    },
    flush() {
      for (const t of tracers) { t.life = 0; t.mesh.visible = false; }
      for (const r of rings) { r.life = 0; r.group.visible = false; }
      for (const m of marks) { m.active = false; m.t = 0; m.group.visible = false; }
      for (const a of arcs) { a.life = 0; a.mesh.visible = false; a.mat.opacity = 0; }
      flash.visible = false; flashStar.visible = false; flashLife = 0;
      glow.life.fill(0); smoke.life.fill(0); spark.life.fill(0);
      glow.update(0); smoke.update(0); spark.update(0);
    },
  };
}

// 边界雾墙：两层缓慢流动的贴图云翳圆柱
export function createFogWall(scene, { radius, height = 32, color = 0x1a3a4a }) {
  const tex1 = loadVfxTex('mist', () => makeCloudTexture(256, 128), true);
  const tex2 = loadVfxTex('smoke', () => makeCloudTexture(256, 128), true);
  tex1.repeat.set(3, 1);
  tex2.repeat.set(4, 1);
  const geo = new THREE.CylinderGeometry(radius, radius, height, 64, 1, true);
  const mk = (tex, opacity, rot) => {
    const mat = new THREE.MeshBasicMaterial({
      color, map: tex, transparent: true, opacity, side: THREE.DoubleSide,
      depthWrite: false, fog: false,
    });
    const m = new THREE.Mesh(geo, mat);
    m.position.y = height / 2 - 1;
    m.rotation.y = rot;
    m.renderOrder = 2;
    return m;
  };
  const a = mk(tex1, 0.5, 0);
  const b = mk(tex2, 0.38, 1.3);
  b.scale.setScalar(1.07);
  scene.add(a); scene.add(b);
  return {
    update(dt) {
      tex1.offset.x += dt * 0.008;
      tex1.offset.y += dt * 0.002;
      tex2.offset.x -= dt * 0.006;
    },
  };
}
