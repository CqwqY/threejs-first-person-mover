// 职责：顶部「校卡」。外层是蓝色卡套，套里是白卡：上方学校名、中间证件照位、下方账号信息
// （昵称/用户名/称号/皮肤/背包/学币/编号），底部提供退出登录。收起时只露出小牌（昵称 + 时间 + 学币）。
// 视觉统一走 theme.js 的 Kenney 主题：蓝色卡套、主题变量配色，按钮/数字用主题类。
//
// 学币为什么在这里而不单独挂一块牌：2026-10-04 用户嫌左上角那块「学币」小牌跟画面格格不入。
// 校卡本来就是「玩家是谁 / 有什么」的入口，余额属于同一类信息，并进来顶部就只剩一个入口。
import { ensureTheme } from './theme.js';
import { icon } from './icons.js';

const TOKEN_KEY = 'fp_token';

// 昵称色过浅时（如淡黄）印在浅色照片位上会看不清，退回深灰
function pickInk(hex) {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex || '');
  if (!m) return '#1f2430';
  const n = parseInt(m[1], 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.72 ? '#1f2430' : hex;
}

// 校卡的几何布局与展开/收起状态。theme.js 只提供可换肤的皮肤（面板/按钮/输入/数字），
// 不含定位与尺寸；而 .open/.hidden 由既有的类切换驱动，必须有对应规则，故保留这一份纯布局样式。
// 其中不再出现任何硬编码配色，颜色一律取自主题 CSS 变量。
function ensureCardLayout() {
  if (typeof document === 'undefined' || document.getElementById('idc-layout')) return;
  const st = document.createElement('style');
  st.id = 'idc-layout';
  st.textContent = `
    /* 校卡移到左下角（原在顶部居中）：顶部让给圆形地图，个人信息仍在左下。 */
    .idc {
      position: fixed; bottom: calc(env(safe-area-inset-bottom, 0px) + 14px);
      left: calc(env(safe-area-inset-left, 0px) + 12px); z-index: 900;
      font-family: var(--kui-font); color: var(--kui-ink); user-select: none;
    }
    .idc-card, .idc-card * { box-sizing: border-box; }
    /* 外层蓝色卡套：卡本体是套里的白卡，展开时套子一起变大 */
    /* 卡片本体：收起态小牌。宽度 214（电脑）/ 168（手机）要能同时放下
       状态点 + 昵称 + 时间 + 学币 —— 学币并进来之后比原来多占约 30px，
       ⚠ 手机端这个宽度和「背包/设置/对战匹配」那排按钮的 left 起点是一对常量
       （按钮行 left = 12 + 卡宽 + 4），改这里必须同步改 Game._createTopButtons。 */
    .idc-card {
      position: relative; width: 214px; height: 44px;
      background: linear-gradient(150deg, var(--kui-blue), var(--kui-blue-dark));
      border: 1px solid var(--kui-blue-deep); border-radius: var(--kui-radius);
      box-shadow: var(--kui-shadow); overflow: hidden; cursor: pointer;
      transition: width .22s cubic-bezier(.4,0,.2,1), height .22s cubic-bezier(.4,0,.2,1), border-radius .22s ease;
    }
    .idc.open .idc-card { width: 268px; height: 388px; border-radius: 16px; }

    .idc-mini {
      position: absolute; inset: 4px; border-radius: 9px; background: var(--kui-paper);
      display: flex; align-items: center; gap: 8px; padding: 0 10px;
      transition: opacity .16s ease;
    }
    .idc.open .idc-mini { opacity: 0; pointer-events: none; }
    .idc-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--kui-ink-soft); flex: 0 0 auto; }
    .idc-mini-name {
      font-size: 14px; font-weight: 600; color: var(--kui-ink); max-width: 100px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .idc-hint { margin-left: auto; font-size: 11px; color: var(--kui-ink); }

    /* 学币：金币图标 + 数字，挤在小牌右端。
       用 icons.js 的 coin（currentColor）而不是另画一个圆——和顶部那排按钮同一套图标语言。 */
    .idc-coins {
      display: inline-flex; align-items: center; gap: 3px; flex: 0 0 auto;
      margin-left: auto; font-size: 12px; font-weight: 700;
      color: var(--kui-gold-deep);
    }
    .idc-coins svg { color: var(--kui-gold); }
    /* 有「校卡」提示字时它被 margin-left:auto 顶到最右，学币就贴着它排，不再抢最右侧 */
    .idc-hint + .idc-coins { margin-left: 6px; }

    .idc-full {
      position: absolute; inset: 6px; border-radius: 11px; background: var(--kui-paper);
      display: flex; flex-direction: column; padding: 10px 12px 12px;
      opacity: 0; pointer-events: none; transition: opacity .18s ease .06s;
      /* 兜底：矮屏（手机横屏）放不下整张卡时卡内滚动，别把「退出登录」顶出屏幕外点不到 */
      overflow-y: auto;
    }
    .idc.open .idc-full { opacity: 1; pointer-events: auto; }

    /* 卡面顶部：学校名 */
    .idc-school {
      display: flex; align-items: center; justify-content: space-between;
      font-size: 13px; font-weight: 700; letter-spacing: 2px; color: var(--kui-ink);
      padding-bottom: 8px; border-bottom: 1px solid var(--kui-blue-soft);
    }
    .idc-school-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--kui-ink-soft); }

    /* 卡面中部：证件照位（暂无真实照片时显示昵称首字） */
    .idc-photo {
      margin: 12px auto 0; width: 88px; height: 96px; border-radius: 6px; flex: 0 0 auto;
      background: var(--kui-blue-soft); border: 1px solid var(--kui-blue-dark);
      display: flex; align-items: center; justify-content: center;
      font-size: 36px; font-weight: 700; color: var(--kui-ink);
    }
    .idc-name {
      margin-top: 9px; font-size: 15px; font-weight: 700; color: var(--kui-ink); max-width: 100%;
      text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .idc-user { font-size: 11px; color: var(--kui-ink); margin-top: 2px; height: 14px; text-align: center; }

    /* 卡面下部：资料信息 */
    .idc-rows { width: 100%; margin-top: 10px; border-top: 1px solid var(--kui-blue-soft); padding-top: 5px; }
    .idc-row { display: flex; justify-content: space-between; align-items: center; font-size: 12px; padding: 3px 0; color: var(--kui-ink); }
    .idc-row b {
      color: var(--kui-ink); font-weight: 600; max-width: 156px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }

    /* 退出登录：外观交给主题的 .kui-btn--danger，这里只管占位与显隐 */
    .idc-quit { margin-top: auto; width: 100%; }
    .idc-quit.hidden { display: none; }

    /* 手机端：校卡推到最左侧，把顶部中右段让给「背包/设置/对战匹配」那排按钮。
       小牌要放下「昵称 + 时间」两块，所以昵称改成自适应（flex + min-width:0）截断，
       时间固定宽度不被挤掉——旧写法把 .idc-time 一起 display:none，手机端就永远看不到时钟了。 */
    @media (pointer: coarse) {
      /* 让开安全区：竖屏是顶部（刘海/状态栏），横屏是左右（刘海跑到侧边去了）。
         基础值仍是 12px —— 无安全区的设备上 calc(0px + 12px) 与原来完全等价。 */
      .idc { left: calc(env(safe-area-inset-left, 0px) + 12px);
             bottom: calc(env(safe-area-inset-bottom, 0px) + 12px); top: auto; transform: none; }
      /* 156 → 168：加进学币那一小枚金币 + 数字后，原来的宽度会把昵称挤成两三个字。
         ⚠ 同上一处注释：这个数字改了，Game._createTopButtons 的按钮行起点也要跟着改。 */
      .idc-card { width: 168px; }
      .idc.open .idc-card { width: min(268px, calc(100vw - 24px)); }
      .idc-mini { gap: 6px; padding: 0 8px; }
      .idc-mini-name { flex: 1 1 auto; min-width: 0; max-width: none; font-size: 13px; }
      .idc-time { flex: 0 0 auto; font-size: 13px; }
      .idc-hint { display: none; } /* 只藏「校卡」两字，时间保留 */
      /* 手机端学币再收一档：图标 12px、数字 12px，让昵称尽量多留几个字 */
      .idc-coins { font-size: 12px; gap: 2px; }
    }
  `;
  document.head.appendChild(st);
}

