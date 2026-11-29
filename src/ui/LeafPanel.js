// 职责：落叶挎包面板 —— 显示各类叶子数量/价值、容量条、升级列表、卖出按钮。
// 挂在小满商店旁边（靠近商人时多一个「落叶挎包」入口），也可由快捷键打开。
// 面板只读 LeafFarm.getInfo()，所有写入走 sellAll / buyUpgrade，避免 UI 直接改存档。
import { ensureTheme } from './theme.js';

export function createLeafPanel({ farm, getCoins = () => 0, openShop = () => {} }) {
  ensureTheme();
  const ov = document.createElement('div');
  ov.style.cssText =
    'position:fixed;z-index:9701;top:0;left:0;width:100vw;height:100vh;overflow:auto;' +
    'background:rgba(255,255,255,.97);box-sizing:border-box;padding:70px 24px 40px;display:none;' +
    'font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif;color:#1f2933;';
  ov.innerHTML =
    '<div class="kui-panel"><div class="kui-panel__body">' +
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;">' +
    '<h2 class="kui-title" style="margin:0;font-size:17px;font-weight:700;">落叶挎包</h2>' +
    '<div style="display:flex;align-items:center;gap:10px;">' +
    '<span class="lf-coins" style="font-weight:600;">学币 0</span>' +
    '<button type="button" class="lf-close kui-iconbtn">×</button>' +
    '</div></div>' +
    '<p style="margin:0 0 12px;color:var(--kui-ink-soft);">' +
    '在校园里走动会不断落叶，走近即可收进挎包。装满后找小满卖掉，升级让叶子来得更快、更值钱。' +
    '</p>' +
    '<div class="lf-cap" style="margin-bottom:14px;"></div>' +
    '<div class="lf-kinds" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-bottom:16px;"></div>' +
    '<div style="display:flex;gap:10px;align-items:center;margin-bottom:18px;">' +
    '<button type="button" class="lf-sell kui-btn kui-btn--primary">全部卖出</button>' +
    '<button type="button" class="lf-shop kui-btn">去杂货铺</button>' +
    '<span class="lf-msg" style="font-size:13px;color:var(--kui-ink-soft);"></span>' +
    '</div>' +
    '<h3 style="margin:0 0 10px;font-size:15px;">升级</h3>' +
    '<div class="lf-ups" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;"></div>' +
    '<p class="lf-stats" style="margin:16px 0 0;font-size:12px;color:var(--kui-ink-soft);"></p>' +
    '</div></div>';
  document.body.appendChild(ov);

  const $ = (s) => ov.querySelector(s);
  const coinsEl = $('.lf-coins'), capEl = $('.lf-cap'), kindsEl = $('.lf-kinds');
  const upsEl = $('.lf-ups'), msgEl = $('.lf-msg'), statsEl = $('.lf-stats');
  let msgTimer = 0;

  function say(text, bad) {
    msgEl.textContent = text;
    msgEl.style.color = bad ? 'var(--kui-red, #d64545)' : 'var(--kui-ink-soft)';
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => { msgEl.textContent = ''; }, 3500);
  }

  function render() {
    const info = farm.getInfo();
    const pct = Math.min(100, Math.round(info.count / info.cap * 100));
    coinsEl.textContent = '学币 ' + getCoins();
    capEl.innerHTML =
      '<div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px;">' +
      '<span>挎包 ' + info.count + ' / ' + info.cap + ' 片</span>' +
      '<span style="font-weight:600;">可售 ' + info.value + ' 学币</span></div>' +
      '<div style="height:8px;border-radius:99px;background:var(--kui-line,#dce3ec);overflow:hidden;">' +
      '<div style="height:100%;width:' + pct + '%;background:var(--kui-blue,#3a7bd5);"></div></div>';

    kindsEl.innerHTML = '';
    for (const k of info.kinds) {
      const n = info.save.bag[k.name] || 0;
      const d = document.createElement('div');
      d.style.cssText =
        'padding:8px 10px;border-radius:8px;background:color-mix(in srgb, var(--kui-blue) 8%, transparent);' +
        'border:1px solid var(--kui-line,#dce3ec);display:flex;align-items:center;gap:8px;';
      d.innerHTML =
        '<span style="width:14px;height:14px;border-radius:50%;background:#' + k.color.toString(16).padStart(6, '0') + ';"></span>' +
        '<span style="flex:1;">' + k.name + ' <small style="color:var(--kui-ink-soft);">' + k.value + '/片</small></span>' +
        '<b>' + n + '</b>';
      kindsEl.appendChild(d);
    }

    upsEl.innerHTML = '';
    for (const u of info.upgrades) {
      const lv = info.levels[u.id] || 0;
      const maxed = lv >= u.max;
      const price = u.cost(lv);
      const card = document.createElement('div');
      card.style.cssText =
        'padding:10px 12px;border-radius:8px;border:1px solid var(--kui-line,#dce3ec);' +
        'display:flex;flex-direction:column;gap:6px;';
      card.innerHTML =
        '<div style="font-weight:600;">' + u.name + ' <small style="color:var(--kui-blue);">Lv.' + lv + '/' + u.max + '</small></div>' +
        '<div style="font-size:12px;color:var(--kui-ink-soft);">' + u.desc + '</div>';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kui-btn' + (maxed ? '' : ' kui-btn--primary');
      btn.textContent = maxed ? '已满级' : '升级 · ' + price + ' 学币';
      btn.disabled = !!maxed;
      btn.addEventListener('click', () => {
        const r = farm.buyUpgrade(u.id);
        if (!r.ok) say(r.reason, true);
        else say(u.name + ' 升到 ' + r.level + ' 级');
        render();
      });
      card.appendChild(btn);
      upsEl.appendChild(card);
    }

    statsEl.textContent =
      '累计捡 ' + info.totalLeaves + ' 片 · 累计卖出 ' + info.sold + ' 学币 · ' +
      '吸取半径 ' + info.radius.toFixed(1) + 'm · 每 ' + info.spawnSec.toFixed(2) + 's 落一片' +
      (info.auto > 0 ? ' · 自动吸取 ' + info.auto.toFixed(1) + 'm' : '');
  }

  $('.lf-close').addEventListener('click', () => ov.style.display = 'none');
  $('.lf-shop').addEventListener('click', () => { ov.style.display = 'none'; openShop(); });
  $('.lf-sell').addEventListener('click', () => {
    const r = farm.sellAll();
    say(r.ok ? '卖出成功' : '挎包是空的', !r.ok);
    render();
  });

  return {
    el: ov,
    toggle() { const show = ov.style.display !== 'flex'; ov.style.display = show ? 'flex' : 'none'; if (show) render(); },
    open() { ov.style.display = 'flex'; render(); },
    close() { ov.style.display = 'none'; },
    isOpen() { return ov.style.display === 'flex'; },
    render,
  };
}
