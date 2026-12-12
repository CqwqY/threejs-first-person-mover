// 电动车守卫：F 键优先级（载具 > 玩具）、上车/下车/满员链路、位置配置
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => fs.readFileSync(root + p, 'utf8').replace(/\r\n/g, '\n');
const game = read('src/core/Game.js');
const cfg = read('src/config.js');
const veh = read('src/world/Vehicle.js');
let fail = 0;
const ok = (c, m) => { if (c) console.log('  OK  ' + m); else { console.error('  FAIL ' + m); fail++; } };

console.log('== 电动车 ==');
ok(/VEHICLE_POS: \{ x: -7, z: 144 \}/.test(cfg), '停放点配置');
ok(/VEHICLE_PROXIMITY: 2\.6/.test(cfg), '上车距离 2.6m');
ok(/VEHICLE_MODEL: '\/models\/scooter\.glb'/.test(cfg), '模型文件');
ok(fs.existsSync(root + 'public/models/scooter.glb'), 'scooter.glb 存在');
ok(/group\.userData\.noCull = true/.test(veh), '动态体不参与背面剔除（避免消失）');
ok(/instantiate\(Config\.VEHICLE_MODEL\)/.test(veh) && /group\.add\(holder\)/.test(veh), '异步加载并挂到 group');

// F 优先级：载具必须在 toys 之前（否则车旁的消火栓/监控抢走 F）
const block = game.slice(game.indexOf('_interactKey()'), game.indexOf('_keyLabel('));
const iRide = block.indexOf('this.localState.ride');
const iToy = block.indexOf('this.toys.interact()');
const iNearVeh = block.indexOf('this._nearVehicle()', iRide + 1);
ok(iRide >= 0 && iToy >= 0 && iRide < iToy, '坐车上→下车 优先于玩具');
ok(iNearVeh >= 0 && iNearVeh < iToy, '站车边→上车 优先于玩具（车旁有消火栓/监控）');
ok(/if \(this\._nearVehicle\(\)\) \{ this\._toggleVehicle\(\); return; \}/.test(block), '靠近车直接上车并 return');

// 上车按钮点击链路
ok(/el\.addEventListener\('pointerdown'[\s\S]{0,120}this\._toggleVehicle\(\)/.test(game), '上车按钮 pointerdown 直接上车');
ok(/this\._vehHint\.textContent = full \? '已满员' : \('上车'/.test(game), '满员时按钮显示已满员');

if (fail) { console.error('\n探针失败 ' + fail + ' 项'); process.exit(1); }
console.log('\n全部通过');
