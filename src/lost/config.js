// 落失校园 · 数值与文案配置（纯数据，方便单独调平衡）

// 失落地块（多块可选，每块只取主地图里中心附近的一小片 → 加载轻、雾更浓）。
// r=可活动半径（雾墙半径 = r+2.5，边界全息墙在 r 处）；loadR=只实例化近处模型的距离；track=是否保留 400m 跑道大件。
// ⚠ 坐标全部取自线上主地图 editor-scene.json，改之前先对一遍线上布置。
export const ZONES = [
  {
    id: 'playground', name: '迷雾操场', sub: '失落地块 01',
    blurb: '塑胶跑道上的开阔失落地，范围最大。陨石与断墙散布其间，适合绕着障碍风筝成群雾尘。',
    x: 35, z: -52, r: 46, spawnX: 35, spawnZ: -45,
    time: 0.82, fogColor: 0x152a3c, fogColor2: 0x1c3e52, fogDensity: 0.040, far: 84, loadR: 72, track: true,
  },
  {
    id: 'plaza', name: '教学楼前', sub: '失落地块 02',
    blurb: '教学楼南侧的林荫空地，楼影压着雾。断墙与废墟把场地切成几块，回旋空间比操场小一圈。',
    x: 2, z: 24, r: 36, spawnX: 2, spawnZ: 20,
    time: 0.86, fogColor: 0x132838, fogColor2: 0x183446, fogDensity: 0.046, far: 76, loadR: 60, track: false,
  },
  {
    id: 'pine', name: '松林小径', sub: '失落地块 03',
    blurb: '松树夹道的窄林带，雾最浓、场地最窄。贴脸雾尘与冲撞课桌的压迫感拉满。',
    x: 90, z: 22, r: 34, spawnX: 84, spawnZ: 22,
    time: 0.9, fogColor: 0x10242e, fogColor2: 0x143240, fogDensity: 0.052, far: 70, loadR: 56, track: false,
  },
  {
    id: 'court', name: '迷雾篮球场', sub: '失落地块 04',
    blurb: '篮板与看台围出的半开放球场，视野开阔却缺少掩体。远程试卷怪与冲刺扫帚怪交叉封锁。',
    x: -36, z: -14, r: 32, spawnX: -36, spawnZ: -8,
    time: 0.84, fogColor: 0x162738, fogColor2: 0x1d3c50, fogDensity: 0.045, far: 78, loadR: 62, track: false,
  },
  {
    id: 'library', name: '图书馆后巷', sub: '失落地块 05',
    blurb: '书架废墟与窄道交错，视线被墙垛切碎。适合贴墙拉扯，但要留神拐角冲出的课桌怪。',
    x: -24, z: 62, r: 33, spawnX: -24, spawnZ: 56,
    time: 0.88, fogColor: 0x112432, fogColor2: 0x173244, fogDensity: 0.048, far: 74, loadR: 58, track: false,
  },
  {
    id: 'canteen', name: '食堂废墟', sub: '失落地块 06',
    blurb: '倾倒餐桌与铁架把空地割成迷宫，爆竹粉笔最容易贴脸引爆。范围中等，压力密集。',
    x: 66, z: -34, r: 35, spawnX: 66, spawnZ: -28,
    time: 0.87, fogColor: 0x182632, fogColor2: 0x22394a, fogDensity: 0.047, far: 76, loadR: 60, track: false,
  },
  {
    id: 'roof', name: '教学楼天台', sub: '失落地块 07',
    blurb: '雾气最薄的制高点，活动半径最小。几乎无处可退，只能靠走位与火力硬扛成群精英。',
    x: 10, z: -92, r: 30, spawnX: 10, spawnZ: -86,
    time: 0.80, fogColor: 0x1a2a3d, fogColor2: 0x244256, fogDensity: 0.038, far: 82, loadR: 66, track: false,
  },
  {
    id: 'deskhall', name: '课桌大厅 · 广播室', sub: '失落地块 08 · Boss 战场',
    blurb: '一整张超巨型课桌平面，广播器立在正中，怪群聚在桌沿外。躲锁定激光与场地切割，浓雾里拆黑暗装置，持久音波时打掉外露电线令其瘫痪；打至 1% 会被吸进腹中，拆除中央核心即胜。',
    x: 160, z: -40, r: 56, spawnX: 160, spawnZ: -18,
    time: 0.86, fogColor: 0x1a1728, fogColor2: 0x2c2444, fogDensity: 0.016, far: 120, loadR: 92, track: false,
    bossArena: true,
  },
];
export const DEFAULT_ZONE = ZONES[0];

