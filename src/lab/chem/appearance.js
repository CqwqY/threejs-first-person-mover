// 化学引擎 · 物质外观（颜色 / 物态 / 溶解性）
// ---------------------------------------------------------------------------
// 两条路：
//   1) 查表：常见单质 / 氧化物 / 酸 / 碱 / 盐 / 有机物 的真实颜色与物态（室温、常压）
//   2) 推算：表里没有的化学式，按元素组成 + 常见水合离子颜色估算，并给出置信说明
// 说明里的「溶液」指该物质以水溶液存在时的颜色（水合离子颜色），不是纯物质颜色。
// 所有颜色是 CSS 十六进制，给容器内液体 / 固体 / 气体薄雾上色用。
import { parseFormula } from './parse.js';

// 状态码：s 固体 / l 纯液体 / g 气体 / aq 水溶液（无限稀释）
// 每条：[中文名, 状态, 颜色, 溶于水?, 备注]
//   溶于水只对固态/液态物质有意义：true 易溶 / false 难溶 / null 不适用
const TABLE = {
  // ===================== 单质 =====================
  H2: ['氢气', 'g', '#eef4ff', null, '无色无味气体，密度最小'],
  O2: ['氧气', 'g', '#e6f2ff', null, '无色无味气体，助燃'],
  N2: ['氮气', 'g', '#eaf0fa', null, '无色无味气体，化学性质稳定'],
  Cl2: ['氯气', 'g', '#a8d538', null, '黄绿色、有刺激性气味的有毒气体'],
  F2: ['氟气', 'g', '#e2eda0', null, '淡黄绿色、极活泼的剧毒气体'],
  Br2: ['溴', 'l', '#8c2f1c', null, '深红棕色发烟液体，易挥发'],
  I2: ['碘', 's', '#3a2a4f', false, '紫黑色有金属光泽的固体，受热升华成紫色蒸气'],
  S: ['硫', 's', '#e8d44d', false, '淡黄色脆性固体'],
  P: ['白磷', 's', '#efe2b8', false, '白色至淡黄色蜡状固体，易自燃'],
  C: ['木炭', 's', '#22252a', false, '黑色多孔固体'],
  Si: ['硅', 's', '#7d8790', false, '灰黑色有金属光泽的晶体'],
  Na: ['钠', 's', '#cfd4d9', null, '银白色软金属，切面有光泽，遇水剧烈反应'],
  K: ['钾', 's', '#d6d9dc', null, '银白色软金属，遇水剧烈燃烧'],
  Li: ['锂', 's', '#c9ced4', null, '银白色最轻的金属'],
  Ca: ['钙', 's', '#c2c8ce', null, '银白色金属'],
  Mg: ['镁', 's', '#c6ccd2', null, '银白色金属，条状有金属光泽'],
  Al: ['铝', 's', '#c8cdd3', null, '银白色轻金属'],
  Fe: ['铁', 's', '#6b7078', null, '银白色金属（粉末为灰黑色）'],
  Cu: ['铜', 's', '#c87137', null, '紫红色有金属光泽的金属'],
  Zn: ['锌', 's', '#aeb6bf', null, '银白色略呈蓝灰色的金属'],
  Ag: ['银', 's', '#d9dde2', null, '银白色有金属光泽的金属'],
  Au: ['金', 's', '#d4a72c', null, '金黄色金属'],
  Hg: ['汞', 'l', '#c9ccd1', null, '银白色液态金属（水银）'],
  Pb: ['铅', 's', '#7b828b', null, '蓝灰色软重金属'],
  Sn: ['锡', 's', '#c3c9cf', null, '银白色金属'],
  Mn: ['锰', 's', '#8c8f94', null, '灰白色金属'],
  Ba: ['钡', 's', '#c6cbd0', null, '银白色金属'],
  He: ['氦气', 'g', '#eef4ff', null, '无色无味稀有气体'],
  Ne: ['氖气', 'g', '#eef4ff', null, '无色无味稀有气体'],
  Ar: ['氩气', 'g', '#eef4ff', null, '无色无味稀有气体'],

  // ===================== 氧化物 =====================
  H2O: ['水', 'l', '#cfe8ff', null, '无色透明液体'],
  H2O2: ['过氧化氢溶液', 'aq', '#e8f6ff', null, '无色液体（双氧水），受热或遇催化剂分解出氧气'],
  CO: ['一氧化碳', 'g', '#eef2f6', null, '无色无味剧毒气体'],
  CO2: ['二氧化碳', 'g', '#eef4f8', null, '无色无味气体，能使澄清石灰水变浑浊'],
  SO2: ['二氧化硫', 'g', '#eef0dc', null, '无色有刺激性气味的气体'],
  SO3: ['三氧化硫', 'l', '#f0f0ea', null, '无色易挥发的液体/针状晶体，遇水放热生成硫酸'],
  NO: ['一氧化氮', 'g', '#eef2f6', null, '无色气体，遇空气变红棕色'],
  NO2: ['二氧化氮', 'g', '#b8421a', null, '红棕色有刺激性气味的气体'],
  N2O: ['一氧化二氮', 'g', '#eef2f6', null, '无色气体（笑气）'],
  O3: ['臭氧', 'g', '#9ed8f0', null, '淡蓝色、有鱼腥味的气体'],
  CuO: ['氧化铜', 's', '#1e1e22', false, '黑色粉末'],
  Cu2O: ['氧化亚铜', 's', '#a33a2a', false, '砖红色固体'],
  Fe2O3: ['氧化铁', 's', '#8e3b1e', false, '红棕色粉末（铁锈主要成分）'],
  Fe3O4: ['四氧化三铁', 's', '#23262b', false, '黑色晶体，有磁性'],
  FeO: ['氧化亚铁', 's', '#2a2a2e', false, '黑色粉末'],
  ZnO: ['氧化锌', 's', '#f2f1ea', false, '白色粉末（锌白）'],
  MgO: ['氧化镁', 's', '#f4f4f0', false, '白色粉末'],
  CaO: ['氧化钙', 's', '#f2f1ec', false, '白色块状固体（生石灰）'],
  Na2O: ['氧化钠', 's', '#f0f0ec', null, '白色固体，遇水放热'],
  K2O: ['氧化钾', 's', '#f0f0ec', null, '白色固体'],
  Al2O3: ['氧化铝', 's', '#f1f2f2', false, '白色难熔固体（刚玉）'],
  SiO2: ['二氧化硅', 's', '#e9eef2', false, '无色透明晶体或白色粉末（石英/砂子）'],
  MnO2: ['二氧化锰', 's', '#202020', false, '黑色粉末，催化剂/氧化剂'],
  P4O10: ['五氧化二磷', 's', '#f5f5f0', null, '白色粉末，强吸水性'],
  Cr2O3: ['氧化铬', 's', '#3f7b4a', false, '绿色固体'],

  // ===================== 酸 =====================
  HCl: ['稀盐酸', 'aq', '#e8f4ff', null, '无色溶液（浓盐酸冒白雾）'],
  H2SO4: ['稀硫酸', 'aq', '#f0f4f8', null, '无色黏稠液体（稀溶液无色）'],
  HNO3: ['稀硝酸', 'aq', '#eef4fa', null, '无色溶液（浓硝酸见光分解发黄）'],
  H3PO4: ['磷酸', 'aq', '#f0f4f8', null, '无色溶液'],
  H2CO3: ['碳酸', 'aq', '#e8f4ff', null, '仅存在于水溶液中的弱酸'],
  CH3COOH: ['醋酸', 'aq', '#f2f5f8', null, '无色有刺激性酸味的液体/溶液'],
  H2S: ['氢硫酸', 'aq', '#eef4f4', null, '无色有臭鸡蛋气味的弱酸溶液'],
  HClO4: ['高氯酸', 'aq', '#f2f6fa', null, '无色强酸溶液'],

  // ===================== 碱 =====================
  NaOH: ['氢氧化钠', 'aq', '#eef7ff', null, '白色固体；无色强碱溶液，有滑腻感'],
  KOH: ['氢氧化钾', 'aq', '#eef7ff', null, '白色固体；无色强碱溶液'],
  'Ca(OH)2': ['氢氧化钙', 'aq', '#f2f7f7', null, '白色粉末（熟石灰）；澄清石灰水无色'],
  'Ba(OH)2': ['氢氧化钡', 'aq', '#f2f7f7', null, '白色固体；无色强碱溶液'],
  'Mg(OH)2': ['氢氧化镁', 's', '#eef2f4', false, '白色难溶固体（白色沉淀）'],
  'Cu(OH)2': ['氢氧化铜', 's', '#2f86d1', false, '蓝色絮状难溶固体（蓝色沉淀）'],
  'Fe(OH)3': ['氢氧化铁', 's', '#8a4b1f', false, '红褐色难溶固体（红褐色沉淀）'],
  'Fe(OH)2': ['氢氧化亚铁', 's', '#d9e4d2', false, '白色难溶固体，迅速被氧化成灰绿→红褐色'],
  'Al(OH)3': ['氢氧化铝', 's', '#f2f4f4', false, '白色胶状难溶固体'],
  'Zn(OH)2': ['氢氧化锌', 's', '#f0f2f2', false, '白色难溶固体'],
  NH3: ['氨气', 'g', '#eef4f4', null, '无色有刺激性气味的气体，极易溶于水'],
  'NH3·H2O': ['氨水', 'aq', '#eef6f6', null, '无色有刺激性气味的弱碱溶液'],

  // ===================== 盐 =====================
  NaCl: ['氯化钠', 'aq', '#eef3f8', null, '白色晶体（食盐）；无色溶液'],
  KCl: ['氯化钾', 'aq', '#eef3f8', null, '白色晶体；无色溶液'],
  NaBr: ['溴化钠', 's', '#f0f0ec', true, '白色晶体，易溶于水'],
  KBr: ['溴化钾', 's', '#f0f0ec', true, '白色晶体，易溶于水'],
  NaI: ['碘化钠', 's', '#f2f0ea', true, '白色晶体，易溶于水'],
  KI: ['碘化钾', 's', '#f2f0ea', true, '白色晶体，易溶于水；淀粉遇其氧化产物变蓝'],
  Na2SO4: ['硫酸钠', 'aq', '#eef3f8', null, '白色粉末；无色溶液'],
  K2SO4: ['硫酸钾', 'aq', '#eef3f8', null, '白色晶体；无色溶液'],
  NaNO3: ['硝酸钠', 'aq', '#eef3f8', null, '白色晶体；无色溶液'],
  KNO3: ['硝酸钾', 'aq', '#eef3f8', null, '白色晶体；无色溶液'],
  Na2CO3: ['碳酸钠', 'aq', '#f0f5fa', null, '白色粉末（纯碱/苏打）；无色溶液，显碱性'],
  K2CO3: ['碳酸钾', 'aq', '#f0f5fa', null, '白色粉末；无色溶液，显碱性'],
  NaHCO3: ['碳酸氢钠', 's', '#f4f1e6', true, '白色粉末（小苏打），能溶于水'],
  KHCO3: ['碳酸氢钾', 's', '#f4f1e6', true, '白色晶体，能溶于水'],
  CaCO3: ['碳酸钙', 's', '#efeee6', false, '白色难溶固体（石灰石/大理石/蛋壳）'],
  BaCO3: ['碳酸钡', 's', '#f0efe8', false, '白色难溶固体（白色沉淀）'],
  MgCO3: ['碳酸镁', 's', '#f2f2ee', false, '白色难溶固体'],
  Na2SO3: ['亚硫酸钠', 's', '#f0f2f2', true, '白色粉末，易溶于水'],
  Na2S: ['硫化钠', 's', '#f2f0e6', true, '白色至淡黄色固体，易溶于水，溶液显强碱性'],
  Na2SiO3: ['硅酸钠', 'aq', '#eef2f2', null, '无色黏稠液体（水玻璃）'],
  NaClO: ['次氯酸钠', 'aq', '#eef6f4', null, '无色溶液（84 消毒液有效成分），有漂白性'],
  KClO3: ['氯酸钾', 's', '#f2f2ee', true, '白色晶体，受热分解放出氧气'],
  KMnO4: ['高锰酸钾', 's', '#6f2a56', true, '紫黑色晶体，溶液呈紫红色'],
  K2MnO4: ['锰酸钾', 's', '#1f6b52', true, '墨绿色晶体，溶液呈绿色'],
  K2Cr2O7: ['重铬酸钾', 's', '#d2571f', true, '橙红色晶体，溶液呈橙色'],
  K2CrO4: ['铬酸钾', 's', '#e8c521', true, '黄色晶体，溶液呈黄色'],
  CuSO4: ['硫酸铜', 'aq', '#2f7fd8', null, '无水物白色粉末；五水合物蓝色晶体；溶液蓝色'],
  CuCl2: ['氯化铜', 'aq', '#2a9e86', null, '棕黄色固体；溶液蓝绿色（浓时黄绿）'],
  'Cu(NO3)2': ['硝酸铜', 'aq', '#2f7fd8', null, '蓝色晶体；溶液蓝色'],
  CuCO3: ['碱式碳酸铜', 's', '#3f8f6e', false, '绿色固体（铜绿）'],
  CuS: ['硫化铜', 's', '#1c1c20', false, '黑色难溶固体（黑色沉淀）'],
  FeSO4: ['硫酸亚铁', 'aq', '#9fd39a', null, '白色粉末（绿矾浅绿）；溶液浅绿色'],
  FeCl2: ['氯化亚铁', 'aq', '#b9dcae', null, '灰白色固体；溶液浅绿色'],
  FeCl3: ['氯化铁', 'aq', '#d8a63c', null, '棕黑色固体；溶液棕黄色'],
  'Fe(NO3)3': ['硝酸铁', 'aq', '#d8a63c', null, '淡紫色晶体；溶液棕黄色'],
  'Fe2(SO4)3': ['硫酸铁', 'aq', '#d8a63c', null, '灰白色粉末；溶液棕黄色'],
  FeS: ['硫化亚铁', 's', '#1f2023', false, '黑色难溶固体'],
  AgNO3: ['硝酸银', 'aq', '#f7f9fb', null, '白色晶体；无色溶液，见光分解'],
  AgCl: ['氯化银', 's', '#f2f2ee', false, '白色难溶固体（白色沉淀），不溶于稀硝酸'],
  AgBr: ['溴化银', 's', '#efe3a8', false, '淡黄色难溶固体（淡黄色沉淀）'],
  AgI: ['碘化银', 's', '#e8d44d', false, '黄色难溶固体（黄色沉淀）'],
  Ag2CO3: ['碳酸银', 's', '#e9e2b8', false, '淡黄色难溶固体'],
  Ag2S: ['硫化银', 's', '#1a1a1e', false, '黑色难溶固体'],
  Ag2CrO4: ['铬酸银', 's', '#a8392b', false, '砖红色难溶固体'],
  ZnSO4: ['硫酸锌', 'aq', '#eef3f8', null, '白色晶体；无色溶液'],
  ZnCl2: ['氯化锌', 'aq', '#eef3f8', null, '白色固体；无色溶液'],
  'Zn(NO3)2': ['硝酸锌', 'aq', '#eef3f8', null, '无色晶体；无色溶液'],
  ZnS: ['硫化锌', 's', '#f0f0ea', false, '白色难溶固体'],
  ZnCO3: ['碳酸锌', 's', '#f0f0ea', false, '白色难溶固体'],
  MgCl2: ['氯化镁', 'aq', '#eef3f8', null, '白色晶体；无色溶液'],
  MgSO4: ['硫酸镁', 'aq', '#eef3f8', null, '白色晶体（泻盐）；无色溶液'],
  'Mg(NO3)2': ['硝酸镁', 'aq', '#eef3f8', null, '无色晶体；无色溶液'],
  CaCl2: ['氯化钙', 'aq', '#eef3f8', null, '白色固体，易潮解；无色溶液'],
  'Ca(NO3)2': ['硝酸钙', 'aq', '#eef3f8', null, '无色晶体；无色溶液'],
  CaSO4: ['硫酸钙', 's', '#eef0f0', false, '白色固体（石膏），微溶'],
  BaCl2: ['氯化钡', 'aq', '#f2f6fa', null, '白色晶体；无色溶液'],
  'Ba(NO3)2': ['硝酸钡', 'aq', '#f2f6fa', null, '白色晶体；无色溶液'],
  BaSO4: ['硫酸钡', 's', '#f4f4f0', false, '白色难溶固体（白色沉淀），不溶于酸'],
  BaCrO4: ['铬酸钡', 's', '#e8c521', false, '黄色难溶固体（黄色沉淀）'],
  'Pb(NO3)2': ['硝酸铅', 'aq', '#f2f6fa', null, '白色晶体；无色溶液，有毒'],
  PbCl2: ['氯化铅', 's', '#f0f0ee', false, '白色难溶固体，微溶于热水'],
  PbSO4: ['硫酸铅', 's', '#f0f0ee', false, '白色难溶固体'],
  PbS: ['硫化铅', 's', '#1c1c20', false, '黑色难溶固体'],
  PbI2: ['碘化铅', 's', '#e8c521', false, '黄色难溶固体（黄色沉淀）'],
  NH4Cl: ['氯化铵', 's', '#f2f4f4', true, '白色晶体，受热易分解'],
  '(NH4)2SO4': ['硫酸铵', 's', '#f2f4f4', true, '白色晶体，常用氮肥'],
  NH4NO3: ['硝酸铵', 's', '#f4f4f0', true, '白色晶体，溶解吸热'],
  NH4HCO3: ['碳酸氢铵', 's', '#f4f2e8', true, '白色晶体，受热分解'],
  KSCN: ['硫氰化钾', 'aq', '#eef3f8', null, '白色晶体；无色溶液，遇 Fe3+ 变血红色'],
  CuSO4_5H2O: ['五水硫酸铜', 's', '#2f7fd8', true, '蓝色晶体（胆矾），受热失水变白'],

  // ===================== 有机物 =====================
  CH4: ['甲烷', 'g', '#eef4f4', null, '无色无味气体（天然气主要成分）'],
  C2H6: ['乙烷', 'g', '#eef4f4', null, '无色气体'],
  C2H4: ['乙烯', 'g', '#eef4f4', null, '无色气体，能使溴水褪色'],
  C2H2: ['乙炔', 'g', '#eef4f4', null, '无色气体（电石气）'],
  'CH3CH2OH': ['乙醇', 'l', '#eef4f8', null, '无色有特殊香味的液体（酒精）'],
  'C2H5OH': ['乙醇', 'l', '#eef4f8', null, '无色有特殊香味的液体（酒精）'],
  CH3OH: ['甲醇', 'l', '#eef4f8', null, '无色易挥发的剧毒液体'],
  C6H6: ['苯', 'l', '#eef2f6', null, '无色有特殊气味的液体，有毒'],
  C6H12O6: ['葡萄糖', 's', '#f4f2ea', true, '白色晶体，易溶于水'],
  C12H22O11: ['蔗糖', 's', '#f6f3ea', true, '白色晶体，易溶于水'],
  CCl4: ['四氯化碳', 'l', '#eef2f4', null, '无色不溶于水的液体，密度比水大'],
  CHCl3: ['三氯甲烷', 'l', '#eef2f4', null, '无色液体（氯仿）'],
  CH3CHO: ['乙醛', 'l', '#eef4f6', null, '无色有刺激性气味的液体'],
  HCHO: ['甲醛', 'g', '#eef4f6', null, '无色有强烈刺激性气味的气体'],
  'CH3COOC2H5': ['乙酸乙酯', 'l', '#eef4f2', null, '无色有果香味的油状液体，微溶于水'],
  C8H18: ['辛烷', 'l', '#eef2f4', null, '无色液体（汽油主要成分之一）'],
};

