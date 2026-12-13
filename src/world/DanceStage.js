// 舞台音游：靠近 zhuqitai 舞台点「跳舞」进入。
// - 双轨下落式：音符从轨道顶落到判定线，按左/右（手机点左右按钮）判定。
// - 玩家程序化编舞：直接改骨骼 quaternion（绕局部轴摆臂/扭腰），跟节拍走；无需新模型。
// - 相机：自动第三人称 + 绕舞台缓慢运镜；退出还原原视角。
// - 手机：进入时给 body 加 dance-active，隐藏摇杆/按钮板等其它 UI。
//
// 静默失效护栏：所有累加字段构造期赋初值；切换路径先加后摘；音频播放失败留提示不空 catch。
import * as THREE from 'three';
import { Config } from '../config.js';

// 歌曲谱面：由 mp3 真实鼓点（onset 检测）生成，音符落在音乐实际节拍上，不是固定网格。
// 加歌 = 在 dance-charts.js 的 DANCE_SONGS 里追加一项（并提供对应 mp3）。
import { DANCE_SONGS as SONGS } from './dance-charts.js';

// 判定窗口（秒）：Good 松一点手机好按，Perfect 紧一点
const HIT_PERFECT = 0.09;
const HIT_GOOD = 0.18;
const FALL_SECONDS = 1.8;   // 音符从顶落到判定线的时长
// zhuqitai 舞台（场景 id=294）：服务端实测中心 (88,-36)，模型 fw=12.52 × fd=52.31（长条！），
// 碰撞体 hz≈26m。旧版写死 radius=9 只覆盖中心一小圈，玩家站到舞台两端（离中心 20m+）时
// isNear 恒 false → 入口「跳舞」按钮永远不出现（手机/电脑都一样），看着就是「跳舞按键失效」。
// 改成按模型实际半尺寸 + 余量的矩形判定，覆盖整个舞台（rotY=π 不影响轴对齐矩形）。
const STAGE = { x: 88, z: -36, halfX: 6.26 + 4, halfZ: 26.16 + 4 };

