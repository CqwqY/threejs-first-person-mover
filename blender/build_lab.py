# 化学/物理实验仪器模型生成脚本（3 级 LOD）
# 用法: blender -b --python _build_lab.py
# 输出: first-person-mover/public/modes/lab-glassware.glb, lab-equipment.glb, lab.blend
#
# 坐标约定: Blender Z 向上建模，导出 glTF 时转换为 Y 向上（export_yup=True）
# 每件物体原点在底部中心（最低点 Z=0），三级 LOD 共用同一材质/原点/尺寸
import bpy, bmesh, math, os

OUT_DIR = "E:/玩法/first-person-mover/public/modes"
BLEND_PATH = "E:/玩法/first-person-mover/public/modes/lab.blend"

LOD_CSEG = {0: 64, 1: 24, 2: 12}     # 圆周段数
LOD_SSEG = {0: 32, 1: 12, 2: 6}      # 球体纵向段数
WALL = 0.0018                        # 玻璃壁厚 (m)
BEV = 0.0003                         # LOD0 边缘倒角 (m)

bpy.ops.wm.read_factory_settings(use_empty=True)


# ---------------------------------------------------------------- 材质
def _principled(m):
    b = m.node_tree.nodes.get("Principled BSDF")
    if b is None:
        for n in m.node_tree.nodes:
            if n.type == "BSDF_PRINCIPLED":
                b = n
    return b


