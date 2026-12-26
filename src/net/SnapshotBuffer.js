// 职责：远端玩家快照的环形缓冲 + 时间轴插值 + 外推 + 自适应延迟。
// 服务器以固定 ~20Hz 广播全体快照，网络抖动会打乱到达间隔、丢包会留空档。
// 这里收到快照时打本地时间戳入缓冲，渲染时按「当前时间 - 对抗延迟」在相邻两帧间线性插值，
// 缓冲耗尽（前方没有新帧）时用最近两帧差分出的速度继续外推，上限 EXTRAPOLATE_MAX。
import { Config } from '../config.js';

export class SnapshotBuffer {
  constructor() {
    this.baseDelay = Config.INTERP_DELAY_BASE;   // 初始缓冲延迟（ms），随后由自适应在 min~max 间调整
    this.minDelay = Config.INTERP_DELAY_MIN;     // 良好网络下的下限（ms）
    this.maxDelay = Config.INTERP_DELAY_MAX;     // 抖动大时的上限（ms）
    this.extrapolateMax = Config.EXTRAPOLATE_MAX; // 外推时长上限（ms）
    this.maxHistory = 48;                        // 最多保留的快照数

    this._buf = [];       // [{ t, data }]，t 为本地接收时间（ms），按 t 升序
    this._delay = this.baseDelay;                // 当前对抗延迟（ms）
    this._lastPush = 0;                          // 上次推入时间，用于抖动估计
    this._gaps = [];                             // 最近到达间隔（ms），用于抖动 p95
    this._gapMax = 128;
    this._delayT = 0;                            // 距下次调延迟的时间
  }

  // 收到新快照：入缓冲 + 更新到达间隔直方图。data 会被拷贝，外部复用同一对象也无妨。
  //
  // ⚠⚠ 服务端快照是**增量**的（没变的字段只发 {id}，见 server-remote/index.js 的
  //   diffSnapshotPlayers）。这里**绝不能把半条直接入库**：_clone 出来缺的字段全是
  //   undefined，插值 `a.x + (b.x - a.x) * α` 与外推一碰就是 NaN —— 表现是
  //   「玩家加进来的一瞬间模型出现在正确位置（新连接会让服务端下一帧发全量），
  //   随后整只消失，而且朝他攻击也判定不到」（NaN 的任何比较都是 false，射线打不中）。
  //   所以入库前必须把增量**补全成全量**：缺的字段沿用上一份样本。
  push(data, tRecvMs = performance.now()) {
    if (!data) return;
    if (this._lastPush) {
      const gap = tRecvMs - this._lastPush;
      // 只统计「像正常帧间隔」的样本：几毫秒内的连发是粘包，>300ms 是切后台/断流，
      // 把一次 300ms 的停顿算成抖动会让接下来缓冲顶到上限（画面莫名变黏）。
      if (gap > 8 && gap < 300) {
        this._gaps.push(gap);
        if (this._gaps.length > this._gapMax) this._gaps.shift();
      }
    }
    this._lastPush = tRecvMs;
    const cur = this._clone(data);
    const last = this._buf.length ? this._buf[this._buf.length - 1].data : null;
    const full = last ? this._merge(last, cur) : cur;
    this._buf.push({ t: tRecvMs, data: full });
    if (this._buf.length > this.maxHistory) this._buf.shift();
  }

  // 增量补全：cur 里缺（undefined）的字段沿用 prev 的旧值，凑成一份全量样本。
  _merge(prev, cur) {
    const pick = (a, b) => (a === undefined ? b : a);
    return {
      x: pick(cur.x, prev.x),
      y: pick(cur.y, prev.y),
      z: pick(cur.z, prev.z),
      yaw: pick(cur.yaw, prev.yaw),
      pitch: pick(cur.pitch, prev.pitch),
      size: pick(cur.size, prev.size),
      health: pick(cur.health, prev.health),
      hold: pick(cur.hold, prev.hold),
      ride: pick(cur.ride, prev.ride),
      veh: pick(cur.veh, prev.veh),
      tp: pick(cur.tp, prev.tp),
      mt: pick(cur.mt, prev.mt),
      onGround: pick(cur.onGround, prev.onGround),
      skin: pick(cur.skin, prev.skin),
    };
  }

  // 瞬移：丢弃全部历史（否则插值/外推会把人从旧位置一路拉回来），只留这一份全量样本。
  // 到达间隔直方图也一起清，免得这次瞬移被算成抖动、把对抗延迟拉高。
  reset(fullData) {
    this._buf.length = 0;
    this._gaps.length = 0;
    this._lastPush = 0;
    this._delayT = 0;
    if (fullData) this.push(fullData);
  }

