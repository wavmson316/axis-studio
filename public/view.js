import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { inspection } from "./inspection.js";
const scene = new T.Scene(),
  root = new T.Group(),
  cam = new T.PerspectiveCamera(29, 1, 1, 1e6),
  el = document.querySelector("#stage"),
  renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
renderer.outputColorSpace = T.SRGBColorSpace;
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
el.append(renderer.domElement);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const gridGroup = new T.Group();
gridGroup.name = "AXIS viewport grid";
gridGroup.renderOrder = -10;
scene.add(gridGroup);
let gridVisible = true;
function updateGrid(box) {
  for (const child of [...gridGroup.children]) {
    child.geometry?.dispose();
    for (const material of [child.material].flat()) material?.dispose();
    gridGroup.remove(child);
  }
  if (!gridVisible || !box || box.isEmpty()) return;
  const size = box.getSize(new T.Vector3());
  const extent = Math.max(size.x, size.z, size.y, 100);
  const step = extent > 5000 ? 500 : extent > 1000 ? 100 : extent > 250 ? 25 : 10;
  const span = Math.max(step * 20, Math.ceil(extent / step) * step * 1.5);
  const grid = new T.GridHelper(span, Math.max(2, Math.round(span / step)), 0x6f7880, 0x464b50);
  grid.position.y = box.min.y;
  for (const material of [grid.material].flat()) {
    material.transparent = true;
    material.opacity = 0.45;
    material.depthWrite = false;
  }
  gridGroup.add(grid);
}
export function setGridVisible(value) {
  gridVisible = Boolean(value);
  updateGrid(visibleBox());
  draw();
}
const tools = inspection(cam, renderer.domElement, draw, root);
const orbit = new OrbitControls(cam, renderer.domElement);
tools.control.addEventListener("dragging-changed", ({ value }) => {
  orbit.enabled = !value;
});
const orientation = document.getElementById("orientation");
const views = {
  iso: [-0.64, 0.31, 0.78],
  front: [-1, 0, 0],
  rear: [1, 0, 0],
  top: [0, 1, 0],
  bottom: [0, -1, 0],
  right: [0, 0, 1],
  left: [0, 0, -1],
};
orientation.onchange = () => fit(orientation.value);
// Match the assembly's Y-up convention and the existing standard views.
const compass = document.createElement("div");
compass.className = "compass";
el.append(compass);
const axes = [
  ["X", "rear", "front"],
  ["Y", "top", "bottom"],
  ["Z", "right", "left"],
].map(([axis, positive, negative]) => {
  const line = document.createElement("i");
  const button = document.createElement("button");
  line.dataset.axis = button.dataset.axis = axis;
  button.className = "view-axis";
  button.textContent = axis;
  button.title = `+${axis} / −${axis}`;
  button.onclick = () => fit(orientation.value === positive ? negative : positive);
  compass.append(line, button);
  return { button, line, direction: new T.Vector3(...views[positive]) };
});
const cameraInverse = new T.Quaternion(), screenAxis = new T.Vector3();
function orientCompass() {
  cameraInverse.copy(cam.quaternion).invert();
  for (const {button, line, direction} of axes) {
    const {x, y, z} = screenAxis.copy(direction).applyQuaternion(cameraInverse);
    button.style.transform = `translate(${x * 31}px,${-y * 31}px)`;
    button.style.zIndex = Math.round(100 + z * 90);
    line.style.transform = `rotate(${Math.atan2(-y,x)}rad) scaleX(${Math.hypot(x,y)})`;
  }
}
orbit.addEventListener("change", orientCompass);
orientCompass();
let pickMode = false,
  selected = null,
  selectedItems = new Set(),
  pickHandler = () => {},
  down = null;
const raycaster = new T.Raycaster(),
  pointer = new T.Vector2();