// 水合物的不同写法统一：去掉结晶水数字前缀的变体（如 CuSO4·5H2O / CuSO4·5H2O）
const ALIAS = {
  'CuSO4·5H2O': 'CuSO4_5H2O',
};

// 常见离子的水合颜色（用于未知物种推算 + 说明）
const CATION_COLOR = [
  [/^Cu/i, '#2f7fd8', 'Cu2+ 水合离子呈蓝色'],
  [/^Fe/i, '#d8a63c', 'Fe3+ 呈棕黄色（Fe2+ 为浅绿色）'],
  [/^Cr/i, '#3f7b4a', 'Cr3+ 呈绿色（Cr2O7^2- 橙色 / CrO4^2- 黄色）'],
  [/^Mn/i, '#c96a9e', 'MnO4- 呈紫红色（Mn2+ 近无色）'],
  [/^Ni/i, '#4fa86b', 'Ni2+ 呈绿色'],
  [/^Co/i, '#d96aa0', 'Co2+ 呈粉红色'],
];
// 特征阴离子颜色（写进化学式里也能认出来）
const ANION_HINTS = [
  [/Cr2O7/i, '#d2571f', '重铬酸根呈橙色'],
  [/CrO4/i, '#e8c521', '铬酸根呈黄色'],
  [/MnO4/i, '#7b2b7a', '高锰酸根呈紫红色'],
];

