// 职责：进游戏前的登录弹窗（仅登录；注册与游客通道已关闭）。返回 Promise<{token, profile}>。
// token：会话令牌；profile：登录成功返回的用户资料（含昵称/颜色/称号/皮肤/背包预留位）。
import { Config } from '../config.js';
import { ensureTheme } from './theme.js';

// 由 WS 中继地址推导同源 HTTP 地址（wss: -> https:, ws: -> http:），用于账号接口
function httpBase() {
  return Config.RELAY_URL.startsWith('wss') ? 'https://' + Config.RELAY_URL.slice(6) : 'http://' + Config.RELAY_URL.slice(5);
}

let base = null;
function apiBase() {
  if (!base) base = httpBase();
  return base;
}

async function api(method, path, body, token) {
  // 超时兜底：后端重启或不可达时请求会一直挂着，若不加限制则会拖住游戏启动（表现为白屏）
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 5000);
  try {
    const res = await fetch(apiBase() + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

// 缓存最近一次登录资料：主页在「token 有效但账号接口暂时不通」时也要能显示玩家名字，
// 而不是一片空白。只存展示用的昵称/颜色，不存 token。
const PROFILE_CACHE_KEY = 'fpm-last-profile';
function saveProfileCache(profile) {
  try {
    if (!profile) { localStorage.removeItem(PROFILE_CACHE_KEY); return; }
    localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify({
      nickname: profile.nickname || '',
      username: profile.username || '',
      nicknameColor: profile.nicknameColor || '',
    }));
  } catch (e) { /* 隐私模式下忽略 */ }
}
export function cachedProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

// 显示登录弹窗（只有登录，没有注册与游客跳过）；用户登录成功后才 resolve
function showModal(done) {
  ensureTheme();

  const root = document.createElement('div');
  // ⚠ 层级必须高于主页遮罩（10000）：主页先挂载，登录弹窗是盖在底图之上的。
  root.style.cssText = 'position:fixed;inset:0;z-index:11000;display:flex;align-items:center;justify-content:center;background:rgba(20,24,32,0.45);backdrop-filter:blur(6px);';
  root.innerHTML = `
    <div class="kui-panel" style="width:340px;">
      <div class="kui-panel__body">
        <div class="kui-title" style="margin-bottom:6px;">请登录</div>
        <div style="font-size:12px;opacity:.72;margin-bottom:14px;line-height:1.5;">仅限已注册账号登录，注册与游客通道已关闭</div>
        <input id="au-name" class="kui-input" placeholder="用户名" style="margin-bottom:10px;" />
        <input id="au-pass" class="kui-input" type="password" placeholder="密码" style="margin-bottom:10px;" />
        <div id="au-err" style="color:var(--kui-danger);font-size:13px;margin-bottom:10px;min-height:18px;"></div>
        <button id="au-submit" class="kui-btn kui-btn--primary" style="width:100%;">登 录</button>
      </div>
    </div>`;

  document.body.appendChild(root);

  const name = root.querySelector('#au-name');
  const pass = root.querySelector('#au-pass');
  const err = root.querySelector('#au-err');
  const submit = root.querySelector('#au-submit');

  // 角色外观统一为卡通学生，不再提供男/女选择。
  // 保留 gender 字段值仅为网络协议/云存档兼容（服务端仍转发 gender），不影响外观。
  const selectedGender = 'boy';
  const genderChosen = false;

  async function submitForm() {
    err.textContent = '';
    const body = { username: name.value.trim(), password: pass.value };
    submit.disabled = true;
    try {
      const out = await api('POST', '/api/login', body);
      if (!out.ok) { err.textContent = out.error || '登录失败'; return; }
      localStorage.setItem('fp_token', out.token);
      finish(out.token, out.profile);
    } catch (e) {
      err.textContent = '网络错误，请检查后端是否在线';
    } finally {
      submit.disabled = false;
    }
  }

  function finish(token, profile) {
    saveProfileCache(profile);
    root.remove();
    done({ token, profile, gender: selectedGender, genderChosen });
  }

  submit.addEventListener('click', submitForm);
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitForm(); });
  pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitForm(); });
  name.focus();
}

// 进入游戏前的登录流程：**每次打开主页都重新校验一遍登录态**。
// 已保存 token → 拉一次资料确认有效；失效/没有 token → 弹「请登录」窗（不能跳过）。
// opts.onNeedLogin：即将弹窗时通知主页把中间文字切成「请登录」。
export async function ensureAuth(opts = {}) {
  const needLogin = () => {
    if (typeof opts.onNeedLogin !== 'function') return;
    try { opts.onNeedLogin(); }
    catch (e) { console.warn('[auth] 通知主页登录态失败:', e); }
  };
  const saved = localStorage.getItem('fp_token');
  if (saved) {
    try {
      // 用 token 拉一次资料：拿到昵称/颜色后直接进入，HUD 不必干等 WS 回执
      const out = await api('GET', '/api/profile', null, saved);
      if (out && out.ok && out.profile) {
        saveProfileCache(out.profile);
        return { token: saved, profile: out.profile };
      }
      if (out && out.ok === false) {
        // 服务端明确判定失效：清掉本地会话，走登录流程
        localStorage.removeItem('fp_token');
      } else {
        return { token: saved, profile: null }; // 返回体异常，保守放行（WS 侧仍会再校验）
      }
    } catch {
      // 网络不通：仍带 token 进入（WS 侧会再校验），主页用缓存昵称显示
      return { token: saved, profile: null };
    }
  }
  needLogin();
  return new Promise((resolve) => showModal(resolve));
}
