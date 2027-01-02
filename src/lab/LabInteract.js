// 实验沙盒 · 准星交互（对准仪器 → 高亮 → E 使用 / Q 取 / F 组装·放下 / T 专注）
// ---------------------------------------------------------------------------
// 和搭建工具（LabBuildTool，按 B 开关）是两条互斥的路径：
//   - 搭建模式：鼠标自由，左键放置/右键删除（LabBuildTool 管）
//   - 普通模式：第一人称准星对准仪器，物品整组材质发青光高亮，底端出现按键提示
// 这里不做物理/碰撞，只做「射线 → 命中哪件已放仪器 → 高亮 + 分派动作」。
//
// 高亮实现注意：GLB 克隆体与原型**共享材质**（Object3D.clone 不克隆材质），
// 直接改 material.emissive 会让同型号的所有仪器一起发光 → 必须先 clone 材质再换，
// 离开时换回原材质并 dispose 掉借用出来的副本。
import * as THREE from 'three';
import { isEditableTarget } from '../core/Input.js';
import { isCoarsePointer } from '../util/isCoarse.js';
import { LAB_ITEMS, CONTAINERS, POSEABLE } from './LabScene.js';
import { reagentToolOf } from './LabPour.js';
import { isCircuitItem } from './physics/circuitLab.js';

const LABELS = new Map(LAB_ITEMS.map((i) => [i.name, i.label]));
LABELS.set('fume_hood', '通风橱');
LABELS.set('instrument_rack', '仪器架');

const MAX_DIST = 4.0;                 // 准星能瞄准的最远距离（实验室局部米，随 LAB_WORLD_SCALE 放大）
const GRID = 0.05;                    // 放置吸附网格（实验室局部米，与 LabBuildTool 一致）
const CENTER = new THREE.Vector2(0, 0);
const HOVER_COLOR = 0x35c7b8;         // 高亮自发光色（与预览青色同色系）
// 手持模型跟随相机用的临时向量（避免每帧 new）
const TMP_R = new THREE.Vector3();
const TMP_U = new THREE.Vector3();
const TMP_F = new THREE.Vector3();
const TMP_P = new THREE.Vector3();

const BURNERS = new Set(['alcohol_burner', 'bunsen_burner']);
// 手持装配位置 → 精确动词（只作文案与高亮，不隐藏任何按钮）
const ROLE_VERB = {
  through_stopper: '捅进带孔胶塞',
  hose: '套住导气管自由端',
  hose_end: '插进橡胶软管',
  stopper: '塞入容器口',
  clamp: '夹到铁架台',
  standBase: '放到铁架台底座',
  above_flame: '架到火苗上方',
  rack: '插进试管架',
};
// F 操作的一行说明（加热器具与容器走各自分支，其余给静态说明）
const INFO = {
  iron_stand: '铁架台：夹持试管/烧瓶/冷凝管/温度计；按 E 或点「调夹持」只调整夹持仪器的朝向（铁架台本体固定不动），夹点不动、仪器绕铁夹摆动',
  iron_ring: '铁圈（带座）：托住石棉网 / 漏斗 / 蒸发皿',
  iron_clamp: '铁夹：夹住试管、烧瓶或冷凝管，固定在铁架台上',
  tripod: '三脚架：垫上石棉网，给烧杯或烧瓶加热',
  wire_gauze: '石棉网：让受热均匀，防止玻璃局部过热炸裂',
  'test_tube rack': '试管架：把试管放到架子附近会自动插进孔位（一排 5 个孔）',
  funnel_glass: '漏斗：过滤时架在锥形瓶/烧杯上，或放在铁圈上',
  separatory_funnel: '分液漏斗：分离互不相溶的液体，夹在铁架台上',
  condenser: '直形冷凝管：蒸馏时通冷水冷凝蒸气，夹在铁架台上',
  delivery_tube: '导气管：手持对准带孔胶塞按 F 捅进塞孔；橡胶软管套住两根导气管后，气体按真实压差/浮力自行流动',
  rubber_hose: '橡胶软管：手持对准导气管自由端按 F 套住，另一端再套第二根导气管，连接两件仪器构成物理气路',
  thermometer: '温度计：竖直放置，玻璃泡浸入液体（放进烧杯/锥形瓶/试管，或夹在铁架台上）；按 V / 点「查看」读当前示数（℃ / K）',
  dropper: '胶头滴管：逐滴加入液体试剂',
  gas_jar: '集气瓶：瓶口向上收集比空气重的气体（向上排空气法）；按 G 调倾角到 180° 倒置后瓶口向下，收集比空气轻的气体（向下排空气法）；Shift+G 调朝向',
  water_trough: '水槽：排水法收集气体时盛水用',
  evaporating_dish: '蒸发皿：蒸发浓缩溶液，放在铁圈或三脚架上加热',
  crucible: '坩埚：高温灼烧固体，放在铁圈或三脚架上',
  combustion_spoon: '燃烧匙：盛放可燃物伸入集气瓶中燃烧',
  spatula: '药匙：取用固体粉末药品',
  tweezers: '镊子：夹取块状 / 颗粒固体药品（锌粒、铁钉、铜片……）',
  wash_bottle: '洗瓶：盛蒸馏水，冲洗内壁或定容时加水',
  volumetric_flask: '容量瓶：配制一定物质的量浓度的溶液',
  rubber_stopper: '橡胶塞：塞紧试管 / 烧瓶 / 集气瓶口，密封气体；与带孔塞、导气管、阀门组成气路',
  rubber_stopper_hole: '带孔橡胶塞：塞在发生装置瓶口，导气管或活塞阀可穿过小孔，把气体导往收集装置',
  gas_valve: '玻璃活塞阀：串在气路中控制气流，按 E / 点「开阀·关阀」切换；实验面板可调开度 0~100%',
  gas_bag: '气囊 2L：柔性密封储气，可收集任意密度气体（不受瓶口朝向限制）；按 E / 点「放气」把气体送回相连容器或排入空气',
  platinum_wire: '铂丝（焰色反应）：先用试剂瓶对准铂丝点「倾倒」蘸取盐溶液，再把铂丝移到点着的酒精灯/本生灯火焰上方观察特征焰色；桌上摆蓝色钴玻璃可滤去钠黄看钾紫',
  cobalt_glass: '蓝色钴玻璃：滤去钠的黄色火焰，用来观察钾盐的浅紫色焰色（摆在实验桌上即可生效）',
  filter_paper: '滤纸：放进漏斗中，沿玻璃棒倾倒混合液进行过滤',
  burette: '酸式滴定管：夹在铁架台上，用于酸碱中和滴定',
  pipette: '移液管：准确移取一定体积的溶液',
  test_tube_holder: '试管夹：夹住试管加热，可固定在铁架台或手持',
  matchbox: '火柴盒：按 E 抽出一根火柴；再按 E 划燃，可点燃酒精灯、置于试管口点燃逸出气体，或丢入容器',
  match: '火柴：对准火柴盒按 E 抽出一根；手持时按 F 无论是否划燃都直接点燃并倒置在容器口（对准酒精灯按 E 点火，对准容器按 E 丢入）；倒置在容器口的火柴按 G 升高 / Shift+G 降低（距口 2~50 mm，超过 30 mm 火焰够不到瓶口）',
  instrument_rack: '仪器架：按 E / 点「取仪器」打开仪器架面板，从全部玻璃仪器、加热设备、气路器件中挑一件拿在手里',
  reagent_shelf: '试剂架：点「使用」选已有试剂瓶，或输入化学式配制新试剂瓶',
  fume_hood: '通风橱：按 E / 点「开视窗」推拉玻璃视窗（同时开关排风）；按 G / 点「排风」单独开关排风，橱内台面可放仪器做有毒气体实验',
};