const GAS_FORMULAS = new Set([
  'H2', 'O2', 'N2', 'Cl2', 'F2', 'He', 'Ne', 'Ar', 'CO', 'CO2', 'SO2', 'NO', 'NO2', 'N2O', 'O3',
  'H2S', 'NH3', 'CH4', 'C2H6', 'C2H4', 'C2H2', 'HCHO', 'HCl',
]);
const LIQUID_FORMULAS = new Set(['H2O', 'Br2', 'Hg', 'SO3', 'SO3', 'CH3CH2OH', 'C2H5OH', 'CH3OH', 'C6H6', 'CCl4', 'CHCl3', 'CH3CHO', 'CH3COOC2H5', 'C8H18', 'CH3COOH']);
const INSOLUBLE_HINTS = [
  /^(AgCl|AgBr|AgI|Ag2S|Ag2CO3|Ag2CrO4)$/,
  /^(BaSO4|BaCO3|BaCrO4|CaSO4|CaCO3|PbSO4|PbCl2|PbI2|PbS|PbCO3)$/,
  /^(Cu|Fe|Zn|Mg|Al|Mn|Ni|Co)\((OH)\)/,
  /^(CuS|FeS|ZnS|MnS|NiS|CoS)$/,
  /^(CuO|Cu2O|Fe2O3|Fe3O4|FeO|ZnO|MgO|CaO|Al2O3|SiO2|MnO2|Cr2O3)$/,
];