def _new_mat(name, rgb, rough=0.5, metal=0.0, alpha=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = _principled(m)
    b.inputs["Base Color"].default_value = (rgb[0], rgb[1], rgb[2], 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Alpha"].default_value = alpha
    return m


def mat_glass():
    m = bpy.data.materials.get("lab_glass")
    if m:
        return m
    m = _new_mat("lab_glass", (0.85, 0.95, 0.97), 0.05, 0.0, 0.35)
    b = _principled(m)
    b.inputs["Transmission Weight"].default_value = 1.0
    b.inputs["IOR"].default_value = 1.45
    m.surface_render_method = "DITHERED"
    m.use_backface_culling = False
    return m


def mat_metal():
    m = bpy.data.materials.get("lab_metal")
    if m:
        return m
    return _new_mat("lab_metal", (0.12, 0.12, 0.13), 0.4, 0.9)


def mat_wood():
    m = bpy.data.materials.get("lab_wood")
    if m:
        return m
    return _new_mat("lab_wood", (0.55, 0.38, 0.22), 0.75, 0.0)


def mat_red():
    m = bpy.data.materials.get("lab_red")
    if m:
        return m
    return _new_mat("lab_red", (0.45, 0.08, 0.08), 0.5, 0.0)


def mat_brass():
    m = bpy.data.materials.get("lab_brass")
    if m:
        return m
    return _new_mat("lab_brass", (0.60, 0.45, 0.18), 0.35, 0.85)


def mat_ceramic():
    m = bpy.data.materials.get("lab_ceramic")
    if m:
        return m
    return _new_mat("lab_ceramic", (0.92, 0.90, 0.86), 0.3, 0.0)


# ---------------------------------------------------------------- 几何工具
def lathe(segments, profile):
    # profile: [(r, z), ...] 从轴心向外、自下而上的轮廓线，绕 Z 轴旋转成面
    bm = bmesh.new()
    verts = [bm.verts.new((r, 0, z)) for r, z in profile]
    edges = []
    for i in range(len(verts) - 1):
        edges.append(bm.edges.new((verts[i], verts[i + 1])))
    bmesh.ops.spin(bm, geom=verts + edges, cent=(0, 0, 0), axis=(0, 0, 1),
                   dvec=(0, 0, 0), angle=2 * math.pi, steps=segments, use_duplicate=False)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def solidify(bm, thickness, bevel=0.0, bseg=2):
    bmesh.ops.solidify(bm, geom=bm.faces[:], thickness=thickness)
    if bevel > 0:
        rim = [e for e in bm.edges
               if len(e.link_faces) == 2 and e.calc_face_angle(0) > math.radians(60)]
        if rim:
            bmesh.ops.bevel(bm, geom=rim, offset=bevel, segments=bseg, affect='EDGES',
                            profile=0.7, clamp_overlap=True)
    return bm


def ring(bm, R, r, z, seg=48, rseg=6, center=(0, 0)):
    # 独立细圆环（用于刻度线、铁环等），返回新面列表
    cx, cy = center
    verts = []
    for i in range(seg):
        a = 2 * math.pi * i / seg
        for j in range(rseg):
            b = 2 * math.pi * j / rseg
            rr = R + r * math.cos(b)
            verts.append(bm.verts.new((cx + rr * math.cos(a), cy + rr * math.sin(a),
                                       z + r * math.sin(b))))
    faces = []
    for i in range(seg):
        for j in range(rseg):
            a0 = i * rseg + j
            a1 = i * rseg + (j + 1) % rseg
            b0 = ((i + 1) % seg) * rseg + j
            b1 = ((i + 1) % seg) * rseg + (j + 1) % rseg
            faces.append(bm.faces.new((verts[a0], verts[b0], verts[b1], verts[a1])))
    return faces


def tube(bm, p0, p1, r, seg=12, cap=True):
    # 两点间圆柱管
    from mathutils import Vector
    v0 = Vector(p0)
    v1 = Vector(p1)
    d = v1 - v0
    L = d.length
    if L < 1e-9:
        return []
    mid = (v0 + v1) * 0.5
    quat = d.normalized().to_track_quat('Z', 'Y')
    mat = quat.to_matrix().to_4x4()
    mat.translation = mid
    ret = bmesh.ops.create_cone(bm, cap_ends=cap, cap_tris=False, segments=seg,
                                radius1=r, radius2=r, depth=L, matrix=mat)
    return ret.get("faces", [])


def box(bm, cx, cy, cz, sx, sy, sz):
    from mathutils import Matrix
    mat = Matrix.Translation((cx, cy, cz))
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat @ Matrix.Diagonal((sx, sy, sz, 1.0)))
    return ret.get("faces", [])


# ---------------------------------------------------------------- 对象收尾
def finish(bm, name, mats, lod, smooth=True):
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    for m in mats:
        me.materials.append(m)
    if smooth and lod < 2:
        for p in me.polygons:
            p.use_smooth = True
    minz = min(v.co.z for v in me.vertices)
    for v in me.vertices:
        v.co.z -= minz
    return ob


def tris_of(ob):
    return sum(len(p.vertices) - 2 for p in ob.data.polygons)


def add(bm, other):
    # 把 other bmesh 的几何追加进 bm（保留材质索引）
    me = bpy.data.meshes.new("_tmp")
    other.to_mesh(me)
    other.free()
    bm.from_mesh(me)
    bpy.data.meshes.remove(me)


def lathe_into(bm, segments, profile, mat_index=0):
    tmp = lathe(segments, profile)
    for f in tmp.faces:
        f.material_index = mat_index
    add(bm, tmp)


def ring_into(bm, R, r, z, seg, rseg=4, mat_index=0, cx=0.0, cy=0.0):
    faces = ring(bm, R, r, z, seg, rseg, (cx, cy))
    for f in faces:
        f.material_index = mat_index
    return faces


def glass_shell(bm, lod, thickness=WALL, rim_bevel=True):
    bevel = BEV if (lod == 0 and rim_bevel) else 0.0
    return solidify(bm, thickness, bevel, 2)


def metal_detail(bm, lod, bevel=0.0006):
    # 设备件 LOD0/LOD1: 对硬边做倒角增加高光细节
    if lod == 2:
        return
    if lod == 1:
        bevel = bevel * 0.8
    rim = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > math.radians(50)]
    if rim:
        bmesh.ops.bevel(bm, geom=rim, offset=bevel, segments=2, affect='EDGES',
                        profile=0.7, clamp_overlap=True)


