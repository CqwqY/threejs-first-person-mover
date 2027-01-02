// 职责：封装原生 WebSocket 客户端：连接、断线重连、消息注册与状态上报节流。
import { Config } from '../config.js';
import { PeerMesh } from './PeerMesh.js';

// 公共 STUN 服务器：2026-11-07 在源站（广东移动）用真实 Binding 请求逐个实测，按延迟排序。
// 实测通过：斗鱼 17ms / 湖南卫视 25ms / 华为云 40ms / B站 52ms / 小米 82ms / Cloudflare 184ms。
// 实测失败：腾讯 stun.qq.com 不回包；阿里云/腾讯云/百度/网易/抖音/360 的 stun 域名**根本不存在**。
// ⚠ STUN 只做 NAT 打洞（发现公网映射），不转发数据，救不了对称 NAT / CGNAT —— 那种情况必须 TURN。
const STUN_SERVERS = [
  'stun:stun.douyucdn.cn:18000',
  'stun:stun.hitv.com:3478',
  'stun:124.70.180.79:3478',
  'stun:stun.chat.bilibili.com:3478',
  'stun:stun.miwifi.com:3478',
  'stun:stun.cloudflare.com:3478',
];

// 直连失败后自动重试：源站处运营商多出口 NAT + 客户端 NAT 打洞都是**概率事件**，
// 每次重建都会拿新的本地端口 → 新的 NAT 映射 → 新的运气。所以「重试次数」直接决定成功率。
// 之前只重试 2 次，一失败整场就再也连不上（用户「怎么重试都不行」），下面改成快重试 + 慢速兜底。
//
// 2026-11-08 用真实 Chromium 实测（同 STUN / 同信令，共 80+ 轮）：
//   单轮成功率在 10%~30% 之间**随时间波动**（NAT 映射是抽签）；但**成功的轮次全部在 600~900ms
//   内握手完成**，失败轮 8s 也毫无进展（客户端发了 128 个 STUN check，respRecv=0）。
//   ⇒ 单轮等 12s 纯浪费：砍到 2.5s（成功耗时的 3 倍余量），次数提到 30。
//   按最差 p=16% 算：1-0.84^30 ≈ 99.5%；实测 5 次进场 4 次成功，成功平均 6.3 次尝试 / 19s。
//   全部时长最坏约 100s，但**跑在后台、不挡进场**，期间游戏走 wss 正常工作。
const RTC_ATTEMPT_TIMEOUT = 2500;  // 单轮协商超时：成功都在 1s 内，等更久没有意义
const RTC_MAX_RETRY = 30;          // 快重试上限（抽签次数，直接决定命中率）
const RTC_RETRY_DELAY = 300;       // 首次重试延迟，之后按次数递增
const RTC_RETRY_MAX_DELAY = 1000;  // 快重试的单次间隔上限
const RTC_LOG_EVERY = 5;           // 控制台每 N 次打一条，避免 30 轮刷屏
const RTC_MAX_SLOW = 4;           // 快重试用尽后，慢速兜底的轮数（30s/60s/120s/240s）
const RTC_SLOW_BASE_DELAY = 30000; // 慢速兜底起始间隔

