// 钓鱼成长系统：等级 / 经验 / 装备 / 鱼种表 / 商店货。
// 存 localStorage（按账号隔离，游客独立）。玩法逻辑在 FamilyFun.js，这里只放数据与换算。
//
// 等级：xp 累积，每级所需 xp 递增（表见 LEVEL_XP）。等级带来：
//   ① 张力条「有效区」变宽（level * 0.012）② 咬钩等待变短 ③ 稀有鱼概率微增
// 装备（学币购买，永久）：rod（鱼竿）/ reel（线轮）/ bait（鱼饵，消耗品，按次计）

const KEY_PREFIX = 'fp_fish__';

// 每级所需经验（索引 = 等级-1）。1→2 要 30，之后每级 +18。
const LEVEL_XP = (() => {
  const a = [];
  for (let i = 0; i < 30; i++) a.push(30 + i * 18);
  return a;
})();
export const MAX_LEVEL = LEVEL_XP.length + 1;

// 鱼种表：until = 累计概率上界（0~1）、学币、经验、搏鱼难度（0~1，影响鱼游速/挣扎频率）
export const FISH = [
  { id: 'minnow',   name: '小鱼',  until: 0.60, coins: 10,  xp: 6,  diff: 0.15, color: 0x9aa7b0 },
  { id: 'carp',     name: '鲤鱼',  until: 0.90, coins: 30,  xp: 14, diff: 0.40, color: 0xc9a24a },
  { id: 'goldfish', name: '金鱼',  until: 0.98, coins: 80,  xp: 32, diff: 0.65, color: 0xe86a2a },
  { id: 'koi',      name: '锦鲤',  until: 1.00, coins: 300, xp: 90, diff: 0.90, color: 0xf2f2ea },
];

// 商店货：rod/reel 永久升级（3 阶），bait 消耗品（按次）。
export const FISH_SHOP = [
  {
    id: 'rod', name: '鱼竿', kind: 'rod', max: 3,
    levels: [
      { price: 0,   label: '竹竿',     desc: '基础鱼竿。有效区宽 22%。' },
      { price: 120, label: '碳素竿',   desc: '有效区宽 28%，咬钩等待 -15%。' },
      { price: 360, label: '镀金竿',   desc: '有效区宽 34%，咬钩等待 -30%。' },
    ],
  },
  {
    id: 'reel', name: '线轮', kind: 'reel', max: 3,
    levels: [
      { price: 0,   label: '木线轮',   desc: '基础线轮。进度累积速度 ×1.0。' },
      { price: 100, label: '金属线轮', desc: '进度累积 ×1.25。' },
      { price: 300, label: '静音线轮', desc: '进度累积 ×1.5。' },
    ],
  },
  {
    id: 'bait_basic', name: '蚯蚓饵', kind: 'bait', price: 25, desc: '10 次抛竿内稀有鱼概率 ×1.5。消耗品，钓一次用一次。',
    baitMul: 1.5, baitN: 10,
  },
  {
    id: 'bait_lux', name: '黄金饵', kind: 'bait', price: 80, desc: '10 次抛竿内稀有鱼概率 ×2.5，且咬钩更快。消耗品。',
    baitMul: 2.5, baitN: 10,
  },
];

export function emptyState() {
  return { level: 1, xp: 0, rod: 0, reel: 0, baitLeft: 0, baitMul: 1, total: 0, dex: {} };
}

export function loadState(account) {
  const key = KEY_PREFIX + (account || 'guest');
  try {
    const d = JSON.parse(localStorage.getItem(key) || 'null');
    if (d && typeof d === 'object') return Object.assign(emptyState(), d);
  } catch (e) { /* 损坏的存档当新建 */ }
  return emptyState();
}

export function saveState(account, st) {
  try { localStorage.setItem(KEY_PREFIX + (account || 'guest'), JSON.stringify(st)); } catch (e) { /* 存储不可用：本次会话内仍生效 */ }
}

// 当前等级升级所需 xp
export function xpNeed(level) {
  return LEVEL_XP[Math.min(level - 1, LEVEL_XP.length - 1)];
}

// 加经验并处理升级，返回 { leveled: bool, to: number }
export function addXp(st, n) {
  let leveled = false, to = st.level;
  st.xp += n;
  while (st.level < MAX_LEVEL && st.xp >= xpNeed(st.level)) {
    st.xp -= xpNeed(st.level);
    st.level += 1;
    leveled = true;
    to = st.level;
  }
  if (st.level >= MAX_LEVEL) st.xp = Math.min(st.xp, xpNeed(st.level));
  return { leveled, to };
}

// 搏鱼参数：由等级 + 鱼竿 + 鱼难度换算
//   zoneW：有效区宽度（0~1，越大越容易）
//   biteMul：咬钩等待倍率（越小越快）
//   reelMul：进度累积倍率
export function fightParams(st, fish) {
  const rodLv = st.rod || 0;
  const reelLv = st.reel || 0;
  const zoneW = Math.min(0.5, [0.22, 0.28, 0.34][rodLv] + (st.level - 1) * 0.012);
  const biteMul = [1, 0.85, 0.70][rodLv];
  const reelMul = [1, 1.25, 1.5][reelLv];
  const d = fish ? fish.diff : 0.3;
  return {
    zoneW,
    biteMul,
    reelMul,
    fishSpeed: 0.35 + d * 0.55,        // 鱼图标移动速度（条/s）
    jerk: 0.5 + d * 1.6,               // 挣扎突变频率（次/s）
    decayMul: 0.6 + d * 0.9,           // 不在有效区时进度衰减倍率
  };
}

// 按当前状态抽一条鱼（含鱼饵加成）
export function pickFish(st) {
  const bait = st.baitLeft > 0 ? (st.baitMul || 1) : 1;
  const r = Math.random();
  // 鱼饵：稀有区放大。把 r 在 [0.6, 0.9] 段映射到更靠后的位置
  let rr = r;
  if (bait > 1 && r > 0.55) {
    rr = 0.55 + (r - 0.55) * bait;
    if (rr > 0.999) rr = 0.999;
  }
  for (const f of FISH) if (rr < f.until) return f;
  return FISH[0];
}

export function consumeBait(st) {
  if (st.baitLeft > 0) st.baitLeft -= 1;
}

export function dexAdd(st, name) {
  st.dex[name] = (st.dex[name] || 0) + 1;
}