  // 最新一份快照数据（用于同步 health/hold/ride 等非插值字段）
  latest() {
    return this._buf.length ? this._buf[this._buf.length - 1].data : null;
  }

  // 自适应抗抖延迟：抖动取「到达间隔相对平均值的离散度（标准差）」，而不是间隔本身。
  //
  // ⚠ 关键区别：20Hz 下正常间隔就是 ~50ms，若把「间隔的 p95」当成抖动来定缓冲，
  //   稳定网络也会被强行加 70~80ms 延迟 —— 这正是玩家说的「慢/粘稠」。
  //   标准差在稳定链路上趋近 0，于是低延迟链路（P2P 直连）能把缓冲压到 minDelay，
  //   只有真的抖动/丢包时才加厚。范围钳在 min~max，每步 ≤10ms 防震荡。
  suggestDelayMs(now = performance.now()) {
    if (now < this._delayT) return this._delay;
    this._delayT = now + 1000;
    if (this._gaps.length < 4) return this._delay;
    const n = this._gaps.length;
    let mean = 0;
    for (const g of this._gaps) mean += g;
    mean /= n;
    let varr = 0;
    for (const g of this._gaps) varr += (g - mean) * (g - mean);
    const jitter = Math.sqrt(varr / n); // 到达间隔标准差（ms）
    // 正常采样由 minDelay 兜住；抖动每 1ms 标准差补 3ms，上限 maxDelay
    const target = Math.min(this.maxDelay, Math.max(this.minDelay, this.minDelay + jitter * 3));
    const d = target - this._delay;
    if (Math.abs(d) > 8) this._delay += Math.max(-10, Math.min(10, Math.round(d)));
    return this._delay;
  }

  // 在 tNow 时刻采样：返回插值两端 a/b 与 alpha，或外推结果。
  // 返回 null 表示缓冲还没填满、尚无可渲染的位置（调用方应沿用旧逻辑兜底）。
  sample(tNow) {
    const n = this._buf.length;
    if (n === 0) return null;
    const tSample = tNow - this._delay;
    const last = this._buf[n - 1];

    // 采样点已越过最新快照 → 用最后两点差分出的速度外推（有上限）
    if (tSample >= last.t) {
      if (n >= 2) return this._extrapolate(last, this._buf[n - 2], tNow);
      return { a: last.data, b: last.data, alpha: 0, extrapolating: false, t: last.t };
    }

    // 找到第一个 snapshot.t > tSample 作为 b，其前一份作为 a
    for (let i = 0; i < n; i++) {
      if (this._buf[i].t > tSample) {
        const b = this._buf[i];
        const a = i > 0 ? this._buf[i - 1] : null;
        // 采样点早于最早快照：缓冲还没填满，直接取最早一份（让调用方沿用旧 lerp 兜底）
        if (!a) return { a: b.data, b: b.data, alpha: 0, extrapolating: false, t: b.t };
        const span = b.t - a.t;
        const alpha = span > 0 ? Math.min(1, Math.max(0, (tSample - a.t) / span)) : 0;
        return { a: a.data, b: b.data, alpha, extrapolating: false, t: tSample };
      }
    }
    return { a: last.data, b: last.data, alpha: 0, extrapolating: false, t: last.t };
  }

  // 用最近两点差分出的速度延展到最后时刻（不超过 latest.t + EXTRAPOLATE_MAX）
  _extrapolate(latest, prev, tNow) {
    const span = latest.t - prev.t; // 最近两帧间隔（ms）
    const reach = tNow;
    if (reach - latest.t > this.extrapolateMax) {
      // 外推超限：钳到上限位置，避免无限外推穿墙
      return this._extrapolateTo(latest, prev, latest.t + this.extrapolateMax);
    }
    return this._extrapolateTo(latest, prev, reach);
  }

  _extrapolateTo(latest, prev, atMs) {
    const d = latest.data;
    const p = prev.data;
    const span = latest.t - prev.t;
    // 元数据原样保留（血量/手持/体型等），只有位置/朝向延展
    const out = { ...d };
    if (span > 0) {
      const k = (atMs - latest.t) / span;
      out.x = d.x + (d.x - p.x) * k;
      out.y = d.y + (d.y - p.y) * k;
      out.z = d.z + (d.z - p.z) * k;
      // 朝向外推容易跨 ±π 引入整圈旋转，这里保守取最近一份朝向，位置照常外推即可
    }
    return { a: out, b: out, alpha: 0, extrapolating: true, t: atMs };
  }

  _clone(d) {
    return {
      x: d.x, y: d.y, z: d.z, yaw: d.yaw, pitch: d.pitch,
      size: d.size, health: d.health, hold: d.hold, ride: d.ride, veh: d.veh,
      tp: d.tp, mt: d.mt, onGround: d.onGround,
    };
  }
}