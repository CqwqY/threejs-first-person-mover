// 实验沙盒 · 反应容器上方 3D 飘字（Sprite + CanvasTexture）
// ---------------------------------------------------------------------------
// 只给「正在反应」或「刚反应完 2 秒」的容器显示，避免常驻 HUD 遮挡视野。
// 内容：反应标题 + 进度百分比 + 现象徽章；暂停时显示「已暂停 · 反应停止」。
import * as THREE from 'three';

const W = 384, H = 96;
const HOLD_AFTER = 2.2; // 反应结束后飘字停留秒数

export class LabFloatText {
  constructor(root) {
    this.root = root;
    this.items = new Map();  // item.id -> { sprite, canvas, ctx, tex, text, hold }
  }

  _make(item) {
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
    const sprite = new THREE.Sprite(mat);
    sprite.renderOrder = 30;
    sprite.scale.set(0.34, 0.085, 1);
    sprite.frustumCulled = false;
    if (this.root) this.root.add(sprite);
    const rec = { sprite, canvas, ctx, tex, text: '', hold: 0 };
    this.items.set(item.id, rec);
    return rec;
  }

  _draw(rec, title, sub, paused) {
    const key = (paused ? 'P|' : '') + title + '|' + sub;
    if (rec.text === key) return;
    rec.text = key;
    const ctx = rec.ctx;
    ctx.clearRect(0, 0, W, H);
    // 圆角底板
    const r = 14;
    ctx.beginPath();
    ctx.moveTo(r, 6); ctx.lineTo(W - r, 6); ctx.quadraticCurveTo(W - 6, 6, W - 6, r);
    ctx.lineTo(W - 6, H - r); ctx.quadraticCurveTo(W - 6, H - 6, W - r, H - 6);
    ctx.lineTo(r, H - 6); ctx.quadraticCurveTo(6, H - 6, 6, H - r);
    ctx.lineTo(6, r); ctx.quadraticCurveTo(6, 6, r, 6); ctx.closePath();
    ctx.fillStyle = paused ? 'rgba(72,52,22,0.90)' : 'rgba(14,22,28,0.88)';
    ctx.fill();
    ctx.strokeStyle = paused ? '#f0b95a' : '#4fd1c5';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = paused ? '#ffd98a' : '#9bf2e7';
    ctx.font = 'bold 25px system-ui, -apple-system, "Microsoft YaHei", sans-serif';
    let t = title || '反应中';
    while (ctx.measureText(t).width > W - 28 && t.length > 4) t = t.slice(0, -2) + '…';
    ctx.fillText(t, W / 2, 36);
    ctx.fillStyle = '#e7edf3';
    ctx.font = '20px system-ui, -apple-system, "Microsoft YaHei", sans-serif';
    let s = sub || '';
    while (ctx.measureText(s).width > W - 28 && s.length > 4) s = s.slice(0, -2) + '…';
    ctx.fillText(s, W / 2, 70);
    rec.tex.needsUpdate = true;
  }

  /** 瞬时反应 / 反应结束：在容器上方飘一条简短结果（停留 HOLD_AFTER 秒） */
  showBrief(item, title, sub, lab) {
    if (!item || !this.root) return;
    const rec = this.items.get(item.id) || this._make(item);
    const anchor = this._anchor(item, lab);
    rec.sprite.position.set(anchor.x, anchor.y + 0.075, anchor.z);
    rec.sprite.visible = true;
    rec.hold = HOLD_AFTER;
    this._draw(rec, title || '反应完成', sub || '', false);
  }

  /** 每帧同步所有反应容器；dt 在暂停时仍传真实 dt（只用于结束后的停留淡出） */
  update(dt, placed, paused, lab) {
    const active = new Set();
    for (const item of placed || []) {
      const r = item.reaction;
      if (!r) continue;
      active.add(item.id);
      const rec = this.items.get(item.id) || this._make(item);
      rec.hold = HOLD_AFTER;
      const anchor = this._anchor(item, lab);
      rec.sprite.position.set(anchor.x, anchor.y + 0.075, anchor.z);
      rec.sprite.visible = true;
      const pct = Math.round((r.progress || 0) * 100);
      const fx = (r.hit && r.hit.rule && Array.isArray(r.hit.rule.fx)) ? r.hit.rule.fx : [];
      const fxTxt = fx.slice(0, 2).map((f) => ({ boom: '爆炸', flash: '强光', sparks: '火星四射', foam: '泡沫溢出', boil: '剧烈放热', heat: '放热', gas: '冒泡', smoke: '烟雾', precipitate: '沉淀', color: '变色' }[f] || f)).join(' · ');
      if (paused) this._draw(rec, '已暂停 · 反应停止', (r.label || '反应中') + ' · ' + pct + '%', true);
      else this._draw(rec, r.label || '反应中', pct + '%' + (fxTxt ? ' · ' + fxTxt : ''), false);
    }
    // 反应结束后再留一会儿，让玩家看到最终现象
    for (const [id, rec] of this.items) {
      if (active.has(id)) continue;
      rec.hold -= dt;
      if (rec.hold <= 0) {
        rec.sprite.visible = false;
        rec.sprite.material.dispose();
        rec.tex.dispose();
        if (rec.sprite.parent) rec.sprite.parent.remove(rec.sprite);
        this.items.delete(id);
      }
    }
  }

  /** 瞬时现象飘字（如焰色反应 / 指示剂变色），不依赖 item.reaction */
  flash(item, title, sub, lab) {
    if (!item || !this.root) return;
    const rec = this.items.get(item.id) || this._make(item);
    rec.hold = 2.6;
    const anchor = this._anchor(item, lab);
    rec.sprite.position.set(anchor.x, anchor.y + 0.075, anchor.z);
    rec.sprite.visible = true;
    this._draw(rec, title, sub, false);
  }

  _anchor(item, lab) {
    const box = lab && typeof lab._containerBox === 'function' ? lab._containerBox(item) : null;
    if (box && !box.isEmpty()) {
      const c = box.getCenter(new THREE.Vector3());
      return { x: c.x, y: box.max.y, z: c.z };
    }
    return { x: item.x || 0, y: (item.y || 0.9) + 0.1, z: item.z || 0 };
  }

  dispose() {
    for (const rec of this.items.values()) {
      rec.sprite.material.dispose();
      rec.tex.dispose();
      if (rec.sprite.parent) rec.sprite.parent.remove(rec.sprite);
    }
    this.items.clear();
  }
}

export default { LabFloatText };
