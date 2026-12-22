import { renderTree, openProject, toggleBranch, revealPart, expandTree } from "./catalog-tree.js";
import { notify as alert } from "./i18n.js";
import {
  fit,
  hideSelected,
  isolateSelected,
  measureSelected,
  pointMeasure,
  cancelTool,
  resetVisibility,
  setPickHandler,
  setPickMode,
  show,
  toggleSection,
  savedSection,
  restoreSection,
  exportView,
  exportParts,
  pickAnnotation,
  setAnnotationPoints,
  setGridVisible,
  setEdgesVisible,
  selectRevisions,
  getSelectedRevisionIds,
  clearSelection,
} from "./view.js";
const $ = (s) => document.querySelector("#" + s),
  esc = (x) =>
    String(x)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;"),
  dlg = document.querySelector("dialog"),
  key = (r) => r.code + "|" + r.type,
  stamp = (r) =>
    new Date(r.time ?? r).toLocaleString("zh-CN", { hour12: false }),
  ver = (r) => "V" + String(r.v).padStart(2, "0");
let rows = [],
  snaps = [],
  project,
  focusKey,
  focusRevisionId,
  filter = "全部",
  groupFilter = "全部",
  variantFilter = "全部",
  choice = new Map(),
  visible = [],
  lastSync,
  compareActive = false,
  currentUser = null;
let projects = [], selection = new Set();
const projectRole = () => projects.find(p => p.name === project)?.role || currentUser.role;
const canEdit = () => ["admin", "manager", "editor"].includes(projectRole());
function focusPart(r, selectedIds = r ? [r.id] : []) {
  focusKey = r && key(r);
  focusRevisionId = r?.id || null;
  selection = new Set(selectedIds);
}
const workspace = document.querySelector(".window");
if (window.axisPreferences) document.body.classList.add("desktop");
const compact = window.matchMedia("(max-width:980px)");
const shortcutDefaults = {
  focus: "F",
  section: "S",
  measure: "M",
  edges: "E",
  grid: "G",
  zebra: "Z",
  pick: "Q",
  isolate: "I",
  hide: "H",
  wholeView: "A",
  fit: "HOME",
  escape: "ESC",
  search: "CTRL+K",
};
const shortcutStorageKey = "axis-shortcuts";
function normalizeShortcut(value) {
  let text = String(value || "").trim().toUpperCase().replace(/\s+/g, "");
  if (!text) return "";
  text = text.replaceAll("CONTROL", "CTRL").replaceAll("ESCAPE", "ESC");
  const parts = text.split("+").filter(Boolean);
  const key = parts.pop() || "";
  const modifiers = ["CTRL", "ALT", "SHIFT"].filter((name) => parts.includes(name));
  return [...modifiers, key].join("+");
}
function loadShortcuts() {
  try {
    const saved = JSON.parse(localStorage.getItem(shortcutStorageKey) || "{}");
    return Object.fromEntries(
      Object.entries(shortcutDefaults).map(([name, fallback]) => [
        name,
        normalizeShortcut(saved[name] || fallback),
      ]),
    );
  } catch {
    return { ...shortcutDefaults };
  }
}
let shortcuts = loadShortcuts();
function saveShortcuts(next) {
  shortcuts = Object.fromEntries(
    Object.entries(shortcutDefaults).map(([name, fallback]) => [
      name,
      normalizeShortcut(next[name] || fallback),
    ]),
  );
  localStorage.setItem(shortcutStorageKey, JSON.stringify(shortcuts));
}
function eventShortcut(event) {
  let key = event.key.toUpperCase();
  if (key === " ") key = "SPACE";
  if (key === "ESCAPE") key = "ESC";
  if (key === "CONTROL" || key === "SHIFT" || key === "ALT") return "";
  return [
    event.ctrlKey ? "CTRL" : "",
    event.altKey ? "ALT" : "",
    event.shiftKey ? "SHIFT" : "",
    key,
  ].filter(Boolean).join("+");
}
function matchesShortcut(event, value) {
  return eventShortcut(event) === normalizeShortcut(value);
}
function shortcutLabel(value) {
  return String(value || "").replaceAll("CTRL", "Ctrl").replaceAll("SHIFT", "Shift").replaceAll("ALT", "Alt");
}
function panel(side, open) {
  workspace.classList.toggle("no-" + side, !open);
  $(side === "left" ? "toggleLeft" : "toggleRight").setAttribute(
    "aria-expanded",
    open,
  );
}
function matchWindow() {
  panel("left", !compact.matches);
  panel("right", !compact.matches);
}
matchWindow();
compact.onchange = matchWindow;
for (const side of ["left", "right"]) {
  $(side === "left" ? "toggleLeft" : "toggleRight").onclick = () => {
    if (compact.matches) panel(side === "left" ? "right" : "left", false);
    panel(side, workspace.classList.contains("no-" + side));
  };
}
function focusView(active) {
  workspace.classList.toggle("focus", active);
  $("focusView").setAttribute("aria-pressed", active);
  $("focusView").title = active ? "退出专注看图 (Esc)" : "专注看图 (F)";
}
$("focusView").onclick = () =>
  focusView(!workspace.classList.contains("focus"));
const shortcutActions = {
  focus: () => $("focusView").click(),
  section: () => $("section").click(),
  measure: () => $("measure").click(),
  edges: () => $("edges").click(),
  grid: () => $("grid").click(),
  zebra: () => $("zebra").click(),
  pick: () => $("pick").click(),
  isolate: () => $("isolate").click(),
  hide: () => $("hide").click(),
  wholeView: () => $("wholeView").click(),
  fit: () => $("fit").click(),
};
document.addEventListener("keydown", (e) => {
  if (dlg.open || e.isComposing || e.repeat) return;
  if (matchesShortcut(e, shortcuts.search)) {
    e.preventDefault();
    $("search").focus();
    $("search").select();
  } else if (matchesShortcut(e, shortcuts.escape)) {
    if (cancelTool()) {
      $("info").textContent = "已退出当前工具";
      return;
    }
    if (compareActive) {
      compareActive = false;
      render(true, true);
      $("info").textContent = "已退出版本叠加比较";
      return;
    }
    focusView(false);
    if (compact.matches) matchWindow();
  } else if (!e.target.matches("textarea, input, select")) {
    const action = Object.keys(shortcutActions).find((name) =>
      matchesShortcut(e, shortcuts[name]),
    );
    if (action) {
      e.preventDefault();
      shortcutActions[action]();
    }
  }
});
const group = () => rows.filter((r) => r.project === project),
  groupOf = (r) =>
    r.system || (/轮|底盘|悬架|制动/.test(r.name)
      ? "底盘与车轮"
      : /内饰|座椅|仪表|门板/.test(r.name)
        ? "内饰系统"
        : "外覆盖件"),
  heads = () => [
    ...new Map(
      group()
        .reverse()
        .map((r) => [key(r), r]),
    ).values(),
  ],
  releasedHeads = () => [...new Map(group().reverse().filter(r => r.status === "已发布").map(r => [key(r), r])).values()],
  ids = () => [...choice.values()].map((r) => r.id);
