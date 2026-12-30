// 联机肉鸽传输层：房主权威模拟，优先 WebRTC DataChannel 直连（不吃服务器性能）。
// 服务器只透传 {t:'signal', to, data}；当 NAT 打洞失败时自动降级为服务器转发
// （ctl / fast 封装进 signal），保证握手失败也能联机，不跑任何游戏逻辑。
// 不 import Three.js / Network，只依赖注入的 net 实例（提供 send / setMeshHandlers）。

const APP = 'lost';
const MAX_GUESTS = 3;
const OPEN_TIMEOUT = 9000;

const STUN = [
  'stun:stun.douyucdn.cn:18000',
  'stun:stun.hitv.com:3478',
  'stun:124.70.180.79:3478',
  'stun:stun.chat.bilibili.com:3478',
  'stun:stun.cloudflare.com:3478',
];

const randRoom = () => {
  const s = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += s[Math.floor(Math.random() * s.length)];
  return out;
};

export class LostCoop {
  // hooks: { onInvite, onRoom, onStart, onLeave, onCtl, onFast, onStatus, onPeerState }
  constructor(net, hooks = {}) {
    this.net = net || null;
    this.hooks = hooks;
    this.role = 'none';
    this.room = '';
    this.host = '';
    this.selfId = '';
    this.selfName = '';
    this.members = [];
    this.invites = [];
    this.peerNames = {};
    this.peers = new Map();
    this.startCfg = null;
    this.playing = false;
    this.startAcks = new Set();
    this._startRetryT = 0;

    if (this.net) {
      this.selfId = String(this.net.selfId || '');
      this.net.setMeshHandlers({
        onSignal: (msg) => this._onSignal(msg),
      });
    }
    this._timer = setInterval(() => this._tick(), 1000);
  }

  get isHost() { return this.role === 'host'; }
  get isGuest() { return this.role === 'guest'; }
  get inRoom() { return this.role !== 'none'; }
  get guestIds() { return this.members.filter((id) => id !== this.selfId); }
  peerState(id) {
    const p = this.peers.get(String(id));
    if (!p) return 'offline';
    if (p.relay) return 'relay';
    return p.state;
  }
  directCount() {
    let n = 0;
    for (const p of this.peers.values()) if (p.state === 'open' && !p.relay) n++;
    return n;
  }
  relayCount() {
    let n = 0;
    for (const p of this.peers.values()) if (p.relay) n++;
    return n;
  }
  get readyCount() { return this.directCount() + this.relayCount(); }
  isReady(id) {
    const s = this.peerState(id);
    return s === 'open' || s === 'relay';
  }

  destroy() {
    clearInterval(this._timer);
    this.leaveRoom(true);
  }

  setSelfId(id) {
    this.selfId = String(id || '');
  }
  setSelfName(name) {
    this.selfName = String(name || '');
    if (this.selfId) this.peerNames[this.selfId] = this.selfName;
  }
  setPeerName(id, name) {
    if (id && name) this.peerNames[String(id)] = String(name);
  }
  peerName(id, fallback) {
    return this.peerNames[String(id)] || String(fallback || id || '玩家');
  }

  _sendSignal(to, data) {
    if (!this.net || !to) return;
    const payload = Object.assign({ app: APP, from: this.selfId, src: this.selfId, nick: this.selfName, room: this.room, host: this.host }, data);
    if (data && data.host) payload.host = data.host;
    this.net.send({ t: 'signal', to: String(to), from: this.selfId, data: payload });
  }

  createRoom() {
    if (!this.selfId) { this._status('尚未连上服务器，无法建房'); return ''; }
    this._closeAllPeers();
    this.role = 'host';
    this.room = randRoom();
    this.host = this.selfId;
    this.members = [this.selfId];
    this.invites = [];
    this.startCfg = null;
    this.playing = false;
    this.startAcks.clear();
    this._startRetryT = 0;
    this._emitRoom();
    this._status('房间 ' + this.room + ' 已创建，邀请好友即可开打');
    return this.room;
  }

