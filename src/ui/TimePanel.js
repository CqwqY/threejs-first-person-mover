// 时间控制台面板：把本地时刻拨到 清晨/正午/黄昏/午夜，或前后拨 1 小时、跟随自然时间。
// 与渔具店同风格（kui-panel / kui-btn 系），独立居中浮层，点遮罩 / × / Esc 关闭。
// 打开期间每 500ms 刷新当前时刻显示与高亮（时间一直在走）。
const PRESETS = [
  { hour: 6,  name: '清晨', desc: '06:00 · 日出微光' },
  { hour: 12, name: '正午', desc: '12:00 · 烈日当空' },
  { hour: 18, name: '黄昏', desc: '18:00 · 落日余晖' },
  { hour: 0,  name: '午夜', desc: '00:00 · 深夜星空' },
];

function fmtClock(tf) {
  const mins = Math.floor(((tf % 1) + 1) % 1 * 1440);
  return String(Math.floor(mins / 60)).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0');
}

// 当前时刻与某整点的最短小时差（0~12）
function hourDist(tf, hour) {
  let d = (((tf * 24 - hour) % 24) + 24) % 24;
  if (d > 12) d = 24 - d;
  return d;
}

export function createTimePanel({ getNow, onPick, onShift, onReset }) {
  let ov = null;
  let tick = null;

  function build() {
    if (ov) return;
    ov = document.createElement('div');
    ov.style.cssText =
      'position:fixed;inset:0;z-index:9770;display:none;align-items:center;justify-content:center;padding:16px;' +
      'background:rgba(8,14,24,.52);box-sizing:border-box;';
    ov.addEventListener('pointerdown', (e) => { if (e.target === ov) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) close(); });
    document.body.appendChild(ov);
  }

  function render() {
    build();
    ov.innerHTML =
      '<div class="kui-panel" style="width:min(560px,94vw);max-height:calc(var(--app-vh,100vh) - 32px);overflow:auto;">' +
      '<div class="kui-panel__body" style="font:14px/1.5 system-ui,\'Microsoft YaHei\',sans-serif;color:var(--kui-ink);">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:4px;">' +
      '<b class="kui-title" style="font-size:18px;font-weight:800;">时间控制台</b>' +
      '<button type="button" class="kui-iconbtn" data-close title="关闭" style="font-size:18px;line-height:1;">&times;</button>' +
      '</div>' +
      '<div style="font-size:12px;color:var(--kui-ink-soft);margin-bottom:14px;">当前时刻：<b data-cur>--:--</b> · 只调本机看到的昼夜画面，点一下立即生效</div>' +
      '<div data-grid style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin-bottom:12px;"></div>' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
      '<button type="button" class="kui-btn kui-btn--grey" data-shift="-1" style="flex:1 1 120px;">拨慢 1 小时</button>' +
      '<button type="button" class="kui-btn kui-btn--grey" data-shift="1" style="flex:1 1 120px;">拨快 1 小时</button>' +
      '<button type="button" class="kui-btn kui-btn--grey" data-reset style="flex:1 1 150px;">跟随自然时间</button>' +
      '</div>' +
      '</div></div>';
    const grid = ov.querySelector('[data-grid]');
    for (const p of PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kui-btn kui-btn--grey';
      btn.dataset.time = String(p.hour);
      btn.style.cssText =
        'display:flex;flex-direction:column;align-items:flex-start;gap:4px;text-align:left;font:inherit;' +
        'padding:12px 12px;border-radius:var(--kui-radius,10px);cursor:pointer;position:relative;';
      btn.innerHTML =
        '<span style="font-size:15px;font-weight:800;">' + p.name + '</span>' +
        '<span style="font-size:12px;opacity:.82;line-height:1.45;">' + p.desc + '</span>';
      btn.addEventListener('click', () => { onPick(p.hour); tickPanel(); });
      grid.appendChild(btn);
    }
    ov.querySelectorAll('[data-shift]').forEach((b) => {
      b.addEventListener('click', () => { onShift(Number(b.dataset.shift)); tickPanel(); });
    });
    ov.querySelector('[data-reset]').addEventListener('click', () => { onReset(); tickPanel(); });
    ov.querySelector('[data-close]').addEventListener('click', close);
    tickPanel();
  }

  // 只刷新时刻文字与预设高亮，不重建 DOM（避免点击过程中按钮被替换）
  function tickPanel() {
    if (!ov || !isOpen()) return;
    const tf = getNow();
    const cur = ov.querySelector('[data-cur]');
    if (cur) cur.textContent = fmtClock(tf);
    for (const p of PRESETS) {
      const btn = ov.querySelector('[data-time="' + p.hour + '"]');
      if (!btn) continue;
      const on = hourDist(tf, p.hour) < 0.25;
      btn.className = 'kui-btn ' + (on ? 'kui-btn--primary' : 'kui-btn--grey');
      btn.style.outline = on ? '2px solid var(--kui-accent,#ffcf66)' : '';
      btn.style.outlineOffset = on ? '1px' : '';
      let tag = btn.querySelector('[data-tag]');
      if (on && !tag) {
        tag = document.createElement('span');
        tag.dataset.tag = '1';
        tag.textContent = ' · 当前';
        tag.style.cssText = 'font-size:12px;font-weight:700;margin-left:2px;';
        btn.firstElementChild.appendChild(tag);
      } else if (!on && tag) {
        tag.remove();
      }
    }
  }

  function open() {
    build();
    ov.style.display = 'flex';
    render();
    if (tick) clearInterval(tick);
    tick = setInterval(tickPanel, 500);
  }
  function close() {
    if (ov) ov.style.display = 'none';
    if (tick) { clearInterval(tick); tick = null; }
  }
  function isOpen() {
    return !!ov && ov.style.display !== 'none';
  }

  return {
    open,
    close,
    render,
    isOpen,
    toggle: () => { if (isOpen()) close(); else open(); },
  };
}
