// 职责：自适应渲染分辨率的**纯决策逻辑**（不碰 DOM / WebGL，可在 Node 里直接跑断言）。
//
// 为什么单独抽出来：Game 里那套老逻辑会在「帧率富余」时一档档升到 1.0×，
// 而 1.0× 会跨过 _useUpscale() 的 0.98 判据 —— 整条渲染路径从
// 「低分辨率 RT + 升采样」硬切成「原生直渲」，观感就是「画面突然变很清楚、
// 连环境光色调都变了」。之后像素量翻倍又掉帧、再降回来，来回横跳。
// 现在自动模式的天花板钉死在 CEIL(< UPSCALE_LIMIT)，路径永远不切。
// 想用真正的 1.0× 原生渲染，必须在设置面板把「渲染分辨率」手动钉成 100%。

export const ADAPT = {
  FLOOR: 0.5,           // 实测甜点：再低画面发虚，收益递减
  CEIL: 0.95,           // 自动模式上限，必须 < UPSCALE_LIMIT
  UPSCALE_LIMIT: 0.98,  // 与 Game._useUpscale() 共用的唯一判据
  DROP: 42,             // 低于此帧率降档
  RAISE: 50,            // 高于此帧率就升档：实测 53fps 卡在 56 阈值下永远升不上去，画质被锁死
                        // 42(DROP)~50(RAISE) 留 8fps 死区 + 5s 升档冷却，不会横跳
  DROP_STEP: 0.08,      // 实测 0.15 一刀砍 20% 画质太狠：0.75→0.60 要十几秒才升回
                        // 改温和降档，仍比升档(0.06)快，保住防卡顿响应
  RAISE_STEP: 0.06,     // 回升略快于降档步长的 3/4，20s 内能爬回目标画质
  MIN_INTERVAL: 2000,   // ms：改 drawingBuffer 本身有成本，别频繁做
  RAISE_COOLDOWN: 3000, // ms：降档后 3s 冷却（旧 5s 太长，测试期根本爬不回来）
};

/**
 * TSR 开启时自动模式的上限（纯函数，Node 可测）。
 * 仍以 ADAPT.CEIL 为硬上限；override 只用于 URL ?tsrscale= 的 A/B，允许把它抬高但绝不越过硬上限。
 */
export function tsrScaleCap(override, autoCeil) {
  const base = Number(autoCeil) || 0.78;
  const cap = override ? Math.max(base, Number(override) || base) : base;
  return Math.min(ADAPT.CEIL, cap);
}

// state: { scale, lastChange, lastDrop }；now 单位 ms（performance.now()）。
// opts 可选 { ceil, floor }：TSR 开启时把自动区间压到「DLSS Quality 等效」的 0.5~0.78×，
//   那里时域重建才有足够相位与信息增益；不传则完全保持原有 0.5~0.95× 行为。
// 返回 null = 本帧不动；否则返回新的 { scale, lastChange, lastDrop }。
// ⚠ 只读入参、不改入参：调用方拿到结果再落到 Game 的字段上，避免半更新状态。
export function adaptScaleDecision(state, fps, now, opts) {
  const ceil = opts && isFinite(opts.ceil) ? opts.ceil : ADAPT.CEIL;
  const floor = opts && isFinite(opts.floor) ? opts.floor : ADAPT.FLOOR;
  const s = Number(state.scale);
  if (!isFinite(s) || !isFinite(fps) || fps <= 0) return null;
  if (now - state.lastChange < ADAPT.MIN_INTERVAL) return null;

  let next = s;
  let dropped = false;
  if (fps < ADAPT.DROP && s > floor) {
    next = Math.max(floor, s - ADAPT.DROP_STEP);
    dropped = true;
  } else if (fps > ADAPT.RAISE && s < ceil) {
    // 刚降过档就别急着升回去：那是横跳最常见的一拍。
    if (now - state.lastDrop < ADAPT.RAISE_COOLDOWN) return null;
    next = Math.min(ceil, s + ADAPT.RAISE_STEP);
  } else {
    return null;
  }

  // 硬护栏：无论入参被谁写成 1.0，自动模式的结果永远落在超分区间内。
  next = Math.max(floor, Math.min(ceil, next));
  // 只过滤「实际没变」，阈值必须很小：0.5 起步、步长 0.04 时最后一档是 0.94→0.95
  // （差 0.01），用旧的 0.01 判据会把这一步吃掉，永远卡在 0.94 上不去。
  if (Math.abs(next - s) < 1e-4) return null;
  return {
    scale: next,
    lastChange: now,
    lastDrop: dropped ? now : state.lastDrop,
  };
}