const DEG = Math.PI / 180;
/** 手持试剂瓶 / 滴管 / 药匙可以投放到的目标（含铂丝蘸取，排除只存气的气囊） */
const canPourInto = (name) => (CONTAINERS.has(name) && name !== 'gas_bag') || name === 'platinum_wire';

export class LabInteract {
  constructor({ labScene, camera, onToast, onOpenChem, onOpenExp, onOpenCircuit, onOpenShelf, onOpenInstrumentRack, onFocus, onPickItem, onContentsChanged } = {}) {
    this.lab = labScene;
    this.camera = camera;
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.onOpenChem = typeof onOpenChem === 'function' ? onOpenChem : () => {};
    // 对准试剂架按 E → 打开试剂架面板（选已有试剂瓶 / 输入化学式配制）
    this.onOpenShelf = typeof onOpenShelf === 'function' ? onOpenShelf : null;
    // 对准北墙仪器架按 E → 打开仪器架取用面板
    this.onOpenInstrumentRack = typeof onOpenInstrumentRack === 'function' ? onOpenInstrumentRack : null;
    // 对准玻璃容器按 E → 打开「实验面板」（加药品 / 反应）；没挂这个回调时退回旧的化学分析面板
    this.onOpenExp = typeof onOpenExp === 'function' ? onOpenExp : null;
    // 对准电学元件（电池盒/灯泡/开关/电阻）按 E → 打开「电学实验面板」（接线柱连导线 / 读数）
    this.onOpenCircuit = typeof onOpenCircuit === 'function' ? onOpenCircuit : null;
    // 对准仪器按 T / 点「专注」→ 相机移到仪器近旁环绕观察（LabFocus）
    this.onFocus = typeof onFocus === 'function' ? onFocus : null;
    this.onPickItem = typeof onPickItem === 'function' ? onPickItem : null;
    this.onContentsChanged = typeof onContentsChanged === 'function' ? onContentsChanged : null;
    this.enabled = false;
    this.bag = [];                        // 旧字段（已弃用，保留空数组避免旧引用报错）
    // 单手持：最多一件「组合仪器」或一瓶试剂（显示在画面右下）
    this.held = null;                     // { name, rotY, parts:[...], ... }，见 LabScene.collectAssembly
    this.heldBottle = null;               // 手上拿着的试剂瓶（reagent 对象），来自试剂架
    this._heldView = null;                // 画面里的手持模型（挂在 scene 上，每帧跟随相机）
    this._heldSwayT = 0;                  // 手持晃动相位
    this._pouring = false;                // 正在播放手持瓶倾倒动效（临时隐藏手持模型）
    // 触屏：提示条里显示可点的「使用 / 取 / 组装」按钮（手机没有 Q / E / F 键）
    this._coarse = isCoarsePointer();
    this._ray = new THREE.Raycaster();
    this._ray.far = MAX_DIST * (this.lab ? this.lab.scale : 1);
    this._hover = null;
    this._swaps = [];                     // 当前高亮借出的材质：[{ mesh, orig, clones }]
    this._hint = null;
    this._hintKey = '';
    this._t = 0;
    this._onKey = this._handleKey.bind(this);
    window.addEventListener('keydown', this._onKey);
  }

  isEnabled() { return !!this.enabled; }

  setEnabled(on) {
    const next = !!on;
    if (this.enabled === next) return;
    this.enabled = next;
    if (!next) {
      this._setHover(null);
      this._showHint('');
    }
  }

  // 给 Game 的 F 分派调用：对当前高亮仪器执行「操作」
  activate() {
    if (!this.enabled || !this._hover) return;
    const item = this._hover;
    const label = this._label(item.name);
    if (item.name === 'reagent_shelf') {
      if (this.onOpenShelf) this.onOpenShelf();
      else this.onToast('试剂架面板未就绪');
      return;
    }
    if (item.name === 'instrument_rack') {
      if (this.onOpenInstrumentRack) this.onOpenInstrumentRack();
      else this.onToast('仪器架面板未就绪');
      return;
    }
    if (item.name === 'fume_hood' && this.lab && typeof this.lab.toggleFumeSash === 'function') {
      this.lab.toggleFumeSash();
      return;
    }
    if (item.isBottle) {
      if (this.held || this.heldBottle) {
        this.onToast('手里已有「' + (this.heldBottle ? (this.heldBottle.name || this.heldBottle.formula) : this._label(this.held.name)) + '」，按 F 先放下才能取回桌上试剂瓶');
        return;
      }
      const reagent = this.lab.takeBottle(item.object);
      if (!reagent) { this.onToast('取回失败：这瓶试剂已不在桌上'); return; }
      this._setHover(null);
      this.heldBottle = reagent;
      this._buildHeldView();
      this.onToast('已取回桌上试剂瓶：' + (reagent.name || reagent.formula) + ' · 对准容器按 E 倾倒，按 F 放桌上');
      return;
    }
    if (this.heldBottle) {
      if (canPourInto(item.name)) { this.pourHeldBottle(item); return; }
      this.onToast('手里拿着「' + (this.heldBottle.name || this.heldBottle.formula) + '」：对准容器按 E 倾倒，按 F 放桌上');
      return;
    }
    // 手持火柴：划燃 / 点灯 / 置于容器口 / 丢入容器 —— 优先于一般仪器分派
    const heldMatch = this.held && Array.isArray(this.held.parts) && this.held.parts.length === 1
      && this.held.parts[0].name === 'match' ? this.held.parts[0] : null;
    if (heldMatch) {
      if (!heldMatch.lit) {
        heldMatch.lit = true;
        this._buildHeldView();
        this.onToast('火柴已划燃：对准酒精灯可点火，对准容器口按 F 倒置在口上点燃，或对准容器按 E 丢入');
        return;
      }
      if (BURNERS.has(item.name)) {
        this._setFlame(item, true, true);
        this.onToast('用火柴点燃了' + label);
        return;
      }
      if (CONTAINERS.has(item.name) && this.lab && typeof this.lab.dropMatchInto === 'function') {
        this.lab.dropMatchInto({ name: 'match', lit: true }, item);
        this.held = null;
        this._disposeHeldView();
        this._setHover(null);
        return;
      }
    }
    if (item.name === 'iron_stand' && this.lab && typeof this.lab.cycleClampPose === 'function') {
      const deg = this.lab.cycleClampPose(item);
      if (deg < 0) {
        this.onToast('铁架台上还没有夹持仪器：把试管 / 烧瓶等放到铁架台附近按 F 组装，再按 E 调朝向');
      } else {
        this.onToast('夹持仪器朝向 ' + deg + '°（铁架台本体固定，夹点不动、仪器绕铁夹摆动）' +
          (deg === 0 ? '：已复位' : '：再按 E 继续调整'));
      }
      return;
    }
    if (item.name === 'gas_jar' && this.lab && typeof this.lab.setInverted === 'function') {
      this.invertHover();
      return;
    }
    if (isCircuitItem(item.name)) {
      if (this.onOpenCircuit) {
        this.onOpenCircuit(item);
        this.onToast('「' + label + '」：在电学面板里连接导线、拨动开关、看电流电压');
      } else {
        this.onToast(label + '：电路实验面板未就绪');
      }
      return;
    }
    if (item.name === 'matchbox') {
      if (this.held || this.heldBottle) {
        this.onToast('手里已有东西，按 F 先放下再取火柴');
        return;
      }
      if (this.takeInstrument('match')) {
        this.onToast('从火柴盒抽出一根火柴 · 再按 E 划燃，或对准酒精灯 / 容器口使用');
      }
      return;
    }
    if (item.name === 'gas_valve' && this.lab && typeof this.lab.toggleValve === 'function') {
      this.lab.toggleValve(item);
      return;
    }
    if (item.name === 'gas_bag' && this.lab && typeof this.lab.releaseBag === 'function') {
      if (!item.bagGas || !Object.keys(item.bagGas).length) {
        this.onToast('气囊是空的：用导气管把产气容器连到气囊即可收集');
        return;
      }
      this.lab.releaseBag(item);
      return;
    }
    if (BURNERS.has(item.name)) { this._setFlame(item, !item.lit); return; }
    if (CONTAINERS.has(item.name)) {
      this.onToast('「' + label + '」空手时点「查看」/ 按 V 看内容物与反应；或去试剂架取试剂瓶，对准容器按 E 倾倒');
      return;
    }
    this.onToast(INFO[item.name] || (label + '：暂时没有可执行的操作'));
  }

