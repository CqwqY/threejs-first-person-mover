# 远端服务部署提示：账号云端存档（/api/lostsave）

对应前端提交 `332f1c8`（`src/lost/LostMode.js`）。本次只提供源文件，不含部署脚本。

## 源文件
- `server-remote/lostsave.js`：自包含模块，复用账号库 `data/accounts.db` 的 `sessions` 表校验 Bearer token，按 `user_id` 隔离保存肉鸽三个存档槽（auto / 1 / 2，整包 JSON + `rev` 修订号后写覆盖，每槽 ≤ 8KB）。
- `server-remote/index.js`：已加三行挂载（import / init / handleRequest）。
- `server-remote/auth.js`、`server-remote/package.json`、`server-remote/ecosystem.config.cjs`：与线上同源的其余服务端源文件。

## 部署到线上 /home/cai/fp-relay
1. 把 `lostsave.js` 放到 `/home/cai/fp-relay`。
2. 若线上 `index.js` 与本仓库版本一致，可直接同步；若线上有额外接口（如 `/api/lost/record`），**不要整体覆盖 `index.js`**，只加下面三行：

```js
import { initLostSave } from './lostsave.js';
const lostSave = initLostSave(AUTH_DB);                    // 放在 const auth = initAuth(AUTH_DB); 之后
if (await lostSave.handleRequest(req, res, url)) return;    // 放在 auth.handleRequest 之后
```

3. 重启：`cd /home/cai/fp-relay && pm2 restart fp-relay`
4. 验证：不带 token 请求 `GET /api/lostsave` 应返回 401；登录后应返回 `{ ok: true, slots, rev }`。

## 说明
- 首次启动会自动在 `data/accounts.db` 建 `lost_save` 表，不影响现有账号、背包或场景数据。
- 多端冲突按 `rev` 后写覆盖；服务端未部署前前端自动用本地缓存，不会报错。
- SSH 隧道若报 `websocket: bad handshake`，重新完成 Cloudflare Access 登录后再连。
