/**
 * 对拍门禁共享度量：把 FCStd 的 Document.xml + *.Shape.brp 组装成「世界系有效形状」，
 * 再取 solids / 体积 / 包围盒。
 *
 * 为什么不能只读 `.Shape.brp`：转换器对带非单位 Placement 的节点写的是
 * 「局部几何 + BREP 顶层 TopLoc_Location（=Placement）」（applyBrepLocation），
 * 对折叠 PartDesign Body 发 `<Body>__bodyplace`（Part::Compound + Links，Placement
 * 在容器上、成员保持局部坐标）。只读叶子 brp 会丢容器 Placement，实测 037/055/
 * 078/094/101 全部因此误报；本模块按 FreeCAD 语义递归组合并施加 Placement。
 *
 * BREP 顶层是否已含 Location 的判据：文件末尾根引用 `+1 <idx>`——idx=0 表示
 * 无顶层 Location（需补 Document Placement），非 0 表示已烘焙（不再叠加）。
 */

/** Placement 四元数 + 平移 → 3x4 row-major 仿射矩阵（occt-wasm transform 口径）。 */
export function placementMatrix(p) {
  const { px, py, pz, q0, q1, q2, q3 } = p;
  const x = q0, y = q1, z = q2, w = q3;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), px,
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), py,
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), pz,
  ];
}

export function isIdentityPlacement(p) {
  return !p || (p.px === 0 && p.py === 0 && p.pz === 0 && p.q0 === 0 && p.q1 === 0 && p.q2 === 0 && p.q3 === 1);
}

/** Document.xml 里某对象的 Placement（缺省 undefined = 单位）。 */
export function placementOfObject(o) {
  const c = o.properties.get('Placement')?.children[0];
  if (!c || c.tagName !== 'PropertyPlacement') return undefined;
  const a = c.attributes;
  const num = (k) => Number(a[k]);
  return { px: num('Px'), py: num('Py'), pz: num('Pz'), q0: num('Q0'), q1: num('Q1'), q2: num('Q2'), q3: num('Q3') };
}

/** BREP 文本末尾根形状引用的 Location 下标（0 = 无顶层 Location）。 */
export function rootLocationIndex(brepText) {
  const m = /\+1\s+(\d+)\s*$/.exec(brepText.trim());
  return m ? Number(m[1]) : undefined;
}

function shapeFileOf(o) {
  return o.properties.get('Shape')?.children[0]?.attributes?.file;
}

/** Links / Group 的成员名（Part::Compound 的 Links、DocumentObjectGroup 的 Group）。 */
export function memberNamesOf(o) {
  const out = [];
  const walk = (n) => {
    if (!n) return;
    if (n.tagName === 'Link' && n.attributes.value) out.push(n.attributes.value);
    for (const c of n.children ?? []) walk(c);
  };
  for (const key of ['Links', 'Group']) {
    const p = o.properties.get(key);
    if (p) walk(p);
  }
  return out;
}