  /** V 键 / 触屏「查看」按钮：只查看，不触发任何仪器动作 */
  inspectHover() {
    if (!this.enabled || !this._hover) {
      this.onToast('对准仪器再查看');
      return;
    }
    const item = this._hover;
    const label = this._label(item.name);
    if (item.isBottle) {
      const r = item.reagent || {};
      this.onToast('试剂瓶 · ' + (r.name || r.formula || '') +
        (r.formula ? '（' + r.formula + '）' : '') +
        (r.state ? ' · ' + r.state : '') +
        ' · 对准容器按 E 倾倒，按「取回」拿到手里');
      return;
    }
    if (CONTAINERS.has(item.name)) {
      if (this.onOpenExp) {
        this.onOpenExp(item);
        this.onToast('「' + label + '」：查看内容物 / 加热 / 倾角与朝向 / 空气密度；加药请去试剂架取瓶后倾倒');
      } else {
        this.onOpenChem();
        this.onToast('「' + label + '」：在「化学」面板输入反应式，做配平与可行性分析');
      }
      return;
    }
    if (item.name === 'match') {
      const parts = [];
      parts.push(item.lit ? '已点燃' : '未点燃');
      if (item.assembled && item.assembled.role === 'onTop') {
        const host = this.lab.placed.find((p) => p.id === item.assembled.hostId);
        const gap = typeof this.lab.matchGapOf === 'function' ? this.lab.matchGapOf(item) : null;
        parts.push('倒置于' + (host ? '「' + this._label(host.name) + '」' : '容器') + '口上方' +
          (gap != null ? '，火柴头距瓶口 ' + Math.round(gap * 1000) + ' mm' : ''));
        parts.push('G 升高 / Shift+G 降低');
      }
      this.onToast('火柴：' + parts.join(' · '));
      return;
    }
    if (item.name === 'thermometer') {
      // 查看 = 读示数：液柱高度与顶部读数标签同源，这里同时报出换算成 K 的值与测量对象
      const r = this.lab && typeof this.lab.readThermometer === 'function' ? this.lab.readThermometer(item) : null;
      if (r) {
        const txt = '温度计示数 ' + r.celsius.toFixed(1) + ' ℃（' + r.kelvin.toFixed(1) + ' K）· ' + r.source;
        this.onToast(txt);
        if (this.lab._floatText && typeof this.lab._floatText.flash === 'function') {
          this.lab._floatText.flash(item, r.celsius.toFixed(1) + ' ℃', '温度计示数', this.lab);
        }
        return;
      }
    }
    this.onToast(INFO[item.name] || (label + '：暂无说明'));
  }

  /** 专注视角下的「使用 / 倾倒」：把指定仪器当作当前目标执行同一条分派 */
  activateFor(item) {
    if (!item) return;
    const prev = this._hover;
    const was = this.enabled;
    this._hover = item;
    this.enabled = true;
    // 专注视角下 update() 不跑，先把手持模型贴到当前相机（可能已飞近仪器），倾倒起点才正确
    if (this._heldView) this._updateHeldView(0);
    try { this.activate(); }
    finally { this.enabled = was; this._hover = prev; }
  }

  /** 专注视角下的「查看」：只读，不触发动作 */
  inspectFor(item) {
    if (!item) return;
    const prev = this._hover;
    const was = this.enabled;
    this._hover = item;
    this.enabled = true;
    try { this.inspectHover(); }
    finally { this.enabled = was; this._hover = prev; }
  }

  /** G 键 / 触屏「倾角」：调铁架台夹持仪器朝向，或调瞄准仪器倾角（180° = 倒置） */
  invertHover() {
    if (!this.enabled || !this._hover || !this.lab) {
      this.onToast('对准仪器或铁架台再调倾角');
      return;
    }
    const item = this._hover;
    const label = this._label(item.name);
    if (item.name === 'match' && item.assembled && item.assembled.role === 'onTop') {
      this._stepMatchGap(item, +1);
      return;
    }
    if (item.name === 'fume_hood' && typeof this.lab.toggleFumeFan === 'function') {
      this.lab.toggleFumeFan();
      return;
    }
    if (item.name === 'iron_stand' && typeof this.lab.cycleClampPose === 'function') {
      const deg = this.lab.cycleClampPose(item);
      this.onToast(deg < 0
        ? '铁架台上还没有夹持仪器'
        : '夹持仪器倾角 ' + deg + '°（铁架台本体固定，绕夹点摆动）');
      return;
    }
    if (POSEABLE.has(item.name) && typeof this.lab.cyclePitch === 'function') {
      const deg = this.lab.cyclePitch(item);
      const gases = (item.contents || []).filter((c) => c.kind === 'gas');
      const gasTxt = gases.length
        ? (' 已收集：' + gases.map((c) => (c.name || c.formula) +
          (c.density ? ' ' + c.density.toFixed(2) + ' g/L' : '')).join('、') +
          '；空气余量 ' + Math.round((item.air ? item.air.fraction : 1) * 100) + '%')
        : '';
      this.onToast(label + '倾角 ' + deg + '°' +
        (deg >= 165 ? '（倒置，瓶口向下，收集比空气轻的气体）' : deg === 0 ? '（正放）' : '（液面保持水平，超过临界角会溢出）') +
        gasTxt);
      return;
    }
    this.onToast('「' + label + '」是固定装置，不能调倾角；对准试管 / 烧杯等仪器再试');
  }

