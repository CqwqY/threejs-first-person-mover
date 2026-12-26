// 气象控制台面板：点按钮切天气（晴 / 阴 / 雨 / 雪 / 雾），即时生效并落盘。
// 与渔具店同风格（kui-panel / kui-btn 系），独立居中浮层，点遮罩 / × / Esc 关闭。
import { WEATHERS } from '../world/Weather.js';

export function createWeatherPanel({ getCurrent, onSelect }) {
  let ov = null;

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
    const cur = getCurrent();
    const curW = WEATHERS.find((w) => w.id === cur) || WEATHERS[0];
    ov.innerHTML =
      '<div class="kui-panel" style="width:min(560px,94vw);max-height:calc(var(--app-vh,100vh) - 32px);overflow:auto;">' +
      '<div class="kui-panel__body" style="font:14px/1.5 system-ui,\'Microsoft YaHei\',sans-serif;color:var(--kui-ink);">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:4px;">' +
      '<b class="kui-title" style="font-size:18px;font-weight:800;">气象控制台</b>' +
      '<button type="button" class="kui-iconbtn" data-close title="关闭" style="font-size:18px;line-height:1;">&times;</button>' +
      '</div>' +
      '<div style="font-size:12px;color:var(--kui-ink-soft);margin-bottom:14px;">当前天气：<b data-cur>' + curW.name + '</b> · 只影响本机画面，点一下立即生效</div>' +
      '<div data-grid style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;"></div>' +
      '</div></div>';
    const grid = ov.querySelector('[data-grid]');
    for (const w of WEATHERS) {
      const on = w.id === cur;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kui-btn ' + (on ? 'kui-btn--primary' : 'kui-btn--grey');
      btn.dataset.weather = w.id;
      btn.style.cssText =
        'display:flex;flex-direction:column;align-items:flex-start;gap:4px;text-align:left;font:inherit;' +
        'padding:12px 12px;border-radius:var(--kui-radius,10px);cursor:pointer;position:relative;' +
        (on ? 'outline:2px solid var(--kui-accent,#ffcf66);outline-offset:1px;' : '');
      btn.innerHTML =
        '<span style="font-size:15px;font-weight:800;">' + w.name + (on ? ' · 当前' : '') + '</span>' +
        '<span style="font-size:12px;opacity:.82;line-height:1.45;">' + w.desc + '</span>';
      btn.addEventListener('click', () => {
        onSelect(w.id);
        render();
      });
      grid.appendChild(btn);
    }
    ov.querySelector('[data-close]').addEventListener('click', close);
  }

  function open() {
    render();
    ov.style.display = 'flex';
  }
  function close() {
    if (ov) ov.style.display = 'none';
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
