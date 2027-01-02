// 实验沙盒 · 反应预测（容器里的药品集合 → 匹配预设实验 → 交给 chem/index.analyze 算）
// ---------------------------------------------------------------------------
// analyze() 需要完整方程式（含产物）；玩家做实验时只负责「往容器里加药品」，
// 产物由这里的「预设实验库」匹配，再交给 analyze 做配平 / 热力学 / 可行性 / 现象计算。
// 规则是无序二物质对：容器里同时存在 a 与 b 就命中（先命中先算）。
// 每条规则写「未配平」的方程即可，配平与热力学全部由引擎计算，不写死数字。
// fx 是给场景的视觉现象码：boom 爆炸 / flash 强光 / smoke 烟 / heat 放热 / gas 气泡 /
//   precipitate 沉淀 / color 变色 / sparks 火星四射 / foam 泡沫溢出（大象牙膏）/ boil 剧烈放热沸腾。
//   没写 fx 的按 analyze 的现象派生。
// 组合不在库里时：面板提示「未收录」，玩家可以切到「化学」数据面板手输方程式让引擎演算兜底。
import { analyze } from './index.js';
import { synthesizeReactions, estimatedThermo } from './synthesize.js';
import { catalysisFor } from './catalysis.js';
import { SPECIES_DATA, SPECIES_DATA_AQ } from './data.js';