  /** Shift+G / 触屏「朝向」：绕竖轴调整仪器方位（铁架台夹持仪器同步转向） */
  yawHover() {
    if (!this.enabled || !this._hover || !this.lab) {
      this.onToast('对准仪器再调朝向');
      return;
    }
    const item = this._hover;
    const label = this._label(item.name);
    if (item.name === 'match' && item.assembled && item.assembled.role === 'onTop') {
      this._stepMatchGap(item, -1);
      return;
    }
    if (item.name === 'iron_stand' && typeof this.lab.cycleClampPose === 'function') {
      const deg = this.lab.cycleClampPose(item);
      this.onToast(deg < 0 ? '铁架台上还没有夹持仪器' : '夹持仪器朝向已调整至 ' + deg + '°');
      return;
    }
    if (POSEABLE.has(item.name) && typeof this.lab.cycleYaw === 'function') {
      const deg = this.lab.cycleYaw(item);
      this.onToast(label + '朝向 ' + deg + '°（倾角保持 ' + Math.round(item.pose ? item.pose.pitch : (item.tiltDeg || 0)) + '°）');
      return;
    }
    this.onToast('「' + label + '」不能调朝向');
  }

  /** 倒置在容器口的火柴调高度（G 升高 / Shift+G 降低） */
  _stepMatchGap(item, dir) {
    const r = this.lab && typeof this.lab.stepMatchHeight === 'function'
      ? this.lab.stepMatchHeight(item, dir) : null;
    if (!r || !r.ok) { this.onToast((r && r.reason) || '火柴无法调高度'); return; }
    const mm = Math.round(r.gap * 1000);
    const edge = r.clamped ? (dir > 0 ? '（已到最高）' : '（已贴到瓶口）') : '';
    const reach = r.gap > 0.03 + 1e-6 ? '，火焰够不到瓶口' : '';
    this.onToast('火柴高度 ' + mm + ' mm（火柴头距瓶口，' + (dir > 0 ? 'G 升高' : 'Shift+G 降低') + '）' + edge + reach);
  }

  // ---------------------------------------------------------------------
  // 每帧
  // ---------------------------------------------------------------------
  update(dt = 0.016) {
    const lab = this.lab;
    // 手持模型只在正常准星模式下显示（搭建模式 / 专注视角 / 面板 / 倾倒动效中不显示）
    if (this._heldView) this._heldView.visible = !!this.enabled && !!lab && !!lab.root && !this._pouring;
    if (!this.enabled) return;
    this._t += dt;
    if (!lab || !lab.root) { this._setHover(null); this._showHint(''); return; }
    if (this._heldView) this._updateHeldView(dt);

    // 火焰抖动（点着的酒精灯/本生灯）
    for (const p of lab.placed) {
      if (!p.flame) continue;
      const wob = Math.sin(this._t * 21 + p.id * 1.7);
      p.flame.scale.set(1 + 0.05 * wob, 1 + 0.12 * wob, 1 + 0.05 * wob);
    }

    // 准星射线：先看有没有打到仪器
    const item = this._pickItem();
    this._setHover(item);
    if (item) this._tickHighlight();

    const held = this.held;
    const bottle = this.heldBottle;
    const bLabel = bottle ? (bottle.name || bottle.formula) : '';
    const asm = held && this.lab && typeof this.lab.findAssemblyForHeld === 'function'
      ? this.lab.findAssemblyForHeld(held, item) : null;
    // 情境感知只决定「主推高亮 + 更准确的动作动词」，不删任何原有按钮
    const primaryAct = this._primaryActOf(item, held, bottle, asm);
    if (item) {
      const label = this._esc(item.isBottle
        ? ('试剂瓶 · ' + ((item.reagent && (item.reagent.name || item.reagent.formula)) || ''))
        : this._label(item.name));
      const canPour = bottle && canPourInto(item.name);
      const isShelf = item.name === 'reagent_shelf';
      const isRack = item.name === 'instrument_rack';
      const isHood = item.name === 'fume_hood';
      const isStand = item.name === 'iron_stand';
      const isValve = item.name === 'gas_valve';
      const isBag = item.name === 'gas_bag';
      const canPose = !held && !bottle && !item.isBottle && POSEABLE.has(item.name);
      const dropLabel = isShelf ? '放回架子' : '放桌上';
      const hood = isHood && this.lab ? this.lab._fumeHood : null;
      const heldMatch = held && Array.isArray(held.parts) && held.parts.length === 1
        && held.parts[0].name === 'match' ? held.parts[0] : null;
      // 「使用」只放真正执行动作的场景；「查看」独立成按钮，不混用
      const primaryText = heldMatch ? (!heldMatch.lit ? '划燃火柴'
        : BURNERS.has(item.name) ? '点燃' + label
          : CONTAINERS.has(item.name) ? '丢入容器' : '')
        : item.isBottle ? '取回'
          : canPour ? '倾倒'
            : isHood ? (hood && hood.sashOpen ? '关视窗' : '开视窗')
              : isStand ? '调夹持'
                : isValve ? (item.valveOpen === false ? '开阀' : '关阀')
                  : isBag ? '放气'
                    : item.name === 'matchbox' ? '取火柴'
                      : BURNERS.has(item.name) ? (item.lit ? '灭火' : '点火')
                        : isCircuitItem(item.name) ? '电路'
                          : isShelf ? '取试剂'
                            : isRack ? '取仪器' : '';
      const primary = !primaryText || (bottle && !canPour) ? '' : (this._coarse
        ? this._hintBtn('use', primaryText, primaryAct === 'use' ? 'is-primary' : '')
        : '<span class="lab-use-k"><kbd>E</kbd> ' + primaryText + '</span>');
      // 独立「查看」按钮：容器内打开实验面板（含气路拓扑与物质流动历史），其他仪器只读说明
      const inspectBtn = held || bottle ? '' : (this._coarse
        ? this._hintBtn('inspect', '查看', primaryAct === 'inspect' ? 'is-primary' : '')
        : '<span class="lab-use-k"><kbd>V</kbd> 查看</span>');
      // 姿态按钮：通风橱给排风；倒置在容器口的火柴给高度升降；可调姿态仪器给「倾角 / 朝向」胶囊；铁架台 E 已是调夹持
      const matchTop = !held && !bottle && item.name === 'match' && !!item.assembled && item.assembled.role === 'onTop';
      const poseBtns = matchTop
        ? (this._coarse
          ? this._hintBtn('invert', '升高') + this._hintBtn('yaw', '降低')
          : '<span class="lab-use-k"><kbd>G</kbd> 升高</span>' +
            '<span class="lab-use-k"><kbd>⇧G</kbd> 降低</span>')
        : isHood
        ? (this._coarse
          ? this._hintBtn('invert', hood && hood.fanOn ? '停排风' : '排风')
          : '<span class="lab-use-k"><kbd>G</kbd> ' + (hood && hood.fanOn ? '停排风' : '排风') + '</span>')
        : canPose ? (() => {
          const pitch = item.pose ? Math.round(item.pose.pitch) : (item.tiltDeg || 0);
          const yaw = item.pose ? Math.round(item.pose.yaw) : (item.rotY || 0);
          const t = '倾角 ' + pitch + '°', y = '朝向 ' + yaw + '°';
          return this._coarse
            ? this._hintBtn('pose-pitch', t) + this._hintBtn('pose-yaw', y)
            : '<span class="lab-use-k"><kbd>G</kbd> ' + t + '</span>' +
              '<span class="lab-use-k"><kbd>⇧G</kbd> ' + y + '</span>';
        })() : '';
      // 拆解（R）：对准组合体时出现 —— 对准子件拆下它自己，对准主机拆下全部子件
      const canDisasm = !held && !bottle && !item.isBottle
        && typeof this.lab.canDisassemble === 'function' && this.lab.canDisassemble(item);
      const disasmText = item.assembled ? '拆下' : '拆解';
      const disasmBtn = canDisasm
        ? (this._coarse
          ? this._hintBtn('disassemble', disasmText)
          : '<span class="lab-use-k"><kbd>R</kbd> ' + disasmText + '</span>')
        : '';
      // 手持仪器对准可组装目标时，显示精确插入动词；否则按 F 放桌上
      const asmText = asm ? (heldMatch && asm.role === 'onTop'
        ? '倒置于容器口点燃'
        : (ROLE_VERB[asm.role] || ('组装到 ' + label))) : '';
      const assembleBtn = bottle
        ? (this._coarse
          ? this._hintBtn('assemble', dropLabel, primaryAct === 'assemble' ? 'is-primary' : '')
          : '<span class="lab-use-k"><kbd>F</kbd> ' + dropLabel + '</span>')
        : held ? (this._coarse
          ? this._hintBtn('assemble', asmText || dropLabel, primaryAct === 'assemble' ? 'is-primary' : '')
          : '<span class="lab-use-k"><kbd>F</kbd> ' + (asmText || dropLabel) + '</span>')
          : (isShelf || isHood || item.isBottle || isStand
            ? ''
            : (this._coarse
              ? this._hintBtn('pick', '取', primaryAct === 'pick' ? 'is-primary' : '')
              : '<span class="lab-use-k"><kbd>Q</kbd> 取</span>'));
      this._showHint(
        '<b>' + label + '</b>' +
        primary +
        inspectBtn +
        poseBtns +
        (isShelf || isHood || item.isBottle ? '' : (this._coarse
          ? this._hintBtn('focus', '专注')
          : '<span class="lab-use-k"><kbd>T</kbd> 专注</span>')) +
        assembleBtn +
        disasmBtn +
        (held ? '<span class="lab-use-bag">手持 ' + this._esc(this._label(held.name)) + '</span>' : '') +
        (bottle ? '<span class="lab-use-bag">手持试剂瓶 ' + this._esc(bLabel) + '</span>' : '')
      );
    } else if (bottle || held) {
      const txt = bottle
        ? ('手持试剂瓶「' + this._esc(bLabel) + '」')
        : ('手持「' + this._esc(this._label(held.name)) + '」' + (held.parts && held.parts.length > 1 ? '（组合 ' + held.parts.length + ' 件）' : ''));
      this._showHint(
        '<span class="lab-use-bag">' + txt + '</span>' +
        (this._coarse
          ? this._hintBtn('assemble', bottle ? '放桌上' : '组装 / 放下', 'is-primary')
          : '<span class="lab-use-k"><kbd>F</kbd> ' + (bottle ? '放桌上' : '组装 / 放下') + '</span>')
      );
    } else {
      this._showHint('');
    }
  }

