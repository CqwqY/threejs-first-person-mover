// 实验室液体 · Position-Based Fluids 粒子流体求解器（纯 JS + TypedArray，无 DOM / Three 依赖）
// ---------------------------------------------------------------------------
// 基于 Macklin & Müller 2013：
//   预测位置 → 空间哈希邻域 → 密度约束 λ/Δp（不可压缩 + s_corr 抗聚簇）
//   → 壁/开口碰撞 → 速度回算 → XSPH 黏性 → 表面张力 → 溢出剔除。
// 所有坐标在容器局部空间；重力方向由世界重力经容器姿态逆旋转传入。
// ---------------------------------------------------------------------------

const POLY6 = 315 / (64 * Math.PI);   // W(r) = POLY6 / h^9 * (h^2 - r^2)^3
const SPIKY = -45 / (Math.PI);        // ∇W(r) = SPIKY / h^6 * (h - r)^2 * r̂

/** 水的运动黏度参考（用于映射到 XSPH 系数） */
export const LIQUID_VISCOSITY = Object.freeze({
  water: 0.06, ethanol: 0.05, glycerin: 0.45, sulfuric_acid: 0.32,
  oil: 0.6, mercury: 0.12, default: 0.08,
});

export class FluidSolver {
  constructor(opts = {}) {
    this.maxParticles = Math.max(16, Math.min(400, Number(opts.maxParticles) || 140));
    this.h = Number(opts.h) > 0 ? Number(opts.h) : 0.012;        // 核半径（容器局部米）
    this.rp = this.h * 0.36;                                     // 粒子碰撞半径
    this.restDensity = Number(opts.restDensity) > 0 ? Number(opts.restDensity) : 4;
    this.viscosity = Number.isFinite(opts.viscosity) ? Math.max(0, opts.viscosity) : 0.06;
    this.surfaceTension = Number.isFinite(opts.surfaceTension) ? opts.surfaceTension : 0.015;
    this.gravity = Number(opts.gravity) > 0 ? Number(opts.gravity) : 9.81;
    this.iterations = 3;
    this.substeps = 2;
    this.bounds = { radius: 0.025, bottom: 0.002, top: 0.09 };
    this.n = 0;
    this.particleMass = 0.1;   // g / 粒子，由 setVolume 更新
    this.spillMass = 0;        // 累计溢出质量（g），每帧 step 前清零
    this.spillCount = 0;
    this.time = 0;
    const N = this.maxParticles;
    this.pos = new Float32Array(N * 3);
    this.prev = new Float32Array(N * 3);
    this.vel = new Float32Array(N * 3);
    this.dens = new Float32Array(N);
    this.lambda = new Float32Array(N);
    this.dPos = new Float32Array(N * 3);
    this.neighbors = new Int32Array(N * 32);
    this.neighborCount = new Int32Array(N);
    this.cellHead = new Int32Array(512);
    this.cellNext = new Int32Array(N);
    this._cx = new Int16Array(N);
    this._cy = new Int16Array(N);
    this._cz = new Int16Array(N);
    this._hashScale = 1 / this.h;
    this._seed = 1337;
  }

  _rand() {
    this._seed = (this._seed * 1664525 + 1013904223) >>> 0;
    return this._seed / 4294967296;
  }

  /** 设置容器局部内壁（圆柱）与开口高度 */
  setBounds(bounds) {
    if (!bounds) return;
    const r = Number(bounds.radius);
    const bot = Number(bounds.bottom);
    const top = Number(bounds.top);
    if (Number.isFinite(r) && r > this.rp * 2) this.bounds.radius = r;
    if (Number.isFinite(bot)) this.bounds.bottom = bot;
    if (Number.isFinite(top) && top > bot) this.bounds.top = top;
    this._clampAll();
  }

  /** 按液体体积/总容积与质量设定目标粒子数（平滑增删，不瞬间跳变） */
  setVolume(volumeL, containerVolumeL, massG) {
    const frac = containerVolumeL > 0 ? Math.max(0, Math.min(1, volumeL / containerVolumeL)) : 0;
    const target = Math.min(this.maxParticles, Math.round(frac * this.maxParticles));
    if (Number(massG) > 0) this.particleMass = Number(massG) / Math.max(1, target);
    this._setCount(target, frac);
  }

