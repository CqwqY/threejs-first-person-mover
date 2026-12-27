// 落失校园 · 特效：粒子池 / 弹道拖尾 / 冲击波环 / 雾墙（全部程序化贴图，零外部资源）
import * as THREE from 'three';

// 白色径向渐变（粒子/光晕通用），颜色由材质或顶点色决定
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

// 雾团噪声（雾墙用）：多层软斑叠出流动的云翳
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

// 单池粒子：position + 自定义 aColor(4) + aSize(1)，一次 draw call
class ParticlePool {
  constructor(scene, max, tex, blending) {
    this.max = max;
    this.cur = 0;
    this.tex = tex;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.siz = new Float32Array(max);
    // 模拟数据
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

// 粒子总成：发光池（加色）+ 烟雾池（普通混合）
export function createVFX(scene) {
  const glowTex = makeGlowTexture(64);
  const glow = new ParticlePool(scene, 560, glowTex, THREE.AdditiveBlending);
  const smoke = new ParticlePool(scene, 260, glowTex, THREE.NormalBlending);
  // 拖尾句柄池
  const tracerPool = [];
  for (let i = 0; i < 18; i++) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x8ef6ff, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const line = new THREE.Line(geo, mat);
    line.frustumCulled = false;
    line.visible = false;
    scene.add(line);
    tracerPool.push({ line, life: 0, maxLife: 0.08 });
  }
  let tracerCur = 0;

  // 冲击波环池
  const ringGeo = new THREE.RingGeometry(0.86, 1, 56);
  const rings = [];
  for (let i = 0; i < 6; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0x7df9ff, transparent: true, opacity: 0, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const m = new THREE.Mesh(ringGeo, mat);
    m.rotation.x = -Math.PI / 2;
    m.visible = false;
    scene.add(m);
    rings.push({ mesh: m, life: 0, dur: 0.5, r0: 0.5, r1: 5 });
  }
  let ringCur = 0;

  // 生成一张小光斑 Sprite（枪口火光）
  const spriteMat = new THREE.SpriteMaterial({
    map: glowTex, color: 0xa9f7ff, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const flash = new THREE.Sprite(spriteMat);
  flash.scale.setScalar(0.55);
  flash.visible = false;
  scene.add(flash);
  let flashLife = 0;

  // ---- 出生预警圈池（怪出生前地面提示：外圈脉冲 + 内圈填充随倒计时涨满）----
  const markRingGeo = new THREE.RingGeometry(0.82, 1.0, 48);
  const markFillGeo = new THREE.CircleGeometry(0.98, 36);
  const marks = [];
  for (let i = 0; i < 20; i++) {
    const g = new THREE.Group();
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x8ef6ff, transparent: true, opacity: 0, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const ring = new THREE.Mesh(markRingGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    const fillMat = new THREE.MeshBasicMaterial({
      color: 0x8ef6ff, transparent: true, opacity: 0, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const fill = new THREE.Mesh(markFillGeo, fillMat);
    fill.rotation.x = -Math.PI / 2;
    g.add(ring); g.add(fill);
    g.position.y = 0.06;
    g.visible = false;
    scene.add(g);
    marks.push({ group: g, ring, fill, ringMat, fillMat, t: 0, dur: 1, radius: 1, active: false });
  }
  let markCur = 0;

  // ---- 折线电弧池（连锁电弧 / 落雷折线）----
  const ARC_N = 9;
  const arcs = [];
  for (let i = 0; i < 10; i++) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((ARC_N + 1) * 3), 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x9fe8ff, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const line = new THREE.Line(geo, mat);
    line.frustumCulled = false;
    line.visible = false;
    scene.add(line);
    arcs.push({ line, mat, geo, life: 0, maxLife: 0.2, opacity: 1 });
  }
  let arcCur = 0;

  return {
    glow, smoke,
    // 地面出生预警圈：返回池对象（调用方不用管回收，到时自动消失）
    spawnMark(x, z, dur, radius, color = 0x8ef6ff) {
      const m = marks[markCur];
      markCur = (markCur + 1) % marks.length;
      m.t = dur; m.dur = Math.max(0.05, dur); m.radius = radius; m.active = true;
      m.group.position.set(x, 0.06, z);
      m.group.visible = true;
      m.ringMat.color.setHex(color);
      m.fillMat.color.setHex(color);
      return m;
    },
    // 折线电弧（两点之间随机抖动的闪电）
    arc(ax, ay, az, bx, by, bz, color = 0x9fe8ff, life = 0.22, jag = 0.45, opacity = 1) {
      const a = arcs[arcCur];
      arcCur = (arcCur + 1) % arcs.length;
      const arr = a.geo.attributes.position.array;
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
        arr[i * 3] = ax + dx * t + px * j1 + qx * j2;
        arr[i * 3 + 1] = ay + dy * t + qy * j2;
        arr[i * 3 + 2] = az + dz * t + pz * j1 + qz * j2;
      }
      a.geo.attributes.position.needsUpdate = true;
      a.life = life; a.maxLife = life; a.opacity = opacity;
      a.mat.color.setHex(color);
      a.mat.opacity = opacity;
      a.line.visible = true;
    },
    tracer(from, to, color = 0x8ef6ff, life = 0.075, opacity = 0.9) {
      const t = tracerPool[tracerCur];
      tracerCur = (tracerCur + 1) % tracerPool.length;
      const arr = t.line.geometry.attributes.position.array;
      arr[0] = from.x; arr[1] = from.y; arr[2] = from.z;
      arr[3] = to.x; arr[4] = to.y; arr[5] = to.z;
      t.line.geometry.attributes.position.needsUpdate = true;
      t.line.material.color.setHex(color);
      t.line.material.opacity = opacity;
      // 到期时间必须写在池对象 t 上：update() 递减的是 t.life（以前写成 t.line.life，导致白线永不消失）
      t.life = life; t.maxLife = life; t.opacity = opacity;
      t.line.visible = true;
    },
    shockwave(x, y, z, r1, color = 0x7df9ff, dur = 0.5, r0 = 0.5) {
      const r = rings[ringCur];
      ringCur = (ringCur + 1) % rings.length;
      r.life = dur; r.dur = dur; r.r0 = r0; r.r1 = r1;
      r.mesh.position.set(x, y, z);
      r.mesh.material.color.setHex(color);
      r.mesh.visible = true;
    },
    muzzle(pos, scale = 0.55) {
      flash.position.copy(pos);
      flash.visible = true;
      flash.material.opacity = 1;
      flash.scale.setScalar(scale);
      flashLife = 0.055;
    },
    burst(x, y, z, color, count = 8, speed = 4, size = 0.45, life = 0.45) {
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const up = (Math.random() - 0.2) * 0.9;
        const sp = speed * (0.35 + Math.random() * 0.8);
        glow.emit({
          x, y, z, vx: Math.cos(a) * sp, vy: up * speed, vz: Math.sin(a) * sp,
          life: life * (0.6 + Math.random() * 0.7), size0: size * (0.7 + Math.random() * 0.6),
          size1: size * 0.1, color, alpha: 1, gravity: -6, drag: 1.2,
        });
      }
    },
    puff(x, y, z, color, count = 6, size = 1.1, life = 0.8) {
      const rgb = color || [0.16, 0.24, 0.32];
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 0.6 + Math.random() * 1.2;
        smoke.emit({
          x: x + (Math.random() - 0.5) * 0.7, y: y + (Math.random() - 0.5) * 0.5, z: z + (Math.random() - 0.5) * 0.7,
          vx: Math.cos(a) * sp, vy: 0.4 + Math.random() * 0.7, vz: Math.sin(a) * sp,
          life: life * (0.7 + Math.random() * 0.6), size0: size * 0.6, size1: size * 1.7,
          color: rgb, alpha: 0.42, drag: 1.6,
        });
      }
    },
    update(dt, uScale) {
      glow.setScale(uScale);
      smoke.setScale(uScale);
      glow.update(dt);
      smoke.update(dt);
      for (const t of tracerPool) {
        if (t.life > 0) {
          t.life -= dt;
          t.line.material.opacity = Math.max(0, t.life / t.maxLife) * (t.opacity || 0.9);
          if (t.life <= 0) { t.life = 0; t.line.visible = false; }
        }
      }
      for (const r of rings) {
        if (r.life > 0) {
          r.life -= dt;
          const k = 1 - Math.max(0, r.life) / r.dur;
          const rad = r.r0 + (r.r1 - r.r0) * (1 - (1 - k) * (1 - k));
          r.mesh.scale.setScalar(rad);
          r.mesh.material.opacity = Math.max(0, (1 - k) * 0.95);
          if (r.life <= 0) r.mesh.visible = false;
        }
      }
      if (flashLife > 0) {
        flashLife -= dt;
        if (flashLife <= 0) flash.visible = false;
        else flash.material.opacity = flashLife / 0.055;
      }
      for (const m of marks) {
        if (!m.active) continue;
        m.t -= dt;
        if (m.t <= 0) { m.active = false; m.group.visible = false; continue; }
        const k = 1 - m.t / m.dur;
        m.ring.scale.setScalar(m.radius * (1.18 - 0.16 * k + 0.04 * Math.sin(m.t * 22)));
        m.ringMat.opacity = 0.55 + 0.35 * Math.sin(m.t * 18);
        m.fill.scale.setScalar(m.radius * (0.16 + 0.84 * k));
        m.fillMat.opacity = 0.08 + 0.2 * k;
        m.group.rotation.y += dt * 1.2;
      }
      for (const a of arcs) {
        if (a.life <= 0) continue;
        a.life -= dt;
        if (a.life <= 0) { a.life = 0; a.line.visible = false; }
        else a.mat.opacity = (a.life / a.maxLife) * a.opacity;
      }
    },
    flush() {
      // 重开一局：清空所有活跃粒子/环/拖尾/预警圈/电弧
      for (const t of tracerPool) { t.life = 0; t.line.visible = false; }
      for (const r of rings) { r.life = 0; r.mesh.visible = false; }
      for (const m of marks) { m.active = false; m.t = 0; m.group.visible = false; }
      for (const a of arcs) { a.life = 0; a.line.visible = false; a.mat.opacity = 0; }
      flash.visible = false; flashLife = 0;
      glow.life.fill(0); smoke.life.fill(0);
      glow.update(0); smoke.update(0);
    },
  };
}

// 边界雾墙：两层缓慢流动的云翳圆柱（内在玩家视野里形成「被雾围住」的边界感）
export function createFogWall(scene, { radius, height = 32, color = 0x1a3a4a }) {
  const tex1 = makeCloudTexture(256, 128);
  const tex2 = makeCloudTexture(256, 128);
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