// 预设实验库（无序二物质对）
const RULES = [
  // ===================== 一、剧烈反应 / 爆炸 / 强现象 =====================
  { a: 'Fe', b: 'O2', eq: 'Fe + O2 -> Fe3O4', title: '铁丝在氧气中燃烧（火星四射·生成黑色 Fe3O4）', fx: ['sparks', 'flash', 'heat'] },
  { a: 'Mg', b: 'O2', eq: 'Mg + O2 -> MgO', title: '镁条在氧气中燃烧（耀眼白光·火星）', fx: ['flash', 'sparks', 'smoke'] },
  { a: 'H2', b: 'O2', eq: 'H2 + O2 -> H2O', title: '氢气在氧气中燃烧（爆鸣·爆炸）', fx: ['boom', 'flash', 'heat'] },
  { a: 'H2O2', b: 'KI', eq: 'H2O2 -> H2O + O2', title: '大象牙膏（碘化钾催化双氧水·泡沫喷涌溢出）', fx: ['foam', 'heat', 'gas'] },
  { a: 'H2O2', b: 'MnO2', eq: 'H2O2 -> H2O + O2', title: '二氧化锰催化双氧水（剧烈放氧·泡沫溢出）', fx: ['foam', 'gas', 'heat'] },
  { a: 'Na', b: 'H2O', eq: 'Na + H2O -> NaOH + H2', title: '钠与水反应（浮熔游响红·爆燃）', fx: ['boom', 'flash', 'sparks', 'boil', 'smoke', 'gas'] },
  { a: 'K', b: 'H2O', eq: 'K + H2O -> KOH + H2', title: '钾与水反应（剧烈爆燃）', fx: ['boom', 'flash', 'sparks', 'boil', 'foam', 'smoke', 'gas'] },
  { a: 'Na2O', b: 'H2O', eq: 'Na2O + H2O -> NaOH', title: '氧化钠溶于水（剧烈放热沸腾）', fx: ['boil', 'heat'] },
  { a: 'CaO', b: 'H2O', eq: 'CaO + H2O -> Ca(OH)2', title: '生石灰遇水（放热沸腾）', fx: ['boil', 'heat', 'smoke'] },
  { a: 'NaClO', b: 'HCl', eq: 'NaClO + HCl -> NaCl + Cl2 + H2O', title: '84 消毒液遇洁厕灵（产生有毒氯气）', fx: ['gas', 'smoke'] },
  { a: 'KMnO4', b: 'HCl', eq: 'KMnO4 + HCl -> KCl + MnCl2 + Cl2 + H2O', title: '高锰酸钾氧化浓盐酸（黄绿色气体）', fx: ['gas', 'smoke', 'color'] },
  // ===================== 二、金属 + 酸（置换氢气）=====================
  { a: 'HCl', b: 'Zn', eq: 'Zn + HCl -> ZnCl2 + H2', title: '锌粒与稀盐酸（实验室制氢气）', fx: ['gas', 'heat'] },
  { a: 'HCl', b: 'Fe', eq: 'Fe + HCl -> FeCl2 + H2', title: '铁与稀盐酸（溶液变浅绿）', fx: ['gas', 'color'] },
  { a: 'HCl', b: 'Mg', eq: 'Mg + HCl -> MgCl2 + H2', title: '镁与稀盐酸（剧烈冒泡）', fx: ['gas', 'heat', 'smoke'] },
  { a: 'H2SO4', b: 'Zn', eq: 'Zn + H2SO4 -> ZnSO4 + H2', title: '锌粒与稀硫酸（制氢气）', fx: ['gas', 'heat'] },
  { a: 'H2SO4', b: 'Fe', eq: 'Fe + H2SO4 -> FeSO4 + H2', title: '铁与稀硫酸（溶液变浅绿）', fx: ['gas', 'color'] },
  // ===================== 三、金属 + 盐溶液（置换）=====================
  { a: 'CuSO4', b: 'Fe', eq: 'Fe + CuSO4 -> FeSO4 + Cu', title: '铁钉浸入硫酸铜（表面析出红色铜）', fx: ['color', 'precipitate'] },
  { a: 'CuSO4', b: 'Zn', eq: 'Zn + CuSO4 -> ZnSO4 + Cu', title: '锌粒置换硫酸铜中的铜', fx: ['color', 'precipitate'] },
  { a: 'Fe', b: 'CuCl2', eq: 'Fe + CuCl2 -> FeCl2 + Cu', title: '铁置换氯化铜中的铜', fx: ['color', 'precipitate'] },
  { a: 'Zn', b: 'CuCl2', eq: 'Zn + CuCl2 -> ZnCl2 + Cu', title: '锌置换氯化铜中的铜', fx: ['color', 'precipitate'] },
  { a: 'Fe', b: 'FeCl3', eq: 'Fe + FeCl3 -> FeCl2', title: '铁与氯化铁（棕黄变浅绿）', fx: ['color'] },
  { a: 'Cu', b: 'FeCl3', eq: 'Cu + FeCl3 -> CuCl2 + FeCl2', title: '铜与氯化铁（腐蚀铜板，溶液变蓝绿）', fx: ['color'] },
  // ===================== 四、中和反应（酸 + 碱）=====================
  { a: 'HCl', b: 'NaOH', eq: 'HCl + NaOH -> NaCl + H2O', title: '盐酸中和氢氧化钠', fx: ['heat'] },
  { a: 'H2SO4', b: 'NaOH', eq: 'H2SO4 + NaOH -> Na2SO4 + H2O', title: '硫酸中和氢氧化钠', fx: ['heat'] },
  { a: 'HCl', b: 'KOH', eq: 'HCl + KOH -> KCl + H2O', title: '盐酸中和氢氧化钾', fx: ['heat'] },
  { a: 'H2SO4', b: 'KOH', eq: 'H2SO4 + KOH -> K2SO4 + H2O', title: '硫酸中和氢氧化钾', fx: ['heat'] },
  { a: 'HCl', b: 'Ca(OH)2', eq: 'HCl + Ca(OH)2 -> CaCl2 + H2O', title: '盐酸中和石灰水', fx: ['heat'] },
  { a: 'H2SO4', b: 'Ca(OH)2', eq: 'H2SO4 + Ca(OH)2 -> CaSO4 + H2O', title: '硫酸中和石灰水（微溶）', fx: ['heat'] },
  { a: 'HCl', b: 'Ba(OH)2', eq: 'HCl + Ba(OH)2 -> BaCl2 + H2O', title: '盐酸中和氢氧化钡', fx: ['heat'] },
  { a: 'H2SO4', b: 'Ba(OH)2', eq: 'H2SO4 + Ba(OH)2 -> BaSO4 + H2O', title: '硫酸中和氢氧化钡（白色沉淀·放热）', fx: ['precipitate', 'heat'] },
  { a: 'HNO3', b: 'NaOH', eq: 'HNO3 + NaOH -> NaNO3 + H2O', title: '硝酸中和氢氧化钠', fx: ['heat'] },
  // ===================== 五、酸 + 碱（不溶性碱溶解）=====================
  { a: 'H2SO4', b: 'Cu(OH)2', eq: 'H2SO4 + Cu(OH)2 -> CuSO4 + H2O', title: '硫酸溶解氢氧化铜（蓝色沉淀消失）', fx: ['color'] },
  { a: 'HCl', b: 'Cu(OH)2', eq: 'HCl + Cu(OH)2 -> CuCl2 + H2O', title: '盐酸溶解氢氧化铜', fx: ['color'] },
  // ===================== 六、金属氧化物 + 酸 =====================
  { a: 'HCl', b: 'CuO', eq: 'CuO + HCl -> CuCl2 + H2O', title: '盐酸溶解氧化铜（黑色粉末消失，溶液变绿）', fx: ['color'] },
  { a: 'H2SO4', b: 'CuO', eq: 'CuO + H2SO4 -> CuSO4 + H2O', title: '硫酸溶解氧化铜（蓝色溶液）', fx: ['color'] },
  { a: 'HCl', b: 'ZnO', eq: 'HCl + ZnO -> ZnCl2 + H2O', title: '盐酸溶解氧化锌', fx: ['color'] },
  { a: 'H2SO4', b: 'ZnO', eq: 'H2SO4 + ZnO -> ZnSO4 + H2O', title: '硫酸溶解氧化锌', fx: ['color'] },
  { a: 'HCl', b: 'Na2O', eq: 'HCl + Na2O -> NaCl + H2O', title: '盐酸溶解氧化钠', fx: ['heat'] },
  { a: 'H2SO4', b: 'Na2O', eq: 'H2SO4 + Na2O -> Na2SO4 + H2O', title: '硫酸溶解氧化钠', fx: ['heat'] },
  { a: 'HCl', b: 'CaO', eq: 'HCl + CaO -> CaCl2 + H2O', title: '盐酸溶解氧化钙', fx: ['heat'] },
  { a: 'H2SO4', b: 'CaO', eq: 'H2SO4 + CaO -> CaSO4 + H2O', title: '硫酸溶解氧化钙（微溶）', fx: ['heat'] },
  // ===================== 七、酸 + 碳酸盐 / 碳酸氢盐（放 CO2）=====================
  { a: 'HCl', b: 'Na2CO3', eq: 'HCl + Na2CO3 -> NaCl + H2O + CO2', title: '盐酸与碳酸钠（剧烈冒泡）', fx: ['gas'] },
  { a: 'HCl', b: 'NaHCO3', eq: 'HCl + NaHCO3 -> NaCl + H2O + CO2', title: '盐酸与小苏打（剧烈冒泡）', fx: ['gas'] },
  { a: 'HCl', b: 'CaCO3', eq: 'HCl + CaCO3 -> CaCl2 + H2O + CO2', title: '盐酸与碳酸钙（鸡蛋壳/大理石冒泡）', fx: ['gas'] },
  { a: 'H2SO4', b: 'Na2CO3', eq: 'H2SO4 + Na2CO3 -> Na2SO4 + H2O + CO2', title: '硫酸与碳酸钠', fx: ['gas'] },
  { a: 'H2SO4', b: 'NaHCO3', eq: 'H2SO4 + NaHCO3 -> Na2SO4 + H2O + CO2', title: '硫酸与小苏打', fx: ['gas'] },
  { a: 'H2SO4', b: 'CaCO3', eq: 'H2SO4 + CaCO3 -> CaSO4 + H2O + CO2', title: '硫酸与碳酸钙（生成微溶硫酸钙）', fx: ['gas'] },
  { a: 'HCl', b: 'K2CO3', eq: 'HCl + K2CO3 -> KCl + H2O + CO2', title: '盐酸与碳酸钾', fx: ['gas'] },
  { a: 'H2SO4', b: 'K2CO3', eq: 'H2SO4 + K2CO3 -> K2SO4 + H2O + CO2', title: '硫酸与碳酸钾', fx: ['gas'] },
  { a: 'HCl', b: 'BaCO3', eq: 'HCl + BaCO3 -> BaCl2 + H2O + CO2', title: '盐酸与碳酸钡', fx: ['gas'] },
  { a: 'H2SO4', b: 'BaCO3', eq: 'H2SO4 + BaCO3 -> BaSO4 + H2O + CO2', title: '硫酸与碳酸钡（白色沉淀+气泡）', fx: ['gas', 'precipitate'] },
  { a: 'HNO3', b: 'Na2CO3', eq: 'HNO3 + Na2CO3 -> NaNO3 + H2O + CO2', title: '硝酸与碳酸钠', fx: ['gas'] },
  { a: 'HCl', b: 'Na2SO3', eq: 'HCl + Na2SO3 -> NaCl + SO2 + H2O', title: '盐酸与亚硫酸钠（刺激性气味气体）', fx: ['gas', 'smoke'] },
  { a: 'H2SO4', b: 'Na2SO3', eq: 'H2SO4 + Na2SO3 -> Na2SO4 + SO2 + H2O', title: '硫酸与亚硫酸钠（刺激性气味气体）', fx: ['gas', 'smoke'] },
  // ===================== 八、沉淀反应 =====================
  { a: 'HCl', b: 'AgNO3', eq: 'HCl + AgNO3 -> AgCl + HNO3', title: '盐酸与硝酸银（白色沉淀·检验氯离子）', fx: ['precipitate'] },
  { a: 'AgNO3', b: 'NaCl', eq: 'AgNO3 + NaCl -> AgCl + NaNO3', title: '硝酸银与氯化钠（白色沉淀）', fx: ['precipitate'] },
  { a: 'AgNO3', b: 'KCl', eq: 'AgNO3 + KCl -> AgCl + KNO3', title: '硝酸银与氯化钾（白色沉淀）', fx: ['precipitate'] },
  { a: 'H2SO4', b: 'BaCl2', eq: 'H2SO4 + BaCl2 -> BaSO4 + HCl', title: '硫酸与氯化钡（白色沉淀·检验硫酸根）', fx: ['precipitate'] },
  { a: 'CuSO4', b: 'BaCl2', eq: 'CuSO4 + BaCl2 -> BaSO4 + CuCl2', title: '硫酸铜与氯化钡（白色沉淀·溶液变绿）', fx: ['precipitate', 'color'] },
  { a: 'BaCl2', b: 'K2SO4', eq: 'BaCl2 + K2SO4 -> BaSO4 + KCl', title: '氯化钡与硫酸钾（白色沉淀）', fx: ['precipitate'] },
  { a: 'BaCl2', b: 'Na2SO4', eq: 'BaCl2 + Na2SO4 -> BaSO4 + NaCl', title: '氯化钡与硫酸钠（白色沉淀）', fx: ['precipitate'] },
  { a: 'ZnSO4', b: 'BaCl2', eq: 'ZnSO4 + BaCl2 -> BaSO4 + ZnCl2', title: '硫酸锌与氯化钡（白色沉淀）', fx: ['precipitate'] },
  { a: 'CuSO4', b: 'NaOH', eq: 'CuSO4 + NaOH -> Cu(OH)2 + Na2SO4', title: '硫酸铜与氢氧化钠（蓝色絮状沉淀）', fx: ['precipitate', 'color'] },
  { a: 'CuSO4', b: 'KOH', eq: 'CuSO4 + KOH -> Cu(OH)2 + K2SO4', title: '硫酸铜与氢氧化钾（蓝色沉淀）', fx: ['precipitate', 'color'] },
  { a: 'CuSO4', b: 'Ca(OH)2', eq: 'CuSO4 + Ca(OH)2 -> Cu(OH)2 + CaSO4', title: '硫酸铜与石灰水（配制波尔多液）', fx: ['precipitate', 'color'] },
  { a: 'CuCl2', b: 'NaOH', eq: 'CuCl2 + NaOH -> Cu(OH)2 + NaCl', title: '氯化铜与氢氧化钠（蓝色沉淀）', fx: ['precipitate', 'color'] },
  { a: 'FeCl3', b: 'NaOH', eq: 'FeCl3 + NaOH -> Fe(OH)3 + NaCl', title: '氯化铁与氢氧化钠（红褐色沉淀）', fx: ['precipitate', 'color'] },
  { a: 'FeCl3', b: 'KOH', eq: 'FeCl3 + KOH -> Fe(OH)3 + KCl', title: '氯化铁与氢氧化钾（红褐色沉淀）', fx: ['precipitate', 'color'] },
  { a: 'MgCl2', b: 'NaOH', eq: 'MgCl2 + NaOH -> Mg(OH)2 + NaCl', title: '氯化镁与氢氧化钠（白色沉淀）', fx: ['precipitate'] },
  { a: 'Na2CO3', b: 'CaCl2', eq: 'Na2CO3 + CaCl2 -> CaCO3 + NaCl', title: '碳酸钠与氯化钙（白色沉淀）', fx: ['precipitate'] },
  { a: 'Na2CO3', b: 'BaCl2', eq: 'Na2CO3 + BaCl2 -> BaCO3 + NaCl', title: '碳酸钠与氯化钡（白色沉淀）', fx: ['precipitate'] },
  { a: 'CaCl2', b: 'K2CO3', eq: 'CaCl2 + K2CO3 -> CaCO3 + KCl', title: '氯化钙与碳酸钾（白色沉淀）', fx: ['precipitate'] },
  { a: 'CaCl2', b: 'K2SO4', eq: 'CaCl2 + K2SO4 -> CaSO4 + KCl', title: '氯化钙与硫酸钾（微溶变浑）', fx: ['precipitate'] },
  { a: 'Ba(OH)2', b: 'Na2SO4', eq: 'Ba(OH)2 + Na2SO4 -> BaSO4 + NaOH', title: '氢氧化钡与硫酸钠（白色沉淀）', fx: ['precipitate'] },
  // ===================== 八、初中核心实验：空气 / 氧气 / 二氧化碳 / 燃烧 / 金属 / 肥料 =====================
  { a: 'CO2', b: 'Ca(OH)2', eq: 'CO2 + Ca(OH)2 -> CaCO3 + H2O', title: '二氧化碳通入澄清石灰水（变浑浊·检验 CO2）', fx: ['precipitate'] },
  { a: 'CO2', b: 'NaOH', eq: 'CO2 + NaOH -> Na2CO3 + H2O', title: '二氧化碳被氢氧化钠吸收', fx: ['heat'] },
  // CO₂ 溶于水是可逆微弱过程（K≈1.7e-3），酸性溶液（HCl/H₂SO₄/HNO₃ 等）里根本不生成碳酸：
  // 加 not 约束——容器里有酸时跳过本条，否则制 CO₂ 实验（CaCO₃+HCl）产出的 CO₂ 会被"吸收"成 H₂CO₃ 而收集不到
  { a: 'CO2', b: 'H2O', eq: 'CO2 + H2O -> H2CO3', title: '二氧化碳溶于水生成碳酸', fx: ['none'], driven: 'CO2 溶于水建立碳酸溶解平衡，溶液呈弱酸性', not: ['HCl', 'H2SO4', 'HNO3', 'H3PO4', 'CH3COOH', 'H2SO3', 'HClO'] },
  { a: 'SO2', b: 'Ca(OH)2', eq: 'SO2 + Ca(OH)2 -> CaSO3 + H2O', title: '二氧化硫通入石灰水（白色沉淀）', fx: ['precipitate'], driven: '酸性氧化物被碱吸收并析出难溶 CaSO3 沉淀' },
  { a: 'P', b: 'O2', eq: 'P + O2 -> P4O10', title: '红磷燃烧（测定空气中氧气含量·大量白烟）', fx: ['smoke', 'flash', 'heat'] },
  { a: 'C', b: 'O2', eq: 'C + O2 -> CO2', title: '木炭在氧气中燃烧（发白光·生成 CO2）', fx: ['heat', 'flash'] },
  { a: 'S', b: 'O2', eq: 'S + O2 -> SO2', title: '硫在氧气中燃烧（明亮蓝紫色火焰·刺激性气味）', fx: ['flash', 'smoke', 'heat'] },
  { a: 'Cu', b: 'O2', eq: 'Cu + O2 -> CuO', title: '铜在空气中加热（表面变黑）', fx: ['color', 'heat'] },
  { a: 'CH4', b: 'O2', eq: 'CH4 + O2 -> CO2 + H2O', title: '甲烷燃烧（蓝色火焰）', fx: ['heat', 'flash'] },
  { a: 'CH3CH2OH', b: 'O2', eq: 'CH3CH2OH + O2 -> CO2 + H2O', title: '乙醇燃烧（淡蓝色火焰）', fx: ['heat', 'flash'] },
  { a: 'C25H52', b: 'O2', eq: 'C25H52 + O2 -> CO2 + H2O', title: '蜡烛燃烧（黄色火焰·生成 CO2 与水）', fx: ['heat', 'flash', 'smoke'] },
  { a: 'CuO', b: 'H2', eq: 'CuO + H2 -> Cu + H2O', title: '氢气还原氧化铜（黑色变红·管壁水珠）', fx: ['color'] },
  { a: 'CuO', b: 'C', eq: 'CuO + C -> Cu + CO2', title: '木炭还原氧化铜（黑色变红·生成 CO2）', fx: ['color', 'gas'] },
  { a: 'Fe2O3', b: 'CO', eq: 'Fe2O3 + CO -> Fe + CO2', title: '一氧化碳还原氧化铁（炼铁原理）', fx: ['color'] },
  { a: 'Fe2O3', b: 'HCl', eq: 'Fe2O3 + HCl -> FeCl3 + H2O', title: '盐酸除铁锈（红棕锈溶解，溶液变黄）', fx: ['color'], driven: '稀盐酸中 H+ 过量、Fe3+ 浓度极低，溶解平衡向右移动' },
  { a: 'Fe2O3', b: 'H2SO4', eq: 'Fe2O3 + H2SO4 -> Fe2(SO4)3 + H2O', title: '稀硫酸除铁锈（溶液变黄）', fx: ['color'], driven: '稀硫酸中 H+ 过量、Fe3+ 浓度极低，溶解平衡向右移动' },
  { a: 'NH4Cl', b: 'NaOH', eq: 'NH4Cl + NaOH -> NaCl + NH3 + H2O', title: '铵盐与碱共热（放出氨气·检验铵根）', fx: ['gas', 'smoke'] },
  { a: '(NH4)2SO4', b: 'Ca(OH)2', eq: '(NH4)2SO4 + Ca(OH)2 -> CaSO4 + NH3 + H2O', title: '铵态氮肥与熟石灰混合（放出氨气·不可混用）', fx: ['gas', 'smoke'] },
  { a: 'Na2CO3', b: 'Ca(OH)2', eq: 'Na2CO3 + Ca(OH)2 -> CaCO3 + NaOH', title: '纯碱与石灰水（制取烧碱·白色沉淀）', fx: ['precipitate'] },
  { a: 'Al', b: 'HCl', eq: 'Al + HCl -> AlCl3 + H2', title: '铝与稀盐酸（剧烈冒泡）', fx: ['gas', 'heat'] },
  { a: 'Al', b: 'H2SO4', eq: 'Al + H2SO4 -> Al2(SO4)3 + H2', title: '铝与稀硫酸（冒泡）', fx: ['gas', 'heat'] },
  { a: 'Ca', b: 'H2O', eq: 'Ca + H2O -> Ca(OH)2 + H2', title: '钙与水反应（放热冒泡，石灰水变浑）', fx: ['gas', 'heat', 'precipitate'] },
  { a: 'Mg', b: 'H2O', eq: 'Mg + H2O -> Mg(OH)2 + H2', title: '镁与热水反应（缓慢冒泡）', fx: ['gas'] },
  { a: 'CuSO4', b: 'Ba(OH)2', eq: 'CuSO4 + Ba(OH)2 -> BaSO4 + Cu(OH)2', title: '硫酸铜与氢氧化钡（双沉淀）', fx: ['precipitate', 'color'] },
  { a: 'FeCl3', b: 'AgNO3', eq: 'FeCl3 + AgNO3 -> AgCl + Fe(NO3)3', title: '氯化铁与硝酸银（白色沉淀）', fx: ['precipitate'] },
  { a: 'HCl', b: 'Al2O3', eq: 'HCl + Al2O3 -> AlCl3 + H2O', title: '盐酸溶解氧化铝', fx: ['color', 'heat'] },
  { a: 'NaOH', b: 'Al(OH)3', eq: 'NaOH + Al(OH)3 -> NaAlO2 + H2O', title: '氢氧化铝溶于强碱（两性）', fx: ['color'] },
  { a: 'HCl', b: 'NH3', eq: 'HCl + NH3 -> NH4Cl', title: '氨气与氯化氢（白烟·生成氯化铵）', fx: ['smoke'] },
  { a: 'H2SO4', b: 'NH3', eq: 'H2SO4 + NH3 -> (NH4)2SO4', title: '氨气被硫酸吸收', fx: ['heat', 'smoke'] },
  { a: 'CuSO4', b: 'Na2CO3', eq: 'CuSO4 + Na2CO3 + H2O -> Cu2(OH)2CO3 + Na2SO4 + CO2', title: '硫酸铜与碳酸钠（生成铜绿沉淀）', fx: ['precipitate', 'gas'] },
  { a: 'AgNO3', b: 'KBr', eq: 'AgNO3 + KBr -> AgBr + KNO3', title: '硝酸银与溴化钾（淡黄色沉淀）', fx: ['precipitate'] },
  { a: 'AgNO3', b: 'KI', eq: 'AgNO3 + KI -> AgI + KNO3', title: '硝酸银与碘化钾（黄色沉淀）', fx: ['precipitate'] },
];