def spout(bm, R, H, lod, amt, zs=None, up=0.004):
    # 在 +X 方向口部拉尖嘴，按 cos^6 权重平滑过渡
    if zs is None:
        zs = H - 0.010
    for v in bm.verts:
        if v.co.z > zs:
            ang = math.atan2(v.co.y, v.co.x)
            w = max(0.0, math.cos(ang)) ** 6
            f = 1.0 + (amt / max(R, 1e-6)) * w
            v.co.x *= f
            v.co.y *= f
            v.co.z += up * w


# ---------------------------------------------------------------- 玻璃仪器
def make_beaker(name, lod, R, H):
    c = LOD_CSEG[lod]
    t = WALL
    bm = bmesh.new()
    prof = [(0.0, t), (R - t - 0.005, t), (R - t, t + 0.005), (R - t, H - 0.005),
            (R - t + 0.0012, H - 0.0015), (R + 0.0008, H)]
    lathe_into(bm, c, prof)
    glass_shell(bm, lod)
    if lod <= 1:
        spout(bm, R, H, lod, 0.006 if lod == 0 else 0.005)
    nr = 8 if lod == 0 else (3 if lod == 1 else 0)
    for k in range(nr):
        ring_into(bm, R + 0.0003, 0.00035, H * 0.16 + k * H * (0.72 / max(nr - 1, 1)), c, 6 if lod == 0 else 4)
    if lod == 0:
        # 杯底加厚圈
        ring_into(bm, R - 0.003, 0.0012, 0.0025, c, 6)
    return finish(bm, name, [mat_glass()], lod)


def make_flask_conical(name, lod):
    c = LOD_CSEG[lod]
    t = WALL
    Rb, H, Rn = 0.0425, 0.145, 0.011
    zc = 0.085   # 锥体到瓶颈的过渡高度
    bm = bmesh.new()
    prof = [(0.0, t), (Rb - t - 0.006, t), (Rb - t, t + 0.006)]
    # 锥面用多段圆弧平滑过渡到瓶颈
    n = 10 if lod == 0 else (6 if lod == 1 else 3)
    for i in range(1, n + 1):
        u = i / n
        # 平滑插值: r 从 Rb-t 过渡到 Rn-t, z 从 t+0.006 过渡到 zc
        s = u * u * (3 - 2 * u)
        r = (Rb - t) * (1 - s) + (Rn - t) * s
        z = (t + 0.006) * (1 - u) + zc * u
        prof.append((r, z))
    prof += [(Rn - t, H - 0.006), (Rn - t + 0.0015, H - 0.002), (Rn + 0.0015, H)]
    lathe_into(bm, c, prof)
    glass_shell(bm, lod)
    return finish(bm, name, [mat_glass()], lod)


def make_flask_round(name, lod):
    c = LOD_CSEG[lod]
    s = LOD_SSEG[lod]
    t = WALL
    Rb, H, Rn = 0.0425, 0.19, 0.011
    zc = Rb   # 球心高度 = 半径（球底贴地）
    bm = bmesh.new()
    # 球体（下半球完整 + 上半球到颈部）: 用 lathe 画球面轮廓
    prof = [(0.0, 0.0)]
    steps = s if lod == 0 else max(6, s)
    for i in range(1, steps + 1):
        a = -math.pi / 2 + math.pi * i / steps   # -90deg -> +90deg
        r = Rb * math.cos(a)
        z = zc + Rb * math.sin(a)
        if r < Rn - t and a > 0:
            break
        prof.append((max(r, 0.0), z))
    prof.append((Rn - t, zc + Rb * 0.55))
    prof += [(Rn - t, H - 0.006), (Rn - t + 0.0015, H - 0.002), (Rn + 0.0015, H)]
    # 外轮廓 -> 作为外壁，再用负 thickness 向内 solidify
    tmp = lathe(c, prof)
    for f in tmp.faces:
        f.material_index = 0
    add(bm, tmp)
    bmesh.ops.solidify(bm, geom=bm.faces[:], thickness=-t)
    if lod == 0:
        rim = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > math.radians(60)]
        if rim:
            bmesh.ops.bevel(bm, geom=rim, offset=BEV, segments=2, affect='EDGES',
                            profile=0.7, clamp_overlap=True)
    return finish(bm, name, [mat_glass()], lod)


