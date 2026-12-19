// 搏鱼 UI：屏幕右侧竖向张力条 + 鱼图标 + 进度条。
// 由 FamilyFun 通过 ui.fight() / ui.update() / ui.hide() 驱动。DOM 实现，移动端自适应。
export function createFishFightUI() {
  let root = null, track, zone, marker, fishIcon, progEl, progInner, label, nameEl;
  let visible = false;

  function build() {
    if (root) return;
    root = document.createElement('div');
    root.id = 'fish-fight';
    root.style.cssText =
      'position:fixed;right:calc(env(safe-area-inset-right,0px) + 22px);top:50%;transform:translateY(-50%);' +
      'z-index:9600;display:none;pointer-events:none;font:14px/1.4 system-ui,"Microsoft YaHei",sans-serif;color:#fff;' +
      'text-shadow:0 1px 3px rgba(0,0,0,.8);';
    // 竖向张力条：高 260px，宽 30px
    track = document.createElement('div');
    track.style.cssText =
      'position:relative;width:30px;height:260px;border-radius:15px;background:rgba(0,0,0,.55);' +
      'box-shadow:0 0 0 2px rgba(255,255,255,.35),inset 0 0 12px rgba(0,0,0,.6);overflow:hidden;';
    // 有效区（跟随鱼图标）
    zone = document.createElement('div');
    zone.style.cssText =
      'position:absolute;left:0;right:0;background:linear-gradient(180deg,rgba(80,220,120,.25),rgba(80,220,120,.55),rgba(80,220,120,.25));' +
      'border-top:2px solid rgba(120,255,160,.9);border-bottom:2px solid rgba(120,255,160,.9);box-sizing:border-box;';
    // 鱼图标
    fishIcon = document.createElement('div');
    fishIcon.textContent = '鱼';
    fishIcon.style.cssText =
      'position:absolute;left:50%;transform:translate(-50%,50%);font-size:13px;font-weight:700;color:#c8f7d0;';
    // 张力指针（横线）
    marker = document.createElement('div');
    marker.style.cssText =
      'position:absolute;left:-6px;right:-6px;height:4px;border-radius:2px;background:#ffd54a;' +
      'box-shadow:0 0 8px rgba(255,213,74,.9);';
    track.appendChild(zone);
    track.appendChild(fishIcon);
    track.appendChild(marker);

    // 进度条（竖条右侧，竖向）
    progEl = document.createElement('div');
    progEl.style.cssText =
      'position:absolute;left:40px;top:0;width:10px;height:260px;border-radius:5px;background:rgba(0,0,0,.55);' +
      'box-shadow:0 0 0 2px rgba(255,255,255,.35);overflow:hidden;';
    progInner = document.createElement('div');
    progInner.style.cssText =
      'position:absolute;left:0;right:0;bottom:0;height:100%;background:linear-gradient(0deg,#4fc3f7,#29b6f6);' +
      'transform-origin:bottom;transform:scaleY(.5);border-radius:5px;';
    progEl.appendChild(progInner);

    // 顶部：鱼名 + 提示
    nameEl = document.createElement('div');
    nameEl.style.cssText = 'position:absolute;left:-30px;right:-50px;bottom:calc(100% + 10px);text-align:center;font-weight:700;font-size:15px;white-space:nowrap;';
    label = document.createElement('div');
    label.style.cssText = 'position:absolute;left:-30px;right:-50px;top:calc(100% + 10px);text-align:center;font-size:12px;opacity:.9;white-space:nowrap;';
    label.textContent = '按住 F / 鼠标左键';

    root.appendChild(track);
    root.appendChild(progEl);
    root.appendChild(nameEl);
    root.appendChild(label);
    document.body.appendChild(root);
  }

  function fight(opts) {
    build();
    const fish = opts.fish || {};
    nameEl.textContent = fish.name || '鱼';
    nameEl.style.color = fish.color ? '#' + fish.color.toString(16).padStart(6, '0') : '#fff';
    setZone(opts.zoneW || 0.22);
    progInner.style.transform = 'scaleY(.5)';
    marker.style.bottom = '50%';
    fishIcon.style.bottom = '50%';
    root.style.display = 'block';
    visible = true;
  }

  function setZone(w) {
    const h = Math.max(0.06, Math.min(0.6, w)) * 260;
    zone.style.height = h + 'px';
    zone.style.marginBottom = (-h / 2) + 'px';
    zone.style.transform = 'translateY(50%)';
    zone.style.bottom = '50%';
  }

  // f = { tension, fishPos, prog, inZone, zoneW }
  function update(f) {
    if (!visible) return;
    const fp = Math.max(0, Math.min(1, f.fishPos));
    const tn = Math.max(0, Math.min(1, f.tension));
    fishIcon.style.bottom = (fp * 100) + '%';
    zone.style.bottom = (fp * 100) + '%';
    marker.style.bottom = (tn * 100) + '%';
    marker.style.background = f.inZone ? '#80e8a0' : '#ffd54a';
    progInner.style.transform = 'scaleY(' + Math.max(0, Math.min(1, f.prog)) + ')';
    progInner.style.background = f.inZone
      ? 'linear-gradient(0deg,#4fc3f7,#29b6f6)'
      : 'linear-gradient(0deg,#ef5350,#e57373)';
  }

  function hide() {
    if (!root) return;
    root.style.display = 'none';
    visible = false;
  }

  return { fight, update, hide };
}