// 单一物质受热分解（需要加热才命中）：heat 由面板根据「下方有无火焰 / 加热开关」传进来
const DECOMP = [
  { a: 'NaHCO3', eq: 'NaHCO3 -> Na2CO3 + H2O + CO2', title: '小苏打受热分解（放出 CO2）', fx: ['gas'] },
  { a: 'Cu(OH)2', eq: 'Cu(OH)2 -> CuO + H2O', title: '氢氧化铜受热分解（蓝色变黑）', fx: ['color'] },
  { a: 'Fe(OH)3', eq: 'Fe(OH)3 -> Fe2O3 + H2O', title: '氢氧化铁受热分解（红褐色变红棕）', fx: ['color'] },
  { a: 'Al(OH)3', eq: 'Al(OH)3 -> Al2O3 + H2O', title: '氢氧化铝受热分解（白色固体失水）', fx: ['color'] },
  // 初中核心制气 / 热分解
  { a: 'KMnO4', eq: 'KMnO4 -> K2MnO4 + MnO2 + O2', title: '加热高锰酸钾制氧气（实验室制 O2）', fx: ['gas'] },
  { a: 'KClO3', eq: 'KClO3 -> KCl + O2', title: '加热氯酸钾（MnO2 催化）制氧气', fx: ['gas'] },
  { a: 'H2O2', eq: 'H2O2 -> H2O + O2', title: '双氧水受热分解放氧', fx: ['gas'] },
  { a: 'CaCO3', eq: 'CaCO3 -> CaO + CO2', title: '高温煅烧石灰石（制生石灰与 CO2）', fx: ['gas'] },
  { a: 'Cu2(OH)2CO3', eq: 'Cu2(OH)2CO3 -> CuO + H2O + CO2', title: '碱式碳酸铜受热分解（绿色变黑·冒 CO2）', fx: ['color', 'gas'] },
  { a: 'NH4HCO3', eq: 'NH4HCO3 -> NH3 + H2O + CO2', title: '碳酸氢铵受热分解（刺激性气味）', fx: ['gas', 'smoke'] },
  { a: 'H2CO3', eq: 'H2CO3 -> H2O + CO2', title: '碳酸分解（冒气泡）', fx: ['gas'] },
];