const size = (n) =>
  n < 1024
    ? `${n} B`
    : n < 1024 ** 2
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1024 ** 2).toFixed(2)} MB`;
function renderDetails(r) {
  const pane = $("details");
  if (!pane) return;
  if (!r) {
    pane.innerHTML =
      '<div class="pane-title">属性与文件</div><div class="right-section"><h3>当前选择</h3><p>从左侧零件目录选择一个零件查看属性和版本。</p></div>';
    return;
  }
  const direct = /\.(obj|stl|glb|step|stp|iges|igs)$/i.test(r.src.label);
  pane.innerHTML = `<div class="pane-title">属性与文件</div>
    <div class="right-section">
      <div class="detail-kicker">${esc(r.type)} · ${ver(r)}</div>
      <h3 class="detail-name">${esc(r.name)}</h3>
      <p class="detail-code">${esc(r.code)}</p>
      <span class="state ${r.status === "已发布" ? "released" : r.status === "已退回" ? "rejected" : ""}">${esc(r.status || "已发布")}</span>
      ${r.status !== "已发布" && !r.locked && canEdit() && (r.authorId === currentUser.id || currentUser.role === "admin")
        ? `<div class="submission-actions">${r.status === "待评审"
          ? '<button id="withdrawRevision">撤回提交</button>'
          : '<button id="trashRevision" class="remove">移入回收站</button>'}</div>` : ""}
    </div>
    <div class="right-section">
      <h3>零件属性</h3>
      <dl class="property-grid">
        <dt>项目</dt><dd translate="no">${esc(r.project)}</dd>
        <dt>版本</dt><dd>${ver(r)}</dd>
        <dt>提交人</dt><dd translate="no">${esc(r.author)}</dd>
        <dt>提交时间</dt><dd>${stamp(r)}</dd>
        ${r.releasedAt ? `<dt>发布时间</dt><dd>${stamp(r.releasedAt)}</dd>` : ""}
        ${r.withdrawnAt ? `<dt>撤回提交</dt><dd>${esc(r.withdrawnBy)} · ${stamp(r.withdrawnAt)}</dd>` : ""}
        <dt>变更说明</dt><dd translate="no">${esc(r.note)}</dd>
        <dt>总成</dt><dd>${esc(r.system || "未分类")}</dd>
        <dt>适用配置</dt><dd>${esc(r.variant || "通用")}</dd>
        ${r.assemblyPath ? `<dt>装配路径</dt><dd>${esc(r.assemblyPath)}</dd>` : ""}
        ${r.src.hash ? `<dt>文件校验</dt><dd class="hash" title="${esc(r.src.hash)}">${esc(r.src.hash.slice(0, 12))}…</dd>` : ""}
        ${r.locked ? `<dt>版本锁定</dt><dd>${esc(r.lockedBy || "项目负责人")} · ${stamp(r.lockedAt)}</dd>` : ""}
        ${r.reviewedAt ? `<dt>评审人</dt><dd>${esc(r.reviewer)}</dd><dt>评审时间</dt><dd>${stamp(r.reviewedAt)}</dd><dt>评审说明</dt><dd>${esc(r.reviewNote || "—")}</dd>` : ""}
      </dl>
    </div>
    ${r.previewMeta ? `<div class="right-section"><h3>预览来源</h3><dl class="property-grid"><dt>生成方式</dt><dd>${esc(r.previewMeta.type || "未知")}</dd><dt>校验状态</dt><dd>${r.previewMeta.verified ? "与当前源文件绑定" : "用户附带，待部门确认对应关系"}</dd></dl></div>` : ""}
    ${r.upstreams?.length ? `<div class="right-section"><h3>上游依据</h3><div class="relation-list">${r.upstreams.map((x) => `<button type="button" data-goto-revision="${x.id}" class="relation ${x.hasNewer ? "stale" : ""}">${esc(x.code)} · ${esc(x.type)} V${String(x.v).padStart(2, "0")}${x.hasNewer ? ` · 已有 V${String(x.latestV).padStart(2, "0")}` : " · 当前"}</button>`).join("")}</div></div>` : ""}
    ${r.downstreams?.length ? `<div class="right-section"><h3>下游采用</h3><div class="relation-list">${r.downstreams.map((x) => `<button type="button" data-goto-revision="${x.id}" class="relation">${esc(x.code)} · ${esc(x.type)} V${String(x.v).padStart(2, "0")}</button>`).join("")}</div></div>` : ""}
    ${r.adoptions?.length ? `<div class="right-section"><h3>工程采用记录</h3><div class="adoption-list">${r.adoptions.map((x) => `<span class="adoption">${esc(x.recipientName)} 已采用 · ${esc(x.title)}</span>`).join("")}</div></div>` : ""}
    <div class="right-section">
      <h3>关联文件</h3>
      <div class="file-list">
        <a class="file-card" href="/file/${r.id}/src"><b>${esc(r.src.label)}</b><small>下载源文件 · ${size(r.src.size)}${direct && !r.view ? " · 可直接预览" : ""}</small></a>
        ${r.view ? `<a class="file-card" href="/file/${r.id}/view"><b>${esc(r.view.label)}</b><small>下载预览件 · ${size(r.view.size)}</small></a>` : direct ? "" : `<div class="file-card muted"><b>暂无独立预览件</b><small>${esc(r.previewStatus || "需要上传 OBJ、STL 或 GLB 预览件")}</small></div>`}
      </div>
    </div><div id="annotationHook"></div>`;
  if ($("withdrawRevision")) $("withdrawRevision").onclick = () => changeSubmission(r, "withdraw");
  if ($("trashRevision")) $("trashRevision").onclick = () => changeSubmission(r, "trash");
  window.axisTeam?.decorateDetails(r);
}
function changeSubmission(r, action) {
  const withdraw = action === "withdraw";
  const title = withdraw ? "撤回提交" : "移入回收站";
  modal(title, `<b translate="no">${esc(r.project)} / ${esc(r.code)} · ${esc(r.name)} · ${r.type} ${ver(r)}</b>
    <p translate="no">${esc(r.src.label)}</p><p>${withdraw
      ? "撤回后将从审批队列移除。可上传正确的新版本，也可将此版本移入回收站。"
      : "此版本将从项目树移除。文件仍保留，可在项目结构旁的回收站恢复。"}</p>
    <button class="primary">${title}</button>`, async () => {
    const k = key(r), wasAssembled = choice.get(k)?.id === r.id;
    await post(`/api/revisions/${r.id}/submission`, { action });
    const released = releasedHeads().find(x => key(x) === k);
    if (wasAssembled) {
      if (released) choice.set(k, released);
      else choice.delete(k);
    }
    focusPart(withdraw ? r : choice.get(k) || heads().find(x => key(x) === k), []);
    await render(false, wasAssembled || compareActive);
    $("info").textContent = withdraw ? "已撤回" : "已移入回收站";
    window.axisTeam?.loadInbox();
  });
}
$("recycleBin").onclick = async () => {
  try {
    const response = await fetch("/api/recycle-bin", { cache: "no-store" });
    if (!response.ok) throw Error(await response.text());
    const { items } = await response.json();
    modal("回收站", items.length ? `<p>恢复后保留原状态，不会自动提交审核。</p>${items.map(r =>
      `<article class="team-card"><strong translate="no">${esc(r.project)} / ${esc(r.code)} · ${esc(r.name)} · ${r.type} ${ver(r)}</strong>
       <p translate="no">${esc(r.filename)} · ${stamp(r.trashedAt)}</p>
       <button type="button" data-restore="${r.id}">恢复版本</button></article>`).join("")}` : "<p>回收站为空</p>");
    for (const button of $("form").querySelectorAll("[data-restore]")) button.onclick = async () => {
      const id = +button.dataset.restore;
      button.disabled = true;
      try {
        await post(`/api/revisions/${id}/submission`, { action: "restore" });
        dlg.close();
        const restored = rows.find(x => x.id === id);
        if (!restored) return;
        if (project !== restored.project) await switchProject(restored.project);
        revealPart(project, key(restored));
        focusPart(restored, []);
        render(false, false);
        $("info").textContent = "已恢复版本";
      } catch (error) { button.disabled = false; alert(error.message); }
    };
  } catch (error) { alert(error.message); }
};
function switchProject(name) {
  project = name;
  return load(releasedHeads());
}
function load(list) {
  project = list[0]?.project || project;
  $("projects").value = project || "";
  openProject(project);
  while (cancelTool()) {}
  resetVisibility();
  choice = new Map(list.map((r) => [key(r), r]));
  focusPart(list[0]);
  filter = "全部";
  groupFilter = "全部";
  variantFilter = "全部";
  $("groups").value = "全部";
  $("variants").value = "全部";
  $("search").value = "";
  return render(true);
}
async function sync(auto = false) {
  const response = await fetch("/catalog", { cache: "no-store" });
  if (response.status === 401) {
    location.replace("/login.html");
    return;
  }
  if (!response.ok) throw Error("目录读取失败");
  const data = await response.json();
  lastSync = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  $("sync").classList.remove("offline");
  syncLabel();
  if (
    auto &&
    JSON.stringify(projects) === JSON.stringify(data.projects) &&
    data.rows.length === rows.length &&
    data.snaps.length === snaps.length &&
    data.rows.every(
      (r, i) =>
        r.id === rows[i]?.id &&
        r.locked === rows[i].locked && r.status === rows[i].status &&
        r.previewStatus === rows[i].previewStatus &&
        r.reviewedAt === rows[i].reviewedAt,
    )
  )
    return;
  rows = data.rows;
  snaps = data.snaps;
  projects = data.projects;
  const lostProject = project && !projects.some(p => p.name === project);
  const modelDemo = rows.find(r => r.demo === "300sl")?.project;
  if ((!project || lostProject || project === "A01 演示车型") && modelDemo)
    project = modelDemo;
  else if (!project || lostProject)
    project = projects.find(p => p.name === "A01 演示车型")?.name || projects[0]?.name;
  let previewChanged = false;
  for (const [k, r] of choice) {
    const fresh = rows.find((x) => x.id === r.id);
    if (!fresh) {
      choice.delete(k);
      selection.delete(r.id);
      previewChanged = true;
    } else {
      choice.set(k, fresh);
      if (fresh.previewStatus !== r.previewStatus) previewChanged = true;
    }
  }
  if (focusRevisionId && !group().some(r => r.id === focusRevisionId)) focusPart(choice.get(focusKey));
  $("projects").innerHTML = projects.map(({ name }) => `<option value="${esc(name)}" ${name === project ? "selected" : ""}>${esc(name)}</option>`).join("");
  if (lostProject) return switchProject(project);
  if (previewChanged || (auto && !compareActive)) await render(previewChanged, previewChanged);
}
function syncLabel() {
  $("sync").textContent =
    localStorage.getItem("axis-auto-sync") === "0"
      ? "自动刷新已关闭"
      : `服务器已同步　${lastSync}`;
}
function render(reset = false, scene = true) {
  if (scene) compareActive = false;
  const histories = new Map();
  for (const row of group()) {
    if (!histories.has(key(row))) histories.set(key(row), []);
    histories.get(key(row)).push(row);
  }
  const h = heads().map(row => choice.get(key(row)) ||
      histories.get(key(row)).find(x => x.status === "已发布") || row),
    q = $("search").value.trim().toLowerCase();
  visible = h.filter(
    (r) =>
      (filter === "全部" || filter === r.type) &&
      (groupFilter === "全部" || groupOf(r) === groupFilter) &&
      (variantFilter === "全部" || (r.variant || "通用") === variantFilter) &&
      (!q || histories.get(key(r)).some(x => [x.name, x.code, ver(x), x.src.label, x.assemblyPath, x.system].join(" ").toLowerCase().includes(q))),
  );
  $("count").textContent = `已选 ${choice.size} / ${h.length}`;
  $("snapCount").textContent = snaps.filter(
    (s) => s.project === project,
  ).length;
  $("groups").innerHTML = ["全部", ...new Set(h.map(groupOf))]
    .map((name) => {
      const count =
        name === "全部"
          ? h.length
          : h.filter((r) => groupOf(r) === name).length;
      return `<option value="${esc(name)}" ${name === groupFilter ? "selected" : ""}>${name === "全部" ? "全部总成" : esc(name)}　${count}</option>`;
    })
    .join("");
  $("variants").innerHTML = ["全部", ...new Set(h.map((r) => r.variant || "通用"))]
    .map((name) => `<option value="${esc(name)}" ${name === variantFilter ? "selected" : ""}>${name === "全部" ? "全部配置" : esc(name)}</option>`).join("");
  $("tabs").innerHTML = ["全部", "CAS", "工程", "A面"]
    .map((t) => `<button data-filter="${t}" class="${filter === t ? "active" : ""}">${t}</button>`)
    .join("");
  const versions = histories.get(focusKey) || [];
  const r = versions.find(item => item.id === focusRevisionId);
  const assembled = new Set(ids());
  selection = new Set([...selection].filter(id => assembled.has(id)));
  renderTree($("list"), { projects: projects.map(p => p.name), project, visible, versions: histories, choice,
    selected: selection, focus: focusRevisionId, groupOf, key, ver, esc, searching: !!q });
  setAnnotationPoints([]);
  renderDetails(r);
  const selectCurrent = () => {
    selectRevisions([...selection]);
    updateSelectionActions(getSelectedRevisionIds());
  };
  if (!compareActive) selectCurrent();
  const notReleased = [...choice.values()].filter(
    (r) => r.status !== "已发布",
  ).length;
  $("mode").textContent = !choice.size
    ? "未装配"
    : releasedHeads().some((x) => choice.has(key(x)) && choice.get(key(x)).id !== x.id)
      ? "含历史版 / 最新版"
      : "已选均为最新版";
  if (notReleased) $("mode").textContent += ` · ${notReleased} 组非发布`;
  $("mode").classList.toggle("warn", notReleased > 0);
  $("count").title = $("mode").textContent;
  $("pack").disabled = !choice.size || projectRole() === "viewer";
  $("save").disabled = !choice.size;
  $("newPart").disabled = $("publish").disabled = !canEdit();
  $("history").innerHTML = r
    ? `<section><strong>${esc(r.name)} · ${r.type}</strong><small>版本历史</small><em></em><button id=solo>单独查看</button>${currentUser.role === "admin" ? "<button id=review>发布审批</button>" : ""}${canEdit() ? `<button id=upgrade ${versions[0].status === "待评审" ? "disabled" : ""}>上传新版本</button>` : ""}</section><table><tr><th>版本</th><th>源文件</th><th>提交人</th><th>变更说明</th><th>状态</th><th>提交时间</th><th></th></tr>${versions.map((a, i) => `<tr><td>${ver(a)} ${i ? "" : "最新"}</td><td title="${esc(a.src.label)}">${esc(a.src.label.split(".").pop().toUpperCase())} · ${(a.src.size / 1048576).toFixed(2)} MB${a.previewStatus ? `<br><small>${esc(a.previewStatus)}</small>` : ""}</td><td>${esc(a.author)}</td><td>${esc(a.note)}</td><td><span class="state ${a.status === "已发布" ? "released" : a.status === "已退回" ? "rejected" : ""}">${esc(a.status || "已发布")}</span></td><td>${stamp(a)}</td><td><button data-use=${a.id} ${choice.get(key(a))?.id === a.id ? "disabled" : ""}>${choice.get(key(a))?.id === a.id ? "已装配" : "装配此版"}</button>${projectRole() === "viewer" ? "" : `<a href="/file/${a.id}/src">下载</a>`}</td></tr>`).join("")}</table>`
    : "<p>选择一个零件查看版本历史</p>";
  if (r) {
    const fold = document.createElement("button");
    fold.id = "fold";
    fold.append(lucide.createElement(lucide.icons.ChevronDown));
    $("history").querySelector("section").prepend(fold);
    fold.onclick = () =>
      foldHistory(!$("history").classList.contains("folded"));
    foldHistory($("history").classList.contains("folded"));
    $("solo").onclick = () => {
      focusPart(r);
      choice.set(focusKey, r);
      render(false, true).then((loaded) => {
        if (loaded && focusKey === key(r) && isolateSelected()) {
          fit();
          $("info").textContent = `单独查看 · ${r.name}`;
        }
      });
    };
    if ($("upgrade")) $("upgrade").onclick = () => publish(versions[0]);
    if ($("review")) $("review").onclick = () => window.axisTeam.openReviews(versions[0]?.id);
  }
  if (scene)
    return show(
      [...choice.values()],
      (s) => ($("info").textContent = s),
      reset,
    ).then((loaded) => {
      if (loaded) selectCurrent();
      return loaded;
    });
}
$("expandTree").onclick = () => expandTree($("list"), true);
$("collapseTree").onclick = () => expandTree($("list"), false);
$("list").onclick = (e) => {
  const branch = e.target.closest("[data-tree-toggle],[data-expand],[data-project]");
  if (branch) {
    const name = branch.dataset.project;
    if (name && name !== project) return switchProject(name);
    return toggleBranch(branch);
  }
  const r = group().find(x => x.id === +e.target.closest("[data-id]")?.dataset.id);
  if (!r) return;
  if (e.target.type === "checkbox" && !e.target.checked) {
    choice.delete(key(r));
    focusPart(r, []);
    return render(false, true);
  }
  if (e.ctrlKey || e.metaKey) {
    selection.delete(r.id);
    focusPart(group().find(x => x.id === [...selection].at(-1)), selection);
    return render(false, false);
  }
  focusRevision(r.id, e.shiftKey);
};
$("history").onclick = e => {
  if (e.target.dataset.use) focusRevision(+e.target.dataset.use);
};
$("search").oninput = () => {
  focusView(false);
  panel("left", true);
  if (compact.matches) panel("right", false);
  render(false, false);
};
$("tabs").onclick = (e) => {
  if (e.target.matches("button")) {
    filter = e.target.dataset.filter;
    groupFilter = "全部";
    render(false, false);
  }
};
$("all").onclick = () => {
  const keys = new Set(visible.map(key));
  for (const r of releasedHeads()) if (keys.has(key(r))) choice.set(key(r), r);
  focusPart(choice.get(focusKey) || [...choice.values()][0]);
  render(true);
};
$("clear").onclick = () => {
  choice.clear();
  focusPart(null);
  render();
};
$("latest").onclick = () => load([...new Map(group().reverse()
  .filter(r => ["待评审", "已发布"].includes(r.status)).map(r => [key(r), r])).values()]);
$("released").onclick = () => {
  const published = new Map();
  for (const r of group())
    if (r.status === "已发布" && !published.has(key(r)))
      published.set(key(r), r);
  const current = heads();
  const missing = current.filter((r) => !published.has(key(r)));
  const previous = current.filter(
    (r) => published.has(key(r)) && published.get(key(r)).id !== r.id,
  );
  const list = (items) =>
    items
      .map(
        (r) =>
          `<li>${esc(r.code)} · ${esc(r.type)} · ${esc(r.name)} ${ver(r)}（${esc(r.status)}）${published.has(key(r)) ? ` → ${ver(published.get(key(r)))}` : ""}</li>`,
      )
      .join("");
  modal(
    "最新已发布 · " + project,
    `<p>可装配 ${published.size} / ${current.length} 组。仅采用状态为“已发布”的版本。</p>
  ${missing.length ? `<b>无已发布版本，暂不装配</b><ul>${list(missing)}</ul>` : ""}
  ${previous.length ? `<b>采用较早的已发布版本</b><ul>${list(previous)}</ul>` : ""}
  ${published.size ? `<button class="primary">载入 ${published.size} 组已发布零件</button>` : "<p>当前装配保持不变。</p>"}`,
    published.size ? () => load([...published.values()].reverse()) : undefined,
  );
};
$("projects").onchange = (e) => {
  switchProject(e.target.value);
};
$("fit").onclick = fit;
$("fitTool").onclick = fit;
$("grid").onclick = () => {
  const visible = $("grid").getAttribute("aria-pressed") !== "true";
  $("grid").setAttribute("aria-pressed", visible);
  $("grid").classList.toggle("active", visible);
  setGridVisible(visible);
};
$("edges").onclick = () => {
  const visible = $("edges").getAttribute("aria-pressed") !== "true";
  $("edges").setAttribute("aria-pressed", visible);
  $("edges").classList.toggle("active", visible);
  setEdgesVisible(visible);
  $("info").textContent = visible ? "结构线已显示" : "结构线已隐藏";
};
$("exportView").onclick = async () => {
  $("exportView").disabled = true;
  try {
    await exportView(project, [...choice.values()]);
    $("info").textContent = "已生成视图 PNG，含可见版本清单";
  } catch (e) {
    $("info").textContent = e.message;
  } finally {
    $("exportView").disabled = false;
  }
};
$("wholeView").onclick = () => {
  while (cancelTool()) {}
  resetVisibility();
  setPickMode(false);
  $("pick").classList.remove("active");
  fit();
  $("info").textContent = "已恢复整车视图";
};
$("pick").onclick = () => {
  const active = $("pick").classList.toggle("active");
  setPickMode(active);
  $("info").textContent = active
    ? "选择模式已开启，请点击三维零件"
    : "选择模式已关闭";
};
$("isolate").onclick = () => {
  $("info").textContent = isolateSelected()
    ? "已隔离当前零件"
    : "请先选中已装配且有预览的零件";
};
$("hide").onclick = () => {
  $("info").textContent = hideSelected()
    ? "已隐藏当前零件"
    : "请先选中尚未隐藏的装配件";
};
$("section").onclick = () => {
  const active = toggleSection();
  $("info").textContent =
    active === null
      ? "请先显示可预览的零件"
      : active
        ? "拖动箭头平移，切换旋转后拖动圆环"
        : "剖切已关闭";
};
$("stopDistance").onclick = () => pointMeasure(false);
$("measure").onclick = () => {
  if (!$("distanceBar").hidden) {
    pointMeasure(false);
    return;
  }
  const value = measureSelected();
  modal(
    "测量 · 预览网格",
    (value
      ? `<p>所选零件的完整包围盒（未剖切）</p><div class=health-grid><b>X 长度<span>${value.x.toFixed(2)} mm</span></b><b>Y 高度<span>${value.y.toFixed(2)} mm</span></b><b>Z 宽度<span>${value.z.toFixed(2)} mm</span></b></div>`
      : "<p>选中已装配的零件可查看包围盒尺寸。</p>") +
      `<p>在可见网格表面选择两点，可在测距栏切换直线距离或 X/Y/Z 轴距离。结果受网格精度影响。</p><button type=button class=primary id=startDistance>开始两点测距</button><button type=button id=closeMeasure>关闭</button>`,
  );
  $("startDistance").onclick = () => {
    dlg.close();
    pointMeasure(true);
    $("info").textContent = "点选表面测距，拖动仍可旋转";
  };
  $("closeMeasure").onclick = () => dlg.close();
};
$("zebraTool").onclick = () => $("zebra").click();
$("quality").onchange = () => render(false, true);
$("pack").onclick = () => (location.href = "/pack?ids=" + ids());
function updateSelectionActions(selectionIds = getSelectedRevisionIds()) {
  const button = $("exportSelected");
  if (!button) return;
  button.disabled = !selectionIds.length || projectRole() === "viewer";
  button.title = selectionIds.length
    ? `导出选中零件（${selectionIds.length}）`
    : "请先选择零件";
}
async function exportSelectedParts(selectionIds = getSelectedRevisionIds()) {
  hideModelContextMenu();
  const parts = [...choice.values()].filter(r => selectionIds.includes(r.id));
  if (!parts.length || projectRole() === "viewer") {
    $("info").textContent = "请先选择要导出的零件";
    return;
  }
  $("exportSelected").disabled = true;
  try {
    $("info").textContent = `正在导出 ${parts.length} 个选中零件`;
    await exportParts(project, parts);
    $("info").textContent = "已导出 GLB 预览模型";
  } catch (error) {
    $("info").textContent = error.message;
  } finally {
    updateSelectionActions();
  }
}
const modelContextMenu = $("modelContextMenu");
let contextSelectionIds = [];
function hideModelContextMenu() {
  if (!modelContextMenu) return;
  modelContextMenu.hidden = true;
}
function showModelContextMenu(event) {
  if (!modelContextMenu) return;
  contextSelectionIds = event.detail?.ids || getSelectedRevisionIds();
  updateSelectionActions(contextSelectionIds);
  const width = 190;
  const height = 78;
  modelContextMenu.hidden = false;
  modelContextMenu.style.left = `${Math.min(event.detail.x, innerWidth - width - 8)}px`;
  modelContextMenu.style.top = `${Math.min(event.detail.y, innerHeight - height - 8)}px`;
  const exportButton = modelContextMenu.querySelector('[data-context-action="export"]');
  exportButton.disabled = !contextSelectionIds.length || projectRole() === "viewer";
}
document.querySelector("#stage").addEventListener("axis-contextmenu", showModelContextMenu);
document.addEventListener("pointerdown", (event) => {
  if (!event.target.closest("#modelContextMenu")) hideModelContextMenu();
});
modelContextMenu?.addEventListener("click", (event) => {
  const action = event.target.closest("[data-context-action]")?.dataset.contextAction;
  if (action === "export") exportSelectedParts(contextSelectionIds);
  if (action === "clear") {
    clearSelection();
    updateSelectionActions([]);
    $("info").textContent = "已取消选择";
    hideModelContextMenu();
  }
});
$("exportSelected").onclick = () => exportSelectedParts();
const modalHistory = [];
function backFromModal() {
  const prior = modalHistory.pop();
  if (!prior) return dlg.close();
  $("form").replaceWith(prior.form);
  $("title").textContent = prior.title;
  prior.focus?.focus({ preventScroll: true });
  dlg.scrollTop = prior.scroll;
}
function onBackdrop(event) {
  if (event.target !== dlg) return false;
  const box = dlg.getBoundingClientRect();
  return event.clientX < box.left || event.clientX >= box.right ||
    event.clientY < box.top || event.clientY >= box.bottom;
}
let backdropPress = false;
dlg.addEventListener("pointerdown", event => {
  backdropPress = event.button === 0 && onBackdrop(event);
});
dlg.addEventListener("pointercancel", () => { backdropPress = false; });
dlg.addEventListener("click", event => {
  if (backdropPress && onBackdrop(event)) backFromModal();
  backdropPress = false;
});
dlg.addEventListener("cancel", event => {
  event.preventDefault();
  backFromModal();
});
dlg.addEventListener("close", () => {
  if (!dlg.open) modalHistory.length = 0;
});
$("closeBtn").onclick = backFromModal;
$("newPart").onclick = () => publish();
$("groups").onchange = () => {
  groupFilter = $("groups").value;
  filter = "全部";
  render(false, false);
};
$("variants").onchange = () => {
  variantFilter = $("variants").value;
  render(false, false);
};
document.querySelectorAll(".ribbon [data-nav]").forEach((button) => {
  button.onclick = () => navigate(button.dataset.nav);
});
function foldHistory(folded) {
  $("history").classList.toggle("folded", folded);
  if (!$("fold")) return;
  $("fold").title = folded ? "展开版本历史" : "收起版本历史";
  $("fold").setAttribute("aria-expanded", !folded);
  $("fold").setAttribute("aria-label", $("fold").title);
  $("history").scrollTop = 0;
}
function navigate(target) {
  document
    .querySelectorAll(".ribbon [data-nav]")
    .forEach((button) =>
      button.classList.toggle("active", button.dataset.nav === target),
    );
  if (compact.matches) matchWindow();
  if (target === "history") {
    foldHistory(false);
    $("fold")?.focus();
  } else if (target === "review") {
    window.axisTeam.openReviews();
  } else if (target === "assembly") {
    const items = [...choice.values()];
    modal(
      "当前装配 · " + items.length + " 组",
      items
        .map(
          (r) =>
            `<button type=button data-show="${r.id}">${esc(r.name)} · ${esc(r.code)} · ${r.type} ${ver(r)}</button>`,
        )
        .join("") || "<p>勾选零件即可加入装配。</p>",
    );
    $("form")
      .querySelectorAll("[data-show]")
      .forEach(
        (b) =>
          (b.onclick = () => {
            dlg.close();
            focusRevision(+b.dataset.show);
          }),
      );
  } else {
    matchWindow();
    foldHistory(false);
    $("wholeView").click();
  }
}
setPickHandler((id, selectionIds = []) => {
  const r = group().find(item => item.id === id);
  focusPart(r, selectionIds);
  render(false, false);
  $("info").textContent = r ? `已选择 ${r.name} · ${ver(r)}` : "已取消选择";
});
async function showHealth() {
  const h = await (await fetch("/api/health", { cache: "no-store" })).json();
  modal(
    "数据健康",
    `<div class=health-grid>
      <b>当前零件<span>${h.totalParts}</span></b>
      <b>总版本数<span>${h.totalRevisions}</span></b>
      <b>待评审<span class=warn>${h.pendingReview}</span></b>
      <b>已退回<span class=bad>${h.rejected}</span></b>
      <b>缺少预览<span class=warn>${h.missingPreview}</span></b>
      <b>缺少文件校验<span class=warn>${h.missingHash || 0}</span></b>
      <b>待确认交付<span class=warn>${h.pendingDeliveries || 0}</span></b>
      <b>待处理批注<span class=warn>${h.openIssues || 0}</span></b>
      <b>项目数<span>${h.projects}</span></b>
    </div>
    <p>健康检查按每个零件的最新版本统计。缺少预览的原生 CAD 仍保留源文件，但不能直接进入三维装配。</p>
    <button type=button id=closeHealth>关闭</button>`,
  );
  $("closeHealth").onclick = () => dlg.close();
}
async function showActivity() {
  const data = await (await fetch("/activity", { cache: "no-store" })).json();
  modal(
    "审计记录",
    data.items.length
      ? `<table class=audit><tr><th>时间</th><th>操作</th><th>对象</th><th>操作者</th></tr>${data.items
          .map(
            (x) =>
              `<tr><td>${stamp(x.time)}</td><td title="${esc(x.note || "")}">${esc(x.action)}${x.status ? ` · ${esc(x.status)}` : ""}</td><td>${esc(x.code || x.name || x.project || "系统")}${x.revision ? ` V${x.revision}` : ""}</td><td>${esc(x.actorName || x.author || "系统")}</td></tr>`,
          )
          .join("")}</table><button type=button id=closeActivity>关闭</button>`
      : "<p>还没有审计记录。</p><button type=button id=closeActivity>关闭</button>",
  );
  $("closeActivity").onclick = () => dlg.close();
}
function showHelp() {
  modal(
    "帮助中心",
    `<div class=help-list>
      <p><b>专注看图</b>按 F 收起或恢复面板，Esc 退出。Ctrl + K 搜索零件。</p>
      <p><b>选择零件</b>直接在整车视图单击零件即可选中，橙色边线表示当前选择；按住 Shift 追加多选，按住 Ctrl 移除当前零件，单击空白处取消全部高亮。右键可导出选中零件，也可以使用“导出选中”按钮。</p>
      <p><b>结构线</b>打开“结构线”后显示 Alias/CAD 风格的模型边线，快捷键默认为 E，可在设置中改键。</p>
      <p><b>装配操作</b>隔离、隐藏和尺寸测量作用于所选装配件。整车视图恢复显示，保留已装配版本。剖切作用于整个视图。</p>
      <p><b>剖切 S</b>拖动箭头平移，或切换旋转后拖动圆环。X、Y、Z 指剖面法向；旋转栏支持分别输入三个轴的角度、一次应用 90° 或归零。位置数值为沿法向的绝对毫米坐标，方向键微调 1 mm，Shift 加速至 10 mm。</p>
      <p><b>测量 M</b>两点测距支持直线距离、X/Y/Z 轴距离，以及智能、表面、顶点、边线、中点和面中心吸附。把鼠标移到模型上会显示橙色吸附点，点击后记录精确坐标。Esc 依次退出测距、剖切、专注模式。</p>
      <p><b>导出视图</b>视窗右下角的图片按钮会导出 PNG，附可见零件版本、剖面参数和已完成的两点测距。关闭操作轴可只保留交线。</p>
      <p><b>版本选择</b>最新提交可预览待审版，最新已发布只装配正式版。误传时可在右侧撤回提交，再移入回收站。</p>
      <p><b>版本操作</b>左侧选择零件，底部版本历史可以装配指定版本、评审或上传新版本。</p>
      <p><b>文件格式</b>OBJ、STL、GLB 可直接预览，STEP、IGES 会在浏览器中解析，WIRE 需要 Alias 转换器生成预览。</p>
    </div><button type=button id=closeHelp>关闭</button>`,
  );
  $("closeHelp").onclick = () => dlg.close();
}
function showSettings() {
  const qualityValue =
    localStorage.getItem("axis-default-quality") || "standard";
  const autoSync = localStorage.getItem("axis-auto-sync") !== "0";
  modal(
    "工作台设置",
    `<label>默认三维精度<select name=defaultQuality><option value=fast>快速</option><option value=standard>标准</option><option value=fine>精细</option></select></label>
      <label><span><input type=checkbox name=autoSync ${autoSync ? "checked" : ""}> 自动刷新目录</span></label>
      <fieldset class="shortcut-settings"><legend>快捷键（参考 Alias 默认方案）</legend>
        ${[
          ["focus", "专注看图"],
          ["section", "剖切"],
          ["measure", "测量"],
          ["edges", "结构线"],
          ["grid", "网格"],
          ["zebra", "斑马线"],
          ["pick", "选择零件"],
          ["isolate", "隔离"],
          ["hide", "隐藏"],
          ["wholeView", "整车视图"],
          ["fit", "适应窗口"],
          ["escape", "退出当前工具"],
          ["search", "搜索"],
        ]
          .map(
            ([name, label]) =>
              `<label class="shortcut-row"><span>${label}</span><input name="shortcut-${name}" value="${esc(shortcutLabel(shortcuts[name]))}" spellcheck="false" autocomplete="off" aria-label="${label}快捷键"></label>`,
          )
          .join("")}
        <button type="button" id="resetShortcuts">恢复默认快捷键</button>
      </fieldset>
      <button class=primary>保存设置</button>`,
    (f) => {
      const next = {};
      for (const name of Object.keys(shortcutDefaults))
        next[name] = normalizeShortcut(f.get("shortcut-" + name));
      const entries = Object.entries(next).filter(([, value]) => value);
      const duplicates = entries.filter(
        ([, value], index) =>
          entries.findIndex(([, candidate]) => candidate === value) !== index,
      );
      if (duplicates.length) throw Error("快捷键不能重复，请重新设置");
      saveShortcuts(next);
      localStorage.setItem("axis-default-quality", f.get("defaultQuality"));
      localStorage.setItem("axis-auto-sync", f.get("autoSync") ? "1" : "0");
      syncLabel();
      window.axisPreferences?.save(f.get("defaultQuality"), f.has("autoSync"));
      $("quality").value = f.get("defaultQuality");
      render(false, true);
    },
  );
  $("form").elements.defaultQuality.value = qualityValue;
  $("resetShortcuts").onclick = () => {
    for (const name of Object.keys(shortcutDefaults))
      $("form").elements["shortcut-" + name].value = shortcutLabel(shortcutDefaults[name]);
  };
}
$("health").onclick = () => showHealth().catch(() => alert("数据健康检查失败"));
$("activity").onclick = () =>
  showActivity().catch(() => alert("审计记录读取失败"));
$("help").onclick = showHelp;
$("settings").onclick = showSettings;
function modal(title, html, submit) {
  if (!dlg.open) modalHistory.length = 0;
  else {
    const form = $("form");
    // Refreshing the same list after an action is not a navigation step.
    if (form.dataset.page !== title) {
      modalHistory.push({ form, title: $("title").textContent, scroll: dlg.scrollTop, focus: document.activeElement });
    }
    const next = document.createElement("form");
    next.id = "form";
    form.replaceWith(next);
  }
  $("title").textContent = title;
  const f = $("form");
  f.dataset.page = title;
  f.innerHTML = html;
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (!submit) return;
    e.submitter.disabled = true;
    try {
      await submit(new FormData(f));
      if ($("form") === f) dlg.close();
    } catch (err) {
      alert(err.message);
      e.submitter.disabled = false;
    }
  };
  if (!dlg.open) dlg.showModal();
  else $("closeBtn").focus({ preventScroll: true });
  dlg.scrollTop = 0;
}
async function post(url, body) {
  const res = await fetch(url, {
    method: "POST",
    ...(body instanceof FormData
      ? { body }
      : {
          body: JSON.stringify(body),
          headers: { "Content-Type": "application/json" },
        }),
  });
  if (!res.ok) throw Error((await res.text()).slice(0, 125));
  const result = await res.json();
  await sync();
  return result;
}
const field = (label, name, value = "", lock = false) =>
  `<label>${label}<input required maxlength=80 name=${name} value="${esc(value)}" ${lock ? "readonly" : ""}></label>`;
async function uploadFile(file, projectName, purpose, report = () => {}) {
  const cacheKey = `axis-upload:${projectName}:${purpose}:${file.name}:${file.size}:${file.lastModified || 0}`;
  let upload = null;
  const savedId = sessionStorage.getItem(cacheKey);
  if (savedId) {
    const response = await fetch("/api/uploads/" + encodeURIComponent(savedId));
    if (response.ok) {
      const previous = await response.json();
      if (!previous.completed && previous.size === file.size && previous.filename === file.name &&
          previous.purpose === purpose && previous.project === projectName) upload = previous;
    }
  }
  if (!upload) {
    const response = await fetch("/api/uploads", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project: projectName, filename: file.name, size: file.size, purpose }),
    });
    if (!response.ok) throw Error(await response.text());
    upload = await response.json();
    sessionStorage.setItem(cacheKey, upload.id);
  }
  const received = new Set(upload.received || []);
  for (let index = 0; index < upload.count; index++) {
    if (received.has(index)) continue;
    const start = index * upload.chunkSize, end = Math.min(file.size, start + upload.chunkSize);
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetch(`/api/uploads/${upload.id}/chunks/${index}`, {
          method: "POST", headers: { "Content-Type": "application/octet-stream" },
          body: file.slice(start, end),
        });
        if (!response.ok) throw Error(await response.text());
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 700));
      }
    }
    if (lastError) throw Error(`上传中断：${lastError.message}`);
    report((index + 1) / upload.count);
  }
  const response = await fetch(`/api/uploads/${upload.id}/complete`, { method: "POST" });
  if (!response.ok) throw Error(await response.text());
  const result = await response.json();
  sessionStorage.removeItem(cacheKey);
  return result.upload;
}
function publish(r) {
  const sourceProject = r?.project || (project === "A01 演示车型" || group().some(x => x.demo) ? "" : project || "");
  const upstreamChoices = rows.filter((x) => x.project === (r?.project || project) && x.status === "已发布" &&
    (r ? x.code !== r.code || x.type !== r.type : true) && ["CAS", "A面"].includes(x.type) &&
    !rows.some((y) => y.project === x.project && y.code === x.code && y.type === x.type && y.status === "已发布" && y.v > x.v));
  const pos = r?.transform?.position || [0, 0, 0], rot = r?.transform?.rotation || [0, 0, 0];
  modal(
    r ? "提交升版 · " + r.name : "提交新零件",
    field(
      "车型项目",
      "project",
      sourceProject,
      !!r,
    ) +
      field("零件编号", "code", r?.code || "", !!r) +
      field("零件名称", "name", r?.name || "", !!r) +
      (r
        ? field("数据类型", "type", r.type, true)
        : "<label>数据类型<select name=type><option>CAS</option><option>工程</option><option>A面</option></select></label>") +
      field("总成", "system", r?.system || "未分类") +
      field("适用配置", "variant", r?.variant || "通用") +
      field("装配路径（选填）", "assemblyPath", r?.assemblyPath || "").replace("required", "") +
      `<label>变更说明<textarea required maxlength=1000 name=note placeholder="说明本版改了什么、为什么改、影响哪些零件">${""}</textarea></label>` +
      `<details class="publish-extra"><summary>装配位置与旋转（选填，毫米 / 度）</summary><div class="triple-fields"><label>X<input type=number step=any name=px value="${pos[0]}"></label><label>Y<input type=number step=any name=py value="${pos[1]}"></label><label>Z<input type=number step=any name=pz value="${pos[2]}"></label><label>RX<input type=number step=any name=rx value="${rot[0]}"></label><label>RY<input type=number step=any name=ry value="${rot[1]}"></label><label>RZ<input type=number step=any name=rz value="${rot[2]}"></label></div></details>` +
      (upstreamChoices.length ? `<fieldset class="choice-list"><legend>本版基于哪些上游版本（可选）</legend>${upstreamChoices.map((x) => `<label><input type=checkbox name=upstream value=${x.id} ${r?.upstreams?.some((u) => u.id === x.id) ? "checked" : ""}> ${esc(x.code)} · ${esc(x.name)} · ${x.type} ${ver(x)}</label>`).join("")}</fieldset>` : "") +
      `<label>源文件<input required type=file name=src></label><label>预览件（选填）<input type=file name=view accept=".stp,.step,.iges,.igs,.obj,.stl,.glb"></label><small>提交后版本状态为“待评审”，仅系统管理员可以批准发布。</small><small>输入新项目名即可建项目。PRT、CATPart/CATProduct、WIRE 等请附 OBJ/STL/GLB/STEP 预览；WIRE 在已配置转换节点时可自动转换。文件按 8 MB 分片上传，断线后重新选择同一文件可续传。单文件上限 1 GB。OBJ / STL 按毫米，GLB 按米。</small><progress id=uploadProgress max=1 value=0 hidden></progress><small id=uploadStatus role=status></small><button class=primary>提交审核</button>`,
    async (f) => {
      const projectName = f.get("project"), source = f.get("src"), preview = f.get("view");
      const progress = $("uploadProgress"), status = $("uploadStatus");
      const report = (value) => { progress.hidden = false; progress.value = value; status.textContent = `源文件上传 ${Math.round(value * 100)}%`; };
      if (!(source instanceof File) || !source.size) throw Error("请选择源文件");
      const srcUpload = await uploadFile(source, projectName, "source", report);
      let viewUpload = null;
      if (preview instanceof File && preview.size) {
        status.textContent = "正在上传预览件";
        viewUpload = await uploadFile(preview, projectName, "preview", (value) => status.textContent = `预览件上传 ${Math.round(value * 100)}%`);
      }
      status.textContent = "文件校验完成，正在写入版本库";
      const number = (name, fallback = 0) => Number.isFinite(Number(f.get(name))) ? Number(f.get(name)) : fallback;
      const submitted = await post("/api/publish", {
        project: projectName, code: f.get("code"), name: f.get("name"), type: f.get("type"), note: f.get("note"), base: r?.id || 0,
        srcUploadId: srcUpload.id, viewUploadId: viewUpload?.id || null, upstreamIds: f.getAll("upstream").map(Number),
        system: f.get("system"), variant: f.get("variant"), assemblyPath: f.get("assemblyPath"),
        transform: { position: [number("px"), number("py"), number("pz")], rotation: [number("rx"), number("ry"), number("rz")] },
      });
      if (project !== projectName) await switchProject(projectName);
      const pending = rows.find(x => x.id === submitted.id);
      if (pending) {
        focusPart(pending, []);
        revealPart(project, key(pending));
      }
      render(false, false);
      window.axisTeam?.loadInbox();
      $("info").textContent = "已提交，等待管理员审批";
    },
  );
}
$("publish").onclick = () => publish();
$("save").onclick = () => {
  const selected = ids();
  const section = savedSection();
  modal(
    "保存快照 · " + selected.length + " 组",
    field("快照名称", "name") +
      (section
        ? `<label><span><input type="checkbox" name="withSection" checked> 同时保存剖切方向和位置</span></label>`
        : "") +
      "<button class=primary>保存版本组合</button>",
    async (f) => {
      await post("/snap", {
        ids: selected,
        name: f.get("name"),
        section: f.has("withSection") ? section : null,
      });
      render(false, false);
    },
  );
};
$("snaps").onclick = () => {
  const byId = new Map(rows.map((r) => [r.id, r]));
  modal(
    "整车快照",
    snaps
      .filter((s) => s.project === project)
      .map((s) => {
        const target = s.ids.map((id) => byId.get(id));
        if (target.some((r) => !r))
          return `<p>${esc(s.name)} · 引用的版本缺失，无法恢复</p>`;
        const keys = new Set(target.map(key)),
          changes = [];
        for (const r of target) {
          const before = choice.get(key(r));
          if (before?.id !== r.id)
            changes.push(
              `${r.code} · ${r.type} · ${r.name}：${before ? ver(before) + " → " : "加入 "}${ver(r)}`,
            );
        }
        for (const [k, r] of choice)
          if (!keys.has(k))
            changes.push(`${r.code} · ${r.type} · ${r.name}：移除 ${ver(r)}`);
        return `<section class="snapshot"><b>${esc(s.name)} · ${s.ids.length} 组${s.section ? " · 含剖切" : ""}</b><small>${stamp(s)}</small>
          ${changes.length ? `<details><summary>恢复后会有 ${changes.length} 处变化</summary><ul>${changes.map((c) => `<li>${esc(c)}</li>`).join("")}</ul></details>` : "<small>与当前装配一致</small>"}
          <button type=button data-snap=${s.id}>恢复此快照</button></section>`;
      })
      .join("") || "<p>当前项目暂无快照，选好零件后可保存组合。</p>",
  );
  $("form")
    .querySelectorAll("button")
    .forEach(
      (b) =>
        (b.onclick = async () => {
          const snap = snaps.find((s) => s.id === +b.dataset.snap);
          dlg.close();
          const result = await load(snap.ids.map((id) => byId.get(id)));
          if (result && snap.section && !restoreSection(snap.section))
            $("info").textContent = "已载入快照，缺少可用于剖切的预览件";
        }),
    );
};
lucide.createIcons();
const saved = window.axisPreferences?.read();
if (saved) {
  localStorage.setItem("axis-default-quality", saved.quality);
  localStorage.setItem("axis-auto-sync", saved.sync ? "1" : "0");
}
const defaultQuality = localStorage.getItem("axis-default-quality");
if (["fast", "standard", "fine"].includes(defaultQuality))
  $("quality").value = defaultQuality;
currentUser = (await (await fetch("/api/session", { cache: "no-store" })).json()).user;
$("details").addEventListener("click", (event) => {
  const target = event.target.closest("[data-goto-revision]");
  if (!target) return;
  focusRevision(Number(target.dataset.gotoRevision));
});
function focusRevision(id, append = false) {
  const r = rows.find(x => x.id === id);
  if (!r) return null;
  const changed = r.project !== project;
  if (changed) {
    project = r.project;
    const base = releasedHeads().filter(x => key(x) !== key(r));
    load([r, ...base]);
  } else {
    const reload = compareActive || choice.get(key(r))?.id !== id;
    choice.set(key(r), r);
    focusPart(r, append ? [...selection, id] : [id]);
    render(false, reload);
  }
  if (!compact.matches) panel("right", true);
  return r;
}
async function compareRevisions(oldRevision, newRevision) {
  if (!oldRevision || !newRevision) return;
  compareActive = true;
  $("info").textContent = "版本叠加比较加载中…";
  await show([
    { ...oldRevision, compareColor: 0x4e9df2, compareOpacity: 0.38 },
    { ...newRevision, compareColor: 0xffa354, compareOpacity: 0.92 },
  ], (text) => ($("info").textContent = text), true);
  if (compareActive) $("info").textContent = `版本叠加：蓝色旧版 ${ver(oldRevision)} · 橙色新版 ${ver(newRevision)} · Esc 退出`;
}
await sync();
load(releasedHeads());
window.axisApp = {
  get project() { return project; }, get rows() { return rows; }, get user() { return currentUser; }, get choice() { return choice; },
  get selected() { return group().find(r => r.id === focusRevisionId) || null; },
  versionsFor(k) { return group().filter((r) => key(r) === k).sort((a, b) => b.v - a.v); },
  focusRevision, compareRevisions, loadRevisions: (list) => load(list), pickAnnotation: (callback) => pickAnnotation(callback), setAnnotationPoints,
  refresh: () => sync(), render: (reset = false, scene = false) => render(reset, scene),
  showModal: (title, html, submit) => modal(title, html, submit), post, message: (text) => ($("info").textContent = text),
};
await import("./team.js");
setInterval(
  () =>
    localStorage.getItem("axis-auto-sync") !== "0" &&
    sync(true).catch(() => {
      $("sync").classList.add("offline");
      $("sync").textContent = "连接中断";
    }),
  5000,
);
