// CCTV 大屏摆件：把直播流贴到场景里的大屏上（VideoTexture）。
//
// 直播源走服务端代理（fp-relay /live/cctv1.m3u8 + /live/ts/*），绕开上游无 CORS 的问题。
// 浏览器侧用 hls.js（light 版，按需动态 import，不用时零下载）喂 <video>，再贴到 MeshBasicMaterial。
//
// 静默失效护栏：
//   - 所有状态字段构造期给初值；
//   - 动态 import 失败/流失败都留台标占位色 + console.warn，绝不空 catch；
//   - 场景重建走 dispose() 彻底清 video/Hls/纹理，防内存泄漏。
import * as THREE from 'three';
import { getCctvScreens } from './builtins.js';

export function createCctvScreens() {
  let hlsModule = null;   // 动态 import 的 hls.js 模块
  let loading = false;    // 正在 import，避免并发重复加载
  let relayBase = '';     // relay 的 http(s) 根地址
  const attached = new WeakMap(); // screen mesh -> { video, hls, texture }

  function setRelayBase(url) { relayBase = url || ''; }

  // 声音开关：浏览器要求用户手势才能取消静音，故只由 F 交互回调触发。
  // 返回当前是否静音（true=静音）。没有已连接的屏幕时也记住状态，接上后生效。
  let mutedWanted = true;
  function setMuted(muted) {
    mutedWanted = !!muted;
    for (const entry of attached.values()) {
      const v = entry.video;
      if (!v) continue;
      v.muted = mutedWanted;
      // ⚠ 浏览器 autoplay 策略：取消静音后必须重新 play() 才会解锁音频输出。
      //   只改 muted 属性，某些浏览器音轨仍保持挂起 → 「按钮开了也没声音」。
      if (!mutedWanted && v.paused && v.readyState > 0) {
        v.play().catch((e) => console.warn('[CCTV] 开声后恢复播放失败:', e));
      }
    }
    return mutedWanted;
  }
  function isMuted() { return mutedWanted; }
  // 玩家是否靠近任意一块 CCTV 屏（供 Game 显示/响应开声交互）
  function isNear(x, z, maxDist = 20) {
    const list = getCctvScreens();
    const wp = new THREE.Vector3();
    for (const g of list) {
      // ⚠ 不再要求 g.parent：编辑器摆件 often 在 preview/重建瞬间 parent 为空，
      //   但摆件确实在场景里；世界矩阵仍可算（无 parent 时就是 g.position）。
      if (!g.userData || !g.userData.__cctv) continue;
      // ⚠⚠ 必须用世界坐标：cctvscreen 是 holder 的子节点，g.position 是局部 (0,0,0)，
      //   直接用它判定 → 永远只有站在世界原点附近才算靠近 → 按钮/V键从不触发。
      g.getWorldPosition(wp);
      if (Math.hypot(wp.x - x, wp.z - z) <= maxDist) return true;
    }
    return false;
  }

  async function loadHls() {
    if (hlsModule) return hlsModule;
    if (loading) return null;
    loading = true;
    try {
      hlsModule = await import('../vendor/hls.mjs');
      return hlsModule;
    } catch (e) {
      console.warn('[CCTV] hls.js 加载失败:', e);
      return null;
    } finally {
      loading = false;
    }
  }

  function makeVideo() {
    const v = document.createElement('video');
    v.muted = mutedWanted;     // 初始静音才能 autoplay；用户按 F 开声后，新屏也继承状态
    v.autoplay = true;
    v.playsInline = true;
    // ⚠⚠ 绝不能 display:none（2026-12-12）：Chrome 会暂停不可见 video 的解码，
    //   表现就是「只显示第一帧然后卡住」。移到视口外 + 透明，保持 DOM 渲染。
    v.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;'
      + 'opacity:0;pointer-events:none;z-index:-1;';
    document.body.appendChild(v);
    return v;
  }

  async function attach(mesh) {
    if (attached.has(mesh)) return;
    const Hls = (await loadHls())?.default;
    if (!Hls) return;
    if (!relayBase) { console.warn('[CCTV] relay 地址未就绪，稍后重试'); return; }
    const url = relayBase.replace(/\/$/, '') + '/live/cctv1.m3u8';
    const video = makeVideo();
    const texture = new THREE.VideoTexture(video);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    if (!mesh.material.map) mesh.material.color.setHex(0xffffff);
    mesh.material.map = texture;
    mesh.material.needsUpdate = true;

    const entry = { video, hls: null, texture };
    attached.set(mesh, entry);
    if (!Hls.isSupported()) {
      // Safari 等原生支持 HLS 的浏览器直接喂 src
      video.src = url;
      video.play().catch((e) => console.warn('[CCTV] 原生播放失败:', e));
      return;
    }
    // ⚠ 关掉低延迟模式：该源分片 6MB/5s，低延迟会不等缓冲够就播 → 反复卡住。
    //   稳健缓冲（能撑 1~2 个分片）换流畅，直播延迟几秒无所谓。
    const hls = new Hls({ lowLatencyMode: false, backBufferLength: 60, maxBufferLength: 20 });
    entry.hls = hls;
    hls.loadSource(url);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      video.play().catch((e) => console.warn('[CCTV] 播放被拒:', e));
    });
    hls.on(Hls.Events.ERROR, (_evt, data) => {
      if (!data || !data.fatal) return;
      console.warn('[CCTV] 流错误:', data.type, data.details);
      // 断流染色成红色：一眼区分「平面没渲染(全黑)」与「流没接上(红屏)」
      mesh.material.color.setHex(0x8b1a1a);
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
      else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
    });
    hls.on(Hls.Events.FRAG_LOADED, () => { mesh.material.color.setHex(0xffffff); });
    // 网络抖动卡顿：video 触发 waiting/stalled 时尝试恢复，不等每帧轮询
    for (const ev of ['waiting', 'stalled', 'error']) {
      video.addEventListener(ev, () => {
        if (video.paused && video.readyState > 0) video.play().catch(() => {});
      });
    }
  }

  // 每帧检查：新摆件出现就接上；已接的确保仍在播（被浏览器暂停时恢复）
  function update() {
    const screens = getCctvScreens();
    if (!screens.length) return;
    for (const g of screens) {
      // 旧场景已被摘掉的摆件：释放它的视频/Hls/纹理，防场景重建时泄漏
      if (!g.parent && attached.has(g.userData.__cctv.screen)) {
        const old = attached.get(g.userData.__cctv.screen);
        release(old);
        attached.delete(g.userData.__cctv.screen);
      }
      const mesh = g.userData && g.userData.__cctv && g.userData.__cctv.screen;
      if (!mesh) continue;
      if (!attached.has(mesh)) {
        if (relayBase) attach(mesh).catch((e) => console.warn('[CCTV] attach 异常:', e));
        continue;
      }
      const e = attached.get(mesh);
      if (e.video && e.video.paused && e.video.readyState > 0) {
        e.video.play().catch(() => {});
      }
    }
  }

  function release(entry) {
    if (!entry) return;
    if (entry.hls) { try { entry.hls.destroy(); } catch (e) {} }
    if (entry.video) {
      entry.video.pause();
      entry.video.removeAttribute('src');
      entry.video.load();
      if (entry.video.parentNode) entry.video.parentNode.removeChild(entry.video);
    }
    if (entry.texture) entry.texture.dispose();
  }

  function dispose() {
    for (const entry of attached.values()) release(entry);
    // attached 是 WeakMap，mesh 被回收时条目自动释放，无需手动清空
  }

  return { update, setRelayBase, setMuted, isMuted, isNear, dispose };
}
