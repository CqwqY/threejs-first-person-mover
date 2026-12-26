// 职责：集中管理所有可调参数，逻辑代码不允许硬编码数值（除了少量纯结构常量）。
// 修改这里即可调整手感，无需改动其它模块。

// 本地开发自动切换到本机后端：http 页面（localhost / 局域网 IP）走 ws://<hostname>:9000；
// 线上部署（Pages / App，https）走远程域名。?local 强制本地、?remote 强制线上。
// typeof 守卫保证 Node 探针 import 时不报错。
const __URL_PARAMS__ = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
const __LOCAL_DEV__ = !!__URL_PARAMS__ && (
  __URL_PARAMS__.has('local') || (!__URL_PARAMS__.has('remote') && location.protocol === 'http:')
);
const __LOCAL_HOST__ = typeof location !== 'undefined' && location.hostname ? location.hostname : 'localhost';
const __RELAY_WS__ = __LOCAL_DEV__ ? `ws://${__LOCAL_HOST__}:9000` : 'wss://game666.wenyazw.top';
const __RELAY_HTTP__ = __LOCAL_DEV__ ? `http://${__LOCAL_HOST__}:9000` : 'https://game666.wenyazw.top';

export const Config = {
  // 水平移动速度（单位：米/秒）
  MOVE_SPEED: 5,
  // Shift 加速倍率：实际速度 = MOVE_SPEED * SPRINT_MULTIPLIER
  SPRINT_MULTIPLIER: 1.6,
  // 跳跃初速度（向上，正值；米/秒）
  JUMP_VELOCITY: 6,
  // 喷气背包悬停/上升速度（米/秒）：空中按住空格以此速度持续上升
  JETPACK_LIFT: 5,
  // 重力加速度（向下，负值；米/秒^2）。负号表示方向朝 y 轴负方向。
  GRAVITY: -20,
  // ---- 斜面抓地（走上/停在斜坡上不再像踩冰一样下滑）----
  // 可站立坡度阈值：坡面法线的竖直分量（= cos 坡度角）不小于该值即视为「可走地面」。
  // 0.7 ≈ 45.6°，即坡度约 45° 以内可站立行走；更陡的面仍按墙面处理（被挡住 / 滑落，不能爬墙）。
  SLOPE_MAX_NORMAL_Y: 0.7,
  // 地面吸附距离（米）：脚底往下该范围内若存在可站立地面（坡面 / 盒顶 / 平地），
  // 就把玩家沿竖直方向吸附到该地面上，使上下坡时 y 紧跟坡面（下坡不掉空、上坡不陷入）。
  GROUND_SNAP_DISTANCE: 0.5,
  // 吸附的最大允许落差（米）：只在脚底与地面落差很小（正常贴地滑行）时才吸附。
  // 落差过大说明玩家正在下落；若仍吸附，会在离地尚远时被瞬间拉到地面并清零竖直速度，表现为「坠落震一下」。
  GROUND_SNAP_MAX_GAP: 0.15,
  // 吸附允许的最大下落速度（米/秒）：下落较快说明正在坠落，不吸附，交给碰撞解析正常着陆。
  GROUND_SNAP_MAX_FALL_SPEED: 2.0,
  // 上坡抓地强度（0~1）：在可站立斜面上，碰撞推出量的水平分量被抵消的比例。
  // 1 = 完全抵消（只沿竖直方向吸附到坡面，站得最稳、不下滑）；0 = 完全沿坡面法线推出（旧行为，会持续下滑）。
  SLOPE_GRIP: 1,

  // ---- complex 模式（室内 trimesh 碰撞）----
  // 单步子步的最大位移（米）：把一帧位移切成若干子步，保证每步子步位移不超过该值。
  // 这就是防穿透的**唯一不变式**：只要每步子步位移 ≤ 0.15m，即使 dt 抖动、速度突变，
  // 也不会有任何一步跨过薄楼板（0.12m）或薄墙（玩家 AABB 宽 0.8m，需要 >0.92m 才可能整体越过）。
  // 由此推得子步数 n = ceil(|Δ| / 该值)：
  //   · 常规行走（6 m/s、60fps → 0.1m）→ n = 1
  //   · 冲刺 + 下坠（|Δ| ≈ 0.35m）→ n = 3
  //   · 极速下落（|Δ| ≈ 3m）→ n = 20
  TRIMESH_SUBSTEP_MAX_DIST: 0.15,
  // 子步数的绝对安全上限：仅防御异常 dt / 速度导致的步数爆炸（如切回前台时 dt 被 clamp 前的极端值）。
  TRIMESH_SUBSTEP_HARD_MAX: 96,
  // 每个子步内去穿透（接触解析）的最大迭代次数：多面夹角（地板+墙）需要几轮才能收敛。
  TRIMESH_CONTACT_ITERATIONS: 6,
  // step-up 可自动跨上的最大台阶高度（米）：水平推进被竖直面挡住、抬升该高度后能继续走时自动上台阶。
  // 取约「角色高度的 40%」：角色高 1.6m → 1.6 × 0.4 = 0.64，低于此高度的矮墙/台阶自动迈上去。
  TRIMESH_STEP_UP_HEIGHT: 0.64,
  // 3D 宽相位的 XZ 格子尺寸（米）：大合并网格里用均匀格子把候选三角形限制在玩家附近。
  TRIMESH_CELL_SIZE: 2.0,
  // 3D 宽相位的 Y 分层高度（米）：多层建筑的各层三角形按 Y 分桶，
  // 否则各层会被压进同一格、层数一多就退化成全量遍历（收益归零）。
  TRIMESH_LAYER_HEIGHT: 2.0,
  // 烘焙分片：每累积这么多三角形就让出主线程一次，避免一次性遍历大模型卡住画面。
  TRIMESH_BAKE_CHUNK_TRIS: 20000,
  // 鼠标灵敏度：缩放鼠标移动量到旋转弧度
  MOUSE_SENSITIVITY: 0.002,
  // 手机触屏视角灵敏度：拖动像素到弧度的缩放（触屏拖动幅度通常大于鼠标位移，取更高值）
  TOUCH_SENSITIVITY: 0.014,
  // 骑车时的自由视角（仅电脑）：鼠标左右只转头看，不动车头；这是最大偏转角（度），
  // 取 150° 是为了还能回头看一眼，又不至于让「前/后」彻底分不清。
  RIDE_LOOK_MAX_DEG: 150,
  // 骑车相机的「跟随拉力」（1/秒）：相机水平朝向不是瞬间锁死在车头上，而是按这个速度缓动跟过去。
  // 越大越跟手（越小＝转弯时视角被慢慢拖过去、更迟）。约 5 时满舵（120°/s）落后约 25°。
  RIDE_CAM_LAG: 5,
  // 骑车相机的「回正力」（1/秒）：鼠标掰开的自由视角会按这个速度慢慢被拉回车头方向。
  // 越大回正越快（越小＝掰开后能保持更久）。0 = 永不回正（一直停在你摆的角度）。
  RIDE_CAM_RECENTER: 0.8,
  // 车停住时不拽镜头：驾驶位速度（米/秒）低于这个值就当作静止，回正力与跟随拉力**一起停掉**。
  // 等红灯/停下车转头看四周时，视角就停在你掰的地方，不会被一股力慢慢拉回车头方向。
  // 起步后（速度重新超过它）两层拉力自动恢复。0.5 约等于最高速 26 的 2%，正好吃掉滑行末尾的余速。
  RIDE_CAM_MIN_SPEED: 0.5,
  // 骑车相机「下沉 / 拉近」：默认第三人称是远且高（看不清车把），下面三项是骑乘时覆盖的值。
  // 第一人称：相机在眼睛基础上再下沉 RIDE_EYE_DROP 米，低头就能看见车把。
  RIDE_EYE_DROP: 0.45,
  // 第三人称：水平距离更近 + 抬高量更小 → 相机贴近车后、略高于车把，正好看得见把手。
  RIDE_CAM_DIST: 3.0,
  RIDE_CAM_LIFT: 0.22,
  // 玩家身高，也是相机离地高度（米）
  PLAYER_HEIGHT: 1.7,
  // 玩家碰撞半径（水平方向，用于边界限制）
  PLAYER_RADIUS: 0.4,
  // ---- 移动时模型疯狂旋转【已临时注释，待重启用】----
  // 自转角速度基数（弧度/秒）：人物一旦移动，模型就绕自身竖轴飞速打转
  // MODEL_SPIN_SPEED: 16,
  // 触发自转的最小移动速度（米/秒）：低于它视为站着不动，停止加速自转
  // MODEL_SPIN_MIN_SPEED: 0.2,
  // ---- 玩家骨骼动画（boy/girl 的 mixamorig 骨架 + Idle/Walk/Run 三段动画）----
  // 说明：角色实际移动速度（5 m/s，冲刺 8 m/s）远快于真人走路，若让动画严格跟速度走，
  // 腿会甩成风车且明显「脚底下打滑」，所以这里只做**观感映射**：速度换成权重与步频，不追求物理准确。
  ANIM_IDLE_MAX: 0.35,   // 低于该速度视为站立
  ANIM_WALK_FULL: 1.8,   // 到该速度完全是走路姿态
  ANIM_WALK_REF: 3.0,    // 走路动画的基准步速：timeScale = speed / 该值
  ANIM_RUN_START: 4.2,   // 超过该速度开始混入跑步
  ANIM_RUN_FULL: 6.2,    // 到该速度完全是跑步姿态
  ANIM_RUN_REF: 6.5,     // 跑步动画的基准步速
  ANIM_TIMESCALE_MIN: 0.55, // 步频下限（站着将动未动时也在微动，避免突然起停）
  ANIM_TIMESCALE_MAX: 1.9,  // 步频上限（再快就成风车了）
  // 第一人称走路晃动幅度（米）：上下起伏的峰值；左右摇摆为其 0.6 倍
  BOB_AMPLITUDE: 0.04,
  // 走路晃动相位推进速度（弧度/米）：越大步伐越急促；约每 1.6m 走完一个完整起伏周期
  BOB_SPEED: 1.8,
  // 地面尺寸（单位：米）。1 世界单位 = 1 米。宽沿 x，长沿 z。
  GROUND_WIDTH: 160,
  GROUND_DEPTH: 310,
  // 旧的正方形边长（兼容历史引用；当前场景用上面的宽/深矩形）
  GROUND_SIZE: 50,
  // 四周墙面高度，防止玩家走出去
  WALL_HEIGHT: 3,
  // 抬头 / 低头最大俯仰角（度），限制为接近 90° 但不到
  MAX_PITCH_DEG: 89,
  // 主循环 dt 上限（秒），防止页面切后台后恢复时帧间隔过大导致角色瞬移
  MAX_DELTA_TIME: 0.1,
  // 地面与墙体的基础配色
  GROUND_COLOR: 0x2f6f5f,
  WALL_COLOR: 0xffffff,
  WALL_OPACITY: 0.35,
  // 多人在线中继地址：本地开发走 ws://<hostname>:9000，线上走 wss://game666.wenyazw.top。
  RELAY_URL: __RELAY_WS__,
  RELAY_HTTP: __RELAY_HTTP__,

  // 一键隐藏 / 显示全部游戏 UI 的键（e.code）。截图、录屏、沉浸看画面用。
  // 见 src/util/UiVisibility.js（body 加类 + CSS 隐藏 body 直属 UI，加载屏豁免）。
  HIDE_UI_KEY: 'KeyH',
  MAP_KEY: 'KeyI',                // 地图索引追踪：俯视平面地图开关（为 NPC 寻路准备）
  FINE_KEY: 'KeyG',               // 历史保留键：扣分已统一走 F 长按，此键不再绑定（勿删，避免旧引用报错）
  RESET_KEY: 'KeyR',              // 复位回出生点（建造模式下 R 被旋转占用，Game 里会避让）

  // 数据采集（测帧率 + 加载耗时并上报服务端，供手机端性能分析）：
  // 采集时长（秒）—— 点设置里的「数据采集」按钮后采这么久再上报。
  // 取 20s：足够跨过自适应分辨率的收敛期（1s 节流 + 数拍调整），数据量仍很小。
  TELEMETRY_SECONDS: 20,
  // 上报接口路径（拼在 API_BASE 之后）。服务端见 server-remote/index.js 的 /api/telemetry。
  TELEMETRY_PATH: '/api/telemetry',

  // ---- 血量与战斗 ----
  HEALTH_MAX: 500,        // 血量上限（任何接口都不得超过这个值）
  RESPAWN_DELAY: 1.2,     // 死亡后自动重生的等待秒数
  // 投掷物默认参数（AI 未指定时使用；AI 指定的会被后端钳制到安全区间）
  PROJECTILE_SPEED: 18,   // 出手初速度（米/秒）
  PROJECTILE_RADIUS_MIN: 1,
  PROJECTILE_RADIUS_MAX: 20,
  DAMAGE_MIN: 1,
  DAMAGE_MAX: 120,        // 单次伤害上限，避免一击秒杀

  // ---- 玩家建造（家具）：允许摆放的范围 ----
  // 只允许把家具摆在下面这些矩形内（世界坐标 AABB，单位米）。矩形 = 编辑器场景里
  // 「编号 92 / 104」两栋大教学楼的占地范围。
  // ⚠ 这两组值是**实机校准**出来的（在编辑器「家具」页对着场景调好、保存到服务端），**不是**按
  //   collider 半宽算的 —— 早期用「物件位置 + collider 半宽高按 rotY=-90° 换算」，Z 对得上但 X 方向
  //   整体偏了 ~26 米，照那份算几乎放不进楼里。**别再按几何换算改这里**。
  // 运行时会先用服务端 /api/buildareas 的值覆盖（编辑器里改完即全服生效）；这里是拿不到服务端时的兜底。
  // 摆放点若落在所有矩形之外，会被吸附到最近的矩形边缘（不会真的放到楼外）。
  BUILD_AREAS: [
    { name: '教学楼111', minX: -116, maxX: -8, minZ: 56, maxZ: 136 }, // 场景 id 92（实机校准）
    { name: '行政楼',    minX: 21,   maxX: 91, minZ: 51, maxZ: 139 }, // 场景 id 104（实机校准）
  ],

  // ---- 电动车（双人载具）----
  VEHICLE_MODEL: '/models/scooter.glb',
  VEHICLE_POS: { x: -7, z: 144 }, // 停放点（未有人驾驶时固定停这里）
  VEHICLE_YAW: 0,                 // 停放时的朝向（弧度）
  VEHICLE_HEIGHT: 1.15,           // 归一化后的模型高度（米），按包围盒等比缩放
  VEHICLE_YAW_OFFSET: Math.PI,    // 模型自带朝向与"车头朝 -Z"之间的补偿角（弧度），必要时调这个
  VEHICLE_SPEED: 26,              // 骑乘时的最高前进速度（米/秒）
  VEHICLE_ACCEL: 20,              // 油门加速度（米/秒²）：越高起步越快（太小会感觉「车速缓慢上升」）
  VEHICLE_DRAG: 0.9,              // 松油门后的惯性阻力系数（越大滑得越短、越小越"溜"）
  VEHICLE_BRAKE: 30,              // 刹车减速度（米/秒²）
  VEHICLE_TURN: 2.1,              // 转向角速度（弧度/秒，满舵时）
  VEHICLE_STEER_SMOOTH: 14,       // 方向打进去 / 回正的平滑速度（越大越跟手、越小越"绵"）
  VEHICLE_REVERSE_RATIO: 0.45,    // 倒车最高速度 = 前进 × 它
  VEHICLE_KEY: 'KeyF',            // 上车/下车键
  VEHICLE_PROXIMITY: 2.6,         // 距离多远内可以上车（米）
  VEHICLE_SEAT_BACK: 0.95,        // 后座相对驾驶位向后偏移（米）
  VEHICLE_ID: 'scooter1',         // 载具标识，写进玩家状态用于配对前后座

  // ---- 夜间环境光下限（占正午基准的比例）----
  // 只抬夜晚的地板，白天 sunUp=1 仍是 100% 基准，昼夜对比保留。
  // 旧值 ambient=0.30 / hemi=0.25 / 背景=0：夜里三层叠乘（光照 × 时段 IBL ×
  // ambientRef 比例）后几乎全黑。想再亮/再暗就改这三个数。
  NIGHT_AMBIENT_MIN: 0.46,
  NIGHT_HEMI_MIN: 0.38,
  NIGHT_BG_MIN: 0.22,

  // ---- 昼夜循环 ----
  DAY_START: 0.35,   // 起始时刻（0 = 午夜，0.5 = 正午）
  // 时段天空盒交叉淡入：用「固定绝对时长」而非段长比例。
  // 旧实现（SKY_FADE_RATIO=0.18）把预淡入当成「当前段长度的比例」，长夜段（深夜→清晨 ~7h）
  // 会被放大到 ~1.3h，导致天空在 3:44 就开始从深夜往清晨淡 —— 游戏钟 4:00 看着像天亮了（不真实）。
  // 改固定 30 分钟（0.5/24 天比例）后，破晓只在 5:00~5:30 发生，对齐光照的 6:00 日出曲线。
  SKY_FADE_DUR: 0.5 / 24,

  // ---- 远端玩家插值（多人延迟观感优化）----
  INTERP_MODE: 'buffer',      // 'buffer' = 快照缓冲 + 时间轴插值；'off' = 旧的指数平滑（一键回退对比）
  INTERP_DELAY_BASE: 45,      // 基准对抗延迟（ms），略低于 20Hz 的一个快照间隔
  INTERP_DELAY_MIN: 35,       // 网络良好时压到的下限（ms）；P2P 低延迟链路不该再背 60ms
  INTERP_DELAY_MAX: 250,      // 抖动很大时放宽到的上限（ms）
  EXTRAPOLATE_MAX: 250,       // 缓冲耗尽后允许外推的最长时间（ms），超过就停住等新快照

  // ---- 传送门与「老师」Boss ----
  PORTAL_POS: { x: 11, z: 142 },  // 传送门所在坐标
  PORTAL_PROXIMITY: 4,            // 离传送门多近内出现「召唤老师」按钮（米）
  PORTAL_RESET_DELAY: 4,          // 老师被击败后传送门重新可用的等待秒数
  BOSS_MODEL: '/models/teacher.glb',
  BOSS_HEIGHT: 2.0,               // 归一化后的模型身高（米），按包围盒等比缩放
  BOSS_YAW_OFFSET: Math.PI,       // 模型自带朝向与「面朝 +Z」之间的补偿角（弧度），必要时调这个
  BOSS_RADIUS: 0.45,              // 命中判定圆柱半径（米）
  BOSS_HP: 1000,                  // 每个阶段的 Boss 血量（打空进入下一阶段）
  BOSS_SPAWN_DELAY: 10,           // 点击召唤后的出现倒计时（秒）
  BOSS_CHASE_SPEED: 4.4,          // 追击移动速度（米/秒）：要追得上玩家才能碰到人
  BOSS_CHASE_STOP: 0,             // 追到离目标这么近就停下（0 = 一路贴上去，靠接触判定秒杀）
  BOSS_CHASE_RANGE: 60,           // 超过该距离不再追击（米）
  BOSS_CONTACT_PAD: 0.15,         // 接触判定的额外余量（米）：碰到即秒杀
  // 阶段切换：血量打空后先「发白光 + 世界变红」，停顿这么多久再进入下一阶段
  BOSS_PHASE_SHIFT: 2.5,
  BOSS_VOLLEY_INTERVAL: 2.6,      // 一阶段弹幕间隔（秒）
  BOSS_VOLLEY_COUNT: 24,          // 每圈弹幕数量（向四周均分）
  BOSS_BULLET_SPEED: 9,           // 弹幕飞行速度（米/秒）
  BOSS_BULLET_LIFE: 4.5,          // 弹幕存活时间（秒）
  BOSS_BULLET_DAMAGE: 12,         // 单发弹幕命中玩家的伤害
  BOSS_BULLET_HIT_RADIUS: 0.55,   // 弹幕判定命中玩家的水平半径（米）
  // 二/三阶段：绕老师旋转的红色激光
  BOSS_LASER_COUNT: 3,            // 同时存在的激光数量
  BOSS_LASER_LEN: 26,             // 激光长度（米）
  BOSS_LASER_THICK: 0.35,         // 激光厚度（米）
  BOSS_LASER_DAMAGE: 80,          // 被激光扫到的伤害
  BOSS_LASER_HIT_COOLDOWN: 1.2,   // 同一玩家被激光命中的最小间隔（秒）
  BOSS_LASER_SPIN_2: 1.05,        // 二阶段旋转角速度（弧度/秒）
  BOSS_LASER_SPIN_3: 1.35,        // 三阶段旋转角速度（弧度/秒）
  BOSS_LASER_LOW: 0.05,           // 激光下沿高度（米）
  BOSS_LASER_HIGH_2: 0.6,         // 二阶段激光上沿高度（米）：跳起来（最高约 0.9m）就能躲开
  BOSS_LASER_HIGH_3: 5.0,         // 三阶段激光上沿高度（米）：跳不过去，必须用护盾
  BOSS_LASER_ON: 10,              // 激光持续开启时长（秒）
  BOSS_LASER_OFF: 5,              // 激光消失时长（秒）：给玩家留出输出窗口
  // 掩体：老师定期在朝向玩家的那一侧升起一圈石墙挡住粉笔头，10 秒后缩回地面。
  // 石头会同时进碰撞体列表，所以玩家自己也撞不过去，只能绕到背后的缺口打她。
  BOSS_WALL_INTERVAL: 16,         // 两次升墙之间的间隔（秒）
  BOSS_WALL_DURATION: 10,         // 掩体保持时长（秒）
  BOSS_WALL_COUNT: 6,             // 一圈的墙块数量
  BOSS_WALL_ARC: 250,             // 墙块铺开的角度（度），其余角度留作缺口
  BOSS_WALL_RADIUS: 2.8,          // 墙离老师的距离（米）
  BOSS_WALL_HEIGHT: 2.8,          // 墙高（米）
  BOSS_WALL_THICK: 0.35,          // 墙厚（米）
  BOSS_WALL_RISE: 0.8,            // 升起 / 缩回的动画时长（秒）
  // 落雷：每隔一段时间在老师附近随机位置落一道雷，落下前先给地面警示圈
  BOSS_BOLT_INTERVAL: 10,         // 落雷间隔（秒）
  BOSS_BOLT_WARN: 1.6,            // 预警时长（秒）
  BOSS_BOLT_RADIUS: 3,            // 落雷伤害半径（米）
  BOSS_BOLT_DAMAGE: 100,          // 落雷伤害
  BOSS_BOLT_SPREAD_MIN: 2,        // 随机落点离老师的最近距离（米）
  BOSS_BOLT_SPREAD_MAX: 11,       // 随机落点离老师的最远距离（米）
  // 三阶段：手动开启的间歇性护盾
  BOSS_SHIELD_KEY: 'KeyQ',        // 开启护盾的键
  SOUL_KEY: 'KeyP',               // 灵魂出窍切换键（肉身留在原地，视角自由飞行）
  SOUL_SPEED: 18,                 // 灵魂飞行速度（米/秒），按住 Shift 三倍
  PICKUP_KEY: 'KeyE',             // 靠近掉落物时按该键拾取（手机点屏幕上的「拾取」按钮）
  // 丢弃物品（会带物理效果掉在地上，全员可见）
  DROP_MODIFIER_KEY: 'KeyY',      // PC：按住该键 + 数字键，丢弃对应技能槽的物品
  DROP_THROW_SPEED: 7,            // 丢弃时朝视线方向的初速度（米/秒）
  DROP_THROW_UP: 3.5,             // 丢弃时附加的向上初速度（米/秒）
  DROP_RADIUS: 0.32,              // 丢弃物碰撞半径（静止时中心离地高度）
  DROP_LIFETIME: 90,              // 丢在地上的物品存在时长（秒）
  DROP_MAX: 60,                   // 同屏最多保留的丢弃物（超出先移除最旧的）
  DROP_GESTURE_MS: 320,           // 手机长按判定：最短按住时长（毫秒）
  DROP_GESTURE_DY: 42,            // 手机长按后上滑：触发丢弃的位移阈值（像素）
  DROP_PICKUP_RANGE: 2.8,         // 离掉落物多少米内出现「拾取」按钮（水平距离）
  DROP_PICKUP_HEIGHT: 2.6,        // 拾取的高度余量：物品比这还高/低就够不到（米）

  // ---- 物理可交互物（P0：推 / 踢 / 踩）----
  PROP_MAX: 96,                   // 同屏最多动态体（超出移除最远的）
  PROP_BALL_MAX: 5,               // 商店「充气足球」同时最多几颗（超了摘最早那颗；与服务端 MAX_BALLS 一致，服务端也会回收最早一颗）
  BALL_ENTER_RANGE: 4.5,          // 准星对准大球判定距离（加球半径后生效）
  // ⚠⚠ PC 端 F 是**统一互动键**：进/出大球、抓/松滑索、上下车都挂在它上面，
  //   由 Game._interactKey() 按「当前最贴近的动作」分派（不要再给这些动作各加一个 keydown）。
  INTERACT_KEY: 'KeyF',           // 电脑端统一互动键（滑索 / 大球 / 上下车共用）
  BALL_ENTER_KEY: 'KeyF',         // 进/出大球（与 INTERACT_KEY 同键；手游端用「进入/出来」按钮）
  BALL_CAM_DIST: 8.0,             // 骑乘大球时第三人称相机后退距离（球直径 5.2m，要拉远才看得到全貌）
  BALL_CAM_LIFT: 3.0,
  // 骑乘球（球内第一人称载具）驾驶参数
  BALL_RIDE_ACCEL: 16,          // 输入给球的水平加速度（米/秒^2），越大起步越猛
  BALL_RIDE_MAX_SPEED: 14,      // 骑乘球最大水平速度（米/秒）
  BALL_RIDE_DAMP_K: 0.9,        // 惯性阻尼系数（指数衰减，越大停得越快；松手后滑行渐停）
  BALL_RIDE_RESTITUTION: 0.15,  // 骑乘球撞墙/落地恢复系数（小 = 软碰，不弹飞）
  // 1 = 相机随球翻滚；0 = 相机保持直立（只球在滚，画面不晃）。手机端无鼠标，默认关。
  BALL_RIDE_ROLL_CAM: 0,
  // ---- 低功耗超分（WebGL 下的 DLSS 等价路径：降内部分辨率 + 单 pass 空间升采样）----
  // DLSS 4.5/5 依赖 RTX 50 的 Tensor Core（FP8/FP4）做推理，WebGL2 + 无 AI 单元的 GPU 完全用不了；
  // WebGPU 版 FSR2/DLSS-like 时域超分(@pmndrs/upscaler / three FSR1Node) 没有 WebGL fallback。
  // 本项目现存的 _dynScale + 锐化升采样就是 WebGL 下唯一被实测验证有效的杠杆（0.5x -> 23.2fps 涨到 47.8fps）。
  // 这里再省一层带宽：低/中画质档把升采样 RT 从 HalfFloat(16bit/通道) 换成 8bit/通道，
  // RT 读写带宽与显存直接减半（老卡/集显是带宽瓶颈），高档仍保留 HalfFloat 防暗部色带。
  UPSCALE_LDR_RT: true,       // true = low/mid 档用 8bit RT；false = 所有档都用 HalfFloat

  // ---- 时域超分 TSR（WebGL2 下的「DLSS 效果」：jitter + 深度重投影 + 历史累积）----
  // 与上面单 pass 空间升采样的区别：单 pass 每帧只有 1 个样本，放大后必糊；
  // TSR 每帧把投影抖到不同亚像素位置，用 8~32 帧把样本汇成超采样图，
  // 再用深度重投影把上一帧的历史搬过来，边缘/细线/斜边的清晰度与稳定性接近原生。
  // 详细推导与降级路径见 src/world/TemporalUpscale.js 顶部注释。
  TSR_ENABLED: true,          // 0 = 整体关掉，退回单 pass CAS（URL ?tsr=0 亦可临时关）
  TSR_HISTORY_MAX: 0.92,      // 静止像素的历史权重上限（越大越稳，收敛越慢）
  TSR_VAR_GAMMA: 1.5,         // YCoCg 方差裁剪倍数（压鬼影；太小会把细线一起裁掉）
  TSR_RESET_DIST: 30,         // 相机单帧位移超过它就清历史（与瞬移判定同尺度）

  // ⚠ 以下 4 条是「TSR 看起来没提升」的实测修复项，别轻易改回去：
  // ① 8bit RT 存线性色会把相邻 jitter 相位的微小差异量化掉 → 历史里根本没存进新信息。
  //    TSR 路径的 sceneRT + 2 张历史图强制 HalfFloat；单 pass CAS 路径仍用 8bit 省带宽。
  TSR_HDR_RT: true,
  // ② 反馈权重固定 0.88 时，新样本每帧只占 12%，要 ~30 帧才收敛；走动一次又清零。
  //    改为按累积帧数自加速（n/(n+1)），静止 3~5 帧就明显变清楚。
  // ⚠ 虚影修复（2026-12-05）：旧值 MIN=0.30 / MOTION=0.62 太高 —— shader 里还有 0.35/0.4
  //   置信度地板，即使完全不匹配也有 ~13% 历史混入 → 动态物体拖尾。现在把 JS 侧反馈降下来，
  //   shader 侧置信度地板去掉（能到 0）；静止仍靠 n/(n+1) 爬到 HISTORY_MAX，超分收益不变。
  TSR_FEEDBACK_MIN: 0.12,     // 重投影最不可信时的历史下限（配合 shader 置信度归零 → 动态体不留影）
  TSR_MOTION_FEEDBACK: 0.45,  // 相机在动时的反馈上限（重投影误差大，防拖影）
  // ③ 低分辨率渲染时 GPU 会选更粗的 mip 层，纹理细节在采样瞬间就没了，时域救不回来。
  //    FSR2/DLSS 都必须配负 LOD bias ≈ log2(内部比例)：0.67× → -0.58。
  TSR_MIP_BIAS: 1.0,          // bias 强度系数；0 = 关（URL ?mipbias=0 亦可临时关）
  TSR_MIP_BIAS_MIN: -1.5,     // bias 下限，防止极端比例下远景闪烁
  // ④ 自动分辨率若停在 0.85~0.95×，内部像素只少 10~28%，相位只有 9~11 个，
  //    TSR 几乎没有重建空间 → 观感等于没开。DLSS Quality 的等效区间是 0.67× 左右。
  TSR_AUTO_TARGET: 0.68,      // 平衡点：0.75 实测掉到 47fps；0.68 画质仍优于旧 0.55，帧率回 50+
  TSR_AUTO_CEIL: 0.75,        // 上限压到 0.75：0.85 实测场景负载涨时掉帧，0.75 保 50fps

  // ---- 人物专属实时阴影（只渲人物，不重渲世界）----
  // 静态世界用 ShadowBaker 的 4 时段烘焙图（永不重渲）；人物另外走一趟只含人物的深度投影，
  // 贴到跟随玩家的地面 quad 上。成本 = 1 张 256² RT + 1 趟无光照人物 pass + 1 个 quad，
  // 与「每帧重渲全场景 shadow map」相比低两个数量级，且不受 renderScale 影响。
  CHAR_SHADOW_ENABLED: 1,      // 0 = 关（只留 FakeShadow 圆斑）
  CHAR_SHADOW_SIZE: 256,       // 人物阴影 RT 边长（128/256/512）
  CHAR_SHADOW_RANGE: 9,        // 阴影相机正交半径（米）；超出这个范围的人物不投影
  CHAR_SHADOW_OPACITY: 0.34,   // 影子最深不透明度

  // ---- 瞬移不平滑 / 挂载随动 ----
  TELEPORT_SNAP_DIST: 30,      // 兜底：没带 tp 标志时，单帧位移超过这个距离也直接落位（米）
  ZIPLINE_RANGE: 2.8,             // 离钢索多近才能抓上（米，以胸口高度判；低端刻意压低到 2.2m 便于从地面抓）
  ZIPLINE_SPEED: 7,               // 在索上移动速度（米/秒，W 向远端 / S 向近端）
  PROP_SIM_RANGE: 40,             // 距本地玩家超过这个距离的道具不积分（米）
  PROP_PUSH_RATIO: 0.55,          // 玩家贴身推动时，把玩家水平速度按这个比例传给道具
  PROP_PUSH_MIN_SPEED: 1.2,       // 玩家速度低于这个值不推动（避免站着抖动）
  PROP_KICK_RANGE: 2.6,           // 踢的射线距离（米）
  PROP_KICK_ARC: 14,              // 踢的判定张角（度，以准星为中轴）
  PROP_KICK_SPEED: 6.2,           // 踢的基础速度（米/秒，按 sqrt(6/mass) 衰减）
  PROP_KICK_UP: 2.5,              // 踢附加的向上分量（米/秒）
  PROP_REST_SPEED: 0.18,          // 着地且水平速度低于此值 → 进入静止（停止积分）
  PROP_NET_HZ: 10,                // 运动中的道具状态广播频率（Hz）
  PROP_TRACK_CLEAR: 7,            // 落点离赛道折线的最小距离（米）
  PROP_SPAWN_CLEAR: 8,            // 落点离出生点的最小距离（米）
  PROP_EDGE_CLEAR: 3,             // 落点离边界的最小距离（米）
  PROP_TRAMP_BOOST: 1.9,          // 蹦床：落速的放大倍数
  PROP_TRAMP_MIN: 7,              // 蹦床：最小弹起速度（米/秒）
  PROP_TRAMP_MAX: 18,             // 蹦床：最大弹起速度（米/秒）

  // 抓钩（技能槽物品「抓钩」，也是「疯狂抓钩」模式的基础移动手段）
  GRAPPLE_RANGE: 92,              // 钩爪最远能抓到的距离（米）——用户要求延长到 2 倍（原 46）
  GRAPPLE_SPEED: 25,              // 被拽过去的速度（米/秒）
  GRAPPLE_MAX_TIME: 2.4,          // 单次抓钩最长持续（秒），到时自动松手
  GRAPPLE_STOP_DIST: 1.9,         // 离锚点这么近就松手（米）
  GRAPPLE_COOLDOWN: 0,            // 松手后多久才能再抓（秒）。0 = 无冷却，松开即可立刻再抓
  GRAPPLE_INHERIT: 0.9,           // 半路松手（含超时）时，把拽人的水平速度保留多少交给常规移动＝惯性继承
  GRAPPLE_INHERIT_TIME: 0.9,      // 这份惯性衰减掉的时长（秒）
  GRAPPLE_ARRIVE_DAMP: 0.1,       // **到点**松手时把速度乘这个系数收住（防冲过柱子掉岩浆）；半路松手不乘
  GRAPPLE_THROW: 26,              // 钩中人时把对方甩出去的水平速度（米/秒）
  GRAPPLE_THROW_UP: 9,            // 钩中人时附加的向上速度（米/秒）
  GRAPPLE_CATCH_ARC: 18,          // 钩人的判定张角（度，以准星为中轴）
  GRAPPLE_CATCH_DY: 2.8,          // 钩人允许的高度差（米）
  // 疯狂抓钩：每根柱子顶上飘一颗光点，准星对上去按攻击就飞过去（不用再精确勾几何）
  GRAPPLE_BEACON_Y: 1.0,          // 光点中心相对柱顶的高度（米，也是抓钩的锚点）
  GRAPPLE_BEACON_ARC: 20,         // 瞄准光点的判定张角（度，以准星为中轴）
  GRAPPLE_BEACON_STOP: 0.9,       // 抓到光点后离它这么近就松手（比抓墙近，才能正好落到柱顶）
  // 疯狂抓钩：柱子场地 + 金币 + 底部岩浆（踩到地面＝掉进岩浆）
  GRAPPLE_ARENA_HALF: 22,         // 柱子场地半边长（米），实际 44×44
  GRAPPLE_PILLAR_COUNT: 16,       // 柱子数量
  // 起始平台（出生点）：环形均分。这三个数必须与 server-remote/index.js 的
  // grappleSpawnForIndex 保持一致（那边只发坐标、不建场景，没有共享模块，靠自检逐点对拍）。
  GRAPPLE_SPAWN_RADIUS: 15,       // 起始平台所在圆的半径（米）
  GRAPPLE_SPAWN_TOP_Y: 6,         // 起始平台顶面高度（米）
  GRAPPLE_SPAWN_COUNT: 6,         // 起始平台数量（环形均分）
  GRAPPLE_COIN_MAX: 40,           // 同屏金币上限
  GRAPPLE_COIN_INTERVAL: 2.2,     // 房主生成金币的间隔（秒）
  GRAPPLE_COIN_PER_WAVE: 2,       // 每波生成数量
  GRAPPLE_COIN_RADIUS: 1.2,       // 吃金币的判定半径（米）
  GRAPPLE_COIN_LIFETIME: 30,      // 金币存在时长（秒）
  GRAPPLE_MAGMA_DAMAGE: 9999,     // 掉进岩浆的伤害（直接判负退房）
  BOSS_SHIELD_DURATION: 1.5,      // 护盾持续时间（秒）
  BOSS_SHIELD_COOLDOWN: 2.8,      // 护盾冷却（秒，从开启时算）
  BOSS_SHIELD_DAMAGE: 100,        // 护盾成功挡下激光时老师掉的血
  BOSS_NET_HZ: 10,                // 联机时 Boss 位姿/血量的广播频率
  // Boss 战期间玩家的基础攻击（鼠标左键 / 手机「攻击」按钮）投出的粉笔头
  CHALK_DAMAGE: 50,
  CHALK_SPEED: 24,
  CHALK_RADIUS: 1.6,              // 粉笔头落点爆炸半径（只对 Boss 结算，不误伤玩家）
  CHALK_COOLDOWN: 0.28,           // 两次投掷的最小间隔（秒）
  // 技能槽 0 号位的「超级激光」：Boss 战期间占用 0 号槽，
  // 对老师累计造成 SUPER_CHARGE 点伤害后充能完成，触发一次追踪导弹，用完重新充能
  SUPER_CHARGE: 300,
  SUPER_MISSILE_DAMAGE: 300,      // 追踪导弹命中老师的伤害
  SUPER_MISSILE_SPEED: 26,        // 追踪导弹飞行速度（米/秒）
  SUPER_MISSILE_LIFE: 8,          // 追踪导弹最长飞行时间（秒）

  // ---- 商人「小满」与商店 ----
  MERCHANT_POS: { x: -14, z: 149 },  // 商人所在坐标
  MERCHANT_PROXIMITY: 3.6,           // 离多近内出现「找小满买东西」按钮（米）
  MERCHANT_MODEL: '/assets/girl.glb', // 女生模型
  MERCHANT_HEIGHT: 1.75,             // 归一化后的身高（米）
  MERCHANT_YAW: Math.PI * 0.25,      // 站姿朝向（弧度），让她面朝出生点方向
  BOSS_COIN_REWARD: 50,              // 击败老师奖励的学币

  // ---- 气象控制台（出生点前方右手边，可切 晴/阴/雨/雪/雾）----
  // 位置选在出生点 (2,144) 前右方空地，避开 (8.1,139.4) 立柱与 (-3,139.6) 立柱，背后无遮挡。
  WEATHER_STATION_POS: { x: 5.5, z: 136 },
  WEATHER_STATION_YAW: 0,                     // 模型正面朝 +Z（面向出生点来路）
  WEATHER_STATION_MODEL: '/assets/weather-console.glb',
  WEATHER_STATION_HEIGHT: 1.68,               // 归一化后的总高（米，含天线顶灯）
  WEATHER_STATION_PROXIMITY: 3.4,             // 离多近内出现「操控天气」按钮（米）

  // 兑换码：**已搬到服务端**，这里不再保留码表。
  // 码表在 server-remote 的 data/redeem-codes.json（编辑器「🎟 兑换码」页在线改），
  // 兑换校验与「谁兑过」的记录也在服务端（POST /api/redeem）。客户端只拿返回的学币数入账。
  // ⚠ 不要把码写回这里 —— 前端 JS 谁都能翻出来，等于把码公开。

  // ---- 棍子（横扫击飞）----
  CLUB_RANGE: 3.6,           // 横扫半径（米）
  CLUB_ARC_DEG: 160,         // 横扫张角（度），以玩家正前方为中心左右各一半
  CLUB_KNOCK: 15,            // 被扫到后的水平击飞速度（米/秒）
  CLUB_KNOCK_UP: 7,          // 击飞的向上分量（米/秒）
  CLUB_KNOCK_HOLD: 0.35,     // 被击飞后持续被推着飞的时长（秒）
  CLUB_SWING_TIME: 0.32,     // 挥棍动画时长（秒）
  CLUB_HIT_AT: 0.12,         // 动画进行到这个时间点时结算命中（秒）
  CLUB_COOLDOWN: 0.9,        // 两次挥棍的最小间隔（秒）

  // ---- 黑洞（投掷）----
  BLACKHOLE_SPEED: 14,        // 抛出初速度（米/秒）
  BLACKHOLE_GRAVITY: 0.35,    // 飞行时的重力系数（越小飞得越直）
  BLACKHOLE_GROW: 10,         // 长大耗时（秒），长满后开始吸人
  BLACKHOLE_RADIUS_MIN: 0.35, // 出手时的半径（米）
  BLACKHOLE_RADIUS_MAX: 3.0,  // 长满后的球体半径（米）
  BLACKHOLE_PULL_RADIUS: 10,  // 吸人判定半径（米）
  BLACKHOLE_PULL_SPEED: 14,   // 吸力最大速度（米/秒）
  BLACKHOLE_PULL_TIME: 1.6,   // 吸人持续时长（秒）
  BLACKHOLE_LIFE: 12.5,       // 总存活时间（吸完就消散）

  // ---- 捉迷藏玩具 ----
  HIDE_FIRST_REPORT: 5,       // 开局多久后先报一次方向（秒），之后按下面的间隔报
  HIDE_REPORT_INTERVAL: 30,   // 每隔多久向抓的人报告一次模糊方向（秒）
  HIDE_FUZZ_DEG: 40,          // 方向模糊量（±度）
  HIDE_BLOCK_SIZE: 1.0,       // 变成的方块边长（米）
  HIDE_CATCH_RANGE: 1.8,      // 抓的人离躲的人这么近就算抓到（米）

  // ---- 加特林（持续扫射 / 过热）----
  GATLING_DAMAGE: 30,         // 单发伤害（10 发/秒 → 满命中 300/秒；玩家 500 血 ≈ 1.7 秒，Boss 每阶段 1000 血 ≈ 3.4 秒，略长于一个过热周期 2.9 秒）
  GATLING_INTERVAL: 0.1,      // 两发之间的间隔（秒）
  GATLING_RANGE: 60,          // 射程（米）
  GATLING_HIT_RADIUS: 0.55,   // 弹道命中判定半径（米）
  GATLING_HEAT_PER_SHOT: 3.5, // 每发增加的热量（0~100，满 100 过热）：10 发/秒 → 净 +35/秒 → 约 2.9 秒扫到过热
  GATLING_COOL_RATE: 28,      // 每秒散热量，**只在停火之后**才降（开着枪不散热）
  GATLING_COOL_DELAY: 0.35,   // 松开扳机后多久才开始散热（秒）：给点射留一点余温，否则一松手热量就掉光
  GATLING_RECOVER_AT: 30,     // 过热后要降到这个热量才能继续开火
  GATLING_BULLET_SPEED: 90,   // 子弹飞行速度（米/秒），只影响视觉，命中仍是瞬时判定
  GATLING_BULLET_STEP: 2,     // 射线拦截墙体的步进距离（米）；每步用线段扫描，薄墙也拦得住

  // ---- 控制枪：发射激光抓住别人，移动视角拖着对方走；对方可挣脱 ----
  CTRL_RANGE: 18,        // 抓取判定距离（米）
  CTRL_HIT_RADIUS: 0.6,  // 射线命中玩家的判定半径（米）
  CTRL_DIST: 4,          // 被控制者被吊在控制器视线正前方多远（米）
  CTRL_FOLLOW: 9,        // 被控制者被拉向锚点的速度（米/秒）
  CTRL_LIFT: 4,          // 被控制者跟随锚点高度变化的最大竖直速度（米/秒）
  CTRL_WATCHDOG: 3,      // 控制不设时长上限（用户要求「时间无限」）；仅当被控方这么久收不到控制者的锚点同步（掉线/崩溃）才自动松开
  CTRL_RATE: 20,         // 控制器向被控者同步锚点的频率（Hz）
  CTRL_BREAK_COOLDOWN: 1,// 挣脱后多久内免疫再次被抓（秒）

  // ---- 对战模式：匹配 + 单独竞技场（第一个模式「躲避陨石混战」）----
  COMBAT_ARENA_HALF: 16,        // 竞技场半边长（米），实际 32×32（紧凑，方便遭遇与躲避）
  COMBAT_WALL_HEIGHT: 4,        // 四周边界墙高度
  COMBAT_SPAWN_RADIUS: 12,      // 出生点离中心的半径（米），环形分布（须与 server arenaSpawnForIndex 的 r 一致）
  COMBAT_ROUND_SECONDS: 120,    // 抓钩模式的单局时长（秒）。陨石混战不限时——活到最后才结束。
  // 观战（对战中阵亡后，第三人称跟随存活玩家）
  SPECTATE_DIST: 5.0,           // 观战相机离目标多远（米）
  SPECTATE_LIFT: 1.6,           // 观战相机相对目标视点抬高多少（米）
  METEOR_INTERVAL: 0.6,         // 房主生成陨石的间隔（秒）→ 约 5 颗/秒
  METEOR_PER_WAVE: 3,           // 每波陨石数量
  METEOR_SPEED_MIN: 24,         // 下落速度（米/秒）
  METEOR_SPEED_MAX: 40,
  METEOR_RADIUS_MIN: 1.4,       // 陨石命中半径（米）
  METEOR_RADIUS_MAX: 3.2,
  METEOR_DAMAGE: 200,           // 被陨石砸中的伤害（一砸 200，500 血约 3 下）
  METEOR_IMPACT_PAD: 0.8,       // 落点判定额外余量（米）
  METEOR_SPAWN_Y: 60,           // 陨石初始高度
  METEOR_MAX_ALIVE: 80,         // 同屏陨石上限
  COMBAT_BALL_DAMAGE: 18,       // 对战里左键「能量球」的伤害（命中其他玩家结算）
  COMBAT_BALL_RADIUS: 2.4,      // 能量球爆炸半径（米）
  COMBAT_BALL_SPEED: 26,        // 出手速度（米/秒）
  COMBAT_BALL_COOLDOWN: 0.45,   // 攻击间隔（秒）

  // ---- 玩家聊天（PC 按 T / 手机左下角按钮）----
  CHAT_KEY: 'KeyT',             // PC 打开聊天输入的按键（须与 server 无关，纯本地）

  CHAT_MAX_LEN: 60,             // 单条发言最大字数（服务端另有一份 80 字硬上限）
  CHAT_LOG_MAX: 40,             // 屏幕上最多保留多少条消息（超出丢最旧的）
  CHAT_LINE_LIFE: 14,           // 一条消息停留多少秒后淡出（秒）；打开输入框时不消失
  CHAT_LINE_FADE: 0.6,          // 淡出动画时长（秒）
};

// 后端 HTTP 地址：编辑器保存/读取场景、素材清单、模型上传，以及游戏运行时拉取场景都走这里。
// 部署到 GitHub Pages 后仍指向这个远程后端，从而实现「编辑器改完 → 线上游戏即生效」的在线同步。
export const API_BASE = __RELAY_HTTP__;