// 视觉现象码 → 中文（面板徽章 + describePhenomena 文案）
export const FX_LABEL = {
  boom: '爆炸',
  flash: '强光',
  smoke: '烟/雾',
  heat: '放热',
  gas: '气泡',
  precipitate: '沉淀',
  color: '变色',
  sparks: '火星四射',
  foam: '泡沫溢出',
  boil: '剧烈放热沸腾',
  none: '无明显现象',
};

// 常见产物颜色（视觉：溶液变色 / 沉淀 / 金属析出）；未知物种用默认淡色
export const SPECIES_COLOR = {
  CuSO4: '#2f7fd8',
  CuCl2: '#2a9e86',
  FeSO4: '#9fd39a',
  FeCl2: '#b9dcae',
  FeCl3: '#d8a63c',
  'Cu(OH)2': '#3b86d1',
  'Fe(OH)3': '#8a4b1f',
  'Mg(OH)2': '#eef2f4',
  AgCl: '#f2f2ee',
  BaSO4: '#f4f4f0',
  CaCO3: '#efeee6',
  BaCO3: '#f0efe8',
  CaSO4: '#eef0f0',
  Cu: '#b85c2e',
  Ag: '#d9dde2',
  Zn: '#aeb6bf',
  Fe: '#6b7078',
  Mg: '#c6ccd2',
  MnCl2: '#e8b7c8',
  Cl2: '#d8e86a',
  SO2: '#e6e6c4',
  CuO: '#1e1e22',
  HNO3: '#eef4fa',
  NaCl: '#eef3f8',
  KCl: '#eef3f8',
  NaNO3: '#eef3f8',
  KNO3: '#eef3f8',
  Na2SO4: '#eef3f8',
  K2SO4: '#eef3f8',
  Na2CO3: '#eef3f8',
  K2CO3: '#eef3f8',
  CuSO4_5H2O: '#2f7fd8',
  H2O: '#cfe8ff',
  CaCl2: '#eef3f8',
  NaOH: '#eef7ff',
};

