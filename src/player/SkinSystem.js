// 角色皮肤系统：统一维护可选皮肤清单、当前选择、持久化与运行时热切换。
// 皮肤只换外观 GLB：两套模型的 13 根骨骼与 7 段动画完全一致，不改物理与命中判定。
// 本地玩家选中的皮肤随 PlayerState.skin 上报服务端 → 转发给同房玩家热切换；同时进账号云存档（CloudSave）。
// 未选择/老服务端不带该字段时，本地默认校服、远程玩家也按默认校服渲染。
const STORE_KEY = 'fpm-skin-v1';

export const SKINS = [
  { id: 'student', label: '校园学生', url: '/assets/student.glb', desc: '默认校服' },
  { id: 'cyber', label: '赛博机甲', url: '/assets/cyber-skin.glb', desc: '霓虹暗影' },
];

const DEFAULT_ID = 'student';
let _selected = null; // 内存里的当前选择（setSkin 后的会话覆盖）
let _urlOverride = null; // ?skin=cyber 的临时覆盖，仅本次会话有效
const _listeners = new Set();

try {
  const q = new URLSearchParams(window.location.search).get('skin');
  if (q) {
    const hit = SKINS.find((s) => s.id === q || s.label === q);
    if (hit) _urlOverride = hit.id;
  }
} catch (e) { /* 非浏览器环境忽略 */ }

export function getSkin(id) {
  return SKINS.find((s) => s.id === id) || SKINS[0];
}

export function getUrlSkinId() {
  return _urlOverride;
}

export function skinLabelOf(id) {
  return getSkin(id).label;
}

export function skinIdFromLabel(label) {
  const hit = SKINS.find((s) => s.label === label || s.id === label);
  return hit ? hit.id : DEFAULT_ID;
}

export function getSkinId() {
  if (_selected) return _selected;
  if (_urlOverride) return _urlOverride;
  try {
    const saved = localStorage.getItem(STORE_KEY);
    if (saved && SKINS.some((s) => s.id === saved)) return saved;
  } catch (e) { /* 隐私模式忽略 */ }
  return DEFAULT_ID;
}

export function getSkinUrl(id) {
  return getSkin(id).url;
}

// 设置里选皮肤：落盘 + 广播，允许覆盖 ?skin= 的临时值
export function setSkin(id) {
  const next = getSkin(id).id;
  _selected = next;
  _urlOverride = null;
  try { localStorage.setItem(STORE_KEY, next); } catch (e) { /* 忽略 */ }
  // ⚠ Set 没有 slice()：必须展开成数组再遍历（原先写 _listeners.slice() 在设置初始化时抛
  //   TypeError，直接打断 Game 构造 → 加载页永久停在 0%）
  for (const fn of [..._listeners]) {
    try { fn(next); } catch (e) { console.warn('[SkinSystem] 皮肤回调异常:', e); }
  }
  return next;
}

export function subscribeSkin(fn) {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}