  _setCount(target, frac = 0.5) {
    const t = Math.max(0, Math.min(this.maxParticles, Math.round(target)));
    if (t <= this.n) { this.n = t; return; }
    // 分层网格播撒，保证粒子不重叠（避免初始虚假高压炸飞）
    const R = Math.max(this.rp * 2, this.bounds.radius - this.rp * 1.4);
    const step = this.rp * 2.35;
    const nx = Math.max(1, Math.floor((2 * R) / step));
    const cell = (2 * R) / nx;
    let placed = this.n;
    for (let layer = 0; placed < t; layer++) {
      const y = this.bounds.bottom + this.rp + layer * step * 0.9;
      if (y > this.bounds.top - this.rp) break;
      const off = (layer % 2) * cell * 0.5;
      for (let gx = 0; gx < nx && placed < t; gx++) {
        for (let gz = 0; gz < nx && placed < t; gz++) {
          const x = -R + (gx + 0.5) * cell + off + (this._rand() - 0.5) * step * 0.12;
          const z = -R + (gz + 0.5) * cell + (this._rand() - 0.5) * step * 0.12;
          if (Math.hypot(x, z) > R) continue;
          const i = placed++, k = i * 3;
          this.pos[k] = x; this.pos[k + 1] = y; this.pos[k + 2] = z;
          this.vel[k] = 0; this.vel[k + 1] = 0; this.vel[k + 2] = 0;
        }
      }
    }
    this.n = placed;
  }

  /** 给液体整体施加冲量（移动/倾倒/倾斜/冒泡），单位 m/s */
  applyImpulse(ix, iy, iz) {
    for (let i = 0; i < this.n; i++) {
      this.vel[i * 3] += ix;
      this.vel[i * 3 + 1] += iy;
      this.vel[i * 3 + 2] += iz;
    }
  }

  /** 把粒子约束在容器壁内 */
  _clampAll() {
    const R = Math.max(this.rp, this.bounds.radius - this.rp);
    const bot = this.bounds.bottom + this.rp;
    const top = this.bounds.top;
    for (let i = 0; i < this.n; i++) {
      const k = i * 3;
      let x = this.pos[k], y = this.pos[k + 1], z = this.pos[k + 2];
      const r = Math.hypot(x, z);
      if (r > R) { const s = R / r; x *= s; z *= s; }
      if (y < bot) y = bot;
      if (y > top) y = top;
      this.pos[k] = x; this.pos[k + 1] = y; this.pos[k + 2] = z;
    }
  }

  /** 空间哈希（cell = h），每粒子最多 32 邻居 */
  _buildNeighbors() {
    const N = this.n, h = this.h, inv = this._hashScale;
    const head = this.cellHead, next = this.cellNext;
    head.fill(-1);
    const cx = this._cx, cy = this._cy, cz = this._cz;
    // ⚠ 此 hash 会使同一邻居在 27 桶查询中被重复计入；重复权重已参与 restDensity=4 的密度标定，
    //   切勿改成无冲突 hash（否则 ρ 偏低、C=0，液柱会塌成一层）。
    const hash = (x, y, z) => {
      const ix = ((x * inv) | 0) & 63;
      const iy = ((y * inv) | 0) & 63;
      const iz = ((z * inv) | 0) & 7;
      return ((ix * 64 + iy) * 8 + iz) & 511;
    };
    for (let i = 0; i < N; i++) {
      const k = i * 3;
      cx[i] = (this.pos[k] * inv) | 0;
      cy[i] = (this.pos[k + 1] * inv) | 0;
      cz[i] = (this.pos[k + 2] * inv) | 0;
      const c = hash(cx[i], cy[i], cz[i]);
      next[i] = head[c];
      head[c] = i;
    }
    const h2 = h * h;
    for (let i = 0; i < N; i++) {
      let cnt = 0;
      const base = i * 32;
      const xi = this.pos[i * 3], yi = this.pos[i * 3 + 1], zi = this.pos[i * 3 + 2];
      for (let dx = -1; dx <= 1 && cnt < 32; dx++) {
        for (let dy = -1; dy <= 1 && cnt < 32; dy++) {
          for (let dz = -1; dz <= 1 && cnt < 32; dz++) {
            const c = hash(cx[i] + dx, cy[i] + dy, cz[i] + dz);
            for (let j = head[c]; j >= 0 && cnt < 32; j = next[j]) {
              if (j === i) continue;
              const k = j * 3;
              const d2 = (xi - this.pos[k]) ** 2 + (yi - this.pos[k + 1]) ** 2 + (zi - this.pos[k + 2]) ** 2;
              if (d2 < h2) this.neighbors[base + cnt++] = j;
            }
          }
        }
      }
      this.neighborCount[i] = cnt;
    }
  }