// 落失校园 · 玩法模式：标准 / 三档困难 / 两档创新
// hp/dmg/speed/elite/bossHp=怪物侧倍率；regen/xp=玩家侧倍率；dynStart=开局动态难度系数
// timeLimit=倒计时撤离秒数；bossRush=四连 Boss 特殊波次表
export const MODES = [
  { id: 'standard', name: '失落地带', sub: '标准十波', tag: '常规', rarity: 1,
    blurb: '标准十波 + 广播怪，通关后可进无尽。',
    hp: 1, dmg: 1, speed: 1, elite: 1, bossHp: 1, regen: 1, xp: 1, dynStart: 1.25 },
  { id: 'hard', name: '黄昏警戒', sub: '困难 I', tag: '困难', rarity: 2,
    blurb: '怪物生命 ×1.3、伤害 ×1.2、精英 ×1.3，回血词条效果 -20%。',
    hp: 1.3, dmg: 1.2, speed: 1.05, elite: 1.3, bossHp: 1.25, regen: 0.8, xp: 1.15, dynStart: 1.45 },
  { id: 'nightmare', name: '深夜封校', sub: '困难 II', tag: '噩梦', rarity: 3,
    blurb: '怪物生命 ×1.8、伤害 ×1.5、精英 ×1.6，回血词条减半，Boss ×1.7。',
    hp: 1.8, dmg: 1.5, speed: 1.10, elite: 1.6, bossHp: 1.7, regen: 0.5, xp: 1.3, dynStart: 1.70 },
  { id: 'hell', name: '零号警报', sub: '困难 III', tag: '炼狱', rarity: 3,
    blurb: '怪物生命 ×2.5、伤害 ×2.0、精英 ×2.0、Boss ×2.4，回血词条归零。',
    hp: 2.5, dmg: 2.0, speed: 1.15, elite: 2.0, bossHp: 2.4, regen: 0, xp: 1.5, dynStart: 2.05 },
  { id: 'blitz', name: '限时突围', sub: '创新 · 180 秒', tag: '竞速', rarity: 2,
    blurb: '180 秒内撑到撤离即胜；怪物更快、经验 ×1.65、射速 +20%，波次节奏压缩。',
    hp: 0.85, dmg: 1.05, speed: 1.15, elite: 1.15, bossHp: 0.85, regen: 1, xp: 1.65, dynStart: 1.40,
    timeLimit: 180, rateBonus: 1.2 },
  { id: 'bossrush', name: '广播连战', sub: '创新 · 四连 Boss', tag: '连战', rarity: 3,
    blurb: '取消普通十波：8 波里 4 只广播怪轮番登场，每只带小怪护卫；经验 ×1.5，回血 +20%。',
    hp: 0.95, dmg: 1.05, speed: 1.05, elite: 1.15, bossHp: 0.55, regen: 1.2, xp: 1.5, dynStart: 1.55,
    bossRush: true },
  { id: 'bossduel', name: '广播器 · 直面', sub: '创新 · Boss 直入', tag: 'Boss', rarity: 3,
    blurb: '跳过全部普通波次，直接进巨大广播器机制战：锁定激光、10m 浓雾拆装置、切割场地、20s 音波拆电线、1% 血吞入腹中拆核心。',
    hp: 1, dmg: 1, speed: 1.05, elite: 1, bossHp: 0.65, regen: 1.2, xp: 1.6, dynStart: 1.30,
    bossDuel: true },
];
export const MODES_BY_ID = Object.fromEntries(MODES.map((m) => [m.id, m]));