/** App::Link 的 LinkedObject（XLink）目标对象名。 */
export function linkedObjectNameOf(o) {
  const p = o.properties.get('LinkedObject');
  if (!p) return undefined;
  let out;
  const walk = (n) => {
    if (!n || out) return;
    if (n.tagName === 'XLink' && n.attributes?.name) {
      out = n.attributes.name;
      return;
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(p);
  return out;
}

/**
 * 递归求每个对象的世界系度量。返回 Map<name, {solids, volume, bbox}>。
 * 内部构建的句柄缓存到函数结束统一释放（同一对象被多个父引用时复用）。
 */
export function effectiveMetricsByObject({ doc, entries, kernel }) {
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  const handles = new Map();
  const metrics = new Map();
  const visiting = new Set();

  function build(name) {
    if (handles.has(name)) return handles.get(name);
    const o = byName.get(name);
    if (!o) return null;
    if (visiting.has(name)) throw new Error(`placement cycle at ${name}`);
    visiting.add(name);
    let h;
    try {
      const file = shapeFileOf(o);
      if (file && entries[file]) {
        const text = new TextDecoder('utf-8').decode(entries[file]);
        h = kernel.fromBREP(text);
        if (h === undefined || h === null) throw new Error(`fromBREP returned no handle: ${file}`);
        // BREP 顶层无 Location 时才补 Document Placement（有则已烘焙，不能叠加）。
        const locIdx = rootLocationIndex(text);
        const pl = placementOfObject(o);
        if ((locIdx === undefined || locIdx === 0) && !isIdentityPlacement(pl)) {
          const moved = kernel.transform(h, placementMatrix(pl));
          kernel.release(h);
          h = moved;
        }
      } else {
        // App::Link（to-fcstd 的 cad.clone 产物）没有自己的 Shape 缓存，几何来自
        // LinkedObject；LinkTransform=true 时再叠加 Link 自身的 Placement。此前只认
        // Links/Group 成员，导致 clone 及其 place/bodyplace 容器在再生成侧不可求值，
        // 035/049/094 的真值根被误判成 missing。包一层 compound 保证句柄独立，
        // 避免与被链接对象共用同一条释放路径。
        const linked = linkedObjectNameOf(o);
        const childHandles = (linked ? [build(linked)] : memberNamesOf(o).map((m) => build(m)))
          .filter(Boolean);
        if (childHandles.length === 0) return null;
        h = kernel.makeCompound(childHandles);
        const pl = placementOfObject(o);
        if (!isIdentityPlacement(pl)) {
          const moved = kernel.transform(h, placementMatrix(pl));
          kernel.release(h);
          h = moved;
        }
      }
    } finally {
      visiting.delete(name);
    }
    handles.set(name, h);
    return h;
  }

  for (const o of doc.objects) {
    try {
      const h = build(o.name);
      if (!h) continue;
      // 零体积「实体」是 FreeCAD 保存态常见的退化残片（083 Groove.Shape 带一个
      // v=0、bbox 塌缩到 z=150 平面的 solid；真值/再生成都会出现）。它不是材料，
      // 计入 solids 会把「同一几何」误判成 solids 数不符——按 |vol| ≤ 1e-9 mm³ 过滤。
      let solids = 0;
      for (const s of kernel.getSubShapes(h, 'solid')) {
        let v;
        try {
          const n = Number(kernel.getVolume(s));
          if (Number.isFinite(n)) v = Math.abs(n);
        } catch {
          /* 取不到体积的子形状按有效计，避免漏计 */
        }
        if (v === undefined || v > 1e-9) solids++;
      }
      const volume = Math.abs(Number(kernel.getVolume(h)));
      // W4（library2/015 Body028）：包围盒统一取内核**松包围盒**（`precise:false`，
      // 解析面/BSpline 控制凸包 + 容差外包），与转换期等价门 `measure()` 的
      // `getBoundingBox(handle, false)` 同口径。不能用默认的精确极值搜索：occt-wasm
      // 对同一几何的 B-spline 旋转面在「源档 V1 读入」与「V3 写出后读回」两个句柄上
      // 给出互相矛盾的结果（Body028：xmax 147.0078 vs 149.2717，真实几何最大值 147.0067），
      // 是 OCCT 精确极值搜索对 V3 读回面的数值外扩，不是几何差（体积相对差 7.3e-10）。
      // 对拍门禁比较的是两个同内核度量；W4 起松包围盒仅作宏观合理性检查，
      // 严格等价由重心/表面积/体积积分不变量承担（见 roundtrip-gate-worker.mjs）。
      const b = kernel.getBoundingBox(h, { precise: false });
      // W4：B-spline 控制凸包会让松 bbox 在 V1/V3 间外扩不等（015 Body019 差 14.2mm，
      // 而体积相对差仅 1.15e-9）。补重心与表面积这两个积分型几何不变量，
      // 让对拍门禁可在剔除控制凸包假差的同时保持对平移/形变的严格判别。
      let com = null;
      try { const c = kernel.getCenterOfMass(h); com = [c.x, c.y, c.z]; } catch { /* */ }
      let area = 0;
      try { area = Math.abs(Number(kernel.getSurfaceArea(h))); } catch { /* */ }
      metrics.set(o.name, { solids, volume, area, com, bbox: [b.xmin, b.ymin, b.zmin, b.xmax, b.ymax, b.zmax] });
    } catch {
      /* 无法求值的对象不参与载体 */
    }
  }
  for (const h of handles.values()) {
    try { kernel.release(h); } catch { /* 释放失败不影响度量 */ }
  }
  return metrics;
}