export function createDanceStage(game) {
  const g = game;
  let song = SONGS[0];
  let playing = false;
  let startTime = 0;
  let score = 0;
  let combo = 0;
  let maxCombo = 0;
  let hits = { perfect: 0, good: 0, miss: 0 };
  let notes = [];          // { t, lane, state:'idle'|'hit'|'miss' }
  let prevThird = false;   // 进入前的视角
  let prevSpeed = 0;       // 进入前的移动速度（退出还原）
  let audio = null;
  let beatCtx = null;
  let beatTimer = null;
  let danceT = 0;
  let ui = null;
  let laneBtns = [];
  let judgeText = '';
  let judgeUntil = 0;

  // 骨骼编舞：拿到本地玩家模型的 SkinnedMesh 骨骼，按索引分配动作（随机命名不可靠，按层级顺序）
  let bones = null;
  let boneRest = null;
  function grabBones() {
    const local = g.playerManager && g.playerManager.getLocalPlayer();
    const model = local && local.model;
    if (!model) return false;
    const found = [];
    model.traverse((o) => {
      if (o.isSkinnedMesh && o.skeleton && o.skeleton.bones) {
        for (const b of o.skeleton.bones) if (!found.includes(b)) found.push(b);
      }
    });
    if (!found.length) return false;
    bones = found;
    boneRest = bones.map((b) => b.quaternion.clone());
    return true;
  }

  // 每帧骨骼摆动：手臂左右挥 + 躯干随拍扭。索引按 GLB joints 顺序（0 根、1 躯干、2/3 双臂、4/5 小臂…）
  function animateBones(dt, beatPhase) {
    if (!bones) return;
    const sw = Math.sin(beatPhase * Math.PI * 2) * 0.55;
    const sw2 = Math.cos(beatPhase * Math.PI * 2) * 0.32;
    for (let i = 0; i < bones.length; i++) {
      const rest = boneRest[i];
      const b = bones[i];
      if (!rest) continue;
      if (i === 1) { // 躯干扭腰
        b.quaternion.copy(rest).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), sw2 * 0.5));
      } else if (i === 2 || i === 3) { // 左右大臂：反相上下挥
        const sign = i === 2 ? 1 : -1;
        b.quaternion.copy(rest).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), sign * sw));
      } else if (i === 4 || i === 5) { // 小臂跟随
        b.quaternion.copy(rest).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), sw * 0.6));
      } else if (i > 5) { // 腿/头：轻微跟拍
        b.quaternion.copy(rest).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), sw2 * 0.15));
      }
    }
  }

  function restoreBones() {
    if (!bones) return;
    bones.forEach((b, i) => { if (boneRest[i]) b.quaternion.copy(boneRest[i]); });
    bones = null;
    boneRest = null;
  }

  // ---- WebAudio 合成节拍（占位曲）：每拍一个短音，左右轨音高不同 ----
  function ensureBeatCtx() {
    if (beatCtx) return beatCtx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    beatCtx = new AC();
    return beatCtx;
  }
  function playTick(lane) {
    if (song.src || !beatCtx || beatCtx.state === 'closed') return;
    const t = beatCtx.currentTime;
    const osc = beatCtx.createOscillator();
    const gain = beatCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = lane === 0 ? 330 : 440;
    gain.gain.setValueAtTime(0.12, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    osc.connect(gain).connect(beatCtx.destination);
    osc.start(t);
    osc.stop(t + 0.13);
  }

  // ---- UI ----
  function buildUI() {
    if (ui) return;
    const root = document.createElement('div');
    root.className = 'dance-ui';
    // ⚠ z-index 必须压过所有游戏 HUD：右上角对战按钮/状态条 z-index≈9400~9800、FPS 角标 11000。
    //   之前用 80，退出按钮(top:16px;right:18px)被它们盖住 → 手机上点「退出」没反应。
    //   pointer-events:auto：整层接管触点，既保证退出/左右钮一定收得到，又防止点击穿透到 canvas
    //   触发 requestPointerLock（锁定后指针事件全归 canvas，音游按钮会全部失灵）。
    root.style.cssText = 'position:fixed;inset:0;z-index:12000;pointer-events:auto;display:none;'
      + 'font-family:var(--font-sans,sans-serif);';
    root.innerHTML = `
      <div class="dance-top" style="position:absolute;top:16px;left:50%;transform:translateX(-50%);text-align:center;color:#fff;text-shadow:0 2px 8px #000">
        <div class="dance-title" style="font-size:18px;font-weight:700"></div>
        <div class="dance-score" style="font-size:14px;opacity:.9"></div>
      </div>
      <div class="dance-lanes" style="position:absolute;left:50%;top:0;transform:translateX(-50%);width:min(42vw,320px);height:100%;display:flex;gap:14px">
        <div class="dance-lane" data-lane="0" style="position:relative;flex:1;border-left:1px solid rgba(255,255,255,.25);border-right:1px solid rgba(255,255,255,.25)"></div>
        <div class="dance-lane" data-lane="1" style="position:relative;flex:1;border-left:1px solid rgba(255,255,255,.25);border-right:1px solid rgba(255,255,255,.25)"></div>
        <div class="dance-judge-line" style="position:absolute;bottom:118px;left:0;right:0;height:3px;background:rgba(255,255,255,.75);box-shadow:0 0 12px #6cf"></div>
        <div class="dance-ring" data-lane="0" style="position:absolute;bottom:110px;left:25%;width:54px;height:54px;margin-left:-27px;border-radius:50%;border:3px solid #ffe08a;opacity:0;pointer-events:none"></div>
        <div class="dance-ring" data-lane="1" style="position:absolute;bottom:110px;left:75%;width:54px;height:54px;margin-left:-27px;border-radius:50%;border:3px solid #ffe08a;opacity:0;pointer-events:none"></div>
      </div>
      <div class="dance-judge" style="position:absolute;bottom:170px;left:50%;transform:translateX(-50%);font-size:26px;font-weight:800;color:#ffe08a;text-shadow:0 2px 10px #000;opacity:0"></div>
      <div class="dance-btns" style="position:absolute;bottom:26px;left:0;right:0;display:flex;justify-content:space-between;padding:0 8vw">
        <div class="dance-btn" data-lane="0" style="pointer-events:auto;width:88px;height:88px;border-radius:50%;background:rgba(80,160,255,.35);border:2px solid #8cf;color:#fff;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:700;touch-action:none;user-select:none">左</div>
        <div class="dance-btn" data-lane="1" style="pointer-events:auto;width:88px;height:88px;border-radius:50%;background:rgba(255,140,120,.35);border:2px solid #fca;color:#fff;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:700;touch-action:none;user-select:none">右</div>
      </div>
      <div class="dance-exit" style="position:absolute;top:16px;right:18px;pointer-events:auto;padding:8px 14px;background:rgba(0,0,0,.45);border:1px solid #fff6;border-radius:8px;color:#fff;font-size:13px;touch-action:none;user-select:none">退出 (Esc)</div>
      <div class="dance-songs" style="position:absolute;top:60px;left:50%;transform:translateX(-50%);display:flex;gap:8px;pointer-events:auto"></div>
    `;
    // 轨道/按钮命中闪光：动画结束自动移除类，不残留样式
    const style = document.createElement('style');
    style.textContent = `
      .dance-lane.flash-perfect,.dance-btn.flash-perfect{animation:danceFlashP .34s ease-out}
      .dance-lane.flash-good,.dance-btn.flash-good{animation:danceFlashG .34s ease-out}
      @keyframes danceFlashP{0%{background:rgba(255,230,120,.85);box-shadow:0 0 44px rgba(255,230,120,1);filter:brightness(2)}70%{background:rgba(255,230,120,.45);box-shadow:0 0 24px rgba(255,230,120,.7)}100%{background:transparent;box-shadow:none;filter:none}}
      @keyframes danceFlashG{0%{background:rgba(140,220,255,.75);box-shadow:0 0 36px rgba(140,220,255,1);filter:brightness(1.8)}70%{background:rgba(140,220,255,.35);box-shadow:0 0 18px rgba(140,220,255,.6)}100%{background:transparent;box-shadow:none;filter:none}}
      /* 判定线光圈：命中时从白线处扩散。Perfect 金色、Good 蓝色。scale+opacity 动画自动淡出。 */
      .dance-ring.ring-perfect{animation:danceRingP .42s ease-out}
      .dance-ring.ring-good{animation:danceRingG .42s ease-out}
      @keyframes danceRingP{0%{opacity:1;transform:scale(.35);border-color:#ffe08a;box-shadow:0 0 30px #ffe08a,inset 0 0 18px #ffe08a}100%{opacity:0;transform:scale(1.9);border-color:#ffe08a;box-shadow:0 0 0 #ffe08a}}
      @keyframes danceRingG{0%{opacity:.95;transform:scale(.35);border-color:#8dcbff;box-shadow:0 0 24px #8dcbff,inset 0 0 14px #8dcbff}100%{opacity:0;transform:scale(1.7);border-color:#8dcbff;box-shadow:0 0 0 #8dcbff}}
    `;
    root.appendChild(style);
    document.body.appendChild(root);
    const lanes = [...root.querySelectorAll('.dance-lane')];
    const noteEls = [];
    for (let lane = 0; lane < 2; lane++) {
      const arr = [];
      for (let i = 0; i < 40; i++) {
        const el = document.createElement('div');
        el.style.cssText = 'position:absolute;left:12%;right:12%;height:18px;border-radius:4px;display:none;'
          + (lane === 0 ? 'background:#5af;box-shadow:0 0 10px #5af' : 'background:#f95;box-shadow:0 0 10px #f95');
        lanes[lane].appendChild(el);
        arr.push(el);
      }
      noteEls.push(arr);
    }
    const songBox = root.querySelector('.dance-songs');
    SONGS.forEach((s, idx) => {
      const b = document.createElement('div');
      b.textContent = s.name;
      b.style.cssText = 'padding:5px 10px;border-radius:6px;font-size:12px;color:#fff;cursor:pointer;'
        + (idx === 0 ? 'background:rgba(120,220,160,.45);border:1px solid #8f8' : 'background:rgba(0,0,0,.4);border:1px solid #fff6');
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        selectSong(idx);
      });
      songBox.appendChild(b);
    });
    laneBtns = [...root.querySelectorAll('.dance-btn')];
    for (const btn of laneBtns) {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        press(parseInt(btn.dataset.lane, 10));
      });
    }
    // 轨道本身也能点（整条左/右轨道都是判定区，不只是底部圆按钮）
    for (const lane of lanes) {
      lane.style.pointerEvents = 'auto';
      lane.style.touchAction = 'none';
      lane.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        press(parseInt(lane.dataset.lane, 10));
      });
    }
    root.querySelector('.dance-exit').addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      stop();
    });
    // ⚠⚠ ui 必须一次性整体赋值：之前在这里先写 ui.judgeLine=/ui.lanesEl=（ui 还 null）
    //   抛 TypeError: Cannot set properties of null → start() 崩在 buildUI，入口按钮点了没反应。
    ui = { root, noteEls, title: root.querySelector('.dance-title'),
      score: root.querySelector('.dance-score'), judge: root.querySelector('.dance-judge'), songBox,
      judgeLine: root.querySelector('.dance-judge-line'),
      lanesEl: root.querySelector('.dance-lanes') };
  }

  function selectSong(idx) {
    song = SONGS[idx] || SONGS[0];
    [...ui.songBox.children].forEach((b, i) => {
      b.style.background = i === idx ? 'rgba(120,220,160,.45)' : 'rgba(0,0,0,.4)';
      b.style.borderColor = i === idx ? '#8f8' : '#fff6';
    });
    if (playing) start(true); // 切歌立即重开；force 绕过幂等守卫
  }

  // 按下瞬间就给反馈（不管有没有判定到音符）：轨道+按钮立即亮，这是音游最基本的响应感。
  // 之前只有命中才亮 → 手机上判定线偏了根本打不中，按下去完全没反应，像卡死。
  function press(lane) {
    flashLane(lane, false);
    playTick(lane);
    hit(lane);
  }

  // ---- 判定 ----
  function hit(lane) {
    if (!playing) return;
    const now = (performance.now() - startTime) / 1000;
    let best = null;
    let bestErr = Infinity;
    for (const n of notes) {
      if (n.lane !== lane || n.state !== 'idle') continue;
      const err = Math.abs(n.t - now);
      if (err < bestErr) { bestErr = err; best = n; }
    }
    if (!best || bestErr > HIT_GOOD) return; // 空按不罚
    best.state = 'hit';
    if (bestErr <= HIT_PERFECT) { hits.perfect++; score += 100 + combo * 2; judgeText = 'PERFECT'; }
    else { hits.good++; score += 50 + combo; judgeText = 'GOOD'; }
    combo++;
    maxCombo = Math.max(maxCombo, combo);
    judgeUntil = performance.now() + 500;
    flashLane(lane, bestErr <= HIT_PERFECT); // 命中再闪一次金色，覆盖 press 的普通闪光
    refreshScore();
  }

  // 命中反馈：判定线光圈从白线处扩散 + 对应轨道整条/按钮亮起，再淡出。
  // CSS 动画类，重放时先移除再强制 reflow。
  function flashLane(lane, perfect) {
    if (!ui) return;
    const laneEl = ui.root.querySelector(`.dance-lane[data-lane="${lane}"]`);
    const btn = laneBtns[lane];
    const ring = ui.root.querySelector(`.dance-ring[data-lane="${lane}"]`);
    const cls = perfect ? 'flash-perfect' : 'flash-good';
    const ringCls = perfect ? 'ring-perfect' : 'ring-good';
    for (const [el, c] of [[laneEl, cls], [btn, cls], [ring, ringCls]]) {
      if (!el) continue;
      el.classList.remove('flash-perfect', 'flash-good', 'ring-perfect', 'ring-good');
      void el.offsetWidth; // 强制 reflow，保证连续命中也能重放动画
      el.classList.add(c);
    }
  }

  function refreshScore() {
    if (!ui) return;
    ui.score.textContent = `分数 ${score}   连击 ${combo}   P${hits.perfect} G${hits.good} M${hits.miss}`;
    ui.judge.textContent = judgeText;
    ui.judge.style.opacity = judgeUntil > performance.now() ? '1' : '0';
  }

  // ---- 开/停 ----
  // force=true 供切歌重开：playing 已为 true，绕过幂等守卫，但保留最初 prevThird / 还原骨骼。
  function start(force) {
    // 幂等守卫：pointerdown + click 兜底可能同一手势触发两次，重复启动会重置分数/双份音乐。
    if (playing && !force) return;
    const restarting = !!force && playing;
    buildUI();
    stopAudio();
    if (restarting) restoreBones(); // 切歌先把上一次的骨骼姿态还原，重抓时 rest 才正确
    // 清掉残留输入：进入音游前若按着 WASD/摇杆，不清会让角色在音游里继续滑行
    if (g.input && g.input.clearKeys) g.input.clearKeys();
    if (g.input && g.input.setJoystick) g.input.setJoystick(0, 0);
    // ⚠ 若玩家点过画布，指针处于锁定态 → 所有点击都归 canvas，音游按钮收不到（「点不动」真凶之一）。
    //   进入音游必须解锁；退出后玩家再点画布会自动重新锁定，无需主动恢复。
    if (document.exitPointerLock && document.pointerLockElement) document.exitPointerLock();
    if (!restarting) prevThird = !!g.thirdPerson; // 切歌不覆盖最初视角，退出才能回原样
    g.thirdPerson = true;
    if (g.playerManager && g.playerManager.setLocalVisible) g.playerManager.setLocalVisible(true);
    document.body.classList.add('dance-active');
    ui.root.style.display = 'block';
    ui.title.textContent = song.name + ' · ' + song.bpm + ' BPM';
    score = 0; combo = 0; maxCombo = 0;
    hits = { perfect: 0, good: 0, miss: 0 };
    judgeText = ''; judgeUntil = 0;
    const spb = 60 / song.bpm;
    // ⚠⚠ dance-charts.js 的 beats 已经是「秒」（由 mp3 真实 onset 检测生成），
    //   绝不能再乘 spb —— 那会把每个音符提前到 0.2~0.6s，判定线与音乐全错位、打不到。
    notes = song.beats.map(([sec, lane]) => ({ t: sec, lane, state: 'idle', el: null }));
    // 切歌清掉上一首残留在屏幕上的音符（update 首帧会重新按新 notes 摆位，但先清干净更稳）
    for (const arr of ui.noteEls) for (const el of arr) el.style.display = 'none';
    update._lastBeat = -1;
    danceT = 0;
    startAudio();
    startTime = performance.now();
    playing = true;
    grabBones();
    refreshScore();
    g._toast('跳舞开始：' + song.name + ' · 音符到白线时按左/右');
  }

  function stop() {
    if (!playing && !ui) return;
    playing = false;
    stopAudio();
    restoreBones();
    document.body.classList.remove('dance-active');
    if (ui) {
      ui.root.style.display = 'none';
      for (const arr of ui.noteEls) for (const el of arr) el.style.display = 'none';
    }
    if (g.thirdPerson !== prevThird) {
      g.thirdPerson = prevThird;
      if (g.playerManager && g.playerManager.setLocalVisible) g.playerManager.setLocalVisible(prevThird);
    }
    if (g.localPlayer && g.localPlayer.physics) {
      g.localPlayer.physics.velocity.set(0, 0, 0);
    }
  }

  function startAudio() {
    if (song.src) {
      audio = new Audio(song.src);
      audio.volume = 0.6;
      audio.play().catch((e) => g._toast('音乐播放被拦截：' + e.message));
      return;
    }
    beatCtx = ensureBeatCtx();
    if (beatCtx && beatCtx.state === 'suspended') beatCtx.resume().catch(() => {});
  }

  function stopAudio() {
    if (audio) { audio.pause(); audio = null; }
    if (beatTimer) { clearInterval(beatTimer); beatTimer = null; }
  }

  // ---- 每帧 ----
  function update(dt) {
    if (!playing) return;
    const now = (performance.now() - startTime) / 1000;
    const spb = 60 / song.bpm;
    // 自动节拍音（无 src 时）：按拍号触发
    if (!song.src) {
      const beatIdx = Math.floor(now / spb);
      if (beatIdx !== update._lastBeat) {
        update._lastBeat = beatIdx;
        // 用最近一拍的音符轨道决定音高；没有音符也敲一下保持节拍
        const n = notes.find((x) => Math.abs(x.t - beatIdx * spb) < 0.05);
        playTick(n ? n.lane : 0);
      }
    }
    // 音符下落 + MISS
    // ⚠ 判定线位置从实际 DOM 量，不再写死 H-118：手机浏览器地址栏/安全区会改可视高度，
    //   写死会让音符判定线与白线错位（用户看到的「判定线不对齐」）。
    let judgeY = (ui.root.clientHeight || window.innerHeight) - 118;
    if (ui.judgeLine && ui.lanesEl) {
      const lr = ui.judgeLine.getBoundingClientRect();
      const laneRect = ui.lanesEl.getBoundingClientRect();
      judgeY = lr.top + lr.height / 2 - laneRect.top - 9; // 减去音符半高，让音符中心压线
    }
    const topY = 46;
    for (let li = 0; li < 2; li++) {
      const pool = ui.noteEls[li];
      let pi = 0;
      for (const n of notes) {
        if (n.lane !== li || n.state !== 'idle') continue;
        const remain = n.t - now;
        if (remain < -HIT_GOOD) { n.state = 'miss'; hits.miss++; combo = 0; refreshScore(); continue; }
        if (remain > FALL_SECONDS) continue;
        if (pi >= pool.length) break;
        const el = pool[pi++];
        const y = judgeY - (remain / FALL_SECONDS) * (judgeY - topY);
        el.style.display = 'block';
        el.style.top = y + 'px';
      }
      for (; pi < pool.length; pi++) pool[pi].style.display = 'none';
    }
    // 编舞跟拍（applyCamera 里还会再摆一次：tickPlayerModels 的 Idle 动画在 update 之后跑，
    //   会把这里的骨骼覆盖掉；applyCamera 在它之后执行，重摆一次才能让编舞真正生效）。
    danceT += dt;
    animateBones(dt, now / spb);
    refreshScore();
    // 结束：最后音符时间 + 1s
    const last = notes.length ? notes[notes.length - 1].t : 0;
    if (now > last + 1.2) finish();
  }
  update._lastBeat = -1;

  function finish() {
    playing = false;
    stopAudio();
    const acc = hits.perfect + hits.good + hits.miss > 0
      ? Math.round((hits.perfect + hits.good * 0.5) / (hits.perfect + hits.good + hits.miss) * 100) : 0;
    g._toast(`跳舞结束：${score} 分 · 最高连击 ${maxCombo} · 准确率 ${acc}%`);
    restoreBones();
    document.body.classList.remove('dance-active');
    if (ui) {
      ui.root.style.display = 'none';
      for (const arr of ui.noteEls) for (const el of arr) el.style.display = 'none';
    }
    if (g.thirdPerson !== prevThird) {
      g.thirdPerson = prevThird;
      if (g.playerManager && g.playerManager.setLocalVisible) g.playerManager.setLocalVisible(prevThird);
    }
  }

  // 靠近舞台判定：按 zhuqitai 模型实际尺寸的矩形范围（半宽 6.26+4、半深 26.16+4），
  // 覆盖整条 52m 长的舞台；旧的 9m 圆形半径只盖中心，站舞台两端触发不到。
  function isNear(x, z) {
    return Math.abs(x - STAGE.x) <= STAGE.halfX && Math.abs(z - STAGE.z) <= STAGE.halfZ;
  }

  // 运镜：进入后由 Game 的相机分支调用，绕舞台缓慢环绕并略微俯拍
  function applyCamera(cam, dt) {
    if (!playing) return false;
    const s = g.localState;
    const t = (performance.now() - startTime) / 1000;
    const angle = t * 0.35; // 慢速环绕
    const dist = 6.5;
    // ⚠ 音游走这个相机分支时 Game 跳过了 _thirdPerson（那里才把本地模型摆到 s.x/s.y/s.z）。
    //   第一人称时模型 visible=false 且停在旧位置 → 不在这里同步，相机就会对着空地转，看不到自己。
    const local = g.playerManager && g.playerManager.getLocalPlayer && g.playerManager.getLocalPlayer();
    if (local && local.model) {
      const size = (g.localPlayer && g.localPlayer.physics && g.localPlayer.physics.sizeScale) || 1;
      local.model.position.set(s.x, s.y - Config.PLAYER_HEIGHT * size, s.z);
      local.model.rotation.set(0, s.yaw, 0);
      local.model.visible = true;
      // tickPlayerModels 的 Idle 动画每帧会覆盖骨骼；这里在其之后重摆编舞，玩家才真的在跳。
      animateBones(dt, t / (60 / song.bpm));
    }
    cam.position.set(
      s.x + Math.sin(angle) * dist,
      s.y + 1.6 + Math.sin(t * 0.7) * 0.3,
      s.z + Math.cos(angle) * dist,
    );
    cam.lookAt(s.x, s.y + 0.7, s.z);
    return true;
  }

  function onKey(e) {
    if (!playing) return false;
    if (e.code === 'Escape') { stop(); return true; }
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') { press(0); return true; }
    if (e.code === 'ArrowRight' || e.code === 'KeyD') { press(1); return true; }
    return true; // 音游中吞掉其它键，避免走动/互动
  }

  return { start, stop, update, isNear, applyCamera, onKey, isPlaying: () => playing, SONGS };
}