export const PLAYER_DEF = {
  maxHp: 100,
  speed: 6.0,
  sprint: 1.38,
  jumpV: 7.4,
  radius: 0.45,
  eye: 1.2,           // 球心到眼睛的高度差（球心贴地 y=0.45 → 眼高 1.65）
  fireRate: 5.2,      // 发/秒
  magSize: 20,        // 弹匣容量（打空自动换弹，R 手动换弹）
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
  regenRate: 0,       // 脱战回血已移除；回血仅来自金色词条 / 技能 / 被动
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
  chainCount: 4,       // 连锁电弧：弹跳目标数 / 单次伤害 / 弹跳距离 / 冷却
  chainDmg: 22,
  chainRange: 7.5,
  chainCd: 5.5,
  meteorCount: 3,      // 天降陨石：每轮颗数 / 伤害 / 爆炸半径 / 冷却
  meteorDmg: 36,
  meteorRadius: 2.8,
  meteorCd: 8.5,
  droneCount: 1,       // 浮游灯：台数 / 每发伤害 / 射速(发/秒) / 射程
  droneDmg: 9,
  droneRate: 1.7,
  droneRange: 17,
  boomCount: 2,        // 回旋粉笔：把数 / 伤害 / 投掷距离 / 冷却
  boomDmg: 24,
  boomRange: 15,
  boomCd: 5.2,
  bhDmg: 14,           // 引力黑洞：每跳伤害 / 半径 / 持续秒数 / 冷却
  bhRadius: 6.5,
  bhDur: 3.6,
  bhCd: 16,
  // ---- 第二批技能（10 个）Lv.1 基础值 ----
  bladeCount: 3,       // 万剑归宗：剑数 / 单剑伤害 / 落点半径 / 冷却
  bladeDmg: 26,
  bladeRadius: 5.5,
  bladeCd: 9,
  nukeDmg: 120,        // 核能粉笔：中心伤害 / 爆炸半径 / 冷却
  nukeRadius: 11,
  nukeCd: 26,
  barrageCount: 8,     // 齐射火箭：每轮枚数 / 单枚伤害 / 爆炸半径 / 冷却
  barrageDmg: 16,
  barrageRadius: 1.7,
  barrageCd: 7,
  leechDmg: 20,        // 吸血粉笔：伤害 / 回血比例 / 冷却（回血比例随级成长）
  leechRate: 0.25,
  leechCd: 5,
  turretDmg: 12,       // 自动炮台：伤害 / 射速 / 持续 / 冷却
  turretRate: 2.4,
  turretDur: 9,
  turretCd: 18,
  mirrorCount: 2,      // 镜像分身：分身数 / 伤害比例 / 持续 / 冷却
  mirrorRatio: 0.35,
  mirrorDur: 8,
  mirrorCd: 22,
  stormDmg: 10,        // 雷暴领域：每跳伤害 / 半径 / 持续 / 冷却
  stormRadius: 7,
  stormDur: 5,
  stormCd: 14,
  frostDmg: 8,         // 冰霜新星：伤害 / 减速幅度 / 持续 / 冷却（扩散波）
  frostSlow: 0.45,
  frostDur: 2.6,
  frostCd: 11,
  mineCount: 3,        // 地雷布设：颗数 / 单颗伤害 / 爆炸半径 / 冷却
  mineDmg: 48,
  mineRadius: 3.4,
  mineCd: 12,
  echoCount: 3,        // 回响弹幕：齐射次数 / 每次伤害比例 / 冷却（延迟复读射击）
  echoRatio: 0.45,
  echoCd: 10,
};

// 雾能过载（玩家主动爆发）：粉笔枪直接命中 / 击杀充能，满槽后可手动释放
export const OVERDRIVE = {
  max: 100,          // 槽满值
  hitGain: 0.35,     // 直接命中（粉笔枪 / 榴弹直击）：只作辅助，主力靠击杀
  critGain: 0.8,     // 暴击命中
  killGain: 3.2,     // 击杀基础充能（精英 = 基础 × eliteMul，Boss = bossGain）
  eliteMul: 4,
  bossGain: 20,
  comboGain: 0.35,   // 连杀额外充能 / 每 1 连杀（上限 10 连杀）
  falloff: 0.55,     // 边际递减：槽每满 10%，充能 × (1 - falloff × 0.1)，接近满槽时约剩一半
  comboFalloff: 6,   // 连杀充能从第几连杀开始递减（防滚雪球）
  buffTime: 5.0,     // 爆发后的增益持续秒数
  fireMul: 1.55,     // 增益：射速倍率
  speedMul: 1.22,    // 增益：移速倍率
  dmgMul: 1.25,      // 增益：伤害倍率
  radius: 11.0,      // 爆发冲击半径(m)
  dmgBase: 7.5,      // 爆发伤害 = PLAYER_DEF.damage × dmgBase × P.damageMul
  bossFactor: 0.6,   // 对 Boss 的爆发伤害折扣
  stun: 1.6,         // 爆发后眩晕（减速）秒数
  slow: 0.22,        // 眩晕期间移速倍率
};
// 闪避冲刺：短距离爆发位移 + 起手无敌帧（E 键 / 触屏「冲刺」）
export const DASH = {
  cd: 1.15,          // 冷却（秒）
  time: 0.16,        // 位移持续（秒）
  speed: 22,         // 冲刺速度（米/秒）
  iframe: 0.24,      // 无敌帧（秒）
};