// 「本次/上次登录」的显示文本：真实 IP · 本地时间（月-日 时:分）。
// 数据来自服务端 /api/login 与 /api/profile 的 profile.login（服务端读 XFF 拿真实 IP）。
function loginText(ip, at) {
  if (!at) return '—';
  const d = new Date(at);
  const p2 = (n) => String(n).padStart(2, '0');
  const when = (d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
  return (ip || '未知 IP') + ' · ' + when;
}

// profile：登录资料（可为 null，如本地有 token 但服务端还没回执）
// hasToken：本地是否持有会话 token，决定「退出登录」是否可用
export function createPlayerHUD(profile, hasToken) {
  ensureTheme();
  ensureCardLayout();

  const root = document.createElement('div');
  root.className = 'idc';
  root.innerHTML = `
    <div class="idc-card" role="button" tabindex="0" aria-label="玩家校卡">
      <div class="idc-mini">
        <span class="idc-dot"></span>
        <span class="idc-mini-name"></span>
        <span class="idc-time kui-num"></span>
        <span class="idc-hint">校卡</span>
        <span class="idc-coins" title="学币"></span>
      </div>
      <div class="idc-full">
        <div class="idc-school"><span>花草中学</span><span class="idc-school-dot"></span></div>
        <div class="idc-photo"></div>
        <div class="idc-name"></div>
        <div class="idc-user"></div>
        <div class="idc-rows">
          <div class="idc-row"><span>时间</span><b data-k="time" class="kui-num"></b></div>
          <div class="idc-row"><span>称号</span><b data-k="title"></b></div>
          <div class="idc-row"><span>皮肤</span><b data-k="skin"></b></div>
          <div class="idc-row"><span>背包</span><b data-k="bag" class="kui-num"></b></div>
          <div class="idc-row"><span>学币</span><b data-k="coins" class="kui-num"></b></div>
          <div class="idc-row"><span>编号</span><b data-k="id" class="kui-num"></b></div>
          <div class="idc-row"><span>本次登录</span><b data-k="loginNow"></b></div>
          <div class="idc-row"><span>上次登录</span><b data-k="loginPrev"></b></div>
        </div>
        <button class="idc-quit kui-btn kui-btn--danger" type="button">退出登录</button>
      </div>
    </div>`;
  document.body.appendChild(root);

  const card = root.querySelector('.idc-card');
  const miniDot = root.querySelector('.idc-dot');
  const miniName = root.querySelector('.idc-mini-name');
  const topDot = root.querySelector('.idc-school-dot');
  const photo = root.querySelector('.idc-photo');
  const nameEl = root.querySelector('.idc-name');
  const userEl = root.querySelector('.idc-user');
  const quit = root.querySelector('.idc-quit');
  const miniTime = root.querySelector('.idc-time');
  const cells = {};
  for (const b of root.querySelectorAll('.idc-row b')) cells[b.dataset.k] = b;

  // 学币：小牌上是「金币图标 + 数字」，展开后是资料里的一行。
  // 金币图标只在建卡时画一次（setCoins 只改数字），避免每次余额变动都重建 SVG。
  const miniCoins = root.querySelector('.idc-coins');
  miniCoins.innerHTML = icon('coin', { size: '13' });
  const miniCoinNum = document.createElement('span');
  miniCoins.appendChild(miniCoinNum);
  miniCoins.setAttribute('aria-label', '学币');

  const toggle = () => root.classList.toggle('open');
  card.addEventListener('click', toggle);
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
  });
  quit.addEventListener('click', (e) => {
    e.stopPropagation(); // 别让点击冒泡成「收起校卡」
    localStorage.removeItem(TOKEN_KEY); // 清除会话，下次进入重新登录
    location.reload();
  });

  let logged = !!hasToken;
  // 登录信息（真实 IP / 时间）只在登录那一刻由服务端给一次，
  // 之后 WS 的 auth 回执会带一份**不含 login** 的精简资料把 profile 覆盖掉 ——
  // 所以这里缓存一份，缺失时沿用，避免卡片上的登录信息被擦成「—」。
  let lastLogin = null;

  // p：登录资料；tokenPresent：是否仍持有有效会话（令牌失效时传 false 退回游客态）
  function setProfile(p, tokenPresent = logged) {
    logged = !!tokenPresent;
    const name = p ? (p.nickname || p.username || '玩家') : (logged ? '登录中…' : '游客');
    const color = (p && p.nicknameColor) || '#8a94a6';
    if (p && p.login) lastLogin = p.login;

    miniName.textContent = name;
    miniDot.style.background = color;
    topDot.style.background = color;

    nameEl.textContent = name;
    userEl.textContent = p && p.username ? '@' + p.username : '';

    // 证件照位：暂时用名字首字代替照片（Array.from 处理多字节字符）
    const first = Array.from(name)[0] || '?';
    photo.textContent = first;
    photo.style.color = pickInk(color);

    cells.title.textContent = (p && p.title) || '—';
    cells.skin.textContent = (p && p.skin) || '默认';
    cells.bag.textContent = p && Array.isArray(p.bag) ? String(p.bag.length) : '0';
    cells.id.textContent = p && p.userId != null ? String(p.userId) : '—';

    // 本次 / 上次登录（真实 IP + 时间）：游客没有，显示「—」
    if (cells.loginNow) {
      cells.loginNow.textContent = lastLogin ? loginText(lastLogin.ip, lastLogin.at) : '—';
      cells.loginNow.title = lastLogin ? ('本次登录：' + loginText(lastLogin.ip, lastLogin.at)) : '未登录（游客）';
    }
    if (cells.loginPrev) {
      const hasPrev = !!(lastLogin && lastLogin.prevAt);
      cells.loginPrev.textContent = hasPrev ? loginText(lastLogin.prevIp, lastLogin.prevAt) : (lastLogin ? '首次登录' : '—');
      cells.loginPrev.title = hasPrev ? ('上次登录：' + loginText(lastLogin.prevIp, lastLogin.prevAt)) : '';
    }

    quit.classList.toggle('hidden', !logged);
    if (!logged) root.classList.remove('open'); // 游客没有详情可看，保持收起
  }

  setProfile(profile);

  // 更新校卡上的世界时间（由 Game 按昼夜循环驱动）
  function setTime(text) {
    if (miniTime) miniTime.textContent = text;
    if (cells.time) cells.time.textContent = text;
  }

  // 更新学币余额（买东西 / 兑换码 / 击败老师后由 Game 调一次）
  function setCoins(n) {
    const v = String(Math.max(0, Math.floor(Number(n) || 0)));
    if (miniCoinNum) miniCoinNum.textContent = v;
    if (cells.coins) cells.coins.textContent = v;
  }

  // 全屏地图时才显示个人信息：小地图态隐藏。
  // 全屏地图 canvas 是 z-index 10500，HUD 默认 900 会被彻底盖住 —— 全屏时提到 10600。
  function setVisible(v) {
    root.style.display = v ? '' : 'none';
    root.style.zIndex = v ? '10600' : '';
  }

  return { root, setProfile, setTime, setCoins, setVisible };
}