def make_test_tube(name, lod):
    c = LOD_CSEG[lod]
    s = max(6, LOD_SSEG[lod] // 2)
    t = WALL
    Ro, L = 0.009, 0.15
    bm = bmesh.new()
    prof = [(0.0, t)]
    # 半球封底（内表面）
    for i in range(1, s + 1):
        a = -math.pi / 2 + (math.pi / 2) * i / s
        prof.append(((Ro - t) * math.cos(a), Ro + (Ro - t) * math.sin(a)))
    prof += [(Ro - t, L - 0.006), (Ro - t + 0.0012, L - 0.002), (Ro + 0.0012, L)]
    lathe_into(bm, c, prof)
    glass_shell(bm, lod)
    return finish(bm, name, [mat_glass()], lod)


def make_graduated_cylinder(name, lod):
    c = LOD_CSEG[lod]
    t = WALL
    R, H, Hb = 0.0135, 0.27, 0.012
    bm = bmesh.new()
    # 底座（玻璃，六边形/圆形薄片）
    base_prof = [(0.0, 0.0), (0.027, 0.0), (0.027, Hb), (R, Hb)]
    lathe_into(bm, c if lod < 2 else 6, base_prof)
    # 筒身
    prof = [(R - t, Hb), (R - t, H - 0.006), (R - t + 0.0012, H - 0.002), (R + 0.0012, H)]
    lathe_into(bm, c, prof)
    glass_shell(bm, lod)
    if lod <= 1:
        spout(bm, R, H, lod, 0.004, zs=H - 0.008, up=0.002)
    nr = 10 if lod == 0 else (4 if lod == 1 else 0)
    for k in range(nr):
        ring_into(bm, R + 0.0003, 0.0003, Hb + 0.025 + k * 0.022, c, 6 if lod == 0 else 4)
    if lod == 0:
        ring_into(bm, 0.027, 0.0015, Hb * 0.5, c, 6)
    return finish(bm, name, [mat_glass()], lod)


def make_glass_rod(name, lod):
    c = LOD_CSEG[lod]
    bm = bmesh.new()
    r, L = 0.0025, 0.2
    # 两端半球封口的实心棒（平放: 沿 X 轴），原点移到底部中心
    s = LOD_SSEG[lod] if lod == 0 else (10 if lod == 1 else 5)
    prof = [(0.0, 0.0)]
    for i in range(1, s + 1):
        a = -math.pi / 2 + (math.pi / 2) * i / s
        prof.append((r * math.cos(a), r + r * math.sin(a)))
    prof.append((r, L - r))
    for i in range(1, s + 1):
        a = (math.pi / 2) * i / s
        prof.append((r * math.cos(a), L - r + r * math.sin(a)))
    lathe_into(bm, c, prof)
    # 旋转到水平（沿 X 轴），再让最低点贴 0
    from mathutils import Matrix
    bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0),
                     matrix=Matrix.Rotation(math.radians(90), 3, 'Y'))
    bmesh.ops.translate(bm, verts=bm.verts, vec=(0, 0, r))
    return finish(bm, name, [mat_glass()], lod)