export class Network {
  constructor(url, token) {
    this.url = url;
    this.token = token || ''; // 登录会话 token（账号登录后才有；服务端已关闭游客通道，无 token 会被拒绝）
    this.ws = null;

    // 消息回调列表
    this._handlers = [];
    // 重连状态
    this._reconnectAttempts = 0;
    this._maxReconnect = 5; // 最多重试次数（5 次全失败即判定「网络错误」）
    this._reconnectDelay = 2000; // 重连起始间隔（毫秒），之后指数退避
    this._reconnectMaxDelay = 8000; // 退避上限
    this._reconnectTimer = null;   // 待执行的重连定时器（失败判定/手动重试时要能取消）

    // 连接状态机：'connecting' | 'open' | 'reconnecting' | 'failed' | 'authfail'
    // 传给 UI 的语义：
    //   connecting   首次连接中（开局，还没成功过）
    //   open         已连上（正常游玩）
    //   reconnecting 掉线后正在重连（attempt: 第几次 / max: 总次数）
    //   failed       重连 5 次都失败 —— 已脱机，需要提示「网络错误」并提供手动重试
    //   authfail     服务端拒绝登录（未携带有效账号 / 游客通道已关闭 / 令牌失效）—— 终态，不自动重连
    this._status = 'connecting';
    this._statusHandlers = [];
    this._everOpened = false; // 是否成功连上过（用于区分「首次连接」与「断线重连」）

    // 状态上报节流
    this._pendingState = null; // 待发送的最新状态
    this._pendingVeh = null;   // 待发送的后座乘客位置（仅驾驶员上报）
    this._sendInterval = null; // 20Hz 发送定时器
    this._sendRate = 20; // 上报频率（Hz）
    this._stateMuted = false; // true = 暂停上报自身位置（训练场本机兜底用）

    // WebRTC 直连状态：wss 连上后尝试建 DataChannel(UDP) 直连源站，绕开 CF 降延迟。
    // 失败 / 超时 / 不支持：静默回落 wss（绝不比现在更差）。
    this._transport = 'wss';          // 'wss' | 'webrtc'，供 UI / 调试查询
    this._rtc = { pc: null, dc: null, open: false, timer: null, early: [], remoteDescribed: false, retries: 0, retryTimer: null, slowRound: 0, slowTimer: null };
    this._stunRanked = null;          // 实测延迟后按快慢排序的 STUN 服务器 URL 列表

    // 玩家↔玩家 P2P 网格（**默认关闭**；?p2p=1 才启用）。
    // 实测：玩家↔玩家在对称 NAT 下打洞失败；但「客户端↔源站」直连是通的（服务端日志有 DataChannel 已打开）。
    // 所以主力走客户端↔源站直连，P2P 网格只作实验开关。
    const q = typeof location !== 'undefined' ? location.search : '';
    this._p2pEnabled = /(?:^|[?&])p2p=1(?:&|$)/.test(q);

    // 客户端↔源站 UDP 直连（DataChannel 隧道）：**默认关闭**，固定走 wss。
    // 2026-11-12 实测：家庭宽带重拨后服务端出口变成对称 NAT，与客户端不在同一出口，
    // 24 次协商 0 次打通（历史成功率也仅 14%），保留只会白刷日志/白试 30 轮。
    // 代码保留，带 ?rtc=1 可临时启用（以后上 TURN / 固定端口转发方案时用它验证）。
    this._rtcEnabled = /(?:^|[?&])rtc=1(?:&|$)/.test(q);

    if (!this._p2pEnabled && this._rtcEnabled) this._rankStun(); // 只有真要打洞时才需要 STUN 排序

    // 延迟测量（应用层 ping/pong，走当前数据通道）
    this._rtt = 0;
    this._lastPingSent = 0;
    this._selfId = '';
    this._meshHandlers = {};
    this._signalHandlers = []; // 多个模块可同时监听 signal（主站全局邀请 + 落失联机）
    this._mesh = null;
    // ICE 服务器：STUN 列表 + 可选 TURN（URL 参数 ?turn=turn:host:port&turnuser=..&turnpass=..）
    const iceServers = STUN_SERVERS.map((u) => ({ urls: u }));
    try {
      if (typeof location !== 'undefined') {
        const sp = new URLSearchParams(location.search);
        const turnUrl = sp.get('turn');
        if (turnUrl === 'openrelay') {
          // 公共 TURN 预设（metered.ca openrelay，免费/尽力而为）——仅用于快速验证「是不是 NAT 打不通」。
          // ⚠ 数据会经第三方中继转发，确认是 NAT 问题后应换成自己的 coturn。
          const u = 'openrelayproject';
          iceServers.push(
            { urls: 'turn:openrelay.metered.ca:80', username: u, credential: u },
            { urls: 'turn:openrelay.metered.ca:443', username: u, credential: u },
            { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: u, credential: u }
          );
        } else if (turnUrl) {
          const s = { urls: turnUrl };
          const tu = sp.get('turnuser'); const tp = sp.get('turnpass');
          if (tu) s.username = tu;
          if (tp) s.credential = tp;
          iceServers.push(s);
        }
      }
    } catch { /* URLSearchParams 不可用则忽略 */ }
    if (this._p2pEnabled && typeof RTCPeerConnection !== 'undefined') {
      this._mesh = new PeerMesh({
        iceServers,
        maxDirect: 12,
        sendSignal: (to, data) => this.send({ t: 'signal', to, data }),
        onOpen: (id) => { if (this._meshHandlers.onOpen) this._meshHandlers.onOpen(id); },
        onClose: (id) => { if (this._meshHandlers.onClose) this._meshHandlers.onClose(id); },
        onState: (id, st) => { if (this._meshHandlers.onState) this._meshHandlers.onState(id, st); },
      });
    }
    // 无条件启动日志：任何一次进游戏都能看到网格到底有没有起来（排查「没有任何输出」用）。
    // 资源名带内容哈希，两端必须一致；不一致 = 有一端还是旧缓存。
    this._assetTag = 'dev';
    let asset = '';
    try {
      const s = typeof document !== 'undefined' ? document.querySelector('script[type="module"]') : null;
      if (s && s.src) {
        asset = s.src.split('/').pop();
        const m = asset.match(/-([A-Za-z0-9_-]{4,})\.js$/);
        this._assetTag = m ? m[1].slice(-6) : asset.slice(-8);
      }
    } catch { /* 忽略 */ }
    console.log('[p2p] 构建标记', {
      启用: this._p2pEnabled,
      有WebRTC: typeof RTCPeerConnection !== 'undefined',
      网格: !!this._mesh,
      资源: asset,
    });
    // 手动重试直连的全局入口：HUD 显示「CF」（仍在走 Cloudflare）时可随时再打一次洞。
    // 自动慢速兜底一直在跑，这里只是给用户/调试一个「立刻再试」的开关。
    if (typeof window !== 'undefined') {
      window.__netRetryDirect = () => {
        console.log('[net] 手动重试直连…');
        this.retryDirect();
      };
    }
  }

  // 当前连接状态（供 UI 主动查询）
  get status() { return this._status; }
  get reconnectAttempts() { return this._reconnectAttempts; }
  get maxReconnect() { return this._maxReconnect; }

  // 注册连接状态回调：cb(status, info)
  //   info = { attempt, max } —— 仅在 reconnecting / failed 时有意义
  onStatus(cb) {
    if (typeof cb !== 'function') return;
    this._statusHandlers.push(cb);
    // 注册即回报一次当前状态，避免 UI 错过之前的变化
    try { cb(this._status, this._statusInfo()); } catch { /* 隔离单个回调的异常 */ }
  }

  _statusInfo() {
    return { attempt: this._reconnectAttempts, max: this._maxReconnect };
  }

  _setStatus(s) {
    if (this._status === s) return;
    this._status = s;
    const info = this._statusInfo();
    for (const cb of this._statusHandlers) {
      try { cb(s, info); } catch { /* 隔离单个回调的异常，别让 UI 报错打断网络层 */ }
    }
  }

  // 建立连接并绑定事件
  connect() {
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = null; }
    // 重连时先关掉上一次的直连资源，避免 PC/DC 泄漏；再复位状态机
    if (this._rtc.pc) { try { this._rtc.pc.close(); } catch {} }
    if (this._rtc.dc) { try { this._rtc.dc.close(); } catch {} }
    if (this._rtc.timer) { clearTimeout(this._rtc.timer); }
    if (this._rtc.retryTimer) { clearTimeout(this._rtc.retryTimer); }
    if (this._rtc.slowTimer) { clearTimeout(this._rtc.slowTimer); }
    this._rtc = { pc: null, dc: null, open: false, timer: null, early: [], remoteDescribed: false, retries: 0, retryTimer: null, slowRound: 0, slowTimer: null };
    this._transport = 'wss';
    // 首次连接与断线重连对外状态不同：重连时 UI 要显示「重连中 (n/5)」
    this._setStatus(this._everOpened || this._reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    try {
      this.ws = new WebSocket(this.url);
    } catch (e) {
      // 构造 WebSocket 就抛（URL 非法等）：走统一的失败路径，别让异常冒出去
      this.ws = null;
      this._scheduleReconnect();
      return;
    }

    this.ws.onopen = () => {
      // 连接成功：重置重试计数
      const wasReconnect = this._everOpened;
      this._reconnectAttempts = 0;
      this._everOpened = true;
      // ⚠ 先记标志再切状态 —— 状态回调里要立刻读它来区分「首次连上」与「重连恢复」
      this._lastOpenWasReconnect = wasReconnect;
      this._setStatus('open');
      // 连接握手：携带 token 登录（服务端已关闭游客通道：无 token 会在超时后被拒绝并断开）
      if (this.token) {
        this.send({ t: 'auth', token: this.token });
      }
      // wss 已通：仅在显式开启（?rtc=1）时尝试「客户端↔源站」UDP 直连。
      // 默认关闭：对称 NAT 下打洞 0%，白试 30 轮还刷日志；关掉后固定走 wss，行为可预期。
      if (this._rtcEnabled) this._startWebRtc();
    };

    this.ws.onmessage = (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      this._dispatch(msg);
    };

    this.ws.onclose = () => {
      this._scheduleReconnect();
    };

    this.ws.onerror = () => {
      // 触发 onclose 统一处理重连，这里直接关闭
      try { this.ws.close(); } catch { /* 已关闭则忽略 */ }
    };
  }