const snapLabels = {
  surface: "表面",
  vertex: "顶点",
  edge: "边线",
  midpoint: "中点",
  center: "中心",
};
const projected = new T.Vector3();
function screenPoint(point, rect) {
  projected.copy(point).project(cam);
  return {
    x: rect.left + (projected.x + 1) * rect.width / 2,
    y: rect.top + (1 - projected.y) * rect.height / 2,
  };
}
function trianglePoints(hit) {
  const geometry = hit.object?.geometry;
  if (!geometry?.attributes?.position || hit.faceIndex == null) return [];
  const triangle = [];
  for (let i = 0; i < 3; i++) {
    const indexValue = geometry.index
      ? geometry.index.getX(hit.faceIndex * 3 + i)
      : hit.faceIndex * 3 + i;
    const point = new T.Vector3().fromBufferAttribute(geometry.attributes.position, indexValue);
    triangle.push(hit.object.localToWorld(point));
  }
  return triangle;
}
function closestScreenPoint(a, b, x, y, rect) {
  const pa = screenPoint(a, rect), pb = screenPoint(b, rect);
  const vx = pb.x - pa.x, vy = pb.y - pa.y;
  const d = vx * vx + vy * vy || 1;
  const t = T.MathUtils.clamp(((x - pa.x) * vx + (y - pa.y) * vy) / d, 0, 1);
  return { t, distance: Math.hypot(x - (pa.x + vx * t), y - (pa.y + vy * t)) };
}
function chooseSnap(hit, clientX, clientY, rect) {
  const mode = document.querySelector("#snapMode")?.value || "smart";
  const triangle = trianglePoints(hit);
  const surface = { point: hit.point.clone(), distance: 0, kind: "surface" };
  if (mode === "surface" || !triangle.length) return surface;
  const vertices = triangle.map((point) => ({
    point: point.clone(),
    distance: Math.hypot(clientX - screenPoint(point, rect).x, clientY - screenPoint(point, rect).y),
    kind: "vertex",
  }));
  const edges = [
    [triangle[0], triangle[1]],
    [triangle[1], triangle[2]],
    [triangle[2], triangle[0]],
  ].map(([a, b]) => {
    const closest = closestScreenPoint(a, b, clientX, clientY, rect);
    return { point: a.clone().lerp(b, closest.t), distance: closest.distance, kind: "edge", edge: [a, b] };
  });
  const mids = [
    [triangle[0], triangle[1]],
    [triangle[1], triangle[2]],
    [triangle[2], triangle[0]],
  ].map(([a, b]) => {
    const point = a.clone().add(b).multiplyScalar(0.5);
    return { point, distance: Math.hypot(clientX - screenPoint(point, rect).x, clientY - screenPoint(point, rect).y), kind: "midpoint", edge: [a, b] };
  });
  const center = triangle[0].clone().add(triangle[1]).add(triangle[2]).multiplyScalar(1 / 3);
  const centerCandidate = { point: center, distance: Math.hypot(clientX - screenPoint(center, rect).x, clientY - screenPoint(center, rect).y), kind: "center" };
  const candidates = mode === "vertex" ? vertices :
    mode === "edge" ? edges :
    mode === "midpoint" ? mids :
    mode === "center" ? [centerCandidate] :
    [...vertices, ...mids, ...edges, centerCandidate];
  const best = candidates.sort((a, b) => a.distance - b.distance)[0];
  return best && best.distance <= (mode === "smart" ? 18 : 28) ? best : surface;
}
function draw() {
  renderer.clippingPlanes = tools.clipping;
  renderer.render(scene, cam);
  renderer.clippingPlanes = [];
  tools.render(renderer);
  if (
    noteGroup.children.length ||
    selectionOutline.children.length ||
    selectionBox.visible
  ) {
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(noteScene, cam);
    renderer.autoClear = true;
  }
}
orbit.addEventListener("change", draw);
orbit.addEventListener("change", () => {
  const preset = views[orientation.value];
  if (
    preset &&
    cam.position
      .clone()
      .sub(orbit.target)
      .normalize()
      .dot(new T.Vector3(...preset).normalize()) < 0.999999
  )
    orientation.value = "custom";
});
const sun = new T.DirectionalLight(0xffffff, 2.3);
sun.position.set(-3, 7, 4);
scene.add(root, sun, new T.HemisphereLight(0xfaffff, 0xc4d1de, 1.85));
const environment = new RoomEnvironment();
const environmentGenerator = new T.PMREMGenerator(renderer);
scene.environment = environmentGenerator.fromScene(environment, 0.05).texture;
environment.dispose();
environmentGenerator.dispose();
const noteScene = new T.Scene(), noteGroup = new T.Group();
noteScene.add(noteGroup);
// CAD-style structural edges live in the main scene so depth testing and
// clipping behave like the shaded model. Selection edges are kept separate in
// noteScene and are drawn on top in orange.
const edgeGroup = new T.Group();
edgeGroup.name = "AXIS structural edges";
edgeGroup.renderOrder = 3;
scene.add(edgeGroup);
let edgesVisible = false;
function clearStructuralEdges() {
  for (const child of [...edgeGroup.children]) {
    child.geometry?.dispose();
    child.material?.dispose();
    edgeGroup.remove(child);
  }
}
function updateStructuralEdges() {
  clearStructuralEdges();
  if (!edgesVisible) return;
  for (const item of root.children) {
    if (!item.visible) continue;
    item.updateWorldMatrix(true, true);
    item.traverse((object) => {
      if (!object.isMesh || !object.geometry?.attributes?.position) return;
      const geometry = new T.EdgesGeometry(object.geometry, 24);
      const line = new T.LineSegments(
        geometry,
        new T.LineBasicMaterial({
          color: 0xaeb8c2,
          transparent: true,
          opacity: 0.78,
          depthTest: true,
          depthWrite: false,
        }),
      );
      line.matrixAutoUpdate = false;
      line.matrix.copy(object.matrixWorld);
      line.renderOrder = 3;
      edgeGroup.add(line);
    });
  }
}
export function setEdgesVisible(value) {
  edgesVisible = Boolean(value);
  updateStructuralEdges();
  draw();
}
const selectionBox = new T.BoxHelper(new T.Object3D(), 0xffa451);
selectionBox.visible = false;
selectionBox.renderOrder = 7;
noteScene.add(selectionBox);
const selectionOutline = new T.Group();
selectionOutline.renderOrder = 8;
noteScene.add(selectionOutline);
function clearSelectionOutline() {
  for (const child of [...selectionOutline.children]) {
    child.geometry?.dispose();
    child.material?.dispose();
    selectionOutline.remove(child);
  }
}
function updateSelectionVisual() {
  clearSelectionOutline();
  // Selection is communicated by the orange edge outline only. A filled
  // material highlight or box obscures the model and makes CAD inspection
  // harder, so keep the original shading untouched.
  selectionBox.visible = false;
  const items = [...selectedItems].filter(
    (item) => item?.parent === root && item.visible,
  );
  if (!items.length) {
    draw();
    return;
  }
  for (const item of items) {
    item.updateWorldMatrix(true, true);
    item.traverse((object) => {
      if (!object.isMesh) return;
      const edges = new T.LineSegments(
        new T.EdgesGeometry(object.geometry, 28),
        new T.LineBasicMaterial({
          color: 0xffa451,
          depthTest: false,
          depthWrite: false,
          transparent: true,
          opacity: 0.95,
        }),
      );
      edges.matrixAutoUpdate = false;
      edges.matrix.copy(object.matrixWorld);
      selectionOutline.add(edges);
    });
  }
  if (selected && !selectedItems.has(selected)) {
    selected = [...selectedItems].at(-1) || null;
  }
  draw();
}
const noteGeometry = new T.SphereGeometry(10, 20, 14);
const noteMaterial = new T.MeshBasicMaterial({ color: 0xffb35b, depthTest: false, depthWrite: false, transparent: true, opacity: 0.92 });
export function setAnnotationPoints(points = []) {
  noteGroup.clear();
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 3) continue;
    const marker = new T.Mesh(noteGeometry, noteMaterial);
    marker.position.fromArray(point);
    marker.renderOrder = 8;
    noteGroup.add(marker);
  }
  draw();
}
renderer.domElement.addEventListener("pointerdown", (e) => {
  down =
    e.button === 0 && !tools.control.dragging
      ? e
      : null;
});
renderer.domElement.addEventListener("pointercancel", () => {
  down = null;
});
function hitAt(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, cam);
  const hit = raycaster
    .intersectObjects(root.children.filter((o) => o.visible), true)
    .find((item) => tools.accepts(item.point));
  return { hit, rect };
}
function topLevelObject(hit) {
  let object = hit?.object || null;
  while (object?.parent && object.parent !== root) object = object.parent;
  return object?.parent === root ? object : null;
}
function applyObjectSelection(object, additive = false, subtractive = false) {
  if (!object) return;
  if (subtractive) {
    selectedItems.delete(object);
    if (selected === object) selected = [...selectedItems].at(-1) || null;
  } else if (additive) {
    selectedItems.add(object);
    selected = object;
  } else {
    selectedItems.clear();
    selectedItems.add(object);
    selected = object;
  }
  updateSelectionVisual();
  pickHandler(
    selected?.userData.rev || null,
    [...selectedItems].map((item) => item.userData.rev),
  );
}
function clearObjectSelection() {
  selected = null;
  selectedItems.clear();
  updateSelectionVisual();
  pickHandler(null, []);
}
renderer.domElement.addEventListener("pointerup", (e) => {
  const start = down;
  down = null;
  if (
    !start ||
    start.pointerId !== e.pointerId ||
    Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 4
  )
    return;
  const { hit, rect } = hitAt(e.clientX, e.clientY);
  if (!hit) {
    if (!annotationMode && !tools.measuring) {
      clearObjectSelection();
      document.getElementById("info").textContent = "已取消选择";
    } else {
      document.getElementById("info").textContent = "未点中可见模型，请重新点选";
    }
    return;
  }
  if (annotationMode) {
    let object = hit.object;
    while (object.parent && object.parent !== root) object = object.parent;
    annotationMode = false;
    renderer.domElement.style.cursor = "default";
    const handler = annotationHandler;
    annotationHandler = null;
    handler?.({ revisionId: object.userData.rev, point: hit.point.toArray() });
    return;
  }
  if (tools.measuring) {
    const snap = chooseSnap(hit, e.clientX, e.clientY, rect);
    tools.addPoint(snap.point, snapLabels[snap.kind] || "表面");
    document.querySelector("#snapStatus").textContent = `吸附：${snapLabels[snap.kind] || "表面"}`;
    return;
  }
  applyObjectSelection(
    topLevelObject(hit),
    e.shiftKey,
    e.ctrlKey || e.metaKey,
  );
});
renderer.domElement.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if (annotationMode || tools.measuring) return;
  const { hit } = hitAt(e.clientX, e.clientY);
  if (hit && !selectedItems.has(topLevelObject(hit)))
    applyObjectSelection(
      topLevelObject(hit),
      e.shiftKey,
      e.ctrlKey || e.metaKey,
    );
  renderer.domElement.dispatchEvent(
    new CustomEvent("axis-contextmenu", {
      bubbles: true,
      detail: {
        x: e.clientX,
        y: e.clientY,
        ids: getSelectedRevisionIds(),
      },
    }),
  );
});
renderer.domElement.addEventListener("pointermove", (e) => {
  if (!tools.measuring || tools.control.dragging) return;
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, cam);
  const hit = raycaster
    .intersectObjects(root.children.filter((o) => o.visible), true)
    .find((item) => tools.accepts(item.point));
  if (!hit) {
    tools.setSnapPreview(null);
    document.querySelector("#snapStatus").textContent = "吸附：未命中";
    return;
  }
  const snap = chooseSnap(hit, e.clientX, e.clientY, rect);
  tools.setSnapPreview(snap.point, snap.edge);
  document.querySelector("#snapStatus").textContent = `吸附：${snapLabels[snap.kind] || "表面"}`;
});
export function setPickMode(active) {
  pickMode = Boolean(active);
  if (pickMode) tools.measure(false);
  document.getElementById("pick").classList.toggle("active", pickMode);
  renderer.domElement.style.cursor =
    pickMode || tools.measuring ? "crosshair" : "default";
}
export function pointMeasure(active) {
  tools.measure(active);
  setPickMode(false);
}
let annotationMode = false, annotationHandler = null;
export function pickAnnotation(callback) {
  annotationMode = true;
  annotationHandler = callback;
  pointMeasure(false);
  setPickMode(false);
  renderer.domElement.style.cursor = "crosshair";
  document.getElementById("info").textContent = "请在模型表面点击要批注的位置，Esc 取消";
}
export function cancelTool() {
  if (annotationMode) {
    annotationMode = false;
    annotationHandler = null;
    renderer.domElement.style.cursor = "default";
  } else if (tools.measuring) pointMeasure(false);
  else if (tools.active) tools.close();
  else if (pickMode) setPickMode(false);
  else return false;
  return true;
}
function visibleBox() {
  const box = new T.Box3();
  for (const item of root.children) if (item.visible) box.expandByObject(item);
  return box;
}
function visibilityChanged() {
  for (const item of [...selectedItems])
    if (item.parent !== root || !item.visible) selectedItems.delete(item);
  if (selected && !selectedItems.has(selected))
    selected = [...selectedItems].at(-1) || null;
  tools.clearDistance();
  tools.updateBounds(visibleBox());
  updateGrid(visibleBox());
  updateStructuralEdges();
  updateSelectionVisual();
  draw();
}
export function setPickHandler(handler) {
  pickHandler = typeof handler === "function" ? handler : () => {};
}
export function selectRevision(id) {
  selectedItems.clear();
  selected = root.children.find((o) => o.userData.rev === id) || null;
  if (selected) selectedItems.add(selected);
  updateSelectionVisual();
}
export function selectRevisions(ids = []) {
  const wanted = new Set(ids.map(Number));
  selectedItems = new Set(
    root.children.filter((item) => wanted.has(Number(item.userData.rev))),
  );
  selected = [...selectedItems].at(-1) || null;
  updateSelectionVisual();
}
export function clearSelection() {
  clearObjectSelection();
}
export function getSelectedRevisionIds() {
  return [...selectedItems].map((item) => item.userData.rev);
}
export async function exportParts(project, revisions) {
  const assembly = new T.Group();
  assembly.name = project;
  // AXIS works in millimetres; glTF stores distances in metres.
  assembly.scale.setScalar(0.001);
  for (const r of revisions) {
    const item = root.children.find(o => o.userData.rev === r.id && o.visible);
    if (!item || item.userData.compare) throw Error("请先在装配视图中显示选中的零件");
    const copy = item.clone();
    copy.name = `${r.code} ${r.name} ${r.type} V${String(r.v).padStart(2, "0")}`;
    copy.userData = { revisionId: r.id, code: r.code, version: r.v, type: r.type, status: r.status };
    assembly.add(copy);
  }
  const { GLTFExporter } = await import("three/addons/exporters/GLTFExporter.js");
  const data = await new GLTFExporter().parseAsync(assembly, { binary: true });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([data], { type: "model/gltf-binary" }));
  link.download = `${project}-${revisions.length === 1 ? revisions[0].code : "assembly"}-${Date.now()}.glb`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