function lookup(formula) {
  const key = ALIAS[formula] || formula;
  if (Object.prototype.hasOwnProperty.call(TABLE, key)) return TABLE[key];
  // 找不到时把 '·5H2O' 这类结晶水去掉再找一次（如 FeSO4·7H2O → FeSO4）
  const m = /^([A-Za-z0-9()]+?)(?:·\d*H2O)$/.exec(formula);
  if (m && Object.prototype.hasOwnProperty.call(TABLE, m[1])) {
    const e = TABLE[m[1]];
    if (e[1] === 's' && e[2]) return [e[0] + '水合物', 's', e[2], true, e[4] + '（含结晶水）'];
  }
  return null;
}

function hashColor(formula, kind) {
  // 未知物种：按元素组成做确定性配色，避免随机色导致同一种物质每次刷新颜色不同
  let h = 0;
  for (let i = 0; i < formula.length; i++) h = (h * 131 + formula.charCodeAt(i)) >>> 0;
  const isLiquid = kind === 'liquid';
  const isGas = kind === 'gas';
  if (isGas) return '#eaf0f8';
  if (isLiquid) {
    const pal = ['#cfe8ff', '#d9eef6', '#e4f2e8', '#f0ead8', '#dce6f2'];
    return pal[h % pal.length];
  }
  const pal = ['#d9dde2', '#e6e3da', '#cfd4d9', '#d8cfc0', '#c9c6c0', '#e0e0e0'];
  return pal[h % pal.length];
}

