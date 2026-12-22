import * as T from "three";

// Intersect the visible preview triangles with a plane in each mesh's local coordinates.
// Yield between batches to allow large assemblies to be rotated or re-sectioned mid-scan.
function* segments(root, plane, out) {
  const a = new T.Vector3(),
    b = new T.Vector3(),
    c = new T.Vector3();
  const first = new T.Vector3(),
    last = new T.Vector3(),
    local = new T.Plane();
  const matrix = new T.Matrix4(),
    inverse = new T.Matrix4();
  const meshList = [];
  root.updateMatrixWorld(true);
  root.traverseVisible((mesh) => {
    if (mesh.isMesh && mesh.geometry.attributes.position) meshList.push(mesh);
  });
  function cross(target, p, q, d, e) {
    target.lerpVectors(p, q, d / (d - e)).applyMatrix4(matrix);
  }
  let batch = 0;
  for (const mesh of meshList) {
    const { index, attributes, drawRange } = mesh.geometry;
    const end = Math.min(
      (index || attributes.position).count,
      drawRange.start + drawRange.count,
    );
    const vertex = (target, i) =>
      mesh.getVertexPosition(index ? index.getX(i) : i, target);
    for (
      let instance = 0;
      instance < (mesh.isInstancedMesh ? mesh.count : 1);
      instance++
    ) {
      if (mesh.isInstancedMesh) {
        mesh.getMatrixAt(instance, matrix);
        matrix.premultiply(mesh.matrixWorld);
      } else matrix.copy(mesh.matrixWorld);
      local.copy(plane).applyMatrix4(inverse.copy(matrix).invert());
      if (
        mesh.geometry.boundingBox &&
        !mesh.isSkinnedMesh &&
        !mesh.morphTargetInfluences &&
        !local.intersectsBox(mesh.geometry.boundingBox)
      )
        continue;
      for (let i = drawRange.start; i + 2 < end; i += 3) {
        if (++batch === 12000) {
          batch = 0;
          yield;
        }
        vertex(a, i);
        vertex(b, i + 1);
        vertex(c, i + 2);
        const da = local.distanceToPoint(a),
          db = local.distanceToPoint(b),
          dc = local.distanceToPoint(c);
        const ab = da < 0 !== db < 0,
          bc = db < 0 !== dc < 0,
          ca = dc < 0 !== da < 0;
        if (!ab && !bc && !ca) continue;
        if (ab) cross(first, a, b, da, db);
        if (bc) cross(ab ? last : first, b, c, db, dc);
        if (ca) cross(last, c, a, dc, da);
        if (!first.equals(last))
          out.push(first.x, first.y, first.z, last.x, last.y, last.z);
      }
    }
  }
}
export function contour(root, overlay, draw) {
  const line = new T.LineSegments(
    new T.BufferGeometry(),
    new T.LineBasicMaterial({
      color: 0xffc570,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    }),
  );
  line.visible = false;
  line.renderOrder = 2;
  overlay.add(line);
  let timer,
    frame,
    pending = false;
  function update(plane) {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    line.visible = false;
    pending = !!plane;
    if (!plane) return;
    const out = [],
      it = segments(root, plane.clone(), out);
    function step() {
      const start = performance.now();
      do {
        if (it.next().done) {
          line.geometry.dispose();
          line.geometry = new T.BufferGeometry();
          line.geometry.setAttribute(
            "position",
            new T.Float32BufferAttribute(out, 3),
          );
          pending = false;
          line.visible = out.length > 0;
          draw();
          return;
        }
      } while (performance.now() - start < 6);
      frame = requestAnimationFrame(step);
    }
    timer = setTimeout(step, 100);
  }
  return {
    update,
    line,
    get pending() {
      return pending;
    },
  };
}