// 副武器「榴弹发射器」：按 F 与粉笔枪切换；抛物线弹道 + 范围爆炸
export const GRENADE_DEF = {
  name: '雾榴弹',
  magSize: 6,        // 弹巢容量（弹匣扩容每层 +2）
  reloadTime: 1.65,  // 换弹时长（弹匣扩容每层 ×0.9）
  fireRate: 0.62,    // 发/秒（约 1.6s 一发，明显慢于粉笔枪）
  damage: 105,       // 中心伤害（× 玩家伤害倍率）
  splash: 5.0,       // 爆炸半径(m)
  projSpeed: 25,     // 出膛初速
  gravity: 16,       // 重力加速度
  fuse: 2.4,         // 最长引信(秒)
};

// 技能表：默认一个都没有（P.skillLv 为空），升级三选一抽到「解锁」才学会；
// 已有技能每次升级可继续强化（效果与属性随等级成长，maxLv 封顶）。键位 1..5 按习得顺序自动分配，最多带 5 个。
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
  { id: 'chain', name: '连锁电弧', icon: '链', rarity: 2, maxLv: 5, kind: 'active',
    auto: '自动：场上有 2 只以上怪时释放', desc: '一道电弧命中最近的怪，并在附近怪之间连锁弹跳。' },
  { id: 'meteor', name: '天降陨石', icon: '陨', rarity: 3, maxLv: 5, kind: 'active',
    auto: '自动：场上有怪时释放', desc: '召唤陨石砸向怪群，落点预警后范围爆炸。' },
  { id: 'drone', name: '浮游灯', icon: '浮', rarity: 2, maxLv: 5, kind: 'drone',
    auto: '常驻：浮游灯环绕身侧，自动点射最近的怪', desc: '召唤悬浮的雾光灯跟随作战，持续向射程内最近的怪射击。',
    ups: ['伤害 +3，射速 +12%，射程 +1.5m', '伤害 +3，射速 +12%，射程 +1.5m，台数 +1', '伤害 +3，射速 +12%，射程 +1.5m', '伤害 +3，射速 +12%，射程 +1.5m，台数 +1', '伤害 +3，射速 +12%，射程 +1.5m'] },
  { id: 'boomerang', name: '回旋粉笔', icon: '旋', rarity: 2, maxLv: 5, kind: 'active',
    auto: '自动：场上有怪时抛出', desc: '掷出回旋粉笔，飞出后折返，来回穿透沿途的怪。' },
  { id: 'blackhole', name: '引力黑洞', icon: '洞', rarity: 3, maxLv: 5, kind: 'active',
    auto: '自动：场上有 3 只以上怪时释放', desc: '在怪群中心撕开引力井，持续吸附并绞伤范围内的怪。' },
  // ---- 第二批技能（10 个）：同样先抽到「解锁」，之后每级可继续强化 ----
  { id: 'blade', name: '万剑归宗', icon: '剑', rarity: 3, maxLv: 5, kind: 'active',
    auto: '自动：场上有 2 只以上怪时释放', desc: '以怪群中心为落点，万剑从天而降连续穿刺。' },
  { id: 'nuke', name: '核能粉笔', icon: '核', rarity: 3, maxLv: 5, kind: 'active',
    auto: '自动：场上有 4 只以上怪或 Boss 出现时释放', desc: '投掷一枚压缩粉笔核弹，落点延迟引爆，范围巨大。' },
  { id: 'barrage', name: '齐射火箭', icon: '箭', rarity: 2, maxLv: 5, kind: 'active',
    auto: '自动：场上有 2 只以上怪时释放', desc: '朝怪群方向连续齐射多枚火箭，各自小范围爆炸。' },
  { id: 'leech', name: '吸血粉笔', icon: '吸', rarity: 2, maxLv: 5, kind: 'active',
    auto: '自动：场上有怪时释放', desc: '射出一簇追踪血箭，造成伤害并按比例回复自身生命。' },
  { id: 'turret', name: '自动炮台', icon: '炮', rarity: 2, maxLv: 5, kind: 'active',
    auto: '自动：场上有 2 只以上怪时释放', desc: '在前方架设一座自动炮台，持续瞄准射击附近的怪。' },
  { id: 'mirror', name: '镜像分身', icon: '影', rarity: 3, maxLv: 5, kind: 'active',
    auto: '自动：场上有 3 只以上怪时释放', desc: '召唤镜像分身协同开火，持续一段时间。' },
  { id: 'storm', name: '雷暴领域', icon: '雷', rarity: 2, maxLv: 5, kind: 'active',
    auto: '自动：场上有 3 只以上怪时释放', desc: '在怪群间降下持续雷暴，周期性劈击范围内的怪。' },
  { id: 'frost', name: '冰霜新星', icon: '冰', rarity: 2, maxLv: 5, kind: 'active',
    auto: '自动：有怪贴近时释放', desc: '以自身为中心释放扩散冰环，伤害并大幅减速沿途的怪。' },
  { id: 'mine', name: '地雷布设', icon: '雷', rarity: 2, maxLv: 5, kind: 'active',
    auto: '自动：脚下有怪接近时释放', desc: '在周围埋下数颗感应地雷，怪靠近即引爆造成范围伤害。' },
  { id: 'echo', name: '回响弹幕', icon: '响', rarity: 3, maxLv: 5, kind: 'active',
    auto: '自动：开火后释放', desc: '记录当前 1.5s 的射击，延迟后朝原目标方向复射一轮弹幕。' },
];
export const SKILLS_BY_ID = Object.fromEntries(SKILLS.map((sk) => [sk.id, sk]));