/**
 * 按化学式给出一份「实际外观」描述。
 * @param {string} formula
 * @returns {{ formula:string, name:string, kind:'liquid'|'solid'|'gas', state:string,
 *   color:string, soluble:boolean|null, note:string, known:boolean, estimated:boolean }}
 */
export function describeAppearance(formula) {
  const f = String(formula == null ? '' : formula).trim();
  const hit = lookup(f);
  if (hit) {
    const [name, state, color, soluble, note] = hit;
    const kind = state === 'g' ? 'gas' : (state === 's' ? 'solid' : 'liquid');
    // 无色溶液：外观表备注里写明「无色」的液态/aq 物质按无色渲染（水、稀盐酸、NaOH 溶液……），
    // 不能拿浅蓝表色当溶液颜色，否则整个实验室看着像全是蓝色液体。
    const colorless = kind === 'liquid' && /无色/.test(note || '');
    return { formula: f, name, kind, state, color, soluble: soluble === undefined ? null : soluble, note: note || '', known: true, estimated: false, colorless };
  }
  // 表里没有：按元素组成推算
  let atoms = null;
  try { atoms = parseFormula(f); } catch (e) { atoms = null; }
  const els = atoms ? Object.keys(atoms) : [];
  let color = '';
  let note = '';
  let colorHinted = false;
  // 金属 + 非金属特征色
  if (els.indexOf('Cu') >= 0) { color = '#2f7fd8'; note = '含铜物质：铜盐溶液多呈蓝色/蓝绿色，铜单质紫红'; }
  else if (els.indexOf('Fe') >= 0) { color = '#b5622e'; note = '含铁物质：Fe3+ 棕黄、Fe2+ 浅绿，氧化物多为红棕/黑色'; }
  else if (els.indexOf('Mn') >= 0) { color = '#7b2b7a'; note = '含锰物质：高锰酸盐紫红、MnO2 黑色'; }
  else if (els.indexOf('Cr') >= 0) { color = '#3f7b4a'; note = '含铬物质：Cr3+ 绿色、Cr2O7^2- 橙色、CrO4^2- 黄色'; }
  else if (els.indexOf('Ni') >= 0) { color = '#4fa86b'; note = '含镍物质：Ni2+ 绿色'; }
  else if (els.indexOf('Co') >= 0) { color = '#d96aa0'; note = '含钴物质：Co2+ 粉红色'; }
  else if (els.indexOf('Br') >= 0) { color = '#8c2f1c'; note = '含溴物质：溴单质红棕色'; }
  else if (els.indexOf('I') >= 0) { color = '#e8d44d'; note = '含碘物质：碘单质紫黑、碘化银黄色'; }
  else if (els.indexOf('S') >= 0 && els.length === 1) { color = '#e8d44d'; note = '硫单质淡黄色'; }
  // 阴离子特征色（覆盖阳离子推断）
  for (const [re, c, n] of ANION_HINTS) {
    if (re.test(f)) { color = c; note = n; break; }
  }
  colorHinted = !!color;
  // 物态推断
  let kind = 'solid';
  if (GAS_FORMULAS.has(f)) kind = 'gas';
  else if (LIQUID_FORMULAS.has(f)) kind = 'liquid';
  else if (atoms && els.length === 2 && atoms.H === 2 && els.indexOf('O') >= 0) kind = 'liquid';
  if (!color) color = hashColor(f, kind);
  if (!note) note = '未收录精确外观数据：按元素组成推算为' + (kind === 'liquid' ? '液体' : kind === 'gas' ? '气体' : '固体');
  let soluble = null;
  if (kind === 'solid') soluble = !INSOLUBLE_HINTS.some((re) => re.test(f));
  const colorless = kind === 'liquid' && !colorHinted;
  return { formula: f, name: f, kind, state: kind === 'gas' ? 'g' : kind === 'liquid' ? 'l' : 's', color, soluble, note, known: false, estimated: true, colorless };
}