  // 断线后按间隔重连；指数退避；超过最大次数则标记 failed（不静默放弃）
  _scheduleReconnect() {
    if (this._status === 'failed' || this._status === 'authfail') return; // 终态：失败等手动 retry；被拒登录需重新登录
    if (this._reconnectAttempts >= this._maxReconnect) {
      // 5 次都失败：判定「网络错误」，通知 UI 并停止自动重连
      this._setStatus('failed');
      return;
    }
    this._reconnectAttempts++;
    this._setStatus('reconnecting');
    // 指数退避：2s → 4s → 8s → 8s → 8s（上限 8s）
    const delay = Math.min(this._reconnectDelay * Math.pow(2, this._reconnectAttempts - 1), this._reconnectMaxDelay);
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this.connect();
    }, delay);
  }

  // 手动重试（UI 上「网络错误」面板里的按钮）：清零计数，重新开始连
  retryNow() {
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = null; }
    this._reconnectAttempts = 0;
    this.connect();
  }

  // 发送 JSON 消息；未连接时静默丢弃。
  // 双通道：DataChannel(UDP 直连) 开好后优先走它（绕开 CF），否则走 wss(TCP)。
  send(msg) {
    const json = JSON.stringify(msg);
    if (this._rtc && this._rtc.open && this._rtc.dc && this._rtc.dc.readyState === 'open') {
      try { this._rtc.dc.send(json); return; } catch { /* 直连发送失败，落到下面走 wss */ }
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(json);
    }
  }

  // 统一分发：wss 与 DataChannel 两条入站通道共用同一套信令过滤。
  // ⚠ 之前 DC 那条没有过滤，DC 建立后服务端把 pong / signal_ack 也走 DC 发过来，
  //   客户端当成游戏消息分发后静默丢弃 → RTT 永远 0、P2P 信令回执看不见。
  _dispatch(msg) {
    if (!msg || typeof msg !== 'object') return;
    // 服务端拒绝登录（仅限已注册账号 / 令牌失效）→ 终态，停掉重连，交给 UI 弹「重新登录」
    if (msg.t === 'auth' && msg.ok === false) {
      this._setStatus('authfail');
      try { if (this.ws) this.ws.close(); } catch { /* 已关闭 */ }
      return;
    }
    if (msg.t === 'pong') { this._onPong(msg); return; }
    if (msg.t === 'ping') { this.send({ t: 'pong', c: msg.c }); return; }
    if (msg.t === 'signal_ack') {
      console.log('[p2p] 信令投递' + (msg.ok ? '成功（对端在线）' : '失败（对端不在线）') + ' → ' + msg.to + ' [' + (msg.kind || '') + ']');
      return;
    }
    if (msg.t === 'signal') {
      if (this._mesh) this._mesh.handleSignal(msg);
      else for (const h of this._signalHandlers.slice()) { try { h(msg); } catch (e) { console.warn('[net] signal 处理异常：', e); } }
      return;
    }
    if (msg.t === 'rtc_answer') { this._onRtcAnswer(msg); return; }
    if (msg.t === 'rtc_ice') { this._onRtcIce(msg); return; }
    if (msg.t === 'rtc_up') return;
    // 拷贝一份：handler 里再注册/退订也不会改动本次遍历
    for (const handler of this._handlers.slice()) {
      try { handler(msg); } catch (e) { console.warn('[net] 消息处理异常：', e); }
    }
  }

  // 注册消息回调
  onMessage(callback) {
    this._handlers.push(callback);
  }

  // 当前数据通道：'wss'（CF 代理 TCP）或 'webrtc'（直连 UDP）。供 UI / 调试显示。
  get transport() { return this._transport || 'wss'; }

  // 当前链路延迟（ms）：有 P2P 直连就用直连里最小的那个，否则用服务器 RTT。
  get rttMs() {
    const peer = this._mesh ? this._mesh.minRtt() : 0;
    return Math.round(peer || this._rtt) || 0;
  }

  // 当前直连玩家数（0 = 全部走服务器快照）
  get directLinks() { return this._mesh ? this._mesh.directCount() : 0; }

  // 同场玩家数（不含自己），HUD 用「直连N/总数」
  get peerCount() { return this._mesh ? (this._mesh.scopeSize || 0) : 0; }

  // 连接方式标签：直连N / wss
  netModeLabel() {
    const d = this.directLinks;
    if (d > 0) return '直连' + d;
    if (this._transport === 'webrtc') return '直连';
    return 'wss';
  }

  // 注册玩家网格回调：onOpen(id) / onClose(id) / onState(id, state)；onSignal 支持多监听
  setMeshHandlers(h) {
    if (h && h.onSignal) {
      if (!this._signalHandlers.includes(h.onSignal)) this._signalHandlers.push(h.onSignal);
      h = Object.assign({}, h);
      delete h.onSignal;
    }
    this._meshHandlers = Object.assign(this._meshHandlers || {}, h || {});
  }

  // 是否启用了 P2P 网格（HUD 用来区分「没启用」与「启用了但没打通」）
  get p2pEnabled() { return !!this._p2pEnabled; }

  // 当前前端包的短标记（入口 JS 哈希后 6 位），HUD 显示，用于一眼对比两端版本
  get assetTag() { return this._assetTag || 'dev'; }

  // 告诉网格「我是谁」（收到 welcome 后调用）
  get selfId() { return this._selfId; }

  setSelfId(id) {
    this._selfId = String(id || '');
    if (this._mesh) this._mesh.setSelfId(this._selfId);
    console.log('[p2p] 我的 id = ' + this._selfId);
  }

  // 告诉网格「当前同场有哪些玩家」（每次快照调用；大厅/房间自动切换）
  setScope(ids) {
    if (this._mesh) this._mesh.setScope(ids);
  }

  // 当前有几条玩家直连（调试/UI 用）
  get directLinkCount() {
    if (!this._mesh) return 0;
    let n = 0;
    for (const p of this._mesh.peers.values()) if (p.direct) n++;
    return n;
  }

  // 尝试建立 WebRTC 直连：经现有 wss 交换信令，DataChannel(UDP) 通了就接管游戏数据。
  // 失败 / 超时 / 不支持：静默回落 wss（绝不比现在更差）。
  _startWebRtc() {
    if (!this._rtcEnabled) return;                        // 隧道默认关闭（?rtc=1 才启用）
    if (typeof RTCPeerConnection === 'undefined') return; // 非浏览器或老浏览器：直接跳过
    if (this._rtc.pc) return; // 已经有一轮协商在进行，别叠加
    let pc, dc;
    try {
      pc = new RTCPeerConnection({ iceServers: this._iceServers() });
      dc = pc.createDataChannel('game');
      this._rtc.pc = pc;
      this._rtc.dc = dc;
    } catch (e) {
      return; // 建连失败就算了，继续用 wss
    }

    dc.onopen = () => {
      if (this._rtc.dc !== dc) return; // 旧连接的迟到事件，忽略
      this._rtc.open = true;
      this._rtc.retries = 0;      // 连上了就把重试计数清零，下次断开还能再试
      this._rtc.slowRound = 0;    // 慢速兜底轮数也清零
      if (this._rtc.timer) { clearTimeout(this._rtc.timer); this._rtc.timer = null; }
      if (this._rtc.retryTimer) { clearTimeout(this._rtc.retryTimer); this._rtc.retryTimer = null; }
      if (this._rtc.slowTimer) { clearTimeout(this._rtc.slowTimer); this._rtc.slowTimer = null; }
      this._transport = 'webrtc';
      console.log('[net] WebRTC 直连已建立，多人数据走 UDP 直连');
      this._reportSelectedPair();
    };
    dc.onmessage = (e) => {
      if (this._rtc.dc !== dc) return;
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      // 与 wss 走同一个 _dispatch：信令过滤 / RTT pong / handler 分发一处维护，避免两条通道行为漂移
      this._dispatch(msg);
    };
    const gathered = [];
    pc.onicecandidate = (e) => {
      if (!e.candidate) return;
      gathered.push(e.candidate);
      // 只把「公网可达」的候选发给源站：内网 IPv4 / CGNAT / mDNS / ULA 一律不发。
      // 否则源站会先去试 192.168.x 这类打不通的对，把建连预算耗光。
      if (!this._isPublicCandidate(e.candidate)) return;
      this.send({
        t: 'rtc_ice',
        cand: e.candidate.candidate,
        mid: e.candidate.sdpMid,
        idx: e.candidate.sdpMLineIndex,
        ufrag: e.candidate.usernameFragment,
      });
    };
    // 诊断：收集完候选后汇总类型与地址族，直连失败时能看出「有没有 IPv6 候选」这个关键点
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState !== 'complete') return;
      const types = {};
      let hasV6 = false, hasV4 = false;
      for (const c of gathered) {
        const t = c.type || 'host';
        types[t] = (types[t] || 0) + 1;
        const addr = c.address || '';
        if (addr.indexOf(':') >= 0) hasV6 = true;
        else if (addr) hasV4 = true;
      }
      console.log('[net] ICE 候选汇总', { 类型: types, IPv4: hasV4, IPv6: hasV6 });
      if (!hasV6) console.warn('[net] 本端没有 IPv6 候选：源站只有公网 IPv6，直连大概率失败（会回落 wss）');
    };
    pc.onconnectionstatechange = () => {
      if (this._rtc.pc !== pc) return; // 旧连接（已被重试替换）的事件一律忽略
      const s = pc.connectionState;
      if (s === 'failed' || s === 'disconnected' || s === 'closed') {
        this._rtc.open = false;
        this._transport = 'wss';
        console.warn('[net] WebRTC 连接状态 = ' + s + '，已回落 wss');
        // 只有 failed 才自动重试：disconnected 常能自行恢复，closed 是我们主动关的
        if (s === 'failed') this._retryRtc('连接 failed');
      }
    };
    // ICE failed 立刻短路，然后自动重试（源站多出口 NAT，重建会话会重新选出口）
    pc.oniceconnectionstatechange = () => {
      if (this._rtc.pc !== pc) return;
      if (pc.iceConnectionState === 'failed') {
        console.warn('[net] ICE failed，直连失败，回落 wss');
        this._rtc.open = false;
        this._transport = 'wss';
        if (this._rtc.timer) { clearTimeout(this._rtc.timer); this._rtc.timer = null; }
        this._retryRtc('ICE failed');
      }
    };

    // 超时回落：RTC_ATTEMPT_TIMEOUT 内直连没开起来就放弃本次，继续用 wss，并立刻安排下一次。
    // 实测成功轮都在 1s 内握手完，失败轮再多等也不会有响应，所以这个超时给到 3.5s 足够。
    this._rtc.timer = setTimeout(() => {
      if (this._rtc.pc !== pc) return;
      if (!this._rtc.open) this._retryRtc('超时'); // 日志由 _retryRtc 节流打印，避免每轮刷一条
    }, RTC_ATTEMPT_TIMEOUT);

    pc.createOffer()
      .then((offer) => pc.setLocalDescription(offer))
      .then(() => {
        const ld = pc.localDescription;
        this.send({ t: 'rtc_offer', sdp: ld.sdp, type: ld.type });
      })
      .catch(() => { /* 协商失败，回落 wss */ });
  }

  // 收到服务器回的 answer：把它的 SDP 设为本端远端描述，完成握手，再灌入早到的候选。
  _onRtcAnswer(msg) {
    const pc = this._rtc.pc;
    if (!pc) return;
    pc.setRemoteDescription({ type: msg.type, sdp: msg.sdp })
      .then(() => this._flushEarlyCandidates())
      .catch(() => {});
  }

  // 收到服务器的 ICE 候选。trickle 候选可能早于 answer 到达，此时 setRemoteDescription 还没跑，
  // 直接 addIceCandidate 会抛 InvalidStateError ── 先存起来，等远端描述落地再灌。
  _onRtcIce(msg) {
    const pc = this._rtc.pc;
    if (!pc) return;
    const cand = { candidate: msg.cand, sdpMid: msg.mid, sdpMLineIndex: msg.idx };
    if (!this._rtc.remoteDescribed) {
      this._rtc.early.push(cand);
      return;
    }
    pc.addIceCandidate(cand).catch(() => {});
  }

  // 收到 pong：用同一个时钟域里的发送时间戳算 RTT，EWMA 平滑，过滤脏值。
  _onPong(msg) {
    const c = Number(msg.c);
    if (!Number.isFinite(c)) return;
    const sample = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - c;
    if (sample < 0 || sample > 5000) return;
    this._rtt = this._rtt > 0 ? this._rtt * 0.8 + sample * 0.2 : sample;
  }

  // 是否「公网可达」候选：srflx/relay 放行；host 只放行公网 IPv4/IPv6。
  // 内网 IPv4、CGNAT(100.64/10)、mDNS(.local)、IPv6 ULA(fd)/link-local(fe80) 一律丢弃。
  // 直连失败后自动重建，用户不必再手动刷新页面。
  // 源站出口在运营商多出口 NAT 后面，同一会话有概率绑到打不通的那个出口；重建会话会重新选出口。
  //
  // ⚠ 关键：打洞是**概率事件**，之前只重试 2 次就彻底放弃 → 用户「怎么重试都不行」（其实是没有再试了）。
  //   现在分两段：① 快重试 6 次（间隔 1.2/2.4/3.6/4.8/6/6s）；② 用尽后转慢速兜底 4 轮
  //   （30/60/120/240s），每轮都是全新本地端口/映射。全部失败才安静地保持 wss。
  _retryRtc(reason) {
    const r = this._rtc;
    if (r.retryTimer || r.slowTimer) return;  // 已排过重试，不叠加
    if (r.pc && r.open) return;               // 已经连上，无需重试
    // 先拆掉本轮（无论快慢都先清干净，否则下一次协商会复用已 failed 的 PC）
    if (r.timer) { clearTimeout(r.timer); r.timer = null; }
    try { if (r.dc) r.dc.close(); } catch { /* 忽略 */ }
    try { if (r.pc) r.pc.close(); } catch { /* 忽略 */ }
    r.pc = null;
    r.dc = null;
    r.open = false;
    r.remoteDescribed = false;
    r.early = [];
    this._transport = 'wss';
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return; // wss 也断了：等它重连后再发起

    if (r.retries < RTC_MAX_RETRY) {
      r.retries++;
      const delay = Math.min(RTC_RETRY_DELAY * r.retries, RTC_RETRY_MAX_DELAY);
      // 节流：20 轮重试只在第 1/5/10/15/20 次出声，否则控制台被刷满、真正的错误反而看不见
      if (r.retries === 1 || r.retries % RTC_LOG_EVERY === 0 || r.retries === RTC_MAX_RETRY) {
        console.log('[net] 直连抽签失败（' + reason + '），' + delay + 'ms 后重试 ' + r.retries + '/' + RTC_MAX_RETRY);
      }
      r.retryTimer = setTimeout(() => { r.retryTimer = null; this._restartRtc(); }, delay);
      return;
    }
    // 快重试用尽 → 慢速兜底（避免「一次失败整场再也连不上」），轮数用尽才彻底放弃
    if (r.slowRound >= RTC_MAX_SLOW) {
      console.warn('[net] 直连重试 ' + RTC_MAX_RETRY + ' 次 + 兜底 ' + r.slowRound + ' 轮仍失败（' + reason + '），本次保持走 wss');
      return;
    }
    r.slowRound++;
    r.retries = 0; // 下一轮兜底重新获得 6 次快重试
    const delay = Math.min(RTC_SLOW_BASE_DELAY * Math.pow(2, r.slowRound - 1), 240000);
    console.warn('[net] 直连快重试用尽（' + reason + '），' + (delay / 1000) + 's 后慢速兜底第 ' + r.slowRound + '/' + RTC_MAX_SLOW + ' 轮');
    r.slowTimer = setTimeout(() => { r.slowTimer = null; this._restartRtc(); }, delay);
  }

  // 真正发起一轮全新的直连协商：先让服务端释放旧 PC，再建新的。
  // 由快重试 / 慢速兜底 / 手动 retryDirect 共用，保证「拆旧 → 建新」永远成对。
  _restartRtc() {
    const r = this._rtc;
    if (!this._rtcEnabled) return;                                  // 隧道关闭：任何重试入口都直接返回
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return; // wss 断了就等它重连
    if (r.pc || r.open) return;                                     // 已在进行或已连上，不叠加
    this.send({ t: 'rtc_reset' });
    this._startWebRtc();
  }

  // 手动重试直连（用户点 HUD 的「CF」或其它入口）：清零计数，立刻来一轮。
  retryDirect() {
    const r = this._rtc;
    if (!this._rtcEnabled) { console.log('[net] UDP 直连已关闭（地址后加 ?rtc=1 可临时启用）'); return; }
    if (r.open) return;                                   // 已经直连了，无需重试
    if (r.timer) { clearTimeout(r.timer); r.timer = null; }
    if (r.retryTimer) { clearTimeout(r.retryTimer); r.retryTimer = null; }
    if (r.slowTimer) { clearTimeout(r.slowTimer); r.slowTimer = null; }
    r.retries = 0;
    r.slowRound = 0;
    // 拆掉可能残留的 pc，再走统一的重启
    try { if (r.dc) r.dc.close(); } catch { /* 忽略 */ }
    try { if (r.pc) r.pc.close(); } catch { /* 忽略 */ }
    r.pc = null; r.dc = null; r.open = false; r.remoteDescribed = false; r.early = [];
    this._restartRtc();
  }

  // 用 getStats() 找出「实际被采用的候选对」，直接回答「这条路是怎么通的」：
  // 两端都是 srflx 才说明是公网 UDP 直连（没走私网、没走 relay 中继）。
  _reportSelectedPair() {
    const pc = this._rtc.pc;
    if (!pc || typeof pc.getStats !== 'function') return;
    let p;
    try { p = pc.getStats(null); } catch { return; }
    Promise.resolve(p).then((stats) => {
      const byId = new Map();
      let pair = null;
      stats.forEach((r) => {
        if (r.type === 'local-candidate' || r.type === 'remote-candidate') byId.set(r.id, r);
        if (r.type === 'candidate-pair' && (r.state === 'succeeded' || r.nominated === true)) pair = r;
      });
      if (!pair) return;
      const fmt = (c) => {
        if (!c) return '?';
        return (c.address || c.ip || '?') + ':' + (c.port || '?') + ' [' + (c.candidateType || '?') + ']';
      };
      const l = byId.get(pair.localCandidateId);
      const r = byId.get(pair.remoteCandidateId);
      const info = {
        本端: fmt(l),
        源站: fmt(r),
        协议: (l && (l.protocol || l.transport)) || (r && (r.protocol || r.transport)) || '',
      };
      this._selectedPair = info;
      console.log('[net] 实际选中候选对', info);
      if (typeof window !== 'undefined') window.__netPair = info;
    }).catch(() => { /* 统计失败不影响连接 */ });
  }

  _isPublicCandidate(c) {
    if (!c) return false;
    if (c.type === 'srflx' || c.type === 'relay') return true;
    const addr = c.address || '';
    if (!addr) return false;
    if (addr.endsWith('.local')) return false;
    if (/^(10\.|192\.168\.|127\.|169\.254\.)/.test(addr)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr)) return false;
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(addr)) return false;
    if (/^(fe80|fd)/i.test(addr)) return false;
    return true;
  }

  // 远端描述落地后，把缓存里早到的候选一次性补进去。
  _flushEarlyCandidates() {
    const rtc = this._rtc;
    rtc.remoteDescribed = true;
    const pending = rtc.early;
    rtc.early = [];
    for (const c of pending) {
      try { if (rtc.pc) rtc.pc.addIceCandidate(c).catch(() => {}); } catch { /* 过期候选忽略 */ }
    }
  }

  // 给 RTCPeerConnection 用的 iceServers：有实测排序就取最快的几个，否则用全量列表（ICE 内部会并发赛跑）。
  _iceServers() {
    const list = (this._stunRanked && this._stunRanked.length ? this._stunRanked : STUN_SERVERS).slice(0, 3);
    return list.map((u) => ({ urls: u }));
  }

  // 实测各 STUN 的往返延迟（以收到 srflx 候选为准），排序后缓存进 sessionStorage。
  // 后台运行，不阻塞首次连接；首次连接直接用全量列表，ICE 会自然选最快响应的那个。
  async _rankStun() {
    if (typeof RTCPeerConnection === 'undefined') return;
    if (this._stunRanked) return;
    // 命中会话缓存：10 分钟内不重复测
    try {
      const raw = sessionStorage.getItem('fpm_stun_rank');
      if (raw) {
        const c = JSON.parse(raw);
        if (c && c.ts && Date.now() - c.ts < 600000 && Array.isArray(c.list) && c.list.length) {
          this._stunRanked = c.list;
          console.log('[net] STUN 延迟排序（缓存）', c.list);
          return;
        }
      }
    } catch { /* sessionStorage 不可用则忽略，继续实测 */ }

    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const probeOne = (url) => new Promise((resolve) => {
      let pc;
      try { pc = new RTCPeerConnection({ iceServers: [{ urls: url }] }); }
      catch { resolve({ url, ms: Infinity }); return; }
      let done = false;
      const t0 = now();
      const finish = (ms) => {
        if (done) return;
        done = true;
        try { pc.close(); } catch { /* 忽略 */ }
        resolve({ url, ms });
      };
      pc.onicecandidate = (e) => {
        if (e.candidate && e.candidate.type === 'srflx') finish(now() - t0);
      };
      setTimeout(() => finish(Infinity), 2200);
      try {
        pc.createDataChannel('probe');
        pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => finish(Infinity));
      } catch { finish(Infinity); }
    });

    const results = await Promise.all(STUN_SERVERS.map(probeOne));
    const ok = results.filter((r) => Number.isFinite(r.ms)).sort((a, b) => a.ms - b.ms);
    if (ok.length) {
      this._stunRanked = ok.map((r) => r.url);
      console.log('[net] STUN 延迟排序（实测，ms）', ok.map((r) => r.url.replace('stun:', '') + '=' + Math.round(r.ms)));
      try { sessionStorage.setItem('fpm_stun_rank', JSON.stringify({ ts: Date.now(), list: this._stunRanked })); } catch { /* 忽略 */ }
    } else {
      console.warn('[net] 所有 STUN 均未返回 srflx（网络屏蔽，或纯 IPv4 客户端对只有公网 IPv6 的源站）');
    }
  }

  // 命中上报：把自己的投掷伤害告诉服务器，由服务器转发给被命中的玩家扣血
  sendHit(target, damage) {
    if (!target) return;
    this.send({ t: 'hit', target, damage });
  }

  // 学生受击：枪/手雷/球打中学生时上报，服务端判定惊慌逃跑+涨通缉（权威）
  sendHurtNpc(npcId, damage) {
    if (!npcId) return;
    this.send({ t: 'hurtNpc', npc: npcId, damage });
  }

  // 范围效果上报：把投掷物附带的范围增益发给服务器，转发给被覆盖的玩家
  sendFx(target, effect) {
    if (!target || !effect) return;
    this.send({ t: 'fx', target, effect });
  }

  // 黑洞：投掷者先把飞行模拟完，落地后再广播落点，其他人在同一位置生成同一个黑洞
  sendBlackHole(x, z) {
    this.send({ t: 'bh', x, z });
  }

  // 捉迷藏：开始 / 方向提示 / 结束，广播给所有人（只有相关的人会响应）
  sendHide(info) {
    if (!info || !info.ev) return;
    this.send({ t: 'hide', ...info });
  }

  // 击飞上报：被棍子扫到的玩家由服务器转发一条击飞冲量，由他自己客户端施加
  sendKnock(target, kx, ky, kz) {
    if (!target) return;
    this.send({ t: 'knock', target, kx, ky, kz });
  }

  // 控制枪：控制器把「吊住点」同步给被控者，或单方面宣布松开；
  // 被控者挣脱时也用同一条消息（target 指向控制器）回报，让控制器知道该收枪。
  sendCtrl(target, on, x, y, z) {
    if (!target) return;
    this.send({ t: 'ctrl', target, on: on ? 1 : 0, x, y, z });
  }

  // 物理可交互物：spawn / hit / state / gone。
  // 服务器不模拟，只钳数值后房间内转发（与 drop / meteor 同一套契约）。
  sendProp(ev, info) {
    if (!ev || !info || !info.id) return;
    const out = {
      t: 'prop',
      ev,
      id: info.id,
      kind: info.kind,
      x: info.x, y: info.y, z: info.z,
      vx: info.vx, vy: info.vy, vz: info.vz,
    };
    // 骑乘球 state 带四元数：远端靠它复现真实翻滚（漏了就退化成速度近似，看着不一致）
    if (info.qw !== undefined) {
      out.qx = info.qx; out.qy = info.qy; out.qz = info.qz; out.qw = info.qw;
    }
    this.send(out);
  }

  // 场景玩具同步：消火栓喷水（hydrant）/ 垃圾桶藏身（bin）。
  // 服务端只钳字段 + 房间广播 + 缓存，各端本地复现水流视觉与冲走判定。
  sendToy(ev, info) {
    if (!ev || !info || !info.id) return;
    this.send({
      t: 'toy', ev, id: String(info.id).slice(0, 40),
      on: info.on ? 1 : 0, owner: String(info.owner || '').slice(0, 24),
      x: info.x, y: info.y, z: info.z,
      dx: info.dx, dy: info.dy, dz: info.dz,
    });
  }

  // 邀请传送：请 target 传送到我这里。带上**我此刻的坐标**（他要落在这儿），
  // 服务器只做转发与钳制 —— 真正瞬移由对方客户端执行。
  sendTpInvite(target, x, y, z) {
    if (!target) return;
    this.send({ t: 'tp_invite', target, x, y, z });
  }

  // 回复别人的传送邀请：ok=true 同意（我这就传送过去）/ false 拒绝。
  // target 指向**发起邀请的人**（与 ctrl 的「挣脱时 target 指回控制器」同一套约定）。
  sendTpReply(target, ok) {
    if (!target) return;
    this.send({ t: 'tp_reply', target, ok: ok ? 1 : 0 });
  }

  // 匹配：请求进入对战房间（mode 指定玩法：'meteor' 躲避陨石混战 / 'grapple' 疯狂抓钩）
  sendMatch(mode) {
    this.send({ t: 'match', mode: mode || 'meteor' });
  }

  // 训练场：请求立刻开一个单人房（不排队、不等别人）。
  // 走房间而不是本机离线开，是为了让快照按房间隔离：否则训练场里的坐标会广播进大厅。
  sendTrain(mode) {
    this.send({ t: 'train', mode: mode || 'meteor' });
  }

  // 阵亡广播：由阵亡者自己上报（他知道最后一击来自谁），用于全场统计击杀数
  sendDie(by) {
    this.send({ t: 'die', by: by || '' });
  }

  // 暂停/恢复自身状态上报。仅用于「老服务端不支持训练场」时的本机兜底：
  // 那时本机离线在竞技场里，若继续上报坐标，大厅的人会看到你在竞技场里飘。
  setStateMuted(on) {
    this._stateMuted = !!on;
    if (on) this._pendingState = null;
  }

  // 取消匹配：还在队列里时退出
  sendCancelMatch() {
    this.send({ t: 'cancel_match' });
  }

  // 退出对战房间：回到大厅
  sendLeaveRoom() {
    this.send({ t: 'leave_room' });
  }

  // 陨石生成广播（房主发出，其他客户端据此复刻同一颗陨石，保证全场看到一致的落点）
  sendMeteor(info) {
    if (!info) return;
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
    this.send({ t: 'meteor', x: num(info.x, 0), z: num(info.z, 0), vy: num(info.vy, -20), r: num(info.r, 1.5) });
  }

  // 投掷物出手广播：让其他玩家看到「有一颗东西飞过去」
  sendProj(info) {
    if (!info) return;
    this.send({ t: 'proj', ...info });
  }

  // 加特林开火广播：每发一条，让其他人在同一位置看到同一颗子弹飞出去。
  // 只带「起点 + 方向 + 飞多远」——命中判定是开火者本地算的，服务器不参与，
  // 别人那边纯粹是画面复刻（走得慢一点/快一点都不影响伤害）。
  sendShot(info) {
    if (!info) return;
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
    this.send({
      t: 'shot',
      x: num(info.x, 0), y: num(info.y, 0), z: num(info.z, 0),
      dx: num(info.dx, 0), dy: num(info.dy, 0), dz: num(info.dz, 0),
      d: num(info.d, 0), // 飞行距离（米）：撞墙/命中目标就到头
    });
  }

  // 抓钩广播：ev='on' 甩出钩爪（带锚点、出手点与本次时长）/ 'off' 收回。
  // 绳子靠各端自己画：一端跟着那个玩家的模型（位置本来就由快照同步），另一端是钩爪。
  sendGrapple(info) {
    if (!info || !info.ev) return;
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
    this.send({
      t: 'grapple',
      ev: info.ev === 'off' ? 'off' : 'on',
      x: num(info.x, 0), y: num(info.y, 0), z: num(info.z, 0),     // 锚点
      ox: num(info.ox, 0), oy: num(info.oy, 0), oz: num(info.oz, 0), // 出手点（钩爪从这里飞出去）
      dur: num(info.dur, 1),                                        // 本次抓钩最长持续（秒）
    });
  }

  // 丢弃物品广播：让同场所有人看到同一个物品以同样的物理掉在地上
  sendDrop(info) {
    if (!info || !info.item) return;
    this.send({
      t: 'drop',
      id: String(info.id || '').slice(0, 40),
      item: String(info.item).slice(0, 24),
      x: Number(info.x) || 0,
      y: Number(info.y) || 0,
      z: Number(info.z) || 0,
      vx: Number(info.vx) || 0,
      vy: Number(info.vy) || 0,
      vz: Number(info.vz) || 0,
    });
  }

  // 拾取掉落物广播：带上掉落物 id，让同场其他人把它从地上移除（物品只能被捡走一次）
  sendPickup(id) {
    if (!id) return;
    this.send({ t: 'pickup', id: String(id).slice(0, 40) });
  }

  // 聊天发言：只发文本，昵称/颜色由服务端按登录资料补齐（客户端无法冒充别人）。
  // 同房间（或同大厅）的其他人会收到 {t:'chat', id, nick, color, text}。
  sendChat(text) {
    const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!s) return;
    this.send({ t: 'chat', text: s });
  }

  // 金币生成广播（房主发出）：全场用同一坐标复现同一枚金币
  sendCoinSpawn(info) {
    if (!info || !info.id) return;
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
    this.send({
      t: 'coin_spawn',
      id: String(info.id).slice(0, 40),
      x: num(info.x, 0), y: num(info.y, 0), z: num(info.z, 0),
    });
  }

  // 吃掉金币广播：让同场其他人把这枚金币移除
  sendCoinTaken(id) {
    if (!id) return;
    this.send({ t: 'coin', id: String(id).slice(0, 40) });
  }

  // 爆炸广播：让其他玩家在同样的位置播爆炸特效
  sendBoom(info) {
    if (!info) return;
    this.send({ t: 'boom', ...info });
  }

  // Boss 事件广播：召唤 / 位姿 / 弹幕 / 伤害 / 死亡，由服务器转发给其他玩家
  sendBoss(info) {
    if (!info || !info.ev) return;
    this.send({ t: 'boss', ...info });
  }

  // 玩家建造（教学楼）：买来的楼才能摆。服务器校验 + 限流后回执/广播。
  // sendBuildAdd 发 {itemId, x,y,z,rotY,scale}；sendBuildDel 发 {id}（仅自己摆的能删）。
  sendBuildAdd(info) {
    if (!info || !info.itemId) return;
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
    this.send({
      t: 'build_add',
      itemId: String(info.itemId),
      x: num(info.x, 0), y: num(info.y, 0), z: num(info.z, 0),
      rotY: num(info.rotY, 0), scale: num(info.scale, 1),
    });
  }

  sendBuildDel(id) {
    if (!id) return;
    this.send({ t: 'build_del', id: String(id).slice(0, 48) });
  }

  // sendBuildMove 发 {id, x,y,z,rotY,scale}：仅能移动自己摆的家具（服务端校验 owner）
  sendBuildMove(info) {
    if (!info || !info.id) return;
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
    this.send({
      t: 'build_move',
      id: String(info.id).slice(0, 48),
      x: num(info.x, 0), y: num(info.y, 0), z: num(info.z, 0),
      rotY: num(info.rotY, 0), scale: num(info.scale, 1),
    });
  }

  // 驾驶员上报后座乘客位置：只有驾驶员发，乘客自己不再单独上报，
  // 否则两个冲量在不同客户端独立推进，乘客会相对车身乱抖。
  sendVehPax(pax, x, y, z, yaw) {
    if (!pax) return;
    this._pendingVeh = { pax, x, y, z, yaw };
    this._ensureSendLoop();
  }

  // 节流上报状态：在 20Hz 周期内只发送最新的一次 {t:"state", ...state}
  sendState(state) {
    this._pendingState = state;
    this._ensureSendLoop();
  }

  // 启动统一的 20Hz 发送器：同一拍内把「自身状态」与「后座乘客」一起发出去
  _ensureSendLoop() {
    if (this._sendInterval) return; // 定时器已启动
    this._sendInterval = setInterval(() => this._flush(), 1000 / this._sendRate);
  }

  // 每拍结算一次：
  // - 状态有明显变化（位移 >2cm 或 朝向 >1°，或血量/手持/载具/体型变了）→ 按 20Hz 全速发
  // - 长时间没变化 → 降到 5Hz（每 4 拍发一次）保活，大幅减少静止玩家的上行包
  _flush() {
    const st = this._pendingState;
    if (st) {
      // 被静音（训练场本机兜底）时不发，但要照常把待发状态清掉，免得恢复后补发一个过期位置
      if (!this._stateMuted) {
        if (this._stateChanged(st)) {
          this.send({ t: 'state', ...st });
          this._lastSent = this._copyState(st);
          this._staticTicks = 0;
        } else {
          this._staticTicks = (this._staticTicks || 0) + 1;
          if (this._staticTicks >= SEND_STATIC_DIV) {
            this.send({ t: 'state', ...st });
            this._staticTicks = 0;
          }
        }
        // P2P 直连固定 20Hz 广播：保证对端的到达间隔稳定。若像服务器那样静止降到 5Hz，
        // 对端会把 200ms 间隔误判成抖动、把插值缓冲撑大，画面重新变黏。
        if (this._mesh) this._mesh.broadcastState(st);
      }
      this._pendingState = null;
    }
    if (this._pendingVeh) {
      this.send({ t: 'veh', ...this._pendingVeh });
      this._pendingVeh = null;
    }
    // 应用层测延迟：约 1s 一次，走当前数据通道（P2P 直连或 wss）
    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    if (now - this._lastPingSent > 1000) {
      this._lastPingSent = now;
      this.send({ t: 'ping', c: now });
    }
  }

  // 与上一次实际发出的状态比较，判断是否值得占用一个上行包
  _stateChanged(st) {
    const p = this._lastSent;
    if (!p) return true;
    if (Math.abs((st.x || 0) - p.x) > SEND_MOVE_EPS) return true;
    if (Math.abs((st.y || 0) - p.y) > SEND_MOVE_EPS) return true;
    if (Math.abs((st.z || 0) - p.z) > SEND_MOVE_EPS) return true;
    if (_angleDiff(st.yaw, p.yaw) > SEND_YAW_EPS) return true;
    if ((st.size || 1) !== (p.size || 1)) return true;
    if ((st.health | 0) !== (p.health | 0)) return true;
    if ((st.hold || '') !== (p.hold || '')) return true;
    if ((st.wep || '') !== (p.wep || '')) return true;
    if ((st.ride | 0) !== (p.ride | 0)) return true;
    if ((st.veh || '') !== (p.veh || '')) return true;
    if ((st.tp | 0) !== (p.tp | 0)) return true;   // 瞬移序号变了必须立刻发，别等静止保活包
    if ((st.mt || '') !== (p.mt || '')) return true; // 挂载/解绑也要立刻发
    if ((st.map || '') !== (p.map || '')) return true; // 换地图立刻发：服务端据此豁免室内地图的老师追击
    if ((st.skin || '') !== (p.skin || '')) return true;
    return false;
  }

  _copyState(st) {
    return {
      x: st.x || 0, y: st.y || 0, z: st.z || 0, yaw: st.yaw || 0,
      size: st.size, health: st.health, hold: st.hold, wep: st.wep, ride: st.ride, veh: st.veh,
      tp: st.tp, mt: st.mt, map: st.map || '', skin: st.skin || '',
    };
  }
}

// 静止降频：没变化时每 N 拍补发一次（20Hz / 4 = 5Hz），既省带宽又不至于被服务器判为掉线
const SEND_STATIC_DIV = 4;
// 变化阈值：位移超过 2cm 或 朝向超过 1° 才算「动了」
const SEND_MOVE_EPS = 0.02;
const SEND_YAW_EPS = Math.PI / 180;

// 两角度的最短弧差（绝对值，0~π）
function _angleDiff(a, b) {
  let d = (a || 0) - (b || 0);
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}