// 实验沙盒 · 实验室场景（程序化生成，不依赖服务器 glb）
// ---------------------------------------------------------------------------
// 职责：建房间、实验桌、中央岛台、光照，并把仪器模型（lab-glassware.glb / lab-equipment.glb）
//       按名字实例化到指定位置。仪器原点在底部中心，所以放置时 y = 桌面高度即可。
//
// 为什么程序化建房间：lab 地图在服务器 data/scenes/lab.json 里 placed 是空的，
// 没有 glb 可加载。房间尺寸固定，桌面高度固定，搭建工具靠 getTopSurfaceY() 对齐。
//
// 性能约束（本机 GPU 是 GT 640，像素着色是唯一瓶颈，见项目记忆）：
//   - 阴影只给一盏主方向光，shadow map 2048（全场唯一一盏投影灯）
//   - 墙面/地面/桌面全部不透明标准材质
//   - 玻璃仪器：KHR_materials_transmission 在加载时一次性降级为普通 transparent（省掉透射离屏 pass），
//     并设 renderOrder=10，避免透明排序把桌面盖住
//
// 单位约定：rotY 全项目单位是「度」（AGENTS.md 静默失效第 9 条），写进 rotation.y 前乘 DEG。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const DEG = Math.PI / 180; // rotY 全项目单位是「度」（AGENTS.md 静默失效第 9 条），写进 rotation.y 前必须乘 DEG
const SHADOW_MAP = 2048;   // 主方向光 shadow map 尺寸（全场唯一一盏投影灯）
const PREVIEW_COLOR = 0x4fd1c5; // 搭建预览的青色（LabBuildTool 也从这里取，保持一处定义）

// 仪器节点名 → 所属 glb 与中文名。名字必须与 glb 里的节点名逐字一致（含 'test_tube rack' 的空格）。
export const LAB_ITEMS = [
  { name: 'beaker_250', label: '烧杯 250mL', category: 'glassware', glb: 'glassware' },
  { name: 'beaker_100', label: '烧杯 100mL', category: 'glassware', glb: 'glassware' },
  { name: 'flask_conical', label: '锥形瓶', category: 'glassware', glb: 'glassware' },
  { name: 'flask_round', label: '圆底烧瓶', category: 'glassware', glb: 'glassware' },
  { name: 'test_tube', label: '试管', category: 'glassware', glb: 'glassware' },
  { name: 'graduated_cylinder', label: '量筒', category: 'glassware', glb: 'glassware' },
  { name: 'glass_rod', label: '玻璃棒', category: 'glassware', glb: 'glassware' },
  { name: 'watch_glass', label: '表面皿', category: 'glassware', glb: 'glassware' },
  { name: 'iron_stand', label: '铁架台', category: 'equipment', glb: 'equipment' },
  { name: 'alcohol_burner', label: '酒精灯', category: 'equipment', glb: 'equipment' },
  { name: 'test_tube rack', label: '试管架', category: 'equipment', glb: 'equipment' },
  { name: 'bunsen_burner', label: '本生灯', category: 'equipment', glb: 'equipment' },
  { name: 'tripod', label: '三脚架', category: 'equipment', glb: 'equipment' },
  { name: 'wire_gauze', label: '石棉网', category: 'equipment', glb: 'equipment' },
];

const ROOM = { w: 12, d: 9, h: 3.2 };
const TABLE_H = 0.85;      // 沿墙实验桌高度
const ISLAND_H = 0.90;     // 中央岛台高度
const ISLAND = { w: 3.0, d: 1.2 };

// 桌面定义：{ x, z, w, d, h, rotY }。放置仪器时按点到矩形的最短距离选最近桌面。
const TABLES = [
  { x: 0, z: 0, w: ISLAND.w, d: ISLAND.d, h: ISLAND_H, rotY: 0, island: true },
  { x: -ROOM.w / 2 + 0.5, z: -2.6, w: 0.8, d: 2.4, h: TABLE_H, rotY: 0 },
  { x: -ROOM.w / 2 + 0.5, z: 1.4, w: 0.8, d: 2.4, h: TABLE_H, rotY: 0 },
  { x: ROOM.w / 2 - 0.5, z: 0, w: 0.8, d: 2.4, h: TABLE_H, rotY: 0 },
];