  /** 情境主推：只返回应高亮的按钮 act，所有按钮仍完整保留 */
  _primaryActOf(item, held, bottle, asm) {
    if (!item) return '';
    if (bottle) return canPourInto(item.name) ? 'use' : 'assemble';
    if (held) {
      const heldMatch = Array.isArray(held.parts) && held.parts.length === 1
        && held.parts[0].name === 'match' ? held.parts[0] : null;
      if (heldMatch && !heldMatch.lit) return 'use';
      if (heldMatch && heldMatch.lit && BURNERS.has(item.name)) return 'use';
      if (heldMatch && heldMatch.lit && CONTAINERS.has(item.name)) {
        return asm && asm.role === 'onTop' ? 'assemble' : 'use';
      }
      return 'assemble';
    }
    if (CONTAINERS.has(item.name)) return 'inspect';
    if (item.isBottle || item.name === 'matchbox' || item.name === 'reagent_shelf'
      || item.name === 'instrument_rack' || item.name === 'fume_hood'
      || item.name === 'iron_stand' || item.name === 'gas_valve'
      || item.name === 'gas_bag' || BURNERS.has(item.name)
      || isCircuitItem(item.name)) return 'use';
    return 'pick';
  }

  /** 触屏提示里的可点按钮（data-lab-act 由 _onHintClick 委托处理） */
  _hintBtn(act, text, cls) {
    return '<button type="button" class="lab-use-btn' + (cls ? ' ' + cls : '') +
      '" data-lab-act="' + act + '">' + text + '</button>';
  }

  // ---------------------------------------------------------------------
  // 射线
  // ---------------------------------------------------------------------
  /** 桌上已摆出的试剂瓶：做成可直接瞄准的交互对象（对准按 E / 点「取回」即可拿起） */
  _bottleProxies() {
    const list = this.lab && this.lab._pour && Array.isArray(this.lab._pour.bottles)
      ? this.lab._pour.bottles : [];
    const out = [];
    for (const b of list) {
      if (!b || !b.visible || !b.userData || !b.userData.reagent || b.userData.busy) continue;
      // 代理对象挂在瓶上复用：_setHover 用引用比较，每帧新建会导致高亮材质反复克隆
      if (!b.userData._proxy) {
        b.userData._proxy = {
          id: 'bottle', name: 'reagent_bottle', isBottle: true, object: b,
          reagent: b.userData.reagent,
        };
      }
      // 刚放下的瓶还没走过一次渲染帧时 matrixWorld 仍是旧值，射线会打空；拾取前同步一次
      b.updateMatrixWorld(true);
      const p = b.userData._proxy;
      p.x = b.position.x; p.y = b.position.y; p.z = b.position.z;
      out.push(p);
    }
    return out;
  }

  _pickItem() {
    const items = this.lab.placed.concat(
      Array.isArray(this.lab.fixtures) ? this.lab.fixtures : [],
      this._bottleProxies(),
    );
    if (!items.length) return null;
    this._ray.setFromCamera(CENTER, this.camera);
    this._ray.far = MAX_DIST * (this.lab ? this.lab.scale : 1);
    // 只把「当前可见的那一级 LOD」交给射线：_instantiate 给每件仪器挂了 high/mid/low 三份克隆，
    // 不可见的两份照样参与 raycast 就白白多测两倍三角形（每帧都测）
    const objs = [];
    for (const p of items) {
      for (const c of p.object.children) { if (c.visible) objs.push(c); }
    }
    if (!objs.length) return null;
    const hits = this._ray.intersectObjects(objs, true);
    if (!hits.length) return null;
    const owner = (hit) => {
      let node = hit.object;
      while (node && !(node.userData && node.userData.labId)) node = node.parent;
      return node ? (items.find((p) => p.object === node) || null) : null;
    };
    // 手持试剂瓶时：优先命中容器（试管架/托盘挡在前面也能倒进试管），
    // 且试管很细，准星擦边 4.5cm 内也视为瞄准，避免「对不准倒不进去」。
    if (this.heldBottle) {
      for (const h of hits) {
        const it = owner(h);
        if (it && canPourInto(it.name)) return it;
      }
      const S = this.lab ? this.lab.scale : 1;
      let best = null, bestD = 0.045 * S;
      for (const p of items) {
        if (!canPourInto(p.name)) continue;
        const box = this.lab._containerBox && this.lab._containerBox(p);
        if (!box) continue;
        // _containerBox 返回实验室局部坐标，射线与相机是玩家世界坐标 → 乘 S 换算
        const c = box.getCenter(TMP_P).multiplyScalar(S);
        if (this.camera.position.distanceTo(c) > MAX_DIST * S) continue;
        const d = Math.sqrt(this._ray.ray.distanceSqToPoint(c));
        if (d < bestD) { bestD = d; best = p; }
      }
      if (best) return best;
    }
    return owner(hits[0]);
  }