// 怪物表：hp / 速度 / 伤害 / 半径 / 经验 / 模型放大
// ⚠ 开局难度：第一波只放慢速近战雾尘；远程/冲刺/坦克随波次逐步登场
export const MONSTERS = {
  wisp: {
    name: '雾尘', hp: 48, speed: 4.5, dmg: 8, radius: 0.55, xp: 3,
    meleeRange: 1.25, attackCd: 0.98, scale: 1.0, hover: 1.15,
  },
  paper: {
    name: '试卷怪', hp: 72, speed: 3.4, dmg: 11, radius: 0.62, xp: 6,
    ranged: true, keep: 11, fireCd: 2.5, projSpeed: 10.5, projDmg: 11, scale: 1.0, hover: 1.45,
  },
  broom: {
    name: '扫帚怪', hp: 62, speed: 5.4, dmg: 13, radius: 0.5, xp: 4,
    lunge: true, lungeRange: 8.2, lungeCd: 2.8, lungeSpeed: 12.0, lungeTime: 0.4,
    meleeRange: 1.3, attackCd: 0.85, scale: 1.0, hover: 0.95,
  },
  eraser: {
    name: '橡皮怪', hp: 90, speed: 3.1, dmg: 11, radius: 0.6, xp: 8,
    ranged: true, keep: 9.5, fireCd: 2.4, burst: 3, burstArc: 0.24, projSpeed: 10, projDmg: 11, scale: 1.0, hover: 1.15,
  },
  desk: {
    name: '课桌怪', hp: 190, speed: 2.7, dmg: 21, radius: 1.0, xp: 14,
    charge: true, chargeRange: 13.5, chargeCd: 4.5, chargeSpeed: 10.5, chargeTime: 0.92, attackCd: 1.25,
    scale: 1.0, hover: 0,
  },
  bucket: {
    name: '废纸篓怪', hp: 300, speed: 1.9, dmg: 23, radius: 0.95, xp: 18,
    meleeRange: 1.7, attackCd: 1.4, split: 2, scale: 1.0, hover: 0,
  },
  // ---- 高威胁怪种（第 5 波起逐步登场）----
  summoner: {
    name: '抄作业怪', hp: 165, speed: 2.5, dmg: 13, radius: 0.7, xp: 20,
    ranged: true, keep: 14, fireCd: 3.1, projSpeed: 8.5, projDmg: 12, scale: 1.0, hover: 1.3,
    summon: { cd: 6.2, count: 3, type: 'wisp' },
  },
  bomber: {
    name: '爆竹粉笔', hp: 95, speed: 5.4, dmg: 11, radius: 0.5, xp: 11,
    bomber: true, bombDmg: 36, bombRadius: 3.8, fuse: 1.0, scale: 1.0, hover: 1.0,
  },
  warden: {
    name: '监考老师', hp: 260, speed: 2.3, dmg: 17, radius: 0.85, xp: 26,
    ranged: true, keep: 12, fireCd: 2.0, burst: 5, burstArc: 0.16, projSpeed: 11.5, projDmg: 14,
    shieldHp: 200, shieldRegen: 14, scale: 1.0, hover: 1.2,
  },
  boss: {
    name: '巨大广播器', hp: 24000, speed: 0, dmg: 26, radius: 3.2, xp: 90,
    boss: true, stationary: true, scale: 2.6, hover: 4.1,
  },
};