/** 化学式是否在已知外观表里 */
export function hasAppearance(formula) {
  return !!(lookup(String(formula || '').trim()));
}

// 室温常压下的「有色气体」。不在表里的气体一律按无色处理（视觉上只有极淡的折射雾，
// 不能把 O2/H2/CO2/NH3 画成蓝白雾，否则和真实观察相反）。
// 颜色取真实气相外观：Cl2 黄绿、NO2 红棕、F2 淡黄绿、Br2/I2 蒸气、O3 淡蓝。
export const COLORED_GASES = Object.freeze({
  F2:  Object.freeze({ color: '#e2eda0', label: '淡黄绿色', note: '淡黄绿色、极活泼的剧毒气体' }),
  Cl2: Object.freeze({ color: '#a8d538', label: '黄绿色', note: '黄绿色、有刺激性气味的有毒气体' }),
  NO2: Object.freeze({ color: '#b8421a', label: '红棕色', note: '红棕色有刺激性气味的气体' }),
  Br2: Object.freeze({ color: '#8f2d18', label: '红棕色', note: '红棕色蒸气（液溴挥发）' }),
  I2:  Object.freeze({ color: '#7d3fa8', label: '紫色', note: '紫色蒸气（碘受热升华）' }),
  O3:  Object.freeze({ color: '#9ed8f0', label: '淡蓝色', note: '淡蓝色、有鱼腥味的气体' }),
});

/** 某化学式是否为有色气体 */
export function isColoredGas(formula) {
  return Object.prototype.hasOwnProperty.call(COLORED_GASES, String(formula || '').trim());
}

/**
 * 气体外观：无色气体 opacity 极低、有色气体按真实颜色明显可见。
 * @returns {{ formula:string, name:string, colored:boolean, color:string, label:string, opacity:number, note:string }}
 */
export function gasAppearance(formula) {
  const f = String(formula == null ? '' : formula).trim();
  const app = describeAppearance(f);
  const c = Object.prototype.hasOwnProperty.call(COLORED_GASES, f) ? COLORED_GASES[f] : null;
  return {
    formula: f,
    name: app.name || f,
    colored: !!c,
    color: c ? c.color : '#eef4ff',
    label: c ? c.label : '无色',
    opacity: c ? 0.45 : 0.05,
    note: c ? c.note : (app.note || '无色气体'),
  };
}

export default { describeAppearance, hasAppearance, COLORED_GASES, isColoredGas, gasAppearance };
