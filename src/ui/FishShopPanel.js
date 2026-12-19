// 钓鱼商店面板 + 等级信息。学币买鱼竿/线轮升级、鱼饵消耗品。
// 与 ShopPanel 风格一致（kui-panel），但独立浮层，从钓鱼 HUD 或按 B 打开。
import { FISH_SHOP, FISH, MAX_LEVEL, xpNeed } from '../world/Fishing.js';

export function createFishShopPanel({ getState, onBuy }) {
  let ov = null;
  let rerender = () => {};

  function build() {
    if (ov) return;
    ov = document.createElement('div');
    ov.style.cssText =
      'position:fixed;z-index:9750;top:0;left:0;width:100vw;height:100vh;overflow:auto;' +
      'background:rgba(255,255,255,.97);box-sizing:border-box;padding:70px 24px 40px;display:none;' +
      'font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif;color:#1f2933;';
    document.body.appendChild(ov);
  }

  function fmt(st) {
    return 'Lv.' + st.level + ' · 经验 ' + st.xp + '/' + xpNeed(st.level);
  }

  function render() {
    build();
    const { st, coins } = getState();
    ov.innerHTML =
      '<div class="kui-panel"><div class="kui-panel__body">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:10px;">' +
      '<h2 class="kui-title" style="margin:0;font-size:17px;font-weight:700;">渔具店</h2>' +
      '<div style="display:flex;align-items:center;gap:14px;">' +
      '<span style="font-weight:600;">学币 ' + coins + '</span>' +
      '<span style="color:var(--kui-ink-soft);font-size:13px;">' + fmt(st) + '</span>' +
      '<button type="button" class="kui-iconbtn" data-close>×</button>' +
      '</div></div>' +
      '<p style="margin:0 0 14px;color:var(--kui-ink-soft);">升级渔具让搏鱼更轻松。鱼饵是消耗品，每次拉竿用掉一个。</p>' +
      '<div class="fish-shop-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px;"></div>' +
      '</div></div>';
    const grid = ov.querySelector('.fish-shop-grid');
    for (const it of FISH_SHOP) {
      const card = document.createElement('div');
      card.style.cssText =
        'display:flex;flex-direction:column;gap:8px;padding:16px 14px;border:2px solid var(--kui-blue-dark);' +
        'border-radius:var(--kui-radius);background:var(--kui-paper);box-shadow:var(--kui-shadow);';
      const title = document.createElement('div');
      title.textContent = it.name;
      title.style.cssText = 'font-weight:700;font-size:15px;color:var(--kui-ink);';
      card.appendChild(title);
      const desc = document.createElement('div');
      desc.style.cssText = 'color:var(--kui-ink-soft);font-size:13px;min-height:38px;';
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;';
      const price = document.createElement('div');
      price.style.cssText = 'font-weight:700;color:var(--kui-ink);';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kui-btn kui-btn--primary';
      if (it.kind === 'bait') {
        desc.textContent = it.desc;
        price.textContent = it.price + ' 学币（剩 ' + st.baitLeft + '）';
        btn.textContent = '购买';
        btn.disabled = coins < it.price;
        btn.addEventListener('click', () => onBuy(it.id));
      } else {
        const lv = st[it.kind] || 0;
        const cur = it.levels[lv];
        const next = it.levels[lv + 1];
        desc.textContent = cur.label + ' · ' + cur.desc + (next ? '' : '（已满级）');
        if (next) {
          price.textContent = next.label + ' · ' + next.price + ' 学币';
          btn.textContent = '升级';
          btn.disabled = coins < next.price;
          btn.addEventListener('click', () => onBuy(it.id));
        } else {
          price.textContent = '已满级';
          btn.textContent = '已满级';
          btn.disabled = true;
        }
      }
      row.appendChild(price);
      row.appendChild(btn);
      card.appendChild(desc);
      card.appendChild(row);
      grid.appendChild(card);
    }
    // 图鉴
    const dexTitle = document.createElement('div');
    dexTitle.textContent = '图鉴';
    dexTitle.style.cssText = 'grid-column:1/-1;margin-top:14px;font-weight:700;font-size:15px;';
    grid.appendChild(dexTitle);
    for (const f of FISH) {
      const d = document.createElement('div');
      const n = (st.dex && st.dex[f.name]) || 0;
      d.style.cssText =
        'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-radius:var(--kui-radius);' +
        'background:rgba(0,0,0,.04);font-size:13px;';
      d.innerHTML = '<span style="font-weight:600;">' + f.name + '</span><span style="color:var(--kui-ink-soft);">钓到 ' + n + ' 次 · ' + f.coins + ' 学币</span>';
      grid.appendChild(d);
    }
    ov.querySelector('[data-close]').addEventListener('click', () => { ov.style.display = 'none'; });
  }

  return {
    open() { render(); ov.style.display = 'block'; },
    close() { if (ov) ov.style.display = 'none'; },
    isOpen: () => !!ov && ov.style.display !== 'none',
    toggle() { if (this.isOpen()) this.close(); else this.open(); },
    render,
  };
}