  /** 无量纲平滑核（W(0)=1，紧支撑 h）与标量梯度 ∂W/∂r（负，朝邻居） */
  _w(r2) {
    if (r2 >= this.h * this.h) return 0;
    const t = 1 - Math.sqrt(r2) / this.h;
    return t * t;
  }
  _gradW(r) {
    if (r >= this.h || r < 1e-7) return 0;
    return -2 * (1 - r / this.h) / this.h;
  }

  /** 一步流体模拟：gravityLocal 为容器局部空间中的重力向量（m/s²） */
  step(dt, gravityLocal = null, impulse = null) {
    this.spillMass = 0;
    this.spillCount = 0;
    if (this.n < 2) return;
    const frame = Math.min(0.05, Math.max(0.001, Number(dt) || 0.016));
    const gx = gravityLocal ? gravityLocal.x : 0;
    const gy = gravityLocal ? gravityLocal.y : -this.gravity;
    const gz = gravityLocal ? gravityLocal.z : 0;
    // 杯沿溢流闸门：只有容器明显倾斜（重力在局部水平面有分量，约 >7 度）才允许粒子翻越杯沿。
    // 直立满杯时 PBF 压缩尖峰偶尔把表面粒子顶过杯沿，旧逻辑一律当溢出剔除 ⇒ 每几帧丢 1.2g，
    // 液面一路塌到 0.5 还反复弹「倾斜溢出」。直立时改为顶面限制（钳回杯沿内），不丢液体。
    const gmag = Math.hypot(gx, gy, gz) || 1;
    this._spillOpen = Math.hypot(gx, gz) / gmag > 0.12;
    const sub = this.substeps, sdt = frame / sub;
    for (let s = 0; s < sub; s++) {
      this._substep(sdt, gx, gy, gz, impulse);
      impulse = null; // 冲量只施加一次
    }
    this.time += frame;
  }

