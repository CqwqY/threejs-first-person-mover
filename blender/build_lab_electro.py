# 电解器材模型生成脚本（3 级 LOD）：电解槽 + 碳棒电极
# 用法: E:/blender-5.2.5-windows-x64/blender.exe -b --python blender/build_lab_electro.py
# 输出: first-person-mover/public/modes/lab-electro.glb
#
# 复用 build_lab.py 的材质与几何工具函数（exec 引入，不触发它的 main）。
# 坐标约定与 build_lab.py 一致: Blender Z 向上建模，导出 glTF 时转 Y 向上；原点在底部中心。
# 接线柱位置必须与 src/lab/physics/circuitLab.js 的 CIRCUIT_META 一致（局部坐标，y 向上）：
#   electrolysis_cell: [[-0.030, 0.096, 0], [0.030, 0.096, 0]]
#   electrode_carbon: [[0, 0.112, 0], [0, 0.082, 0]]
import bpy, bmesh, math, os

HERE = os.path.dirname(os.path.abspath(__file__)).replace("\\", "/")
OUT_DIR = "E:/玩法/first-person-mover/public/modes"
OUT_PATH = OUT_DIR + "/lab-electro.glb"

bpy.ops.wm.read_factory_settings(use_empty=True)

# 引入工具函数（build_lab.py 以 __main__ 保护，exec 不会跑它的 main）
src = open(HERE + "/build_lab.py", "r", encoding="utf-8").read()
g = {"__name__": "_lab_tools"}
exec(compile(src, "build_lab.py", "exec"), g)
for k in ("mat_glass", "mat_metal", "mat_brass", "LOD_CSEG", "lathe", "add", "box",
          "ring_into", "finish", "tris_of"):
    globals()[k] = g[k]


# Blender 5.x 的 bmesh.ops.create_cone 只返回 verts（不返回 faces），build_lab.py 的 tube()
# 用 ret.get("faces") 拿到的是空列表 → 圆柱面材质索引全部落在槽 0。这里改用「操作前后的面集合差」
# 取出新面再赋材质。
def new_faces(bm, before, fn):
    fn()
    return [f for f in bm.faces if f not in before]


def cyl_into(bm, p0, p1, r, seg, mat_index=0, cap=True):
    from mathutils import Vector, Matrix
    v0, v1 = Vector(p0), Vector(p1)
    d = v1 - v0
    L = d.length
    if L < 1e-9:
        return []
    mid = (v0 + v1) * 0.5
    quat = d.normalized().to_track_quat('Z', 'Y')
    mat = quat.to_matrix().to_4x4()
    mat.translation = mid
    before = set(bm.faces)
    bmesh.ops.create_cone(bm, cap_ends=cap, cap_tris=False, segments=seg,
                          radius1=r, radius2=r, depth=L, matrix=mat)
    faces = [f for f in bm.faces if f not in before]
    for f in faces:
        f.material_index = mat_index
    return faces


def sphere_into(bm, center, r, useg, vseg, mat_index=0):
    from mathutils import Matrix
    before = set(bm.faces)
    bmesh.ops.create_uvsphere(bm, u_segments=useg, v_segments=max(3, vseg), radius=r,
                              matrix=Matrix.Translation(center))
    faces = [f for f in bm.faces if f not in before]
    for f in faces:
        f.material_index = mat_index
    return faces


def box_into(bm, cx, cy, cz, sx, sy, sz, mat_index=0):
    from mathutils import Matrix
    before = set(bm.faces)
    m = Matrix.Translation((cx, cy, cz)) @ Matrix.Diagonal((sx, sy, sz, 1.0))
    bmesh.ops.create_cube(bm, size=1.0, matrix=m)
    faces = [f for f in bm.faces if f not in before]
    for f in faces:
        f.material_index = mat_index
    return faces


def mat_plastic():
    m = bpy.data.materials.get("lab_plastic_black")
    if m:
        return m
    return g["_new_mat"]("lab_plastic_black", (0.045, 0.048, 0.055), 0.55, 0.0)


def mat_graphite():
    m = bpy.data.materials.get("lab_graphite")
    if m:
        return m
    return g["_new_mat"]("lab_graphite", (0.09, 0.09, 0.10), 0.80, 0.15)


def mat_copper():
    m = bpy.data.materials.get("lab_copper")
    if m:
        return m
    return g["_new_mat"]("lab_copper", (0.72, 0.40, 0.22), 0.35, 0.85)


def assign(bm, faces, idx):
    for f in faces:
        f.material_index = idx
    return faces


