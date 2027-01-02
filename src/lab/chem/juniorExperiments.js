// 初中化学实验手册（NB 实验室风格：目标 / 器材 / 药品 / 步骤 / 预期现象 / 完成判定）
// 纯数据 + 纯函数，不依赖 Three.js / DOM。
// 完成判定基于 LabScene.experimentLog（记录已发生反应 / 焰色 / 指示剂变色）。

export const JUNIOR_EXPERIMENTS = Object.freeze([
  {
    id: 'o2_kmno4', grade: '九上', title: '加热高锰酸钾制氧气',
    objective: '掌握实验室制取氧气的方法与铁丝/木炭在氧气中的燃烧',
    reagents: ['KMnO4'], equip: ['test_tube', 'iron_stand', 'alcohol_burner', 'rubber_stopper_hole', 'delivery_tube', 'gas_jar'],
    steps: ['试管装 KMnO4，塞带孔橡胶塞并连导气管', '用铁架台夹持试管，酒精灯加热', '集气瓶用向上排空气法（密度 > 空气）收集 O2'],
    phenomenon: '放出无色无味气体，带火星木条复燃',
    match: ['KMnO4', '加热高锰酸钾'],
  },
  {
    id: 'o2_h2o2', grade: '九上', title: '双氧水催化分解制氧气',
    objective: '理解催化剂改变反应速率而本身质量与化学性质不变',
    reagents: ['H2O2', 'MnO2'], equip: ['flask_conical', 'rubber_stopper_hole', 'delivery_tube', 'gas_jar'],
    steps: ['锥形瓶加 H2O2，再加入少量 MnO2', '塞带孔塞、连导气管收集 O2', '对比不加 MnO2 时的速率'],
    phenomenon: '迅速产生大量气泡，带火星木条复燃，MnO2 不被消耗',
    match: ['H2O2', '二氧化锰催化', '大象牙膏'],
  },
  {
    id: 'co2_prep', grade: '九上', title: '石灰石与盐酸制取二氧化碳',
    objective: '掌握 CO2 的实验室制法、收集与验满',
    reagents: ['CaCO3', 'HCl', 'Ca(OH)2'], equip: ['flask_conical', 'rubber_stopper_hole', 'delivery_tube', 'gas_jar'],
    steps: ['锥形瓶放大理石/石灰石 CaCO3', '倒入稀盐酸 HCl', '导气管通入集气瓶（向上排空气法）', '再通入澄清石灰水检验'],
    phenomenon: '剧烈冒泡，澄清石灰水变浑浊（生成白色 CaCO3 沉淀）',
    match: ['CO2 + Ca(OH)2', 'HCl + CaCO3', '石灰水'],
  },
  {
    id: 'air_o2', grade: '九上', title: '红磷燃烧测定空气中氧气含量',
    objective: '测定空气中氧气约占体积 1/5',
    reagents: ['P', 'O2'], equip: ['combustion_spoon', 'gas_jar', 'water_trough', 'alcohol_burner'],
    steps: ['燃烧匙装红磷，点燃后迅速伸入集气瓶并塞紧', '冷却后打开止水夹，观察水进入瓶内体积', '约 1/5 体积水被吸入'],
    phenomenon: '大量白烟（P4O10），放热，水进入约 1/5',
    match: ['P + O2', '红磷'],
  },
  {
    id: 'fe_o2', grade: '九上', title: '铁丝在氧气中燃烧',
    objective: '观察剧烈氧化现象，认识 Fe3O4',
    reagents: ['Fe', 'O2'], equip: ['gas_jar', 'combustion_spoon', 'water_trough'],
    steps: ['集气瓶预先放少量水或细沙', '铁丝末端系火柴，点燃后伸入盛 O2 的集气瓶'],
    phenomenon: '剧烈燃烧、火星四射、生成黑色固体 Fe3O4',
    match: ['Fe + O2', '铁丝在氧气中燃烧'],
  },
  {
    id: 's_o2', grade: '九上', title: '硫在氧气中燃烧',
    objective: '对比硫在空气与氧气中燃烧的现象',
    reagents: ['S', 'O2'], equip: ['combustion_spoon', 'gas_jar'],
    steps: ['燃烧匙装少量硫粉，点燃后伸入盛 O2 的集气瓶', '瓶底放少量水吸收 SO2'],
    phenomenon: '明亮蓝紫色火焰，产生有刺激性气味的 SO2',
    match: ['S + O2', '硫在氧气中燃烧'],
  },
  {
    id: 'c_o2', grade: '九上', title: '木炭在氧气中燃烧',
    objective: '验证木炭燃烧产物是 CO2',
    reagents: ['C', 'O2', 'Ca(OH)2'], equip: ['combustion_spoon', 'gas_jar'],
    steps: ['木炭点燃后伸入盛 O2 的集气瓶', '反应后倒入澄清石灰水振荡'],
    phenomenon: '发白光、放热，石灰水变浑浊',
    match: ['C + O2', '木炭在氧气中燃烧'],
  },
  {
    id: 'water_electrolysis', grade: '九上', title: '水的组成（电解水）',
    objective: '证明水由氢、氧两种元素组成（H:O = 2:1）',
    reagents: ['H2O'], equip: ['water_trough', 'battery_box', 'switch_single', 'gas_jar'],
    steps: ['水槽装水，电池盒接电极并浸入水中', '闭合开关，观察两极气泡体积比', '检验 H2 可燃、O2 助燃'],
    phenomenon: '负极 H2 与正极 O2 体积比约 2:1',
    match: ['H2O -> H2 + O2', '电解水'],
  },
  {
    id: 'filtration', grade: '九上', title: '粗盐提纯（溶解·过滤·蒸发）',
    objective: '掌握过滤与蒸发操作，除去不溶性杂质',
    reagents: ['NaCl', 'H2O'], equip: ['beaker_250', 'funnel_glass', 'filter_paper', 'glass_rod', 'evaporating_dish', 'iron_stand', 'alcohol_burner'],
    steps: ['烧杯溶解粗盐', '滤纸折好放入漏斗，玻璃棒引流过滤', '滤液倒入蒸发皿加热蒸发结晶'],
    phenomenon: '滤渣留在滤纸上，蒸发皿析出白色 NaCl 晶体',
    match: ['NaCl', '蒸发'],
  },
  {
    id: 'indicator', grade: '九下', title: '酸碱指示剂变色',
    objective: '用石蕊、酚酞、甲基橙鉴别酸和碱',
    reagents: ['litmus', 'phenolphthalein', 'HCl', 'NaOH'], equip: ['test_tube', 'test_tube rack', 'dropper'],
    steps: ['取少量稀盐酸与氢氧化钠溶液于两支试管', '分别滴加紫色石蕊与无色酚酞'],
    phenomenon: '石蕊遇酸变红、遇碱变蓝；酚酞遇碱变红、遇酸不变色',
    match: ['石蕊', '酚酞', '甲基橙'],
  },
  {
    id: 'neutralization', grade: '九下', title: '盐酸中和氢氧化钠',
    objective: '理解中和反应放热，生成盐和水',
    reagents: ['HCl', 'NaOH', 'phenolphthalein'], equip: ['beaker_250', 'burette', 'glass_rod'],
    steps: ['NaOH 中滴酚酞显红色', '用滴定管逐滴加 HCl 并搅拌', '红色刚好褪去即达中和终点'],
    phenomenon: '溶液由红变无色，温度升高',
    match: ['HCl + NaOH', '中和'],
  },
  {
    id: 'metal_acid', grade: '九下', title: '金属活动性：锌/铁与酸制氢',
    objective: '比较 Mg、Zn、Fe、Cu 与酸反应的剧烈程度',
    reagents: ['Zn', 'Fe', 'Mg', 'Cu', 'HCl', 'H2SO4'], equip: ['test_tube', 'test_tube rack'],
    steps: ['四支试管分别放 Mg、Zn、Fe、Cu', '各加稀盐酸，观察气泡快慢', 'Cu 不反应，说明排在 H 后'],
    phenomenon: 'Mg > Zn > Fe > (H) > Cu，冒泡速率依次减弱',
    match: ['Zn + HCl', 'Mg + HCl', 'Fe + HCl', 'Zn + H2SO4'],
  },
  {
    id: 'metal_displace', grade: '九下', title: '铁钉置换硫酸铜中的铜',
    objective: '验证金属活动性 Fe > Cu',
    reagents: ['Fe', 'CuSO4'], equip: ['beaker_100', 'tweezers'],
    steps: ['用镊子夹洁净铁钉浸入硫酸铜溶液', '静置观察表面与溶液颜色变化'],
    phenomenon: '铁钉表面析出红色铜，蓝色溶液渐变浅绿（FeSO4）',
    match: ['Fe + CuSO4', '铁钉浸入硫酸铜'],
  },
  {
    id: 'co_reduce_fe2o3', grade: '九下', title: '一氧化碳还原氧化铁（炼铁原理）',
    objective: '理解工业炼铁的主要反应',
    reagents: ['Fe2O3', 'CO'], equip: ['test_tube', 'iron_stand', 'alcohol_burner', 'delivery_tube', 'gas_jar'],
    steps: ['试管装氧化铁，先通 CO 排尽空气再加热', '观察红棕粉末变黑，尾气点燃处理'],
    phenomenon: '红棕色 Fe2O3 变黑（铁粉），生成 CO2',
    match: ['Fe2O3 + CO', '一氧化碳还原氧化铁'],
  },
  {
    id: 'rust_remove', grade: '九下', title: '盐酸除铁锈',
    objective: '认识酸与金属氧化物的反应',
    reagents: ['Fe2O3', 'HCl'], equip: ['beaker_100', 'tweezers'],
    steps: ['把带铁锈的铁钉放入稀盐酸', '观察锈层溶解与溶液颜色'],
    phenomenon: '红棕色铁锈消失，溶液变黄（FeCl3）',
    match: ['Fe2O3 + HCl', '盐酸除铁锈'],
  },
  {
    id: 'carbonate_test', grade: '九下', title: '碳酸盐检验',
    objective: '用稀盐酸与石灰水检验 CO3²⁻',
    reagents: ['Na2CO3', 'HCl', 'Ca(OH)2'], equip: ['test_tube', 'delivery_tube', 'gas_jar'],
    steps: ['试管加 Na2CO3 与稀盐酸', '把生成气体通入澄清石灰水'],
    phenomenon: '剧烈冒泡，石灰水变浑浊',
    match: ['Na2CO3 + HCl', 'CO2 + Ca(OH)2'],
  },
  {
    id: 'ammonium_test', grade: '九下', title: '铵态氮肥检验',
    objective: '理解铵盐与碱共热放出氨气（不可与熟石灰混用）',
    reagents: ['NH4Cl', 'NaOH'], equip: ['test_tube', 'iron_stand', 'alcohol_burner'],
    steps: ['试管加 NH4Cl 与 NaOH 溶液', '加热，闻气味（扇闻法）或用湿润红色石蕊试纸检验'],
    phenomenon: '放出有刺激性气味的 NH3，试纸变蓝',
    match: ['NH4Cl + NaOH', '铵盐与碱'],
  },
  {
    id: 'ion_cl_so4', grade: '九下', title: '氯离子与硫酸根检验',
    objective: '用 AgNO3 与 BaCl2 鉴别 Cl⁻ 与 SO4²⁻',
    reagents: ['HCl', 'AgNO3', 'H2SO4', 'BaCl2'], equip: ['test_tube', 'test_tube rack', 'dropper'],
    steps: ['一管加 HCl + AgNO3', '另一管加 H2SO4 + BaCl2'],
    phenomenon: '分别生成不溶于稀硝酸的白色 AgCl 与白色 BaSO4 沉淀',
    match: ['HCl + AgNO3', 'H2SO4 + BaCl2', 'AgNO3 + NaCl'],
  },
  {
    id: 'double_decomp', grade: '九下', title: '复分解反应条件（沉淀·气体·水）',
    objective: '掌握复分解发生必须有沉淀、气体或水生成',
    reagents: ['CuSO4', 'NaOH', 'Na2CO3', 'CaCl2'], equip: ['test_tube', 'test_tube rack', 'dropper'],
    steps: ['硫酸铜加氢氧化钠', '碳酸钠加氯化钙', '对比无明显变化的组合'],
    phenomenon: '生成蓝色 Cu(OH)2 沉淀、白色 CaCO3 沉淀',
    match: ['CuSO4 + NaOH', 'Na2CO3 + CaCl2'],
  },
  {
    id: 'catalyst', grade: '九上', title: '催化剂对反应速率的影响',
    objective: '对比 MnO2 / KI / FeCl3 催化 H2O2 分解',
    reagents: ['H2O2', 'MnO2', 'KI', 'FeCl3'], equip: ['flask_conical', 'delivery_tube', 'gas_jar'],
    steps: ['三只锥形瓶各加等量 H2O2', '分别加入 MnO2、KI、FeCl3', '观察放氧速率与泡沫'],
    phenomenon: '加催化剂后迅速产生大量氧气与泡沫，催化剂不被消耗',
    match: ['H2O2 -> H2O + O2', '二氧化锰催化', '大象牙膏', '催化'],
  },
  {
    id: 'flame_test', grade: '拓展', title: '焰色反应（钠·钾·钙·铜·钡·锶）',
    objective: '用焰色鉴别金属离子，蓝色钴玻璃滤去钠黄观察钾紫',
    reagents: ['NaCl', 'KNO3', 'CaCl2', 'CuCl2', 'BaCl2', 'SrCl2'], equip: ['platinum_wire', 'alcohol_burner', 'cobalt_glass'],
    steps: ['铂丝蘸取盐溶液，移到点着的酒精灯火焰上方', '观察火焰颜色：Na 黄、K 紫、Ca 砖红、Cu 绿、Ba 黄绿、Sr 洋红', '观察钾时把蓝色钴玻璃摆在桌上滤去钠黄'],
    phenomenon: '火焰按金属离子显示特征颜色',
    match: ['焰色反应'],
  },
  {
    id: 'starch_iodine', grade: '九下', title: '淀粉遇碘变蓝',
    objective: '掌握淀粉的特征检验',
    reagents: ['starch', 'I2'], equip: ['test_tube', 'dropper'],
    steps: ['试管加淀粉溶液', '滴加碘水或放入少量碘'],
    phenomenon: '溶液/糊状物变蓝',
    match: ['淀粉遇碘变蓝'],
  },
  {
    id: 'combustion', grade: '九上', title: '蜡烛燃烧与产物检验',
    objective: '探究蜡烛燃烧生成水和二氧化碳',
    reagents: ['C25H52', 'O2', 'Ca(OH)2'], equip: ['gas_jar', 'beaker_100'],
    steps: ['点燃蜡烛，上方罩冷而干燥的烧杯观察水雾', '迅速倒转烧杯倒入澄清石灰水振荡'],
    phenomenon: '内壁有水雾，澄清石灰水变浑浊',
    match: ['C25H52 + O2', '蜡烛燃烧'],
  },
]);

/** 判定某实验是否完成 / 器材是否齐备 */
export function checkExperiment(exp, lab) {
  const placed = (lab && Array.isArray(lab.placed)) ? lab.placed : [];
  const names = new Set(placed.map((p) => p.name));
  const missingEquip = (exp.equip || []).filter((n) => !names.has(n));
  const log = (lab && Array.isArray(lab.experimentLog)) ? lab.experimentLog : [];
  const done = log.some((e) => (exp.match || []).some((k) => (e.title || '').includes(k) || (e.equation || '').includes(k)));
  return { done, missingEquip, ready: missingEquip.length === 0, logCount: log.length };
}

export function experimentProgress(lab) {
  let done = 0;
  for (const e of JUNIOR_EXPERIMENTS) if (checkExperiment(e, lab).done) done++;
  return { done, total: JUNIOR_EXPERIMENTS.length };
}