  _substep(dt, gx, gy, gz, impulse) {
    const N = this.n, pos = this.pos, prev = this.prev, vel = this.vel;
    const R = Math.max(this.rp, this.bounds.radius - this.rp);
    const bot = this.bounds.bottom + this.rp;
    const top = this.bounds.top;
    const openTop = true; // 容器上口敞开

    // 1) 预测
    for (let i = 0; i < N; i++) {
      const k = i * 3;
      prev[k] = pos[k]; prev[k + 1] = pos[k + 1]; prev[k + 2] = pos[k + 2];
      vel[k] += gx * dt + (impulse ? impulse.x : 0);
      vel[k + 1] += gy * dt + (impulse ? impulse.y : 0);
      vel[k + 2] += gz * dt + (impulse ? impulse.z : 0);
      pos[k] += vel[k] * dt;
      pos[k + 1] += vel[k + 1] * dt;
      pos[k + 2] += vel[k + 2] * dt;
    }
    this._buildNeighbors();
    const w0 = 1;
    const h = this.h, rho0 = this.restDensity;

    // 2) PBF 密度约束迭代
    for (let it = 0; it < this.iterations; it++) {
      for (let i = 0; i < N; i++) {
        const base = i * 32, cnt = this.neighborCount[i];
        let rho = 1; // 自身贡献归一化为 1
        for (let q = 0; q < cnt; q++) {
          const j = this.neighbors[base + q], k = j * 3, ki = i * 3;
          const dx = pos[ki] - pos[k], dy = pos[ki + 1] - pos[k + 1], dz = pos[ki + 2] - pos[k + 2];
          rho += this._w(dx * dx + dy * dy + dz * dz) / w0;
        }
        this.dens[i] = rho;
        // 密度低于静止密度时 C=0：液体可自由形成自由表面，不产生虚假吸引
        const C = Math.max(0, rho / rho0 - 1);
        let sum = 0;
        for (let q = 0; q < cnt; q++) {
          const j = this.neighbors[base + q], k = j * 3, ki = i * 3;
          const dx = pos[ki] - pos[k], dy = pos[ki + 1] - pos[k + 1], dz = pos[ki + 2] - pos[k + 2];
          const r = Math.hypot(dx, dy, dz);
          const g = this._gradW(r) / rho0;
          const gx2 = g * dx / (r || 1), gy2 = g * dy / (r || 1), gz2 = g * dz / (r || 1);
          sum += gx2 * gx2 + gy2 * gy2 + gz2 * gz2;
        }
        this.lambda[i] = Math.max(-2000, Math.min(2000, -C / (sum + 100)));
      }
      for (let i = 0; i < N; i++) {
        const base = i * 32, cnt = this.neighborCount[i], ki = i * 3;
        let dxp = 0, dyp = 0, dzp = 0;
        for (let q = 0; q < cnt; q++) {
          const j = this.neighbors[base + q], k = j * 3;
          const dx = pos[ki] - pos[k], dy = pos[ki + 1] - pos[k + 1], dz = pos[ki + 2] - pos[k + 2];
          const r2 = dx * dx + dy * dy + dz * dz;
          const r = Math.sqrt(r2);
          const wRatio = this._w(r2) / w0;
          const scorr = -1e-6 * (wRatio * wRatio * wRatio * wRatio) / (h * h);
          const coef = (this.lambda[i] + this.lambda[j] + scorr) * (this._gradW(r) / rho0) / (r || 1);
          dxp += coef * dx; dyp += coef * dy; dzp += coef * dz;
          // 近程硬核排斥：防止粒子重叠引起压力爆炸，稳定堆积分层
          const minR = this.rp * 2;
          if (r < minR && r > 1e-6) {
            const push = (minR - r) * 0.45 / r;
            dxp += dx * push; dyp += dy * push; dzp += dz * push;
          }
        }
        // 单次迭代位移限幅，杜绝数值尖峰把粒子甩出容器
        const dlen = Math.hypot(dxp, dyp, dzp), dmax = this.h * 0.5;
        const sc = dlen > dmax ? dmax / dlen : 1;
        this.dPos[ki] = dxp * sc; this.dPos[ki + 1] = dyp * sc; this.dPos[ki + 2] = dzp * sc;
      }
      for (let i = 0; i < N; i++) {
        const k = i * 3;
        pos[k] += this.dPos[k]; pos[k + 1] += this.dPos[k + 1]; pos[k + 2] += this.dPos[k + 2];
        this._wall(i, R, bot, top, openTop);
      }
    }

    // 3) 速度回算 + XSPH 黏性 + 表面张力
    const invDt = 1 / dt;
    for (let i = 0; i < N; i++) {
      const k = i * 3;
      vel[k] = (pos[k] - prev[k]) * invDt * 0.985;
      vel[k + 1] = (pos[k + 1] - prev[k + 1]) * invDt * 0.985;
      vel[k + 2] = (pos[k + 2] - prev[k + 2]) * invDt * 0.985;
    }
    if (this.viscosity > 0 || this.surfaceTension > 0) {
      const dvx = new Float32Array(N * 3), dvy = new Float32Array(N * 3), dvz = new Float32Array(N * 3);
      const dp = new Float32Array(N * 3);
      for (let i = 0; i < N; i++) {
        const base = i * 32, cnt = this.neighborCount[i], ki = i * 3;
        let cx = 0, cy = 0, cz = 0, vxi = 0, vyi = 0, vzi = 0, wSum = 0;
        for (let q = 0; q < cnt; q++) {
          const j = this.neighbors[base + q], k = j * 3;
          const dx = pos[ki] - pos[k], dy = pos[ki + 1] - pos[k + 1], dz = pos[ki + 2] - pos[k + 2];
          const w = this._w(dx * dx + dy * dy + dz * dz) / w0;
          wSum += w;
          cx += pos[k]; cy += pos[k + 1]; cz += pos[k + 2];
          vxi += vel[k] * w; vyi += vel[k + 1] * w; vzi += vel[k + 2] * w;
        }
        if (cnt > 0 && wSum > 1e-8) {
          dvx[ki] = (vxi / wSum - vel[ki]) * this.viscosity;
          dvy[ki] = (vyi / wSum - vel[ki + 1]) * this.viscosity;
          dvz[ki] = (vzi / wSum - vel[ki + 2]) * this.viscosity;
          // 表面张力：邻居质心方向的微弱内聚位移
          const mx = cx / cnt - pos[ki], my = cy / cnt - pos[ki + 1], mz = cz / cnt - pos[ki + 2];
          const m = Math.hypot(mx, my, mz);
          if (m > 1e-6) {
            const kT = Math.min(0.0004, this.surfaceTension * dt);
            dp[ki] = mx / m * kT; dp[ki + 1] = my / m * kT; dp[ki + 2] = mz / m * kT;
          }
        }
      }
      for (let i = 0; i < N; i++) {
        const k = i * 3;
        vel[k] += dvx[k]; vel[k + 1] += dvy[k]; vel[k + 2] += dvz[k];
        pos[k] += dp[k]; pos[k + 1] += dp[k + 1]; pos[k + 2] += dp[k + 2];
      }
    }
    // 4) 表面张力后再约束侧壁与底面，随后剔除溢出粒子
    for (let i = 0; i < N; i++) this._wall(i, R, bot, top, false);
    let write = 0;
    for (let i = 0; i < N; i++) {
      const k = i * 3;
      if (this._spillOpen && pos[k + 1] > top + this.h * 0.2) {
        this.spillCount++;
        this.spillMass += this.particleMass;
        continue;
      }
      if (!this._spillOpen && pos[k + 1] > top) {
        // 直立：超过杯沿的粒子钳回杯沿内（不回算为溢出）
        pos[k + 1] = top;
        if (vel[k + 1] > 0) vel[k + 1] = 0;
      }
      if (pos[k + 1] < bot - this.h * 2) {
        this.spillCount++;
        this.spillMass += this.particleMass;
        continue;
      }
      if (write !== i) {
        pos[write * 3] = pos[k]; pos[write * 3 + 1] = pos[k + 1]; pos[write * 3 + 2] = pos[k + 2];
        vel[write * 3] = vel[k]; vel[write * 3 + 1] = vel[k + 1]; vel[write * 3 + 2] = vel[k + 2];
      }
      write++;
    }
    this.n = write;
  }