// 开局保护：前 4 波沿用最初版本的慢节奏数值（第 5 波起才切到强化难度曲线）
export const LEGACY_MONSTERS = {
  wisp:     { hp: 24, speed: 4.2, dmg: 5,  attackCd: 1.0 },
  paper:    { hp: 34, speed: 3.4, dmg: 7,  fireCd: 2.7, projSpeed: 10, projDmg: 7 },
  broom:    { hp: 30, speed: 5.2, dmg: 7,  lungeRange: 7.5, lungeCd: 3.0, lungeSpeed: 12, lungeTime: 0.38, attackCd: 0.85 },
  eraser:   { hp: 44, speed: 3.1, dmg: 6,  fireCd: 2.6, projSpeed: 9.5, projDmg: 6 },
  desk:     { hp: 105, speed: 2.6, dmg: 13, chargeRange: 13, chargeCd: 4.8, chargeSpeed: 10.5, chargeTime: 0.9, attackCd: 1.3 },
  bucket:   { hp: 170, speed: 1.9, dmg: 15, attackCd: 1.5, split: 2 },
  summoner: { hp: 90, speed: 2.4, dmg: 8,  fireCd: 3.4, projSpeed: 8, projDmg: 7, summon: { cd: 6.5, count: 3, type: 'wisp' } },
  bomber:   { hp: 52, speed: 5.6, dmg: 6,  bombDmg: 24, bombRadius: 3.6, fuse: 0.9 },
  warden:   { hp: 150, speed: 2.2, dmg: 10, fireCd: 2.2, projSpeed: 11, projDmg: 8, shieldHp: 120, shieldRegen: 10 },
};
export const LEGACY_WAVES = [
  { n: 1, dur: 20, count: 6, types: ['wisp'] },
  { n: 2, dur: 22, count: 10, types: ['wisp', 'wisp', 'paper'] },
  { n: 3, dur: 24, count: 13, types: ['wisp', 'wisp', 'paper', 'broom'] },
  { n: 4, dur: 26, count: 16, types: ['wisp', 'paper', 'broom', 'eraser'], elite: 0.04 },
];

// 波次：10 波。第 10 波最终 Boss「广播怪」；打完 10 波后可选择进入无尽模式（无尽波次由 LostMode._waveDef 生成）。
// dur=本波时长(秒) count=本波怪数；开场慢：第 1 波只漏 6 只慢速雾尘。
export const WAVES = [
  { n: 1, dur: 20, count: 10, types: ['wisp'] },
  { n: 2, dur: 22, count: 16, types: ['wisp', 'wisp', 'paper'] },
  { n: 3, dur: 24, count: 22, types: ['wisp', 'wisp', 'paper', 'broom'] },
  { n: 4, dur: 26, count: 28, types: ['wisp', 'paper', 'broom', 'eraser'], elite: 0.06 },
  { n: 5, dur: 26, count: 38, types: ['wisp', 'wisp', 'paper', 'broom', 'desk', 'bomber'], elite: 0.07 },
  { n: 6, dur: 28, count: 48, types: ['wisp', 'paper', 'paper', 'eraser', 'desk', 'bucket', 'bomber'], elite: 0.09 },
  { n: 7, dur: 30, count: 58, types: ['wisp', 'broom', 'broom', 'eraser', 'desk', 'bucket', 'summoner'], elite: 0.11 },
  { n: 8, dur: 30, count: 68, types: ['wisp', 'broom', 'eraser', 'desk', 'bucket', 'summoner', 'warden'], elite: 0.14 },
  { n: 9, dur: 32, count: 78, types: ['wisp', 'paper', 'broom', 'eraser', 'desk', 'bucket', 'bucket', 'summoner', 'warden'], elite: 0.17 },
  { n: 10, dur: 999, boss: true },
];
export const MAX_ALIVE = 80;

// 精英修饰词：spawn 时按波次 elite 概率随机套一种到普通怪上（Boss 不套）；xp=经验倍率
export const ELITES = {
  swift:   { name: '迅捷', hp: 1.4, speed: 1.60, dmg: 1.05, scale: 1.0, xp: 3, color: 0x8ef6ff },
  tanky:   { name: '坦克', hp: 2.5, speed: 1.0, dmg: 1.35, scale: 1.3, xp: 3, color: 0xff8c3a },
  split:   { name: '分裂', hp: 1.45, speed: 1.0, dmg: 1.0, scale: 1.05, xp: 3, color: 0x8dff5a },
  vamp:    { name: '吸血', hp: 1.8, speed: 1.0, dmg: 1.05, scale: 1.1, xp: 3, color: 0xff4a6a },
};
export const ELITE_IDS = Object.keys(ELITES);