  _surfacePoint() {
    const tops = typeof this.lab.getSurfaceMeshes === 'function' ? this.lab.getSurfaceMeshes() : [];
    if (!tops.length) return null;
    this._ray.setFromCamera(CENTER, this.camera);
    this._ray.far = MAX_DIST * (this.lab ? this.lab.scale : 1);
    const hs = this._ray.intersectObjects(tops, false);
    if (!hs.length) return null;
    const p = hs[0].point;
    const S = this.lab ? this.lab.scale : 1;
    const lx = p.x / S, lz = p.z / S; // 世界命中点 → 实验室局部坐标
    return { x: Math.round(lx / GRID) * GRID, z: Math.round(lz / GRID) * GRID };
  }

  // ---------------------------------------------------------------------
  // 高亮
  // ---------------------------------------------------------------------
  _setHover(item) {
    const next = item || null;
    if (next === this._hover) return;
    this._unhighlight();
    this._hover = next;
    if (next) this._highlight(next);
  }

  _highlight(item) {
    item.object.traverse((o) => {
      if (!o.isMesh || !o.material || o.userData.noHighlight || !this._isShown(o)) return;
      const orig = o.material;
      const arr = Array.isArray(orig) ? orig : [orig];
      const clones = arr.map((m) => {
        if (!m || !m.isMaterial) return m;
        const c = m.clone();
        if (c.emissive) {
          c.emissive.setHex(HOVER_COLOR);
          c.emissiveIntensity = 0.5;
        }
        return c;
      });
      o.material = Array.isArray(orig) ? clones : clones[0];
      this._swaps.push({ mesh: o, orig, clones });
    });
  }

  _unhighlight() {
    for (const s of this._swaps) {
      s.mesh.material = s.orig;
      const origArr = Array.isArray(s.orig) ? s.orig : [s.orig];
      for (const c of s.clones) {
        // 只释放克隆出来的副本；原材质（同一引用）绝不能 dispose
        if (c && c.isMaterial && origArr.indexOf(c) < 0) c.dispose();
      }
    }
    this._swaps.length = 0;
  }

  _tickHighlight() {
    if (!this._swaps.length) return;
    const k = 0.35 + 0.3 * (0.5 + 0.5 * Math.sin(this._t * 6.5));
    for (const s of this._swaps) {
      for (const c of s.clones) {
        if (c && c.emissive) c.emissiveIntensity = k;
      }
    }
  }