  invite(peerId) {
    if (!this.isHost || !peerId || peerId === this.selfId) return;
    if (this.members.length >= MAX_GUESTS + 1) { this._status('最多 4 人联机'); return; }
    if (this.members.includes(String(peerId))) return;
    this._sendSignal(peerId, {
      k: 'invite', room: this.room, host: this.selfId,
      zoneId: this.startCfg ? this.startCfg.zoneId : '',
      modeId: this.startCfg ? this.startCfg.modeId : '',
    });
    this._status('已发送邀请 → ' + this.peerName(peerId));
  }

  acceptInvite(inv) {
    if (!inv || !inv.host) return;
    this._closeAllPeers();
    this.role = 'guest';
    this.room = inv.room || '';
    this.host = String(inv.host);
    this.members = [this.host, this.selfId];
    this.invites = this.invites.filter((x) => x !== inv);
    this.startCfg = null;
    this.playing = false;
    this._sendSignal(this.host, { k: 'accept', room: this.room, guest: this.selfId });
    this._emitRoom();
    this._status('已接受邀请，等待房主直连…');
    if (this.hooks.onInviteResolved) this.hooks.onInviteResolved(inv);
  }

  declineInvite(inv) {
    if (!inv || !inv.host) return;
    this.invites = this.invites.filter((x) => x !== inv);
    this._sendSignal(inv.host, { k: 'decline', host: this.selfId });
    this._emitRoom();
    if (this.hooks.onInviteResolved) this.hooks.onInviteResolved(inv);
  }

  startGame(cfg) {
    if (!this.isHost) return 0;
    this.startCfg = Object.assign({}, cfg || {});
    this.startAcks.clear();
    this._startRetryT = 0;
    const sent = this._sendStart();
    this.playing = true;
    return sent;
  }

  _sendStart() {
    if (!this.isHost || !this.startCfg) return 0;
    const payload = { k: 'start', cfg: this.startCfg, members: this.members.slice() };
    let sent = 0;
    for (const id of this.guestIds) {
      if (this.startAcks.has(String(id))) continue;
      console.info('[lost-coop] send start →', id, 'state', this.peerState(id));
      if (this._sendCtl(id, payload)) sent++;
    }
    return sent;
  }

  leaveRoom(silent) {
    if (this.inRoom && !silent) {
      if (this.isGuest) this._sendSignal(this.host, { k: 'leave', room: this.room, from: this.selfId });
      else for (const id of this.guestIds) this._sendCtl(id, { k: 'leave', from: this.selfId, byHost: true });
    }
    this.role = 'none';
    this.room = '';
    this.host = '';
    this.members = [];
    this.playing = false;
    this.startCfg = null;
    this.startAcks.clear();
    this._startRetryT = 0;
    this._closeAllPeers();
    this._emitRoom();
  }

  _emitRoom() {
    if (this.hooks.onRoom) this.hooks.onRoom(this);
  }

  _status(text) {
    if (this.hooks.onStatus) this.hooks.onStatus(text);
  }

