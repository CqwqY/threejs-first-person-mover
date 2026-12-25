// 城市建筑编辑器入口。
import { createEditor } from './EditorApp.js';
import { createLoomWeaveBridge } from './LoomWeaveBridge.js';

const app = createEditor();
// 装了 LoomWeave 的预览环境（window.mountLoomWeave 由它的注入脚本提供）才启用桥接；
// 普通浏览器打开编辑器时该函数不存在，桥接直接跳过。
if (app) createLoomWeaveBridge(app);
