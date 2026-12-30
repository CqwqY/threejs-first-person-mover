// 落失肉鸽「按账号云端存档」独立模块（/api/lostsave）。
// 设计成自包含：复用账号库的 sessions 表校验 Bearer token，不改动原有 auth.js。
// 部署时只需在 HTTP server 里：
//   import { initLostSave } from './lostsave.js';
//   const lostSave = initLostSave(AUTH_DB);
//   if (await lostSave.handleRequest(req, res, url)) return;
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import path from 'node:path';

const BODY_LIMIT = 128 * 1024;
const SLOT_LIMIT = 8192;

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function sendJSON(res, code, obj) {
  try {
    if (res.writableEnded) return;
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  } catch { /* 连接已断开 */ }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > limit) { req.destroy(); reject(new Error('body too large')); }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

export function initLostSave(dbPath) {
  const db = new Database(dbPath || path.join(__dirname, 'data', 'accounts.db'));
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS lost_save(
      user_id INTEGER PRIMARY KEY,
      data TEXT NOT NULL DEFAULT '{}',
      rev INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
  `);
  const stmts = {
    session: db.prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?'),
    get: db.prepare('SELECT data, rev FROM lost_save WHERE user_id = ?'),
    set: db.prepare(`INSERT INTO lost_save(user_id, data, rev, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, rev = excluded.rev, updated_at = excluded.updated_at`),
  };

  function userFromAuth(req) {
    const h = req.headers.authorization || '';
    const tok = typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (!tok) return 0;
    const row = stmts.session.get(sha256(tok));
    if (!row) return 0;
    if (row.expires_at < Date.now()) return 0;
    return row.user_id || 0;
  }

  function parseSlots(txt) {
    if (!txt) return {};
    try { const o = JSON.parse(txt); return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {}; }
    catch { return {}; }
  }

  async function handleRequest(req, res, url) {
    if (url.pathname !== '/api/lostsave') return false;
    const userId = userFromAuth(req);
    if (!userId) { sendJSON(res, 401, { ok: false, error: '未登录或已过期' }); return true; }

    try {
      if (req.method === 'GET') {
        const row = stmts.get.get(userId);
        sendJSON(res, 200, { ok: true, slots: parseSlots(row && row.data), rev: row ? row.rev : 0 });
        return true;
      }
      if (req.method === 'POST') {
        let body;
        try { body = JSON.parse((await readBody(req, BODY_LIMIT)) || '{}'); }
        catch { sendJSON(res, 400, { ok: false, error: 'invalid body' }); return true; }
        if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};

        const row = stmts.get.get(userId) || { rev: 0 };
        const givenRev = Number.isFinite(body.rev) ? Math.max(0, Math.floor(body.rev)) : 0;
        if (givenRev < row.rev) {
          // 客户端手里的版本更旧：回传服务端那份，客户端据此覆盖本地，避免多端互相冲掉
          sendJSON(res, 200, { ok: false, error: 'stale', slots: parseSlots(row.data), rev: row.rev });
          return true;
        }

        const src = (body.slots && typeof body.slots === 'object' && !Array.isArray(body.slots)) ? body.slots : {};
        const slots = {};
        for (const key of ['auto', '1', '2']) {
          const d = src[key];
          if (!d || typeof d !== 'object' || Array.isArray(d)) continue;
          if (d.v !== 1 || typeof d.zoneId !== 'string' || !Number.isFinite(d.waveIdx)) continue;
          const txt = JSON.stringify(d);
          if (txt.length > SLOT_LIMIT) continue;
          slots[key] = JSON.parse(txt);
        }
        const rev = Math.max(row.rev, givenRev) + 1;
        stmts.set.run(userId, JSON.stringify(slots), rev, Date.now());
        sendJSON(res, 200, { ok: true, rev });
        return true;
      }
      sendJSON(res, 405, { ok: false, error: 'method not allowed' });
      return true;
    } catch (e) {
      sendJSON(res, 500, { ok: false, error: '服务器内部错误' });
      return true;
    }
  }

  return { handleRequest };
}
