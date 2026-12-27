// 落失校园 · 数值与文案配置（纯数据，方便单独调平衡）

// 失落地块（多块可选，每块只取主地图里中心附近的一小片 → 加载轻、雾更浓）。
// r=可活动半径（雾墙半径 = r+2.5）；loadR=只实例化近处模型的距离；track=是否保留 400m 跑道大件。
// ⚠ 坐标全部取自线上主地图 editor-scene.json，改之前先对一遍线上布置。
export const ZONES = [
  {
    id: 'playground', name: '迷雾操场', sub: '失落地块 01',
    blurb: '塑胶跑道上的开阔失落地。场地最大、转圜余地足，适合练走位与风筝成群雾尘。',
    x: 35, z: -52, r: 33, spawnX: 35, spawnZ: -45,
    time: 0.82, fogColor: 0x152a3c, fogColor2: 0x1c3e52, fogDensity: 0.034, far: 92, loadR: 70, track: true,
  },
  {
    id: 'plaza', name: '教学楼前', sub: '失落地块 02',
    blurb: '教学楼南侧的林荫空地，楼影压着雾。试卷怪会从暗处飘出来，回旋空间比操场小一圈。',
    x: 2, z: 24, r: 25, spawnX: 2, spawnZ: 20,
    time: 0.86, fogColor: 0x132838, fogColor2: 0x183446, fogDensity: 0.042, far: 84, loadR: 50, track: false,
  },
  {
    id: 'pine', name: '松林小径', sub: '失落地块 03',
    blurb: '松树夹道的窄林带，雾最浓、场地最窄。贴脸雾尘与冲撞课桌的压迫感拉满。',
    x: 90, z: 22, r: 24, spawnX: 84, spawnZ: 22,
    time: 0.9, fogColor: 0x10242e, fogColor2: 0x143240, fogDensity: 0.052, far: 76, loadR: 42, track: false,
  },
];
export const DEFAULT_ZONE = ZONES[0];

export const PLAYER_DEF = {
  maxHp: 100,
  speed: 6.0,
  sprint: 1.38,
  jumpV: 7.4,
  radius: 0.45,
  eye: 1.2,           // 球心到眼睛的高度差（球心贴地 y=0.45 → 眼高 1.65）
  fireRate: 5.2,      // 发/秒
  magSize: 12,        // 弹匣容量（打空自动换弹，R 手动换弹）
  reloadTime: 0.95,   // 换弹时长（秒）
  damage: 15,
  range: 58,
  critChance: 0.08,
  critMult: 1.8,
  spread: 0.012,      // 弧度
  pierce: 0,
  bullets: 1,
  magnet: 4.2,
  xpMult: 1,
  novaCd: 8,
  novaDmg: 34,
  novaRadius: 6.5,
  // ---- 技能 Lv.1 基础值（技能默认全部未学，升级三选一里「解锁」；后续等级成长在 LostMode._recomputeStats）----
  volleyCount: 6,      // 追踪粉笔：支数 / 单支伤害 / 冷却
  volleyDmg: 10,
  volleyCd: 6,
  orbitCount: 2,       // 环绕飞剑：把数 / 单次伤害 / 环绕半径(m) / 角速度(rad/s)，常驻无冷却
  orbitDmg: 16,
  orbitRadius: 3.0,
  orbitSpeed: 2.2,
  missileCount: 2,     // 铃音飞弹：每轮枚数 / 伤害 / 爆炸半径(m) / 冷却
  missileDmg: 20,
  missileSplash: 2.0,
  missileCd: 2.6,
  shieldAmt: 45,       // 净化护盾：吸收量 / 回血 / 持续秒数 / 冷却
  shieldHeal: 12,
  shieldTime: 5,
  shieldCd: 15,
  freezeRadius: 9,     // 凝雾领域：半径 / 冻结秒数（Boss 按 35% 计）/ 瞬间伤害 / 冷却
  freezeTime: 2.5,
  freezeDmg: 18,
  freezeCd: 16,
  thunderCount: 3,     // 惊雷点名：落雷道数（优先劈血最多的怪）/ 主目标伤害 / 溅射比例 / 溅射半径 / 冷却
  thunderDmg: 40,
  thunderSplash: 0.4,
  thunderRadius: 2.8,
  thunderCd: 10,
};