// 升级三选一卡池（所有效果在 LostMode 的 _recomputeStats / _chooseCard 里实现）
export const UPGRADES = [
  { id: 'dmg', name: '粉笔加量', icon: '伤', rarity: 1, max: 5, desc: '所有伤害 +25%' },
  { id: 'mag', name: '弹匣扩容', icon: '匣', rarity: 1, max: 5, desc: '弹匣容量 +8，换弹速度 +12%' },
  { id: 'rate', name: '连射机构', icon: '速', rarity: 1, max: 4, desc: '射击速度 +22%' },
  { id: 'multi', name: '三叉粉笔', icon: '叉', rarity: 3, max: 2, desc: '每次多射出 2 发粉笔' },
  { id: 'pierce', name: '穿透笔芯', icon: '穿', rarity: 2, max: 3, desc: '粉笔可多穿透 1 个怪' },
  { id: 'crit', name: '精准暴击', icon: '暴', rarity: 1, max: 3, desc: '暴击率 +12%，暴击伤害 +30%' },
  { id: 'hp', name: '强健体魄', icon: '体', rarity: 1, max: 4, desc: '生命上限 +30，并回复 30' },
  { id: 'regen', name: '缓慢再生', icon: '生', rarity: 3, max: 2, desc: '金色 · 每秒额外回复 0.7 点生命' },
  { id: 'speed', name: '疾跑鞋', icon: '跑', rarity: 1, max: 3, desc: '移动速度 +12%' },
  { id: 'magnet', name: '磁力书包', icon: '吸', rarity: 1, max: 3, desc: '经验晶球吸取范围 +2.5m' },
  { id: 'xp', name: '经验徽章', icon: '验', rarity: 2, max: 3, desc: '获得经验 +25%' },
  { id: 'heal', name: '嗜血铅笔', icon: '血', rarity: 3, max: 2, desc: '金色 · 每击杀一个怪回复 1.5 点生命' },
  { id: 'critMult', name: '红笔加粗', icon: '批', rarity: 2, max: 3, desc: '暴击伤害 +45%' },
  { id: 'bossDmg', name: '教研重点', icon: '研', rarity: 3, max: 3, desc: '金色 · 对精英与 Boss 伤害 +30%' },
  { id: 'dodge', name: '侧身躲闪', icon: '闪', rarity: 2, max: 3, desc: '移速 +8%，受击伤害 -10%' },
  { id: 'ammoSave', name: '省粉笔', icon: '省', rarity: 1, max: 3, desc: '每开火数次有 1 发不消耗弹药' },
  { id: 'precise', name: '精准罚写', icon: '准', rarity: 2, max: 3, desc: '暴击率 +6%，暴击额外 +25% 伤害' },
  { id: 'cover', name: '课桌掩护', icon: '掩', rarity: 3, max: 2, desc: '金色 · 每波开始获得 45 点护盾' },
];

