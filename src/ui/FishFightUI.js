// 搏鱼 UI（连点收线）：屏幕下方一条进度条 + 一个大按钮「收线」。
// 电脑：连点 F 或鼠标左键；手机：点按钮。鱼挣扎时进度条闪红 + 按钮抖一下。
// 由 FamilyFun 通过 ui.fight() / ui.update(st) / ui.jerk() / ui.hide() 驱动。
export function createFishFightUI({ onTap } = {}) {
  let root = null, progEl, progInner, fillEl, btn, nameEl, tipEl;
  let visible = false;
  let lastProg = -1, lastReel = null;

  function build() {
    if (root) return;
    root = document.createElement('div');
    root.id = 'fish-fight';
    root.style.cssText =
      'position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 96px);transform:translateX(-50%);' +
      'z-index:9600;display:none;font:14px/1.4 system-ui,"Microsoft YaHei",sans-serif;color:#fff;' +
      'text-shadow:0 1px 3px rgba(0,0,0,.8);text-align:center;width:min(360px,78vw);pointer-events:none;';
    nameEl = document.createElement('div');
    nameEl.style.cssText = 'font-weight:700;font-size:16px;margin-bottom:6px;';
    tipEl = document.createElement('div');
    tipEl.style.cssText = 'font-size:12px;opacity:.9;margin-bottom:6px;';
    tipEl.textContent = '连点收线 · 鱼挣扎时张力会掉';
    progEl = document.createElement('div');
    progEl.style.cssText =
      'position:relative;height:22px;border-radius:11px;background:rgba(0,0,0,.55);overflow:hidden;' +
      'box-shadow:0 0 0 2px rgba(255,255,255,.35);';
    progInner = document.createElement('div');
    progInner.style.cssText =
      'position:absolute;left:0;top:0;bottom:0;width:100%;transform-origin:left;transform:scaleX(.35);' +
      'background:linear-gradient(90deg,#29b6f6,#4fc3f7);border-radius:11px;transition:background .12s;';
    // 张力指示：进度条下沿一条细黄线，长度 = 张力
    fillEl = document.createElement('div');
    fillEl.style.cssText =
      'position:absolute;left:0;bottom:0;height:4px;width:100%;transform-origin:left;transform:scaleX(0);' +
      'background:#ffd54a;box-shadow:0 0 6px rgba(255,213,74,.9);';
    progEl.appendChild(progInner);
    progEl.appendChild(fillEl);
    btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '收线';
    btn.style.cssText =
      'margin-top:10px;padding:14px 0;width:100%;font:700 18px system-ui,"Microsoft YaHei",sans-serif;color:#fff;' +
      'background:linear-gradient(180deg,#e53935,#c62828);border:2px solid #fff;border-radius:14px;' +
      'box-shadow:0 4px 14px rgba(0,0,0,.45);cursor:pointer;pointer-events:auto;touch-action:manipulation;' +
      'user-select:none;-webkit-user-select:none;transition:transform .06s;';
    btn.addEventListener('pointerdown', (e) => { e.preventDefault(); if (onTap) onTap(); pulse(); });
    root.appendChild(nameEl);
    root.appendChild(tipEl);
    root.appendChild(progEl);
    root.appendChild(btn);
    document.body.appendChild(root);
  }

  function pulse() {
    btn.style.transform = 'scale(.96)';
    setTimeout(() => { btn.style.transform = ''; }, 60);
  }

  function fight(opts) {
    build();
    const fish = opts.fish || {};
    nameEl.textContent = fish.name || '鱼';
    nameEl.style.color = fish.color ? '#' + fish.color.toString(16).padStart(6, '0') : '#fff';
    progInner.style.transform = 'scaleX(.35)';
    progInner.style.background = 'linear-gradient(90deg,#29b6f6,#4fc3f7)';
    fillEl.style.transform = 'scaleX(0)';
    lastProg = -1; lastReel = null;
    root.style.display = 'block';
    visible = true;
  }

  // st = { tension, prog, reeling, jerk }
  function update(st) {
    if (!visible) return;
    const p = Math.max(0, Math.min(1, st.prog));
    if (Math.abs(p - lastProg) > 0.004) { progInner.style.transform = 'scaleX(' + p + ')'; lastProg = p; }
    fillEl.style.transform = 'scaleX(' + Math.max(0, Math.min(1, st.tension)) + ')';
    if (st.reeling !== lastReel) {
      progInner.style.background = st.reeling
        ? 'linear-gradient(90deg,#29b6f6,#4fc3f7)'
        : 'linear-gradient(90deg,#ef5350,#e57373)';
      lastReel = st.reeling;
    }
  }

  function jerk() {
    if (!visible) return;
    progEl.style.boxShadow = '0 0 0 3px #ff5252';
    btn.style.transform = 'translateX(-6px)';
    setTimeout(() => { btn.style.transform = 'translateX(6px)'; }, 50);
    setTimeout(() => { btn.style.transform = ''; }, 100);
    setTimeout(() => { progEl.style.boxShadow = '0 0 0 2px rgba(255,255,255,.35)'; }, 350);
  }

  function hide() {
    if (!root) return;
    root.style.display = 'none';
    visible = false;
  }

  return { fight, update, jerk, hide };
}
