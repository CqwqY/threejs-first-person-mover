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
    v.muted = true;            // 浏览器自动播放政策：静音才能 autoplay
    v.autoplay = true;
    v.playsInline = true;
    v.style.display = 'none';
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
    const hls = new Hls({ lowLatencyMode: true, backBufferLength: 30, maxBufferLength: 12 });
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

  return { update, setRelayBase, dispose };
}