  // -------------------------------------------------------------------------
  // 信令：全部走既有 wss signal 透传，服务端不解析 data
  // -------------------------------------------------------------------------
  _onSignal(msg) {
    const d = msg && msg.data;
    if (!d || d.app !== APP) return;
    const from = String(msg.from || d.from || '');
    const src = String(d.src || from || '');
    if (src && d.nick) this.peerNames[src] = String(d.nick);
    if (this.selfId && src === this.selfId) return;

    switch (d.k) {
      case 'invite': {
        if (this.inRoom) return;
        const inv = { host: String(d.host || src), hostName: String(d.nick || ''), room: String(d.room || ''), zoneId: d.zoneId, modeId: d.modeId };
        this.invites = this.invites.filter((x) => x.host !== inv.host);
        this.invites.push(inv);
        if (this.hooks.onInvite) this.hooks.onInvite(inv);
        this._emitRoom();
        break;
      }
      case 'accept': {
        if (!this.isHost || d.room !== this.room) return;
        const guest = String(d.guest || src);
        if (!this.members.includes(guest)) this.members.push(guest);
        this._ensurePeer(guest, true);
        this._emitRoom();
        this._status('玩家 ' + this.peerName(guest) + ' 加入，正在直连…');
        break;
      }
      case 'decline':
        if (this.isHost) this._status('对方拒绝了邀请');
        break;
      case 'rtc': {
        if (!this.inRoom) return;
        if (this.isHost && d.to && d.to !== this.selfId) return;
        const peerId = this.isHost ? src : this.host;
        if (d.to && d.to !== this.selfId) return;
        const existing = this.peers.get(peerId);
        if (existing && existing.relay) return;
        this._handleRtc(peerId, d);
        break;
      }
      case 'leave': {
        const who = src;
        if (this.isHost && d.byHost) return;
        this._removeMember(who);
        break;
      }
      case 'ctl': {
        if (!this.inRoom) return;
        const m = d.msg;
        if (!m) return;
        const src = String(d.src || d.from || from || '');
        if (this.isGuest && src !== this.host && d.host !== this.host) return;
        if (this.isHost && m.k === 'start') return;
        if (m.k === 'start' || m.k === 'startAck') console.info('[lost-coop] recv ctl', m.k, 'from', src, 'host', this.host);
        this._onCtl(src, m);
        break;
      }
      case 'fast': {
        if (!this.inRoom || !d.msg) return;
        const src = String(d.src || d.from || from || '');
        if (this.isGuest && src !== this.host && d.host !== this.host) return;
        if (this.isHost && !this.members.includes(src) && !this.members.includes(String(from))) return;
        if (this.hooks.onFast) this.hooks.onFast(src, d.msg);
        break;
      }
    }
  }

  // 每 peer 串行执行 SDP/ICE，杜绝并发 setLocalDescription 引发的状态冲突
  _enqueue(p, fn) {
    p.q = (p.q || Promise.resolve()).then(fn, fn);
    return p.q;
  }

  _pcUsable(p) {
    return !!(p && !p.relay && p.pc && p.pc.signalingState !== 'closed' && p.pc.connectionState !== 'closed');
  }

  _handleRtc(peerId, d) {
    // 统一由房主发 offer，客机只创建 pc 等待远端 offer 并回 answer，避免双方同时 offer 触发 glare
    const p = this._ensurePeer(peerId, false);
    if (!p) return;
    this._enqueue(p, async () => {
      const pc = p.pc;
      if (!this._pcUsable(p)) return;
      try {
        if (d.sdp) {
          if (d.sdp.type === 'offer') {
            if (this.isHost || pc.signalingState !== 'stable') return;
            await pc.setRemoteDescription(d.sdp);
            if (!this._pcUsable(p)) return;
            p.remoteDesc = true;
            this._flushIce(p);
            const ans = await pc.createAnswer();
            if (!this._pcUsable(p)) return;
            await pc.setLocalDescription(ans);
            this._sendSignal(peerId, { k: 'rtc', to: peerId, sdp: pc.localDescription });
          } else if (d.sdp.type === 'answer') {
            if (p.remoteDesc || pc.signalingState !== 'have-local-offer') return;
            await pc.setRemoteDescription(d.sdp);
            if (!this._pcUsable(p)) return;
            p.remoteDesc = true;
            this._flushIce(p);
          }
        } else if (d.ice) {
          if (p.remoteDesc) await pc.addIceCandidate(d.ice).catch(() => {});
          else p.earlyIce.push(d.ice);
        }
      } catch (e) {
        console.warn('[lost-coop] 信令处理失败:', e && e.message);
        this._enableRelay(peerId, p, 'SDP 协商失败');
      }
    });
  }

  _flushIce(p) {
    if (!this._pcUsable(p)) { p.earlyIce.length = 0; return; }
    for (const c of p.earlyIce) p.pc.addIceCandidate(c).catch(() => {});
    p.earlyIce.length = 0;
  }