def make_watch_glass(name, lod):
    c = LOD_CSEG[lod]
    s = max(6, LOD_SSEG[lod] // 2) if lod < 2 else 5
    R, h = 0.04, 0.008
    bm = bmesh.new()
    prof = [(0.0, h)]
    for i in range(1, s + 1):
        u = i / s
        prof.append((R * u, h * (1 - u * u)))
    lathe_into(bm, c, prof)
    glass_shell(bm, lod, thickness=0.0015)
    if lod <= 1:
        # 边沿细环
        ring_into(bm, R, 0.0008, 0.0004, c, 6 if lod == 0 else 6)
    if lod == 1:
        ring_into(bm, R * 0.55, 0.0005, 0.004, c, 4)
    return finish(bm, name, [mat_glass()], lod)


# ---------------------------------------------------------------- 设备器具
def with_mat(bm, mat_index, fn):
    before = set(bm.faces)
    fn()
    for f in bm.faces:
        if f not in before:
            f.material_index = mat_index


def sphere_into(bm, center, r, useg, vseg, mat_index):
    from mathutils import Matrix
    with_mat(bm, mat_index, lambda: bmesh.ops.create_uvsphere(
        bm, u_segments=useg, v_segments=vseg, radius=r, matrix=Matrix.Translation(center)))


def cyl_into(bm, p0, p1, r, seg, mat_index=0, cap=True):
    faces = tube(bm, p0, p1, r, seg, cap)
    for f in faces:
        f.material_index = mat_index
    return faces


def make_iron_stand(name, lod):
    c = LOD_CSEG[lod]
    M, W = 0, 1
    bm = bmesh.new()
    mats = [mat_metal()]
    # 底板 0.20 x 0.13 x 0.012
    faces = box(bm, 0, 0, 0.006, 0.20, 0.13, 0.012)
    for f in faces: f.material_index = M
    # 立杆: 径 0.012 高 0.6（底板后侧）
    px, py = -0.06, 0.0
    cyl_into(bm, (px, py, 0.012), (px, py, 0.6), 0.006, c, M)
    # 十字夹: 横臂 + 两个夹块
    zc = 0.32
    cyl_into(bm, (px, py, zc), (px + 0.09, py, zc), 0.0045, max(8, c // 2), M)
    box(bm, px + 0.045, py, zc, 0.03, 0.03, 0.03)
    for f in bm.faces[-6:]: f.material_index = M
    # 夹持环（圆环，朝上开口）
    ring_into(bm, 0.02, 0.003, zc + 0.045, max(12, c // 2), 8, M, cx=px + 0.09, cy=py)
    if lod == 0:
        # 第二个十字夹 + 底板加强筋 + 立杆顶球
        cyl_into(bm, (px, py, 0.46), (px + 0.09, py, 0.46), 0.0045, c // 2, M)
        ring_into(bm, 0.02, 0.003, 0.505, c // 2, 8, M, cx=px + 0.09, cy=py)
        for x in (-0.08, 0.0, 0.08):
            for f in box(bm, x, 0, 0.016, 0.012, 0.12, 0.008): f.material_index = M
        sphere_into(bm, (px, py, 0.6), 0.009, c, c // 2, M)
    metal_detail(bm, lod)
    return finish(bm, name, mats, lod)


def make_alcohol_burner(name, lod):
    c = LOD_CSEG[lod]
    s = LOD_SSEG[lod]
    G, ME, RE, CE = 0, 1, 2, 3
    bm = bmesh.new()
    # 贮瓶: 球 + 肩 (玻璃) 总高 0.075, 底径 0.088
    Rb = 0.044
    prof = [(0.0, 0.0)]
    steps = max(6, s // 2)
    for i in range(1, steps + 1):
        a = -math.pi / 2 + (math.pi / 2) * i / steps
        prof.append((Rb * math.cos(a) * 0.98, Rb + Rb * math.sin(a) * 0.95))
    prof += [(0.040, 0.060), (0.030, 0.070), (0.018, 0.075)]
    tmp = lathe(c, prof)
    for f in tmp.faces: f.material_index = G
    add(bm, tmp)
    bmesh.ops.solidify(bm, geom=[f for f in bm.faces if f.material_index == G], thickness=-0.0015)
    # 灯芯管 (金属): 径 0.018 高 0.03
    z0 = 0.075
    cs = c if lod < 2 else 8
    cyl_into(bm, (0, 0, z0), (0, 0, z0 + 0.030), 0.009, cs, ME, cap=False)
    # 瓷环 (陶瓷): 径 0.026 高 0.008
    cyl_into(bm, (0, 0, z0 + 0.030), (0, 0, z0 + 0.038), 0.013, cs, CE)
    # 盖子 (暗红): 帽形，盖在瓷环上
    zc = z0 + 0.038
    cap_prof = [(0.0, zc), (0.014, zc), (0.014, zc + 0.006), (0.010, zc + 0.010), (0.0, zc + 0.012)]
    tmp = lathe(cs, cap_prof)
    for f in tmp.faces: f.material_index = RE
    add(bm, tmp)
    bmesh.ops.solidify(bm, geom=[f for f in bm.faces if f.material_index == RE], thickness=-0.0012)
    # 灯芯 (深色棉线), LOD2 省略
    if lod < 2:
        cyl_into(bm, (0, 0, z0 + 0.020), (0, 0, z0 + 0.045), 0.0025, max(6, c // 4), RE)
    return finish(bm, name, [mat_glass(), mat_metal(), mat_red(), mat_ceramic()], lod)


def make_test_tube_rack(name, lod):
    c = LOD_CSEG[lod]
    W, M = 0, 1
    bm = bmesh.new()
    mats = [mat_wood(), mat_metal()]
    # 底板 0.16 x 0.06 x 0.012
    for f in box(bm, 0, 0, 0.006, 0.16, 0.06, 0.012): f.material_index = W
    # 两侧立柱
    for x in (-0.075, 0.075):
        for f in box(bm, x, 0, 0.045, 0.01, 0.05, 0.078): f.material_index = W
    # 两根横梁（带上孔）
    for z in (0.04, 0.08):
        for f in box(bm, 0, 0, z, 0.15, 0.03, 0.008): f.material_index = W
    # 横梁孔: 用深色小圆柱表示孔洞
    for z in (0.04, 0.08):
        for k in range(5):
            x = -0.056 + k * 0.028
            cyl_into(bm, (x, 0, z - 0.004), (x, 0, z + 0.004), 0.0095, max(8, c // 2), M)
    if lod == 0:
        # 孔口金属护圈 + 底板倒角
        for z in (0.044, 0.084):
            for k in range(5):
                x = -0.056 + k * 0.028
                ring_into(bm, 0.0105, 0.0012, z, c // 2, 6, M, cx=x, cy=0)
    metal_detail(bm, lod, 0.0008)
    return finish(bm, name, mats, lod)


def make_bunsen_burner(name, lod):
    c = LOD_CSEG[lod]
    M, B = 0, 1
    bm = bmesh.new()
    mats = [mat_metal(), mat_brass()]
    # 底座
    tmp = lathe(c, [(0.0, 0.0), (0.045, 0.0), (0.045, 0.008), (0.030, 0.014), (0.014, 0.018), (0.014, 0.022)])
    for f in tmp.faces: f.material_index = M
    add(bm, tmp)
    # 管身
    cyl_into(bm, (0, 0, 0.022), (0, 0, 0.150), 0.011, c, M, cap=False)
    cyl_into(bm, (0, 0, 0.150), (0, 0, 0.152), 0.011, c, M)
    # 空气调节环 (黄铜)
    cyl_into(bm, (0, 0, 0.060), (0, 0, 0.072), 0.014, c, B)
    # 空气进口小管
    cyl_into(bm, (0.011, 0, 0.066), (0.028, 0, 0.066), 0.004, max(6, c // 4), M)
    # 底部进气接管
    cyl_into(bm, (0, -0.014, 0.010), (0, -0.040, 0.010), 0.005, max(6, c // 4), M)
    if lod == 0:
        # 调节环滚花(细环) + 管口喇叭 + 底座圈
        for k in range(3):
            ring_into(bm, 0.0145, 0.0006, 0.062 + k * 0.004, c, 4, B)
        tmp = lathe(c, [(0.011, 0.150), (0.014, 0.153), (0.014, 0.155), (0.011, 0.155)])
        for f in tmp.faces: f.material_index = M
        add(bm, tmp)
        ring_into(bm, 0.045, 0.0015, 0.008, c, 6, M)
    metal_detail(bm, lod)
    return finish(bm, name, mats, lod)


def make_tripod(name, lod):
    c = LOD_CSEG[lod]
    M = 0
    bm = bmesh.new()
    mats = [mat_metal()]
    H, R = 0.25, 0.06
    # 顶部圆环
    ring_into(bm, R, 0.004, H, max(12, c), 6, M)
    # 三根弯腿: 从环沿向下并略外扩到地面
    for k in range(3):
        a = 2 * math.pi * k / 3
        ca, sa = math.cos(a), math.sin(a)
        p0 = (R * ca, R * sa, H)
        p1 = (R * 1.15 * ca, R * 1.15 * sa, H * 0.5)
        p2 = ((R + 0.012) * ca, (R + 0.012) * sa, 0.0)
        cyl_into(bm, p0, p1, 0.004, max(6, c // 3), M)
        cyl_into(bm, p1, p2, 0.004, max(6, c // 3), M)
        if lod == 0:
            # 橡胶脚垫 + 腿部铰接头
            cyl_into(bm, ((R + 0.012) * ca, (R + 0.012) * sa, 0.0),
                     ((R + 0.012) * ca, (R + 0.012) * sa, 0.006), 0.006, max(6, c // 3), M)
            sphere_into(bm, p0, 0.006, c // 2, max(4, c // 4), M)
    if lod == 0:
        ring_into(bm, R, 0.0012, H + 0.004, c, 6, M)
    metal_detail(bm, lod)
    return finish(bm, name, mats, lod)


def make_wire_gauze(name, lod):
    c = LOD_CSEG[lod]
    M, C = 0, 1
    bm = bmesh.new()
    mats = [mat_metal(), mat_ceramic()]
    S = 0.12
    # 铁丝网片（薄方板，带厚度与倒角） + 中心石棉圆片
    for f in box(bm, 0, 0, 0.001, S, S, 0.002): f.material_index = M
    if lod == 0:
        metal_detail(bm, lod, 0.0004)
    tmp = lathe(c, [(0.0, 0.002), (0.035, 0.002), (0.035, 0.0025), (0.0, 0.0025)])
    for f in tmp.faces: f.material_index = C
    add(bm, tmp)
    if lod == 0:
        # 铁丝网格 (经纬各 13 根) + 外框
        for k in range(-6, 7):
            u = k * S / 14
            cyl_into(bm, (-S / 2, u, 0.0035), (S / 2, u, 0.0035), 0.0006, 10, M)
            cyl_into(bm, (u, -S / 2, 0.0035), (u, S / 2, 0.0035), 0.0006, 10, M)
        for (a, b, cc, d) in ((-S/2, -S/2, S/2, -S/2), (S/2, -S/2, S/2, S/2), (S/2, S/2, -S/2, S/2), (-S/2, S/2, -S/2, -S/2)):
            cyl_into(bm, (a, b, 0.0035), (cc, d, 0.0035), 0.001, 8, M)
        # 四角铆钉 + 对角加强丝
        for (a, b) in ((-S/2, -S/2), (S/2, -S/2), (S/2, S/2), (-S/2, S/2)):
            sphere_into(bm, (a, b, 0.0035), 0.0025, 12, 6, M)
        for sgn in (1, -1):
            cyl_into(bm, (-S/2, -S/2 * sgn, 0.003), (S/2, S/2 * sgn, 0.003), 0.0005, 6, M)
        # 网面压花: 第二层细网格 + 斜向丝
        for k in range(-8, 9):
            u = k * S / 18
            cyl_into(bm, (-S/2, u, 0.0042), (S/2, u, 0.0042), 0.0004, 8, M)
            cyl_into(bm, (u, -S/2, 0.0042), (u, S/2, 0.0042), 0.0004, 8, M)
        # 斜向丝: 按对角方向平移并裁剪到正方形范围内
        for sgn in (1, -1):
            for d in (-0.03, 0.0, 0.03):
                # 直线 y = sgn*x + d 与正方形边界求交
                pts = []
                for x in (-S / 2, S / 2):
                    y = sgn * x + d
                    if -S / 2 - 1e-9 <= y <= S / 2 + 1e-9:
                        pts.append((x, y))
                for y in (-S / 2, S / 2):
                    x = (y - d) / sgn if sgn else 0.0
                    if -S / 2 - 1e-9 <= x <= S / 2 + 1e-9:
                        pts.append((x, y))
                if len(pts) >= 2:
                    (x0, y0), (x1, y1) = pts[0], pts[-1]
                    if abs(x1 - x0) + abs(y1 - y0) > 1e-6:
                        cyl_into(bm, (x0, y0, 0.0048), (x1, y1, 0.0048), 0.0004, 8, M)
    elif lod == 1:
        for k in range(-5, 6):
            u = k * S / 12
            cyl_into(bm, (-S / 2, u, 0.0035), (S / 2, u, 0.0035), 0.0007, 8, M)
            cyl_into(bm, (u, -S / 2, 0.0035), (u, S / 2, 0.0035), 0.0007, 8, M)
        for sgn in (1, -1):
            cyl_into(bm, (-S/2, -S/2 * sgn, 0.003), (S/2, S/2 * sgn, 0.003), 0.0006, 8, M)
        for (a, b, cc, d) in ((-S/2, -S/2, S/2, -S/2), (S/2, -S/2, S/2, S/2), (S/2, S/2, -S/2, S/2), (-S/2, S/2, -S/2, -S/2)):
            cyl_into(bm, (a, b, 0.0035), (cc, d, 0.0035), 0.0009, 6, M)
    else:
        # LOD2: 仅 3 根经纬丝保轮廓
        for k in (-1, 0, 1):
            u = k * S / 4
            cyl_into(bm, (-S/2, u, 0.0035), (S/2, u, 0.0035), 0.0008, 6, M)
            cyl_into(bm, (u, -S/2, 0.0035), (u, S/2, 0.0035), 0.0008, 6, M)
    return finish(bm, name, mats, lod, smooth=False)


# ---------------------------------------------------------------- 生成与导出
GLASSWARE = [
    ("beaker_250", lambda n, l: make_beaker(n, l, 0.035, 0.095)),
    ("beaker_100", lambda n, l: make_beaker(n, l, 0.025, 0.07)),
    ("flask_conical", make_flask_conical),
    ("flask_round", make_flask_round),
    ("test_tube", make_test_tube),
    ("graduated_cylinder", make_graduated_cylinder),
    ("glass_rod", make_glass_rod),
    ("watch_glass", make_watch_glass),
]

EQUIPMENT = [
    ("iron_stand", make_iron_stand),
    ("alcohol_burner", make_alcohol_burner),
    ("test_tube rack", make_test_tube_rack),
    ("bunsen_burner", make_bunsen_burner),
    ("tripod", make_tripod),
    ("wire_gauze", make_wire_gauze),
]

REPORT = []


def build_set(items):
    objs = []
    for base, fn in items:
        for lod in (0, 1, 2):
            nm = base if lod == 0 else base + "_lod" + str(lod)
            ob = fn(nm, lod)
            REPORT.append((nm, tris_of(ob)))
            objs.append(ob)
    return objs


def export_group(objs, path):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB',
                              use_selection=True, export_yup=True,
                              export_apply=True, export_normals=True,
                              export_materials='EXPORT')
    print("EXPORTED", path, os.path.getsize(path), "bytes")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    g = build_set(GLASSWARE)
    export_group(g, OUT_DIR + "/lab-glassware.glb")
    e = build_set(EQUIPMENT)
    export_group(e, OUT_DIR + "/lab-equipment.glb")
    for nm, t in REPORT:
        print("TRIS", nm, t)
    try:
        bpy.context.preferences.filepaths.save_version = 0   # 不生成 .blend1 备份
        bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
        print("SAVED_BLEND", BLEND_PATH)
    except Exception as ex:
        print("SAVE_BLEND_FAILED", ex)
    print("BUILD_DONE")


if __name__ == "__main__":
    main()