export function resetVisibility() {
  root.children.forEach((o) => (o.visible = true));
  visibilityChanged();
}
export function isolateSelected() {
  const items = [...selectedItems].filter((item) => item.parent === root);
  if (!items.length) return false;
  const keep = new Set(items);
  root.children.forEach((o) => (o.visible = keep.has(o)));
  visibilityChanged();
  return true;
}
export function hideSelected() {
  const items = [...selectedItems].filter(
    (item) => item.parent === root && item.visible,
  );
  if (!items.length) return false;
  for (const item of items) item.visible = false;
  visibilityChanged();
  return true;
}
export function toggleSection() {
  return tools.toggle(visibleBox());
}
export function savedSection() {
  return tools.savePlane();
}
export function restoreSection(section) {
  return tools.restorePlane(visibleBox(), section);
}
export async function exportView(project, rows) {
  if (tools.tracing) throw Error("正在计算交线，请稍后再导出");
  const visible = new Set(
    root.children.filter((o) => o.visible).map((o) => o.userData.rev),
  );
  if (!visible.size) throw Error("当前没有可导出的可见零件");
  const items = rows.filter((r) => visible.has(r.id));
  const plane = tools.savePlane(),
    source = renderer.domElement;
  const result = document.createElement("canvas"),
    pen = result.getContext("2d");
  const scale = Math.min(2, Math.max(1, source.width / 950));
  result.width = Math.max(source.width, 720);
  const report = [];
  pen.font = `${13 * scale}px NotoAXIS`;
  function wrap(label) {
    let line = "";
    for (const letter of label) {
      if (pen.measureText(line + letter).width > result.width - 36 * scale) {
        report.push(line);
        line = "";
      }
      line += letter;
    }
    report.push(line);
  }
  wrap(
    `AXIS三维数据中心   /   ${project}    ·    ${new Date().toLocaleString("zh-CN", { hour12: false })}    ·    ${items.length} 组可见零件    ·    © 胸口睡大石`,
  );
  if (plane) {
    const n = new T.Vector3(...plane.normal);
    wrap(
      `剖切法向 (${plane.normal.map((v) => v.toFixed(4)).join(", ")})    坐标 ${n.dot(new T.Vector3(...plane.origin)).toFixed(3)} mm    保留${plane.flipped ? "负" : "正"}侧`,
    );
  }
  if (
    tools.measuring &&
    document.querySelector("#distanceText").textContent.includes("ΔX")
  )
    wrap("网格测距    " + document.querySelector("#distanceText").textContent);
  wrap(
    items
      .map(
        (r) =>
          `${r.code} ${r.type} V${String(r.v).padStart(2, "0")} (${r.status})`,
      )
      .join("    /    "),
  );
  result.height = source.height + Math.ceil(scale * (26 + 22 * report.length));
  if (result.height > 16384 || result.width * result.height > 48000000)
    throw Error("导出图过大，请缩小窗口或减少可见零件");
  pen.fillStyle = getComputedStyle(el).backgroundColor;
  pen.fillRect(0, 0, result.width, source.height);
  draw();
  pen.drawImage(source, (result.width - source.width) / 2, 0);
  pen.fillStyle = "#222222";
  pen.fillRect(0, source.height, result.width, result.height - source.height);
  pen.font = `${13 * scale}px NotoAXIS`;
  report.forEach((line, i) => {
    pen.fillStyle = i === 0 ? "#ffae61" : "#eeeeee";
    pen.fillText(line, 18 * scale, source.height + (27 + i * 22) * scale);
  });
  const blob = await new Promise((resolve) =>
    result.toBlob(resolve, "image/png"),
  );
  if (!blob) throw Error("无法生成图片，请缩小窗口后重试");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `AXIS三维数据中心-${project}-${Date.now()}.png`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
export function measureSelected() {
  const items = [...selectedItems].filter((item) => item.parent === root);
  if (!items.length) return null;
  const box = new T.Box3();
  for (const item of items) box.expandByObject(item);
  const size = box.getSize(new T.Vector3());
  return { x: size.x, y: size.y, z: size.z };
}
export function fit(view = "iso") {
  if (!root.children.length) return;
  const b = visibleBox();
  if (b.isEmpty()) return;
  if (typeof view !== "string" || !views[view]) view = "iso";
  orientation.value = view;
  const r = Math.max(b.getSize(new T.Vector3()).length() / 2, 0.01);
  b.getCenter(orbit.target);
  const direction = new T.Vector3(...views[view]).normalize();
  if (Math.abs(direction.y) === 1) direction.z = 0.00001;
  direction.normalize();
  const right = new T.Vector3().crossVectors(cam.up, direction).normalize();
  const up = new T.Vector3().crossVectors(direction, right);
  const slope = Math.tan(T.MathUtils.degToRad(cam.fov / 2));
  let distance = r;
  // Frame all eight corners at the current aspect ratio with space for controls.
  for (const x of [b.min.x, b.max.x])
    for (const y of [b.min.y, b.max.y])
      for (const z of [b.min.z, b.max.z]) {
        const p = new T.Vector3(x, y, z).sub(orbit.target);
        const span = Math.max(
          Math.abs(p.dot(right)) / cam.aspect,
          Math.abs(p.dot(up)),
        );
        distance = Math.max(distance, p.dot(direction) + span / (0.8 * slope));
      }
  cam.position.copy(orbit.target).addScaledVector(direction, distance);
  cam.near = r / 500;
  cam.far = r * 100;
  cam.updateProjectionMatrix();
  orbit.update();
  draw();
}
new ResizeObserver(() => {
  if (!el.clientWidth || !el.clientHeight) return;
  renderer.setSize(el.clientWidth, el.clientHeight, false);
  tools.resize();
  const previousAspect = cam.aspect;
  cam.aspect = el.clientWidth / el.clientHeight;
  const scale = Math.min(1.5, previousAspect) / Math.min(1.5, cam.aspect);
  cam.position.sub(orbit.target).multiplyScalar(scale).add(orbit.target);
  cam.updateProjectionMatrix();
  draw();
}).observe(el);
const colors = {
  paint: 0x407caa,
  dark: 0x17212c,
  rubber: 0x262930,
  metal: 0xbcc6d0,
  glass: 0x273f54,
  light: 0xfaffff,
};
const quality = document.querySelector("#quality"),
  shading = document.querySelector("#shading");
const levels = { fast: [0.2, 0.5], standard: [0.02, 0.2], fine: [0.005, 0.08] };
const autoWire = (r) => r.view && r.previewStatus === "已生成 OBJ 预览";
const adjustable = (r) =>
  autoWire(r) || /\.(step|stp|igs|iges)$/i.test((r.view || r.src).label);
async function parse(r, level) {
  const ext = (r.view || r.src).label.split(".").pop().toLowerCase();
  if (!["stp", "step", "igs", "iges", "stl", "glb", "obj"].includes(ext))
    throw Error("缺预览件");
  const response =
    autoWire(r) && level !== "standard"
      ? await fetch(`/mesh/${r.id}/${level}`, { method: "POST" })
      : await fetch("/file/" + r.id + "/view?preview=1");
  if (!response.ok) throw Error("转换失败");
  const data = await response.arrayBuffer();
  let obj;
  if (ext === "glb") {
    const m = new T.LoadingManager();
    m.setURLModifier((url) => {
      if (!/^(blob:|data:)/.test(url)) throw Error("外部资源");
      return url;
    });
    obj = (await new GLTFLoader(m).parseAsync(data, "")).scene;
    obj.scale.multiplyScalar(1000);
  } else if (ext === "obj")
    obj = new OBJLoader().parse(new TextDecoder().decode(data));
  else if (ext === "stl") obj = new T.Mesh(new STLLoader().parse(data));
  else {
    const result = await new Promise((resolve, reject) => {
      const w = new Worker("/cad-worker.js");
      w.onmessage = (e) => {
        w.terminate();
        if (e.data.success) resolve(e.data);
        else reject(Error("解析失败"));
      };
      w.onerror = () => {
        w.terminate();
        reject(Error());
      };
      w.postMessage(
        {
          format: ext.startsWith("s") ? "step" : "iges",
          buffer: new Uint8Array(data),
          params: {
            linearUnit: "millimeter",
            linearDeflectionType: "absolute_value",
            linearDeflection: levels[level][0],
            angularDeflection: levels[level][1],
          },
        },
        [data],
      );
    });
    obj = new T.Group();
    for (const a of result.meshes) {
      const g = new T.BufferGeometry();
      g.setAttribute(
        "position",
        new T.Float32BufferAttribute(a.attributes.position.array, 3),
      );
      g.setIndex(Array.from(a.index.array));
      if (
        a.attributes.normal?.array?.length ===
        a.attributes.position.array.length
      )
        g.setAttribute(
          "normal",
          new T.Float32BufferAttribute(a.attributes.normal.array, 3),
        );
      else g.computeVertexNormals();
      obj.add(new T.Mesh(g));
    }
  }
  obj.traverse((o) => {
    if (o.isMesh && r.demo !== "300sl") o.material = r.compareColor !== undefined
      ? new T.MeshStandardMaterial({ color: r.compareColor, side: T.DoubleSide, roughness: 0.4,
          transparent: r.compareOpacity < 1, opacity: r.compareOpacity, depthWrite: r.compareOpacity >= 1 })
      : new T.MeshStandardMaterial({ color: (r.project === "A01 演示车型" && colors[o.name]) || 0x789bb6,
          side: T.DoubleSide, roughness: 0.44 });
  });
  if (r.transform) {
    obj.position.add(new T.Vector3(...(r.transform.position || [0, 0, 0])));
    const [rx, ry, rz] = r.transform.rotation || [0, 0, 0];
    obj.rotation.set(T.MathUtils.degToRad(rx), T.MathUtils.degToRad(ry), T.MathUtils.degToRad(rz));
  }
  if (new T.Box3().setFromObject(obj).isEmpty()) throw Error();
  return obj;
}
let epoch = 0;
function release(o) {
  o.traverse((x) => {
    x.geometry?.dispose();
    for (const m of [x.material].flat())
      if (m) {
        for (const t of Object.values(m)) if (t?.isTexture) t.dispose();
        m.dispose();
      }
  });
}
const stripe = {
  axis: { value: new T.Vector2(0, 1) },
  frequency: { value: 10 },
  phase: { value: 0 },
};
const zebra = new T.MeshStandardMaterial({ side: T.DoubleSide });
// Reflect the eye vector about the interpolated surface normal in view space.
zebra.onBeforeCompile = (shader) => {
  Object.assign(shader.uniforms, stripe);
  shader.fragmentShader =
    `uniform vec2 axis; uniform float frequency, phase;\n` +
    shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      `
      vec3 reflected=reflect(-normalize(vViewPosition),normal);
      float cycles=dot(reflected.xy,axis)*frequency+phase;
      float edge=clamp(fwidth(cycles)*3.14159,0.002,1.0);
      float band=smoothstep(-edge,edge,cos(6.2831853*cycles));
      band=mix(band,0.5,smoothstep(0.35,0.85,fwidth(cycles)));
      outgoingLight=vec3(mix(0.006,0.97,band));
      #include <opaque_fragment>`,
    );
};
const styles = {
  original: null,
  zebra,
  clay: new T.MeshStandardMaterial({
    color: 0xd2ccc2,
    roughness: 0.78,
    side: T.DoubleSide,
  }),
  normal: new T.MeshNormalMaterial({ side: T.DoubleSide }),
  ghost: new T.MeshPhongMaterial({
    color: 0x448fc8,
    side: T.DoubleSide,
    transparent: true,
    opacity: 0.27,
    depthWrite: false,
  }),
  wire: new T.MeshBasicMaterial({ color: 0x9addce, wireframe: true }),
};
function apply() {
  scene.overrideMaterial = styles[shading.value];
  const active = shading.value === "zebra";
  document.querySelector("#stripes").hidden = !active;
  document.querySelector("#zebra").classList.toggle("active", active);
  draw();
}
let previous = "original";
shading.onchange = () => {
  if (shading.value !== "zebra") previous = shading.value;
  apply();
};
document.querySelector("#zebra").onclick = () => {
  shading.value = shading.value === "zebra" ? previous : "zebra";
  apply();
};
document.querySelector("#stripes").oninput = () => {
  const degrees = Number(document.querySelector("#angle").value),
    a = (degrees * Math.PI) / 180;
  document.querySelector("#degrees").value = degrees + "°";
  stripe.axis.value.set(Math.sin(a), Math.cos(a));
  stripe.frequency.value = Number(document.querySelector("#density").value);
  stripe.phase.value = Number(document.querySelector("#phase").value) / 100;
  draw();
};
export async function show(rows, info, reset) {
  const n = ++epoch;
  tools.invalidateContour();
  tools.clearDistance();
  const level = quality.value;
  document.getElementById("exportView").disabled = true;
  quality.disabled = !rows.some(adjustable);
  const faces = document.querySelector("#faces");
  faces.textContent = "";
  const comparing = rows.some((r) => r.compareColor !== undefined);
  for (const o of [...root.children])
    if (!rows.some((r) => r.id === o.userData.rev)) {
      root.remove(o);
      release(o);
    }
  updateStructuralEdges();
  draw();
  let errors = [];
  for (const r of rows) {
    const old = root.children.find((o) => o.userData.rev === r.id);
    if (old && old.userData.compare === comparing && (!adjustable(r) || old.userData.level === level)) continue;
    info("载入 " + r.name);
    try {
      const obj = await parse(r, level);
      if (n !== epoch) {
        release(obj);
        return;
      }
      obj.userData.rev = r.id;
      obj.userData.level = level;
      obj.userData.compare = comparing;
      if (old) {
        obj.visible = old.visible;
        root.remove(old);
        release(old);
      }
      root.add(obj);
      if (!old && root.children.length === 1) fit();
    } catch (e) {
      if (n !== epoch) return;
      errors.push(
        r.name +
          " · " +
          (old
            ? "精度切换失败，保留原网格"
            : e.message === "缺预览件"
              ? r.previewStatus || "缺预览件"
              : "解析失败"),
      );
    }
  }
  selectedItems = new Set(
    [...selectedItems].filter((item) => item.parent === root),
  );
  if (selected && !selectedItems.has(selected))
    selected = [...selectedItems].at(-1) || null;
  updateSelectionVisual();
  updateStructuralEdges();
  tools.updateBounds(visibleBox());
  updateGrid(visibleBox());
  if (reset) fit();
  let triangles = 0;
  root.traverse((o) => {
    if (o.isMesh)
      triangles +=
        (o.geometry.index || o.geometry.attributes.position).count / 3;
  });
  faces.textContent =
    Math.round(triangles).toLocaleString() +
    " 个三角面" +
    (quality.disabled
      ? " · 原始网格"
      : rows.some((r) => !adjustable(r))
        ? " · 部分为固定网格"
        : "");
  apply();
  document.getElementById("exportView").disabled = false;
  info(
    `已显示 ${root.children.filter((o) => o.visible).length} / ${rows.length} 组` +
      (errors.length ? " · " + errors.join("，") : ""),
  );
  return true;
}