// 技能表：默认一个都没有（P.skillLv 为空），升级三选一抽到「解锁」才学会；
// 已有技能每次升级可继续强化（效果与属性随等级成长，maxLv 封顶）。键位 1..N 按习得顺序自动分配。
export const SKILLS = [
  { id: 'nova', name: '雾爆', icon: '爆', rarity: 1, maxLv: 5, kind: 'active',
    auto: '自动：有怪贴近时释放', desc: '以自身为中心爆发雾能，范围伤害并击退近身怪。' },
  { id: 'volley', name: '追踪粉笔', icon: '追', rarity: 1, maxLv: 5, kind: 'active',
    auto: '自动：场上有怪时释放', desc: '射出多支自动拐弯追踪怪物的粉笔。' },
  { id: 'orbit', name: '环绕飞剑', icon: '剑', rarity: 2, maxLv: 5, kind: 'orbit',
    auto: '常驻：飞剑环绕自身，触碰怪物即切割', desc: '数把粉笔飞剑环绕身侧旋转，持续切割触碰到的怪。' },
  { id: 'missile', name: '铃音飞弹', icon: '铃', rarity: 2, maxLv: 5, kind: 'active',
    auto: '自动：场上有怪时轮番射出', desc: '每隔数秒射出追踪飞弹，命中后小范围爆炸并溅射。' },
  { id: 'shield', name: '净化护盾', icon: '盾', rarity: 2, maxLv: 5, kind: 'active',
    auto: '自动：生命较低时释放', desc: '获得护盾吸收伤害并回复生命。' },
  { id: 'freeze', name: '凝雾领域', icon: '凝', rarity: 2, maxLv: 5, kind: 'active',
    auto: '自动：多只怪贴脸时释放', desc: '冻结周围一定范围内的怪并造成伤害。' },
  { id: 'thunder', name: '惊雷点名', icon: '雷', rarity: 3, maxLv: 5, kind: 'active',
    auto: '自动：场上有 2 只以上怪时释放', desc: '召唤落雷优先劈血最多的怪，落点小范围溅射。' },
];
export const SKILLS_BY_ID = Object.fromEntries(SKILLS.map((sk) => [sk.id, sk]));

// 怪物表：hp / 速度 / 伤害 / 半径 / 经验 / 模型放大
export const MONSTERS = {
  wisp: {
    name: '雾尘', hp: 26, speed: 4.5, dmg: 6, radius: 0.55, xp: 3,
    meleeRange: 1.25, attackCd: 0.95, scale: 1.0, hover: 1.15,
  },
  paper: {
    name: '试卷怪', hp: 36, speed: 3.6, dmg: 8, radius: 0.62, xp: 5,
    ranged: true, keep: 11, fireCd: 2.3, projSpeed: 11, projDmg: 8, scale: 1.0, hover: 1.45,
  },
  desk: {
    name: '课桌怪', hp: 115, speed: 2.7, dmg: 15, radius: 1.0, xp: 10,
    charge: true, chargeRange: 13, chargeCd: 4.2, chargeSpeed: 10.5, chargeTime: 0.9, attackCd: 1.2,
    scale: 1.0, hover: 0,
  },
  boss: {
    name: '广播怪', hp: 1900, speed: 2.3, dmg: 18, radius: 2.0, xp: 90,
    boss: true, scale: 1.0, hover: 4.1,
  },
};

// 波次：6 波，最后一波 Boss
export const WAVES = [
  { n: 1, dur: 22, count: 8, types: ['wisp'] },
  { n: 2, dur: 23, count: 11, types: ['wisp', 'wisp', 'paper'] },
  { n: 3, dur: 24, count: 13, types: ['wisp', 'paper', 'desk'] },
  { n: 4, dur: 25, count: 16, types: ['wisp', 'wisp', 'paper', 'paper', 'desk'] },
  { n: 5, dur: 26, count: 19, types: ['wisp', 'paper', 'paper', 'desk', 'desk'] },
  { n: 6, dur: 999, boss: true },
];
export const MAX_ALIVE = 34;

// 升级三选一卡池（所有效果在 LostMode 的 _recomputeStats / _chooseCard 里实现）
export const UPGRADES = [
  { id: 'dmg', name: '粉笔加量', icon: '伤', rarity: 1, max: 5, desc: '所有伤害 +25%' },
  { id: 'rate', name: '连射机构', icon: '速', rarity: 1, max: 4, desc: '射击速度 +22%' },
  { id: 'multi', name: '三叉粉笔', icon: '叉', rarity: 3, max: 2, desc: '每次多射出 2 发粉笔' },
  { id: 'pierce', name: '穿透笔芯', icon: '穿', rarity: 2, max: 3, desc: '粉笔可多穿透 1 个怪' },
  { id: 'crit', name: '精准暴击', icon: '暴', rarity: 1, max: 3, desc: '暴击率 +12%，暴击伤害 +30%' },
  { id: 'hp', name: '强健体魄', icon: '体', rarity: 1, max: 4, desc: '生命上限 +30，并回复 30' },
  { id: 'regen', name: '缓慢再生', icon: '生', rarity: 2, max: 3, desc: '每秒回复 1.5 点生命' },
  { id: 'speed', name: '疾跑鞋', icon: '跑', rarity: 1, max: 3, desc: '移动速度 +12%' },
  { id: 'magnet', name: '磁力书包', icon: '吸', rarity: 1, max: 3, desc: '经验晶球吸取范围 +2.5m' },
  { id: 'xp', name: '经验徽章', icon: '验', rarity: 2, max: 3, desc: '获得经验 +25%' },
  { id: 'heal', name: '嗜血铅笔', icon: '血', rarity: 2, max: 3, desc: '每击杀一个怪回复 3 点生命' },
];

export const RARITY = {
  1: { label: '普通', color: '#2f7fd0' },
  2: { label: '稀有', color: '#7a4fd8' },
  3: { label: '传说', color: '#b07a12' },
};