# ---------------------------------------------------------------- 电解槽
# 透明方槽 0.12 x 0.07 x 0.09（壁厚 1.8 mm）+ 顶部黑色绝缘盖板 + 两根碳棒（直径 8 mm）
# + 盖板上两个黄铜接线柱（x = ±0.030，y 在槽的后侧，避开电极）。
def make_electrolysis_cell(name, lod):
    c = LOD_CSEG[lod]
    GL, PL, GR, BR, CU, RE = 0, 1, 2, 3, 4, 5
    bm = bmesh.new()
    mats = [mat_glass(), mat_plastic(), mat_graphite(), mat_brass(), mat_copper(), g["mat_red"]()]
    W, D, H, T = 0.12, 0.07, 0.09, 0.0018
    hw, hd = W / 2, D / 2
    # 槽体：底板 + 四壁，用五个薄盒拼（法线一致、壁厚可见）
    box_into(bm, 0, 0, T / 2, W, D, T, GL)
    box_into(bm, -hw + T / 2, 0, H / 2, T, D, H, GL)
    box_into(bm, hw - T / 2, 0, H / 2, T, D, H, GL)
    box_into(bm, 0, -hd + T / 2, H / 2, W - 2 * T, T, H, GL)
    box_into(bm, 0, hd - T / 2, H / 2, W - 2 * T, T, H, GL)
    # 顶部绝缘盖板：搭在槽口上，略大于槽口
    capZ = H
    capT = 0.006
    box_into(bm, 0, 0, capZ + capT / 2, W + 0.006, D + 0.006, capT, PL)
    if lod < 2:
        for x in (-hw - 0.0015, hw + 0.0015):
            box_into(bm, x, 0, capZ + capT + 0.0015, 0.004, D + 0.006, 0.003, PL)
    # 两根碳棒：直径 8 mm，从盖板上方 25 mm 伸到距槽底 8 mm
    rodR = 0.004
    rodTop = capZ + capT + 0.025
    rodBot = 0.008
    cs = c if lod < 2 else 8
    for x in (-0.030, 0.030):
        cyl_into(bm, (x, -0.012, rodBot), (x, -0.012, rodTop), rodR, cs, GR)
        cyl_into(bm, (x, -0.012, rodTop), (x, -0.012, rodTop + 0.004), rodR + 0.0008, cs, CU)
    # 两个黄铜接线柱：在盖板上、碳棒正后方。柱身直径 5 mm，顶帽直径 7 mm。
    # 局部坐标（glTF，y 向上）写在 CIRCUIT_META：x = ±0.030, y = 0.096, z = -0.022（Blender 的 +y → glTF -z）
    termZ = 0.096
    ty = 0.022
    for x in (-0.030, 0.030):
        cyl_into(bm, (x, ty, capZ + capT), (x, ty, termZ - 0.0025), 0.0025, cs, BR)
        sphere_into(bm, (x, ty, termZ), 0.0035, cs, max(4, cs // 2), BR)
        # 接线柱 → 碳棒顶铜帽的一小段铜导线（两段圆柱近似折弯）
        p0 = (x, ty, termZ - 0.006)
        p1 = (x, (ty - 0.012) / 2, rodTop + 0.007)
        p2 = (x, -0.012, rodTop + 0.004)
        cyl_into(bm, p0, p1, 0.0012, max(6, cs // 2), CU)
        cyl_into(bm, p1, p2, 0.0012, max(6, cs // 2), CU)
    # 正极标记：红色小塑料环套在左侧（x = -0.030）碳帽下
    if lod < 2:
        cyl_into(bm, (-0.030, -0.012, rodTop - 0.003), (-0.030, -0.012, rodTop - 0.0005), rodR + 0.0006, cs, RE)
    return finish(bm, name, mats, lod)


# ---------------------------------------------------------------- 碳棒电极
# 单根带接线柱的碳棒：石墨棒直径 8 mm 高 100 mm，顶端铜帽 + 黄铜接线柱 + 一小段铜导线。
# 可插进烧杯 / 试管做简易电解。接线柱局部坐标（glTF）(0, 0.112, -0.010)。
def make_electrode_carbon(name, lod):
    c = LOD_CSEG[lod]
    GR, BR, CU = 0, 1, 2
    bm = bmesh.new()
    mats = [mat_graphite(), mat_brass(), mat_copper()]
    cs = c if lod < 2 else 8
    rodR = 0.004
    rodTop = 0.100
    cyl_into(bm, (0, 0, 0.0), (0, 0, rodTop), rodR, cs, GR)
    cyl_into(bm, (0, 0, rodTop), (0, 0, rodTop + 0.004), rodR + 0.0008, cs, CU)
    ty = 0.010
    cyl_into(bm, (0, ty, rodTop + 0.004), (0, ty, 0.112 - 0.0025), 0.0025, cs, BR)
    sphere_into(bm, (0, ty, 0.112), 0.0035, cs, max(4, cs // 2), BR)
    cyl_into(bm, (0, 0, rodTop + 0.004), (0, ty, rodTop + 0.004), 0.0012, max(6, cs // 2), CU)
    return finish(bm, name, mats, lod)


ITEMS = [
    ("electrolysis_cell", make_electrolysis_cell),
    ("electrode_carbon", make_electrode_carbon),
]

REPORT = []


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    objs = []
    for base, fn in ITEMS:
        for lod in (0, 1, 2):
            nm = base if lod == 0 else base + "_lod" + str(lod)
            ob = fn(nm, lod)
            REPORT.append((nm, tris_of(ob)))
            objs.append(ob)
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.export_scene.gltf(filepath=OUT_PATH, export_format='GLB',
                              use_selection=True, export_yup=True,
                              export_apply=True, export_normals=True,
                              export_materials='EXPORT')
    print("EXPORTED", OUT_PATH, os.path.getsize(OUT_PATH), "bytes")
    for nm, t in REPORT:
        print("TRIS", nm, t)
    print("BUILD_DONE")


if __name__ == "__main__":
    main()