  // -------------------------------------------------------------------------
  // WebRTC DataChannel：ctl 可靠、fast 无序不重传
  // -------------------------------------------------------------------------
  _ensurePeer(peerId, offer) {
    let p = this.peers.get(peerId);
    if (p && (p.pc || p.relay)) return p;
    if (typeof RTCPeerConnection === 'undefined') {
      this._enableRelay(peerId, p, '（浏览器不支持 WebRTC）');
      return null;
    }
    p = {
      id: peerId, pc: null, fast: null, ctl: null, relay: false,
      state: 'connecting', sentOffer: !!offer, remoteDesc: false,
      earlyIce: [], gathered: [], timer: null, q: Promise.resolve(),
    };
    this.peers.set(peerId, p);
    const pc = new RTCPeerConnection({ iceServers: [{ urls: STUN }] });
    p.pc = pc;

    pc.onicecandidate = (e) => {
      if (p.relay || pc.signalingState === 'closed') return;
      if (!e.candidate || !e.candidate.candidate) return;
      const cand = e.candidate.toJSON ? e.candidate.toJSON() : e.candidate;
      p.gathered.push(cand);
      this._sendSignal(peerId, { k: 'rtc', to: peerId, ice: cand });
    };
    pc.onconnectionstatechange = () => {
      if (p.relay) return;
      const s = pc.connectionState;
      if (s === 'connected') {
        p.state = 'open';
        this._status('直连成功 → ' + peerId);
        this._emitRoom();
        if (this.hooks.onPeerState) this.hooks.onPeerState(peerId, 'open');
      } else if (s === 'failed' || s === 'disconnected') {
        this._enableRelay(peerId, p, '直连失败');
      }
    };

    const bindFast = (dc) => {
      p.fast = dc;
      dc.onmessage = (e) => {
        try { const m = JSON.parse(e.data); if (this.hooks.onFast) this.hooks.onFast(peerId, m); } catch { /* ignore */ }
      };
    };
    const bindCtl = (dc) => {
      p.ctl = dc;
      dc.onopen = () => this._emitRoom();
      dc.onmessage = (e) => {
        try { const m = JSON.parse(e.data); this._onCtl(peerId, m); } catch { /* ignore */ }
      };
    };
    if (offer) {
      bindFast(pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 }));
      bindCtl(pc.createDataChannel('ctl', { ordered: true }));
    } else {
      pc.ondatachannel = (e) => {
        if (e.channel.label === 'fast') bindFast(e.channel);
        else if (e.channel.label === 'ctl') bindCtl(e.channel);
      };
    }

    p.timer = setTimeout(() => {
      if (p.relay) return;
      if (p.state === 'connecting') this._enableRelay(peerId, p, '直连超时（NAT 打洞未成功）');
    }, OPEN_TIMEOUT);

    if (offer) {
      this._enqueue(p, async () => {
        if (!this._pcUsable(p) || pc.signalingState !== 'stable') return;
        try {
          const ld = await pc.createOffer();
          if (!this._pcUsable(p) || pc.signalingState !== 'stable') return;
          await pc.setLocalDescription(ld);
          if (!this._pcUsable(p)) return;
          this._sendSignal(peerId, { k: 'rtc', to: peerId, sdp: pc.localDescription });
        } catch (e) {
          console.warn('[lost-coop] offer 失败:', e && e.message);
          this._enableRelay(peerId, p, 'SDP 协商失败');
        }
      });
    }
    return p;
  }

  // 握手/直连失败时降级为服务器 signal 透传，无需 TURN 也能打起来
  _enableRelay(peerId, p, reason) {
    p = p || this.peers.get(String(peerId));
    if (!p) {
      p = { id: String(peerId), pc: null, fast: null, ctl: null, relay: false, state: 'connecting', timer: null };
      this.peers.set(String(peerId), p);
    }
    if (p.relay) return;
    clearTimeout(p.timer);
    p.timer = null;
    p.relay = true;
    p.state = 'relay';
    try { if (p.fast) p.fast.close(); } catch { /* ignore */ }
    try { if (p.ctl) p.ctl.close(); } catch { /* ignore */ }
    p.fast = null; p.ctl = null;
    if (p.pc) { try { p.pc.close(); } catch { /* ignore */ } }
    this._status('与 ' + peerId + (reason ? ' ' + reason : '') + '，已切换服务器转发');
    this._emitRoom();
    if (this.hooks.onPeerState) this.hooks.onPeerState(peerId, 'relay');
  }

  _onCtl(from, m) {
    if (!m) return;
    if (m.k === 'startAck') {
      if (this.isHost) this.startAcks.add(String(from));
      return;
    }
    if (m.k === 'start') {
      if (!this.isGuest) return;
      this.startCfg = m.cfg || {};
      this.members = Array.isArray(m.members) && m.members.length ? m.members.slice() : this.members;
      this.playing = true;
      this._emitRoom();
      this._sendCtl(this.host, { k: 'startAck' });
      if (this.hooks.onStart) this.hooks.onStart(this.startCfg, from);
      return;
    }
    if (m.k === 'leave') {
      this._removeMember(String(m.from || from));
      return;
    }
    if (this.hooks.onCtl) this.hooks.onCtl(from, m);
  }

  _removeMember(id) {
    this.members = this.members.filter((x) => x !== id);
    this._closePeer(id);
    this._emitRoom();
    if (this.hooks.onLeave) this.hooks.onLeave(id);
    if (this.isHost) this._status('玩家 ' + id + ' 已离开');
    else if (id === this.host) {
      this._status('房主已离开房间');
      this.leaveRoom(true);
    }
  }

  _closePeer(id) {
    const p = this.peers.get(String(id));
    if (!p) return;
    clearTimeout(p.timer);
    try { if (p.fast) p.fast.close(); } catch { /* ignore */ }
    try { if (p.ctl) p.ctl.close(); } catch { /* ignore */ }
    try { if (p.pc) p.pc.close(); } catch { /* ignore */ }
    this.peers.delete(String(id));
  }

  _closeAllPeers() {
    for (const id of [...this.peers.keys()]) this._closePeer(id);
  }

  _tick() {
    if (!this.selfId && this.net && this.net.selfId) this.setSelfId(this.net.selfId);
    if (!this.inRoom) return;
    // 房主开局后每 2 秒向未回执的客机补发 start，直到全员确认
    if (this.isHost && this.playing && this.startAcks.size < this.guestIds.length) {
      this._startRetryT = (this._startRetryT || 0) + 1;
      if (this._startRetryT >= 2) { this._startRetryT = 0; this._sendStart(); }
    }
    for (const p of this.peers.values()) {
      if (p.relay) continue;
      const s = p.pc ? p.pc.connectionState : 'closed';
      if (p.state === 'open' && s !== 'connected' && s !== 'connecting') {
        this._enableRelay(p.id, p, '直连中断');
      }
    }
  }

  _sendCtl(to, m, viaSignal = true) {
    const p = this.peers.get(String(to));
    if (p && !p.relay && p.ctl && p.ctl.readyState === 'open') {
      try { p.ctl.send(JSON.stringify(m)); return true; } catch { /* fall through */ }
    }
    if (!viaSignal) return false;
    this._sendSignal(to, { k: 'ctl', to: String(to), msg: m });
    return true;
  }

  broadcastCtl(m) {
    for (const id of this.isHost ? this.guestIds : [this.host]) this._sendCtl(id, m);
  }

  // fast 通道未就绪时经 signal 兜底；节流避免 60Hz 输入刷爆服务器
  _sendFastViaSignal(p, to, m) {
    const now = performance.now();
    if (p.lastSigFast && now - p.lastSigFast < 70) return true;
    p.lastSigFast = now;
    this._sendSignal(to, { k: 'fast', to: String(to), msg: m });
    return true;
  }

  sendFast(to, m) {
    const p = this.peers.get(String(to));
    if (!p) return false;
    if (!p.relay && p.fast && p.fast.readyState === 'open') {
      try { p.fast.send(JSON.stringify(m)); return true; } catch { /* fall through */ }
    }
    return this._sendFastViaSignal(p, String(to), m);
  }

  broadcastFast(m) {
    const targets = this.isHost ? this.guestIds : [this.host];
    const s = JSON.stringify(m);
    for (const id of targets) {
      const p = this.peers.get(String(id));
      if (!p) continue;
      let ok = false;
      if (!p.relay && p.fast && p.fast.readyState === 'open') {
        try { p.fast.send(s); ok = true; } catch { /* fall through to signal */ }
      }
      if (!ok) this._sendFastViaSignal(p, String(id), m);
    }
  }
}