  // 只给「可见的那一级 LOD」换材质：被隐藏的变体换了也看不到，还会白白克隆材质
  _isShown(o) {
    for (let n = o; n; n = n.parent) {
      if (n.visible === false) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------------
  // 使用（E）/ 取（Q）/ 组装（F）/ 手持（显示在画面里）
  // ---------------------------------------------------------------------
  // ---------------------------------------------------------------------
  // 操作（E）/ 取（Q）/ 组装（F，由 Game 统一互动键分派）/ 专注（T）
  // ---------------------------------------------------------------------
  _handleKey(ev) {
    if (!this.enabled) return;
    if (ev.code !== 'KeyQ' && ev.code !== 'KeyE' && ev.code !== 'KeyT' && ev.code !== 'KeyG' && ev.code !== 'KeyV' && ev.code !== 'KeyR') return;
    if (ev.repeat) return;
    if (isEditableTarget(ev.target)) return;
    ev.preventDefault();
    if (ev.code === 'KeyV') { this.inspectHover(); return; }
    if (ev.code === 'KeyR') { this.disassembleHover(); return; }
    if (ev.code === 'KeyT') {
      if (this._hover && this.onFocus) this.onFocus(this._hover);
      return;
    }
    if (ev.code === 'KeyG') {
      if (ev.shiftKey) this.yawHover();
      else this.invertHover();
      return;
    }
    if (ev.code === 'KeyE') { this.activate(); return; }
    this.pickUp();
  }

  /** 触屏「专注」按钮 / 对外入口 */
  focusHover() {
    if (this.enabled && this._hover && this.onFocus) this.onFocus(this._hover);
  }

  /** Q 取：把准星指的仪器（连同组装在上面的整组部件）取到手里；最多只能拿一件 */
  pickUp() {
    if (!this.enabled) return;
    if (this.held || this.heldBottle) {
      this.onToast('手里已有「' + (this.heldBottle ? (this.heldBottle.name || this.heldBottle.formula) : this._label(this.held.name)) + '」，按 F 先放下才能再取');
      return;
    }
    const hover = this._hover;
    if (!hover) {
      this.onToast('先用准星对准一件仪器，再按 Q 取');
      return;
    }
    if (hover.name === 'reagent_shelf') {
      if (this.onOpenShelf) this.onOpenShelf();
      return;
    }
    if (hover.isBottle) { this.activate(); return; }
    const combo = typeof this.lab.collectAssembly === 'function' ? this.lab.collectAssembly(hover) : null;
    if (!combo || !combo.parts || !combo.parts.length) {
      this.onToast('取起失败：无法打包这件仪器');
      return;
    }
    // 先摘子件再摘根件（避免拆根时把子件放回桌面）
    for (let i = combo.parts.length - 1; i >= 0; i--) this.lab.removeItem(combo.parts[i].id);
    this._unhighlight();
    this._swaps.length = 0;
    this._hover = null;
    this.held = combo;
    this._buildHeldView();
    if (this.onPickItem) this.onPickItem(hover, hover.id);
    const n = combo.parts.length;
    this.onToast('已取起：' + this._label(combo.name) + (n > 1 ? '（组合仪器 ' + n + ' 件）' : '') + ' · 按 F 组装 / 放下');
  }

  /** 从仪器架面板点选一件仪器，直接拿在手里（与 Q 取共用单手持约束） */
  takeInstrument(name) {
    if (!this.enabled || !this.lab) return false;
    if (this.held || this.heldBottle) {
      this.onToast('手里已有「' + (this.heldBottle ? (this.heldBottle.name || this.heldBottle.formula) : this._label(this.held.name)) + '」，按 F 先放下才能再取');
      return false;
    }
    const tmp = this.lab.placeItem(name, 0, 0, 0, { skipAssemble: true, preset: true });
    if (!tmp) return false;
    const combo = typeof this.lab.collectAssembly === 'function' ? this.lab.collectAssembly(tmp) : null;
    this.lab.removeItem(tmp.id);
    if (!combo || !combo.parts || !combo.parts.length) {
      this.onToast('取用失败：' + name);
      return false;
    }
    this.held = combo;
    this._buildHeldView();
    this._unhighlight();
    this._hover = null;
    this.onToast('已取仪器：' + this._label(combo.name) + ' · 对准桌面 / 仪器按 F 组装或放下');
    return true;
  }

  /** F 组装键（Game 统一互动键分派进来）：手里有东西 → 放到准星处（兼容仪器上自动吸附组装）；空手 → 就近组装准星指的仪器 */
  assembleKey() {
    if (!this.enabled) return;
    if (this.heldBottle) { this.dropBottle(); return; }
    if (this.held) { this.placeHeld(); return; }
    const hover = this._hover;
    if (!hover) {
      this.onToast('按 Q 取起仪器后按 F 组装 / 放下；或对准一台仪器按 F 就近组装');
      return;
    }
    const added = typeof this.lab.assembleNearby === 'function' ? this.lab.assembleNearby(hover) : [];
    if (added && added.length) {
      this.onToast('已组装：' + added.join('、'));
    } else {
      this.onToast('附近没有可以组装到「' + this._label(hover.name) + '」上的仪器');
    }
  }

  /** R 拆解键：对准子件 → 拆下它；对准组合主机 → 拆下挂在它上面的全部子件（落到旁边桌面） */
  disassembleHover() {
    if (!this.enabled) return;
    if (this.held || this.heldBottle) {
      this.onToast('先按 F 把手里的东西放下，再对准组合仪器按 R 拆解');
      return;
    }
    const hover = this._hover;
    if (!hover) {
      this.onToast('对准要拆开的组合仪器，再按 R 拆解');
      return;
    }
    const res = typeof this.lab.disassemble === 'function' ? this.lab.disassemble(hover) : null;
    if (!res || !res.ok) {
      this.onToast('「' + this._label(hover.name) + '」没有可拆下的部件');
      return;
    }
    this.onToast('已拆下：' + res.detached.join('、'));
  }

  /** 退出专注 / 面板后强制刷新一次准星落点与提示条（不等下一帧鼠标移动） */
  refreshAim() {
    this._hintKey = '';
    if (!this.enabled || !this.lab || !this.lab.root) return;
    const item = this._pickItem();
    this._setHover(item);
  }

  /** 放出手持仪器：对准仪器 → 以它为中心吸附/让位；对准桌面 → 落在桌上 */
  placeHeld() {
    const combo = this.held;
    if (!combo) return;
    let x = null, z = null;
    if (this._hover) {
      x = this._hover.x; z = this._hover.z;
    } else {
      const p = this._surfacePoint();
      if (p) { x = p.x; z = p.z; }
    }
    if (x == null) {
      this.onToast('准星对准桌面或兼容仪器，再按 F 组装 / 放下');
      return;
    }
    // 手持火柴按 F：无论此前是否划过，都默认点燃（置于容器口时倒置挂上并保持燃烧）
    const soloMatch = combo.parts.length === 1 && combo.parts[0].name === 'match' ? combo.parts[0] : null;
    if (soloMatch) soloMatch.lit = true;
    const asm = this._hover && typeof this.lab.findAssemblyForHeld === 'function'
      ? this.lab.findAssemblyForHeld(combo, this._hover) : null;
    const res = typeof this.lab.restoreCombo === 'function'
      ? this.lab.restoreCombo(combo, x, z, combo.rotY || 0, asm ? { attachTo: asm } : null) : null;
    if (!res || !res.ok) {
      this.onToast('放不下：' + ((res && res.reason) || '这里太挤了'));
      return;
    }
    // 还原点燃状态（不重复弹点燃提示）
    for (let i = 0; i < res.items.length; i++) {
      const part = combo.parts[i];
      const it = res.items[i];
      if (part && part.lit && it && BURNERS.has(it.name)) this._setFlame(it, true, true);
    }
    this._disposeHeldView();
    this.held = null;
    const n = combo.parts.length;
    this.onToast(asm
      ? (soloMatch && asm.role === 'onTop'
        ? '火柴已点燃并倒置在「' + this._label(asm.host.name) + '」口（对准火柴按 G / Shift+G 调高度）'
        : ('已组装到 ' + this._label(asm.host.name) + '：' + this._label(combo.name)))
      : ((n > 1 ? '已组装放置：' : '已放置：') + this._label(combo.name) + (n > 1 ? '（' + n + ' 件）' : '')) +
        (soloMatch ? '（已点燃）' : ''));
  }

  /** 从试剂架取一瓶试剂到手里（单手持：与组合仪器互斥） */
  takeBottle(reagent) {
    if (!this.enabled || !reagent) return false;
    if (this.held || this.heldBottle) {
      this.onToast('手里已有东西，按 F 先放回才能再取试剂瓶');
      return false;
    }
    this.heldBottle = reagent;
    this._buildHeldView();
    this.onToast('已取试剂瓶：' + (reagent.name || reagent.formula) + ' · 对准容器按 E 倾倒，按 F 放桌上');
    return true;
  }

  /** 把试剂瓶放回架子 / 收起手持（清空手持，不在桌上生成新瓶） */
  putBackBottle() {
    if (!this.heldBottle) return;
    const label = this.heldBottle.name || this.heldBottle.formula;
    this.heldBottle = null;
    this._disposeHeldView();
    this.onToast('已放回试剂架：' + label);
  }

  /** F 放下手持试剂瓶：默认放到桌面（可再次取用），对准试剂架才放回架子 */
  dropBottle() {
    const reagent = this.heldBottle;
    if (!reagent) return;
    const label = reagent.name || reagent.formula;
    if (this._hover && this._hover.name === 'reagent_shelf') {
      this.putBackBottle();
      return;
    }
    let p = this._surfacePoint();
    if (!p && this._hover && Number.isFinite(this._hover.x) && Number.isFinite(this._hover.z)) {
      p = { x: this._hover.x, z: this._hover.z };
    }
    const b = p && typeof this.lab.placeBottle === 'function'
      ? this.lab.placeBottle(reagent, p.x, p.z) : null;
    this.heldBottle = null;
    this._disposeHeldView();
    if (b) this.onToast('已放到桌上：' + label + '（点试剂架「桌上现有试剂瓶」可取回）');
    else this.onToast('已放回试剂架：' + label);
  }

  /** 手持瓶倾倒时的位姿（供 LabPour 从手里出发、倒完回到手里；LabPour 用实验室局部坐标） */
  getHandPose() {
    const g = this._heldView;
    if (!g) return null;
    g.updateMatrixWorld(true);
    const e = g.matrixWorld.elements;
    const S = this.lab ? this.lab.scale : 1;
    return {
      pos: new THREE.Vector3(e[12] / S, e[13] / S, e[14] / S),
      quat: g.quaternion.clone(),
    };
  }

  /** 对准容器按 E：用手里的试剂瓶真实倾倒（倾倒完成后自动判定反应） */
  pourHeldBottle(item) {
    const reagent = this.heldBottle;
    if (!reagent || !item || !this.lab || typeof this.lab.pourReagent !== 'function') return;
    // 真实倾倒：容器倒置 / 大倾角时瓶口朝下或侧倾，试剂会洒在外面而不是进容器
    const pitch = item.pose ? item.pose.pitch : (item.tiltDeg || 0);
    if (pitch >= 75) {
      this.onToast('「' + this._label(item.name) + '」倾角 ' + Math.round(pitch) + '°，瓶口朝下/侧倾，倒不进去；按 G 调回正放再倾倒');
      return;
    }
    this._pouring = true;
    const tip = reagentToolOf(reagent, item.name);
    this.onToast('倾倒 ' + (reagent.name || reagent.formula) + '（' + tip.label + '）…');
    this.lab.pourReagent(item, reagent, { hand: this }).then((ok) => {
      this._pouring = false;
      if (!ok) return;
      const rx = typeof this.lab.autoReact === 'function' ? this.lab.autoReact(item) : null;
      if (rx) {
        this.onToast('反应开始：' + (rx.label || reagent.formula) + (rx.duration ? '（约 ' + rx.duration.toFixed(1) + ' 秒）' : ''));
      } else {
        this.onToast('已加入：' + (reagent.name || reagent.formula));
      }
      if (this.onContentsChanged) this.onContentsChanged(item);
    }).catch((e) => {
      this._pouring = false;
      console.warn('[LabInteract] 手持倾倒失败:', e);
    });
  }

  // ---- 手持模型（显示在画面右下角，跟随相机轻微晃动） ----
  _buildHeldView() {
    this._disposeHeldView();
    if (!this.lab || !this.lab.scene) return;
    let g = null;
    try {
      if (this.heldBottle) g = typeof this.lab.buildHeldBottle === 'function' ? this.lab.buildHeldBottle(this.heldBottle) : null;
      else if (this.held && typeof this.lab.buildHeldModel === 'function') g = this.lab.buildHeldModel(this.held);
    } catch (e) {
      console.warn('[LabInteract] 手持模型构建失败:', e);
    }
    if (!g) return;
    this._heldView = g;
    this._heldSwayT = 0;
    this.lab.scene.add(g);
    this._updateHeldView(0);
  }

  _updateHeldView(dt) {
    const g = this._heldView;
    if (!g) return;
    this._heldSwayT += dt || 0;
    const cam = this.camera;
    cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements;
    const t = this._heldSwayT;
    TMP_R.set(e[0], e[1], e[2]).normalize();
    TMP_U.set(e[4], e[5], e[6]).normalize();
    TMP_F.set(-e[8], -e[9], -e[10]).normalize();
    TMP_P.set(e[12], e[13], e[14]);
    // 右下角手持位：略低于视线中心，不挡准星；走动/呼吸带一点晃动
    const bob = Math.sin(t * 1.7) * 0.006;
    const sway = Math.sin(t * 0.9) * 0.004;
    TMP_P.addScaledVector(TMP_F, 0.52)
      .addScaledVector(TMP_R, 0.24 + sway)
      .addScaledVector(TMP_U, -0.16 + bob);
    g.position.copy(TMP_P);
    g.quaternion.copy(cam.quaternion);
    g.rotateZ(Math.sin(t * 1.3) * 0.03);
    g.rotateX(Math.sin(t * 1.1 + 0.6) * 0.025);
  }

  _disposeHeldView() {
    const g = this._heldView;
    if (!g) return;
    if (g.parent) g.parent.remove(g);
    // 克隆体与原型共享几何/材质，只摘下来不 dispose（资源随 LabScene 统一释放）
    this._heldView = null;
  }

  // ---------------------------------------------------------------------
  // 火焰（酒精灯 / 本生灯）
  // ---------------------------------------------------------------------
  _setFlame(item, on, silent) {
    const label = this._label(item.name);
    if (!on) {
      this._removeFlame(item);
      item.lit = false;
      if (!silent) this.onToast(label + '已熄灭');
      return;
    }
    if (item.flame) { item.lit = true; return; }
    // 火苗放在仪器 bounding box 的顶端（模型原点在底部中心，但不同仪器高度差很多，别写死）
    // 用实验室局部包围盒：火苗挂在 item.object 下，会跟着 root 一起放大
    const box = this.lab && this.lab._containerBox ? this.lab._containerBox(item) : new THREE.Box3().setFromObject(item.object);
    const top = box && Number.isFinite(box.max.y - box.min.y) ? Math.max(0.03, box.max.y - box.min.y) : 0.12;
    const g = new THREE.Group();
    g.name = 'lab-flame';
    const mk = (r, h, color, opacity, y) => {
      // 不用 AdditiveBlending：桌面是亮的，叠加上去直接糊成一团白。普通透明 + 橙色更像真实火苗
      const mat = new THREE.MeshBasicMaterial({
        color, transparent: true, opacity, depthWrite: false,
        side: THREE.DoubleSide,
      });
      const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 12, 1, true), mat);
      m.position.y = y;
      m.castShadow = false;
      m.receiveShadow = false;
      return m;
    };
    g.add(mk(0.026, 0.08, 0xffa23a, 0.88, 0.04));
    g.add(mk(0.013, 0.045, 0x9fdcff, 0.9, 0.022));
    g.position.set(0, top, 0);
    item.object.add(g);
    item.flame = g;
    item.lit = true;
    if (!silent) this.onToast(label + '已点燃（再按 E 熄灭）');
  }

