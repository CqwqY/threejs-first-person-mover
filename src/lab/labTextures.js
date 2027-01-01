// 实验沙盒 · 程序化贴图（CanvasTexture）
// ---------------------------------------------------------------------------
// 全部贴图都在浏览器里用 Canvas 2D 现画，不额外下载图片资源：
//   - 地砖 / 墙裙瓷砖 / 墙面漆：给房间提供尺度感，避免"纯色盒子"的廉价感
//   - 黑板：手写-style 反应方程式（和化学引擎呼应）
//   - 安全守则 / 元素周期表 / 门牌 / 安全出口：学校实验室的真实信息密度
//   - 窗景：天空渐变，代替原来的纯色发光面片
// 约定：每张图都是独立 CanvasTexture（不共享，颜色空间 SRGB，可平铺的设 Repeat）
import * as THREE from 'three';

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Heiti SC", sans-serif';
const CHALK_FONT = '"KaiTi", "Kaiti SC", "STKaiti", "Microsoft YaHei", serif';

function makeTex(w, h, draw, rx = 1, ry = 1) {
  if (typeof document === 'undefined') return null; // 非浏览器环境（node 单测）直接跳过
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');
  if (!ctx) return null;
  draw(ctx, w, h);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.repeat.set(rx, ry);
  return t;
}

// 确定性伪随机：同一张图每次构建都长一样，方便截图对比
function prng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---- 地砖：0.5m 同质透心 PVC 地板，4×4 块 / 图 ----
export function floorTexture(rx, ry) {
  return makeTex(512, 512, (ctx, S) => {
    const n = 4, t = S / n;
    const rnd = prng(11);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const v = 222 + Math.floor(rnd() * 10);
        ctx.fillStyle = `rgb(${v},${v + 4},${v + 2})`;
        ctx.fillRect(i * t, j * t, t, t);
        // 同质透心地板里的细碎花纹
        for (let k = 0; k < 90; k++) {
          const px = i * t + rnd() * t, py = j * t + rnd() * t;
          ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.35)' : 'rgba(140,150,148,0.22)';
          ctx.fillRect(px, py, 2, 2);
        }
      }
    }
    // 砖缝
    ctx.strokeStyle = 'rgba(150,160,158,0.85)';
    ctx.lineWidth = 3;
    for (let i = 0; i <= n; i++) {
      ctx.beginPath(); ctx.moveTo(i * t, 0); ctx.lineTo(i * t, S); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * t); ctx.lineTo(S, i * t); ctx.stroke();
    }
  }, rx, ry);
}

// ---- 墙裙：0.15m 浅青白瓷砖，4×4 块 / 图（一图 = 0.6m） ----
export function dadoTexture(rx, ry) {
  return makeTex(512, 512, (ctx, S) => {
    const n = 4, t = S / n;
    const rnd = prng(23);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const g = 236 + Math.floor(rnd() * 8);
        ctx.fillStyle = `rgb(${g - 8},${g},${g - 2})`;
        ctx.fillRect(i * t, j * t, t, t);
        // 釉面高光：左上角一小块渐变
        const gr = ctx.createLinearGradient(i * t, j * t, i * t + t, j * t + t);
        gr.addColorStop(0, 'rgba(255,255,255,0.55)');
        gr.addColorStop(0.45, 'rgba(255,255,255,0.05)');
        gr.addColorStop(1, 'rgba(120,150,144,0.10)');
        ctx.fillStyle = gr;
        ctx.fillRect(i * t + 3, j * t + 3, t - 6, t - 6);
      }
    }
    ctx.strokeStyle = 'rgba(150,181,173,0.95)';
    ctx.lineWidth = 4;
    for (let i = 0; i <= n; i++) {
      ctx.beginPath(); ctx.moveTo(i * t, 0); ctx.lineTo(i * t, S); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * t); ctx.lineTo(S, i * t); ctx.stroke();
    }
  }, rx, ry);
}

// ---- 墙面漆：极浅的乳胶漆颗粒 ----
export function wallTexture(rx = 1, ry = 1) {
  return makeTex(256, 256, (ctx, S) => {
    ctx.fillStyle = '#f3f0e8';
    ctx.fillRect(0, 0, S, S);
    const rnd = prng(31);
    for (let k = 0; k < 2600; k++) {
      const x = rnd() * S, y = rnd() * S;
      ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.35)' : 'rgba(196,190,176,0.18)';
      ctx.fillRect(x, y, 2, 2);
    }
  }, rx, ry);
}