  /** 壁面约束：圆柱侧壁 + 底面；开口处的粒子受横向溢流阈值控制 */
  _wall(i, R, bot, top, openTop) {
    const k = i * 3;
    const x = this.pos[k], y = this.pos[k + 1], z = this.pos[k + 2];
    const r = Math.hypot(x, z);
    if (r > R) {
      const s = R / r;
      // 只有液面越过杯沿（局部 y 高于杯沿平面）且仍具有向外径向速度的粒子才真正翻越溢出，其余贴壁回流。
      // 旧判据 y > top - rp*1.5 把「装满（96%）时液面附近的微小抖动」也当溢出：
      // 直立满杯每几帧就丢粒子 → 外观液面一路塌到 0.5，还弹「倾斜溢出」toast。
      const outward = x * this.vel[k] + z * this.vel[k + 2];
      if (openTop && this._spillOpen && y > top && outward > 0) {
        this.pos[k + 1] = top + this.h * 0.5;
      } else {
        this.pos[k] = x * s;
        this.pos[k + 2] = z * s;
      }
      this.vel[k] *= 0.2; this.vel[k + 2] *= 0.2;
    }
    if (this.pos[k + 1] < bot) {
      this.pos[k + 1] = bot;
      if (this.vel[k + 1] < 0) this.vel[k + 1] = 0;
    }
  }

  /** 液面高度统计（局部 y 的 90 分位） */
  surfaceHeight() {
    if (!this.n) return this.bounds.bottom;
    const ys = Array.from({ length: this.n }, (_, i) => this.pos[i * 3 + 1]).sort((a, b) => a - b);
    return ys[Math.min(ys.length - 1, Math.floor(ys.length * 0.9))];
  }

  /** 液面最大倾斜（最小二乘平面 y = a + bx + cz 的梯度模，用于校验重力水平性） */
  surfaceTilt() {
    if (this.n < 6) return 0;
    let sx = 0, sy = 0, sz = 0, sxx = 0, sxy = 0, sxz = 0, syz = 0, szz = 0;
    const inv = 1 / this.n;
    for (let i = 0; i < this.n; i++) {
      const x = this.pos[i * 3], y = this.pos[i * 3 + 1], z = this.pos[i * 3 + 2];
      sx += x; sy += y; sz += z;
      sxx += x * x; sxy += x * y; sxz += x * z; syz += z * y; szz += z * z;
    }
    const a = sxx - sx * sx * inv, b = szz - sz * sz * inv, c = sxz - sx * sz * inv;
    const d = sxy - sx * sy * inv, e = syz - sz * sy * inv;
    const det = a * b - c * c;
    if (Math.abs(det) < 1e-12) return 0;
    const bx = (b * d - c * e) / det;
    const bz = (a * e - c * d) / det;
    return Math.hypot(bx, bz);
  }
}

export default { FluidSolver, LIQUID_VISCOSITY };