  _removeFlame(item) {
    const g = item.flame;
    if (!g) return;
    item.object.remove(g);
    g.traverse((o) => {
      if (!o.isMesh) return;
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    item.flame = null;
    item.lit = false;
  }

  // ---------------------------------------------------------------------
  // 提示条 / 工具
  // ---------------------------------------------------------------------
  _label(name) {
    return LABELS.get(name) || name;
  }

  _showHint(html) {
    if (html === this._hintKey) return;
    this._hintKey = html;
    let el = this._hint;
    if (!el) {
      if (!html) return;
      el = document.createElement('div');
      el.className = 'lab-use-hint';
      el.addEventListener('click', (ev) => this._onHintClick(ev));
      document.body.appendChild(el);
      this._hint = el;
    }
    el.innerHTML = html;
    el.style.display = html ? 'flex' : 'none';
  }

  /** 触屏提示条按钮点击：使用 / 专注 / 取 / 组装 / 放下 */
  _onHintClick(ev) {
    const t = ev.target;
    const btn = t && t.closest ? t.closest('[data-lab-act]') : null;
    if (!btn) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = btn.dataset.labAct;
    if (act === 'use') this.activate();
    else if (act === 'invert') this.invertHover();
    else if (act === 'yaw') this.yawHover();
    else if (act === 'pose-pitch' || act === 'pose-yaw') {
      if (this._hover && this.onOpenExp) {
        this.onOpenExp(this._hover, { focusPose: act === 'pose-pitch' ? 'pitch' : 'yaw' });
      }
    }
    else if (act === 'inspect') this.inspectHover();
    else if (act === 'focus') this.focusHover();
    else if (act === 'pick') this.pickUp();
    else if (act === 'assemble') this.assembleKey();
    else if (act === 'disassemble') this.disassembleHover();
    else if (act === 'drop') { if (this.heldBottle) this.dropBottle(); else this.placeHeld(); }
  }

  _esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  dispose() {
    window.removeEventListener('keydown', this._onKey);
    this.setEnabled(false);
    this._unhighlight();
    if (this._hint) { this._hint.remove(); this._hint = null; }
    this._hover = null;
    this._disposeHeldView();
    this.held = null;
    this.heldBottle = null;
    this._pouring = false;
    this.bag.length = 0;
    this.lab = null;
  }
}

export default { LabInteract };