// ---- 窗景：天空渐变 + 薄云（代替纯色发光面片） ----
export function skyTexture() {
  return makeTex(256, 256, (ctx, S) => {
    const g = ctx.createLinearGradient(0, 0, 0, S);
    g.addColorStop(0, '#8fbfee');
    g.addColorStop(0.55, '#c6dff8');
    g.addColorStop(1, '#eef6ff');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    const clouds = [[70, 70, 52, 18], [110, 62, 38, 15], [180, 96, 48, 16], [40, 120, 34, 12], [160, 40, 26, 10]];
    for (const [cx, cy, rx2, ry2] of clouds) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx2, ry2, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // 远处楼顶剪影（压暗底边，像学校窗外）
    ctx.fillStyle = 'rgba(120,150,178,0.45)';
    ctx.fillRect(0, S * 0.78, S * 0.28, S * 0.22);
    ctx.fillRect(S * 0.28, S * 0.84, S * 0.2, S * 0.16);
    ctx.fillRect(S * 0.52, S * 0.74, S * 0.22, S * 0.26);
    ctx.fillRect(S * 0.78, S * 0.82, S * 0.22, S * 0.18);
  });
}

// ---- 黑板：手写体反应方程式（和化学引擎调动同一批知识） ----
export function boardTexture() {
  return makeTex(1024, 512, (ctx, W, H) => {
    // 板面
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#1d3a2d');
    g.addColorStop(0.5, '#204134');
    g.addColorStop(1, '#1a3328');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // 粉笔灰擦拭痕
    const rnd = prng(97);
    for (let k = 0; k < 46; k++) {
      ctx.fillStyle = `rgba(255,255,255,${0.02 + rnd() * 0.035})`;
      ctx.beginPath();
      ctx.ellipse(rnd() * W, rnd() * H, 40 + rnd() * 110, 14 + rnd() * 28, rnd() * 0.8 - 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(247,243,226,0.92)';
    ctx.textBaseline = 'middle';
    ctx.font = `bold 46px ${CHALK_FONT}`;
    ctx.fillText('实验记录 · 常见反应', 54, 62);
    // 标题下划线（粉笔手绘感）
    ctx.strokeStyle = 'rgba(247,243,226,0.7)';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(52, 96); ctx.lineTo(560, 100); ctx.stroke();

    const rows = [
      ['2H₂O₂  ──MnO₂──▶  2H₂O + O₂↑', 150],
      ['Zn + H₂SO₄ = ZnSO₄ + H₂↑', 222],
      ['CaCO₃ + 2HCl = CaCl₂ + H₂O + CO₂↑', 294],
      ['Fe + CuSO₄ = FeSO₄ + Cu', 366],
      ['2NaOH + CuSO₄ = Cu(OH)₂↓ + Na₂SO₄', 438],
    ];
    rows.forEach(([txt, y], i) => {
      ctx.font = `${i === 0 ? 'bold ' : ''}34px ${CHALK_FONT}`;
      ctx.fillStyle = i === 0 ? 'rgba(255,236,170,0.95)' : 'rgba(247,243,226,0.9)';
      ctx.fillText(txt, 60, y);
    });
    // 右下角指示剂色卡
    const sw = [['石蕊', '#d94f5c', '#5b7fd1'], ['酚酞', '#f2e9ea', '#d1429a'], ['甲基橙', '#e0533c', '#f0c43a']];
    sw.forEach(([name, acid, base], i) => {
      const y = 150 + i * 74;
      ctx.font = `26px ${CHALK_FONT}`;
      ctx.fillStyle = 'rgba(247,243,226,0.85)';
      ctx.fillText(name, 760, y);
      ctx.fillStyle = acid; ctx.beginPath(); ctx.arc(890, y, 14, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = base; ctx.beginPath(); ctx.arc(936, y, 14, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(247,243,226,0.55)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(890, y, 14, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(936, y, 14, 0, Math.PI * 2); ctx.stroke();
    });
    ctx.font = `22px ${CHALK_FONT}`;
    ctx.fillStyle = 'rgba(247,243,226,0.65)';
    ctx.fillText('酸', 696, 452);
    ctx.fillText('碱', 744, 452);
  });
}

// ---- 实验室安全守则（挂墙） ----
export function posterTexture() {
  return makeTex(640, 820, (ctx, W, H) => {
    ctx.fillStyle = '#fbfaf5';
    ctx.fillRect(0, 0, W, H);
    // 顶部色带
    const g = ctx.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0, '#1f6f6a');
    g.addColorStop(1, '#2c8f86');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, 128);
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold 52px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText('实验室安全守则', W / 2, 66);
    ctx.textAlign = 'left';
    const rules = [
      '1  进入实验室须穿实验服、戴护目镜',
      '2  严禁在室内饮食、追逐嬉闹',
      '3  取用浓酸浓碱后立即盖好瓶塞',
      '4  加热试管时管口不得对人',
      '5  闻气体用扇闻法，不可直嗅',
      '6  稀释浓硫酸：酸入水、沿器壁',
      '7  酒精灯用灯帽盖灭，不可吹灭',
      '8  实验完毕清洗仪器、关水关电',
    ];
    ctx.fillStyle = '#26323a';
    ctx.font = `30px ${FONT}`;
    rules.forEach((r, i) => {
      ctx.fillText(r, 54, 208 + i * 70);
    });
    // 底部警示三角
    const tri = (x, y, col) => {
      ctx.beginPath();
      ctx.moveTo(x, y - 40); ctx.lineTo(x + 42, y + 30); ctx.lineTo(x - 42, y + 30); ctx.closePath();
      ctx.fillStyle = col; ctx.fill();
      ctx.strokeStyle = '#1f2a2e'; ctx.lineWidth = 5; ctx.stroke();
      ctx.fillStyle = '#1f2a2e'; ctx.font = `bold 44px ${FONT}`; ctx.textAlign = 'center';
      ctx.fillText('!', x, y + 14);
      ctx.textAlign = 'left';
    };
    tri(110, 752, '#f4c531');
    tri(260, 752, '#f4c531');
    tri(410, 752, '#f4c531');
    tri(560, 752, '#e05a4f');
    ctx.strokeStyle = '#1f6f6a';
    ctx.lineWidth = 8;
    ctx.strokeRect(0, 0, W, H);
  });
}

// ---- 元素周期表（挂墙）：按真实排布画全 118 格（含过渡金属与镧系/锕系两行） ----
const PERIODIC_SYMBOLS = ('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn ' +
  'Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd ' +
  'Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf ' +
  'Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og').split(' ');

// 原子序数 → 主表 [列, 行]（列 0..17，行 0..6）；镧系/锕系返回 null 由下方两行单独画
function periodicCell(z) {
  if (z === 1) return [0, 0];
  if (z === 2) return [17, 0];
  if (z <= 4) return [z - 3, 1];
  if (z <= 10) return [z + 7, 1];
  if (z <= 12) return [z - 11, 2];
  if (z <= 18) return [z - 1, 2];
  if (z <= 36) return [z - 19, 3];
  if (z <= 54) return [z - 37, 4];
  if (z === 55) return [0, 5];
  if (z === 56) return [1, 5];
  if (z === 57) return [2, 5];
  if (z <= 71) return null;
  if (z <= 86) return [z - 69, 5];
  if (z === 87) return [0, 6];
  if (z === 88) return [1, 6];
  if (z === 89) return [2, 6];
  if (z <= 103) return null;
  return [z - 101, 6];
}

// 分类配色（碱金属/碱土/过渡金属/镧系/锕系/后过渡/类金属/非金属/卤素/稀有气体）
function elementColor(z) {
  const group = (list) => list.indexOf(z) >= 0;
  if (group([1, 3, 11, 19, 37, 55, 87])) return '#f6b73c';
  if (group([4, 12, 20, 38, 56, 88])) return '#f7d469';
  if ((z >= 21 && z <= 30) || (z >= 39 && z <= 48) || (z >= 72 && z <= 80) || (z >= 104 && z <= 112)) return '#8fb8e8';
  if (z >= 57 && z <= 71) return '#f6c48a';
  if (z >= 89 && z <= 103) return '#e6b3c8';
  if (group([13, 31, 49, 50, 81, 82, 83, 84, 113, 114, 115, 116])) return '#7fc9b4';
  if (group([5, 14, 32, 33, 51, 52])) return '#9fd69c';
  if (group([9, 17, 35, 53, 85, 117])) return '#f2a55f';
  if (group([2, 10, 18, 36, 54, 86, 118])) return '#c4a0dd';
  return '#a9d179';
}

export function periodicTexture() {
  return makeTex(1024, 640, (ctx, W, H) => {
    ctx.fillStyle = '#fbfbf8';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#1f3b63';
    ctx.font = `bold 38px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText('元素周期表', 36, 46);

    const gx = 34, gy = 84, cw = 53, ch = 54;
    // 一个元素格：左上角原子序数 + 居中元素符号
    const cell = (col, row, z, color) => {
      if (z < 1 || z > PERIODIC_SYMBOLS.length) return;
      const x = gx + col * cw, y = gy + row * ch;
      ctx.fillStyle = color;
      roundRect(ctx, x + 2, y + 2, cw - 4, ch - 4, 6);
      ctx.fill();
      ctx.fillStyle = 'rgba(24,34,46,0.72)';
      ctx.font = `bold 11px ${FONT}`;
      ctx.textAlign = 'left';
      ctx.fillText(String(z), x + 6, y + 11);
      ctx.fillStyle = '#18222e';
      ctx.font = `bold 19px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(PERIODIC_SYMBOLS[z - 1], x + cw / 2 + 2, y + ch / 2 + 5);
    };

    // 主表 1..118（镧系/锕系在主表里只占第 3 列一个占位格，下面两行再画全）
    for (let z = 1; z <= 118; z++) {
      const pos = periodicCell(z);
      if (!pos) continue;
      cell(pos[0], pos[1], z, elementColor(z));
    }
    // 镧系 57..71 / 锕系 89..103：放在主表下方（第 8、9 行），从第 4 列起对齐
    for (let z = 57; z <= 71; z++) cell(3 + (z - 57), 7, z, elementColor(z));
    for (let z = 89; z <= 103; z++) cell(3 + (z - 89), 8, z, elementColor(z));
    // 下方两行左侧的引导标注
    ctx.fillStyle = '#5b6b7c';
    ctx.font = `bold 14px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText('镧系', gx + 3 * cw - 6, gy + 7 * ch + ch / 2);
    ctx.fillText('锕系', gx + 3 * cw - 6, gy + 8 * ch + ch / 2);
    ctx.textAlign = 'left';
    ctx.strokeStyle = '#c9d2dc';
    ctx.lineWidth = 3;
    ctx.strokeRect(20, 20, W - 40, H - 40);
  });
}

// ---- 门牌 ----
export function plaqueTexture() {
  return makeTex(512, 128, (ctx, W, H) => {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#2a4f7a');
    g.addColorStop(1, '#1c3556');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#c9d6e6';
    ctx.lineWidth = 4;
    ctx.strokeRect(8, 8, W - 16, H - 16);
    ctx.fillStyle = '#f2f6fb';
    ctx.font = `bold 62px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText('化学实验室', W / 2, H / 2 + 4);
  });
}

// ---- 安全出口（绿灯箱） ----
export function exitTexture() {
  return makeTex(256, 128, (ctx, W, H) => {
    ctx.fillStyle = '#0e9d63';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#eafff4';
    ctx.font = `bold 44px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText('安全出口', W / 2 - 14, 46);
    ctx.font = `bold 30px ${FONT}`;
    ctx.fillText('EXIT  →', W / 2 - 6, 96);
  });
}

// ---- 白板/实验安排表（侧墙小牌子） ----
export function scheduleTexture() {
  return makeTex(512, 384, (ctx, W, H) => {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#2c5f9e';
    ctx.fillRect(0, 0, W, 64);
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold 34px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.fillText('本周实验安排', 24, 34);
    ctx.font = `24px ${FONT}`;
    ctx.fillStyle = '#2d3a44';
    const rows = [
      ['周一', '氧气的制取与性质'],
      ['周三', '酸碱中和滴定'],
      ['周五', '电路连接与测量'],
      ['周六', '自由探究 · 沙盒'],
    ];
    rows.forEach(([d, t], i) => {
      ctx.fillStyle = '#e9eef5';
      roundRect(ctx, 20, 86 + i * 70, 472, 58, 8);
      ctx.fill();
      ctx.fillStyle = '#2c5f9e';
      ctx.font = `bold 26px ${FONT}`;
      ctx.fillText(d, 36, 116 + i * 70);
      ctx.fillStyle = '#2d3a44';
      ctx.font = `26px ${FONT}`;
      ctx.fillText(t, 118, 116 + i * 70);
    });
    ctx.strokeStyle = '#b9c6d4';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, W - 4, H - 4);
  });
}