/** 把方程式的产物侧拆成化学式数组：'Zn + 2HCl -> ZnCl2 + H2' → ['ZnCl2', 'H2'] */
export function parseProducts(eq) {
  const parts = String(eq).split(/->|=>|→|=/);
  if (parts.length < 2) return [];
  return parts[1].split('+').map((s) => s.trim().replace(/^\d+(\.\d+)?\s*(?=[A-Z(])/, '')).filter(Boolean);
}

/** 把方程式的反应物侧拆成化学式数组 */
export function parseReactants(eq) {
  const parts = String(eq).split(/->|=>|→|=/);
  if (parts.length < 2) return [];
  return parts[0].split('+').map((s) => s.trim().replace(/^\d+(\.\d+)?\s*(?=[A-Z(])/, '')).filter(Boolean);
}

function runAnalyze(eq, opts, rule) {
  let result;
  try {
    result = analyze(eq, opts);
  } catch (e) {
    result = { ok: false, error: String((e && e.message) || e), verdict: 'unknown' };
  }
  // 表外物种：用离子生成焓加和补估算热力学数据，让「表里有规律、数据未收录」的反应也能算
  const msg = String((result && (result.error || result.reason)) || '');
  if (result && /缺少 ΔHf 数据/.test(msg)) {
    const missing = msg.replace(/^缺少 ΔHf 数据：/, '').split('（')[0].split('、');
    const extra = {};
    for (const f of missing) {
      const est = estimatedThermo(f);
      if (est) extra[f] = est;
    }
    if (Object.keys(extra).length) {
      try {
        result = analyze(eq, {
          ...opts,
          species: { ...SPECIES_DATA, ...SPECIES_DATA_AQ, ...extra },
        });
        if (result && result.ok) result.estimatedThermoUsed = true;
      } catch (e) { /* 保留原判定 */ }
    }
  }
  // 标准态 ΔG° 略正但在真实实验条件（过量稀酸 / 沉淀析出 / 气体逸出）下自发进行的反应：
  // 保留真实 ΔG 数值，只把 verdict 修正为 feasible 并写明驱动力，不做假数据。
  if (rule && rule.driven && result && result.ok && result.verdict === 'impossible') {
    result = {
      ...result,
      verdict: 'feasible',
      reason: rule.driven + '（标准态 ΔG° 为正，实验条件下向右进行）',
    };
  }
  return { rule, equation: eq, result };
}

/**
 * 在容器内药品里找一条能用的预设实验（失败时由调用方走「化学」面板手输方程式演算兜底）。
 * @param {string[]} formulas 容器内已有化学式（不带系数/物态）
 * @param {object} opts analyze 的选项（T / forceFast / heat：受热分解需要 opts.heat === true）
 * @returns {{ rule, equation, result } | null}
 */
export function predictReaction(formulas, opts = {}) {
  const all = (formulas || []).filter(Boolean);
  const have = new Set(all);
  if (have.size < 1) return null;
  const aOpts = { ...opts };
  delete aOpts.heat; // heat 只是匹配开关，不传给 analyze 当未知参数
  aOpts.catalysts = opts.catalysts || all;
  // 单一物质受热分解按纯固/气相算；容器内的两物质实验按溶液态盐表算（试剂瓶里都是溶液）
  const decompOpts = { ...aOpts, aqueous: false };
  const labOpts = { ...aOpts, aqueous: true };
  // 单一物质：受热分解（有热才命中）。opts.solid = 以固体 / 纯液体形态存在的化学式集合（见 synthesizeReactions）
  if (have.size === 1) {
    if (!opts.heat) return null;
    const only = Array.from(have)[0];
    if (opts.solid && !opts.solid.has(only)) return null;
    for (const d of DECOMP) {
      if (d.a === only) return withCatalysis(runAnalyze(d.eq, decompOpts, { ...d, b: null }), all);
    }
    const synth = synthesizeReactions(all, { heat: true, solid: opts.solid })
      .filter((c) => c.source === 'synthesized');
    return bestSynthesized(synth, decompOpts, all);
  }
  for (const r of RULES) {
    if (r.a === r.b) continue;
    if (!have.has(r.a) || !have.has(r.b)) continue;
    // not：容器里出现任一排除物时跳过本条（如酸性溶液里 CO₂ 不会生成碳酸）
    if (Array.isArray(r.not) && r.not.some((x) => have.has(x))) continue;
    return withCatalysis(runAnalyze(r.eq, labOpts, r), all);
  }
  // 表外组合：按化学规律推导候选，再交给 analyze 做配平/热力学/动力学判定
  const synth = synthesizeReactions(all, { heat: !!opts.heat, solid: opts.solid });
  return bestSynthesized(synth, labOpts, all);
}

/** 合并容器内催化剂的现象，让催化反应呈现正确的剧烈现象 */
function withCatalysis(hit, all) {
  if (!hit || !hit.result || !hit.result.ok || !hit.result.catalyst) return hit;
  const cat = catalysisFor(all, []);
  const fx = (hit.rule && Array.isArray(hit.rule.fx)) ? hit.rule.fx.slice() : [];
  if (cat && cat.fx) for (const f of cat.fx) if (!fx.includes(f)) fx.push(f);
  return {
    ...hit,
    rule: { ...(hit.rule || {}), title: (hit.rule && hit.rule.title ? hit.rule.title + ' · ' : '') + cat.label, fx },
  };
}

const VERDICT_RANK = { feasible: 3, equilibrium: 2, slow: 1, impossible: 0, unknown: -1 };

// 合成器已经按独立化学判据筛选过的反应类型；当热力学表缺项只能用离子加和估算时，
// 以活动性顺序 / 溶度积 / 产气判据为准，避免估算误差把真实可行的反应误判为不可能。
const DRIVEN_BASIS = Object.freeze({
  neutralization: '酸碱中和生成水/盐',
  metal_acid: '金属活动性位于氢前，可置换酸中氢',
  displacement: '金属活动性顺序：活泼金属置换较不活泼金属',
  metathesis: '复分解生成难溶沉淀或逸出气体',
  acid_gas: '强酸置换弱酸，生成气体逸出',
  combustion: '与氧气剧烈化合',
  halogen_displacement: '卤素氧化性顺序置换',
  decomposition: '受热分解放出气体或生成更稳定氧化物',
});

function bestSynthesized(cands, opts, all) {
  let best = null, bestScore = -1;
  for (const c of cands.slice(0, 60)) {
    let hit = withCatalysis(runAnalyze(c.equation, opts, c), all);
    const r = hit.result;
    if (!r || !r.ok) continue;
    const basis = DRIVEN_BASIS[c.kind];
    if (r.estimatedThermoUsed && basis && (r.verdict === 'impossible' || r.verdict === 'slow')) {
      hit = {
        ...hit,
        result: { ...r, verdict: 'feasible', reason: basis + '（部分物种热力学参数为离子加和估算）' },
      };
    }
    const score = VERDICT_RANK[hit.result.verdict] || 0;
    if (score > bestScore) { bestScore = score; best = hit; }
    if (score >= 3 && (c.fx || []).indexOf('precipitate') >= 0) break; // 沉淀/产气反应优先
  }
  return bestScore >= 2 ? best : null;
}

/** 暴露规则表（测试 / 文档用） */
export function listRules() {
  return RULES.map((r) => ({ ...r }));
}

/** 暴露受热分解表 */
export function listDecompRules() {
  return DECOMP.map((r) => ({ ...r }));
}

export default {
  predictReaction, parseProducts, parseReactants, listRules, listDecompRules,
  SPECIES_COLOR, FX_LABEL,
};
