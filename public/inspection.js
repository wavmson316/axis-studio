import * as T from "three";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { contour } from "./contour.js";

const $ = (id) => document.getElementById(id);
const axes = {
  X: new T.Vector3(1, 0, 0),
  Y: new T.Vector3(0, 1, 0),
  Z: new T.Vector3(0, 0, 1),
};
const mm = (value) => Number(value.toFixed(3));

// Render overlays separately: model clipping and override materials must never affect the handles.
export function inspection(camera, canvas, draw, root) {
  const overlay = new T.Scene(),
    anchor = new T.Group();
  const cutLine = contour(root, overlay, draw);
  const updateContour = () =>
    cutLine.update(
      enabled && $("cutLine").getAttribute("aria-pressed") === "true"
        ? plane
        : null,
    );
  const plane = new T.Plane(),
    normal = new T.Vector3(),
    center = new T.Vector3(),
    size = new T.Vector3();
  const sheet = new T.Mesh(
    new T.PlaneGeometry(1, 1),
    new T.MeshBasicMaterial({
      color: 0x60ebd1,
      transparent: true,
      opacity: 0.11,
      side: T.DoubleSide,
      depthWrite: false,
      depthTest: false,
    }),
  );
  const outline = new T.LineSegments(
    new T.EdgesGeometry(sheet.geometry),
    new T.LineBasicMaterial({
      color: 0x7affdf,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
    }),
  );
  outline.renderOrder = 1;
  sheet.add(outline);
  anchor.add(sheet);
  const control = new TransformControls(camera, canvas);
  control.getHelper().traverse((o) => {
    if (o.name === "Z" && o.material?.color && o.material.visible)
      o.material.color.set(0xffbc53);
  });
  control.setSpace("local");
  control.enabled = anchor.visible = false;
  overlay.add(anchor, control.getHelper());
  let enabled = false,
    flipped = false,
    guide = true,
    axis = "X",
    baseAxis = "X",
    min = 0,
    max = 0,
    position = 0;
  const range = $("planeRange"),
    input = $("planePosition");
  const pressed = (id, state) => $(id).setAttribute("aria-pressed", state);
  function syncPlane() {
    normal.copy(axes.Z).applyQuaternion(anchor.quaternion).normalize();
    // For any normal, project the bounding box onto that normal, and size the two in-plane edges.
    const span = (dir) =>
      Math.abs(dir.x) * size.x +
      Math.abs(dir.y) * size.y +
      Math.abs(dir.z) * size.z;
    const half = Math.max(span(normal) / 2, 0.001);
    min = center.dot(normal) - half;
    max = center.dot(normal) + half;
    position = normal.dot(anchor.position);
    const edge = Math.max(size.length() * 0.04, 0.001);
    const extent = (dir) =>
      span(dir.clone().applyQuaternion(anchor.quaternion)) +
      edge * 2 +
      2 *
        Math.abs(
          anchor.position
            .clone()
            .sub(center)
            .dot(dir.clone().applyQuaternion(anchor.quaternion)),
        );
    sheet.scale.set(extent(axes.X), extent(axes.Y), 1);
    plane.setFromNormalAndCoplanarPoint(
      normal.clone().multiplyScalar(flipped ? -1 : 1),
      anchor.position,
    );
    range.min = min;
    range.max = max;
    range.value = position;
    input.value = mm(position);
    input.min = Math.floor(min * 1000) / 1000;
    input.max = Math.ceil(max * 1000) / 1000;
    $("offsetLabel").textContent = axes[axis] ? axis : "法向";
    input.title = `沿${$("offsetLabel").textContent}的绝对坐标：${mm(min)} 至 ${mm(max)} mm`;
    for (const b of document.querySelectorAll("[data-normal]"))
      b.setAttribute("aria-pressed", b.dataset.normal === axis);
    pressed("reversePlane", flipped);
    updateContour();
    clearDistance();
    draw();
  }
  function move(value) {
    if (!Number.isFinite(value)) value = position;
    anchor.position.addScaledVector(
      normal,
      T.MathUtils.clamp(value, min, max) - position,
    );
    syncPlane();
  }
  function mode(rotating) {
    control.setMode(rotating ? "rotate" : "translate");
    control.showX = control.showY = rotating;
    control.showZ = !rotating;
    pressed("slidePlane", !rotating);
    pressed("turnPlane", rotating);
    draw();
  }
  function showGuide(visible) {
    guide = visible;
    anchor.visible = control.enabled = enabled && guide;
    if (control.enabled) control.attach(anchor);
    else control.detach();
    pressed("planeGuide", guide);
    draw();
  }
  function setAxis(name) {
    axis = name;
    if (axes[name]) baseAxis = name;
    const n = axes[name] || camera.getWorldDirection(new T.Vector3());
    anchor.quaternion.setFromUnitVectors(axes.Z, n);
    anchor.position.copy(center);
    mode(false);
    showGuide(true);
    syncPlane();
  }
  function rotateBy(name, degrees) {
    const angle = Number(degrees);
    if (!Number.isFinite(angle) || !angle) return;
    const direction = axes[name];
    if (!direction) return;
    anchor.quaternion.premultiply(
      new T.Quaternion().setFromAxisAngle(direction, T.MathUtils.degToRad(angle)),
    );
    axis = "custom";
    syncPlane();
  }
  function resetOrientation() {
    setAxis(baseAxis);
    for (const id of ["rotateX", "rotateY", "rotateZ"])
      $(id).value = "0";
  }
  function close() {
    if (control.dragging) control.pointerUp(null);
    enabled = false;
    updateContour();
    $("sliceBar").hidden = true;
    pressed("section", false);
    showGuide(false);
    clearDistance();
    draw();
  }
  function updateBounds(box, reset = false) {
    if (!enabled) return;
    if (box.isEmpty()) {
      close();
      return;
    }
    box.getCenter(center);
    box.getSize(size);
    if (reset) anchor.position.copy(center);
    syncPlane();
    if (position < min || position > max) {
      anchor.position.copy(center);
      syncPlane();
    }
  }
  function toggle(box) {
    if (enabled) {
      close();
      return false;
    }
    if (box.isEmpty()) return null;
    enabled = true;
    flipped = false;
    box.getCenter(center);
    box.getSize(size);
    $("sliceBar").hidden = false;
    pressed("section", true);
    setAxis("X");
    return true;
  }
  function savePlane() {
    if (!enabled) return null;
    return {
      origin: anchor.position.toArray(),
      normal: normal.toArray(),
      flipped,
    };
  }
  function restorePlane(box, state) {
    if (!state || box.isEmpty()) return false;
    if (!enabled) toggle(box);
    const n = new T.Vector3().fromArray(state.normal).normalize();
    axis =
      Object.keys(axes).find((k) => axes[k].distanceTo(n) < 1e-8) || "custom";
    flipped = state.flipped;
    anchor.position.fromArray(state.origin);
    anchor.quaternion.setFromUnitVectors(axes.Z, n);
    syncPlane();
    return true;
  }
  control.addEventListener("change", () => {
    if (!control.dragging) draw();
  });
  control.addEventListener("objectChange", () => {
    if (control.mode === "rotate") {
      axis = "custom";
      syncPlane();
    } else {
      const current = normal.dot(anchor.position);
      anchor.position.addScaledVector(
        normal,
        T.MathUtils.clamp(current, min, max) - current,
      );
      syncPlane();
    }
  });
  for (const b of document.querySelectorAll("[data-normal]"))
    b.onclick = () => setAxis(b.dataset.normal);
  $("slidePlane").onclick = () => {
    showGuide(true);
    mode(false);
  };
  $("turnPlane").onclick = () => {
    showGuide(true);
    mode(true);
  };
  $("applyPlaneRotation").onclick = () => {
    for (const name of ["X", "Y", "Z"]) {
      const input = $(`rotate${name}`);
      rotateBy(name, input.valueAsNumber);
      input.value = "0";
    }
  };
  $("rotate90").onclick = () => rotateBy(axis === "X" || axis === "Y" || axis === "Z" ? axis : "Z", 90);
  $("resetPlaneRotation").onclick = resetOrientation;
  $("centerPlane").onclick = () => {
    anchor.position.copy(center);
    syncPlane();
  };
  $("reversePlane").onclick = () => {
    flipped = !flipped;
    syncPlane();
  };
  $("planeGuide").onclick = () => showGuide(!guide);
  $("cutLine").onclick = () => {
    pressed("cutLine", $("cutLine").getAttribute("aria-pressed") !== "true");
    updateContour();
    draw();
  };
  range.oninput = () => move(range.valueAsNumber);
  input.onchange = () => move(input.valueAsNumber);
  input.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      move(position + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1));
    }
  };
  canvas.addEventListener("pointercancel", () => {
    if (control.dragging) control.pointerUp(null);
  });
  const marks = new T.Group();
  overlay.add(marks);
  const preview = new T.Mesh(
    new T.SphereGeometry(1, 16, 10),
    new T.MeshBasicMaterial({ color: 0xff9f43, depthTest: false, depthWrite: false }),
  );
  preview.renderOrder = 6;
  preview.visible = false;
  marks.add(preview);
  const snapEdge = new T.Line(
    new T.BufferGeometry(),
    new T.LineBasicMaterial({ color: 0xffa451, depthTest: false, depthWrite: false }),
  );
  snapEdge.renderOrder = 7;
  snapEdge.visible = false;
  marks.add(snapEdge);
  const points = [],
    dots = [0xffce76, 0x79ffe0].map((color) => {
      const dot = new T.Mesh(
        new T.SphereGeometry(1, 16, 10),
        new T.MeshBasicMaterial({ color, depthTest: false, depthWrite: false }),
      );
      dot.renderOrder = 4;
      marks.add(dot);
      return dot;
    });
  const line = new T.Line(
    new T.BufferGeometry(),
    new T.LineBasicMaterial({
      color: 0xffce76,
      depthTest: false,
      depthWrite: false,
    }),
  );
  line.renderOrder = 3;
  const distanceGuide = new T.Line(new T.BufferGeometry(), new T.LineBasicMaterial({
    color: 0xbbc8d2, depthTest: false, depthWrite: false, transparent: true, opacity: 0.65,
  }));
  let lastSnap = "表面";
  marks.add(line, distanceGuide);
  function clearDistance() {
    points.length = 0;
    for (const dot of dots) dot.visible = false;
    distanceGuide.visible = line.visible = false;
    marks.visible = false;
    preview.visible = false;
    snapEdge.visible = false;
    $("distanceText").textContent = "在模型表面点选起点";
    $("snapStatus").textContent = "吸附：智能";
  }
  clearDistance();
  function measure(active) {
    $("distanceBar").hidden = !active;
    pressed("measure", active);
    clearDistance();
    draw();
  }
  function distanceSummary(delta, snap) {
    const mode = $("measureType")?.value || "direct";
    const axis = mode === "x" || mode === "y" || mode === "z" ? mode : null;
    const value = axis ? Math.abs(delta[axis]) : delta.length();
    const label = axis ? `${axis.toUpperCase()} 轴距离` : "直线距离";
    return `${label} ${value.toFixed(2)} mm　ΔX ${mm(delta.x)}　ΔY ${mm(delta.y)}　ΔZ ${mm(delta.z)}　· ${snap}`;
  }
  function refreshDistance() {
    if (points.length !== 2) return;
    const delta = points[1].clone().sub(points[0]);
    const axis = $("measureType").value;
    const end = points[0].clone();
    distanceGuide.visible = ["x", "y", "z"].includes(axis);
    if (distanceGuide.visible) {
      end[axis] = points[1][axis];
      distanceGuide.geometry.setFromPoints([end, points[1]]);
      distanceGuide.geometry.computeBoundingSphere();
    } else end.copy(points[1]);
    line.geometry.setFromPoints([points[0], end]);
    line.geometry.computeBoundingSphere();
    $("distanceText").textContent = distanceSummary(delta, lastSnap);
    draw();
  }
  function addPoint(point, snap = "表面") {
    if (points.length === 2) clearDistance();
    points.push(point.clone());
    lastSnap = snap;
    dots[0].visible = true;
    marks.visible = true;
    preview.visible = false;
    dots[points.length - 1].position.copy(point);
    line.visible = dots[1].visible = points.length === 2;
    if (points.length === 1)
      $("distanceText").textContent = `已选${snap}，再点选终点`;
    else return refreshDistance();
    draw();
  }
  function setSnapPreview(point, edge = null) {
    if (!point || $("distanceBar").hidden) {
      preview.visible = false;
      snapEdge.visible = false;
      draw();
      return;
    }
    preview.position.copy(point);
    preview.visible = true;
    if (Array.isArray(edge) && edge.length === 2) {
      snapEdge.geometry.setFromPoints(edge);
      snapEdge.geometry.computeBoundingSphere();
      snapEdge.visible = true;
    } else {
      snapEdge.visible = false;
    }
    marks.visible = true;
    draw();
  }
  $("clearDistance").onclick = () => {
    clearDistance();
    draw();
  };
  $("measureType")?.addEventListener("change", () => refreshDistance());
  function render(renderer) {
    if (!marks.visible && !anchor.visible && !cutLine.line.visible) return;
    for (const dot of dots)
      dot.scale.setScalar(
        (camera.position.distanceTo(dot.position) *
          2 *
          Math.tan(T.MathUtils.degToRad(camera.fov / 2)) *
          5) /
          Math.max(canvas.clientHeight, 1),
      );
    if (preview.visible)
      preview.scale.setScalar(
        (camera.position.distanceTo(preview.position) *
          2 *
          Math.tan(T.MathUtils.degToRad(camera.fov / 2)) *
          6) /
          Math.max(canvas.clientHeight, 1),
      );
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(overlay, camera);
    renderer.autoClear = true;
  }
  return {
    control,
    render,
    toggle,
    close,
    updateBounds,
    measure,
    addPoint,
    clearDistance,
    setSnapPreview,
    savePlane,
    restorePlane,
    get tracing() {
      return cutLine.pending;
    },
    invalidateContour: () => cutLine.update(null),
    get clipping() {
      return enabled ? [plane] : [];
    },
    get active() {
      return enabled;
    },
    get measuring() {
      return !$("distanceBar").hidden;
    },
    accepts: (point) => !enabled || plane.distanceToPoint(point) >= 0,
    resize: () =>
      control.setSize(
        T.MathUtils.clamp(640 / Math.max(canvas.clientHeight, 1), 0.65, 1.8),
      ),
  };
}