// 被动表（26 条）：升级三选一抽到即生效；不限槽位，同被动可继续叠层。
// max=可叠层数（r3 金色/诅咒类为单层）；desc=每层效果；full=满 max 层的质变（无质变则留空）。
export const PASSIVES = [
  { id: 'fit', name: '体测达标', icon: '体', rarity: 1, max: 5,
    desc: '最大生命 +10%/层', full: '满 5 层：每局首次致死时自动以 30% 生命复活（每局 1 次）' },
  { id: 'morning', name: '早八冲刺', icon: '早', rarity: 1, max: 5,
    desc: '移速 +6%/层；脱战 3s 后额外 +15%', full: '满 5 层：脱战额外移速提升到 +30%' },
  { id: 'nightread', name: '夜读专注', icon: '读', rarity: 2, max: 5,
    desc: '暴击率 +5%/层；暴击后 2s 内射速 +5%/层', full: '满 5 层：暴击附加 1s 感电（CD 2s）' },
  { id: 'chalkbag', name: '粉笔袋扩容', icon: '袋', rarity: 1, max: 5,
    desc: '技能冷却 -6%/层；施放技能后 2s 内下一个技能冷却再 -10%', full: '满 5 层：该额外减免提升到 -20%（不可自我连锁）' },
  { id: 'magnetp', name: '磁吸体质', icon: '磁', rarity: 1, max: 5,
    desc: '吸取范围 +15%/层；拾取晶球后 1s 移速 +5%/层', full: '满 5 层：自动吸取全场晶球，经验 +10%' },
  { id: 'jointpunt', name: '连坐', icon: '连', rarity: 2, max: 5,
    desc: '击杀时对最近敌人溅射本次伤害 30%/层', full: '满 5 层：溅射可连锁 2 次，溅射范围 +50%' },
  { id: 'counter', name: '反手举报', icon: '举', rarity: 2, max: 5,
    desc: '受击后 2s 内下一发伤害 +40%（每层 +10%）', full: '满 5 层：反击附带击退与 1s 沉默（5s 内最多触发 1 次）' },
  { id: 'redo', name: '错题重做', icon: '错', rarity: 2, max: 5,
    desc: '连续命中同一目标每次伤害 +4%/层（最多叠 5 层，换目标重置）', full: '满 5 层：叠满 5 层时追加一次 150% 伤害爆发' },
  { id: 'rush', name: '考前突击', icon: '突', rarity: 2, max: 5,
    desc: '生命低于 40% 时伤害 +25%/层、移速 +10%/层', full: '满 5 层：低血时获得 2s 无敌（CD 45s）' },
  { id: 'fogwalker', name: '雾中行者', icon: '行', rarity: 2, max: 5,
    desc: '雾边（距边界 10m 内）移速 +10%/层、敌人移速 -15%/层', full: '满 5 层：雾边静止 1s 后隐身 2s（攻击或受击破除）' },
  { id: 'echo', name: '雾散回响', icon: '响', rarity: 2, max: 5,
    desc: '离开雾边时回复 5%/层 生命（CD 10s）', full: '满 5 层：回复翻倍并解除受击硬直' },
  { id: 'fogcrit', name: '雾里看花', icon: '花', rarity: 2, max: 5,
    desc: '雾边对敌人伤害 +10%/层', full: '满 5 层：雾边暴击率 +15%' },
  { id: 'lamp', name: '路灯导航', icon: '灯', rarity: 2, max: 5,
    desc: '贴靠边界光幕（距边界 3m 内）技能冷却 -10%/层，每 2s 回复 1% 生命', full: '满 5 层：光幕旁回复提升为每秒 1%' },
  { id: 'wallpass', name: '雾墙穿行', icon: '墙', rarity: 2, max: 5,
    desc: '贴上边界雾墙时 2s 内移速 +20%、下一发伤害 +30%（2.5s CD）', full: '满 5 层：触发时同时获得 2s 护盾（20 点）' },
  { id: 'rep', name: '课代表', icon: '课', rarity: 2, max: 5,
    desc: '升级三选一可刷新 1 次/层', full: '满 5 层：刷新次数 +1，且高稀有度权重 +15%' },
  { id: 'studentcard', name: '学生证', icon: '证', rarity: 2, max: 5,
    desc: '击杀掉落经验 +10%/层', full: '满 5 层：精英与 Boss 必掉额外大晶球（该怪经验翻倍）' },
  { id: 'nightowl', name: '夜猫子', icon: '猫', rarity: 2, max: 5,
    desc: '击杀经验 +12%/层', full: '满 5 层：暴击伤害 +30%' },
  { id: 'retake', name: '补考勇气', icon: '补', rarity: 3, max: 5,
    desc: '致死时以 20% 生命复活，每局 1 次（3 层起 2 次）', full: '满 5 层：复活后 5s 无敌' },
  { id: 'broadcast', name: '全校广播', icon: '播', rarity: 3, max: 1,
    desc: '每 20s 触发全屏声波：所有敌人减速 2s（每波开始重置计时）', full: '' },
  { id: 'deangaze', name: '教导主任的凝视', icon: '凝', rarity: 3, max: 1,
    desc: '对精英 / Boss 施加的控制时间 +50%；但自身受到的伤害 +10%', full: '' },
  { id: 'notes', name: '学霸笔记', icon: '笔', rarity: 3, max: 1,
    desc: '所有技能等级上限 +1（可升至 Lv.6）', full: '' },
  { id: 'curse', name: '挂科诅咒', icon: '咒', rarity: 3, max: 1,
    desc: '伤害 +30%；但每局经验 -15%', full: '' },
  { id: 'hospitalvip', name: '校医院VIP', icon: '医', rarity: 3, max: 1,
    desc: '受到的治疗效果 +50%；但最大生命 -10%', full: '' },
];
export const PASSIVES_BY_ID = Object.fromEntries(PASSIVES.map((p) => [p.id, p]));

export const RARITY = {
  1: { label: '普通', color: '#2f7fd0' },
  2: { label: '稀有', color: '#7a4fd8' },
  3: { label: '传说', color: '#b07a12' },
};