function std(color, opts = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.0, ...opts });
}

/** 取一个 box mesh，位置设到几何中心（box 的原点在自身中心） */
function box(w, h, d, mat, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

export class LabScene {
  constructor({ scene, assetBaseUrl = '/modes/' } = {}) {
    this.scene = scene;
    this.assetBaseUrl = assetBaseUrl;
    this.root = null;              // 本场景所有物件的父节点（dispose 时整棵摘掉）
    this.prototypes = { glassware: null, equipment: null };   // glb 原型（按节点名索引）
    this.placed = [];              // [{ id, name, object, preset, x, y, z, rotY }]
    this._nextId = 1;
    this._lodMode = 'high';
    this._loaded = false;
    this._surfaces = [];           // 可放置仪器的桌面网格（射线检测用，build 时填）
    this._itemRoot = null;         // 仪器专用父节点（与房间几何分开，搭建工具删仪器时不误伤房间）
    this._buildPromise = null;     // build() 幂等：重复调用返回同一个 Promise
  }

  /** build() 幂等入口：重复调用不会重复建房间 */
  build() {
    if (!this._buildPromise) {
      this._buildPromise = this._build().catch((e) => {
        this._buildPromise = null; // 失败允许重试，否则一次网络抖动后实验室永远进不去
        throw e;
      });
    }
    return this._buildPromise;
  }

  async _build() {
    if (this.root) return this; // 防御：已建过
    this.root = new THREE.Group();
    this.root.name = 'lab-root';
    this.scene.add(this.root);
    this._buildRoom();
    this._buildLights();

    const counts = await this._loadPrototypes();
    this._placePresets();
    console.log('[LabScene] 实验室已建成，仪器原型', counts);
    return this;
  }

  // 加载两个 glb 并把每个顶层节点存成原型。失败必须出声，不能静默返回空场景。
  async _loadPrototypes() {
    const loader = new GLTFLoader();
    const load = (file) => new Promise((resolve, reject) => {
      loader.load(this.assetBaseUrl + file, resolve, undefined, reject);
    });
    const [g, e] = await Promise.all([
      load('lab-glassware.glb').catch((err) => { console.warn('[LabScene] 玻璃仪器模型加载失败:', err); return null; }),
      load('lab-equipment.glb').catch((err) => { console.warn('[LabScene] 设备模型加载失败:', err); return null; }),
    ]);
    const collect = (gltf, bucket) => {
      if (!gltf || !gltf.scene) return 0;
      // 用 traverse 而不是只看 children：节点挂在哪一层都能取到，不依赖导出时的层级。
      // 多 primitive 的 mesh 会被 GLTFLoader 拆成「同名 Group + 多个同名子 Mesh」，first-wins 即可，
      // 遇到 Group 时优先保留 Group（它才带完整几何）。
      gltf.scene.traverse((o) => {
        if (o === gltf.scene || !o.name) return;
        const prev = bucket[o.name];
        if (!prev || (prev.isMesh && !o.isMesh)) bucket[o.name] = o;
      });
      // 玻璃：KHR_materials_transmission 会被 GLTFLoader 读成 MeshPhysicalMaterial.transmission，
      // 渲染时要额外跑一整趟透射离屏 pass —— GT 640 级 GPU 跑不动。这里在原型上一次性降级：
      // transmission=0 + 普通 transparent，视觉上仍是半透明玻璃，但只剩一趟普通渲染。
      // 注意：必须在克隆之前做：clone() 共享材质引用，但这里改的是材质本体，所有克隆一起受益。
      gltf.scene.traverse((o) => {
        if (!o.isMesh) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m) continue;
          if (typeof m.transmission === 'number' && m.transmission > 0) {
            m.transmission = 0;
            m.transparent = true;
            m.opacity = Math.min(typeof m.opacity === 'number' ? m.opacity : 1, 0.45);
            m.depthWrite = false;
            m.needsUpdate = true;
          }
        }
      });
      return Object.keys(bucket).length;
    };
    const ng = collect(g, this.prototypes.glassware = {});
    const ne = collect(e, this.prototypes.equipment = {});
    this._loaded = true;
    if (ng === 0 && ne === 0) {
      throw new Error('两个仪器模型都没加载到（lab-glassware.glb / lab-equipment.glb）');
    }
    return { glassware: ng, equipment: ne };
  }

  _buildRoom() {
    const R = this.root;
    const hw = ROOM.w / 2, hd = ROOM.d / 2;
    const wallT = 0.15;

    // 地面：做成厚板而不是 Plane，玩家从任何角度看都不会从边缘穿帮
    const floor = box(ROOM.w, 0.1, ROOM.d, std(0xd8d8d4, { roughness: 0.95 }), 0, -0.05, 0);
    floor.name = 'lab-floor';
    floor.castShadow = false;
    R.add(floor);

    // 天花板
    const ceil = box(ROOM.w, 0.12, ROOM.d, std(0xffffff, { roughness: 0.95 }), 0, ROOM.h + 0.06, 0);
    ceil.castShadow = false;
    R.add(ceil);

    // ---- 四面墙 ----
    const wallMat = std(0xe8e4dc);
    const door = { x: 3.2, w: 1.0, h: 2.1 }; // 门洞：北墙（+z）右侧，1.0m x 2.1m
    // 南墙（-z）整面
    R.add(box(ROOM.w, ROOM.h, wallT, wallMat, 0, ROOM.h / 2, -hd - wallT / 2));
    // 北墙（+z）：在门洞处拆成 左段 / 右段 / 门楣 三块，留出真能走过去的洞
    const leftW = door.x - door.w / 2 - (-hw);
    const rightW = hw - (door.x + door.w / 2);
    R.add(box(leftW, ROOM.h, wallT, wallMat, -hw + leftW / 2, ROOM.h / 2, hd + wallT / 2));
    R.add(box(rightW, ROOM.h, wallT, wallMat, door.x + door.w / 2 + rightW / 2, ROOM.h / 2, hd + wallT / 2));
    R.add(box(door.w, ROOM.h - door.h, wallT, wallMat, door.x, door.h + (ROOM.h - door.h) / 2, hd + wallT / 2));
    // 西墙 / 东墙
    R.add(box(wallT, ROOM.h, ROOM.d + wallT * 2, wallMat, -hw - wallT / 2, ROOM.h / 2, 0));
    R.add(box(wallT, ROOM.h, ROOM.d + wallT * 2, wallMat, hw + wallT / 2, ROOM.h / 2, 0));

    // 门框（深色）+ 门板：门板略微缩进洞里，不与墙面 z-fighting
    const frameMat = std(0x3a3a3c, { metalness: 0.3, roughness: 0.6 });
    const fz = hd + wallT / 2;
    R.add(box(0.08, door.h + 0.08, wallT + 0.06, frameMat, door.x - door.w / 2 - 0.04, (door.h + 0.08) / 2, fz));
    R.add(box(0.08, door.h + 0.08, wallT + 0.06, frameMat, door.x + door.w / 2 + 0.04, (door.h + 0.08) / 2, fz));
    R.add(box(door.w + 0.16, 0.08, wallT + 0.06, frameMat, door.x, door.h + 0.04, fz));
    const doorPanel = box(door.w - 0.04, door.h - 0.02, 0.04, std(0x6b4a2b, { roughness: 0.7 }), door.x, door.h / 2, fz);
    doorPanel.name = 'lab-door';
    R.add(doorPanel);

    // 窗：发光面片（不用真透明，省一次离屏渲染）+ 深色窗框。四面墙各一扇，略突出墙面避免 z-fighting
    const winMat = new THREE.MeshBasicMaterial({ color: 0xbfd9ff });
    const addWindow = (x, y, z, rotY) => {
      const g = new THREE.Group();
      g.position.set(x, y, z);
      g.rotation.y = rotY;
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 1.3), winMat);
      g.add(pane);
      const fr = 0.06, frD = 0.05;
      // 四条边框 + 中间十字
      const bars = [
        [1.8 + fr * 2, fr, 0, 1.3 / 2 + fr / 2],
        [1.8 + fr * 2, fr, 0, -1.3 / 2 - fr / 2],
        [fr, 1.3, -1.8 / 2 - fr / 2, 0],
        [fr, 1.3, 1.8 / 2 + fr / 2, 0],
        [0.04, 1.3, 0, 0],
        [1.8, 0.04, 0, 0],
      ];
      for (const [w, h, ox, oy] of bars) {
        const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, frD), frameMat);
        b.position.set(ox, oy, 0.01);
        g.add(b);
      }
      R.add(g);
    };
    addWindow(-2.2, 1.7, -hd + 0.012, 0);          // 南墙
    addWindow(-2.2, 1.7, hd - 0.012, Math.PI);     // 北墙（门在右侧，窗放左侧）
    addWindow(-hw + 0.012, 1.7, -1.5, Math.PI / 2); // 西墙
    addWindow(hw - 0.012, 1.7, -1.5, -Math.PI / 2); // 东墙

    // 实验桌
    this._surfaces.length = 0;
    for (const t of TABLES) {
      const top = box(t.w, 0.06, t.d, std(0xc9a878, { roughness: 0.6 }), t.x, t.h - 0.03, t.z);
      top.name = t.island ? 'lab-island-top' : 'lab-table-top';
      top.userData.labSurfaceY = t.h;
      R.add(top);
      this._surfaces.push(top); // 搭建工具做射线只打这一组，不用每帧遍历整棵树
      // 桌腿：四角各一根
      const legMat = std(0x4a4a50, { metalness: 0.7, roughness: 0.4 });
      const dx = t.w / 2 - 0.08, dz = t.d / 2 - 0.08;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const leg = box(0.05, t.h - 0.06, 0.05, legMat, t.x + sx * dx, (t.h - 0.06) / 2, t.z + sz * dz);
          leg.castShadow = false;
          R.add(leg);
        }
      }
    }

    // 仪器专用父节点：与房间几何分开，搭建工具删仪器 / 清空时只动这一棵
    this._itemRoot = new THREE.Group();
    this._itemRoot.name = 'lab-items';
    R.add(this._itemRoot);
  }

  _buildLights() {
    const R = this.root;
    // 环境光：室内基础亮度
    const amb = new THREE.AmbientLight(0xffffff, 0.55);
    amb.name = 'lab-ambient';
    R.add(amb);

    // 主方向光：唯一投影光源（本机 GPU 弱，只开这一盏阴影）
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.1);
    sun.position.set(4, 6, 3);
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
    sun.shadow.camera.left = -8;
    sun.shadow.camera.right = 8;
    sun.shadow.camera.top = 8;
    sun.shadow.camera.bottom = -8;
    sun.shadow.camera.near = 0.5;
    sun.shadow.camera.far = 20;
    sun.shadow.bias = -0.0008;
    sun.name = 'lab-sun';
    R.add(sun);

    // 两盏天花板点光：补足房间两侧，不投影
    for (const x of [-3, 3]) {
      const p = new THREE.PointLight(0xffffff, 0.35, 14, 2);
      p.position.set(x, ROOM.h - 0.4, 0);
      p.name = 'lab-point';
      R.add(p);
    }
  }

  /**
   * 按节点名从原型表克隆一件仪器，三级 LOD 全带上，按当前模式设可见性。
   * 模型缺失时不抛异常，而是退化为半透明占位盒（返回 group.userData.placeholder = true），
   * 否则一件模型缺失会让整个 build() / 放置流程挂掉。
   */
  _instantiate(name) {
    const meta = LAB_ITEMS.find((i) => i.name === name);
    const bucket = meta ? this.prototypes[meta.glb] : null;
    const proto = bucket && bucket[name];
    const g = new THREE.Group();
    g.name = 'lab-item-' + name;
    if (!proto) {
      console.warn('[LabScene] 仪器模型缺少节点，用占位盒代替:', name);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.08), std(0x9fb3c8, { roughness: 0.4, transparent: true, opacity: 0.6 }));
      m.position.y = 0.05;
      g.add(m);
      g.userData.placeholder = true;
      g.userData.lods = [m];
      return g;
    }
    const isGlass = meta.glb === 'glassware';
    // 每级 LOD：没有 lod2 就用 lod1，再没有就用 lod0（_applyLod 里做回退，这里只负责收集）
    const lods = [
      { node: proto, mode: 'high' },
      { node: bucket[name + '_lod1'], mode: 'mid' },
      { node: bucket[name + '_lod2'], mode: 'low' },
    ];
    const variants = [];
    for (const v of lods) {
      if (!v.node) continue;
      const clone = v.node.clone(true);
      // 玻璃仪器：透明 + 提高渲染顺序，避免和桌面/其他透明体排序错乱；不投影（透明物投影会整块发黑）
      if (isGlass) {
        clone.traverse((o) => {
          if (!o.isMesh) return;
          o.renderOrder = 10;
          o.castShadow = false;
          o.receiveShadow = false;
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) {
            if (!m) continue;
            m.transparent = true;
            m.depthWrite = false;
          }
        });
      } else {
        clone.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      }
      clone.visible = v.mode === this._lodMode;
      clone.userData.labLod = v.mode;
      g.add(clone);
      variants.push(clone);
    }
    g.userData.lods = variants;
    return g;
  }

  /** 切一个 group 的 LOD（带回退：没有该级就退到更低精度） */
  _applyLod(object, mode) {
    const lods = object.userData.lods;
    if (!lods || !lods.length) return;
    // 候选顺序：先找目标级，再往更低精度找
    const order = mode === 'low' ? ['low', 'mid', 'high'] : mode === 'mid' ? ['mid', 'low', 'high'] : ['high', 'mid', 'low'];
    let want = order.find((m) => lods.some((l) => l.userData.labLod === m)) || null;
    for (const l of lods) l.visible = !!want && l.userData.labLod === want;
  }

  /** 桌面上预置几件仪器，让空房间不至于太寡淡 */
  _placePresets() {
    const presets = [
      ['beaker_250', 0, -0.3], ['flask_conical', 0.5, 0.2], ['test_tube', -0.6, 0.35],
      ['iron_stand', -1.1, 0], ['alcohol_burner', -0.5, -0.35],
      ['beaker_100', -ROOM.w / 2 + 0.5, -3.2], ['graduated_cylinder', -ROOM.w / 2 + 0.5, -1.8],
      ['tripod', ROOM.w / 2 - 0.5, 0.6], ['wire_gauze', ROOM.w / 2 - 0.5, -0.4],
    ];
    for (const [name, x, z] of presets) {
      try {
        this.placeItem(name, x, z, 0, { preset: true });
      } catch (e) {
        console.warn('[LabScene] 预置仪器失败（跳过）:', name, e && e.message ? e.message : e);
      }
    }
  }

  /** 找点 (x,z) 落在哪张桌面上，返回 { y, table } 或 null */
  _tableAt(x, z) {
    let best = null;
    for (const t of TABLES) {
      const inX = Math.abs(x - t.x) <= t.w / 2;
      const inZ = Math.abs(z - t.z) <= t.d / 2;
      if (inX && inZ) {
        if (!best || t.h > best.h) best = t;
      }
    }
    return best ? { y: best.h, table: best } : null;
  }

  /**
   * 桌面高度（世界坐标），放置仪器用。
   * 不传参数 → 中央岛台高度（主操作区，也是搭建工具的默认吸附高度）；
   * 传 (x, z) → 该点所在桌面的高度；点不在任何桌面上时回退岛台高度（而不是落到地面）。
   */
  getTopSurfaceY(x, z) {
    if (x == null || z == null) return ISLAND_H;
    const hit = this._tableAt(x, z);
    return hit ? hit.y : ISLAND_H;
  }

  /** 玩家出生点：门内一步（北墙门洞在 x=3.2），y 是眼睛高度（PLAYER_HEIGHT） */
  getSpawnPoint() {
    return { x: 3.2, y: 1.7, z: 3.4 };
  }

  /** 可活动边界（空气墙），房间内缩 0.4m。Game 把它交给 _applyBoundary 即可。 */
  getBounds() {
    return { minX: -ROOM.w / 2 + 0.4, maxX: ROOM.w / 2 - 0.4, minZ: -ROOM.d / 2 + 0.4, maxZ: ROOM.d / 2 - 0.4 };
  }

  /** 可放置仪器的桌面网格（搭建工具做射线用，避免每帧遍历整棵树） */
  getSurfaceMeshes() {
    return this._surfaces.slice();
  }

  /**
   * 放一件仪器。y 固定取该点桌面高度（点不在桌面上时取岛台高度，绝不落到地面）；
   * rotY 单位是「度」。返回 { id, name, object, preset, x, y, z, rotY }，name 未登记时返回 null。
   */
  placeItem(name, x, z, rotY = 0, opts = {}) {
    const meta = LAB_ITEMS.find((i) => i.name === name);
    if (!meta) {
      console.warn('[LabScene] placeItem: 未登记的仪器名，已忽略:', name);
      return null;
    }
    const px = Number(x), pz = Number(z);
    if (!Number.isFinite(px) || !Number.isFinite(pz)) {
      console.warn('[LabScene] placeItem: 坐标不是有限数，已忽略:', name, x, z);
      return null;
    }
    const object = this._instantiate(name);
    const y = this.getTopSurfaceY(px, pz);
    const r = Number.isFinite(Number(rotY)) ? Number(rotY) : 0;
    object.position.set(px, y, pz);
    object.rotation.y = r * DEG; // 度 → 弧度（全项目 rotY 单位是度）
    (this._itemRoot || this.root).add(object);
    const item = { id: this._nextId++, name, object, preset: !!opts.preset, x: px, y, z: pz, rotY: r };
    object.userData.labId = item.id;
    this.placed.push(item);
    return item;
  }

  removeItem(id) {
    const i = this.placed.findIndex((p) => p.id === id);
    if (i < 0) return false;
    const [item] = this.placed.splice(i, 1);
    (this._itemRoot || this.root).remove(item.object);
    // 注意：不能 dispose 克隆体的 geometry / material：它们与 glb 原型共享，dispose 一次全体仪器都消失。
    // 资源统一在 LabScene.dispose() 里释放一次。
    return true;
  }

  listItems() {
    return this.placed.map((p) => ({ id: p.id, name: p.name, preset: p.preset, x: p.x, y: p.y, z: p.z, rotY: p.rotY }));
  }

  /** 清空玩家摆放的仪器，预置的保留。返回清掉的件数。 */
  clearPlaced() {
    const doomed = this.placed.filter((p) => !p.preset);
    for (const p of doomed.slice()) this.removeItem(p.id);
    return doomed.length;
  }

  /** 切换 LOD：'high' | 'mid' | 'low'（非法值回落 high） */
  setLodMode(mode) {
    const m = mode === 'low' || mode === 'mid' ? mode : 'high';
    this._lodMode = m;
    for (const item of this.placed) this._applyLod(item.object, m);
    return m;
  }

  getLodMode() { return this._lodMode; }

  dispose() {
    if (!this.root) return;
    this.scene.remove(this.root);
    // 自建的房间几何 / 材质：按 mesh 逐个释放（克隆体与原型共享资源，单独处理）
    const seenGeo = new Set();
    const seenMat = new Set();
    const release = (o) => {
      if (o.geometry && !seenGeo.has(o.geometry)) { seenGeo.add(o.geometry); o.geometry.dispose(); }
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m || seenMat.has(m)) continue;
        seenMat.add(m);
        for (const k of Object.keys(m)) {
          const v = m[k];
          if (v && v.isTexture) v.dispose();
        }
        m.dispose();
      }
    };
    this.root.traverse((o) => { if (o.isMesh) release(o); });
    // 原型（没挂进 root 的 glb 场景）也要释放一次
    for (const bucket of Object.values(this.prototypes)) {
      if (!bucket) continue;
      for (const node of Object.values(bucket)) {
        if (node && node.traverse) node.traverse((o) => { if (o.isMesh) release(o); });
      }
    }
    this.placed.length = 0;
    this._surfaces.length = 0;
    this.prototypes = { glassware: null, equipment: null };
    this.root = null;
    this._itemRoot = null;
    this._loaded = false;
    this._buildPromise = null;
  }
}

export default { LabScene, LAB_ITEMS };
